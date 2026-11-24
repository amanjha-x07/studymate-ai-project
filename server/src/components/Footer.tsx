import React from 'react';

export const Footer: React.FC = () => {
  return (
    <footer className="mt-auto border-t border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-3 px-4 py-6 sm:flex-row sm:items-center sm:px-6 lg:px-8">
        <div className="flex items-center gap-2 text-sm text-slate-600">
          <span className="font-display font-semibold text-slate-900">StudyMate AI</span>
          <span aria-hidden="true">·</span>
          <span>Learn Any Subject, in Your Own Language.</span>
        </div>
        <p className="text-sm font-medium text-violet-700">
          Understand More. Learn Your Way.
        </p>
      </div>
    </footer>
  );
};
