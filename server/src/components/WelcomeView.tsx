import React, { useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Calculator,
  CheckSquare,
  FileText,
  ImagePlus,
  Layers,
  MessageSquare,
  Search,
  Target,
  X,
} from 'lucide-react';
import {
  LEARNING_MODES,
  type ImageAttachment,
  type LearningModeId,
  type StudyFeature,
} from '../types/study';
import { readImageFile } from '../utils/imageUpload';

interface WelcomeViewProps {
  topicInput: string;
  onTopicInputChange: (value: string) => void;
  pendingImage?: ImageAttachment;
  onPendingImageChange: (image: ImageAttachment | undefined) => void;
  learningMode: LearningModeId;
  onLearningModeChange: (mode: LearningModeId) => void;
  selectedFeature: StudyFeature;
  onFeatureChange: (feature: StudyFeature) => void;
  onStartStudy: (
    topicOverride?: string,
    featureOverride?: StudyFeature,
    imageOverride?: ImageAttachment
  ) => void;
  onOpenChat: () => void;
  topicInputRef: React.RefObject<HTMLInputElement | null>;
}

const EXAMPLE_PROMPTS = [
  'Solve 2x^2 - 5x + 2 = 0',
  'COA Logical Reasoning',
  'Python loops',
  'Probability',
  'Photosynthesis',
];

const FEATURE_CARDS: Array<{
  id: StudyFeature;
  title: string;
  description: string;
  meta: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'explain',
    title: 'Explain Mode',
    description:
      'Clear explanations in plain language, paired with a real-world example and step-by-step concept breakdown.',
    meta: 'Concept clarity · Real-world analogy',
    icon: BookOpen,
  },
  {
    id: 'solve',
    title: 'Solve Question',
    description:
      'Solve actual math, reasoning, science, and coding problems—by text or uploaded photo—with full steps and final answer.',
    meta: 'Step-by-step · Image upload · Final answer',
    icon: Calculator,
  },
  {
    id: 'notes',
    title: 'Smart Notes',
    description:
      'Structured revision sheets organized with clear headings, crisp bullet points, key definitions, and quick checklists.',
    meta: 'Headings · Definitions · Copy & Print',
    icon: FileText,
  },
  {
    id: 'quiz',
    title: 'Quiz Mode',
    description:
      'Five targeted multiple-choice questions with four options each, instant scoring, and detailed explanations.',
    meta: '5 Questions · 4 Options · Explanations',
    icon: CheckSquare,
  },
  {
    id: 'practice',
    title: 'Adaptive Practice',
    description:
      'Tracks your performance across concepts and automatically adjusts question difficulty based on your answers.',
    meta: 'Concept mastery · Auto-difficulty · Targeted drills',
    icon: Target,
  },
  {
    id: 'chat',
    title: 'AI Study Chat',
    description:
      'Chat naturally about any subject, ask follow-up questions with full context, or upload problem photos in conversation.',
    meta: 'Follow-ups · Any topic · Multimodal',
    icon: MessageSquare,
  },
];

