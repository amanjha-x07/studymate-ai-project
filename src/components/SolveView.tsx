import React, { useState } from 'react';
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
  ZoomIn,
} from 'lucide-react';
import type { LanguageOption, LearningModeOption, SolveResponse } from '../types/study';
import { CodeBlock } from './CodeBlock';
import { ImageLightbox } from './ImageLightbox';
import { renderInlineFormatting } from './MarkdownText';
import { MathText, MathWorkBlock } from './MathExpression';
import { segmentSolveContent } from '../utils/codeFormatting';

interface SolveViewProps {
  data: SolveResponse;
  uploadedImagePreview?: string;
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  onAskFollowUpInChat: () => void;
  onSwitchToNotes: () => void;
  onPreviewImage?: (src: string, alt: string) => void;
}

function splitReadableParagraphs(text: string): string[] {
  const normalized = text.trim();
  if (!normalized) return [];

  const explicitParagraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (explicitParagraphs.length > 1) {
    return explicitParagraphs;
  }

  // Break very dense single paragraphs gently into readable 2-sentence chunks
  const sentences = normalized.split(/(?<=[.!?])\s+(?=[A-Z0-9\u00C0-\u024F$`])/);
  if (sentences.length <= 2) {
    return [normalized];
  }

  const chunks: string[] = [];
  for (let i = 0; i < sentences.length; i += 2) {
    chunks.push(sentences.slice(i, i + 2).join(' '));
  }
  return chunks;
}

interface SolveRichFieldProps {
  text: string;
  subjectArea?: string;
  detectUnfenced?: boolean;
  paragraphClassName?: string;
  keyPrefix: string;
  splitDenseProse?: boolean;
}

const SolveRichField: React.FC<SolveRichFieldProps> = ({
  text,
  subjectArea,
  detectUnfenced = false,
  paragraphClassName = 'whitespace-pre-line text-sm leading-relaxed text-slate-700',
  keyPrefix,
  splitDenseProse = false,
}) => {
  const segments = segmentSolveContent(text, {
    detectUnfenced,
    subjectHint: subjectArea,
  });

  if (segments.length === 0) return null;

  return (
    <div className="space-y-3">
      {segments.map((seg, segIdx) => {
        if (seg.type === 'code') {
          return (
            <CodeBlock
              key={`${keyPrefix}-code-${segIdx}`}
              code={seg.content}
              language={seg.language}
              displayLanguage={seg.displayLanguage}
            />
          );
        }

        const paragraphs = splitDenseProse
          ? splitReadableParagraphs(seg.content)
          : seg.content
              .trim()
              .split(/\n{2,}/)
              .map((p) => p.trim())
              .filter(Boolean);

        return paragraphs.map((paragraph, pIdx) => (
          <p key={`${keyPrefix}-p-${segIdx}-${pIdx}`} className={paragraphClassName}>
            {renderInlineFormatting(paragraph, `${keyPrefix}-${segIdx}-${pIdx}`)}
          </p>
        ));
      })}
    </div>
  );
};

interface ClickableQuestionImageProps {
  src: string;
  alt?: string;
  onOpen: () => void;
}

const ClickableQuestionImage: React.FC<ClickableQuestionImageProps> = ({
  src,
  alt = 'Uploaded question image',
  onOpen,
}) => (
  <button
    type="button"
    onClick={(e) => {
      e.stopPropagation();
      onOpen();
    }}
    aria-label="Open uploaded question image in full-size preview"
    className="group relative inline-flex shrink-0 cursor-zoom-in flex-col items-start overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-1.5 text-left transition-colors hover:border-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 lg:max-w-[230px]"
  >
    <img
      src={src}
      alt={alt}
      className="max-h-40 w-auto rounded-lg object-contain"
    />
    <span className="mt-1.5 inline-flex items-center gap-1 px-1 text-[11px] font-medium text-slate-600 group-hover:text-blue-700">
      <ZoomIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Tap to view full size</span>
    </span>
  </button>
);

export const SolveView: React.FC<SolveViewProps> = ({
  data,
  uploadedImagePreview,
  languageInfo,
  learningModeInfo,
  onAskFollowUpInChat,
  onSwitchToNotes,
  onPreviewImage,
}) => {
  const [localPreviewOpen, setLocalPreviewOpen] = useState(false);

  const openImagePreview = () => {
    if (!uploadedImagePreview) return;
    if (onPreviewImage) {
      onPreviewImage(uploadedImagePreview, data.detectedQuestion || 'Uploaded question image');
    } else {
      setLocalPreviewOpen(true);
    }
  };

  const articleDir =
    languageInfo.dir === 'rtl' ? 'rtl' : languageInfo.dir === 'auto' ? 'auto' : 'ltr';
  const displayLanguage =
    data.detectedLanguage || (languageInfo.code !== 'auto' ? languageInfo.nativeName : '');

  if (data.isReadable === false) {
    return (
      <>
        <article
          dir={articleDir}
          className="space-y-4 rounded-2xl border border-amber-200 bg-white p-4 sm:p-6"
        >
          <div className="flex items-center gap-2.5 text-amber-900">
            <HelpCircle className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            <h2 className="font-display text-lg font-bold text-slate-900">
              Could not read the question clearly
            </h2>
          </div>
          <p className="text-sm leading-relaxed text-slate-700">
            {data.errorReason ||
              'Please upload a clearer, well-lit image or type the question below.'}
          </p>
          {uploadedImagePreview && (
            <ClickableQuestionImage src={uploadedImagePreview} onOpen={openImagePreview} />
          )}
        </article>

        {!onPreviewImage && uploadedImagePreview && (
          <ImageLightbox
            isOpen={localPreviewOpen}
            src={uploadedImagePreview}
            alt="Uploaded question image"
            onClose={() => setLocalPreviewOpen(false)}
          />
        )}
      </>
    );
  }

  if (data.isAmbiguous) {
    return (
      <>
        <article
          dir={articleDir}
          className="space-y-6 rounded-2xl border border-amber-200 bg-white p-4 sm:p-6 lg:p-8"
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
            <div className="min-w-0 flex-1 space-y-3">
              <div className="flex items-center gap-2.5 text-amber-900">
                <HelpCircle className="h-6 w-6 shrink-0 text-amber-600" aria-hidden="true" />
                <h1 className="font-display text-xl font-bold text-slate-900 sm:text-2xl">
                  More information is needed to solve this accurately
                </h1>
              </div>
              {data.detectedQuestion && (
                <p className="whitespace-pre-line text-sm text-slate-600 sm:text-base">
                  <span className="font-semibold text-slate-800">What was read: </span>
                  <MathText text={data.detectedQuestion} />
                </p>
              )}
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 text-sm leading-relaxed text-amber-950 sm:text-base">
                <MathText
                  text={
                    data.clarificationQuestion ||
                    'Some values or conditions appear to be missing. Please update your question above or clarify in Chat.'
                  }
                />
              </div>
            </div>

            {uploadedImagePreview && (
              <ClickableQuestionImage src={uploadedImagePreview} onOpen={openImagePreview} />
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

        {!onPreviewImage && uploadedImagePreview && (
          <ImageLightbox
            isOpen={localPreviewOpen}
            src={uploadedImagePreview}
            alt="Uploaded question image"
            onClose={() => setLocalPreviewOpen(false)}
          />
        )}
      </>
    );
  }

  const verificationStatus = data.verificationStatus ?? 'unverified';

  return (
    <>
      <article
        dir={articleDir}
        className="space-y-8 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 lg:p-8"
      >
        {/* 1. Question */}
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
            <div className="min-w-0 flex-1 space-y-2.5">
              <h2 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-500">
                Question
              </h2>
              <div className="space-y-3">
                {segmentSolveContent(data.detectedQuestion || '', {
                  detectUnfenced: true,
                  subjectHint: data.subjectArea,
                }).map((seg, idx) =>
                  seg.type === 'code' ? (
                    <CodeBlock
                      key={`q-code-${idx}`}
                      code={seg.content}
                      language={seg.language}
                      displayLanguage={seg.displayLanguage}
                    />
                  ) : (
                    <h1
                      key={`q-text-${idx}`}
                      className="whitespace-pre-line font-display text-lg font-bold leading-snug tracking-tight text-slate-900 sm:text-2xl text-balance"
                    >
                      {renderInlineFormatting(seg.content.trim(), `q-${idx}`)}
                    </h1>
                  )
                )}
              </div>
              {data.givenInfo && (
                <div className="pt-1 text-sm leading-relaxed text-slate-600 sm:text-[15px]">
                  <span className="font-semibold text-slate-800">Given &amp; Asked: </span>
                  {segmentSolveContent(data.givenInfo, {
                    detectUnfenced: false,
                    subjectHint: data.subjectArea,
                  }).map((seg, idx) =>
                    seg.type === 'code' ? (
                      <CodeBlock
                        key={`given-code-${idx}`}
                        code={seg.content}
                        language={seg.language}
                        displayLanguage={seg.displayLanguage}
                      />
                    ) : (
                      <span key={`given-text-${idx}`} className="whitespace-pre-line">
                        {renderInlineFormatting(seg.content.trim(), `given-${idx}`)}
                      </span>
                    )
                  )}
                </div>
              )}
            </div>

            {uploadedImagePreview && (
              <ClickableQuestionImage
                src={uploadedImagePreview}
                alt={data.detectedQuestion || 'Uploaded question image'}
                onOpen={openImagePreview}
              />
            )}
          </div>
        </header>

        {/* 2. Method / Approach */}
        {data.methodSummary && (
          <section aria-labelledby="solve-method-heading" className="space-y-2.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Lightbulb className="h-5 w-5 shrink-0 text-violet-600" aria-hidden="true" />
              <h2 id="solve-method-heading" className="font-display text-lg font-semibold">
                Method / Approach
              </h2>
            </div>
            <SolveRichField
              text={data.methodSummary}
              subjectArea={data.subjectArea}
              keyPrefix="method"
              paragraphClassName="max-w-3xl whitespace-pre-line text-[15px] leading-relaxed text-slate-700 sm:text-base"
            />
          </section>
        )}

        {/* 3. Step-by-Step Solution */}
        <section aria-labelledby="solve-steps-heading" className="space-y-4">
          <div className="flex items-center gap-2 text-slate-900">
            <Calculator className="h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
            <h2 id="solve-steps-heading" className="font-display text-lg font-semibold sm:text-xl">
              Step-by-Step Solution
            </h2>
          </div>

          <ol className="space-y-4 sm:space-y-5">
            {(Array.isArray(data.steps) ? data.steps : []).map((step, index, stepsArr) => {
              const prevStage = index > 0 ? stepsArr[index - 1]?.stage : undefined;
              const showStageHeading = Boolean(step.stage && step.stage !== prevStage);
              const stepNum = step.stepNumber || index + 1;

              return (
                <React.Fragment key={`${stepNum}-${index}`}>
                  {showStageHeading && (
                    <li className="list-none pt-2 first:pt-0">
                      <h3 className="font-display text-sm font-semibold text-violet-800">
                        {step.stage}
                      </h3>
                    </li>
                  )}
                  <li className="rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5">
                    <div className="flex items-start gap-3">
                      <span
                        dir="ltr"
                        className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 font-mono text-xs font-semibold tabular-nums text-white"
                      >
                        {stepNum}
                      </span>
                      <div className="min-w-0 flex-1 space-y-3">
                        <h3 className="font-display text-base font-semibold leading-snug text-slate-900 sm:text-[17px]">
                          {renderInlineFormatting(step.title || '', `step-title-${index}`)}
                        </h3>

                        {step.work && (
                          <MathWorkBlock work={step.work} subjectArea={data.subjectArea} />
                        )}

                        {step.explanation && step.explanation.trim().length > 0 && (
                          <SolveRichField
                            text={step.explanation}
                            subjectArea={data.subjectArea}
                            splitDenseProse
                            keyPrefix={`step-exp-${index}`}
                            paragraphClassName="whitespace-pre-line text-[15px] leading-relaxed text-slate-700"
                          />
                        )}
                      </div>
                    </div>
                  </li>
                </React.Fragment>
              );
            })}
          </ol>
        </section>

        {/* 4. Final Answer (Clearly distinguished at the end) */}
        <section
          aria-labelledby="solve-final-answer-heading"
          className={`rounded-2xl border-2 p-5 sm:p-6 ${
            verificationStatus === 'failed'
              ? 'border-amber-300 bg-amber-50/75'
              : verificationStatus === 'verified'
                ? 'border-emerald-300/90 bg-gradient-to-br from-emerald-50/75 via-blue-50/50 to-white'
                : 'border-blue-300 bg-gradient-to-br from-blue-50/85 to-violet-50/60'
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
                className={`font-display text-base font-bold ${
                  verificationStatus === 'failed' ? 'text-amber-950' : 'text-slate-950'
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

          <div className="mt-3 space-y-3">
            {segmentSolveContent(data.finalAnswer || '', {
              detectUnfenced: true,
              subjectHint: data.subjectArea,
            }).map((seg, idx) =>
              seg.type === 'code' ? (
                <CodeBlock
                  key={`final-code-${idx}`}
                  code={seg.content}
                  language={seg.language}
                  displayLanguage={seg.displayLanguage}
                />
              ) : (
                <div
                  key={`final-text-${idx}`}
                  className="overflow-x-auto whitespace-pre-line font-display text-lg font-bold leading-relaxed text-slate-950 sm:text-xl"
                >
                  {renderInlineFormatting(seg.content.trim(), `final-${idx}`)}
                </div>
              )
            )}
          </div>

          {verificationStatus === 'failed' && (data.verificationDetails || data.verifiedComputedResult) && (
            <div className="mt-3 space-y-1.5 border-t border-amber-200 pt-3 text-xs leading-relaxed text-amber-900 sm:text-sm">
              {data.verificationDetails && (
                <p>
                  <MathText text={data.verificationDetails} />
                </p>
              )}
              {data.verifiedComputedResult && (
                <p className="font-medium text-amber-950">
                  Corrected Result (Deterministic Check):{' '}
                  <span className="font-mono">{data.verifiedComputedResult}</span>
                </p>
              )}
            </div>
          )}
        </section>

        {/* Independent Check Details, Manual Check Tip & Main Concept Learned */}
        {(data.verificationDetails || data.verificationTip || data.keyConceptLearned) && (
          <section
            aria-labelledby="solve-verify-heading"
            className="space-y-4 border-t border-slate-200 pt-6"
          >
            {data.verificationDetails && verificationStatus !== 'failed' && (
              <div>
                <div className="flex items-center gap-2 text-slate-900">
                  {verificationStatus === 'verified' ? (
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                  ) : (
                    <Info className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
                  )}
                  <h2 id="solve-verify-heading" className="font-display text-sm font-semibold">
                    {verificationStatus === 'verified'
                      ? 'Independent Computational Verification'
                      : 'Verification Status'}
                  </h2>
                </div>
                <div className="mt-1">
                  <SolveRichField
                    text={data.verificationDetails}
                    subjectArea={data.subjectArea}
                    keyPrefix="verify-details"
                  />
                </div>
              </div>
            )}

            {data.verificationTip && (
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  How to Check Your Answer
                </h3>
                <div className="mt-1">
                  <SolveRichField
                    text={data.verificationTip}
                    subjectArea={data.subjectArea}
                    keyPrefix="verify-tip"
                  />
                </div>
              </div>
            )}

            {data.keyConceptLearned && (
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Main Concept Learned
                </h3>
                <div className="mt-1">
                  <SolveRichField
                    text={data.keyConceptLearned}
                    subjectArea={data.subjectArea}
                    keyPrefix="key-concept"
                  />
                </div>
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
            Have a question about any step, or want quick revision notes?
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onSwitchToNotes}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:border-blue-400 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
            >
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span>Smart Notes</span>
            </button>
            <button
              type="button"
              onClick={onAskFollowUpInChat}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 whitespace-nowrap"
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span>Ask Follow-Up</span>
            </button>
          </div>
        </div>
      </article>

      {!onPreviewImage && uploadedImagePreview && (
        <ImageLightbox
          isOpen={localPreviewOpen}
          src={uploadedImagePreview}
          alt={data.detectedQuestion || 'Uploaded question image'}
          onClose={() => setLocalPreviewOpen(false)}
        />
      )}
    </>
  );
};
