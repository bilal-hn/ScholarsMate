import { useEffect, useState } from 'react';
import { MessageSquare, BookMarked, PenTool, Search, Settings, Sun, Moon } from 'lucide-react';
import AppLogo, { BrandName } from '../common/AppLogo';
import { listWriterDocsAPI, listFoldersAPI, DEFAULT_SERVER_MODELS } from '../../services/api';
import HomeShowcase from './HomeShowcase';
import HomeRecent from './HomeRecent';

// Models the picker lists: server defaults plus each saved BYOK key's models (deduped by id, bedrock excluded like the picker).
// ponytail: skips the legacy `scholarsmate_byok_keys` migration the picker does; add it if old accounts show a low count.
const countModels = () => {
  const ids = new Set(DEFAULT_SERVER_MODELS.map((m) => m.id));
  try {
    const items = JSON.parse(localStorage.getItem('scholarsmate_byok_key_items') || '[]');
    for (const k of Array.isArray(items) ? items : []) {
      for (const m of Array.isArray(k?.models) ? k.models : []) {
        if (m?.id && m.provider !== 'bedrock') ids.add(m.id);
      }
    }
  } catch {
    /* corrupt storage: defaults only */
  }
  return ids.size;
};

export default function HomeView({
  onNavigate,
  workspaces = [],
  currentUser,
  onOpenAuth,
  onOpenSettings,
  onOpenThemeModal,
  currentTheme = 'original',
  onToggleTheme,
  onOpenSearchModal,
  onSelectWorkspaceChat,
  totalLibraryItems = 0,
}) {
  const isAuthenticated = currentUser && !currentUser.is_guest;
  const isLight = currentTheme === 'clarity';

  const [docs, setDocs] = useState([]);
  const [folders, setFolders] = useState([]);
  const [doneKey, setDoneKey] = useState(null); // fetch key (user + retry) the data belongs to
  const [docsFailed, setDocsFailed] = useState(false);
  const [foldersFailed, setFoldersFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  const modelCount = countModels();
  const fetchKey = `${currentUser?.id ?? currentUser?.email ?? 'guest'}:${nonce}`;
  const loading = doneKey !== fetchKey;

  useEffect(() => {
    let alive = true;
    Promise.allSettled([listWriterDocsAPI(), listFoldersAPI()]).then(([d, f]) => {
      if (!alive) return;
      const ok = (r) => r.status === 'fulfilled' && Array.isArray(r.value);
      setDocs(ok(d) ? d.value : []);
      setFolders(ok(f) ? f.value : []);
      setDocsFailed(!ok(d));
      setFoldersFailed(!ok(f));
      setDoneKey(fetchKey);
    });
    return () => {
      alive = false;
    };
  }, [fetchKey]);

  return (
    <div className="h-screen w-screen bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden font-sans select-text">
      {/* ========================================================================= */}
      {/* TOP APPLICATION BAR (VS Code / AGY Style - Height: 40px) */}
      {/* ========================================================================= */}
      <header className="h-10 border-b border-zinc-800 bg-zinc-900/90 px-3 flex items-center justify-between gap-3 shrink-0 select-none text-xs z-20">
        {/* Left: Brand */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-2 pr-2">
            <AppLogo className="h-4.5 w-4.5 text-zinc-100" />
            <BrandName className="text-[13px] tracking-tight" />
          </div>
        </div>

        {/* Center: Command Palette Trigger */}
        <button
          type="button"
          onClick={onOpenSearchModal}
          className="hidden md:flex items-center justify-between gap-3 px-3 py-1 bg-zinc-950 hover:bg-zinc-850 border border-zinc-800 hover:border-zinc-700 text-zinc-400 hover:text-zinc-200 rounded-md text-[11px] transition-colors cursor-pointer w-64 lg:w-80 shadow-inner"
        >
          <div className="flex items-center gap-2">
            <Search className="h-3 w-3 text-zinc-500" />
            <span>Search chats, papers, commands...</span>
          </div>
          <kbd className="text-[10px] bg-zinc-900 text-zinc-500 px-1 py-0.2 rounded border border-zinc-800 font-mono">
            Ctrl+K
          </kbd>
        </button>

        {/* Right: Actions, Theme, Settings & Profile */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme || onOpenThemeModal}
            className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 rounded transition-colors cursor-pointer"
            title={isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
            aria-label="Toggle Theme"
          >
            {isLight ? (
              <Moon className="h-3.5 w-3.5" />
            ) : (
              <Sun className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 rounded transition-colors cursor-pointer"
            title="Settings & BYOK Keys"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          <div className="h-4 w-px bg-zinc-800 mx-0.5" />

          {isAuthenticated ? (
            <div className="flex items-center gap-2 px-2 py-0.5 bg-zinc-800/60 rounded text-[11px] text-zinc-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <span className="font-medium truncate max-w-[100px]">{currentUser.name || 'User'}</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth && onOpenAuth('login')}
              className="px-2.5 py-1 bg-zinc-100 hover:bg-white text-zinc-950 font-bold rounded text-[11px] transition-colors cursor-pointer shadow-xs"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      <main className="home-page flex-1 overflow-y-auto">
        <div className="home-wrap">
          <section className="home-hero" aria-labelledby="home-h1">
            <h1 id="home-h1">Read, organize and write with your sources.</h1>
            <p>Ask papers questions, keep them in folders, and write with citations. All in one place.</p>
            <div className="home-launch">
              <button type="button" className="home-btn home-btn--primary" onClick={() => onNavigate?.('chat')}>
                <MessageSquare className="h-4 w-4" aria-hidden="true" /> Open Chat
              </button>
              <button type="button" className="home-btn" onClick={() => onNavigate?.('library')}>
                <BookMarked className="h-4 w-4" aria-hidden="true" /> Open Library
              </button>
              <button type="button" className="home-btn" onClick={() => onNavigate?.('writer')}>
                <PenTool className="h-4 w-4" aria-hidden="true" /> Open Writer
              </button>
            </div>
          </section>

          <ul className="home-metrics" aria-label="Your workspace in numbers">
            <li><strong>{totalLibraryItems}</strong><span>Indexed papers</span></li>
            <li><strong aria-busy={loading}>{loading ? '…' : docsFailed ? '-' : docs.length}</strong><span>Documents</span></li>
            <li><strong>{modelCount}</strong><span>Models available</span></li>
          </ul>

          <HomeShowcase />
          <HomeRecent
            workspaces={workspaces}
            docs={docs}
            folders={folders}
            loading={loading}
            docsFailed={docsFailed}
            foldersFailed={foldersFailed}
            onRetry={() => setNonce((n) => n + 1)}
            onNavigate={onNavigate}
            onSelectWorkspaceChat={onSelectWorkspaceChat}
          />
        </div>
      </main>
    </div>
  );
}
