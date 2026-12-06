import axios from 'axios';

export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.DEV ? 'http://localhost:8000/api' : '/api');

/**
 * Gets or creates a persistent anonymous Guest UUID.
 */
export const getGuestId = () => {
  let guestId = localStorage.getItem('scholarsmate_guest_id');
  if (!guestId) {
    guestId =
      'guest_' +
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).substring(2, 15) + Date.now().toString(36));
    localStorage.setItem('scholarsmate_guest_id', guestId);
  }
  return guestId;
};

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Always attach persistent Guest ID so expired-token fallback stays on the same guest identity.
apiClient.interceptors.request.use((config) => {
  const googleToken = localStorage.getItem('scholarsmate_auth_token');
  if (googleToken) {
    config.headers['Authorization'] = `Bearer ${googleToken}`;
  }
  config.headers['X-Guest-ID'] = getGuestId();
  return config;
});

// Functions that return true while the user has edits not yet saved (the writer registers one).
// ponytail: a 401 with unsaved edits skips the reload, so the token stays and the writer's own
// retry keeps failing until the user saves elsewhere or signs in again; add a re-auth prompt if it matters.
export const unsavedGuards = new Set();

// Automatically catch 401 Unauthorized (expired Google token) and revert cleanly to Guest Mode
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response && error.response.status === 401) {
      const existingToken = localStorage.getItem('scholarsmate_auth_token');
      if (existingToken && ![...unsavedGuards].some((hasUnsaved) => hasUnsaved())) {
        console.warn('Google session expired. Clearing token and reverting to guest mode.');
        localStorage.removeItem('scholarsmate_auth_token');
        window.location.reload();
      }
    }
    return Promise.reject(error);
  }
);

// =============================================================================
// BYOK & CLIENT-SIDE MODEL CONFIGURATION (NO HARDCODED DEFAULTS)
// =============================================================================

/**
 * Probes the backend discovery endpoint to test a key and return available models.
 * @param {string} apiKey - API key to validate.
 * @param {string} [provider="auto"] - Provider identifier or 'auto'.
 * @param {string|null} [baseUrl=null] - Optional custom API base URL for custom proxies.
 */
export const fetchModelsFromKey = async (apiKey, provider = 'auto', baseUrl = null) => {
  try {
    const payload = {
      api_key: apiKey,
      provider: provider,
    };
    if (baseUrl && baseUrl.trim()) {
      payload.base_url = baseUrl.trim();
    }
    const response = await apiClient.post('/byok/fetch-models', payload);
    return response.data; // Returns [{ id, name, provider }]
  } catch (error) {
    console.error('Failed to discover models for key:', error.response?.data || error.message);
    throw error;
  }
};

export const DEFAULT_SERVER_MODELS = [
  {
    id: 'bedrock/us.amazon.nova-lite-v1:0',
    name: 'Amazon Nova Lite v1',
    provider: 'bedrock',
    description: 'Fastest answers & lowest latency (General Q&A)',
  },
  {
    id: 'bedrock/us.amazon.nova-2-lite-v1:0',
    name: 'Amazon Nova 2 Lite',
    provider: 'bedrock',
    description: '1M Context & High-Throughput Literature Reviews',
  },
];

/**
 * Retrieves saved API keys, discovered models, and current active model from localStorage.
 * Combines default server-funded models with user's personal BYOK models.
 */
export const getSavedBYOKConfig = () => {
  try {
    const keys = JSON.parse(localStorage.getItem('scholarsmate_byok_keys') || '{}');
    const customModels = JSON.parse(localStorage.getItem('scholarsmate_discovered_models') || '[]');

    // Merge default server models with user custom BYOK models without duplicates.
    // Explicitly purge any deprecated or removed Bedrock models that were previously cached in localStorage.
    const serverIds = new Set(DEFAULT_SERVER_MODELS.map((m) => m.id));
    const uniqueCustom = (customModels || []).filter(
      (m) => !serverIds.has(m.id) && m.provider !== 'bedrock'
    );
    if (uniqueCustom.length !== (customModels || []).length) {
      localStorage.setItem('scholarsmate_discovered_models', JSON.stringify(uniqueCustom));
    }
    const allModels = [...DEFAULT_SERVER_MODELS, ...uniqueCustom];

    let activeModel = localStorage.getItem('scholarsmate_active_model') || '';

    // If active model is missing or orphaned, default to Amazon Nova Lite
    const isValidModel = allModels.some((m) => m.id === activeModel);
    if (!isValidModel && allModels.length > 0) {
      activeModel = allModels[0].id;
      localStorage.setItem('scholarsmate_active_model', activeModel);
    }

    return { keys, discoveredModels: allModels, activeModel };
  } catch {
    return { keys: {}, discoveredModels: DEFAULT_SERVER_MODELS, activeModel: DEFAULT_SERVER_MODELS[0].id };
  }
};

/**
 * Persists updated API keys, discovered models, and active model to localStorage.
 */
export const saveBYOKConfig = (keys = null, discoveredModels = null, activeModel = null) => {
  if (keys !== null) {
    localStorage.setItem('scholarsmate_byok_keys', JSON.stringify(keys));
  }
  if (discoveredModels !== null) {
    localStorage.setItem('scholarsmate_discovered_models', JSON.stringify(discoveredModels));
  }
  if (activeModel !== null) {
    localStorage.setItem('scholarsmate_active_model', activeModel);
  }
};

// =============================================================================
// AUTH & IDENTITY API METHODS
// =============================================================================

/**
 * Fetches the currently authenticated profile or active guest session.
 * Gracefully falls back to Guest session if backend is offline.
 */
