import os
import re
import unicodedata
from pathlib import Path
from typing import Optional, Dict, Any
import pymupdf
from backend.ingestion.identifier_resolver import detect_identifiers_in_text

# In-memory LRU-like cache for bibliographic metadata per file path
_METADATA_CACHE: Dict[str, Dict[str, Any]] = {}


def clean_text(text: str) -> str:
    """Normalizes Unicode ligatures (e.g. \ufb01 -> fi), strips whitespace and control characters."""
    if not text:
        return ""
    normalized = unicodedata.normalize("NFKD", text)
    cleaned = "".join(c for c in normalized if unicodedata.category(c) != "Cc" or c in "\n\t")
    return " ".join(cleaned.split())


def clean_title_from_filename(filename: str) -> str:
    """Fallback: converts filename like 'lecture_04_transformers.pdf' to 'Lecture 04 Transformers'."""
    name_without_ext = re.sub(r"\.[^.]+$", "", filename)
    name_spaced = re.sub(r"[-_]+", " ", name_without_ext)
    return " ".join(word.capitalize() for word in name_spaced.split())


_ABSTRACT_START_RE = re.compile(
    r"^\s*(?:abstract|a\s+b\s+s\s+t\s+r\s+a\s+c\s+t)\b\s*[:.\-—]?\s*(.*)$",
    re.IGNORECASE,
)
_ABSTRACT_END_RE = re.compile(
    r"^\s*(?:"
    r"(?:keywords?|key\s+words|index\s+terms|ccs\s+concepts|acm\s+reference\s+format)\b"
    r"|(?:1\s*\.?\s+|i\s*\.?\s+)?(?:introduction|background|overview|related\s+work)\b\s*$"
    r"|(?:\d+\.|[IVX]+\.)\s+[A-Z]"
    r")",
    re.IGNORECASE,
)


def extract_abstract_from_pdf_doc(doc: pymupdf.Document) -> Optional[str]:
    """Extracts verbatim text beneath an explicit Abstract heading on early PDF pages, or None."""
    if not doc or len(doc) == 0:
        return None

    lines: list[str] = []
    for page_idx in range(min(2, len(doc))):
        try:
            lines.extend((doc[page_idx].get_text("text") or "").splitlines())
        except Exception:
            continue

    capturing = False
    collected: list[str] = []
    for raw_line in lines:
        line = clean_text(raw_line)
        if not capturing:
            match = _ABSTRACT_START_RE.match(line)
            if match:
                capturing = True
                inline_rest = match.group(1).strip()
                if inline_rest:
                    collected.append(inline_rest)
            continue

        if not line:
            if collected:
                # Allow a single internal blank line if abstract wraps across columns/blocks
                collected.append("")
            continue
        if _ABSTRACT_END_RE.match(line):
            break
        collected.append(line)
        if sum(len(x) for x in collected) > 2600:
            break

    if not collected:
        return None

    joined = " ".join(part for part in collected if part).strip()
    joined = re.sub(r"-\s+", "", joined)
    joined = re.sub(r"\s+", " ", joined).strip()
    return joined if len(joined) >= 40 else None


def extract_year_from_text(text: str) -> Optional[str]:
    """Finds a plausible 4-digit publication year (1970 - 2030)."""
    matches = re.findall(r"\b(19[7-9]\d|20[0-3]\d)\b", text)
    if matches:
        return matches[0]
    return None


