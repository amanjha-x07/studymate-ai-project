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
  const totalQuestions = questions.length;
  const answeredCount = questions.reduce(
    (acc, _q, idx) =>
      typeof selectedAnswers[idx] === 'number' &&
      Number.isInteger(selectedAnswers[idx]) &&
      selectedAnswers[idx] >= 0 &&
      selectedAnswers[idx] < questions[idx].options.length
        ? acc + 1
        : acc,
    0
  );
  const allAnswered = answeredCount === totalQuestions && totalQuestions > 0;

  const results = questions.map((q, idx) => {
    const selectedIndex = selectedAnswers[idx];
    const isCorrect = submitted && selectedIndex === q.correctIndex;
    return {
      questionId: q.id,
      selectedIndex,
      correctIndex: q.correctIndex,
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
