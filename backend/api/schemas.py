import json
from datetime import datetime
from typing import Annotated, List, Optional, Dict, Any, Literal
from pydantic import AfterValidator, BaseModel, Field, StringConstraints


class MessageItem(BaseModel):
    sender: str = Field(..., json_schema_extra={"example": "user"})
    text: str = Field(..., json_schema_extra={"example": "What dataset did the BART paper use?"})


class QueryRequest(BaseModel):
    query: str = Field(..., json_schema_extra={"example": "Compare the methodology in Arslan et al. with other papers."})
    top_k: int = Field(default=10, ge=1, le=30, json_schema_extra={"example": 10})
    doc_names: Optional[List[str]] = Field(default=None, json_schema_extra={"example": ["sample.pdf"]})
    selected_docs: Optional[List[str]] = Field(default=None, json_schema_extra={"example": ["sample.pdf"]})
    session_id: Optional[str] = Field(default=None, json_schema_extra={"example": "123e4567-e89b-12d3-a456-426614174000"})
    mode: Optional[str] = Field(default="research", json_schema_extra={"example": "research"})
    custom_prompt_directive: Optional[str] = Field(default=None, json_schema_extra={"example": "### Custom Lens Directives: ..."})
    chat_history: Optional[List[MessageItem]] = Field(
        default_factory=list, 
        json_schema_extra={
            "example": [
                {"sender": "user", "text": "What dataset did the BART paper use?"},
                {"sender": "bot", "text": "The BART paper evaluated on CNN/DailyMail."}
            ]
        }
    )
    model_name: Optional[str] = Field(
        default="gemini/gemini-3.7-flash", 
        json_schema_extra={"example": "gemini/gemini-3.7-flash"}
    )
    custom_keys: Optional[Dict[str, str]] = Field(
        default_factory=dict, 
        json_schema_extra={"example": {"gemini": "AIzaSy...", "groq": "gsk_..."}}
    )
    attached_images: Optional[List[Dict[str, Any]]] = Field(
        default=None,
        json_schema_extra={"example": [{"name": "problem.png", "extracted_text": "Solve 2x+5=15"}]}
    )
    brain_enabled: Optional[bool] = Field(
        default=True,
        json_schema_extra={"example": True}
    )
    brain_recording_enabled: Optional[bool] = Field(
        default=True,
        json_schema_extra={"example": True}
    )
    workspace_id: Optional[str] = Field(
        default=None,
        json_schema_extra={"example": "123e4567-e89b-12d3-a456-426614174000"}
    )
    regenerate_message_id: Optional[str] = Field(
        default=None,
        description="Id of the last bot message to regenerate in place (Try again / Edit)."
    )


class SourceItem(BaseModel):
    chunk_id: Optional[str] = "ref"
    doc_name: str
    page_number: int
    verified: Optional[bool] = True
    status: Optional[str] = "grounded"


class QueryResponse(BaseModel):
    query: str
    answer: str
    thinking_process: Optional[str] = None
    sources_used: List[SourceItem] = Field(default_factory=list)
    session_id: Optional[str] = None
    message_id: Optional[str] = None
    model_name: Optional[str] = None
    mode_applied: Optional[str] = None
    meta: Optional[Dict[str, Any]] = None


class FeedbackRequest(BaseModel):
    rating: Optional[Literal["up", "down"]] = None
    reason: Optional[Literal["hallucinated_citation", "wrong_page", "misquoted", "other"]] = None


# =============================================================================
# BYOK & MODEL DISCOVERY SCHEMAS
# =============================================================================

class FetchModelsRequest(BaseModel):
    api_key: str = Field(..., json_schema_extra={"example": "AIzaSy..."})
    provider: Optional[str] = Field(default="auto", json_schema_extra={"example": "gemini"})
    base_url: Optional[str] = Field(default=None, json_schema_extra={"example": "https://api.openai.com/v1"})


class ModelItem(BaseModel):
    id: str = Field(..., json_schema_extra={"example": "gemini/gemini-3.7-flash"})
    name: str = Field(..., json_schema_extra={"example": "Gemini 3.7 Flash"})
    provider: str = Field(..., json_schema_extra={"example": "gemini"})


# =============================================================================
# WORKSPACE & CHAT SESSION SCHEMAS
# =============================================================================

class CreateWorkspaceRequest(BaseModel):
    name: str = Field(default="New Workspace", json_schema_extra={"example": "Sonar Survey"})
    doc_names: Optional[List[str]] = Field(default_factory=list)


class RenameWorkspaceRequest(BaseModel):
    name: str = Field(..., json_schema_extra={"example": "Renamed Survey Workspace"})


