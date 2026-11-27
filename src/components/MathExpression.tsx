import React from 'react';
import katex from 'katex';
import { CodeBlock } from './CodeBlock';
import { isCodeLikeLine, segmentSolveContent } from '../utils/codeFormatting';

function renderLatexToHtml(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      strict: false,
      output: 'html',
    });
  } catch {
    return '';
  }
}

function replaceBalancedFunc(
  input: string,
  funcName: string,
  toLatex: (inner: string) => string
): string {
  const needle = `${funcName}(`;
  let result = '';
  let idx = 0;

  while (idx < input.length) {
    const found = input.indexOf(needle, idx);
    if (found === -1) {
      result += input.slice(idx);
      break;
    }

    const prevChar = found > 0 ? input[found - 1] : '';
    if (/[a-zA-Z0-9_\\]/.test(prevChar)) {
      result += input.slice(idx, found + needle.length);
      idx = found + needle.length;
      continue;
    }

    result += input.slice(idx, found);
    let cursor = found + needle.length;
    let depth = 1;
    while (cursor < input.length && depth > 0) {
      if (input[cursor] === '(') depth += 1;
      else if (input[cursor] === ')') depth -= 1;
      cursor += 1;
    }

    if (depth === 0) {
      const innerRaw = input.slice(found + needle.length, cursor - 1);
      const innerTransformed = replaceBalancedFunc(innerRaw, funcName, toLatex);
      result += toLatex(innerTransformed);
      idx = cursor;
    } else {
      result += input.slice(found);
      break;
    }
  }

  return result;
}

function convertMatricesToLatex(input: string): string {
  // Convert 2D mathjs matrix literals like [[1, 2], [3, 4]] into LaTeX bmatrix
  return input.replace(/\[\s*(\[[^\[\]]+\](?:\s*,\s*\[[^\[\]]+\])*)\s*\]/g, (full, rowsStr: string) => {
    const rows = rowsStr.match(/\[([^\[\]]+)\]/g);
    if (!rows || rows.length === 0) return full;
    const latexRows = rows.map((row) =>
      row
        .slice(1, -1)
        .split(',')
        .map((cell) => cell.trim())
        .join(' & ')
    );
    return `\\begin{bmatrix} ${latexRows.join(' \\\\ ')} \\end{bmatrix}`;
  });
}

function convertSimpleFractionsToLatex(input: string): string {
  // Convert parenthesized numerator/denominator like (5 ± 3)/(4) or (a + b) / (c - d)
  let out = input;

  // Handle simple (A)/(B) up to 2 passes without nested parens inside A/B
  for (let pass = 0; pass < 2; pass += 1) {
    out = out.replace(
      /\(([^()]+)\)\s*\/\s*\(([^()]+)\)/g,
      (_, num: string, den: string) => `\\frac{${num.trim()}}{${den.trim()}}`
    );
    out = out.replace(
      /\(([^()]+)\)\s*\/\s*([a-zA-Z0-9_.]+(?:\^[a-zA-Z0-9_{}]+)?)/g,
      (_, num: string, den: string) => `\\frac{${num.trim()}}{${den.trim()}}`
    );
    out = out.replace(
      /([a-zA-Z0-9_.]+(?:\^[a-zA-Z0-9_{}]+)?)\s*\/\s*\(([^()]+)\)/g,
      (_, num: string, den: string) => `\\frac{${num.trim()}}{${den.trim()}}`
    );
  }

  // Convert standalone numeric or single-term fractions like 3/4, 150/3, x/2 (avoiding URLs or units)
  out = out.replace(
    /(?<![\\a-zA-Z0-9_])(-?\d+(?:\.\d+)?|[a-zA-Z])\s*\/\s*(-?\d+(?:\.\d+)?|[a-zA-Z])(?![a-zA-Z0-9_])/g,
    (_, num: string, den: string) => `\\frac{${num}}{${den}}`
  );

  return out;
}

function hasExplicitLatex(text: string): boolean {
  return /\\(?:frac|sqrt|times|div|pm|cdot|approx|le|ge|neq|begin|end|sum|int|lim|sin|cos|tan|log|ln|pi|theta|alpha|beta|gamma|Delta|text)\b/.test(
    text
  );
}

function stripOuterMathDelimiters(raw: string): { expr: string; wasDelimited: boolean } {
  const trimmed = raw.trim();
  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
    return { expr: trimmed.slice(2, -2).trim(), wasDelimited: true };
  }
  if (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4) {
    return { expr: trimmed.slice(2, -2).trim(), wasDelimited: true };
  }
  if (trimmed.startsWith('\\(') && trimmed.endsWith('\\)') && trimmed.length > 4) {
    return { expr: trimmed.slice(2, -2).trim(), wasDelimited: true };
  }
  if (
    trimmed.startsWith('$') &&
    trimmed.endsWith('$') &&
    trimmed.length > 2 &&
    !trimmed.slice(1, -1).includes('$')
  ) {
    return { expr: trimmed.slice(1, -1).trim(), wasDelimited: true };
  }
  return { expr: trimmed, wasDelimited: false };
}

function isLikelyMathLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  const { expr, wasDelimited } = stripOuterMathDelimiters(trimmed);
  if (wasDelimited || hasExplicitLatex(expr)) return true;
  if (isCodeLikeLine(trimmed)) return false;

  // Prose-heavy sentences should render as readable prose, not squished KaTeX italics
  const words = expr.match(/[A-Za-z]{3,}/g) ?? [];
  const nonUnitWords = words.filter(
    (w) => !/^(?:sin|cos|tan|cot|sec|csc|log|ln|exp|sqrt|abs|det|km|hr|hrs|hour|hours|min|mins|sec|secs|kg|mg|mol|deg|rad|and|or)$/i.test(w)
  );
  if (nonUnitWords.length >= 4 && !expr.includes('=')) {
    return false;
  }
  if (nonUnitWords.length >= 6) {
    return false;
  }

  return /[=^√±×÷≈≤≥<>]|\d\s*[+\-*/]\s*\d|sqrt\(|\[\s*\[/.test(expr);
}

function plainMathToLatex(rawLine: string): string {
  const { expr } = stripOuterMathDelimiters(rawLine);
  if (hasExplicitLatex(expr)) {
    return expr;
  }

  const protectedUnits: string[] = [];
  let latex = expr;

  // Preserve common physical units cleanly in upright text using placeholders so
  // fraction/operator transforms never rewrite "m/s" inside \text{...}
  latex = latex.replace(
    /\b(km\/h|m\/s\^2|m\/s²|m\/s|cm\/s|kg\/m\^3|kg\/m³|km|cm|mm|mi|hrs?|hours?|mins?|minutes?|secs?|seconds?|kg|mg|mol|kPa|kJ|kW|MHz|Hz|mL|°C|°F)\b/g,
    (unit) => {
      const normalizedUnit = unit
        .replace(/m\/s\^2|m\/s²/g, 'm/s²')
        .replace(/kg\/m\^3|kg\/m³/g, 'kg/m³');
      const token = `__UNIT_TOKEN_${protectedUnits.length}__`;
      protectedUnits.push(`\\,\\text{${normalizedUnit}}`);
      return token;
    }
  );

  latex = convertMatricesToLatex(latex);
  latex = replaceBalancedFunc(latex, 'sqrt', (inner) => `\\sqrt{${inner}}`);

  // Normalize exponents like ^-2 or ^10 -> ^{-2}, ^{10}
  latex = latex.replace(/\^(-?\d+|[a-zA-Z]+)/g, (full, exp: string) =>
    exp.length > 1 ? `^{${exp}}` : full
  );

  // Normalize Unicode math operators & symbols
  latex = latex
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/√\(([^)]+)\)/g, '\\sqrt{$1}')
    .replace(/√(\d+|[a-zA-Z])/g, '\\sqrt{$1}')
    .replace(/±|\+-/g, ' \\pm ')
    .replace(/×/g, ' \\times ')
    .replace(/÷/g, ' \\div ')
    .replace(/≤|<=/g, ' \\le ')
    .replace(/≥|>=/g, ' \\ge ')
    .replace(/≠|!=/g, ' \\neq ')
    .replace(/≈|~=/g, ' \\approx ')
    .replace(/->|→/g, ' \\to ')
    .replace(/=>|⇒/g, ' \\Rightarrow ')
    .replace(/π/g, '\\pi ')
    .replace(/θ/g, '\\theta ');

  // Convert * between numbers/parentheses/expressions into \times
  latex = latex.replace(/(\d|\))\s*\*\s*(\d|\(|\\|[a-zA-Z])/g, '$1 \\times $2');
  latex = latex.replace(/([a-zA-Z])\s*\*\s*([a-zA-Z0-9\\(])/g, '$1 \\cdot $2');

  // Convert standard functions to upright KaTeX operators
  latex = latex.replace(/\b(sin|cos|tan|log|ln)\(/g, '\\$1(');

  // Convert fractions after units & sqrt are handled
  latex = convertSimpleFractionsToLatex(latex);

  // Restore protected physical units
  latex = latex.replace(/__UNIT_TOKEN_(\d+)__/g, (_, indexStr: string) => {
    const idx = Number(indexStr);
    return protectedUnits[idx] ?? '';
  });

  return latex.trim();
}

interface MathTextProps {
  text: string;
  className?: string;
}

/**
 * Safely renders prose mixed with LaTeX delimiters ($...$, $$...$$, \(...\), \[...\])
 * while leaving regular text and currency untouched.
 */
export const MathText: React.FC<MathTextProps> = ({ text, className = '' }) => {
  if (!text) return null;

  // Tokenize explicit math blocks/inline math without colliding with currency like $5 and $10
  const tokenRegex =
    /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)(?:[^$\n]*?[=^_\\+\-*/×÷±√]|[a-zA-Z]\d?|\d+[a-zA-Z])[^$\n]*?(?<!\s)\$)/g;

  const segments = text.split(tokenRegex);

  return (
    <span className={className}>
      {segments.map((segment, idx) => {
        if (!segment) return null;

        const isDisplay =
          (segment.startsWith('$$') && segment.endsWith('$$')) ||
          (segment.startsWith('\\[') && segment.endsWith('\\]'));
        const isInline =
          (segment.startsWith('\\(') && segment.endsWith('\\)')) ||
          (segment.startsWith('$') && segment.endsWith('$') && segment.length > 2);

        if (isDisplay || isInline) {
          const inner = segment.slice(
            segment.startsWith('$$') || segment.startsWith('\\[') || segment.startsWith('\\(')
              ? 2
              : 1,
            segment.endsWith('$$') || segment.endsWith('\\]') || segment.endsWith('\\)')
              ? -2
              : -1
          );
          const html = renderLatexToHtml(inner.trim(), isDisplay);
          if (html) {
            if (isDisplay) {
              return (
                <span
                  key={idx}
                  dir="ltr"
                  className="my-2 block max-w-full overflow-x-auto py-1"
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              );
            }
            return (
              <span
                key={idx}
                dir="ltr"
                className="inline-block align-baseline"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            );
          }
        }

        // Handle bare LaTeX commands in prose (e.g. \frac{1}{2}) if AI omitted $ delimiters
        if (hasExplicitLatex(segment) && segment.length <= 160 && !/\s{2,}/.test(segment)) {
          const bareMatch = segment.match(/^(.*?)(\\(?:frac|sqrt)\{[^{}]+\}(?:\{[^{}]+\})?)(.*)$/);
          if (bareMatch) {
            const [, before, cmd, after] = bareMatch;
            const html = renderLatexToHtml(cmd, false);
            if (html) {
              return (
                <React.Fragment key={idx}>
                  {before}
                  <span
                    dir="ltr"
                    className="inline-block align-baseline"
                    dangerouslySetInnerHTML={{ __html: html }}
                  />
                  {after}
                </React.Fragment>
              );
            }
          }
        }

        return <React.Fragment key={idx}>{segment}</React.Fragment>;
      })}
    </span>
  );
};

