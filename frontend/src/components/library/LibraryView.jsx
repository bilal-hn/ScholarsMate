import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Folder,
  FolderOpen,
  FolderPlus,
  FolderMinus,
  FilePlus,
  FileText,
  FileCode,
  Book,
  Paperclip,
  Search,
  Upload,
  Download,
  Tag,
  Sparkles,
  MessageSquare,
  RefreshCw,
  ExternalLink,
  X,
  AlertCircle,
  CheckSquare,
  Square,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Wand2,
  Plus,
  Layers,
  Inbox,
  Filter,
  FileUp,
  Check,
  GitMerge,
  Copy,
  CheckCircle2,
  Clock,
  MoreHorizontal,
  BookMarked,
  BookOpen,
} from 'lucide-react';
import AppLogo, { BrandName } from '../common/AppLogo';
import {
  getLibraryAPI,
  deleteLibraryItemAPI,
  exportLibraryBibtexAPI,
  uploadFile,
  autoEnrichDocumentAPI,
  addLibraryReferenceAPI,
  importLibraryFileAPI,
  downloadItemPdfAPI,
  createManualLibraryItemAPI,
  getLibraryDuplicatesAPI,
  getWorkspacesAPI,
  assignWorkspaceDocumentsAPI,
  removeWorkspaceDocumentsAPI,
  createWorkspaceJSONAPI,
  listFoldersAPI,
  addFolderItemsAPI,
  removeFolderItemsAPI,
} from '../../services/api';
import LibraryInspector from './LibraryInspector';
import FolderTree, { FolderPickerList } from './FolderTree';
import {
  flattenAll,
  buildFolderTree,
  smartFilter,
  folderItems,
  apiErrorMessage,
  hasDragType,
  ITEMS_MIME,
} from './folderTreeUtils';
import DuplicateMerger from './DuplicateMerger';
import PdfViewer from '../viewer/PdfViewer';

// Stable default: a fresh `[]` per render would re-fire the workspaces sync effect forever.
const NO_WORKSPACES = [];

const SMART_COLLECTIONS = [
  { id: 'unfiled', label: 'Unfiled', icon: Inbox, hint: 'Papers that are in no folder' },
  { id: 'recent', label: 'Recent', icon: Clock, hint: 'The 50 most recently added papers' },
  { id: 'pdf', label: 'Has PDF', icon: Paperclip, hint: 'Papers with a PDF attached' },
];

