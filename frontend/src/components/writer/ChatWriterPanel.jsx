import { useState, useEffect, useCallback, useRef, forwardRef } from 'react';
import DocumentWriter from './DocumentWriter';
import { listWriterDocsAPI, getGuestId } from '../../services/api';

// The choice survives the split-view / fullscreen remount that App does, but not a reload. It is
// keyed by who is signed in as well as the chat, so it cannot carry over to the next user.
const chosenBySession = new Map();
const choiceKey = (sessionId) => {
  if (!sessionId) return null; // no chat yet: nothing to remember it against
  let who;
  try {
    who = localStorage.getItem('scholarsmate_auth_token') || getGuestId();
  } catch {
    who = 'anonymous';
  }
  return `${who}|${sessionId}`;
};

/**
 * The writer in the chat panel. A header switcher picks what it edits: this chat's draft
 * (the default) or any of the user's standalone documents. DocumentWriter is keyed by source,
 * so switching flushes the pending save and loads the other document.
 */
const ChatWriterPanel = forwardRef(function ChatWriterPanel({ sessionId, initialDocId = null, ...writerProps }, ref) {
  const [docId, setDocId] = useState(() => {
    if (initialDocId) {
      const key = choiceKey(sessionId);
      if (key) chosenBySession.set(key, initialDocId);
      return initialDocId;
    }
    const key = choiceKey(sessionId);
    return (key && chosenBySession.get(key)) || null;
  });
  const [docs, setDocs] = useState([]);
  const [listNonce, setListNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    listWriterDocsAPI()
      .then((list) => {
        if (alive) setDocs(Array.isArray(list) ? list : []);
      })
      .catch((err) => {
        // The switcher still offers this chat's draft.
        console.warn('Could not list documents for the writer switcher:', err);
      });
    return () => {
      alive = false;
    };
  }, [listNonce]);

  // Arrow keys and type-ahead letters on a closed <select> fire `change` for every option they pass.
  // Opening a document flushes a save and loads another, so a keyboard change only picks; Enter or "Open"
  // commits. Only Enter, Tab and Escape are not browsing.
  const [picked, setPicked] = useState(null);
  const arrowRef = useRef(false);
  const current = docId || 'session';
  const shown = picked ?? current;

  const choose = (value) => {
    setPicked(null);
    const next = value === 'session' ? null : value;
    const key = choiceKey(sessionId);
    if (key) chosenBySession.set(key, next);
    setDocId(next);
    // The Open button unmounts with this switch; keep keyboard users on the control they were using.
    document.getElementById('writer-source')?.focus();
  };

  // Stable: DocumentWriter lists it as an autosave dependency.
  const handleSaved = useCallback((saved) => {
    if (!saved?.id) return;
    setDocs((prev) => prev.map((d) => (d.id === saved.id ? { ...d, title: saved.title } : d)));
  }, []);

  const source = docId ? { type: 'doc', id: docId } : { type: 'session', id: sessionId };

  return (
    <div className="flex flex-col w-full h-full min-w-0">
      <div className="shrink-0 flex items-center gap-2 px-3.5 py-1.5 bg-zinc-900 border-b border-zinc-800 text-xs">
        <label htmlFor="writer-source" className="text-zinc-400 shrink-0">Editing</label>
        <select
          id="writer-source"
          value={shown}
          onChange={(e) => {
            if (arrowRef.current) setPicked(e.target.value);
            else choose(e.target.value);
          }}
          onKeyDown={(e) => {
            arrowRef.current = !/^(Enter|Tab|Escape)$/.test(e.key);
            if (e.key === 'Enter' && shown !== current) choose(shown);
          }}
          onKeyUp={() => {
            arrowRef.current = false;
          }}
          onFocus={() => setListNonce((n) => n + 1)}
          aria-label="Document source"
          className="min-w-0 flex-1 max-w-xs bg-zinc-950 border border-zinc-700 rounded-md px-2 py-1 text-xs text-zinc-100 focus:outline-none focus:border-amber-500/70 cursor-pointer"
        >
          <option value="session">This chat&apos;s draft</option>
          {docs.length > 0 && (
            <optgroup label="Your documents">
              {docs.map((d) => (
                <option key={d.id} value={d.id}>{d.title || 'Untitled document'}</option>
              ))}
            </optgroup>
          )}
          {docId && !docs.some((d) => d.id === docId) && <option value={docId}>Selected document</option>}
        </select>
        {shown !== current && (
          <button
            type="button"
            onClick={() => choose(shown)}
            className="shrink-0 px-2 py-1 rounded-md text-xs font-medium bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 cursor-pointer"
          >
            Open
          </button>
        )}
        {/* Announces which document is now open after a switch. */}
        <span role="status" className="sr-only">
          {docId ? `Editing ${docs.find((d) => d.id === docId)?.title || 'document'}` : "Editing this chat's draft"}
        </span>
      </div>
      <div className="flex-1 min-h-0 flex flex-col">
        <DocumentWriter
          ref={ref}
          key={`${source.type}:${source.id}`}
          source={source}
          onSaved={docId ? handleSaved : undefined}
          {...writerProps}
        />
      </div>
    </div>
  );
});

export default ChatWriterPanel;
