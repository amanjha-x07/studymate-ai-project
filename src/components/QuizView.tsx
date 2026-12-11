import React, { useEffect, useRef, useState } from 'react';
import { Award, CheckCircle2, RefreshCw, RotateCcw, XCircle } from 'lucide-react';
import type { LanguageOption, LearningModeOption, QuizResponse } from '../types/study';
import { computeQuizScore } from '../lib/quizScoring';

interface QuizViewProps {
  data: QuizResponse;
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  isRegenerating: boolean;
  onRegenerateQuiz: () => void;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

export const QuizView: React.FC<QuizViewProps> = ({
  data,
  languageInfo,
  learningModeInfo,
  isRegenerating,
  onRegenerateQuiz,
}) => {
  const sectionDir =
    languageInfo.dir === 'rtl' ? 'rtl' : languageInfo.dir === 'auto' ? 'auto' : 'ltr';
  const displayLanguage =
    data.detectedLanguage || (languageInfo.code !== 'auto' ? languageInfo.nativeName : '');
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);
  const containerRef = useRef<HTMLElement | null>(null);

  // Reset local quiz state whenever a fresh set of questions arrives
  useEffect(() => {
    setSelectedAnswers({});
    setSubmitted(false);
  }, [data]);

  const questions = Array.isArray(data?.questions) ? data.questions : [];

  const {
    totalQuestions,
    answeredCount,
    allAnswered,
    correctCount,
    percentage,
  } = computeQuizScore(questions, selectedAnswers, submitted);

  const handleSelectOption = (questionIndex: number, optionIndex: number) => {
    if (submitted) return;
    setSelectedAnswers((prev) => ({ ...prev, [questionIndex]: optionIndex }));
  };

  const handleSubmitQuiz = (e: React.FormEvent) => {
    e.preventDefault();
    if (!allAnswered) return;
    setSubmitted(true);
    try {
      containerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    } catch {
      // Ignore scrollIntoView errors in restricted webviews
    }
  };

  const handleRetake = () => {
    setSelectedAnswers({});
    setSubmitted(false);
    try {
      containerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    } catch {
      // Ignore scrollIntoView errors in restricted webviews
    }
  };

