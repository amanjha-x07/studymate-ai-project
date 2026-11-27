import React, { useMemo, useState } from 'react';
import { Check, Code2, Copy } from 'lucide-react';
import type { RootContent } from 'hast';
import {
  getElementClassName,
  getLanguageDisplayName,
  highlightCodeToHast,
} from '../utils/codeFormatting';

interface CodeBlockProps {
  code: string;
  language?: string;
  displayLanguage?: string;
  className?: string;
}

function renderHastNodes(nodes: RootContent[], keyPrefix: string): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (node.type === 'text') {
      return <React.Fragment key={key}>{node.value}</React.Fragment>;
    }
    if (node.type === 'element') {
      const className = getElementClassName(node);
      return (
        <span key={key} className={className || undefined}>
          {renderHastNodes(node.children, key)}
        </span>
      );
    }
    return null;
  });
}

async function copyExactText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }

  return false;
}

export const CodeBlock: React.FC<CodeBlockProps> = ({
  code,
  language,
  displayLanguage,
  className = '',
}) => {
  const [copied, setCopied] = useState(false);

  // Normalize line endings cleanly while preserving every space, tab, blank line, and symbol
  const normalizedCode = useMemo(() => code.replace(/\r\n?/g, '\n'), [code]);

  const { tree, resolvedLanguage } = useMemo(
    () => highlightCodeToHast(normalizedCode, language),
    [normalizedCode, language]
  );

  const label =
    displayLanguage || getLanguageDisplayName(resolvedLanguage || language, language);

  const handleCopy = async () => {
    const ok = await copyExactText(normalizedCode);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      dir="ltr"
      className={`my-2 overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950 shadow-xs ${className}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3.5 py-2 text-xs text-slate-300">
        <span className="inline-flex items-center gap-1.5 font-mono font-medium text-slate-200">
          <Code2 className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
          <span>{label}</span>
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={`Copy ${label} code`}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      <pre className="max-w-full overflow-x-auto bg-slate-950 p-3.5 font-mono text-[13px] leading-[1.6] text-slate-100 sm:p-4 sm:text-sm">
        <code className="studymate-code block whitespace-pre [tab-size:4] font-mono">
          {renderHastNodes(tree.children, 'code')}
        </code>
      </pre>
    </div>
  );
};
