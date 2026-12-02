import sys
import os
import json
import re
import time
import threading
from datetime import datetime
from typing import List, Dict, Any, Tuple, Optional, Callable
from concurrent.futures import ThreadPoolExecutor, as_completed

os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
from litellm import completion

sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from backend.embeddings.vector_store import (
    search_similar_chunks,
    get_all_chunks_for_doc,
    list_indexed_documents
)
from backend.rag.runtime import (
    extract_reasoning_and_content,
    normalize_litellm_model_id,
    provider_from_model,
    pack_chunks,
    parse_json_object,
    pick_best_model_from_keys,
    resolve_api_key,
    sanitize_messages_for_llm,
    RAG_MAX_TOKENS,
)

BATCHED_PAPERS_THRESHOLD = 5

# Reuse runtime's strict per-provider resolver so one provider's key never leaks to another.
_resolve_key = resolve_api_key


def _clean_markdown_section_output(text: str) -> str:
    """Strips leading duplicated H1 (#) or H2 (##) headings produced by LLMs."""
    if not text:
        return ""
    lines = text.strip().split("\n")
    while lines and (lines[0].strip().startswith("# ") or lines[0].strip().startswith("## ")):
        lines.pop(0)
    return "\n".join(lines).strip()


class _ProgressTracker:
    """Thread-safe stage tracker emitting (completed, total, label) progress updates."""

    def __init__(self, total: int, callback: Optional[Callable[[int, int, str], None]] = None) -> None:
        self.total = max(1, total)
        self.completed = 0
        self.callback = callback
        self._lock = threading.Lock()

    def advance(self, label: str, steps: int = 1) -> None:
        if not self.callback:
            return
        with self._lock:
            self.completed = min(self.total, self.completed + steps)
            try:
                self.callback(self.completed, self.total, label)
            except Exception:
                pass

    def notify(self, label: str) -> None:
        if not self.callback:
            return
        with self._lock:
            try:
                self.callback(self.completed, self.total, label)
            except Exception:
                pass


_EXCERPT_BIB_NUMBER_RE = re.compile(r"(?<![\w\)])\[(?:\d{1,3}(?:\s*[,–\-]\s*\d{1,3})*)\]")
_CHUNK_TAG_CITE_RE = re.compile(
    r"\[([^\[\]\n]+?)::p(\d+)(?:::\d+)?\]",
    re.IGNORECASE,
)


def _clean_excerpt_bibliography_numbers(text: str) -> str:
    """Strips internal paper bibliography markers (e.g. [23], [9, 14]) from PDF chunks."""
    if not text:
        return ""
    cleaned = _EXCERPT_BIB_NUMBER_RE.sub("", text)
    return re.sub(r"[ \t]{2,}", " ", cleaned).strip()


def _format_numbered_doc_map(
    target_docs: List[str],
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
) -> str:
    meta_map = papers_metadata or {}
    lines: List[str] = []
    for idx, doc in enumerate(target_docs, start=1):
        meta = meta_map.get(doc) or {}
        title = (meta.get("title") or "").strip() or os.path.splitext(doc)[0].replace("_", " ").replace("-", " ")
        authors = (meta.get("authors") or "").strip()
        year = (meta.get("year") or "").strip()
        suffix_parts = [p for p in (authors, year) if p]
        suffix = f" ({', '.join(suffix_parts)})" if suffix_parts else ""
        lines.append(f"[{idx}] {title}{suffix}")
    return "\n".join(lines)


def _build_review_context_block(
    chunks: List[Dict[str, Any]],
    target_docs: List[str],
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
    max_context_tokens: int = 4200,
) -> str:
    """Formats retrieved chunks with clean [N] source labels and no raw ::chunk_id tags."""
    if not chunks:
        return "No relevant document excerpts found."

    doc_to_idx = {doc: i for i, doc in enumerate(target_docs, start=1)}
    meta_map = papers_metadata or {}
    lines: List[str] = []
    current_tokens = 0

    for c in chunks:
        raw_content = _clean_excerpt_bibliography_numbers(c.get("content", ""))
        if not raw_content:
            continue
        doc_name = c.get("doc_name", "")
        idx = doc_to_idx.get(doc_name)
        if idx is None:
            if doc_name:
                continue
            idx = 1
        page_num = c.get("page_number", 1)
        meta = meta_map.get(doc_name) or {}
        display_title = (meta.get("title") or "").strip() or os.path.splitext(doc_name)[0].replace("_", " ")

        words = raw_content.split()
        tokens = max(1, int(len(words) * 1.33))
        if current_tokens + tokens > max_context_tokens:
            remaining = max(0, max_context_tokens - current_tokens)
            if remaining > 150:
                allowed = int(remaining / 1.33)
                trimmed = " ".join(words[:allowed]) + " ..."
                lines.append(f"--- Source [{idx}] ({display_title}), Page {page_num} ---\n{trimmed}\n")
            break

        lines.append(f"--- Source [{idx}] ({display_title}), Page {page_num} ---\n{raw_content}\n")
        current_tokens += tokens

    return "\n".join(lines) if lines else "No relevant document excerpts found."


