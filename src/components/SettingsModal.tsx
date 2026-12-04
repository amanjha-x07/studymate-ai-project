import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  FileText,
  Globe,
  Layers,
  Loader2,
  LogIn,
  LogOut,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import type { AccountDeletionStatus } from '../contexts/AuthContext';
import {
  LEARNING_MODES,
  SUPPORTED_LANGUAGES,
  type DailyQuotaSummary,
  type LanguageCode,
  type LearningModeId,
} from '../types/study';

interface SettingsModalProps {
  isOpen: boolean;
  language: LanguageCode;
  learningMode: LearningModeId;
  user: FirebaseUser | null;
  isGoogleUser: boolean;
  quotaSummary?: DailyQuotaSummary | null;
  accountDeletionStatus?: AccountDeletionStatus;
  accountDeletionError?: string | null;
  onLanguageChange: (language: LanguageCode) => void;
  onLearningModeChange: (mode: LearningModeId) => void;
  onOpenAuth: (mode: 'signin' | 'signup') => void;
  onSignOut: () => void;
  onDeleteAccount?: () => Promise<void> | void;
  onClearAccountDeletionError?: () => void;
  onOpenPrivacy?: () => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  language,
  learningMode,
  user,
  isGoogleUser,
  quotaSummary,
  accountDeletionStatus = 'idle',
  accountDeletionError = null,
  onLanguageChange,
  onLearningModeChange,
  onOpenAuth,
  onSignOut,
  onDeleteAccount,
  onClearAccountDeletionError,
  onOpenPrivacy,
  onClose,
}) => {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmAcknowledged, setConfirmAcknowledged] = useState(false);

  const isDeleting =
    accountDeletionStatus === 'reauthenticating' ||
    accountDeletionStatus === 'deleting-data' ||
    accountDeletionStatus === 'deleting-auth';
  const isPartialAuthFailure = accountDeletionStatus === 'partial-auth-error';
  const isFirestoreFailure = accountDeletionStatus === 'firestore-error';
  const isDeletionLocked = isDeleting || isPartialAuthFailure || isFirestoreFailure;

  useEffect(() => {
    if (!isOpen) {
      setConfirmDeleteOpen(false);
      setConfirmAcknowledged(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDeleting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isDeleting, onClose]);

  if (!isOpen) return null;

  const canDeleteGoogleAccount = Boolean(
    isGoogleUser && user && !user.isAnonymous && user.emailVerified && onDeleteAccount
  );

  const displayName =
    user?.displayName?.trim() || user?.email?.split('@')[0] || 'Signed-in Student';

  const deletionStatusLabel =
    accountDeletionStatus === 'reauthenticating'
      ? 'Verifying your Google account in the popup...'
      : accountDeletionStatus === 'deleting-data'
        ? 'Deleting your saved chats, messages, concept mastery, and profile...'
        : accountDeletionStatus === 'deleting-auth'
          ? 'Deleting your authentication account...'
          : null;

  const quotaPercentUsed =
    quotaSummary && quotaSummary.totalLimit > 0
      ? Math.min(100, Math.round((quotaSummary.totalUsed / quotaSummary.totalLimit) * 100))
      : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={() => {
        if (!isDeleting) onClose();
      }}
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
            disabled={isDeleting}
            onClick={onClose}
            aria-label="Close study preferences"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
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
                    disabled={isDeletionLocked}
                    onClick={() => onLearningModeChange(mode.id)}
                    aria-pressed={selected}
                    className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-60 ${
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
              disabled={isDeletionLocked}
              value={language}
              onChange={(e) => onLanguageChange(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-sm font-medium text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.code === 'auto' ? lang.nativeName : `${lang.name} (${lang.nativeName})`}
                </option>
              ))}
            </select>
          </section>

          {/* Unified Daily Usage Limit */}
          {quotaSummary && (
            <section className="space-y-2.5 border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800">
                  Today&apos;s Study Limit ({quotaSummary.tier === 'google' ? 'Google Account' : 'Guest'})
                </span>
                <span className="text-slate-400">Resets 00:00 UTC</span>
              </div>
              <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700">
                    Remaining today across all study modes
                  </span>
                  <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {quotaSummary.totalRemaining}/{quotaSummary.totalLimit}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-valuenow={quotaSummary.totalUsed}
                  aria-valuemin={0}
                  aria-valuemax={quotaSummary.totalLimit}
                  aria-label="Daily study questions used"
                  className="h-2 w-full overflow-hidden rounded-full bg-slate-200/80"
                >
                  <div
                    className={`h-full rounded-full transition-all ${
                      quotaSummary.totalRemaining === 0 ? 'bg-rose-500' : 'bg-blue-600'
                    }`}
                    style={{ width: `${quotaPercentUsed}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>{quotaSummary.totalUsed} used today</span>
                  <span>Explain · Solve · Notes · Quiz · Practice · Chat</span>
                </div>
              </div>
            </section>
          )}

          {/* Account */}
          <section className="space-y-4 border-t border-slate-100 pt-4">
            {isGoogleUser && user ? (
              <>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{displayName}</p>
                    {user.email && (
                      <p className="truncate text-xs text-slate-500">{user.email}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={isDeleting}
                    onClick={() => {
                      onClose();
                      onSignOut();
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>

                {canDeleteGoogleAccount && (
                  <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/50 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                      <div className="min-w-0 space-y-1">
                        <h3 className="text-xs font-semibold text-rose-950">
                          Delete Account &amp; Saved Data
                        </h3>
                        <p className="text-xs leading-relaxed text-rose-900/80">
                          Permanently deletes your StudyMate AI profile, saved chats and messages,
                          Adaptive Practice concept mastery, and authentication account. Daily usage
                          quota logs remain retained. This requires verifying with Google and cannot
                          be undone.
                        </p>
                      </div>
                    </div>

                    {deletionStatusLabel && (
                      <div
                        role="status"
                        className="flex items-center gap-2 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-medium text-rose-900"
                      >
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-rose-600" aria-hidden="true" />
                        <span>{deletionStatusLabel}</span>
                      </div>
                    )}

                    {accountDeletionError && !isDeleting && (
                      <div
                        role="alert"
                        className={`space-y-2 rounded-lg border px-3 py-2.5 text-xs ${
                          isPartialAuthFailure
                            ? 'border-amber-300 bg-amber-50 text-amber-950'
                            : 'border-rose-300 bg-white text-rose-900'
                        }`}
                      >
                        <p className="font-semibold">
                          {isPartialAuthFailure
                            ? 'Saved study data deleted; authentication removal incomplete'
                            : isFirestoreFailure
                              ? 'Cloud data deletion incomplete'
                              : 'Account deletion stopped'}
                        </p>
                        <p className="leading-relaxed">{accountDeletionError}</p>
                        {(isPartialAuthFailure || isFirestoreFailure) && (
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => void onDeleteAccount?.()}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Retry Account Deletion</span>
                          </button>
                        )}
                      </div>
                    )}

                    {!isPartialAuthFailure && !isFirestoreFailure && (
                      <>
                        {!confirmDeleteOpen ? (
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => {
                              onClearAccountDeletionError?.();
                              setConfirmAcknowledged(false);
                              setConfirmDeleteOpen(true);
                            }}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-rose-300 bg-white px-3.5 py-2 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100/70 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Delete Account</span>
                          </button>
                        ) : (
                          <div className="space-y-3 rounded-lg border border-rose-200 bg-white p-3">
                            <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-700">
                              <input
                                type="checkbox"
                                checked={confirmAcknowledged}
                                disabled={isDeleting}
                                onChange={(e) => setConfirmAcknowledged(e.target.checked)}
                                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                              />
                              <span>
                                I understand that my StudyMate AI profile, saved chats, messages,
                                concept mastery, and account will be permanently deleted.
                              </span>
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={!confirmAcknowledged || isDeleting}
                                onClick={() => void onDeleteAccount?.()}
                                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>
                                  {isDeleting ? 'Deleting Account...' : 'Confirm & Delete Account'}
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => {
                                  setConfirmDeleteOpen(false);
                                  setConfirmAcknowledged(false);
                                  onClearAccountDeletionError?.();
                                }}
                                className="inline-flex min-h-[38px] items-center rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-slate-600">
                  Guest Mode is active. Sign in with Google to save chats, upload problem photos, and increase daily limits.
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

          {onOpenPrivacy && (
            <section className="border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={isDeleting}
                onClick={onOpenPrivacy}
                className="flex min-h-[40px] w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100/80 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex items-center gap-2">
                  <FileText className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
                  <span>Privacy &amp; Data Handling Notice</span>
                </span>
                <span className="text-slate-400">View</span>
              </button>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