class CreateWorkspaceChatRequest(BaseModel):
    title: Optional[str] = Field(default=None, json_schema_extra={"example": "Chat 2"})
    seed_memory_ids: Optional[List[str]] = Field(default=None, json_schema_extra={"example": ["mem-1", "mem-2"]})


class WorkspaceChatSummary(BaseModel):
    id: str
    workspace_id: Optional[str] = None
    title: str
    active_mode: Optional[str] = "research"
    created_at: datetime
    updated_at: datetime


class WorkspaceResponse(BaseModel):
    id: str
    name: str
    doc_names: List[str] = Field(default_factory=list)
    chats: List[WorkspaceChatSummary] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class ContextPointItem(BaseModel):
    id: str
    thought: str
    category: str
    scope: str
    session_id: Optional[str] = None
    session_title: Optional[str] = None
    created_at: Optional[str] = None


class ContextPointsResponse(BaseModel):
    workspace_id: str
    context_points: List[ContextPointItem] = Field(default_factory=list)


class ImportContextRequest(BaseModel):
    memory_ids: List[str] = Field(..., min_length=1)


class UpdateModeRequest(BaseModel):
    mode: str = Field(..., json_schema_extra={"example": "socratic"})


class RenameSessionRequest(BaseModel):
    title: str = Field(..., json_schema_extra={"example": "Deep Learning Survey"})



class ChatMessageResponse(BaseModel):
    id: str
    session_id: str
    sender: str
    text: str
    thinking_process: Optional[str] = None
    sources_used: Optional[List[SourceItem]] = None
    model_name: Optional[str] = None
    mode_applied: Optional[str] = None
    meta: Optional[Dict[str, Any]] = None
    timestamp: datetime


class ChatSessionResponse(BaseModel):
    id: str
    workspace_id: Optional[str] = None
    title: str
    doc_names: Optional[List[str]] = None
    active_mode: Optional[str] = "research"
    created_at: datetime
    updated_at: datetime


class ChatSessionDetailResponse(BaseModel):
    id: str
    workspace_id: Optional[str] = None
    title: str
    active_mode: Optional[str] = "research"
    created_at: datetime
    messages: List[ChatMessageResponse]


# =============================================================================
# UPLOADS & WORKSPACE DOCUMENT SCHEMAS
# =============================================================================

class UploadResponse(BaseModel):
    message: str
    filename: str
    chunks_processed: int


class DocumentListItem(BaseModel):
    doc_name: str
    chunk_count: int


class DocumentListResponse(BaseModel):
    documents: List[DocumentListItem]
    total_documents: int


# =============================================================================
# FR-13: ASSISTED ACADEMIC DOCUMENT WRITER SCHEMAS
# =============================================================================

class DraftSaveRequest(BaseModel):
    session_id: str = Field(..., json_schema_extra={"example": "123e4567-e89b-12d3-a456-426614174000"})
    title: str = Field(default="Untitled Academic Draft", json_schema_extra={"example": "Literature Review on Delta-Tuning"})
    content_html: str = Field(default="", json_schema_extra={"example": "<h1>Abstract</h1><p>Recent advances in...</p>"})
    content_markdown: str = Field(default="", json_schema_extra={"example": "# Abstract\n\nRecent advances in..."})
    citations_data: Optional[List[Dict[str, Any]]] = Field(default_factory=list)


class DraftResponse(BaseModel):
    id: str
    session_id: str
    title: str
    content_html: str
    content_markdown: str
    citations_data: List[Dict[str, Any]] = Field(default_factory=list)
    updated_at: datetime


class FindCitationsRequest(BaseModel):
    query: str = Field(..., json_schema_extra={"example": "Dual-encoder retrieval reduces query latency by 32% under multi-hop setups."})
    doc_names: Optional[List[str]] = Field(default=None, json_schema_extra={"example": ["sample.pdf", "sample2.pdf"]})
    top_k: int = Field(default=5, ge=1, le=15)


class CitationCandidate(BaseModel):
    chunk_id: str
    doc_name: str
    page_number: int
    similarity_score: Optional[float] = Field(default=None, description="Cosine similarity (0.0 - 1.0); None when the store gave no distance")
    excerpt: str
    formatted_ref: str
    paper_title: Optional[str] = None
    authors: Optional[str] = None
    year: Optional[str] = None
    formatted_citation: Optional[str] = None


class FindCitationsResponse(BaseModel):
    query: str
    candidates: List[CitationCandidate]
    total_matches: int


