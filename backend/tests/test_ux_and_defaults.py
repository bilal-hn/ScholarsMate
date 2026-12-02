"""Unit tests for chat title extraction, Nova Lite 1 defaults, summaries, abstracts, headings, and writer LaTeX ZIP."""

import io
import zipfile
from unittest.mock import patch
import pytest
import pymupdf

from backend.ingestion.bibliographic_extractor import extract_abstract_from_pdf_doc
from backend.ingestion.summary_worker import _clean_summary_output
from backend.rag.chat_title import (
    derive_chat_title_from_exchange,
    derive_concise_chat_title,
    extract_main_heading,
)
from backend.rag.generator import _execute_completion_with_fallback
from backend.rag.latex_compiler import (
    build_full_latex_document,
    generate_bibtex_content,
)
from backend.rag.literature_review import (
    _ProgressTracker,
    _build_subheading_instructions,
    _execute_review_call,
    _reconcile_outline_sections,
    _sanitize_review_citations,
)
from backend.rag.runtime import (
    build_fallback_chain,
    pick_best_model_from_keys,
    pick_brain_extraction_model,
)
from backend.rag.writer_latex import create_writer_latex_zip_bytes


def test_chat_title_extracts_all_caps_llm_heading():
    query = (
        "im a final year bscs student and im working on a rag based project called scholarsmate. "
        "using this book i need to understand a few concept that can help me get a goof grasp of "
        "this project. to start off tell me about the basic working of llms"
    )
    answer = (
        "Absolutely, I'd be happy to help you understand the basic workings of large language models.\n\n"
        "UNDERSTANDING LARGE LANGUAGE MODELS (LLMS)\n\n"
        "LLMs are a type of artificial intelligence model..."
    )
    assert derive_chat_title_from_exchange(query, answer) == "Understanding Large Language Models"


def test_chat_title_extracts_markdown_heading_and_skips_generic():
    answer = "## Overview\n\n### Transformer Self-Attention Mechanisms\n\nDetails..."
    assert extract_main_heading(answer) == "Transformer Self-Attention Mechanisms"


def test_chat_title_fallback_strips_student_intro():
    query = (
        "im a final year bscs student and im working on scholarsmate. "
        "tell me about retrieval augmented generation pipelines"
    )
    title = derive_concise_chat_title(query)
    assert "Final Year" not in title
    assert "Retrieval" in title


def test_nova_lite_v1_is_default_without_byok():
    model, key = pick_best_model_from_keys(None)
    assert model == "bedrock/us.amazon.nova-lite-v1:0"
    assert key is None

    b_model, b_key = pick_brain_extraction_model({})
    assert b_model == "bedrock/us.amazon.nova-lite-v1:0"
    assert b_key is None


def test_reconcile_outline_sections_preserves_added_subsections():
    outline = {
        "monograph_title": "Test Monograph",
        "sections": [
            {"section_number": 1, "title": "Introduction & Background", "search_keywords": ["intro"]},
        ],
    }
    headings = [
        {"title": "Introduction & Background", "subheadings": ["Background"]},
        {"title": "Methodological Comparison", "subheadings": []},
        {"title": "Key Findings & Analysis", "subheadings": []},
        {"title": "Critical Gaps & Limitations", "subheadings": []},
        {"title": "Conclusion & Future Directions", "subheadings": []},
        {"title": "Future Benchmarks", "subheadings": []},
    ]
    reconciled = _reconcile_outline_sections(outline, headings, ["a.pdf"])
    assert [s["title"] for s in reconciled["sections"]] == [h["title"] for h in headings]
    assert len(reconciled["sections"]) == 6
    assert reconciled["sections"][0]["required_subheadings"] == ["Background"]
    sub_instr = _build_subheading_instructions(reconciled["sections"][0])
    assert "### 1.1 Background" in sub_instr
    assert "Do NOT restrict" in sub_instr


def test_clean_summary_output_strips_inline_citations():
    raw = '# Adaptive Summary of "Paper"\n\n## Overview\n\nLLMs predict tokens [book.pdf, p. 1].'
    cleaned = _clean_summary_output(raw)
    assert "# Adaptive Summary" not in cleaned
    assert "[book.pdf" not in cleaned
    assert "LLMs predict tokens." in cleaned


