import React, { useState, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  FileText,
  Quote,
  StickyNote,
  Copy,
  Check,
  ExternalLink,
  BookOpen,
  MessageSquare,
  Save,
  Tag,
  Calendar,
  User,
  Building,
  Hash,
  X,
  Search,
  RefreshCw,
  AlertCircle,
  Zap,
  Paperclip,
  ChevronDown,
  ChevronRight,
  Wand2,
  Download,
  Plus,
  Folder,
  Trash2,
} from 'lucide-react';
import { FolderPickerList } from './FolderTree';
import { foldersOfItem } from './folderTreeUtils';
import {
  updateLibraryItemAPI,
  getItemCitationsAPI,
  autoEnrichDocumentAPI,
  generateLibrarySummaryAPI,
  lookupAcademicIdentifierAPI,
  downloadItemPdfAPI,
  assignWorkspaceDocumentsAPI,
  removeWorkspaceDocumentsAPI,
} from '../../services/api';

const stripSummaryCitations = (text) => {
  if (!text) return '';
  return text
    .replace(/\s*\[[^\]\n]*(?:\bp\.?\s*\d+|\bpp\.?\s*\d+-\d+|\.pdf)[^\]\n]*\]/gi, '')
    .replace(/^#\s+Adaptive Summary[^\n]*\n+/i, '')
    .trim();
};

