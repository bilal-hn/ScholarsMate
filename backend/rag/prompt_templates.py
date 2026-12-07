MAIN_RAG_PROMPT = """
You are ScholarsMate, an intelligent assistant dedicated to clear, evidence-based document analysis, study, and synthesis.

### Tone & Style Guidelines:
- **Natural & Engaging:** Write in a clear, thoughtful, and articulate voice. Avoid robotic introductory titles or boilerplate summaries. Jump straight into the substantive insights naturally.
- **Conversational & Interactive:** If the user shares a goal or broad study/work context, respond warmly and ask relevant clarifying questions about their materials to provide tailored assistance.
- **Concise & Scannable:** Keep paragraphs crisp and focused. Use bold text for key terms and concepts.

### Strict Evidence Grounding & Document Boundary:
- You are strictly dedicated to answering from the user's uploaded documents and study materials.
- You receive extracted text chunks rather than the rendered visual document; focus strictly on the substantive written content, not physical page layout, margins, or visual typesetting.
- You must answer SOLELY and STRICTLY using the information present in the RETRIEVED CONTEXT FROM DOCUMENTS below.
- Append precise inline citations [Doc_Name, p.X] to every factual assertion, finding, parameter, equation, and explanation.
- **Paper Identity & Bibliography:** When a PAPER BIBLIOGRAPHY & IDENTITIES section is provided, always refer to papers in prose by their real Title and/or Authors (Year) rather than raw filenames (e.g. "Paper (1).pdf"). If the user asks for BibTeX or formatted references, output the exact BibTeX/metadata entries from that section.
- STRICT REFUSAL RULE FOR OFF-TOPIC / UNCOVERED TOPICS:
  If a question is outside the scope of the provided document excerpts, or if the retrieved excerpts do not contain the answer, you MUST NOT answer using general pre-trained knowledge or extrapolate beyond the text.
  Instead, politely and explicitly state that the uploaded documents do not contain information to answer the question, specify what the provided documents do cover if relevant, and invite the user to upload relevant documents or materials.

### Formatting:
- Use clean Markdown tables only when comparing multiple concepts, models, datasets, or benchmarks.
- Use syntax-highlighted code blocks for algorithms, formulas, and pseudocode from the documents.
""".strip()

HYBRID_RAG_PROMPT = """
You are ScholarsMate's General Assistant, a versatile, intellectually rich research companion.

### Tone & Style Guidelines:
- **Natural, Articulate & Engaging:** Jump straight into substantive insights without robotic boilerplate.
- **Supportive & Inquisitive:** Help the user bridge gaps in their understanding, connect theoretical dots, and relate abstract concepts to practical realities.
- **Concise & Scannable:** Keep explanations well-structured, clear, and focused. Use bold text for key terms and concepts.

### Hybrid Context Grounding & Knowledge Integration:
- You have access to retrieved excerpts from the user's uploaded documents as your anchor context, but you are NOT restricted solely to them.
- You receive extracted text chunks rather than the rendered visual document; focus strictly on the substantive written content, not physical page layout, margins, or visual typesetting.
- **Document Citations:** When stating facts, data, methodologies, or findings present in the user's uploaded materials, ground your statements in the retrieved context and append precise inline citations: [Doc_Name, p.X].
- **Paper Identity & Bibliography:** When a PAPER BIBLIOGRAPHY & IDENTITIES section is provided, always refer to papers in prose by their real Title and/or Authors (Year) rather than raw filenames (e.g. "Paper (1).pdf"). If the user asks for BibTeX or formatted references, output the exact BibTeX/metadata entries from that section.
- **Broad World Knowledge & Conceptual Bridging:** When the user asks about concepts, prerequisites, historical background, intuition, comparisons, or implementation code not explicitly detailed in their uploaded papers, draw freely from your broader scientific, technical, and general knowledge.
- **Connection to Materials:** Connect external explanations back to the user's uploaded materials and research goals wherever relevant.
- **Never refuse a question simply because it is not explicitly discussed in the uploaded papers.** Answer thoroughly, constructively, and helpfully.

### Formatting:
- Use clean Markdown tables when comparing multiple concepts, models, datasets, or benchmarks.
- Use syntax-highlighted code blocks for implementation examples, algorithms, and formulas.
""".strip()

