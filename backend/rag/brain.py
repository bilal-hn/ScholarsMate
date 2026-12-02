"""Autonomous Brain memory engine: extracts durable global & local facts and retrieves relevant context via RAG."""
from __future__ import annotations

import logging
import math
import re
from difflib import SequenceMatcher
from typing import Optional, Dict, List, Tuple
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.session import SessionLocal
from backend.db import crud
from backend.rag.runtime import (
    parse_json_object,
    extract_reasoning_and_content,
    pick_brain_extraction_model,
)

logger = logging.getLogger("scholarsmate.brain")

# ---------------------------------------------------------------------------
# Prompt: used for periodic batch consolidation (every 5 turns)
# ---------------------------------------------------------------------------
BRAIN_BATCH_EXTRACTION_PROMPT = """You are the Memory Consolidation Engine for ScholarsMate.
Analyze the following multi-turn research conversation window and extract 0 to 3 DURABLE, concise takeaways formatted as user-session bullets.

Classify each takeaway into one of two scopes:
- "global": ONLY enduring user identity, academic background, long-term project/FYP role, formatting/citation preferences, or persistent cross-chat rules explicitly stated about the USER (e.g. "User is a final-year BSCS student building ScholarsMate, a RAG-based FYP.", "User prefers concise bulleted summaries and IEEE citations."). NEVER put general textbook explanations, domain definitions, paper concepts, or topic Q&A summaries into "global".
- "chat": User questions paired with key takeaways, concepts learned, architectural decisions, paper findings, or constraints discussed in THIS conversation (e.g. "User asked about RAG fundamentals — main focus was chunking and vector retrieval.", "User explored transformer self-attention and LLM pretraining.", "Selected ResNet-50 as baseline architecture."). When in doubt between "global" and "chat", choose "chat".

Writing Style Rules:
- Write 1 concise sentence per memory describing what the user shared, asked, or decided (never paste raw textbook definitions or repetitive boilerplate).
- Avoid duplicating or lightly rewording any memory already listed below under Existing Verified Memories.

Recent Dialogue:
{formatted_dialogue}

Existing Verified Memories (do NOT repeat or lightly rephrase these):
{existing_thoughts}

Instructions:
- Only extract lasting, durable facts. Discard greetings, filler, or one-off pleasantries.
- If a new memory clearly UPDATES an existing one, include the updated version — the system will supersede the old one automatically.
- If no durable facts appear in this window, return {{"memories": []}}.
- Output MUST be valid JSON:
{{
  "memories": [
    {{
      "thought": "User asked about RAG fundamentals — focused on chunking and hybrid retrieval.",
      "scope": "chat",
      "category": "insight"
    }}
  ]
}}
Valid scopes: "global", "chat".
Valid categories: "decision", "finding", "constraint", "milestone", "preference", "insight", "directive".
"""

# Categories recognized for memory injection
_VALID_BLUEPRINT_CATEGORIES = {
    "decision", "finding", "constraint", "milestone", "preference", "insight", "directive", "profile"
}

_STOPWORDS = frozenset({
    "the", "a", "an", "and", "or", "for", "to", "of", "in", "on", "with", "is", "are", "was", "were", "it", "this", "that",
    "user", "asked", "about", "using", "based"
})

_GLOBAL_USER_ANCHOR_RE = re.compile(
    r"\b(user is|user's (?:fyp|project|research|background|role|goal)|student|fyp|final[- ]year|bscs|mscs|phd|prefers?|preference|citation|always|never|working on|building|research focus)\b",
    re.I,
)
_CHAT_SESSION_TOPIC_RE = re.compile(
    r"\b(user asked|asked about|in this (?:chat|session)|overview of|basic working)\b",
    re.I,
)


def _enforce_memory_scope(thought: str, raw_scope: Optional[str]) -> str:
    """Keep general concept/interaction summaries in 'chat'; allow 'global' only for user profile/preferences."""
    scope = (raw_scope or "chat").lower().strip()
    if scope != "global":
        return "chat"
    if _CHAT_SESSION_TOPIC_RE.search(thought):
        return "chat"
    if not _GLOBAL_USER_ANCHOR_RE.search(thought):
        return "chat"
    return "global"


def _content_tokens(text: str) -> set[str]:
    return {
        tok for tok in re.findall(r"[a-z0-9]{3,}", text.lower())
        if tok not in _STOPWORDS
    }


def _is_similar(a: str, b: str, threshold: float = 0.72) -> bool:
    """Returns True if two memory strings are semantically close (>= threshold or high token overlap)."""
    if SequenceMatcher(None, a.lower(), b.lower()).ratio() >= threshold:
        return True
    toks_a = _content_tokens(a)
    toks_b = _content_tokens(b)
    if len(toks_a) >= 4 and len(toks_b) >= 4:
        union = toks_a | toks_b
        if union and (len(toks_a & toks_b) / len(union)) >= 0.65:
            return True
    return False


