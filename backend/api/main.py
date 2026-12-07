import sys
import os
import time
import shutil
import hashlib
import httpx
import uuid
import json
import re
import asyncio
import logging
from datetime import datetime
from pathlib import Path
from typing import List, Optional, Dict, Any
from contextlib import asynccontextmanager
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Depends, BackgroundTasks, Response, Request
from fastapi.responses import PlainTextResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from pydantic import BaseModel
from google.oauth2 import id_token
from google.auth.transport import requests as google_requests

# Ensure project root is added to sys.path
sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from backend.db.session import init_db, get_db, engine, Base, SessionLocal
from backend.db import crud
from backend.db.models import User, UserDocument
from backend.db.document_service import update_schema_for_summary_cache
from backend.rag.token_limiter import check_token_quota, record_token_usage, is_byok_request, DAILY_TOKEN_LIMIT
from backend.rag.runtime import estimate_tokens
from backend.api.auth import (
    get_current_user,
    AuthResponse,
    GoogleAuthRequest,
    GOOGLE_CLIENT_ID,
    UserRegisterRequest,
    UserLoginRequest,
    TokenResponse,
    hash_password,
    verify_password,
    create_access_token,
)
from backend.api.schemas import (
    QueryRequest,
    QueryResponse,
    FeedbackRequest,
    UploadResponse,
    DocumentListResponse,
    DocumentListItem,
    ChatSessionResponse,
    ChatSessionDetailResponse,
    WorkspaceResponse,
    CreateWorkspaceRequest,
    RenameWorkspaceRequest,
    CreateWorkspaceChatRequest,
    WorkspaceChatSummary,
    ContextPointItem,
    ContextPointsResponse,
    ImportContextRequest,
    FetchModelsRequest,
    ModelItem,
    DraftSaveRequest,
    DraftResponse,
    WriterDocCreateRequest,
    WriterDocUpdateRequest,
    WriterDocMeta,
    WriterDocResponse,
    FolderCreateRequest,
    FolderUpdateRequest,
    FolderResponse,
    FolderItemsRequest,
    UpdateModeRequest,
    FindCitationsRequest,
    CitationCandidate,
    FindCitationsResponse,
    EditorAskAIRequest,
    EditorAskAIResponse,
    BrainMemoryResponse,
    CreateBrainMemoryRequest,
    UpdateBrainMemoryRequest,
    BrainMemoriesListResponse,
    ConsolidateBrainRequest,
    ImageExtractResponse,
    RenameSessionRequest,
    LibraryItem,
    LibraryListResponse,
    UpdateLibraryItemRequest,
    WorkspaceReference,
    IdentifierLookupRequest,
    IdentifierLookupResponse,
    BibliographicImportTextRequest,
    BibliographicImportResponse,
    DownloadPdfResponse,
    CreateManualItemRequest,
    DuplicateGroup,
    DuplicateDetectionResponse,
    MergeDuplicatesRequest,
    MergeDuplicatesResponse,
    AssignWorkspaceDocumentsRequest,
    AssignWorkspaceDocumentsResponse,
    RemoveWorkspaceDocumentsRequest,
    RemoveWorkspaceDocumentsResponse,
    MoveWorkspaceDocumentsRequest,
    MoveWorkspaceDocumentsResponse,
)
from backend.ingestion.pipeline import process_path, ensure_pdf_indexed
from backend.ingestion.bibliographic_extractor import extract_bibliographic_metadata
from backend.ingestion.oa_pdf_downloader import auto_download_and_attach_oa_pdf
from backend.ingestion.duplicate_detector import detect_duplicates, merge_duplicate_records
from backend.ingestion.identifier_resolver import (
    clean_doi,
    clean_arxiv_id,
    resolve_identifier,
    fetch_crossref_metadata,
    fetch_arxiv_metadata,
    enrich_document_from_file,
)
from backend.ingestion.bibtex_ris_parser import parse_bibliographic_content
from backend.ingestion.citation_engine import format_citations_all, export_bibtex_file, format_bibtex
from backend.ingestion.summary_worker import trigger_async_summary_generation
from backend.embeddings.vector_store import store_chunks, get_or_create_collection, search_similar_chunks
from backend.rag.retriever import build_context_block
from backend.rag.modes import match_slash_command
from backend.rag.router import classify_query_intent
from backend.rag.generator import generate_answer, _execute_completion_with_fallback
from backend.guardrails import GuardrailPipeline, RailAction, redact_secrets
from backend.guardrails.input_rails import check_input_rails
from backend.rag.literature_review import generate_literature_review
from backend.rag.runtime import normalize_litellm_model_id, extract_reasoning_and_content, resolve_model_and_key
from backend.rag.brain import build_brain_context, consolidate_batch_memories_async
from backend.rag.image_extractor import extract_image_data

# Import PDF streaming router
from backend.api.documents import router as documents_router

UPLOADS_DIR = Path(__file__).parent.parent.parent / "data" / "uploads"
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)


def calculate_sha256(file_path: Path) -> str:
    """Calculates SHA-256 hash for document deduplication and tracking."""
    sha256_hash = hashlib.sha256()
    with open(file_path, "rb") as f:
        for byte_block in iter(lambda: f.read(65536), b""):
            sha256_hash.update(byte_block)
    return sha256_hash.hexdigest()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Lifespan context manager to handle DB initialization & schema migrations on startup."""
    await init_db()
    update_schema_for_summary_cache()
    yield


app = FastAPI(
    title="ScholarsMate API",
    description="ScholarsMate Academic Research & Document Retrieval REST API",
    version="1.0.0",
    lifespan=lifespan,
)


class ReviewRequest(BaseModel):
    doc_names: List[str] = []
    research_focus: Optional[str] = ""
    depth: Optional[str] = "detailed"
    model_name: Optional[str] = None
    custom_keys: Optional[Dict[str, Any]] = None
    custom_headings: Optional[List[Any]] = None
    session_id: Optional[str] = None


class CreateSessionRequest(BaseModel):
    title: str = "New Research Chat"
    doc_names: List[str] = []
    workspace_id: Optional[str] = None
    seed_memory_ids: Optional[List[str]] = None


def detect_provider(api_key: str) -> str:
    key = api_key.strip()
    if key.startswith("gsk_"):
        return "groq"
    if key.startswith("AIzaSy") or key.startswith("AQ.") or key.startswith("AQ"):
        return "gemini"
    if key.startswith("sk-ant-"):
        return "anthropic"
    if key.startswith("sk-or-"):
        return "openrouter"
    if key.startswith("sk-") and ("--" in key or (key.count("-") >= 2 and not key.startswith("sk-proj-") and not key.startswith("sk-admin-"))):
        return "openrouter"
    if key.startswith("sk-"):
        return "openai"
    return "custom"


# Configure CORS to allow authenticated requests from frontend origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*", "Authorization", "X-Guest-ID", "Content-Type"],
    expose_headers=["*"],
)

app.include_router(documents_router)


@app.get("/api/health")
def health_check():
    """Health check endpoint to verify backend status."""
    return {"status": "ok", "service": "ScholarsMate Backend API"}


# =============================================================================
# BYOK LIVE MODEL DISCOVERY ENDPOINT
# =============================================================================

ACTIVE_PRODUCTION_GEMINI = [
    {"id": "gemini/gemini-3.7-flash", "name": "Gemini 3.7 Flash", "provider": "gemini"},
    {"id": "gemini/gemini-3.6-flash", "name": "Gemini 3.6 Flash", "provider": "gemini"},
    {"id": "gemini/gemini-3.5-flash", "name": "Gemini 3.5 Flash", "provider": "gemini"},
    {"id": "gemini/gemini-3.5-flash-lite", "name": "Gemini 3.5 Flash Lite", "provider": "gemini"},
]

@app.post("/api/auth/google", response_model=TokenResponse)
async def google_auth(req: GoogleAuthRequest, db: AsyncSession = Depends(get_db)):
    """Verifies Google ID token or OAuth access token, provisions/links user account, and issues ScholarsMate JWT."""
    google_id = None
    email = None
    name = None
    avatar_url = None

    if req.credential:
        try:
            id_info = id_token.verify_oauth2_token(
                req.credential,
                google_requests.Request(),
                GOOGLE_CLIENT_ID if GOOGLE_CLIENT_ID else None
            )
            google_id = id_info.get("sub")
            email = id_info.get("email")
            name = id_info.get("name")
            avatar_url = id_info.get("picture")
        except Exception as e:
            raise HTTPException(status_code=401, detail=f"Invalid Google ID token: {str(e)}")
    elif req.access_token:
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                res = await client.get(
                    "https://www.googleapis.com/oauth2/v3/userinfo",
                    headers={"Authorization": f"Bearer {req.access_token}"}
                )
                if res.status_code != 200:
                    raise HTTPException(status_code=401, detail="Invalid Google access token or failed to fetch user info.")
                data = res.json()
                google_id = data.get("sub")
                email = data.get("email")
                name = data.get("name")
                avatar_url = data.get("picture")
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=401, detail=f"Failed to verify Google access token: {str(e)}")
    else:
        raise HTTPException(status_code=400, detail="Missing Google credential or access_token in request.")

    if not email:
        raise HTTPException(status_code=400, detail="Google account has no associated email.")
    # Find user by google_id or email
    stmt = select(User).where((User.google_id == google_id) | (User.email == email.lower()))
    result = await db.execute(stmt)
    user = result.scalar_one_or_none()
    if not user:
        user = User(
            id=str(uuid.uuid4()),
            google_id=google_id,
            email=email.lower(),
            name=name or email.split("@")[0],
            avatar_url=avatar_url,
            is_guest=False
        )
        db.add(user)
    else:
        user.google_id = google_id
        if avatar_url:
            user.avatar_url = avatar_url
        if name and not user.name:
            user.name = name
        user.is_guest = False
    await db.commit()
    await db.refresh(user)
    # Issue persistent 30-day ScholarsMate JWT
    access_token = create_access_token({"sub": user.id, "email": user.email})
    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
        user=AuthResponse(
            user_id=user.id,
            name=user.name,
            email=user.email,
            avatar_url=user.avatar_url,
            is_guest=False
        )
    )

@app.post("/api/byok/fetch-models", response_model=List[ModelItem])
async def fetch_available_models(req: FetchModelsRequest):
    """Probes provider API using key and returns normalized, production-ready generation models."""
    provider = req.provider if req.provider != "auto" else detect_provider(req.api_key)
    key = req.api_key.strip()
    models = []

    async with httpx.AsyncClient(timeout=10.0) as client:
        try:
            if provider == "gemini":
                res = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    headers={"x-goog-api-key": key, "Content-Type": "application/json"}
                )
                if res.status_code == 200:
                    models = [
                        ModelItem(
                            id=normalize_litellm_model_id(m["id"], provider="gemini"),
                            name=m["name"],
                            provider="gemini"
                        )
                        for m in ACTIVE_PRODUCTION_GEMINI
                    ]
                else:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Gemini API authentication failed ({res.status_code}): {res.text}"
                    )

            elif provider == "groq":
                res = await client.get(
                    "https://api.groq.com/openai/v1/models",
                    headers={"Authorization": f"Bearer {key}"}
                )
                if res.status_code == 200:
                    data = res.json()
                    models = [
                        ModelItem(
                            id=normalize_litellm_model_id(m["id"], provider="groq"),
                            name=m["id"],
                            provider="groq"
                        )
                        for m in data.get("data", [])
                        if not any(x in m["id"].lower() for x in ["whisper", "guard", "vision", "tts", "embedding"])
                    ]

            elif provider == "openai":
                res = await client.get(
                    "https://api.openai.com/v1/models",
                    headers={"Authorization": f"Bearer {key}"}
                )
                if res.status_code == 200:
                    data = res.json()
                    valid_prefixes = ("gpt-4o", "gpt-4", "o1", "o3", "chatgpt")
                    models = [
                        ModelItem(
                            id=normalize_litellm_model_id(m["id"], provider="openai"),
                            name=m["id"],
                            provider="openai"
                        )
                        for m in data.get("data", [])
                        if m["id"].startswith(valid_prefixes)
                        and not any(x in m["id"].lower() for x in ["audio", "realtime", "tts", "transcription", "embedding"])
                    ]
                elif (not req.provider or req.provider == "auto") and res.status_code in (401, 403):
                    # Key might be an OpenRouter key starting with sk-
                    or_auth = await client.get(
                        "https://openrouter.ai/api/v1/auth/key",
                        headers={"Authorization": f"Bearer {key}"}
                    )
                    if or_auth.status_code == 200:
                        provider = "openrouter"
                        candidates = [
                            ("openrouter/free", "Free Models Router (Auto-Free)"),
                            ("deepseek/deepseek-chat", "DeepSeek V3"),
                            ("openai/gpt-4o-mini", "OpenAI GPT-4o Mini"),
                            ("openai/gpt-4o", "OpenAI GPT-4o"),
                            ("meta-llama/llama-3.3-70b-instruct", "Meta Llama 3.3 70B"),
                            ("qwen/qwen-2.5-72b-instruct", "Qwen 2.5 72B"),
                            ("nvidia/nemotron-3.5-lightning:free", "NVIDIA Nemotron 3.5 (Free)"),
                            ("liquid/lfm-3-1.7b:free", "Liquid LFM 3 (Free)"),
                        ]
                        async def verify_fallback_candidate(mid: str, name: str):
                            try:
                                r = await client.post(
                                    "https://openrouter.ai/api/v1/chat/completions",
                                    headers={"Authorization": f"Bearer {key}"},
                                    json={"model": mid, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1},
                                    timeout=3.5
                                )
                                if r.status_code == 200:
                                    return ModelItem(
                                        id=normalize_litellm_model_id(mid, provider="openrouter"),
                                        name=name,
                                        provider="openrouter"
                                    )
                            except Exception:
                                pass
                            return None

                        results = await asyncio.gather(*[verify_fallback_candidate(mid, name) for mid, name in candidates])
                        models = [m for m in results if m]
                        if not models:
                            models = [
                                ModelItem(
                                    id=normalize_litellm_model_id("openrouter/free", provider="openrouter"),
                                    name="Free Models Router (Auto-Free)",
                                    provider="openrouter"
                                )
                            ]
                    else:
                        err_msg = res.json().get("error", {}).get("message", res.text) if res.text.startswith("{") else res.text
                        raise HTTPException(
                            status_code=400,
                            detail=f"OpenAI authentication failed ({res.status_code}): {err_msg}"
                        )
                else:
                    err_msg = res.json().get("error", {}).get("message", res.text) if res.text.startswith("{") else res.text
                    raise HTTPException(
                        status_code=400,
                        detail=f"OpenAI authentication failed ({res.status_code}): {err_msg}"
                    )

            elif provider == "openrouter":
                auth_res = await client.get(
                    "https://openrouter.ai/api/v1/auth/key",
                    headers={"Authorization": f"Bearer {key}"}
                )
                if auth_res.status_code == 200:
                    # Curated candidates verified against user key
                    candidates = [
                        ("openrouter/free", "Free Models Router (Auto-Free)"),
                        ("deepseek/deepseek-chat", "DeepSeek V3"),
                        ("openai/gpt-4o-mini", "OpenAI GPT-4o Mini"),
                        ("openai/gpt-4o", "OpenAI GPT-4o"),
                        ("meta-llama/llama-3.3-70b-instruct", "Meta Llama 3.3 70B"),
                        ("qwen/qwen-2.5-72b-instruct", "Qwen 2.5 72B"),
                        ("nvidia/nemotron-3.5-lightning:free", "NVIDIA Nemotron 3.5 (Free)"),
                        ("liquid/lfm-3-1.7b:free", "Liquid LFM 3 (Free)"),
                    ]

                    async def verify_openrouter_candidate(mid: str, name: str):
                        try:
                            r = await client.post(
                                "https://openrouter.ai/api/v1/chat/completions",
                                headers={"Authorization": f"Bearer {key}"},
                                json={"model": mid, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1},
                                timeout=3.5
                            )
                            if r.status_code == 200:
                                return ModelItem(
                                    id=normalize_litellm_model_id(mid, provider="openrouter"),
                                    name=name,
                                    provider="openrouter"
                                )
                        except Exception:
                            pass
                        return None

                    results = await asyncio.gather(*[verify_openrouter_candidate(mid, name) for mid, name in candidates])
                    models = [m for m in results if m]
                    if not models:
                        models = [
                            ModelItem(
                                id=normalize_litellm_model_id("openrouter/free", provider="openrouter"),
                                name="Free Models Router (Auto-Free)",
                                provider="openrouter"
                            )
                        ]
                else:
                    # Check if key is from Routeway
                    rw_probe = await client.get(
                        "https://api.routeway.ai/v1/models",
                        headers={"Authorization": f"Bearer {key}"}
                    )
                    if rw_probe.status_code == 200:
                        provider = "routeway"
                    else:
                        err_msg = auth_res.json().get("error", {}).get("message", auth_res.text) if auth_res.text.startswith("{") else auth_res.text
                        raise HTTPException(
                            status_code=400,
                            detail=f"OpenRouter authentication failed ({auth_res.status_code}): {err_msg}"
                        )

            if provider == "routeway":
                rw_res = await client.get(
                    "https://api.routeway.ai/v1/models",
                    headers={"Authorization": f"Bearer {key}"}
                )
                if rw_res.status_code != 200:
                    raise HTTPException(status_code=400, detail=f"Routeway authentication failed: {rw_res.text[:100]}")

                rw_candidates = [
                    ("gemma-4-26b-a4b-it-chimerax:free", "Gemma 4 26B (Free)"),
                    ("gemma-4-26b-a4b-it-meromero:free", "Gemma 4 26B MeroMero (Free)"),
                    ("minimax-m3.1-flash:free", "MiniMax M3.1 Flash (Free)"),
                    ("gpt-4o-mini", "OpenAI GPT-4o Mini"),
                    ("gpt-4o", "OpenAI GPT-4o"),
                    ("deepseek-v4.1-flash-1017-fast", "DeepSeek Flash"),
                ]

                async def verify_routeway_candidate(mid: str, name: str):
                    try:
                        r = await client.post(
                            "https://api.routeway.ai/v1/chat/completions",
                            headers={"Authorization": f"Bearer {key}"},
                            json={"model": mid, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1},
                            timeout=3.5
                        )
                        if r.status_code == 200:
                            return ModelItem(
                                id=normalize_litellm_model_id(mid, provider="routeway"),
                                name=name,
                                provider="routeway"
                            )
                    except Exception:
                        pass
                    return None

                results = await asyncio.gather(*[verify_routeway_candidate(mid, name) for mid, name in rw_candidates])
                models = [m for m in results if m]
                if not models:
                    models = [
                        ModelItem(
                            id=normalize_litellm_model_id("gemma-4-26b-a4b-it-chimerax:free", provider="routeway"),
                            name="Gemma 4 26B (Free)",
                            provider="routeway"
                        )
                    ]

            elif provider == "custom" or getattr(req, "base_url", None):
                target_url = req.base_url.rstrip("/") if getattr(req, "base_url", None) else "https://api.openai.com/v1"
                models_url = target_url if target_url.endswith("/models") else f"{target_url}/models"
                res = await client.get(
                    models_url,
                    headers={"Authorization": f"Bearer {key}"}
                )
                if res.status_code == 200:
                    data = res.json()
                    models = [
                        ModelItem(
                            id=normalize_litellm_model_id(m.get("id", str(m)), provider="custom"),
                            name=m.get("id", str(m)),
                            provider="custom"
                        )
                        for m in data.get("data", [])[:30]
                    ]
                else:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Custom endpoint failed ({res.status_code}): {res.text[:120]}"
                    )

            elif provider == "anthropic":
                claude_models = [
                    {"id": "anthropic/claude-3-5-sonnet-20241022", "name": "Claude 3.5 Sonnet", "provider": "anthropic"},
                    {"id": "anthropic/claude-3-5-haiku-20241022", "name": "Claude 3.5 Haiku", "provider": "anthropic"},
                    {"id": "anthropic/claude-3-opus-20240229", "name": "Claude 3 Opus", "provider": "anthropic"},
                ]
                models = [
                    ModelItem(
                        id=normalize_litellm_model_id(m["id"], provider="anthropic"),
                        name=m["name"],
                        provider="anthropic"
                    )
                    for m in claude_models
                ]

        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to fetch {provider} models: {str(e)}")

    if not models:
        raise HTTPException(status_code=400, detail="Invalid API key or no supported text models returned by provider.")

    return models


# =============================================================================
# AUTHENTICATION & IDENTITY ENDPOINTS
# =============================================================================

@app.get("/api/auth/me", response_model=AuthResponse)
async def get_me(current_user: User = Depends(get_current_user)):
    """Returns the authenticated user or active guest profile."""
    return AuthResponse(
        user_id=current_user.id,
        name=current_user.name,
        email=current_user.email,
        avatar_url=current_user.avatar_url,
        is_guest=current_user.is_guest,
        created_at=getattr(current_user, "created_at", None),
    )


class UpdateProfileRequest(BaseModel):
    name: Optional[str] = None
    avatar_url: Optional[str] = None


@app.put("/api/auth/profile", response_model=AuthResponse)
async def update_profile(
    req: UpdateProfileRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Updates user profile display name or avatar."""
    if not current_user.is_guest:
        if req.name is not None and req.name.strip():
            current_user.name = req.name.strip()
        if req.avatar_url is not None:
            current_user.avatar_url = req.avatar_url.strip()
        await db.commit()
        await db.refresh(current_user)
    else:
        if req.name is not None and req.name.strip():
            current_user.name = req.name.strip()

    return AuthResponse(
        user_id=current_user.id,
        name=current_user.name,
        email=current_user.email,
        avatar_url=current_user.avatar_url,
        is_guest=current_user.is_guest,
        created_at=getattr(current_user, "created_at", None),
    )


