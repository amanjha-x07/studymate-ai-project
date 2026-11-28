import React from 'react';
import {
  ArrowLeft,
  BookOpen,
  LogIn,
  PanelLeft,
  SquarePen,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';

interface HeaderProps {
  title?: string;
  sidebarOpen: boolean;
  inPracticeView: boolean;
  user: FirebaseUser | null;
  isGoogleUser: boolean;
  authReady: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  onBackToChat: () => void;
  onOpenAuth: (mode: 'signin' | 'signup') => void;
  onOpenSettings: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  title,
  sidebarOpen,
  inPracticeView,
  user,
  isGoogleUser,
  authReady,
  onToggleSidebar,
  onNewChat,
  onBackToChat,
  onOpenAuth,
  onOpenSettings,
}) => {
  const displayName =
    user?.displayName?.trim() || user?.email?.split('@')[0] || 'Account';

  return (
    <header className="no-print sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200/70 bg-slate-50/90 px-3 backdrop-blur-md sm:px-5">
      {/* Left: Sidebar Toggle + Clean Title */}
      <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? 'Toggle sidebar' : 'Open menu and chat history'}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-slate-200/60 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <PanelLeft className="h-5 w-5" aria-hidden="true" />
        </button>

        {inPracticeView ? (
          <button
            type="button"
            onClick={onBackToChat}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-200/60 hover:text-slate-950"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Chat</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onNewChat}
            className="flex min-w-0 items-center gap-2 rounded-xl px-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {!sidebarOpen && (
              <span className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-violet-600 text-white lg:flex">
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
            <span className="truncate font-display text-sm font-bold tracking-tight text-slate-900 sm:text-base">
              {title || 'StudyMate AI'}
            </span>
          </button>
        )}
      </div>

      {/* Right: New Chat + Optional Auth / Profile */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onNewChat}
          title="New Chat"
          aria-label="New chat"
          className="inline-flex h-11 min-w-[44px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-200/60 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <SquarePen className="h-5 w-5" aria-hidden="true" />
          <span className="hidden sm:inline">New Chat</span>
        </button>

        {authReady && !isGoogleUser && (
          <button
            type="button"
            onClick={() => onOpenAuth('signin')}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 shadow-2xs transition-colors hover:border-blue-300 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap sm:text-sm"
          >
            <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign In</span>
          </button>
        )}

        {authReady && isGoogleUser && user && (
          <button
            type="button"
            onClick={onOpenSettings}
            title={`Preferences & Account (${displayName})`}
            aria-label="Preferences and account"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-violet-600 text-xs font-bold text-white shadow-2xs transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {displayName.charAt(0).toUpperCase()}
          </button>
        )}
      </div>
    </header>
  );
};
