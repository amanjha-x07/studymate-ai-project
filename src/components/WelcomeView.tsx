import React from 'react';
import { BookOpen } from 'lucide-react';

interface WelcomeViewProps {
  onSelectPrompt: (prompt: string) => void;
  onOpenPrivacy?: () => void;
}

const STARTER_PROMPTS = [
  'Solve 2x² - 5x + 2 = 0',
  "Explain Newton's Second Law",
  'Smart notes on Photosynthesis',
  'Quiz me on Probability',
];

export const WelcomeView: React.FC<WelcomeViewProps> = ({
  onSelectPrompt,
  onOpenPrivacy,
}) => {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col items-center justify-center px-4 py-8 text-center sm:px-6">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-violet-600 text-white shadow-sm">
        <BookOpen className="h-6 w-6" aria-hidden="true" />
      </div>

      <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-4xl text-balance">
        StudyMate AI
      </h1>

      <p className="mt-2.5 max-w-md text-sm leading-relaxed text-slate-600 sm:text-base">
        Ask a question, upload a problem photo, or explore any topic in your language.
      </p>

      <div className="mt-8 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-2">
        {STARTER_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => onSelectPrompt(prompt)}
            className="min-h-[48px] rounded-2xl border border-slate-200/90 bg-white px-4 py-3 text-left text-sm font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/40 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {prompt}
          </button>
        ))}
      </div>

      {onOpenPrivacy && (
        <footer className="mt-7 flex flex-wrap items-center justify-center gap-x-1 text-xs text-slate-400">
          <span>Powered by Firebase &amp; Google Gemini ·</span>
          <button
            type="button"
            onClick={onOpenPrivacy}
            className="inline-flex min-h-[38px] items-center justify-center rounded-lg px-2 py-1.5 font-medium text-slate-500 underline-offset-2 transition-colors hover:bg-slate-100/80 hover:text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Privacy &amp; Data Handling Notice
          </button>
        </footer>
      )}
    </div>
  );
};
