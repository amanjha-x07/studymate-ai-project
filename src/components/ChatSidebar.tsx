import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  Pencil,
  Plus,
  Settings,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import type { DailyQuotaSummary, SavedChatSession } from '../types/study';
import { formatUserFacingError } from '../utils/networkError';

interface ChatSidebarProps {
  isSignedIn: boolean;
  user: FirebaseUser | null;
  chats: SavedChatSession[];
  activeChatId: string | null;
  chatsLoading: boolean;
  inPracticeView: boolean;
  quotaSummary?: DailyQuotaSummary | null;
  onNewChat: () => void;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  onOpenAuth: (mode: 'signin' | 'signup') => void;
  onOpenPractice: () => void;
  onOpenSettings: () => void;
  onSignOut: () => void;
  onCloseSidebar?: () => void;
}

interface ChatGroup {
  label: string;
  items: SavedChatSession[];
}

function groupChatsByDate(chats: SavedChatSession[]): ChatGroup[] {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  const sevenDaysStart = todayStart - 7 * 24 * 60 * 60 * 1000;

  const groups: Record<'Today' | 'Yesterday' | 'Previous 7 Days' | 'Older', SavedChatSession[]> = {
    Today: [],
    Yesterday: [],
    'Previous 7 Days': [],
    Older: [],
  };

  for (const chat of chats) {
    const ts = chat.updatedAtMs || chat.createdAtMs || Date.now();
    if (ts >= todayStart) {
      groups.Today.push(chat);
    } else if (ts >= yesterdayStart) {
      groups.Yesterday.push(chat);
    } else if (ts >= sevenDaysStart) {
      groups['Previous 7 Days'].push(chat);
    } else {
      groups.Older.push(chat);
    }
  }

  return (['Today', 'Yesterday', 'Previous 7 Days', 'Older'] as const)
    .filter((label) => groups[label].length > 0)
    .map((label) => ({ label, items: groups[label] }));
}

