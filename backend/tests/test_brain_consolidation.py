import pytest
from unittest.mock import patch
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from backend.db.session import Base
from backend.db.models import User, ChatSession, Workspace, BrainMemory
from backend.db import crud
from backend.rag.brain import _enforce_memory_scope, build_brain_context, consolidate_batch_memories_async

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"

@pytest.mark.anyio
async def test_brain_consolidation_and_context_pull():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async_session = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    user_id = "test_user_hypertrophy"
    workspace_id = "ws_hypertrophy_001"
    session_1 = "session_chat_1"
    session_2 = "session_chat_2"

    async with async_session() as db:
        user = User(id=user_id, email="hypertrophy@example.com")
        db.add(user)
        ws = Workspace(id=workspace_id, name="Muscle Hypertrophy Research", user_id=user_id)
        db.add(ws)
        s1 = ChatSession(id=session_1, title="Chat 1 - Hypertrophy Mechanisms", user_id=user_id, workspace_id=workspace_id)
        s2 = ChatSession(id=session_2, title="Chat 2 - Followup Study", user_id=user_id, workspace_id=workspace_id)
        db.add_all([s1, s2])
        await db.commit()

    # The 4-turn dialogue from user's transcript
    dialogue = [
        {"sender": "user", "text": "hello what is muscle hyperthrophy?"},
        {"sender": "assistant", "text": "I can only answer questions grounded in your uploaded documents..."},
        {"sender": "user", "text": "what are the papers about?"},
        {"sender": "assistant", "text": "Your active workspace currently contains 3 document(s)..."},
        {"sender": "user", "text": "summarise all three papers"},
        {"sender": "assistant", "text": "I can only answer questions grounded in your uploaded documents..."},
        {"sender": "user", "text": "what is hyperthropy?"},
        {"sender": "assistant", "text": "Molecular Mechanisms of Skeletal Muscle Hypertrophy [Schiaffino et al., 2020]... Titin kinase domain and muscle LIM protein mediate muscle growth."},
    ]

    mock_llm_json = """{
      "memories": [
        {
          "thought": "Skeletal muscle hypertrophy is driven by mechanical overload and hormonal influences like androgens [Schiaffino et al., 2020]",
          "scope": "workspace",
          "category": "finding"
        },
        {
          "thought": "Titin kinase domain and muscle LIM protein mediate muscle growth and homeostasis",
          "scope": "workspace",
          "category": "finding"
        }
      ]
    }"""

    class MockCompletion:
        class Choice:
            class Message:
                content = mock_llm_json
            message = Message()
        choices = [Choice()]

    with patch("backend.rag.generator._execute_completion_with_fallback", return_value=MockCompletion()), \
         patch("backend.rag.brain.SessionLocal", async_session):
        await consolidate_batch_memories_async(
            user_id=user_id,
            session_id=session_1,
            dialogue_window=dialogue,
            model_name="openrouter/qwen/qwen-2.5-72b-instruct",
            custom_keys={"openrouter": "sk-test-mock-key"},
            workspace_id=workspace_id
        )

    # Verify memories were persisted
    async with async_session() as db:
        memories = await crud.get_brain_memories(db, user_id=user_id, workspace_id=workspace_id)
        assert len(memories) == 2
        thoughts = [m.thought for m in memories]
        assert any("Skeletal muscle hypertrophy" in t for t in thoughts)
        assert any("Titin kinase" in t for t in thoughts)

        # Verify context points can be discovered from Chat 2
        context_points = await crud.get_workspace_context_points(
            db,
            workspace_id=workspace_id,
            exclude_session_id=session_2,
            user_id=user_id
        )
        assert len(context_points) == 2
        assert context_points[0]["session_title"] == "Chat 1 - Hypertrophy Mechanisms"

        # Import them into Chat 2 (simulating user selecting them or importing in New Chat)
        cp_ids = [cp["id"] for cp in context_points]
        await crud.import_context_points(
            db,
            target_session_id=session_2,
            memory_ids=cp_ids,
            user_id=user_id
        )

        # Verify Chat 2 now has the workspace blueprint context injected!
        c2_context = await build_brain_context(db, user_id=user_id, workspace_id=workspace_id, session_id=session_2)
        assert "<workspace_blueprint>" in c2_context
        assert "Skeletal muscle hypertrophy" in c2_context
        assert "Titin kinase" in c2_context

        # Verify already-imported points are not offered again for Chat 2
        remaining_points = await crud.get_workspace_context_points(
            db,
            workspace_id=workspace_id,
            exclude_session_id=session_2,
            user_id=user_id,
        )
        assert remaining_points == []

    await engine.dispose()


