import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import 'katex/dist/katex.min.css';
import DocumentSidebar from './components/document/DocumentSidebar';
import ChatInterface from './components/chat/ChatInterface';
import ChatWriterPanel from './components/writer/ChatWriterPanel';
import CreateWorkspaceModal from './components/document/CreateWorkspaceModal';
import SettingsModal from './components/layout/SettingsModal';
import LiteratureReviewModal from './components/modals/LiteratureReviewModal';
import ThemeModal from './components/modals/ThemeModal';
import GlobalSearchModal from './components/modals/GlobalSearchModal';
import BrainModal from './components/modals/BrainModal';
import NewChatModal from './components/modals/NewChatModal';
import AuthModal from './components/modals/AuthModal';
import PdfViewer from './components/viewer/PdfViewer';
import ErrorBoundary from './components/common/ErrorBoundary';
import ProfileSettingsModal from './components/layout/ProfileSettingsModal';
import LibraryView from './components/library/LibraryView';
import WriterHome from './components/writer/WriterHome';
import { ParkedToast } from './components/writer/ParkedNotice';
import { saveQueue, sourceKeyOf } from './components/writer/saveQueue';
import HomeView from './components/home/HomeView';
import { 
  getDocuments, 
  checkHealth, 
  generateLiteratureReviewAPI, 
  getChatSessions, 
  deleteChatSession,
  getWorkspacesAPI,
  assignWorkspaceDocumentsAPI,
  createWorkspaceChatAPI,
  deleteWorkspaceAPI,
  renameWorkspaceAPI,
  renameChatSessionAPI,
  addPapersToWorkspace,
  getCurrentUser,
  getSavedBYOKConfig,
  saveBYOKConfig,
  createWriterDocAPI,
  listWriterDocsAPI,
  updateWriterDocAPI
} from './services/api';
import { getSavedTheme, saveTheme, toggleTheme } from './theme/constants';
import AnimatedThemeCanvas from './components/theme/AnimatedThemeCanvas';
import { AlertCircle, RefreshCw } from 'lucide-react';