export const ChatSidebar: React.FC<ChatSidebarProps> = ({
  isSignedIn,
  user,
  chats,
  activeChatId,
  chatsLoading,
  inPracticeView,
  quotaSummary,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onOpenAuth,
  onOpenPractice,
  onOpenSettings,
  onSignOut,
  onCloseSidebar,
}) => {
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyChatId, setBusyChatId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const groupedChats = useMemo(() => groupChatsByDate(chats), [chats]);

  const displayName =
    user?.displayName?.trim() || user?.email?.split('@')[0] || 'Account';

  const startRename = (chat: SavedChatSession) => {
    setConfirmDeleteId(null);
    setActionError(null);
    setEditingChatId(chat.id);
    setDraftTitle(chat.title);
  };

  const submitRename = async (chatId: string) => {
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      setActionError('Title cannot be empty.');
      return;
    }
    setBusyChatId(chatId);
    setActionError(null);
    try {
      await onRenameChat(chatId, trimmed);
      setEditingChatId(null);
    } catch (err: unknown) {
      setActionError(formatUserFacingError(err, 'Failed to rename chat.'));
    } finally {
      setBusyChatId(null);
    }
  };

  const confirmDelete = async (chatId: string) => {
    setBusyChatId(chatId);
    setActionError(null);
    try {
      await onDeleteChat(chatId);
      setConfirmDeleteId(null);
    } catch (err: unknown) {
      setActionError(formatUserFacingError(err, 'Failed to delete chat.'));
    } finally {
      setBusyChatId(null);
    }
  };

  return (
    <aside
      aria-label="StudyMate AI navigation and chat history"
      className="no-print flex h-full flex-col bg-slate-50/90 text-slate-900"
    >
      {/* Top Bar */}
      <div className="flex h-14 shrink-0 items-center justify-between px-3.5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-violet-600 text-white">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="font-display text-sm font-bold tracking-tight text-slate-900">
            StudyMate AI
          </span>
        </div>

        {onCloseSidebar && (
          <button
            type="button"
            onClick={onCloseSidebar}
            aria-label="Close sidebar"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <PanelLeftClose className="hidden h-4 w-4 lg:block" aria-hidden="true" />
            <X className="h-5 w-5 lg:hidden" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Primary Action: New Chat */}
      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={onNewChat}
          className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 shadow-2xs transition-colors hover:border-blue-300 hover:bg-blue-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <Plus className="h-4 w-4 text-blue-600" aria-hidden="true" />
          <span>New Chat</span>
        </button>
      </div>

      {/* Date-Grouped Recent Conversations */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {isSignedIn ? (
          <div className="space-y-4">
            {actionError && (
              <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {actionError}
              </p>
            )}

            {chatsLoading ? (
              <div className="flex items-center gap-2 px-2 py-6 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
                <span>Loading history...</span>
              </div>
            ) : chats.length === 0 ? (
              <div className="px-2 py-8 text-center">
                <MessageSquare className="mx-auto h-5 w-5 text-slate-400" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-slate-600">No saved chats yet</p>
                <p className="mt-1 text-xs text-slate-400">
                  Your study conversations will appear here.
                </p>
              </div>
            ) : (
              groupedChats.map((group) => (
                <div key={group.label} className="space-y-1">
                  <p className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-slate-400">
                    {group.label}
                  </p>
                  <ul className="space-y-0.5">
                    {group.items.map((chat) => {
                      const isActive = activeChatId === chat.id && !inPracticeView;
                      const isEditing = editingChatId === chat.id;
                      const isDeletingConfirm = confirmDeleteId === chat.id;
                      const isBusy = busyChatId === chat.id;

                      return (
                        <li
                          key={chat.id}
                          className={`group rounded-xl transition-colors ${
                            isActive
                              ? 'bg-blue-50/90 text-blue-950'
                              : 'hover:bg-slate-200/55'
                          }`}
                        >
                          {isEditing ? (
                            <div className="space-y-2 p-2">
                              <label htmlFor={`rename-chat-${chat.id}`} className="sr-only">
                                Rename chat
                              </label>
                              <input
                                id={`rename-chat-${chat.id}`}
                                type="text"
                                value={draftTitle}
                                maxLength={120}
                                autoFocus
                                onChange={(e) => setDraftTitle(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void submitRename(chat.id);
                                  } else if (e.key === 'Escape') {
                                    setEditingChatId(null);
                                  }
                                }}
                                className="w-full rounded-lg border border-blue-400 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                              />
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setEditingChatId(null)}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Cancel</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || !draftTitle.trim()}
                                  onClick={() => void submitRename(chat.id)}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                                >
                                  {isBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                  <span>Save</span>
                                </button>
                              </div>
                            </div>
                          ) : isDeletingConfirm ? (
                            <div className="space-y-2 p-2.5">
                              <p className="text-xs font-medium text-rose-900">
                                Delete &ldquo;{chat.title}&rdquo;?
                              </p>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="h-8 rounded-lg px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void confirmDelete(chat.id)}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                                >
                                  {isBusy && (
                                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                  )}
                                  <span>Delete</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1 px-1 py-0.5">
                              <button
                                type="button"
                                onClick={() => onSelectChat(chat.id)}
                                className="flex min-h-[42px] min-w-0 flex-1 items-center rounded-lg px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                              >
                                <span
                                  className={`truncate text-sm ${
                                    isActive
                                      ? 'font-semibold text-blue-950'
                                      : 'font-normal text-slate-700'
                                  }`}
                                >
                                  {chat.title}
                                </span>
                              </button>

                              <div
                                className={`flex shrink-0 items-center transition-opacity ${
                                  isActive
                                    ? 'opacity-100'
                                    : 'opacity-80 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => startRename(chat)}
                                  title="Rename chat"
                                  aria-label={`Rename ${chat.title}`}
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white hover:text-blue-700"
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingChatId(null);
                                    setConfirmDeleteId(chat.id);
                                  }}
                                  title="Delete chat"
                                  aria-label={`Delete ${chat.title}`}
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-700"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="mt-2 space-y-3 rounded-2xl border border-slate-200/80 bg-white p-3.5">
            <div>
              <p className="text-xs font-semibold text-slate-800">Guest Session</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                Sign in with Google to save chats, unlock photo solving, and raise daily limits.
              </p>
            </div>
            {quotaSummary && quotaSummary.tier === 'guest' && (
              <div className="grid grid-cols-2 gap-1.5 border-t border-slate-100 pt-2.5 text-[11px]">
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1 text-slate-600">
                  <span>Explain</span>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums">
                    {quotaSummary.remaining.explain}/{quotaSummary.limits.explain}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1 text-slate-600">
                  <span>Solve</span>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums">
                    {quotaSummary.remaining.solve}/{quotaSummary.limits.solve}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1 text-slate-600">
                  <span>Notes</span>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums">
                    {quotaSummary.remaining.notes}/{quotaSummary.limits.notes}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1 text-slate-600">
                  <span>Quiz</span>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums">
                    {quotaSummary.remaining.quiz}/{quotaSummary.limits.quiz}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1 text-slate-600">
                  <span>Practice</span>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums">
                    {quotaSummary.remaining.practice}/{quotaSummary.limits.practice}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1 text-slate-600">
                  <span>Chat</span>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums">
                    {quotaSummary.remaining.chat}/{quotaSummary.limits.chat}
                  </span>
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={() => onOpenAuth('signin')}
              className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sign In with Google</span>
            </button>
          </div>
        )}
      </div>

      {/* Essential Bottom Navigation */}
      <div className="shrink-0 space-y-1 border-t border-slate-200/80 p-2.5">
        <button
          type="button"
          onClick={onOpenPractice}
          className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
            inPracticeView
              ? 'bg-violet-50 font-semibold text-violet-800'
              : 'text-slate-700 hover:bg-slate-200/60 hover:text-slate-950'
          }`}
        >
          <Target className="h-4 w-4 shrink-0 text-violet-600" aria-hidden="true" />
          <span>Adaptive Practice</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-slate-700 transition-colors hover:bg-slate-200/60 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <Settings className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
          <span>Settings</span>
        </button>

        {isSignedIn && user && (
          <div className="mt-1 flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-violet-600 text-xs font-bold text-white">
                {displayName.charAt(0).toUpperCase()}
              </span>
              <span className="truncate text-xs font-semibold text-slate-800">
                {displayName}
              </span>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              title="Sign Out"
              aria-label="Sign out"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-700"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
