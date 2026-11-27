import React from 'react';
import { CodeBlock } from './CodeBlock';
import { MathText } from './MathExpression';
import { segmentFencedContent } from '../utils/codeFormatting';

interface MarkdownTextProps {
  text: string;
  className?: string;
}

/**
 * Tokenizes inline code (`...`) FIRST so identifiers, `$var`, `*ptr`, or operators
 * inside backticks are preserved verbatim and never processed by math or italics rules.
 */
export function renderInlineFormatting(line: string, keyPrefix: string): React.ReactNode[] {
  const tokenRegex =
    /(`[^`\n]+`|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)(?:[^$\n]*?[=^_\\+\-*/×÷±√]|[a-zA-Z]\d?|\d+[a-zA-Z])[^$\n]*?(?<!\s)\$|\*\*[^*\n]+\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*)/g;
  const parts = line.split(tokenRegex);

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (!part) return null;

    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={key}
          dir="ltr"
          className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[0.875em] text-slate-900"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    if (
      (part.startsWith('$$') && part.endsWith('$$')) ||
      (part.startsWith('\\[') && part.endsWith('\\]')) ||
      (part.startsWith('\\(') && part.endsWith('\\)')) ||
      (part.startsWith('$') && part.endsWith('$') && part.length > 2)
    ) {
      return <MathText key={key} text={part} />;
    }

    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={key} className="font-semibold text-slate-950">
          {renderInlineFormatting(part.slice(2, -2), `${key}-b`)}
        </strong>
      );
    }

    if (part.startsWith('*') && part.endsWith('*') && part.length >= 2) {
      return (
        <em key={key} className="italic">
          {renderInlineFormatting(part.slice(1, -1), `${key}-i`)}
        </em>
      );
    }

    return <MathText key={key} text={part} />;
  });
}

export const MarkdownText: React.FC<MarkdownTextProps> = ({ text, className }) => {
  if (!text) return null;

  const segments = segmentFencedContent(text);

  return (
    <div
      dir="auto"
      className={
        className ?? 'space-y-2.5 text-[15px] leading-relaxed text-slate-800 sm:text-base'
      }
    >
      {segments.map((segment, segIdx) => {
        if (segment.type === 'code') {
          return (
            <CodeBlock
              key={`code-${segIdx}`}
              code={segment.content}
              language={segment.language}
              displayLanguage={segment.displayLanguage}
            />
          );
        }

        const blocks = segment.content.trim().split(/\n{2,}/);
        return blocks.map((block, blockIdx) => {
          const lines = block.split('\n').filter((l) => l.trim().length > 0);
          if (lines.length === 0) return null;

          // Heading line(s)
          if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0])) {
            const headingText = lines[0].replace(/^#{1,3}\s+/, '');
            return (
              <h3
                key={`h-${segIdx}-${blockIdx}`}
                className="pt-1 font-display text-base font-semibold text-slate-950 sm:text-lg"
              >
                {renderInlineFormatting(headingText, `h-${segIdx}-${blockIdx}`)}
              </h3>
            );
          }

          // Unordered bullet list
          if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
            return (
              <ul key={`ul-${segIdx}-${blockIdx}`} className="list-disc space-y-1.5 pl-5">
                {lines.map((line, lIdx) => (
                  <li key={`li-${lIdx}`}>
                    {renderInlineFormatting(
                      line.replace(/^\s*[-*•]\s+/, ''),
                      `ul-${segIdx}-${blockIdx}-${lIdx}`
                    )}
                  </li>
                ))}
              </ul>
            );
          }

          // Ordered list
          if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
            return (
              <ol key={`ol-${segIdx}-${blockIdx}`} className="list-decimal space-y-1.5 pl-5">
                {lines.map((line, lIdx) => (
                  <li key={`oli-${lIdx}`}>
                    {renderInlineFormatting(
                      line.replace(/^\s*\d+[.)]\s+/, ''),
                      `ol-${segIdx}-${blockIdx}-${lIdx}`
                    )}
                  </li>
                ))}
              </ol>
            );
          }

          // Mixed paragraph lines (preserve single line breaks cleanly)
          return (
            <p key={`p-${segIdx}-${blockIdx}`} className="whitespace-pre-line">
              {lines.map((line, lIdx) => (
                <React.Fragment key={`pl-${lIdx}`}>
                  {lIdx > 0 && <br />}
                  {renderInlineFormatting(line, `p-${segIdx}-${blockIdx}-${lIdx}`)}
                </React.Fragment>
              ))}
            </p>
          );
        });
      })}
    </div>
  );
};
