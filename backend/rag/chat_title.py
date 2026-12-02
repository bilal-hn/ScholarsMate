"""Topic-focused chat title extraction from assistant headings and user queries."""
from __future__ import annotations

import re

_QUERY_INTRO_PREFIX_RE = re.compile(
    r"^(?:"
    r"(?:hi|hello|hey)[\s,!.]*"
    r"|(?:i\s*(?:'m|am)\s+(?:a|an)\b[^.?!;\n]*?(?:\band\b[^.?!;\n]*?)?(?:[.?!;]|\bso\b|\bto\s+start\s+off\b))"
    r"|(?:using\s+this\s+(?:book|paper|pdf|document|file)\s*,?\s*(?:i\s+(?:need|want)\s+to\b[^.?!;\n]*?[.?!;]\s*)?)"
    r"|(?:to\s+start\s+off\s*,?\s*)"
    r"|(?:can|could|would)\s+you\s+(?:please\s+)?(?:tell\s+me\s+(?:about|how|what|why)|explain(?:\s+to\s+me)?|summarize|describe|help\s+me\s+understand)\s+"
    r"|(?:please\s+)?(?:tell\s+me\s+(?:about|the)|explain(?:\s+to\s+me)?|what\s+(?:is|are)\s+(?:the\s+)?|how\s+(?:do|does|can|to)\s+(?:i\s+)?)"
    r")+",
    re.IGNORECASE,
)

_TITLE_STOPWORDS = frozenset({
    "i", "me", "my", "we", "our", "you", "your", "a", "an", "the", "in", "on", "at",
    "to", "for", "of", "from", "by", "with", "is", "are", "was", "were", "be", "been",
    "can", "could", "would", "should", "will", "do", "does", "did", "have", "has",
    "this", "that", "these", "those", "please", "about", "need", "want", "understand",
    "basic", "basics", "concept", "concepts", "working", "workings", "start", "off",
})

_GENERIC_HEADINGS = frozenset({
    "abstract",
    "background",
    "conclusion",
    "conclusions",
    "introduction",
    "key concepts",
    "key takeaways",
    "overview",
    "references",
    "sources",
    "summary",
    "table of contents",
})

_MINOR_TITLE_WORDS = frozenset({
    "a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or",
    "the", "to", "via", "with",
})

_KNOWN_ACRONYMS = frozenset({
    "AI", "API", "APIs", "CNN", "CPU", "DNA", "GPU", "LLM", "LLMs", "ML", "NLP",
    "OCR", "PDF", "RAG", "RL", "RNN", "SQL", "UI", "UX", "VRAM",
})

_ALLCAPS_ACRONYM_SUFFIX_RE = re.compile(r"\s*\([A-Z0-9-]{2,8}\)\s*$")


def _smart_title_case(raw: str) -> str:
    """Normalizes heading capitalization while preserving well-known technical acronyms."""
    cleaned = re.sub(r"^\d+(?:\.\d+)*[.):]\s*", "", raw.strip())
    cleaned = cleaned.strip("*_`#: ").rstrip(":")
    cleaned = _ALLCAPS_ACRONYM_SUFFIX_RE.sub("", cleaned).strip()
    words = [w for w in cleaned.split() if w]
    if not words:
        return ""

    is_all_upper = cleaned == cleaned.upper() and any(c.isalpha() for c in cleaned)
    formatted: list[str] = []
    for idx, word in enumerate(words):
        upper = word.upper()
        if upper in _KNOWN_ACRONYMS:
            formatted.append(upper)
            continue
        if not is_all_upper and len(word) <= 6 and word.isupper():
            formatted.append(word)
            continue
        lower = word.lower()
        if idx > 0 and idx < len(words) - 1 and lower in _MINOR_TITLE_WORDS:
            formatted.append(lower)
        else:
            formatted.append(lower.capitalize() if is_all_upper or word.islower() else word)
    return " ".join(formatted)


def _is_usable_heading(candidate: str) -> bool:
    if not candidate or len(candidate) < 4 or len(candidate) > 80:
        return False
    lower = candidate.lower().strip()
    if lower in _GENERIC_HEADINGS:
        return False
    if candidate.endswith(("?", "!", ".", ";")):
        return False
    return len(candidate.split()) >= 2


def extract_main_heading(answer: str) -> str | None:
    """Extracts the primary topic heading from a Markdown or plain-text LLM response."""
    if not answer or not answer.strip():
        return None

    lines = [ln.strip() for ln in answer.splitlines()[:35]]

    # Pass 1: Markdown headings (# / ## / ###) or standalone bold headings (**Heading**)
    for line in lines:
        if not line:
            continue
        md_match = re.match(r"^#{1,3}\s+(.+)$", line)
        if md_match:
            title = _smart_title_case(md_match.group(1))
            if _is_usable_heading(title):
                return title[:52].rstrip()

        bold_match = re.match(r"^\*\*([^*]{4,85})\*\*:?$", line)
        if bold_match:
            title = _smart_title_case(bold_match.group(1))
            if _is_usable_heading(title):
                return title[:52].rstrip()

    # Pass 2: Standalone ALL-CAPS section heading (e.g. "UNDERSTANDING LARGE LANGUAGE MODELS (LLMS)")
    for idx, line in enumerate(lines):
        if not line or len(line) > 85 or len(line.split()) < 2:
            continue
        if line == line.upper() and sum(c.isalpha() for c in line) >= 6:
            prev_blank = idx == 0 or not lines[idx - 1]
            next_blank = idx + 1 >= len(lines) or not lines[idx + 1]
            if prev_blank or next_blank:
                title = _smart_title_case(line)
                if _is_usable_heading(title):
                    return title[:52].rstrip()

    return None


def derive_concise_chat_title(query: str) -> str:
    """Derives a short, topic-focused chat title from the user's opening query."""
    text = (query or "").strip()
    if not text:
        return "New Research Chat"

    # If the user introduced themselves first, prefer the final sentence/clause containing the actual question
    sentences = [s.strip() for s in re.split(r"(?<=[.?!])\s+", text) if s.strip()]
    focus = sentences[-1] if len(sentences) > 1 and len(sentences[-1].split()) >= 3 else text

    cleaned = _QUERY_INTRO_PREFIX_RE.sub("", focus).strip()
    cleaned = re.sub(r"[?!.,;:\"'`]+$", "", cleaned).strip()
    tokens = [t for t in re.split(r"\s+", cleaned) if t]
    keywords = [t for t in tokens if t.lower().strip("?!.,;:") not in _TITLE_STOPWORDS]
    chosen = (keywords or tokens)[:4]
    if not chosen:
        return text[:42].strip() or "New Research Chat"

    formatted = [
        t if (t.isupper() and len(t) <= 6) or any(c.isdigit() for c in t) else t.capitalize()
        for t in chosen
    ]
    return " ".join(formatted)[:48]


def derive_chat_title_from_exchange(query: str, answer: str | None) -> str:
    """Uses the main heading from the LLM response when present, otherwise a concise query title."""
    heading = extract_main_heading(answer or "")
    if heading:
        return heading
    return derive_concise_chat_title(query)