def _sanitize_review_citations(
    text: str,
    target_docs: List[str],
) -> str:
    """Normalizes chunk tags [doc::pN::M] and removes out-of-range paper citations [>len(target_docs)]."""
    if not text:
        return ""

    doc_to_idx = {doc.lower(): i for i, doc in enumerate(target_docs, start=1)}
    stem_to_idx = {os.path.splitext(doc)[0].lower(): i for i, doc in enumerate(target_docs, start=1)}
    max_idx = max(1, len(target_docs))

    def _lookup_doc_idx(raw_doc: str) -> Optional[int]:
        key = raw_doc.strip().lower()
        if not key:
            return None
        if key in doc_to_idx:
            return doc_to_idx[key]
        stem = os.path.splitext(key)[0]
        if len(stem) >= 4 and stem in stem_to_idx:
            return stem_to_idx[stem]
        if key.endswith((".pdf", ".docx", ".txt")):
            for doc_k, i in doc_to_idx.items():
                if key in doc_k or doc_k in key:
                    return i
        return None

    # 1. Convert [doc::p33::6] into [idx, p. 33]
    def _repl_chunk_tag(match: re.Match[str]) -> str:
        raw_doc, page_num = match.group(1), match.group(2)
        idx = _lookup_doc_idx(raw_doc)
        return f"[{idx}, p. {page_num}]" if idx else ""

    cleaned = _CHUNK_TAG_CITE_RE.sub(_repl_chunk_tag, text)
    # Strip any stray ::pN::M fragments outside brackets
    cleaned = re.sub(r"::p\d+(?:::\d+)?", "", cleaned)

    # 2. Convert [filename.pdf, p. X] / [filename.pdf] and filter out-of-range [23], [65]
    def _repl_bracket(match: re.Match[str]) -> str:
        inner = match.group(1).strip()
        # Keep valid single/multi-index citations with page numbers: [1, p. X] or [1, 2, p. X]
        page_match = re.match(r"^(\d+(?:\s*,\s*\d+)*)\s*,\s*(pp?\.?\s*[\d\-–]+)$", inner, re.IGNORECASE)
        if page_match:
            nums = [int(n.strip()) for n in page_match.group(1).split(",") if n.strip().isdigit()]
            valid = sorted({n for n in nums if 1 <= n <= max_idx})
            return f"[{', '.join(str(n) for n in valid)}, {page_match.group(2)}]" if valid else ""

        # Pure numeric lists [1], [1, 2], [23], [65]
        if re.fullmatch(r"\d+(?:\s*,\s*\d+)*", inner):
            nums = [int(n.strip()) for n in inner.split(",") if n.strip().isdigit()]
            valid = sorted({n for n in nums if 1 <= n <= max_idx})
            return f"[{', '.join(str(n) for n in valid)}]" if valid else ""

        # Range like [1-3] or [10-14]
        range_match = re.fullmatch(r"(\d+)\s*[-–]\s*(\d+)", inner)
        if range_match:
            lo, hi = int(range_match.group(1)), int(range_match.group(2))
            valid = [n for n in range(lo, hi + 1) if 1 <= n <= max_idx]
            return f"[{', '.join(str(n) for n in valid)}]" if valid else ""

        # Filename inside brackets: e.g. [2504.15909v2.pdf, p. 4] or [sample.pdf]
        file_page = re.match(r"^([^,\]]+?)(?:,\s*(pp?\.?\s*[\d\-–]+))?$", inner, re.IGNORECASE)
        if file_page:
            has_ext = ".pdf" in inner.lower() or ".docx" in inner.lower()
            idx = _lookup_doc_idx(file_page.group(1))
            if idx:
                suffix = f", {file_page.group(2)}" if file_page.group(2) else ""
                return f"[{idx}{suffix}]"
            if has_ext:
                return ""

        return match.group(0)

    cleaned = re.sub(r"(?<![\w\)])\[([^\[\]\n]+)\](?!\()", _repl_bracket, cleaned)
    # Clean spacing left when phantom citations are stripped without collapsing newlines
    cleaned = re.sub(r"[ \t]+([.,;:])", r"\1", cleaned)
    cleaned = re.sub(r" {2,}", " ", cleaned)
    return cleaned.strip()


def _clean_table_cell(text: str) -> str:
    """Escapes pipes and collapses whitespace so markdown table cells do not break."""
    if not text:
        return "-"
    cleaned = str(text).replace("|", "\\|").replace("\n", " ").strip()
    return re.sub(r"\s+", " ", cleaned)


def _execute_review_call(
    prompt: str,
    model_name: str,
    custom_keys: dict | None = None,
    system_prompt: str | None = None,
    max_tokens: int = 4096,
    temperature: float = 0.2
) -> str:
    normalized_model = normalize_litellm_model_id(model_name)
    provider = provider_from_model(normalized_model)
    active_key = _resolve_key(provider, custom_keys)
    if provider != "bedrock" and not active_key:
        raise RuntimeError(
            f"No API key is configured for '{normalized_model}'. "
            "Add your key in Settings or switch to Amazon Nova Lite v1."
        )

    messages = []
    if system_prompt:
        messages.append({"role": "system", "content": system_prompt})
    messages.append({"role": "user", "content": prompt})
    sanitized_messages = sanitize_messages_for_llm(messages)

    is_bedrock = normalized_model.startswith("bedrock/")
    call_kwargs = {
        "model": normalized_model,
        "messages": sanitized_messages,
        "api_key": active_key if not is_bedrock else None,
        "max_tokens": max_tokens,
        "drop_params": True,
        "timeout": 180,  # 3 minute safety timeout to prevent hanging indefinitely on congested third-party providers
    }
    if is_bedrock:
        call_kwargs["aws_region_name"] = os.getenv("AWS_REGION_NAME", "us-east-1")
    elif provider == "routeway":
        call_kwargs["api_base"] = "https://api.routeway.ai/v1"
        sub_id = normalized_model.split("routeway/", 1)[1] if "routeway/" in normalized_model else normalized_model
        call_kwargs["model"] = f"openai/{sub_id}"

    if "gemini-3" not in normalized_model and "o1" not in normalized_model and "o3" not in normalized_model:
        call_kwargs["temperature"] = temperature

    t0 = time.time()
    try:
        res = completion(**call_kwargs)
        duration = time.time() - t0
        print(f"[Review Call Success] Model '{normalized_model}' responded in {duration:.1f}s.")
        return extract_reasoning_and_content(res).answer
    except Exception as e:
        duration = time.time() - t0
        print(f"[Review Stage Error] Call failed or timed out on '{normalized_model}' after {duration:.1f}s: {e}")
        raise RuntimeError(
            f"The selected model ({normalized_model}) is currently unavailable. "
            "Please try again in a moment or select a different model."
        ) from e


# =============================================================================
# DIRECT PIPELINE (FOR <= 5 PAPERS)
# =============================================================================

_DEFAULT_SECTION_HEADINGS = [
    "Executive Abstract & Theoretical Foundations",
    "Methodological Taxonomy & Architectural Frameworks",
    "Thematic Synthesis & Cross-Domain Comparative Analysis",
    "Empirical Benchmarks, Datasets & Quantitative Evaluation",
    "Critical Limitations, Research Gaps & Open Trajectories",
]


def _normalize_custom_headings(custom_headings: Optional[List[Any]]) -> List[Dict[str, Any]]:
    """Normalizes user section specs (plain titles or {title, subheadings} objects)."""
    if not custom_headings:
        return []
    specs: List[Dict[str, Any]] = []
    for item in custom_headings:
        if isinstance(item, str):
            title = item.strip()
            if title:
                specs.append({"title": title, "subheadings": []})
        elif isinstance(item, dict):
            title = str(item.get("title") or "").strip()
            subs = [
                str(s).strip()
                for s in (item.get("subheadings") or [])
                if isinstance(s, str) and s.strip()
            ]
            if title:
                specs.append({"title": title, "subheadings": subs})
    return specs


def _format_required_sections_block(custom_headings: Optional[List[Any]]) -> tuple[int, str]:
    specs = _normalize_custom_headings(custom_headings)
    if not specs:
        specs = [{"title": t, "subheadings": []} for t in _DEFAULT_SECTION_HEADINGS]
    lines: List[str] = []
    for idx, spec in enumerate(specs, start=1):
        lines.append(f"{idx}. {spec['title']}")
        for sub_idx, sub in enumerate(spec.get("subheadings") or [], start=1):
            lines.append(f"   {idx}.{sub_idx} {sub} (opening sub-heading; include additional sub-headings as needed)")
    return len(specs), "\n".join(lines)


