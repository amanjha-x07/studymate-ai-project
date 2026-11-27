import React, { useEffect } from 'react';
import {
  Check,
  Globe,
  Layers,
  LogIn,
  LogOut,
  Settings,
  X,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  LEARNING_MODES,
  SUPPORTED_LANGUAGES,
  type LanguageCode,
  type LearningModeId,
} from '../types/study';

interface SettingsModalProps {
  isOpen: boolean;
  language: LanguageCode;
  learningMode: LearningModeId;
  user: FirebaseUser | null;
  onLanguageChange: (language: LanguageCode) => void;
  onLearningModeChange: (mode: LearningModeId) => void;
  onOpenAuth: (mode: 'signin' | 'signup') => void;
  onSignOut: () => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  language,
  learningMode,
  user,
  onLanguageChange,
  onLearningModeChange,
  onOpenAuth,
  onSignOut,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const displayName =
    user?.displayName?.trim() || user?.email?.split('@')[0] || 'Signed-in Student';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-xl sm:rounded-2xl"
      >
        <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-slate-200 sm:hidden" aria-hidden="true" />

        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Settings className="h-4 w-4 text-blue-600" aria-hidden="true" />
            <h2 id="settings-modal-title" className="font-display text-base font-bold text-slate-900">
              Study Preferences
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close study preferences"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-6 overflow-y-auto p-5 sm:p-6">
          {/* Optional Learning Style */}
          <section aria-labelledby="settings-mode-heading" className="space-y-2.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Layers className="h-4 w-4 text-violet-600" aria-hidden="true" />
              <h3 id="settings-mode-heading" className="text-sm font-semibold">
                Learning Style
              </h3>
            </div>
            <p className="text-xs text-slate-500">
              Optionally adjust how explanations, notes, and practice sessions are framed.
            </p>
            <div className="grid grid-cols-1 gap-2">
              {LEARNING_MODES.map((mode) => {
                const selected = learningMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => onLearningModeChange(mode.id)}
                    aria-pressed={selected}
                    className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                      selected
                        ? 'border-blue-600 bg-blue-50/60 text-slate-950'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{mode.label}</p>
                      <p className="text-xs text-slate-500">{mode.shortDescription}</p>
                    </div>
                    {selected && <Check className="h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Response Language */}
          <section aria-labelledby="settings-language-heading" className="space-y-2">
            <div className="flex items-center gap-2 text-slate-900">
              <Globe className="h-4 w-4 text-blue-600" aria-hidden="true" />
              <label htmlFor="settings-language-select" id="settings-language-heading" className="text-sm font-semibold">
                Response Language
              </label>
            </div>
            <select
              id="settings-language-select"
              value={language}
              onChange={(e) => onLanguageChange(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-sm font-medium text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.code === 'auto' ? lang.nativeName : `${lang.name} (${lang.nativeName})`}
                </option>
              ))}
            </select>
          </section>

          {/* Account */}
          <section className="border-t border-slate-100 pt-4">
            {user ? (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{displayName}</p>
                  {user.email && (
                    <p className="truncate text-xs text-slate-500">{user.email}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSignOut();
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign Out</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-slate-600">
                  Sign in to save your chat history and concept mastery across devices.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAuth('signin');
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
                >
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign In</span>
                </button>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
