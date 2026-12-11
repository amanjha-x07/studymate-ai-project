import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookMarked,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Printer,
  X,
} from 'lucide-react';
import type { LanguageOption, LearningModeOption, SmartNotesResponse } from '../types/study';
import {
  generateSmartNotesPdfBlob,
  parseRichContentBlocks,
  triggerPdfBlobDownload,
} from '../utils/smartNotesPdf';
import { renderInlineFormatting } from './MarkdownText';

interface SmartNotesViewProps {
  data: SmartNotesResponse;
  languageInfo: LanguageOption;
  learningModeInfo: LearningModeOption;
  isLoading?: boolean;
  onSwitchToQuiz: () => void;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderPrintableRichHtml(raw: string): string {
  const blocks = parseRichContentBlocks(raw || '');
  if (blocks.length === 0) return '';
  return blocks
    .map((block) => {
      if (block.type === 'subheading') {
        return `<h3>${escapeHtml(block.text)}</h3>`;
      }
      if (block.type === 'paragraph') {
        return `<p class="summary">${escapeHtml(block.text)}</p>`;
      }
      if (block.type === 'listItem') {
        return `<p class="summary">${escapeHtml(block.marker)} ${escapeHtml(block.text)}</p>`;
      }
      if (block.type === 'formula') {
        return `<pre class="diagram">${escapeHtml(block.lines.join('\n'))}</pre>`;
      }
      if (block.type === 'table') {
        const ths = block.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
        const trs = block.rows
          .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
          .join('');
        return `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
      }
      return '';
    })
    .join('');
}

function buildPrintableNotesHtml(
  data: SmartNotesResponse,
  learningModeLabel: string,
  displayLanguage: string,
  articleDir: 'ltr' | 'rtl' | 'auto',
  checkedItems: Record<number, boolean>
): string {
  const safeTitle = escapeHtml(data.topicTitle || 'Study Notes');
  const safeOverview = escapeHtml(data.overview || '');
  const safeMode = escapeHtml(learningModeLabel);
  const safeLang = escapeHtml(displayLanguage);

  const sectionsHtml = (data.sections || [])
    .map((section, idx) => {
      const bulletsHtml = (section.bullets || [])
        .map((b) => `<li>${escapeHtml(b)}</li>`)
        .join('');
      return `
        <section class="note-section">
          <h2><span class="num">${String(idx + 1).padStart(2, '0')}.</span> ${escapeHtml(section.heading)}</h2>
          <div class="summary-wrap">${renderPrintableRichHtml(section.summary)}</div>
          <ul>${bulletsHtml}</ul>
          <div class="example"><strong>Example:</strong> ${renderPrintableRichHtml(section.example)}</div>
        </section>
      `;
    })
    .join('');

  const definitionsHtml = (data.keyDefinitions || [])
    .map(
      (def) => `
      <div class="def-card">
        <dt>${escapeHtml(def.term)}</dt>
        <dd>${escapeHtml(def.definition)}</dd>
      </div>
    `
    )
    .join('');

  const checklistHtml = (data.quickReviewChecklist || [])
    .map((item, idx) => {
      const mark = checkedItems[idx] ? '&#9745;' : '&#9744;';
      return `<li><span class="box">${mark}</span> <span>${escapeHtml(item)}</span></li>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle} - StudyMate AI Notes</title>
    <style>
      @page { size: auto; margin: 14mm 12mm; }
      * { box-sizing: border-box; }
      body {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: #0f172a;
        background: #ffffff;
        margin: 0;
        padding: 20px;
        line-height: 1.55;
        font-size: 11pt;
      }
      .doc { max-width: 780px; margin: 0 auto; }
      .bar {
        display: flex;
        justify-content: space-between;
        border-bottom: 1px solid #cbd5e1;
        padding-bottom: 8px;
        margin-bottom: 16px;
        font-size: 9.5pt;
        color: #475569;
      }
      header { border-bottom: 1.5px solid #cbd5e1; padding-bottom: 12px; margin-bottom: 18px; }
      h1 { margin: 4px 0 8px; font-size: 20pt; line-height: 1.2; }
      h2 { margin: 0 0 8px; font-size: 13.5pt; break-after: avoid; page-break-after: avoid; }
      .num { font-family: ui-monospace, monospace; color: #1d4ed8; margin-right: 6px; }
      .overview { margin: 0; color: #334155; }
      .note-section { border-bottom: 1px solid #e2e8f0; padding-bottom: 14px; margin-bottom: 16px; }
      .summary { white-space: pre-line; color: #334155; margin: 0 0 8px; }
      .summary-wrap h3 { font-size: 11pt; margin: 10px 0 4px; color: #0f172a; }
      .diagram {
        background: #f8fafc;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 8px 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 9.5pt;
        white-space: pre-wrap;
        margin: 8px 0;
        break-inside: avoid;
      }
      table { width: 100%; border-collapse: collapse; margin: 8px 0 10px; font-size: 9.5pt; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
      th { background: #f1f5f9; font-weight: 700; color: #0f172a; }
      ul { margin: 6px 0 10px; padding-left: 20px; }
      li { margin-bottom: 4px; break-inside: avoid; page-break-inside: avoid; }
      .example {
        background: #f5f3ff;
        border: 1px solid #ddd6fe;
        border-radius: 8px;
        padding: 10px 12px;
        white-space: pre-line;
        break-inside: avoid;
        page-break-inside: avoid;
      }
      .def-card {
        border: 1px solid #cbd5e1;
        background: #f8fafc;
        border-radius: 8px;
        padding: 10px 12px;
        margin-bottom: 8px;
        break-inside: avoid;
        page-break-inside: avoid;
      }
      dt { font-weight: 700; margin-bottom: 4px; }
      dd { margin: 0; color: #334155; }
      .checklist { list-style: none; padding-left: 0; }
      .checklist li { display: flex; gap: 8px; align-items: flex-start; padding: 4px 0; }
      .box { font-size: 12pt; line-height: 1.2; }
      .print-btn {
        position: fixed;
        top: 12px;
        right: 12px;
        padding: 8px 14px;
        border-radius: 8px;
        border: 1px solid #cbd5e1;
        background: #0f172a;
        color: #ffffff;
        font-weight: 600;
        cursor: pointer;
      }
      @media print {
        body { padding: 0; }
        .print-btn { display: none !important; }
      }
    </style>
  </head>
  <body>
    <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
    <article class="doc" dir="${articleDir}">
      <div class="bar" dir="ltr">
        <strong>StudyMate AI &middot; Smart Study Notes</strong>
        <span>${safeMode}${safeLang ? ` &middot; ${safeLang}` : ''}</span>
      </div>
      <header>
        <h1>${safeTitle}</h1>
        <p class="overview">${safeOverview}</p>
      </header>
      ${sectionsHtml}
      <section>
        <h2>Key Definitions</h2>
        <dl>${definitionsHtml}</dl>
      </section>
      <section>
        <h2>Quick Revision Checklist</h2>
        <ul class="checklist">${checklistHtml}</ul>
      </section>
    </article>
    <script>
      window.addEventListener('load', function () {
        setTimeout(function () {
          try { window.print(); } catch (e) {}
        }, 120);
      });
    </script>
  </body>
</html>`;
}

interface ParsedNotePart {
  type: 'text' | 'fence' | 'table';
  content?: string;
  lines?: string[];
  headers?: string[];
  rows?: string[][];
}

function isMarkdownDividerRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length >= 2 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function parseMarkdownTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function splitNotesRichParts(raw: string): ParsedNotePart[] {
  if (!raw || !raw.trim()) return [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const parts: ParsedNotePart[] = [];
  let textBuf: string[] = [];
  let i = 0;

  const flushText = () => {
    const joined = textBuf.join('\n').trim();
    if (joined) parts.push({ type: 'text', content: joined });
    textBuf = [];
  };

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (trimmed.startsWith('```')) {
      flushText();
      const fenceLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        fenceLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      if (fenceLines.some((l) => l.trim().length > 0)) {
        parts.push({ type: 'fence', lines: fenceLines });
      }
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isMarkdownDividerRow(lines[i + 1])) {
      flushText();
      const headers = parseMarkdownTableCells(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        const rowCells = parseMarkdownTableCells(lines[i]);
        if (rowCells.some((c) => c.length > 0)) {
          while (rowCells.length < headers.length) rowCells.push('');
          rows.push(rowCells.slice(0, headers.length));
        }
        i += 1;
      }
      parts.push({ type: 'table', headers, rows });
      continue;
    }

    textBuf.push(lines[i]);
    i += 1;
  }

  flushText();
  return parts;
}

const NotesRichContent: React.FC<{
  text: string;
  keyPrefix: string;
  paragraphClassName: string;
}> = ({ text, keyPrefix, paragraphClassName }) => {
  const parts = splitNotesRichParts(text);
  if (parts.length === 0) return null;

  return (
    <div className="space-y-3">
      {parts.map((part, idx) => {
        if (part.type === 'fence' && part.lines) {
          return (
            <pre
              key={`${keyPrefix}-fence-${idx}`}
              dir="ltr"
              className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 font-mono text-xs leading-relaxed text-slate-900 sm:text-sm"
            >
              {part.lines.join('\n')}
            </pre>
          );
        }

        if (part.type === 'table' && part.headers && part.rows) {
          return (
            <div
              key={`${keyPrefix}-table-${idx}`}
              className="overflow-x-auto rounded-xl border border-slate-200"
            >
              <table className="w-full border-collapse text-start text-xs sm:text-sm">
                <thead className="bg-slate-100 text-slate-900">
                  <tr>
                    {part.headers.map((h, hIdx) => (
                      <th
                        key={hIdx}
                        className="border-b border-slate-200 px-3 py-2 font-semibold"
                      >
                        {renderInlineFormatting(h, `${keyPrefix}-th-${idx}-${hIdx}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white text-slate-700">
                  {part.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-3 py-2 align-top">
                          {renderInlineFormatting(cell, `${keyPrefix}-td-${idx}-${rIdx}-${cIdx}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        const paragraphs = (part.content || '').split(/\n{2,}/);
        return paragraphs.map((para, pIdx) => (
          <p key={`${keyPrefix}-p-${idx}-${pIdx}`} className={paragraphClassName}>
            {renderInlineFormatting(para, `${keyPrefix}-inline-${idx}-${pIdx}`)}
          </p>
        ));
      })}
    </div>
  );
};

export const SmartNotesView: React.FC<SmartNotesViewProps> = ({
  data,
  languageInfo,
  learningModeInfo,
  isLoading = false,
  onSwitchToQuiz,
}) => {
  const articleDir =
    languageInfo.dir === 'rtl' ? 'rtl' : languageInfo.dir === 'auto' ? 'auto' : 'ltr';
  const displayLanguage =
    data.detectedLanguage || (languageInfo.code !== 'auto' ? languageInfo.nativeName : '');
  const [copied, setCopied] = useState(false);
  const [checkedItems, setCheckedItems] = useState<Record<number, boolean>>({});
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [pdfStatus, setPdfStatus] = useState<{
    type: 'success' | 'error';
    message: string;
    url?: string;
    filename?: string;
  } | null>(null);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const [printableUrl, setPrintableUrl] = useState<string | null>(null);

  const printCleanupRef = useRef<(() => void) | null>(null);
  const printableUrlRef = useRef<string | null>(null);
  const downloadBlobUrlRef = useRef<string | null>(null);

  const topicTitle = typeof data?.topicTitle === 'string' ? data.topicTitle : '';
  const sections = Array.isArray(data?.sections) ? data.sections : [];
  const keyDefinitions = Array.isArray(data?.keyDefinitions) ? data.keyDefinitions : [];
  const quickReviewChecklist = Array.isArray(data?.quickReviewChecklist)
    ? data.quickReviewChecklist
    : [];

  const isNotesReady = !isLoading && topicTitle.trim().length > 0 && sections.length > 0;

  useEffect(() => {
    return () => {
      printCleanupRef.current?.();
      if (printableUrlRef.current) {
        URL.revokeObjectURL(printableUrlRef.current);
      }
      if (downloadBlobUrlRef.current) {
        URL.revokeObjectURL(downloadBlobUrlRef.current);
      }
    };
  }, []);

  const toggleChecklistItem = (index: number) => {
    setCheckedItems((prev) => ({ ...prev, [index]: !prev[index] }));
  };

  const handleCopyNotes = async () => {
    if (!isNotesReady) return;
    const lines: string[] = [
      `# ${topicTitle}`,
      '',
      data.overview || '',
      '',
      ...sections.flatMap((section, idx) => [
        `## ${idx + 1}. ${section.heading || `Section ${idx + 1}`}`,
        section.summary || '',
        ...(Array.isArray(section.bullets) ? section.bullets : []).map((b) => `- ${b}`),
        `Example: ${section.example || ''}`,
        '',
      ]),
      '## Key Definitions',
      ...keyDefinitions.map((d) => `- ${d?.term || ''}: ${d?.definition || ''}`),
      '',
      '## Quick Review Checklist',
      ...quickReviewChecklist.map((c) => `[ ] ${c}`),
    ];

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts; fail silently
    }
  };

  const createPrintableFallbackUrl = () => {
    if (printableUrlRef.current) {
      URL.revokeObjectURL(printableUrlRef.current);
    }
    const html = buildPrintableNotesHtml(
      data,
      learningModeInfo.label,
      displayLanguage,
      articleDir,
      checkedItems
    );
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    printableUrlRef.current = url;
    setPrintableUrl(url);
  };

  const handleDownloadPdf = async () => {
    if (!isNotesReady || isGeneratingPdf) return;

    setIsGeneratingPdf(true);
    setPdfStatus(null);
    setPrintNotice(null);

    try {
      const result = await generateSmartNotesPdfBlob({
        data,
        learningModeLabel: learningModeInfo.label,
        displayLanguage,
        articleDir,
        checkedItems,
      });

      const previousUrl = downloadBlobUrlRef.current;
      const nextUrl = triggerPdfBlobDownload(result.blob, result.filename);
      downloadBlobUrlRef.current = nextUrl;

      if (previousUrl) {
        window.setTimeout(() => URL.revokeObjectURL(previousUrl), 5000);
      }

      setPdfStatus({
        type: 'success',
        message: `PDF downloaded: ${result.filename} (${result.pageCount} ${
          result.pageCount === 1 ? 'page' : 'pages'
        }).`,
        url: nextUrl,
        filename: result.filename,
      });
    } catch (err: unknown) {
      console.error('Failed to generate study notes PDF:', {
        name: err instanceof Error ? err.name : 'Error',
      });
      setPdfStatus({
        type: 'error',
        message: 'Could not generate the PDF file. Please try again.',
      });
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handlePrintToPdf = () => {
    if (!isNotesReady) {
      setPrintNotice('Please wait until the study notes finish loading before opening the print dialog.');
      return;
    }

    setPrintNotice(null);
    printCleanupRef.current?.();

    const previousTitle = document.title;
    const cleanTopic = topicTitle.trim().replace(/[\\/:*?"<>|]+/g, ' ');
    document.title = cleanTopic ? `${cleanTopic} - StudyMate AI Notes` : 'StudyMate AI Notes';

    let printEventObserved = false;
    let restored = false;

    const restoreTitle = () => {
      if (restored) return;
      restored = true;
      document.title = previousTitle;
    };

    const onBeforePrint = () => {
      printEventObserved = true;
      setPrintNotice(null);
    };

    const onAfterPrint = () => {
      printEventObserved = true;
      setPrintNotice(null);
      cleanupListeners();
      restoreTitle();
    };

    const mediaQuery =
      typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    const onMediaChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        printEventObserved = true;
      } else {
        cleanupListeners();
        restoreTitle();
      }
    };

    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', onMediaChange);
    }

    // Keep the sanitized note title active long enough for Android's Save as PDF
    // printer picker and file manager flow before restoring the app title.
    const titleRestoreTimer = window.setTimeout(() => {
      cleanupListeners();
      restoreTitle();
    }, 60000);

    let sandboxCheckTimer = 0;

    const cleanupListeners = () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', onMediaChange);
      }
      window.clearTimeout(titleRestoreTimer);
      if (sandboxCheckTimer) {
        window.clearTimeout(sandboxCheckTimer);
      }
      printCleanupRef.current = null;
    };

    printCleanupRef.current = () => {
      cleanupListeners();
      restoreTitle();
    };

    if (typeof window.print !== 'function') {
      cleanupListeners();
      restoreTitle();
      createPrintableFallbackUrl();
      setPrintNotice(
        'Direct printing is not supported in this browser view. Open the printable sheet below, then use your browser Share or Print menu and choose "Save as PDF".'
      );
      return;
    }

    const startTime = Date.now();
    try {
      // Trigger window.print() synchronously inside the click event so Android
      // Chrome, Samsung Internet, and iOS Safari retain user activation.
      window.print();
    } catch {
      cleanupListeners();
      restoreTitle();
      createPrintableFallbackUrl();
      setPrintNotice(
        'Direct printing was blocked by this browser view. Open the printable sheet below and choose "Save as PDF" in your browser print dialog.'
      );
      return;
    }

    const elapsed = Date.now() - startTime;
    const inIframe = (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

    // If embedded inside a sandboxed iframe without allow-modals, window.print() returns
    // immediately without firing beforeprint/afterprint. Provide an explicit non-popup link.
    if (inIframe && elapsed < 80 && !printEventObserved) {
      sandboxCheckTimer = window.setTimeout(() => {
        if (!printEventObserved) {
          createPrintableFallbackUrl();
          setPrintNotice(
            'Embedded preview frames can block the native print dialog. Open the printable notes in a browser tab, then select "Save as PDF" and tap Save.'
          );
        }
      }, 450);
    }
  };

  return (
    <article
      dir={articleDir}
      className="smart-notes-print-sheet space-y-7 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 lg:p-8"
    >
      {/* Print-only document attribution bar */}
      <div
        dir="ltr"
        className="print-only-flex items-center justify-between border-b border-slate-300 pb-3 text-xs text-slate-600"
      >
        <span className="font-display font-bold text-slate-900">StudyMate AI · Smart Study Notes</span>
        <span>{learningModeInfo.label}</span>
      </div>

      {/* Header & Utility Actions */}
      <header className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-start">
        <div className="space-y-2">
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500"
          >
            <span className="font-semibold text-violet-700">Smart Notes</span>
            {displayLanguage && (
              <>
                <span aria-hidden="true">·</span>
                <span>{displayLanguage}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{learningModeInfo.label}</span>
          </div>

          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
            {topicTitle}
          </h1>
          <p className="max-w-3xl text-base leading-relaxed text-slate-600">{data.overview}</p>
        </div>

        <div dir="ltr" className="no-print flex shrink-0 flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleDownloadPdf()}
            disabled={!isNotesReady || isGeneratingPdf}
            aria-label="Download study notes as PDF file"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            {isGeneratingPdf ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Generating PDF...</span>
              </>
            ) : (
              <>
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download PDF</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleCopyNotes}
            disabled={!isNotesReady}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            {copied ? (
              <>
                <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Copy Notes</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handlePrintToPdf}
            disabled={!isNotesReady}
            aria-label="Print study notes"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Print</span>
          </button>
        </div>
      </header>

      {pdfStatus && (
        <div
          dir="ltr"
          role={pdfStatus.type === 'error' ? 'alert' : 'status'}
          className={`no-print flex flex-col gap-3 rounded-xl border p-4 text-sm sm:flex-row sm:items-center sm:justify-between ${
            pdfStatus.type === 'success'
              ? 'border-emerald-200 bg-emerald-50/80 text-emerald-950'
              : 'border-rose-200 bg-rose-50/80 text-rose-950'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {pdfStatus.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
            )}
            <p className="leading-relaxed font-medium">{pdfStatus.message}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {pdfStatus.type === 'success' && pdfStatus.url && pdfStatus.filename && (
              <a
                href={pdfStatus.url}
                download={pdfStatus.filename}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Save Again</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => setPdfStatus(null)}
              aria-label="Dismiss PDF status message"
              className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                pdfStatus.type === 'success'
                  ? 'text-emerald-800 hover:bg-emerald-100'
                  : 'text-rose-800 hover:bg-rose-100'
              }`}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {printNotice && (
        <div
          dir="ltr"
          role="note"
          className="no-print flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="leading-relaxed">{printNotice}</p>
          <div className="flex shrink-0 items-center gap-2">
            {printableUrl && (
              <a
                href={printableUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-950 whitespace-nowrap"
              >
                <span>Open Printable Notes</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={() => setPrintNotice(null)}
              aria-label="Dismiss print notice"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-amber-800 hover:bg-amber-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Structured Sections */}
      <section aria-label="Revision sections" className="space-y-8">
        {sections.map((section, idx) => {
          const bullets = Array.isArray(section?.bullets) ? section.bullets : [];
          return (
          <div
            key={idx}
            className="smart-notes-section-block space-y-4 border-b border-slate-100 pb-8 last:border-b-0 last:pb-0"
          >
            <div className="flex items-baseline gap-3">
              <span
                dir="ltr"
                className="font-mono text-sm font-semibold tabular-nums text-blue-700"
              >
                {String(idx + 1).padStart(2, '0')}.
              </span>
              <h2 className="font-display text-xl font-semibold text-slate-900">
                {section?.heading || `Section ${idx + 1}`}
              </h2>
            </div>

            <NotesRichContent
              text={section?.summary || ''}
              keyPrefix={`sec-sum-${idx}`}
              paragraphClassName="max-w-3xl whitespace-pre-line text-sm leading-relaxed text-slate-600 sm:text-base"
            />

            <ul className="space-y-2 text-sm leading-relaxed text-slate-800 sm:text-base">
              {bullets.map((bullet, bIdx) => (
                <li key={bIdx} className="flex items-start gap-2.5">
                  <span
                    aria-hidden="true"
                    className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600"
                  />
                  <span>{renderInlineFormatting(bullet, `sec-${idx}-b-${bIdx}`)}</span>
                </li>
              ))}
            </ul>

            {section?.example && (
              <div className="smart-notes-example space-y-2 rounded-xl border border-violet-200/80 bg-violet-50/50 p-4 text-sm leading-relaxed text-slate-800">
                <div className="font-semibold text-violet-900">Example:</div>
                <NotesRichContent
                  text={section.example}
                  keyPrefix={`sec-ex-${idx}`}
                  paragraphClassName="whitespace-pre-line text-sm leading-relaxed text-slate-800"
                />
              </div>
            )}
          </div>
          );
        })}
      </section>

      {/* Key Definitions */}
      <section aria-labelledby="notes-definitions-heading" className="space-y-4 border-t border-slate-200 pt-8">
        <div className="flex items-center gap-2">
          <BookMarked className="h-5 w-5 text-blue-600 shrink-0" aria-hidden="true" />
          <h2 id="notes-definitions-heading" className="font-display text-xl font-semibold text-slate-900">
            Key Definitions
          </h2>
        </div>

        <dl className="smart-notes-definitions-grid grid grid-cols-1 gap-4 md:grid-cols-2">
          {keyDefinitions.map((def, idx) => (
            <div
              key={idx}
              className="smart-notes-def-card rounded-xl border border-slate-200 bg-slate-50/60 p-4"
            >
              <dt className="font-display text-sm font-bold text-slate-900 sm:text-base">
                {def.term}
              </dt>
              <dd className="mt-1.5 text-sm leading-relaxed text-slate-700">
                {def.definition}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Interactive Revision Checklist */}
      <section
        aria-labelledby="notes-checklist-heading"
        className="space-y-3 border-t border-slate-200 pt-8"
      >
        <h2 id="notes-checklist-heading" className="font-display text-lg font-semibold text-slate-900">
          Quick Revision Checklist
        </h2>
        <p className="no-print text-sm text-slate-600">
          Tick off each point once you can recall and explain it in your own words.
        </p>
        <ul className="space-y-2.5 pt-1">
          {quickReviewChecklist.map((item, idx) => {
            const checked = Boolean(checkedItems[idx]);
            return (
              <li key={idx} className="smart-notes-checklist-item">
                <button
                  type="button"
                  onClick={() => toggleChecklistItem(idx)}
                  aria-pressed={checked}
                  className={`no-print flex min-h-[44px] w-full items-start gap-3 rounded-xl border p-3.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    checked
                      ? 'border-emerald-200 bg-emerald-50/60 text-slate-700'
                      : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                      checked
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-slate-300 bg-white'
                    }`}
                  >
                    {checked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  </span>
                  <span className={`text-sm leading-relaxed sm:text-base ${checked ? 'line-through text-slate-500' : ''}`}>
                    {item}
                  </span>
                </button>

                {/* Non-interactive static checklist row rendered exclusively in print output */}
                <div className="print-only-flex items-start gap-2.5 py-1 text-slate-900">
                  <span aria-hidden="true" className="font-mono text-sm font-semibold">
                    {checked ? '[✓]' : '[ ]'}
                  </span>
                  <span className="text-sm leading-relaxed">{item}</span>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Next Action */}
      <div
        dir="ltr"
        className="no-print flex flex-col gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="text-sm text-slate-600">
          Finished revising your notes? Test your recall now.
        </p>
        <button
          type="button"
          onClick={onSwitchToQuiz}
          className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 whitespace-nowrap"
        >
          <span>Test Yourself with Quiz</span>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </article>
  );
};