export default function LibraryInspector({
  document,
  workspaces = [],
  folders = [],
  foldersEmptyText,
  onAddToFolder,
  onRemoveFromFolder,
  onWorkspaceMembershipChanged,
  onClose,
  onUpdateDocument,
  onOpenPdf,
  onChatWithPaper,
  onDeleteItem,
}) {
  const [activeTab, setActiveTab] = useState('info'); // 'info' | 'abstract' | 'cite' | 'notes' | 'ai_summary'

  // Folder chips (organisation only; unlike workspaces they never scope chat)
  const [isAddFolderOpen, setIsAddFolderOpen] = useState(false);
  const addFolderMenuRef = useRef(null);
  const addFolderTriggerRef = useRef(null);
  const addFolderPanelRef = useRef(null);
  const docFolders = foldersOfItem(folders, document?.id);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (addFolderMenuRef.current && !addFolderMenuRef.current.contains(e.target)) {
        setIsAddFolderOpen(false);
      }
    };
    if (isAddFolderOpen) {
      window.addEventListener('mousedown', handleOutsideClick);
    }
    return () => window.removeEventListener('mousedown', handleOutsideClick);
  }, [isAddFolderOpen]);

  // Move focus into the popover on open (first folder button); Escape/pick return it to the trigger.
  useEffect(() => {
    if (isAddFolderOpen) addFolderPanelRef.current?.querySelector('button')?.focus();
  }, [isAddFolderOpen]);
  const closeAddFolder = () => {
    setIsAddFolderOpen(false);
    addFolderTriggerRef.current?.focus();
  };

  
  // Editable form state
  const [formData, setFormData] = useState({
    title: '',
    authors: '',
    year: '',
    venue: '',
    doi: '',
    arxiv_id: '',
    url: '',
    item_type: 'journal_article',
    notes: '',
    tags: [],
  });

  const [citations, setCitations] = useState(null);
  const [loadingCitations, setLoadingCitations] = useState(false);
  const [copiedFormat, setCopiedFormat] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [newTagInput, setNewTagInput] = useState('');
  const [isEnriching, setIsEnriching] = useState(false);
  const [enrichMessage, setEnrichMessage] = useState(null);
  const [isAbstractExpanded, setIsAbstractExpanded] = useState(true);
  const [isAttachmentsExpanded, setIsAttachmentsExpanded] = useState(true);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [downloadPdfError, setDownloadPdfError] = useState(null);
  const [downloadPdfSuccess, setDownloadPdfSuccess] = useState(null);
  const [isGeneratingSummary, setIsGeneratingSummary] = useState(false);
  const [summaryError, setSummaryError] = useState(null);
  const summaryAttemptedRef = useRef(new Set());
  // Workspace Assignment State (FR-17.7) — must sit above early return to preserve hook order
  const [isAddWorkspaceOpen, setIsAddWorkspaceOpen] = useState(false);
  const addWorkspaceMenuRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (addWorkspaceMenuRef.current && !addWorkspaceMenuRef.current.contains(e.target)) {
        setIsAddWorkspaceOpen(false);
      }
    };
    if (isAddWorkspaceOpen) {
      window.addEventListener('mousedown', handleOutsideClick);
    }
    return () => window.removeEventListener('mousedown', handleOutsideClick);
  }, [isAddWorkspaceOpen]);

  const handleGenerateSummary = async (force = false) => {
    if (!document?.id || isGeneratingSummary) return;
    setIsGeneratingSummary(true);
    setSummaryError(null);
    try {
      const updated = await generateLibrarySummaryAPI(document.id, force);
      if (updated && onUpdateDocument) {
        onUpdateDocument(updated);
      }
    } catch (err) {
      setSummaryError(err.response?.data?.detail || 'Could not generate summary for this paper.');
    } finally {
      setIsGeneratingSummary(false);
    }
  };

  useEffect(() => {
    setSummaryError(null);
    if (
      activeTab === 'ai_summary' &&
      document?.id &&
      !document.summary_cache &&
      !isGeneratingSummary &&
      !summaryAttemptedRef.current.has(document.id)
    ) {
      summaryAttemptedRef.current.add(document.id);
      handleGenerateSummary();
    }
  }, [activeTab, document?.id, document?.summary_cache]);

  // Sync state when selected document changes
  useEffect(() => {
    if (document) {
      setFormData({
        title: document.title || '',
        authors: document.authors || '',
        year: document.year || '',
        venue: document.venue || '',
        doi: document.doi || '',
        arxiv_id: document.arxiv_id || '',
        url: document.url || '',
        item_type: document.item_type || 'journal_article',
        notes: document.notes || '',
        tags: Array.isArray(document.tags) ? document.tags : [],
      });

      // Fetch citation styles
      setLoadingCitations(true);
      getItemCitationsAPI(document.id)
        .then((data) => setCitations(data))
        .catch((err) => console.error('Failed to load citations:', err))
        .finally(() => setLoadingCitations(false));
    }
  }, [document]);

  if (!document) return null;

  const handleInputChange = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  const handleSaveMetadata = async () => {
    setIsSaving(true);
    try {
      const updated = await updateLibraryItemAPI(document.id, formData);
      if (onUpdateDocument) {
        onUpdateDocument(updated);
      }
    } catch (err) {
      console.error('Failed to save metadata:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleAutoEnrich = async () => {
    setIsEnriching(true);
    setEnrichMessage(null);
    try {
      const enriched = await autoEnrichDocumentAPI(document.id);
      if (enriched) {
        setFormData({
          title: enriched.title || '',
          authors: enriched.authors || '',
          year: enriched.year || '',
          venue: enriched.venue || '',
          doi: enriched.doi || '',
          arxiv_id: enriched.arxiv_id || '',
          url: enriched.url || '',
          item_type: enriched.item_type || 'journal_article',
          notes: enriched.notes || '',
          tags: Array.isArray(enriched.tags) ? enriched.tags : [],
        });
        if (onUpdateDocument) {
          onUpdateDocument(enriched);
        }
        getItemCitationsAPI(document.id)
          .then((c) => setCitations(c))
          .catch((e) => console.error(e));
        setEnrichMessage({ type: 'success', text: 'Verified and enriched via CrossRef/arXiv!' });
        setTimeout(() => setEnrichMessage(null), 4000);
      }
    } catch (err) {
      console.error('Auto-enrichment error:', err);
      setEnrichMessage({
        type: 'error',
        text: err.response?.data?.detail || 'No DOI or arXiv ID could be resolved.',
      });
      setTimeout(() => setEnrichMessage(null), 4000);
    } finally {
      setIsEnriching(false);
    }
  };

  const handleLookupIdentifier = async (identifier) => {
    if (!identifier || !identifier.trim()) return;
    setIsEnriching(true);
    setEnrichMessage(null);
    try {
      const res = await lookupAcademicIdentifierAPI(identifier.trim());
      if (res?.success && res.metadata) {
        const m = res.metadata;
        const nextData = {
          ...formData,
          title: m.title || formData.title,
          authors: m.authors || formData.authors,
          year: m.year || formData.year,
          venue: m.venue || formData.venue,
          doi: m.doi || formData.doi,
          arxiv_id: m.arxiv_id || formData.arxiv_id,
          url: m.url || formData.url,
          item_type: m.item_type || formData.item_type,
          tags: Array.from(new Set([...formData.tags, ...(m.tags || [])])),
        };
        setFormData(nextData);
        const updated = await updateLibraryItemAPI(document.id, nextData);
        if (onUpdateDocument) onUpdateDocument(updated);
        getItemCitationsAPI(document.id)
          .then((c) => setCitations(c))
          .catch((e) => console.error(e));
        setEnrichMessage({ type: 'success', text: `Resolved from ${res.source?.toUpperCase() || 'Academic API'}!` });
        setTimeout(() => setEnrichMessage(null), 4000);
      } else {
        setEnrichMessage({ type: 'error', text: res?.message || 'Could not find metadata.' });
        setTimeout(() => setEnrichMessage(null), 4000);
      }
    } catch (err) {
      setEnrichMessage({ type: 'error', text: err.response?.data?.detail || 'Lookup failed.' });
      setTimeout(() => setEnrichMessage(null), 4000);
    } finally {
      setIsEnriching(false);
    }
  };

  const handleAddTag = (e) => {
    if (e.key === 'Enter' && newTagInput.trim()) {
      e.preventDefault();
      const cleanTag = newTagInput.trim().startsWith('#') ? newTagInput.trim() : `#${newTagInput.trim()}`;
      if (!formData.tags.includes(cleanTag)) {
        const nextTags = [...formData.tags, cleanTag];
        handleInputChange('tags', nextTags);
        updateLibraryItemAPI(document.id, { tags: nextTags })
          .then((updated) => onUpdateDocument && onUpdateDocument(updated))
          .catch((err) => console.error('Failed to save tag:', err));
      }
      setNewTagInput('');
    }
  };

  const handleRemoveTag = (tagToRemove) => {
    const nextTags = formData.tags.filter((t) => t !== tagToRemove);
    handleInputChange('tags', nextTags);
    updateLibraryItemAPI(document.id, { tags: nextTags })
      .then((updated) => onUpdateDocument && onUpdateDocument(updated))
      .catch((err) => console.error('Failed to remove tag:', err));
  };

  const handleCopyCitation = (format, text) => {
    navigator.clipboard.writeText(text);
    setCopiedFormat(format);
    setTimeout(() => setCopiedFormat(null), 2000);
  };

  const handleDownloadOaPdf = async () => {
    setIsDownloadingPdf(true);
    setDownloadPdfError(null);
    setDownloadPdfSuccess(null);
    try {
      const res = await downloadItemPdfAPI(document.id);
      if (res.success && res.item) {
        setDownloadPdfSuccess(res.message || 'Full-text PDF downloaded and attached.');
        if (onUpdateDocument) {
          onUpdateDocument(res.item);
        }
      } else {
        setDownloadPdfError(res.message || 'No open-access full-text PDF found (may be paywalled).');
      }
    } catch (err) {
      setDownloadPdfError(err.response?.data?.detail || 'Failed to download open-access PDF.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleAssignWorkspace = async (workspaceId) => {
    try {
      const res = await assignWorkspaceDocumentsAPI(workspaceId, [document.id]);
      if (res.success) {
        setIsAddWorkspaceOpen(false);
        const targetWs = workspaces.find((w) => w.id === workspaceId);
        const updatedWorkspaces = [...(document.workspaces || [])];
        if (targetWs && !updatedWorkspaces.some((w) => w.id === workspaceId)) {
          updatedWorkspaces.push({ id: targetWs.id, name: targetWs.name });
        }
        if (onUpdateDocument) {
          onUpdateDocument({ ...document, workspaces: updatedWorkspaces });
        }
        onWorkspaceMembershipChanged?.();
      }
    } catch (err) {
      console.error('Failed to assign workspace:', err);
    }
  };

  const handleRemoveWorkspace = async (workspaceId) => {
    try {
      const res = await removeWorkspaceDocumentsAPI(workspaceId, [document.id]);
      if (res.success) {
        const updatedWorkspaces = (document.workspaces || []).filter((w) => w.id !== workspaceId);
        if (onUpdateDocument) {
          onUpdateDocument({ ...document, workspaces: updatedWorkspaces });
        }
        onWorkspaceMembershipChanged?.();
      }
    } catch (err) {
      console.error('Failed to remove workspace:', err);
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-zinc-900 text-zinc-200 relative select-text font-sans overflow-hidden">
      {/* ========================================================================= */}
      {/* TOP HEADER: TITLE & CLOSE (Zotero 7 Style) */}
      {/* ========================================================================= */}
      <div className="p-3 border-b border-zinc-800 bg-zinc-900/95 flex items-start justify-between gap-2 shrink-0">
        <h2 className="font-semibold text-xs text-zinc-100 leading-snug line-clamp-3 select-text min-w-0 flex-1">
          {formData.title || document.doc_name}
        </h2>
        <div className="flex items-center gap-1 shrink-0">
          {onDeleteItem && (
            <button
              type="button"
              onClick={() => onDeleteItem(document.id)}
              className="p-1 rounded text-zinc-500 hover:text-red-400 hover:bg-zinc-800 transition-colors cursor-pointer"
              title="Delete reference from library"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
            title="Close Inspector (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* QUICK ACTIONS BAR: READ PDF / GET OA PDF | CHAT | AUTO-ENRICH */}
      {/* ========================================================================= */}
      <div className="px-3 py-1.5 bg-zinc-950/70 border-b border-zinc-800 flex items-center gap-1.5 select-none shrink-0">
        {document.has_pdf ? (
          <button
            type="button"
            onClick={() => onOpenPdf && onOpenPdf(document.doc_name, 1)}
            className="flex-1 min-w-0 flex items-center justify-center gap-1 py-1 px-1.5 bg-zinc-800 hover:bg-zinc-750 text-zinc-200 border border-zinc-700/60 rounded text-[10.5px] font-medium transition-colors cursor-pointer truncate"
            title="Open PDF in integrated viewer"
          >
            <FileText className="h-3 w-3 text-zinc-400 shrink-0" />
            <span className="truncate">Read PDF</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleDownloadOaPdf}
            disabled={isDownloadingPdf}
            className="flex-1 min-w-0 flex items-center justify-center gap-1 py-1 px-1.5 bg-zinc-800 hover:bg-zinc-750 text-zinc-200 border border-zinc-700/60 rounded text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50 truncate"
            title="Download Open-Access Full-Text PDF from arXiv or Unpaywall"
          >
            <Download className={`h-3 w-3 text-zinc-400 shrink-0 ${isDownloadingPdf ? 'animate-pulse' : ''}`} />
            <span className="truncate">{isDownloadingPdf ? '...' : 'Get OA PDF'}</span>
          </button>
        )}

        {onChatWithPaper && (
          <button
            type="button"
            onClick={() => onChatWithPaper(document.doc_name)}
            className="flex-1 min-w-0 flex items-center justify-center gap-1 py-1 px-1.5 bg-zinc-800 hover:bg-zinc-750 text-zinc-200 border border-zinc-700/60 rounded text-[10.5px] font-medium transition-colors cursor-pointer truncate"
            title="Chat with paper in AI assistant"
          >
            <MessageSquare className="h-3 w-3 text-zinc-400 shrink-0" />
            <span className="truncate">Chat</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleAutoEnrich}
          disabled={isEnriching}
          className="flex-1 min-w-0 flex items-center justify-center gap-1 py-1 px-1.5 bg-zinc-800 hover:bg-zinc-750 text-zinc-200 border border-zinc-700/60 rounded text-[10.5px] font-medium transition-colors cursor-pointer truncate"
          title="Auto-enrich metadata via CrossRef / arXiv"
        >
          <Wand2 className={`h-3 w-3 text-zinc-400 shrink-0 ${isEnriching ? 'animate-spin' : ''}`} />
          <span className="truncate">{isEnriching ? '...' : 'Enrich'}</span>
        </button>
      </div>

      {/* Auto-enrich status message toast */}
      {enrichMessage && (
        <div
          className={`mx-3 my-1 px-2 py-1 rounded text-[10.5px] font-medium flex items-center gap-1.5 ${
            enrichMessage.type === 'success'
              ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
              : 'bg-red-500/15 text-red-400 border border-red-500/30'
          }`}
        >
          {enrichMessage.type === 'success' ? <Check className="h-3 w-3 shrink-0" /> : <AlertCircle className="h-3 w-3 shrink-0" />}
          <span>{enrichMessage.text}</span>
        </div>
      )}

      {/* Download PDF status message toast */}
      {downloadPdfSuccess && (
        <div className="mx-3 my-1 px-2 py-1 rounded text-[10.5px] font-medium flex items-center justify-between bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
          <div className="flex items-center gap-1.5">
            <Check className="h-3 w-3 shrink-0" />
            <span>{downloadPdfSuccess}</span>
          </div>
          <button type="button" onClick={() => setDownloadPdfSuccess(null)} className="text-zinc-400 hover:text-zinc-200">
            <X className="h-2.5 w-2.5" />
          </button>
        </div>
      )}
      {downloadPdfError && (
        <div className="mx-3 my-1 px-2 py-1 rounded text-[10.5px] font-medium flex items-center justify-between bg-red-500/15 text-red-400 border border-red-500/30">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="h-3 w-3 shrink-0" />
            <span>{downloadPdfError}</span>
          </div>
          <button type="button" onClick={() => setDownloadPdfError(null)} className="text-zinc-400 hover:text-zinc-200">
            <X className="h-2.5 w-2.5" />
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TABS SWITCHER (Zotero Info / Abstract / Cite / Notes / Summary) */}
      {/* ========================================================================= */}
      <div className="flex border-b border-zinc-800 bg-zinc-950/40 text-[11px] font-medium text-zinc-400 select-none shrink-0">
        <button
          type="button"
          onClick={() => setActiveTab('info')}
          className={`flex-1 min-w-0 py-1.5 text-center border-b-2 transition-colors cursor-pointer truncate ${
            activeTab === 'info'
              ? 'border-zinc-300 text-zinc-100 bg-zinc-900/60 font-semibold'
              : 'border-transparent hover:text-zinc-200'
          }`}
        >
          Info
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('abstract')}
          className={`flex-1 min-w-0 py-1.5 text-center border-b-2 transition-colors cursor-pointer truncate ${
            activeTab === 'abstract'
              ? 'border-zinc-300 text-zinc-100 bg-zinc-900/60 font-semibold'
              : 'border-transparent hover:text-zinc-200'
          }`}
        >
          Abstract
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('cite')}
          className={`flex-1 min-w-0 py-1.5 text-center border-b-2 transition-colors cursor-pointer truncate ${
            activeTab === 'cite'
              ? 'border-zinc-300 text-zinc-100 bg-zinc-900/60 font-semibold'
              : 'border-transparent hover:text-zinc-200'
          }`}
        >
          Cite
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('notes')}
          className={`flex-1 min-w-0 py-1.5 text-center border-b-2 transition-colors cursor-pointer truncate ${
            activeTab === 'notes'
              ? 'border-zinc-300 text-zinc-100 bg-zinc-900/60 font-semibold'
              : 'border-transparent hover:text-zinc-200'
          }`}
        >
          Notes
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('ai_summary')}
          className={`flex-1 min-w-0 py-1.5 text-center border-b-2 transition-colors cursor-pointer truncate ${
            activeTab === 'ai_summary'
              ? 'border-zinc-300 text-zinc-100 bg-zinc-900/60 font-semibold'
              : 'border-transparent hover:text-zinc-200'
          }`}
        >
          TL;DR
        </button>
      </div>

      {/* ========================================================================= */}
      {/* TAB CONTENT CONTAINER */}
      {/* ========================================================================= */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 text-xs space-y-3">
        {/* ======================================================================= */}
        {/* TAB 1: ZOTERO TWO-COLUMN KEY-VALUE INFO FORM */}
        {/* ======================================================================= */}
        {activeTab === 'info' && (
          <div className="space-y-2 text-[11.5px]">
            {/* Item Type */}
            <div className="flex items-center gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px]">
                Item Type
              </span>
              <select
                value={formData.item_type}
                onChange={(e) => handleInputChange('item_type', e.target.value)}
                className="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700"
              >
                <option value="journal_article">Journal Article</option>
                <option value="book">Book</option>
                <option value="conference_paper">Conference Paper</option>
                <option value="preprint">Preprint (arXiv)</option>
                <option value="book_chapter">Book Section / Chapter</option>
                <option value="thesis">Thesis / Dissertation</option>
                <option value="report">Report</option>
              </select>
            </div>

            {/* Title */}
            <div className="flex items-start gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px] pt-1">
                Title
              </span>
              <textarea
                rows={2}
                value={formData.title}
                onChange={(e) => handleInputChange('title', e.target.value)}
                placeholder="Full paper title..."
                className="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 resize-none leading-snug"
              />
            </div>

            {/* Author */}
            <div className="flex items-start gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px] pt-1">
                Author
              </span>
              <textarea
                rows={2}
                value={formData.authors}
                onChange={(e) => handleInputChange('authors', e.target.value)}
                placeholder="Last, First and Last, First"
                className="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 resize-none leading-snug"
              />
            </div>

            {/* Publication / Venue */}
            <div className="flex items-center gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px]">
                Publication
              </span>
              <input
                type="text"
                value={formData.venue}
                onChange={(e) => handleInputChange('venue', e.target.value)}
                placeholder="NeurIPS, ICML, Nature..."
                className="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 truncate"
              />
            </div>

            {/* Date / Year */}
            <div className="flex items-center gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px]">
                Date
              </span>
              <input
                type="text"
                value={formData.year}
                onChange={(e) => handleInputChange('year', e.target.value)}
                placeholder="YYYY (e.g. 2024)"
                className="w-28 min-w-0 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 font-mono"
              />
            </div>

            {/* DOI */}
            <div className="flex items-center gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px]">
                DOI
              </span>
              <div className="flex-1 min-w-0 flex items-center gap-1">
                <input
                  type="text"
                  value={formData.doi}
                  onChange={(e) => handleInputChange('doi', e.target.value)}
                  placeholder="10.xxxx/..."
                  className="flex-1 min-w-0 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 font-mono text-[11px] truncate"
                />
                {formData.doi && (
                  <a
                    href={`https://doi.org/${formData.doi}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                    title={`Open https://doi.org/${formData.doi}`}
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            {/* arXiv ID */}
            <div className="flex items-center gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px]">
                arXiv ID
              </span>
              <div className="flex-1 min-w-0 flex items-center gap-1">
                <input
                  type="text"
                  value={formData.arxiv_id}
                  onChange={(e) => handleInputChange('arxiv_id', e.target.value)}
                  placeholder="2305.18290"
                  className="flex-1 min-w-0 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 font-mono text-[11px] truncate"
                />
                {formData.arxiv_id && (
                  <a
                    href={`https://arxiv.org/abs/${formData.arxiv_id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                    title={`Open https://arxiv.org/abs/${formData.arxiv_id}`}
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            {/* URL */}
            <div className="flex items-center gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px]">
                URL
              </span>
              <div className="flex-1 min-w-0 flex items-center gap-1">
                <input
                  type="text"
                  value={formData.url}
                  onChange={(e) => handleInputChange('url', e.target.value)}
                  placeholder="https://..."
                  className="flex-1 min-w-0 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-zinc-700 truncate"
                />
                {formData.url && (
                  <a
                    href={formData.url}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            {/* Date Added */}
            <div className="flex items-center gap-2">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px]">
                Date Added
              </span>
              <span className="text-zinc-400 font-mono text-[11px] px-1">
                {document.created_at ? new Date(document.created_at).toLocaleDateString() : '—'}
              </span>
            </div>

            {/* Folders */}
            {onAddToFolder && (
              <div className="flex items-start gap-2 pt-1 border-t border-zinc-850">
                <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px] pt-0.5">
                  Folders
                </span>
                <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1" role="group" aria-label="Folders">
                  {docFolders.length > 0 ? (
                    docFolders.map((f) => (
                      <span
                        key={f.id}
                        className="inline-flex items-center gap-1 text-[10.5px] bg-zinc-800 text-zinc-300 px-1.5 py-0.5 rounded border border-zinc-700/60 max-w-full"
                      >
                        <Folder className="h-2.5 w-2.5 text-zinc-400 shrink-0" />
                        <span className="truncate max-w-[120px]">{f.name}</span>
                        <button
                          type="button"
                          onClick={() => onRemoveFromFolder?.(f.id, document.id)}
                          className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] -my-1 text-zinc-500 hover:text-zinc-300 rounded cursor-pointer transition-colors shrink-0"
                          aria-label={`Remove from folder ${f.name}`}
                          title={`Remove from folder ${f.name}`}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))
                  ) : (
                    <span className="text-zinc-500 italic text-[11px]">Not in a folder</span>
                  )}

                  <div
                    className="relative inline-block"
                    ref={addFolderMenuRef}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && isAddFolderOpen) {
                        e.stopPropagation();
                        closeAddFolder();
                      }
                    }}
                  >
                    <button
                      ref={addFolderTriggerRef}
                      type="button"
                      onClick={() => setIsAddFolderOpen(!isAddFolderOpen)}
                      aria-haspopup="true"
                      aria-expanded={isAddFolderOpen}
                      className="inline-flex items-center gap-0.5 text-[10px] bg-zinc-800 hover:bg-zinc-750 text-zinc-400 hover:text-zinc-200 px-1.5 py-0.5 rounded border border-zinc-700/60 cursor-pointer transition-colors"
                      title="Add to folder"
                    >
                      <Plus className="h-2.5 w-2.5" />
                      <span>Add to folder…</span>
                    </button>
                    {isAddFolderOpen && (
                      <div
                        ref={addFolderPanelRef}
                        className="absolute right-0 mt-1 w-52 bg-zinc-900 border border-zinc-750 rounded shadow-2xl py-1 z-30 max-h-48 overflow-y-auto"
                      >
                        <FolderPickerList
                          folders={folders}
                          emptyText={foldersEmptyText}
                          excludeIds={docFolders.map((f) => f.id)}
                          onPick={(folderId) => {
                            closeAddFolder();
                            onAddToFolder(folderId, [document.id]);
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Workspaces (Collections) */}
            <div className="flex items-start gap-2 pt-1 border-t border-zinc-850">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px] pt-0.5">
                Workspaces
              </span>
              <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1">
                {document.workspaces && document.workspaces.length > 0 ? (
                  document.workspaces.map((ws) => (
                    <span
                      key={ws.id}
                      className="inline-flex items-center gap-1 text-[10.5px] bg-zinc-800 text-zinc-300 px-1.5 py-0.5 rounded border border-zinc-700/60 group max-w-full"
                    >
                      <Folder className="h-2.5 w-2.5 text-zinc-400 shrink-0" />
                      <span className="truncate max-w-[120px]">{ws.name}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveWorkspace(ws.id)}
                        className="text-zinc-500 hover:text-zinc-300 p-0.5 rounded cursor-pointer transition-colors shrink-0"
                        title={`Remove from ${ws.name}`}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))
                ) : (
                  <span className="text-zinc-500 italic text-[11px]">Unfiled</span>
                )}

                {/* Add to Workspace Dropdown */}
                <div className="relative inline-block" ref={addWorkspaceMenuRef}>
                  <button
                    type="button"
                    onClick={() => setIsAddWorkspaceOpen(!isAddWorkspaceOpen)}
                    className="inline-flex items-center gap-0.5 text-[10px] bg-zinc-800 hover:bg-zinc-750 text-zinc-400 hover:text-zinc-200 px-1.5 py-0.5 rounded border border-zinc-700/60 cursor-pointer transition-colors"
                    title="Assign to workspace collection"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    <span>Add</span>
                  </button>

                  {isAddWorkspaceOpen && (
                    <div className="absolute right-0 mt-1 w-48 bg-zinc-900 border border-zinc-750 rounded shadow-2xl py-1 z-30 max-h-48 overflow-y-auto">
                      <div className="px-2 py-1 text-[10px] text-zinc-500 font-semibold uppercase tracking-wider border-b border-zinc-800">
                        Assign Workspace
                      </div>
                      {workspaces.filter((w) => !(document.workspaces || []).some((dw) => dw.id === w.id)).length > 0 ? (
                        workspaces
                          .filter((w) => !(document.workspaces || []).some((dw) => dw.id === w.id))
                          .map((ws) => (
                            <button
                              key={ws.id}
                              type="button"
                              onClick={() => handleAssignWorkspace(ws.id)}
                              className="w-full flex items-center gap-1.5 px-2 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors cursor-pointer truncate"
                            >
                              <Folder className="h-3 w-3 shrink-0 text-zinc-400" />
                              <span className="truncate">{ws.name}</span>
                            </button>
                          ))
                      ) : (
                        <div className="px-2 py-1.5 text-[10.5px] text-zinc-500 italic">
                          Already in all collections
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Tags */}
            <div className="flex items-start gap-2 pt-1 border-t border-zinc-850">
              <span className="w-18 text-right text-zinc-400 font-medium select-none shrink-0 text-[11px] pt-1">
                Tags
              </span>
              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex flex-wrap gap-1">
                  {formData.tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 text-[10.5px] bg-zinc-800 text-zinc-200 border border-zinc-700/80 px-1.5 py-0.2 rounded max-w-full"
                    >
                      <span className="truncate max-w-[120px]">{tag}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(tag)}
                        className="text-zinc-400 hover:text-zinc-100 cursor-pointer text-xs leading-none shrink-0"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <input
                  type="text"
                  value={newTagInput}
                  onChange={(e) => setNewTagInput(e.target.value)}
                  onKeyDown={handleAddTag}
                  placeholder="Add #tag and press Enter..."
                  className="w-full min-w-0 bg-zinc-950 border border-zinc-800 rounded px-2 py-0.5 text-zinc-200 placeholder-zinc-500 text-[11px] focus:outline-none focus:border-zinc-700"
                />
              </div>
            </div>

            {/* Save Button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={handleSaveMetadata}
                disabled={isSaving}
                className="w-full flex items-center justify-center gap-1.5 py-1 px-3 bg-zinc-800 hover:bg-zinc-750 text-zinc-200 border border-zinc-700/60 rounded text-xs font-medium transition-colors cursor-pointer shadow-sm"
              >
                <Save className="h-3.5 w-3.5 text-zinc-300" />
                <span>{isSaving ? 'Saving...' : 'Save Metadata Changes'}</span>
              </button>
            </div>

            {/* Remove / Delete Reference Button */}
            {onDeleteItem && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onDeleteItem(document.id)}
                  className="w-full flex items-center justify-center gap-1.5 py-1 px-3 bg-red-500/10 hover:bg-red-500/20 text-red-500 hover:text-red-600 border border-red-500/30 rounded text-xs font-medium transition-colors cursor-pointer"
                  title="Remove this paper from library"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete From Library</span>
                </button>
              </div>
            )}

            {/* Collapsible Attachment Box (Look at Image 1 Zotero!) */}
            <div className="mt-3 pt-2 border-t border-zinc-850">
              <button
                type="button"
                onClick={() => setIsAttachmentsExpanded(!isAttachmentsExpanded)}
                className="w-full flex items-center justify-between text-zinc-400 hover:text-zinc-200 font-medium text-[11px] select-none py-1 cursor-pointer"
              >
                <div className="flex items-center gap-1.5">
                  <Paperclip className="h-3 w-3 text-zinc-400" />
                  <span>{document.has_pdf ? '1 Attachment' : '0 Attachments'}</span>
                </div>
                {isAttachmentsExpanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </button>

              {isAttachmentsExpanded && (
                document.has_pdf ? (
                  <div className="mt-1 p-2 bg-zinc-950/80 border border-zinc-800 rounded flex items-center justify-between">
                    <div className="flex items-center gap-2 truncate">
                      <FileText className="h-4 w-4 text-zinc-400 shrink-0" />
                      <div className="truncate">
                        <p className="text-[11.5px] font-medium text-zinc-200 truncate">
                          Full Text PDF
                        </p>
                        <p className="text-[10px] text-zinc-500 font-mono truncate">
                          {document.doc_name}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenPdf && onOpenPdf(document.doc_name, 1)}
                      className="px-2 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700/60 rounded text-[10.5px] font-medium transition-colors shrink-0"
                    >
                      View
                    </button>
                  </div>
                ) : (
                  <div className="mt-1 p-2.5 bg-zinc-950/60 border border-dashed border-zinc-800 rounded space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-zinc-400">No PDF attached</span>
                      {(document.doi || document.arxiv_id) && (
                        <span className="text-[10px] text-zinc-400 font-mono">
                          {document.arxiv_id ? 'arXiv' : 'Unpaywall'} OA
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleDownloadOaPdf}
                      disabled={isDownloadingPdf}
                      className="w-full flex items-center justify-center gap-1.5 py-1 px-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Download className={`h-3 w-3 text-zinc-300 ${isDownloadingPdf ? 'animate-pulse' : ''}`} />
                      <span>{isDownloadingPdf ? 'Downloading OA Full-Text...' : 'Download Open-Access PDF'}</span>
                    </button>
                  </div>
                )
              )}
            </div>
          </div>
        )}

        {/* ======================================================================= */}
        {/* TAB 2: ABSTRACT */}
        {/* ======================================================================= */}
        {activeTab === 'abstract' && (
          <div className="space-y-2 text-[11.5px]">
            <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider block">
              Paper Abstract
            </span>
            {document.abstract ? (
              <div className="bg-zinc-950/80 border border-zinc-800 rounded p-2.5 text-zinc-300 leading-relaxed whitespace-pre-line text-[11.5px]">
                {document.abstract}
              </div>
            ) : (
              <div className="bg-zinc-950/40 border border-dashed border-zinc-800 rounded p-4 text-center text-zinc-500">
                <FileText className="h-5 w-5 text-zinc-600 mx-auto mb-1 stroke-[1.5]" />
                <p>No abstract found in this document.</p>
                <button
                  type="button"
                  onClick={handleAutoEnrich}
                  className="mt-2 text-[10.5px] text-zinc-300 hover:text-zinc-100 hover:underline cursor-pointer"
                >
                  Lookup via CrossRef / arXiv
                </button>
              </div>
            )}
          </div>
        )}

        {/* ======================================================================= */}
        {/* TAB 3: CITE (APA, IEEE, BibTeX) */}
        {/* ======================================================================= */}
        {activeTab === 'cite' && (
          <div className="space-y-3 text-[11.5px]">
            <p className="text-zinc-400 text-[11px]">
              One-click citation formats for publications and Overleaf:
            </p>

            {loadingCitations ? (
              <div className="text-center py-6 text-zinc-500 text-xs">Loading citation styles...</div>
            ) : citations ? (
              <div className="space-y-2.5">
                {/* APA 7th */}
                <div className="bg-zinc-950 border border-zinc-800 rounded p-2">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-zinc-300 text-[10.5px]">APA 7th</span>
                    <button
                      type="button"
                      onClick={() => handleCopyCitation('apa', citations.apa)}
                      className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      {copiedFormat === 'apa' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedFormat === 'apa' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <p className="text-zinc-300 text-[11px] leading-relaxed font-mono bg-zinc-900/60 p-1.5 rounded">
                    {citations.apa}
                  </p>
                </div>

                {/* IEEE */}
                <div className="bg-zinc-950 border border-zinc-800 rounded p-2">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-zinc-300 text-[10.5px]">IEEE</span>
                    <button
                      type="button"
                      onClick={() => handleCopyCitation('ieee', citations.ieee)}
                      className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      {copiedFormat === 'ieee' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedFormat === 'ieee' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <p className="text-zinc-300 text-[11px] leading-relaxed font-mono bg-zinc-900/60 p-1.5 rounded">
                    {citations.ieee}
                  </p>
                </div>

                {/* BibTeX */}
                <div className="bg-zinc-950 border border-zinc-800 rounded p-2">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-zinc-300 text-[10.5px]">BibTeX (Overleaf)</span>
                    <button
                      type="button"
                      onClick={() => handleCopyCitation('bibtex', citations.bibtex)}
                      className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      {copiedFormat === 'bibtex' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedFormat === 'bibtex' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <pre className="text-zinc-300 text-[10px] font-mono bg-zinc-900/60 p-1.5 rounded overflow-x-auto whitespace-pre">
                    {citations.bibtex}
                  </pre>
                </div>
              </div>
            ) : null}
          </div>
        )}

        {/* ======================================================================= */}
        {/* TAB 4: NOTES */}
        {/* ======================================================================= */}
        {activeTab === 'notes' && (
          <div className="space-y-2 text-[11.5px]">
            <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider block">
              Research Notes
            </span>
            <textarea
              rows={8}
              value={formData.notes}
              onChange={(e) => handleInputChange('notes', e.target.value)}
              placeholder="Record your observations, takeaways, and methodology notes for this paper..."
              className="w-full bg-zinc-950 border border-zinc-800 rounded p-2 text-zinc-200 focus:outline-none focus:border-zinc-700 text-xs resize-none leading-relaxed"
            />
            <button
              type="button"
              onClick={handleSaveMetadata}
              disabled={isSaving}
              className="w-full flex items-center justify-center gap-1.5 py-1 px-3 bg-zinc-800 hover:bg-zinc-750 text-zinc-200 border border-zinc-700/60 rounded text-xs font-medium transition-colors cursor-pointer"
            >
              <Save className="h-3.5 w-3.5 text-zinc-300" />
              <span>{isSaving ? 'Saving...' : 'Save Notes'}</span>
            </button>
          </div>
        )}

        {/* ======================================================================= */}
        {/* TAB 5: SUMMARY (TL;DR) */}
        {/* ======================================================================= */}
        {activeTab === 'ai_summary' && (
          <div className="space-y-2 text-[11.5px]">
            <div className="flex items-center justify-between gap-2 text-zinc-200 font-semibold text-xs">
              <div className="flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-zinc-300" />
                <span>Executive Summary</span>
              </div>
              {!isGeneratingSummary && (
                <button
                  type="button"
                  onClick={() => handleGenerateSummary(Boolean(document.summary_cache))}
                  className="flex items-center gap-1 text-[11px] font-medium text-zinc-300 hover:text-zinc-100 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 transition-colors cursor-pointer"
                  title={document.summary_cache ? 'Regenerate summary' : 'Generate summary'}
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>{document.summary_cache ? 'Refresh' : 'Generate Summary'}</span>
                </button>
              )}
            </div>

            {document.summary_cache ? (
              <div className="bg-zinc-950/80 border border-zinc-800 rounded p-3 text-zinc-300 leading-relaxed text-[12px] space-y-2">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    h1: ({ children }) => (
                      <h3 className="text-xs font-semibold text-zinc-100 pt-1">{children}</h3>
                    ),
                    h2: ({ children }) => (
                      <h4 className="text-xs font-semibold text-zinc-100 pt-2 first:pt-0">{children}</h4>
                    ),
                    h3: ({ children }) => (
                      <h5 className="text-[11.5px] font-semibold text-zinc-200 pt-1">{children}</h5>
                    ),
                    p: ({ children }) => (
                      <p className="text-[11.5px] text-zinc-300 leading-relaxed">{children}</p>
                    ),
                    ul: ({ children }) => (
                      <ul className="list-disc pl-4 space-y-1 text-[11.5px] text-zinc-300">{children}</ul>
                    ),
                    ol: ({ children }) => (
                      <ol className="list-decimal pl-4 space-y-1 text-[11.5px] text-zinc-300">{children}</ol>
                    ),
                    strong: ({ children }) => (
                      <strong className="font-semibold text-zinc-100">{children}</strong>
                    ),
                  }}
                >
                  {stripSummaryCitations(document.summary_cache)}
                </ReactMarkdown>
              </div>
            ) : isGeneratingSummary ? (
              <div className="bg-zinc-950/40 border border-dashed border-zinc-800 rounded p-4 text-center text-zinc-400">
                <RefreshCw className="h-4 w-4 text-zinc-400 mx-auto mb-1.5 animate-spin" />
                <p>Generating summary...</p>
              </div>
            ) : (
              <div className="bg-zinc-950/40 border border-dashed border-zinc-800 rounded p-4 text-center text-zinc-500">
                <FileText className="h-5 w-5 text-zinc-600 mx-auto mb-1 stroke-[1.5]" />
                <p>{summaryError || 'No summary generated yet.'}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