class EditorAskAIRequest(BaseModel):
    # Match the input rails (20000 / 3000) so over-length input is a 422, not silently trimmed.
    selection: str = Field(..., max_length=20000, json_schema_extra={"example": "Dual-encoder retrieval reduces query latency by 32%."})
    instruction: str = Field(..., max_length=3000, json_schema_extra={"example": "Critique this claim and suggest how to elaborate with evidence."})
    doc_names: Optional[List[str]] = Field(default=None, json_schema_extra={"example": ["sample2.pdf"]})
    model_name: Optional[str] = Field(default="gemini/gemini-3.7-flash")
    custom_keys: Optional[Dict[str, str]] = Field(default_factory=dict)


class EditorAskAIResponse(BaseModel):
    selection: str
    instruction: str
    result: str
    thinking_process: Optional[str] = None
    sources_used: List[SourceItem] = Field(default_factory=list)
    blocked: bool = False  # True when an input rail refused; `result` is then the refusal text


# =============================================================================
# BRAIN MEMORY SCHEMAS
# =============================================================================

class BrainMemoryResponse(BaseModel):
    id: str
    user_id: str
    workspace_id: Optional[str] = None
    session_id: Optional[str] = None
    scope: str = Field(default="workspace", description="'workspace' or 'global'")
    category: str = Field(default="decision", description="'decision', 'finding', 'constraint', 'milestone', 'preference'")
    thought: str
    is_active: bool = True
    created_at: datetime
    updated_at: datetime


class CreateBrainMemoryRequest(BaseModel):
    thought: str = Field(..., min_length=3, max_length=2000, json_schema_extra={"example": "Selected ResNet-50 as baseline."})
    scope: str = Field(default="workspace", json_schema_extra={"example": "workspace"})
    category: str = Field(default="decision", json_schema_extra={"example": "decision"})
    workspace_id: Optional[str] = Field(default=None, json_schema_extra={"example": "123e4567-e89b-12d3-a456-426614174000"})
    session_id: Optional[str] = Field(default=None, json_schema_extra={"example": "123e4567-e89b-12d3-a456-426614174001"})
    is_active: bool = Field(default=True)


class UpdateBrainMemoryRequest(BaseModel):
    thought: Optional[str] = Field(default=None, min_length=3, max_length=2000)
    category: Optional[str] = None
    scope: Optional[str] = None
    workspace_id: Optional[str] = None
    is_active: Optional[bool] = None


class BrainMemoriesListResponse(BaseModel):
    memories: List[BrainMemoryResponse]
    total: int


class ConsolidateBrainRequest(BaseModel):
    session_id: Optional[str] = Field(default=None)
    workspace_id: Optional[str] = Field(default=None)
    custom_keys: Optional[Dict[str, str]] = Field(default=None)
    model_name: Optional[str] = Field(default=None)


# =============================================================================
# MULTIMODAL IMAGE SCHEMAS
# =============================================================================

class ImageExtractResponse(BaseModel):
    filename: str
    extracted_text: str
    is_query: bool = False
    query_text: Optional[str] = None
    structured_content: Optional[Dict[str, Any]] = None


# =============================================================================
# FR-17: ACADEMIC REFERENCE MANAGER & LIBRARY SCHEMAS
# =============================================================================

class WorkspaceReference(BaseModel):
    id: str
    name: str


class LibraryItem(BaseModel):
    id: str
    doc_name: str
    file_hash: str
    item_type: str = "journal_article"
    title: Optional[str] = None
    authors: Optional[str] = None
    year: Optional[str] = None
    venue: Optional[str] = None
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None
    url: Optional[str] = None
    abstract: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    notes: Optional[str] = None
    file_size_bytes: Optional[int] = 0
    has_pdf: bool = False
    summary_cache: Optional[str] = None
    summary_generated_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    workspaces: List[WorkspaceReference] = Field(default_factory=list)


class LibraryListResponse(BaseModel):
    items: List[LibraryItem]
    total_count: int
    available_tags: List[str] = Field(default_factory=list)


class UpdateLibraryItemRequest(BaseModel):
    title: Optional[str] = None
    authors: Optional[str] = None
    year: Optional[str] = None
    venue: Optional[str] = None
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None
    url: Optional[str] = None
    abstract: Optional[str] = None
    tags: Optional[List[str]] = None
    notes: Optional[str] = None
    item_type: Optional[str] = None


class CreateManualItemRequest(BaseModel):
    item_type: str = "journal_article"
    title: Optional[str] = "Untitled Item"
    authors: Optional[str] = None
    year: Optional[str] = None
    venue: Optional[str] = None
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None
    url: Optional[str] = None
    abstract: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    notes: Optional[str] = None
    workspace_id: Optional[str] = None


class IdentifierLookupRequest(BaseModel):
    identifier: Optional[str] = None
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None
    auto_download_pdf: bool = True


class IdentifierLookupResponse(BaseModel):
    success: bool
    source: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = None
    message: Optional[str] = None


