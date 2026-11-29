import { Folder, FileText, MessageSquare } from 'lucide-react';

const WRITER_LAST_DOC_KEY = 'scholarsmate_writer_last_doc'; // read by WriterHome to pick the open doc

const when = (iso) => {
  // Backend sends naive UTC (no offset); add Z so it isn't read as local time.
  const d = iso ? new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : '';
};

function Empty({ text, action, onClick }) {
  return (
    <div className="home-empty">
      <span>{text}</span>
      <button type="button" className="home-btn" onClick={onClick}>{action}</button>
    </div>
  );
}

export default function HomeRecent({
  workspaces, docs, folders, loading, docsFailed, foldersFailed, onRetry, onNavigate, onSelectWorkspaceChat,
}) {
  const recentDocs = [...docs]
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
    .slice(0, 4);
  const topFolders = folders.filter((f) => !f.parent_id);
  const live = loading ? 'Loading your recent work…' : '';
  const status = (failed) =>
    loading ? (
      <div className="home-empty">Loading…</div>
    ) : failed ? (
      <div className="home-empty">
        <span>Couldn’t load this.</span>
        <button type="button" className="home-btn" onClick={onRetry}>Retry</button>
      </div>
    ) : null;

  const openDoc = (id) => {
    // ponytail: no deep link; hand the id to WriterHome through its last-doc key. Replace with a /writer/:id route.
    try { localStorage.setItem(WRITER_LAST_DOC_KEY, id); } catch { /* convenience only */ }
    onNavigate?.('writer');
  };

  return (
    <section aria-labelledby="home-recent-h">
      <h2 id="home-recent-h" className="home-h2">Pick up where you left off</h2>
      <div className="sr-only" aria-live="polite">{live}</div>
      <div className="home-recent">
        <div>
          <h3 className="home-h2">Workspaces</h3>
          {workspaces.length > 0 ? (
            <ul className="home-list">
              {workspaces.slice(0, 4).map((ws) => (
                <li key={ws.id}>
                  <button
                    type="button"
                    className="home-item"
                    onClick={() => {
                      if (ws.chats?.length > 0) onSelectWorkspaceChat?.(ws.id, ws.chats[0].id);
                      onNavigate?.('chat');
                    }}
                  >
                    <MessageSquare size={15} aria-hidden="true" />
                    <span>{ws.name}</span>
                    <small>{ws.doc_names?.length || 0} papers</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : status(false) || (
            <Empty text="No workspaces yet. A workspace groups papers and chats." action="Create one in Chat" onClick={() => onNavigate?.('chat')} />
          )}
        </div>

        <div>
          <h3 className="home-h2">Documents</h3>
          {recentDocs.length > 0 ? (
            <ul className="home-list">
              {recentDocs.map((d) => (
                <li key={d.id}>
                  <button type="button" className="home-item" onClick={() => openDoc(d.id)}>
                    <FileText size={15} aria-hidden="true" />
                    <span>{d.title || 'Untitled document'}</span>
                    <small>{when(d.updated_at)}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : status(docsFailed) || (
            <Empty text="No documents yet. Start a draft and cite your papers." action="New document" onClick={() => onNavigate?.('writer')} />
          )}
        </div>

        <div>
          <h3 className="home-h2">Folders</h3>
          {topFolders.length > 0 ? (
            <ul className="home-list">
              {topFolders.slice(0, 4).map((f) => (
                <li key={f.id}>
                  <button type="button" className="home-item" onClick={() => onNavigate?.('library')}>
                    <Folder size={15} aria-hidden="true" />
                    <span>{f.name}</span>
                    <small>{f.item_ids?.length || 0} items</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : status(foldersFailed) || (
            <Empty text="No folders yet. Folders keep your library tidy." action="Open Library" onClick={() => onNavigate?.('library')} />
          )}
        </div>
      </div>
    </section>
  );
}