export const WelcomeView: React.FC<WelcomeViewProps> = ({
  topicInput,
  onTopicInputChange,
  pendingImage,
  onPendingImageChange,
  learningMode,
  onLearningModeChange,
  selectedFeature,
  onFeatureChange,
  onStartStudy,
  onOpenChat,
  topicInputRef,
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadError(null);
    try {
      const attachment = await readImageFile(file);
      onPendingImageChange(attachment);
      onFeatureChange('solve');
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Unable to upload image.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!topicInput.trim() && !pendingImage) {
      topicInputRef.current?.focus();
      return;
    }
    const targetFeature = pendingImage ? 'solve' : selectedFeature;
    onStartStudy(topicInput.trim(), targetFeature, pendingImage);
  };

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
      {/* Hero Split */}
      <section className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12 lg:gap-12">
        <div className="flex flex-col justify-center lg:col-span-7">
          <p className="text-sm font-medium text-blue-700">
            Worldwide AI Study Companion · Any Language or Dialect · Free Open Demo
          </p>

          <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-5xl text-balance leading-[1.12]">
            Learn Any Subject, in Your Own Language.
          </h1>

          <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-600 sm:text-lg">
            Write in your native tongue, regional dialect, Hinglish, or mixed language — StudyMate AI
            automatically understands and replies in your language.
          </p>

          {/* Topic / Question Input Form with Image Upload */}
          <form onSubmit={handleSubmit} className="mt-7 space-y-3">
            <label htmlFor="welcome-topic-input" className="sr-only">
              Enter any subject, topic, question, or concept to study or solve
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/jpg,.png,.jpg,.jpeg"
              onChange={handleFileChange}
              className="sr-only"
              aria-label="Upload question image"
            />

            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="relative flex flex-1 items-center">
                <Search
                  className="pointer-events-none absolute left-3.5 h-5 w-5 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  ref={topicInputRef}
                  id="welcome-topic-input"
                  type="text"
                  value={topicInput}
                  onChange={(e) => onTopicInputChange(e.target.value)}
                  placeholder={
                    pendingImage
                      ? 'Optional instructions in any language (e.g. "Solve question 2 only")...'
                      : 'Ask or enter any topic in any language (e.g. "Solve 2x+5=17", "Photosynthesis", "Python loops samjhao")...'
                  }
                  maxLength={1000}
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white pl-11 pr-12 text-base text-slate-900 placeholder:text-slate-400 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Upload question image (PNG, JPG, JPEG)"
                  aria-label="Upload question image"
                  className="absolute right-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <ImagePlus className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <button
                type="submit"
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 px-6 py-3 text-base font-semibold text-white transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 whitespace-nowrap shrink-0"
              >
                <span>{pendingImage ? 'Solve Image' : 'Start Learning'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {uploadError && (
              <p role="alert" className="text-sm font-medium text-rose-700">
                {uploadError}
              </p>
            )}

            {pendingImage && (
              <div className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
                <img
                  src={pendingImage.previewUrl}
                  alt={pendingImage.name}
                  className="h-16 w-16 rounded-lg border border-blue-200 bg-white object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {pendingImage.name}
                  </p>
                  <p className="text-xs text-slate-600">
                    Image attached · Will be read and solved step by step
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onPendingImageChange(undefined)}
                  aria-label="Remove uploaded image"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-white hover:text-slate-900"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}
          </form>

          {/* Quick-fill Examples */}
          <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-sm text-slate-600">
            <span className="font-medium text-slate-500">Examples:</span>
            {EXAMPLE_PROMPTS.map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() =>
                  onStartStudy(sample, sample.startsWith('Solve ') ? 'solve' : selectedFeature)
                }
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
              >
                {sample}
              </button>
            ))}
          </div>
        </div>

        {/* Hero Visual */}
        <div className="lg:col-span-5">
          <div className="h-full overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {!imageFailed ? (
              <img
                src="/src/assets/images/studymate_hero_visual_1795515461572.jpg"
                alt="Illustration of layered open study books, geometric prisms, and botanical leaves in blue and violet"
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
                className="h-64 w-full object-cover sm:h-72 lg:h-full"
              />
            ) : (
              <div className="flex h-64 w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-blue-50 via-white to-violet-50 p-8 text-center lg:h-full">
                <BookOpen className="h-12 w-12 text-blue-600" aria-hidden="true" />
                <p className="font-display text-lg font-semibold text-slate-900">StudyMate AI</p>
                <p className="text-sm text-slate-600">
                  Step-by-step solving, explanations, smart notes, quizzes, and study chat
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Learning Mode & Feature Selection */}
      <section
        aria-label="Learning mode and feature selection"
        className="mt-10 space-y-8 border-t border-slate-200 pt-8"
      >
        {/* Learning Mode Selector */}
        <div className="rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
            <div className="flex items-center gap-2.5">
              <Layers className="h-5 w-5 text-violet-600" aria-hidden="true" />
              <h2 className="font-display text-lg font-semibold text-slate-900">
                01. Pick Your Learning Mode
              </h2>
            </div>
            <p className="text-sm text-slate-600">
              Shape the depth and structure of your study material to match your goal.
            </p>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {LEARNING_MODES.map((mode) => {
              const isSelected = learningMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    onLearningModeChange(mode.id);
                    if (mode.id === 'adaptive') {
                      onFeatureChange('practice');
                    } else if (selectedFeature === 'practice') {
                      onFeatureChange('explain');
                    }
                  }}
                  aria-pressed={isSelected}
                  className={`flex min-h-[64px] w-full flex-col items-start justify-center rounded-xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 ${
                    isSelected
                      ? 'border-violet-600 bg-violet-50/70 text-violet-950'
                      : 'border-slate-200 bg-slate-50/60 text-slate-700 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  <span className="text-sm font-semibold">{mode.label}</span>
                  <span className="mt-0.5 text-xs text-slate-600">{mode.shortDescription}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Feature Selection */}
        <div>
          <div className="mb-4 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <h2 className="font-display text-xl font-semibold text-slate-900">
                02. Select a Study Feature
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Choose where to begin — switch anytime between Explain, Solve Question, Notes, Quiz,
                and Chat.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {FEATURE_CARDS.map((card) => {
              const Icon = card.icon;
              const isSelected = selectedFeature === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => {
                    if (card.id === 'chat') {
                      onOpenChat();
                      return;
                    }
                    if (card.id === 'practice') {
                      onLearningModeChange('adaptive');
                    }
                    onFeatureChange(card.id);
                    if (topicInput.trim() || (card.id === 'solve' && pendingImage)) {
                      onStartStudy(topicInput.trim(), card.id, pendingImage);
                    } else {
                      topicInputRef.current?.focus();
                    }
                  }}
                  aria-pressed={isSelected}
                  className={`group flex flex-col items-start justify-between rounded-2xl border p-6 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    isSelected
                      ? 'border-blue-600 bg-white ring-1 ring-blue-600'
                      : 'border-slate-200 bg-white hover:border-blue-300'
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-3">
                      <span
                        className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                          isSelected
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 text-slate-700 group-hover:bg-blue-50 group-hover:text-blue-700'
                        }`}
                      >
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <h3 className="font-display text-lg font-semibold text-slate-900">
                        {card.title}
                      </h3>
                    </div>
                    <p className="mt-3 text-sm leading-relaxed text-slate-600">
                      {card.description}
                    </p>
                  </div>

                  <div className="mt-5 flex w-full items-center justify-between border-t border-slate-100 pt-3 text-xs font-medium text-slate-500">
                    <span>{card.meta}</span>
                    <span className={isSelected ? 'text-blue-700 font-semibold' : 'text-slate-600'}>
                      {card.id === 'chat' ? 'Open Chat' : isSelected ? 'Selected' : 'Select'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>
    </main>
  );
};
