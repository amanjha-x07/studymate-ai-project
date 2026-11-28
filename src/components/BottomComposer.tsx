import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  Calculator,
  Check,
  CheckSquare,
  ChevronDown,
  FileText,
  ImagePlus,
  Loader2,
  MessageSquare,
  Sparkles,
  Target,
  X,
} from 'lucide-react';
import type {
  ComposerMode,
  DailyQuotaSummary,
  ImageAttachment,
  LanguageOption,
  LearningModeId,
} from '../types/study';
import { LEARNING_MODES } from '../types/study';
import { readImageFile } from '../utils/imageUpload';
import { extractCleanTopic } from '../utils/intentRouter';
import { normalizeTopicInput, STUDY_LIMITS } from '../utils/studyValidation';
import { ImageLightbox } from './ImageLightbox';

interface BottomComposerProps {
  inputText: string;
  onInputTextChange: (value: string) => void;
  attachedImage?: ImageAttachment;
  onAttachedImageChange: (image: ImageAttachment | undefined) => void;
  modeOverride: ComposerMode;
  onModeOverrideChange: (mode: ComposerMode) => void;
  learningMode: LearningModeId;
  isBusy: boolean;
  canUploadImage?: boolean;
  quotaSummary?: DailyQuotaSummary | null;
  hasConversationHistory: boolean;
  languageInfo: LanguageOption;
  validationError?: string | null;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  onRequireSignInForImage?: () => void;
  onSend: (text: string, image?: ImageAttachment) => void;
}

const MODE_OPTIONS: Array<{
  id: ComposerMode;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'auto',
    label: 'Auto',
    description: 'Detects solve, explain, notes, quiz, or chat',
    icon: Sparkles,
  },
  {
    id: 'solve',
    label: 'Solve',
    description: 'Step-by-step math, science & photo problems',
    icon: Calculator,
  },
  {
    id: 'explain',
    label: 'Explain',
    description: 'Simple breakdown, examples & key terms',
    icon: BookOpen,
  },
  {
    id: 'notes',
    label: 'Smart Notes',
    description: 'Structured revision sheet & PDF export',
    icon: FileText,
  },
  {
    id: 'quiz',
    label: 'Quiz',
    description: '5 interactive multiple-choice questions',
    icon: CheckSquare,
  },
  {
    id: 'practice',
    label: 'Adaptive Practice',
    description: 'Difficulty adapts to your concept mastery',
    icon: Target,
  },
  {
    id: 'chat',
    label: 'Chat',
    description: 'Direct conversational Q&A',
    icon: MessageSquare,
  },
];

