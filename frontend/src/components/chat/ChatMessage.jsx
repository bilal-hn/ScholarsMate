import React, { useState, useRef, useMemo, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  User,
  FileText,
  Brain,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Copy,
  FilePlus2,
  Check,
  Layers,
  Sparkles,
  Zap,
  ExternalLink,
  Image,
  BookOpen,
  Download,
  Loader2,
  FileCode,
  Pencil,
  RefreshCw,
  ThumbsUp,
  ThumbsDown,
  ChevronLeft,
  X,
} from 'lucide-react';
import { exportLiteratureReviewPdfAPI, exportLiteratureReviewZipAPI, setMessageFeedback } from '../../services/api';

// True when focus fell to the page (its control unmounted), not when the user moved it elsewhere.
const focusIsLost = () => !document.activeElement || document.activeElement === document.body;

const ACTION_BTN =
  'flex items-center justify-center gap-1 min-h-[24px] min-w-[24px] px-1.5 py-0.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-zinc-500';

const FEEDBACK_REASONS = [
  { id: 'hallucinated_citation', label: 'Made-up citation' },
  { id: 'wrong_page', label: 'Wrong page' },
  { id: 'misquoted', label: 'Misquoted' },
  { id: 'other', label: 'Other' },
];

/**
 * Interactive inline citation badge matching ChatGPT style with hover card popover and click-to-open split PDF viewer.
 */
function InlineCitationBadge({ docName, pageNumber, sources = [], onSelectCitation }) {
  const [isHovered, setIsHovered] = useState(false);

  // Resolve matching source document name from message sources if available
  const resolvedDoc = (() => {
    if (!docName) return 'sample.pdf';
    let target = docName.trim();

    if (sources && sources.length > 0) {
      const cleanLower = target.toLowerCase().replace(/\.pdf$/i, '');
      const found = sources.find((s) => {
        const sName = s.doc_name.toLowerCase();
        const sStem = sName.replace(/\.pdf$/i, '');
        return (
          sName === target.toLowerCase() ||
          sStem === cleanLower ||
          sName.includes(cleanLower) ||
          cleanLower.includes(sStem)
        );
      });
      if (found) return found.doc_name;
    }

    if (!target.includes('.')) {
      return `${target}.pdf`;
    }
    return target;
  })();

  const displayName = resolvedDoc.replace(/\.pdf$/i, '');

  const handleClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (onSelectCitation) {
      onSelectCitation(resolvedDoc, pageNumber || 1);
    }
  };

  return (
    <span
      data-citation-badge="true"
      data-doc={resolvedDoc}
      data-page={pageNumber || 1}
      className="relative inline-block align-baseline mx-1 select-none not-prose"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* Inline Pill matching ChatGPT reference */}
      <button
        type="button"
        onClick={handleClick}
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-zinc-800/90 hover:bg-zinc-700/90 text-zinc-300 hover:text-zinc-100 border border-zinc-700/60 hover:border-[#8e8e93] text-xs font-sans font-medium leading-normal transition-all cursor-pointer shadow-xs hover:scale-105 active:scale-95 group"
        title={`View ${resolvedDoc} (Page ${pageNumber || 1})`}
      >
        <FileText className="h-3 w-3 text-zinc-400 group-hover:text-zinc-100 transition-colors shrink-0" />
        <span className="truncate max-w-[120px]">{displayName}</span>
        {pageNumber && (
          <span className="text-[#8e8e93] text-[10.5px] font-mono">p.{pageNumber}</span>
        )}
      </button>

      {/* Floating Hover Card */}
      {isHovered && (
        <div
          onClick={handleClick}
          className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 p-2.5 bg-zinc-900/98 border border-zinc-700/90 rounded-xl shadow-2xl backdrop-blur-xl z-50 text-left min-w-[180px] max-w-xs animate-in fade-in zoom-in-95 duration-150 cursor-pointer hover:border-[#8e8e93] transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-zinc-800 border border-zinc-700 flex items-center justify-center text-zinc-300 shrink-0">
              <FileText className="h-3.5 w-3.5 text-zinc-300" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-zinc-100 text-xs leading-snug truncate" title={resolvedDoc}>
                {resolvedDoc}
              </div>
              <div className="text-[11px] font-mono text-[#8e8e93] mt-0.5">
                Page {pageNumber || 1}
              </div>
            </div>
          </div>
        </div>
      )}
    </span>
  );
}

/**
 * Transforms raw citation patterns in text into internal hash citation anchors (#cite:doc:page).
 * Accurately supports multi-page citations (e.g. [sample2.pdf, p.2, p.22]) while ignoring
 * academic author-year literature citations like [Su et al., 2022].
 */
const safeEncodeDoc = (doc) => {
  return encodeURIComponent(doc || '').replace(/\(/g, '%28').replace(/\)/g, '%29');
};