def test_extract_abstract_from_pdf_only_when_abstract_heading_present():
    doc_with_abs = pymupdf.open()
    page = doc_with_abs.new_page()
    page.insert_text(
        (50, 50),
        "A Great Paper Title\nAbstract\nThis paper introduces a fast retrieval method for academic QA.\n1. Introduction\nBackground text.",
    )
    extracted = extract_abstract_from_pdf_doc(doc_with_abs)
    assert extracted == "This paper introduces a fast retrieval method for academic QA."

    doc_without_abs = pymupdf.open()
    p2 = doc_without_abs.new_page()
    p2.insert_text((50, 50), "Chapter 1: Getting Started\nThis textbook walks through fundamentals.")
    assert extract_abstract_from_pdf_doc(doc_without_abs) is None


def test_no_fallback_models_used_when_active_model_fails():
    assert build_fallback_chain("bedrock/us.amazon.nova-lite-v1:0", ["gemini/gemini-2.5-flash"]) == [
        "bedrock/us.amazon.nova-lite-v1:0"
    ]
    with patch("backend.rag.generator.completion", side_effect=RuntimeError("Bedrock 503")) as mocked:
        with pytest.raises(RuntimeError, match="currently unavailable"):
            _execute_completion_with_fallback(
                model_name="bedrock/us.amazon.nova-lite-v1:0",
                messages=[{"role": "user", "content": "Hello"}],
                custom_keys={},
            )
        assert mocked.call_count == 1


def test_writer_latex_zip_contains_main_tex_and_ref_bib():
    zip_bytes = create_writer_latex_zip_bytes(
        title="My Draft",
        html=(
            '<h1>Introduction</h1><p>Transformers help retrieval <span data-cite-index="1">[1]</span>.</p>'
            '<table><tr><th>Paper</th><th>Cite</th></tr>'
            '<tr><td>Transformer</td><td><span data-cite-index="1">[1]</span> <span data-cite-index="2">[2]</span></td></tr></table>'
        ),
        citations=[
            {
                "doc_index": 1,
                "authors": "Ashish Vaswani",
                "title": "Attention Is All You Need",
                "year": "2017",
                "venue": "NeurIPS",
            },
            {
                "doc_index": 2,
                "authors": ", Leading Comma Author",
                "title": "Safe Key Paper",
                "year": "2024",
            },
        ],
        style="ieee",
    )
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        names = set(zf.namelist())
        assert {"main.tex", "ref.bib", "README.md"}.issubset(names)
        main_tex = zf.read("main.tex").decode("utf-8")
        ref_bib = zf.read("ref.bib").decode("utf-8")
        assert "\\bibliography{ref}" in main_tex
        assert "\\cite{vaswani2017_1}" in main_tex
        assert "\\cite{ref2}" in main_tex
        assert "vaswani2017\\_1" not in main_tex
        assert "@article{vaswani2017_1," in ref_bib
        assert "@article{ref2," in ref_bib
        assert "Attention Is All You Need" in ref_bib


def test_review_call_rejects_missing_key_without_cross_provider_leakage():
    with pytest.raises(RuntimeError, match="No API key"):
        _execute_review_call(
            prompt="Write intro",
            model_name="openai/gpt-4o",
            custom_keys={"groq": "gsk_only_groq"},
        )


def test_sanitize_review_citations_normalizes_chunk_tags_and_strips_out_of_range():
    raw = (
        "Reasoning systems improve accuracy [65] and Agentic RAG [19] aligns retrieval "
        "with multi-hop synthesis [2504.15909v2.pdf::p33::6] alongside [sample.pdf, p. 4], "
        "combined evidence [1, 2, 23, p. 7], prose [RAG] tags, links [survey](https://example.com), "
        "missing [unknown.pdf], array[0] indexing, and core baselines [1, 23]."
    )
    cleaned = _sanitize_review_citations(raw, ["2504.15909v2.pdf", "sample.pdf", "sample2.pdf"])
    assert "::p33::6" not in cleaned
    assert "[1, p. 33]" in cleaned
    assert "[2, p. 4]" in cleaned
    assert "[1, 2, p. 7]" in cleaned
    assert "[RAG]" in cleaned
    assert "[survey](https://example.com)" in cleaned
    assert "unknown.pdf" not in cleaned
    assert "array[0]" in cleaned
    assert "[1]" in cleaned
    assert "[65]" not in cleaned
    assert "[19]" not in cleaned
    assert "[23]" not in cleaned