@pytest.mark.anyio
async def test_brain_rag_pulls_relevant_global_and_cross_chat_memories():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async_session = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    user_id = "test_rag_user"
    s_other = "chat_other"
    s_cur = "chat_current"

    async with async_session() as db:
        db.add(User(id=user_id, email="rag@example.com"))
        db.add_all([
            ChatSession(id=s_other, title="Other Chat", user_id=user_id),
            ChatSession(id=s_cur, title="Current Chat", user_id=user_id),
        ])
        await db.commit()

        await crud.add_brain_memory(
            db, user_id=user_id, thought="Prefers IEEE citations and concise bulleted summaries",
            scope="global", category="preference", is_active=True,
        )
        await crud.add_brain_memory(
            db, user_id=user_id, thought="Selected ResNet-50 baseline for chest X-ray classification",
            scope="chat", category="decision", session_id=s_other, is_active=True,
        )
        await crud.add_brain_memory(
            db, user_id=user_id, thought="Using PostgreSQL for billing ledger storage",
            scope="chat", category="decision", session_id=s_other, is_active=True,
        )
        await crud.add_brain_memory(
            db, user_id=user_id, thought="Evaluating batch size 32 on validation split",
            scope="chat", category="decision", session_id=s_cur, is_active=True,
        )

        ctx = await build_brain_context(
            db,
            user_id=user_id,
            session_id=s_cur,
            query="How should we tune ResNet-50 batch size and format IEEE citations?",
        )
        assert "<workspace_blueprint>" in ctx
        assert "Evaluating batch size 32" in ctx  # local
        assert "ResNet-50 baseline" in ctx  # cross-chat pulled via RAG
        assert "IEEE citations" in ctx  # global
        assert "PostgreSQL for billing" not in ctx  # unrelated cross-chat excluded

    await engine.dispose()


def test_enforce_memory_scope_keeps_topics_in_chat_and_profile_in_global():
    assert _enforce_memory_scope(
        "User is a final-year BSCS student working on ScholarsMate, a RAG FYP.", "global"
    ) == "global"
    assert _enforce_memory_scope(
        "User prefers concise bullet points in every session.", "global"
    ) == "global"
    assert _enforce_memory_scope(
        "User selected ResNet-50 as baseline architecture.", "global"
    ) == "chat"
    assert _enforce_memory_scope(
        "RAG combines dense retrieval with generative LLMs to reduce hallucinations.", "global"
    ) == "chat"
    assert _enforce_memory_scope(
        "User asked about RAG fundamentals — main focus was chunking strategies.", "global"
    ) == "chat"


@pytest.mark.anyio
async def test_brain_consolidation_dedups_global_memories_across_categories():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async_session = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    user_id = "test_dedup_user"
    s1 = "chat_1"
    s2 = "chat_2"

    async with async_session() as db:
        db.add(User(id=user_id, email="dedup@example.com"))
        db.add_all([
            ChatSession(id=s1, title="Chat 1", user_id=user_id),
            ChatSession(id=s2, title="Chat 2", user_id=user_id),
        ])
        await db.commit()
        await crud.add_brain_memory(
            db,
            user_id=user_id,
            thought="User is a final-year BSCS student building ScholarsMate, a RAG-based FYP.",
            scope="global",
            category="insight",
            is_active=True,
        )

    mock_json = """{
      "memories": [
        {
          "thought": "Final-year BSCS student building ScholarsMate, a RAG-based FYP",
          "scope": "global",
          "category": "preference"
        },
        {
          "thought": "User asked about LLM transformer pretraining — focused on attention mechanisms.",
          "scope": "global",
          "category": "finding"
        }
      ]
    }"""

    class MockResp:
        class Choice:
            class Msg:
                content = mock_json
            message = Msg()
        choices = [Choice()]

    with patch("backend.rag.generator._execute_completion_with_fallback", return_value=MockResp()), \
         patch("backend.rag.brain.SessionLocal", async_session):
        await consolidate_batch_memories_async(
            user_id=user_id,
            session_id=s2,
            dialogue_window=[
                {"sender": "user", "text": "I'm a final year BSCS student working on ScholarsMate. Tell me about transformers."},
                {"sender": "assistant", "text": "Transformers use self-attention."},
            ],
            model_name="bedrock/us.amazon.nova-lite-v1:0",
            custom_keys={},
        )

    async with async_session() as db:
        globals_only = await crud.get_brain_memories(db, user_id=user_id, scope="global", active_only=True)
        chats_only = await crud.get_brain_memories(db, user_id=user_id, scope="chat", session_id=s2, active_only=True)
        assert len(globals_only) == 1
        assert len(chats_only) == 1
        assert "transformer pretraining" in chats_only[0].thought

    await engine.dispose()
