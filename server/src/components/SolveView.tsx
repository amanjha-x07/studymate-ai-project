import React from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  FileText,
  HelpCircle,
  Info,
  Lightbulb,
  MessageSquare,
  ShieldCheck,
} from 'lucide-react';
import type { LanguageOption, LearningModeOption, SolveResponse } from '../types/study';

interface SolveViewProps {
  data: SolveResponse;
  uploadedImagePreview?: string;
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  onAskFollowUpInChat: () => void;
  onSwitchToNotes: () => void;
}

export const SolveView: React.FC<SolveViewProps> = ({
  data,
  uploadedImagePreview,
  languageInfo,
  learningModeInfo,
  onAskFollowUpInChat,
  onSwitchToNotes,
}) => {
  const articleDir =
    languageInfo.dir === 'rtl' ? 'rtl' : languageInfo.dir === 'auto' ? 'auto' : 'ltr';
  const displayLanguage =
    data.detectedLanguage || (languageInfo.code !== 'auto' ? languageInfo.nativeName : '');

  if (data.isAmbiguous) {
    return (
      <article
        dir={articleDir}
        className="space-y-6 rounded-2xl border border-amber-200 bg-white p-6 sm:p-8 lg:p-10"
      >
        <div
          dir="ltr"
          className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500"
        >
          <span className="font-semibold text-amber-700">Clarification Needed</span>
          <span aria-hidden="true">·</span>
          <span>{data.subjectArea || 'General'}</span>
          {displayLanguage && (
            <>
              <span aria-hidden="true">·</span>
              <span>{displayLanguage}</span>
            </>
          )}
        </div>

        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex-1 space-y-3">
            <div className="flex items-center gap-2.5 text-amber-900">
              <HelpCircle className="h-6 w-6 shrink-0 text-amber-600" aria-hidden="true" />
              <h1 className="font-display text-xl font-bold text-slate-900 sm:text-2xl">
                More information is needed to solve this accurately
              </h1>
            </div>
            {data.detectedQuestion && (
              <p className="whitespace-pre-line text-sm text-slate-600 sm:text-base">
                <span className="font-semibold text-slate-800">What was read: </span>
                {data.detectedQuestion}
              </p>
            )}
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 text-sm leading-relaxed text-amber-950 sm:text-base">
              {data.clarificationQuestion ||
                'Some values or conditions appear to be missing. Please update your question above or clarify in Chat.'}
            </div>
          </div>

          {uploadedImagePreview && (
            <div className="shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-2 lg:max-w-[240px]">
              <img
                src={uploadedImagePreview}
                alt="Uploaded question image"
                className="max-h-40 w-auto rounded-lg object-contain"
              />
            </div>
          )}
        </div>

        <div dir="ltr" className="no-print flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            onClick={onAskFollowUpInChat}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600"
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span>Clarify in Chat</span>
          </button>
        </div>
      </article>
    );
  }

  const verificationStatus = data.verificationStatus ?? 'unverified';

  return (
    <article
      dir={articleDir}
      className="space-y-8 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 lg:p-10"
    >
      {/* Header & Detected Question */}
      <header className="space-y-4 border-b border-slate-200 pb-6">
        <div
          dir="ltr"
          className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500"
        >
          <span className="font-semibold text-blue-700">Solve Question</span>
          <span aria-hidden="true">·</span>
          <span>{data.subjectArea}</span>
          {displayLanguage && (
            <>
              <span aria-hidden="true">·</span>
              <span>{displayLanguage}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{learningModeInfo.label}</span>
        </div>

        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex-1 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Question Solved
            </p>
            <h1 className="whitespace-pre-line font-display text-xl font-bold tracking-tight text-slate-900 sm:text-2xl text-balance">
              {data.detectedQuestion}
            </h1>
            {data.givenInfo && (
              <p className="whitespace-pre-line pt-1 text-sm leading-relaxed text-slate-600">
                <span className="font-semibold text-slate-800">What is given & asked: </span>
                {data.givenInfo}
              </p>
            )}
          </div>

          {uploadedImagePreview && (
            <div className="shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-2 lg:max-w-[240px]">
              <img
                src={uploadedImagePreview}
                alt="Uploaded question image"
                className="max-h-40 w-auto rounded-lg object-contain"
              />
            </div>
          )}
        </div>
      </header>

      {/* Final Answer Highlight + Honest Verification Indicator */}
      <section
        aria-labelledby="solve-final-answer-heading"
        className={`rounded-xl border p-5 sm:p-6 ${
          verificationStatus === 'failed'
            ? 'border-amber-300 bg-amber-50/70'
            : 'border-blue-200 bg-gradient-to-r from-blue-50/80 to-violet-50/70'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            {verificationStatus === 'failed' ? (
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-blue-700" aria-hidden="true" />
            )}
            <h2
              id="solve-final-answer-heading"
              className={`font-display text-base font-semibold ${
                verificationStatus === 'failed' ? 'text-amber-950' : 'text-blue-950'
              }`}
            >
              Final Answer
            </h2>
          </div>

          <span
            dir="ltr"
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
              verificationStatus === 'verified'
                ? 'text-emerald-700'
                : verificationStatus === 'failed'
                  ? 'text-amber-800'
                  : 'text-slate-600'
            }`}
          >
            {verificationStatus === 'verified' && (
              <>
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Independently Verified</span>
              </>
            )}
            {verificationStatus === 'failed' && (
              <>
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Verification Mismatch — Please Review</span>
              </>
            )}
            {verificationStatus === 'unverified' && (
              <>
                <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Not Independently Verified</span>
              </>
            )}
          </span>
        </div>

        <p className="mt-2.5 whitespace-pre-line font-display text-lg font-bold text-slate-950 sm:text-xl">
          {data.finalAnswer}
        </p>

        {verificationStatus === 'failed' && data.verificationDetails && (
          <p className="mt-3 border-t border-amber-200 pt-2.5 text-xs leading-relaxed text-amber-900 sm:text-sm">
            {data.verificationDetails}
          </p>
        )}
      </section>

      {/* Method Used */}
      <section aria-labelledby="solve-method-heading" className="space-y-2.5">
        <div className="flex items-center gap-2 text-slate-900">
          <Lightbulb className="h-5 w-5 shrink-0 text-violet-600" aria-hidden="true" />
          <h2 id="solve-method-heading" className="font-display text-lg font-semibold">
            Method Used
          </h2>
        </div>
        <p className="max-w-3xl whitespace-pre-line text-base leading-relaxed text-slate-700">
          {data.methodSummary}
        </p>
      </section>

      {/* Step-by-Step Solution */}
      <section aria-labelledby="solve-steps-heading" className="space-y-4">
        <div className="flex items-center gap-2 text-slate-900">
          <Calculator className="h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
          <h2 id="solve-steps-heading" className="font-display text-xl font-semibold">
            Step-by-Step Solution
          </h2>
        </div>

        <ol className="space-y-4">
          {data.steps.map((step, index) => {
            const prevStage = index > 0 ? data.steps[index - 1]?.stage : undefined;
            const showStageHeading = Boolean(step.stage && step.stage !== prevStage);
            return (
              <React.Fragment key={`${step.stepNumber}-${index}`}>
                {showStageHeading && (
                  <li className="list-none pt-2 first:pt-0">
                    <h3 className="font-display text-sm font-semibold text-violet-800">
                      {step.stage}
                    </h3>
                  </li>
                )}
                <li className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-5 sm:flex-row sm:items-start sm:gap-5">
                  <span
                    dir="ltr"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 font-mono text-xs font-semibold tabular-nums text-white"
                  >
                    {String(step.stepNumber || index + 1).padStart(2, '0')}
                  </span>
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      {step.title}
                    </h3>
                    {step.work && (
                      <pre
                        dir="ltr"
                        className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900"
                      >
                        {step.work}
                      </pre>
                    )}
                    <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700 sm:text-base">
                      {step.explanation}
                    </p>
                  </div>
                </li>
              </React.Fragment>
            );
          })}
        </ol>
      </section>

      {/* Independent Check Details, Manual Check Tip & Main Concept Learned */}
      {(data.verificationDetails || data.verificationTip || data.keyConceptLearned) && (
        <section
          aria-labelledby="solve-verify-heading"
          className={`space-y-3 rounded-xl border p-4 sm:p-5 ${
            verificationStatus === 'verified'
              ? 'border-emerald-200/80 bg-emerald-50/50'
              : verificationStatus === 'failed'
                ? 'border-amber-200 bg-amber-50/50'
                : 'border-slate-200 bg-slate-50/60'
          }`}
        >
          {data.verificationDetails && (
            <div>
              <div className="flex items-center gap-2 text-slate-900">
                {verificationStatus === 'verified' ? (
                  <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
                ) : verificationStatus === 'failed' ? (
                  <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
                ) : (
                  <Info className="h-5 w-5 shrink-0 text-slate-600" aria-hidden="true" />
                )}
                <h2 id="solve-verify-heading" className="font-display text-base font-semibold">
                  {verificationStatus === 'verified'
                    ? 'Independent Computational Verification'
                    : verificationStatus === 'failed'
                      ? 'Verification Discrepancy Detected'
                      : 'Verification Status'}
                </h2>
              </div>
              <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-slate-800 sm:text-base">
                {data.verificationDetails}
              </p>
            </div>
          )}

          {data.verificationTip && (
            <div className={data.verificationDetails ? 'border-t border-slate-200/80 pt-3' : ''}>
              <h3 className="font-display text-sm font-semibold text-slate-900">
                How to Check Your Answer
              </h3>
              <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-700 sm:text-base">
                {data.verificationTip}
              </p>
            </div>
          )}

          {data.keyConceptLearned && (
            <div className="border-t border-slate-200/80 pt-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Main Concept Learned
              </h3>
              <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-700 sm:text-base">
                {data.keyConceptLearned}
              </p>
            </div>
          )}
        </section>
      )}

      {/* Next Study Actions */}
      <div
        dir="ltr"
        className="no-print flex flex-col gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="text-sm text-slate-600">
          Want to ask a follow-up question about any step or revise the underlying topic?
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onSwitchToNotes}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:border-blue-400 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            <FileText className="h-4 w-4" aria-hidden="true" />
            <span>Smart Notes</span>
          </button>
          <button
            type="button"
            onClick={onAskFollowUpInChat}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 whitespace-nowrap"
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span>Ask Follow-Up in Chat</span>
          </button>
        </div>
      </div>
    </article>
  );
};
