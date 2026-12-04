import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  Database,
  FileText,
  Gauge,
  HardDrive,
  ShieldAlert,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';

interface PrivacyNoticeModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PrivacyNoticeModal: React.FC<PrivacyNoticeModalProps> = ({
  isOpen,
  onClose,
}) => {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (previousFocusRef.current && previousFocusRef.current.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-notice-title"
      className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-900/45 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-xl sm:rounded-2xl"
      >
        <div
          className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-slate-200 sm:hidden"
          aria-hidden="true"
        />

        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <FileText className="h-4 w-4 text-blue-600" aria-hidden="true" />
            <h2
              id="privacy-notice-title"
              className="font-display text-base font-bold text-slate-900 sm:text-lg"
            >
              Privacy &amp; Data Handling Notice
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close privacy and data handling notice"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[76vh] space-y-5 overflow-y-auto p-5 text-sm leading-relaxed text-slate-700 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <p>
              This notice describes what data StudyMate AI currently stores and processes based on
              its current application implementation.
            </p>
            <span className="font-medium text-slate-600">Last Updated: December 1, 2026</span>
          </div>

          {/* 1. Firebase Auth & Profile */}
          <section className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <UserCheck className="h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />
              <h3 className="font-semibold">Authentication &amp; Profile Information</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
              New visitors start with <strong>Firebase Anonymous Authentication</strong>, which
              assigns an anonymous Firebase user ID and session token so text-based study features
              work without signing in. Firebase Authentication maintains your active session across
              page loads using browser storage; you can sign out or clear your browser&apos;s site
              data at any time.
            </p>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
              If you sign in with Google, <strong>Firebase Authentication</strong> verifies your
              account and your profile is stored in Cloud Firestore (
              <code className="text-xs">users/&#123;uid&#125;</code>), including your user ID,
              display name, email address, preferred language, preferred learning mode, and
              timestamps. You can revoke Google Sign-In access for StudyMate AI at any time through
              your Google Account permissions settings.
            </p>
          </section>

          {/* 2. Firestore Study Data */}
          <section className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Database className="h-4 w-4 shrink-0 text-violet-600" aria-hidden="true" />
              <h3 className="font-semibold">Chats, Study History &amp; Concept Mastery</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
              For signed-in Google accounts, Cloud Firestore stores your saved chat metadata
              (title, language, learning mode, message count, last message preview, timestamps),
              individual chat messages (message text, role, workflow mode, whether an image was
              attached, and original filename), and Adaptive Practice concept mastery records
              (concept names, topics, mastery scores, difficulty levels, attempts, streaks, and
              recent outcomes).
            </p>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
              According to the current implementation,{' '}
              <strong>uploaded image binary data is not stored in Firestore</strong>; persisted
              messages record only an attachment flag and the filename.
            </p>
          </section>

          {/* 3. Guest Browser Storage */}
          <section className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <HardDrive className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
              <h3 className="font-semibold">Guest Mode Browser Storage</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
              In Guest Mode, Adaptive Practice concept mastery records are stored locally in your
              browser&apos;s <code className="text-xs">sessionStorage</code>, while active guest
              chat messages remain in page memory during your current session.
            </p>
          </section>

          {/* 4. Usage & Quota Counters */}
          <section className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Gauge className="h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />
              <h3 className="font-semibold">Daily Usage &amp; Quota Counters</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
              For both anonymous guest sessions and verified Google accounts, daily per-user
              request counts across study features (Explain, Solve, Smart Notes, Quiz, Adaptive
              Practice, and Chat) and the UTC date key are stored in Cloud Firestore (
              <code className="text-xs">dailyUsage</code>) to enforce daily limits and help prevent
              abuse. For per-minute rate limiting and abuse prevention, the backend server also
              temporarily processes your client IP address and Firebase UID in short-lived
              in-memory rate-limiting buckets (cross-request AI response caching is disabled; only
              transient, user-scoped deduplication of simultaneous identical requests is used while
              an active request is running).
            </p>
          </section>

          {/* 5. AI Processing & Third-Party Services */}
          <section className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Sparkles className="h-4 w-4 shrink-0 text-violet-600" aria-hidden="true" />
              <h3 className="font-semibold">AI Processing &amp; Third-Party Services</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
              StudyMate AI uses <strong>Firebase</strong> (Authentication and Cloud Firestore) and{' '}
              <strong>Google Gemini</strong>. Study questions, text inputs, conversation context,
              and (for signed-in Google users) uploaded problem images may be sent through our
              backend server to Google Gemini to generate responses. Data processed or stored by
              these third-party services is subject to Google&apos;s applicable Firebase and Gemini
              terms and policies; exact retention periods or third-party server-side handling cannot
              be independently guaranteed by this app.
            </p>
          </section>

          {/* 6. Account & Data Deletion */}
          <section className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 text-slate-900">
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
                aria-hidden="true"
              />
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold sm:text-sm">
                  Account &amp; Data Deletion
                </h3>
                <p className="text-xs leading-relaxed text-slate-600">
                  Signed-in Google users can permanently delete their account from{' '}
                  <strong>Study Preferences → Delete Account</strong> after verifying with Google.
                  This deletes your Firestore user profile, saved chats and messages, Adaptive
                  Practice concept mastery records, local browser mastery data, and Firebase
                  Authentication account. You can also delete individual chats from the sidebar or
                  clear topic mastery in Adaptive Practice at any time.
                </p>
                <p className="text-xs leading-relaxed text-slate-600">
                  If cloud deletion stops partway or succeeds before your Firebase Authentication
                  login can be removed, background syncing remains paused until you retry and finish
                  account deletion in Study Preferences. To prevent background writes or duplicate
                  deletion attempts across tabs during deletion and retry handling, StudyMate AI
                  stores a temporary guard record in your browser&apos;s{' '}
                  <code className="text-xs">localStorage</code> under the{' '}
                  <code className="text-xs">studymate_acct_del_v1:&#123;uid&#125;</code> key
                  pattern (and syncs that status across open tabs). An active deletion lock is
                  cleared once deletion finishes or is cancelled prior to cloud data removal, or
                  expires after 5 minutes if a tab closes unexpectedly (removed when next checked).
                  Incomplete deletion retry records do not expire automatically and remain in{' '}
                  <code className="text-xs">localStorage</code> until you complete account deletion
                  or clear browser site data. After full deletion completes, a completion record
                  expires after 1 hour and is removed on the next check for that key or when you
                  clear browser site data.
                </p>
                <p className="text-xs leading-relaxed text-slate-600">
                  Signing out ends your browser session without deleting saved cloud data and clears
                  active session mastery from browser <code className="text-xs">sessionStorage</code>.
                  In Guest Mode, clearing browser site data also removes local{' '}
                  <code className="text-xs">sessionStorage</code> mastery records. For both Google
                  and Guest sessions, daily quota counters (
                  <code className="text-xs">dailyUsage</code>) remain retained in Firestore to
                  enforce daily usage limits and help prevent abuse.
                </p>
              </div>
            </div>
          </section>

          <div className="flex items-start gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <span>
              Do not share passwords, financial details, government IDs, or other sensitive
              personal data in study prompts or uploaded images.
            </span>
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-100 bg-slate-50/70 px-5 py-3 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[40px] items-center justify-center rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