  return (
    <section
      ref={containerRef}
      dir={sectionDir}
      className="space-y-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 lg:p-8"
    >
      {/* Header */}
      <header className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-end">
        <div>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500"
          >
            <span className="font-semibold text-blue-700">Quiz Mode</span>
            {displayLanguage && (
              <>
                <span aria-hidden="true">·</span>
                <span>{displayLanguage}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{learningModeInfo.label}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{totalQuestions} Questions</span>
          </div>

          <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
            {data.topicTitle}
          </h1>
        </div>

        <div dir="ltr" className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onRegenerateQuiz}
            disabled={isRegenerating}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            <RefreshCw
              className={`h-4 w-4 ${isRegenerating ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>New Questions</span>
          </button>
        </div>
      </header>

      {/* Score Summary Banner after submission */}
      {submitted && (
        <div
          dir="ltr"
          role="status"
          className="flex flex-col justify-between gap-4 rounded-xl border border-violet-200 bg-gradient-to-r from-blue-50/80 to-violet-50/80 p-5 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-600 text-white">
              <Award className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-lg font-bold text-slate-900 tabular-nums">
                Score: {correctCount} / {totalQuestions} ({percentage}%)
              </p>
              <p className="mt-0.5 text-sm text-slate-700">
                {correctCount === totalQuestions
                  ? 'Excellent mastery! You answered every question correctly.'
                  : correctCount >= Math.ceil(totalQuestions * 0.6)
                    ? 'Solid understanding. Review the explanations below to lock in the rest.'
                    : 'Good practice run. Read the explanations below and retake to strengthen your recall.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRetake}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-violet-300 bg-white px-4 py-2 text-sm font-semibold text-violet-800 transition-colors hover:bg-violet-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Retake Quiz</span>
          </button>
        </div>
      )}

      {/* Progress Bar before submission */}
      {!submitted && (
        <div dir="ltr" className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 tabular-nums">
            <span>Progress</span>
            <span>
              {answeredCount} of {totalQuestions} answered
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-600 to-violet-600 transition-all duration-200"
              style={{
                width: `${totalQuestions > 0 ? (answeredCount / totalQuestions) * 100 : 0}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Questions Form */}
      <form onSubmit={handleSubmitQuiz} className="space-y-6">
        {questions.map((q, qIdx) => {
          const chosen = selectedAnswers[qIdx];
          const isCorrect = submitted && chosen === q.correctIndex;
          const options = Array.isArray(q?.options) ? q.options : [];

          return (
            <fieldset
              key={q.id ?? qIdx}
              className="rounded-xl border border-slate-200 bg-slate-50/40 p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <legend className="font-display text-base font-semibold leading-snug text-slate-900 sm:text-lg">
                  <span dir="ltr" className="mr-2 font-mono text-sm text-blue-700 tabular-nums">
                    Q{qIdx + 1}.
                  </span>
                  {q.question}
                </legend>

                {submitted && (
                  <span
                    dir="ltr"
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold shrink-0 ${
                      isCorrect ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {isCorrect ? (
                      <>
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        <span>Correct</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-4 w-4" aria-hidden="true" />
                        <span>Incorrect</span>
                      </>
                    )}
                  </span>
                )}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-2.5">
                {options.map((option, optIdx) => {
                  const isSelected = chosen === optIdx;
                  const isCorrectOption = q.correctIndex === optIdx;

                  let optionStyle =
                    'border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:bg-blue-50/40';
                  let badgeStyle = 'border-slate-300 bg-slate-50 text-slate-700';

                  if (!submitted && isSelected) {
                    optionStyle = 'border-blue-600 bg-blue-50/70 text-blue-950 ring-1 ring-blue-600';
                    badgeStyle = 'border-blue-600 bg-blue-600 text-white';
                  } else if (submitted && isCorrectOption) {
                    optionStyle = 'border-emerald-500 bg-emerald-50/70 text-emerald-950';
                    badgeStyle = 'border-emerald-600 bg-emerald-600 text-white';
                  } else if (submitted && isSelected && !isCorrectOption) {
                    optionStyle = 'border-rose-400 bg-rose-50/70 text-rose-950';
                    badgeStyle = 'border-rose-600 bg-rose-600 text-white';
                  }

                  return (
                    <button
                      key={optIdx}
                      type="button"
                      disabled={submitted}
                      onClick={() => handleSelectOption(qIdx, optIdx)}
                      aria-pressed={isSelected}
                      className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-start text-sm font-medium transition-colors sm:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${optionStyle}`}
                    >
                      <div className="flex items-center gap-3">
                        <span
                          dir="ltr"
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-semibold ${badgeStyle}`}
                        >
                          {OPTION_LETTERS[optIdx] ?? optIdx + 1}
                        </span>
                        <span>{option}</span>
                      </div>

                      {submitted && isCorrectOption && (
                        <span
                          dir="ltr"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0"
                        >
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          <span>Answer</span>
                        </span>
                      )}

                      {submitted && isSelected && !isCorrectOption && (
                        <span
                          dir="ltr"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 shrink-0"
                        >
                          <XCircle className="h-4 w-4" aria-hidden="true" />
                          <span>Your Choice</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {submitted && (
                <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 text-sm leading-relaxed text-slate-700">
                  <span className="font-semibold text-slate-900">Explanation: </span>
                  <span>{q.explanation}</span>
                </div>
              )}
            </fieldset>
          );
        })}

        {!submitted && (
          <div
            dir="ltr"
            className="flex flex-col items-start justify-between gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center"
          >
            <p className="text-sm text-slate-600">
              {allAnswered
                ? 'All questions answered. Submit to view your score and explanations.'
                : `Select an answer for all ${totalQuestions} questions to submit.`}
            </p>
            <button
              type="submit"
              disabled={!allAnswered}
              className="min-h-[46px] rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 px-6 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              Submit Quiz
            </button>
          </div>
        )}
      </form>
    </section>
  );
};
