import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';

export type AuthModalMode = 'signin' | 'signup';

interface AuthModalProps {
  isOpen: boolean;
  initialMode: AuthModalMode;
  authBusy: boolean;
  authError: string | null;
  hasGuestChatMessages: boolean;
  onClose: () => void;
  onContinueWithGoogle: () => Promise<void>;
  onClearError: () => void;
  onOpenPrivacy?: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  initialMode,
  authBusy,
  authError,
  hasGuestChatMessages,
  onClose,
  onContinueWithGoogle,
  onClearError,
  onOpenPrivacy,
}) => {
  const [mode, setMode] = useState<AuthModalMode>(initialMode);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      onClearError();
    }
  }, [isOpen, initialMode, onClearError]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !authBusy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, authBusy, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
    >
      <div className="relative w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        {/* Top bar */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-violet-600 text-white">
              <BookOpen className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="font-display text-base font-bold text-slate-900">
              StudyMate AI Account
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={authBusy}
            aria-label="Close sign in dialog"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 p-6">
          {/* Sign In / Sign Up Switcher */}
          <div
            role="tablist"
            aria-label="Account action"
            className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signin'}
              onClick={() => {
                setMode('signin');
                onClearError();
              }}
              className={`min-h-[38px] rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${
                mode === 'signin'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              onClick={() => {
                setMode('signup');
                onClearError();
              }}
              className={`min-h-[38px] rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${
                mode === 'signup'
                  ? 'bg-white text-violet-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign Up
            </button>
          </div>

          <div>
            <h2 id="auth-modal-title" className="font-display text-xl font-bold text-slate-900">
              {mode === 'signin'
                ? 'Welcome back to StudyMate AI'
                : 'Create your optional account'}
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              {mode === 'signin'
                ? 'Sign in with Google to reopen your saved study conversations, rename chats, and keep your follow-up context across visits.'
                : 'Sign up with Google in one click to save your study conversations securely. Signing in is always optional.'}
            </p>
          </div>

          <ul className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-700">
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />
              <span>Save your conversations and Adaptive Practice mastery across visits</span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />
              <span>Unlock photo problem solving and higher daily study limits (up to 20/day)</span>
            </li>
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" aria-hidden="true" />
              <span>Private to your verified account via Firebase security rules</span>
            </li>
          </ul>

          {hasGuestChatMessages && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-blue-950">
              Your current guest session conversation and Adaptive Practice progress will be kept
              and saved to your Google account.
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-900"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
              <span>{authError}</span>
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={authBusy}
              onClick={() => void onContinueWithGoogle()}
              className="flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              {authBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Connecting to Google...</span>
                </>
              ) : (
                <span>
                  {mode === 'signin' ? 'Sign In with Google' : 'Sign Up with Google'}
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={authBusy}
              onClick={onClose}
              className="flex min-h-[42px] w-full items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
            >
              Continue in Guest Mode
            </button>
          </div>

          {onOpenPrivacy && (
            <div className="border-t border-slate-100 pt-2.5 text-center">
              <button
                type="button"
                onClick={onOpenPrivacy}
                className="inline-flex min-h-[38px] items-center justify-center rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 underline-offset-2 transition-colors hover:bg-slate-50 hover:text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Privacy &amp; Data Handling Notice
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
