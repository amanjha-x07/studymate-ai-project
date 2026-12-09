import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  ImagePlus,
  Loader2,
  Pencil,
  RefreshCw,
  Send,
  X,
  ZoomIn,
} from 'lucide-react';
import type {
  ChatMessage,
  LanguageOption,
  LearningModeOption,
  StudyFeature,
} from '../types/study';
import { getFeatureDisplayLabel } from '../utils/intentRouter';
import { ExplainView } from './ExplainView';
import { ImageLightbox } from './ImageLightbox';
import { MarkdownText } from './MarkdownText';
import { QuizView } from './QuizView';
import { SmartNotesView } from './SmartNotesView';
import { SolveView } from './SolveView';

interface ConversationStreamProps {
  messages: ChatMessage[];
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  isSending: boolean;
  sendingFeature: StudyFeature;
  isLoadingChat: boolean;
  error: string | null;
  onRetryLast: () => void;
  onCancelTurn?: () => void;
  onEditMessage?: (messageId: string, editedText: string) => Promise<string | null> | string | null;
  onTriggerNotes: (topic: string) => void;
  onTriggerQuiz: (topic: string) => void;
  onFocusComposer: () => void;
}

const CopyReplyButton: React.FC<{ text: string }> = ({ text }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label="Copy response"
      className="mt-2 inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-800"
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
          <span className="text-emerald-700">Copied</span>
        </>
      ) : (
        <>
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Copy</span>
        </>
      )}
    </button>
  );
};

function getSendingLabel(feature: StudyFeature): string {
  switch (feature) {
    case 'solve':
      return 'Solving step by step...';
    case 'explain':
      return 'Preparing explanation...';
    case 'notes':
      return 'Creating smart notes...';
    case 'quiz':
      return 'Building practice quiz...';
    default:
      return 'StudyMate AI is thinking...';
  }
}