const parseDraggedIds = (e) => {
  try {
    const ids = JSON.parse(e.dataTransfer.getData(ITEMS_MIME));
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
};

// `compact` is the chat split panel: no left pane or inspector column, Title + Year only.
export default function LibraryView({
  workspaces = NO_WORKSPACES,
  compact = false,
  activeWorkspaceId = null,
  onWorkspacesChanged,
  onClose,
  onStartChatWithPaper,
  onOpenPdfViewer,
  onOpenLitReviewWithDocs,
  onNavigate,
}) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTag, setActiveTag] = useState(null);
  const [activeWorkspaceFilter, setActiveWorkspaceFilter] = useState(null);
  const [availableTags, setAvailableTags] = useState([]);
  const [tagFilterQuery, setTagFilterQuery] = useState('');

  // Multi-tab reading & library workbench (Zotero 7 Desktop style)
  const [openTabs, setOpenTabs] = useState([
    { id: 'library', title: 'My Library', type: 'library' }
  ]);
  const [activeTabId, setActiveTabId] = useState('library');

  const handleOpenPaperTab = (docName, title) => {
    if (!docName) return;
    const tabId = `pdf-${docName}`;
    setOpenTabs((prev) => {
      if (prev.some((t) => t.id === tabId)) return prev;
      return [...prev, { id: tabId, title: title || docName, type: 'pdf', docName }];
    });
    setActiveTabId(tabId);
  };

  const handleCloseTab = (e, tabId) => {
    if (e) e.stopPropagation();
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      const remaining = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        const nextActive = remaining[Math.max(0, idx - 1)] || remaining[0] || { id: 'library' };
        setActiveTabId(nextActive.id);
      }
      return remaining;
    });
  };

  // Selected Document for Right Inspector (Single Click = Select/Inspect)
  const [selectedDoc, setSelectedDoc] = useState(null);

  // Multi-select Checkbox State for Batch Actions (Click and hold activates selection mode)
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const longPressTimerRef = useRef(null);
  const isLongPressTriggeredRef = useRef(false);

  const showCheckboxes = isSelectionMode || selectedIds.size > 0;

  // Expandable sub-rows (Zotero shows attached Full Text PDF as a sub-row)
  const [expandedDocIds, setExpandedDocIds] = useState(new Set());

  // Sort State
  const [sortField, setSortField] = useState('title'); // 'title' | 'authors' | 'year' | 'venue' | 'created_at'
  const [sortAsc, setSortAsc] = useState(true);
  const [isUploading, setIsUploading] = useState(false);

  // Add by Identifier Modal State (FR-17.3 & FR-17.4)
  const [isAddIdentifierOpen, setIsAddIdentifierOpen] = useState(false);
  const [identifierInput, setIdentifierInput] = useState('');
  const [autoDownloadPdfCheckbox, setAutoDownloadPdfCheckbox] = useState(true);
  const [isAddingIdentifier, setIsAddingIdentifier] = useState(false);
  const [addError, setAddError] = useState(null);
  const [enrichingDocIds, setEnrichingDocIds] = useState(new Set());
  const [downloadingPdfDocIds, setDownloadingPdfDocIds] = useState(new Set());

  // Duplicate Detection & Merger State (FR-17.6)
  const [duplicateData, setDuplicateData] = useState({ groups: [], total_groups: 0, total_duplicate_items: 0 });
  const [isLoadingDuplicates, setIsLoadingDuplicates] = useState(false);
  const [selectedDuplicateGroup, setSelectedDuplicateGroup] = useState(null);

  // Workspaces Local State & Refresh (FR-17.7)
  const [localWorkspaces, setLocalWorkspaces] = useState(workspaces);
  useEffect(() => {
    setLocalWorkspaces(workspaces);
  }, [workspaces]);

  // `notify`: pass the fresh list up to the app after a membership change. getWorkspacesAPI returns []
  // on failure (this view can't delete workspaces), so an empty list is never forwarded.
  const refreshWorkspaces = async ({ notify = false } = {}) => {
    try {
      const list = await getWorkspacesAPI();
      setLocalWorkspaces(list || []);
      if (notify && list?.length) onWorkspacesChanged?.(list);
    } catch (err) {
      console.error('Failed to refresh workspaces:', err);
    }
  };

  // Folders organise the library only; workspaces (below) are what scope RAG.
  const [folders, setFolders] = useState([]);
  const [activeFolderId, setActiveFolderId] = useState(null);
  const [smartView, setSmartView] = useState(null); // 'unfiled' | 'recent' | 'pdf'
  const [rowMenu, setRowMenu] = useState(null); // { ids, x, y, view: 'menu' | 'folders' }
  const [dropWsId, setDropWsId] = useState(null);
  const rowMenuRef = useRef(null);
  const rowMenuTriggerRef = useRef(null);
  const overlayRef = useRef(null);

  useEffect(() => {
    let live = true;
    listFoldersAPI()
      .then((list) => live && setFolders(list || []))
      .catch((err) => console.error('Failed to load folders:', err));
    return () => {
      live = false;
    };
  }, []);

  const refreshFolders = async () => {
    try {
      const list = (await listFoldersAPI()) || [];
      setFolders(list);
      setActiveFolderId((prev) => (prev && list.some((f) => f.id === prev) ? prev : null));
    } catch (err) {
      console.error('Failed to refresh folders:', err);
    }
  };

  const resetView = () => {
    setSelectedIds(new Set());
    setIsSelectionMode(false);
    setActiveTag(null);
    setActiveWorkspaceFilter(null);
    setActiveFolderId(null);
    setSmartView(null);
  };

  // Only a real workspace id scopes the server query; '__duplicates__' is a client view.
  const scopedWorkspaceId =
    activeWorkspaceFilter && !activeWorkspaceFilter.startsWith('__') ? activeWorkspaceFilter : null;

  const flatFolders = useMemo(() => flattenAll(buildFolderTree(folders)), [folders]);

  const handleAddItemsToFolder = async (folderId, docIds) => {
    try {
      await addFolderItemsAPI(folderId, docIds);
      const name = folders.find((f) => f.id === folderId)?.name || 'folder';
      setImportNotification({
        type: 'success',
        message: `Added ${docIds.length} paper${docIds.length === 1 ? '' : 's'} to folder "${name}".`,
      });
      await refreshFolders();
    } catch (err) {
      setImportNotification({ type: 'error', message: apiErrorMessage(err, 'Could not add papers to the folder.') });
    }
  };

  const handleRemoveItemFromFolder = async (folderId, docId) => {
    try {
      await removeFolderItemsAPI(folderId, [docId]);
      await refreshFolders();
    } catch (err) {
      setImportNotification({ type: 'error', message: apiErrorMessage(err, 'Could not remove the paper from the folder.') });
    }
  };

  // Drop (or the compact action) puts papers in a workspace, which does change RAG scope.
  const assignToWorkspace = async (workspaceId, docIds) => {
    if (!workspaceId || docIds.length === 0) return;
    try {
      const res = await assignWorkspaceDocumentsAPI(workspaceId, docIds);
      if (res.success) {
        setImportNotification({
          type: 'success',
          message: `Assigned ${res.assigned_count} paper(s) to "${res.workspace_name}".`,
        });
        setSelectedIds(new Set());
        await refreshWorkspaces({ notify: true });
        await fetchLibrary();
      } else {
        setImportNotification({ type: 'error', message: 'Failed to assign papers to workspace.' });
      }
    } catch (err) {
      setImportNotification({ type: 'error', message: apiErrorMessage(err, 'Failed to assign papers to workspace.') });
    }
  };

  // Workspace Tree Expansion & Collection Management State
  const [expandedWorkspaceIds, setExpandedWorkspaceIds] = useState(new Set());
  const [isFilterCollectionsOpen, setIsFilterCollectionsOpen] = useState(false);
  const [collectionFilterQuery, setCollectionFilterQuery] = useState('');
  const [isCreateCollectionOpen, setIsCreateCollectionOpen] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [isCreatingCollection, setIsCreatingCollection] = useState(false);
  const newCollectionInputRef = useRef(null);

  const toggleWorkspaceExpansion = (wsId, e) => {
    e.stopPropagation();
    setExpandedWorkspaceIds((prev) => {
      const next = new Set(prev);
      if (next.has(wsId)) {
        next.delete(wsId);
      } else {
        next.add(wsId);
      }
      return next;
    });
  };

  const handleCreateCollection = async (e) => {
    if (e) e.preventDefault();
    if (!newCollectionName.trim()) {
      setIsCreateCollectionOpen(false);
      return;
    }
    setIsCreatingCollection(true);
    try {
      const created = await createWorkspaceJSONAPI(newCollectionName.trim(), []);
      setImportNotification({
        type: 'success',
        message: `Created workspace "${created.name}".`,
      });
      setNewCollectionName('');
      setIsCreateCollectionOpen(false);
      await refreshWorkspaces({ notify: true });
      resetView();
      setActiveWorkspaceFilter(created.id);
    } catch (err) {
      setImportNotification({
        type: 'error',
        message: err.response?.data?.detail || 'Failed to create workspace.',
      });
    } finally {
      setIsCreatingCollection(false);
    }
  };

  const displayedWorkspaces = useMemo(() => {
    if (!collectionFilterQuery.trim()) return localWorkspaces;
    const q = collectionFilterQuery.toLowerCase();
    return localWorkspaces.filter((ws) => ws.name.toLowerCase().includes(q));
  }, [localWorkspaces, collectionFilterQuery]);

  const getWorkspacePapers = (ws) => {
    return items.filter((item) => {
      if (ws.doc_names && ws.doc_names.includes(item.doc_name)) return true;
      if (item.workspaces && item.workspaces.some((w) => w.id === ws.id)) return true;
      return false;
    });
  };

  // Workspace Batch Assignment Menu State (FR-17.7)
  const [isAssignWsMenuOpen, setIsAssignWsMenuOpen] = useState(false);
  const assignWsMenuRef = useRef(null);
  const [newWsInlineName, setNewWsInlineName] = useState('');
  const [isCreatingInlineWs, setIsCreatingInlineWs] = useState(false);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (assignWsMenuRef.current && !assignWsMenuRef.current.contains(e.target)) {
        setIsAssignWsMenuOpen(false);
      }
    };
    if (isAssignWsMenuOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isAssignWsMenuOpen]);

  const handleAssignSelectedToWorkspace = async (workspaceId) => {
    setIsAssignWsMenuOpen(false);
    await assignToWorkspace(workspaceId, Array.from(selectedIds));
  };

  const handleRemoveSelectedFromWorkspace = async () => {
    if (selectedIds.size === 0 || !activeWorkspaceFilter || activeWorkspaceFilter.startsWith('__')) return;
    try {
      const docIds = Array.from(selectedIds);
      const currentWs = localWorkspaces.find((w) => w.id === activeWorkspaceFilter);
      const res = await removeWorkspaceDocumentsAPI(activeWorkspaceFilter, docIds);
      if (res.success) {
        setImportNotification({
          type: 'success',
          message: `Removed ${res.removed_count} paper(s) from "${currentWs?.name || 'collection'}".`,
        });
        setSelectedIds(new Set());
        await refreshWorkspaces({ notify: true });
        await fetchLibrary();
      }
    } catch (err) {
      setImportNotification({
        type: 'error',
        message: err.response?.data?.detail || 'Failed to remove papers from workspace.',
      });
    }
  };

  const handleCreateWorkspaceAndAssign = async (e) => {
    e?.preventDefault();
    if (!newWsInlineName.trim() || selectedIds.size === 0) return;
    setIsCreatingInlineWs(true);
    try {
      const docIds = Array.from(selectedIds);
      const created = await createWorkspaceJSONAPI(newWsInlineName.trim(), docIds);
      setImportNotification({
        type: 'success',
        message: `Created collection "${created.name}" with ${docIds.length} paper(s).`,
      });
      setNewWsInlineName('');
      setIsAssignWsMenuOpen(false);
      setSelectedIds(new Set());
      await refreshWorkspaces({ notify: true });
      await fetchLibrary();
    } catch (err) {
      setImportNotification({
        type: 'error',
        message: err.response?.data?.detail || 'Failed to create workspace collection.',
      });
    } finally {
      setIsCreatingInlineWs(false);
    }
  };

  // New Item Menu & Manual Form State (FR-17.5)
  const pdfUploadInputRef = useRef(null);
  const newItemMenuRef = useRef(null);
  const [isNewItemMenuOpen, setIsNewItemMenuOpen] = useState(false);
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [isCreatingManualItem, setIsCreatingManualItem] = useState(false);
  const [manualError, setManualError] = useState(null);
  const [manualForm, setManualForm] = useState({
    item_type: 'book',
    title: '',
    authors: '',
    year: '',
    venue: '',
    doi: '',
    url: '',
    notes: '',
  });

  // Close New Item dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (newItemMenuRef.current && !newItemMenuRef.current.contains(e.target)) {
        setIsNewItemMenuOpen(false);
      }
    };
    if (isNewItemMenuOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isNewItemMenuOpen]);

  const handleOpenManualModal = (type = 'book') => {
    setManualForm({
      item_type: type,
      title: '',
      authors: '',
      year: new Date().getFullYear().toString(),
      venue: '',
      doi: '',
      url: '',
      notes: '',
    });
    setManualError(null);
    setIsNewItemMenuOpen(false);
    setIsManualModalOpen(true);
  };

  const handleCreateManualSubmit = async (e) => {
    e.preventDefault();
    if (!manualForm.title.trim()) return;
    setIsCreatingManualItem(true);
    setManualError(null);
    try {
      const targetWorkspace = scopedWorkspaceId;
      const createdItem = await createManualLibraryItemAPI({
        ...manualForm,
        workspace_id: targetWorkspace,
      });
      setIsManualModalOpen(false);
      await fetchLibrary();
      setSelectedDoc(createdItem);
      setImportNotification({
        type: 'success',
        message: `Created new ${manualForm.item_type.replace('_', ' ')}: "${createdItem.title || 'Untitled'}"`,
      });
    } catch (err) {
      setManualError(err.response?.data?.detail || 'Failed to create manual library item.');
    } finally {
      setIsCreatingManualItem(false);
    }
  };

  // BibTeX / RIS Bulk Import State (FR-17.1)
  const bibFileInputRef = useRef(null);
  const [isImportingBib, setIsImportingBib] = useState(false);
  const [importNotification, setImportNotification] = useState(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Auto-dismiss notification after 4.5 seconds
  useEffect(() => {
    if (!importNotification) return;
    const timer = setTimeout(() => {
      setImportNotification(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [importNotification]);

  const handleBibImportFile = async (file) => {
    if (!file) return;
    setIsImportingBib(true);
    setImportNotification(null);
    try {
      const targetWorkspace = scopedWorkspaceId;
      const res = await importLibraryFileAPI(file, targetWorkspace);
      setImportNotification({
        type: 'success',
        message: `Imported ${res.imported_count} reference${res.imported_count === 1 ? '' : 's'}${
          res.skipped_count > 0 ? ` (${res.skipped_count} skipped duplicates)` : ''
        }`,
      });
      await fetchLibrary();
    } catch (err) {
      console.error('Failed to import bibliographic file:', err);
      setImportNotification({
        type: 'error',
        message: err.response?.data?.detail || 'Failed to parse or import bibliographic file.',
      });
    } finally {
      setIsImportingBib(false);
    }
  };

  const handleBibFileInputChange = async (e) => {
    const file = e.target.files?.[0];
    if (file) {
      await handleBibImportFile(file);
    }
    e.target.value = '';
  };

  // Drag and Drop support for bulk import & files
  const handleDragOver = (e) => {
    if (!hasDragType(e, 'Files')) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(true);
  };

  const handleDragLeave = (e) => {
    if (!hasDragType(e, 'Files')) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
  };

  const handleDrop = async (e) => {
    if (!hasDragType(e, 'Files')) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);

    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;

    for (const file of files) {
      const lowerName = file.name.toLowerCase();
      if (
        lowerName.endsWith('.bib') ||
        lowerName.endsWith('.bibtex') ||
        lowerName.endsWith('.ris') ||
        lowerName.endsWith('.txt')
      ) {
        await handleBibImportFile(file);
      } else if (lowerName.endsWith('.pdf')) {
        setIsUploading(true);
        try {
          await uploadFile(file);
          await fetchLibrary();
        } catch (err) {
          console.error('Failed to upload dropped PDF:', err);
        } finally {
          setIsUploading(false);
        }
      }
    }
  };

  // Escape key returns to chat or closes inspector/modals. Not in the chat panel: Escape there
  // belongs to the chat, and the inspector overlay / row menu close themselves.
  useEffect(() => {
    if (compact) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (rowMenu) {
          setRowMenu(null);
        } else if (isNewItemMenuOpen) {
          setIsNewItemMenuOpen(false);
        } else if (isManualModalOpen) {
          setIsManualModalOpen(false);
        } else if (isAddIdentifierOpen) {
          setIsAddIdentifierOpen(false);
        } else if (selectedDoc) {
          setSelectedDoc(null);
        } else if (onClose) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [compact, rowMenu, selectedDoc, isAddIdentifierOpen, isManualModalOpen, isNewItemMenuOpen, onClose]);

  // Fetch Duplicates (FR-17.6)
  const fetchDuplicates = async () => {
    setIsLoadingDuplicates(true);
    try {
      const res = await getLibraryDuplicatesAPI();
      setDuplicateData(res || { groups: [], total_groups: 0, total_duplicate_items: 0 });
      if (res?.groups && res.groups.length > 0) {
        setSelectedDuplicateGroup((prev) => {
          if (!prev) return res.groups[0];
          const stillExists = res.groups.find((g) => g.group_id === prev.group_id);
          return stillExists || res.groups[0];
        });
      } else {
        setSelectedDuplicateGroup(null);
      }
    } catch (err) {
      console.error('Failed to load duplicates:', err);
    } finally {
      setIsLoadingDuplicates(false);
    }
  };

  // Handle successful merge completion
  const handleMergeComplete = async (mergedItem, deletedIds) => {
    setImportNotification({
      type: 'success',
      message: `Successfully merged duplicate records into master item "${mergedItem?.title || mergedItem?.doc_name || ''}".`,
    });
    await fetchDuplicates();
    await fetchLibrary();
    await refreshFolders();
  };

  // Fetch Library Items
  const fetchLibrary = async () => {
    setLoading(true);
    try {
      const data = await getLibraryAPI({
        tag: activeTag,
        workspace_id: scopedWorkspaceId,
        search: searchQuery,
      });
      setItems(data.items || []);
      setAvailableTags(data.available_tags || []);

      // If currently selected doc was updated, refresh its reference
      if (selectedDoc) {
        const found = (data.items || []).find((d) => d.id === selectedDoc.id);
        if (found) setSelectedDoc(found);
      }
    } catch (err) {
      console.error('Failed to load library:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeWorkspaceFilter === '__duplicates__') {
      fetchDuplicates();
    } else {
      fetchLibrary();
      fetchDuplicates();
    }
  }, [activeTag, activeWorkspaceFilter]);

  // Handle Search on Enter or debounce
  const handleSearchSubmit = (e) => {
    e.preventDefault();
    fetchLibrary();
  };

  // Upload handler
  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    try {
      await uploadFile(file);
      await fetchLibrary();
    } catch (err) {
      console.error('Failed to upload file to library:', err);
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  // Sorting
  const sortedItems = useMemo(() => {
    const visible = activeFolderId ? folderItems(items, folders, activeFolderId) : smartFilter(smartView, items, folders);
    return [...visible].sort((a, b) => {
      let valA = a[sortField] || '';
      let valB = b[sortField] || '';
      if (typeof valA === 'string') valA = valA.toLowerCase();
      if (typeof valB === 'string') valB = valB.toLowerCase();
      if (valA < valB) return sortAsc ? -1 : 1;
      if (valA > valB) return sortAsc ? 1 : -1;
      return 0;
    });
  }, [items, folders, activeFolderId, smartView, sortField, sortAsc]);

  const toggleSort = (field) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  // Expand / collapse sub-item (PDF attachment)
  const toggleRowExpansion = (docId, e) => {
    e?.stopPropagation();
    setExpandedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  // Multi-select helpers with Click-and-Hold (long press) support
  const handleToggleSelectAll = () => {
    if (selectedIds.size === sortedItems.length) {
      setSelectedIds(new Set());
      setIsSelectionMode(false);
    } else {
      setSelectedIds(new Set(sortedItems.map((i) => i.id)));
      setIsSelectionMode(true);
    }
  };

  const handleToggleSelectItem = (id, e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) {
        setIsSelectionMode(false);
      }
      return next;
    });
  };

  const handleRowPointerDown = (item, e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    isLongPressTriggeredRef.current = false;
    longPressTimerRef.current = setTimeout(() => {
      isLongPressTriggeredRef.current = true;
      setIsSelectionMode(true);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.add(item.id);
        return next;
      });
      if (!compact) setSelectedDoc(item);
    }, 450);
  };

  const handleRowPointerUpOrLeave = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleRowClick = (item, e) => {
    if (isLongPressTriggeredRef.current) {
      isLongPressTriggeredRef.current = false;
      return;
    }
    if (showCheckboxes || e.ctrlKey || e.metaKey) {
      handleToggleSelectItem(item.id, e);
    } else {
      setSelectedDoc(item);
    }
  };

  // Rows drag as the whole checkbox selection when the dragged row is part of it.
  const idsForRow = (item) =>
    selectedIds.has(item.id) && selectedIds.size > 1 ? Array.from(selectedIds) : [item.id];

  const handleRowDragStart = (item, e) => {
    handleRowPointerUpOrLeave();
    e.dataTransfer.setData(ITEMS_MIME, JSON.stringify(idsForRow(item)));
    e.dataTransfer.setData('text/plain', item.title || item.doc_name || '');
    e.dataTransfer.effectAllowed = 'copy';
  };

  const openRowMenu = (item, e) => {
    e.stopPropagation();
    rowMenuTriggerRef.current = e.currentTarget;
    const rect = e.currentTarget.getBoundingClientRect();
    setRowMenu({
      anchorId: item.id,
      ids: idsForRow(item),
      x: Math.max(8, rect.right - 224),
      y: Math.min(rect.bottom + 4, window.innerHeight - 260),
      view: 'menu',
    });
  };

  // Chat-panel inspector overlay: move focus in on open, give it back to the opener on close.
  const overlayOpen = compact && !!selectedDoc;
  useEffect(() => {
    if (!overlayOpen) return undefined;
    const opener = document.activeElement;
    overlayRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus?.();
    };
  }, [overlayOpen]);

  const rowMenuView = rowMenu?.view;
  useEffect(() => {
    // rowMenuView flips on open and when the menu switches to the folder list: focus its first action.
    if (rowMenuView) rowMenuRef.current?.querySelector('button:not(:disabled)')?.focus();
  }, [rowMenuView]);

  const closeRowMenu = (restoreFocus = true) => {
    setRowMenu(null);
    const trigger = rowMenuTriggerRef.current;
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  };

  const handleRowMenuKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeRowMenu();
    } else if (e.key === 'Tab') {
      closeRowMenu(); // focus returns to the trigger, then Tab moves on from there
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const buttons = Array.from(rowMenuRef.current?.querySelectorAll('button:not(:disabled)') || []);
      const at = buttons.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? at + 1 : at - 1;
      buttons[(next + buttons.length) % buttons.length]?.focus();
    }
  };

  // Batch BibTeX Export
  const handleExportSelectedBibtex = () => {
    if (selectedIds.size > 0) {
      const docIdsStr = Array.from(selectedIds).join(',');
      exportLibraryBibtexAPI({ doc_ids: docIdsStr });
    } else {
      exportLibraryBibtexAPI({ workspace_id: activeWorkspaceFilter });
    }
  };

  // Batch Literature Review trigger
  const handleSynthesizeReview = () => {
    const chosenDocs = sortedItems
      .filter((i) => selectedIds.has(i.id))
      .map((i) => i.doc_name);
    if (onOpenLitReviewWithDocs && chosenDocs.length > 0) {
      onOpenLitReviewWithDocs(chosenDocs);
    }
  };

  // Delete single item
  const handleDeleteItem = async (docId, e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    if (!window.confirm('Are you sure you want to remove this document from your library?')) return;
    try {
      await deleteLibraryItemAPI(docId);
      if (selectedDoc && selectedDoc.id === docId) setSelectedDoc(null);
      await fetchLibrary();
      await refreshFolders();
    } catch (err) {
      console.error('Failed to delete item:', err);
    }
  };

  // Quick auto-enrich item via CrossRef or arXiv
  const handleQuickEnrich = async (docId, e) => {
    e.stopPropagation();
    setEnrichingDocIds((prev) => new Set(prev).add(docId));
    try {
      const enriched = await autoEnrichDocumentAPI(docId);
      if (enriched) {
        setItems((prev) => prev.map((item) => (item.id === docId ? enriched : item)));
        if (selectedDoc && selectedDoc.id === docId) setSelectedDoc(enriched);
      }
    } catch (err) {
      console.error('Failed to auto-enrich document:', err);
    } finally {
      setEnrichingDocIds((prev) => {
        const next = new Set(prev);
        next.delete(docId);
        return next;
      });
    }
  };

  // Manual Open-Access PDF Download Trigger (FR-17.4)
  const handleDownloadPdf = async (docId, e) => {
    e?.stopPropagation();
    setDownloadingPdfDocIds((prev) => new Set(prev).add(docId));
    try {
      const res = await downloadItemPdfAPI(docId);
      if (res.success && res.item) {
        setItems((prev) => prev.map((item) => (item.id === docId ? res.item : item)));
        if (selectedDoc && selectedDoc.id === docId) setSelectedDoc(res.item);
        setImportNotification({
          type: 'success',
          message: res.message || 'Full-text PDF downloaded and attached successfully.',
        });
      } else {
        setImportNotification({
          type: 'error',
          message: res.message || 'Could not find an open-access PDF for this reference.',
        });
      }
    } catch (err) {
      console.error('Failed to download OA PDF:', err);
      setImportNotification({
        type: 'error',
        message: err.response?.data?.detail || 'Failed to download open-access PDF.',
      });
    } finally {
      setDownloadingPdfDocIds((prev) => {
        const next = new Set(prev);
        next.delete(docId);
        return next;
      });
    }
  };

  // Add paper reference directly by DOI or arXiv ID (FR-17.3 & FR-17.4)
  const handleAddIdentifierSubmit = async (e) => {
    e.preventDefault();
    if (!identifierInput.trim()) return;
    setIsAddingIdentifier(true);
    setAddError(null);
    try {
      const newDoc = await addLibraryReferenceAPI(identifierInput.trim(), autoDownloadPdfCheckbox);
      setIsAddIdentifierOpen(false);
      setIdentifierInput('');
      await fetchLibrary();
      setSelectedDoc(newDoc);
      setImportNotification({
        type: 'success',
        message: newDoc.has_pdf
          ? `Added reference & downloaded OA full-text PDF: "${newDoc.title || newDoc.doc_name}"`
          : `Added reference metadata: "${newDoc.title || newDoc.doc_name}"`,
      });
    } catch (err) {
      setAddError(err.response?.data?.detail || 'Could not resolve identifier. Please verify the DOI or arXiv ID.');
    } finally {
      setIsAddingIdentifier(false);
    }
  };

  // Filter tags based on tag filter query
  const filteredTags = useMemo(() => {
    if (!tagFilterQuery.trim()) return availableTags;
    return availableTags.filter((t) => t.toLowerCase().includes(tagFilterQuery.toLowerCase().trim()));
  }, [availableTags, tagFilterQuery]);

  const compactViewValue = smartView
    ? `smart:${smartView}`
    : activeFolderId
    ? `folder:${activeFolderId}`
    : scopedWorkspaceId
    ? `ws:${scopedWorkspaceId}`
    : 'all';

  const handleCompactViewChange = (value) => {
    resetView();
    setSelectedDoc(null);
    const [kind, id] = value.split(/:(.*)/s);
    if (kind === 'smart') setSmartView(id);
    else if (kind === 'folder') setActiveFolderId(id);
    else if (kind === 'ws') setActiveWorkspaceFilter(id);
  };

  const foldersEmptyText = compact
    ? 'No folders yet. Create them from the full library.'
    : 'No folders yet. Create one with + in the Folders list.';

  const inspector = selectedDoc ? (
    <LibraryInspector
      document={selectedDoc}
      workspaces={localWorkspaces}
      folders={folders}
      foldersEmptyText={foldersEmptyText}
      onWorkspaceMembershipChanged={() => refreshWorkspaces({ notify: true })}
      onAddToFolder={handleAddItemsToFolder}
      onRemoveFromFolder={handleRemoveItemFromFolder}
      onClose={() => setSelectedDoc(null)}
      onUpdateDocument={(updated) => {
        setSelectedDoc(updated);
        fetchLibrary();
        refreshWorkspaces();
      }}
      onOpenPdf={(docName) =>
        compact
          ? onOpenPdfViewer?.(docName || selectedDoc.doc_name, 1)
          : handleOpenPaperTab(docName || selectedDoc.doc_name, selectedDoc.title || docName)
      }
      onChatWithPaper={onStartChatWithPaper}
      onDeleteItem={handleDeleteItem}
    />
  ) : null;

  const rowMenuAllFolderIds = rowMenu
    ? folders.filter((f) => rowMenu.ids.every((id) => (f.item_ids || []).includes(id))).map((f) => f.id)
    : [];
  const rowMenuInChatWorkspace =
    !!rowMenu &&
    !!activeWorkspaceId &&
    rowMenu.ids.every((id) => items.find((i) => i.id === id)?.workspaces?.some((w) => w.id === activeWorkspaceId));

  const isAllView = !activeTag && !activeWorkspaceFilter && !activeFolderId && !smartView;

  // Determine item icon based on type
  const getItemIcon = (item, isInspecting) => {
    if (item.arxiv_id || item.item_type === 'preprint') {
      return (
        <FileCode
          className={`h-3.5 w-3.5 shrink-0 ${
            isInspecting ? 'text-zinc-100' : 'text-zinc-400 group-hover:text-zinc-200'
          }`}
          title="Preprint (arXiv)"
        />
      );
    }
    if (item.item_type === 'book_chapter' || item.item_type === 'book') {
      return (
        <Book
          className={`h-3.5 w-3.5 shrink-0 ${
            isInspecting ? 'text-zinc-100' : 'text-zinc-400 group-hover:text-zinc-200'
          }`}
          title="Book / Chapter"
        />
      );
    }
    // Default: Journal Article
    return (
      <FileText
        className={`h-3.5 w-3.5 shrink-0 ${
          isInspecting ? 'text-zinc-100' : 'text-zinc-400 group-hover:text-zinc-200'
        }`}
        title="Journal Article"
      />
    );
  };

  return (
    <div className="h-full flex flex-col w-full bg-zinc-950 text-zinc-100 overflow-hidden select-text relative z-10 font-sans">
      {/* ========================================================================= */}
      {/* ROW 1: ZOTERO 7 APPLICATION TAB BAR (Height: 36px) */}
      {/* ========================================================================= */}
      {!compact && (
      <div className="h-9 bg-zinc-950 border-b border-zinc-800 flex items-center justify-between px-2 shrink-0 select-none text-xs">
        {/* Left: Quick Nav (Home & Chats) */}
        <div className="flex items-center gap-1.5 shrink-0 pr-2 border-r border-zinc-800">
          <button
            type="button"
            onClick={() => onNavigate?.('home')}
            className="flex items-center gap-1.5 px-2 py-1 text-zinc-300 hover:text-zinc-100 hover:bg-zinc-900 rounded transition-colors cursor-pointer"
            title="ScholarsMate Home"
          >
            <AppLogo className="h-4.5 w-4.5 text-zinc-100" />
            <BrandName className="hidden sm:inline-flex text-[13px] tracking-tight" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate ? onNavigate('chat') : onClose?.()}
            className="flex items-center gap-1 px-2 py-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 rounded transition-colors cursor-pointer group"
            title="Return to Your Chats"
          >
            <MessageSquare className="h-3 w-3 text-zinc-500 group-hover:text-zinc-200 transition-colors" />
            <span className="font-medium text-[11px]">Your Chats</span>
          </button>
        </div>

        {/* Center: Scrollable Open Tabs Strip (Zotero 7 Style) */}
        <div className="flex-1 flex items-center gap-1 overflow-x-auto no-scrollbar px-2 h-full">
          {/* Main Library Tab (Permanent) */}
          <button
            type="button"
            onClick={() => setActiveTabId('library')}
            className={`h-[30px] flex items-center gap-1.5 px-3 rounded-t-md text-[11px] font-medium transition-colors cursor-pointer shrink-0 border border-b-0 ${
              activeTabId === 'library'
                ? 'bg-zinc-850 text-zinc-100 border-zinc-750 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/40 border-transparent'
            }`}
          >
            <BookMarked className="h-3.5 w-3.5 text-zinc-300" />
            <span>My Library</span>
          </button>

          {/* Open Paper Reading Tabs */}
          {openTabs.filter(t => t.id !== 'library').map((tab) => {
            const isActive = activeTabId === tab.id;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTabId(tab.id)}
                className={`h-[30px] flex items-center gap-1.5 px-2.5 rounded-t-md text-[11px] transition-colors cursor-pointer shrink-0 border border-b-0 group ${
                  isActive
                    ? 'bg-zinc-850 text-zinc-100 font-medium border-zinc-750 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/40 border-transparent'
                }`}
                title={tab.title}
              >
                <FileText className="h-3 w-3 text-zinc-400 shrink-0" />
                <span className="max-w-[130px] sm:max-w-[180px] truncate">{tab.title}</span>
                <button
                  type="button"
                  onClick={(e) => handleCloseTab(e, tab.id)}
                  className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer ml-1"
                  title="Close Tab"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
      )}

      {/* ========================================================================= */}
      {/* MAIN CONTENT: 3-PANE WORKBENCH OR OPEN PDF READER TAB */}
      {/* ========================================================================= */}
      {activeTabId === 'library' ? (
        <div className="flex-1 flex w-full overflow-hidden">
        {/* ========================================================================= */}
        {/* PANE 1: ZOTERO TREE SIDEBAR (Collections & Tag Selector) */}
        {/* ========================================================================= */}
        {!compact && (
        <div className="w-60 h-full bg-zinc-900/80 border-r border-zinc-800 flex flex-col shrink-0 select-none">
          {/* Left Panel Header: Title + Action Icons (Filter workspaces, Add File) */}
          <div className="h-9 px-2.5 border-b border-zinc-800 flex items-center justify-between gap-1 shrink-0 bg-zinc-950/60">
            <div className="flex items-center gap-1.5 min-w-0">
              <FolderOpen className="h-3.5 w-3.5 text-[var(--theme-accent-primary,#e06c67)] shrink-0" />
              <span className="font-semibold text-xs text-zinc-200 tracking-tight truncate">Library</span>
            </div>
            <div className="flex items-center gap-0.5">
              {/* Search workspaces toggle */}
              <button
                type="button"
                onClick={() => {
                  setIsFilterCollectionsOpen(!isFilterCollectionsOpen);
                  if (isFilterCollectionsOpen) setCollectionFilterQuery('');
                }}
                className={`p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer ${
                  isFilterCollectionsOpen ? 'bg-zinc-800 text-[var(--theme-accent-primary,#e06c67)]' : ''
                }`}
                title="Filter workspaces"
                aria-label="Filter workspaces"
              >
                <Search className="h-3.5 w-3.5" />
              </button>

              {/* Add File / PDF icon */}
              <button
                type="button"
                onClick={() => pdfUploadInputRef.current?.click()}
                disabled={isUploading}
                className="p-1 rounded text-zinc-400 hover:text-emerald-400 hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
                title="Add / Upload PDF Document"
              >
                <FilePlus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Quick Workspace Search Input */}
          {isFilterCollectionsOpen && (
            <div className="px-2 py-1.5 border-b border-zinc-800 bg-zinc-950/90 shrink-0">
              <div className="relative">
                <Search className="h-3 w-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoFocus
                  value={collectionFilterQuery}
                  onChange={(e) => setCollectionFilterQuery(e.target.value)}
                  placeholder="Filter workspaces..."
                  className="w-full bg-zinc-900 border border-zinc-800 rounded pl-6 pr-5 py-0.5 text-[10.5px] text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700"
                />
                {collectionFilterQuery && (
                  <button
                    type="button"
                    onClick={() => setCollectionFilterQuery('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 text-xs cursor-pointer"
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Tree Navigation & Items List */}
          <div className="flex-1 overflow-y-auto py-1.5 space-y-0.5">
            {/* Root: My Library */}
            <div className="px-1.5 mb-0.5">
              <button
                type="button"
                onClick={resetView}
                className={`w-full flex items-center gap-1.5 px-2 py-1 rounded text-xs transition-colors cursor-pointer ${
                  isAllView
                    ? 'bg-zinc-800 text-zinc-100 font-medium'
                    : 'text-zinc-300 hover:bg-zinc-800/80 hover:text-zinc-100'
                }`}
              >
                <Folder className={`h-3.5 w-3.5 shrink-0 ${isAllView ? 'text-zinc-100' : 'text-zinc-400'}`} />
                <span className="truncate flex-1 text-left">My Library</span>
              </button>
            </div>

            {/* Smart collections: computed views, not stored */}
            <div className="px-1.5 space-y-0.5" role="group" aria-label="Smart collections">
              <div className="px-2 pt-1.5 pb-0.5 text-[10px] uppercase font-semibold tracking-wider text-zinc-500">
                Smart collections
              </div>
              {SMART_COLLECTIONS.map(({ id, label, icon: Icon, hint }) => {
                const isActive = smartView === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      resetView();
                      setSmartView(id);
                      setSelectedDoc(null);
                    }}
                    aria-pressed={isActive}
                    className={`w-full flex items-center gap-1.5 px-2 py-1 rounded text-[11.5px] transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-zinc-800 text-zinc-100 font-medium'
                        : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200'
                    }`}
                    title={hint}
                  >
                    <Icon className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-zinc-100' : 'text-zinc-500'}`} />
                    <span className="truncate flex-1 text-left">{label}</span>
                  </button>
                );
              })}

              {/* Duplicate Items (FR-17.6) */}
              <button
                type="button"
                onClick={() => {
                  resetView();
                  setActiveWorkspaceFilter('__duplicates__');
                  setSelectedDoc(null);
                  if (duplicateData.groups && duplicateData.groups.length > 0) {
                    setSelectedDuplicateGroup(duplicateData.groups[0]);
                  }
                }}
                aria-pressed={activeWorkspaceFilter === '__duplicates__'}
                className={`w-full flex items-center gap-1.5 px-2 py-1 rounded text-[11.5px] transition-colors cursor-pointer ${
                  activeWorkspaceFilter === '__duplicates__'
                    ? 'bg-zinc-800 text-zinc-100 font-medium'
                    : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200'
                }`}
                title="Scan and merge duplicate bibliographic entries"
              >
                <Copy className={`h-3.5 w-3.5 shrink-0 ${activeWorkspaceFilter === '__duplicates__' ? 'text-zinc-100' : 'text-zinc-500'}`} />
                <span className="truncate flex-1 text-left">Duplicates</span>
                {duplicateData.total_groups > 0 && (
                  <span className="text-[10px] font-mono text-zinc-500 shrink-0">{duplicateData.total_groups}</span>
                )}
              </button>
            </div>

            {/* Folders: nested, organisation only */}
            <div className="px-1.5">
              <FolderTree
                folders={folders}
                activeFolderId={activeFolderId}
                onSelect={(id) => {
                  resetView();
                  setActiveFolderId(id);
                  setSelectedDoc(null);
                }}
                onChanged={refreshFolders}
                onNotify={setImportNotification}
                onDropItems={handleAddItemsToFolder}
              />
            </div>

            {/* Workspaces: these scope RAG in chat */}
            <div className="px-1.5 space-y-0.5">
              <div className="flex items-center justify-between px-2 pt-1.5 pb-0.5">
                <span className="text-[10px] uppercase font-semibold tracking-wider text-zinc-500">Workspaces</span>
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateCollectionOpen(true);
                    setTimeout(() => newCollectionInputRef.current?.focus(), 50);
                  }}
                  className="p-0.5 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-700/70 cursor-pointer transition-colors"
                  title="New workspace"
                  aria-label="New workspace"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Inline New Workspace Creator */}
              {isCreateCollectionOpen && (
                <form onSubmit={handleCreateCollection} className="py-1 flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5 text-[var(--theme-accent-primary,#e06c67)] shrink-0" />
                  <input
                    ref={newCollectionInputRef}
                    type="text"
                    value={newCollectionName}
                    onChange={(e) => setNewCollectionName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setIsCreateCollectionOpen(false);
                        setNewCollectionName('');
                      }
                    }}
                    placeholder="New workspace name..."
                    aria-label="New workspace name"
                    disabled={isCreatingCollection}
                    className="flex-1 min-w-0 bg-zinc-900 border border-zinc-750 rounded px-1.5 py-0.5 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700"
                  />
                  <button
                    type="submit"
                    disabled={!newCollectionName.trim() || isCreatingCollection}
                    className="p-1 rounded bg-[var(--theme-accent-primary,#e06c67)] hover:opacity-90 text-white disabled:opacity-40 cursor-pointer"
                    title="Create Workspace (Enter)"
                  >
                    <Check className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreateCollectionOpen(false);
                      setNewCollectionName('');
                    }}
                    className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                    title="Cancel (Esc)"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </form>
              )}

              {displayedWorkspaces.map((ws) => {
                const isSelected = activeWorkspaceFilter === ws.id;
                const isWsExpanded = expandedWorkspaceIds.has(ws.id);
                const wsPapers = getWorkspacePapers(ws);

                return (
                  <div key={ws.id} className="select-none">
                    {/* Workspace Row: Arrow Chevron + Icon + Name. Also a drop target for papers. */}
                    <div
                      onClick={() => {
                        resetView();
                        if (!isSelected) setActiveWorkspaceFilter(ws.id);
                      }}
                      onDragOver={(e) => {
                        if (!hasDragType(e, ITEMS_MIME)) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'copy';
                        setDropWsId(ws.id);
                      }}
                      onDragLeave={(e) => {
                        if (e.currentTarget.contains(e.relatedTarget)) return;
                        setDropWsId((prev) => (prev === ws.id ? null : prev));
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDropWsId(null);
                        assignToWorkspace(ws.id, parseDraggedIds(e));
                      }}
                      className={`w-full flex items-center gap-1 px-1.5 py-1 rounded text-[11.5px] transition-colors cursor-pointer group ${
                        dropWsId === ws.id
                          ? 'bg-amber-500/15 text-amber-100 ring-1 ring-amber-500/40'
                          : isSelected
                          ? 'bg-zinc-800 text-zinc-100 font-medium'
                          : 'text-zinc-300 hover:bg-zinc-800/70 hover:text-zinc-100'
                      }`}
                    >
                      {/* Arrow Chevron to expand and show each paper in this workspace */}
                      <button
                        type="button"
                        onClick={(e) => toggleWorkspaceExpansion(ws.id, e)}
                        className={`p-0.5 rounded hover:bg-zinc-800/60 cursor-pointer ${
                          isSelected ? 'text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                        title={isWsExpanded ? 'Collapse papers' : 'Expand papers'}
                      >
                        {isWsExpanded ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </button>

                      <Layers className={`h-3.5 w-3.5 shrink-0 ${isSelected ? 'text-zinc-100' : 'text-zinc-400'}`} />
                      <span className="truncate flex-1 text-left">{ws.name}</span>
                    </div>

                    {/* Expanded Papers Inside This Workspace */}
                    {isWsExpanded && (
                      <div className="pl-4 pr-1 space-y-0.5 border-l border-zinc-800/80 ml-3.5 my-0.5">
                        {wsPapers.length > 0 ? (
                          wsPapers.map((paper) => {
                            const isPaperSelected = selectedDoc?.id === paper.id;
                            return (
                              <button
                                key={paper.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedDoc(paper);
                                }}
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  if (paper.doc_name) {
                                    handleOpenPaperTab(paper.doc_name, paper.title || paper.doc_name);
                                  }
                                }}
                                className={`w-full flex items-center gap-1.5 px-2 py-1 rounded text-[11px] transition-colors cursor-pointer text-left truncate group ${
                                  isPaperSelected
                                    ? 'bg-zinc-800 text-zinc-100 font-medium'
                                    : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200'
                                }`}
                                title={`Click to inspect, double-click to read: ${paper.title || paper.doc_name}`}
                              >
                                <FileText className={`h-3 w-3 shrink-0 ${isPaperSelected ? 'text-zinc-100' : 'text-zinc-400'}`} />
                                <span className="truncate flex-1">{paper.title || paper.doc_name}</span>
                              </button>
                            );
                          })
                        ) : (
                          <div className="px-2 py-1 text-[10px] text-zinc-500 italic">No papers in workspace</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {displayedWorkspaces.length === 0 && (
                <p className="px-2 py-1 text-[10.5px] text-zinc-500 italic">No workspaces yet.</p>
              )}
            </div>
          </div>

          {/* Bottom Pane: Zotero Tag Selector */}
          <div className="h-44 border-t border-zinc-800 bg-zinc-950/40 flex flex-col p-2 select-none">
            {/* Filter Tags Input */}
            <div className="relative mb-1.5">
              <Filter className="h-3 w-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tagFilterQuery}
                onChange={(e) => setTagFilterQuery(e.target.value)}
                placeholder="Filter Tags..."
                className="w-full bg-zinc-900 border border-zinc-800 rounded pl-6 pr-2 py-0.5 text-[10.5px] text-zinc-300 placeholder-zinc-500 focus:outline-none focus:border-zinc-700"
              />
            </div>

            {/* Tag List */}
            <div className="flex-1 overflow-y-auto space-y-0.5 pr-1">
              {filteredTags.length > 0 ? (
                filteredTags.map((tag) => {
                  const isSelected = activeTag === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        resetView();
                        if (!isSelected) setActiveTag(tag);
                      }}
                      className={`w-full flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[11px] text-left transition-colors cursor-pointer truncate ${
                        isSelected
                          ? 'bg-zinc-800 text-zinc-100 font-medium'
                          : 'text-zinc-400 hover:bg-zinc-850 hover:text-zinc-200'
                      }`}
                    >
                      <Tag className={`h-2.5 w-2.5 shrink-0 ${isSelected ? 'text-white' : 'text-zinc-500'}`} />
                      <span className="truncate">{tag}</span>
                    </button>
                  );
                })
              ) : (
                <p className="text-[10px] text-zinc-600 italic px-1 py-2">No tags available</p>
              )}
            </div>
          </div>
        </div>
        )}

        {/* ========================================================================= */}
        {/* PANE 2: HIGH-DENSITY DATA TABLE (Zotero Desktop Table) */}
        {/* ========================================================================= */}
        <div
          className="flex-1 flex flex-col h-full overflow-hidden bg-zinc-950 relative"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {/* Middle Pane Header: Clean Minimalist Zotero 7 Toolbar (Confined strictly to middle pane) */}
          <header className="h-9 border-b border-zinc-800 bg-zinc-900/90 px-2.5 flex items-center justify-between gap-2 shrink-0 select-none text-xs">
            {/* Action Toolbar */}
            <div className="flex items-center gap-1">
              {/* New Item Dropdown Icon */}
              <div
                className="relative"
                ref={newItemMenuRef}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && isNewItemMenuOpen) {
                    e.stopPropagation();
                    setIsNewItemMenuOpen(false);
                  }
                }}
              >
                <button
                  type="button"
                  onClick={() => setIsNewItemMenuOpen(!isNewItemMenuOpen)}
                  className="flex items-center gap-0.5 p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded text-xs transition-colors cursor-pointer"
                  title="New Item (Book, Journal Article, Conference Paper, Upload PDF)"
                >
                  <FilePlus className="h-3.5 w-3.5" />
                  <ChevronDown className="h-2.5 w-2.5 text-zinc-500" />
                </button>

                {/* New Item Dropdown Menu */}
                {isNewItemMenuOpen && (
                  <div className="absolute left-0 top-full mt-1 w-52 bg-zinc-900 border border-zinc-800 rounded-md shadow-2xl py-1 z-50 text-[11.5px] select-none backdrop-blur-sm">
                    <div className="px-2.5 py-1 text-[10px] uppercase font-semibold text-zinc-500 tracking-wider">
                      New Blank Item
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenManualModal('book')}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <Book className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Book</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenManualModal('journal_article')}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Journal Article</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenManualModal('conference_paper')}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <Layers className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Conference Paper</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenManualModal('preprint')}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <FileCode className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Preprint / Working Paper</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenManualModal('book_chapter')}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <Book className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Book Section / Chapter</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenManualModal('thesis')}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Thesis / Dissertation</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenManualModal('report')}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Report</span>
                    </button>

                    <div className="my-1 border-t border-zinc-800" />

                    {/* Upload PDF */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsNewItemMenuOpen(false);
                        pdfUploadInputRef.current?.click();
                      }}
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors text-left cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5 text-zinc-400" />
                      <span>{isUploading ? 'Indexing PDF...' : 'Store Copy of File (PDF)...'}</span>
                    </button>
                  </div>
                )}
              </div>

              <input
                ref={pdfUploadInputRef}
                type="file"
                accept=".pdf"
                onChange={handleFileUpload}
                disabled={isUploading}
                className="hidden"
              />

              {!compact && (
              <>
              {/* Add by Identifier Icon (Magic Wand) */}
              <button
                type="button"
                onClick={() => {
                  setIsAddIdentifierOpen(true);
                  setAddError(null);
                }}
                className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded transition-colors cursor-pointer flex items-center justify-center"
                title="Add Item by Identifier (DOI, arXiv ID, ISBN, PMID)"
              >
                <Wand2 className="h-3.5 w-3.5" />
              </button>

              {/* Import BibTeX / RIS Icon */}
              <button
                type="button"
                onClick={() => bibFileInputRef.current?.click()}
                disabled={isImportingBib}
                className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center"
                title="Import References from BibTeX (.bib) or RIS (.ris)"
              >
                <FileUp className="h-3.5 w-3.5" />
              </button>
              <input
                ref={bibFileInputRef}
                type="file"
                accept=".bib,.bibtex,.ris,.txt"
                onChange={handleBibFileInputChange}
                disabled={isImportingBib}
                className="hidden"
              />

              {/* Export BibTeX Icon */}
              <button
                type="button"
                onClick={handleExportSelectedBibtex}
                className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded transition-colors cursor-pointer flex items-center justify-center"
                title="Export References to BibTeX (.bib)"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              </>
              )}

              {/* Refresh Icon */}
              <button
                type="button"
                onClick={fetchLibrary}
                className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded transition-colors cursor-pointer flex items-center justify-center"
                title="Refresh Library"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-zinc-200' : ''}`} />
              </button>

              {/* Select toggle (alternative to long-press) */}
              {!showCheckboxes && (
                <button
                  type="button"
                  onClick={() => setIsSelectionMode(true)}
                  className="flex items-center gap-1 p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded text-[11px] transition-colors cursor-pointer"
                  aria-label="Select papers"
                  title="Select several papers (or Ctrl/Cmd-click rows)"
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Select</span>
                </button>
              )}

              {/* Batch Selection Action Icons */}
              {showCheckboxes && (
                <div className="flex items-center gap-1 ml-1 pl-2 border-l border-zinc-800">
                  <span className="text-[11px] text-zinc-400 font-mono hidden sm:inline mr-1">
                    {selectedIds.size} selected
                  </span>

                  {/* Exit Selection Mode */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedIds(new Set());
                      setIsSelectionMode(false);
                    }}
                    className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer text-[10.5px] flex items-center gap-1 mr-1"
                    title="Exit selection mode"
                  >
                    <X className="h-3 w-3" />
                    <span className="hidden sm:inline">Done</span>
                  </button>

                  {!compact && (
                  <>
                  {/* Synthesize Review Icon */}
                  <button
                    type="button"
                    onClick={handleSynthesizeReview}
                    className="p-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors shadow-sm cursor-pointer flex items-center justify-center"
                    title={`Synthesize Literature Review on ${selectedIds.size} selected paper(s)`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                  </button>

                  {/* Add to Workspace Dropdown Icon */}
                  <div className="relative" ref={assignWsMenuRef}>
                    <button
                      type="button"
                      onClick={() => setIsAssignWsMenuOpen(!isAssignWsMenuOpen)}
                      className="p-1.5 bg-zinc-800 hover:bg-zinc-750 text-zinc-200 border border-zinc-750 rounded transition-colors cursor-pointer flex items-center justify-center"
                      title={`Add ${selectedIds.size} selected paper(s) to collection / workspace`}
                    >
                      <FolderPlus className="h-3.5 w-3.5 text-[var(--theme-accent-primary,#e06c67)]" />
                    </button>

                    {isAssignWsMenuOpen && (
                      <div className="absolute left-0 mt-1 w-56 bg-zinc-900 border border-zinc-750 rounded-lg shadow-2xl py-1 z-30 font-sans">
                        <div className="px-3 py-1.5 text-[10px] text-zinc-400 font-semibold uppercase tracking-wider border-b border-zinc-800">
                          Add {selectedIds.size} item(s) to workspace:
                        </div>

                        <div className="max-h-48 overflow-y-auto py-1 space-y-0.5">
                          {localWorkspaces.length > 0 ? (
                            localWorkspaces.map((ws) => (
                              <button
                                key={ws.id}
                                type="button"
                                onClick={() => handleAssignSelectedToWorkspace(ws.id)}
                                className="w-full flex items-center justify-between px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 transition-colors cursor-pointer text-left"
                              >
                                <div className="flex items-center gap-1.5 truncate flex-1 pr-2">
                                  <Folder className="h-3 w-3 shrink-0 text-[var(--theme-accent-primary,#e06c67)]" />
                                  <span className="truncate">{ws.name}</span>
                                </div>
                                <span className="text-[10px] font-mono text-zinc-500 group-hover:text-white shrink-0">
                                  {ws.doc_names?.length || 0}
                                </span>
                              </button>
                            ))
                          ) : (
                            <p className="px-3 py-2 text-[11px] text-zinc-500 italic">No workspaces created yet.</p>
                          )}
                        </div>

                        {/* Inline Create New Workspace Form */}
                        <div className="p-2 border-t border-zinc-800 bg-zinc-950/60">
                          <form onSubmit={handleCreateWorkspaceAndAssign} className="space-y-1.5">
                            <input
                              type="text"
                              value={newWsInlineName}
                              onChange={(e) => setNewWsInlineName(e.target.value)}
                              placeholder="New workspace name..."
                              className="w-full bg-zinc-900 border border-zinc-750 rounded px-2 py-1 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700"
                            />
                            <button
                              type="submit"
                              disabled={!newWsInlineName.trim() || isCreatingInlineWs}
                              className="w-full flex items-center justify-center gap-1 py-1 px-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white rounded text-[10.5px] font-medium transition-colors cursor-pointer"
                            >
                              <Plus className="h-3 w-3" />
                              <span>{isCreatingInlineWs ? 'Creating...' : 'Create & Add Selected'}</span>
                            </button>
                          </form>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Remove from current workspace (Icon Button) */}
                  {activeWorkspaceFilter && !activeWorkspaceFilter.startsWith('__') && (
                    <button
                      type="button"
                      onClick={handleRemoveSelectedFromWorkspace}
                      className="p-1.5 bg-zinc-800 hover:bg-red-950/40 text-zinc-300 hover:text-red-400 border border-zinc-700/60 hover:border-red-800/60 rounded transition-colors cursor-pointer flex items-center justify-center"
                      title="Remove selected papers from this workspace collection"
                    >
                      <FolderMinus className="h-3.5 w-3.5" />
                    </button>
                  )}
                  </>
                  )}
                </div>
              )}
            </div>

            {/* Right: Search Input (Zotero Style) */}
            <form onSubmit={handleSearchSubmit} className="relative w-40 sm:w-56 shrink-0">
              <Search className="h-3 w-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search library..."
                className="w-full bg-zinc-950 border border-zinc-800 rounded pl-7 pr-6 py-1 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 transition-colors shadow-inner"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 text-xs cursor-pointer"
                >
                  ×
                </button>
              )}
            </form>
          </header>

          {/* Chat panel toolbar: view picker, add-to-workspace, link to the full page */}
          {compact && (
            <div className="px-2.5 py-1.5 border-b border-zinc-800 bg-zinc-950/60 flex items-center gap-2 shrink-0 text-[11px] select-none">
              <select
                aria-label="Library view"
                value={compactViewValue}
                onChange={(e) => handleCompactViewChange(e.target.value)}
                className="min-w-0 max-w-[45%] bg-zinc-900 border border-zinc-800 rounded px-1.5 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-zinc-600 cursor-pointer"
              >
                <option value="all">My Library</option>
                {SMART_COLLECTIONS.map((c) => (
                  <option key={c.id} value={`smart:${c.id}`}>{c.label}</option>
                ))}
                {flatFolders.length > 0 && (
                  <optgroup label="Folders">
                    {flatFolders.map(({ node, depth }) => (
                      <option key={node.id} value={`folder:${node.id}`}>
                        {'\u00A0\u00A0'.repeat(depth) + node.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {localWorkspaces.length > 0 && (
                  <optgroup label="Workspaces">
                    {localWorkspaces.map((ws) => (
                      <option key={ws.id} value={`ws:${ws.id}`}>{ws.name}</option>
                    ))}
                  </optgroup>
                )}
              </select>

              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => assignToWorkspace(activeWorkspaceId, Array.from(selectedIds))}
                  disabled={!activeWorkspaceId}
                  title={activeWorkspaceId ? undefined : 'This chat has no workspace'}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 font-medium cursor-pointer disabled:opacity-40 disabled:cursor-default"
                >
                  <Layers className="h-3 w-3" />
                  <span>Add to this chat's workspace ({selectedIds.size})</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => onNavigate?.('library')}
                className="ml-auto flex items-center gap-1 px-1.5 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer shrink-0"
              >
                <ExternalLink className="h-3 w-3" />
                <span>Open full library</span>
              </button>
            </div>
          )}

          {/* Drag & Drop Visual Indicator Overlay */}
          {isDraggingOver && (
            <div className="absolute inset-0 z-30 bg-blue-950/85 border-2 border-dashed border-blue-500/80 flex flex-col items-center justify-center pointer-events-none backdrop-blur-[2px]">
              <FileUp className="h-10 w-10 text-blue-400 mb-2 animate-pulse" />
              <p className="text-sm font-semibold text-white">Drop .bib, .ris, or .pdf files to import</p>
              <p className="text-xs text-blue-200 mt-1">Bibliographic metadata will be automatically parsed and added</p>
            </div>
          )}

          {/* Import Notification Banner / Toast. Success is announced through an always-mounted live region
              (a status that mounts together with its text is often not announced); errors are role=alert. */}
          <p role="status" className="sr-only">
            {importNotification?.type === 'success' ? importNotification.message : ''}
          </p>
          {importNotification && (
            <div
              role={importNotification.type === 'error' ? 'alert' : undefined}
              className={`px-3 py-1.5 border-b text-xs flex items-center justify-between shrink-0 select-none z-20 ${
                importNotification.type === 'success'
                  ? 'bg-emerald-950/70 border-emerald-800/80 text-emerald-200'
                  : 'bg-rose-950/70 border-rose-800/80 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {importNotification.type === 'success' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                )}
                <span>{importNotification.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setImportNotification(null)}
                aria-label="Dismiss notification"
                className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] text-zinc-400 hover:text-zinc-200 rounded cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <div className="flex-1 overflow-auto">
            {activeWorkspaceFilter === '__duplicates__' ? (
              isLoadingDuplicates ? (
                <div className="flex flex-col items-center justify-center h-64 text-zinc-500 space-y-2">
                  <RefreshCw className="h-4 w-4 animate-spin text-blue-500" />
                  <p className="text-xs">Scanning library for duplicate items...</p>
                </div>
              ) : duplicateData.groups.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-72 text-zinc-500 space-y-2.5 p-6">
                  <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-full text-emerald-400">
                    <CheckCircle2 className="h-8 w-8 stroke-[1.7]" />
                  </div>
                  <p className="text-xs font-semibold text-zinc-200">No Duplicate Items Found</p>
                  <p className="text-[11.5px] text-zinc-500 max-w-md text-center leading-relaxed">
                    There are currently no duplicate references in your library. When items with identical DOIs, arXiv IDs, titles, or file hashes are imported, they will be clustered here for merging.
                  </p>
                </div>
              ) : (
                <div className="p-3 space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-zinc-800">
                    <div className="flex items-center gap-2">
                      <Copy className="h-4 w-4 text-blue-400" />
                      <span className="text-xs font-semibold text-zinc-200">
                        {duplicateData.total_groups} Duplicate Set{duplicateData.total_groups === 1 ? '' : 's'} ({duplicateData.total_duplicate_items} Items Total)
                      </span>
                    </div>
                    <span className="text-[11px] text-zinc-400 hidden sm:inline">
                      Click any set below to open the Zotero Duplicate Merger in the right pane.
                    </span>
                  </div>

                  <div className="space-y-3">
                    {duplicateData.groups.map((group, gIdx) => {
                      const isGroupSelected = selectedDuplicateGroup?.group_id === group.group_id;
                      return (
                        <div
                          key={group.group_id}
                          onClick={() => {
                            setSelectedDuplicateGroup(group);
                            setSelectedDoc(null);
                          }}
                          className={`rounded-lg border transition-all cursor-pointer p-3 select-none ${
                            isGroupSelected
                              ? 'bg-blue-950/25 border-blue-500/80 shadow-md ring-1 ring-blue-500/20'
                              : 'bg-zinc-900/60 border-zinc-800 hover:border-zinc-700 hover:bg-zinc-900/90'
                          }`}
                        >
                          {/* Group Header */}
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <div className="flex items-center gap-2 truncate">
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-zinc-800 text-zinc-300 font-mono">
                                Set #{gIdx + 1}
                              </span>
                              <span className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5 truncate">
                                <GitMerge className="h-3.5 w-3.5 text-blue-400 shrink-0" />
                                <span className="truncate">{group.items[0]?.title || group.items[0]?.doc_name || 'Duplicate Entry'}</span>
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[10px] font-mono text-zinc-400 px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800">
                                {group.match_reason}
                              </span>
                              <span className="px-2 py-0.5 rounded text-[10.5px] font-medium bg-blue-600/90 text-white">
                                {group.total_items} items
                              </span>
                            </div>
                          </div>

                          {/* Items preview list in this set */}
                          <div className="space-y-1.5 pl-3 border-l-2 border-zinc-800">
                            {group.items.map((item, iIdx) => (
                              <div
                                key={item.id}
                                className="flex items-center justify-between p-2 rounded bg-zinc-950/60 border border-zinc-850 text-xs text-zinc-300"
                              >
                                <div className="flex items-center gap-2 truncate flex-1 pr-3">
                                  <span className="text-[10px] font-mono text-zinc-500 font-bold shrink-0">
                                    v{iIdx + 1}
                                  </span>
                                  {getItemIcon(item, false)}
                                  <span className="font-medium text-zinc-200 truncate text-[12px]">
                                    {item.title || item.doc_name}
                                  </span>
                                  {item.authors && (
                                    <span className="text-zinc-400 text-[11px] truncate shrink-0 max-w-[220px]">
                                      — {item.authors}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 shrink-0 text-[10.5px]">
                                  {item.year && (
                                    <span className="font-mono text-zinc-400 bg-zinc-800 px-1 rounded">
                                      {item.year}
                                    </span>
                                  )}
                                  {item.has_pdf ? (
                                    <span className="text-emerald-400 bg-emerald-950/80 border border-emerald-800/60 px-1.5 py-0.2 rounded flex items-center gap-1 font-medium text-[10px]">
                                      <FileText className="h-2.5 w-2.5" />
                                      PDF
                                    </span>
                                  ) : (
                                    <span className="text-zinc-500 bg-zinc-850 px-1.5 py-0.2 rounded text-[10px]">
                                      Metadata
                                    </span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )
            ) : loading ? (
              <div className="flex flex-col items-center justify-center h-64 text-zinc-500 space-y-2">
                <RefreshCw className="h-4 w-4 animate-spin text-blue-500" />
                <p className="text-xs">Loading library items...</p>
              </div>
            ) : sortedItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-64 text-zinc-500 space-y-2">
                <FileText className="h-8 w-8 text-zinc-700 stroke-[1.5]" />
                <p className="text-xs font-medium text-zinc-400">No items found here.</p>
                <p className="text-[11px] text-zinc-600 max-w-sm text-center">
                  Use "New Item" to import PDF papers, "Add by Identifier" for DOI / arXiv lookups, or drag-and-drop / "Import (.bib / .ris)" for bulk imports.
                </p>
              </div>
            ) : (
              <table className="w-full text-left border-collapse select-none table-fixed">
                <thead>
                  <tr className="bg-zinc-900 border-b border-zinc-800 text-zinc-400 font-semibold text-[11px] h-7 sticky top-0 z-10 select-none">
                    {/* Checkbox (shown only when click-and-hold selection mode is active) */}
                    {showCheckboxes && (
                      <th className="w-7 min-w-[28px] px-1.5 text-center">
                        <button
                          type="button"
                          onClick={handleToggleSelectAll}
                          className="text-zinc-400 hover:text-zinc-200 cursor-pointer align-middle"
                          aria-label="Select all papers"
                          title="Select All"
                        >
                          {selectedIds.size === sortedItems.length && sortedItems.length > 0 ? (
                            <CheckSquare className="h-3.5 w-3.5 text-blue-400" />
                          ) : (
                            <Square className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </th>
                    )}

                    {/* Expand / Collapse Chevron */}
                    {!compact && (
                    <th className="w-5 min-w-[20px] px-0 text-center"></th>
                    )}

                    {/* Item Type Icon */}
                    <th className="w-6 min-w-[24px] px-0 text-center"></th>

                    {/* Title */}
                    <th
                      onClick={() => toggleSort('title')}
                      className={`${compact ? '' : 'w-[62%]'} px-2 cursor-pointer hover:text-zinc-200`}
                    >
                      <div className="flex items-center gap-1">
                        <span>Title</span>
                        {sortField === 'title' && (sortAsc ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
                      </div>
                    </th>

                    {/* Creator / Authors */}
                    {!compact && (
                    <th
                      onClick={() => toggleSort('authors')}
                      className="w-[38%] px-2 cursor-pointer hover:text-zinc-200"
                    >
                      <div className="flex items-center gap-1">
                        <span>Creator</span>
                        {sortField === 'authors' && (sortAsc ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
                      </div>
                    </th>
                    )}

                    {/* Year */}
                    <th
                      onClick={() => toggleSort('year')}
                      className="w-14 min-w-[56px] px-2 text-center cursor-pointer hover:text-zinc-200"
                    >
                      <div className="flex items-center justify-center gap-1">
                        <span>Year</span>
                        {sortField === 'year' && (sortAsc ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
                      </div>
                    </th>

                    {/* Attachment Indicator */}
                    {!compact && (
                      <th className="w-8 min-w-[32px] px-1 pr-2 text-center" title="Has PDF Attachment">
                        <Paperclip className="h-3 w-3 mx-auto text-zinc-500" />
                      </th>
                    )}

                    {/* Row actions */}
                    <th className="w-8 min-w-[32px] px-0 pr-1 text-center">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-zinc-850/40 text-xs">
                  {sortedItems.map((item) => {
                    const isSelected = selectedIds.has(item.id);
                    const isInspecting = selectedDoc?.id === item.id;
                    const isExpanded = expandedDocIds.has(item.id);

                    return (
                      <React.Fragment key={item.id}>
                        {/* Main Paper Row (Height ~28px - Dense Desktop Style) */}
                        <tr
                          draggable
                          onDragStart={(e) => handleRowDragStart(item, e)}
                          onClick={(e) => handleRowClick(item, e)}
                          onPointerDown={(e) => handleRowPointerDown(item, e)}
                          onPointerUp={handleRowPointerUpOrLeave}
                          onPointerLeave={handleRowPointerUpOrLeave}
                          onPointerCancel={handleRowPointerUpOrLeave}
                          onDoubleClick={() => {
                            if (item.doc_name && compact) {
                              onOpenPdfViewer?.(item.doc_name, 1);
                            } else if (item.doc_name) {
                              handleOpenPaperTab(item.doc_name, item.title || item.doc_name);
                            } else {
                              setSelectedDoc(item);
                            }
                          }}
                          className={`h-7.5 transition-colors cursor-pointer group select-none ${
                            isInspecting
                              ? 'bg-zinc-800 text-zinc-100 font-normal'
                              : isSelected
                              ? 'bg-zinc-850 text-zinc-100'
                              : 'hover:bg-zinc-850/60 text-zinc-300'
                          }`}
                        >
                          {/* Checkbox (shown only when selection mode is active) */}
                          {showCheckboxes && (
                            <td className="w-7 min-w-[28px] px-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={(e) => handleToggleSelectItem(item.id, e)}
                                aria-label={`Select ${item.title || item.doc_name}`}
                                aria-pressed={isSelected}
                                className={`cursor-pointer align-middle ${
                                  isInspecting ? 'text-white' : 'text-zinc-500 hover:text-zinc-300'
                                }`}
                              >
                                {isSelected ? (
                                  <CheckSquare className={`h-3.5 w-3.5 ${isInspecting ? 'text-white' : 'text-zinc-300'}`} />
                                ) : (
                                  <Square className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </td>
                          )}

                          {/* Expand/Collapse Chevron (Shows attached PDF sub-row) */}
                          {!compact && (
                          <td className="w-5 min-w-[20px] px-0 text-center" onClick={(e) => toggleRowExpansion(item.id, e)}>
                            <button
                              type="button"
                              className={`p-0.5 hover:text-white cursor-pointer ${
                                isInspecting ? 'text-zinc-300' : 'text-zinc-500'
                              }`}
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3 w-3" />
                              ) : (
                                <ChevronRight className="h-3 w-3" />
                              )}
                            </button>
                          </td>
                          )}

                          {/* Item Type Icon */}
                          <td className="w-6 min-w-[24px] px-0 text-center">
                            {getItemIcon(item, isInspecting)}
                          </td>

                          {/* Title & Metadata Badges */}
                          <td className={`${compact ? '' : 'w-[62%]'} px-2 truncate`}>
                            <div className="flex items-center gap-1.5 truncate">
                              <span
                                className={`truncate font-medium text-[12.5px] ${
                                  isInspecting ? 'text-white' : 'text-zinc-100 group-hover:text-zinc-200'
                                }`}
                                title={item.title || item.doc_name}
                              >
                                {item.title || item.doc_name}
                              </span>

                              {/* Subtle DOI / arXiv Tags */}
                              {item.doi && (
                                <span
                                  className={`text-[9.5px] px-1.5 py-0.2 rounded font-mono shrink-0 border ${
                                    isInspecting
                                      ? 'bg-zinc-700 text-zinc-200 border-zinc-600'
                                      : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                                  }`}
                                  title={`DOI: ${item.doi}`}
                                >
                                  DOI
                                </span>
                              )}
                              {item.arxiv_id && (
                                <span
                                  className={`text-[9.5px] px-1.5 py-0.2 rounded font-mono shrink-0 border ${
                                    isInspecting
                                      ? 'bg-zinc-700 text-zinc-200 border-zinc-600'
                                      : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                                  }`}
                                  title={`arXiv: ${item.arxiv_id}`}
                                >
                                  arXiv
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Creator / Authors */}
                          {!compact && (
                          <td
                            className={`w-[38%] px-2 truncate text-[12px] ${
                              isInspecting ? 'text-zinc-300' : 'text-zinc-400'
                            }`}
                          >
                            <span className="truncate">{item.authors || '—'}</span>
                          </td>
                          )}

                          {/* Year */}
                          <td
                            className={`w-14 min-w-[56px] px-2 text-center font-mono text-[11.5px] ${
                              isInspecting ? 'text-zinc-300' : 'text-zinc-400'
                            }`}
                          >
                            {item.year || '—'}
                          </td>

                          {/* Attachment (PDF) Indicator */}
                          {!compact && (
                          <td className="w-8 min-w-[32px] px-1 pr-2 text-center" onClick={(e) => e.stopPropagation()}>
                            {item.has_pdf ? (
                              <FileText
                                className={`h-3.5 w-3.5 mx-auto ${
                                  isInspecting ? 'text-white' : 'text-zinc-400 group-hover:text-zinc-200'
                                }`}
                                title={`Full Text PDF: ${item.doc_name}`}
                              />
                            ) : (item.doi || item.arxiv_id) ? (
                              <button
                                type="button"
                                onClick={(e) => handleDownloadPdf(item.id, e)}
                                disabled={downloadingPdfDocIds.has(item.id)}
                                className={`p-0.5 rounded transition-colors cursor-pointer ${
                                  isInspecting
                                    ? 'text-zinc-300 hover:text-white'
                                    : 'text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800'
                                }`}
                                title="Download Open-Access Full-Text PDF (arXiv / Unpaywall)"
                              >
                                <Download
                                  className={`h-3 w-3 mx-auto ${
                                    downloadingPdfDocIds.has(item.id) ? 'animate-pulse text-zinc-300' : ''
                                  }`}
                                />
                              </button>
                            ) : (
                              <span className="text-zinc-600 font-mono text-[11px] select-none">—</span>
                            )}
                          </td>
                          )}

                          {/* Row actions menu (keyboard route to Add to folder) */}
                          <td className="w-8 min-w-[32px] px-0 pr-1 text-center" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={(e) => openRowMenu(item, e)}
                              aria-haspopup="menu"
                              aria-expanded={rowMenu?.anchorId === item.id}
                              aria-label={`Actions for ${item.title || item.doc_name}`}
                              title="Actions"
                              className={`inline-flex items-center justify-center min-h-[24px] min-w-[24px] rounded cursor-pointer transition-colors ${
                                isInspecting ? 'text-zinc-300 hover:text-white' : 'text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800'
                              }`}
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>

                        {/* Zotero Sub-Row (Attached PDF child item) */}
                        {isExpanded && !compact && (
                          <tr className="bg-zinc-900/60 border-b border-zinc-855/60 text-xs">
                            <td colSpan={showCheckboxes ? 2 : 1}></td>
                            <td className="text-center">
                              {item.has_pdf ? (
                                <FileText className="h-3.5 w-3.5 mx-auto text-zinc-400" />
                              ) : (
                                <Download className="h-3.5 w-3.5 mx-auto text-zinc-500" />
                              )}
                            </td>
                            <td colSpan={5} className="py-1.5 px-2">
                              {item.has_pdf ? (
                                <div className="flex items-center justify-between text-[11.5px]">
                                  <div className="flex items-center gap-2 truncate">
                                    <span className="font-medium text-zinc-300">Full Text PDF:</span>
                                    <span className="text-zinc-400 font-mono text-[11px] truncate">{item.doc_name}</span>
                                    {item.file_size_bytes > 0 && (
                                      <span className="text-[10px] text-zinc-500 font-mono">
                                        ({(item.file_size_bytes / (1024 * 1024)).toFixed(1)} MB)
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (item.doc_name) {
                                          handleOpenPaperTab(item.doc_name, item.title || item.doc_name);
                                        }
                                      }}
                                      className="px-2 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded text-[10.5px] font-medium transition-colors cursor-pointer border border-zinc-750"
                                    >
                                      Read PDF
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onStartChatWithPaper && onStartChatWithPaper(item.doc_name)}
                                      className="px-2 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-750 rounded text-[10.5px] font-medium transition-colors cursor-pointer"
                                    >
                                      Chat
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between text-[11.5px]">
                                  <div className="flex items-center gap-2">
                                    <span className="text-zinc-400">No PDF attached to this reference yet.</span>
                                    {(item.doi || item.arxiv_id) && (
                                      <span className="text-[10.5px] text-zinc-400 font-mono">
                                        (Open access via {item.arxiv_id ? 'arXiv' : 'Unpaywall'})
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={(e) => handleDownloadPdf(item.id, e)}
                                    disabled={downloadingPdfDocIds.has(item.id)}
                                    className="flex items-center gap-1.5 px-2.5 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-750 rounded text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    <Download className={`h-3 w-3 ${downloadingPdfDocIds.has(item.id) ? 'animate-pulse' : ''}`} />
                                    <span>{downloadingPdfDocIds.has(item.id) ? 'Downloading OA PDF...' : 'Download Open-Access PDF'}</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* ========================================================================= */}
        {/* PANE 3: RESERVED ZOTERO 7 METADATA INSPECTOR (Always Reserved on Right) */}
        {/* ========================================================================= */}
        {!compact && (
        <aside className="w-80 xl:w-96 border-l border-zinc-800 bg-zinc-900/40 flex flex-col shrink-0 h-full overflow-hidden select-text">
          {activeWorkspaceFilter === '__duplicates__' && selectedDuplicateGroup ? (
            <DuplicateMerger
              group={selectedDuplicateGroup}
              onClose={() => setSelectedDuplicateGroup(null)}
              onMergeComplete={handleMergeComplete}
            />
          ) : selectedDoc ? (
            inspector
          ) : (
            /* Reserved Empty State Placeholder (Ensures right pane stays present at all times) */
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none text-zinc-500">
              <div className="h-12 w-12 rounded-2xl bg-zinc-800/40 border border-zinc-800 flex items-center justify-center mb-3 text-zinc-600">
                <BookOpen className="h-6 w-6 stroke-[1.5]" />
              </div>
              <h4 className="text-xs font-semibold text-zinc-300">No Item Selected</h4>
              <p className="text-[11px] text-zinc-500 max-w-[210px] mt-1.5 leading-relaxed">
                Select an item from the library to view bibliographic metadata, abstract, notes, and attached PDF documents.
              </p>
              <div className="mt-6 pt-4 border-t border-zinc-800/60 w-full text-[10.5px] text-zinc-500 space-y-2 text-left px-2">
                <div className="flex items-center gap-2">
                  <span className="h-1 w-1 rounded-full bg-zinc-600 shrink-0" />
                  <span>Double-click an item to open it in a reader tab</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-1 w-1 rounded-full bg-zinc-600 shrink-0" />
                  <span>Single-click to inspect bibliographic fields</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-1 w-1 rounded-full bg-zinc-600 shrink-0" />
                  <span>Import references via arXiv / DOI with wand <Wand2 className="h-2.5 w-2.5 inline text-zinc-300" /></span>
                </div>
              </div>
            </div>
          )}
        </aside>
        )}
        {/* Chat panel: no inspector column, so it opens over the table */}
        {compact && selectedDoc && (
          <div
            className="absolute inset-0 z-40 flex justify-end bg-black/50"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setSelectedDoc(null);
            }}
          >
            <aside
              ref={overlayRef}
              role="dialog"
              aria-label="Item details"
              tabIndex={-1}
              className="w-full max-w-sm h-full border-l border-zinc-800 bg-zinc-900 shadow-2xl outline-none"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setSelectedDoc(null);
                }
              }}
            >
              {inspector}
            </aside>
          </div>
        )}
      </div>
      ) : (
        /* ========================================================================= */
        /* OPEN PDF READER CANVAS (Zotero 7 Tab View) */
        /* ========================================================================= */
        (() => {
          const currentTab = openTabs.find((t) => t.id === activeTabId);
          if (!currentTab || !currentTab.docName) {
            return (
              <div className="flex-1 flex flex-col items-center justify-center bg-zinc-950 text-zinc-400 select-none">
                <FileText className="h-10 w-10 text-zinc-600 mb-2" />
                <p className="text-xs">Document not found or tab closed.</p>
                <button
                  type="button"
                  onClick={() => setActiveTabId('library')}
                  className="mt-3 px-3 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded text-xs transition-colors cursor-pointer"
                >
                  Return to Library
                </button>
              </div>
            );
          }
          return (
            <div className="flex-1 h-full overflow-hidden relative bg-zinc-950">
              <PdfViewer
                activePdf={currentTab.docName}
                targetPage={1}
                onClose={() => handleCloseTab(null, activeTabId)}
              />
            </div>
          );
        })()
      )}

      {/* ========================================================================= */}
      {/* MODAL: ADD BY DOI OR ARXIV IDENTIFIER */}
      {/* ========================================================================= */}
      {isAddIdentifierOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setIsAddIdentifierOpen(false);
            }
          }}
        >
          <div className="bg-zinc-900 border border-zinc-800 rounded-lg max-w-md w-full p-4 shadow-2xl space-y-3">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
              <div className="flex items-center gap-2 text-zinc-100 font-semibold text-xs">
                <Wand2 className="h-4 w-4 text-zinc-300" />
                <span>Add Item by Academic Identifier</span>
              </div>
              <button
                type="button"
                onClick={() => setIsAddIdentifierOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-200 rounded cursor-pointer transition-colors"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="text-[11.5px] text-zinc-400 leading-relaxed">
              Enter any DOI (e.g. <code className="bg-zinc-950 px-1 py-0.2 rounded text-zinc-300 font-mono text-[10.5px]">10.1145/3292500.3330964</code>) or arXiv ID (e.g. <code className="bg-zinc-950 px-1 py-0.2 rounded text-zinc-300 font-mono text-[10.5px]">2305.18290</code>) to import full bibliographic metadata into your library.
            </p>

            <form onSubmit={handleAddIdentifierSubmit} className="space-y-3">
              <div>
                <input
                  type="text"
                  autoFocus
                  value={identifierInput}
                  onChange={(e) => setIdentifierInput(e.target.value)}
                  placeholder="Paste DOI (10.xxxx/...) or arXiv ID (2305.18290)..."
                  className="w-full bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 font-mono"
                />
              </div>

              {/* Auto-download Open-Access full-text PDF checkbox */}
              <label className="flex items-center gap-2 cursor-pointer select-none text-[11.5px] text-zinc-300 hover:text-white pt-0.5">
                <input
                  type="checkbox"
                  checked={autoDownloadPdfCheckbox}
                  onChange={(e) => setAutoDownloadPdfCheckbox(e.target.checked)}
                  className="rounded border-zinc-700 bg-zinc-950 accent-zinc-300 h-3.5 w-3.5"
                />
                <span>Auto-download Open-Access PDF if available (arXiv / Unpaywall)</span>
              </label>

              {addError && (
                <div className="text-[11px] bg-red-500/10 border border-red-500/30 text-red-400 px-2 py-1 rounded flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{addError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1 border-t border-zinc-800">
                <button
                  type="button"
                  onClick={() => setIsAddIdentifierOpen(false)}
                  className="px-2.5 py-1 rounded text-xs font-medium text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isAddingIdentifier || !identifierInput.trim()}
                  className="flex items-center gap-1.5 px-3 py-1 bg-zinc-100 hover:bg-white text-zinc-950 disabled:opacity-50 font-semibold rounded text-xs shadow transition-colors cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${isAddingIdentifier ? 'animate-spin' : ''}`} />
                  <span>
                    {isAddingIdentifier
                      ? autoDownloadPdfCheckbox
                        ? 'Resolving & Downloading...'
                        : 'Resolving...'
                      : 'Lookup & Add'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: NEW ITEM FROM SCRATCH (BLANK FORM - FR-17.5) */}
      {/* ========================================================================= */}
      {isManualModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setIsManualModalOpen(false);
            }
          }}
        >
          <div className="bg-zinc-900 border border-zinc-800 rounded-lg max-w-lg w-full p-4 shadow-2xl space-y-3">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
              <div className="flex items-center gap-2 text-zinc-100 font-semibold text-xs">
                <Plus className="h-4 w-4 text-zinc-300" />
                <span>New Item from Scratch (Blank Form)</span>
              </div>
              <button
                type="button"
                onClick={() => setIsManualModalOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-200 rounded cursor-pointer transition-colors"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <form onSubmit={handleCreateManualSubmit} className="space-y-2.5 text-xs">
              {/* Item Type */}
              <div className="flex items-center gap-2">
                <label className="w-24 text-right text-zinc-400 font-medium select-none text-[11px]">
                  Item Type
                </label>
                <select
                  value={manualForm.item_type}
                  onChange={(e) => setManualForm({ ...manualForm, item_type: e.target.value })}
                  className="flex-1 bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 text-xs"
                >
                  <option value="book">Book</option>
                  <option value="journal_article">Journal Article</option>
                  <option value="conference_paper">Conference Paper</option>
                  <option value="preprint">Preprint / Working Paper</option>
                  <option value="book_chapter">Book Section / Chapter</option>
                  <option value="thesis">Thesis / Dissertation</option>
                  <option value="report">Report</option>
                </select>
              </div>

              {/* Title */}
              <div className="flex items-start gap-2">
                <label className="w-24 text-right text-zinc-400 font-medium select-none text-[11px] pt-1.5">
                  Title *
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={manualForm.title}
                  onChange={(e) => setManualForm({ ...manualForm, title: e.target.value })}
                  placeholder="e.g. Design Patterns: Elements of Reusable Object-Oriented Software"
                  className="flex-1 bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1 text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 text-xs"
                />
              </div>

              {/* Authors */}
              <div className="flex items-center gap-2">
                <label className="w-24 text-right text-zinc-400 font-medium select-none text-[11px]">
                  Author(s)
                </label>
                <input
                  type="text"
                  value={manualForm.authors}
                  onChange={(e) => setManualForm({ ...manualForm, authors: e.target.value })}
                  placeholder="e.g. Gamma, Erich; Helm, Richard"
                  className="flex-1 bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1 text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 text-xs"
                />
              </div>

              {/* Year & Venue Row */}
              <div className="flex items-center gap-2">
                <label className="w-24 text-right text-zinc-400 font-medium select-none text-[11px]">
                  Year & Venue
                </label>
                <div className="flex-1 flex items-center gap-2">
                  <input
                    type="text"
                    value={manualForm.year}
                    onChange={(e) => setManualForm({ ...manualForm, year: e.target.value })}
                    placeholder="Year (e.g. 1994)"
                    className="w-24 bg-zinc-950 border border-zinc-750 rounded px-2 py-1 text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 font-mono text-xs"
                  />
                  <input
                    type="text"
                    value={manualForm.venue}
                    onChange={(e) => setManualForm({ ...manualForm, venue: e.target.value })}
                    placeholder="Publisher / Journal / Conference"
                    className="flex-1 bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1 text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 text-xs"
                  />
                </div>
              </div>

              {/* DOI or URL Row */}
              <div className="flex items-center gap-2">
                <label className="w-24 text-right text-zinc-400 font-medium select-none text-[11px]">
                  DOI / URL
                </label>
                <div className="flex-1 flex items-center gap-2">
                  <input
                    type="text"
                    value={manualForm.doi}
                    onChange={(e) => setManualForm({ ...manualForm, doi: e.target.value })}
                    placeholder="DOI (optional)"
                    className="flex-1 bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1 text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 font-mono text-xs"
                  />
                  <input
                    type="text"
                    value={manualForm.url}
                    onChange={(e) => setManualForm({ ...manualForm, url: e.target.value })}
                    placeholder="https://... (optional)"
                    className="flex-1 bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1 text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 text-xs"
                  />
                </div>
              </div>

              {/* Notes */}
              <div className="flex items-start gap-2">
                <label className="w-24 text-right text-zinc-400 font-medium select-none text-[11px] pt-1">
                  Notes
                </label>
                <textarea
                  rows={2}
                  value={manualForm.notes}
                  onChange={(e) => setManualForm({ ...manualForm, notes: e.target.value })}
                  placeholder="Optional personal research notes..."
                  className="flex-1 bg-zinc-950 border border-zinc-750 rounded px-2.5 py-1 text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-zinc-700 resize-none text-xs"
                />
              </div>

              {manualError && (
                <div className="text-[11px] bg-red-500/10 border border-red-500/30 text-red-400 px-2 py-1 rounded flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{manualError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-800">
                <button
                  type="button"
                  onClick={() => setIsManualModalOpen(false)}
                  className="px-2.5 py-1 rounded text-xs font-medium text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreatingManualItem || !manualForm.title.trim()}
                  className="flex items-center gap-1.5 px-3 py-1 bg-zinc-100 hover:bg-white text-zinc-950 disabled:opacity-50 font-semibold rounded text-xs shadow transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isCreatingManualItem ? 'Creating...' : 'Create Item'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Row actions menu. Fixed so the table's scroll area can't clip it. */}
      {rowMenu && (
        <>
          <div className="fixed inset-0 z-[60]" onMouseDown={() => closeRowMenu(false)} />
          <div
            ref={rowMenuRef}
            role={rowMenu.view === 'menu' ? 'menu' : 'group'}
            aria-label="Paper actions"
            onKeyDown={handleRowMenuKeyDown}
            style={{ left: rowMenu.x, top: rowMenu.y }}
            className="fixed z-[61] w-56 max-h-64 overflow-y-auto bg-zinc-900 border border-zinc-700 rounded-md shadow-2xl py-1 text-xs"
          >
            {rowMenu.view === 'menu' ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setRowMenu((m) => ({ ...m, view: 'folders' }))}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
                >
                  <Folder className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Add to folder…</span>
                </button>
                {compact && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!activeWorkspaceId || rowMenuInChatWorkspace}
                    onClick={() => {
                      const ids = rowMenu.ids;
                      closeRowMenu();
                      assignToWorkspace(activeWorkspaceId, ids);
                    }}
                    title={activeWorkspaceId ? undefined : 'This chat has no workspace'}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer disabled:opacity-50 disabled:cursor-default disabled:hover:bg-transparent"
                  >
                    <Layers className="h-3.5 w-3.5 text-zinc-400" />
                    <span>{rowMenuInChatWorkspace ? "Already in this chat's workspace" : "Add to this chat's workspace"}</span>
                  </button>
                )}
              </>
            ) : (
              <>
                <div className="px-3 py-1 text-[10px] uppercase font-semibold tracking-wider text-zinc-500 border-b border-zinc-800">
                  Add {rowMenu.ids.length} paper{rowMenu.ids.length === 1 ? '' : 's'} to folder
                </div>
                <FolderPickerList
                  folders={folders}
                  emptyText={foldersEmptyText}
                  excludeIds={rowMenuAllFolderIds}
                  onPick={(folderId) => {
                    const ids = rowMenu.ids;
                    closeRowMenu();
                    handleAddItemsToFolder(folderId, ids);
                  }}
                />
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
