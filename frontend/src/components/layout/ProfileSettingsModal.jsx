import React, { useState, useEffect } from 'react';
import { 
  X, 
  Check, 
  Loader2, 
  Key,
  LogOut, 
  LogIn,
  Sun,
  Moon,
  Flame
} from 'lucide-react';
import { 
  updateUserProfileAPI, 
  getSavedProfilePreferences, 
  saveProfilePreferences,
  logoutUser 
} from '../../services/api';
import { getSavedTheme, saveTheme } from '../../theme/constants';

const CITATION_STYLES = [
  { id: 'APA 7th', name: 'APA 7th Edition (Author, Year)' },
  { id: 'IEEE', name: 'IEEE Style [1] Numerical' },
  { id: 'Harvard', name: 'Harvard Referencing System' },
  { id: 'MLA 9th', name: 'MLA 9th Edition (Author Page)' },
  { id: 'Chicago', name: 'Chicago Manual of Style (Author-Date)' },
];

const ACADEMIC_FIELDS = [
  'Computer Science & Artificial Intelligence',
  'Engineering & Technology',
  'Biomedicine & Health Sciences',
  'Social Sciences & Humanities',
  'Physics, Mathematics & Formal Sciences',
  'Economics & Business Management',
  'Interdisciplinary Academic Research',
];

const getUserInitials = (name) => {
  if (!name || typeof name !== 'string') return 'U';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
};