export const getCurrentUser = async () => {
  try {
    const response = await apiClient.get('/auth/me');
    return response.data;
  } catch (error) {
    // Return clean fallback guest session on network failure or offline backend
    return {
      id: getGuestId(),
      name: 'Guest User',
      email: null,
      is_guest: true,
      avatar_url: null,
    };
  }
};

/**
 * Saves Auth bearer token upon successful sign-in.
 */
export const setGoogleAuthToken = (token) => {
  localStorage.setItem('scholarsmate_auth_token', token);
};

export const setAuthToken = setGoogleAuthToken;

/**
 * Registers a new user with email and password.
 */
export const registerUserAPI = async ({ name, email, password }) => {
  const response = await apiClient.post('/auth/register', { name, email, password });
  if (response.data?.access_token) {
    setAuthToken(response.data.access_token);
  }
  return response.data;
};

/**
 * Logs in an existing user with email and password.
 */
export const loginUserAPI = async ({ email, password }) => {
  const response = await apiClient.post('/auth/login', { email, password });
  if (response.data?.access_token) {
    setAuthToken(response.data.access_token);
  }
  return response.data;
};

/**
 * Updates user profile details (display name, avatar).
 */
export const updateUserProfileAPI = async ({ name, avatar_url }) => {
  const response = await apiClient.put('/auth/profile', { name, avatar_url });
  return response.data;
};

/**
 * Gets saved academic profile preferences from localStorage.
 */
export const getSavedProfilePreferences = () => {
  try {
    const raw = localStorage.getItem('scholarsmate_profile_preferences');
    return raw ? JSON.parse(raw) : {
      citationStyle: 'APA 7th',
      academicField: 'Computer Science & AI',
      defaultLens: 'research',
    };
  } catch {
    return {
      citationStyle: 'APA 7th',
      academicField: 'Computer Science & AI',
      defaultLens: 'research',
    };
  }
};

/**
 * Persists academic profile preferences in localStorage.
 */
export const saveProfilePreferences = (prefs) => {
  localStorage.setItem('scholarsmate_profile_preferences', JSON.stringify(prefs));
};

/**
 * Exchanges Google token (ID token credential or OAuth access_token) with backend and sets auth token.
 */
export const googleLoginAPI = async (payload) => {
  const response = await apiClient.post('/auth/google', payload);
  if (response.data?.access_token) {
    setAuthToken(response.data.access_token);
  }
  return response.data;
};

/**
 * Clears auth token and reverts to guest mode.
 */
export const logoutUser = () => {
  localStorage.removeItem('scholarsmate_auth_token');
};

// =============================================================================
// CORE WORKSPACE & DOCUMENT METHODS
// =============================================================================

/**
 * Health check endpoint to verify backend status.
 */
export const checkHealth = async () => {
  try {
    const response = await apiClient.get('/health', { timeout: 2500 });
    return response.data;
  } catch {
    return { status: 'offline' };
  }
};

/**
 * Retrieves the catalog of indexed documents and chunk counts.
 * Returns empty document list on network failure.
 */
export const getDocuments = async () => {
  try {
    const response = await apiClient.get('/documents');
    return response.data;
  } catch (error) {
    return { documents: [] };
  }
};

/**
 * Uploads a single PDF file to the backend ingestion pipeline.
 * @param {File} file - PDF File object from input.
 */
