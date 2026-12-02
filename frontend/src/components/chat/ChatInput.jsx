import React, { useState, useRef, useEffect, useMemo } from 'react';
import { 
  ArrowUp, 
  ChevronDown, 
  ChevronRight, 
  Plus, 
  Key, 
  Check, 
  FileText,
  Search,
  LayoutGrid,
  Clock,
  Cpu,
  Layers,
  BookOpen,
  Download,
  Trash2,
  CheckSquare,
  Square,
  Eye,
  Edit2,
  X,
  Info,
  Sparkles,
  Loader2,
  Image,
  Brain,
} from 'lucide-react';
import { uploadFile, extractImageDataAPI } from '../../services/api';
import QueryNavigator from './QueryNavigator';

export const LENS_GUIDES = {
  assistant: {
    what: 'Strict document RAG: 100% grounded in your uploaded materials with exact page citations [Doc, p.X].',
    when: 'Verifying evidence, extracting specific facts, analyzing data, and citing paper sections.',
  },
  general: {
    what: 'Hybrid research companion: Uses your papers as context while freely drawing on broad knowledge to explain concepts, code, and background theory.',
    when: 'Brainstorming, explaining prerequisite math or algorithms, comparing with outside work, and answering related questions.',
  },
};

export const SLASH_COMMANDS = [
  { cmd: '/paper', mode: 'assistant', label: 'Paper Assistant', desc: 'Strict document RAG: 100% grounded in your uploaded papers with exact citations' },
  { cmd: '/general', mode: 'general', label: 'General Assistant', desc: 'Hybrid RAG: Relates your documents to broader theory, background, & general knowledge' },
];

