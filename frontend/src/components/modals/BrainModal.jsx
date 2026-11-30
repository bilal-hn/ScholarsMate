import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Brain,
  X,
  Search,
  Plus,
  Trash2,
  Edit2,
  Check,
  RefreshCw,
  Globe,
  MessageSquare,
  ArrowUpRight,
} from 'lucide-react';
import {
  fetchBrainMemoriesAPI,
  consolidateBrainMemoriesAPI,
  createBrainMemoryAPI,
  updateBrainMemoryAPI,
  deleteBrainMemoryAPI,
  clearBrainMemoriesAPI,
} from '../../services/api';

const CATEGORIES = [
  { id: 'decision', label: 'Decision' },
  { id: 'preference', label: 'Preference' },
  { id: 'finding', label: 'Finding' },
  { id: 'constraint', label: 'Constraint' },
];

export default function BrainModal({
  isOpen,
  onClose,
  activeWorkspaceId,
  activeSessionId,
}) {
  const modalRef = useRef(null);
  const inputRef = useRef(null);

  // Master switch: stops recording + injection completely when false
  const [isRecordingEnabled, setIsRecordingEnabled] = useState(() => {
    try {
      return localStorage.getItem('brain_recording_enabled') !== 'false';
    } catch {
      return true;
    }
  });

  // Query injection switch (mirrored with chat input Brain icon)
  const [isInjectEnabled, setIsInjectEnabled] = useState(() => {
    try {
      return localStorage.getItem('brain_inject_enabled') !== 'false' && localStorage.getItem('brain_enabled') !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const syncFlags = () => {
      try {
        setIsRecordingEnabled(localStorage.getItem('brain_recording_enabled') !== 'false');
        setIsInjectEnabled(
          localStorage.getItem('brain_inject_enabled') !== 'false' && localStorage.getItem('brain_enabled') !== 'false'
        );
      } catch {
        // storage unavailable
      }
    };
    window.addEventListener('scholarsmate:brain-settings-changed', syncFlags);
    window.addEventListener('storage', syncFlags);
    return () => {
      window.removeEventListener('scholarsmate:brain-settings-changed', syncFlags);
      window.removeEventListener('storage', syncFlags);
    };
  }, []);

  const toggleRecordingMaster = () => {
    const next = !isRecordingEnabled;
    setIsRecordingEnabled(next);
    try {
      localStorage.setItem('brain_recording_enabled', String(next));
    } catch {
      // storage unavailable
    }
    window.dispatchEvent(new CustomEvent('scholarsmate:brain-settings-changed'));
  };

  const [activeTab, setActiveTab] = useState('global'); // 'global' | 'local'
  const [memories, setMemories] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [statusNotice, setStatusNotice] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Quick-add state
  const [newThought, setNewThought] = useState('');
  const [newCategory, setNewCategory] = useState('decision');
  const [isAdding, setIsAdding] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');

  const loadMemories = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetchBrainMemoriesAPI({});
      setMemories(res.memories || []);
    } catch (err) {
      console.error('Failed to load brain memories:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    fetchBrainMemoriesAPI({})
      .then((res) => {
        if (alive) setMemories(res.memories || []);
      })
      .catch((err) => {
        console.error('Failed to load brain memories:', err);
      });
    return () => {
      alive = false;
    };
  }, [isOpen]);

  // Close on Escape or outside click
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !editingId) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, editingId, onClose]);

  const globalMemories = useMemo(
    () => memories.filter((m) => m.scope === 'global'),
    [memories]
  );

  const localMemories = useMemo(
    () => (activeSessionId ? memories.filter((m) => m.session_id === activeSessionId && m.scope !== 'global') : []),
    [memories, activeSessionId]
  );

  const visibleMemories = useMemo(() => {
    const base = activeTab === 'global' ? globalMemories : localMemories;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (m) =>
        (m.thought || '').toLowerCase().includes(q) ||
        (m.category || '').toLowerCase().includes(q)
    );
  }, [activeTab, globalMemories, localMemories, searchQuery]);

  const handleScanChat = async () => {
    if (isSyncing || !activeSessionId) return;
    setIsSyncing(true);
    setStatusNotice(null);
    try {
      const prevCount = memories.length;
      await consolidateBrainMemoriesAPI({
        session_id: activeSessionId,
        workspace_id: activeWorkspaceId || null,
      });
      await loadMemories();
      const diff = memories.length - prevCount;
      setStatusNotice(diff > 0 ? `Added ${diff} new memory item(s).` : 'Chat scan complete — up to date.');
    } catch (err) {
      console.error('Failed to scan chat:', err);
      setStatusNotice('Could not scan chat right now.');
    } finally {
      setIsSyncing(false);
      setTimeout(() => setStatusNotice(null), 3500);
    }
  };

  const handleAddMemory = async (e) => {
    e.preventDefault();
    const clean = newThought.trim();
    if (!clean || isAdding) return;
    if (activeTab === 'local' && !activeSessionId) return;

    setIsAdding(true);
    try {
      const created = await createBrainMemoryAPI({
        thought: clean,
        scope: activeTab === 'global' ? 'global' : 'chat',
        category: newCategory,
        workspace_id: activeTab === 'global' ? null : (activeWorkspaceId || null),
        session_id: activeTab === 'global' ? null : activeSessionId,
      });
      if (created?.id) {
        setMemories((prev) => [created, ...prev]);
        setNewThought('');
      }
    } catch (err) {
      console.error('Failed to create memory:', err);
    } finally {
      setIsAdding(false);
    }
  };

  const handleToggleActive = async (mem) => {
    const next = !mem.is_active;
    setMemories((prev) => prev.map((m) => (m.id === mem.id ? { ...m, is_active: next } : m)));
    try {
      await updateBrainMemoryAPI(mem.id, { is_active: next });
    } catch {
      setMemories((prev) => prev.map((m) => (m.id === mem.id ? { ...m, is_active: !next } : m)));
    }
  };

  const handlePromoteToGlobal = async (mem) => {
    try {
      const created = await createBrainMemoryAPI({
        thought: mem.thought,
        scope: 'global',
        category: mem.category || 'preference',
        workspace_id: null,
        session_id: null,
      });
      if (created?.id) {
        setMemories((prev) => [created, ...prev]);
        setStatusNotice('Copied to Global long-term memory.');
        setTimeout(() => setStatusNotice(null), 3000);
      }
    } catch (err) {
      console.error('Failed to promote memory:', err);
    }
  };

  const handleSaveEdit = async (memId) => {
    const clean = editText.trim();
    setEditingId(null);
    if (!clean) return;
    setMemories((prev) => prev.map((m) => (m.id === memId ? { ...m, thought: clean } : m)));
    try {
      await updateBrainMemoryAPI(memId, { thought: clean });
    } catch {
      loadMemories();
    }
  };

  const handleDelete = async (memId) => {
    setMemories((prev) => prev.filter((m) => m.id !== memId));
    try {
      await deleteBrainMemoryAPI(memId);
    } catch {
      loadMemories();
    }
  };

  const handleClearScope = async () => {
    const label = activeTab === 'global' ? 'all Global memories' : 'all memories for this chat';
    if (!window.confirm(`Delete ${label}? This cannot be undone.`)) return;
    try {
      if (activeTab === 'global') {
        await clearBrainMemoriesAPI({ scope: 'global' });
        setMemories((prev) => prev.filter((m) => m.scope !== 'global'));
      } else if (activeSessionId) {
        for (const m of localMemories) {
          await deleteBrainMemoryAPI(m.id);
        }
        setMemories((prev) => prev.filter((m) => m.session_id !== activeSessionId || m.scope === 'global'));
      }
    } catch (err) {
      console.error('Failed to clear memories:', err);
      loadMemories();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 select-none"
      onClick={onClose}
    >
      <div
        ref={modalRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-zinc-950 border border-zinc-800 rounded-2xl overflow-hidden flex flex-col max-h-[85vh] text-zinc-100 font-sans shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800 bg-zinc-900/50 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-300 shrink-0">
              <Brain className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100 leading-tight">Brain</h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Scans every 5 queries · RAG-matched across chats
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {activeSessionId && (
              <button
                type="button"
                onClick={handleScanChat}
                disabled={isSyncing || isLoading || !isRecordingEnabled}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 disabled:opacity-40 cursor-pointer transition-colors"
                title="Scan this chat now instead of waiting for the 5-query interval"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-zinc-400 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Scanning…' : 'Scan Chat'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleRecordingMaster}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                isRecordingEnabled
                  ? 'bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-500 hover:text-zinc-300'
              }`}
              title={
                isRecordingEnabled
                  ? 'Brain is active. Click to completely stop recording and injecting memories.'
                  : 'Brain is completely stopped. Click to resume.'
              }
            >
              <span className={`w-2 h-2 rounded-full ${isRecordingEnabled ? 'bg-amber-400' : 'bg-zinc-600'}`} />
              <span>{isRecordingEnabled ? 'Brain On' : 'Brain Off'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer transition-colors"
              aria-label="Close Brain"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Quiet status strip (only shown when relevant) */}
        {(!isRecordingEnabled || !isInjectEnabled || statusNotice) && (
          <div className="px-5 py-2 border-b border-zinc-800 bg-zinc-900/30 text-xs text-zinc-400 flex items-center justify-between shrink-0">
            <span>
              {statusNotice
                ? statusNotice
                : !isRecordingEnabled
                ? 'Brain is completely stopped — not recording or injecting memories.'
                : 'Query injection is muted via chat input — still recording memories every 5 queries.'}
            </span>
          </div>
        )}

        {/* Scope Tabs + Search */}
        <div className="px-5 py-3 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-900 border border-zinc-800">
            <button
              type="button"
              onClick={() => setActiveTab('global')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                activeTab === 'global'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Global</span>
              <span className="text-[11px] text-zinc-500 font-mono">{globalMemories.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('local')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                activeTab === 'local'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>This Chat</span>
              <span className="text-[11px] text-zinc-500 font-mono">{localMemories.length}</span>
            </button>
          </div>

          <div className="relative flex-1 max-w-xs">
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter memories..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-600"
            />
          </div>
        </div>

        {/* Quick-Add Bar */}
        <div className="px-5 py-3 border-b border-zinc-800 shrink-0">
          <form onSubmit={handleAddMemory} className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              value={newThought}
              onChange={(e) => setNewThought(e.target.value)}
              disabled={activeTab === 'local' && !activeSessionId}
              placeholder={
                activeTab === 'global'
                  ? 'Add a long-term memory (applies to all chats)...'
                  : activeSessionId
                  ? 'Add a memory for this chat...'
                  : 'Open a chat to add local memories'
              }
              className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-600 disabled:opacity-50"
            />
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300 focus:outline-none cursor-pointer"
            >
              {CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!newThought.trim() || isAdding || (activeTab === 'local' && !activeSessionId)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-medium disabled:opacity-40 cursor-pointer transition-colors shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add</span>
            </button>
          </form>
        </div>

        {/* Memory List */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2 select-text">
          {isLoading ? (
            <div className="py-12 text-center text-xs text-zinc-500">Loading memories...</div>
          ) : activeTab === 'local' && !activeSessionId ? (
            <div className="py-12 text-center text-xs text-zinc-500">
              No active chat selected. Start or select a chat to view its local memories.
            </div>
          ) : visibleMemories.length === 0 ? (
            <div className="py-12 text-center text-xs text-zinc-500">
              {searchQuery.trim()
                ? 'No memories match your filter.'
                : activeTab === 'global'
                ? 'No global memories yet. Preferences and long-term facts appear here.'
                : 'No local memories for this chat yet. Brain scans automatically every 5 queries.'}
            </div>
          ) : (
            visibleMemories.map((mem) => (
              <div
                key={mem.id}
                className={`group flex items-start gap-3 p-3 rounded-xl border transition-colors ${
                  mem.is_active
                    ? 'bg-zinc-900/60 border-zinc-800'
                    : 'bg-zinc-950 border-zinc-800/60 opacity-60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleToggleActive(mem)}
                  className="mt-1 shrink-0 cursor-pointer"
                  title={mem.is_active ? 'Active in RAG (click to mute)' : 'Muted (click to activate)'}
                  aria-label={mem.is_active ? 'Mute memory' : 'Activate memory'}
                >
                  <span className={`block w-2 h-2 rounded-full ${mem.is_active ? 'bg-amber-400' : 'bg-zinc-600'}`} />
                </button>

                <div className="flex-1 min-w-0">
                  {editingId === mem.id ? (
                    <div className="flex items-center gap-2">
                      <input
                        autoFocus
                        type="text"
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveEdit(mem.id);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        className="flex-1 px-2.5 py-1 rounded-md bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(mem.id)}
                        className="p-1 rounded text-zinc-300 hover:text-white cursor-pointer"
                        aria-label="Save"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="text-xs text-zinc-200 leading-relaxed">{mem.thought}</p>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-500">
                        <span className="capitalize">{mem.category || 'note'}</span>
                        <span>·</span>
                        <span>{mem.scope === 'global' ? 'Global' : 'Local'}</span>
                      </div>
                    </>
                  )}
                </div>

                {editingId !== mem.id && (
                  <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                    {activeTab === 'local' && (
                      <button
                        type="button"
                        onClick={() => handlePromoteToGlobal(mem)}
                        className="p-1 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                        title="Promote to Global long-term memory"
                        aria-label="Promote to Global"
                      >
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(mem.id);
                        setEditText(mem.thought || '');
                      }}
                      className="p-1 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                      title="Edit"
                      aria-label="Edit memory"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(mem.id)}
                      className="p-1 rounded text-zinc-500 hover:text-red-400 hover:bg-zinc-800 cursor-pointer"
                      title="Delete"
                      aria-label="Delete memory"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-900/30 flex items-center justify-between text-xs text-zinc-500 shrink-0">
          <span>
            {activeTab === 'global'
              ? 'Global memories apply across all conversations.'
              : 'Local memories stay tied to this chat and can be pulled into related chats via RAG.'}
          </span>
          {(activeTab === 'global' ? globalMemories.length > 0 : localMemories.length > 0) && (
            <button
              type="button"
              onClick={handleClearScope}
              className="text-zinc-500 hover:text-red-400 cursor-pointer transition-colors shrink-0 ml-3"
            >
              Clear {activeTab === 'global' ? 'Global' : 'Chat'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
