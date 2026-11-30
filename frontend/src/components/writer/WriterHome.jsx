import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  ArrowLeft,
  FileText,
  LayoutGrid,
  ListTree,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import DocumentWriter from './DocumentWriter';
import ErrorBoundary from '../common/ErrorBoundary';
import { saveQueue, sourceKeyOf } from './saveQueue';
import {
  listWriterDocsAPI,
  createWriterDocAPI,
  updateWriterDocAPI,
  deleteWriterDocAPI,
} from '../../services/api';

const LAST_DOC_KEY = 'scholarsmate_writer_last_doc';

const readLastDoc = () => {
  try {
    return localStorage.getItem(LAST_DOC_KEY);
  } catch {
    return null;
  }
};

const writeLastDoc = (id) => {
  try {
    if (id) localStorage.setItem(LAST_DOC_KEY, id);
    else localStorage.removeItem(LAST_DOC_KEY);
  } catch {
    /* storage unavailable: remembering the last doc is a convenience only */
  }
};

const byUpdatedDesc = (a, b) => (b.updated_at || '').localeCompare(a.updated_at || '');

const formatShortDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/**
 * /documentwriter: supports both the full-screen Documents gallery ("Open Existing")
 * and the full-screen DocumentWriter editor with chat-switching controls.
 */
