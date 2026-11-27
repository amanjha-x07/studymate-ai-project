import { jsPDF } from 'jspdf';
import type { SmartNotesResponse } from '../types/study';

export interface SmartNotesPdfInput {
  data: SmartNotesResponse;
  learningModeLabel: string;
  displayLanguage: string;
  articleDir: 'ltr' | 'rtl' | 'auto';
  checkedItems: Record<number, boolean>;
}

export interface GeneratedPdfResult {
  blob: Blob;
  filename: string;
  pageCount: number;
}

type RichBlock =
  | { type: 'subheading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'listItem'; marker: string; text: string }
  | { type: 'formula'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] };

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function isTableDividerLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|');
  return cells.length >= 2 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cleanInlineMarkdown(cell));
}

function looksLikeStandaloneFormula(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 110) return false;
  if (trimmed.startsWith('$$') && trimmed.endsWith('$$')) return true;
  if (/^[-*•]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed)) return false;
  const hasMathOp = /[=<>≤≥≠≈±∑∫√πΔθλΩ→⇒^×÷]/.test(trimmed);
  if (!hasMathOp) return false;
  const words = trimmed.split(/\s+/);
  // Treat short equation-dense lines (without long prose sentences) as formula blocks
  return words.length <= 12 && !/[.?!]\s+[A-Z]/.test(trimmed);
}

