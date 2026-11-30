import uuid
from datetime import datetime
from typing import Optional, List
from sqlalchemy import String, DateTime, ForeignKey, Text, JSON, Boolean, Integer
from sqlalchemy.orm import Mapped, mapped_column, relationship
from backend.db.session import Base


def generate_uuid() -> str:
    return str(uuid.uuid4())


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    email: Mapped[Optional[str]] = mapped_column(String, unique=True, nullable=True, index=True)
    google_id: Mapped[Optional[str]] = mapped_column(String, unique=True, nullable=True, index=True)
    name: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    avatar_url: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    password_hash: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    is_guest: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    # Relationships
    workspaces: Mapped[List["Workspace"]] = relationship(
        "Workspace",
        back_populates="user",
        cascade="all, delete-orphan"
    )
    sessions: Mapped[List["ChatSession"]] = relationship(
        "ChatSession",
        back_populates="user",
        cascade="all, delete-orphan"
    )
    documents: Mapped[List["UserDocument"]] = relationship(
        "UserDocument",
        back_populates="user",
        cascade="all, delete-orphan"
    )
    brain_memories: Mapped[List["BrainMemory"]] = relationship(
        "BrainMemory",
        back_populates="user",
        cascade="all, delete-orphan"
    )
    writer_documents: Mapped[List["WriterDocument"]] = relationship(
        "WriterDocument",
        back_populates="user",
        cascade="all, delete-orphan"
    )
    folders: Mapped[List["Folder"]] = relationship(
        "Folder",
        back_populates="user",
        cascade="all, delete-orphan"
    )


class Workspace(Base):
    """Workspace container that holds attached research papers and up to 3 chat sessions."""
    __tablename__ = "workspaces"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    user_id: Mapped[Optional[str]] = mapped_column(String, ForeignKey("users.id"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String, default="New Workspace")
    doc_names: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Relationships
    user: Mapped[Optional["User"]] = relationship("User", back_populates="workspaces")
    sessions: Mapped[List["ChatSession"]] = relationship(
        "ChatSession",
        back_populates="workspace",
        cascade="all, delete-orphan",
        order_by="ChatSession.created_at.asc()"
    )


class UserDocument(Base):
    """Tracks document ownership, workspace attachment, bibliographic metadata, and summary caches."""
    __tablename__ = "user_documents"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    doc_name: Mapped[str] = mapped_column(String)
    file_hash: Mapped[str] = mapped_column(String, index=True)  # Links to global SHA-256

    # FR-17 Bibliographic Metadata & Reference Management
    item_type: Mapped[str] = mapped_column(String, default="journal_article")
    title: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    authors: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    year: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    venue: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    doi: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    arxiv_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    url: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    abstract: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    file_size_bytes: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, default=0)

    summary_cache: Mapped[Optional[str]] = mapped_column(Text, nullable=True)  # FR-11 Pre-computed summary cache
    summary_generated_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    user: Mapped["User"] = relationship("User", back_populates="documents")


class ChatSession(Base):
    __tablename__ = "chat_sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    user_id: Mapped[Optional[str]] = mapped_column(String, ForeignKey("users.id"), nullable=True, index=True)
    workspace_id: Mapped[Optional[str]] = mapped_column(String, ForeignKey("workspaces.id"), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String, default="New Research Chat")
    doc_names: Mapped[list[str]] = mapped_column(JSON, default=list)
    active_mode: Mapped[str] = mapped_column(String, default="research")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Relationships
    user: Mapped[Optional["User"]] = relationship("User", back_populates="sessions")
    workspace: Mapped[Optional["Workspace"]] = relationship("Workspace", back_populates="sessions")
    messages: Mapped[List["ChatMessage"]] = relationship(
        "ChatMessage", 
        back_populates="session", 
        cascade="all, delete-orphan",
        order_by="ChatMessage.timestamp"
    )
    draft: Mapped[Optional["WorkspaceDraft"]] = relationship(
        "WorkspaceDraft",
        back_populates="session",
        cascade="all, delete-orphan",
        uselist=False
    )


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    session_id: Mapped[str] = mapped_column(String, ForeignKey("chat_sessions.id"), index=True)
    sender: Mapped[str] = mapped_column(String)  # "user" or "bot"
    text: Mapped[str] = mapped_column(Text)
    thinking_process: Mapped[Optional[str]] = mapped_column(Text, nullable=True)  # Collapsible reasoning trace
    sources_used: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    model_name: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    mode_applied: Mapped[Optional[str]] = mapped_column(String, default="research", nullable=True)
    meta: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)  # Telemetry (responseTime, tokens, etc.)
    timestamp: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    session: Mapped["ChatSession"] = relationship("ChatSession", back_populates="messages")