export default function WriterHome({
  onNavigate,
  initialMode = 'gallery',
  initialDocId = null,
  sessions = [],
  onOpenInChat,
  documents = [],
  currentModel = '',
  onOpenPdfViewer,
}) {
  const [viewMode, setViewMode] = useState(initialMode); // 'gallery' | 'editor'
  const [searchQuery, setSearchQuery] = useState('');
  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(initialDocId);
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [listError, setListError] = useState(false);
  const [listNonce, setListNonce] = useState(0);
  const [focusReq, setFocusReq] = useState(null);
  const [headings, setHeadings] = useState([]); // outline of the open document
  const [newDocId, setNewDocId] = useState(null); // a doc just created: focus its title
  const [creating, setCreating] = useState(false);
  const [renamed, setRenamed] = useState(null);
  const scrollToHeadingRef = useRef(null);
  const cancelRef = useRef(false);
  const asideRef = useRef(null);

  const sessionMap = useMemo(() => {
    const map = new Map();
    for (const s of sessions || []) {
      if (s?.id) map.set(s.id, s);
    }
    return map;
  }, [sessions]);

  useEffect(() => {
    if (focusReq) asideRef.current?.querySelector(focusReq.sel)?.focus();
  }, [focusReq]);

  const selectDoc = useCallback((id) => {
    setOpenId(id);
    setHeadings([]);
    setNewDocId((cur) => (cur === id ? cur : null));
    writeLastDoc(id);
    setConfirmDeleteId(null);
    setRenamingId(null);
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await listWriterDocsAPI();
        if (!alive) return;
        const sorted = [...(Array.isArray(list) ? list : [])].sort(byUpdatedDesc);
        setDocs(sorted);
        const preferred = initialDocId && sorted.find((d) => d.id === initialDocId);
        const last = readLastDoc();
        const initial = preferred || sorted.find((d) => d.id === last) || sorted[0] || null;
        setOpenId(initial ? initial.id : null);
        if (initial) writeLastDoc(initial.id);
      } catch {
        if (alive) setListError(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [listNonce, initialDocId]);

  const handleNew = async () => {
    if (creating) return;
    setCreating(true);
    setError('');
    try {
      const doc = await createWriterDocAPI({});
      setDocs((prev) => [doc, ...prev].sort(byUpdatedDesc));
      setNewDocId(doc.id);
      selectDoc(doc.id);
      setViewMode('editor');
    } catch (err) {
      const detail = err?.response?.data?.detail;
      setError(typeof detail === 'string' && detail ? detail : 'Could not create a document.');
    } finally {
      setCreating(false);
    }
  };

  const handleSaved = useCallback((saved) => {
    if (!saved?.id) return;
    setDocs((prev) =>
      prev
        .map((d) => (d.id === saved.id ? { ...d, title: saved.title, updated_at: saved.updated_at } : d))
        .sort(byUpdatedDesc)
    );
  }, []);

  const handleOutlineReady = useCallback((fn) => {
    scrollToHeadingRef.current = fn;
  }, []);

  const startRename = (doc) => {
    cancelRef.current = false;
    setConfirmDeleteId(null);
    setRenamingId(doc.id);
    setRenameValue(doc.title || '');
  };

  const commitRename = async () => {
    if (cancelRef.current || !renamingId) return;
    const id = renamingId;
    const title = renameValue.trim();
    cancelRef.current = true;
    setRenamingId(null);
    const current = docs.find((d) => d.id === id);
    if (!id || !title || title === current?.title) return;
    try {
      const saved = await updateWriterDocAPI(id, { title });
      handleSaved(saved);
      saveQueue.retitle(sourceKeyOf('doc', id), saved.title);
      setRenamed({ id, title: saved.title });
    } catch {
      setError('Could not rename the document.');
    }
  };

  const handleDelete = async (id) => {
    setConfirmDeleteId(null);
    try {
      await deleteWriterDocAPI(id);
      saveQueue.discard(sourceKeyOf('doc', id));
      const idx = docs.findIndex((d) => d.id === id);
      const rest = docs.filter((d) => d.id !== id);
      const next = rest[Math.min(idx, rest.length - 1)];
      setDocs((prev) => prev.filter((d) => d.id !== id));
      if (id === openId) selectDoc(next?.id ?? null);
      setFocusReq({ sel: next ? `[data-doc-open="${next.id}"]` : '[data-new-doc]' });
    } catch {
      setError('Could not delete the document.');
    }
  };

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((d) => {
      const title = (d.title || 'Untitled Document').toLowerCase();
      const chatTitle = (sessionMap.get(d.session_id)?.title || '').toLowerCase();
      return title.includes(q) || chatTitle.includes(q);
    });
  }, [docs, searchQuery, sessionMap]);

  const openDoc = useMemo(() => docs.find((d) => d.id === openId) || null, [docs, openId]);
  const linkedChat = openDoc?.session_id ? sessionMap.get(openDoc.session_id) : null;

  // --------------------------------------------------------------------------
  // GALLERY VIEW ("Open Existing" — dark card grid)
  // --------------------------------------------------------------------------
  if (viewMode === 'gallery') {
    return (
      <div className="flex flex-col flex-1 min-h-0 w-full bg-zinc-950 text-zinc-200">
        <header className="shrink-0 px-6 py-4 border-b border-zinc-800/80 bg-zinc-950/90 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate?.('chat')}
              className="p-2 rounded-xl text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80 transition-colors cursor-pointer"
              aria-label="Back to chat"
              title="Back to chat"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <h1 className="text-lg font-semibold text-zinc-100 tracking-tight">Documents</h1>
              <p className="text-xs text-zinc-500">
                {docs.length} {docs.length === 1 ? 'document' : 'documents'} · Rich Document (PDF &amp; Word exportable)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search documents or chats..."
                aria-label="Search documents"
                className="w-60 pl-8 pr-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/60"
              />
            </div>

            <button
              type="button"
              onClick={handleNew}
              disabled={creating}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Document</span>
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-6">
          {(error || listError) && (
            <div role="alert" className="mb-4 px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center justify-between">
              <span>{listError ? 'Could not load your documents.' : error}</span>
              {listError && (
                <button
                  type="button"
                  onClick={() => {
                    setLoading(true);
                    setListError(false);
                    setListNonce((n) => n + 1);
                  }}
                  className="px-2 py-1 rounded-lg bg-zinc-800 text-zinc-100 hover:bg-zinc-700 cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center h-64 text-sm text-zinc-500">Loading documents...</div>
          ) : filteredDocs.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 gap-3 text-center">
              <FileText className="h-10 w-10 text-zinc-700" />
              <p className="text-sm text-zinc-400">
                {searchQuery.trim() ? 'No documents match your search.' : 'No documents created yet.'}
              </p>
              {!searchQuery.trim() && (
                <button
                  type="button"
                  onClick={handleNew}
                  disabled={creating}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition-colors cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  <span>Create your first document</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 max-w-6xl mx-auto">
              {filteredDocs.map((doc) => {
                const label = doc.title || 'Untitled Document';
                const chat = doc.session_id ? sessionMap.get(doc.session_id) : null;
                return (
                  <div
                    key={doc.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      selectDoc(doc.id);
                      setViewMode('editor');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectDoc(doc.id);
                        setViewMode('editor');
                      }
                    }}
                    className="group relative rounded-2xl bg-zinc-900/80 border border-zinc-800 hover:border-zinc-600 hover:bg-zinc-900 transition-all cursor-pointer flex flex-col h-52 p-3.5 shadow-lg"
                  >
                    {/* Card Header: small format icon + title + delete */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                        <span className="text-xs font-medium text-zinc-200 truncate" title={label}>
                          {label}
                        </span>
                      </div>

                      {confirmDeleteId === doc.id ? (
                        <div
                          className="flex items-center gap-1 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => handleDelete(doc.id)}
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-red-500/20 text-red-300 border border-red-500/40 hover:bg-red-500/30 cursor-pointer"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="p-0.5 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                            aria-label="Cancel delete"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId(doc.id);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-zinc-800 transition-all cursor-pointer shrink-0"
                          aria-label={`Delete ${label}`}
                          title="Delete document"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Card Center: Large Stylized Rich Document Icon */}
                    <div className="flex-1 flex items-center justify-center">
                      <div className="w-14 h-16 rounded-xl bg-sky-500/10 border border-sky-500/25 flex flex-col items-center justify-center gap-1 group-hover:scale-105 transition-transform">
                        <FileText className="h-7 w-7 text-sky-400" />
                        <span className="text-[9px] font-bold tracking-wider uppercase text-sky-300/90">
                          DOC
                        </span>
                      </div>
                    </div>

                    {/* Card Footer: linked chat & updated date */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800/70 text-[11px] text-zinc-500">
                      <span className="flex items-center gap-1 truncate" title={chat ? `Chat: ${chat.title}` : 'Standalone document'}>
                        <MessageSquare className="h-3 w-3 shrink-0 text-zinc-500" />
                        <span className="truncate">{chat ? chat.title : 'Standalone'}</span>
                      </span>
                      <span className="shrink-0">{formatShortDate(doc.updated_at)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // FULLSCREEN EDITOR VIEW (localhost/documentwriter)
  // --------------------------------------------------------------------------
  return (
    <div className="flex flex-1 min-h-0 w-full bg-zinc-950 text-zinc-200">
      <aside ref={asideRef} className="w-64 shrink-0 border-r border-zinc-800 bg-zinc-900 flex flex-col min-h-0" aria-label="Documents">
        <div className="px-3 py-3 border-b border-zinc-800 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setViewMode('gallery')}
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
            aria-label="All documents"
            title="All documents"
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <span className="text-sm font-semibold text-zinc-100 flex-1">Documents</span>
          <button
            type="button"
            onClick={handleNew}
            data-new-doc
            disabled={creating}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="New document"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New</span>
          </button>
        </div>

        {(error || listError) && (
          <div role="alert" className="px-3 py-2 text-xs text-red-400 border-b border-zinc-800 flex items-center justify-between gap-2">
            <span>{listError ? 'Could not load your documents.' : error}</span>
            {listError && (
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  setListError(false);
                  setListNonce((n) => n + 1);
                }}
                className="px-1.5 py-0.5 rounded text-[11px] text-zinc-100 bg-zinc-800 border border-zinc-700 hover:bg-zinc-700 cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        )}

        <ul aria-busy={loading} className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
          {loading && <li className="px-2 py-2 text-xs text-zinc-500">Loading...</li>}
          {!loading && !listError && docs.length === 0 && (
            <li className="px-2 py-2 text-xs text-zinc-500">No documents yet.</li>
          )}
          {docs.map((doc) => {
            const label = doc.title || 'Untitled document';
            const isActive = doc.id === openId;
            return (
              <li
                key={doc.id}
                className={`group flex items-center gap-1 rounded-md border ${
                  isActive ? 'bg-zinc-800 border-zinc-700' : 'border-transparent hover:bg-zinc-800/40'
                }`}
              >
                {renamingId === doc.id ? (
                  <input
                    autoFocus
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') {
                        cancelRef.current = true;
                        setRenamingId(null);
                      }
                    }}
                    aria-label={`Rename ${label}`}
                    className="flex-1 min-w-0 mx-1 my-1 px-2 py-1 text-xs bg-zinc-950 border border-zinc-700 rounded text-zinc-100 focus:outline-none focus:border-amber-500/60"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => selectDoc(doc.id)}
                    data-doc-open={doc.id}
                    aria-current={isActive ? 'true' : undefined}
                    className={`flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-left text-xs cursor-pointer ${
                      isActive ? 'text-zinc-100 font-medium' : 'text-zinc-400 group-hover:text-zinc-100'
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span className="truncate">{label}</span>
                  </button>
                )}

                {renamingId !== doc.id && confirmDeleteId === doc.id ? (
                  <span className="flex items-center gap-0.5 pr-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDelete(doc.id)}
                      autoFocus
                      className="px-1.5 py-0.5 rounded text-[11px] font-medium text-red-300 bg-red-500/10 border border-red-500/30 hover:bg-red-500/20 cursor-pointer"
                      aria-label={`Confirm delete ${label}`}
                    >
                      Delete?
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        setFocusReq({ sel: `[data-doc-delete="${doc.id}"]` });
                      }}
                      className="p-1 rounded text-zinc-400 hover:text-zinc-100 cursor-pointer"
                      aria-label="Cancel delete"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ) : (
                  renamingId !== doc.id && (
                    <span className="flex items-center pr-1 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={() => startRename(doc)}
                        disabled={isActive}
                        className="p-1 rounded text-zinc-500 hover:text-zinc-100 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-zinc-500"
                        aria-label={isActive ? 'Rename in the editor title' : `Rename ${label}`}
                        title={isActive ? 'Rename in the editor title' : 'Rename'}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(doc.id)}
                        data-doc-delete={doc.id}
                        className="p-1 rounded text-zinc-500 hover:text-red-400 cursor-pointer"
                        aria-label={`Delete ${label}`}
                        title="Delete"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </span>
                  )
                )}
              </li>
            );
          })}
        </ul>

        <nav aria-label="Outline" className="shrink-0 max-h-[40%] flex flex-col border-t border-zinc-800">
          <div className="px-3 pt-2.5 pb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            <ListTree className="h-3.5 w-3.5" />
            <span>Outline</span>
          </div>
          {headings.length === 0 ? (
            <p className="px-3 pb-3 text-xs text-zinc-500">Headings (H1 to H3) appear here.</p>
          ) : (
            <ul className="overflow-y-auto px-2 pb-2">
              {headings.map((h, i) => (
                <li key={i}>
                  <button
                    type="button"
                    onClick={() => scrollToHeadingRef.current?.(i)}
                    style={{ paddingLeft: `${0.5 + (h.level - 1) * 0.75}rem` }}
                    className={`w-full text-left pr-2 py-1 rounded-md text-xs truncate cursor-pointer text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60 ${h.level === 1 ? 'font-medium text-zinc-300' : ''}`}
                    title={h.text}
                  >
                    {h.text}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </nav>
      </aside>

      <main className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* Chat-link & mode bar in fullscreen Document Writer */}
        {openDoc && (
          <div className="shrink-0 px-4 py-2 bg-zinc-900/90 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setViewMode('gallery')}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-800/80 hover:bg-zinc-800 text-zinc-300 hover:text-white border border-zinc-700/70 transition-colors cursor-pointer"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>All Documents</span>
              </button>
              {linkedChat && (
                <span className="text-zinc-400 truncate">
                  Linked chat: <strong className="text-zinc-200 font-medium">{linkedChat.title}</strong>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {onOpenInChat && (
                <button
                  type="button"
                  onClick={() => onOpenInChat(openDoc, { newChat: false })}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700 transition-colors cursor-pointer"
                >
                  <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
                  <span>{linkedChat ? 'Back to Old Chat' : 'Open in Existing Chat'}</span>
                </button>
              )}
              {onOpenInChat && (
                <button
                  type="button"
                  onClick={() => onOpenInChat(openDoc, { newChat: true })}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 transition-colors cursor-pointer"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  <span>Open with New Chat</span>
                </button>
              )}
            </div>
          </div>
        )}

        {openId ? (
          <ErrorBoundary key={openId} title="Could not display Document Writer">
            <DocumentWriter
              source={{ type: 'doc', id: openId }}
              onSaved={handleSaved}
              externalTitle={renamed}
              autoFocusTitle={openId === newDocId}
              onHeadingsChange={setHeadings}
              onOutlineReady={handleOutlineReady}
              documents={documents}
              currentModel={currentModel}
              onOpenPdfViewer={onOpenPdfViewer}
              isFullscreen={false}
              onClose={() => onNavigate?.('chat')}
            />
          </ErrorBoundary>
        ) : (
          !loading && !listError && (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center">
              <FileText className="h-8 w-8 text-zinc-600" />
              <p className="text-sm text-zinc-400">You have no documents yet.</p>
              <button
                type="button"
                onClick={handleNew}
                disabled={creating}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Plus className="h-4 w-4" />
                <span>New document</span>
              </button>
            </div>
          )
        )}
      </main>
    </div>
  );
}