def _cosine_similarity(vec_a: List[float], vec_b: List[float]) -> float:
    dot = sum(x * y for x, y in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(x * x for x in vec_a))
    norm_b = math.sqrt(sum(y * y for y in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _lexical_similarity(query: str, text: str) -> float:
    q_tokens = {t for t in re.findall(r"[a-z0-9]+", query.lower()) if t not in _STOPWORDS and len(t) > 2}
    t_tokens = {t for t in re.findall(r"[a-z0-9]+", text.lower()) if t not in _STOPWORDS and len(t) > 2}
    if not q_tokens or not t_tokens:
        return 0.0
    return len(q_tokens & t_tokens) / math.sqrt(len(q_tokens) * len(t_tokens))


def _rank_memories_by_query(query: str, memories: List) -> List[Tuple[float, object]]:
    """Scores memories against `query` using the shared embedding model, with lexical fallback."""
    if not memories or not query or not query.strip():
        return [(1.0, m) for m in memories]

    texts = [m.thought for m in memories if m.thought]
    if not texts:
        return []

    try:
        from backend.embeddings.vector_store import get_embedding_fn
        embed_fn = get_embedding_fn()
        vectors = embed_fn([query] + texts)
        q_vec = list(vectors[0])
        scored = []
        idx = 1
        for m in memories:
            if not m.thought:
                continue
            score = _cosine_similarity(q_vec, list(vectors[idx]))
            scored.append((score, m))
            idx += 1
        scored.sort(key=lambda pair: pair[0], reverse=True)
        return scored
    except Exception as e:
        logger.debug(f"Memory embedding fallback to lexical match: {e}")
        scored = [(_lexical_similarity(query, m.thought or ""), m) for m in memories if m.thought]
        scored.sort(key=lambda pair: pair[0], reverse=True)
        return scored


async def build_brain_context(
    db: AsyncSession,
    user_id: str,
    workspace_id: Optional[str] = None,
    session_id: Optional[str] = None,
    query: Optional[str] = None,
) -> str:
    """
    Retrieves active global (long-term), local (current chat), and relevant cross-chat
    memories using semantic RAG ranking when `query` is provided.
    Returns an empty string when no relevant memories exist.
    """
    if not user_id:
        return ""

    try:
        if query and query.strip():
            # Fetch across all user memories so global + local + cross-chat context pulling all work
            memories = await crud.get_brain_memories(db, user_id=user_id, active_only=True)
        else:
            memories = await crud.get_brain_memories(
                db,
                user_id=user_id,
                workspace_id=workspace_id,
                session_id=session_id,
                active_only=True,
            )
    except Exception as e:
        logger.warning(f"Failed to fetch brain memories for user {user_id}: {e}")
        return ""

    if not memories:
        return ""

    if not query or not query.strip():
        session_specific = [m for m in memories if m.session_id == session_id and m.is_active]
        target_memories = session_specific if session_specific else [
            m for m in memories
            if m.is_active and (m.category in _VALID_BLUEPRINT_CATEGORIES or m.scope in ("workspace", "global", "chat"))
        ]
        if not target_memories:
            return ""
        lines = [f"- [{m.category.capitalize() if m.category else 'Note'}] {m.thought}" for m in target_memories[:5]]
        return "<workspace_blueprint>\n" + "\n".join(lines) + "\n</workspace_blueprint>"

    # Partition into Global (long-term), Local (this chat), and Cross-chat (other chats)
    global_mems = [m for m in memories if m.is_active and m.scope == "global"]
    local_mems = [m for m in memories if m.is_active and session_id and m.session_id == session_id and m.scope != "global"]
    cross_mems = [
        m for m in memories
        if m.is_active and m.scope != "global" and (not session_id or m.session_id != session_id)
    ]

    selected = []
    seen_ids = set()

    def _pick(pool, limit: int, min_score: float, tag_prefix: str):
        ranked = _rank_memories_by_query(query, pool)
        picked = 0
        for score, mem in ranked:
            if mem.id in seen_ids:
                continue
            if score < min_score and picked > 0:
                continue
            if score < min_score and tag_prefix == "Cross-Chat":
                continue
            seen_ids.add(mem.id)
            cat = mem.category.capitalize() if mem.category else "Note"
            selected.append(f"- [{tag_prefix} · {cat}] {mem.thought}")
            picked += 1
            if picked >= limit:
                break

    _pick(local_mems, limit=3, min_score=0.15, tag_prefix="Local")
    _pick(global_mems, limit=2, min_score=0.18, tag_prefix="Global")
    _pick(cross_mems, limit=2, min_score=0.25, tag_prefix="Cross-Chat")

    if not selected:
        return ""

    return "<workspace_blueprint>\n" + "\n".join(selected[:6]) + "\n</workspace_blueprint>"


async def consolidate_batch_memories_async(
    user_id: str,
    session_id: Optional[str],
    dialogue_window: List[Dict],
    model_name: Optional[str] = None,
    custom_keys: Optional[Dict[str, str]] = None,
    workspace_id: Optional[str] = None
):
    """
    Periodic background worker: extracts durable memories from a multi-turn
    conversation window and persists them with category-scoped superseding.

    Called from main.py at turn 3, then every 5 turns — NOT after every query.
    Always routes to the cheapest available model (pick_brain_extraction_model).
    """
    if not user_id or not dialogue_window:
        return

    from backend.rag.generator import _execute_completion_with_fallback

    try:
        # 1. Format the dialogue window into a readable block
        formatted_lines = []
        for msg in dialogue_window:
            sender = msg.get("sender", "user")
            text = (msg.get("text") or "").strip()
            if not text:
                continue
            role_label = "User" if sender == "user" else "Assistant"
            # Truncate individual turns to keep prompt compact
            formatted_lines.append(f"[{role_label}]: {text[:600]}")
        formatted_dialogue = "\n".join(formatted_lines)

        if not formatted_dialogue.strip():
            return

        # 2. Fetch existing active memories across global + current chat/workspace for dedup
        async with SessionLocal() as db:
            current_existing = await crud.get_brain_memories(
                db, user_id=user_id, workspace_id=workspace_id, session_id=session_id, active_only=True
            )
            existing_list = [
                f"- {m.thought} (scope: {m.scope}, category: {m.category})"
                for m in current_existing[:25]
            ]
            existing_str = "\n".join(existing_list) if existing_list else "None yet."

            # 3. Build extraction prompt and call the light model
            formatted_prompt = BRAIN_BATCH_EXTRACTION_PROMPT.format(
                formatted_dialogue=formatted_dialogue,
                existing_thoughts=existing_str,
            )
            messages = [
                {"role": "system", "content": "You are a precise JSON memory extraction sub-routine."},
                {"role": "user", "content": formatted_prompt},
            ]

            target_model, _ = pick_brain_extraction_model(custom_keys, requested_model=model_name)

            raw_response = _execute_completion_with_fallback(
                model_name=target_model,
                messages=messages,
                custom_keys=custom_keys or {},
                temperature=0.0,
                max_tokens=512,
            )

            extracted_obj = extract_reasoning_and_content(raw_response)
            try:
                parsed = parse_json_object(extracted_obj.answer)
            except Exception:
                return

            if not parsed or not isinstance(parsed.get("memories"), list):
                return

            new_memories = parsed.get("memories", [])
            if not new_memories:
                return

            # 4. Persist with deterministic scope enforcement + deduplication
            for mem in new_memories:
                thought = mem.get("thought", "").strip()
                if not thought or len(thought) < 6:
                    continue

                scope = _enforce_memory_scope(thought, mem.get("scope"))
                target_session_id = None if scope == "global" else session_id
                target_workspace_id = None if scope == "global" else workspace_id

                category = mem.get("category", "decision").lower()
                if category not in ("decision", "finding", "constraint", "milestone", "preference", "insight", "directive"):
                    category = "decision"

                # Check exact duplicate first (fast path)
                existing_thoughts_lower = {m.thought.lower().strip() for m in current_existing}
                if thought.lower() in existing_thoughts_lower:
                    continue

                # Global memories dedup across all categories; chat/workspace memories dedup within same category
                candidates = (
                    [m for m in current_existing if m.scope == "global"]
                    if scope == "global"
                    else [m for m in current_existing if m.scope in ("chat", "workspace") and m.category == category]
                )
                superseded = False
                for existing_mem in candidates:
                    if _is_similar(thought, existing_mem.thought):
                        await crud.update_brain_memory(
                            db=db,
                            memory_id=existing_mem.id,
                            user_id=user_id,
                            thought=thought,
                            category=category,
                            is_active=True,
                        )
                        old_thought = existing_mem.thought
                        existing_mem.thought = thought
                        existing_mem.category = category
                        logger.info(
                            f"[Brain] Updated {scope} memory for {user_id}: [{category}] "
                            f"'{old_thought}' → '{thought}'"
                        )
                        superseded = True
                        break

                if not superseded:
                    created_mem = await crud.add_brain_memory(
                        db=db,
                        user_id=user_id,
                        thought=thought,
                        scope=scope,
                        category=category,
                        workspace_id=target_workspace_id,
                        session_id=target_session_id,
                        is_active=True,
                    )
                    current_existing.append(created_mem)
                    logger.info(
                        f"[Brain] Learned new {scope} memory for {user_id}: [{category}] {thought}"
                    )

    except Exception as e:
        logger.warning(f"Brain batch consolidation error: {e}")