class WorkspaceDraft(Base):
    """FR-13: Academic Document Writer draft persistence per workspace session."""
    __tablename__ = "workspace_drafts"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    session_id: Mapped[str] = mapped_column(String, ForeignKey("chat_sessions.id"), unique=True, index=True)
    title: Mapped[str] = mapped_column(String, default="Untitled Academic Draft")
    content_html: Mapped[str] = mapped_column(Text, default="")
    content_markdown: Mapped[str] = mapped_column(Text, default="")
    citations_data: Mapped[Optional[list]] = mapped_column(JSON, default=list, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    session: Mapped["ChatSession"] = relationship("ChatSession", back_populates="draft")


class BrainMemory(Base):
    """Long-term learned research context, user preferences, and workspace knowledge."""
    __tablename__ = "brain_memories"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    workspace_id: Mapped[Optional[str]] = mapped_column(String, nullable=True, index=True)
    session_id: Mapped[Optional[str]] = mapped_column(String, ForeignKey("chat_sessions.id"), nullable=True, index=True)
    scope: Mapped[str] = mapped_column(String, default="global")  # "global", "workspace", or "chat"
    category: Mapped[str] = mapped_column(String, default="preference")  # "preference", "profile", "insight", "milestone", "directive"
    thought: Mapped[str] = mapped_column(Text)  # The extracted atomic fact/memory
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    user: Mapped["User"] = relationship("User", back_populates="brain_memories")
    session: Mapped[Optional["ChatSession"]] = relationship("ChatSession")


class DailyTokenUsage(Base):
    """Daily token usage tracker per user/guest for rate-limiting server models."""
    __tablename__ = "daily_token_usage"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    user_identifier: Mapped[str] = mapped_column(String, index=True)  # user_id or guest IP
    usage_date: Mapped[str] = mapped_column(String, index=True)        # "YYYY-MM-DD"
    tokens_used: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class WriterDocument(Base):
    """Standalone writer document, optionally linked to the chat session it was created in."""
    __tablename__ = "writer_documents"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    session_id: Mapped[Optional[str]] = mapped_column(
        String, ForeignKey("chat_sessions.id", ondelete="SET NULL"), nullable=True, index=True
    )
    title: Mapped[str] = mapped_column(String(200), default="Untitled Document")
    content_html: Mapped[str] = mapped_column(Text, default="")
    citations_data: Mapped[Optional[list]] = mapped_column(JSON, default=list, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    user: Mapped["User"] = relationship("User", back_populates="writer_documents")


class Folder(Base):
    """Library folder. Nested via parent_id; membership lives in folder_items."""
    __tablename__ = "folders"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=generate_uuid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    parent_id: Mapped[Optional[str]] = mapped_column(String, ForeignKey("folders.id"), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    user: Mapped["User"] = relationship("User", back_populates="folders")


class FolderItem(Base):
    """Membership of a library document in a folder."""
    __tablename__ = "folder_items"

    folder_id: Mapped[str] = mapped_column(String, ForeignKey("folders.id"), primary_key=True)
    document_id: Mapped[str] = mapped_column(String, ForeignKey("user_documents.id"), primary_key=True, index=True)
