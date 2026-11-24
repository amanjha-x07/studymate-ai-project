import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  History,
  ImagePlus,
  Info,
  Loader2,
  MessageSquare,
  Plus,
  Send,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  ImageAttachment,
  LanguageOption,
  LearningModeOption,
  SavedChatSession,
} from '../types/study';
import { readImageFile } from '../utils/imageUpload';
import { ChatSidebar } from './ChatSidebar';

interface ChatViewProps {
  messages: ChatMessage[];
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  isSending: boolean;
  isLoadingChat?: boolean;
  error: string | null;
  isSignedIn: boolean;
  userDisplayName?: string;
  savedChats: SavedChatSession[];
  activeChatId: string | null;
  activeChatTitle?: string;
  chatsLoading: boolean;
  onSendMessage: (text: string, image?: ImageAttachment) => void;
  onNewChat: () => void;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  onOpenAuth: (mode: 'signin' | 'signup') => void;
  onRetryLast: () => void;
}

const STARTER_PROMPTS = [
  'Solve 3x + 7 = 22 step by step',
  'Write a Python loop to find even numbers from 1 to 10',
  'Explain pipelining in Computer Architecture (COA)',
  'What is conditional probability with an example?',
];

export const ChatView: React.FC<ChatViewProps> = ({
  messages,
  languageInfo,
  learningModeInfo,
  isSending,
  isLoadingChat = false,
  error,
  isSignedIn,
  userDisplayName,
  savedChats,
  activeChatId,
  activeChatTitle,
  chatsLoading,
  onSendMessage,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onOpenAuth,
  onRetryLast,
}) => {
  const [inputText, setInputText] = useState('');
  const [attachedImage, setAttachedImage] = useState<ImageAttachment | undefined>(undefined);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textDir =
    languageInfo.dir === 'rtl' ? 'rtl' : languageInfo.dir === 'auto' ? 'auto' : 'ltr';

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isSending]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadError(null);
    try {
      const attachment = await readImageFile(file);
      setAttachedImage(attachment);
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Unable to attach image.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSending || isLoadingChat) return;
    const trimmed = inputText.trim();
    if (!trimmed && !attachedImage) return;

    onSendMessage(trimmed, attachedImage);
    setInputText('');
    setAttachedImage(undefined);
    setUploadError(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  return (
    <section
      aria-label="StudyMate AI conversational chat"
      className="relative flex min-h-[580px] overflow-hidden rounded-2xl border border-slate-200 bg-white"
    >
      {/* Desktop Chat History Sidebar */}
      <div className="hidden w-72 shrink-0 border-r border-slate-200 lg:flex lg:flex-col">
        <ChatSidebar
          isSignedIn={isSignedIn}
          chats={savedChats}
          activeChatId={activeChatId}
          chatsLoading={chatsLoading}
          onNewChat={onNewChat}
          onSelectChat={onSelectChat}
          onRenameChat={onRenameChat}
          onDeleteChat={onDeleteChat}
          onOpenAuth={onOpenAuth}
        />
      </div>

      {/* Mobile Drawer for Chat History */}
      {mobileDrawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Chat history drawer"
          className="fixed inset-0 z-50 flex lg:hidden"
        >
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <div className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="font-display text-sm font-bold text-slate-900">
                {isSignedIn ? 'Chat History' : 'Study Chat Menu'}
              </span>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Close chat history menu"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <ChatSidebar
                isSignedIn={isSignedIn}
                chats={savedChats}
                activeChatId={activeChatId}
                chatsLoading={chatsLoading}
                onNewChat={onNewChat}
                onSelectChat={onSelectChat}
                onRenameChat={onRenameChat}
                onDeleteChat={onDeleteChat}
                onOpenAuth={onOpenAuth}
                onCloseDrawer={() => setMobileDrawerOpen(false)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Main Conversation Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Chat Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5 sm:px-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
              <span className="font-semibold text-violet-700">Ask Anything Chat</span>
              {languageInfo.code !== 'auto' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{languageInfo.nativeName}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{learningModeInfo.label}</span>
              <span aria-hidden="true">·</span>
              <span className={isSignedIn ? 'text-emerald-700 font-medium' : 'text-slate-600'}>
                {isSignedIn
                  ? `Saved to ${userDisplayName || 'your account'}`
                  : 'Guest Mode (temporary)'}
              </span>
            </div>
            <h1 className="mt-1 truncate font-display text-lg font-bold text-slate-900 sm:text-xl">
              {activeChatTitle || 'Conversational Study Assistant'}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 lg:hidden"
            >
              <History className="h-4 w-4" aria-hidden="true" />
              <span>History</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setAttachedImage(undefined);
                setUploadError(null);
                onNewChat();
              }}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 transition-colors hover:border-blue-400 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>New Chat</span>
            </button>
          </div>
        </header>

        {/* Honest Guest Mode Reminder */}
        {!isSignedIn && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600 sm:px-6">
            <div className="flex items-center gap-2">
              <Info className="h-3.5 w-3.5 shrink-0 text-blue-600" aria-hidden="true" />
              <span>
                Guest chats are temporary and may not persist if you close or refresh.
              </span>
            </div>
            <button
              type="button"
              onClick={() => onOpenAuth('signin')}
              className="font-semibold text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Sign in to save future chats
            </button>
          </div>
        )}

        {/* Message Stream */}
        <div
          dir={textDir}
          className="min-h-[380px] max-h-[540px] flex-1 space-y-5 overflow-y-auto bg-slate-50/50 px-4 py-6 sm:px-6"
        >
          {isLoadingChat ? (
            <div dir="ltr" className="flex flex-col items-center justify-center py-16 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-blue-600" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-slate-600">
                Loading saved conversation...
              </p>
            </div>
          ) : messages.length === 0 ? (
            <div dir="ltr" className="mx-auto flex max-w-xl flex-col items-center py-8 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-violet-600 text-white">
                <MessageSquare className="h-6 w-6" aria-hidden="true" />
              </span>
              <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
                Ask any question, solve a problem, or explore a topic
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                {languageInfo.code === 'auto'
                  ? 'Write in any language, dialect, or mixed script (such as Hinglish or Spanglish) — StudyMate AI detects your language automatically and switches if you switch.'
                  : `Your conversation stays in context, so you can ask follow-up questions or switch subjects naturally in ${languageInfo.nativeName}. You can also upload a question photo.`}
              </p>

              <div className="mt-6 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => onSendMessage(prompt)}
                    className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-left text-sm font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-4 py-3 sm:max-w-[78%] sm:px-5 sm:py-3.5 ${
                      isUser
                        ? 'bg-gradient-to-br from-blue-600 to-violet-600 text-white'
                        : 'border border-slate-200 bg-white text-slate-800'
                    }`}
                  >
                    {msg.imagePreviewUrl ? (
                      <div className="mb-2.5 overflow-hidden rounded-xl border border-white/20 bg-white/10 p-1">
                        <img
                          src={msg.imagePreviewUrl}
                          alt={msg.imageName || 'Uploaded question'}
                          className="max-h-52 w-auto rounded-lg object-contain"
                        />
                      </div>
                    ) : msg.hasImage ? (
                      <div
                        className={`mb-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ${
                          isUser ? 'bg-white/15 text-white' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Image attached: {msg.imageName || 'question image'}</span>
                      </div>
                    ) : null}

                    {msg.text && (
                      <p dir="auto" className="whitespace-pre-wrap text-sm leading-relaxed sm:text-base">
                        {msg.text}
                      </p>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {isSending && (
            <div dir="ltr" className="flex justify-start">
              <div className="inline-flex items-center gap-2.5 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
                <span>StudyMate AI is thinking...</span>
              </div>
            </div>
          )}

          {error && (
            <div
              dir="ltr"
              role="alert"
              className="flex flex-col justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900 sm:flex-row sm:items-center"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={onRetryLast}
                className="min-h-[36px] rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 whitespace-nowrap shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Bottom Composer */}
        <form onSubmit={handleSubmit} className="border-t border-slate-200 bg-white p-4 sm:px-6">
          {uploadError && (
            <p role="alert" className="mb-2.5 text-xs font-medium text-rose-700">
              {uploadError}
            </p>
          )}

          {attachedImage && (
            <div className="mb-3 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <img
                src={attachedImage.previewUrl}
                alt={attachedImage.name}
                className="h-14 w-14 rounded-lg border border-slate-200 object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-slate-800">{attachedImage.name}</p>
                <p className="text-xs text-slate-500">Ready to send with your message</p>
              </div>
              <button
                type="button"
                onClick={() => setAttachedImage(undefined)}
                aria-label="Remove attached image"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-900"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="flex items-end gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/jpg,.png,.jpg,.jpeg"
              onChange={handleFileChange}
              className="sr-only"
              aria-label="Upload question image"
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isSending || isLoadingChat}
              title="Upload question image (PNG, JPG, JPEG)"
              aria-label="Upload question image"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <ImagePlus className="h-5 w-5" aria-hidden="true" />
            </button>

            <label htmlFor="chat-message-input" className="sr-only">
              Ask a question or follow-up message
            </label>
            <textarea
              id="chat-message-input"
              rows={1}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                languageInfo.code === 'auto'
                  ? 'Ask anything in any language, dialect, or mixed script...'
                  : `Ask anything or follow up in ${languageInfo.name}...`
              }
              maxLength={2000}
              className="min-h-[44px] max-h-36 flex-1 resize-y rounded-xl border border-slate-300 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus-visible:ring-blue-600/20 sm:text-base"
            />

            <button
              type="submit"
              disabled={isSending || isLoadingChat || (!inputText.trim() && !attachedImage)}
              aria-label="Send message"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </div>
        </form>
      </div>
    </section>
  );
};
