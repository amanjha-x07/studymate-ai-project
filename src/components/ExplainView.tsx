import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Eye,
  EyeOff,
  Lightbulb,
  RotateCcw,
  Search,
} from 'lucide-react';
import type {
  ExplainResponse,
  GlossaryItem,
  LanguageOption,
  LearningModeOption,
} from '../types/study';

interface ExplainViewProps {
  data: ExplainResponse;
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  onSwitchToNotes: () => void;
  onSwitchToQuiz: () => void;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractFallbackGlossary(data: ExplainResponse): GlossaryItem[] {
  const seen = new Set<string>();
  const items: GlossaryItem[] = [];

  const addItem = (term: string, definition: string, contextExample?: string) => {
    const cleanTerm = term.trim().replace(/^[-*•\d.)\s]+/, '');
    const cleanDef = definition.trim();
    if (!cleanTerm || !cleanDef || cleanTerm.length > 64) return;
    const key = cleanTerm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ term: cleanTerm, definition: cleanDef, contextExample });
  };

  // Extract explicit "Term: explanation" patterns from takeaways and core prose
  const safeTakeaways = Array.isArray(data?.keyTakeaways) ? data.keyTakeaways : [];
  const safeCore = typeof data?.coreExplanation === 'string' ? data.coreExplanation : '';
  const prosePool = [...safeTakeaways, ...safeCore.split(/\n+/)];
  for (const line of prosePool) {
    if (typeof line !== 'string') continue;
    const match = line.match(/^([A-Za-z0-9\u00C0-\u024F\s/()-]{2,48}):\s+(.{12,})$/);
    if (match) {
      addItem(match[1], match[2]);
    }
  }

  // Fallback to step concepts if still fewer than 3 terms
  const safeSteps = Array.isArray(data?.steps) ? data.steps : [];
  if (items.length < 3) {
    for (const step of safeSteps) {
      if (items.length >= 5) break;
      const detail = typeof step?.detail === 'string' ? step.detail : '';
      const heading = typeof step?.heading === 'string' ? step.heading : '';
      const firstSentence = detail.split(/(?<=[.!?])\s+/)[0] || detail;
      addItem(heading, firstSentence);
    }
  }

  return items.slice(0, 6);
}