export default function ChatInput({
  input,
  setInput,
  onSubmit,
  onStop,
  loading,
  availableModels = [],
  currentModel,
  onModelChange,
  onOpenSettings,
  availableDocuments = [],
  telemetry = null, // { responseTime, tokenUsage, docCount, isCached }
  customLenses = [],
  currentMode = 'assistant',
  onModeChange,
  allAvailableModes = [],
  onOpenCustomLensModal,
  documents = [],
  selectedDocs = [],
  setSelectedDocs,
  onOpenLitReview,
  onExportTranscript,
  onClearMessages,
  hasWriterButton = false,
  writerDocTitle = null,
  onToggleWriter,
  onDismissWriterBadge,
  onDocumentUploaded,
  attachedDocs,
  setAttachedDocs,
  attachedImages,
  setAttachedImages,
  messages = [],
  onDeleteChat,
}) {
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isLensDropdownOpen, setIsLensDropdownOpen] = useState(false);
  const [expandedInfoMode, setExpandedInfoMode] = useState(null);
  const [isMatrixMenuOpen, setIsMatrixMenuOpen] = useState(false);
  const [expandedProvider, setExpandedProvider] = useState(null);
  
  const [localAttachedDocs, setLocalAttachedDocs] = useState([]);
  const effectiveAttachedDocs = attachedDocs !== undefined ? attachedDocs : localAttachedDocs;
  const updateAttachedDocs = setAttachedDocs || setLocalAttachedDocs;

  const [localAttachedImages, setLocalAttachedImages] = useState([]);
  const effectiveAttachedImages = attachedImages !== undefined ? attachedImages : localAttachedImages;
  const updateAttachedImages = setAttachedImages || setLocalAttachedImages;

  const [localInput, setLocalInput] = useState('');
  const effectiveInput = input !== undefined ? input : localInput;
  const updateInput = setInput || setLocalInput;

  const [isAttachMenuOpen, setIsAttachMenuOpen] = useState(false);
  const attachMenuRef = useRef(null);
  const imageInputRef = useRef(null);

  const [brainInjectEnabled, setBrainInjectEnabled] = useState(() => {
    try {
      return localStorage.getItem('brain_inject_enabled') !== 'false' && localStorage.getItem('brain_enabled') !== 'false';
    } catch {
      return true;
    }
  });
  const [brainRecordingEnabled, setBrainRecordingEnabled] = useState(() => {
    try {
      return localStorage.getItem('brain_recording_enabled') !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const syncBrainFlags = () => {
      try {
        setBrainInjectEnabled(
          localStorage.getItem('brain_inject_enabled') !== 'false' && localStorage.getItem('brain_enabled') !== 'false'
        );
        setBrainRecordingEnabled(localStorage.getItem('brain_recording_enabled') !== 'false');
      } catch {
        // storage unavailable
      }
    };
    window.addEventListener('scholarsmate:brain-settings-changed', syncBrainFlags);
    window.addEventListener('storage', syncBrainFlags);
    return () => {
      window.removeEventListener('scholarsmate:brain-settings-changed', syncBrainFlags);
      window.removeEventListener('storage', syncBrainFlags);
    };
  }, []);

  const handleToggleBrainInject = () => {
    const next = !brainInjectEnabled;
    setBrainInjectEnabled(next);
    try {
      localStorage.setItem('brain_inject_enabled', String(next));
      localStorage.setItem('brain_enabled', String(next));
    } catch {
      // storage unavailable
    }
    window.dispatchEvent(new CustomEvent('scholarsmate:brain-settings-changed'));
  };

  const [uploadingFiles, setUploadingFiles] = useState([]);
  const [uploadError, setUploadError] = useState(null);
  const [visionNotice, setVisionNotice] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef(null);

  const dropdownRef = useRef(null);
  const lensDropdownRef = useRef(null);
  const matrixMenuRef = useRef(null);
  const textareaRef = useRef(null);

  // Upload and attach research papers exclusively
  const handleFileChange = async (e) => {
    const rawFiles = Array.from(e.target.files || []);
    const pdfFiles = rawFiles.filter((f) => f.name.toLowerCase().endsWith('.pdf'));

    if (rawFiles.length > 0 && pdfFiles.length === 0) {
      setUploadError('Only PDF research papers (.pdf) are supported.');
      return;
    }
    if (pdfFiles.length === 0) return;

    setUploadError(null);
    const fileNames = pdfFiles.map((f) => f.name);
    setUploadingFiles((prev) => [...prev, ...fileNames]);

    const successfullyUploaded = [];
    for (const file of pdfFiles) {
      try {
        await uploadFile(file);
        successfullyUploaded.push(file.name);
      } catch (err) {
        console.error('Failed to upload paper:', err);
        setUploadError(`Failed to upload ${file.name}: ${err.response?.data?.detail || err.message}`);
      } finally {
        setUploadingFiles((prev) => prev.filter((name) => name !== file.name));
      }
    }

    if (successfullyUploaded.length > 0) {
      // Exclusively track in attachedDocs so it displays in chat bar and stays after submit
      updateAttachedDocs((prev) => Array.from(new Set([...(prev || []), ...successfullyUploaded])));

      // Also ensure added to selectedDocs for retrieval scoping
      if (setSelectedDocs) {
        setSelectedDocs((prev) => Array.from(new Set([...(prev || []), ...successfullyUploaded])));
      }
      if (onDocumentUploaded) {
        onDocumentUploaded(successfullyUploaded);
      }
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleRemoveAttachedDoc = (docName) => {
    updateAttachedDocs((prev) => (prev || []).filter((d) => d !== docName));
    if (setSelectedDocs) {
      setSelectedDocs((prev) => (prev || []).filter((d) => d !== docName));
    }
  };

  // Upload image (.png, .jpg, .jpeg, .jfif) and extract data via LiteLLM vision
  const handleImageChange = async (e) => {
    const rawFiles = Array.from(e.target.files || []);
    const validImages = rawFiles.filter((f) => {
      const ext = f.name.toLowerCase().split('.').pop();
      return ['png', 'jpg', 'jpeg', 'jfif'].includes(ext);
    });

    if (rawFiles.length > 0 && validImages.length === 0) {
      setUploadError('Only .png, .jpg, .jpeg, and .jfif image formats are supported.');
      return;
    }
    if (validImages.length === 0) return;

    setUploadError(null);
    for (const file of validImages) {
      const imageId = `img_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const previewUrl = URL.createObjectURL(file);

      const newImageEntry = {
        id: imageId,
        name: file.name,
        previewUrl,
        extractedText: '',
        suggestedQuery: '',
        isExtracting: true,
        error: null,
      };

      updateAttachedImages((prev) => [...(prev || []), newImageEntry]);

      try {
        const extractRes = await extractImageDataAPI(file);
        updateAttachedImages((prev) =>
          (prev || []).map((img) =>
            img.id === imageId
              ? {
                  ...img,
                  extractedText: extractRes.extracted_text || '',
                  suggestedQuery: extractRes.suggested_query || '',
                  warning: extractRes.warning || null,
                  isExtracting: false,
                }
              : img
          )
        );

        if (extractRes.warning) {
          setVisionNotice(extractRes.warning);
        } else {
          setVisionNotice(null);
        }

        // If user input is currently empty and a query was extracted from image, populate it
        if (extractRes.suggested_query && (!effectiveInput || !effectiveInput.trim())) {
          updateInput(extractRes.suggested_query);
        }
      } catch (err) {
        console.error('Failed to extract data from image:', err);
        updateAttachedImages((prev) =>
          (prev || []).map((img) =>
            img.id === imageId
              ? {
                  ...img,
                  isExtracting: false,
                  warning: 'Extraction skipped',
                }
              : img
          )
        );
        const errMsg = err.response?.data?.detail || err.message || 'Image analysis unavailable';
        setVisionNotice(`Image attached. (Note: ${errMsg}. You can add a free Google Gemini key in Settings for automatic OCR).`);
      }
    }

    if (imageInputRef.current) {
      imageInputRef.current.value = '';
    }
  };

  const handleRemoveAttachedImage = (imageId) => {
    updateAttachedImages((prev) => (prev || []).filter((img) => img.id !== imageId));
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files);
      const pdfs = files.filter((f) => f.name.toLowerCase().endsWith('.pdf'));
      const imgs = files.filter((f) => {
        const ext = f.name.toLowerCase().split('.').pop();
        return ['png', 'jpg', 'jpeg', 'jfif'].includes(ext);
      });

      if (pdfs.length > 0) {
        handleFileChange({ target: { files: pdfs } });
      }
      if (imgs.length > 0) {
        handleImageChange({ target: { files: imgs } });
      }
      if (pdfs.length === 0 && imgs.length === 0) {
        setUploadError('Please drop PDF papers (.pdf) or images (.png, .jpg, .jpeg, .jfif).');
      }
    }
  };

  const handleFormSubmit = (e) => {
    e?.preventDefault();
    const hasImages = effectiveAttachedImages && effectiveAttachedImages.length > 0;
    if ((!effectiveInput.trim() && !hasImages) || loading) return;

    let textToSend = effectiveInput.trim();
    if (!textToSend && hasImages) {
      textToSend = 'Analyze the attached image and solve the query or explain the data.';
    }

    if (onSubmit) {
      onSubmit(e, effectiveAttachedImages, textToSend);
    }
    updateInput('');
  };

  // Combine default and custom slash commands
  const allSlashCommands = useMemo(() => {
    const customCmds = (customLenses || [])
      .map((l) => {
        const cmd = l.slash_commands?.[0] || l.slashCommand || `/${l.id}`;
        return {
          cmd: cmd.startsWith('/') ? cmd : `/${cmd}`,
          mode: l.id,
          label: l.name,
          desc: l.tagline || l.description || 'Custom Academic Lens',
        };
      })
      .filter((c) => Boolean(c.cmd));

    return [...SLASH_COMMANDS, ...customCmds];
  }, [customLenses]);

  // @ Mention State
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionMenuRef = useRef(null);

  // Slash Command Menu State
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);

  // Filter documents matching whatever is typed after '@'
  const matchingDocuments = useMemo(() => {
    if (!showMentionMenu) return [];
    const query = mentionQuery.toLowerCase().trim();
    if (!query) return availableDocuments;
    return availableDocuments.filter((doc) => doc.toLowerCase().includes(query));
  }, [showMentionMenu, mentionQuery, availableDocuments]);

  // Filter slash commands matching whatever is typed after '/'
  const matchingSlashCommands = useMemo(() => {
    if (!showSlashMenu) return [];
    const query = slashQuery.toLowerCase().trim();
    if (!query) return allSlashCommands;
    return allSlashCommands.filter(
      (c) => c.cmd.toLowerCase().includes(query) || c.label.toLowerCase().includes(query)
    );
  }, [showSlashMenu, slashQuery, allSlashCommands]);

  // Track '@' and '/' triggers in textarea
  const handleInputChange = (e) => {
    const value = e.target.value;
    const cursorPos = e.target.selectionStart;
    updateInput(value);

    // Look at the text before the current cursor
    const textBeforeCursor = value.slice(0, cursorPos);

    // 1. Check for slash command at the very start
    const slashMatch = textBeforeCursor.match(/^\/([a-zA-Z]*)$/);
    if (slashMatch) {
      setShowSlashMenu(true);
      setSlashQuery(slashMatch[1]);
      setSlashIndex(0);
      setShowMentionMenu(false);
      return;
    } else {
      setShowSlashMenu(false);
    }

    // 2. Check for @ document mention
    const lastWordMatch = textBeforeCursor.match(/@([^\s]*)$/);
    if (lastWordMatch && availableDocuments.length > 0) {
      setShowMentionMenu(true);
      setMentionQuery(lastWordMatch[1]);
      setMentionIndex(0);
    } else {
      setShowMentionMenu(false);
    }
  };

  // Insert the selected document tag into the textarea
  const selectDocumentTag = (docName) => {
    if (!textareaRef.current) return;
    const cursorPos = textareaRef.current.selectionStart;
    const textBeforeCursor = effectiveInput.slice(0, cursorPos);
    const textAfterCursor = effectiveInput.slice(cursorPos);

    // Replace the trailing '@query' with '@docName '
    const updatedBefore = textBeforeCursor.replace(/@([^\s]*)$/, `@${docName} `);
    const fullNewText = updatedBefore + textAfterCursor;

    updateInput(fullNewText);
    setShowMentionMenu(false);

    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(updatedBefore.length, updatedBefore.length);
      }
    }, 0);
  };

  // Insert selected slash command into the textarea
  const selectSlashCommand = (item) => {
    if (!textareaRef.current) return;
    const fullNewText = `${item.cmd} `;
    updateInput(fullNewText);
    setShowSlashMenu(false);

    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(fullNewText.length, fullNewText.length);
      }
    }, 0);
  };

  const handleKeyDown = (e) => {
    // Slash commands navigation
    if (showSlashMenu && matchingSlashCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((prev) => (prev + 1) % matchingSlashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((prev) => (prev - 1 + matchingSlashCommands.length) % matchingSlashCommands.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        selectSlashCommand(matchingSlashCommands[slashIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowSlashMenu(false);
        return;
      }
    }

    // Mention navigation
    if (showMentionMenu && matchingDocuments.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((prev) => (prev + 1) % matchingDocuments.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((prev) => (prev - 1 + matchingDocuments.length) % matchingDocuments.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        selectDocumentTag(matchingDocuments[mentionIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowMentionMenu(false);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      setShowMentionMenu(false);
      setShowSlashMenu(false);
      const hasImages = effectiveAttachedImages && effectiveAttachedImages.length > 0;
      if ((!effectiveInput.trim() && !hasImages) || loading) return;

      let textToSend = effectiveInput.trim();
      if (!textToSend && hasImages) {
        textToSend = 'Analyze the attached image and solve the query or explain the data.';
      }

      if (onSubmit) {
        onSubmit(e, effectiveAttachedImages, textToSend);
      }
      updateInput('');
    }
  };

  const formatModelInfo = (model) => {
    const rawId = model?.id || '';
    const rawName = model?.name || rawId;

    let cleanTitle = rawName
      .replace(/^models\//i, '')
      .replace(/^gemini\//i, '')
      .replace(/^gemini-/i, '')
      .replace(/^openai\//i, '')
      .replace(/^groq\//i, '')
      .replace(/^anthropic\//i, '')
      .replace(/^bedrock\//i, '')
      .replace(/^us\./i, '')
      .replace(/:0$/i, '')
      .replace(/-v1$/i, '')
      .replace(/-/g, ' ');

    cleanTitle = cleanTitle
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');

    const lower = (rawId + ' ' + rawName).toLowerCase();
    let subtitle = 'General intelligence';

    if (lower.includes('deepseek') || lower.includes('r1')) {
      subtitle = 'Deep scientific reasoning & critique';
    } else if (lower.includes('nova-2-lite') || lower.includes('nova 2 lite') || lower.includes('nova 2')) {
      subtitle = '1M Context & High-Throughput Literature Reviews';
    } else if (lower.includes('nova-lite') || lower.includes('nova lite')) {
      subtitle = 'Fastest answers & lowest latency';
    } else if (lower.includes('deep-research') || lower.includes('deep research') || lower.includes('research')) {
      subtitle = 'Autonomous research agent';
    } else if (lower.includes('gemma') || lower.includes('llama')) {
      subtitle = 'Open foundation weights';
    } else if (lower.includes('lite') || lower.includes('8b') || lower.includes('haiku') || lower.includes('mini')) {
      subtitle = 'Fastest answers & lowest latency';
    } else if (lower.includes('pro') || lower.includes('opus') || lower.includes('o1') || lower.includes('o3')) {
      subtitle = 'Advanced reasoning & STEM';
    } else if (lower.includes('omni')) {
      subtitle = 'Multimodal reasoning';
    } else if (lower.includes('flash') || lower.includes('turbo')) {
      subtitle = 'All-around balance & speed';
    }

    return {
      title: cleanTitle || 'Select Model',
      rawId: rawId,
      subtitle: subtitle,
      provider: model?.provider?.toUpperCase() || 'LLM'
    };
  };

  const filteredModels = useMemo(() => {
    const blacklisted = [
      'tts', 'lyria', 'robotics', 'computer-use', 
      'imagen', 'embedding', 'aqa', '2.5-flash', '2.5-pro'
    ];
    
    const seen = new Set();
    const result = [];

    (availableModels || []).forEach((m) => {
      const raw = (m.id || '').toLowerCase();
      const isBad = blacklisted.some((bad) => raw.includes(bad));
      if (!isBad && !seen.has(m.id)) {
        seen.add(m.id);
        result.push(m);
      }
    });

    return result;
  }, [availableModels]);

  const groupedModels = useMemo(() => {
    const groups = {};
    filteredModels.forEach((model) => {
      const prov = (model.provider || 'custom').toLowerCase();
      if (!groups[prov]) {
        groups[prov] = [];
      }
      groups[prov].push(model);
    });
    return groups;
  }, [filteredModels]);

  useEffect(() => {
    if (isDropdownOpen && currentModel) {
      const activeObj = filteredModels.find((m) => m.id === currentModel);
      if (activeObj) {
        setExpandedProvider(activeObj.provider?.toLowerCase() || null);
      }
    }
  }, [isDropdownOpen, currentModel, filteredModels]);

  const slashMenuRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsDropdownOpen(false);
      }
      if (lensDropdownRef.current && !lensDropdownRef.current.contains(event.target)) {
        setIsLensDropdownOpen(false);
      }
      if (matrixMenuRef.current && !matrixMenuRef.current.contains(event.target)) {
        setIsMatrixMenuOpen(false);
      }
      if (mentionMenuRef.current && !mentionMenuRef.current.contains(event.target)) {
        setShowMentionMenu(false);
      }
      if (slashMenuRef.current && !slashMenuRef.current.contains(event.target)) {
        setShowSlashMenu(false);
      }
      if (attachMenuRef.current && !attachMenuRef.current.contains(event.target)) {
        setIsAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const toggleDoc = (docName) => {
    if (!setSelectedDocs) return;
    if (selectedDocs.includes(docName)) {
      setSelectedDocs(selectedDocs.filter((name) => name !== docName));
    } else {
      setSelectedDocs([...selectedDocs, docName]);
    }
  };

  const toggleSelectAll = () => {
    if (!setSelectedDocs) return;
    if (selectedDocs.length === documents.length) {
      setSelectedDocs([]);
    } else {
      setSelectedDocs(documents.map((d) => d.doc_name));
    }
  };

  const getScopeLabel = () => {
    if (!documents || documents.length === 0) return 'No papers';
    if (selectedDocs.length === 0 || selectedDocs.length === documents.length) {
      return `All (${documents.length})`;
    }
    return `${selectedDocs.length} of ${documents.length}`;
  };

  const selectedModelObj = filteredModels.find((m) => m.id === currentModel) || filteredModels[0];
  const currentFormatted = formatModelInfo(selectedModelObj);

  const activeModeObj = useMemo(() => {
    return allAvailableModes.find((m) => m.id === currentMode) || allAvailableModes[0] || {
      id: 'assistant',
      name: 'Paper Assistant',
      short_name: 'Paper Assistant',
    };
  }, [allAvailableModes, currentMode]);

  return (
    <div className="w-full px-4 pb-4 pt-1 bg-gradient-to-t from-zinc-950 via-zinc-950/90 to-transparent shrink-0 relative z-30 transition-colors">
      {/* Floating Capsule Bar (above chat input box): Left = Document Pill, Right = Query Navigator (Three Dots) */}
      <div className="max-w-3xl mx-auto mb-1.5 flex items-center justify-between pointer-events-auto">
        {/* Left Side: Document Pill (when writer button is active) */}
        {hasWriterButton ? (
          <div
            onClick={onToggleWriter}
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-zinc-700 rounded-full text-[11px] text-zinc-300 hover:text-zinc-100 shadow-md transition-all cursor-pointer select-none group animate-in fade-in slide-in-from-bottom-2 duration-150"
          >
            <FileText className="h-3 w-3 text-zinc-400 group-hover:text-amber-400 transition-colors shrink-0" />
            <span className="font-medium text-[11px] tracking-tight truncate max-w-[160px]">
              {writerDocTitle || 'Document'}
            </span>
            {onDismissWriterBadge && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDismissWriterBadge();
                }}
                className="p-0.5 -mr-0.5 rounded-full text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
                title="Dismiss"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            )}
          </div>
        ) : (
          <div />
        )}

        {/* Right Side: Query Navigator (Three Dots Pill Button, always present, without a cross) */}
        <QueryNavigator messages={messages} onDeleteChat={onDeleteChat} />
      </div>

      <form
        onSubmit={handleFormSubmit}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(false);
        }}
        onDrop={handleDrop}
        className={`max-w-3xl mx-auto bg-zinc-900 hover:bg-zinc-900/95 border ${
          isDragging
            ? 'border-zinc-500 bg-zinc-800/20 ring-1 ring-zinc-500/20'
            : 'border-zinc-800 hover:border-zinc-700/80 focus-within:border-zinc-650'
        } rounded-xl p-2.5 flex flex-col gap-1.5 transition-all shadow-lg relative`}
      >
        {/* Slash Command Autocomplete Menu */}
        {showSlashMenu && matchingSlashCommands.length > 0 && (
          <div
            ref={slashMenuRef}
            className="absolute bottom-full left-3 mb-2.5 w-80 max-h-60 overflow-y-auto bg-zinc-900/95 border border-zinc-800 rounded-xl p-1.5 shadow-2xl backdrop-blur-xl z-50 animate-in fade-in zoom-in-95 duration-100"
          >
            <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 py-1 tracking-wider border-b border-zinc-800/80 mb-1 flex items-center justify-between font-mono">
              <span>Academic Slash Commands</span>
              <span className="text-[9px] text-zinc-600 font-normal">↵ to select</span>
            </div>
            <div className="space-y-0.5">
              {matchingSlashCommands.map((item, idx) => {
                const isFocused = idx === slashIndex;
                return (
                  <button
                    key={item.cmd}
                    type="button"
                    onClick={() => selectSlashCommand(item)}
                    onMouseEnter={() => setSlashIndex(idx)}
                    className={`w-full flex items-start gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                      isFocused
                        ? 'bg-zinc-800 text-zinc-100 font-medium'
                        : 'text-zinc-300 hover:bg-zinc-800/50'
                    }`}
                  >
                    <span className="font-mono text-zinc-100 font-bold shrink-0 text-[11.5px] mt-0.5">{item.cmd}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[11.5px] font-semibold text-zinc-200">{item.label}</div>
                      <div className="text-[10.5px] text-zinc-400 truncate">{item.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* @ Mention Document Autocomplete Menu */}
        {showMentionMenu && matchingDocuments.length > 0 && (
          <div
            ref={mentionMenuRef}
            className="absolute bottom-full left-3 mb-2.5 w-80 max-h-60 overflow-y-auto bg-zinc-900/95 border border-zinc-800 rounded-xl p-1.5 shadow-2xl backdrop-blur-xl z-50 animate-in fade-in zoom-in-95 duration-100"
          >
            <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 py-1 tracking-wider border-b border-zinc-800/80 mb-1 flex items-center justify-between font-mono">
              <span>Indexed Research Documents</span>
              <span className="text-[9px] text-zinc-600 font-normal">↵ to tag</span>
            </div>
            <div className="space-y-0.5">
              {matchingDocuments.map((doc, idx) => {
                const isFocused = idx === mentionIndex;
                return (
                  <button
                    key={doc}
                    type="button"
                    onClick={() => selectDocumentTag(doc)}
                    onMouseEnter={() => setMentionIndex(idx)}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                      isFocused
                        ? 'bg-zinc-800 text-zinc-100 font-medium'
                        : 'text-zinc-300 hover:bg-zinc-800/50'
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                    <span className="truncate flex-1 font-mono text-[11.5px]">{doc}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Attached Research Papers & Images Preview Tray */}
        {((effectiveAttachedDocs && effectiveAttachedDocs.length > 0) || 
          (effectiveAttachedImages && effectiveAttachedImages.length > 0) || 
          uploadingFiles.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 px-2 pb-1.5 border-b border-zinc-800/60 max-h-32 overflow-y-auto">
            {/* Uploading Paper Chips */}
            {uploadingFiles.map((name) => (
              <div
                key={`uploading-${name}`}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-800 border border-zinc-700 text-zinc-300 text-xs font-mono animate-pulse"
              >
                <Loader2 className="h-3 w-3 animate-spin text-zinc-300 shrink-0" />
                <span className="truncate max-w-[180px]">{name}</span>
                <span className="text-[10px] text-zinc-400">indexing...</span>
              </div>
            ))}

            {/* Attached Paper Chips */}
            {effectiveAttachedDocs.map((docName) => (
              <div
                key={docName}
                className="group flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-800/90 border border-zinc-700/60 text-zinc-200 text-xs font-sans hover:border-zinc-600 transition-colors shadow-sm"
              >
                <FileText className="h-3 w-3 text-zinc-300 shrink-0" />
                <span className="truncate max-w-[200px] text-[11.5px]" title={docName}>{docName}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveAttachedDoc(docName)}
                  title="Remove attached paper"
                  className="text-zinc-500 hover:text-rose-400 transition-colors p-0.5 rounded cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}

            {/* Attached Image Chips with Extraction Status */}
            {effectiveAttachedImages.map((img) => (
              <div
                key={img.id}
                className="group flex items-center gap-2 px-2.5 py-1 rounded-md bg-zinc-800/90 border border-zinc-700/60 text-zinc-200 text-xs font-sans hover:border-zinc-600 transition-colors shadow-sm"
              >
                {img.previewUrl ? (
                  <img
                    src={img.previewUrl}
                    alt={img.name}
                    className="h-4 w-4 rounded object-cover border border-zinc-700 shrink-0"
                  />
                ) : (
                  <Image className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                )}
                <span className="truncate max-w-[150px] text-[11.5px] font-medium" title={img.name}>
                  {img.name}
                </span>

                {img.isExtracting ? (
                  <div className="flex items-center gap-1 text-[10px] text-sky-400 font-mono animate-pulse">
                    <Loader2 className="h-2.5 w-2.5 animate-spin shrink-0" />
                    <span>extracting...</span>
                  </div>
                ) : img.error ? (
                  <span className="text-[10px] text-rose-400 font-mono" title={img.error}>
                    error
                  </span>
                ) : img.warning ? (
                  <span className="text-[9.5px] font-mono text-amber-400 bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/20" title={img.warning}>
                    attached
                  </span>
                ) : (
                  <span className="text-[9.5px] font-mono text-emerald-400 bg-emerald-500/10 px-1.5 py-0.2 rounded border border-emerald-500/20">
                    extracted
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => handleRemoveAttachedImage(img.id)}
                  title="Remove attached image"
                  className="text-zinc-500 hover:text-rose-400 transition-colors p-0.5 rounded cursor-pointer ml-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Vision Notice / Tip Banner */}
        {visionNotice && (
          <div className="mx-2 px-3 py-1.5 rounded-md bg-zinc-800 border border-zinc-700 text-zinc-300 text-xs flex items-center justify-between gap-2 shadow-sm">
            <div className="flex items-center gap-1.5 truncate">
              <Sparkles className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
              <span className="truncate">{visionNotice}</span>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="underline font-semibold text-zinc-200 hover:text-white shrink-0 cursor-pointer ml-1"
                >
                  Settings
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setVisionNotice(null)}
              className="text-zinc-400 hover:text-white p-0.5 cursor-pointer shrink-0"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Upload Error Banner */}
        {uploadError && (
          <div className="mx-2 px-2.5 py-1 rounded-md bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center justify-between">
            <span className="truncate">{uploadError}</span>
            <button
              type="button"
              onClick={() => setUploadError(null)}
              className="text-rose-400 hover:text-zinc-100 p-0.5 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Textarea Input */}
        <textarea
          ref={textareaRef}
          rows={2}
          placeholder={
            !availableModels || availableModels.length === 0
              ? 'Add an API key to start research chat, or type @ to tag a paper...'
              : 'Message ScholarsMate or type @ to tag a file...'
          }
          value={effectiveInput}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          className="w-full bg-transparent text-[12.5px] text-zinc-100 placeholder-zinc-500 focus:outline-none resize-none px-2 pt-0.5 font-sans leading-relaxed"
        />

        {/* Bottom Control & Tool Row */}
        <div className="flex items-center justify-between pt-0.5 px-0.5">
          {/* Left Action Toolbar */}
          <div className="flex items-center gap-1">
            {/* 9-Dots Matrix Menu Button */}
            <div className="relative" ref={matrixMenuRef}>
              <button
                type="button"
                onClick={() => setIsMatrixMenuOpen((prev) => !prev)}
                title="Workspace Tools & Scoped Documents"
                className={`p-1 rounded-md transition-colors cursor-pointer ${
                  isMatrixMenuOpen
                    ? 'text-zinc-100 bg-zinc-800'
                    : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/60'
                }`}
              >
                <LayoutGrid className="h-3 w-3" />
              </button>

              {/* 9-Dots Matrix Menu Popover */}
              {isMatrixMenuOpen && (
                <div className="absolute bottom-full left-0 mb-2.5 w-80 bg-zinc-900 border border-zinc-800 rounded-xl p-2 shadow-2xl backdrop-blur-xl z-50 text-zinc-200 animate-in fade-in zoom-in-95 duration-100">
                  {/* Scoped Documents Header */}
                  <div className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 font-mono border-b border-zinc-800 mb-1.5 flex items-center justify-between">
                    <span>Scoped Documents ({getScopeLabel()})</span>
                    {documents.length > 0 && (
                      <button
                        type="button"
                        onClick={toggleSelectAll}
                        className="text-amber-400 hover:underline cursor-pointer lowercase font-sans font-normal text-[10.5px]"
                      >
                        
                      </button>
                    )}
                  </div>

                  {/* Scoped Documents List */}
                  <div className="max-h-40 overflow-y-auto space-y-0.5 pr-0.5 mb-2 border-b border-zinc-800/80 pb-1.5">
                    {documents.length === 0 ? (
                      <p className="text-[11px] text-zinc-500 py-2 text-center font-mono">No PDFs attached to this chat or workspace.</p>
                    ) : (
                      documents.map((doc) => {
                        const isSelected = selectedDocs.length === 0 || selectedDocs.includes(doc.doc_name);
                        return (
                          <div
                            key={doc.doc_name}
                            onClick={() => toggleDoc(doc.doc_name)}
                            className={`flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-zinc-800 text-zinc-100 font-medium'
                                : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'
                            }`}
                          >
                            {isSelected ? (
                              <CheckSquare className="h-3.5 w-3.5 text-zinc-200 shrink-0" />
                            ) : (
                              <Square className="h-3.5 w-3.5 text-zinc-600 shrink-0" />
                            )}
                            <span className="truncate flex-1 text-[11.5px]">{doc.doc_name}</span>
                            <span className="text-[9.5px] font-mono text-zinc-500">{doc.chunk_count}c</span>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Tools & Actions */}
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (onOpenLitReview) onOpenLitReview();
                        setIsMatrixMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800/60 transition-colors cursor-pointer text-left"
                    >
                      <BookOpen className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Literature Review Studio</span>
                    </button>

                    {onExportTranscript && (
                      <button
                        type="button"
                        onClick={() => {
                          onExportTranscript();
                          setIsMatrixMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800/60 transition-colors cursor-pointer text-left"
                      >
                        <Download className="h-3.5 w-3.5 text-zinc-400" />
                        <span>Export Chat Transcript</span>
                      </button>
                    )}

                    {onClearMessages && (
                      <button
                        type="button"
                        onClick={() => {
                          onClearMessages();
                          setIsMatrixMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-rose-400/90 hover:text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer text-left"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Clear Chat History</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Hidden File Input for Paper Attachment (.pdf) */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf"
              multiple
              onChange={handleFileChange}
              className="hidden"
            />

            {/* Hidden File Input for Image Upload (.png, .jpg, .jpeg, .jfif) */}
            <input
              ref={imageInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.jfif,image/png,image/jpeg"
              multiple
              onChange={handleImageChange}
              className="hidden"
            />

            {/* Attachment Options Popover Menu */}
            <div className="relative" ref={attachMenuRef}>
              <button
                type="button"
                onClick={() => setIsAttachMenuOpen((prev) => !prev)}
                disabled={uploadingFiles.length > 0}
                className={`p-1 rounded-md transition-colors cursor-pointer ${
                  isAttachMenuOpen
                    ? 'text-zinc-100 bg-zinc-800'
                    : uploadingFiles.length > 0
                    ? 'text-zinc-300 bg-zinc-800 animate-pulse'
                    : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/60'
                }`}
                title="Add attachment"
              >
                {uploadingFiles.length > 0 ? (
                  <Loader2 className="h-3 w-3 animate-spin text-zinc-300" />
                ) : (
                  <Plus className={`h-3 w-3 transition-transform duration-150 ${isAttachMenuOpen ? 'rotate-45 text-zinc-100' : ''}`} />
                )}
              </button>

              {/* Small Brain Memory Toggle (mutes memory injection into queries while keeping recording active) */}
              <button
                type="button"
                onClick={handleToggleBrainInject}
                disabled={!brainRecordingEnabled}
                aria-label={
                  !brainRecordingEnabled
                    ? 'Brain is paused in Brain settings'
                    : brainInjectEnabled
                    ? 'Disable Brain memory injection for queries'
                    : 'Enable Brain memory injection for queries'
                }
                aria-pressed={brainRecordingEnabled && brainInjectEnabled}
                title={
                  !brainRecordingEnabled
                    ? 'Brain is completely paused (re-enable in Brain window)'
                    : brainInjectEnabled
                    ? 'Brain active: injecting memories into queries (click to mute; still records)'
                    : 'Brain muted for queries (still recording memories; click to enable)'
                }
                className={`p-1 rounded-md transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  brainRecordingEnabled && brainInjectEnabled
                    ? 'text-amber-400 bg-amber-500/10 hover:bg-amber-500/20'
                    : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/60'
                }`}
              >
                <Brain className="h-3.5 w-3.5" />
              </button>

              {/* Popover Menu with the 2 Requested Options */}
              {isAttachMenuOpen && (
                <div className="absolute bottom-full left-0 mb-2.5 w-56 bg-zinc-900 border border-zinc-800 rounded-xl p-1.5 shadow-2xl backdrop-blur-xl z-50 text-zinc-200 animate-in fade-in zoom-in-95 duration-100">
                  <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 py-1 tracking-wider border-b border-zinc-800/80 mb-1 font-mono">
                    Add Attachment
                  </div>

                  {/* Option 1: Attach paper (.pdf) */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsAttachMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800/80 transition-colors cursor-pointer text-left group"
                  >
                    <div className="p-1 rounded-md bg-zinc-800 border border-zinc-700 text-zinc-300 group-hover:bg-zinc-750 shrink-0">
                      <FileText className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-200">Attach paper (.pdf)</div>
                      <div className="text-[10.5px] text-zinc-500 truncate">Index research paper</div>
                    </div>
                  </button>

                  {/* Option 2: Upload image (.png, .jpg, .jpeg, .jfif) */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsAttachMenuOpen(false);
                      imageInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800/80 transition-colors cursor-pointer text-left group"
                  >
                    <div className="p-1 rounded-md bg-sky-500/10 text-sky-400 group-hover:bg-sky-500/20 shrink-0">
                      <Image className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-200">Upload image</div>
                      <div className="text-[10.5px] text-zinc-500 truncate">.png, .jpg, .jpeg, .jfif with data/query</div>
                    </div>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Right Controls: Assistant Mode Dropdown, Model Pill, Submit */}
          <div className="flex items-center gap-2">
            {/* Assistant Mode Dropdown (Paper Assistant vs General Assistant) */}
            <div className="relative" ref={lensDropdownRef}>
              <button
                type="button"
                onClick={() => setIsLensDropdownOpen((prev) => !prev)}
                className="flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium text-zinc-300 hover:text-zinc-100 bg-zinc-800/80 hover:bg-zinc-750 border border-zinc-700/60 transition-all cursor-pointer select-none"
                title={`Active Assistant: ${currentMode === 'general' || currentMode === 'teacher' ? 'General Assistant' : 'Paper Assistant'}`}
              >
                {currentMode === 'general' || currentMode === 'teacher' ? (
                  <Sparkles className="h-3 w-3 text-purple-400 shrink-0" />
                ) : (
                  <FileText className="h-3 w-3 text-blue-400 shrink-0" />
                )}
                <span className="truncate max-w-[125px] text-[11px]">
                  {currentMode === 'general' || currentMode === 'teacher' ? 'General Assistant' : 'Paper Assistant'}
                </span>
                <ChevronDown className={`h-2.5 w-2.5 text-zinc-500 transition-transform duration-150 ${isLensDropdownOpen ? 'rotate-180 text-zinc-200' : ''}`} />
              </button>

              {/* Assistant Mode Dropdown Popover */}
              {isLensDropdownOpen && (
                <div className="absolute bottom-full right-0 mb-2.5 w-64 bg-zinc-900/98 border border-zinc-800 rounded-xl p-2 shadow-2xl backdrop-blur-xl z-50 animate-in fade-in zoom-in-95 duration-150 text-zinc-200">
                  <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 py-1 tracking-wider border-b border-zinc-800 mb-1.5 flex items-center justify-between">
                    <span>Assistant Mode</span>
                    <span className="text-[9px] text-zinc-600 font-normal">2 modes</span>
                  </div>

                  <div className="space-y-1">
                    {/* Option 1: Paper Assistant */}
                    <button
                      type="button"
                      onClick={() => {
                        if (onModeChange) onModeChange('assistant');
                        setIsLensDropdownOpen(false);
                      }}
                      className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-all cursor-pointer ${
                        currentMode === 'assistant' || !currentMode || currentMode === 'research'
                          ? 'bg-zinc-800 border border-zinc-700 text-zinc-100'
                          : 'hover:bg-zinc-800/50 text-zinc-300 border border-transparent'
                      }`}
                    >
                      <div className="p-1 rounded-md bg-blue-500/10 text-blue-400 shrink-0 mt-0.5">
                        <FileText className="h-3.5 w-3.5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium">Paper Assistant</span>
                          {(currentMode === 'assistant' || !currentMode || currentMode === 'research') && (
                            <Check className="h-3.5 w-3.5 text-blue-400 shrink-0" />
                          )}
                        </div>
                        <div className="text-[10.5px] text-zinc-400 mt-0.5 leading-snug">
                          Strict document RAG: 100% grounded in your uploaded materials with exact citations.
                        </div>
                      </div>
                    </button>

                    {/* Option 2: General Assistant */}
                    <button
                      type="button"
                      onClick={() => {
                        if (onModeChange) onModeChange('general');
                        setIsLensDropdownOpen(false);
                      }}
                      className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-all cursor-pointer ${
                        currentMode === 'general' || currentMode === 'teacher'
                          ? 'bg-zinc-800 border border-zinc-700 text-zinc-100'
                          : 'hover:bg-zinc-800/50 text-zinc-300 border border-transparent'
                      }`}
                    >
                      <div className="p-1 rounded-md bg-purple-500/10 text-purple-400 shrink-0 mt-0.5">
                        <Sparkles className="h-3.5 w-3.5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium">General Assistant</span>
                          {(currentMode === 'general' || currentMode === 'teacher') && (
                            <Check className="h-3.5 w-3.5 text-purple-400 shrink-0" />
                          )}
                        </div>
                        <div className="text-[10.5px] text-zinc-400 mt-0.5 leading-snug">
                          Hybrid RAG: Relates your documents to broader theory, background, & general knowledge.
                        </div>
                      </div>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Model Selector Pill */}
            {filteredModels && filteredModels.length > 0 ? (
              <div className="relative" ref={dropdownRef}>
                <button
                  type="button"
                  onClick={() => setIsDropdownOpen((prev) => !prev)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-zinc-300 hover:text-zinc-100 bg-zinc-800/80 hover:bg-zinc-750 border border-zinc-700/60 font-mono transition-all cursor-pointer"
                >
                  <span className="text-amber-400 font-mono text-[10.5px]">@</span>
                  <span className="truncate max-w-[120px] text-[11px] font-mono">{currentFormatted.rawId || currentFormatted.title}</span>
                  <ChevronDown className={`h-2.5 w-2.5 text-zinc-500 transition-transform duration-150 ${isDropdownOpen ? 'rotate-180 text-amber-400' : ''}`} />
                </button>

                {/* Model Selector Dropdown Popover */}
                {isDropdownOpen && (
                  <div className="absolute bottom-full right-0 mb-2.5 w-72 bg-zinc-900/98 border border-zinc-800 rounded-xl p-2 shadow-2xl backdrop-blur-xl z-50 animate-in fade-in zoom-in-95 duration-150 text-zinc-200">
                    <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 py-1 tracking-wider border-b border-zinc-800 mb-1.5 flex items-center justify-between">
                      <span>Available Models</span>
                      <span className="text-[9px] text-zinc-600 font-normal">{filteredModels.length} active</span>
                    </div>

                    <div className="max-h-64 overflow-y-auto space-y-1 pr-0.5">
                      {Object.entries(groupedModels).map(([providerKey, modelsList]) => {
                        const isExpanded = expandedProvider === providerKey;
                        const hasActiveModel = modelsList.some((m) => m.id === currentModel);

                        return (
                          <div
                            key={providerKey}
                            className="border border-zinc-800/60 rounded-lg overflow-hidden bg-zinc-900/40"
                          >
                            <button
                              type="button"
                              onClick={() => setExpandedProvider(isExpanded ? null : providerKey)}
                              className={`w-full flex items-center justify-between px-2.5 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                                hasActiveModel ? 'text-amber-400 font-semibold' : 'text-zinc-300 hover:bg-zinc-800/50 hover:text-zinc-100'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 truncate">
                                <span className="uppercase tracking-wide text-[11px]">{providerKey}</span>
                                <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700/50">
                                  {modelsList.length}
                                </span>
                              </div>
                              {isExpanded ? (
                                <ChevronDown className="h-3 w-3 text-zinc-400" />
                              ) : (
                                <ChevronRight className="h-3 w-3 text-zinc-500" />
                              )}
                            </button>

                            {isExpanded && (
                              <div className="px-1 pb-1 pt-0.5 space-y-0.5 border-t border-zinc-800/50 bg-zinc-950/40 max-h-40 overflow-y-auto">
                                {modelsList.map((model) => {
                                  const isSelected = model.id === currentModel;
                                  const info = formatModelInfo(model);

                                  return (
                                    <div
                                      key={model.id}
                                      onClick={() => {
                                        if (onModelChange) onModelChange(model.id);
                                        setIsDropdownOpen(false);
                                      }}
                                      className={`flex items-center justify-between px-2 py-1.5 rounded-md cursor-pointer transition-all ${
                                        isSelected
                                          ? 'bg-zinc-800 border border-zinc-700 text-zinc-100'
                                          : 'hover:bg-zinc-900 text-zinc-300 border border-transparent'
                                      }`}
                                    >
                                      <div className="min-w-0 pr-2">
                                        <div className="text-[11.5px] font-medium truncate font-mono">{model.id}</div>
                                        <div className="text-[9.5px] text-zinc-500 truncate">
                                          {info.subtitle}
                                        </div>
                                      </div>

                                      {isSelected && (
                                        <Check className="h-3.5 w-3.5 text-zinc-100 shrink-0" />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenSettings}
                className="flex items-center gap-1.5 text-xs text-zinc-200 hover:text-white font-medium px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-750 border border-zinc-700 transition-colors cursor-pointer"
              >
                <Key className="h-3 w-3" />
                <span>Add API Key</span>
              </button>
            )}

            {/* One button for Send and Stop, so focus stays put when loading flips. Stop must
                preventDefault: the abort settles inside this click, React re-renders the button as
                type="submit" with the prompt restored, and the click would then submit it again. */}
            <button
              type={loading ? 'button' : 'submit'}
              onClick={loading ? (e) => { e.preventDefault(); onStop(); } : undefined}
              disabled={!loading && !effectiveInput.trim() && (!effectiveAttachedImages || effectiveAttachedImages.length === 0)}
              aria-label={loading ? 'Stop generating' : 'Send message'}
              className="h-6.5 w-6.5 rounded-full bg-zinc-100 hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-600 text-zinc-950 flex items-center justify-center transition-all cursor-pointer shadow-xs active:scale-95 shrink-0"
              title={loading ? 'Stop generating' : 'Send Message'}
            >
              {loading ? <Square className="h-2.5 w-2.5 fill-current" /> : <ArrowUp className="h-3 w-3 stroke-[2.5]" />}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}