import React, { useState } from 'react';
import { BookMarked, Check, Copy, Printer, ArrowRight } from 'lucide-react';
import type { LanguageOption, LearningModeOption, SmartNotesResponse } from '../types/study';

interface SmartNotesViewProps {
  data: SmartNotesResponse;
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  onSwitchToQuiz: () => void;
}

export const SmartNotesView: React.FC<SmartNotesViewProps> = ({
  data,
  languageInfo,
  learningModeInfo,
  onSwitchToQuiz,
}) => {
  const articleDir =
    languageInfo.dir === 'rtl' ? 'rtl' : languageInfo.dir === 'auto' ? 'auto' : 'ltr';
  const displayLanguage =
    data.detectedLanguage || (languageInfo.code !== 'auto' ? languageInfo.nativeName : '');
  const [copied, setCopied] = useState(false);
  const [checkedItems, setCheckedItems] = useState<Record<number, boolean>>({});

  const toggleChecklistItem = (index: number) => {
    setCheckedItems((prev) => ({ ...prev, [index]: !prev[index] }));
  };

  const handleCopyNotes = async () => {
    const lines: string[] = [
      `# ${data.topicTitle}`,
      '',
      data.overview,
      '',
      ...data.sections.flatMap((section, idx) => [
        `## ${idx + 1}. ${section.heading}`,
        section.summary,
        ...section.bullets.map((b) => `- ${b}`),
        `Example: ${section.example}`,
        '',
      ]),
      '## Key Definitions',
      ...data.keyDefinitions.map((d) => `- ${d.term}: ${d.definition}`),
      '',
      '## Quick Review Checklist',
      ...data.quickReviewChecklist.map((c) => `[ ] ${c}`),
    ];

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts; fail silently
    }
  };

  return (
    <article
      dir={articleDir}
      className="space-y-8 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 lg:p-10"
    >
      {/* Header & Utility Actions */}
      <header className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-start">
        <div className="space-y-2">
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500"
          >
            <span className="font-semibold text-violet-700">Smart Notes</span>
            {displayLanguage && (
              <>
                <span aria-hidden="true">·</span>
                <span>{displayLanguage}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{learningModeInfo.label}</span>
          </div>

          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
            {data.topicTitle}
          </h1>
          <p className="max-w-3xl text-base leading-relaxed text-slate-600">{data.overview}</p>
        </div>

        <div dir="ltr" className="no-print flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            onClick={handleCopyNotes}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            {copied ? (
              <>
                <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Copy Notes</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Print</span>
          </button>
        </div>
      </header>

      {/* Structured Sections */}
      <section aria-label="Revision sections" className="space-y-8">
        {data.sections.map((section, idx) => (
          <div
            key={idx}
            className="space-y-4 border-b border-slate-100 pb-8 last:border-b-0 last:pb-0"
          >
            <div className="flex items-baseline gap-3">
              <span
                dir="ltr"
                className="font-mono text-sm font-semibold tabular-nums text-blue-700"
              >
                {String(idx + 1).padStart(2, '0')}.
              </span>
              <h2 className="font-display text-xl font-semibold text-slate-900">
                {section.heading}
              </h2>
            </div>

            <p className="max-w-3xl whitespace-pre-line text-sm leading-relaxed text-slate-600 sm:text-base">
              {section.summary}
            </p>

            <ul className="space-y-2 text-sm leading-relaxed text-slate-800 sm:text-base">
              {section.bullets.map((bullet, bIdx) => (
                <li key={bIdx} className="flex items-start gap-2.5">
                  <span
                    aria-hidden="true"
                    className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600"
                  />
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>

            <div className="whitespace-pre-line rounded-xl border border-violet-200/80 bg-violet-50/50 p-4 text-sm leading-relaxed text-slate-800">
              <span className="font-semibold text-violet-900">Example: </span>
              <span>{section.example}</span>
            </div>
          </div>
        ))}
      </section>

      {/* Key Definitions */}
      <section aria-labelledby="notes-definitions-heading" className="space-y-4 border-t border-slate-200 pt-8">
        <div className="flex items-center gap-2">
          <BookMarked className="h-5 w-5 text-blue-600 shrink-0" aria-hidden="true" />
          <h2 id="notes-definitions-heading" className="font-display text-xl font-semibold text-slate-900">
            Key Definitions
          </h2>
        </div>

        <dl className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {data.keyDefinitions.map((def, idx) => (
            <div
              key={idx}
              className="rounded-xl border border-slate-200 bg-slate-50/60 p-4"
            >
              <dt className="font-display text-sm font-bold text-slate-900 sm:text-base">
                {def.term}
              </dt>
              <dd className="mt-1.5 text-sm leading-relaxed text-slate-700">
                {def.definition}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Interactive Revision Checklist */}
      <section
        aria-labelledby="notes-checklist-heading"
        className="space-y-3 border-t border-slate-200 pt-8"
      >
        <h2 id="notes-checklist-heading" className="font-display text-lg font-semibold text-slate-900">
          Quick Revision Checklist
        </h2>
        <p className="text-sm text-slate-600">
          Tick off each point once you can recall and explain it in your own words.
        </p>
        <ul className="space-y-2.5 pt-1">
          {data.quickReviewChecklist.map((item, idx) => {
            const checked = Boolean(checkedItems[idx]);
            return (
              <li key={idx}>
                <button
                  type="button"
                  onClick={() => toggleChecklistItem(idx)}
                  aria-pressed={checked}
                  className={`flex min-h-[44px] w-full items-start gap-3 rounded-xl border p-3.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    checked
                      ? 'border-emerald-200 bg-emerald-50/60 text-slate-700'
                      : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                      checked
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-slate-300 bg-white'
                    }`}
                  >
                    {checked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  </span>
                  <span className={`text-sm leading-relaxed sm:text-base ${checked ? 'line-through text-slate-500' : ''}`}>
                    {item}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Next Action */}
      <div
        dir="ltr"
        className="no-print flex flex-col gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="text-sm text-slate-600">
          Finished revising your notes? Test your recall now.
        </p>
        <button
          type="button"
          onClick={onSwitchToQuiz}
          className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 whitespace-nowrap"
        >
          <span>Test Yourself with Quiz</span>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </article>
  );
};