export function parseRichContentBlocks(raw: string): RichBlock[] {
  if (!raw || !raw.trim()) return [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: RichBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code or LaTeX formula block (``` or $$)
    if (trimmed.startsWith('```') || trimmed.startsWith('$$')) {
      const fence = trimmed.startsWith('$$') ? '$$' : '```';
      if (fence === '$$' && trimmed.length > 4 && trimmed.endsWith('$$')) {
        blocks.push({ type: 'formula', lines: [trimmed.slice(2, -2).trim()] });
        i += 1;
        continue;
      }
      const formulaLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        formulaLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      if (formulaLines.some((l) => l.trim().length > 0)) {
        blocks.push({ type: 'formula', lines: formulaLines });
      }
      continue;
    }

    // Markdown pipe table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableDividerLine(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        const rowCells = splitTableRow(lines[i]);
        if (rowCells.some((c) => c.length > 0)) {
          while (rowCells.length < headers.length) rowCells.push('');
          rows.push(rowCells.slice(0, headers.length));
        }
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Subheading
    const headingMatch = trimmed.match(/^#{2,4}\s+(.+)$/);
    if (headingMatch) {
      blocks.push({ type: 'subheading', text: cleanInlineMarkdown(headingMatch[1]) });
      i += 1;
      continue;
    }

    // Bullet list item
    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push({
        type: 'listItem',
        marker: '•',
        text: cleanInlineMarkdown(bulletMatch[1]),
      });
      i += 1;
      continue;
    }

    // Numbered list item
    const numMatch = trimmed.match(/^(\d+[.)])\s+(.+)$/);
    if (numMatch) {
      blocks.push({
        type: 'listItem',
        marker: numMatch[1],
        text: cleanInlineMarkdown(numMatch[2]),
      });
      i += 1;
      continue;
    }

    // Standalone formula line
    if (looksLikeStandaloneFormula(trimmed)) {
      blocks.push({ type: 'formula', lines: [cleanInlineMarkdown(trimmed)] });
      i += 1;
      continue;
    }

    // Paragraph (combine adjacent prose lines)
    const paraLines: string[] = [cleanInlineMarkdown(trimmed)];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        next.startsWith('```') ||
        next.startsWith('$$') ||
        /^#{2,4}\s+/.test(next) ||
        /^[-*•]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        looksLikeStandaloneFormula(next) ||
        (next.includes('|') && i + 1 < lines.length && isTableDividerLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cleanInlineMarkdown(next));
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

export function buildSmartNotesPdfFilename(topicTitle: string): string {
  const cleaned = (topicTitle || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);

  return cleaned ? `${cleaned}-StudyMate-Notes.pdf` : 'StudyMate-AI-Notes.pdf';
}

function collectAllNotesText(input: SmartNotesPdfInput): string {
  const { data, learningModeLabel, displayLanguage } = input;
  const parts: string[] = [
    data.topicTitle || '',
    data.overview || '',
    learningModeLabel,
    displayLanguage,
  ];
  for (const s of data.sections || []) {
    parts.push(s.heading || '', s.summary || '', s.example || '', ...(s.bullets || []));
  }
  for (const d of data.keyDefinitions || []) {
    parts.push(d.term || '', d.definition || '');
  }
  for (const c of data.quickReviewChecklist || []) {
    parts.push(c || '');
  }
  return parts.join('\n');
}

function needsCanvasUnicodeEngine(
  allText: string,
  articleDir: 'ltr' | 'rtl' | 'auto'
): boolean {
  if (articleDir === 'rtl') return true;
  // Standard PDF WinAnsi fonts only reliably encode basic ASCII & Latin-1.
  // Any non-Latin script (Hindi, Arabic, CJK, Bengali, Tamil, etc.) or Unicode
  // math symbols (√, π, ∑, ∫, ≤, ≥, ≠, →) use the browser Canvas 2D shaper.
  return /[^\u0009\u000A\u000D\u0020-\u007E\u00A0-\u00FF]/.test(allText);
}

/**
 * Pure Vector jsPDF Engine (for Latin-1 / English notes):
 * Generates tiny, crisp, selectable-text PDF documents with structured
 * headings, paragraphs, bullet lists, formula blocks, and tables.
 */
function renderVectorPdf(input: SmartNotesPdfInput): jsPDF {
  const { data, learningModeLabel, displayLanguage, checkedItems } = input;
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 15;
  const marginTop = 16;
  const marginBottom = 18;
  const contentWidth = pageWidth - marginX * 2;
  const bottomLimit = pageHeight - marginBottom;

  let y = marginTop;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > bottomLimit) {
      doc.addPage();
      y = marginTop;
    }
  };

  const drawTextLines = (
    lines: string[],
    x: number,
    lineHeightMm: number,
    color: [number, number, number] = [30, 41, 59]
  ) => {
    doc.setTextColor(...color);
    for (const line of lines) {
      ensureSpace(lineHeightMm);
      doc.text(line, x, y);
      y += lineHeightMm;
    }
  };

  const renderTable = (headers: string[], rows: string[][]) => {
    if (headers.length === 0) return;
    const colCount = headers.length;
    const colWidth = contentWidth / colCount;
    const cellPadX = 2.5;
    const cellPadY = 2.2;
    const lineH = 4.4;

    const computeRowHeight = (cells: string[], isHeader: boolean) => {
      doc.setFont('helvetica', isHeader ? 'bold' : 'normal');
      doc.setFontSize(isHeader ? 9.5 : 9);
      let maxLines = 1;
      for (const cell of cells) {
        const wrapped = doc.splitTextToSize(cell || ' ', colWidth - cellPadX * 2);
        maxLines = Math.max(maxLines, wrapped.length);
      }
      return maxLines * lineH + cellPadY * 2;
    };

    const drawRow = (cells: string[], isHeader: boolean) => {
      const rowH = computeRowHeight(cells, isHeader);
      ensureSpace(rowH + 1);
      doc.setFont('helvetica', isHeader ? 'bold' : 'normal');
      doc.setFontSize(isHeader ? 9.5 : 9);

      for (let c = 0; c < colCount; c += 1) {
        const cellX = marginX + c * colWidth;
        doc.setDrawColor(203, 213, 225);
        if (isHeader) {
          doc.setFillColor(241, 245, 249);
          doc.rect(cellX, y, colWidth, rowH, 'FD');
          doc.setTextColor(15, 23, 42);
        } else {
          doc.setFillColor(255, 255, 255);
          doc.rect(cellX, y, colWidth, rowH, 'FD');
          doc.setTextColor(51, 65, 85);
        }
        const wrapped = doc.splitTextToSize(cells[c] || '', colWidth - cellPadX * 2);
        let textY = y + cellPadY + 3.2;
        for (const wLine of wrapped) {
          doc.text(wLine, cellX + cellPadX, textY);
          textY += lineH;
        }
      }
      y += rowH;
    };

    ensureSpace(16);
    drawRow(headers, true);
    for (const row of rows) {
      if (y + computeRowHeight(row, false) > bottomLimit) {
        doc.addPage();
        y = marginTop;
        drawRow(headers, true);
      }
      drawRow(row, false);
    }
    y += 4;
  };

  const renderBlocks = (blocks: RichBlock[], indentMm = 0) => {
    const availW = contentWidth - indentMm;
    const baseX = marginX + indentMm;

    for (const block of blocks) {
      if (block.type === 'subheading') {
        ensureSpace(9);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        const lines = doc.splitTextToSize(block.text, availW);
        drawTextLines(lines, baseX, 5.4, [15, 23, 42]);
        y += 1.5;
      } else if (block.type === 'paragraph') {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        const lines = doc.splitTextToSize(block.text, availW);
        drawTextLines(lines, baseX, 4.9, [51, 65, 85]);
        y += 2.5;
      } else if (block.type === 'listItem') {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        const markerW = 5.5;
        const lines = doc.splitTextToSize(block.text, availW - markerW);
        const blockH = lines.length * 4.9 + 1;
        ensureSpace(Math.min(blockH, 12));
        doc.setTextColor(37, 99, 235);
        doc.setFont('helvetica', 'bold');
        doc.text(block.marker === '•' ? '-' : block.marker, baseX, y);
        doc.setFont('helvetica', 'normal');
        drawTextLines(lines, baseX + markerW, 4.9, [30, 41, 59]);
        y += 1.2;
      } else if (block.type === 'formula') {
        doc.setFont('courier', 'bold');
        doc.setFontSize(9.5);
        const wrappedLines: string[] = [];
        for (const fl of block.lines) {
          const split = doc.splitTextToSize(fl || ' ', availW - 8);
          wrappedLines.push(...split);
        }
        const boxH = Math.max(10, wrappedLines.length * 4.8 + 5);
        ensureSpace(boxH + 2);
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(baseX, y - 3.5, availW, boxH, 1.8, 1.8, 'FD');
        doc.setTextColor(15, 23, 42);
        let fy = y + 0.8;
        for (const wl of wrappedLines) {
          doc.text(wl, baseX + 4, fy);
          fy += 4.8;
        }
        y = y - 3.5 + boxH + 3.5;
      } else if (block.type === 'table') {
        renderTable(block.headers, block.rows);
      }
    }
  };

  // Document Header Bar
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(109, 40, 217);
  doc.text('STUDYMATE AI  ·  SMART STUDY NOTES', marginX, y);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 116, 139);
  const metaRight = [displayLanguage, learningModeLabel].filter(Boolean).join('  ·  ');
  if (metaRight) {
    doc.text(metaRight, pageWidth - marginX, y, { align: 'right' });
  }
  y += 3.5;
  doc.setDrawColor(226, 232, 240);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 7;

  // Title & Overview
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  const titleLines = doc.splitTextToSize(data.topicTitle || 'Study Notes', contentWidth);
  drawTextLines(titleLines, marginX, 7.6, [15, 23, 42]);
  y += 2;

  if (data.overview) {
    renderBlocks(parseRichContentBlocks(data.overview));
  }

  doc.setDrawColor(203, 213, 225);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 7;

  // Sections
  (data.sections || []).forEach((section, idx) => {
    ensureSpace(18);
    const numStr = `${String(idx + 1).padStart(2, '0')}.`;
    doc.setFont('courier', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(29, 78, 216);
    doc.text(numStr, marginX, y);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    const headingLines = doc.splitTextToSize(section.heading || '', contentWidth - 11);
    drawTextLines(headingLines, marginX + 10.5, 5.8, [15, 23, 42]);
    y += 1.5;

    if (section.summary) {
      renderBlocks(parseRichContentBlocks(section.summary));
    }

    if (Array.isArray(section.bullets) && section.bullets.length > 0) {
      for (const bullet of section.bullets) {
        const cleaned = cleanInlineMarkdown(bullet);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        const lines = doc.splitTextToSize(cleaned, contentWidth - 7);
        ensureSpace(Math.min(lines.length * 4.9 + 2, 14));
        doc.setFillColor(37, 99, 235);
        doc.circle(marginX + 2.2, y - 1.2, 0.9, 'F');
        drawTextLines(lines, marginX + 6, 4.9, [30, 41, 59]);
        y += 1.5;
      }
      y += 1.5;
    }

    if (section.example) {
      const exampleBlocks = parseRichContentBlocks(section.example);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      const plainPreview = cleanInlineMarkdown(section.example);
      const previewLines = doc.splitTextToSize(`Example: ${plainPreview}`, contentWidth - 8);
      if (exampleBlocks.every((b) => b.type === 'paragraph')) {
        const boxH = previewLines.length * 4.7 + 6;
        ensureSpace(boxH + 3);
        doc.setFillColor(245, 243, 255);
        doc.setDrawColor(221, 214, 254);
        doc.roundedRect(marginX, y - 3.5, contentWidth, boxH, 2, 2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(76, 29, 149);
        doc.text('Example:', marginX + 4, y + 0.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(30, 41, 59);
        const bodyLines = doc.splitTextToSize(plainPreview, contentWidth - 8);
        let ey = y + 5.2;
        for (const line of bodyLines) {
          doc.text(line, marginX + 4, ey);
          ey += 4.7;
        }
        y = y - 3.5 + boxH + 4;
      } else {
        ensureSpace(10);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.setTextColor(76, 29, 149);
        doc.text('Example:', marginX, y);
        y += 5;
        renderBlocks(exampleBlocks, 3);
      }
    }

    if (idx < (data.sections || []).length - 1) {
      y += 2;
      doc.setDrawColor(226, 232, 240);
      doc.line(marginX, y, pageWidth - marginX, y);
      y += 7;
    }
  });

  // Key Definitions (rendered cleanly as a structured two-column table)
  if (Array.isArray(data.keyDefinitions) && data.keyDefinitions.length > 0) {
    y += 4;
    ensureSpace(22);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text('Key Definitions', marginX, y);
    y += 6;

    const termColW = 54;
    const defColW = contentWidth - termColW;
    const padX = 2.5;
    const padY = 2.3;
    const lineH = 4.6;

    const drawDefHeader = () => {
      ensureSpace(10);
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.rect(marginX, y, termColW, 7.5, 'FD');
      doc.rect(marginX + termColW, y, defColW, 7.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text('Term', marginX + padX, y + 5);
      doc.text('Definition', marginX + termColW + padX, y + 5);
      y += 7.5;
    };

    drawDefHeader();

    for (const def of data.keyDefinitions) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      const termLines = doc.splitTextToSize(def.term || '', termColW - padX * 2);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      const defLines = doc.splitTextToSize(def.definition || '', defColW - padX * 2);
      const rowH = Math.max(termLines.length, defLines.length) * lineH + padY * 2;

      if (y + rowH > bottomLimit) {
        doc.addPage();
        y = marginTop;
        drawDefHeader();
      }

      doc.setDrawColor(203, 213, 225);
      doc.setFillColor(248, 250, 252);
      doc.rect(marginX, y, termColW, rowH, 'FD');
      doc.setFillColor(255, 255, 255);
      doc.rect(marginX + termColW, y, defColW, rowH, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      let ty = y + padY + 3.2;
      for (const tl of termLines) {
        doc.text(tl, marginX + padX, ty);
        ty += lineH;
      }

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      let dy = y + padY + 3.2;
      for (const dl of defLines) {
        doc.text(dl, marginX + termColW + padX, dy);
        dy += lineH;
      }

      y += rowH;
    }
    y += 5;
  }

  // Quick Revision Checklist
  if (Array.isArray(data.quickReviewChecklist) && data.quickReviewChecklist.length > 0) {
    ensureSpace(18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text('Quick Revision Checklist', marginX, y);
    y += 6;

    data.quickReviewChecklist.forEach((item, idx) => {
      const checked = Boolean(checkedItems[idx]);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      const lines = doc.splitTextToSize(item, contentWidth - 9);
      const itemH = lines.length * 4.9 + 2;
      ensureSpace(itemH);

      doc.setDrawColor(checked ? 5 : 148, checked ? 150 : 163, checked ? 105 : 184);
      if (checked) {
        doc.setFillColor(5, 150, 105);
        doc.roundedRect(marginX, y - 3.2, 4, 4, 0.7, 0.7, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(255, 255, 255);
        doc.text('v', marginX + 1.2, y - 0.3);
      } else {
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(marginX, y - 3.2, 4, 4, 0.7, 0.7, 'FD');
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      drawTextLines(lines, marginX + 6.5, 4.9, checked ? [100, 116, 139] : [30, 41, 59]);
      y += 1.5;
    });
  }

  // Page Footers
  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, pageHeight - 12, pageWidth - marginX, pageHeight - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('StudyMate AI', marginX, pageHeight - 7.5);
    doc.text(`Page ${p} of ${pageCount}`, pageWidth - marginX, pageHeight - 7.5, {
      align: 'right',
    });
  }

  return doc;
}

/**
 * Unicode & RTL-Safe Paginated Canvas-to-jsPDF Engine:
 * Uses the browser's native Canvas 2D font shaping so Hindi, Arabic RTL,
 * Bengali, Tamil, CJK, and math glyphs (√, π, ∑, ∫, ≤, ≥, →) render crisply
 * across A4 pages without cutting lines or exceeding mobile canvas limits.
 */
function renderUnicodeCanvasPdf(input: SmartNotesPdfInput): jsPDF {
  const { data, learningModeLabel, displayLanguage, articleDir, checkedItems } = input;
  const isRtl = articleDir === 'rtl';

  const logicalW = 794;
  const logicalH = 1123;
  const scale = 2; // 1588x2246 per page — well within Android WebGL/Canvas limits
  const marginX = 56;
  const marginTop = 60;
  const marginBottom = 64;
  const contentW = logicalW - marginX * 2;
  const bottomLimit = logicalH - marginBottom;

  const fontSans = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const fontMono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidthMm = doc.internal.pageSize.getWidth();
  const pageHeightMm = doc.internal.pageSize.getHeight();

  const canvas = document.createElement('canvas');
  canvas.width = logicalW * scale;
  canvas.height = logicalH * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return renderVectorPdf(input);
  }

  let pageNumber = 1;
  let y = marginTop;

  const initPage = () => {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, logicalW, logicalH);
    y = marginTop;
  };

  const commitCurrentPage = (addNext: boolean) => {
    // Draw footer
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(marginX, logicalH - 42);
    ctx.lineTo(logicalW - marginX, logicalH - 42);
    ctx.stroke();

    ctx.font = `400 11px ${fontSans}`;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';
    ctx.direction = 'ltr';
    ctx.fillText('StudyMate AI', marginX, logicalH - 25);
    ctx.textAlign = 'right';
    ctx.fillText(`Page ${pageNumber}`, logicalW - marginX, logicalH - 25);
    ctx.textAlign = 'left';

    const imgData = canvas.toDataURL('image/jpeg', 0.92);
    if (pageNumber > 1) {
      doc.addPage();
    }
    doc.addImage(imgData, 'JPEG', 0, 0, pageWidthMm, pageHeightMm, undefined, 'FAST');

    if (addNext) {
      pageNumber += 1;
      initPage();
    }
  };

  const ensureSpace = (neededPx: number) => {
    if (y + neededPx > bottomLimit) {
      commitCurrentPage(true);
    }
  };

  const wrapCanvasText = (text: string, maxWidth: number, font: string): string[] => {
    ctx.font = font;
    const words = (text || '').split(/\s+/).filter(Boolean);
    if (words.length === 0) return [''];
    const lines: string[] = [];
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        if (ctx.measureText(word).width <= maxWidth) {
          current = word;
        } else {
          // Break oversized token cleanly
          let chunk = '';
          for (const ch of Array.from(word)) {
            if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  const drawTextLines = (
    lines: string[],
    x: number,
    lineHeight: number,
    font: string,
    color: string,
    alignRight = false
  ) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.direction = isRtl ? 'rtl' : 'ltr';
    ctx.textAlign = alignRight ? 'right' : 'left';
    for (const line of lines) {
      ensureSpace(lineHeight);
      ctx.fillText(line, x, y);
      y += lineHeight;
    }
    ctx.direction = 'ltr';
    ctx.textAlign = 'left';
  };

  const drawRoundedRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    radius: number,
    fill: string,
    stroke: string
  ) => {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(rx, ry, rw, rh, radius);
    } else {
      ctx.rect(rx, ry, rw, rh);
    }
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  const drawTable = (headers: string[], rows: string[][]) => {
    if (headers.length === 0) return;
    const colCount = headers.length;
    const colW = contentW / colCount;
    const padX = 10;
    const padY = 8;
    const lineH = 17;

    const getRowLayout = (cells: string[], isHeader: boolean) => {
      const font = isHeader ? `700 13px ${fontSans}` : `400 12.5px ${fontSans}`;
      const wrappedCols = cells.map((c) => wrapCanvasText(c || '', colW - padX * 2, font));
      const maxLines = Math.max(1, ...wrappedCols.map((w) => w.length));
      return { wrappedCols, height: maxLines * lineH + padY * 2, font };
    };

    const drawRow = (cells: string[], isHeader: boolean) => {
      const { wrappedCols, height, font } = getRowLayout(cells, isHeader);
      ensureSpace(height + 2);
      for (let c = 0; c < colCount; c += 1) {
        const cx = marginX + c * colW;
        ctx.fillStyle = isHeader ? '#f1f5f9' : '#ffffff';
        ctx.fillRect(cx, y, colW, height);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.strokeRect(cx, y, colW, height);

        ctx.font = font;
        ctx.fillStyle = isHeader ? '#0f172a' : '#334155';
        ctx.direction = isRtl ? 'rtl' : 'ltr';
        ctx.textAlign = isRtl ? 'right' : 'left';
        let ty = y + padY + 12;
        for (const wl of wrappedCols[c]) {
          ctx.fillText(wl, isRtl ? cx + colW - padX : cx + padX, ty);
          ty += lineH;
        }
      }
      ctx.direction = 'ltr';
      ctx.textAlign = 'left';
      y += height;
    };

    ensureSpace(56);
    drawRow(headers, true);
    for (const row of rows) {
      const layout = getRowLayout(row, false);
      if (y + layout.height > bottomLimit) {
        commitCurrentPage(true);
        drawRow(headers, true);
      }
      drawRow(row, false);
    }
    y += 14;
  };

  const renderBlocks = (blocks: RichBlock[], indentPx = 0) => {
    const availW = contentW - indentPx;
    const textX = isRtl ? logicalW - marginX - indentPx : marginX + indentPx;

    for (const block of blocks) {
      if (block.type === 'subheading') {
        const font = `700 15px ${fontSans}`;
        const lines = wrapCanvasText(block.text, availW, font);
        ensureSpace(26);
        drawTextLines(lines, textX, 20, font, '#0f172a', isRtl);
        y += 6;
      } else if (block.type === 'paragraph') {
        const font = `400 14px ${fontSans}`;
        const lines = wrapCanvasText(block.text, availW, font);
        drawTextLines(lines, textX, 20, font, '#334155', isRtl);
        y += 10;
      } else if (block.type === 'listItem') {
        const font = `400 14px ${fontSans}`;
        const markerGap = 20;
        const lines = wrapCanvasText(block.text, availW - markerGap, font);
        ensureSpace(Math.min(lines.length * 20 + 6, 44));
        ctx.font = `700 14px ${fontSans}`;
        ctx.fillStyle = '#2563eb';
        ctx.textAlign = isRtl ? 'right' : 'left';
        ctx.fillText(block.marker, textX, y);
        const itemX = isRtl ? textX - markerGap : textX + markerGap;
        drawTextLines(lines, itemX, 20, font, '#1e293b', isRtl);
        y += 6;
      } else if (block.type === 'formula') {
        const font = `600 13.5px ${fontMono}`;
        const wrapped: string[] = [];
        for (const fl of block.lines) {
          wrapped.push(...wrapCanvasText(fl || ' ', availW - 28, font));
        }
        const boxH = Math.max(34, wrapped.length * 19 + 18);
        ensureSpace(boxH + 8);
        const boxX = marginX + indentPx;
        drawRoundedRect(boxX, y - 14, availW, boxH, 8, '#f8fafc', '#cbd5e1');
        ctx.font = font;
        ctx.fillStyle = '#0f172a';
        ctx.textAlign = 'left';
        let fy = y + 4;
        for (const wl of wrapped) {
          ctx.fillText(wl, boxX + 14, fy);
          fy += 19;
        }
        y = y - 14 + boxH + 14;
      } else if (block.type === 'table') {
        drawTable(block.headers, block.rows);
      }
    }
  };

  initPage();

  // Attribution Bar
  ctx.font = `700 11.5px ${fontSans}`;
  ctx.fillStyle = '#6d28d9';
  ctx.textAlign = 'left';
  ctx.fillText('STUDYMATE AI  ·  SMART STUDY NOTES', marginX, y);
  const metaRight = [displayLanguage, learningModeLabel].filter(Boolean).join('  ·  ');
  if (metaRight) {
    ctx.font = `400 11.5px ${fontSans}`;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.fillText(metaRight, logicalW - marginX, y);
    ctx.textAlign = 'left';
  }
  y += 12;
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginX, y);
  ctx.lineTo(logicalW - marginX, y);
  ctx.stroke();
  y += 28;

  // Topic Title
  const titleFont = `700 26px ${fontSans}`;
  const titleLines = wrapCanvasText(data.topicTitle || 'Study Notes', contentW, titleFont);
  drawTextLines(titleLines, isRtl ? logicalW - marginX : marginX, 32, titleFont, '#0f172a', isRtl);
  y += 8;

  if (data.overview) {
    renderBlocks(parseRichContentBlocks(data.overview));
  }

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(marginX, y);
  ctx.lineTo(logicalW - marginX, y);
  ctx.stroke();
  y += 26;

  // Sections
  (data.sections || []).forEach((section, idx) => {
    const headingFont = `700 18px ${fontSans}`;
    const headingLines = wrapCanvasText(section.heading || '', contentW - 38, headingFont);
    ensureSpace(46);

    ctx.font = `700 15px ${fontMono}`;
    ctx.fillStyle = '#1d4ed8';
    ctx.textAlign = 'left';
    ctx.fillText(`${String(idx + 1).padStart(2, '0')}.`, marginX, y);

    drawTextLines(
      headingLines,
      isRtl ? logicalW - marginX : marginX + 36,
      24,
      headingFont,
      '#0f172a',
      isRtl
    );
    y += 6;

    if (section.summary) {
      renderBlocks(parseRichContentBlocks(section.summary));
    }

    if (Array.isArray(section.bullets) && section.bullets.length > 0) {
      const bFont = `400 14px ${fontSans}`;
      for (const bullet of section.bullets) {
        const lines = wrapCanvasText(cleanInlineMarkdown(bullet), contentW - 24, bFont);
        ensureSpace(Math.min(lines.length * 20 + 6, 44));
        ctx.fillStyle = '#2563eb';
        ctx.beginPath();
        ctx.arc(isRtl ? logicalW - marginX - 6 : marginX + 6, y - 5, 3, 0, Math.PI * 2);
        ctx.fill();
        drawTextLines(
          lines,
          isRtl ? logicalW - marginX - 20 : marginX + 20,
          20,
          bFont,
          '#1e293b',
          isRtl
        );
        y += 6;
      }
      y += 6;
    }

    if (section.example) {
      const exampleBlocks = parseRichContentBlocks(section.example);
      if (exampleBlocks.every((b) => b.type === 'paragraph')) {
        const eFont = `400 13.5px ${fontSans}`;
        const cleaned = cleanInlineMarkdown(section.example);
        const bodyLines = wrapCanvasText(cleaned, contentW - 28, eFont);
        const boxH = bodyLines.length * 19 + 38;
        ensureSpace(boxH + 10);
        drawRoundedRect(marginX, y - 14, contentW, boxH, 10, '#f5f3ff', '#ddd6fe');
        ctx.font = `700 13.5px ${fontSans}`;
        ctx.fillStyle = '#4c1d95';
        ctx.textAlign = 'left';
        ctx.fillText('Example:', marginX + 14, y + 4);
        ctx.font = eFont;
        ctx.fillStyle = '#1e293b';
        ctx.direction = isRtl ? 'rtl' : 'ltr';
        ctx.textAlign = isRtl ? 'right' : 'left';
        let ey = y + 25;
        for (const bl of bodyLines) {
          ctx.fillText(bl, isRtl ? logicalW - marginX - 14 : marginX + 14, ey);
          ey += 19;
        }
        ctx.direction = 'ltr';
        ctx.textAlign = 'left';
        y = y - 14 + boxH + 14;
      } else {
        ensureSpace(28);
        ctx.font = `700 14px ${fontSans}`;
        ctx.fillStyle = '#4c1d95';
        ctx.fillText('Example:', marginX, y);
        y += 20;
        renderBlocks(exampleBlocks, 12);
      }
    }

    if (idx < (data.sections || []).length - 1) {
      y += 6;
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(marginX, y);
      ctx.lineTo(logicalW - marginX, y);
      ctx.stroke();
      y += 24;
    }
  });

  // Key Definitions Table
  if (Array.isArray(data.keyDefinitions) && data.keyDefinitions.length > 0) {
    y += 14;
    ensureSpace(64);
    ctx.font = `700 18px ${fontSans}`;
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'left';
    ctx.fillText('Key Definitions', marginX, y);
    y += 20;

    drawTable(
      ['Term', 'Definition'],
      data.keyDefinitions.map((d) => [d.term || '', d.definition || ''])
    );
  }

  // Quick Revision Checklist
  if (Array.isArray(data.quickReviewChecklist) && data.quickReviewChecklist.length > 0) {
    ensureSpace(54);
    ctx.font = `700 18px ${fontSans}`;
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'left';
    ctx.fillText('Quick Revision Checklist', marginX, y);
    y += 22;

    const cFont = `400 14px ${fontSans}`;
    data.quickReviewChecklist.forEach((item, idx) => {
      const checked = Boolean(checkedItems[idx]);
      const lines = wrapCanvasText(item, contentW - 30, cFont);
      ensureSpace(lines.length * 20 + 8);
      drawRoundedRect(
        marginX,
        y - 12,
        15,
        15,
        3,
        checked ? '#059669' : '#ffffff',
        checked ? '#059669' : '#94a3b8'
      );
      if (checked) {
        ctx.font = `700 11px ${fontSans}`;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText('✓', marginX + 7.5, y - 0.5);
        ctx.textAlign = 'left';
      }
      drawTextLines(
        lines,
        isRtl ? logicalW - marginX - 24 : marginX + 24,
        20,
        cFont,
        checked ? '#64748b' : '#1e293b',
        isRtl
      );
      y += 6;
    });
  }

  commitCurrentPage(false);
  return doc;
}

export async function generateSmartNotesPdfBlob(
  input: SmartNotesPdfInput
): Promise<GeneratedPdfResult> {
  const filename = buildSmartNotesPdfFilename(input.data.topicTitle);
  const allText = collectAllNotesText(input);
  const useUnicodeCanvas = needsCanvasUnicodeEngine(allText, input.articleDir);

  // Yield one macrotask so React can paint the loading state before synchronous PDF work runs.
  await new Promise<void>((resolve) => window.setTimeout(resolve, 20));

  const doc = useUnicodeCanvas ? renderUnicodeCanvasPdf(input) : renderVectorPdf(input);
  const blob = doc.output('blob');
  return {
    blob,
    filename,
    pageCount: doc.getNumberOfPages(),
  };
}

export function triggerPdfBlobDownload(blob: Blob, filename: string): string {
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  return blobUrl;
}