export const uploadFile = async (file) => {
  const formData = new FormData();
  formData.append('file', file);
  const { keys } = getSavedBYOKConfig();
  if (keys && Object.keys(keys).length > 0) {
    formData.append('custom_keys', JSON.stringify(keys));
  }

  try {
    const response = await apiClient.post('/upload', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data;
  } catch (error) {
    console.error('Upload failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Creates a new research workspace by uploading and processing multiple PDF files.
 * @param {FileList|Array<File>} files - List or FileList of PDF files.
 * @param {string|null} [title=null] - Optional custom workspace title.
 */
export const createWorkspace = async (files, title = null) => {
  const formData = new FormData();
  Array.from(files).forEach((file) => {
    formData.append('files', file);
  });
  if (title) {
    formData.append('title', title);
  }
  const { keys } = getSavedBYOKConfig();
  if (keys && Object.keys(keys).length > 0) {
    formData.append('custom_keys', JSON.stringify(keys));
  }

  try {
    const response = await apiClient.post('/workspace/create', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data;
  } catch (error) {
    console.error('Workspace creation failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Adds and indexes additional PDF files into an existing workspace session.
 * @param {string} sessionId
 * @param {FileList|Array<File>} files
 */
export const addPapersToWorkspace = async (sessionId, files) => {
  const formData = new FormData();
  Array.from(files).forEach((file) => {
    formData.append('files', file);
  });
  const { keys } = getSavedBYOKConfig();
  if (keys && Object.keys(keys).length > 0) {
    formData.append('custom_keys', JSON.stringify(keys));
  }

  try {
    const response = await apiClient.post(`/workspace/${sessionId}/papers`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data;
  } catch (error) {
    console.error('Failed to add papers to workspace:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Removes a single document from an existing workspace.
 * @param {string} sessionId
 * @param {string} docName
 */
export const removePaperFromWorkspace = async (sessionId, docName) => {
  try {
    const response = await apiClient.delete(`/workspace/${sessionId}/papers/${encodeURIComponent(docName)}`);
    return response.data;
  } catch (error) {
    console.error(`Failed to remove paper '${docName}':`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Renames an existing workspace title.
 * @param {string} sessionId
 * @param {string} newTitle
 */
export const renameWorkspace = async (sessionId, newTitle) => {
  try {
    const response = await apiClient.patch(`/workspace/${sessionId}/rename`, {
      title: newTitle,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to rename workspace:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Fetches the paper catalog and extracted metadata for a specific workspace.
 * @param {string} sessionId
 */
export const getWorkspacePapers = async (sessionId) => {
  try {
    const response = await apiClient.get(`/workspace/${sessionId}/papers`);
    return response.data;
  } catch (error) {
    console.error('Failed to get workspace papers:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Retrieves all workspaces with their nested child chat sessions (up to 3).
 */
export const getWorkspacesAPI = async () => {
  try {
    const response = await apiClient.get('/workspaces');
    return response.data || [];
  } catch (error) {
    console.error('Failed to fetch workspaces:', error.response?.data || error.message);
    return [];
  }
};

/**
 * Creates a new chat session inside an existing workspace (enforcing max 3 chats).
 * @param {string} workspaceId
 * @param {string|null} [title=null]
 */
export const createWorkspaceChatAPI = async (workspaceId, title = null, seedMemoryIds = null) => {
  try {
    const payload = { title };
    if (seedMemoryIds && seedMemoryIds.length > 0) {
      payload.seed_memory_ids = seedMemoryIds;
    }
    const response = await apiClient.post(`/workspaces/${workspaceId}/chats`, payload);
    return response.data;
  } catch (error) {
    console.error('Failed to create workspace chat:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Renames an existing workspace.
 * @param {string} workspaceId
 * @param {string} newName
 */
export const renameWorkspaceAPI = async (workspaceId, newName) => {
  try {
    const response = await apiClient.patch(`/workspaces/${workspaceId}/rename`, { name: newName });
    return response.data;
  } catch (error) {
    console.error('Failed to rename workspace:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Renames an existing chat session.
 * @param {string} sessionId
 * @param {string} newTitle
 */
export const renameChatSessionAPI = async (sessionId, newTitle) => {
  try {
    const response = await apiClient.patch(`/sessions/${sessionId}/rename`, { title: newTitle });
    return response.data;
  } catch (error) {
    console.error('Failed to rename chat session:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Deletes a workspace and all its child chat sessions.
 * @param {string} workspaceId
 */
export const deleteWorkspaceAPI = async (workspaceId) => {
  try {
    const response = await apiClient.delete(`/workspaces/${workspaceId}`);
    return response.data;
  } catch (error) {
    console.error('Failed to delete workspace:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Retrieves atomic context points / memories recorded in other chats of the same workspace.
 * @param {string} workspaceId
 * @param {string|null} [excludeSessionId=null]
 */
export const getWorkspaceContextPointsAPI = async (workspaceId, excludeSessionId = null) => {
  try {
    const response = await apiClient.get(`/workspaces/${workspaceId}/context-points`, {
      params: excludeSessionId ? { exclude_session_id: excludeSessionId } : {},
    });
    return response.data?.context_points || [];
  } catch (error) {
    console.error('Failed to fetch workspace context points:', error);
    return [];
  }
};

/**
 * Pulls selected context points into target session as active memories.
 * @param {string} sessionId
 * @param {Array<string>} memoryIds
 */
export const importContextPointsAPI = async (sessionId, memoryIds) => {
  try {
    const response = await apiClient.post(`/sessions/${sessionId}/import-context`, {
      memory_ids: memoryIds,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to import context points:', error.response?.data || error.message);
    throw error;
  }
};


/**
 * Generates a structured multi-paper literature review using active keys and user filters.
 * @param {Array<string>} [docNames=[]] - Selected document filters.
 */
export const generateLiteratureReview = async (docNames = []) => {
  try {
    const { keys, activeModel } = getSavedBYOKConfig();
    const response = await apiClient.post('/workspace/literature-review', {
      doc_names: docNames && docNames.length > 0 ? docNames : [],
      model_name: activeModel || null,
      custom_keys: keys || {},
    });
    return response.data;
  } catch (error) {
    console.error('Literature review failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Extended literature review generation endpoint for the Literature Review Studio Modal.
 * Supports configurable research focus, review depth, model override, and active BYOK keys.
 * @param {Object} config
 * @param {Array<string>} config.doc_names - Selected document filters.
 * @param {string} [config.research_focus=''] - Research focus/question prompt.
 * @param {string} [config.depth='detailed'] - 'detailed' (in-depth monograph) or 'executive'.
 * @param {string|null} [config.model_name=null] - Model override ID.
 * @param {Object|null} [config.custom_keys=null] - Optional BYOK custom keys map.
 */
export const generateLiteratureReviewAPI = async ({
  doc_names = [],
  research_focus = '',
  depth = 'detailed',
  model_name = null,
  custom_keys = null,
  custom_headings = null,
  session_id = null,
  onProgress = null,
  signal = null,
}) => {
  const { keys, activeModel } = getSavedBYOKConfig();
  const selectedModel = model_name || activeModel;
  const activeKeys = custom_keys && Object.keys(custom_keys).length > 0 ? custom_keys : keys;
  const body = {
    doc_names: doc_names && doc_names.length > 0 ? doc_names : [],
    research_focus: research_focus ? research_focus.trim() : '',
    depth: depth || 'detailed',
    model_name: selectedModel || null,
    custom_keys: activeKeys || {},
    custom_headings: Array.isArray(custom_headings) ? custom_headings : null,
    session_id: session_id || null,
  };

  const sleep = (ms) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  try {
    const startRes = await apiClient.post('/workspace/literature-review/start', body, { signal });
    const jobId = startRes.data?.job_id;
    if (!jobId) {
      const fallbackRes = await apiClient.post('/workspace/literature-review', body, { signal });
      return fallbackRes.data;
    }

    let transientErrors = 0;
    // Poll real backend stage progress until synthesis finishes or is aborted
    for (let attempt = 0; attempt < 900; attempt += 1) {
      await sleep(750);
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      try {
        const statusRes = await apiClient.get(`/workspace/literature-review/status/${jobId}`, { signal });
        transientErrors = 0;
        const job = statusRes.data;
        if (onProgress && job) {
          onProgress({
            completed: job.completed || 0,
            total: job.total || 1,
            percent: job.percent || 5,
            stage: job.stage || 'Drafting...',
          });
        }
        if (job?.status === 'completed' && job.result) {
          return job.result;
        }
        if (job?.status === 'failed') {
          throw new Error(job.error || 'Literature review generation failed.');
        }
      } catch (pollErr) {
        if (pollErr.name === 'AbortError' || pollErr.name === 'CanceledError' || signal?.aborted) {
          throw pollErr;
        }
        const statusCode = pollErr.response?.status;
        if (statusCode === 401 || statusCode === 403 || statusCode === 404 || transientErrors >= 2) {
          throw pollErr;
        }
        transientErrors += 1;
      }
    }
    throw new Error('Literature review timed out.');
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'CanceledError') {
      throw error;
    }
    console.error('Literature review synthesis failed:', error.response?.data || error.message);
    throw new Error(error.response?.data?.detail || error.message || 'Literature review failed.', { cause: error });
  }
};

/**
 * Compiles and returns the raw PDF Blob using backend Tectonic XeTeX engine for in-app preview.
 * @param {Object} monograph - The synthesized monograph data structure.
 * @returns {Promise<Blob>}
 */
export const fetchLiteratureReviewPdfBlobAPI = async (monograph) => {
  try {
    const response = await apiClient.post('/workspace/literature-review/pdf', monograph, {
      responseType: 'blob',
    });
    return new Blob([response.data], { type: 'application/pdf' });
  } catch (error) {
    console.error('Fetch Tectonic PDF blob failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Compiles and downloads a publication-grade vector PDF using backend Tectonic XeTeX engine.
 * @param {Object} monograph - The synthesized monograph data structure.
 */
export const exportLiteratureReviewPdfAPI = async (monograph) => {
  try {
    const response = await apiClient.post('/workspace/literature-review/pdf', monograph, {
      responseType: 'blob',
    });
    const title = (monograph?.title || 'Literature_Review').replace(/[^a-zA-Z0-9]/g, '_');
    const url = window.URL.createObjectURL(new Blob([response.data], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${title}.pdf`);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  } catch (error) {
    console.error('Tectonic PDF export failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Packages and downloads an Overleaf-ready LaTeX project (.zip) containing main.tex, sections/, and references.bib.
 * @param {Object} monograph - The synthesized monograph data structure.
 */
export const exportLiteratureReviewZipAPI = async (monograph) => {
  try {
    const response = await apiClient.post('/workspace/literature-review/latex-zip', monograph, {
      responseType: 'blob',
    });
    const title = (monograph?.title || 'Literature_Review').replace(/[^a-zA-Z0-9]/g, '_');
    const url = window.URL.createObjectURL(new Blob([response.data], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${title}_latex.zip`);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  } catch (error) {
    console.error('LaTeX zip export failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Converts a Document Writer draft and its citations into a LaTeX ZIP archive containing main.tex and ref.bib.
 */
export const exportWriterLatexZipAPI = async ({ title, html, citations = [], style = 'ieee' }) => {
  const response = await apiClient.post(
    '/writer/export/latex-zip',
    { title, html, citations, style },
    { responseType: 'blob' }
  );
  return new Blob([response.data], { type: 'application/zip' });
};

// =============================================================================
// CHAT SESSION & PERSISTENCE API METHODS
// =============================================================================

/**
 * Creates a new chat session thread in the database.
 * @param {string} [title="New Research Chat"] - Session title.
 * @param {Array<string>} [docNames=[]] - Associated document names.
 */
export const createChatSession = async (title = 'New Research Chat', docNames = []) => {
  try {
    const response = await apiClient.post('/sessions', { title, doc_names: docNames });
    return response.data;
  } catch (error) {
    console.error('Failed to create chat session:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Retrieves all saved chat sessions ordered by latest update.
 * @param {boolean} [standaloneOnly=false] - Whether to filter only standalone sessions (not attached to a workspace).
 */
export const getChatSessions = async (standaloneOnly = false) => {
  try {
    const response = await apiClient.get('/sessions', {
      params: standaloneOnly ? { standalone_only: true } : {},
    });
    return response.data;
  } catch (error) {
    return [];
  }
};

/**
 * Retrieves the full message history for a specific session ID.
 * @param {string} sessionId - Database UUID of the session.
 */
export const getSessionMessages = async (sessionId) => {
  try {
    const response = await apiClient.get(`/sessions/${sessionId}`);
    return response.data;
  } catch (error) {
    return { messages: [] };
  }
};

/**
 * Retrieves the list of available academic reasoning modes.
 */
export const fetchModesAPI = async () => {
  try {
    const response = await apiClient.get('/modes');
    return response.data?.modes || [];
  } catch (error) {
    console.error('Failed to fetch academic modes:', error);
    return [];
  }
};

/**
 * Updates the active reasoning mode for a specific chat session.
 * @param {string} sessionId - Database UUID of the session.
 * @param {string} mode - Mode ID (e.g. 'research', 'socratic', 'reviewer', 'executive', 'survey').
 */
export const updateSessionModeAPI = async (sessionId, mode) => {
  if (!sessionId) return null;
  try {
    const response = await apiClient.patch(`/sessions/${sessionId}/mode`, { mode });
    return response.data;
  } catch (error) {
    console.error(`Failed to update mode for session ${sessionId}:`, error);
    throw error;
  }
};

/**
 * Deletes a chat session thread and its associated message history.
 * @param {string} sessionId - Database UUID of the session.
 */
export const deleteChatSession = async (sessionId) => {
  try {
    const response = await apiClient.delete(`/sessions/${sessionId}`);
    return response.data;
  } catch (error) {
    console.error(`Failed to delete session ${sessionId}:`, error.response?.data || error.message);
    throw error;
  }
};

// =============================================================================
// CUSTOM ACADEMIC LENSES LOCAL PERSISTENCE
// =============================================================================

const CUSTOM_LENSES_KEY = 'scholarsmate_custom_lenses';

export const getCustomLenses = () => {
  try {
    const raw = localStorage.getItem(CUSTOM_LENSES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (err) {
    console.error('Failed to parse custom lenses:', err);
    return [];
  }
};

export const saveCustomLens = (lens) => {
  try {
    const existing = getCustomLenses();
    const idx = existing.findIndex((l) => l.id === lens.id);
    let updated;
    if (idx !== -1) {
      updated = [...existing];
      updated[idx] = { ...existing[idx], ...lens, updated_at: new Date().toISOString() };
    } else {
      const newLens = {
        ...lens,
        id: lens.id || `custom_${Date.now()}`,
        created_at: new Date().toISOString(),
      };
      updated = [...existing, newLens];
    }
    localStorage.setItem(CUSTOM_LENSES_KEY, JSON.stringify(updated));
    return updated;
  } catch (err) {
    console.error('Failed to save custom lens:', err);
    return getCustomLenses();
  }
};

export const deleteCustomLens = (lensId) => {
  try {
    const existing = getCustomLenses();
    const updated = existing.filter((l) => l.id !== lensId);
    localStorage.setItem(CUSTOM_LENSES_KEY, JSON.stringify(updated));
    return updated;
  } catch (err) {
    console.error('Failed to delete custom lens:', err);
    return getCustomLenses();
  }
};

/**
 * Uploads an image file (.png, .jpg, .jpeg) and extracts queries, equations, or supporting material.
 * @param {File} file - The image file to analyze.
 */
export const extractImageDataAPI = async (file) => {
  const { keys, activeModel } = getSavedBYOKConfig();
  const formData = new FormData();
  formData.append('file', file);
  if (keys && Object.keys(keys).length > 0) {
    formData.append('custom_keys', JSON.stringify(keys));
  }
  if (activeModel) {
    formData.append('model_name', activeModel);
  }

  try {
    const response = await apiClient.post('/image/extract', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data;
  } catch (error) {
    console.error('Image data extraction failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Sends a research query to the ScholarsMate RAG pipeline with BYOK support and active reasoning mode.
 * @param {string} query - User question.
 * @param {Array<string>} [docNames=null] - Selected document filters.
 * @param {Array<Object>} [chatHistory=[]] - Fallback conversation history.
 * @param {string|null} [sessionId=null] - Active chat session UUID.
 * @param {number} [topK=10] - Context chunk count limit.
 * @param {string|null} [modelName=null] - Specific model ID to override active model.
 * @param {string} [mode="research"] - Active academic reasoning lens.
 * @param {string|null} [customPromptDirective=null] - Optional custom prompt directive.
 * @param {Array<Object>|null} [attachedImages=null] - List of attached images with extracted data.
 * @param {string|null} [workspaceId=null] - Optional Workspace ID for scoping brain memories and documents.
 * @param {{signal?: AbortSignal, regenerateId?: string}} [options={}] - signal aborts the request (Stop); regenerateId regenerates the last bot message in place.
 */
export const sendQuery = async (
  query,
  docNames = null,
  chatHistory = [],
  sessionId = null,
  topK = 10,
  modelName = null,
  mode = 'research',
  customPromptDirective = null,
  attachedImages = null,
  workspaceId = null,
  options = {}
) => {
  const formattedHistory = Array.isArray(chatHistory)
    ? chatHistory.slice(-6).map((msg) => ({
        sender: msg.sender || 'user',
        text: msg.text || '',
      }))
    : [];

  const { keys, activeModel } = getSavedBYOKConfig();
  const selectedModel = modelName || activeModel;

  if (!selectedModel) {
    throw new Error('No active model selected. Please add an API key in Settings first.');
  }

  // Read Brain toggles from localStorage:
  // - brain_inject_enabled: chat input icon (mutes injection into queries, keeps recording)
  // - brain_recording_enabled: Brain window master switch (stops recording & injection)
  let brainInjectEnabled = true;
  let brainRecordingEnabled = true;
  try {
    brainInjectEnabled = localStorage.getItem('brain_inject_enabled') !== 'false' && localStorage.getItem('brain_enabled') !== 'false';
    brainRecordingEnabled = localStorage.getItem('brain_recording_enabled') !== 'false';
  } catch {
    // storage unavailable
  }

  try {
    const response = await apiClient.post('/query', {
      query: query,
      doc_names: docNames && docNames.length > 0 ? docNames : null,
      session_id: sessionId || null,
      workspace_id: workspaceId || null,
      chat_history: formattedHistory,
      top_k: topK,
      model_name: selectedModel,
      custom_keys: keys,
      mode: mode || 'research',
      custom_prompt_directive: customPromptDirective || null,
      attached_images: attachedImages && attachedImages.length > 0 ? attachedImages : null,
      brain_enabled: brainRecordingEnabled && brainInjectEnabled,
      brain_recording_enabled: brainRecordingEnabled,
      regenerate_message_id: options.regenerateId || null,
    }, { signal: options.signal });
    return response.data;
  } catch (error) {
    if (axios.isCancel(error)) throw error;
    console.error('Query execution failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Records thumbs up/down on a bot message. rating null clears it.
 * @param {string} messageId
 * @param {'up'|'down'|null} rating
 * @param {'hallucinated_citation'|'wrong_page'|'misquoted'|'other'|null} [reason]
 */
export const setMessageFeedback = async (messageId, rating, reason = null) => {
  const response = await apiClient.patch(`/messages/${messageId}/feedback`, { rating, reason });
  return response.data;
};

// =============================================================================
// FR-13: ASSISTED ACADEMIC DOCUMENT WRITER & CITATION APIS
// =============================================================================

/**
 * Retrieves the persisted academic draft for a workspace session.
 * @param {string} sessionId - Database UUID of the session.
 */
export const getDraftAPI = async (sessionId) => {
  if (!sessionId) return null;
  try {
    const response = await apiClient.get(`/editor/draft/${sessionId}`);
    return response.data;
  } catch (error) {
    console.error(`Failed to load draft for session ${sessionId}:`, error.response?.data || error.message);
    return null;
  }
};

/**
 * Persists / auto-saves the active draft and bibliography state.
 * @param {Object} draftData - { session_id, title, content_html, content_markdown, citations_data }
 */
export const saveDraftAPI = async (draftData) => {
  try {
    const response = await apiClient.post('/editor/draft', draftData);
    return response.data;
  } catch (error) {
    console.error('Failed to auto-save draft:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Executes vector similarity search to find grounded evidence passages for a highlighted sentence/claim.
 * @param {string} query - Highlighted statement to verify.
 * @param {Array<string>} [docNames=null] - Scoped workspace documents.
 * @param {number} [topK=5] - Number of candidate matches to return.
 */
export const findCitationsAPI = async (query, docNames = null, topK = 5) => {
  try {
    const response = await apiClient.post('/editor/find-citations', {
      query: query,
      doc_names: docNames && docNames.length > 0 ? docNames : null,
      top_k: topK,
    });
    return response.data; // { query, candidates: [...], total_matches }
  } catch (error) {
    console.error('Semantic citation search failed:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Calls the in-editor AI assistant for a highlighted excerpt.
 * @param {Object} params - { selection, instruction, docNames, modelName }
 */
export const editorAskAIAPI = async ({ selection, instruction, docNames = null, modelName = null }) => {
  const { keys, activeModel } = getSavedBYOKConfig();
  const selectedModel = modelName || activeModel;

  try {
    const response = await apiClient.post('/editor/ask-ai', {
      selection: selection,
      instruction: instruction,
      doc_names: docNames && docNames.length > 0 ? docNames : null,
      model_name: selectedModel || 'gemini/gemini-3.7-flash',
      custom_keys: keys,
    });
    return response.data; // { selection, instruction, result, thinking_process, sources_used }
  } catch (error) {
    console.error('In-editor AI assistance failed:', error.response?.data || error.message);
    throw error;
  }
};

// =============================================================================
// BRAIN MEMORY CLIENT API
// =============================================================================

/**
 * Retrieves all persistent memories, preferences, and workspace thoughts for the current user.
 * @param {Object} [params] - { workspace_id, scope, category, active_only }
 */
export const fetchBrainMemoriesAPI = async (params = {}) => {
  try {
    const response = await apiClient.get('/brain/memories', { params });
    return response.data; // { memories: [...], total: N }
  } catch (error) {
    console.error('Failed to fetch brain memories:', error.response?.data || error.message);
    return { memories: [], total: 0 };
  }
};

/**
 * Triggers on-demand consolidation for a session and returns updated memories.
 * @param {Object} data - { session_id, workspace_id, custom_keys, model_name }
 */
export const consolidateBrainMemoriesAPI = async (data = {}) => {
  try {
    const { keys, activeModel } = getSavedBYOKConfig();
    const payload = {
      session_id: data.session_id || null,
      workspace_id: data.workspace_id || null,
      custom_keys: data.custom_keys || keys || {},
      model_name: data.model_name || activeModel || null,
    };
    const response = await apiClient.post('/brain/consolidate', payload);
    return response.data;
  } catch (error) {
    console.error('Failed to consolidate brain memories:', error.response?.data || error.message);
    return { memories: [], total: 0 };
  }
};

/**
 * Manually adds a new thought, rule, or preference to Brain.
 * @param {Object} memoryData - { thought, scope, category, workspace_id, is_active }
 */
export const createBrainMemoryAPI = async (memoryData) => {
  try {
    const response = await apiClient.post('/brain/memories', memoryData);
    return response.data;
  } catch (error) {
    console.error('Failed to create brain memory:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Updates or toggles an existing memory in Brain.
 * @param {string} memoryId
 * @param {Object} memoryData - { thought, category, scope, workspace_id, is_active }
 */
export const updateBrainMemoryAPI = async (memoryId, memoryData) => {
  try {
    const response = await apiClient.patch(`/brain/memories/${memoryId}`, memoryData);
    return response.data;
  } catch (error) {
    console.error(`Failed to update brain memory ${memoryId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Erases a single memory record from Brain.
 * @param {string} memoryId
 */
export const deleteBrainMemoryAPI = async (memoryId) => {
  try {
    const response = await apiClient.delete(`/brain/memories/${memoryId}`);
    return response.data;
  } catch (error) {
    console.error(`Failed to delete brain memory ${memoryId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Batch clears memories from Brain.
 * @param {Object} [params] - { scope, workspace_id }
 */
export const clearBrainMemoriesAPI = async (params = {}) => {
  try {
    const response = await apiClient.delete('/brain/memories', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to clear brain memories:', error.response?.data || error.message);
    throw error;
  }
};

// =============================================================================
// FR-17: ACADEMIC REFERENCE MANAGER & LIBRARY APIS
// =============================================================================

/**
 * Fetches the user's reference library with metadata, AI summaries, and workspace tags.
 * @param {Object} [params] - { tag, workspace_id, search }
 */
export const getLibraryAPI = async (params = {}) => {
  try {
    const response = await apiClient.get('/library', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch library:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Retrieves a single document's bibliographic details.
 * @param {string} docId
 */
export const getLibraryItemAPI = async (docId) => {
  try {
    const response = await apiClient.get(`/library/${docId}`);
    return response.data;
  } catch (error) {
    console.error(`Failed to fetch library item ${docId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Updates bibliographic metadata for a library document.
 * @param {string} docId
 * @param {Object} updates
 */
export const updateLibraryItemAPI = async (docId, updates) => {
  try {
    const response = await apiClient.patch(`/library/${docId}`, updates);
    return response.data;
  } catch (error) {
    console.error(`Failed to update library item ${docId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Deletes a document from the reference library.
 * @param {string} docId
 */
export const deleteLibraryItemAPI = async (docId) => {
  try {
    const response = await apiClient.delete(`/library/${docId}`);
    return response.data;
  } catch (error) {
    console.error(`Failed to delete library item ${docId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Retrieves formatted academic citations (APA, IEEE, Harvard, MLA, BibTeX) for a paper.
 * @param {string} docId
 */
export const getItemCitationsAPI = async (docId) => {
  try {
    const response = await apiClient.get(`/library/${docId}/citations`);
    return response.data;
  } catch (error) {
    console.error(`Failed to get citations for ${docId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Exports library or selected papers as a downloadable .bib file.
 * @param {Object} [params] - { doc_ids, workspace_id }
 */
export const exportLibraryBibtexAPI = async (params = {}) => {
  try {
    const response = await apiClient.get('/library/export/bibtex', {
      params,
      responseType: 'blob',
    });
    // Trigger browser download
    const blob = new Blob([response.data], { type: 'text/plain' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'scholarsmate_references.bib');
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
    return true;
  } catch (error) {
    console.error('Failed to export BibTeX:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Resolves verified academic metadata from CrossRef or arXiv using a DOI or arXiv identifier.
 * @param {string} identifier
 */
export const lookupAcademicIdentifierAPI = async (identifier) => {
  try {
    const response = await apiClient.post('/library/lookup', { identifier });
    return response.data;
  } catch (error) {
    console.error(`Failed to lookup identifier ${identifier}:`, error.response?.data || error.message);
    throw error;
  }
};

export const generateLibrarySummaryAPI = async (docId, force = false) => {
  try {
    const query = force ? '?force=true' : '';
    const response = await apiClient.post(`/library/${docId}/summary${query}`);
    return response.data;
  } catch (error) {
    console.error(`Failed to generate summary for document ${docId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Automatically inspects a paper and enriches its metadata via CrossRef or arXiv.
 * @param {string} docId
 */
export const autoEnrichDocumentAPI = async (docId) => {
  try {
    const response = await apiClient.post(`/library/${docId}/auto-enrich`);
    return response.data;
  } catch (error) {
    console.error(`Failed to auto-enrich document ${docId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Creates a manual academic reference item from scratch (FR-17.5).
 * @param {Object} itemData - { item_type, title, authors, year, venue, doi, arxiv_id, url, abstract, tags, notes, workspace_id }
 */
export const createManualLibraryItemAPI = async (itemData) => {
  try {
    const response = await apiClient.post('/library/manual', itemData);
    return response.data;
  } catch (error) {
    console.error('Failed to create manual library item:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Creates a bibliographic reference in the library directly from a DOI or arXiv identifier.
 * @param {string} identifier
 * @param {boolean} [autoDownloadPdf=true]
 */
export const addLibraryReferenceAPI = async (identifier, autoDownloadPdf = true) => {
  try {
    const response = await apiClient.post('/library/add-reference', {
      identifier,
      auto_download_pdf: autoDownloadPdf,
    });
    return response.data;
  } catch (error) {
    console.error(`Failed to add reference for ${identifier}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Resolves and downloads Open-Access full-text PDF (arXiv / Unpaywall) for a document (FR-17.4).
 * @param {string} docId
 */
export const downloadItemPdfAPI = async (docId) => {
  try {
    const response = await apiClient.post(`/library/${docId}/download-pdf`);
    return response.data; // { success, message, doc_name, source, file_size_bytes, item }
  } catch (error) {
    console.error(`Failed to download OA PDF for document ${docId}:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Ensures a library document's PDF is chunked and stored in ChromaDB before chatting.
 * @param {string} docName
 */
export const ensureLibraryDocIndexedAPI = async (docName) => {
  try {
    const response = await apiClient.post('/library/ensure-indexed', { doc_name: docName });
    return response.data;
  } catch (error) {
    console.error(`Failed to ensure document ${docName} is indexed:`, error.response?.data || error.message);
    throw error;
  }
};

/**
 * Bulk imports bibliographic citations from a .bib or .ris file (FR-17.1).
 * @param {File} file - .bib or .ris file
 * @param {string|null} [workspaceId=null] - Optional workspace to bind imported documents
 */
export const importLibraryFileAPI = async (file, workspaceId = null) => {
  try {
    const formData = new FormData();
    formData.append('file', file);
    if (workspaceId) {
      formData.append('workspace_id', workspaceId);
    }
    const response = await apiClient.post('/library/import/file', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data; // { success, imported_count, skipped_duplicates, total_parsed, items, message }
  } catch (error) {
    console.error('Failed to import bibliographic file:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Bulk imports bibliographic citations from raw BibTeX or RIS text (FR-17.1).
 * @param {string} content - Raw BibTeX or RIS text
 * @param {string|null} [workspaceId=null]
 * @param {string|null} [filename=null]
 */
export const importLibraryTextAPI = async (content, workspaceId = null, filename = null) => {
  try {
    const response = await apiClient.post('/library/import/text', {
      content,
      workspace_id: workspaceId,
      filename,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to import bibliographic text:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Scans library for duplicate references (FR-17.6).
 * @returns {Promise<{groups: Array, total_groups: number, total_duplicate_items: number}>}
 */
export const getLibraryDuplicatesAPI = async () => {
  try {
    const response = await apiClient.get('/library/duplicates');
    return response.data;
  } catch (error) {
    console.error('Failed to detect library duplicates:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Merges duplicate references into a canonical reference (FR-17.6).
 * @param {string} canonicalItemId - ID of the record to keep
 * @param {Array<string>} duplicateItemIds - IDs of duplicate records to merge & remove
 * @returns {Promise<{success: boolean, message: string, merged_item: Object, deleted_item_ids: Array<string>}>}
 */
export const mergeLibraryDuplicatesAPI = async (canonicalItemId, duplicateItemIds) => {
  try {
    const response = await apiClient.post('/library/merge-duplicates', {
      canonical_item_id: canonicalItemId,
      duplicate_item_ids: duplicateItemIds,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to merge duplicate items:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Creates a new workspace collection from JSON (FR-17.7), optionally pre-populated with library references.
 * @param {string} name
 * @param {Array<string>} [docIds=[]]
 */
export const createWorkspaceJSONAPI = async (name, docIds = []) => {
  try {
    const response = await apiClient.post('/workspaces', {
      name,
      doc_ids: docIds,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to create workspace collection:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Assigns library documents to an existing workspace (FR-17.7).
 * @param {string} workspaceId
 * @param {Array<string>} docIds
 * @param {Array<string>} [docNames=[]]
 */
export const assignWorkspaceDocumentsAPI = async (workspaceId, docIds, docNames = []) => {
  try {
    const response = await apiClient.post(`/workspaces/${workspaceId}/assign-documents`, {
      doc_ids: docIds,
      doc_names: docNames,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to assign documents to workspace:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Removes documents from a workspace collection without deleting the documents (FR-17.7).
 * @param {string} workspaceId
 * @param {Array<string>} docIds
 * @param {Array<string>} [docNames=[]]
 */
export const removeWorkspaceDocumentsAPI = async (workspaceId, docIds, docNames = []) => {
  try {
    const response = await apiClient.post(`/workspaces/${workspaceId}/remove-documents`, {
      doc_ids: docIds,
      doc_names: docNames,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to remove documents from workspace:', error.response?.data || error.message);
    throw error;
  }
};

/**
 * Moves documents from source workspace to target workspace (FR-17.7).
 * @param {string} sourceWorkspaceId
 * @param {string} targetWorkspaceId
 * @param {Array<string>} docIds
 */
export const moveWorkspaceDocumentsAPI = async (sourceWorkspaceId, targetWorkspaceId, docIds) => {
  try {
    const response = await apiClient.post('/workspaces/move-documents', {
      source_workspace_id: sourceWorkspaceId,
      target_workspace_id: targetWorkspaceId,
      doc_ids: docIds,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to move documents between workspaces:', error.response?.data || error.message);
    throw error;
  }
};




// =============================================================================
// WRITER DOCUMENTS & LIBRARY FOLDERS
// =============================================================================

const apiCall = async (label, fn) => {
  try {
    const response = await fn();
    return response.data;
  } catch (error) {
    console.error(`${label} failed:`, error.response?.data || error.message);
    throw error;
  }
};

/** Lists the user's standalone writer documents (metadata only). */
export const listWriterDocsAPI = () =>
  apiCall('List writer docs', () => apiClient.get('/writer/docs'));

export const getWriterDocAPI = (docId) =>
  apiCall('Get writer doc', () => apiClient.get(`/writer/docs/${docId}`));

/** @param {Object} [data] - { title?, content_html?, citations_data? } */
export const createWriterDocAPI = (data = {}) =>
  apiCall('Create writer doc', () => apiClient.post('/writer/docs', data));

/** @param {Object} data - partial { title?, content_html?, citations_data? } */
export const updateWriterDocAPI = (docId, data) =>
  apiCall('Update writer doc', () => apiClient.put(`/writer/docs/${docId}`, data));

export const deleteWriterDocAPI = (docId) =>
  apiCall('Delete writer doc', () => apiClient.delete(`/writer/docs/${docId}`));

export const listFoldersAPI = () =>
  apiCall('List folders', () => apiClient.get('/folders'));

export const createFolderAPI = (name, parentId = null) =>
  apiCall('Create folder', () => apiClient.post('/folders', { name, parent_id: parentId }));

/** @param {Object} patch - { name?, parent_id? }; parent_id: null moves to the root. */
export const updateFolderAPI = (folderId, patch) =>
  apiCall('Update folder', () => apiClient.patch(`/folders/${folderId}`, patch));

export const deleteFolderAPI = (folderId) =>
  apiCall('Delete folder', () => apiClient.delete(`/folders/${folderId}`));

export const addFolderItemsAPI = (folderId, documentIds) =>
  apiCall('Add folder items', () =>
    apiClient.post(`/folders/${folderId}/items`, { document_ids: documentIds }));

export const removeFolderItemsAPI = (folderId, documentIds) =>
  apiCall('Remove folder items', () =>
    apiClient.delete(`/folders/${folderId}/items`, { data: { document_ids: documentIds } }));
