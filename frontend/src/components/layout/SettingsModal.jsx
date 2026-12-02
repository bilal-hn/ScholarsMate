import React, { useState, useEffect } from 'react';
import { 
  Key, 
  X, 
  Plus, 
  Trash2, 
  Loader2, 
  AlertCircle
} from 'lucide-react';
import { fetchModelsFromKey, getSavedBYOKConfig, saveBYOKConfig, DEFAULT_SERVER_MODELS } from '../../services/api';

const detectProviderName = (key) => {
  const k = key.trim();
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('AIzaSy') || k.startsWith('AQ.') || k.startsWith('AQ')) return 'gemini';
  if (k.startsWith('sk-ant-')) return 'anthropic';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-') && (k.includes('--') || (k.includes('-') && k.length > 55 && !k.startsWith('sk-proj-') && !k.startsWith('sk-admin-')))) {
    return 'openrouter';
  }
  if (k.startsWith('sk-')) return 'openai';
  return 'custom';
};

const PROVIDER_NAMES = {
  openai: 'OpenAI API',
  gemini: 'Gemini API',
  google: 'Gemini API',
  groq: 'Groq API',
  openrouter: 'OpenRouter API',
  anthropic: 'Anthropic API',
  routeway: 'Routeway API',
  deepseek: 'DeepSeek API',
  mistral: 'Mistral API',
  cohere: 'Cohere API',
  bedrock: 'Amazon Bedrock API',
  amazon: 'Amazon Bedrock API',
  ollama: 'Ollama API',
};

const getProviderDisplayName = (item, idx) => {
  let provider = item.provider;
  if (!provider || provider === 'custom') {
    if (item.models && item.models.length > 0) {
      provider = item.models[0].provider;
      if (!provider && item.models[0].id) {
        const idLower = item.models[0].id.toLowerCase();
        if (idLower.startsWith('gemini/') || idLower.includes('gemini')) provider = 'gemini';
        else if (idLower.startsWith('groq/') || idLower.includes('groq')) provider = 'groq';
        else if (idLower.startsWith('openai/') || idLower.includes('gpt-') || idLower.includes('openai')) provider = 'openai';
        else if (idLower.startsWith('openrouter/')) provider = 'openrouter';
        else if (idLower.startsWith('anthropic/') || idLower.includes('claude')) provider = 'anthropic';
        else if (idLower.startsWith('routeway/')) provider = 'routeway';
        else if (idLower.startsWith('deepseek/') || idLower.includes('deepseek')) provider = 'deepseek';
      }
    }
  }
  if (!provider || provider === 'custom') {
    if (item.key) {
      provider = detectProviderName(item.key);
    }
  }

  const p = (provider || '').toLowerCase().trim();
  if (PROVIDER_NAMES[p]) {
    return PROVIDER_NAMES[p];
  }
  if (p && p !== 'custom') {
    return `${p.charAt(0).toUpperCase() + p.slice(1)} API`;
  }
  return `API Key ${idx + 1}`;
};