export const ExplainView: React.FC<ExplainViewProps> = ({
  data,
  languageInfo,
  learningModeInfo,
  onSwitchToNotes,
  onSwitchToQuiz,
}) => {
  const articleDir =
    languageInfo.dir === 'rtl' ? 'rtl' : languageInfo.dir === 'auto' ? 'auto' : 'ltr';
  const displayLanguage =
    data.detectedLanguage || (languageInfo.code !== 'auto' ? languageInfo.nativeName : '');

  const glossaryItems = useMemo<GlossaryItem[]>(() => {
    if (Array.isArray(data.glossary) && data.glossary.length > 0) {
      return data.glossary;
    }
    return extractFallbackGlossary(data);
  }, [data]);

  const [glossaryMode, setGlossaryMode] = useState<'list' | 'flashcards'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedTerms, setExpandedTerms] = useState<Record<string, boolean>>({});
  const [activeTermKey, setActiveTermKey] = useState<string | null>(null);
  const [masteredTerms, setMasteredTerms] = useState<Record<string, boolean>>({});
  const [cardIndex, setCardIndex] = useState(0);
  const [showCardDefinition, setShowCardDefinition] = useState(false);

  const glossarySectionRef = useRef<HTMLElement | null>(null);

  // Reset interactive glossary state when a new explanation loads
  useEffect(() => {
    const initialExpanded: Record<string, boolean> = {};
    if (glossaryItems[0]) {
      initialExpanded[glossaryItems[0].term.toLowerCase()] = true;
    }
    setExpandedTerms(initialExpanded);
    setActiveTermKey(glossaryItems[0]?.term.toLowerCase() ?? null);
    setMasteredTerms({});
    setSearchQuery('');
    setGlossaryMode('list');
    setCardIndex(0);
    setShowCardDefinition(false);
  }, [data.title, glossaryItems]);

  const filteredGlossary = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return glossaryItems;
    return glossaryItems.filter(
      (item) =>
        item.term.toLowerCase().includes(q) ||
        item.definition.toLowerCase().includes(q)
    );
  }, [glossaryItems, searchQuery]);

  const masteredCount = useMemo(
    () =>
      glossaryItems.filter((item) => Boolean(masteredTerms[item.term.toLowerCase()])).length,
    [glossaryItems, masteredTerms]
  );

  const allExpanded = useMemo(
    () =>
      filteredGlossary.length > 0 &&
      filteredGlossary.every((item) => Boolean(expandedTerms[item.term.toLowerCase()])),
    [filteredGlossary, expandedTerms]
  );

  const toggleTermExpanded = (term: string) => {
    const key = term.toLowerCase();
    setExpandedTerms((prev) => ({ ...prev, [key]: !prev[key] }));
    setActiveTermKey(key);
  };

  const toggleAllTerms = () => {
    const nextState = !allExpanded;
    const updated: Record<string, boolean> = { ...expandedTerms };
    for (const item of filteredGlossary) {
      updated[item.term.toLowerCase()] = nextState;
    }
    setExpandedTerms(updated);
  };

  const toggleMastered = (term: string) => {
    const key = term.toLowerCase();
    setMasteredTerms((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const jumpToGlossaryTerm = (term: string) => {
    const key = term.toLowerCase();
    setGlossaryMode('list');
    setSearchQuery('');
    setExpandedTerms((prev) => ({ ...prev, [key]: true }));
    setActiveTermKey(key);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    try {
      glossarySectionRef.current?.scrollIntoView?.({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'nearest',
      });
    } catch {
      // Ignore scrollIntoView errors in restricted webviews
    }
  };

  // Safe inline term matcher: builds React nodes without HTML string injection
  const termLookup = useMemo(() => {
    const map = new Map<string, GlossaryItem>();
    for (const item of glossaryItems) {
      if (item.term.trim().length >= 2) {
        map.set(item.term.trim().toLowerCase(), item);
      }
    }
    return map;
  }, [glossaryItems]);

  const termRegex = useMemo(() => {
    const candidates = glossaryItems
      .map((item) => item.term.trim())
      .filter((t) => t.length >= 2)
      .sort((a, b) => b.length - a.length);
    if (candidates.length === 0) return null;

    const patterns = candidates.map((term) => {
      const escaped = escapeRegExp(term);
      const startsAlphaNum = /^[A-Za-z0-9]/.test(term);
      const endsAlphaNum = /[A-Za-z0-9]$/.test(term);
      return `${startsAlphaNum ? '\\b' : ''}${escaped}${endsAlphaNum ? '\\b' : ''}`;
    });

    try {
      return new RegExp(`(${patterns.join('|')})`, 'gi');
    } catch {
      return null;
    }
  }, [glossaryItems]);

  const renderTextWithGlossaryLinks = (text: string): React.ReactNode => {
    if (!termRegex || !text) return text;
    const parts = text.split(termRegex);
    if (parts.length <= 1) return text;

    return parts.map((segment, idx) => {
      const matched = termLookup.get(segment.toLowerCase());
      if (!matched) {
        return <React.Fragment key={idx}>{segment}</React.Fragment>;
      }

      const isActive = activeTermKey === matched.term.toLowerCase();
      return (
        <button
          key={idx}
          type="button"
          onClick={() => jumpToGlossaryTerm(matched.term)}
          title={`View glossary definition for "${matched.term}"`}
          className={`inline rounded-xs border-b border-dotted px-0.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
            isActive
              ? 'border-violet-600 bg-violet-50 text-violet-900'
              : 'border-blue-600 text-blue-800 hover:bg-blue-50/80'
          }`}
        >
          {segment}
        </button>
      );
    });
  };

  const currentFlashcard = glossaryItems[cardIndex] ?? glossaryItems[0];
  const currentCardMastered = currentFlashcard
    ? Boolean(masteredTerms[currentFlashcard.term.toLowerCase()])
    : false;

  return (
    <article
      dir={articleDir}
      className="space-y-7 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 lg:p-8"
    >
      {/* Metadata & Title */}
      <header className="border-b border-slate-200 pb-6">
        <div
          dir="ltr"
          className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500"
        >
          <span className="font-semibold text-blue-700">Explain Mode</span>
          {displayLanguage && (
            <>
              <span aria-hidden="true">·</span>
              <span>{displayLanguage}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{learningModeInfo.label}</span>
        </div>

        <h1 className="mt-3 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
          {data.title}
        </h1>
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-slate-600 sm:text-lg">
          {data.summary}
        </p>
      </header>

      {/* Core Explanation */}
      <section aria-labelledby="explain-core-heading" className="space-y-3">
        <div className="flex items-center gap-2 text-slate-900">
          <Compass className="h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
          <h2 id="explain-core-heading" className="font-display text-xl font-semibold">
            Simple Explanation
          </h2>
        </div>
        <p className="max-w-3xl whitespace-pre-line text-base leading-relaxed text-slate-700">
          {renderTextWithGlossaryLinks(data.coreExplanation || '')}
        </p>
      </section>

      {/* Real-World Example */}
      {data.realWorldExample && (
        <section
          aria-labelledby="explain-example-heading"
          className="rounded-xl border border-blue-200/80 bg-blue-50/50 p-5 sm:p-6"
        >
          <div className="flex items-center gap-2.5">
            <Lightbulb className="h-5 w-5 shrink-0 text-blue-700" aria-hidden="true" />
            <h2
              id="explain-example-heading"
              className="font-display text-lg font-semibold text-slate-900"
            >
              Real-World Example: {data.realWorldExample.title || 'In Practice'}
            </h2>
          </div>
          {data.realWorldExample.scenario && (
            <p className="mt-3 whitespace-pre-line text-base leading-relaxed text-slate-800">
              {data.realWorldExample.scenario}
            </p>
          )}
          {data.realWorldExample.connection && (
            <p className="mt-3 whitespace-pre-line border-t border-blue-200/70 pt-3 text-sm leading-relaxed text-slate-700">
              <span className="font-semibold text-blue-900">How it connects: </span>
              {data.realWorldExample.connection}
            </p>
          )}
        </section>
      )}

      {/* Step-by-Step Concept Breakdown */}
      <section aria-labelledby="explain-steps-heading" className="space-y-4">
        <h2 id="explain-steps-heading" className="font-display text-xl font-semibold text-slate-900">
          Step-by-Step Breakdown
        </h2>
        <ol className="space-y-4">
          {(Array.isArray(data.steps) ? data.steps : []).map((step, index) => (
            <li
              key={`${step.stepNumber ?? index}-${index}`}
              className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-5 sm:flex-row sm:items-start sm:gap-5"
            >
              <span
                dir="ltr"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-600 font-mono text-xs font-semibold tabular-nums text-white"
              >
                {String(step.stepNumber || index + 1).padStart(2, '0')}
              </span>
              <div className="space-y-1.5">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  {step.heading || `Step ${index + 1}`}
                </h3>
                <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700 sm:text-base">
                  {renderTextWithGlossaryLinks(step.detail || '')}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* Interactive Glossary */}
      {glossaryItems.length > 0 && (
        <section
          ref={glossarySectionRef}
          aria-labelledby="explain-glossary-heading"
          className="space-y-4 border-t border-slate-200 pt-7"
        >
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <div className="flex items-center gap-2">
                <BookOpen className="h-5 w-5 shrink-0 text-violet-600" aria-hidden="true" />
                <h2
                  id="explain-glossary-heading"
                  className="font-display text-xl font-semibold text-slate-900"
                >
                  Glossary
                </h2>
              </div>
              <p
                dir="ltr"
                className="mt-1 flex flex-wrap items-center gap-x-2 text-xs font-medium text-slate-500"
              >
                <span className="tabular-nums">
                  {glossaryItems.length} {glossaryItems.length === 1 ? 'Key Term' : 'Key Terms'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums text-emerald-700">
                  {masteredCount}/{glossaryItems.length} Mastered
                </span>
                <span aria-hidden="true">·</span>
                <span>Click highlighted terms above or expand cards below</span>
              </p>
            </div>

            <div
              dir="ltr"
              role="group"
              aria-label="Glossary study mode"
              className="inline-flex self-start rounded-lg bg-slate-100 p-0.5 text-xs font-semibold sm:self-auto"
            >
              <button
                type="button"
                onClick={() => setGlossaryMode('list')}
                className={`rounded-md px-3 py-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  glossaryMode === 'list'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Definitions
              </button>
              <button
                type="button"
                onClick={() => {
                  setGlossaryMode('flashcards');
                  setShowCardDefinition(false);
                }}
                className={`rounded-md px-3 py-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  glossaryMode === 'flashcards'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Flashcard Drill
              </button>
            </div>
          </div>

          {glossaryMode === 'list' ? (
            <div className="space-y-3">
              <div
                dir="ltr"
                className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                {glossaryItems.length >= 4 ? (
                  <div className="relative flex-1 sm:max-w-xs">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter glossary terms..."
                      aria-label="Filter glossary terms"
                      className="min-h-[38px] w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>
                ) : (
                  <div />
                )}

                <button
                  type="button"
                  onClick={toggleAllTerms}
                  className="self-start text-xs font-semibold text-blue-700 hover:underline sm:self-auto whitespace-nowrap"
                >
                  {allExpanded ? 'Collapse All' : 'Expand All'}
                </button>
              </div>

              {filteredGlossary.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-sm text-slate-500">
                  No glossary terms match "{searchQuery}".
                </p>
              ) : (
                <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-slate-50/35">
                  {filteredGlossary.map((item) => {
                    const key = item.term.toLowerCase();
                    const isExpanded = Boolean(expandedTerms[key]);
                    const isMastered = Boolean(masteredTerms[key]);
                    const isFocused = activeTermKey === key;

                    return (
                      <div
                        key={item.term}
                        className={`transition-colors ${isFocused ? 'bg-blue-50/35' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                          <button
                            type="button"
                            onClick={() => toggleTermExpanded(item.term)}
                            aria-expanded={isExpanded}
                            className="flex min-h-[36px] flex-1 items-center justify-between gap-3 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-md"
                          >
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                              <span className="font-display text-base font-semibold text-slate-900">
                                {item.term}
                              </span>
                              {isMastered && (
                                <span
                                  dir="ltr"
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700"
                                >
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Mastered</span>
                                </span>
                              )}
                            </div>

                            {isExpanded ? (
                              <ChevronUp
                                className="h-4 w-4 shrink-0 text-slate-500"
                                aria-hidden="true"
                              />
                            ) : (
                              <ChevronDown
                                className="h-4 w-4 shrink-0 text-slate-500"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        </div>

                        {isExpanded && (
                          <div className="space-y-3 border-t border-slate-200/80 bg-white px-4 py-4 sm:px-5">
                            <p className="text-sm leading-relaxed text-slate-700 sm:text-base">
                              {item.definition}
                            </p>

                            {item.contextExample && (
                              <p className="rounded-lg bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700 sm:text-sm">
                                <span className="font-semibold text-slate-900">In context: </span>
                                {item.contextExample}
                              </p>
                            )}

                            <div dir="ltr" className="flex items-center justify-end">
                              <button
                                type="button"
                                onClick={() => toggleMastered(item.term)}
                                aria-pressed={isMastered}
                                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                                  isMastered
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    : 'border-slate-300 bg-white text-slate-700 hover:border-blue-400 hover:text-blue-700'
                                }`}
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{isMastered ? 'Mastered' : 'Mark as Mastered'}</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            currentFlashcard && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-5 sm:p-6">
                <div
                  dir="ltr"
                  className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-500"
                >
                  <span className="font-mono tabular-nums">
                    Term {cardIndex + 1} of {glossaryItems.length}
                  </span>
                  {currentCardMastered ? (
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Mastered</span>
                    </span>
                  ) : (
                    <span>In Review</span>
                  )}
                </div>

                <div className="mt-4 min-h-[140px] rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
                  <p className="text-xs font-medium text-slate-500">Vocabulary Term</p>
                  <h3 className="mt-1 font-display text-xl font-bold text-slate-900 sm:text-2xl">
                    {currentFlashcard.term}
                  </h3>

                  {showCardDefinition ? (
                    <div className="mt-4 space-y-2.5 border-t border-slate-100 pt-4">
                      <p className="text-sm leading-relaxed text-slate-800 sm:text-base">
                        {currentFlashcard.definition}
                      </p>
                      {currentFlashcard.contextExample && (
                        <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
                          <span className="font-semibold text-slate-900">In context: </span>
                          {currentFlashcard.contextExample}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-4 text-sm text-slate-500">
                      Try recalling the definition in your own words before revealing it.
                    </p>
                  )}
                </div>

                <div
                  dir="ltr"
                  className="mt-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCardIndex(
                          (prev) => (prev - 1 + glossaryItems.length) % glossaryItems.length
                        );
                        setShowCardDefinition(false);
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-400 whitespace-nowrap"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Previous</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCardIndex((prev) => (prev + 1) % glossaryItems.length);
                        setShowCardDefinition(false);
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-400 whitespace-nowrap"
                    >
                      <span>Next</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCardDefinition((prev) => !prev)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-3.5 py-1.5 text-xs font-semibold text-violet-800 hover:bg-violet-100 whitespace-nowrap"
                    >
                      {showCardDefinition ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Hide Definition</span>
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Reveal Definition</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (!currentCardMastered) {
                          toggleMastered(currentFlashcard.term);
                        }
                        if (glossaryItems.length > 1) {
                          setCardIndex((prev) => (prev + 1) % glossaryItems.length);
                          setShowCardDefinition(false);
                        }
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{currentCardMastered ? 'Next Term' : 'Got It'}</span>
                    </button>

                    {masteredCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setMasteredTerms({})}
                        title="Reset mastered progress"
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reset</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          )}
        </section>
      )}

      {/* Key Takeaways */}
      <section
        aria-labelledby="explain-takeaways-heading"
        className="border-t border-slate-200 pt-6"
      >
        <h2
          id="explain-takeaways-heading"
          className="font-display text-lg font-semibold text-slate-900"
        >
          Key Takeaways
        </h2>
        <ul className="mt-3 space-y-2.5">
          {(Array.isArray(data.keyTakeaways) ? data.keyTakeaways : []).map((item, idx) => (
            <li
              key={idx}
              className="flex items-start gap-2.5 text-sm leading-relaxed text-slate-700 sm:text-base"
            >
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-violet-600"
                aria-hidden="true"
              />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Next Study Actions */}
      <div
        dir="ltr"
        className="no-print flex flex-col gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="text-sm text-slate-600">
          Ready to revise or check how much you understood?
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onSwitchToNotes}
            className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:border-blue-400 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            View Smart Notes
          </button>
          <button
            type="button"
            onClick={onSwitchToQuiz}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 whitespace-nowrap"
          >
            <span>Take 5-Question Quiz</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  );
};