class DownloadPdfResponse(BaseModel):
    success: bool
    message: str
    doc_name: Optional[str] = None
    source: Optional[str] = None
    file_size_bytes: Optional[int] = None
    item: Optional[LibraryItem] = None



class BibliographicImportTextRequest(BaseModel):
    content: str
    workspace_id: Optional[str] = None
    filename: Optional[str] = None


class BibliographicImportResponse(BaseModel):
    success: bool
    imported_count: int
    skipped_duplicates: int
    total_parsed: int
    items: List[LibraryItem] = Field(default_factory=list)
    message: str


class DuplicateGroup(BaseModel):
    group_id: str
    match_reason: str
    total_items: int
    items: List[LibraryItem]


class DuplicateDetectionResponse(BaseModel):
    groups: List[DuplicateGroup] = Field(default_factory=list)
    total_groups: int
    total_duplicate_items: int


class MergeDuplicatesRequest(BaseModel):
    canonical_item_id: str
    duplicate_item_ids: List[str]


class MergeDuplicatesResponse(BaseModel):
    success: bool
    message: str
    merged_item: LibraryItem
    deleted_item_ids: List[str]


# =============================================================================
# FR-17.7 WORKSPACE ASSIGNMENT & LIBRARY COLLECTIONS
# =============================================================================

class CreateWorkspaceRequest(BaseModel):
    name: str = Field(default="New Workspace")
    doc_ids: Optional[List[str]] = Field(default_factory=list)


class AssignWorkspaceDocumentsRequest(BaseModel):
    doc_ids: List[str] = Field(default_factory=list)
    doc_names: Optional[List[str]] = Field(default_factory=list)


class AssignWorkspaceDocumentsResponse(BaseModel):
    success: bool
    workspace_id: str
    workspace_name: str
    assigned_count: int
    doc_names: List[str]
    message: str


class RemoveWorkspaceDocumentsRequest(BaseModel):
    doc_ids: List[str] = Field(default_factory=list)
    doc_names: Optional[List[str]] = Field(default_factory=list)


class RemoveWorkspaceDocumentsResponse(BaseModel):
    success: bool
    workspace_id: str
    workspace_name: str
    removed_count: int
    doc_names: List[str]
    message: str


class MoveWorkspaceDocumentsRequest(BaseModel):
    doc_ids: List[str]
    source_workspace_id: str
    target_workspace_id: str


class MoveWorkspaceDocumentsResponse(BaseModel):
    success: bool
    source_workspace_id: str
    target_workspace_id: str
    moved_count: int
    message: str







# =============================================================================
# STANDALONE WRITER DOCUMENTS + LIBRARY FOLDERS
# =============================================================================

# Draft endpoint has no cap; 2M characters is the W2 limit for standalone docs.
WRITER_DOC_MAX_CHARS = 2_000_000

_DocTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
_FolderName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


def _cap_citations_size(v):
    # The entry-count cap alone would let a few huge entries bypass the content limit.
    if v is not None and len(json.dumps(v)) > WRITER_DOC_MAX_CHARS:
        raise ValueError(f"citations_data is larger than {WRITER_DOC_MAX_CHARS} characters")
    return v


_Citations = Annotated[List[Dict[str, Any]], AfterValidator(_cap_citations_size)]


class WriterDocCreateRequest(BaseModel):
    title: _DocTitle = "Untitled Document"
    content_html: str = Field(default="", max_length=WRITER_DOC_MAX_CHARS)
    citations_data: _Citations = Field(default_factory=list, max_length=2000)
    session_id: Optional[str] = None


class WriterDocUpdateRequest(BaseModel):
    title: Optional[_DocTitle] = None
    content_html: Optional[str] = Field(default=None, max_length=WRITER_DOC_MAX_CHARS)
    citations_data: Optional[_Citations] = Field(default=None, max_length=2000)
    session_id: Optional[str] = None


class WriterDocMeta(BaseModel):
    id: str
    title: str
    session_id: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class WriterDocResponse(WriterDocMeta):
    content_html: str
    citations_data: List[Dict[str, Any]] = Field(default_factory=list)


class FolderCreateRequest(BaseModel):
    name: _FolderName
    parent_id: Optional[str] = None


class FolderUpdateRequest(BaseModel):
    """Omit a field to leave it; send parent_id null to move to the root."""
    name: Optional[_FolderName] = None
    parent_id: Optional[str] = None


class FolderResponse(BaseModel):
    id: str
    name: str
    parent_id: Optional[str] = None
    item_ids: List[str] = Field(default_factory=list)


class FolderItemsRequest(BaseModel):
    document_ids: List[str] = Field(..., min_length=1, max_length=500)