const transformCitations = (rawText) => {
  if (!rawText) return '';

  let formatted = rawText;

  // Step 0: Strip any accidental backticks around citation brackets e.g. `[sample.pdf, p.3]` -> [sample.pdf, p.3]
  formatted = formatted.replace(/`(\s*(?:\[|\(|<).*?(?:\]|\)|>)\s*)`/g, '$1');

  // Step 1: Raw citation:filename:page or citation:filename (legacy or edge cases)
  const rawCitationPrefixRegex = /citation:\s*([^\s:]+?\.(?:pdf|docx|txt|epub|md|PDF|DOCX))(?::(\d+))?/gi;
  formatted = formatted.replace(rawCitationPrefixRegex, (match, docName, pageNum) => {
    const cleanDoc = docName.trim();
    const cleanPage = pageNum ? pageNum.trim() : '1';
    return `[cite](#cite:${safeEncodeDoc(cleanDoc)}:${cleanPage})`;
  });

  // Step 2: Square bracket citation with explicit file extension and page list: e.g. [sample2.pdf, p.2, p.22] or [Build_a_Large_Language_Model_(From_Scrat (3).pdf, p.14]
  const squareWithPagesRegex = /\[\s*([^\]]+?\.(?:pdf|docx|txt|epub|md|PDF|DOCX))\s*(?:,\s*|\s+)(?:p\.?|page|pp\.)?\s*([\d\s,p\.]+?)\s*\]/gi;
  formatted = formatted.replace(squareWithPagesRegex, (match, docName, pagesRaw) => {
    const cleanDoc = docName.trim();
    if (cleanDoc.startsWith('http://') || cleanDoc.startsWith('https://') || cleanDoc.startsWith('#') || cleanDoc.startsWith('cite')) {
      return match;
    }
    const pageNums = pagesRaw.match(/\d+/g);
    if (!pageNums || pageNums.length === 0) {
      return `[cite](#cite:${safeEncodeDoc(cleanDoc)}:1)`;
    }
    return pageNums.map(p => `[cite](#cite:${safeEncodeDoc(cleanDoc)}:${p})`).join(' ');
  });

  // Step 2b: Parenthesis citation: (sample2.pdf, p.2) or (sample.pdf, page 14)
  const parenWithPagesRegex = /\(\s*([^)]+?\.(?:pdf|docx|txt|epub|md|PDF|DOCX))\s*(?:,\s*|\s+)(?:p\.?|page|pp\.)?\s*([\d\s,p\.]+?)\s*\)/gi;
  formatted = formatted.replace(parenWithPagesRegex, (match, docName, pagesRaw) => {
    const cleanDoc = docName.trim();
    if (cleanDoc.startsWith('http://') || cleanDoc.startsWith('https://') || cleanDoc.startsWith('#') || cleanDoc.startsWith('cite')) {
      return match;
    }
    const pageNums = pagesRaw.match(/\d+/g);
    if (!pageNums || pageNums.length === 0) {
      return `[cite](#cite:${safeEncodeDoc(cleanDoc)}:1)`;
    }
    return pageNums.map(p => `[cite](#cite:${safeEncodeDoc(cleanDoc)}:${p})`).join(' ');
  });

  // Step 3: Square bracket citation without file extension but with explicit p./page prefix: e.g. [sample2, p.1] or [sample2, p.2, p.22]
  const squareStemWithPageRegex = /\[\s*([^\]]+?)(?:,\s*|\s+)(?:p\.?|page|pp\.)\s*([\d\s,p\.]+?)\s*\]/gi;
  formatted = formatted.replace(squareStemWithPageRegex, (match, docName, pagesRaw) => {
    const cleanDoc = docName.trim();
    if (cleanDoc.startsWith('http://') || cleanDoc.startsWith('https://') || cleanDoc.startsWith('#') || cleanDoc.startsWith('cite')) {
      return match;
    }
    const pageNums = pagesRaw.match(/\d+/g);
    if (!pageNums || pageNums.length === 0) {
      return match;
    }
    return pageNums.map(p => `[cite](#cite:${safeEncodeDoc(cleanDoc)}:${p})`).join(' ');
  });

  // Step 4: Standalone file citations in brackets: [sample.pdf] or [Build_a_Large_Language_Model_(From_Scrat (3).pdf]
  const squareWithoutPageRegex = /\[\s*([^\]]+?\.(?:pdf|docx|txt|epub|md|PDF|DOCX))\s*\]/gi;
  formatted = formatted.replace(squareWithoutPageRegex, (match, docName) => {
    const cleanDoc = docName.trim();
    if (cleanDoc.startsWith('http://') || cleanDoc.startsWith('https://') || cleanDoc.startsWith('#') || cleanDoc.startsWith('cite')) {
      return match;
    }
    return `[cite](#cite:${safeEncodeDoc(cleanDoc)}:1)`;
  });

  return formatted;
};

/**
 * Claude-Style Interactive Artifact Card for Synthesized Literature Reviews
 */
function MonographArtifactCard({ monograph, onOpenMonograph, onDownloadMonograph }) {
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const docCount = monograph?.doc_names?.length || 0;
  const paperText = docCount === 1 ? '1 paper' : `${docCount} papers`;
  const title = monograph?.title || 'Academic Literature Review Monograph';

  const handleOpen = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (onOpenMonograph) {
      onOpenMonograph(monograph);
    }
  };

  const handleDownload = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (isExporting) return;
    setIsExporting(true);
    try {
      if (onDownloadMonograph) {
        await onDownloadMonograph(monograph);
      } else {
        await exportLiteratureReviewPdfAPI(monograph);
      }
    } catch (err) {
      console.error('Monograph PDF download failed:', err);
      if (onOpenMonograph) {
        onOpenMonograph(monograph);
      }
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadZip = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (isExportingZip) return;
    setIsExportingZip(true);
    try {
      await exportLiteratureReviewZipAPI(monograph);
    } catch (err) {
      console.error('LaTeX zip export failed:', err);
      alert('Failed to package LaTeX project: ' + (err.message || 'Server error'));
    } finally {
      setIsExportingZip(false);
    }
  };

  return (
    <div
      onClick={handleOpen}
      className="my-3 p-3 rounded-xl bg-zinc-950/90 hover:bg-zinc-900 border border-zinc-800 hover:border-amber-500/40 transition-all cursor-pointer group shadow-sm flex items-center justify-between gap-3 select-none not-prose"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="h-10 w-10 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 shrink-0 group-hover:scale-105 transition-transform">
          <BookOpen className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold text-zinc-100 group-hover:text-amber-300 transition-colors truncate" title={title}>
            {title}
          </div>
          <div className="text-[11px] text-zinc-400 flex items-center gap-1.5 mt-0.5">
            <span className="font-medium text-amber-400/90">Literature Review</span>
            <span>•</span>
            <span>{paperText}</span>
            <span>•</span>
            <span className="text-zinc-500">XeTeX Vector Monograph</span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={handleOpen}
          className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700/60 rounded-lg transition-colors cursor-pointer"
          title="Open in Literature Review Studio"
        >
          <ExternalLink className="h-3 w-3 text-amber-400" />
          <span>Open</span>
        </button>
        <button
          type="button"
          onClick={handleDownload}
          disabled={isExporting}
          className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-zinc-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          title="Download Vector XeTeX PDF (compiled via Tectonic)"
        >
          {isExporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
          <span>{isExporting ? 'Compiling…' : 'PDF'}</span>
        </button>
        <button
          type="button"
          onClick={handleDownloadZip}
          disabled={isExportingZip}
          className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          title="Download complete LaTeX Project (.zip) for Overleaf / TeXStudio"
        >
          {isExportingZip ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileCode className="h-3 w-3 text-emerald-400" />}
          <span>{isExportingZip ? 'Zip…' : 'LaTeX'}</span>
        </button>
      </div>
    </div>
  );
}

