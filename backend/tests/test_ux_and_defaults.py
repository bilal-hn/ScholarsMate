"""Unit tests for chat title extraction, Nova Lite 1 defaults, and custom review sections."""

from backend.rag.chat_title import (
    derive_chat_title_from_exchange,
    derive_concise_chat_title,
    extract_main_heading,
)
from backend.rag.literature_review import _reconcile_outline_sections
from backend.rag.runtime import pick_best_model_from_keys, pick_brain_extraction_model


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
        "Introduction & Background",
        "Transformer Foundations",
        "Methodological Comparison",
        "Key Findings & Analysis",
        "Critical Gaps & Limitations",
        "Conclusion & Future Directions",
    ]
    reconciled = _reconcile_outline_sections(outline, headings, ["a.pdf"])
    assert [s["title"] for s in reconciled["sections"]] == headings
    assert len(reconciled["sections"]) == 6