@app.post("/api/auth/register", response_model=TokenResponse)
async def register_user(req: UserRegisterRequest, db: AsyncSession = Depends(get_db)):
    """Registers a new user with email and password."""
    email_clean = req.email.strip().lower()
    if not email_clean or "@" not in email_clean:
        raise HTTPException(status_code=400, detail="A valid email address is required.")
    if len(req.password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters long.")

    # Check if user already exists
    from sqlalchemy import select
    stmt = select(User).where(User.email == email_clean)
    result = await db.execute(stmt)
    existing_user = result.scalar_one_or_none()

    if existing_user:
        if existing_user.password_hash:
            raise HTTPException(status_code=400, detail="An account with this email already exists. Please log in.")
        # Attach password to existing unauthenticated/guest/oauth profile
        existing_user.password_hash = hash_password(req.password)
        if req.name and req.name.strip():
            existing_user.name = req.name.strip()
        existing_user.is_guest = False
        await db.commit()
        await db.refresh(existing_user)
        user = existing_user
    else:
        import uuid
        user_name = req.name.strip() if req.name and req.name.strip() else email_clean.split("@")[0].capitalize()
        user = User(
            id=str(uuid.uuid4()),
            email=email_clean,
            name=user_name,
            password_hash=hash_password(req.password),
            is_guest=False
        )
        db.add(user)
        await db.commit()
        await db.refresh(user)

    token = create_access_token({"sub": user.id, "email": user.email})
    return TokenResponse(
        access_token=token,
        token_type="bearer",
        user=AuthResponse(
            user_id=user.id,
            name=user.name,
            email=user.email,
            avatar_url=user.avatar_url,
            is_guest=user.is_guest
        )
    )


@app.post("/api/auth/login", response_model=TokenResponse)
async def login_user(req: UserLoginRequest, db: AsyncSession = Depends(get_db)):
    """Logs in an existing user with email and password."""
    email_clean = req.email.strip().lower()
    from sqlalchemy import select
    stmt = select(User).where(User.email == email_clean)
    result = await db.execute(stmt)
    user = result.scalar_one_or_none()

    if not user or not user.password_hash or not verify_password(req.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password.")

    token = create_access_token({"sub": user.id, "email": user.email})
    return TokenResponse(
        access_token=token,
        token_type="bearer",
        user=AuthResponse(
            user_id=user.id,
            name=user.name,
            email=user.email,
            avatar_url=user.avatar_url,
            is_guest=user.is_guest
        )
    )


# =============================================================================
from backend.rag.modes import list_available_modes


@app.get("/api/modes")
def get_modes():
    """Returns available academic reasoning modes and their UI metadata."""
    return {"modes": list_available_modes()}


# =============================================================================
# CHAT SESSION MANAGEMENT ENDPOINTS (MULTI-TENANT)
# =============================================================================

@app.post("/api/sessions", response_model=ChatSessionResponse)
async def create_session(
    req: CreateSessionRequest, 
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Creates a new persistent chat session thread scoped to current user, workspace, and optional seed blueprint."""
    session = await crud.create_chat_session(
        db, 
        title=req.title, 
        doc_names=req.doc_names, 
        user_id=current_user.id,
        workspace_id=req.workspace_id
    )
    if req.seed_memory_ids:
        await crud.import_context_points(
            db,
            target_session_id=session.id,
            memory_ids=req.seed_memory_ids,
            user_id=current_user.id
        )
    return session


@app.patch("/api/sessions/{session_id}/mode", response_model=ChatSessionResponse)
async def update_session_mode_endpoint(
    session_id: str,
    req: UpdateModeRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Updates the active reasoning mode for a specific chat session."""
    session = await crud.update_session_mode(db, session_id=session_id, mode=req.mode, user_id=current_user.id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found or unauthorized.")
    return session


@app.get("/api/sessions", response_model=List[ChatSessionResponse])
async def list_sessions(
    standalone_only: bool = False,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Lists historical chat sessions belonging exclusively to current user."""
    return await crud.get_all_sessions(db, user_id=current_user.id, standalone_only=standalone_only)


@app.get("/api/sessions/{session_id}", response_model=ChatSessionDetailResponse)
async def get_session_details(
    session_id: str, 
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Retrieves full chat message history for a specific session ID owned by user."""
    sessions = await crud.get_all_sessions(db, user_id=current_user.id)
    session_meta = next((s for s in sessions if s.id == session_id), None)
    
    if not session_meta:
        raise HTTPException(status_code=404, detail="Chat session not found or unauthorized.")

    messages = await crud.get_session_messages(db, session_id)
        
    return {
        "id": session_meta.id,
        "title": session_meta.title,
        "active_mode": getattr(session_meta, "active_mode", "research") or "research",
        "created_at": session_meta.created_at,
        "messages": messages,
    }


@app.delete("/api/sessions/{session_id}")
async def delete_session_endpoint(
    session_id: str, 
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Deletes a chat session belonging to current user."""
    deleted = await crud.delete_session(db, session_id, user_id=current_user.id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Chat session not found or unauthorized.")
    return {"message": "Chat session successfully deleted."}


# =============================================================================
# CORE RAG QUERY ENDPOINT (TENANT-SCOPED PERSISTENCE)
# =============================================================================

from backend.rag.chat_title import derive_chat_title_from_exchange, derive_concise_chat_title

_DEFAULT_CHAT_TITLE_RE = re.compile(r"^(?:new\s+(?:research\s+)?chat|chat\s+\d+)$", re.IGNORECASE)


def _generate_concise_chat_title(query: str) -> str:
    return derive_concise_chat_title(query)


@app.post("/api/query", response_model=QueryResponse)
async def query_rag(
    request: QueryRequest,
    http_request: Request,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Executes grounded RAG pipeline across selected papers with dynamic model fallbacks,
    active reasoning mode directives, Brain memory recall, and persists conversation turns to database.
    """
    try:
        # Check token quota for server-funded models (BYOK requests bypass limits)
        is_byok = is_byok_request(request.model_name, request.custom_keys)
        user_identifier = current_user.id if current_user and hasattr(current_user, "id") and current_user.id else "guest"
        allowed, used, remaining = await check_token_quota(db, user_identifier, is_byok=is_byok, model_name=request.model_name)
        if not allowed:
            raise HTTPException(
                status_code=429,
                detail=f"Daily quota of {DAILY_TOKEN_LIMIT:,} tokens reached. Quota resets at midnight UTC, or add your own free API key in Settings for unlimited queries."
            )

        # 1. Resolve target documents
        target_documents = None
        if request.doc_names:
            target_documents = [d for d in request.doc_names if d]
        elif request.selected_docs:
            target_documents = [d for d in request.selected_docs if d]

        # 2. Manage Session Scope
        session_id = request.session_id
        session_exists = False
        target_mode = getattr(request, "mode", None) or "assistant"
        current_session = None
        regen_id = request.regenerate_message_id
        regen_user_msg = regen_bot_msg = None
        db_messages = None
        
        if session_id:
            user_sessions = await crud.get_all_sessions(db, user_id=current_user.id)
            current_session = next((s for s in user_sessions if s.id == session_id), None)
            if current_session:
                session_exists = True
                if regen_id:
                    # Validate Try again / Edit BEFORE any session write below. Session ownership is
                    # already proven by the user-scoped lookup above.
                    db_messages = await crud.get_session_messages(db, session_id)
                    if not any(m.id == regen_id for m in db_messages):
                        raise HTTPException(status_code=404, detail="Message not found.")
                    pair = db_messages[-2:]
                    if (
                        len(pair) < 2 or pair[1].id != regen_id
                        or pair[1].sender != "bot" or pair[0].sender != "user"
                    ):
                        raise HTTPException(status_code=409, detail="Only the last question and answer can be regenerated.")
                    regen_user_msg, regen_bot_msg = pair
                    db_messages = db_messages[:-2]  # history is built WITHOUT the regenerated pair
                # If request explicitly provided a mode and session had a different mode, update session
                if request.mode and request.mode != getattr(current_session, "active_mode", None):
                    await crud.update_session_mode(db, session_id=session_id, mode=request.mode, user_id=current_user.id)
                elif not request.mode and getattr(current_session, "active_mode", None):
                    target_mode = current_session.active_mode

                # Persist any newly attached papers to existing session
                if target_documents:
                    existing_docs = list(current_session.doc_names or [])
                    # Only the caller's own documents are persisted into the session.
                    owned_now = await crud.get_owned_doc_names(db, current_user.id)
                    merged_docs = list(dict.fromkeys(existing_docs + [d for d in target_documents if d in owned_now]))
                    if merged_docs != existing_docs:
                        current_session.doc_names = merged_docs
                        await db.commit()
                        await db.refresh(current_session)
                elif current_session.doc_names:
                    target_documents = [d for d in current_session.doc_names if d]

        # 3. Resolve Workspace Scope & Fetch Brain Context
        effective_workspace_id = getattr(request, "workspace_id", None)
        if session_exists and current_session and getattr(current_session, "workspace_id", None):
            effective_workspace_id = current_session.workspace_id

        # If still no target documents resolved, check if workspace has scoped documents
        if not target_documents and effective_workspace_id:
            ws = await crud.get_workspace_by_id(db, effective_workspace_id, user_id=current_user.id)
            if ws and ws.doc_names:
                target_documents = [d for d in ws.doc_names if d]

        # Strict isolation: if no documents are attached to this chat or workspace, ensure empty list
        if target_documents is None:
            target_documents = []
        # A request, session or workspace may only point at the caller's own library documents.
        if target_documents:
            owned_names = await crud.get_owned_doc_names(db, current_user.id)
            target_documents = [d for d in dict.fromkeys(target_documents) if d in owned_names]

        if regen_id and not session_exists:
            raise HTTPException(status_code=404, detail="Message not found.")

        # Fallback: create fresh session linked to user
        created_session = False
        session_obj = current_session if session_exists else None
        if not session_id or not session_exists:
            created_session = True
            new_session = await crud.create_chat_session(
                db, 
                title=_generate_concise_chat_title(request.query),
                doc_names=target_documents, 
                user_id=current_user.id,
                active_mode=target_mode
            )
            session_id = new_session.id
            session_obj = new_session

        # 4. Fetch history from DB or fallback to payload
        if db_messages is None:
            db_messages = await crud.get_session_messages(db, session_id)
        should_auto_title = bool(
            created_session
            or (
                session_exists
                and session_obj
                and len(db_messages) == 0
                and _DEFAULT_CHAT_TITLE_RE.match((session_obj.title or "").strip())
            )
        )
        if not created_session and should_auto_title:
            session_obj.title = _generate_concise_chat_title(request.query)
            await db.commit()
        # Never fall back to the client payload on a regenerate: it still contains the pair being replaced.
        if db_messages or regen_id:
            history_list = [{"sender": m.sender, "text": m.text} for m in db_messages[-6:]]
        else:
            history_list = [
                msg.model_dump() if hasattr(msg, "model_dump") else msg.dict()
                for msg in (request.chat_history or [])
            ]

        inject_brain = (
            getattr(request, "brain_enabled", True)
            and getattr(request, "brain_recording_enabled", True)
        )
        brain_context = (
            await build_brain_context(
                db,
                user_id=current_user.id,
                workspace_id=effective_workspace_id,
                session_id=session_id,
                query=request.query,
            )
            if inject_brain
            else ""
        )

        # 5. Run input guardrails + slash-command stripping, collect bibliography, and route query
        detected_mode, stripped_query = match_slash_command(request.query)
        clean_query = stripped_query.strip() if detected_mode else request.query.strip()
        effective_mode = detected_mode or target_mode

        input_guard = GuardrailPipeline.run_input_rails(clean_query)
        start_time = time.perf_counter()
        extra_chat_meta: Dict[str, Any] = {}
        result = None

        if input_guard.action == RailAction.BLOCK:
            result = {
                "query": request.query,
                "answer": input_guard.sanitized_text,
                "thinking_process": None,
                "sources_used": [],
                "mode_applied": effective_mode,
                "guardrails": {
                    "input_rails": input_guard.to_dict(),
                    "retrieval_rails": None,
                    "output_rails": None,
                },
            }
        else:
            sanitized_query = input_guard.sanitized_text
            papers_meta = (
                await _collect_papers_metadata(db, current_user.id, target_documents)
                if target_documents
                else {}
            )
            bibliography_context = _build_bibliography_context(papers_meta)
            keys = request.custom_keys or {}
            precomputed_plan = None
            if target_documents:
                router_model, _ = resolve_model_and_key(request.model_name, keys)
                precomputed_plan = await asyncio.to_thread(
                    classify_query_intent,
                    query=sanitized_query,
                    available_docs=target_documents,
                    chat_history=history_list,
                    model_name=router_model,
                    custom_keys=keys,
                )

            if (
                precomputed_plan
                and precomputed_plan.get("task_type") == "literature_review"
                and target_documents
            ):
                result, extra_chat_meta = await _try_inline_literature_review(
                    query=request.query,
                    sanitized_query=sanitized_query,
                    plan=precomputed_plan,
                    target_documents=target_documents,
                    papers_meta=papers_meta,
                    model_name=request.model_name,
                    keys=keys,
                    mode=effective_mode,
                )

            if result is None:
                result = await asyncio.to_thread(
                    generate_answer,
                    query=request.query,
                    top_k=getattr(request, "top_k", 10),
                    explicit_docs=target_documents,
                    chat_history=history_list,
                    model_name=request.model_name,
                    custom_keys=keys,
                    mode=target_mode,
                    custom_prompt_directive=getattr(request, "custom_prompt_directive", None),
                    brain_context=brain_context,
                    attached_images=getattr(request, "attached_images", None),
                    bibliography_context=bibliography_context,
                    precomputed_plan=precomputed_plan,
                )
        duration_sec = round(time.perf_counter() - start_time, 2)
        prompt_words = len(request.query.split()) + (len(target_documents or []) * 120)
        completion_words = len(result["answer"].split()) + len((result.get("thinking_process") or "").split())
        total_tokens = max(1, int((prompt_words + completion_words) * 1.33))
        
        # Record token usage for server-funded models
        await record_token_usage(db, user_identifier, total_tokens, is_byok=is_byok)
        
        applied_mode = result.get("mode_applied", target_mode)
        telemetry_meta = {
            "responseTime": f"{duration_sec}s",
            "tokens": total_tokens,
            "model": request.model_name,
            "mode": applied_mode,
            "brainApplied": bool(brain_context),
            "attachedImagesCount": len(request.attached_images) if getattr(request, "attached_images", None) else 0,
            "guardrails": result.get("guardrails"),
            **extra_chat_meta,
        }

        # Stop: the client aborted the request, so persist neither turn.
        # ponytail: the LLM call still runs to completion after Stop; true cancellation needs streaming (D1)
        if await http_request.is_disconnected():
            if created_session:
                await crud.delete_session(db, session_id, user_id=current_user.id)
            return QueryResponse(query=request.query, answer="", session_id=None if created_session else session_id)

        # 6. Save User prompt & Bot answer (including thinking trace & telemetry) to Database
        user_meta = {}
        if getattr(request, "attached_images", None):
            user_meta["attached_images"] = request.attached_images
        if not effective_workspace_id and getattr(request, "doc_names", None):
            user_meta["attached_docs"] = [d for d in dict.fromkeys(request.doc_names) if d]
        user_meta = user_meta or None
        if regen_bot_msg:
            # The LLM call can take a while. Re-check at write time that the pair is still the last one
            # and its answer is unchanged (a concurrent regenerate rewrites the text, even once the
            # capped variants list stops growing); otherwise write nothing.
            last_ids, fresh = await crud.last_pair_state(db, session_id)
            fresh_meta = fresh.get("meta") or {}
            if (set(last_ids) != {regen_user_msg.id, regen_bot_msg.id}
                    or fresh.get("text") != regen_bot_msg.text
                    or (fresh_meta.get("variants") or []) != ((regen_bot_msg.meta or {}).get("variants") or [])):
                raise HTTPException(status_code=409, detail="This conversation changed while the answer was generating. Please try again.")
            # Try again / Edit: keep the old answer as a variant, update both rows in place.
            # Built from the fresh row, so a feedback PATCH that landed during the LLM call is kept.
            variants = (list(fresh_meta.get("variants") or []) + [{
                "text": fresh["text"],
                "sources_used": fresh["sources_used"],
                "model_name": fresh["model_name"],
                "mode_applied": fresh["mode_applied"],
                "feedback": fresh_meta.get("feedback"),
            }])[-5:]
            # One commit for both rows: the bot update below flushes the user row too.
            regen_user_msg.text = request.query
            regen_user_msg.mode_applied = applied_mode
            regen_user_msg.meta = user_meta  # new dict (or None): an Edit may change the attached images
            bot_msg = await crud.update_message(
                db,
                regen_bot_msg,
                text=result["answer"],
                thinking_process=result.get("thinking_process"),
                sources_used=result["sources_used"],
                model_name=request.model_name,
                mode_applied=applied_mode,
                meta={**telemetry_meta, "variants": variants},  # new dict: JSON columns aren't change-tracked in place
            )
            telemetry_meta = bot_msg.meta
        else:
            await crud.add_message(
                db,
                session_id=session_id,
                sender="user",
                text=request.query,
                mode_applied=applied_mode,
                meta=user_meta
            )
            bot_msg = await crud.add_message(
                db,
                session_id=session_id,
                sender="bot",
                text=result["answer"],
                thinking_process=result.get("thinking_process"),
                sources=result["sources_used"],
                model_name=request.model_name,
                mode_applied=applied_mode,
                meta=telemetry_meta,
            )

        if should_auto_title and session_obj and not regen_bot_msg:
            final_title = derive_chat_title_from_exchange(request.query, result.get("answer"))
            if final_title and final_title != session_obj.title:
                session_obj.title = final_title
                await db.commit()

        # 7. Brain Memory Consolidation: scan every 5 turns — not on turn 1 or every query
        total_messages_after = len(db_messages) + 2
        turn_number = total_messages_after // 2  # integer division: 2 msgs = turn 1
        is_brain_sync_turn = turn_number > 0 and turn_number % 5 == 0
        # Recording continues even when query injection (brain_enabled) is muted,
        # unless the user completely paused recording in the Brain window.
        if is_brain_sync_turn and getattr(request, 'brain_recording_enabled', True) and not regen_bot_msg:
            # Pass the last 10 raw messages (5 turns) as the consolidation window
            recent_window_msgs = db_messages[-8:]  # fetch before-save slice
            # Append the current turn manually since it's already committed
            recent_window_msgs_dicts = [
                {"sender": m.sender, "text": m.text} for m in recent_window_msgs
            ] + [
                {"sender": "user", "text": request.query},
                {"sender": "bot",  "text": result["answer"]},
            ]
            background_tasks.add_task(
                consolidate_batch_memories_async,
                user_id=current_user.id,
                session_id=session_id,
                dialogue_window=recent_window_msgs_dicts,
                model_name=request.model_name,
                custom_keys=request.custom_keys,
                workspace_id=effective_workspace_id,
            )

        return QueryResponse(
            query=result["query"],
            answer=result["answer"],
            thinking_process=result.get("thinking_process"),
            sources_used=result["sources_used"],
            session_id=session_id,
            message_id=bot_msg.id,
            model_name=request.model_name,
            mode_applied=applied_mode,
            meta=telemetry_meta,
        )
    except HTTPException:
        raise
    except Exception as e:
        import traceback
        traceback.print_exc()
        err_msg = str(e)
        if "currently unavailable" in err_msg or "No API key" in err_msg:
            raise HTTPException(status_code=503, detail=err_msg)
        raise HTTPException(status_code=500, detail=f"Query generation failed: {err_msg}")


@app.patch("/api/messages/{message_id}/feedback")
async def set_message_feedback(
    message_id: str,
    body: FeedbackRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Records thumbs up/down (and an optional reason) on a bot message. Recorded only, nothing reads it yet."""
    msg = await crud.get_user_message(db, message_id, user_id=current_user.id)
    if not msg or msg.sender != "bot":
        raise HTTPException(status_code=404, detail="Message not found.")
    meta = dict(msg.meta or {})  # new dict: JSON columns aren't change-tracked in place
    if body.rating:
        meta["feedback"] = {"rating": body.rating, "reason": body.reason}
    else:
        meta.pop("feedback", None)
    await crud.update_message(db, msg, meta=meta)
    return {"feedback": meta.get("feedback")}


# =============================================================================
# UPLOAD & WORKSPACE CREATION ENDPOINTS
# =============================================================================

@app.post("/api/upload", response_model=UploadResponse)
async def upload_pdf(
    file: UploadFile = File(...),
    custom_keys: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Uploads single PDF file, processes it, registers ownership, and triggers summary caching."""
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF documents are supported.")

    # Parse BYOK custom_keys if provided as JSON string
    keys_dict = {}
    if custom_keys:
        try:
            keys_dict = json.loads(custom_keys)
        except Exception:
            keys_dict = {}

    file_path = UPLOADS_DIR / file.filename

    try:
        with file_path.open("wb") as buffer:
            shutil.copyfileobj(file.file, buffer)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save file: {str(e)}")

    try:
        chunks = process_path(str(file_path))
        if chunks:
            store_chunks(chunks)

        # Register document in database with extracted bibliographic metadata (FR-17)
        file_hash = calculate_sha256(file_path)
        bib_meta = extract_bibliographic_metadata(str(file_path))
        file_size = file_path.stat().st_size if file_path.exists() else 0

        # Attempt automated CrossRef / arXiv enrichment if identifier detected
        detected_doi = bib_meta.get("doi")
        detected_arxiv = bib_meta.get("arxiv_id")
        resolved = None
        try:
            if detected_doi:
                resolved = await fetch_crossref_metadata(detected_doi)
            if not resolved and detected_arxiv:
                resolved = await fetch_arxiv_metadata(detected_arxiv)
        except Exception as e:
            print(f"[Upload] Auto-enrichment lookup skipped: {e}")

        final_title = (resolved.get("title") if resolved and resolved.get("title") else None) or bib_meta.get("title")
        final_authors = (resolved.get("authors") if resolved and resolved.get("authors") else None) or bib_meta.get("authors")
        final_year = (resolved.get("year") if resolved and resolved.get("year") else None) or bib_meta.get("year")
        final_venue = resolved.get("venue") if resolved else None
        final_doi = resolved.get("doi") if resolved else detected_doi
        final_arxiv_id = resolved.get("arxiv_id") if resolved else detected_arxiv
        final_url = resolved.get("url") if resolved else None
        final_abstract = (resolved.get("abstract") if resolved and resolved.get("abstract") else None) or bib_meta.get("abstract")
        final_item_type = resolved.get("item_type") if resolved else "journal_article"
        final_tags = resolved.get("tags") if resolved and resolved.get("tags") else []

        existing_doc = await crud.get_library_document_by_name(db, file.filename, current_user.id)
        if existing_doc:
            existing_doc.file_hash = file_hash
            existing_doc.file_size_bytes = file_size
            if final_title: existing_doc.title = final_title
            if final_authors: existing_doc.authors = final_authors
            if final_year: existing_doc.year = final_year
            if final_venue: existing_doc.venue = final_venue
            if final_doi: existing_doc.doi = final_doi
            if final_arxiv_id: existing_doc.arxiv_id = final_arxiv_id
            if final_url: existing_doc.url = final_url
            if final_abstract and not existing_doc.abstract: existing_doc.abstract = final_abstract
            if final_item_type: existing_doc.item_type = final_item_type
            if final_tags and not existing_doc.tags: existing_doc.tags = final_tags
        else:
            doc_entry = UserDocument(
                user_id=current_user.id,
                doc_name=file.filename,
                file_hash=file_hash,
                title=final_title,
                authors=final_authors,
                year=final_year,
                venue=final_venue,
                doi=final_doi,
                arxiv_id=final_arxiv_id,
                url=final_url,
                abstract=final_abstract,
                item_type=final_item_type,
                tags=final_tags,
                file_size_bytes=file_size,
            )
            db.add(doc_entry)
        await db.commit()

        # Trigger background summary worker using user's BYOK keys
        await trigger_async_summary_generation(doc_name=file.filename, custom_keys=keys_dict)

        return UploadResponse(
            message="Document successfully processed and indexed.",
            filename=file.filename,
            chunks_processed=len(chunks) if chunks else 0,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Ingestion failed: {str(e)}")


@app.post("/api/image/extract")
async def extract_image_endpoint(
    file: UploadFile = File(...),
    custom_keys: Optional[str] = Form(None),
    model_name: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
):
    """
    Extracts text, formulas, questions, or supporting data from uploaded .png, .jpg, .jpeg, or .jfif images.
    """
    allowed_extensions = {".png", ".jpg", ".jpeg", ".jfif"}
    ext = Path(file.filename or "").suffix.lower()
    if ext not in allowed_extensions:
        raise HTTPException(
            status_code=400, 
            detail=f"Unsupported image format '{ext}'. Only .png, .jpg, .jpeg, and .jfif are supported."
        )

    try:
        content = await file.read()
        if not content:
            raise HTTPException(status_code=400, detail="Empty image file received.")

        # Parse custom keys if passed as string/JSON
        keys_dict = {}
        if custom_keys:
            import json
            try:
                keys_dict = json.loads(custom_keys)
            except Exception:
                keys_dict = {}

        raw_mime = file.content_type
        if ext in {".jpg", ".jpeg", ".jfif"}:
            mime_type = "image/jpeg"
        elif raw_mime and raw_mime.startswith("image/"):
            mime_type = raw_mime
        else:
            mime_type = f"image/{ext.replace('.', '')}"

        result = extract_image_data(
            image_bytes=content,
            filename=file.filename or "uploaded_image.png",
            mime_type=mime_type,
            custom_keys=keys_dict,
            active_model=model_name
        )
        return result
    except HTTPException:
        raise
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Image data extraction failed: {str(e)}")


@app.post("/api/workspace/create")
async def create_workspace(
    files: List[UploadFile] = File(...),
    title: Optional[str] = Form(None),
    custom_keys: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Uploads a batch of PDF papers, applies deduplication, registers documents in DB,
    and triggers parallel background summary caching.
    """
    # Parse BYOK custom_keys once for all files in this batch
    keys_dict = {}
    if custom_keys:
        try:
            keys_dict = json.loads(custom_keys)
        except Exception:
            keys_dict = {}

    total_chunks = 0
    processed_files = []

    for file in files:
        filename = Path(file.filename).name
        if not filename.lower().endswith(".pdf"):
            continue

        file_path = UPLOADS_DIR / filename
        try:
            with file_path.open("wb") as buffer:
                shutil.copyfileobj(file.file, buffer)

            chunks = process_path(str(file_path))
            if chunks:
                store_chunks(chunks)
                total_chunks += len(chunks)

            # Register document in DB with extracted bibliographic metadata
            file_hash = calculate_sha256(file_path)
            file_size = file_path.stat().st_size if file_path.exists() else 0
            bib_meta = extract_bibliographic_metadata(str(file_path))

            existing_doc = await crud.get_library_document_by_name(db, filename, current_user.id)
            if existing_doc:
                existing_doc.file_hash = file_hash
                existing_doc.file_size_bytes = file_size
                if not existing_doc.title and bib_meta.get("title"): existing_doc.title = bib_meta.get("title")
                if not existing_doc.authors and bib_meta.get("authors"): existing_doc.authors = bib_meta.get("authors")
                if not existing_doc.year and bib_meta.get("year"): existing_doc.year = bib_meta.get("year")
                if not existing_doc.doi and bib_meta.get("doi"): existing_doc.doi = bib_meta.get("doi")
                if not existing_doc.arxiv_id and bib_meta.get("arxiv_id"): existing_doc.arxiv_id = bib_meta.get("arxiv_id")
                if not existing_doc.venue and bib_meta.get("venue"): existing_doc.venue = bib_meta.get("venue")
            else:
                doc_entry = UserDocument(
                    user_id=current_user.id,
                    doc_name=filename,
                    file_hash=file_hash,
                    file_size_bytes=file_size,
                    title=bib_meta.get("title"),
                    authors=bib_meta.get("authors"),
                    year=bib_meta.get("year"),
                    venue=bib_meta.get("venue"),
                    doi=bib_meta.get("doi"),
                    arxiv_id=bib_meta.get("arxiv_id"),
                    item_type=bib_meta.get("item_type") or "journal_article",
                )
                db.add(doc_entry)

            processed_files.append(filename)
        except Exception as e:
            print(f"Failed to process file {filename}: {str(e)}")

    if not processed_files:
        raise HTTPException(
            status_code=400,
            detail="No valid readable PDF files were processed.",
        )

    await db.commit()

    # Dispatch background summary workers AFTER db.commit() so UserDocument rows exist
    # and SQLite never hits write-lock contention during workspace creation.
    for fname in processed_files:
        await trigger_async_summary_generation(doc_name=fname, custom_keys=keys_dict)

    # Enforce maximum 3 duplicate workspaces per user
    target_docs_sorted = sorted(list(set(processed_files)))
    user_sessions = await crud.get_all_sessions(db, user_id=current_user.id)
    
    matching_workspaces_count = 0
    user_workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    for ws in user_workspaces:
        ws_docs = getattr(ws, "doc_names", None)
        if ws_docs and isinstance(ws_docs, list):
            if sorted(ws_docs) == target_docs_sorted:
                matching_workspaces_count += 1

    if matching_workspaces_count >= 3:
        raise HTTPException(
            status_code=400,
            detail=(
                f"You already have {matching_workspaces_count} workspaces with this exact set of papers. "
                "Please delete or reuse one of your existing workspaces to proceed."
            )
        )

    # Register workspace and auto-initialize first chat (Chat 1)
    default_title = f"{Path(processed_files[0]).stem} Workspace" if len(processed_files) == 1 else f"{len(processed_files)} Papers Workspace"
    chosen_title = title.strip() if title and title.strip() else default_title
    workspace, first_chat = await crud.create_workspace(
        db, 
        name=chosen_title, 
        doc_names=target_docs_sorted, 
        user_id=current_user.id
    )

    return {
        "message": f"Workspace created with {len(processed_files)} document(s).",
        "filename": ", ".join(processed_files),
        "chunks_processed": total_chunks,
        "workspace_id": workspace.id,
        "session_id": first_chat.id,
        "title": workspace.name,
        "doc_names": target_docs_sorted,
    }


# =============================================================================
# WORKSPACE & CHAT HIERARCHY ENDPOINTS
# =============================================================================

@app.get("/api/workspaces", response_model=List[WorkspaceResponse])
async def list_workspaces_endpoint(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Lists all workspaces belonging to user along with up to 3 child chats each."""
    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    resp = []
    for ws in workspaces:
        chats_summary = [
            WorkspaceChatSummary(
                id=s.id,
                workspace_id=ws.id,
                title=s.title,
                active_mode=getattr(s, "active_mode", "research") or "research",
                created_at=s.created_at,
                updated_at=s.updated_at
            )
            for s in (ws.sessions or [])
        ]
        resp.append(WorkspaceResponse(
            id=ws.id,
            name=ws.name,
            doc_names=ws.doc_names or [],
            chats=chats_summary,
            created_at=ws.created_at,
            updated_at=ws.updated_at
        ))
    return resp


@app.post("/api/workspaces/{workspace_id}/chats", response_model=ChatSessionResponse)
async def add_chat_to_workspace_endpoint(
    workspace_id: str,
    req: Optional[CreateWorkspaceChatRequest] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Creates a new chat session inside an existing workspace (enforcing max 3 chats limit)."""
    title = req.title if req else None
    try:
        new_chat = await crud.add_chat_to_workspace(
            db, 
            workspace_id=workspace_id, 
            user_id=current_user.id,
            title=title
        )
        if req and req.seed_memory_ids:
            await crud.import_context_points(
                db,
                target_session_id=new_chat.id,
                memory_ids=req.seed_memory_ids,
                user_id=current_user.id
            )
        return new_chat
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.patch("/api/workspaces/{workspace_id}/rename")
async def rename_workspace_endpoint(
    workspace_id: str,
    req: RenameWorkspaceRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Renames an existing workspace."""
    if not req.name.strip():
        raise HTTPException(status_code=400, detail="Workspace name cannot be empty.")

    ws = await crud.rename_workspace(db, workspace_id=workspace_id, new_name=req.name.strip(), user_id=current_user.id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found or unauthorized.")

    return {
        "message": "Workspace renamed successfully.",
        "id": ws.id,
        "name": ws.name,
    }


@app.delete("/api/workspaces/{workspace_id}")
async def delete_workspace_endpoint(
    workspace_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Deletes a workspace and all its child chat sessions."""
    deleted = await crud.delete_workspace(db, workspace_id=workspace_id, user_id=current_user.id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Workspace not found or unauthorized.")

    return {"message": "Workspace deleted successfully."}


@app.post("/api/workspaces", response_model=WorkspaceResponse)
async def create_workspace_json_endpoint(
    req: CreateWorkspaceRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Creates a new workspace collection (FR-17.7), optionally pre-populated with library document IDs.
    """
    doc_names = []
    if req.doc_ids:
        for did in req.doc_ids:
            doc = await crud.get_library_document(db, doc_id=did, user_id=current_user.id)
            if doc and doc.doc_name:
                doc_names.append(doc.doc_name)

    workspace, first_chat = await crud.create_workspace(
        db,
        name=req.name.strip() if req.name and req.name.strip() else "New Workspace",
        doc_names=list(dict.fromkeys(doc_names)),
        user_id=current_user.id
    )

    chats_summary = [
        WorkspaceChatSummary(
            id=first_chat.id,
            workspace_id=workspace.id,
            title=first_chat.title,
            active_mode="research",
            created_at=first_chat.created_at,
            updated_at=first_chat.updated_at
        )
    ]

    return WorkspaceResponse(
        id=workspace.id,
        name=workspace.name,
        doc_names=workspace.doc_names or [],
        chats=chats_summary,
        created_at=workspace.created_at,
        updated_at=workspace.updated_at
    )


@app.post("/api/workspaces/{workspace_id}/assign-documents", response_model=AssignWorkspaceDocumentsResponse)
async def assign_documents_to_workspace_endpoint(
    workspace_id: str,
    req: AssignWorkspaceDocumentsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Assigns one or more existing library references to a workspace collection (FR-17.7).
    """
    ws = await crud.get_workspace_by_id(db, workspace_id, user_id=current_user.id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found or unauthorized.")

    resolved_names = list(req.doc_names or [])
    if req.doc_ids:
        for did in req.doc_ids:
            doc = await crud.get_library_document(db, doc_id=did, user_id=current_user.id)
            if doc and doc.doc_name:
                resolved_names.append(doc.doc_name)

    resolved_names = list(dict.fromkeys(resolved_names))
    if not resolved_names:
        raise HTTPException(status_code=400, detail="No valid documents specified to assign.")

    updated_ws = await crud.add_documents_to_workspace(
        db=db,
        workspace_id=workspace_id,
        doc_names=resolved_names,
        user_id=current_user.id
    )

    return AssignWorkspaceDocumentsResponse(
        success=True,
        workspace_id=workspace_id,
        workspace_name=updated_ws.name if updated_ws else ws.name,
        assigned_count=len(resolved_names),
        doc_names=updated_ws.doc_names if updated_ws else [],
        message=f"Successfully assigned {len(resolved_names)} document(s) to '{ws.name}'."
    )


@app.post("/api/workspaces/{workspace_id}/remove-documents", response_model=RemoveWorkspaceDocumentsResponse)
async def remove_documents_from_workspace_endpoint(
    workspace_id: str,
    req: RemoveWorkspaceDocumentsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Removes one or more references from a workspace collection without deleting the underlying document (FR-17.7).
    """
    ws = await crud.get_workspace_by_id(db, workspace_id, user_id=current_user.id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found or unauthorized.")

    resolved_names = list(req.doc_names or [])
    if req.doc_ids:
        for did in req.doc_ids:
            doc = await crud.get_library_document(db, doc_id=did, user_id=current_user.id)
            if doc and doc.doc_name:
                resolved_names.append(doc.doc_name)

    resolved_names = list(dict.fromkeys(resolved_names))
    if not resolved_names:
        raise HTTPException(status_code=400, detail="No valid documents specified to remove.")

    updated_ws = ws
    for dname in resolved_names:
        updated_ws = await crud.remove_document_from_workspace(
            db=db,
            workspace_id=workspace_id,
            doc_name=dname,
            user_id=current_user.id
        )

    return RemoveWorkspaceDocumentsResponse(
        success=True,
        workspace_id=workspace_id,
        workspace_name=updated_ws.name if updated_ws else ws.name,
        removed_count=len(resolved_names),
        doc_names=updated_ws.doc_names if updated_ws else [],
        message=f"Removed {len(resolved_names)} document(s) from '{ws.name}'."
    )


@app.post("/api/workspaces/move-documents", response_model=MoveWorkspaceDocumentsResponse)
async def move_documents_between_workspaces_endpoint(
    req: MoveWorkspaceDocumentsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Moves references from source workspace to target workspace (FR-17.7).
    """
    source_ws = await crud.get_workspace_by_id(db, req.source_workspace_id, user_id=current_user.id)
    if not source_ws:
        raise HTTPException(status_code=404, detail="Source workspace not found.")

    target_ws = await crud.get_workspace_by_id(db, req.target_workspace_id, user_id=current_user.id)
    if not target_ws:
        raise HTTPException(status_code=404, detail="Target workspace not found.")

    resolved_names = []
    for did in req.doc_ids:
        doc = await crud.get_library_document(db, doc_id=did, user_id=current_user.id)
        if doc and doc.doc_name:
            resolved_names.append(doc.doc_name)

    resolved_names = list(dict.fromkeys(resolved_names))
    if not resolved_names:
        raise HTTPException(status_code=400, detail="No valid documents specified to move.")

    # Remove from source
    for dname in resolved_names:
        await crud.remove_document_from_workspace(db, req.source_workspace_id, dname, user_id=current_user.id)

    # Add to target
    await crud.add_documents_to_workspace(db, req.target_workspace_id, resolved_names, user_id=current_user.id)

    return MoveWorkspaceDocumentsResponse(
        success=True,
        source_workspace_id=req.source_workspace_id,
        target_workspace_id=req.target_workspace_id,
        moved_count=len(resolved_names),
        message=f"Moved {len(resolved_names)} item(s) from '{source_ws.name}' to '{target_ws.name}'."
    )



@app.get("/api/workspaces/{workspace_id}/context-points", response_model=ContextPointsResponse)
async def get_workspace_context_points_endpoint(
    workspace_id: str,
    exclude_session_id: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Retrieves verified atomic context points / memories recorded in other chats of the same workspace.
    Allows a new chat to optionally pull verified insights without expensive LLM re-extraction.
    """
    points = await crud.get_workspace_context_points(
        db,
        workspace_id=workspace_id,
        exclude_session_id=exclude_session_id,
        user_id=current_user.id
    )
    return ContextPointsResponse(
        workspace_id=workspace_id,
        context_points=[ContextPointItem(**p) for p in points]
    )


@app.post("/api/sessions/{session_id}/import-context")
async def import_context_points_endpoint(
    session_id: str,
    req: ImportContextRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Pulls chosen context points into the target session as active memories.
    Does NOT invoke any LLM calls — 100% cheap local database cloning.
    """
    try:
        imported = await crud.import_context_points(
            db,
            target_session_id=session_id,
            memory_ids=req.memory_ids,
            user_id=current_user.id
        )
        return {
            "message": f"Successfully imported {len(imported)} context point(s).",
            "imported_count": len(imported)
        }
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


# =============================================================================
# WORKSPACE PAPERS & MANAGEMENT ENDPOINTS
# =============================================================================

@app.post("/api/workspace/{session_id}/papers")
@app.post("/api/workspaces/{session_id}/papers")
async def add_papers_to_workspace(
    session_id: str,
    files: List[UploadFile] = File(...),
    custom_keys: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Adds and indexes additional PDF research papers into an existing workspace."""
    ws = await crud.get_workspace_by_id(db, session_id, user_id=current_user.id)
    session = None
    if not ws:
        user_sessions = await crud.get_all_sessions(db, user_id=current_user.id)
        session = next((s for s in user_sessions if s.id == session_id), None)
        if not session:
            raise HTTPException(status_code=404, detail="Workspace not found or unauthorized.")

    # Parse BYOK custom_keys once for all files in this batch
    keys_dict = {}
    if custom_keys:
        try:
            keys_dict = json.loads(custom_keys)
        except Exception:
            keys_dict = {}

    total_chunks = 0
    processed_files = []

    for file in files:
        filename = Path(file.filename).name
        if not filename.lower().endswith(".pdf"):
            continue

        file_path = UPLOADS_DIR / filename
        try:
            with file_path.open("wb") as buffer:
                shutil.copyfileobj(file.file, buffer)

            chunks = process_path(str(file_path))
            if chunks:
                store_chunks(chunks)
                total_chunks += len(chunks)

            file_hash = calculate_sha256(file_path)
            file_size = file_path.stat().st_size if file_path.exists() else 0
            bib_meta = extract_bibliographic_metadata(str(file_path))

            existing_doc = await crud.get_library_document_by_name(db, filename, current_user.id)
            if existing_doc:
                existing_doc.file_hash = file_hash
                existing_doc.file_size_bytes = file_size
                if not existing_doc.title and bib_meta.get("title"): existing_doc.title = bib_meta.get("title")
                if not existing_doc.authors and bib_meta.get("authors"): existing_doc.authors = bib_meta.get("authors")
                if not existing_doc.year and bib_meta.get("year"): existing_doc.year = bib_meta.get("year")
                if not existing_doc.doi and bib_meta.get("doi"): existing_doc.doi = bib_meta.get("doi")
                if not existing_doc.arxiv_id and bib_meta.get("arxiv_id"): existing_doc.arxiv_id = bib_meta.get("arxiv_id")
                if not existing_doc.venue and bib_meta.get("venue"): existing_doc.venue = bib_meta.get("venue")
            else:
                doc_entry = UserDocument(
                    user_id=current_user.id,
                    doc_name=filename,
                    file_hash=file_hash,
                    file_size_bytes=file_size,
                    title=bib_meta.get("title"),
                    authors=bib_meta.get("authors"),
                    year=bib_meta.get("year"),
                    venue=bib_meta.get("venue"),
                    doi=bib_meta.get("doi"),
                    arxiv_id=bib_meta.get("arxiv_id"),
                    item_type=bib_meta.get("item_type") or "journal_article",
                )
                db.add(doc_entry)

            await trigger_async_summary_generation(doc_name=filename, custom_keys=keys_dict)
            processed_files.append(filename)
        except Exception as e:
            print(f"Failed to process file {filename}: {str(e)}")

    if not processed_files:
        raise HTTPException(status_code=400, detail="No valid readable PDF files were processed.")

    await db.commit()

    if ws:
        updated_ws = await crud.add_documents_to_workspace(db, session_id, processed_files, user_id=current_user.id)
        return {
            "message": f"Added {len(processed_files)} document(s) to workspace.",
            "workspace_id": session_id,
            "session_id": session_id,
            "title": updated_ws.name if updated_ws else ws.name,
            "doc_names": updated_ws.doc_names if updated_ws else [],
            "chunks_processed": total_chunks,
        }
    else:
        updated_session = await crud.add_documents_to_session(db, session_id, processed_files, user_id=current_user.id)
        return {
            "message": f"Added {len(processed_files)} document(s) to workspace.",
            "session_id": session_id,
            "title": updated_session.title if updated_session else session.title,
            "doc_names": updated_session.doc_names if updated_session else [],
            "chunks_processed": total_chunks,
        }


@app.delete("/api/workspace/{session_id}/papers/{doc_name}")
@app.delete("/api/workspaces/{session_id}/papers/{doc_name}")
async def remove_paper_from_workspace(
    session_id: str,
    doc_name: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Removes a single document from an existing workspace."""
    ws = await crud.get_workspace_by_id(db, session_id, user_id=current_user.id)
    if ws:
        updated_ws = await crud.remove_document_from_workspace(db, session_id, doc_name, user_id=current_user.id)
        return {
            "message": f"Document '{doc_name}' removed from workspace.",
            "workspace_id": session_id,
            "session_id": session_id,
            "doc_names": updated_ws.doc_names if updated_ws else [],
        }
    else:
        updated_session = await crud.remove_document_from_session(db, session_id, doc_name, user_id=current_user.id)
        if not updated_session:
            raise HTTPException(status_code=404, detail="Workspace not found or document not in workspace.")

        return {
            "message": f"Document '{doc_name}' removed from workspace.",
            "session_id": session_id,
            "doc_names": updated_session.doc_names,
        }


@app.patch("/api/workspace/{session_id}/rename")
@app.patch("/api/sessions/{session_id}/rename")
async def rename_workspace_endpoint_legacy(
    session_id: str,
    req: RenameSessionRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Renames an existing workspace title (legacy compatibility)."""
    if not req.title.strip():
        raise HTTPException(status_code=400, detail="Title cannot be empty.")

    ws = await crud.get_workspace_by_id(db, session_id, user_id=current_user.id)
    if ws:
        updated_ws = await crud.rename_workspace(db, session_id, req.title.strip(), user_id=current_user.id)
        return {
            "message": "Workspace renamed successfully.",
            "session_id": session_id,
            "title": updated_ws.name if updated_ws else ws.name,
        }

    updated_session = await crud.rename_session(db, session_id, req.title.strip(), user_id=current_user.id)
    if not updated_session:
        raise HTTPException(status_code=404, detail="Workspace not found or unauthorized.")

    return {
        "message": "Workspace renamed successfully.",
        "session_id": session_id,
        "title": updated_session.title,
    }


@app.get("/api/workspace/{session_id}/papers")
@app.get("/api/workspaces/{session_id}/papers")
async def get_workspace_papers_endpoint(
    session_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Retrieves full paper catalog and bibliographic metadata for a specific workspace."""
    ws = await crud.get_workspace_by_id(db, session_id, user_id=current_user.id)
    doc_names = []
    title = ""
    if ws:
        doc_names = list(ws.doc_names or [])
        title = ws.name
    else:
        user_sessions = await crud.get_all_sessions(db, user_id=current_user.id)
        session = next((s for s in user_sessions if s.id == session_id), None)
        if not session:
            raise HTTPException(status_code=404, detail="Workspace not found or unauthorized.")
        doc_names = list(session.doc_names or [])
        title = session.title
    papers = []

    for name in doc_names:
        file_path = UPLOADS_DIR / name
        meta = {}
        if file_path.exists():
            try:
                meta = extract_bibliographic_metadata(str(file_path))
            except Exception:
                meta = {}

        raw_title = meta.get("title") or name.replace(".pdf", "").replace("_", " ").title()
        raw_authors = meta.get("authors")
        
        if raw_authors and raw_title:
            import re
            norm_a = re.sub(r'[^a-z0-9]', '', raw_authors.lower())
            norm_t = re.sub(r'[^a-z0-9]', '', raw_title.lower())
            norm_name = re.sub(r'[^a-z0-9]', '', name.replace(".pdf", "").lower())
            if (
                norm_a == norm_t 
                or norm_a in norm_t 
                or norm_t in norm_a 
                or norm_a == norm_name 
                or norm_a in norm_name
            ):
                if len(norm_t) <= 6 and len(norm_a) > 8:
                    raw_title = raw_authors
                raw_authors = None

        papers.append({
            "doc_name": name,
            "title": raw_title,
            "authors": raw_authors,
            "year": meta.get("year"),
            "formatted_citation": meta.get("formatted_citation"),
            "tier": meta.get("tier", 3)
        })

    return {
        "session_id": session.id,
        "title": session.title,
        "papers": papers,
        "total_papers": len(papers),
    }



# =============================================================================
# LITERATURE REVIEW STUDIO ENDPOINT
# =============================================================================

_LIT_REVIEW_JOBS: Dict[str, Dict[str, Any]] = {}
_LIT_REVIEW_TASKS: set = set()
_LIT_REVIEW_JOB_TTL_SECONDS = 1200


def _prune_lit_review_jobs() -> None:
    """Evicts completed/failed/stale in-memory literature review jobs past TTL."""
    now = time.time()
    expired = [
        jid for jid, job in _LIT_REVIEW_JOBS.items()
        if now - (job.get("finished_at") or job.get("created_at") or now) > _LIT_REVIEW_JOB_TTL_SECONDS
    ]
    for jid in expired:
        _LIT_REVIEW_JOBS.pop(jid, None)


async def _try_inline_literature_review(
    query: str,
    sanitized_query: str,
    plan: Dict[str, Any],
    target_documents: List[str],
    papers_meta: Dict[str, Dict[str, Any]],
    model_name: Optional[str],
    keys: Dict[str, Any],
    mode: str,
) -> tuple[Optional[Dict[str, Any]], Dict[str, Any]]:
    """Runs Literature Review Studio inline for explicit chat literature-review requests."""
    review_docs = plan.get("target_docs") or target_documents
    review_res = await asyncio.to_thread(
        generate_literature_review,
        doc_names=review_docs,
        research_focus=plan.get("focus_topic") or sanitized_query,
        depth="detailed",
        model_name=model_name,
        custom_keys=keys,
        custom_headings=plan.get("custom_headings") or None,
        papers_metadata=papers_meta,
    )
    if not review_res or "error" in review_res:
        return None, {}

    used_docs = review_res.get("doc_names") or review_docs
    paper_label = f"{len(used_docs)} papers" if len(used_docs) != 1 else "1 paper"
    title = review_res.get("title") or "Literature Review"
    result = {
        "query": query,
        "answer": (
            f"I have synthesized a literature review across {paper_label}: **{title}**.\n\n"
            "Open it in Literature Review Studio to read or download the PDF."
        ),
        "thinking_process": None,
        "sources_used": [{"doc_name": d, "page_number": 1} for d in used_docs],
        "mode_applied": mode,
        "guardrails": None,
    }
    return result, {"type": "literature_review", "monograph": review_res}


def _build_bibliography_context(papers_metadata: Dict[str, Dict[str, Any]]) -> str:
    """Formats paper titles, authors, years, identifiers, and BibTeX entries for LLM context."""
    if not papers_metadata:
        return ""
    blocks: List[str] = []
    for doc_name, meta in papers_metadata.items():
        title = meta.get("title") or doc_name
        authors = meta.get("authors") or "Unknown"
        year = meta.get("year") or "n.d."
        venue = meta.get("venue") or ""
        doi = meta.get("doi") or ""
        bibtex = format_bibtex({**meta, "doc_name": doc_name})
        header = f"- File: `{doc_name}` | Title: {title} | Authors: {authors} | Year: {year}"
        if venue:
            header += f" | Venue: {venue}"
        if doi:
            header += f" | DOI: {doi}"
        blocks.append(f"{header}\n  BibTeX:\n```bibtex\n{bibtex}\n```")
    return "\n".join(blocks)


async def _collect_papers_metadata(
    db: AsyncSession, user_id: str, doc_names: List[str]
) -> Dict[str, Dict[str, Any]]:
    """Collects title/author/year/venue/doi metadata for literature review bibliography entries."""
    import asyncio
    library_docs = await crud.get_user_library(db, user_id=user_id)
    by_name = {d.doc_name: d for d in library_docs}
    uploads_root = UPLOADS_DIR.resolve()
    meta_map: Dict[str, Dict[str, Any]] = {}
    for name in doc_names:
        doc = by_name.get(name)
        meta: Dict[str, Any] = {
            "title": getattr(doc, "title", None) if doc else None,
            "authors": getattr(doc, "authors", None) if doc else None,
            "year": getattr(doc, "year", None) if doc else None,
            "venue": getattr(doc, "venue", None) if doc else None,
            "doi": getattr(doc, "doi", None) if doc else None,
            "url": getattr(doc, "url", None) if doc else None,
        }
        if not meta["title"] or not meta["authors"]:
            try:
                pdf_path = (UPLOADS_DIR / name).resolve()
                if pdf_path.is_relative_to(uploads_root) and pdf_path.exists():
                    extracted = await asyncio.to_thread(extract_bibliographic_metadata, str(pdf_path))
                    meta["title"] = meta["title"] or extracted.get("title")
                    meta["authors"] = meta["authors"] or extracted.get("authors")
                    meta["year"] = meta["year"] or extracted.get("year")
                    meta["doi"] = meta["doi"] or extracted.get("doi")
            except Exception as meta_err:
                print(f"[LiteratureReview] Metadata fallback for '{name}': {meta_err}")
        meta_map[name] = {k: v for k, v in meta.items() if v}
    return meta_map


async def _persist_review_artifact(
    db: AsyncSession,
    user_id: str,
    session_id: Optional[str],
    result: Dict[str, Any],
    fallback_docs: Optional[List[str]],
) -> None:
    if not session_id or not result or "error" in result:
        return
    try:
        session = await crud.get_session_by_id(db, session_id, user_id=user_id)
        if not session:
            return
        target_docs = result.get("doc_names") or fallback_docs or []
        paper_count = len(target_docs)
        paper_label = f"{paper_count} papers" if paper_count != 1 else "1 paper"
        title = result.get("title") or "Literature Review"
        msg_text = (
            f"I have synthesized a literature review across {paper_label}: **{title}**.\n\n"
            f"Open it in Literature Review Studio to read or download the PDF."
        )
        sources = [{"doc_name": d, "page_number": 1} for d in target_docs]
        await crud.add_message(
            db,
            session_id=session_id,
            sender="bot",
            text=msg_text,
            sources=sources,
            meta={"type": "literature_review", "monograph": result},
        )
    except Exception as persist_err:
        print(f"[LiteratureReview] Failed to persist chat artifact message: {persist_err}")


@app.post("/api/workspace/literature-review")
async def create_literature_review(
    request: ReviewRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Generates a structured academic literature review across workspace documents.
    """
    import asyncio
    is_byok = is_byok_request(request.model_name, request.custom_keys)
    user_identifier = current_user.id if current_user and hasattr(current_user, "id") and current_user.id else "guest"
    allowed, used, remaining = await check_token_quota(db, user_identifier, is_byok=is_byok)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Daily quota of {DAILY_TOKEN_LIMIT:,} tokens reached. Quota resets at midnight UTC, or add your own free API key in Settings for unlimited queries."
        )

    scoped_docs = await _scoped_doc_names(db, current_user.id, request.doc_names)
    if not scoped_docs:
        return {
            "error": "No indexed research papers found in workspace.",
            "content": "Please upload PDF documents before generating a literature review.",
        }

    papers_meta = await _collect_papers_metadata(db, current_user.id, scoped_docs)

    try:
        result = await asyncio.to_thread(
            generate_literature_review,
            doc_names=scoped_docs,
            research_focus=request.research_focus or "",
            depth=request.depth or "detailed",
            model_name=request.model_name or "bedrock/us.amazon.nova-lite-v1:0",
            custom_keys=request.custom_keys or {},
            custom_headings=request.custom_headings,
            papers_metadata=papers_meta,
        )
        if "error" in result and not result.get("content"):
            raise HTTPException(status_code=400, detail=result["error"])

        review_tokens = estimate_tokens(result.get("content")) + (len(scoped_docs) * 2500)
        await record_token_usage(db, user_identifier, review_tokens, is_byok=is_byok)
        await _persist_review_artifact(db, current_user.id, request.session_id, result, scoped_docs)
        return result
    except HTTPException:
        raise
    except Exception as e:
        import traceback
        traceback.print_exc()
        err_msg = str(e)
        if "currently unavailable" in err_msg or "No API key" in err_msg:
            raise HTTPException(status_code=503, detail=err_msg)
        raise HTTPException(status_code=500, detail=f"Literature review generation failed: {err_msg}")


@app.post("/api/workspace/literature-review/start")
async def start_literature_review_job(
    request: ReviewRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Starts literature review synthesis asynchronously and returns a job_id for live stage polling."""
    import asyncio
    _prune_lit_review_jobs()
    active_user_jobs = sum(
        1 for j in _LIT_REVIEW_JOBS.values()
        if j.get("user_id") == current_user.id and j.get("status") == "running"
    )
    if active_user_jobs >= 2:
        raise HTTPException(
            status_code=429,
            detail="Another literature review is already running. Please wait for it to finish.",
        )

    is_byok = is_byok_request(request.model_name, request.custom_keys)
    user_identifier = current_user.id if current_user and hasattr(current_user, "id") and current_user.id else "guest"
    allowed, _used, _remaining = await check_token_quota(db, user_identifier, is_byok=is_byok)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Daily quota of {DAILY_TOKEN_LIMIT:,} tokens reached. Quota resets at midnight UTC, or add your own free API key in Settings for unlimited queries.",
        )

    scoped_docs = await _scoped_doc_names(db, current_user.id, request.doc_names)
    if not scoped_docs:
        raise HTTPException(status_code=400, detail="No indexed research papers found in workspace.")

    papers_meta = await _collect_papers_metadata(db, current_user.id, scoped_docs)
    job_id = str(uuid.uuid4())
    heading_count = len(request.custom_headings or []) or 5
    _LIT_REVIEW_JOBS[job_id] = {
        "user_id": current_user.id,
        "status": "running",
        "completed": 0,
        "total": heading_count + 4,
        "percent": 5,
        "stage": "Starting literature review...",
        "result": None,
        "error": None,
        "created_at": time.time(),
        "finished_at": None,
    }

    def _on_progress(completed: int, total: int, stage: str) -> None:
        job = _LIT_REVIEW_JOBS.get(job_id)
        if job:
            job["completed"] = completed
            job["total"] = max(1, total)
            job["percent"] = min(98, max(5, int((completed / max(1, total)) * 100)))
            job["stage"] = stage

    async def _run_job() -> None:
        try:
            result = await asyncio.to_thread(
                generate_literature_review,
                doc_names=scoped_docs,
                research_focus=request.research_focus or "",
                depth=request.depth or "detailed",
                model_name=request.model_name or "bedrock/us.amazon.nova-lite-v1:0",
                custom_keys=request.custom_keys or {},
                custom_headings=request.custom_headings,
                papers_metadata=papers_meta,
                progress_callback=_on_progress,
            )
            if "error" in result and not result.get("content"):
                _LIT_REVIEW_JOBS[job_id]["status"] = "failed"
                _LIT_REVIEW_JOBS[job_id]["error"] = result["error"]
                _LIT_REVIEW_JOBS[job_id]["finished_at"] = time.time()
                return

            async with SessionLocal() as job_db:
                review_tokens = estimate_tokens(result.get("content")) + (len(scoped_docs) * 2500)
                await record_token_usage(job_db, user_identifier, review_tokens, is_byok=is_byok)
                await _persist_review_artifact(job_db, current_user.id, request.session_id, result, scoped_docs)

            _LIT_REVIEW_JOBS[job_id]["status"] = "completed"
            _LIT_REVIEW_JOBS[job_id]["percent"] = 100
            _LIT_REVIEW_JOBS[job_id]["stage"] = "Completed"
            _LIT_REVIEW_JOBS[job_id]["result"] = result
            _LIT_REVIEW_JOBS[job_id]["finished_at"] = time.time()
        except Exception as e:
            _LIT_REVIEW_JOBS[job_id]["status"] = "failed"
            _LIT_REVIEW_JOBS[job_id]["error"] = str(e)
            _LIT_REVIEW_JOBS[job_id]["finished_at"] = time.time()

    task = asyncio.create_task(_run_job())
    _LIT_REVIEW_TASKS.add(task)
    task.add_done_callback(_LIT_REVIEW_TASKS.discard)
    return {"job_id": job_id}


@app.get("/api/workspace/literature-review/status/{job_id}")
async def get_literature_review_job_status(
    job_id: str,
    current_user: User = Depends(get_current_user),
):
    _prune_lit_review_jobs()
    job = _LIT_REVIEW_JOBS.get(job_id)
    if not job or job.get("user_id") != current_user.id:
        raise HTTPException(status_code=404, detail="Literature review job not found.")
    return {
        "status": job["status"],
        "completed": job["completed"],
        "total": job["total"],
        "percent": job["percent"],
        "stage": job["stage"],
        "result": job["result"] if job["status"] == "completed" else None,
        "error": job["error"] if job["status"] == "failed" else None,
    }


@app.post("/api/workspace/literature-review/pdf")
async def export_literature_review_pdf(
    monograph: Dict[str, Any],
    current_user: User = Depends(get_current_user),
):
    """
    Compiles an academic monograph into a publication-grade vector XeTeX PDF using Tectonic.
    """
    import asyncio
    import re
    from backend.rag.latex_compiler import compile_monograph_to_pdf_bytes

    try:
        pdf_bytes = await asyncio.to_thread(compile_monograph_to_pdf_bytes, monograph)
        title = monograph.get("title", "Literature_Review")
        safe_title = re.sub(r"[^a-zA-Z0-9_\-]", "_", title)[:60]
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="{safe_title}.pdf"'
            }
        )
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"LaTeX compilation failed: {str(e)}")


@app.post("/api/workspace/literature-review/latex-zip")
async def export_literature_review_zip(
    monograph: Dict[str, Any],
    current_user: User = Depends(get_current_user),
):
    """
    Packages monograph into an Overleaf-ready LaTeX project (.zip) containing main.tex, sections/, and references.bib.
    """
    import asyncio
    import re
    from backend.rag.latex_compiler import create_latex_project_zip_bytes

    try:
        zip_bytes = await asyncio.to_thread(create_latex_project_zip_bytes, monograph)
        title = monograph.get("title", "Literature_Review")
        safe_title = re.sub(r"[^a-zA-Z0-9_\-]", "_", title)[:60]
        return Response(
            content=zip_bytes,
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="{safe_title}_latex.zip"'
            }
        )
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"LaTeX zip packaging failed: {str(e)}")


@app.get("/api/user/token-quota")
async def get_user_token_quota(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Returns today's token consumption and remaining allowance for server-funded models."""
    user_identifier = current_user.id if current_user and hasattr(current_user, "id") and current_user.id else "guest"
    allowed, used, remaining = await check_token_quota(db, user_identifier, is_byok=False)
    return {
        "daily_limit": DAILY_TOKEN_LIMIT,
        "tokens_used": used,
        "tokens_remaining": remaining,
        "resets_at": "00:00 UTC",
    }


@app.get("/api/documents", response_model=DocumentListResponse)
def list_documents():
    """Lists all documents stored in the vector database along with chunk counts."""
    try:
        collection = get_or_create_collection()
        all_data = collection.get(include=["metadatas"], limit=10000)

        doc_counts = {}
        if all_data and all_data.get("metadatas"):
            for meta in all_data["metadatas"]:
                if meta and "source" in meta:
                    source = meta["source"]
                    doc_counts[source] = doc_counts.get(source, 0) + 1

        docs_list = [
            DocumentListItem(doc_name=name, chunk_count=count)
            for name, count in doc_counts.items()
        ]

        return DocumentListResponse(
            documents=docs_list,
            total_documents=len(docs_list),
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to retrieve documents: {str(e)}")


# =============================================================================
# FR-13: ASSISTED ACADEMIC DOCUMENT WRITER ENDPOINTS
# =============================================================================

@app.get("/api/editor/draft/{session_id}", response_model=DraftResponse)
async def get_draft(
    session_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Retrieves the active academic manuscript draft for a workspace session."""
    if not await crud.get_session_by_id(db, session_id, user_id=current_user.id):
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        draft = await crud.get_workspace_draft(db, session_id)
        if not draft:
            # Create and return a blank initialized draft
            draft = await crud.save_workspace_draft(
                db, 
                session_id=session_id, 
                title="Untitled Academic Draft",
                content_html="<h2>Abstract</h2><p>Begin drafting your academic synthesis or literature review here...</p>",
                content_markdown="## Abstract\n\nBegin drafting your academic synthesis or literature review here...",
                citations_data=[]
            )
        return DraftResponse(
            id=draft.id,
            session_id=draft.session_id,
            title=draft.title or "Untitled Academic Draft",
            content_html=draft.content_html or "",
            content_markdown=draft.content_markdown or "",
            citations_data=draft.citations_data or [],
            updated_at=draft.updated_at
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch draft: {str(e)}")


@app.post("/api/editor/draft", response_model=DraftResponse)
async def save_draft(
    request: DraftSaveRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Persists or auto-saves the academic manuscript draft and bibliography."""
    if not await crud.get_session_by_id(db, request.session_id, user_id=current_user.id):
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        draft = await crud.save_workspace_draft(
            db,
            session_id=request.session_id,
            title=request.title,
            content_html=request.content_html,
            content_markdown=request.content_markdown,
            citations_data=request.citations_data
        )
        return DraftResponse(
            id=draft.id,
            session_id=draft.session_id,
            title=draft.title,
            content_html=draft.content_html,
            content_markdown=draft.content_markdown,
            citations_data=draft.citations_data or [],
            updated_at=draft.updated_at
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save draft: {str(e)}")


# -----------------------------------------------------------------------------
# Standalone writer documents (not tied to a chat session)
# -----------------------------------------------------------------------------

def _writer_doc_response(doc) -> WriterDocResponse:
    return WriterDocResponse(
        id=doc.id,
        title=doc.title,
        session_id=doc.session_id,
        content_html=doc.content_html or "",
        citations_data=doc.citations_data or [],
        created_at=doc.created_at,
        updated_at=doc.updated_at,
    )


@app.get("/api/writer/docs", response_model=List[WriterDocMeta])
async def list_writer_docs_endpoint(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Lists the caller's writer documents: metadata only, no content."""
    docs = await crud.list_writer_docs(db, user_id=current_user.id)
    return [
        WriterDocMeta(
            id=d.id,
            title=d.title,
            session_id=d.session_id,
            created_at=d.created_at,
            updated_at=d.updated_at,
        )
        for d in docs
    ]


@app.post("/api/writer/docs", response_model=WriterDocResponse, status_code=201)
async def create_writer_doc_endpoint(
    req: WriterDocCreateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    try:
        doc = await crud.create_writer_doc(
            db, user_id=current_user.id, title=req.title,
            content_html=req.content_html, citations_data=req.citations_data,
            session_id=req.session_id,
        )
    except crud.WriterDocLimit as e:
        raise HTTPException(status_code=409, detail=str(e))
    return _writer_doc_response(doc)


@app.get("/api/writer/docs/{doc_id}", response_model=WriterDocResponse)
async def get_writer_doc_endpoint(
    doc_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    doc = await crud.get_writer_doc(db, doc_id=doc_id, user_id=current_user.id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")
    return _writer_doc_response(doc)


@app.put("/api/writer/docs/{doc_id}", response_model=WriterDocResponse)
async def update_writer_doc_endpoint(
    doc_id: str,
    req: WriterDocUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Updates the fields sent (null/omitted fields are left alone) and bumps updated_at."""
    fields = {k: v for k, v in req.model_dump(exclude_unset=True).items() if v is not None}
    doc = await crud.update_writer_doc(db, doc_id=doc_id, user_id=current_user.id, fields=fields)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found.")
    return _writer_doc_response(doc)


@app.delete("/api/writer/docs/{doc_id}")
async def delete_writer_doc_endpoint(
    doc_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    if not await crud.delete_writer_doc(db, doc_id=doc_id, user_id=current_user.id):
        raise HTTPException(status_code=404, detail="Document not found.")
    return {"status": "success", "doc_id": doc_id}


class WriterLatexExportRequest(BaseModel):
    title: Optional[str] = "Untitled Document"
    html: str = ""
    citations: List[Dict[str, Any]] = []
    style: Optional[str] = "ieee"


@app.post("/api/writer/export/latex-zip")
async def export_writer_latex_zip_endpoint(
    req: WriterLatexExportRequest,
    current_user: User = Depends(get_current_user),
):
    """Exports a Document Writer draft as a LaTeX project (.zip) containing main.tex and ref.bib."""
    import asyncio
    from backend.rag.writer_latex import create_writer_latex_zip_bytes

    try:
        zip_bytes = await asyncio.to_thread(
            create_writer_latex_zip_bytes,
            req.title or "Untitled Document",
            req.html or "",
            req.citations or [],
            req.style or "ieee",
        )
        safe_title = re.sub(r"[^a-zA-Z0-9_\-]", "_", req.title or "document")[:60]
        return Response(
            content=zip_bytes,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{safe_title}_latex.zip"'},
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Writer LaTeX export failed: {str(e)}")


async def _scoped_doc_names(db: AsyncSession, user_id: str, requested: Optional[List[str]]) -> List[str]:
    """Doc names a vector search may touch for this user: their own library, narrowed to the
    request's names when given. Never None, and empty means "search nothing"."""
    owned = await crud.get_owned_doc_names(db, user_id)
    if requested:
        return [d for d in dict.fromkeys(requested) if d in owned]
    return sorted(owned)


@app.post("/api/editor/find-citations", response_model=FindCitationsResponse)
async def find_citations(
    request: FindCitationsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Semantic Citation Engine:
    Executes real-time cosine vector similarity search over workspace ChromaDB chunks
    for a highlighted sentence or academic claim.
    """
    clean_query = request.query.strip()
    if not clean_query:
        return FindCitationsResponse(query="", candidates=[], total_matches=0)

    allowed_docs = await _scoped_doc_names(db, current_user.id, request.doc_names)
    if not allowed_docs:
        return FindCitationsResponse(query=clean_query, candidates=[], total_matches=0)

    try:
        results = await asyncio.to_thread(
            search_similar_chunks,
            query=clean_query,
            top_k=request.top_k,
            doc_names=allowed_docs,
        )

        candidates: List[CitationCandidate] = []
        if results and results.get("documents") and results["documents"][0]:
            docs = results["documents"][0]
            metas = results["metadatas"][0]
            distances = results.get("distances", [[]])[0] if results.get("distances") else [None] * len(docs)

            for text, meta, dist in zip(docs, metas, distances):
                doc_name = meta.get("source", "Unknown Document")
                page_number = int(meta.get("page_number", 1))
                chunk_id = meta.get("chunk_id", f"chunk_{doc_name}_{page_number}")
                
                # Check if chunk metadata already has complete bibliographic information
                paper_title = meta.get("paper_title")
                authors = meta.get("authors")
                year = meta.get("year")
                formatted_citation = meta.get("formatted_citation")
                
                # If missing or incomplete (legacy index), dynamically extract and cache
                if not authors or not year or not paper_title or paper_title == doc_name:
                    pdf_full_path = UPLOADS_DIR / doc_name
                    if pdf_full_path.exists():
                        bib = await asyncio.to_thread(extract_bibliographic_metadata, str(pdf_full_path))
                        paper_title = bib.get("title") or paper_title or doc_name
                        authors = bib.get("authors") or authors
                        year = bib.get("year") or year
                        formatted_citation = bib.get("formatted_citation") or formatted_citation

                if not paper_title:
                    paper_title = doc_name.replace(".pdf", "").replace("_", " ").replace("-", " ").title()

                # Cosine distance to similarity percentage
                similarity = max(0.0, min(1.0, round(1.0 - float(dist), 4))) if dist is not None else None
                
                # Clean excerpt snippet
                excerpt_clean = " ".join(text.split())
                if len(excerpt_clean) > 280:
                    excerpt_clean = excerpt_clean[:280] + "…"

                formatted_ref = f"{paper_title}, Page {page_number}"

                candidates.append(
                    CitationCandidate(
                        chunk_id=chunk_id,
                        doc_name=doc_name,
                        page_number=page_number,
                        similarity_score=similarity,
                        excerpt=excerpt_clean,
                        formatted_ref=formatted_ref,
                        paper_title=paper_title,
                        authors=authors,
                        year=year,
                        formatted_citation=formatted_citation
                    )
                )

        # Sort candidates descending by similarity score
        candidates.sort(key=lambda c: c.similarity_score if c.similarity_score is not None else -1.0, reverse=True)

        return FindCitationsResponse(
            query=clean_query,
            candidates=candidates,
            total_matches=len(candidates)
        )
    except Exception:
        logging.getLogger(__name__).exception("find-citations failed")
        raise HTTPException(status_code=500, detail="Citation search failed. Please try again.")


@app.post("/api/editor/ask-ai", response_model=EditorAskAIResponse)
async def editor_ask_ai(
    request: EditorAskAIRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Inline Context Assistant:
    Processes focused instructions (critique, expand, rewrite, formalize)
    on highlighted text excerpts, strictly grounded in workspace papers.
    """
    selection = request.selection.strip()
    instruction = request.instruction.strip()
    keys = request.custom_keys or {}

    if not selection or not instruction:
        raise HTTPException(status_code=400, detail="Selection and instruction must not be empty.")

    # Tier 1 input rails on the instruction.
    # A block returns the rail's refusal text as the answer, as generate_answer does.
    instruction_guard = GuardrailPipeline.run_input_rails(instruction)
    # The selection is the user's own document text, not an instruction: redact and length-check it,
    # but never block it on the injection check (papers about prompt injection are in scope).
    selection_guard = check_input_rails(selection, max_chars=20000, check_injection=False)
    if instruction_guard.action == RailAction.BLOCK:
        return EditorAskAIResponse(
            selection=selection,
            instruction=instruction,
            result=instruction_guard.sanitized_text,
            thinking_process=None,
            sources_used=[],
            blocked=True,
        )
    selection = selection_guard.sanitized_text
    instruction = instruction_guard.sanitized_text

    # Only this user's own library is ever searched; no documents means no retrieval.
    allowed_docs = await _scoped_doc_names(db, current_user.id, request.doc_names)

    try:
        # Retrieve supporting context chunks from workspace documents
        combined_query = f"{selection} {instruction}"
        sim_results = await asyncio.to_thread(
            search_similar_chunks,
            query=combined_query,
            top_k=4,
            doc_names=allowed_docs,
        ) if allowed_docs else {}

        retrieved_chunks = []
        sources = []
        if sim_results and sim_results.get("documents") and sim_results["documents"][0]:
            for text, meta in zip(sim_results["documents"][0], sim_results["metadatas"][0]):
                d_name = meta.get("source", "Document")
                p_num = int(meta.get("page_number", 1))
                retrieved_chunks.append({
                    "chunk_id": meta.get("chunk_id", ""),
                    "doc_name": d_name,
                    "page_number": p_num,
                    "content": text
                })
                sources.append({"chunk_id": meta.get("chunk_id", ""), "doc_name": d_name, "page_number": p_num})

        context_block = build_context_block(retrieved_chunks)

        editor_prompt = f"""
You are ScholarsMate's In-Editor Academic Assistant.
The researcher is writing an academic draft and highlighted this focal passage:
---
"{selection}"
---

User Instruction:
"{instruction}"

### RETRIEVED EVIDENCE FROM WORKSPACE PAPERS:
{context_block}

### INSTRUCTIONS:
1. Provide a direct, authoritative, and academic response directly addressing the user's instruction.
2. If rewriting or expanding the passage, output the refined text clearly so the author can immediately replace or insert it.
3. If factual statements are drawn from the retrieved papers, cite them with [Doc_Name, p.X].
4. Maintain formal academic prose and conciseness.
""".strip()

        target_model = normalize_litellm_model_id(request.model_name) or "gemini/gemini-3.7-flash"

        chat_completion = await asyncio.to_thread(
            _execute_completion_with_fallback,
            model_name=target_model,
            messages=[{"role": "user", "content": editor_prompt}],
            custom_keys=keys,
            temperature=0.2,
            max_tokens=1500,
        )

        extracted = extract_reasoning_and_content(chat_completion)

        # Tier 3 output rails: secret redaction and citation provenance, as in /query.
        answer_text, sources, _out_guard = GuardrailPipeline.run_output_rails(
            generated_text=extracted.answer,
            extracted_citations=sources,
            retrieved_chunks=retrieved_chunks,
        )

        return EditorAskAIResponse(
            selection=selection,
            instruction=instruction,
            result=answer_text,
            thinking_process=redact_secrets(extracted.thinking) or None,
            sources_used=sources
        )
    except Exception:
        logging.getLogger(__name__).exception("ask-ai failed")
        raise HTTPException(status_code=500, detail="The AI assistant could not complete that request. Please try again.")


# =============================================================================
# BRAIN MEMORY REST API ENDPOINTS
# =============================================================================

@app.get("/api/brain/memories", response_model=BrainMemoriesListResponse)
async def list_brain_memories(
    workspace_id: Optional[str] = None,
    scope: Optional[str] = None,
    category: Optional[str] = None,
    active_only: bool = False,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Retrieves all persistent memories, preferences, and workspace thoughts for the current user."""
    try:
        memories = await crud.get_brain_memories(
            db=db,
            user_id=current_user.id,
            workspace_id=workspace_id,
            scope=scope,
            category=category,
            active_only=active_only
        )
        items = [
            BrainMemoryResponse(
                id=m.id,
                user_id=m.user_id,
                workspace_id=m.workspace_id,
                session_id=m.session_id,
                scope=m.scope,
                category=m.category,
                thought=m.thought,
                is_active=m.is_active,
                created_at=m.created_at,
                updated_at=m.updated_at
            )
            for m in memories
        ]
        return BrainMemoriesListResponse(memories=items, total=len(items))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch brain memories: {str(e)}")


@app.post("/api/brain/memories", response_model=BrainMemoryResponse)
async def create_brain_memory(
    request: CreateBrainMemoryRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Manually creates or records a workspace decision, parameter, or research finding."""
    try:
        memory = await crud.add_brain_memory(
            db=db,
            user_id=current_user.id,
            thought=request.thought,
            scope=request.scope or "workspace",
            category=request.category or "decision",
            workspace_id=request.workspace_id,
            session_id=request.session_id,
            is_active=request.is_active
        )
        return BrainMemoryResponse(
            id=memory.id,
            user_id=memory.user_id,
            workspace_id=memory.workspace_id,
            session_id=memory.session_id,
            scope=memory.scope,
            category=memory.category,
            thought=memory.thought,
            is_active=memory.is_active,
            created_at=memory.created_at,
            updated_at=memory.updated_at
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to create brain memory: {str(e)}")


@app.patch("/api/brain/memories/{memory_id}", response_model=BrainMemoryResponse)
async def update_brain_memory(
    memory_id: str,
    request: UpdateBrainMemoryRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Edits or toggles an existing memory in Brain."""
    try:
        memory = await crud.update_brain_memory(
            db=db,
            memory_id=memory_id,
            user_id=current_user.id,
            thought=request.thought,
            category=request.category,
            scope=request.scope,
            workspace_id=request.workspace_id,
            is_active=request.is_active
        )
        if not memory:
            raise HTTPException(status_code=404, detail="Brain memory record not found.")

        return BrainMemoryResponse(
            id=memory.id,
            user_id=memory.user_id,
            workspace_id=memory.workspace_id,
            scope=memory.scope,
            category=memory.category,
            thought=memory.thought,
            is_active=memory.is_active,
            created_at=memory.created_at,
            updated_at=memory.updated_at
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update brain memory: {str(e)}")


@app.delete("/api/brain/memories/{memory_id}")
async def delete_brain_memory(
    memory_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Erases a single memory record from Brain."""
    try:
        deleted = await crud.delete_brain_memory(db=db, memory_id=memory_id, user_id=current_user.id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Brain memory record not found.")
        return {"status": "success", "message": "Memory erased from Brain.", "memory_id": memory_id}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete brain memory: {str(e)}")


@app.delete("/api/brain/memories")
async def clear_all_brain_memories(
    scope: Optional[str] = None,
    workspace_id: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Batch clears memories from Brain for current user."""
    try:
        cleared_count = await crud.clear_brain_memories(
            db=db,
            user_id=current_user.id,
            scope=scope,
            workspace_id=workspace_id
        )
        return {"status": "success", "cleared_count": cleared_count}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to clear brain memories: {str(e)}")


@app.post("/api/brain/consolidate", response_model=BrainMemoriesListResponse)
async def consolidate_brain_memories_endpoint(
    request: ConsolidateBrainRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    On-demand consolidation: extracts durable decisions, parameters, and paper findings
    from the specified chat session and immediately returns the refreshed workspace blueprint.
    """
    try:
        if request.session_id:
            db_messages = await crud.get_session_messages(db, session_id=request.session_id)
            if db_messages:
                dialogue_window = [
                    {"sender": m.sender, "text": m.text}
                    for m in db_messages[-20:]
                ]
                await consolidate_batch_memories_async(
                    user_id=current_user.id,
                    session_id=request.session_id,
                    dialogue_window=dialogue_window,
                    model_name=request.model_name,
                    custom_keys=request.custom_keys,
                    workspace_id=request.workspace_id,
                )

        memories = await crud.get_brain_memories(
            db=db,
            user_id=current_user.id,
            workspace_id=request.workspace_id,
            active_only=False
        )
        items = [
            BrainMemoryResponse(
                id=m.id,
                user_id=m.user_id,
                workspace_id=m.workspace_id,
                session_id=m.session_id,
                scope=m.scope,
                category=m.category,
                thought=m.thought,
                is_active=m.is_active,
                created_at=m.created_at,
                updated_at=m.updated_at
            )
            for m in memories
        ]
        return BrainMemoriesListResponse(memories=items, total=len(items))
    except Exception as e:
        logger.warning(f"On-demand brain consolidation failed: {e}")
        memories = await crud.get_brain_memories(
            db=db,
            user_id=current_user.id,
            workspace_id=request.workspace_id,
            active_only=False
        )
        items = [
            BrainMemoryResponse(
                id=m.id,
                user_id=m.user_id,
                workspace_id=m.workspace_id,
                session_id=m.session_id,
                scope=m.scope,
                category=m.category,
                thought=m.thought,
                is_active=m.is_active,
                created_at=m.created_at,
                updated_at=m.updated_at
            )
            for m in memories
        ]
        return BrainMemoriesListResponse(memories=items, total=len(items))


# =============================================================================
# FR-17: ACADEMIC REFERENCE MANAGER & LIBRARY ENDPOINTS
# =============================================================================

def _build_library_item(doc: UserDocument, workspace_map: Dict[str, List[Dict[str, str]]]) -> LibraryItem:
    linked_ws = workspace_map.get(doc.doc_name, [])
    pdf_path = (UPLOADS_DIR / doc.doc_name) if doc.doc_name else None
    disk_file_exists = bool(pdf_path and pdf_path.is_file() and pdf_path.stat().st_size > 0)
    has_pdf = bool(
        doc.doc_name
        and doc.doc_name.lower().endswith(".pdf")
        and (disk_file_exists or (doc.file_size_bytes or 0) > 0)
    )
    actual_file_size = (
        doc.file_size_bytes
        if (doc.file_size_bytes or 0) > 0
        else (pdf_path.stat().st_size if disk_file_exists else 0)
    )
    return LibraryItem(
        id=doc.id,
        doc_name=doc.doc_name,
        file_hash=doc.file_hash,
        item_type=doc.item_type or "journal_article",
        title=doc.title,
        authors=doc.authors,
        year=doc.year,
        venue=doc.venue,
        doi=doc.doi,
        arxiv_id=doc.arxiv_id,
        url=doc.url,
        abstract=doc.abstract,
        tags=list(doc.tags or []),
        notes=doc.notes,
        file_size_bytes=actual_file_size,
        has_pdf=has_pdf,
        summary_cache=doc.summary_cache,
        summary_generated_at=doc.summary_generated_at,
        created_at=doc.created_at,
        updated_at=doc.updated_at,
        workspaces=[WorkspaceReference(id=ws["id"], name=ws["name"]) for ws in linked_ws]
    )


@app.get("/api/library", response_model=LibraryListResponse)
async def list_user_library(
    tag: Optional[str] = None,
    workspace_id: Optional[str] = None,
    search: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Fetches user library with metadata, AI summaries, and linked workspaces."""
    try:
        docs = await crud.get_user_library(
            db=db,
            user_id=current_user.id,
            tag=tag,
            workspace_id=workspace_id,
            search=search
        )
        workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
        
        # Build mapping of doc_name -> list of workspace references
        ws_map: Dict[str, List[Dict[str, str]]] = {}
        for ws in workspaces:
            for d in (ws.doc_names or []):
                ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

        # Collect all unique tags across all documents of the user
        all_user_docs = await crud.get_user_library(db, user_id=current_user.id)
        available_tags = sorted(list({t for d in all_user_docs for t in (d.tags or []) if t}))

        items = [_build_library_item(d, ws_map) for d in docs]
        return LibraryListResponse(
            items=items,
            total_count=len(items),
            available_tags=available_tags
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch library: {str(e)}")


@app.get("/api/library/duplicates", response_model=DuplicateDetectionResponse)
async def detect_library_duplicates_endpoint(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Scans user's library for duplicate references via DOI, arXiv, title, and file hash (FR-17.6).
    """
    docs = await crud.get_user_library(db, user_id=current_user.id)
    duplicate_clusters = detect_duplicates(docs)

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    groups: List[DuplicateGroup] = []
    total_items = 0
    for cluster in duplicate_clusters:
        group_items = [_build_library_item(doc, ws_map) for doc in cluster["items"]]
        groups.append(
            DuplicateGroup(
                group_id=cluster["group_id"],
                match_reason=cluster["match_reason"],
                total_items=len(group_items),
                items=group_items
            )
        )
        total_items += len(group_items)

    return DuplicateDetectionResponse(
        groups=groups,
        total_groups=len(groups),
        total_duplicate_items=total_items
    )


@app.post("/api/library/merge-duplicates", response_model=MergeDuplicatesResponse)
async def merge_library_duplicates_endpoint(
    req: MergeDuplicatesRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Merges multiple duplicate records into a canonical record (FR-17.6).
    """
    if not req.canonical_item_id:
        raise HTTPException(status_code=400, detail="Must provide canonical_item_id to keep.")
    if not req.duplicate_item_ids:
        raise HTTPException(status_code=400, detail="Must provide at least one duplicate_item_id to merge.")

    merged_doc = await merge_duplicate_records(
        db=db,
        canonical_id=req.canonical_item_id,
        duplicate_ids=req.duplicate_item_ids,
        user_id=current_user.id
    )
    if not merged_doc:
        raise HTTPException(status_code=404, detail="Canonical document not found.")

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    merged_item = _build_library_item(merged_doc, ws_map)

    return MergeDuplicatesResponse(
        success=True,
        message=f"Successfully merged {len(req.duplicate_item_ids)} duplicate(s) into canonical item.",
        merged_item=merged_item,
        deleted_item_ids=req.duplicate_item_ids
    )


@app.get("/api/library/{doc_id}", response_model=LibraryItem)
async def get_library_item_endpoint(
    doc_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Retrieves a single document's bibliographic details."""
    doc = await crud.get_library_document(db, doc_id=doc_id, user_id=current_user.id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found in library.")

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    return _build_library_item(doc, ws_map)


@app.patch("/api/library/{doc_id}", response_model=LibraryItem)
async def update_library_item_endpoint(
    doc_id: str,
    request: UpdateLibraryItemRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Updates bibliographic metadata for a document."""
    try:
        update_data = {k: v for k, v in request.model_dump().items() if v is not None} if hasattr(request, "model_dump") else {k: v for k, v in request.dict().items() if v is not None}
        updated_doc = await crud.update_library_document(
            db=db,
            doc_id=doc_id,
            user_id=current_user.id,
            updates=update_data
        )
        if not updated_doc:
            raise HTTPException(status_code=404, detail="Document not found in library.")

        workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
        ws_map: Dict[str, List[Dict[str, str]]] = {}
        for ws in workspaces:
            for d in (ws.doc_names or []):
                ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

        return _build_library_item(updated_doc, ws_map)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update document metadata: {str(e)}")


@app.delete("/api/library/{doc_id}")
async def delete_library_item_endpoint(
    doc_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Deletes a document from the user's library and disassociates it from workspaces."""
    try:
        deleted = await crud.delete_library_document(db, doc_id=doc_id, user_id=current_user.id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Document not found in library.")
        return {"status": "success", "message": "Document removed from library.", "doc_id": doc_id}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete document from library: {str(e)}")


# -----------------------------------------------------------------------------
# Library folders (the client builds the tree from parent_id)
# -----------------------------------------------------------------------------

@app.get("/api/folders", response_model=List[FolderResponse])
async def list_folders_endpoint(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    return await crud.list_folders(db, user_id=current_user.id)


@app.post("/api/folders", response_model=FolderResponse, status_code=201)
async def create_folder_endpoint(
    req: FolderCreateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    try:
        folder = await crud.create_folder(db, user_id=current_user.id, name=req.name, parent_id=req.parent_id)
    except crud.FolderConflict as e:
        raise HTTPException(status_code=409, detail=str(e))
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder not found.")
    return folder


@app.patch("/api/folders/{folder_id}", response_model=FolderResponse)
async def update_folder_endpoint(
    folder_id: str,
    req: FolderUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Renames and/or moves a folder. parent_id null moves it to the root; omit it to leave it."""
    fields = req.model_dump(exclude_unset=True)
    if fields.get("name") is None:
        fields.pop("name", None)
    try:
        folder = await crud.update_folder(db, user_id=current_user.id, folder_id=folder_id, fields=fields)
    except crud.FolderConflict as e:
        raise HTTPException(status_code=409, detail=str(e))
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder not found.")
    return folder


@app.delete("/api/folders/{folder_id}")
async def delete_folder_endpoint(
    folder_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Removes the folder, its subfolders and their memberships. Library documents are kept."""
    if not await crud.delete_folder(db, user_id=current_user.id, folder_id=folder_id):
        raise HTTPException(status_code=404, detail="Folder not found.")
    return {"status": "success", "folder_id": folder_id}


@app.post("/api/folders/{folder_id}/items", response_model=FolderResponse)
async def add_folder_items_endpoint(
    folder_id: str,
    req: FolderItemsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    folder = await crud.add_folder_items(db, user_id=current_user.id, folder_id=folder_id, document_ids=req.document_ids)
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder or document not found.")
    return folder


@app.delete("/api/folders/{folder_id}/items", response_model=FolderResponse)
async def remove_folder_items_endpoint(
    folder_id: str,
    req: FolderItemsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    folder = await crud.remove_folder_items(db, user_id=current_user.id, folder_id=folder_id, document_ids=req.document_ids)
    if folder is None:
        raise HTTPException(status_code=404, detail="Folder or document not found.")
    return folder


@app.get("/api/library/{doc_id}/citations")
async def get_document_citations_endpoint(
    doc_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Generates standard academic citations (APA, IEEE, Harvard, MLA, BibTeX) for a paper."""
    doc = await crud.get_library_document(db, doc_id=doc_id, user_id=current_user.id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found in library.")

    doc_dict = {
        "title": doc.title,
        "authors": doc.authors,
        "year": doc.year,
        "venue": doc.venue,
        "doi": doc.doi,
        "arxiv_id": doc.arxiv_id,
        "url": doc.url,
        "item_type": doc.item_type,
        "doc_name": doc.doc_name,
    }
    return format_citations_all(doc_dict)


@app.get("/api/library/export/bibtex")
async def export_library_bibtex_endpoint(
    doc_ids: Optional[str] = None,
    workspace_id: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Exports user's library or selected papers as a downloadable .bib file for Overleaf / LaTeX."""
    try:
        if doc_ids:
            ids_list = [i.strip() for i in doc_ids.split(",") if i.strip()]
            docs = []
            for did in ids_list:
                d = await crud.get_library_document(db, doc_id=did, user_id=current_user.id)
                if d:
                    docs.append(d)
        else:
            docs = await crud.get_user_library(db, user_id=current_user.id, workspace_id=workspace_id)

        items = [
            {
                "title": d.title,
                "authors": d.authors,
                "year": d.year,
                "venue": d.venue,
                "doi": d.doi,
                "arxiv_id": d.arxiv_id,
                "url": d.url,
                "item_type": d.item_type,
                "doc_name": d.doc_name,
            }
            for d in docs
        ]

        bib_content = export_bibtex_file(items)
        return PlainTextResponse(
            content=bib_content,
            media_type="text/plain",
            headers={"Content-Disposition": 'attachment; filename="scholarsmate_references.bib"'}
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to export BibTeX: {str(e)}")


@app.post("/api/library/lookup", response_model=IdentifierLookupResponse)
async def lookup_academic_identifier_endpoint(
    req: IdentifierLookupRequest,
    current_user: User = Depends(get_current_user),
):
    """
    Looks up scholarly metadata from CrossRef or arXiv using a DOI or arXiv identifier (FR-17.3).
    """
    target = req.identifier or req.doi or req.arxiv_id
    if not target:
        raise HTTPException(status_code=400, detail="Must provide an identifier, doi, or arxiv_id.")

    resolved = await resolve_identifier(target)
    if not resolved:
        return IdentifierLookupResponse(
            success=False,
            message=f"Could not resolve academic metadata for '{target}'. Check the DOI or arXiv ID.",
        )

    return IdentifierLookupResponse(
        success=True,
        source=resolved.get("source"),
        metadata=resolved,
        message="Metadata successfully retrieved.",
    )


@app.post("/api/library/manual", response_model=LibraryItem)
async def create_manual_library_item_endpoint(
    req: CreateManualItemRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Creates a new academic reference from scratch (e.g. Book, Journal Article, Report) without needing a PDF or identifier (FR-17.5).
    """
    raw_title = (req.title or "Untitled Item").strip()
    clean_title = re.sub(r'[^a-zA-Z0-9_-]', '', raw_title.replace(" ", "_"))[:25] or "item"
    unique_suffix = uuid.uuid4().hex[:6]
    doc_name = f"manual_{clean_title}_{unique_suffix}.ref"
    file_hash = hashlib.sha256(f"{doc_name}_{datetime.utcnow().isoformat()}".encode()).hexdigest()

    doc_entry = UserDocument(
        user_id=current_user.id,
        doc_name=doc_name,
        file_hash=file_hash,
        title=raw_title,
        authors=req.authors.strip() if req.authors else None,
        year=str(req.year).strip() if req.year else None,
        venue=req.venue.strip() if req.venue else None,
        doi=clean_doi(req.doi) if req.doi else None,
        arxiv_id=clean_arxiv_id(req.arxiv_id) if req.arxiv_id else None,
        url=req.url.strip() if req.url else None,
        abstract=req.abstract.strip() if req.abstract else None,
        item_type=req.item_type or "journal_article",
        tags=req.tags or [],
        notes=req.notes.strip() if req.notes else None,
        file_size_bytes=0,
    )
    db.add(doc_entry)
    await db.commit()
    await db.refresh(doc_entry)

    if req.workspace_id:
        await crud.add_documents_to_workspace(
            db=db,
            workspace_id=req.workspace_id,
            doc_names=[doc_name],
            user_id=current_user.id
        )

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    return _build_library_item(doc_entry, ws_map)


@app.post("/api/library/add-reference", response_model=LibraryItem)
async def add_library_reference_by_identifier(
    req: IdentifierLookupRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Creates a bibliographic reference in the library directly from a DOI or arXiv ID (FR-17.3).
    """
    target = req.identifier or req.doi or req.arxiv_id
    if not target:
        raise HTTPException(status_code=400, detail="Must provide an identifier, doi, or arxiv_id.")

    resolved = await resolve_identifier(target)
    if not resolved:
        raise HTTPException(status_code=404, detail="Could not resolve academic metadata for this identifier.")

    doi = resolved.get("doi")
    arxiv_id = resolved.get("arxiv_id")
    title = resolved.get("title") or "Untitled Reference"
    clean_id = (arxiv_id or clean_doi(doi or "") or "academic_ref").replace("/", "_")
    ref_name = f"ref_{clean_id}.ref"
    file_hash = hashlib.sha256(ref_name.encode()).hexdigest()

    existing_doc = await crud.get_library_document_by_name(db, ref_name, current_user.id)
    if existing_doc:
        doc_entry = existing_doc
    else:
        doc_entry = UserDocument(
            user_id=current_user.id,
            doc_name=ref_name,
            file_hash=file_hash,
            title=title,
            authors=resolved.get("authors"),
            year=resolved.get("year"),
            venue=resolved.get("venue"),
            doi=doi,
            arxiv_id=arxiv_id,
            url=resolved.get("url"),
            abstract=resolved.get("abstract"),
            item_type=resolved.get("item_type") or "journal_article",
            tags=resolved.get("tags") or [],
            file_size_bytes=0,
        )
        db.add(doc_entry)
        await db.commit()
        await db.refresh(doc_entry)

    # Attempt Open-Access Full-Text PDF Auto-Download (FR-17.4)
    if req.auto_download_pdf:
        try:
            oa_result = await auto_download_and_attach_oa_pdf(
                db=db,
                doc_id=doc_entry.id,
                user_id=current_user.id,
                uploads_dir=UPLOADS_DIR,
            )
            if oa_result.get("success") and oa_result.get("document"):
                doc_entry = oa_result["document"]
        except Exception as e:
            logger.warning(f"[AddReference] Auto-download OA PDF skipped due to: {e}")

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    return _build_library_item(doc_entry, ws_map)


@app.post("/api/library/{doc_id}/download-pdf", response_model=DownloadPdfResponse)
async def download_oa_pdf_endpoint(
    doc_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Finds and downloads open-access full-text PDF (arXiv / Unpaywall) and attaches it to document (FR-17.4).
    """
    doc = await crud.get_library_document(db, doc_id=doc_id, user_id=current_user.id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found in library.")

    res = await auto_download_and_attach_oa_pdf(
        db=db,
        doc_id=doc_id,
        user_id=current_user.id,
        uploads_dir=UPLOADS_DIR,
    )

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    refreshed_doc = await crud.get_library_document(db, doc_id=doc_id, user_id=current_user.id)
    item_repr = _build_library_item(refreshed_doc, ws_map) if refreshed_doc else None

    return DownloadPdfResponse(
        success=res.get("success", False),
        message=res.get("message", "Processing completed."),
        doc_name=res.get("doc_name"),
        source=res.get("source"),
        file_size_bytes=res.get("file_size_bytes"),
        item=item_repr,
    )


class EnsureIndexedRequest(BaseModel):
    doc_name: str


@app.post("/api/library/ensure-indexed")
async def ensure_library_doc_indexed_endpoint(
    req: EnsureIndexedRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Ensures a library PDF is chunked and stored in ChromaDB before chatting with it.
    If the reference has no PDF yet but has a DOI/arXiv ID, attempts OA PDF download first.
    """
    doc = await crud.get_library_document_by_name(db, req.doc_name, current_user.id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found in library.")

    pdf_path = UPLOADS_DIR / doc.doc_name
    if not (pdf_path.is_file() and doc.doc_name.lower().endswith(".pdf")):
        if doc.doi or doc.arxiv_id or doc.url:
            oa_res = await auto_download_and_attach_oa_pdf(
                db=db,
                doc_id=doc.id,
                user_id=current_user.id,
                uploads_dir=UPLOADS_DIR,
            )
            if oa_res.get("success") and oa_res.get("doc_name"):
                return {
                    "success": True,
                    "doc_name": oa_res["doc_name"],
                    "indexed": True,
                }
        return {"success": False, "doc_name": doc.doc_name, "indexed": False}

    chunks_added = await asyncio.to_thread(ensure_pdf_indexed, pdf_path, doc.doc_name)
    return {
        "success": True,
        "doc_name": doc.doc_name,
        "indexed": True,
        "chunks_added": chunks_added,
    }



@app.post("/api/library/{doc_id}/summary", response_model=LibraryItem)
async def generate_library_item_summary_endpoint(
    doc_id: str,
    force: bool = False,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Generates and caches an executive TL;DR summary for a library document using Nova Lite 1."""
    from backend.ingestion.summary_worker import generate_and_cache_summary_sync

    doc = await crud.get_library_document(db, doc_id=doc_id, user_id=current_user.id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found in library.")

    if force or not (doc.summary_cache and doc.summary_cache.strip()):
        generated = await asyncio.to_thread(generate_and_cache_summary_sync, doc.doc_name, None)
        if not generated or not generated.strip():
            raise HTTPException(
                status_code=422,
                detail="Summary could not be generated because no indexed chunks exist for this document yet.",
            )
        doc = await crud.get_library_document(db, doc_id=doc_id, user_id=current_user.id)

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    return _build_library_item(doc, ws_map)


@app.post("/api/library/{doc_id}/auto-enrich", response_model=LibraryItem)
async def auto_enrich_library_item_endpoint(
    doc_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Inspects document's identifiers or PDF text to query CrossRef / arXiv and auto-populate all metadata.
    """
    doc = await crud.get_library_document(db, doc_id=doc_id, user_id=current_user.id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found in library.")

    pdf_full_path = UPLOADS_DIR / doc.doc_name
    resolved = None

    if pdf_full_path.exists():
        resolved = await enrich_document_from_file(str(pdf_full_path), existing_doc=doc)
    else:
        target = doc.doi or doc.arxiv_id or doc.doc_name
        resolved = await resolve_identifier(target)

    if not resolved:
        raise HTTPException(
            status_code=404,
            detail="No DOI or arXiv identifier could be matched or resolved for this document."
        )

    update_data = {}
    if resolved.get("title"):
        update_data["title"] = resolved["title"]
    if resolved.get("authors"):
        update_data["authors"] = resolved["authors"]
    if resolved.get("year"):
        update_data["year"] = resolved["year"]
    if resolved.get("venue"):
        update_data["venue"] = resolved["venue"]
    if resolved.get("doi"):
        update_data["doi"] = resolved["doi"]
    if resolved.get("arxiv_id"):
        update_data["arxiv_id"] = resolved["arxiv_id"]
    if resolved.get("url"):
        update_data["url"] = resolved["url"]
    if resolved.get("abstract"):
        update_data["abstract"] = resolved["abstract"]
    if resolved.get("item_type"):
        update_data["item_type"] = resolved["item_type"]
    if resolved.get("tags"):
        existing_tags = set(doc.tags or [])
        for t in resolved["tags"]:
            existing_tags.add(t)
        update_data["tags"] = list(existing_tags)

    updated_doc = await crud.update_library_document(
        db=db,
        doc_id=doc_id,
        user_id=current_user.id,
        updates=update_data
    )

    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    return _build_library_item(updated_doc, ws_map)


async def _process_bibliographic_import(
    content: str,
    filename: Optional[str],
    workspace_id: Optional[str],
    current_user: User,
    db: AsyncSession
) -> BibliographicImportResponse:
    parsed_entries = parse_bibliographic_content(content, filename=filename)
    if not parsed_entries:
        return BibliographicImportResponse(
            success=False,
            imported_count=0,
            skipped_duplicates=0,
            total_parsed=0,
            items=[],
            message="No valid BibTeX or RIS entries found in input.",
        )

    # Pre-fetch existing user documents to detect duplicates
    user_docs = await crud.get_user_library(db, user_id=current_user.id)
    existing_dois = {d.doi.lower().strip() for d in user_docs if d.doi}
    existing_arxivs = {d.arxiv_id.lower().strip() for d in user_docs if d.arxiv_id}
    existing_titles = {d.title.lower().strip() for d in user_docs if d.title}

    imported_items: List[UserDocument] = []
    skipped_count = 0
    new_doc_names: List[str] = []

    for entry in parsed_entries:
        doi = entry.get("doi")
        arxiv_id = entry.get("arxiv_id")
        title = entry.get("title") or "Untitled Citation"

        # Duplicate check: by DOI, arXiv ID, or exact Title
        if doi and doi.lower().strip() in existing_dois:
            skipped_count += 1
            continue
        if arxiv_id and arxiv_id.lower().strip() in existing_arxivs:
            skipped_count += 1
            continue
        if title and title.lower().strip() in existing_titles:
            skipped_count += 1
            continue

        # Generate unique doc_name
        citekey = entry.get("citekey") or "ref"
        clean_key = re.sub(r'[^a-zA-Z0-9_-]', '', citekey)[:30] or "ref"
        unique_suffix = uuid.uuid4().hex[:6]
        ref_doc_name = f"ref_{clean_key}_{unique_suffix}.ref"
        file_hash = hashlib.sha256(f"{ref_doc_name}_{title}".encode()).hexdigest()

        doc_entry = UserDocument(
            user_id=current_user.id,
            doc_name=ref_doc_name,
            file_hash=file_hash,
            title=title,
            authors=entry.get("authors"),
            year=entry.get("year"),
            venue=entry.get("venue"),
            doi=doi,
            arxiv_id=arxiv_id,
            url=entry.get("url"),
            abstract=entry.get("abstract"),
            item_type=entry.get("item_type") or "journal_article",
            tags=entry.get("tags") or [],
            file_size_bytes=0,
        )
        db.add(doc_entry)
        imported_items.append(doc_entry)
        new_doc_names.append(ref_doc_name)

        # Track so duplicates within the same import file are also caught
        if doi:
            existing_dois.add(doi.lower().strip())
        if arxiv_id:
            existing_arxivs.add(arxiv_id.lower().strip())
        if title:
            existing_titles.add(title.lower().strip())

    if imported_items:
        await db.commit()
        for doc in imported_items:
            await db.refresh(doc)

    # If workspace_id specified, attach all new doc_names to that workspace
    if workspace_id and new_doc_names:
        await crud.add_documents_to_workspace(
            db=db,
            workspace_id=workspace_id,
            doc_names=new_doc_names,
            user_id=current_user.id,
        )

    # Re-fetch workspace mapping
    workspaces = await crud.get_user_workspaces(db, user_id=current_user.id)
    ws_map: Dict[str, List[Dict[str, str]]] = {}
    for ws in workspaces:
        for d in (ws.doc_names or []):
            ws_map.setdefault(d, []).append({"id": ws.id, "name": ws.name})

    library_items = [_build_library_item(d, ws_map) for d in imported_items]

    return BibliographicImportResponse(
        success=True,
        imported_count=len(imported_items),
        skipped_duplicates=skipped_count,
        total_parsed=len(parsed_entries),
        items=library_items,
        message=f"Successfully imported {len(imported_items)} item(s) into your library ({skipped_count} skipped as duplicates).",
    )


@app.post("/api/library/import/file", response_model=BibliographicImportResponse)
async def import_library_file_endpoint(
    file: UploadFile = File(...),
    workspace_id: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Bulk imports citations from a .bib or .ris file (FR-17.1).
    """
    try:
        content_bytes = await file.read()
        content = content_bytes.decode("utf-8", errors="replace")
        return await _process_bibliographic_import(
            content=content,
            filename=file.filename,
            workspace_id=workspace_id,
            current_user=current_user,
            db=db
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to import file: {str(e)}")


@app.post("/api/library/import/text", response_model=BibliographicImportResponse)
async def import_library_text_endpoint(
    req: BibliographicImportTextRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Bulk imports citations from raw BibTeX or RIS text pasted by user (FR-17.1).
    """
    try:
        return await _process_bibliographic_import(
            content=req.content,
            filename=req.filename,
            workspace_id=req.workspace_id,
            current_user=current_user,
            db=db
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to import citations: {str(e)}")






# =============================================================================
# SPA FRONTEND STATIC MOUNT (Production Deployment)
# =============================================================================
FRONTEND_DIST = Path(__file__).parent.parent.parent / "frontend" / "dist"
if FRONTEND_DIST.exists():
    if (FRONTEND_DIST / "assets").exists():
        app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa_frontend(full_path: str):
        target = FRONTEND_DIST / full_path
        if full_path and target.is_file():
            return FileResponse(target)
        index_file = FRONTEND_DIST / "index.html"
        if index_file.is_file():
            return FileResponse(index_file)
        raise HTTPException(status_code=404, detail="Frontend dist not built. Run 'npm run build' inside frontend/.")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("backend.api.main:app", host="0.0.0.0", port=8000, reload=True)