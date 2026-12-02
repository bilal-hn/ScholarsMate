import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  BookOpen,
  X,
  CheckSquare,
  Square,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Plus,
  Trash2,
  FileCode,
  FileText,
  Layers,
  AlertCircle,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeRaw from 'rehype-raw';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import ChessPieceLoader from '../common/ChessPieceLoader';
import { formatCitations, preprocessTables } from '../../utils/exportMonographPdf';
import {
  exportLiteratureReviewPdfAPI,
  exportLiteratureReviewZipAPI,
  fetchLiteratureReviewPdfBlobAPI,
  getSavedBYOKConfig,
  DEFAULT_SERVER_MODELS,
} from '../../services/api';

const DEFAULT_HEADINGS = [
  'Introduction & Background',
  'Methodological Comparison',
  'Key Findings & Analysis',
  'Critical Gaps & Limitations',
  'Conclusion & Future Directions',
];

const buildInitialSections = () =>
  DEFAULT_HEADINGS.map((title, idx) => ({
    id: `section-${idx}`,
    title,
    isSub: false,
  }));

export default function LiteratureReviewModal({
  isOpen,
  onClose,
  documents = [],
  selectedDocs = [],
  availableModels = [],
  currentModel,
  onModelChange = null,
  customKeys,
  sessionId = null,
  onGenerateReview,
  initialMonograph = null,
  onReviewGenerated = null,
  onSaveMonograph = null,
  mode = 'modal', // 'modal' (fullscreen overlay) | 'panel' (inline right panel)
  isFullscreen = false,
  onToggleFullscreen = null,
}) {
  const printDocumentRef = useRef(null);

  const normalizedDocList = useMemo(() => {
    return (documents || []).map((d) => (typeof d === 'string' ? d : d?.doc_name || '')).filter(Boolean);
  }, [documents]);

  const normalizedSelected = useMemo(() => {
    return (selectedDocs || []).map((d) => (typeof d === 'string' ? d : d?.doc_name || '')).filter(Boolean);
  }, [selectedDocs]);

  const modelOptions = useMemo(() => {
    if (availableModels && availableModels.length > 0) return availableModels;
    const saved = getSavedBYOKConfig().discoveredModels;
    return saved && saved.length > 0 ? saved : DEFAULT_SERVER_MODELS;
  }, [availableModels]);

  const [activePapers, setActivePapers] = useState(() =>
    normalizedSelected.length > 0 ? normalizedSelected : normalizedDocList
  );
  const [selectedModel, setSelectedModel] = useState(
    () => currentModel || modelOptions[0]?.id || DEFAULT_SERVER_MODELS[0].id
  );
  const [researchFocus, setResearchFocus] = useState('');
  const [sections, setSections] = useState(buildInitialSections);
  const [openAddMenuIdx, setOpenAddMenuIdx] = useState(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [currentStage, setCurrentStage] = useState('');
  const [progressPercent, setProgressPercent] = useState(0);
  const [monograph, setMonograph] = useState(() => initialMonograph || null);
  const [docDisplayMode, setDocDisplayMode] = useState('pdf'); // 'pdf' (compiled XeTeX vector PDF) | 'web' (HTML reader)
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState(null);
  const [isCompilingPreview, setIsCompilingPreview] = useState(false);
  const [previewCompileError, setPreviewCompileError] = useState(null);
  const synthesisAbortRef = useRef(null);

  useEffect(() => {
    return () => {
      synthesisAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (currentModel) {
      setSelectedModel(currentModel);
    }
  }, [currentModel]);

  useEffect(() => {
    if (initialMonograph !== undefined) {
      setMonograph(initialMonograph);
    }
  }, [initialMonograph]);

  // Automatically compile or fetch the XeTeX vector PDF for in-panel preview whenever monograph is ready
  useEffect(() => {
    let active = true;
    let objectUrl = null;
    if (monograph && monograph.sections && monograph.sections.length > 0) {
      setIsCompilingPreview(true);
      setPreviewCompileError(null);
      fetchLiteratureReviewPdfBlobAPI(monograph)
        .then((blob) => {
          objectUrl = URL.createObjectURL(blob);
          if (active) {
            setPdfPreviewUrl(objectUrl);
          } else {
            URL.revokeObjectURL(objectUrl);
            objectUrl = null;
          }
        })
        .catch((err) => {
          if (active) {
            console.error('Failed to compile XeTeX PDF for preview:', err);
            setPreviewCompileError(err.response?.data?.detail || err.message || 'XeTeX Compilation error');
          }
        })
        .finally(() => {
          if (active) setIsCompilingPreview(false);
        });
    } else {
      setPdfPreviewUrl(null);
      setPreviewCompileError(null);
    }
    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [monograph]);

  // Keep papers synced if documents load after mount
  useEffect(() => {
    if (activePapers.length === 0 && normalizedDocList.length > 0) {
      setActivePapers(normalizedDocList);
    }
  }, [normalizedDocList]);

  // Handle ESC key to minimize fullscreen or close panel
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (openAddMenuIdx !== null) {
          setOpenAddMenuIdx(null);
          return;
        }
        if (isFullscreen && onToggleFullscreen) {
          onToggleFullscreen();
        } else if (onClose) {
          onClose();
        }
      }
    };
    const handleMouseDown = (e) => {
      if (openAddMenuIdx !== null && !e.target.closest?.('[data-heading-add-menu]')) {
        setOpenAddMenuIdx(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handleMouseDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleMouseDown);
    };
  }, [isOpen, isFullscreen, onToggleFullscreen, onClose, openAddMenuIdx]);

  if (!isOpen) return null;

  const togglePaper = (docName) => {
    setActivePapers((prev) =>
      prev.includes(docName) ? prev.filter((d) => d !== docName) : [...prev, docName]
    );
  };

  const handleSelectAllPapers = () => {
    setActivePapers([...normalizedDocList]);
  };

  const handleClearPapers = () => {
    setActivePapers([]);
  };

  const handleNewReview = () => {
    synthesisAbortRef.current?.abort();
    setMonograph(null);
    setPdfPreviewUrl(null);
  };

  const handleDownloadPDF = async () => {
    if (!monograph || isExporting) return;
    setIsExporting(true);
    try {
      // 1. Compile crisp vector XeTeX PDF via backend Tectonic
      await exportLiteratureReviewPdfAPI(monograph);
    } catch (err) {
      console.error('XeTeX PDF download failed:', err);
      alert('Failed to compile publication-grade XeTeX PDF: ' + (err.response?.data?.detail || err.message));
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadZip = async () => {
    if (!monograph || isExportingZip) return;
    setIsExportingZip(true);
    try {
      await exportLiteratureReviewZipAPI(monograph);
    } catch (err) {
      console.error('LaTeX zip download failed:', err);
      alert('Failed to package LaTeX project: ' + (err.message || 'Server error'));
    } finally {
      setIsExportingZip(false);
    }
  };

  const insertAfterParentBranch = (parentIndex, isSub) => {
    setSections((prev) => {
      let insertAt = parentIndex + 1;
      while (insertAt < prev.length && prev[insertAt].isSub) {
        insertAt += 1;
      }
      const next = [...prev];
      next.splice(insertAt, 0, {
        id: `${isSub ? 'sub' : 'main'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: '',
        isSub,
      });
      return next;
    });
    setOpenAddMenuIdx(null);
  };

  const handleRemoveSection = (index) => {
    setSections((prev) => {
      const target = prev[index];
      if (!target) return prev;
      if (target.isSub) {
        return prev.filter((_, idx) => idx !== index);
      }
      const mainCount = prev.filter((s) => !s.isSub).length;
      if (mainCount <= 1) return prev;
      let endIdx = index + 1;
      while (endIdx < prev.length && prev[endIdx].isSub) {
        endIdx += 1;
      }
      return [...prev.slice(0, index), ...prev.slice(endIdx)];
    });
    setOpenAddMenuIdx(null);
  };

  const handleUpdateSectionTitle = (index, value) => {
    setSections((prev) =>
      prev.map((sec, idx) => (idx === index ? { ...sec, title: value } : sec))
    );
  };

  const handleStartSynthesis = async () => {
    if (activePapers.length === 0 || isGenerating) return;
    synthesisAbortRef.current?.abort();
    const controller = new AbortController();
    synthesisAbortRef.current = controller;
    const originSessionId = sessionId;

    setIsGenerating(true);
    setProgressPercent(4);
    setCurrentStage('Organizing sections and source excerpts...');

    try {
      const structuredSections = [];
      for (const item of sections) {
        const cleanTitle = item.title.trim();
        if (!cleanTitle) continue;
        if (!item.isSub) {
          structuredSections.push({ title: cleanTitle, subheadings: [] });
        } else if (structuredSections.length > 0) {
          structuredSections[structuredSections.length - 1].subheadings.push(cleanTitle);
        }
      }

      const payload = {
        doc_names: activePapers,
        research_focus: researchFocus.trim(),
        depth: 'detailed',
        model_name: selectedModel || currentModel,
        custom_keys: customKeys,
        custom_headings:
          structuredSections.length > 0
            ? structuredSections
            : DEFAULT_HEADINGS.map((t) => ({ title: t, subheadings: [] })),
        session_id: originSessionId,
        signal: controller.signal,
        onProgress: ({ percent, stage }) => {
          if (controller.signal.aborted) return;
          if (typeof percent === 'number') setProgressPercent(percent);
          if (stage) setCurrentStage(stage);
        },
      };

      const data = await onGenerateReview(payload);
      if (controller.signal.aborted) return;
      setProgressPercent(100);
      setMonograph(data);
      if (onReviewGenerated) {
        onReviewGenerated(data, originSessionId);
      }
      if (onSaveMonograph) {
        onSaveMonograph(data, originSessionId);
      }
    } catch (err) {
      if (err.name === 'AbortError' || err.name === 'CanceledError' || controller.signal.aborted) {
        return;
      }
      alert(`Synthesis Failed: ${err.message || 'Error generating review.'}`);
    } finally {
      if (synthesisAbortRef.current === controller) {
        synthesisAbortRef.current = null;
      }
      setIsGenerating(false);
      setCurrentStage('');
      setProgressPercent(0);
    }
  };

  const isPanel = mode === 'panel';
  const synthesizedDate = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  // Determine which mutually exclusive view to display:
  // 1. 'loading' when generating
  // 2. 'monograph' when monograph data is loaded and not generating
  // 3. 'config' when initial empty/configuration state
  const viewMode = isGenerating ? 'loading' : monograph ? 'monograph' : 'config';

  const innerContent = (
    <div className="h-full w-full flex flex-col overflow-hidden bg-zinc-950">
      {/* ── Top Header Bar ── */}
      <div className={`px-3 py-2 border-b border-zinc-800 flex items-center justify-between gap-2 shrink-0 ${isPanel ? 'bg-zinc-950' : 'bg-zinc-900/60'}`}>
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <BookOpen className="h-4 w-4 text-amber-400 shrink-0" />
          <span
            className="text-xs font-semibold text-zinc-100 truncate"
            title={viewMode === 'monograph' ? (monograph.title || 'Literature Review') : 'Literature Review Studio'}
          >
            {viewMode === 'monograph' ? (monograph.title || 'Literature Review') : 'Literature Review Studio'}
          </span>
        </div>

        {/* Window Controls */}
        <div className="flex items-center gap-1 shrink-0">
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="h-7 w-7 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              title={isFullscreen ? 'Restore split panel (Esc)' : 'Enlarge to fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="h-7 w-7 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            title="Close Literature Review (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Monograph Actions Toolbar (wraps cleanly at any panel width without clipping) */}
      {viewMode === 'monograph' && (
        <div className="px-3 py-1.5 border-b border-zinc-800/80 bg-zinc-950 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center bg-zinc-900 border border-zinc-800 rounded-lg p-0.5 text-[11px] shrink-0">
            <button
              type="button"
              onClick={() => setDocDisplayMode('pdf')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                docDisplayMode === 'pdf'
                  ? 'bg-amber-400 text-zinc-950 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200 font-medium'
              }`}
              title="View compiled PDF"
            >
              <FileText className="h-3 w-3" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={() => setDocDisplayMode('web')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                docDisplayMode === 'web'
                  ? 'bg-amber-400 text-zinc-950 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200 font-medium'
              }`}
              title="View interactive web reader"
            >
              <Layers className="h-3 w-3" />
              <span>Reader</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleNewReview}
              className="flex items-center gap-1 px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              title="Create a new review"
            >
              <Plus className="h-3 w-3 text-amber-400" />
              <span>New Review</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadPDF}
              disabled={isExporting}
              className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Download PDF"
            >
              {isExporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
              <span>{isExporting ? 'Downloading…' : 'Download PDF'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadZip}
              disabled={isExportingZip}
              className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Download LaTeX Project (.zip)"
            >
              {isExportingZip ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileCode className="h-3 w-3 text-emerald-400" />}
              <span>{isExportingZip ? 'Packaging…' : 'LaTeX (.zip)'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ── Mutually Exclusive View Content ── */}
      <div className="flex-1 overflow-hidden flex flex-col">
        {/* ============================================================== */}
        {/* VIEW 1: LOADING SCREEN                                        */}
        {/* ============================================================== */}
        {viewMode === 'loading' && (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 max-w-md mx-auto w-full space-y-4">
            <ChessPieceLoader size="lg" />
            <div className="w-full space-y-1.5">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <h3 className="text-sm font-semibold text-zinc-100">Generating Literature Review</h3>
                <span className="font-mono tabular-nums text-zinc-300">{Math.round(progressPercent)}%</span>
              </div>
              <p className="text-xs text-zinc-400 text-left min-h-[1rem]">
                {currentStage || 'Drafting sections...'}
              </p>
            </div>
            <div className="w-full bg-zinc-900 rounded-full h-1.5 overflow-hidden border border-zinc-800">
              <div
                className="bg-amber-400 h-full rounded-full transition-all duration-300 ease-out"
                style={{ width: `${Math.max(4, Math.min(100, progressPercent))}%` }}
              />
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* VIEW 2: MONOGRAPH DOCUMENT (PDF Preview & Web Reader)          */}
        {/* ============================================================== */}
        {viewMode === 'monograph' && monograph && (
          docDisplayMode === 'pdf' ? (
            <div className="flex-1 w-full h-full bg-zinc-950 flex flex-col overflow-hidden relative">
              {isCompilingPreview && !pdfPreviewUrl && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-zinc-950/90 text-center p-6 space-y-3">
                  <ChessPieceLoader size="md" />
                  <h4 className="text-sm font-medium text-zinc-200">Loading PDF...</h4>
                </div>
              )}

              {previewCompileError && !pdfPreviewUrl && (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center max-w-md mx-auto space-y-4 animate-in fade-in duration-200">
                  <div className="h-12 w-12 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400">
                    <AlertCircle className="h-6 w-6" />
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-zinc-100">XeTeX Compilation Notice</h4>
                    <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">{previewCompileError}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDocDisplayMode('web')}
                    className="px-3.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
                  >
                    Switch to Web Reader
                  </button>
                </div>
              )}

              {pdfPreviewUrl && (
                <iframe
                  src={pdfPreviewUrl}
                  title="XeTeX Compiled Monograph PDF"
                  className="w-full h-full border-0 bg-zinc-900"
                />
              )}
            </div>
          ) : (
          <div className={`flex-1 overflow-y-auto ${isPanel ? 'p-3 md:p-6' : 'p-8'} bg-zinc-900/30`}>
            <div
              ref={printDocumentRef}
              className={`mx-auto w-full h-fit ${isPanel ? 'max-w-2xl px-6 py-8' : 'max-w-3xl p-12 md:p-16'} bg-white text-black shadow-2xl rounded-sm leading-relaxed`}
              style={{
                minHeight: '1100px',
                fontFamily: '"Latin Modern Roman", "Computer Modern", "Times New Roman", Times, "Nimbus Roman No9 L", serif',
                color: '#000000',
              }}
            >
              {/* Header */}
              <div className="pdf-section pb-6 mb-6 text-center">
                <h1 className="text-2xl md:text-3xl font-bold text-black leading-tight mb-3 tracking-normal">
                  {monograph.title}
                </h1>
                <div className="text-xs text-zinc-700 flex items-center justify-center gap-2 mt-2">
                  <span>{synthesizedDate}</span>
                  <span>•</span>
                  <span>{(monograph.doc_names || activePapers).length} Referenced Works</span>
                </div>
                <div className="w-16 h-[0.75px] bg-black mx-auto mt-4"></div>
              </div>

              {/* Abstract Block */}
              {(monograph.abstract || monograph.research_focus) && (
                <div className="pdf-section my-6 px-8 md:px-12 text-justify avoid-break">
                  <div className="text-center font-bold tracking-[0.2em] text-[9.5pt] uppercase mb-2.5 text-black">
                    Abstract
                  </div>
                  {monograph.abstract && (
                    <p className="text-[9.5pt] italic text-black leading-relaxed mb-3">
                      {monograph.abstract}
                    </p>
                  )}
                  {monograph.research_focus && (
                    <div className="text-[9pt] text-black pt-1">
                      <span className="font-bold not-italic">Keywords &amp; Focus Directive: </span>
                      <span className="italic">{monograph.research_focus}</span>
                    </div>
                  )}
                </div>
              )}

              <hr className="my-6 border-black/40" />

              {/* LaTeX Table of Contents (Contents) */}
              <div className="pdf-section my-8 avoid-break">
                <div className="text-[12pt] font-bold text-black uppercase tracking-wider mb-4 border-b border-black pb-1">
                  Contents
                </div>
                <div className="space-y-1.5 text-[9.5pt] text-black">
                  {monograph.sections?.map((sec, i) => (
                    <div key={i} className="latex-toc-entry flex items-baseline justify-between py-0.5">
                      <span className="font-bold mr-2 w-5 shrink-0">{sec.section_number || i + 1}</span>
                      <span className="shrink-0">{sec.title || sections[i]?.title}</span>
                      <span className="latex-toc-dots flex-1 mx-2 border-b border-dotted border-black h-0 self-center"></span>
                      <span className="shrink-0 tabular-nums">{i + 1}</span>
                    </div>
                  ))}
                  {monograph.matrix_table && (
                    <div className="latex-toc-entry flex items-baseline justify-between py-0.5 pl-6">
                      <span className="italic shrink-0">Table 1: Systematic Comparative Matrix</span>
                      <span className="latex-toc-dots flex-1 mx-2 border-b border-dotted border-black h-0 self-center"></span>
                      <span className="shrink-0 tabular-nums">3</span>
                    </div>
                  )}
                  {monograph.conclusion && (
                    <div className="latex-toc-entry flex items-baseline justify-between py-0.5">
                      <span className="font-bold mr-2 w-5 shrink-0">{(monograph.sections?.length || 5) + 1}</span>
                      <span className="shrink-0">Integrative Conclusion &amp; Strategic Roadmap</span>
                      <span className="latex-toc-dots flex-1 mx-2 border-b border-dotted border-black h-0 self-center"></span>
                      <span className="shrink-0 tabular-nums">{(monograph.sections?.length || 5) + 1}</span>
                    </div>
                  )}
                  <div className="latex-toc-entry flex items-baseline justify-between py-0.5">
                    <span className="font-bold mr-2 w-5 shrink-0"></span>
                    <span className="font-bold shrink-0">References &amp; Primary Document Catalog</span>
                    <span className="latex-toc-dots flex-1 mx-2 border-b border-dotted border-black h-0 self-center"></span>
                    <span className="shrink-0 tabular-nums">{(monograph.sections?.length || 5) + 2}</span>
                  </div>
                </div>
              </div>

              <hr className="my-8 border-black/40" />

              {/* Core sections */}
              {monograph.sections?.map((sec, idx) => (
                <div key={idx} className="pdf-section my-8">
                  <h2 className="text-[13pt] font-bold text-black tracking-tight mt-8 mb-3 flex items-baseline gap-2.5">
                    <span>{sec.section_number || idx + 1}.</span>
                    <span>{sec.title || sections[idx]?.title}</span>
                  </h2>
                  <div className="text-justify leading-relaxed text-black space-y-3">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkMath]}
                      rehypePlugins={[rehypeRaw, rehypeKatex]}
                      components={{
                        h3: ({ children }) => (
                          <h3 className="text-[12pt] font-bold text-black mt-6 mb-2 border-b border-black/15 pb-0.5 tracking-tight">
                            {children}
                          </h3>
                        ),
                        h4: ({ children }) => (
                          <h4 className="text-[10.5pt] font-bold italic text-black mt-4 mb-1">
                            {children}
                          </h4>
                        ),
                        p: ({ children }) => (
                          <p className="mb-3.5 text-justify leading-relaxed text-[10pt] text-black">
                            {children}
                          </p>
                        ),
                        blockquote: ({ children }) => (
                          <blockquote className="border-l-2 border-black pl-4 italic text-black my-3 text-[9.5pt]">
                            {children}
                          </blockquote>
                        ),
                        hr: () => <hr className="my-6 border-black/30" />,
                      }}
                    >
                      {formatCitations(preprocessTables(sec.content), monograph.doc_names || activePapers)}
                    </ReactMarkdown>
                  </div>

                  {/* Methodological matrix after section 2 */}
                  {idx === 1 && monograph.matrix_table && (
                    <div className="pdf-section my-8 avoid-break">
                      <div
                        dangerouslySetInnerHTML={{
                          __html: preprocessTables(formatCitations(monograph.matrix_table, monograph.doc_names || activePapers)),
                        }}
                      />
                    </div>
                  )}
                </div>
              ))}

              <hr className="my-8 border-black/40" />

              {/* Conclusion */}
              {monograph.conclusion && (
                <div className="pdf-section my-8">
                  <h2 className="text-[13pt] font-bold text-black tracking-tight mt-8 mb-3 flex items-baseline gap-2.5">
                    <span>{(monograph.sections?.length || 5) + 1}.</span>
                    <span>Integrative Conclusion &amp; Strategic Roadmap</span>
                  </h2>
                  <div className="text-justify leading-relaxed text-black space-y-3">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkMath]}
                      rehypePlugins={[rehypeRaw, rehypeKatex]}
                      components={{
                        h3: ({ children }) => (
                          <h3 className="text-[11pt] font-bold text-black mt-5 mb-2">
                            {children}
                          </h3>
                        ),
                        p: ({ children }) => (
                          <p className="mb-3.5 text-justify leading-relaxed text-[10pt] text-black">
                            {children}
                          </p>
                        ),
                      }}
                    >
                      {formatCitations(monograph.conclusion, monograph.doc_names || activePapers)}
                    </ReactMarkdown>
                  </div>
                </div>
              )}

              <hr className="my-8 border-black/40" />

              {/* References (\begin{thebibliography}) */}
              <div className="pdf-section my-8 avoid-break">
                <h2 className="text-[13pt] font-bold text-black tracking-tight mb-4">
                  References
                </h2>
                <div className="space-y-2.5 text-[9pt] text-black">
                  {(monograph.doc_names || activePapers).map((doc, i) => {
                    const rawMeta = monograph.papers_metadata;
                    const meta = Array.isArray(rawMeta)
                      ? rawMeta.find((m) => m?.doc_name === doc) || {}
                      : (rawMeta && typeof rawMeta === 'object' ? rawMeta[doc] : null) || {};
                    const cleanDoc = doc.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
                    const displayTitle = meta.title || cleanDoc;
                    const displayAuthors = meta.authors ? `${meta.authors}. ` : '';
                    const displayVenue = meta.venue ? `${meta.venue}, ` : '';
                    const displayYear = meta.year || '';
                    return (
                      <div key={i} className="latex-bib-entry flex items-start gap-2.5 leading-relaxed">
                        <span className="font-bold shrink-0 font-mono">[{i + 1}]</span>
                        <div>
                          {displayAuthors}
                          <span className="font-semibold text-black">{displayTitle}</span>
                          {(displayVenue || displayYear) && (
                            <span className="italic text-zinc-900">. {displayVenue}{displayYear}</span>
                          )}
                          .
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
          )
        )}

        {/* ============================================================== */}
        {/* VIEW 3: CONFIGURATION FORM (SINGLE FULL-WIDTH PANEL)           */}
        {/* ============================================================== */}
        {viewMode === 'config' && (
          <div className="flex-1 overflow-y-auto p-4 md:p-6">
            <div className="max-w-2xl mx-auto space-y-5">
              {/* Header Note */}
              <div className="pb-3 border-b border-zinc-800">
                <h2 className="text-sm font-semibold text-zinc-100">
                  New literature review
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Select papers from your workspace and customize the section structure.
                </p>
              </div>

              {/* Section 1: Papers */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-zinc-200">Documents</span>
                    <span className="text-xs text-zinc-500 font-mono tabular-nums">
                      {activePapers.length}/{normalizedDocList.length}
                    </span>
                  </div>
                  {normalizedDocList.length > 0 && (
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={handleSelectAllPapers}
                        className="text-zinc-300 hover:text-white font-medium transition-colors cursor-pointer"
                      >
                        Select all
                      </button>
                      <span className="text-zinc-700">·</span>
                      <button
                        type="button"
                        onClick={handleClearPapers}
                        className="text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {normalizedDocList.length === 0 ? (
                    <div className="p-4 text-center border border-dashed border-zinc-800 rounded-xl bg-zinc-900/20">
                      <p className="text-xs text-zinc-400">No documents in this chat or workspace.</p>
                      <p className="text-xs text-zinc-500 mt-0.5">Upload PDFs to generate a review.</p>
                    </div>
                  ) : (
                    normalizedDocList.map((docName, idx) => {
                      const selected = activePapers.includes(docName);
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => togglePaper(docName)}
                          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-left transition-colors cursor-pointer border ${
                            selected
                              ? 'bg-zinc-900 border-zinc-600 text-zinc-100 font-medium'
                              : 'bg-zinc-950 hover:bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {selected ? (
                            <CheckSquare className="h-4 w-4 text-zinc-200 shrink-0" />
                          ) : (
                            <Square className="h-4 w-4 text-zinc-600 shrink-0" />
                          )}
                          <span className="truncate">{docName}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Section 2: Model Selection */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-zinc-200 block">
                  Model
                </label>
                <select
                  value={selectedModel}
                  onChange={(e) => {
                    setSelectedModel(e.target.value);
                    if (onModelChange) onModelChange(e.target.value);
                  }}
                  className="w-full bg-zinc-900 border border-zinc-800 focus:border-zinc-600 rounded-lg px-3 py-2 text-xs text-zinc-200 focus:outline-none transition-colors cursor-pointer"
                >
                  {modelOptions.map((m) => (
                    <option key={m.id} value={m.id} className="bg-zinc-900 text-zinc-200">
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
              </div>

              {/* Section 3: Research Focus */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-zinc-200 block">
                  Focus <span className="text-zinc-500 font-normal">(optional)</span>
                </label>
                <textarea
                  rows={2}
                  value={researchFocus}
                  onChange={(e) => setResearchFocus(e.target.value)}
                  placeholder="Specific angle, comparison criteria, or question to emphasize"
                  className="w-full bg-zinc-900 border border-zinc-800 focus:border-zinc-600 rounded-lg px-3 py-2 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none transition-colors resize-none leading-relaxed"
                />
              </div>

              {/* Section 4: Headings */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-200">Sections</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSections(buildInitialSections());
                      setOpenAddMenuIdx(null);
                    }}
                    className="flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
                    title="Reset to default sections"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {(() => {
                    let mainNum = 0;
                    let subNum = 0;
                    const mainCount = sections.filter((s) => !s.isSub).length;
                    return sections.map((sec, idx) => {
                      if (!sec.isSub) {
                        mainNum += 1;
                        subNum = 0;
                      } else {
                        subNum += 1;
                      }
                      const label = sec.isSub ? `${mainNum}.${subNum}` : `${mainNum}.`;
                      return (
                        <div
                          key={sec.id}
                          className={`flex items-center gap-2 ${sec.isSub ? 'pl-6' : ''}`}
                        >
                          <span className="text-xs font-mono text-zinc-500 w-7 shrink-0 tabular-nums">
                            {label}
                          </span>
                          <input
                            type="text"
                            autoFocus={!sec.title}
                            value={sec.title}
                            placeholder={sec.isSub ? 'Opening sub-heading title...' : 'Main section title...'}
                            onChange={(e) => handleUpdateSectionTitle(idx, e.target.value)}
                            className="flex-1 text-xs bg-zinc-900 border border-zinc-800 focus:border-zinc-600 rounded-lg px-3 py-2 text-zinc-200 placeholder:text-zinc-600 focus:outline-none transition-colors"
                          />
                          {!sec.isSub && (
                            <div className="relative shrink-0" data-heading-add-menu>
                              <button
                                type="button"
                                onClick={() => setOpenAddMenuIdx((cur) => (cur === idx ? null : idx))}
                                className="h-8 w-8 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-zinc-100 flex items-center justify-center transition-colors cursor-pointer"
                                title="Add main heading or sub-heading"
                                aria-label="Add heading option"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                              {openAddMenuIdx === idx && (
                                <div className="absolute right-0 top-full mt-1 w-44 rounded-lg bg-zinc-900 border border-zinc-700 shadow-xl py-1 z-30">
                                  <button
                                    type="button"
                                    onClick={() => insertAfterParentBranch(idx, false)}
                                    className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
                                  >
                                    Add main heading
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => insertAfterParentBranch(idx, true)}
                                    className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
                                  >
                                    Add sub-heading
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                          {(sec.isSub || mainCount > 1) && (
                            <button
                              type="button"
                              onClick={() => handleRemoveSection(idx)}
                              className="h-8 w-8 rounded-lg bg-zinc-900 hover:bg-rose-950/50 border border-zinc-800 hover:border-rose-900/60 text-zinc-400 hover:text-rose-400 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                              title={sec.isSub ? 'Remove sub-heading' : 'Remove main heading'}
                              aria-label={sec.isSub ? 'Remove sub-heading' : 'Remove main heading'}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>

              {/* Generate Button */}
              <div className="pt-2 pb-6">
                <button
                  type="button"
                  onClick={handleStartSynthesis}
                  disabled={isGenerating || activePapers.length === 0}
                  className={`w-full py-3 rounded-xl font-semibold text-xs flex items-center justify-center gap-2 shadow-lg transition-all ${
                    isGenerating || activePapers.length === 0
                      ? 'bg-zinc-900 text-zinc-500 border border-zinc-800 cursor-not-allowed'
                      : 'bg-amber-400 hover:bg-amber-300 text-zinc-950 shadow-amber-500/10 cursor-pointer hover:scale-[1.01] active:scale-[0.99]'
                  }`}
                >
                  <BookOpen className="h-4 w-4" />
                  <span>Generate Literature Review</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  // Panel mode: inline right-panel
  if (isPanel) {
    return (
      <div className="h-full w-full flex flex-col bg-zinc-950 overflow-hidden animate-in slide-in-from-right-5 duration-200">
        {innerContent}
      </div>
    );
  }

  // Modal mode: fullscreen overlay
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl w-full max-w-4xl h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {innerContent}
      </div>
    </div>
  );
}
