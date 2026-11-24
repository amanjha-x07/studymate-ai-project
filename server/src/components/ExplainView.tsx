import React from 'react';
import { ArrowRight, CheckCircle2, Compass, Lightbulb } from 'lucide-react';
import type { ExplainResponse, LanguageOption, LearningModeOption } from '../types/study';

interface ExplainViewProps {
  data: ExplainResponse;
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  onSwitchToNotes: () => void;
  onSwitchToQuiz: () => void;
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

  return (
    <article
      dir={articleDir}
      className="space-y-8 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 lg:p-10"
    >
      {/* Metadata & Title */}
      <header className="border-b border-slate-200 pb-6">
        <div
          dir="ltr"
          className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500"
        >
          <span className="text-blue-700 font-semibold">Explain Mode</span>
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
          <Compass className="h-5 w-5 text-blue-600 shrink-0" aria-hidden="true" />
          <h2 id="explain-core-heading" className="font-display text-xl font-semibold">
            Simple Explanation
          </h2>
        </div>
        <p className="max-w-3xl whitespace-pre-line text-base leading-relaxed text-slate-700">
          {data.coreExplanation}
        </p>
      </section>

      {/* Real-World Example */}
      <section
        aria-labelledby="explain-example-heading"
        className="rounded-xl border border-blue-200/80 bg-blue-50/50 p-5 sm:p-6"
      >
        <div className="flex items-center gap-2.5">
          <Lightbulb className="h-5 w-5 text-blue-700 shrink-0" aria-hidden="true" />
          <h2
            id="explain-example-heading"
            className="font-display text-lg font-semibold text-slate-900"
          >
            Real-World Example: {data.realWorldExample.title}
          </h2>
        </div>
        <p className="mt-3 whitespace-pre-line text-base leading-relaxed text-slate-800">
          {data.realWorldExample.scenario}
        </p>
        <p className="mt-3 whitespace-pre-line border-t border-blue-200/70 pt-3 text-sm leading-relaxed text-slate-700">
          <span className="font-semibold text-blue-900">How it connects: </span>
          {data.realWorldExample.connection}
        </p>
      </section>

      {/* Step-by-Step Concept Breakdown */}
      <section aria-labelledby="explain-steps-heading" className="space-y-4">
        <h2 id="explain-steps-heading" className="font-display text-xl font-semibold text-slate-900">
          Step-by-Step Breakdown
        </h2>
        <ol className="space-y-4">
          {data.steps.map((step, index) => (
            <li
              key={`${step.stepNumber}-${index}`}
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
                  {step.heading}
                </h3>
                <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700 sm:text-base">
                  {step.detail}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>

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
          {data.keyTakeaways.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2.5 text-sm leading-relaxed text-slate-700 sm:text-base">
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