function ChatMessage({
  message: rawMessage,
  index,
  isLast = false,
  canSwitchModel = false,
  onRegenerate,
  onEdit,
  onSelectCitation,
  onOpenMonograph,
  onDownloadMonograph,
  onInsertIntoDraft, // undefined while the writer panel is closed: hides the action
}) {
  const [showThinking, setShowThinking] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [inserted, setInserted] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [pickedVariant, setPickedVariant] = useState(null); // { ref: meta object it applies to, i }
  const [fbState, setFbState] = useState(null); // { ref: meta object it applies to, value }
  const messageBodyRef = useRef(null);
  const menuRef = useRef(null);
  const menuTriggerRef = useRef(null);
  const editBtnRef = useRef(null);
  const reasonsRef = useRef(null);
  const focusReasonsRef = useRef(false); // set by the thumbs-down click so focus follows the new chip group
  const wasEditingRef = useRef(false);
  const fbInflightRef = useRef(0); // thumbs requests in flight
  const fbSeqRef = useRef(0); // id of the latest thumbs request
  const fbConfirmedRef = useRef(null); // last value known saved, the rollback target
  const fbConfirmedSeqRef = useRef(0); // request that produced fbConfirmedRef
  // Focus to restore once the control is back: Edit and Try again unmount while a request is loading.
  // ponytail: if the request never brings the control back, the restore waits for the next time it appears.
  const restoreEditFocusRef = useRef(false);
  const restoreRetryFocusRef = useRef(false);

  // The inline editor only exists while editing is possible (it is withdrawn once a request starts).
  if (isEditing && !onEdit) setIsEditing(false);

  // Close the Try again menu on an outside press (Safari/Firefox on macOS don't focus buttons on click) or Escape.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Older answers of the last turn live in meta.variants (oldest first); the current answer is the last page.
  const variants = Array.isArray(rawMessage.meta?.variants) ? rawMessage.meta.variants : [];
  const variantCount = variants.length + 1;
  const variantIdx =
    pickedVariant && pickedVariant.ref === rawMessage.meta ? pickedVariant.i : variants.length;
  const shownVariant = variantIdx < variants.length ? variants[variantIdx] : null;
  const message = useMemo(
    () =>
      shownVariant
        ? {
            ...rawMessage,
            text: shownVariant.text,
            sources: shownVariant.sources_used || [],
            model_name: shownVariant.model_name || rawMessage.model_name,
            mode_applied: shownVariant.mode_applied || rawMessage.mode_applied,
          }
        : rawMessage,
    [rawMessage, shownVariant]
  );
  const goToVariant = (i) => setPickedVariant({ ref: rawMessage.meta, i });

  const feedback =
    fbState && fbState.ref === rawMessage.meta ? fbState.value : rawMessage.meta?.feedback || null;
  // Thumbs and server-side Try again only apply to saved messages, and thumbs only to the latest answer.
  const isLatestVariant = variantIdx === variants.length;
  const canRate = Boolean(rawMessage.persisted && rawMessage.id) && !rawMessage.isError && isLatestVariant;
  const canRetry = isLast && onRegenerate && (rawMessage.persisted || rawMessage.isError);
  const sendFeedback = async (rating, reason = null) => {
    // Roll back to the last value that saved (the value before the burst until one does), and only if this
    // is still the latest click.
    if (fbInflightRef.current === 0) fbConfirmedRef.current = feedback;
    fbInflightRef.current += 1;
    const seq = ++fbSeqRef.current;
    const value = rating ? { rating, reason } : null;
    setFbState({ ref: rawMessage.meta, value });
    try {
      await setMessageFeedback(rawMessage.id, rating, reason);
      if (seq > fbConfirmedSeqRef.current) {
        fbConfirmedSeqRef.current = seq;
        fbConfirmedRef.current = value;
      }
    } catch (err) {
      console.warn('Could not save feedback:', err);
      if (seq === fbSeqRef.current) setFbState({ ref: rawMessage.meta, value: fbConfirmedRef.current });
    } finally {
      fbInflightRef.current -= 1;
    }
  };

  // Keyboard focus: return to Edit when the editor closes; move into the reason chips after a thumbs-down.
  useEffect(() => {
    if (wasEditingRef.current && !isEditing) restoreEditFocusRef.current = true;
    wasEditingRef.current = isEditing;
    // After Save the Edit button is gone until the answer arrives; focus it when it comes back.
    if (restoreEditFocusRef.current && editBtnRef.current) {
      restoreEditFocusRef.current = false;
      if (focusIsLost()) editBtnRef.current.focus(); // never steal focus from the input/writer the user moved to
    }
  }, [isEditing, onEdit]);
  useEffect(() => {
    if (restoreRetryFocusRef.current && menuTriggerRef.current) {
      restoreRetryFocusRef.current = false;
      if (focusIsLost()) menuTriggerRef.current.focus();
    }
  }, [canRetry]);
  useEffect(() => {
    if (focusReasonsRef.current && feedback?.rating === 'down') {
      focusReasonsRef.current = false;
      reasonsRef.current?.querySelector('button')?.focus();
    }
  }, [feedback?.rating]);

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(message.text || '');
      setCopiedMd(true);
      setTimeout(() => setCopiedMd(false), 2000);
    } catch {
      // clipboard blocked: nothing useful to do
    }
  };

  const handleInsert = () => {
    if (!onInsertIntoDraft?.(message.text || '')) return;
    setInserted(true);
    setTimeout(() => setInserted(false), 2000);
  };

  const isBot = message.sender === 'bot';
  const monographData =
    message.meta?.monograph ||
    message.monograph ||
    (message.meta?.type === 'literature_review' ? message.meta?.monograph : null);

  // Format timestamp (e.g. "09:04 PM")
  const formatTime = (ts) => {
    if (!ts) return '';
    try {
      const date = new Date(ts);
      if (isNaN(date.getTime())) return '';
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const timeString = formatTime(message.timestamp);

  // Clean model ID display (e.g. "gemini-3.7-flash", "gpt-4o-mini", etc.)
  const modelIdentifier =
    message.model_name ||
    message.meta?.model ||
    (isBot ? 'scholarsmate' : null);

  const cleanModelTag = modelIdentifier
    ? modelIdentifier
        .replace(/^models\//i, '')
        .replace(/^openai\//i, '')
        .replace(/^anthropic\//i, '')
        .replace(/^groq\//i, '')
        .replace(/^gemini\//i, '')
    : 'scholarsmate';

  // Extract telemetry metrics
  const responseTime = message.meta?.responseTime || null;
  const tokenCount = message.meta?.tokens !== undefined ? message.meta.tokens : null;

  // Calculate approximate token generation speed
  const calculateSpeed = () => {
    if (!tokenCount || !responseTime) return null;
    const sec = parseFloat(responseTime.replace('s', ''));
    if (isNaN(sec) || sec <= 0) return null;
    return Math.round(tokenCount / sec);
  };

  const speed = calculateSpeed();

  const MODE_NAMES = {
    assistant: 'Paper Assistant',
    paper: 'Paper Assistant',
    general: 'General Assistant',
    // Aliases for backwards compatibility
    research: 'Paper Assistant',
    teacher: 'General Assistant',
    student: 'Paper Assistant',
    socratic: 'General Assistant',
    reviewer: 'Paper Assistant',
    executive: 'Paper Assistant',
    survey: 'Paper Assistant',
  };

  const appliedMode = message.mode_applied || (message.meta && message.meta.mode) || null;
  const appliedModeName = appliedMode ? (MODE_NAMES[appliedMode] || appliedMode) : null;

  // Filter sources so that negative responses, absence statements or refusals do not display misleading sources
  const displaySources = useMemo(() => {
    const list = message.sources || [];
    if (list.length === 0) return [];
    const lower = (message.text || '').toLowerCase();
    const isNegativeOrRefusal = [
      'do not contain any overflowed text',
      'does not contain any overflowed text',
      'no instances of text spilling over',
      'could not find any relevant information',
      'cannot find any relevant information',
      'i can only answer questions grounded in your uploaded documents',
      'please upload or attach documents first',
    ].some((sig) => lower.includes(sig));

    if (isNegativeOrRefusal && !lower.includes('.pdf') && !lower.includes('#cite:')) {
      return [];
    }
    return list;
  }, [message.sources, message.text]);

  /**
   * Enterprise-Grade Multi-MIME Clipboard Copy
   * Writes both rich HTML (for Microsoft Word, Google Docs, Apple Notes) and Markdown (for code editors).
   */
  const handleCopy = async () => {
    if (!message.text) return;

    try {
      if (messageBodyRef.current && typeof ClipboardItem !== 'undefined') {
        const clone = messageBodyRef.current.cloneNode(true);

        // Replace citation buttons with clean citation text for Word export
        const citationBadges = clone.querySelectorAll('[data-citation-badge="true"]');
        citationBadges.forEach((badge) => {
          const doc = badge.getAttribute('data-doc') || '';
          const page = badge.getAttribute('data-page') || '';
          const citeSpan = document.createElement('span');
          citeSpan.textContent = ` [${doc}${page ? `, p.${page}` : ''}] `;
          badge.parentNode.replaceChild(citeSpan, badge);
        });

        // Apply clean inline styles to tables for Word / Google Docs
        const tables = clone.querySelectorAll('table');
        tables.forEach((tbl) => {
          tbl.setAttribute('style', 'border-collapse: collapse; width: 100%; margin: 12px 0; font-family: sans-serif; font-size: 13px;');
          const ths = tbl.querySelectorAll('th');
          ths.forEach((th) => {
            th.setAttribute('style', 'border: 1px solid #cbd5e1; background-color: #f1f5f9; color: #0f172a; padding: 8px 12px; text-align: left; font-weight: 600;');
          });
          const tds = tbl.querySelectorAll('td');
          tds.forEach((td) => {
            td.setAttribute('style', 'border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; vertical-align: top; color: #1e293b;');
          });
        });

        // Style headings, paragraphs, lists
        const headings = clone.querySelectorAll('h1, h2, h3, h4');
        headings.forEach((h) => {
          h.setAttribute('style', 'margin-top: 14px; margin-bottom: 6px; font-weight: bold; color: #0f172a;');
        });
        const paragraphs = clone.querySelectorAll('p');
        paragraphs.forEach((p) => {
          p.setAttribute('style', 'margin-top: 6px; margin-bottom: 6px; line-height: 1.6; color: #1e293b;');
        });
        const lists = clone.querySelectorAll('ul, ol');
        lists.forEach((l) => {
          l.setAttribute('style', 'margin-top: 6px; margin-bottom: 6px; padding-left: 20px;');
        });

        const htmlContent = `
          <!DOCTYPE html>
          <html>
            <head>
              <meta charset="utf-8">
            </head>
            <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #1e293b;">
              ${clone.innerHTML}
            </body>
          </html>
        `;

        const htmlBlob = new Blob([htmlContent], { type: 'text/html' });
        const textBlob = new Blob([message.text], { type: 'text/plain' });

        const item = new ClipboardItem({
          'text/html': htmlBlob,
          'text/plain': textBlob,
        });

        await navigator.clipboard.write([item]);
      } else {
        await navigator.clipboard.writeText(message.text);
      }
    } catch (err) {
      console.warn('Rich copy fallback to plain text:', err);
      await navigator.clipboard.writeText(message.text);
    }

    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Pre-process text to replace inline citations with interactive citation links
  const processedMessageText = isBot ? transformCitations(message.text) : message.text;

  return (
    <div 
      id={index !== undefined ? `chat-msg-${index}` : undefined} 
      className="w-full flex flex-col items-center justify-center my-2 animate-in fade-in duration-200 scroll-mt-6 transition-all"
    >
      {isBot ? (
        /* ===================================================================
           BOT RESPONSE CARD (Compact, High-Density Desktop Style)
           =================================================================== */
        <div className="w-full max-w-2xl bg-zinc-900/95 border border-zinc-800 rounded-xl p-3.5 sm:p-4 shadow-md transition-all relative">
          {/* Header: Model Badge + Timestamp */}
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-zinc-800/60 select-none">
            <div className="flex items-center gap-2">
              {/* Sleek Model Tag with @ prefix */}
              <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-300 font-mono text-[11px] font-medium">
                <span className="text-[#8e8e93] font-semibold text-xs">@</span>
                <span className="text-zinc-200 tracking-tight">{cleanModelTag}</span>
              </div>
            </div>

            {timeString && (
              <span className="text-[10.5px] font-mono text-zinc-500 font-normal">
                {timeString}
              </span>
            )}
          </div>

          <div className="space-y-2.5">
            {/* Status Pill 1: Sources / Referenced Papers Accordion */}
            {displaySources && displaySources.length > 0 && (
              <div className="border border-zinc-800/80 rounded-lg overflow-hidden bg-zinc-950/40">
                <button
                  type="button"
                  onClick={() => setShowSources((prev) => !prev)}
                  className="w-full flex items-center justify-between px-2.5 py-1 text-xs text-zinc-400 hover:text-zinc-200 bg-zinc-950/60 hover:bg-zinc-950/90 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    <Layers className="h-3 w-3 text-[#8e8e93]" />
                    <span className="font-mono text-[11px] text-zinc-300">
                      {displaySources.length} Referenced {displaySources.length === 1 ? 'Source' : 'Sources'}
                    </span>
                  </div>
                  {showSources ? (
                    <ChevronDown className="h-3 w-3 text-zinc-400" />
                  ) : (
                    <ChevronRight className="h-3 w-3 text-zinc-500" />
                  )}
                </button>

                {showSources && (
                  <div className="p-2 border-t border-zinc-800/60 bg-zinc-950/80 flex flex-wrap gap-1 animate-in fade-in duration-150">
                    {displaySources.map((src, sIdx) => (
                      <button
                        key={sIdx}
                        type="button"
                        onClick={() => onSelectCitation && onSelectCitation(src.doc_name, src.page_number)}
                        className="inline-flex items-center gap-1 text-[10.5px] font-mono bg-zinc-900 border border-zinc-800 hover:border-[#8e8e93] text-zinc-200 hover:text-zinc-100 px-1.5 py-0.5 rounded transition-colors cursor-pointer group"
                        title={`Jump to page ${src.page_number} of ${src.doc_name}`}
                      >
                        <FileText className="h-2.5 w-2.5 text-[#8e8e93] shrink-0" />
                        <span className="truncate max-w-[160px]">{src.doc_name}</span>
                        <span className="text-zinc-500 text-[9.5px]">p.{src.page_number}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Status Pill 2: Thinking / Reasoning Trace Accordion */}
            {message.thinking_process && (
              <div className="border border-zinc-800/80 rounded-lg overflow-hidden bg-zinc-950/40">
                <button
                  type="button"
                  onClick={() => setShowThinking((prev) => !prev)}
                  className="w-full flex items-center justify-between px-2.5 py-1 text-xs text-zinc-400 hover:text-zinc-200 bg-zinc-950/60 hover:bg-zinc-950/90 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    <Brain className="h-3 w-3 text-[#8e8e93] animate-pulse" />
                    <span className="font-sans text-[11px] font-medium text-zinc-300">
                      View thinking process
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {responseTime && (
                      <span className="text-[9.5px] font-mono text-zinc-500 bg-zinc-900 px-1 py-0.2 rounded border border-zinc-800">
                        {responseTime}
                      </span>
                    )}
                    {showThinking ? (
                      <ChevronDown className="h-3 w-3 text-zinc-400" />
                    ) : (
                      <ChevronRight className="h-3 w-3 text-zinc-500" />
                    )}
                  </div>
                </button>

                {showThinking && (
                  <div className="px-3 pb-2.5 pt-1.5 text-[11px] text-zinc-400 font-mono whitespace-pre-wrap border-t border-zinc-800/60 bg-zinc-950/90 max-h-48 overflow-y-auto leading-relaxed">
                    {message.thinking_process}
                  </div>
                )}
              </div>
            )}

            {/* Synthesized Response Body */}
            <div ref={messageBodyRef} className="prose prose-invert max-w-none text-zinc-200 text-[12.5px] leading-relaxed tracking-normal font-sans pt-0.5 select-text">
              {/* Claude-Style Artifact Card for Literature Review Monograph */}
              {monographData && (
                <MonographArtifactCard
                  monograph={monographData}
                  onOpenMonograph={onOpenMonograph}
                  onDownloadMonograph={onDownloadMonograph}
                />
              )}

              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[rehypeKatex]}
                components={{
                  a: ({ href, children, ...props }) => {
                    if (href && href.startsWith('#cite:')) {
                      const raw = href.slice(6);
                      const colonIdx = raw.lastIndexOf(':');
                      let docName = raw;
                      let pageNum = 1;
                      if (colonIdx !== -1) {
                        docName = decodeURIComponent(raw.slice(0, colonIdx));
                        pageNum = parseInt(raw.slice(colonIdx + 1), 10) || 1;
                      } else {
                        docName = decodeURIComponent(raw);
                      }

                      return (
                        <InlineCitationBadge
                          docName={docName}
                          pageNumber={pageNum}
                          sources={message.sources}
                          onSelectCitation={onSelectCitation}
                        />
                      );
                    }

                    if (href && href.startsWith('citation://')) {
                      const queryIndex = href.indexOf('?');
                      const rawDoc = queryIndex !== -1 ? href.slice(11, queryIndex) : href.slice(11);
                      const docName = decodeURIComponent(rawDoc);
                      let pageNum = 1;
                      if (queryIndex !== -1) {
                        const searchParams = new URLSearchParams(href.slice(queryIndex));
                        pageNum = parseInt(searchParams.get('page') || '1', 10);
                      }
                      return (
                        <InlineCitationBadge
                          docName={docName}
                          pageNumber={pageNum}
                          sources={message.sources}
                          onSelectCitation={onSelectCitation}
                        />
                      );
                    }

                    return (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-zinc-100 hover:text-white underline underline-offset-2 transition-colors"
                        {...props}
                      >
                        {children}
                      </a>
                    );
                  },
                  h1: ({ children }) => (
                    <h1 className="text-sm font-bold text-zinc-100 mt-3 mb-1.5 tracking-tight border-b border-zinc-800 pb-1">
                      {children}
                    </h1>
                  ),
                  h2: ({ children }) => (
                    <h2 className="text-[13px] font-semibold text-zinc-100 mt-2.5 mb-1 tracking-tight border-b border-zinc-800/50 pb-0.5">
                      {children}
                    </h2>
                  ),
                  h3: ({ children }) => (
                    <h3 className="text-[11.5px] font-semibold text-[#8e8e93] mt-2 mb-0.5 uppercase tracking-wider">
                      {children}
                    </h3>
                  ),
                  p: ({ children }) => (
                    <p className="my-1.5 text-zinc-300 leading-relaxed font-normal">
                      {children}
                    </p>
                  ),
                  ul: ({ children }) => (
                    <ul className="my-1.5 space-y-0.5 pl-4 list-disc marker:text-[#8e8e93]">
                      {children}
                    </ul>
                  ),
                  ol: ({ children }) => (
                    <ol className="my-1.5 space-y-0.5 pl-4 list-decimal marker:text-[#8e8e93]">
                      {children}
                    </ol>
                  ),
                  li: ({ children }) => (
                    <li className="text-zinc-300 leading-relaxed pl-0.5">
                      {children}
                    </li>
                  ),
                  strong: ({ children }) => (
                    <strong className="font-semibold text-zinc-100">{children}</strong>
                  ),
                  blockquote: ({ children }) => (
                    <blockquote className="border-l-2 border-[#8e8e93] pl-2.5 py-0.5 my-2 bg-zinc-800/40 rounded-r italic text-zinc-300 text-[11.5px]">
                      {children}
                    </blockquote>
                  ),

                  /* --- Native GFM Table Renderers --- */
                  table: ({ children }) => (
                    <div className="my-2.5 w-full overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 shadow-xs">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-[11.5px]">
                          {children}
                        </table>
                      </div>
                    </div>
                  ),
                  thead: ({ children }) => (
                    <thead className="bg-zinc-800/90 border-b border-zinc-700/60 text-[10px] uppercase tracking-wider text-zinc-300 font-semibold">
                      {children}
                    </thead>
                  ),
                  tbody: ({ children }) => (
                    <tbody className="divide-y divide-zinc-800/60 font-normal text-zinc-300">
                      {children}
                    </tbody>
                  ),
                  tr: ({ children }) => (
                    <tr className="hover:bg-zinc-800/40 transition-colors">
                      {children}
                    </tr>
                  ),
                  th: ({ children }) => (
                    <th className="py-1.5 px-2.5 font-semibold text-zinc-200 text-left">
                      {children}
                    </th>
                  ),
                  td: ({ children }) => (
                    <td className="py-1.5 px-2.5 leading-relaxed align-top">
                      {children}
                    </td>
                  ),

                  /* --- Code & Pre Blocks --- */
                  code: ({ inline, className, children, ...props }) => {
                    if (inline && typeof children === 'string' && children.includes('#cite:')) {
                      const citeMatch = children.match(/#cite:([^:]+)(?::(\d+))?/);
                      if (citeMatch) {
                        const docName = decodeURIComponent(citeMatch[1]);
                        const pageNum = parseInt(citeMatch[2] || '1', 10);
                        return (
                          <InlineCitationBadge
                            docName={docName}
                            pageNumber={pageNum}
                            sources={message.sources}
                            onSelectCitation={onSelectCitation}
                          />
                        );
                      }
                    }
                    return inline ? (
                      <code className="bg-zinc-800 text-zinc-200 font-mono text-[11px] px-1 py-0.2 rounded border border-zinc-700/60" {...props}>
                        {children}
                      </code>
                    ) : (
                      <code className="font-mono text-[11.5px] text-zinc-200 block overflow-x-auto whitespace-pre-wrap" {...props}>
                        {children}
                      </code>
                    );
                  },
                  pre: ({ children }) => (
                    <div className="my-2 rounded-lg border border-zinc-800 bg-zinc-950/80 p-2.5 overflow-x-auto font-mono text-[11.5px] leading-relaxed text-zinc-200">
                      {children}
                    </div>
                  )
                }}
              >
                {processedMessageText}
              </ReactMarkdown>
            </div>

            {/* Bottom Telemetry & Actions Footer Toolbar */}
            <div className="flex items-center justify-between pt-2 mt-2 border-t border-zinc-800/60 text-[10.5px] text-zinc-500 font-mono select-none">
              {/* Left: Telemetry Data (Tokens, Latency, Speed) */}
              <div className="flex items-center gap-2 flex-wrap">
                {tokenCount !== null && tokenCount > 0 && (
                  <span className="flex items-center gap-1 text-zinc-400">
                    <Cpu className="h-3 w-3 text-zinc-500" />
                    <span>{tokenCount} tok</span>
                  </span>
                )}
                {responseTime && (
                  <>
                    <span className="text-zinc-700">|</span>
                    <span className="flex items-center gap-1 text-zinc-400">
                      <Clock className="h-3 w-3 text-zinc-500" />
                      <span>{responseTime}</span>
                    </span>
                  </>
                )}
                {speed && (
                  <>
                    <span className="text-zinc-700">|</span>
                    <span className="text-zinc-500 flex items-center gap-0.5">
                      <Zap className="h-2.5 w-2.5 text-[#8e8e93]" />
                      <span>{speed} tok/s</span>
                    </span>
                  </>
                )}
                {appliedModeName && (
                  <>
                    <span className="text-zinc-700">|</span>
                    <span className="px-1.5 py-0.2 rounded text-[9.5px] font-sans border font-medium text-zinc-400 border-zinc-800 bg-zinc-900/90">
                      {appliedModeName}
                    </span>
                  </>
                )}
              </div>

              {/* Right: Action Buttons */}
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {variantCount > 1 && (
                  <div className="flex items-center gap-0.5 text-zinc-400" role="group" aria-label="Answer versions">
                    <button
                      type="button"
                      onClick={() => goToVariant(variantIdx - 1)}
                      disabled={variantIdx === 0}
                      aria-label="Previous answer"
                      className={`${ACTION_BTN} disabled:opacity-40 disabled:cursor-default`}
                    >
                      <ChevronLeft className="h-3 w-3" />
                    </button>
                    <span aria-live="polite" className="text-[11px] tabular-nums">
                      {variantIdx + 1}/{variantCount}
                    </span>
                    <button
                      type="button"
                      onClick={() => goToVariant(variantIdx + 1)}
                      disabled={variantIdx === variantCount - 1}
                      aria-label="Next answer"
                      className={`${ACTION_BTN} disabled:opacity-40 disabled:cursor-default`}
                    >
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  </div>
                )}
                {canRetry && (
                  <div
                    ref={menuRef}
                    className="relative"
                    onBlur={(e) => {
                      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenuOpen(false);
                    }}
                  >
                    <button
                      ref={menuTriggerRef}
                      type="button"
                      onClick={() => setMenuOpen((o) => !o)}
                      aria-label="Try again"
                      aria-expanded={menuOpen}
                      className={ACTION_BTN}
                      title="Generate this answer again"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span className="text-[11px]">Try again</span>
                    </button>
                    {menuOpen && (
                      <div
                        className="absolute bottom-full right-0 mb-1 z-20 min-w-[170px] rounded-lg border border-zinc-800 bg-zinc-900 p-1 shadow-xl font-sans"
                      >
                        {[
                          { kind: 'same', label: 'Same settings' },
                          ...(canSwitchModel ? [{ kind: 'model', label: 'Another model' }] : []),
                          {
                            kind: 'mode',
                            label: rawMessage.mode_applied === 'general' ? 'Switch to Paper' : 'Switch to General',
                          },
                        ].map((item) => (
                          <button
                            key={item.kind}
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              menuTriggerRef.current?.focus();
                              restoreRetryFocusRef.current = true; // the trigger unmounts while the answer loads
                              onRegenerate(item.kind);
                            }}
                            className="w-full text-left px-2 py-1 rounded text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer outline-none focus-visible:bg-zinc-800"
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {canRate && (
                  <>
                    <button
                      type="button"
                      onClick={() => sendFeedback(feedback?.rating === 'up' ? null : 'up')}
                      aria-label="Good response"
                      aria-pressed={feedback?.rating === 'up'}
                      className={`${ACTION_BTN} ${feedback?.rating === 'up' ? 'text-emerald-400' : ''}`}
                    >
                      <ThumbsUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        focusReasonsRef.current = feedback?.rating !== 'down';
                        sendFeedback(feedback?.rating === 'down' ? null : 'down');
                      }}
                      aria-label="Bad response"
                      aria-pressed={feedback?.rating === 'down'}
                      className={`${ACTION_BTN} ${feedback?.rating === 'down' ? 'text-amber-400' : ''}`}
                    >
                      <ThumbsDown className="h-3 w-3" />
                    </button>
                  </>
                )}
                {onInsertIntoDraft && (
                  <>
                    <button
                      type="button"
                      onClick={handleInsert}
                      aria-label="Insert into draft"
                      className={ACTION_BTN}
                      title="Insert this answer into the open draft"
                    >
                      {inserted ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <FilePlus2 className="h-3 w-3" />
                      )}
                      <span className={`text-[11px] ${inserted ? 'text-emerald-400' : ''}`}>{inserted ? 'Inserted' : 'Insert'}</span>
                    </button>
                    <span className="sr-only" role="status" aria-live="polite">{inserted ? 'Inserted into draft' : ''}</span>
                  </>
                )}
                <button
                  type="button"
                  onClick={handleCopyMarkdown}
                  aria-label="Copy Markdown"
                  className={ACTION_BTN}
                  title="Copy raw Markdown (keeps $...$ LaTeX)"
                >
                  {copiedMd ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <FileCode className="h-3 w-3" />
                  )}
                  <span className={`text-[11px] ${copiedMd ? 'text-emerald-400' : ''}`}>Markdown</span>
                </button>
                <span className="sr-only" role="status" aria-live="polite">
                  {copiedMd ? 'Markdown copied to clipboard' : ''}
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
                  title="Copy formatted response to clipboard"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-400 text-[11px]">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span className="text-[11px]">Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Optional reason after a thumbs-down */}
            {canRate && feedback?.rating === 'down' && (
              <div ref={reasonsRef} className="flex items-center gap-1.5 flex-wrap pt-2 text-[11px] text-zinc-400 font-sans" role="group" aria-label="What went wrong?">
                <span>What went wrong?</span>
                {FEEDBACK_REASONS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => sendFeedback('down', feedback.reason === r.id ? null : r.id)}
                    aria-pressed={feedback.reason === r.id}
                    className={`px-2 py-0.5 min-h-[24px] rounded-full border cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-zinc-500 ${
                      feedback.reason === r.id
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        : 'border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ===================================================================
           USER PROMPT BUBBLE (Compact, Right-Aligned)
           =================================================================== */
        <div className="w-full max-w-2xl flex flex-col items-end">
          <div className="w-full max-w-md">
            {/* User Message Header */}
            <div className="flex items-center justify-between px-2 pb-1 text-[10.5px] font-mono text-zinc-500 select-none">
              <div className="flex items-center gap-1 text-zinc-400 font-medium">
                <span className="text-[#8e8e93]">•</span>
                <span>You</span>
              </div>
              <div className="flex items-center gap-1.5">
                {onEdit && !isEditing && (
                  <button
                    ref={editBtnRef}
                    type="button"
                    onClick={() => {
                      setDraft(message.text || '');
                      setIsEditing(true);
                    }}
                    aria-label="Edit question"
                    className={ACTION_BTN}
                    title="Edit and regenerate"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
                {timeString && (
                  <span>{timeString}</span>
                )}
              </div>
            </div>

            {/* Bubble Content */}
            <div className="bg-zinc-900 text-zinc-100 border border-zinc-800 font-normal px-3.5 py-2.5 rounded-xl shadow-xs text-[12.5px] whitespace-pre-wrap leading-relaxed select-text">
              {/* Attached Paper Badges in User Bubble */}
              {((message.attached_docs && message.attached_docs.length > 0) ||
                (message.meta?.attached_docs && message.meta.attached_docs.length > 0)) && (
                <div className="flex flex-wrap gap-1.5 mb-2 pb-1.5 border-b border-zinc-800/80">
                  {(message.attached_docs?.length ? message.attached_docs : message.meta.attached_docs).map((doc) => (
                    <button
                      key={doc}
                      type="button"
                      onClick={() => onSelectCitation?.(doc, 1)}
                      className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700/80 border border-zinc-700/80 text-zinc-200 text-[11px] font-sans transition-colors cursor-pointer"
                      title={`Open ${doc}`}
                    >
                      <FileText className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                      <span className="truncate max-w-[180px] font-medium">
                        {doc}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Attached Image Badges in User Bubble */}
              {((message.attached_images && message.attached_images.length > 0) ||
                (message.meta?.attached_images && message.meta.attached_images.length > 0)) && (
                <div className="flex flex-wrap gap-1.5 mb-2 pb-1.5 border-b border-zinc-800/80">
                  {(message.attached_images || message.meta.attached_images).map((img, i) => (
                    <div
                      key={i}
                      className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-zinc-800 border border-zinc-700/80 text-zinc-200 text-xs font-sans"
                    >
                      {img.previewUrl ? (
                        <img
                          src={img.previewUrl}
                          alt={img.name || 'Image'}
                          className="h-5 w-5 rounded object-cover border border-zinc-700 shrink-0"
                        />
                      ) : (
                        <Image className="h-3 w-3 text-sky-400 shrink-0" />
                      )}
                      <div className="flex flex-col">
                        <span className="truncate max-w-[140px] text-[11px] font-medium leading-tight" title={img.name}>
                          {img.name || 'Image'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {isEditing && onEdit ? (
                <div className="flex flex-col gap-2 whitespace-normal">
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setIsEditing(false);
                      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && draft.trim()) {
                        setIsEditing(false);
                        onEdit(draft.trim());
                      }
                    }}
                    aria-label="Edit your question"
                    rows={Math.min(8, Math.max(2, draft.split('\n').length))}
                    autoFocus
                    className="w-full resize-none rounded-lg bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-[12.5px] text-zinc-100 outline-none focus:border-zinc-500"
                  />
                  <div className="flex items-center justify-end gap-1.5 font-sans">
                    <button
                      type="button"
                      onClick={() => setIsEditing(false)}
                      aria-label="Cancel edit"
                      className={ACTION_BTN}
                    >
                      <X className="h-3 w-3" />
                      <span className="text-[11px]">Cancel</span>
                    </button>
                    <button
                      type="button"
                      disabled={!draft.trim()}
                      onClick={() => {
                        setIsEditing(false);
                        onEdit(draft.trim());
                      }}
                      aria-label="Save and regenerate"
                      className="px-2.5 py-0.5 rounded-md bg-zinc-100 hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-600 text-zinc-950 text-[11px] font-semibold min-h-[24px] cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
                    >
                      Save
                    </button>
                  </div>
                </div>
              ) : (
                message.text
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default React.memo(ChatMessage);