export const ConversationStream: React.FC<ConversationStreamProps> = ({
  messages,
  languageInfo,
  learningModeInfo,
  isSending,
  sendingFeature,
  isLoadingChat,
  error,
  onRetryLast,
  onCancelTurn,
  onEditMessage,
  onTriggerNotes,
  onTriggerQuiz,
  onFocusComposer,
}) => {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(
    null
  );
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isSending, error]);

  // Clear stale edit state if chat changes or sending starts
  useEffect(() => {
    if (isSending) {
      setEditingMessageId(null);
      setEditDraft('');
      setEditError(null);
      setIsSubmittingEdit(false);
    }
  }, [isSending]);

  useEffect(() => {
    if (editingMessageId && !messages.some((m) => m.id === editingMessageId)) {
      setEditingMessageId(null);
      setEditDraft('');
      setEditError(null);
      setIsSubmittingEdit(false);
    }
  }, [messages, editingMessageId]);

  useEffect(() => {
    if (!editingMessageId) return;
    const el = editTextareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 56), 240)}px`;
  }, [editingMessageId]);

  useEffect(() => {
    if (!editingMessageId) return;
    const el = editTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 56), 240)}px`;
  }, [editDraft, editingMessageId]);

  const startEditing = (msg: ChatMessage) => {
    if (isSending || isLoadingChat || isSubmittingEdit) return;
    setEditingMessageId(msg.id);
    setEditDraft(msg.text);
    setEditError(null);
  };

  const cancelEditing = () => {
    if (isSubmittingEdit) return;
    setEditingMessageId(null);
    setEditDraft('');
    setEditError(null);
  };

  const submitEdit = async (messageId: string) => {
    if (!onEditMessage || isSending || isLoadingChat || isSubmittingEdit) return;
    setIsSubmittingEdit(true);
    setEditError(null);
    try {
      const errorMsg = await onEditMessage(messageId, editDraft);
      if (errorMsg) {
        setEditError(errorMsg);
      } else {
        setEditingMessageId(null);
        setEditDraft('');
        setEditError(null);
      }
    } finally {
      setIsSubmittingEdit(false);
    }
  };

  if (isLoadingChat) {
    return (
      <div className="mx-auto flex min-h-[320px] w-full max-w-3xl flex-col items-center justify-center px-4 py-16 text-center">
        <Loader2 className="h-7 w-7 animate-spin text-blue-600" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium text-slate-600">
          Loading saved conversation...
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="mx-auto w-full max-w-3xl space-y-6 px-3 py-5 sm:px-6 sm:py-8">
        {messages.map((msg) => {
          if (msg.role === 'user') {
            const isEditing = editingMessageId === msg.id;

            return (
              <div key={msg.id} className="flex flex-col items-end">
                {isEditing ? (
                  <div className="w-full max-w-[94%] rounded-3xl border border-blue-300 bg-white p-3.5 shadow-sm sm:max-w-[78%] sm:p-4">
                    {msg.imagePreviewUrl ? (
                      <div className="mb-2.5 inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                        <ImagePlus className="h-3.5 w-3.5 shrink-0 text-blue-600" aria-hidden="true" />
                        <span className="truncate">{msg.imageName || 'Attached question image'}</span>
                      </div>
                    ) : msg.hasImage ? (
                      <div className="mb-2.5 inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                        <ImagePlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Image attached: {msg.imageName || 'question image'}</span>
                      </div>
                    ) : null}

                    <label htmlFor={`edit-message-${msg.id}`} className="sr-only">
                      Edit your message
                    </label>
                    <textarea
                      ref={editTextareaRef}
                      id={`edit-message-${msg.id}`}
                      dir="auto"
                      rows={2}
                      value={editDraft}
                      disabled={isSubmittingEdit}
                      onChange={(e) => {
                        setEditError(null);
                        setEditDraft(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelEditing();
                        } else if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void submitEdit(msg.id);
                        }
                      }}
                      placeholder="Edit your question or message..."
                      className="max-h-[240px] min-h-[56px] w-full resize-none rounded-2xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-[15px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/15 sm:text-base"
                    />

                    {editError && (
                      <p role="alert" className="mt-2 px-1 text-xs font-medium text-rose-700">
                        {editError}
                      </p>
                    )}

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <span className="px-1 text-[11px] font-medium text-slate-500">
                        Mode:{' '}
                        {getFeatureDisplayLabel(
                          msg.featureKind ??
                            (msg.composerMode && msg.composerMode !== 'auto'
                              ? msg.composerMode
                              : 'chat')
                        )}
                      </span>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={cancelEditing}
                          disabled={isSubmittingEdit}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void submitEdit(msg.id)}
                          disabled={
                            isSubmittingEdit ||
                            isSending ||
                            (!editDraft.trim() && !msg.imageAttachment)
                          }
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                        >
                          {isSubmittingEdit ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Send className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>Save &amp; Resubmit</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="max-w-[88%] rounded-3xl bg-slate-200/75 px-4 py-3 text-slate-900 sm:max-w-[78%] sm:px-5">
                      {msg.imagePreviewUrl ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setLightboxImage({
                              src: msg.imagePreviewUrl!,
                              alt: msg.imageName || 'Uploaded question image',
                            });
                          }}
                          aria-label={`View full-size preview of ${msg.imageName || 'uploaded question image'}`}
                          className="group relative mb-2 block min-h-[44px] cursor-zoom-in overflow-hidden rounded-2xl border border-slate-200 bg-white p-1 text-left transition-colors hover:border-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                        >
                          <img
                            src={msg.imagePreviewUrl}
                            alt={msg.imageName || 'Uploaded question'}
                            className="max-h-56 w-auto rounded-xl object-contain"
                          />
                          <span className="mt-1 flex items-center gap-1 px-1.5 pb-0.5 text-[11px] font-medium text-slate-600 group-hover:text-blue-700">
                            <ZoomIn className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>Tap to view full size</span>
                          </span>
                        </button>
                      ) : msg.hasImage ? (
                        <div className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                          <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Image attached: {msg.imageName || 'question image'}</span>
                        </div>
                      ) : null}

                      {msg.text && (
                        <p
                          dir="auto"
                          className="whitespace-pre-wrap text-[15px] leading-relaxed sm:text-base"
                        >
                          {msg.text}
                        </p>
                      )}
                    </div>

                    {onEditMessage && (
                      <button
                        type="button"
                        onClick={() => startEditing(msg)}
                        disabled={isSending || isLoadingChat || isSubmittingEdit}
                        aria-label="Edit message"
                        className="no-print mt-1 inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          }

          // Rich structured educational responses rendered natively inline
          if (msg.solveData) {
            return (
              <div key={msg.id} className="w-full">
                <SolveView
                  data={msg.solveData}
                  uploadedImagePreview={msg.imagePreviewUrl}
                  languageInfo={languageInfo}
                  learningModeInfo={learningModeInfo}
                  onPreviewImage={(src, alt) => setLightboxImage({ src, alt })}
                  onAskFollowUpInChat={onFocusComposer}
                  onSwitchToNotes={() =>
                    onTriggerNotes(msg.solveData!.detectedQuestion || msg.topicLabel || 'this topic')
                  }
                />
              </div>
            );
          }

          if (msg.explainData) {
            return (
              <div key={msg.id} className="w-full">
                <ExplainView
                  data={msg.explainData}
                  languageInfo={languageInfo}
                  learningModeInfo={learningModeInfo}
                  onSwitchToNotes={() =>
                    onTriggerNotes(msg.explainData!.title || msg.topicLabel || 'this topic')
                  }
                  onSwitchToQuiz={() =>
                    onTriggerQuiz(msg.explainData!.title || msg.topicLabel || 'this topic')
                  }
                />
              </div>
            );
          }

          if (msg.notesData) {
            return (
              <div key={msg.id} className="w-full">
                <SmartNotesView
                  data={msg.notesData}
                  languageInfo={languageInfo}
                  learningModeInfo={learningModeInfo}
                  onSwitchToQuiz={() =>
                    onTriggerQuiz(msg.notesData!.topicTitle || msg.topicLabel || 'this topic')
                  }
                />
              </div>
            );
          }

          if (msg.quizData) {
            return (
              <div key={msg.id} className="w-full">
                <QuizView
                  data={msg.quizData}
                  languageInfo={languageInfo}
                  learningModeInfo={learningModeInfo}
                  isRegenerating={isSending}
                  onRegenerateQuiz={() =>
                    onTriggerQuiz(msg.quizData!.topicTitle || msg.topicLabel || 'this topic')
                  }
                />
              </div>
            );
          }

          // Conversational / reopened text response
          return (
            <div key={msg.id} className="flex items-start gap-3 sm:gap-4">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-violet-600 text-white">
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <MarkdownText text={msg.text} />
                <CopyReplyButton text={msg.text} />
              </div>
            </div>
          );
        })}

        {isSending && (
          <div role="status" aria-live="polite" className="flex items-center gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-violet-600 text-white">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            </span>
            <span className="text-sm font-medium text-slate-600">
              {getSendingLabel(sendingFeature)}
            </span>
            {onCancelTurn && (
              <button
                type="button"
                onClick={onCancelTurn}
                className="no-print ml-auto inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Cancel</span>
              </button>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="no-print flex flex-col justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-900 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={onRetryLast}
              disabled={isSending}
              className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-800 disabled:opacity-60"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      <ImageLightbox
        isOpen={Boolean(lightboxImage)}
        src={lightboxImage?.src ?? ''}
        alt={lightboxImage?.alt ?? ''}
        onClose={() => setLightboxImage(null)}
      />
    </>
  );
};
