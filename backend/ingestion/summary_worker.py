# backend/ingestion/summary_worker.py

import os
import re
import asyncio
from typing import List, Dict, Any, Optional
from backend.embeddings.vector_store import get_all_chunks_for_doc, search_similar_chunks
from backend.db.document_service import save_cached_document_summary
from backend.rag.runtime import extract_reasoning_and_content, pick_best_model_from_keys, provider_from_model
from backend.rag.retriever import build_context_block
from litellm import completion


_INLINE_CITATION_RE = re.compile(
    r"\s*\[[^\]\n]*(?:\bp\.?\s*\d+|\bpp\.?\s*\d+-\d+|\.pdf)[^\]\n]*\]",
    re.IGNORECASE,
)


def _clean_summary_output(text: str) -> str:
    """Strips any stray inline page/document citations from generated executive summaries."""
    if not text:
        return ""
    cleaned = _INLINE_CITATION_RE.sub("", text)
    # Remove any accidental top-level "# Adaptive Summary..." banner line
    lines = cleaned.splitlines()
    if lines and lines[0].strip().lower().startswith("# adaptive summary"):
        lines = lines[1:]
    cleaned = "\n".join(lines).strip()
    return re.sub(r"\n{3,}", "\n\n", cleaned)


def _extract_landmark_chunks(doc_name: str) -> List[Dict[str, Any]]:
    """Samples key structural landmarks: Intro/Abstract, Methods, Results, Limitations."""
    all_chunks = get_all_chunks_for_doc(doc_name=doc_name)
    if not all_chunks:
        return []

    if len(all_chunks) <= 6:
        return all_chunks

    sampled_chunks = []
    # 1. Beginning chunks (Abstract, Intro, Problem Statement)
    sampled_chunks.extend(all_chunks[:2])

    # 2. Targeted semantic samples for Methodology & Results
    probes = [
        "methodology architecture dataset",
        "empirical results performance benchmark",
        "limitations open research"
    ]
    for query in probes:
        res = search_similar_chunks(query=query, top_k=2, doc_names=[doc_name])
        if res and res.get("documents") and res["documents"][0]:
            for text, meta in zip(res["documents"][0], res["metadatas"][0]):
                chunk_obj = {
                    "chunk_id": meta.get("chunk_id", "Unknown"),
                    "doc_name": meta.get("source", doc_name),
                    "page_number": meta.get("page_number", 1),
                    "content": text
                }
                if not any(c["chunk_id"] == chunk_obj["chunk_id"] for c in sampled_chunks):
                    sampled_chunks.append(chunk_obj)

    # 3. Final chunk (Conclusion)
    if all_chunks[-1] not in sampled_chunks:
        sampled_chunks.append(all_chunks[-1])

    return sampled_chunks


def generate_and_cache_summary_sync(doc_name: str, custom_keys: Optional[dict] = None):
    """Generates and caches a clean executive summary using Nova Lite 1 by default."""
    model_name, api_key = pick_best_model_from_keys(custom_keys)
    print(f"[Summary Worker] Generating background summary for '{doc_name}' using {model_name}...")

    sampled_chunks = _extract_landmark_chunks(doc_name)
    if not sampled_chunks:
        print(f"[Summary Worker] No chunks found for '{doc_name}'. Aborting.")
        return

    context_block = build_context_block(sampled_chunks)

    prompt = f"""
You are creating a clear, concise executive summary for the document: "{doc_name}".

SOURCE EXCERPTS:
{context_block}

INSTRUCTIONS:
1. Document-Type Awareness:
   - Adapt naturally to what the document actually is (research paper, textbook, technical report, etc.).
   - Never fabricate mathematical formulas or benchmark tables not present in the source excerpts.

2. Clean Format (No Citations):
   - Organize cleanly using concise Markdown `##` headings such as `## Overview`, `## Key Concepts`, `## Key Findings`, and `## Limitations`.
   - Use crisp bullet points and short paragraphs.
   - Do NOT include inline citations, bracket references, page numbers, or filenames (for example, do NOT write `[{doc_name}, p.1]` or `[1]`).
""".strip()

    try:
        is_bedrock = provider_from_model(model_name) == "bedrock"
        call_kwargs = {
            "model": model_name,
            "messages": [{"role": "user", "content": prompt}],
            "api_key": None if is_bedrock else api_key,
            "max_tokens": 2500,
            "drop_params": True,
        }
        if is_bedrock:
            call_kwargs["aws_region_name"] = os.getenv("AWS_REGION_NAME", "us-east-1")
        else:
            call_kwargs["reasoning_effort"] = "none"

        res = completion(**call_kwargs)
        summary_content = _clean_summary_output(extract_reasoning_and_content(res).answer)
        if summary_content:
            save_cached_document_summary(doc_name, summary_content)
            print(f"[Summary Worker] Successfully cached summary for '{doc_name}' via {model_name}.")
        return summary_content
    except Exception as e:
        print(f"[Summary Worker Error] Failed to generate summary for '{doc_name}' via {model_name}: {e}")


async def trigger_async_summary_generation(doc_name: str, custom_keys: Optional[dict] = None):
    """Dispatches background summary task to the thread executor without blocking the upload response."""
    loop = asyncio.get_running_loop()
    loop.run_in_executor(None, generate_and_cache_summary_sync, doc_name, custom_keys)