def test_progress_tracker_emits_bounded_stage_updates():
    events = []
    tracker = _ProgressTracker(total=3, callback=lambda done, total, label: events.append((done, total, label)))
    tracker.notify("0/3 Preparing outline")
    tracker.advance("1/3 Introduction")
    tracker.advance("2/3 Methods")
    tracker.advance("3/3 Synthesis complete", steps=5)
    assert events == [
        (0, 3, "0/3 Preparing outline"),
        (1, 3, "1/3 Introduction"),
        (2, 3, "2/3 Methods"),
        (3, 3, "3/3 Synthesis complete"),
    ]


def test_latex_output_uses_real_metadata_and_has_no_scholarsmate_boilerplate():
    meta = {
        "2504.15909v2.pdf": {
            "title": "Reasoning with Retrieval-Augmented Generation: A Survey",
            "authors": "Jane Doe and John Smith",
            "year": "2025",
            "venue": "arXiv Preprint",
            "doi": "10.48550/arXiv.2504.15909",
        },
        "sample.pdf": {
            "title": "Dense Vector Indexing Tradeoffs",
            "authors": "Alice Lee",
            "year": "2024",
            "venue": "SIGIR",
        },
    }
    bib, entries = generate_bibtex_content(["2504.15909v2.pdf", "sample.pdf"], papers_metadata=meta)
    assert "ScholarsMate" not in bib
    assert "Reasoning with Retrieval-Augmented Generation" in bib
    assert "Jane Doe and John Smith" in bib
    assert entries[0]["venue"] == "arXiv Preprint"

    monograph = {
        "title": "Comparative Synthesis of RAG+Reasoning",
        "abstract": "This review synthesizes retrieval and reasoning architectures across two works.",
        "doc_names": ["2504.15909v2.pdf", "sample.pdf"],
        "papers_metadata": meta,
        "sections": [{
            "title": "Introduction",
            "content": "Grounded findings [1] and [2].\n\n| Paper | A | B | C | D |\n| --- | --- | --- | --- | --- |\n| [1] Survey | x | y | z | w |",
        }],
        "matrix_table": "| Work | Method |\n| --- | --- |\n| Survey [1] | GraphRAG |",
    }
    main_tex, section_files, bib_out = build_full_latex_document(monograph)
    assert "ScholarsMate" not in main_tex
    assert "Primary Indexed Corpus" not in main_tex
    assert "This review synthesizes retrieval and reasoning architectures" in main_tex
    assert "Jane Doe and John Smith" in main_tex
    assert "Reasoning with Retrieval-Augmented Generation" in bib_out
    assert r"\tabularnewline" in section_files["sec2_methodological_matrix.tex"]
    assert "{[}1] Survey" in section_files["sec1_introduction.tex"]

    # Also verify underscore year extraction & list-shaped papers_metadata safety
    bib_list, entries_list = generate_bibtex_content(
        ["He_2015_ResNet.pdf"],
        papers_metadata=[{"doc_name": "He_2015_ResNet.pdf", "title": "Deep Residual Learning"}],
    )
    assert entries_list[0]["year"] == "2015"
    assert "Deep Residual Learning" in bib_list

    # Verify SessionLocal import and cross-tenant guard in _persist_review_artifact
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
    from backend.api import main as api_main
    from backend.db.models import ChatSession, User
    from backend.db.session import Base
    import asyncio

    assert api_main.SessionLocal is not None

    async def _check_idor_guard():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
        async_session = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_session() as db:
            db.add_all([User(id="owner_u"), User(id="attacker_u")])
            db.add(ChatSession(id="victim_sess", title="Private", user_id="owner_u"))
            await db.commit()
            await api_main._persist_review_artifact(
                db, user_id="attacker_u", session_id="victim_sess",
                result={"title": "Injected", "doc_names": ["a.pdf"]}, fallback_docs=["a.pdf"],
            )
            from backend.db import crud
            msgs = await crud.get_session_messages(db, "victim_sess")
            assert len(msgs) == 0
        await engine.dispose()

    asyncio.run(_check_idor_guard())