def _reconcile_outline_sections(
    outline: Dict[str, Any] | None,
    custom_headings: Optional[List[Any]],
    target_docs: List[str],
) -> Dict[str, Any]:
    """Ensures every user-specified chapter and its opening sub-headings are preserved."""
    requested = _normalize_custom_headings(custom_headings)
    base_outline = outline if isinstance(outline, dict) else {}
    monograph_title = base_outline.get("monograph_title") or (
        f"Synthesis Monograph: Comparative Analysis Across {len(target_docs)} Research Papers"
    )
    if not requested:
        return base_outline

    raw_sections = base_outline.get("sections") or []
    by_title = {
        str(s.get("title", "")).strip().lower(): s
        for s in raw_sections
        if isinstance(s, dict) and s.get("title")
    }

    reconciled: List[Dict[str, Any]] = []
    for idx, spec in enumerate(requested, start=1):
        heading = spec["title"]
        subheadings = spec.get("subheadings") or []
        matched = by_title.get(heading.lower())
        if not matched and idx - 1 < len(raw_sections) and isinstance(raw_sections[idx - 1], dict):
            matched = raw_sections[idx - 1]
        keywords = (matched.get("search_keywords") if matched else None) or [heading, *subheadings]
        sub_clause = (
            f" Begin with {', '.join(subheadings)} and expand into broader relevant sub-topics."
            if subheadings
            else ""
        )
        directive = (
            (matched.get("focus_directive") if matched else None)
            or f"Synthesize evidence, methods, and findings specifically addressing '{heading}'.{sub_clause}"
        )
        reconciled.append({
            "section_number": idx,
            "title": heading,
            "focus_directive": directive,
            "search_keywords": keywords,
            "required_subheadings": subheadings,
        })

    return {
        "monograph_title": monograph_title,
        "sections": reconciled,
    }


def _build_subheading_instructions(section_meta: Dict[str, Any]) -> str:
    """Formats H3 sub-heading rules so user-specified opening sub-headings don't restrict LLM depth."""
    sec_num = section_meta.get("section_number", 1)
    required_subs = [
        str(s).strip()
        for s in (section_meta.get("required_subheadings") or [])
        if str(s).strip()
    ]
    if not required_subs:
        return (
            f"Structure this section into at least 2 to 3 explicit, numbered sub-headings using Markdown H3:\n"
            f"   - `### {sec_num}.1 <Thematic Conceptual Framework / Methodological Paradigm>`\n"
            f"   - `### {sec_num}.2 <Empirical Evidence, Quantitative Benchmarks & Mechanistic Analysis>`\n"
            f"   - `### {sec_num}.3 <Comparative Contradictions, Trade-offs & Unresolved Questions>`"
        )

    opening_lines = "\n".join(
        f"   - `### {sec_num}.{sub_idx} {sub_title}`"
        for sub_idx, sub_title in enumerate(required_subs, start=1)
    )
    next_idx = len(required_subs) + 1
    return (
        f"Begin this section with the following exact numbered Markdown H3 sub-heading(s) in order:\n"
        f"{opening_lines}\n"
        f"   After thoroughly covering those opening sub-heading(s), freely create additional numbered Markdown H3 "
        f"sub-headings (starting at `### {sec_num}.{next_idx} <Your Chosen Sub-topic>`) as needed for a complete analysis. "
        f"Do NOT restrict this section to only the listed sub-heading(s)."
    )


def _generate_editorial_outline(
    target_docs: List[str],
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None,
    custom_headings: Optional[List[str]] = None,
) -> Dict[str, Any]:
    doc_profiles = []
    for doc in target_docs:
        chunks = get_all_chunks_for_doc(doc_name=doc)
        overview_text = "\n\n".join([c.get("content", "") for c in chunks[:3]])
        doc_profiles.append(f"### Document: {doc}\n{overview_text[:1800]}")

    combined_overview = "\n\n".join(doc_profiles)
    section_count, required_sections_block = _format_required_sections_block(custom_headings)

    planner_prompt = f"""
You are the Lead Academic Editor structuring a formal Literature Review Monograph for ScholarsMate.
Analyze the provided document overviews and produce a structured JSON roadmap for a comprehensive {section_count}-section review covering ALL sections listed below.

Included Papers in Workspace:
{', '.join(target_docs)}

User Specific Research Focus:
{research_focus or 'Comprehensive comparative synthesis of methodologies, architectures, benchmarks, and critical gaps.'}

Document Overviews:
{combined_overview}

Sections Required:
{required_sections_block}

Output ONLY a valid JSON object matching this schema:
{{
  "monograph_title": "string",
  "sections": [
    {{
      "section_number": 1,
      "title": "string",
      "focus_directive": "string",
      "search_keywords": ["query 1", "query 2", "query 3"]
    }}
  ]
}}
""".strip()

    raw_json = _execute_review_call(
        prompt=planner_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        system_prompt="You output strictly valid JSON editorial plans for research literature reviews.",
        max_tokens=2048,
        temperature=0.1
    )

    try:
        parsed = parse_json_object(raw_json)
        return _reconcile_outline_sections(parsed, custom_headings, target_docs)
    except Exception:
        fallback = {
            "monograph_title": f"Retrieval-Augmented Generation & Adaptation: A Literature Review Across {len(target_docs)} Papers",
            "sections": [
                {
                    "section_number": 1,
                    "title": "Executive Abstract & Theoretical Foundations",
                    "focus_directive": "Synthesize underlying theories, conceptual origins, and problem definitions.",
                    "search_keywords": ["theoretical foundation introduction background problem formulation"]
                },
                {
                    "section_number": 2,
                    "title": "Methodological Taxonomy & Architectural Frameworks",
                    "focus_directive": "Compare system design, adaptation mechanisms, and algorithmic workflows.",
                    "search_keywords": ["methodology algorithm architecture pipeline topology"]
                },
                {
                    "section_number": 3,
                    "title": "Thematic Synthesis & Cross-Domain Comparative Analysis",
                    "focus_directive": "Contrast architectural paradigms, qualitative tradeoffs, and core capabilities.",
                    "search_keywords": ["comparative analysis trade-offs techniques mechanisms"]
                },
                {
                    "section_number": 4,
                    "title": "Empirical Benchmarks, Datasets & Quantitative Evaluation",
                    "focus_directive": "Compare experimental suites, performance metrics, and quantitative evaluation.",
                    "search_keywords": ["datasets benchmark results evaluation metrics performance"]
                },
                {
                    "section_number": 5,
                    "title": "Critical Limitations, Research Gaps & Open Trajectories",
                    "focus_directive": "Identify unaddressed vulnerabilities, scaling bottlenecks, and future research paths.",
                    "search_keywords": ["limitations error failures open problems future research"]
                }
            ]
        }
        return _reconcile_outline_sections(fallback, custom_headings, target_docs)