interface MathWorkBlockProps {
  work: string;
  subjectArea?: string;
}

/**
 * Renders step-by-step work cleanly: programming code (fenced or unfenced, across any
 * language) renders in a syntax-highlighted CodeBlock preserving exact indentation and
 * identifiers, while mathematical derivations render line-by-line via KaTeX.
 */
export const MathWorkBlock: React.FC<MathWorkBlockProps> = ({ work, subjectArea }) => {
  if (!work || !work.trim()) return null;

  const segments = segmentSolveContent(work, {
    detectUnfenced: true,
    subjectHint: subjectArea,
  });

  return (
    <div className="space-y-3">
      {segments.map((seg, segIdx) => {
        if (seg.type === 'code') {
          return (
            <CodeBlock
              key={`work-code-${segIdx}`}
              code={seg.content}
              language={seg.language}
              displayLanguage={seg.displayLanguage}
            />
          );
        }

        const lines = seg.content
          .replace(/\r\n?/g, '\n')
          .split('\n')
          .filter((l) => l.trim().length > 0);

        if (lines.length === 0) return null;

        return (
          <div
            key={`work-math-${segIdx}`}
            dir="ltr"
            className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/75 px-3.5 py-3 sm:px-4"
          >
            {lines.map((rawLine, idx) => {
              const trimmedLine = rawLine.trim();

              // Check for "Label: equation" lines like "Substitute values: x = (5 + 3) / 4"
              const colonMatch = trimmedLine.match(/^([A-Za-z][A-Za-z0-9\s,'-]{2,36}):\s+(.+)$/);
              if (colonMatch && isLikelyMathLine(colonMatch[2])) {
                const label = colonMatch[1];
                const expr = colonMatch[2];
                const html = renderLatexToHtml(plainMathToLatex(expr), true);
                if (html) {
                  return (
                    <div key={idx} className="space-y-1">
                      <p className="text-xs font-semibold text-slate-500">{label}:</p>
                      <div
                        className="max-w-full overflow-x-auto py-0.5 text-slate-900"
                        dangerouslySetInnerHTML={{ __html: html }}
                      />
                    </div>
                  );
                }
              }

              if (isLikelyMathLine(trimmedLine)) {
                const html = renderLatexToHtml(plainMathToLatex(trimmedLine), true);
                if (html) {
                  return (
                    <div
                      key={idx}
                      className="max-w-full overflow-x-auto py-0.5 text-slate-950"
                      dangerouslySetInnerHTML={{ __html: html }}
                    />
                  );
                }
              }

              return (
                <div
                  key={idx}
                  className="overflow-x-auto whitespace-pre font-mono text-sm leading-relaxed text-slate-800"
                >
                  {isCodeLikeLine(rawLine) ? rawLine : <MathText text={trimmedLine} />}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};