def extract_bibliographic_metadata(pdf_path: str) -> Dict[str, Any]:
    """
    Extracts bibliographic metadata (Title, Authors, Year, Formatted Citation) from a PDF
    using a 3-Tier graceful degradation strategy:
    
    Tier 1: True Academic Paper (Extracted Authors, Title, Year)
    Tier 2: General Document / Report (Title / Heading, Year, Filename)
    Tier 3: Raw File Fallback (Cleaned Filename)
    """
    path_str = str(Path(pdf_path).resolve())
    if path_str in _METADATA_CACHE:
        return _METADATA_CACHE[path_str]

    filename = os.path.basename(pdf_path)
    fallback_title = clean_title_from_filename(filename)

    if not os.path.exists(pdf_path):
        result = {
            "doc_name": filename,
            "title": fallback_title,
            "authors": None,
            "year": None,
            "formatted_citation": f'Document: "{fallback_title}" ({filename})',
            "tier": 3
        }
        _METADATA_CACHE[path_str] = result
        return result

    try:
        doc = pymupdf.open(pdf_path)
    except Exception as e:
        print(f"[BibliographicExtractor] Failed to open PDF {pdf_path}: {e}")
        result = {
            "doc_name": filename,
            "title": fallback_title,
            "authors": None,
            "year": None,
            "formatted_citation": f'Document: "{fallback_title}" ({filename})',
            "tier": 3
        }
        _METADATA_CACHE[path_str] = result
        return result

    meta = doc.metadata or {}
    
    # 1. Extract Year
    year = None
    c_date = meta.get("creationDate", "") or meta.get("modDate", "")
    m_year = re.search(r"(?:19|20)\d{2}", c_date)
    if m_year:
        year = m_year.group(0)

    # 2. Extract Title from PDF Metadata
    raw_title = clean_text(meta.get("title", ""))
    title = None
    if (
        raw_title
        and len(raw_title) > 3
        and not raw_title.lower().endswith(".pdf")
        and "untitled" not in raw_title.lower()
        and not raw_title.startswith(("Microsoft", "LaTeX", "TeX", "Adobe", "Word"))
    ):
        title = raw_title

    # 3. Extract Author from PDF Metadata
    raw_author = clean_text(meta.get("author", ""))
    authors = None
    if (
        raw_author
        and len(raw_author) > 2
        and "tex" not in raw_author.lower()
        and "latex" not in raw_author.lower()
        and not raw_author.startswith(("Microsoft", "Adobe", "User", "Admin"))
    ):
        authors = raw_author

    # 4. Layout-Aware Page 1 Inspection (Font Size & Visual Hierarchy)
    if len(doc) > 0:
        try:
            page_dict = doc[0].get_text("dict")
            spans = []
            for b in page_dict.get("blocks", []):
                if b.get("type") == 0:
                    for l in b.get("lines", []):
                        for s in l.get("spans", []):
                            t = clean_text(s.get("text", ""))
                            if t and len(t) > 1:
                                spans.append((s.get("size", 0), t, s.get("flags", 0)))

            if spans:
                max_size = max(s[0] for s in spans)
                if not title and max_size > 11:
                    title_spans = [
                        s[1] for s in spans 
                        if s[0] >= max_size - 1.5 
                        and not s[1].lower().startswith(("arxiv", "proceedings", "volume", "issue", "journal of", "http"))
                    ]
                    candidate = " ".join(title_spans).strip()
                    if len(candidate) > 4:
                        title = candidate

                if not authors:
                    for s in spans:
                        txt = s[1]
                        if (
                            re.search(r"^[A-Z][a-z]+(\s+[A-Z][a-z]+)+", txt)
                            and len(txt.split()) <= 6
                            and not any(
                                bad in txt.lower() 
                                for bad in [
                                    "abstract", "introduction", "university", "department", 
                                    "institute", "springer", "elsevier", "proceedings", 
                                    "figure", "table", "available", "copyright", "received", 
                                    "accepted", "published", "school", "college", "faculty"
                                ]
                            )
                        ):
                            authors = txt
                            break

                if not year:
                    full_p1 = " ".join(s[1] for s in spans)
                    year = extract_year_from_text(full_p1)

        except Exception as e:
            print(f"[BibliographicExtractor] Page 1 inspection error: {e}")

    # 5. Detect DOI, arXiv Identifiers, and explicit Abstract section
    doi_fn, arxiv_fn = detect_identifiers_in_text(filename)
    doi = doi_fn
    arxiv_id = arxiv_fn
    abstract = extract_abstract_from_pdf_doc(doc)
    if len(doc) > 0:
        try:
            pages_text = doc[0].get_text()
            if len(doc) > 1:
                pages_text += "\n" + doc[1].get_text()
            d_p, a_p = detect_identifiers_in_text(pages_text)
            doi = d_p or doi
            arxiv_id = a_p or arxiv_id
        except Exception:
            pass

    doc.close()

    if not title:
        title = fallback_title

    # De-duplicate authors when identical to or overlapping with title or filename
    if authors and title:
        norm_authors = re.sub(r'[^a-z0-9]', '', authors.lower())
        norm_title = re.sub(r'[^a-z0-9]', '', title.lower())
        norm_fallback = re.sub(r'[^a-z0-9]', '', fallback_title.lower())
        
        if (
            norm_authors == norm_title 
            or norm_authors in norm_title 
            or norm_title in norm_authors 
            or norm_authors == norm_fallback 
            or norm_authors in norm_fallback
        ):
            # If the title was an acronym or short journal (e.g. IJSER) and authors was the real title
            if len(norm_title) <= 6 and len(norm_authors) > 8:
                title = authors
            authors = None

    tier = 3
    if authors and year:
        tier = 1
        formatted_citation = f'{authors} ({year}). "{title}"'
    elif year:
        tier = 2
        formatted_citation = f'"{title}" ({year})'
    elif title != fallback_title:
        tier = 2
        formatted_citation = f'"{title}" ({filename})'
    else:
        tier = 3
        formatted_citation = f'Document: {filename}'

    result = {
        "doc_name": filename,
        "title": title,
        "authors": authors,
        "year": year,
        "doi": doi,
        "arxiv_id": arxiv_id,
        "abstract": abstract,
        "formatted_citation": formatted_citation,
        "tier": tier
    }

    _METADATA_CACHE[path_str] = result
    return result
