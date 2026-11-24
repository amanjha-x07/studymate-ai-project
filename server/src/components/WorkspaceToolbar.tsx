import React, { useEffect, useRef, useState } from 'react';
import {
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

interface WorkspaceToolbarProps {
  activeTopic: string;
  activeFeature: StudyFeature;
  pendingImage?: ImageAttachment;
  learningMode: LearningModeId;
  recentTopics: string[];
  isLoading: boolean;
  onPendingImageChange: (image: ImageAttachment | undefined) => void;
  onSubmitNewTopic: (topic: string, image?: ImageAttachment) => void;
  onSelectFeature: (feature: StudyFeature) => void;
  onLearningModeChange: (mode: LearningModeId) => void;
}

const FEATURE_TABS: Array<{
  id: StudyFeature;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'explain', label: 'Explain', icon: BookOpen },
  { id: 'solve', label: 'Solve Question', icon: Calculator },
  { id: 'notes', label: 'Smart Notes', icon: FileText },
  { id: 'quiz', label: 'Quiz', icon: CheckSquare },
  { id: 'practice', label: 'Adaptive Practice', icon: Target },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
];

export const WorkspaceToolbar: React.FC<WorkspaceToolbarProps> = ({
  activeTopic,
  activeFeature,
  pendingImage,
  learningMode,
  recentTopics,
  isLoading,
  onPendingImageChange,
  onSubmitNewTopic,
  onSelectFeature,
  onLearningModeChange,
}) => {
  const [draftTopic, setDraftTopic] = useState(activeTopic);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraftTopic(activeTopic);
  }, [activeTopic]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadError(null);
    try {
      const attachment = await readImageFile(file);
      onPendingImageChange(attachment);
      if (activeFeature !== 'solve' && activeFeature !== 'chat') {
        onSelectFeature('solve');
      }
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Unable to upload image.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draftTopic.trim();
    if (!cleaned && !pendingImage) return;
    onSubmitNewTopic(cleaned, pendingImage);
  };

  return (
    <section
      aria-label="Study workspace controls"
      className="no-print border-b border-slate-200 bg-white"
    >
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-5 sm:px-6 lg:px-8">
        {/* Topic / Question Bar & Language/Mode Controls */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {activeFeature !== 'chat' ? (
            <form onSubmit={handleSubmit} className="flex flex-1 gap-2.5">
              <label htmlFor="workspace-topic-input" className="sr-only">
                Study topic or question
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/jpg,.png,.jpg,.jpeg"
                onChange={handleFileChange}
                className="sr-only"
                aria-label="Upload question image"
              />
              <div className="relative flex flex-1 items-center">
                <Search
                  className="pointer-events-none absolute left-3 h-4 w-4 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="workspace-topic-input"
                  type="text"
                  value={draftTopic}
                  onChange={(e) => setDraftTopic(e.target.value)}
                  placeholder={
                    pendingImage
                      ? 'Optional instructions in any language...'
                      : 'Enter any topic or question in any language...'
                  }
                  maxLength={1000}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-slate-50/50 pl-9 pr-11 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Upload question image (PNG, JPG, JPEG)"
                  aria-label="Upload question image"
                  className="absolute right-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <button
                type="submit"
                disabled={isLoading || (!draftTopic.trim() && !pendingImage)}
                className="min-h-[44px] rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
              >
                {pendingImage ? 'Solve Image' : activeFeature === 'solve' ? 'Solve' : 'Study'}
              </button>
            </form>
          ) : (
            <div className="flex-1 text-sm text-slate-600">
              Write in any language, dialect, or mixed script — StudyMate AI detects and replies in
              your language automatically.
            </div>
          )}

          {/* Learning Mode Selector */}
          <div className="flex items-center gap-2 sm:flex-initial">
            <Layers className="h-4 w-4 shrink-0 text-violet-600" aria-hidden="true" />
            <label htmlFor="workspace-mode-select" className="sr-only">
              Learning mode
            </label>
            <select
              id="workspace-mode-select"
              value={learningMode}
              onChange={(e) => onLearningModeChange(e.target.value as LearningModeId)}
              className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:border-violet-600 focus:outline-none focus:ring-2 focus:ring-violet-600/20 sm:w-auto"
            >
              {LEARNING_MODES.map((mode) => (
                <option key={mode.id} value={mode.id}>
                  {mode.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Upload feedback & pending image preview in toolbar */}
        {uploadError && activeFeature !== 'chat' && (
          <p role="alert" className="text-xs font-medium text-rose-700">
            {uploadError}
          </p>
        )}

        {pendingImage && activeFeature !== 'chat' && (
          <div className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50/50 p-2.5">
            <img
              src={pendingImage.previewUrl}
              alt={pendingImage.name}
              className="h-12 w-12 rounded-lg border border-blue-200 bg-white object-cover"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-slate-900">{pendingImage.name}</p>
              <p className="text-xs text-slate-600">
                Image ready — click Solve Image to read and solve it
              </p>
            </div>
            <button
              type="button"
              onClick={() => onPendingImageChange(undefined)}
              aria-label="Remove uploaded image"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-white hover:text-slate-900"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Feature Segmented Tabs + Recent Topics */}
        <div className="flex flex-col justify-between gap-3 pt-1 lg:flex-row lg:items-center">
          <div
            role="tablist"
            aria-label="Study feature tabs"
            className="flex w-full items-center gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 lg:w-auto"
          >
            {FEATURE_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeFeature === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onSelectFeature(tab.id)}
                  className={`flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    isActive
                      ? 'bg-white text-blue-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {recentTopics.length > 1 && activeFeature !== 'chat' && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              <span className="font-medium text-slate-400">Recent:</span>
              {recentTopics.slice(0, 4).map((item, idx) => (
                <React.Fragment key={item}>
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <button
                    type="button"
                    onClick={() => onSubmitNewTopic(item)}
                    className={`max-w-[160px] truncate transition-colors hover:text-blue-700 ${
                      item.toLowerCase() === activeTopic.toLowerCase()
                        ? 'font-semibold text-slate-900'
                        : 'text-slate-600'
                    }`}
                  >
                    {item}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