function AppInner() {
  const [documents, setDocuments] = useState([]);
  const [selectedDocs, setSelectedDocs] = useState([]);
  const [backendStatus, setBackendStatus] = useState('checking');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isProfileSettingsOpen, setIsProfileSettingsOpen] = useState(false);
  const [isLitReviewOpen, setIsLitReviewOpen] = useState(false);
  const [isThemeModalOpen, setIsThemeModalOpen] = useState(false);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const [isBrainModalOpen, setIsBrainModalOpen] = useState(false);
  const [newChatWorkspace, setNewChatWorkspace] = useState(null);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState('login');

  // --------------------------------------------------------------------------
  // CLIENT-SIDE ROUTING & WINDOW NAVIGATION (localhost/chat, /library, /home)
  // --------------------------------------------------------------------------
  const getInitialRoute = () => {
    if (typeof window === 'undefined') return 'chat';
    const path = window.location.pathname.toLowerCase();
    if (path.startsWith('/library')) return 'library';
    if (path.startsWith('/home')) return 'home';
    if (path.startsWith('/documentwriter') || path.startsWith('/writer')) return 'documentwriter';
    return 'chat';
  };

  const [currentRoute, setCurrentRoute] = useState(getInitialRoute);
  const [writerHomeMode, setWriterHomeMode] = useState('gallery'); // 'gallery' | 'editor'
  const [pendingWriterDocId, setPendingWriterDocId] = useState(null);

  const navigateTo = useCallback((route) => {
    setCurrentRoute(route);
    const targetPath = route === 'chat' ? '/chat' : `/${route}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, '', targetPath);
    }
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setCurrentRoute(getInitialRoute());
    };
    window.addEventListener('popstate', handlePopState);
return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (window.location.pathname === '/' || window.location.pathname === '') {
      window.history.replaceState(null, '', '/chat');
    }
  }, []);

  const isLibraryOpen = currentRoute === 'library';
  const isHomeOpen = currentRoute === 'home';
  const isWriterRoute = currentRoute === 'documentwriter' || currentRoute === 'writer';
  const setIsLibraryOpen = (open) => navigateTo(open ? 'library' : 'chat');

  const handleOpenAuth = (mode = 'login') => {
    setAuthModalMode(mode);
    setIsAuthModalOpen(true);
  };

  // Active UI Theme
  const [currentTheme, setCurrentTheme] = useState(() => getSavedTheme());

  // Global Cmd+K / Ctrl+K keyboard shortcut for Conversation Search
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchModalOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Sidebar collapsed state
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    return localStorage.getItem('scholarsmate_sidebar_collapsed') === 'true';
  });

  const handleToggleSidebar = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('scholarsmate_sidebar_collapsed', String(next));
      return next;
    });
  };

  // BYOK Discovered Models & Active Model Selection
  const [discoveredModels, setDiscoveredModels] = useState(() => getSavedBYOKConfig().discoveredModels);
  const [currentModel, setCurrentModel] = useState(() => getSavedBYOKConfig().activeModel);

  // Authentication & Current User State
  const [currentUser, setCurrentUser] = useState(null);

  // PDF Viewer split-screen state
  const [activePdf, setActivePdf] = useState(null);
  const [targetPage, setTargetPage] = useState(1);

  // Literature review generated content handler
  const [reviewTriggerMessage, setReviewTriggerMessage] = useState(null);

  // Track which sessions have lit review panel open (per-session persistence)
  const [litReviewOpenSessions, setLitReviewOpenSessions] = useState(() => new Set());
  const [isLitReviewFullscreen, setIsLitReviewFullscreen] = useState(false);
  const [activeMonograph, setActiveMonograph] = useState(null);
  const [savedReviewsBySession, setSavedReviewsBySession] = useState(() => {
    try {
      const raw = localStorage.getItem('scholarsmate_saved_lit_reviews');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const handleSaveMonograph = (sessionId, data) => {
    const key = sessionId || '__default__';
    setSavedReviewsBySession((prev) => {
      const updated = { ...prev, [key]: data };
      try {
        localStorage.setItem('scholarsmate_saved_lit_reviews', JSON.stringify(updated));
      } catch (e) {
        console.warn('Could not cache review in localStorage:', e);
      }
      return updated;
    });
  };

  // Workspaces & Sessions state
  const [workspaces, setWorkspaces] = useState([]);
  const [standaloneChats, setStandaloneChats] = useState([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState(null);
  const [activeSessionId, setActiveSessionId] = useState(null);

  // Assisted Academic Document Writer State (FR-13)
  const [isWriterOpen, setIsWriterOpen] = useState(false);
  const writerPanelRef = useRef(null); // the split-panel writer; chat answers are inserted through it
  const handleInsertIntoDraft = useCallback((text) => Boolean(writerPanelRef.current?.insertText(text)), []);
  const [isWriterFullscreen, setIsWriterFullscreen] = useState(false);
  const [openedWriterSessions, setOpenedWriterSessions] = useState(() => new Set());
  const [dismissedWriterSessions, setDismissedWriterSessions] = useState(() => new Set());
  const [writerDocs, setWriterDocs] = useState([]);
  const [isNewDocModalOpen, setIsNewDocModalOpen] = useState(false);
  const [newDocTitleInput, setNewDocTitleInput] = useState('');
  const [creatingNewDoc, setCreatingNewDoc] = useState(false);

  // Apply theme on mount and when theme changes
  useEffect(() => {
    saveTheme(currentTheme);
  }, [currentTheme]);

  const handleThemeChange = (newTheme) => {
    setCurrentTheme(newTheme);
    saveTheme(newTheme);
  };

  const handleToggleTheme = () => {
    const next = toggleTheme(currentTheme);
    handleThemeChange(next);
  };

  const openWriterSidePanel = useCallback(() => {
    setIsWriterOpen(true);
    setIsWriterFullscreen(false);
    setActivePdf(null);
    if (activeSessionId) {
      setLitReviewOpenSessions((prev) => {
        const next = new Set(prev);
        next.delete(activeSessionId);
        return next;
      });
      setOpenedWriterSessions((prev) => new Set(prev).add(activeSessionId));
    }
    setIsLitReviewOpen(false);
    setIsLitReviewFullscreen(false);
  }, [activeSessionId]);

  const handleToggleWriter = () => {
    if (!isWriterOpen) {
      openWriterSidePanel();
    } else {
      setIsWriterOpen(false);
      setIsWriterFullscreen(false);
    }
  };

  const handleStartNewDocument = () => {
    setNewDocTitleInput('');
    setIsNewDocModalOpen(true);
  };

  const handleConfirmNewDocument = async (customTitle = newDocTitleInput) => {
    if (creatingNewDoc) return;
    setCreatingNewDoc(true);
    try {
      const trimmed = (customTitle || '').trim();
      const payload = {
        ...(trimmed ? { title: trimmed } : {}),
        ...(activeSessionId ? { session_id: activeSessionId } : {}),
      };
      const created = await createWriterDocAPI(payload);
      setWriterDocs((prev) => [created, ...prev]);
      setIsNewDocModalOpen(false);
      setNewDocTitleInput('');
      setPendingWriterDocId(created.id);
      if (currentRoute !== 'chat') navigateTo('chat');
      openWriterSidePanel();
    } catch (err) {
      console.error('Failed to create new document:', err);
    } finally {
      setCreatingNewDoc(false);
    }
  };

  const handleOpenDocumentsGallery = () => {
    setWriterHomeMode('gallery');
    navigateTo('documentwriter');
  };

  const handleOpenFullscreenWriter = () => {
    setWriterHomeMode('editor');
    navigateTo('documentwriter');
  };

  const handleOpenDocInChat = (doc, { newChat = false } = {}) => {
    if (!doc?.id) return;
    setPendingWriterDocId(doc.id);
    if (newChat) {
      handleNewChat();
    } else if (doc.session_id) {
      const ws = workspaces.find((w) => (w.chats || []).some((c) => c.id === doc.session_id));
      if (ws) {
        handleSelectWorkspaceChat(ws.id, doc.session_id);
      } else {
        handleSelectStandaloneChat(doc.session_id);
      }
    }
    navigateTo('chat');
    setIsWriterOpen(true);
    setIsWriterFullscreen(false);
    setActivePdf(null);
    setIsLitReviewOpen(false);
    setIsLitReviewFullscreen(false);
  };

  const linkedWriterDoc = useMemo(
    () => (activeSessionId ? writerDocs.find((d) => d.session_id === activeSessionId) || null : null),
    [writerDocs, activeSessionId]
  );

  const handleOpenLinkedWriter = () => {
    if (!isWriterOpen && linkedWriterDoc) {
      setPendingWriterDocId(linkedWriterDoc.id);
    }
    handleToggleWriter();
  };

  const handleDismissWriterBadge = () => {
    if (activeSessionId) {
      setDismissedWriterSessions((prev) => new Set(prev).add(activeSessionId));
      setOpenedWriterSessions((prev) => {
        const next = new Set(prev);
        next.delete(activeSessionId);
        return next;
      });
    }
  };

  // --------------------------------------------------------------------------
  // USER IDENTITY & WORKSPACE SYNC
  // --------------------------------------------------------------------------
  const syncUserData = async () => {
    try {
      const user = await getCurrentUser();
      setCurrentUser(user);

      const [fetchedWorkspaces, fetchedStandalone] = await Promise.all([
        getWorkspacesAPI(),
        getChatSessions(true),
      ]);

      const wsList = fetchedWorkspaces || [];
      const standList = fetchedStandalone || [];

      setWorkspaces(wsList);
      setStandaloneChats(standList);

      // Reconcile saved active workspace & chat session
      const savedWsId = localStorage.getItem('scholarsmate_active_workspace_id');
      const savedSessionId = localStorage.getItem('scholarsmate_active_session_id');

      const matchedWs = wsList.find((w) => w.id === savedWsId);
      if (matchedWs) {
        setActiveWorkspaceId(matchedWs.id);
        const matchedChat = (matchedWs.chats || []).find((c) => c.id === savedSessionId);
        if (matchedChat) {
          setActiveSessionId(matchedChat.id);
        } else if (matchedWs.chats && matchedWs.chats.length > 0) {
          setActiveSessionId(matchedWs.chats[0].id);
        } else {
          setActiveSessionId(null);
        }
      } else {
        const matchedStandalone = standList.find((s) => s.id === savedSessionId);
        if (matchedStandalone) {
          setActiveWorkspaceId(null);
          setActiveSessionId(matchedStandalone.id);
        } else if (wsList.length > 0) {
          const firstWs = wsList[0];
          setActiveWorkspaceId(firstWs.id);
          setActiveSessionId(firstWs.chats?.[0]?.id || null);
        } else if (standList.length > 0) {
          setActiveWorkspaceId(null);
          setActiveSessionId(standList[0].id);
        } else {
          setActiveWorkspaceId(null);
          setActiveSessionId(null);
        }
      }
      listWriterDocsAPI()
        .then((docsList) => setWriterDocs(Array.isArray(docsList) ? docsList : []))
        .catch(() => {});
    } catch {
      // Graceful offline fallback
    }
  };

  const fetchDocs = async () => {
    try {
      const data = await getDocuments();
      setDocuments(data.documents || []);
    } catch {
      // Graceful offline fallback
    }
  };

  const checkStatus = async () => {
    const res = await checkHealth();
    setBackendStatus(res.status);
    if (res.status === 'healthy' || res.status === 'ok') {
      fetchDocs();
      syncUserData();
    }
  };

  useEffect(() => {
    checkStatus();
    fetchDocs();
    syncUserData();
  }, []);

  useEffect(() => {
    if (activeWorkspaceId) {
      localStorage.setItem('scholarsmate_active_workspace_id', activeWorkspaceId);
    } else {
      localStorage.removeItem('scholarsmate_active_workspace_id');
    }
    if (activeSessionId) {
      localStorage.setItem('scholarsmate_active_session_id', activeSessionId);
    } else {
      localStorage.removeItem('scholarsmate_active_session_id');
    }
  }, [activeWorkspaceId, activeSessionId]);

  // Handle Google OAuth login or logout
  const handleAuthChange = async () => {
    setActiveWorkspaceId(null);
    setActiveSessionId(null);
    setActivePdf(null);
    await syncUserData();
    await fetchDocs();
  };

  // Refresh user profile without resetting active workspace/session
  const handleProfileUpdated = async () => {
    await syncUserData();
  };

  // --------------------------------------------------------------------------
  // WORKSPACE DOCUMENT ISOLATION
  // --------------------------------------------------------------------------
  const activeWorkspace = useMemo(() => {
    return workspaces.find((ws) => ws.id === activeWorkspaceId) || null;
  }, [workspaces, activeWorkspaceId]);

  const activeStandaloneChat = useMemo(() => {
    if (activeWorkspaceId || !activeSessionId) return null;
    return standaloneChats.find((c) => c.id === activeSessionId) || null;
  }, [standaloneChats, activeWorkspaceId, activeSessionId]);

  // Scoped documents: Workspace documents + active standalone chat documents + actively attached selectedDocs
  const scopedDocuments = useMemo(() => {
    const activeDocNames = activeWorkspace?.doc_names || activeStandaloneChat?.doc_names || [];
    const combinedSet = new Set([...activeDocNames, ...selectedDocs]);
    if (combinedSet.size === 0) return [];

    const docMap = new Map(documents.map((d) => [d.doc_name, d]));
    return Array.from(combinedSet).map((name) => 
      docMap.get(name) || { doc_name: name, chunk_count: 0 }
    );
  }, [documents, activeWorkspace, activeStandaloneChat, selectedDocs]);

  // Combined chat list passed cleanly to standalone WriterHome regardless of active route
  const allChatSessions = useMemo(() => {
    const list = [];
    for (const ws of workspaces || []) {
      for (const chat of ws.chats || []) {
        list.push({ id: chat.id, title: chat.title || 'Untitled Chat', workspaceName: ws.name });
      }
    }
    for (const chat of standaloneChats || []) {
      list.push({ id: chat.id, title: chat.title || 'Untitled Chat' });
    }
    return list;
  }, [workspaces, standaloneChats]);

  // Sync selected docs with active workspace OR active standalone chat documents.
  const activeDocNamesKey = (activeWorkspace?.doc_names || activeStandaloneChat?.doc_names || []).join('\n');
  useEffect(() => {
    setSelectedDocs(activeDocNamesKey ? activeDocNamesKey.split('\n') : []);
  }, [activeWorkspaceId, activeSessionId, activeDocNamesKey]);

  const handleDocumentUploaded = async (newDocNames) => {
    await fetchDocs();
    const namesArray = (Array.isArray(newDocNames) ? newDocNames : [newDocNames]).filter(Boolean);
    if (activeWorkspaceId) {
      // Persist membership (the upload endpoint has no workspace id), then take the server's list.
      try {
        const res = await assignWorkspaceDocumentsAPI(activeWorkspaceId, [], namesArray);
        if (res?.success !== true) throw new Error('assign returned success:false');
        setWorkspaces((prev) =>
          prev.map((ws) => (ws.id === activeWorkspaceId ? { ...ws, doc_names: res.doc_names || [] } : ws))
        );
      } catch (err) {
        console.error('Failed to add uploaded paper to the workspace:', err);
        alert(err.response?.data?.detail || 'The paper was uploaded but could not be added to this workspace. Add it from the Library.');
      }
    } else if (namesArray.length > 0) {
      setSelectedDocs((prev) => Array.from(new Set([...prev, ...namesArray])));
      if (activeSessionId) {
        setStandaloneChats((prev) =>
          prev.map((c) =>
            c.id === activeSessionId
              ? { ...c, doc_names: Array.from(new Set([...(c.doc_names || []), ...namesArray])) }
              : c
          )
        );
      }
    }
  };

  const [targetMessageIndex, setTargetMessageIndex] = useState(null);

  const handleWorkspaceCreated = async (newWsData) => {
    await syncUserData();
    if (newWsData?.workspace_id) {
      setActiveWorkspaceId(newWsData.workspace_id);
      setActiveSessionId(newWsData.session_id || null);
    }
    await fetchDocs();
  };

  const handleSelectWorkspaceChat = (workspaceId, sessionId, messageIndex = null) => {
    navigateTo('chat');
    if (messageIndex !== null && messageIndex !== undefined) {
      setTargetMessageIndex(messageIndex);
    } else {
      setTargetMessageIndex(null);
    }

    setActiveWorkspaceId(workspaceId);
    setActiveSessionId(sessionId);
    setActiveMonograph(null);

    const wsObj = workspaces.find((w) => w.id === workspaceId);
    if (wsObj?.doc_names && wsObj.doc_names.length > 0) {
      setSelectedDocs(wsObj.doc_names);
    } else {
      setSelectedDocs([]);
    }
  };

  const handleSelectStandaloneChat = (sessionId, messageIndex = null) => {
    navigateTo('chat');
    if (messageIndex !== null && messageIndex !== undefined) {
      setTargetMessageIndex(messageIndex);
    } else {
      setTargetMessageIndex(null);
    }

    setActiveWorkspaceId(null);
    setActiveSessionId(sessionId);
    setActiveMonograph(null);
    const chatObj = standaloneChats.find((c) => c.id === sessionId);
    setSelectedDocs(chatObj?.doc_names ? [...chatObj.doc_names] : []);
  };

  const handleAddWorkspaceChat = async (workspaceId) => {
    const ws = workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;
    const currentChats = ws.chats || [];
    if (currentChats.length >= 3) {
      alert('Maximum 3 chats allowed per workspace.');
      return;
    }

    if (currentChats.length === 0) {
      // First chat in workspace: create directly without interruption
      await executeCreateWorkspaceChat(workspaceId, 'Chat 1', null);
    } else {
      // Chat 2 or 3: open NewChatModal to allow blueprint seeding
      setNewChatWorkspace(ws);
    }
  };

  const executeCreateWorkspaceChat = async (workspaceId, title, seedMemoryIds = null) => {
    try {
      const newChat = await createWorkspaceChatAPI(workspaceId, title, seedMemoryIds);
      setWorkspaces((prev) =>
        prev.map((w) =>
          w.id === workspaceId
            ? { ...w, chats: [...(w.chats || []), newChat] }
            : w
        )
      );
      setActiveWorkspaceId(workspaceId);
      setActiveSessionId(newChat.id);
    } catch (err) {
      console.error('Failed to add chat to workspace:', err);
      alert(err.response?.data?.detail || 'Failed to create chat in workspace.');
    }
  };

  const handleDeleteWorkspace = async (workspaceId) => {
    if (!window.confirm('Delete this workspace and all its chats?')) return;
    try {
      await deleteWorkspaceAPI(workspaceId);
      const updated = workspaces.filter((ws) => ws.id !== workspaceId);
      setWorkspaces(updated);
      if (activeWorkspaceId === workspaceId) {
        if (updated.length > 0) {
          setActiveWorkspaceId(updated[0].id);
          setActiveSessionId(updated[0].chats?.[0]?.id || null);
        } else if (standaloneChats.length > 0) {
          setActiveWorkspaceId(null);
          setActiveSessionId(standaloneChats[0].id);
        } else {
          setActiveWorkspaceId(null);
          setActiveSessionId(null);
        }
      }
    } catch (err) {
      console.error('Failed to delete workspace:', err);
    }
  };

  const handleDeleteChat = async (sessionId, workspaceId = null) => {
    if (!window.confirm('Delete this chat thread?')) return;
    try {
      await deleteChatSession(sessionId);
      saveQueue.discard(sourceKeyOf('session', sessionId)); // floor = current seq: queued older saves are dropped, and a reused id (SQLite) still saves
      if (workspaceId) {
        setWorkspaces((prev) =>
          prev.map((w) => {
            if (w.id === workspaceId) {
              const remaining = (w.chats || []).filter((c) => c.id !== sessionId);
              return { ...w, chats: remaining };
            }
            return w;
          })
        );
        if (activeSessionId === sessionId) {
          const currentWs = workspaces.find((w) => w.id === workspaceId);
          const otherChat = (currentWs?.chats || []).find((c) => c.id !== sessionId);
          if (otherChat) {
            setActiveSessionId(otherChat.id);
          } else {
            setActiveSessionId(null);
          }
        }
      } else {
        const updated = standaloneChats.filter((s) => s.id !== sessionId);
        setStandaloneChats(updated);
        if (activeSessionId === sessionId) {
          setActiveSessionId(updated.length > 0 ? updated[0].id : null);
        }
      }
    } catch (err) {
      console.error('Failed to delete chat:', err);
    }
  };

  const handleRenameWorkspace = async (workspaceId, newName) => {
    if (!newName || !newName.trim()) return;
    try {
      await renameWorkspaceAPI(workspaceId, newName.trim());
      setWorkspaces((prev) =>
        prev.map((w) => (w.id === workspaceId ? { ...w, name: newName.trim() } : w))
      );
    } catch (err) {
      console.error('Failed to rename workspace:', err);
    }
  };

  const handleRenameChat = async (sessionId, newTitle, workspaceId = null) => {
    if (!newTitle || !newTitle.trim()) return;
    try {
      await renameChatSessionAPI(sessionId, newTitle.trim());
      if (workspaceId) {
        setWorkspaces((prev) =>
          prev.map((w) => {
            if (w.id === workspaceId) {
              return {
                ...w,
                chats: (w.chats || []).map((c) =>
                  c.id === sessionId ? { ...c, title: newTitle.trim() } : c
                ),
              };
            }
            return w;
          })
        );
      } else {
        setStandaloneChats((prev) =>
          prev.map((s) =>
            s.id === sessionId ? { ...s, title: newTitle.trim() } : s
          )
        );
      }
    } catch (err) {
      console.error('Failed to rename chat:', err);
    }
  };

  const handleAddPapersToWorkspace = async (workspaceId, files) => {
    if (!files || files.length === 0) return;
    try {
      const res = await addPapersToWorkspace(workspaceId, files);
      await fetchDocs();
      if (res && res.doc_names) {
        setWorkspaces((prev) =>
          prev.map((w) => (w.id === workspaceId ? { ...w, doc_names: res.doc_names } : w))
        );
        if (activeWorkspaceId === workspaceId) {
          setSelectedDocs(res.doc_names);
        }
      } else {
        await syncUserData();
      }
    } catch (err) {
      console.error('Failed to add papers to workspace:', err);
      alert(err.response?.data?.detail || 'Failed to upload papers.');
    }
  };

  const handleDeleteCurrentChat = async () => {
    if (activeSessionId) {
      await handleDeleteChat(activeSessionId, activeWorkspaceId);
      window.dispatchEvent(new CustomEvent('scholarsmate:clear-chat'));
    } else {
      if (window.confirm('Clear all messages in this chat?')) {
        window.dispatchEvent(new CustomEvent('scholarsmate:clear-chat'));
      }
    }
  };

  const handleNewChat = () => {
    navigateTo('chat');
    setActiveWorkspaceId(null);
    setActiveSessionId(null);
    setSelectedDocs([]);
    setActivePdf(null);
    setIsWriterOpen(false);
    setIsWriterFullscreen(false);
    setIsLitReviewOpen(false);
    setIsLitReviewFullscreen(false);
    window.dispatchEvent(new CustomEvent('scholarsmate:clear-chat'));
  };

  const handleSessionCreated = async (newSessionId) => {
    setActiveSessionId(newSessionId);
    if (isLitReviewOpen) {
      setLitReviewOpenSessions((prev) => new Set(prev).add(newSessionId));
      setIsLitReviewOpen(false);
    }
    if (isWriterOpen && pendingWriterDocId) {
      const existingDoc = writerDocs.find((d) => d.id === pendingWriterDocId);
      if (!existingDoc?.session_id) {
        updateWriterDocAPI(pendingWriterDocId, { session_id: newSessionId })
          .then((saved) => {
            if (saved?.id) {
              setWriterDocs((prev) => prev.map((d) => (d.id === saved.id ? { ...d, session_id: saved.session_id } : d)));
            }
          })
          .catch(() => {});
      }
      setOpenedWriterSessions((prev) => new Set(prev).add(newSessionId));
    }
    await syncUserData();
  };

  const handleTouchSession = useCallback((sessionId) => {
    if (!sessionId) return;
    const nowIso = new Date().toISOString();
    const touchAndSort = (list) =>
      [...list.map((s) => (s.id === sessionId ? { ...s, updated_at: nowIso } : s))].sort(
        (a, b) => new Date(b.updated_at || b.created_at || 0).getTime() - new Date(a.updated_at || a.created_at || 0).getTime()
      );
    setStandaloneChats((prev) => touchAndSort(prev));
    setWorkspaces((prev) =>
      prev.map((ws) => ({
        ...ws,
        chats: ws.chats ? touchAndSort(ws.chats) : ws.chats,
      }))
    );
  }, []);

  const handleSelectCitation = useCallback((docName, pageNum) => {
    setActivePdf(docName);
    setTargetPage(pageNum || 1);
  }, []);

  // --------------------------------------------------------------------------
  // BYOK & MODEL SELECTION HANDLERS
  // --------------------------------------------------------------------------
  const handleConfigUpdated = (models, active) => {
    setDiscoveredModels(models);
    setCurrentModel(active);
  };

  const handleModelChange = (modelId) => {
    setCurrentModel(modelId);
    saveBYOKConfig(null, null, modelId);
  };

  const handleGenerateLiteratureReview = async (config) => {
    return await generateLiteratureReviewAPI(config);
  };

  // Literature Review right-panel toggle (per-session)
  const isLitReviewPanelOpen = activeSessionId
    ? litReviewOpenSessions.has(activeSessionId)
    : isLitReviewOpen;

  const handleToggleLitReview = () => {
    if (activeSessionId) {
      setLitReviewOpenSessions((prev) => {
        const next = new Set(prev);
        if (next.has(activeSessionId)) {
          next.delete(activeSessionId);
          setIsLitReviewFullscreen(false);
        } else {
          next.add(activeSessionId);
          // Sidebar button always opens a fresh empty studio
          setActiveMonograph(null);
          // Close other right-panel occupants
          setActivePdf(null);
          setIsWriterOpen(false);
          setIsWriterFullscreen(false);
        }
        return next;
      });
    } else {
      // No active session: toggle the global modal/panel fallback
      setIsLitReviewOpen((prev) => {
        const next = !prev;
        if (next) {
          setActiveMonograph(null);
          setActivePdf(null);
          setIsWriterOpen(false);
          setIsWriterFullscreen(false);
        } else {
          setIsLitReviewFullscreen(false);
        }
        return next;
      });
    }
  };

  const handleOpenMonograph = (monograph) => {
    setActiveMonograph(monograph);
    if (activeSessionId) {
      setLitReviewOpenSessions((prev) => new Set(prev).add(activeSessionId));
    } else {
      setIsLitReviewOpen(true);
    }
    setActivePdf(null);
    setIsWriterOpen(false);
    setIsWriterFullscreen(false);
  };

  const handleReviewGenerated = (monograph, originSessionId) => {
    const targetSessionId = originSessionId !== undefined ? originSessionId : activeSessionId;
    handleSaveMonograph(targetSessionId, monograph);
    if (targetSessionId !== activeSessionId) {
      return;
    }
    setActiveMonograph(monograph);

    const docCount = monograph?.doc_names?.length || 0;
    const paperText = docCount === 1 ? '1 paper' : `${docCount} papers`;
    const title = monograph?.title || 'Academic Literature Review Monograph';

    setReviewTriggerMessage({
      id: `lit-review-${Date.now()}`,
      sender: 'bot',
      text: `I have synthesized a comprehensive literature review monograph across ${paperText}: **${title}**.\n\nYou can open the full monograph in the Studio or download the publication-grade PDF.`,
      sources: (monograph?.doc_names || []).map((d) => ({ doc_name: d, page_number: 1 })),
      meta: {
        type: 'literature_review',
        monograph: monograph,
        docCount,
      },
      timestamp: new Date().toISOString(),
    });
  };

  const handleCloseLitReviewPanel = () => {
    setIsLitReviewFullscreen(false);
    if (activeSessionId) {
      setLitReviewOpenSessions((prev) => {
        const next = new Set(prev);
        next.delete(activeSessionId);
        return next;
      });
    } else {
      setIsLitReviewOpen(false);
    }
  };

  // --------------------------------------------------------------------------
  // HOME DASHBOARD VIEW (localhost/home)
  // --------------------------------------------------------------------------
  if (isHomeOpen) {
return (
      <div 
        data-theme={currentTheme}
        className="fixed inset-0 z-50 h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden font-sans select-text flex flex-col"
      >
        <HomeView
          onNavigate={navigateTo}
          workspaces={workspaces}
          standaloneChats={standaloneChats}
          currentUser={currentUser}
          onOpenAuth={handleOpenAuth}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onOpenThemeModal={() => setIsThemeModalOpen(true)}
          currentTheme={currentTheme}
          onToggleTheme={handleToggleTheme}
          onOpenSearchModal={() => setIsSearchModalOpen(true)}
          onSelectWorkspaceChat={(wsId, chatId) => {
            handleSelectWorkspaceChat(wsId, chatId);
            navigateTo('chat');
          }}
          onSelectStandaloneChat={(chatId) => {
            handleSelectStandaloneChat(chatId);
            navigateTo('chat');
          }}
          totalLibraryItems={documents.length}
        />

        {/* Modals */}
        <CreateWorkspaceModal
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          onWorkspaceCreated={handleWorkspaceCreated}
        />
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          onConfigUpdated={handleConfigUpdated}
          currentTheme={currentTheme}
          onThemeChange={handleThemeChange}
        />
        <ProfileSettingsModal
          isOpen={isProfileSettingsOpen}
          onClose={() => setIsProfileSettingsOpen(false)}
          currentUser={currentUser}
          onProfileUpdated={handleProfileUpdated}
          onLogout={handleAuthChange}
          currentTheme={currentTheme}
          onThemeChange={handleThemeChange}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onOpenAuth={handleOpenAuth}
        />
        <ThemeModal
          isOpen={isThemeModalOpen}
          onClose={() => setIsThemeModalOpen(false)}
          currentTheme={currentTheme}
          onThemeChange={handleThemeChange}
        />
        <GlobalSearchModal
          isOpen={isSearchModalOpen}
          onClose={() => setIsSearchModalOpen(false)}
          workspaces={workspaces}
          standaloneChats={standaloneChats}
          onSelectWorkspace={(wsId, chatId) => {
            handleSelectWorkspaceChat(wsId, chatId);
            navigateTo('chat');
          }}
          onSelectStandaloneChat={(chatId) => {
            handleSelectStandaloneChat(chatId);
            navigateTo('chat');
          }}
        />
        <AuthModal
          isOpen={isAuthModalOpen}
          initialMode={authModalMode}
          onClose={() => setIsAuthModalOpen(false)}
          onSuccess={handleAuthChange}
        />
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // STANDALONE DOCUMENT WRITER (localhost/documentwriter)
  // --------------------------------------------------------------------------
  if (isWriterRoute) {
    return (
      <div
        data-theme={currentTheme}
        className="fixed inset-0 z-50 h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden font-sans select-text flex flex-col"
      >
        <WriterHome
          key={writerHomeMode}
          onNavigate={navigateTo}
          initialMode={writerHomeMode}
          initialDocId={pendingWriterDocId}
          sessions={allChatSessions}
          onOpenInChat={handleOpenDocInChat}
          documents={documents}
          currentModel={currentModel}
          onOpenPdfViewer={(docName, page) => {
            navigateTo('chat');
            handleSelectCitation(docName, page);
          }}
        />
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // DEDICATED REFERENCE LIBRARY WORKBENCH (localhost/library)
  // --------------------------------------------------------------------------
  if (isLibraryOpen) {
return (
      <div 
        data-theme={currentTheme}
        className="fixed inset-0 z-50 h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden font-sans select-text flex flex-col"
      >
        <LibraryView
          workspaces={workspaces}
          onWorkspacesChanged={setWorkspaces}
          onNavigate={navigateTo}
          onClose={() => navigateTo('chat')}
          onStartChatWithPaper={(docName) => {
            navigateTo('chat');
            handleSelectCitation(docName, 1);
          }}
          onOpenPdfViewer={(docName, page) => {
            navigateTo('chat');
            handleSelectCitation(docName, page);
          }}
          onOpenLitReviewWithDocs={(docNames) => {
            setSelectedDocs(docNames);
            navigateTo('chat');
            setIsLitReviewOpen(true);
          }}
        />

        {/* Modals */}
        <CreateWorkspaceModal
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          onWorkspaceCreated={handleWorkspaceCreated}
        />
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          onConfigUpdated={handleConfigUpdated}
          currentTheme={currentTheme}
          onThemeChange={handleThemeChange}
        />
        <ProfileSettingsModal
          isOpen={isProfileSettingsOpen}
          onClose={() => setIsProfileSettingsOpen(false)}
          currentUser={currentUser}
          onProfileUpdated={handleProfileUpdated}
          onLogout={handleAuthChange}
          currentTheme={currentTheme}
          onThemeChange={handleThemeChange}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onOpenAuth={handleOpenAuth}
        />
        <ErrorBoundary title="Could not display Literature Review" onReset={() => setIsLitReviewOpen(false)}>
          <LiteratureReviewModal
            isOpen={isLitReviewOpen}
            onClose={() => setIsLitReviewOpen(false)}
            documents={scopedDocuments}
            selectedDocs={selectedDocs}
            availableModels={discoveredModels}
            currentModel={currentModel}
            onModelChange={handleModelChange}
            customKeys={getSavedBYOKConfig().keys}
            onGenerateReview={handleGenerateLiteratureReview}
          />
        </ErrorBoundary>
        <ThemeModal
          isOpen={isThemeModalOpen}
          onClose={() => setIsThemeModalOpen(false)}
          currentTheme={currentTheme}
          onThemeChange={handleThemeChange}
        />
        <AuthModal
          isOpen={isAuthModalOpen}
          initialMode={authModalMode}
          onClose={() => setIsAuthModalOpen(false)}
          onSuccess={handleAuthChange}
        />
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // FULLSCREEN DOCUMENT WRITER VIEW (Zero sidebar, 100vw x 100vh)
  // --------------------------------------------------------------------------
  if (isWriterOpen && isWriterFullscreen) {
    return (
      <div 
        data-theme={currentTheme}
        className="fixed inset-0 z-50 h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden font-sans select-text"
      >
        <ErrorBoundary title="Could not display Document Writer">
          <ChatWriterPanel
            key={`${activeSessionId || 'global-writer'}-${pendingWriterDocId || 'default'}`}
            sessionId={activeSessionId}
            initialDocId={pendingWriterDocId}
            documents={scopedDocuments}
            currentModel={currentModel}
            onOpenPdfViewer={handleSelectCitation}
            isFullscreen={true}
            onToggleFullscreen={() => setIsWriterFullscreen(false)}
            onClose={() => {
              setIsWriterOpen(false);
              setIsWriterFullscreen(false);
            }}
          />
        </ErrorBoundary>

        {/* Modals */}
        <CreateWorkspaceModal
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          onWorkspaceCreated={handleWorkspaceCreated}
        />
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          onConfigUpdated={handleConfigUpdated}
        />
        <ErrorBoundary title="Could not display Literature Review" onReset={() => setIsLitReviewOpen(false)}>
          <LiteratureReviewModal
            isOpen={isLitReviewOpen}
            onClose={() => setIsLitReviewOpen(false)}
            documents={scopedDocuments}
            selectedDocs={selectedDocs}
            availableModels={discoveredModels}
            currentModel={currentModel}
            onModelChange={handleModelChange}
            customKeys={getSavedBYOKConfig().keys}
            onGenerateReview={handleGenerateLiteratureReview}
          />
        </ErrorBoundary>
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // FULLSCREEN LITERATURE REVIEW VIEW (Zero sidebar, 100vw x 100vh)
  // --------------------------------------------------------------------------
  if (isLitReviewPanelOpen && isLitReviewFullscreen) {
    return (
      <div 
        data-theme={currentTheme}
        className="fixed inset-0 z-50 h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden font-sans select-text flex flex-col"
      >
        <ErrorBoundary title="Could not display Literature Review">
          <LiteratureReviewModal
            key={`${activeSessionId || 'fullscreen-lit-review'}-${activeMonograph ? (activeMonograph.title || 'mono') : 'fresh'}`}
            isOpen={true}
            onClose={() => {
              setIsLitReviewFullscreen(false);
              handleCloseLitReviewPanel();
            }}
            documents={scopedDocuments}
            selectedDocs={selectedDocs}
            availableModels={discoveredModels}
            currentModel={currentModel}
            onModelChange={handleModelChange}
            customKeys={getSavedBYOKConfig().keys}
            sessionId={activeSessionId}
            onGenerateReview={handleGenerateLiteratureReview}
            initialMonograph={activeMonograph}
            onReviewGenerated={handleReviewGenerated}
            onSaveMonograph={(data, sid) => handleSaveMonograph(sid !== undefined ? sid : activeSessionId, data)}
            mode="panel"
            isFullscreen={true}
            onToggleFullscreen={() => setIsLitReviewFullscreen(false)}
          />
        </ErrorBoundary>
      </div>
    );
  }

  return (
    <div 
      data-theme={currentTheme}
      className="flex h-screen w-full bg-zinc-950 text-zinc-200 overflow-hidden font-sans transition-colors relative"
    >
      {/* Background Animated Particles Engine (for Blaze & Aurora themes) */}
      <AnimatedThemeCanvas theme={currentTheme} />

      {/* 1. Left Sidebar with Nested Workspaces (Max 3 Chats) and Standalone History */}
      <DocumentSidebar
        currentUser={currentUser}
        workspaces={workspaces}
        standaloneChats={standaloneChats}
        activeWorkspaceId={activeWorkspaceId}
        activeSessionId={activeSessionId}
        onSelectWorkspaceChat={handleSelectWorkspaceChat}
        onSelectStandaloneChat={handleSelectStandaloneChat}
        onAddWorkspaceChat={handleAddWorkspaceChat}
        onDeleteWorkspace={handleDeleteWorkspace}
        onDeleteChat={handleDeleteChat}
        onRenameWorkspace={handleRenameWorkspace}
        onRenameChat={handleRenameChat}
        onAddPapersToWorkspace={handleAddPapersToWorkspace}
        onOpenCreateModal={() => setIsModalOpen(true)}
        onNewChat={handleNewChat}
        onOpenLitReview={handleToggleLitReview}
        isLitReviewActive={isLitReviewPanelOpen}
        onOpenBrainModal={() => setIsBrainModalOpen(true)}
        onToggleWriter={handleToggleWriter}
        isWriterActive={isWriterOpen}
        onNewDocument={handleStartNewDocument}
        onOpenDocumentsGallery={handleOpenDocumentsGallery}
        onOpenFullscreenWriter={handleOpenFullscreenWriter}
        onToggleLibrary={() => navigateTo(currentRoute === 'library' ? 'chat' : 'library')}
        isLibraryActive={currentRoute === 'library'}
        currentRoute={currentRoute}
        onNavigate={navigateTo}
        onAuthChange={handleAuthChange}
        onOpenAuth={handleOpenAuth}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenProfileSettings={() => setIsProfileSettingsOpen(true)}
        onOpenThemeModal={() => setIsThemeModalOpen(true)}
        currentTheme={currentTheme}
        onToggleTheme={handleToggleTheme}
        onOpenSearchModal={() => setIsSearchModalOpen(true)}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={handleToggleSidebar}
      />

      {/* 2. Main Question / Research Interface Canvas */}
      <div className="flex-1 flex flex-col h-full overflow-hidden relative z-0">
        {/* Subtle offline alert bar if backend is disconnected */}
        {backendStatus === 'offline' && (
          <div className="bg-zinc-900 border-b border-zinc-800 px-4 py-1.5 flex items-center justify-between text-xs text-zinc-300 shrink-0">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
              <span>Backend server is offline (FastAPI port 8000). Start backend with <code className="bg-zinc-950 px-1.5 py-0.5 rounded text-[11px] font-mono text-zinc-200">uvicorn backend.api.main:app --port 8000</code></span>
            </div>
            <button
              onClick={checkStatus}
              className="flex items-center gap-1 hover:text-white font-medium cursor-pointer transition-colors"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Dynamic Workspace Work Canvas */}
        <div className="flex-1 flex h-full overflow-hidden relative">
          {/* Left Canvas: Chat Interface */}
          <div className={`h-full transition-all duration-300 ${
            activePdf || isWriterOpen || isLitReviewPanelOpen ? 'w-1/2 border-r border-zinc-800' : 'w-full'
          }`}>
            <ChatInterface
              documents={scopedDocuments}
              selectedDocs={selectedDocs}
              setSelectedDocs={setSelectedDocs}
              onSelectCitation={handleSelectCitation}
              incomingMessage={reviewTriggerMessage}
              sessionId={activeSessionId}
              workspaceId={activeWorkspaceId}
              availableModels={discoveredModels}
              currentModel={currentModel}
              onModelChange={handleModelChange}
              onOpenSettings={() => setIsSettingsOpen(true)}
              hasWriterButton={Boolean(
                activeSessionId &&
                (linkedWriterDoc || openedWriterSessions.has(activeSessionId)) &&
                !isWriterOpen &&
                !dismissedWriterSessions.has(activeSessionId)
              )}
              writerDocTitle={linkedWriterDoc?.title || null}
              onToggleWriter={handleOpenLinkedWriter}
              onDismissWriterBadge={handleDismissWriterBadge}
              isSplitScreen={Boolean(activePdf || isWriterOpen || isLitReviewPanelOpen)}
              targetMessageIndex={targetMessageIndex}
              onTargetMessageScrolled={() => setTargetMessageIndex(null)}
              onSessionCreated={handleSessionCreated}
              onSessionUpdated={handleTouchSession}
              onDocumentUploaded={handleDocumentUploaded}
              onDeleteChat={handleDeleteCurrentChat}
              onOpenLitReview={handleToggleLitReview}
              onOpenMonograph={handleOpenMonograph}
              onInsertIntoDraft={isWriterOpen ? handleInsertIntoDraft : undefined}
            />
          </div>

          {/* Right Canvas: PDF Viewer OR Document Writer OR Literature Review Panel */}
          {activePdf ? (
            <div className="w-1/2 h-full bg-zinc-900">
              <ErrorBoundary 
                title="Could not display PDF viewer" 
                onReset={() => setActivePdf(null)}
              >
                <PdfViewer
                  activePdf={activePdf}
                  targetPage={targetPage}
                  onClose={() => setActivePdf(null)}
                />
              </ErrorBoundary>
            </div>
          ) : isWriterOpen ? (
            <div className="w-1/2 h-full transition-all duration-300 relative min-w-0 flex flex-col">
              <ErrorBoundary title="Could not display Document Writer">
                <ChatWriterPanel
                  ref={writerPanelRef}
                  key={`${activeSessionId || 'global-writer'}-${pendingWriterDocId || 'default'}`}
                  sessionId={activeSessionId}
                  initialDocId={pendingWriterDocId}
                  documents={scopedDocuments}
                  currentModel={currentModel}
                  onOpenPdfViewer={handleSelectCitation}
                  isFullscreen={false}
                  onToggleFullscreen={() => setIsWriterFullscreen(true)}
                  onClose={() => {
                    setIsWriterOpen(false);
                    setIsWriterFullscreen(false);
                  }}
                />
              </ErrorBoundary>
            </div>
          ) : isLitReviewPanelOpen ? (
            <div className="w-1/2 h-full bg-zinc-950 transition-all duration-300 min-w-0 flex flex-col relative">
              <ErrorBoundary title="Could not display Literature Review" onReset={handleCloseLitReviewPanel}>
                <LiteratureReviewModal
                  key={`${activeSessionId || 'global-lit-review'}-${activeMonograph ? (activeMonograph.title || 'mono') : 'fresh'}`}
                  isOpen={true}
                  onClose={handleCloseLitReviewPanel}
                  documents={scopedDocuments}
                  selectedDocs={selectedDocs}
                  availableModels={discoveredModels}
                  currentModel={currentModel}
                  onModelChange={handleModelChange}
                  customKeys={getSavedBYOKConfig().keys}
                  sessionId={activeSessionId}
                  onGenerateReview={handleGenerateLiteratureReview}
                  initialMonograph={activeMonograph}
                  onReviewGenerated={handleReviewGenerated}
                  onSaveMonograph={(data, sid) => handleSaveMonograph(sid !== undefined ? sid : activeSessionId, data)}
                  mode="panel"
                  isFullscreen={false}
                  onToggleFullscreen={() => setIsLitReviewFullscreen(true)}
                />
              </ErrorBoundary>
            </div>
          ) : null}
        </div>
      </div>

      {/* New Document Name Prompt */}
      {isNewDocModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
          onClick={() => !creatingNewDoc && setIsNewDocModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-zinc-900 border border-zinc-800 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-sm font-semibold text-zinc-100">Name your new document</h2>
            <p className="text-xs text-zinc-400 mt-1">
              Give it a title now, or leave blank to auto-name from your main heading.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleConfirmNewDocument(newDocTitleInput);
              }}
              className="mt-4 space-y-3"
            >
              <input
                autoFocus
                type="text"
                value={newDocTitleInput}
                onChange={(e) => setNewDocTitleInput(e.target.value)}
                placeholder="e.g., Literature Review Draft (optional)"
                maxLength={200}
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/70"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={creatingNewDoc}
                  onClick={() => setIsNewDocModalOpen(false)}
                  className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={creatingNewDoc}
                  onClick={() => handleConfirmNewDocument('')}
                  className="px-3 py-1.5 rounded-lg text-xs text-zinc-300 bg-zinc-800 hover:bg-zinc-700 cursor-pointer"
                >
                  Auto-name
                </button>
                <button
                  type="submit"
                  disabled={creatingNewDoc}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30 cursor-pointer disabled:opacity-50"
                >
                  {creatingNewDoc ? 'Creating...' : 'Create Document'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modals */}
      <CreateWorkspaceModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onWorkspaceCreated={handleWorkspaceCreated}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        onConfigUpdated={handleConfigUpdated}
        currentTheme={currentTheme}
        onThemeChange={handleThemeChange}
      />

      <ProfileSettingsModal
        isOpen={isProfileSettingsOpen}
        onClose={() => setIsProfileSettingsOpen(false)}
        currentUser={currentUser}
        onProfileUpdated={handleProfileUpdated}
        onLogout={handleAuthChange}
        currentTheme={currentTheme}
        onThemeChange={handleThemeChange}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenAuth={handleOpenAuth}
      />

      <ThemeModal
        isOpen={isThemeModalOpen}
        onClose={() => setIsThemeModalOpen(false)}
        currentTheme={currentTheme}
        onThemeChange={handleThemeChange}
      />

      <GlobalSearchModal
        isOpen={isSearchModalOpen}
        onClose={() => setIsSearchModalOpen(false)}
        workspaces={workspaces}
        standaloneChats={standaloneChats}
        onSelectWorkspace={handleSelectWorkspaceChat}
        onSelectStandaloneChat={handleSelectStandaloneChat}
      />

      <BrainModal
        isOpen={isBrainModalOpen}
        onClose={() => setIsBrainModalOpen(false)}
        activeWorkspaceId={activeWorkspaceId}
        activeSessionId={activeSessionId}
        workspaces={workspaces}
      />

      {newChatWorkspace && (
        <NewChatModal
          isOpen={Boolean(newChatWorkspace)}
          onClose={() => setNewChatWorkspace(null)}
          workspace={newChatWorkspace}
          defaultTitle={`Chat ${(newChatWorkspace.chats || []).length + 1}`}
          onConfirm={({ title, seedMemoryIds }) => {
            executeCreateWorkspaceChat(newChatWorkspace.id, title, seedMemoryIds);
          }}
        />
      )}

      <AuthModal
        isOpen={isAuthModalOpen}
        initialMode={authModalMode}
        onClose={() => setIsAuthModalOpen(false)}
        onSuccess={handleAuthChange}
      />
    </div>
  );
}

// The unsaved-writer notice lives outside AppInner so every view (chat, library, home, writer) shows it.
export default function App() {
  return (
    <>
      <AppInner />
      <ParkedToast />
    </>
  );
}