def _draft_section(
    section_meta: Dict[str, Any],
    target_docs: List[str],
    rolling_memory: str,
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Tuple[str, List[Dict[str, Any]]]:
    search_queries = section_meta.get("search_keywords", [section_meta.get("title", "")])
    retrieved_chunks_map = {}

    for q in search_queries:
        for doc in target_docs:
            results = search_similar_chunks(query=q, top_k=3, doc_names=[doc])
            if results and results.get("documents") and results["documents"][0]:
                for text, meta in zip(results["documents"][0], results["metadatas"][0]):
                    cid = meta.get("chunk_id", "Unknown")
                    if cid not in retrieved_chunks_map:
                        retrieved_chunks_map[cid] = {
                            "chunk_id": cid,
                            "doc_name": meta.get("source", doc),
                            "page_number": meta.get("page_number", 1),
                            "content": text
                        }

    packed_chunks = pack_chunks(list(retrieved_chunks_map.values()), max_tokens=4500)
    context_block = _build_review_context_block(packed_chunks, target_docs, papers_metadata=papers_metadata)

    numbered_doc_map = _format_numbered_doc_map(target_docs, papers_metadata)

    subheading_rules = _build_subheading_instructions(section_meta)
    draft_prompt = f"""
You are writing Section {section_meta.get('section_number', 1)}: "{section_meta.get('title', '')}" of a formal Academic Literature Review.

CORE RESEARCH FOCUS:
{research_focus or 'Comparative analysis of methodologies, architectures, benchmarks, and critical gaps.'}

PREVIOUS SECTIONS SUMMARY:
{rolling_memory or 'This is Section 1. No prior sections drafted.'}

ALLOWED CITATION SOURCES (USE ONLY NUMBERS 1 TO {len(target_docs)}):
{numbered_doc_map}

EVIDENCE FROM PAPERS:
{context_block}

SECTION DIRECTIVE:
{section_meta.get('focus_directive', 'Synthesize and contrast the evidence across papers.')}

STRICT ACADEMIC STYLING RULES:
1. Write 800-1200 words of formal academic prose with clear comparative synthesis.
2. {subheading_rules}
3. Cite sources inline ONLY using numbers from the ALLOWED CITATION SOURCES list above: `[1]`, `[2]`, `[1, p. 4]`, or `[1, 2]`. NEVER invent numbers greater than {len(target_docs)}, NEVER output chunk IDs (like `::p33::6`), and NEVER output raw `.pdf` filenames inside citations.
4. Use bold text for key terms, metrics, and mechanisms.
5. If presenting comparative properties or performance numbers, format them inside a clean Markdown table.
6. Do NOT output a top-level '# Section' or '## Section' title. Start directly with the first subsection `### {section_meta.get('section_number', 1)}.1`.
""".strip()

    section_text = _execute_review_call(
        prompt=draft_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        max_tokens=3500,
        temperature=0.2
    )

    return _sanitize_review_citations(section_text, target_docs), packed_chunks


def _generate_comparison_matrix(
    target_docs: List[str],
    model_name: str,
    custom_keys: dict | None = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
) -> str:
    doc_contexts = []
    numbered_papers = _format_numbered_doc_map(target_docs, papers_metadata)
    for idx, doc in enumerate(target_docs, 1):
        results = search_similar_chunks(query="methodology dataset baseline results limitations architecture", top_k=5, doc_names=[doc])
        texts = [_clean_excerpt_bibliography_numbers(t) for t in (results["documents"][0] if results and results.get("documents") else [])]
        title = (papers_metadata or {}).get(doc, {}).get("title") or doc
        doc_contexts.append(f"### Source [{idx}]: {title}\n" + "\n".join(texts[:4]))

    combined = "\n\n".join(doc_contexts)

    table_prompt = f"""
Generate a complete Comparative Matrix Table in Markdown format covering ALL {len(target_docs)} papers below.

ALLOWED SOURCES (1 to {len(target_docs)}):
{numbered_papers}

PAPER EXCERPTS:
{combined}

TABLE FORMAT:
| Paper / Citation | Core Methodology & Architecture | Primary Datasets / Benchmarks | Key Strengths | Critical Limitations |
| :--- | :--- | :--- | :--- | :--- |

RULES:
1. Provide exactly one complete row per paper, starting with `| **[X] Paper Title** | ...` matching 1..{len(target_docs)} above.
2. Ensure every row is closed properly.
3. Cite ONLY bracket numbers in range `1..{len(target_docs)}` (e.g. `[1, p. 4]`). Never copy internal bibliography numbers > {len(target_docs)}.
4. Output ONLY the markdown table.
""".strip()

    raw_table = _execute_review_call(
        prompt=table_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        max_tokens=3500,
        temperature=0.1
    )
    return _sanitize_review_citations(raw_table, target_docs)


def _generate_conclusion(
    target_docs: List[str],
    rolling_memory: str,
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
) -> str:
    numbered_doc_map = _format_numbered_doc_map(target_docs, papers_metadata)
    conclusion_prompt = f"""
You are writing the Integrative Conclusion & Strategic Roadmap for a literature review covering {len(target_docs)} papers.

SOURCES:
{numbered_doc_map}

SUMMARY OF REVIEW FINDINGS:
{rolling_memory}

RESEARCH FOCUS:
{research_focus or 'General comparative synthesis'}

Write a 350-450 word synthesis summarizing the state of the field, core trade-offs discovered across these papers, and 3 concrete directions for future research. Cite sources ONLY with `[1]`..`[{len(target_docs)}]` where relevant.
""".strip()

    raw_text = _execute_review_call(
        prompt=conclusion_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        max_tokens=2000,
        temperature=0.2
    )
    return _sanitize_review_citations(_clean_markdown_section_output(raw_text), target_docs)


def _generate_abstract(
    monograph_title: str,
    target_docs: List[str],
    rolling_memory: str,
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
) -> str:
    """Generates a substantive academic abstract summarizing the drafted review itself."""
    numbered_doc_map = _format_numbered_doc_map(target_docs, papers_metadata)
    abstract_prompt = f"""
Write a crisp 120-160 word academic Abstract for the following literature review:

TITLE: {monograph_title}
RESEARCH FOCUS: {research_focus or 'Comparative synthesis of architectures, methodologies, benchmarks, and research gaps.'}
PAPERS REVIEWED:
{numbered_doc_map}

SECTION FINDINGS SUMMARY:
{rolling_memory}

RULES:
- Summarize the actual scope, synthesized methodological comparisons, empirical insights, and key gaps identified across the reviewed papers.
- Do NOT say "This monograph is generated by ScholarsMate", "automated synthesis engine", or list raw filenames.
- Output ONLY the single plain-text abstract paragraph (no headings, no Markdown bullets, no citations).
""".strip()

    raw = _execute_review_call(
        prompt=abstract_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        max_tokens=400,
        temperature=0.2,
    )
    cleaned = re.sub(r"^(?:#+\s*)?abstract(?:\s*[:\-—]\s*|\s*\n+)", "", (raw or "").strip(), flags=re.IGNORECASE)
    return _sanitize_review_citations(cleaned, target_docs)


def _generate_direct_literature_review(
    target_docs: List[str],
    research_focus: str = "",
    model_name: str = "bedrock/us.amazon.nova-lite-v1:0",
    custom_keys: dict | None = None,
    custom_headings: Optional[List[Any]] = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
) -> Dict[str, Any]:
    keys = custom_keys or {}
    print(f"\n[Literature Review Studio] Synthesizing Monograph across {len(target_docs)} papers using {model_name} (Direct Path)...")

    requested_count = len(_normalize_custom_headings(custom_headings) or _DEFAULT_SECTION_HEADINGS)
    tracker = _ProgressTracker(total=requested_count + 3, callback=progress_callback)
    tracker.notify("Building literature review outline...")

    # 1. Outline & Structure
    outline = _generate_editorial_outline(
        target_docs,
        research_focus,
        model_name,
        keys,
        custom_headings=custom_headings,
    )
    monograph_title = outline.get("monograph_title", f"Systematic Literature Review: Analysis of {len(target_docs)} Papers")
    sections_plan = outline.get("sections", [])
    tracker.total = len(sections_plan) + 3
    tracker.advance(f"Outline ready ({len(sections_plan)} sections) — drafting...")

    all_used_chunks = []
    sections_results = [None] * len(sections_plan)
    matrix_table = ""

    outline_context = "Monograph Editorial Roadmap: " + "; ".join(
        [f"Section {s.get('section_number', i+1)}: {s.get('title')}" for i, s in enumerate(sections_plan)]
    )

    def draft_task(index, sec):
        sec_title = sec.get("title", f"Section {index + 1}")
        print(f"[Review Pipeline] Drafting Section {index + 1}/{len(sections_plan)}: '{sec_title}'...")
        raw_sec_text, used_chunks = _draft_section(
            section_meta=sec,
            target_docs=target_docs,
            rolling_memory=outline_context,
            research_focus=research_focus,
            model_name=model_name,
            custom_keys=keys,
            papers_metadata=papers_metadata,
        )
        clean_sec_body = _clean_markdown_section_output(raw_sec_text)
        return index, {
            "section_number": sec.get("section_number", index + 1),
            "title": sec_title,
            "content": clean_sec_body
        }, used_chunks

    def matrix_task():
        print("[Review Pipeline] Extracting Comparative Matrix Table in parallel...")
        return _generate_comparison_matrix(target_docs, model_name, keys, papers_metadata=papers_metadata)

    max_workers = min(6, len(sections_plan) + 1)
    drafted_sections_count = 0
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        future_to_type = {}
        for idx, sec in enumerate(sections_plan):
            f = executor.submit(draft_task, idx, sec)
            future_to_type[f] = ("section", idx)
        f_matrix = executor.submit(matrix_task)
        future_to_type[f_matrix] = ("matrix", None)

        for future in as_completed(future_to_type):
            task_type, idx = future_to_type[future]
            try:
                if task_type == "section":
                    sec_idx, sec_data, used_chunks = future.result()
                    sections_results[sec_idx] = sec_data
                    all_used_chunks.extend(used_chunks)
                    drafted_sections_count += 1
                    tracker.advance(f"{drafted_sections_count}/{len(sections_plan)} {sec_data['title']} done")
                elif task_type == "matrix":
                    matrix_table = future.result()
                    tracker.advance("Comparative matrix completed")
            except Exception as e:
                print(f"[Review Pipeline Warning] Parallel task ({task_type}) failed: {e}")
                tracker.advance("Section skipped due to error")

    compiled_sections = [s for s in sections_results if s is not None]

    # Build rolling memory summary across drafted sections for Abstract & Conclusion
    rolling_memory = ""
    for sec in compiled_sections:
        summary_snippet = sec["content"][:350] + "..." if len(sec["content"]) > 350 else sec["content"]
        rolling_memory += f"\n- Section {sec['section_number']} ({sec['title']}): {summary_snippet}"

    # 3. Integrative Conclusion & Real Synthesized Abstract
    print("[Review Pipeline] Generating Abstract & Integrative Conclusion...")
    conclusion_text = _generate_conclusion(
        target_docs,
        rolling_memory,
        research_focus,
        model_name,
        keys,
        papers_metadata=papers_metadata,
    )
    abstract_text = _generate_abstract(
        monograph_title,
        target_docs,
        rolling_memory,
        research_focus,
        model_name,
        keys,
        papers_metadata=papers_metadata,
    )
    tracker.advance("Abstract & conclusion completed")

    # 5. Extract Unique Document Catalog for Bibliography
    unique_sources = []
    seen = set()
    for c in all_used_chunks:
        doc = c.get("doc_name", "")
        page = c.get("page_number", 1)
        if (doc, page) not in seen and doc:
            seen.add((doc, page))
            unique_sources.append({"doc_name": doc, "page_number": page})

    for doc in target_docs:
        if not any(s["doc_name"] == doc for s in unique_sources):
            unique_sources.append({"doc_name": doc, "page_number": 1})

    return {
        "title": monograph_title,
        "abstract": abstract_text,
        "research_focus": research_focus,
        "doc_names": target_docs,
        "papers_metadata": papers_metadata or {},
        "sections": compiled_sections,
        "matrix_table": matrix_table,
        "conclusion": conclusion_text,
        "sources_used": unique_sources,
        "generated_at": datetime.utcnow().isoformat()
    }


# =============================================================================
# SMART ADAPTIVE BATCHED MAP-REDUCE PIPELINE (FOR > 5 PAPERS)
# =============================================================================

def _create_fallback_profile(doc_name: str, sample_text: str = "") -> Dict[str, Any]:
    """Generates a structured fallback profile if parsing or batch LLM extraction fails."""
    summary = sample_text[:200].replace("\n", " ") if sample_text else f"Empirical synthesis of {doc_name}."
    return {
        "doc_name": doc_name,
        "thematic_cluster": "General Methodology",
        "core_problem": f"Empirical investigation and architectural synthesis in {doc_name}.",
        "architecture_and_mechanism": summary,
        "datasets_and_benchmarks": "Standard domain benchmarks and experimental suites.",
        "key_strengths": "Novel structural formulations and empirical evaluation.",
        "critical_limitations": "Constrained evaluation scope and domain-specific scaling trade-offs."
    }


def _extract_paper_batch_profiles(
    batch_docs: List[str],
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None
) -> List[Dict[str, Any]]:
    """
    Extracts structured comparative profiles for a single batch of papers (4-5 papers).
    """
    doc_evidence_snippets = []
    doc_first_snippets = {}

    for doc in batch_docs:
        chunks = get_all_chunks_for_doc(doc_name=doc)
        intro_text = "\n".join([c.get("content", "") for c in chunks[:2]]) if chunks else ""

        results = search_similar_chunks(
            query=f"{research_focus} methodology architecture benchmark results limitations",
            top_k=2,
            doc_names=[doc]
        )
        extra_texts = results["documents"][0] if results and results.get("documents") else []
        combined_doc_text = (intro_text + "\n" + "\n".join(extra_texts))[:1800]
        doc_first_snippets[doc] = combined_doc_text
        doc_evidence_snippets.append(f"### Document: {doc}\n{combined_doc_text}")

    combined_evidence = "\n\n".join(doc_evidence_snippets)

    profiler_prompt = f"""
You are an Expert Academic Research Profiler synthesizing multi-paper corpora for ScholarsMate.
Analyze the provided excerpts for each of the {len(batch_docs)} papers below and extract a rigorous comparative profile.

RESEARCH FOCUS:
{research_focus or 'Comparative synthesis of methodologies, architectures, benchmarks, and critical gaps.'}

PAPERS AND EXCERPTS:
{combined_evidence}

Extract a profile for EACH paper. Output ONLY a valid JSON object matching this schema:
{{
  "profiles": [
    {{
      "doc_name": "exact_filename.pdf",
      "thematic_cluster": "Concise category (e.g. Adaptive RAG, Agentic Reasoning, Long-Context Retrieval, Model Distillation)",
      "core_problem": "1-2 sentences on what bottleneck or research challenge this paper addresses",
      "architecture_and_mechanism": "2-3 sentences detailing the specific architecture, algorithm, and operational mechanism",
      "datasets_and_benchmarks": "Specific datasets, benchmarks, evaluation tasks, and quantitative results",
      "key_strengths": "1-2 sentences on key technical advantages, efficiency gains, or theoretical contributions",
      "critical_limitations": "1-2 sentences on trade-offs, failure modes, computational overhead, or unaddressed gaps"
    }}
  ]
}}
""".strip()

    raw_json = _execute_review_call(
        prompt=profiler_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        system_prompt="You output strictly valid JSON research paper profiles for academic literature reviews.",
        max_tokens=3000,
        temperature=0.1
    )

    extracted_profiles = []
    try:
        parsed = parse_json_object(raw_json)
        if isinstance(parsed, dict) and "profiles" in parsed and isinstance(parsed["profiles"], list):
            extracted_profiles = parsed["profiles"]
    except Exception as e:
        print(f"[Review Batch Warning] Failed to parse batch JSON: {e}")

    profiles_by_name = {
        p.get("doc_name"): p
        for p in extracted_profiles
        if isinstance(p, dict) and p.get("doc_name")
    }

    final_batch = []
    for doc in batch_docs:
        if doc in profiles_by_name:
            final_batch.append(profiles_by_name[doc])
        else:
            final_batch.append(_create_fallback_profile(doc, doc_first_snippets.get(doc, "")))

    return final_batch


def _extract_all_profiles_in_batches(
    target_docs: List[str],
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None,
    batch_size: int = 4
) -> Dict[str, Dict[str, Any]]:
    """
    Map Stage: Divides N documents into batches of `batch_size` (4-5) and extracts
    structured paper profiles in parallel using ThreadPoolExecutor.
    """
    batches = [target_docs[i:i + batch_size] for i in range(0, len(target_docs), batch_size)]
    profiles_by_doc: Dict[str, Dict[str, Any]] = {}

    print(f"[Review Pipeline] Running parallel batched profile extraction across {len(batches)} batches for {len(target_docs)} papers...")

    max_workers = min(4, len(batches))
    if max_workers <= 1:
        for batch in batches:
            for p in _extract_paper_batch_profiles(batch, research_focus, model_name, custom_keys):
                if p.get("doc_name"):
                    profiles_by_doc[p["doc_name"]] = p
    else:
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            future_to_batch = {
                executor.submit(_extract_paper_batch_profiles, batch, research_focus, model_name, custom_keys): batch
                for batch in batches
            }
            for future in as_completed(future_to_batch):
                batch = future_to_batch[future]
                try:
                    batch_profiles = future.result()
                    for p in batch_profiles:
                        dname = p.get("doc_name")
                        if dname:
                            profiles_by_doc[dname] = p
                except Exception as exc:
                    print(f"[Review Pipeline Warning] Batch {batch} execution error: {exc}")
                    for doc in batch:
                        profiles_by_doc[doc] = _create_fallback_profile(doc)

    # Guarantee all target_docs have a profile
    for doc in target_docs:
        if doc not in profiles_by_doc:
            profiles_by_doc[doc] = _create_fallback_profile(doc)

    return profiles_by_doc


def _generate_batched_matrix_table(
    profiles_by_doc: Dict[str, Dict[str, Any]],
    target_docs: List[str],
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
) -> str:
    """
    Assembles a complete markdown comparative matrix directly from verified paper profiles.
    Guarantees 100% paper coverage with zero dropped rows or output token limit truncations.
    """
    meta_map = papers_metadata or {}
    rows = [
        "| Paper / Citation | Core Methodology & Architecture | Primary Datasets / Benchmarks | Key Strengths | Critical Limitations |",
        "| :--- | :--- | :--- | :--- | :--- |"
    ]
    for idx, doc in enumerate(target_docs, 1):
        p = profiles_by_doc.get(doc, {})
        meta = meta_map.get(doc) or {}
        display_title = _clean_table_cell((meta.get("title") or "").strip()) if (meta.get("title") or "").strip() else doc
        arch = _clean_table_cell(p.get("architecture_and_mechanism", "-"))
        bench = _clean_table_cell(p.get("datasets_and_benchmarks", "-"))
        strengths = _clean_table_cell(p.get("key_strengths", "-"))
        limits = _clean_table_cell(p.get("critical_limitations", "-"))
        rows.append(f"| **[{idx}] {display_title}** | {arch} | {bench} | {strengths} | {limits} |")

    return "\n".join(rows)


def _generate_clustered_editorial_outline(
    target_docs: List[str],
    profiles_by_doc: Dict[str, Dict[str, Any]],
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None,
    custom_headings: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    Clusters papers into thematic paradigms and generates a cohesive Monograph roadmap.
    """
    thematic_groups: Dict[str, List[str]] = {}
    for doc in target_docs:
        cluster = profiles_by_doc.get(doc, {}).get("thematic_cluster", "General Methodology")
        thematic_groups.setdefault(cluster, []).append(doc)

    cluster_summaries = []
    for cluster_name, docs_in_cluster in thematic_groups.items():
        sample_profiles = [
            f"  - {d}: {profiles_by_doc[d].get('architecture_and_mechanism', '')[:140]}"
            for d in docs_in_cluster
        ]
        cluster_summaries.append(
            f"### Cluster: {cluster_name} ({len(docs_in_cluster)} papers: {', '.join(docs_in_cluster)})\n" +
            "\n".join(sample_profiles)
        )

    taxonomy_overview = "\n\n".join(cluster_summaries)
    section_count, required_sections_block = _format_required_sections_block(custom_headings)

    outline_prompt = f"""
You are the Lead Academic Editor structuring a comprehensive Literature Review Monograph across {len(target_docs)} papers for ScholarsMate.
We have profiled and clustered the papers into the following thematic taxonomy:

THEMATIC TAXONOMY:
{taxonomy_overview}

USER RESEARCH FOCUS:
{research_focus or 'Comprehensive comparative synthesis of methodologies, architectures, benchmarks, and critical gaps.'}

Produce a structured JSON roadmap for a comprehensive {section_count}-section review covering ALL sections listed below that organizes, contrasts, and synthesizes these thematic clusters.

Sections Required:
{required_sections_block}

Output ONLY a valid JSON object matching this schema:
{{
  "monograph_title": "string",
  "sections": [
    {{
      "section_number": 1,
      "title": "string",
      "focus_directive": "string",
      "search_keywords": ["query 1", "query 2", "query 3"]
    }}
  ]
}}
""".strip()

    raw_json = _execute_review_call(
        prompt=outline_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        system_prompt="You output strictly valid JSON editorial plans for research literature reviews.",
        max_tokens=2048,
        temperature=0.1
    )

    try:
        parsed = parse_json_object(raw_json)
        return _reconcile_outline_sections(parsed, custom_headings, target_docs)
    except Exception:
        fallback = {
            "monograph_title": f"Synthesis Monograph: Comparative Analysis Across {len(target_docs)} Research Papers",
            "sections": [
                {
                    "section_number": 1,
                    "title": "Executive Abstract & Theoretical Foundations",
                    "focus_directive": "Synthesize underlying theories, conceptual origins, and problem definitions across all thematic clusters.",
                    "search_keywords": ["theoretical foundation introduction background problem formulation"]
                },
                {
                    "section_number": 2,
                    "title": "Methodological Taxonomy & Architectural Frameworks",
                    "focus_directive": "Contrast system architectures, algorithmic mechanisms, and design paradigms across the identified paper clusters.",
                    "search_keywords": ["methodology algorithm architecture pipeline topology"]
                },
                {
                    "section_number": 3,
                    "title": "Thematic Synthesis & Cross-Domain Comparative Analysis",
                    "focus_directive": "Contrast architectural paradigms, qualitative tradeoffs, and core capabilities across clusters.",
                    "search_keywords": ["comparative analysis trade-offs techniques mechanisms"]
                },
                {
                    "section_number": 4,
                    "title": "Empirical Benchmarks, Datasets & Quantitative Evaluation",
                    "focus_directive": "Compare experimental suites, datasets, performance metrics, and quantitative evaluation.",
                    "search_keywords": ["datasets benchmark results evaluation metrics performance"]
                },
                {
                    "section_number": 5,
                    "title": "Critical Limitations, Research Gaps & Open Trajectories",
                    "focus_directive": "Identify unaddressed vulnerabilities, scaling bottlenecks, and future research paths.",
                    "search_keywords": ["limitations error failures open problems future research"]
                }
            ]
        }
        return _reconcile_outline_sections(fallback, custom_headings, target_docs)


def _draft_batched_section(
    section_meta: Dict[str, Any],
    profiles_by_doc: Dict[str, Dict[str, Any]],
    target_docs: List[str],
    rolling_memory: str,
    research_focus: str,
    model_name: str,
    custom_keys: dict | None = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Tuple[str, List[Dict[str, Any]]]:
    """
    Drafts an individual literature review section by combining:
    1. High-density structured profile summaries for papers.
    2. Targeted semantic retrieval from the vector database for the section's queries.
    """
    search_queries = section_meta.get("search_keywords", [section_meta.get("title", "")])
    retrieved_chunks_map = {}

    for q in search_queries:
        results = search_similar_chunks(query=q, top_k=2, doc_names=target_docs)
        if results and results.get("documents") and results["documents"][0]:
            for text, meta in zip(results["documents"][0], results["metadatas"][0]):
                cid = meta.get("chunk_id", "Unknown")
                if cid not in retrieved_chunks_map:
                    retrieved_chunks_map[cid] = {
                        "chunk_id": cid,
                        "doc_name": meta.get("source", "Unknown"),
                        "page_number": meta.get("page_number", 1),
                        "content": text
                    }

    packed_chunks = pack_chunks(list(retrieved_chunks_map.values()), max_tokens=3500)
    context_block = _build_review_context_block(packed_chunks, target_docs, papers_metadata=papers_metadata)

    # Dense profile summary context keyed with numbered reference [i]
    dense_profiles = []
    for idx, doc in enumerate(target_docs, start=1):
        p = profiles_by_doc.get(doc, {})
        meta = (papers_metadata or {}).get(doc) or {}
        display_title = (meta.get("title") or "").strip() or doc
        dense_profiles.append(
            f"- **[{idx}] {display_title}** [{p.get('thematic_cluster', 'General')}]: "
            f"Problem: {p.get('core_problem', '')} | "
            f"Arch: {p.get('architecture_and_mechanism', '')} | "
            f"Benchmarks: {p.get('datasets_and_benchmarks', '')} | "
            f"Limits: {p.get('critical_limitations', '')}"
        )
    profile_summary_block = "\n".join(dense_profiles)

    numbered_doc_map = _format_numbered_doc_map(target_docs, papers_metadata)

    subheading_rules = _build_subheading_instructions(section_meta)
    draft_prompt = f"""
You are writing Section {section_meta.get('section_number', 1)}: "{section_meta.get('title', '')}" of a formal Academic Literature Review covering {len(target_docs)} papers.

CORE RESEARCH FOCUS:
{research_focus or 'Comparative analysis of methodologies, architectures, benchmarks, and critical gaps.'}

PREVIOUS SECTIONS SUMMARY:
{rolling_memory or 'This is Section 1. No prior sections drafted.'}

ALLOWED CITATION SOURCES (USE ONLY NUMBERS 1 TO {len(target_docs)}):
{numbered_doc_map}

STRUCTURED PAPER PROFILES (ALL {len(target_docs)} PAPERS):
{profile_summary_block}

PRIMARY RETRIEVED EXCERPTS:
{context_block}

SECTION DIRECTIVE:
{section_meta.get('focus_directive', 'Synthesize and contrast the evidence across papers.')}

STRICT ACADEMIC STYLING RULES:
1. Write 800-1200 words of formal academic prose with exhaustive comparative paragraphs.
2. Cross-reference and contrast multiple papers and thematic paradigms within every subsection.
3. {subheading_rules}
4. Cite sources inline ONLY using numbers 1 to {len(target_docs)} from ALLOWED CITATION SOURCES above: e.g. `[1]`, `[2]`, `[1, p. 4]`, or `[1, 2]`. NEVER invent numbers greater than {len(target_docs)}, NEVER output chunk IDs (like `::p33::6`), and NEVER output raw `.pdf` filenames inside citations.
5. Bold key terms, mechanisms, dataset names, and benchmark numbers.
6. If presenting comparative properties, include a Markdown table.
7. Do NOT output a top-level '# Section' or '## Section' title. Start directly with the first subsection `### {section_meta.get('section_number', 1)}.1`.
""".strip()

    section_text = _execute_review_call(
        prompt=draft_prompt,
        model_name=model_name,
        custom_keys=custom_keys,
        max_tokens=3500,
        temperature=0.2
    )

    return _sanitize_review_citations(section_text, target_docs), packed_chunks


def _generate_batched_literature_review(
    target_docs: List[str],
    research_focus: str = "",
    model_name: str = "bedrock/us.amazon.nova-lite-v1:0",
    custom_keys: dict | None = None,
    custom_headings: Optional[List[Any]] = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
) -> Dict[str, Any]:
    """
    Map-Reduce literature review pipeline for large paper sets (> 5 papers).
    """
    keys = custom_keys or {}
    print(f"\n[Literature Review Studio] Running Batched Map-Reduce Monograph Pipeline for {len(target_docs)} papers using {model_name}...")

    requested_count = len(_normalize_custom_headings(custom_headings) or _DEFAULT_SECTION_HEADINGS)
    tracker = _ProgressTracker(total=requested_count + 4, callback=progress_callback)
    tracker.notify(f"Profiling {len(target_docs)} papers...")

    # Stage 1: Parallel Batched Profiling (Map)
    profiles_by_doc = _extract_all_profiles_in_batches(
        target_docs=target_docs,
        research_focus=research_focus,
        model_name=model_name,
        custom_keys=keys,
        batch_size=4
    )
    tracker.advance(f"Profiled {len(target_docs)} papers — building outline...")

    # Stage 2: Thematic Clustering & Editorial Outline
    outline = _generate_clustered_editorial_outline(
        target_docs=target_docs,
        profiles_by_doc=profiles_by_doc,
        research_focus=research_focus,
        model_name=model_name,
        custom_keys=keys,
        custom_headings=custom_headings,
    )
    monograph_title = outline.get("monograph_title", f"Systematic Literature Review: Monograph Across {len(target_docs)} Papers")
    sections_plan = outline.get("sections", [])
    tracker.total = len(sections_plan) + 4
    tracker.advance(f"Outline ready ({len(sections_plan)} sections) — drafting...")

    all_used_chunks = []
    sections_results = [None] * len(sections_plan)

    outline_context = "Monograph Editorial Roadmap: " + "; ".join(
        [f"Section {s.get('section_number', i+1)}: {s.get('title')}" for i, s in enumerate(sections_plan)]
    )

    def batched_draft_task(index, sec):
        sec_title = sec.get("title", f"Section {index + 1}")
        print(f"[Batched Review Pipeline] Drafting Section {index + 1}/{len(sections_plan)}: '{sec_title}'...")
        raw_sec_text, used_chunks = _draft_batched_section(
            section_meta=sec,
            profiles_by_doc=profiles_by_doc,
            target_docs=target_docs,
            rolling_memory=outline_context,
            research_focus=research_focus,
            model_name=model_name,
            custom_keys=keys,
            papers_metadata=papers_metadata,
        )
        clean_sec_body = _clean_markdown_section_output(raw_sec_text)
        return index, {
            "section_number": sec.get("section_number", index + 1),
            "title": sec_title,
            "content": clean_sec_body
        }, used_chunks

    drafted_sections_count = 0
    if sections_plan:
        with ThreadPoolExecutor(max_workers=max(1, min(5, len(sections_plan)))) as executor:
            future_to_idx = {
                executor.submit(batched_draft_task, idx, sec): idx
                for idx, sec in enumerate(sections_plan)
            }
            for future in as_completed(future_to_idx):
                sec_idx = future_to_idx[future]
                try:
                    res_idx, sec_data, used_chunks = future.result()
                    sections_results[res_idx] = sec_data
                    all_used_chunks.extend(used_chunks)
                    drafted_sections_count += 1
                    tracker.advance(f"{drafted_sections_count}/{len(sections_plan)} {sec_data['title']} done")
                except Exception as e:
                    print(f"[Batched Review Pipeline Warning] Drafting Section {sec_idx + 1} failed: {e}")
                    tracker.advance(f"Section {sec_idx + 1} skipped")

    compiled_sections = [s for s in sections_results if s is not None]

    rolling_memory = ""
    for sec in compiled_sections:
        summary_snippet = sec["content"][:350] + "..." if len(sec["content"]) > 350 else sec["content"]
        rolling_memory += f"\n- Section {sec['section_number']} ({sec['title']}): {summary_snippet}"

    # Stage 4: Guaranteed Full Comparative Matrix
    print(f"[Batched Review Pipeline] Assembling Complete Matrix Table for {len(target_docs)} papers...")
    matrix_table = _sanitize_review_citations(
        _generate_batched_matrix_table(profiles_by_doc, target_docs, papers_metadata=papers_metadata),
        target_docs,
    )
    tracker.advance("Comparative matrix completed")

    # Stage 5: Abstract & Integrative Conclusion
    print("[Batched Review Pipeline] Generating Abstract & Conclusion...")
    conclusion_text = _generate_conclusion(
        target_docs,
        rolling_memory,
        research_focus,
        model_name,
        keys,
        papers_metadata=papers_metadata,
    )
    abstract_text = _generate_abstract(
        monograph_title,
        target_docs,
        rolling_memory,
        research_focus,
        model_name,
        keys,
        papers_metadata=papers_metadata,
    )
    tracker.advance("Abstract & conclusion completed")

    # Unique sources catalog
    unique_sources = []
    seen = set()
    for c in all_used_chunks:
        doc = c.get("doc_name", "")
        page = c.get("page_number", 1)
        if (doc, page) not in seen and doc:
            seen.add((doc, page))
            unique_sources.append({"doc_name": doc, "page_number": page})

    for doc in target_docs:
        if not any(s["doc_name"] == doc for s in unique_sources):
            unique_sources.append({"doc_name": doc, "page_number": 1})

    return {
        "title": monograph_title,
        "abstract": abstract_text,
        "research_focus": research_focus,
        "doc_names": target_docs,
        "papers_metadata": papers_metadata or {},
        "sections": compiled_sections,
        "matrix_table": matrix_table,
        "conclusion": conclusion_text,
        "sources_used": unique_sources,
        "generated_at": datetime.utcnow().isoformat()
    }


# =============================================================================
# MAIN DISPATCHER
# =============================================================================

def generate_literature_review(
    doc_names: List[str] | None = None,
    research_focus: str = "",
    depth: str = "detailed",
    model_name: Optional[str] = None,
    custom_keys: dict | None = None,
    custom_headings: Optional[List[Any]] = None,
    papers_metadata: Optional[Dict[str, Dict[str, Any]]] = None,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
) -> Dict[str, Any]:
    """
    Main Literature Review entrypoint.
    - If papers <= 5: executes fast direct synthesis pipeline.
    - If papers > 5: executes smart parallel batched Map-Reduce pipeline.
    """
    available_docs = list_indexed_documents()
    target_docs = [d for d in (doc_names or available_docs) if d in available_docs]

    if not target_docs:
        return {
            "error": "No indexed research papers found in workspace.",
            "content": "Please upload PDF documents before generating a literature review."
        }

    keys = custom_keys or {}
    if not model_name:
        target_model, _ = pick_best_model_from_keys(keys)
    else:
        target_model = normalize_litellm_model_id(model_name)

    if len(target_docs) <= BATCHED_PAPERS_THRESHOLD:
        return _generate_direct_literature_review(
            target_docs=target_docs,
            research_focus=research_focus,
            model_name=target_model,
            custom_keys=keys,
            custom_headings=custom_headings,
            papers_metadata=papers_metadata,
            progress_callback=progress_callback,
        )
    else:
        return _generate_batched_literature_review(
            target_docs=target_docs,
            research_focus=research_focus,
            model_name=target_model,
            custom_keys=keys,
            custom_headings=custom_headings,
            papers_metadata=papers_metadata,
            progress_callback=progress_callback,
        )