export default function SettingsModal({ 
  isOpen, 
  onClose, 
  onConfigUpdated, 
  currentTheme: propTheme, 
  onThemeChange 
}) {
  const [inputKey, setInputKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  
  const [keyList, setKeyList] = useState([]);
  const [allModels, setAllModels] = useState([]);
  const [activeModel, setActiveModel] = useState('');

  useEffect(() => {
    if (isOpen) {
      const cfg = getSavedBYOKConfig();
      let storedList = [];
      try {
        storedList = JSON.parse(localStorage.getItem('scholarsmate_byok_key_items') || '[]');
      } catch {}

      if (!storedList || storedList.length === 0) {
        // Migrate from cfg.keys if present
        storedList = Object.entries(cfg.keys || {}).map(([prov, k], i) => ({
          id: `key_${i + 1}`,
          key: k,
          provider: prov,
          models: (cfg.discoveredModels || []).filter((m) => m.provider === prov),
        }));
      }

      setKeyList(storedList);
      setAllModels(cfg.discoveredModels || []);
      setActiveModel(cfg.activeModel || '');
      setError(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleAddKey = async () => {
    if (!inputKey.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const models = await fetchModelsFromKey(inputKey);
      const effectiveProvider = models.length > 0 && models[0].provider
        ? models[0].provider
        : detectProviderName(inputKey);

      const newKeyEntry = {
        id: `key_${Date.now()}`,
        key: inputKey.trim(),
        provider: effectiveProvider,
        models: models || [],
      };

      const updatedKeyList = [...keyList, newKeyEntry];

      // Recompute keys object for LiteLLM
      const updatedKeysObj = {};
      updatedKeyList.forEach((k) => {
        updatedKeysObj[k.provider] = k.key;
      });

      // Merge custom models without duplicates by id
      const seenIds = new Set();
      const customModels = [];
      for (const k of updatedKeyList) {
        for (const m of (k.models || [])) {
          if (!seenIds.has(m.id)) {
            seenIds.add(m.id);
            customModels.push(m);
          }
        }
      }

      const serverIds = new Set(DEFAULT_SERVER_MODELS.map((m) => m.id));
      const cleanCustom = customModels.filter((m) => !serverIds.has(m.id) && m.provider !== 'bedrock');
      const mergedAll = [...DEFAULT_SERVER_MODELS, ...cleanCustom];

      const newActive = activeModel || (mergedAll.length > 0 ? mergedAll[0].id : '');

      setKeyList(updatedKeyList);
      setAllModels(mergedAll);
      setActiveModel(newActive);

      saveBYOKConfig(updatedKeysObj, cleanCustom, newActive);
      localStorage.setItem('scholarsmate_byok_key_items', JSON.stringify(updatedKeyList));

      setInputKey('');
      if (onConfigUpdated) onConfigUpdated(mergedAll, newActive);
    } catch (err) {
      const detail = err.response?.data?.detail;
      setError(detail || 'Failed to validate API key and fetch models.');
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveKey = (keyId) => {
    const updatedKeyList = keyList.filter((k) => k.id !== keyId);

    const updatedKeysObj = {};
    updatedKeyList.forEach((k) => {
      updatedKeysObj[k.provider] = k.key;
    });

    const seenIds = new Set();
    const customModels = [];
    for (const k of updatedKeyList) {
      for (const m of (k.models || [])) {
        if (!seenIds.has(m.id)) {
          seenIds.add(m.id);
          customModels.push(m);
        }
      }
    }

    const serverIds = new Set(DEFAULT_SERVER_MODELS.map((m) => m.id));
    const cleanCustom = customModels.filter((m) => !serverIds.has(m.id) && m.provider !== 'bedrock');
    const mergedAll = [...DEFAULT_SERVER_MODELS, ...cleanCustom];

    const newActive = mergedAll.some((m) => m.id === activeModel)
      ? activeModel
      : DEFAULT_SERVER_MODELS[0]?.id || '';

    setKeyList(updatedKeyList);
    setAllModels(mergedAll);
    setActiveModel(newActive);

    saveBYOKConfig(updatedKeysObj, cleanCustom, newActive);
    localStorage.setItem('scholarsmate_byok_key_items', JSON.stringify(updatedKeyList));

    if (onConfigUpdated) onConfigUpdated(mergedAll, newActive);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-zinc-950 border border-zinc-800 w-full max-w-lg rounded-2xl p-5 shadow-2xl space-y-5 text-zinc-100 font-sans"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">API keys</h2>
            <p className="text-xs text-zinc-400 mt-0.5">Connect your own provider keys for extra models</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-zinc-400 hover:text-zinc-100 p-1.5 rounded-lg hover:bg-zinc-800 transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Add Key Input */}
        <div className="space-y-2.5">
          <label className="text-xs font-medium text-zinc-300 block">
            Provider key
          </label>

          <div className="flex gap-2">
            <input
              type="password"
              placeholder="Paste any API key (OpenRouter, Gemini, Groq, OpenAI...)"
              value={inputKey}
              onChange={(e) => setInputKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddKey()}
              className="flex-1 bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-zinc-600 transition-colors"
            />
            <button
              type="button"
              onClick={handleAddKey}
              disabled={loading || !inputKey.trim()}
              className="bg-zinc-100 hover:bg-white text-zinc-950 font-medium px-3.5 py-2 rounded-lg text-xs flex items-center gap-1.5 disabled:opacity-40 cursor-pointer transition-colors shrink-0"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{loading ? 'Verifying...' : 'Add key'}</span>
            </button>
          </div>

          {error && (
            <div className="flex items-center gap-1.5 text-xs text-rose-400 bg-rose-950/40 border border-rose-900/60 p-2.5 rounded-lg">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Configured Keys List */}
        <div className="space-y-2.5 pt-3 border-t border-zinc-800">
          <div className="text-xs font-medium text-zinc-300">
            Configured keys ({keyList.length})
          </div>
          {keyList.length === 0 ? (
            <div className="text-center py-4 text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">
              No API keys configured yet.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
              {keyList.map((item, idx) => {
                const count = item.models?.length || 0;
                return (
                  <div key={item.id} className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-2.5 flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-zinc-100">{getProviderDisplayName(item, idx)}</span>
                        <span className="text-[10px] bg-zinc-800 text-zinc-400 border border-zinc-700/80 px-2 py-0.5 rounded-md font-mono">
                          ••••••••{item.key.slice(-4)}
                        </span>
                        <span className="text-[10px] text-emerald-400/90 font-mono">
                          {count} {count === 1 ? 'verified model' : 'verified models'}
                        </span>
                      </div>
                    </div>
                    <button
                      onClick={() => handleRemoveKey(item.id)}
                      className="text-zinc-500 hover:text-rose-400 p-1 rounded-lg transition-colors cursor-pointer"
                      title="Delete Key"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="pt-2 flex justify-end border-t border-zinc-800/80">
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-xl text-xs font-semibold cursor-pointer transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
