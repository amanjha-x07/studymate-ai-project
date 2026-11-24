import React, { useState } from 'react';
import {
  Check,
  Loader2,
  LogIn,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { SavedChatSession } from '../types/study';

interface ChatSidebarProps {
  isSignedIn: boolean;
  chats: SavedChatSession[];
  activeChatId: string | null;
  chatsLoading: boolean;
  onNewChat: () => void;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  onOpenAuth: (mode: 'signin' | 'signup') => void;
  onCloseDrawer?: () => void;
}

function formatRelativeTime(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const ChatSidebar: React.FC<ChatSidebarProps> = ({
  isSignedIn,
  chats,
  activeChatId,
  chatsLoading,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onOpenAuth,
  onCloseDrawer,
}) => {
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyChatId, setBusyChatId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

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
      setActionError(err instanceof Error ? err.message : 'Failed to rename chat.');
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
      setActionError(err instanceof Error ? err.message : 'Failed to delete chat.');
    } finally {
      setBusyChatId(null);
    }
  };

  return (
    <aside
      aria-label="Chat history menu"
      className="flex h-full flex-col bg-slate-50/80"
    >
      {/* Top Action: New Chat */}
      <div className="border-b border-slate-200 p-3.5">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseDrawer?.();
          }}
          className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New Chat</span>
        </button>
      </div>

      {/* Main List or Guest Notice */}
      <div className="flex-1 overflow-y-auto p-3">
        {isSignedIn ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1.5 py-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <span>Chat History</span>
              <span>{chats.length}</span>
            </div>

            {actionError && (
              <p role="alert" className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
                {actionError}
              </p>
            )}

            {chatsLoading ? (
              <div className="flex items-center gap-2 px-2 py-6 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
                <span>Loading your saved chats...</span>
              </div>
            ) : chats.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-white/70 p-4 text-center">
                <MessageSquare className="mx-auto h-5 w-5 text-slate-400" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-slate-700">No saved chats yet</p>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  Send a message to start and save your first conversation.
                </p>
              </div>
            ) : (
              <ul className="space-y-1.5">
                {chats.map((chat) => {
                  const isActive = activeChatId === chat.id;
                  const isEditing = editingChatId === chat.id;
                  const isDeletingConfirm = confirmDeleteId === chat.id;
                  const isBusy = busyChatId === chat.id;

                  return (
                    <li
                      key={chat.id}
                      className={`group rounded-xl border transition-colors ${
                        isActive
                          ? 'border-blue-300 bg-blue-50/80'
                          : 'border-transparent bg-white/80 hover:border-slate-200 hover:bg-white'
                      }`}
                    >
                      {isEditing ? (
                        <div className="space-y-2 p-2.5">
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
                              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-slate-600 hover:bg-slate-100"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Cancel</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !draftTitle.trim()}
                              onClick={() => void submitRename(chat.id)}
                              className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-600 px-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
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
                              className="h-7 rounded-md px-2 text-xs font-medium text-slate-600 hover:bg-slate-100"
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void confirmDelete(chat.id)}
                              className="inline-flex h-7 items-center gap-1 rounded-md bg-rose-600 px-2.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                            >
                              {isBusy && (
                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              )}
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start gap-1 p-2">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectChat(chat.id);
                              onCloseDrawer?.();
                            }}
                            className="min-w-0 flex-1 rounded-lg px-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                          >
                            <p
                              className={`truncate text-sm font-medium ${
                                isActive ? 'text-blue-950 font-semibold' : 'text-slate-800'
                              }`}
                            >
                              {chat.title}
                            </p>
                            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                              <span>{formatRelativeTime(chat.updatedAtMs)}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {chat.messageCount} {chat.messageCount === 1 ? 'msg' : 'msgs'}
                              </span>
                            </p>
                          </button>

                          <div className="flex shrink-0 items-center gap-0.5 pt-0.5 opacity-90 sm:opacity-70 sm:group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={() => startRename(chat)}
                              title="Rename chat"
                              aria-label={`Rename ${chat.title}`}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-blue-700"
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
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-700"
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
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                Guest Mode
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                You can study, solve problems, and chat without an account. Guest chat history is
                temporary and may not persist after refreshing or closing this tab.
              </p>
              <div className="mt-3.5 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    onCloseDrawer?.();
                    onOpenAuth('signin');
                  }}
                  className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:border-blue-400 hover:text-blue-700"
                >
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign In to Save Chats</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onCloseDrawer?.();
                    onOpenAuth('signup');
                  }}
                  className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-lg bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-800 transition-colors hover:bg-violet-100"
                >
                  <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Create Optional Account</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