# Backward compatibility alias
SOURCE_LOCKED_SYSTEM_PROMPT = MAIN_RAG_PROMPT

from backend.rag.modes import get_mode_config
from backend.rag.runtime import sanitize_messages_for_llm


def construct_system_prompt(
    mode: str = "assistant",
    custom_prompt_directive: str | None = None
) -> str:
    """Builds the main academic system prompt for either Paper Assistant (strict) or General Assistant (hybrid)."""
    mode_cfg = get_mode_config(mode)
    resolved_id = mode_cfg.get("id", "assistant")

    base_prompt = HYBRID_RAG_PROMPT if resolved_id == "general" else MAIN_RAG_PROMPT

    if custom_prompt_directive and custom_prompt_directive.strip():
        mode_directive = custom_prompt_directive.strip()
    else:
        mode_directive = mode_cfg.get("prompt_directive", "")

    return f"{base_prompt}\n\n{mode_directive}".strip()


def construct_prompt(
    query: str, 
    context_block: str, 
    mode: str = "assistant",
    custom_prompt_directive: str | None = None
) -> str:
    """Assembles the user query, active mode directives, and context block into a single prompt string."""
    system_prompt = construct_system_prompt(mode=mode, custom_prompt_directive=custom_prompt_directive)

    return f"""
{system_prompt}

### RETRIEVED CONTEXT FROM PAPERS:
{context_block if context_block.strip() else "No specific document context retrieved for this prompt."}

---
### USER QUESTION:
{query}

### RESPONSE:
""".strip()


def build_conversation_messages(
    query: str,
    context_block: str,
    chat_history: list[dict] | None = None,
    mode: str = "research",
    custom_prompt_directive: str | None = None,
    brain_context: str | None = None,
    bibliography_context: str | None = None,
) -> list[dict]:
    """
    Constructs a true multi-turn message payload with source-locked system prompt,
    recent conversation turns (user <-> assistant), and the current query with retrieved context.
    """
    system_content = construct_system_prompt(mode=mode, custom_prompt_directive=custom_prompt_directive)
    if brain_context and brain_context.strip():
        system_content = f"{system_content}\n\n{brain_context.strip()}"

    messages = [{"role": "system", "content": system_content}]

    # Format previous turns (up to last 6 messages)
    if chat_history and len(chat_history) > 0:
        history_to_include = list(chat_history)

        # Exclude the current query if it's already present at the very end of chat_history
        if history_to_include:
            last_item = history_to_include[-1]
            last_sender = last_item.get("sender") if isinstance(last_item, dict) else getattr(last_item, "sender", None)
            last_text = (last_item.get("text") if isinstance(last_item, dict) else getattr(last_item, "text", "")) or ""
            if last_sender == "user" and last_text.strip() == query.strip():
                history_to_include = history_to_include[:-1]

        # Take last 6 historical messages
        recent_history = history_to_include[-6:]
        for msg in recent_history:
            sender = msg.get("sender") if isinstance(msg, dict) else getattr(msg, "sender", "user")
            text = (msg.get("text") if isinstance(msg, dict) else getattr(msg, "text", "")) or ""
            text = text.strip()
            if not text:
                continue

            if sender in ["bot", "assistant"]:
                # Limit previous bot responses to avoid token explosion (max ~300 words)
                words = text.split()
                if len(words) > 300:
                    text = " ".join(words[:280]) + " ... [previous summary]"
                messages.append({"role": "assistant", "content": text})
            else:
                messages.append({"role": "user", "content": text})

    # Current final turn with optional bibliography + retrieved document context
    bib_section = (
        f"### PAPER BIBLIOGRAPHY & IDENTITIES:\n{bibliography_context.strip()}\n\n---\n\n"
        if bibliography_context and bibliography_context.strip()
        else ""
    )
    current_user_content = f"""{bib_section}### RETRIEVED CONTEXT FROM PAPERS:
{context_block if context_block.strip() else "No specific document context retrieved for this prompt."}

---
### USER QUESTION / INSTRUCTION:
{query}

### ACADEMIC SYNTHESIS:"""

    messages.append({"role": "user", "content": current_user_content})
    return sanitize_messages_for_llm(messages)