export default function ProfileSettingsModal({
  isOpen,
  onClose,
  currentUser,
  onProfileUpdated,
  onLogout,
  currentTheme: propTheme,
  onThemeChange,
  onOpenSettings,
  onOpenAuth
}) {
  const [name, setName] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [nameSavedSuccess, setNameSavedSuccess] = useState(false);
  const [nameError, setNameError] = useState(null);

  const [preferences, setPreferences] = useState(() => getSavedProfilePreferences());
  const [prefsSavedSuccess, setPrefsSavedSuccess] = useState(false);
  const [activeTheme, setActiveTheme] = useState(() => propTheme || getSavedTheme());

  useEffect(() => {
    if (propTheme) {
      setActiveTheme(propTheme);
    }
  }, [propTheme]);

  useEffect(() => {
    if (isOpen) {
      setName(currentUser?.name || '');
      setPreferences(getSavedProfilePreferences());
      setNameSavedSuccess(false);
      setNameError(null);
      setPrefsSavedSuccess(false);
      setActiveTheme(propTheme || getSavedTheme());
    }
  }, [isOpen, currentUser, propTheme]);

  if (!isOpen) return null;

  const handleSelectTheme = (themeId) => {
    setActiveTheme(themeId);
    saveTheme(themeId);
    if (onThemeChange) {
      onThemeChange(themeId);
    }
  };

  const handleSaveName = async (e) => {
    e?.preventDefault();
    if (!name.trim()) return;

    try {
      setSavingName(true);
      setNameError(null);
      setNameSavedSuccess(false);

      const updated = await updateUserProfileAPI({ name: name.trim() });
      setNameSavedSuccess(true);

      if (onProfileUpdated) {
        onProfileUpdated(updated);
      }
      setTimeout(() => setNameSavedSuccess(false), 3000);
    } catch (err) {
      setNameError(err.response?.data?.detail || 'Failed to update profile name.');
    } finally {
      setSavingName(false);
    }
  };

  const handlePreferenceChange = (key, value) => {
    const updated = { ...preferences, [key]: value };
    setPreferences(updated);
    saveProfilePreferences(updated);
    setPrefsSavedSuccess(true);
    setTimeout(() => setPrefsSavedSuccess(false), 2500);
  };

  const handleLogoutClick = () => {
    if (window.confirm('Are you sure you want to log out?')) {
      logoutUser();
      onClose();
      if (onLogout) onLogout();
    }
  };

  const formattedDate = currentUser?.created_at
    ? new Date(currentUser.created_at).toLocaleDateString('en-US', {
        month: 'long',
        year: 'numeric',
      })
    : 'Active Scholar';

  const isGuest = !currentUser || currentUser.is_guest || !currentUser.email;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-zinc-950 border border-zinc-800 w-full max-w-lg rounded-2xl shadow-2xl text-zinc-100 font-sans max-h-[88vh] flex flex-col overflow-hidden"
      >
        {/* Fixed Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4 shrink-0">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Profile &amp; settings</h2>
            <p className="text-xs text-zinc-400 mt-0.5">Account, appearance, and research defaults</p>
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

        {/* Scrollable Body (padded top & bottom so scrolled text never hits modal edges) */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">

        {/* User Overview */}
        <div className="flex items-center gap-3 p-3 rounded-xl bg-zinc-900/60 border border-zinc-800">
          <div
            className="w-10 h-10 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
            style={{ backgroundColor: '#c34e00' }}
          >
            {getUserInitials(currentUser?.name || name)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-zinc-100 truncate">
                {currentUser?.name || 'Academic Scholar'}
              </span>
              <span className="text-[11px] text-zinc-400 font-mono">
                {isGuest ? 'Guest' : 'Free'}
              </span>
            </div>
            <div className="text-xs text-zinc-400 truncate mt-0.5">
              {currentUser?.email || 'Guest session'}
            </div>
          </div>
        </div>

        {/* Display Name */}
        <form onSubmit={handleSaveName} className="space-y-2">
          <label className="text-xs font-medium text-zinc-300 block">
            Display name
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={isGuest}
              placeholder={isGuest ? 'Sign in to customize display name' : 'Your name'}
              className="flex-1 bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-600 transition-colors disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={isGuest || savingName || !name.trim() || name.trim() === currentUser?.name}
              className="bg-zinc-100 hover:bg-white disabled:opacity-40 disabled:hover:bg-zinc-100 text-zinc-950 font-medium px-4 py-2 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {savingName ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : nameSavedSuccess ? (
                <Check className="h-3.5 w-3.5" />
              ) : null}
              <span>{savingName ? 'Saving…' : nameSavedSuccess ? 'Saved' : 'Save'}</span>
            </button>
          </div>

          {nameSavedSuccess && (
            <p className="text-xs text-emerald-400 pt-0.5">Name updated.</p>
          )}
          {nameError && (
            <p className="text-xs text-rose-400 pt-0.5">{nameError}</p>
          )}
        </form>

        {/* Appearance */}
        <div className="space-y-2 pt-3 border-t border-zinc-800">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-300">Appearance</span>
            <span className="text-xs text-zinc-500">
              {activeTheme === 'clarity' ? 'Daylight light' : activeTheme === 'amber' ? 'Warm amber' : 'Obsidian dark'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'original', label: 'Dark', sub: 'Obsidian', Icon: Moon },
              { id: 'clarity', label: 'Light', sub: 'Daylight', Icon: Sun },
              { id: 'amber', label: 'Amber', sub: 'Warm', Icon: Flame },
            ].map(({ id, label, sub, Icon }) => {
              const selected =
                id === 'original'
                  ? activeTheme === 'original' || (!activeTheme || (activeTheme !== 'clarity' && activeTheme !== 'amber'))
                  : activeTheme === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSelectTheme(id)}
                  className={`flex items-center gap-2 p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                    selected
                      ? 'bg-zinc-900 border-zinc-600 text-zinc-100'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0 text-zinc-400" />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium leading-tight">{label}</div>
                    <div className="text-[11px] text-zinc-500 truncate mt-0.5">{sub}</div>
                  </div>
                  {selected && <Check className="h-3.5 w-3.5 text-zinc-200 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* Academic Preferences */}
        <div className="space-y-3 pt-3 border-t border-zinc-800">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-300">Research defaults</span>
            {prefsSavedSuccess && (
              <span className="text-xs text-emerald-400 flex items-center gap-1">
                <Check className="h-3 w-3" /> Saved
              </span>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs text-zinc-400 block">
              Citation format
            </label>
            <select
              value={preferences.citationStyle || 'APA 7th'}
              onChange={(e) => handlePreferenceChange('citationStyle', e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-zinc-600 transition-colors cursor-pointer"
            >
              {CITATION_STYLES.map((c) => (
                <option key={c.id} value={c.id} className="bg-zinc-900 text-zinc-200">
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-xs text-zinc-400 block">
              Research field
            </label>
            <select
              value={preferences.academicField || ACADEMIC_FIELDS[0]}
              onChange={(e) => handlePreferenceChange('academicField', e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-zinc-600 transition-colors cursor-pointer"
            >
              {ACADEMIC_FIELDS.map((field) => (
                <option key={field} value={field} className="bg-zinc-900 text-zinc-200">
                  {field}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* API Keys */}
        {onOpenSettings && (
          <div className="pt-3 border-t border-zinc-800 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-zinc-300">API keys</div>
              <p className="text-[11px] text-zinc-500 mt-0.5">Add or remove your own provider API keys</p>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 transition-colors cursor-pointer shrink-0"
            >
              <Key className="h-3.5 w-3.5 text-zinc-400" />
              <span>Manage API keys</span>
            </button>
          </div>
        )}

        {/* Account Info */}
        <div className="grid grid-cols-2 gap-2 pt-3 border-t border-zinc-800 text-xs">
          <div className="p-2.5 rounded-xl bg-zinc-900/50 border border-zinc-800">
            <div className="text-[11px] text-zinc-500">Plan</div>
            <div className="font-medium text-zinc-200 mt-0.5">{isGuest ? 'Guest' : 'Free'}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-zinc-900/50 border border-zinc-800">
            <div className="text-[11px] text-zinc-500">Member since</div>
            <div className="font-medium text-zinc-200 mt-0.5 tabular-nums">{formattedDate}</div>
          </div>
        </div>
        </div>

        {/* Fixed Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950 flex items-center justify-between shrink-0">
          {isGuest ? (
            onOpenAuth ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAuth('login');
                }}
                className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-lg transition-colors cursor-pointer"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Sign in</span>
              </button>
            ) : (
              <span className="text-xs text-zinc-500">Guest session</span>
            )
          ) : (
            <button
              type="button"
              onClick={handleLogoutClick}
              className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 rounded-lg transition-colors cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Log out</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 text-xs font-medium rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
