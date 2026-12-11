import type { QuizQuestion } from '../types/study';

export interface QuizScoreSummary {
  totalQuestions: number;
  answeredCount: number;
  allAnswered: boolean;
  correctCount: number;
  percentage: number;
  results: Array<{
    questionId: number;
    selectedIndex: number | undefined;
    correctIndex: number;
    isCorrect: boolean;
  }>;
}

export function computeQuizScore(
  questions: QuizQuestion[],
  selectedAnswers: Record<number, number>,
  submitted: boolean
): QuizScoreSummary {
  const safeQuestions = Array.isArray(questions) ? questions : [];
  const totalQuestions = safeQuestions.length;
  const answeredCount = safeQuestions.reduce(
    (acc, q, idx) => {
      const optionCount = Array.isArray(q?.options) ? q.options.length : 0;
      const choice = selectedAnswers[idx];
      return typeof choice === 'number' &&
        Number.isInteger(choice) &&
        choice >= 0 &&
        choice < optionCount
        ? acc + 1
        : acc;
    },
    0
  );
  const allAnswered = answeredCount === totalQuestions && totalQuestions > 0;

  const results = safeQuestions.map((q, idx) => {
    const optionCount = Array.isArray(q?.options) ? q.options.length : 0;
    const selectedIndex = selectedAnswers[idx];
    const hasValidChoice =
      typeof selectedIndex === 'number' &&
      Number.isInteger(selectedIndex) &&
      selectedIndex >= 0 &&
      selectedIndex < optionCount;
    const isCorrect = submitted && hasValidChoice && selectedIndex === q?.correctIndex;
    return {
      questionId: q?.id ?? idx + 1,
      selectedIndex,
      correctIndex: q?.correctIndex ?? -1,
      isCorrect,
    };
  });

  const correctCount = submitted
    ? results.reduce((acc, r) => (r.isCorrect ? acc + 1 : acc), 0)
    : 0;

  const percentage =
    totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;

  return {
    totalQuestions,
    answeredCount,
    allAnswered,
    correctCount,
    percentage,
    results,
  };
}