export const BottomComposer: React.FC<BottomComposerProps> = ({
  inputText,
  onInputTextChange,
  attachedImage,
  onAttachedImageChange,
  modeOverride,
  onModeOverrideChange,
  learningMode,
  isBusy,
  canUploadImage = true,
  quotaSummary,
  hasConversationHistory,
  languageInfo,
  validationError,
  inputRef,
  onRequireSignInForImage,
  onSend,
}) => {
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const modeMenuRef = useRef<HTMLDivElement | null>(null);

  const textareaRef = inputRef ?? localTextareaRef;

  // Auto-resize textarea height cleanly with content
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 152)}px`;
  }, [inputText, textareaRef]);

  // Close mode menu on outside click or Escape
  useEffect(() => {
    if (!modeMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModeMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [modeMenuOpen]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!canUploadImage) {
      setUploadError('Image solving requires Google Sign-In. Sign in with Google to upload photos.');
      onRequireSignInForImage?.();
      return;
    }

    setUploadError(null);
    try {
      const attachment = await readImageFile(file);
      onAttachedImageChange(attachment);
      textareaRef.current?.focus();
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Unable to attach image.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    const trimmed = normalizeTopicInput(inputText);
    if (!trimmed && !attachedImage) {
      textareaRef.current?.focus();
      return;
    }
    setUploadError(null);
    setModeMenuOpen(false);
    onSend(trimmed, attachedImage);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const activeModeMeta =
    MODE_OPTIONS.find((opt) => opt.id === modeOverride) ?? MODE_OPTIONS[0];
  const ActiveModeIcon = activeModeMeta.icon;

  const activeLearningStyleLabel =
    learningMode !== 'new' && learningMode !== 'adaptive'
      ? LEARNING_MODES.find((m) => m.id === learningMode)?.label
      : null;

  const placeholder = attachedImage
    ? 'Add optional instructions or press send to solve this image...'
    : modeOverride === 'solve'
      ? 'Enter a math, physics, or reasoning question to solve...'
      : modeOverride === 'notes'
        ? 'Enter a topic to turn into structured Smart Notes...'
        : modeOverride === 'quiz'
          ? 'Enter a topic for a 5-question Quiz...'
          : modeOverride === 'practice'
            ? 'Enter a subject to start Adaptive Practice...'
            : hasConversationHistory
              ? 'Ask a follow-up or a new question...'
              : languageInfo.code !== 'auto'
                ? canUploadImage
                  ? `Ask anything in ${languageInfo.name}, or upload a problem photo...`
                  : `Ask anything in ${languageInfo.name}...`
                : canUploadImage
                  ? 'Ask anything, paste a problem, or upload a photo...'
                  : 'Ask anything or paste a problem (Sign in with Google for photo solving)...';

  const normalizedInput = normalizeTopicInput(inputText);
  const canSend = !isBusy && (normalizedInput.length > 0 || (canUploadImage && Boolean(attachedImage)));
  const is1000CharMode =
    modeOverride === 'explain' || modeOverride === 'quiz' || modeOverride === 'practice';
  const effective1000Count = is1000CharMode
    ? extractCleanTopic(normalizedInput, modeOverride).length
    : 0;
  const activeAlertError = uploadError || validationError;

  return (
    <div className="no-print shrink-0 bg-gradient-to-t from-slate-50 via-slate-50/95 to-transparent px-3 pb-3 pt-2 sm:px-6 sm:pb-5">
      <form onSubmit={handleSubmit} className="mx-auto w-full max-w-3xl">
        <input
          ref={fileInputRef}
          type="file"
          disabled={!canUploadImage || isBusy}
          accept="image/png,image/jpeg,image/jpg,.png,.jpg,.jpeg"
          onChange={handleFileChange}
          className="sr-only"
          aria-label="Upload question image"
        />

        {activeAlertError && (
          <p role="alert" className="mb-2 px-2 text-xs font-medium text-rose-700">
            {activeAlertError}
          </p>
        )}

        <div className="rounded-[26px] border border-slate-200/95 bg-white px-3.5 py-2.5 shadow-[0_6px_24px_-8px_rgba(15,23,42,0.1)] transition-colors focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-600/10 sm:px-4 sm:py-3">
          {attachedImage && (
            <div className="mb-2.5 flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPreviewOpen(true);
                }}
                aria-label={`Preview ${attachedImage.name}`}
                className="shrink-0 cursor-zoom-in rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <img
                  src={attachedImage.previewUrl}
                  alt={attachedImage.name}
                  className="h-12 w-12 rounded-xl border border-slate-200 object-cover"
                />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPreviewOpen(true);
                }}
                className="min-w-0 flex-1 text-left"
              >
                <p className="truncate text-xs font-semibold text-slate-800">{attachedImage.name}</p>
                <p className="text-[11px] text-slate-500">Tap thumbnail to view · Ready to solve</p>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPreviewOpen(false);
                  onAttachedImageChange(undefined);
                }}
                aria-label="Remove attached image"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          <label htmlFor="studymate-composer-input" className="sr-only">
            Message StudyMate AI
          </label>
          <textarea
            ref={textareaRef}
            id="studymate-composer-input"
            dir="auto"
            rows={1}
            value={inputText}
            onChange={(e) => {
              setUploadError(null);
              onInputTextChange(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="max-h-[152px] min-h-[36px] w-full resize-none bg-transparent px-1 py-1 text-[15px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none sm:text-base"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-1.5">
              {/* Image Upload */}
              <button
                type="button"
                onClick={() => {
                  if (!canUploadImage) {
                    setUploadError(
                      'Image solving requires Google Sign-In. Sign in with Google to upload photos.'
                    );
                    onRequireSignInForImage?.();
                    return;
                  }
                  fileInputRef.current?.click();
                }}
                disabled={isBusy}
                aria-disabled={!canUploadImage || isBusy}
                title={
                  canUploadImage
                    ? 'Upload question photo (PNG, JPG, JPEG)'
                    : 'Photo solving requires Google Sign-In'
                }
                aria-label={
                  canUploadImage
                    ? 'Upload question photo'
                    : 'Upload question photo (requires Google Sign-In)'
                }
                className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  canUploadImage
                    ? 'text-slate-600 hover:bg-slate-100 hover:text-blue-700 disabled:opacity-50'
                    : 'text-slate-300 hover:bg-slate-100 hover:text-slate-500'
                }`}
              >
                <ImagePlus className="h-5 w-5" aria-hidden="true" />
              </button>

              {/* Optional Mode Trigger (defaults to Auto) */}
              <div ref={modeMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setModeMenuOpen((prev) => !prev)}
                  aria-expanded={modeMenuOpen}
                  aria-haspopup="menu"
                  title="Smart Automatic Mode (tap to optionally select a specific mode)"
                  className={`inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    modeOverride === 'auto'
                      ? 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                  }`}
                >
                  <ActiveModeIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{activeModeMeta.label}</span>
                  <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
                </button>

                {modeMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Study mode selector"
                    className="absolute bottom-12 left-0 z-40 w-64 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl"
                  >
                    <p className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                      Response Mode
                    </p>
                    {MODE_OPTIONS.map((option) => {
                      const Icon = option.icon;
                      const isSelected = modeOverride === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          onClick={() => {
                            onModeOverrideChange(option.id);
                            setModeMenuOpen(false);
                            textareaRef.current?.focus();
                          }}
                          className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left transition-colors ${
                            isSelected
                              ? 'bg-blue-50/80 text-blue-900'
                              : 'text-slate-700 hover:bg-slate-50 hover:text-slate-950'
                          }`}
                        >
                          <div className="flex min-w-0 items-start gap-2.5">
                            <Icon
                              className={`mt-0.5 h-4 w-4 shrink-0 ${
                                isSelected ? 'text-blue-600' : 'text-slate-400'
                              }`}
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold">{option.label}</p>
                              <p className="truncate text-[11px] text-slate-500">
                                {option.description}
                              </p>
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-blue-600" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {activeLearningStyleLabel && (
                <span className="hidden text-[11px] font-medium text-slate-400 sm:inline">
                  · {activeLearningStyleLabel}
                </span>
              )}

              {is1000CharMode && effective1000Count > 850 && (
                <span
                  aria-live="polite"
                  className={`text-[11px] font-mono tabular-nums ${
                    effective1000Count > STUDY_LIMITS.maxExplainTopicLength
                      ? 'font-semibold text-rose-700'
                      : 'text-slate-400'
                  }`}
                >
                  {effective1000Count}/{STUDY_LIMITS.maxExplainTopicLength}
                </span>
              )}
            </div>

            {/* Send Button */}
            <button
              type="submit"
              disabled={!canSend}
              aria-label="Send message"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ${
                canSend
                  ? 'bg-gradient-to-br from-blue-600 to-violet-600 text-white shadow-xs hover:opacity-95 active:scale-95'
                  : 'cursor-not-allowed bg-slate-100 text-slate-400'
              }`}
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {quotaSummary && quotaSummary.tier === 'guest' && (
          <p className="mt-1.5 px-2 text-center text-[11px] text-slate-400">
            Guest free daily left: Explain {quotaSummary.remaining.explain}/{quotaSummary.limits.explain} · Solve {quotaSummary.remaining.solve}/{quotaSummary.limits.solve} · Notes {quotaSummary.remaining.notes}/{quotaSummary.limits.notes} · Quiz {quotaSummary.remaining.quiz}/{quotaSummary.limits.quiz} · Practice {quotaSummary.remaining.practice}/{quotaSummary.limits.practice} · Chat {quotaSummary.remaining.chat}/{quotaSummary.limits.chat}
          </p>
        )}
      </form>

      {attachedImage && (
        <ImageLightbox
          isOpen={previewOpen}
          src={attachedImage.previewUrl}
          alt={attachedImage.name}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </div>
  );
};
