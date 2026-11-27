import { all, createLowlight } from 'lowlight';
import type { Element, Root, RootContent } from 'hast';

const lowlight = createLowlight(all);

const LANGUAGE_ALIASES: Record<string, string> = {
  py: 'python',
  python3: 'python',
  py3: 'python',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  'h++': 'cpp',
  h: 'c',
  'c#': 'csharp',
  cs: 'csharp',
  'f#': 'fsharp',
  fs: 'fsharp',
  sh: 'bash',
  zsh: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  ps: 'powershell',
  ps1: 'powershell',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  xhtml: 'xml',
  yml: 'yaml',
  rb: 'ruby',
  rs: 'rust',
  kt: 'kotlin',
  kts: 'kotlin',
  golang: 'go',
  objc: 'objectivec',
  'objective-c': 'objectivec',
  md: 'markdown',
  asm: 'x86asm',
  nasm: 'x86asm',
  psql: 'sql',
  mysql: 'sql',
  postgresql: 'sql',
  sqlite: 'sql',
  plsql: 'sql',
  tsql: 'sql',
  txt: 'plaintext',
  text: 'plaintext',
  plain: 'plaintext',
};

const DISPLAY_NAMES: Record<string, string> = {
  python: 'Python',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  java: 'Java',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  fsharp: 'F#',
  go: 'Go',
  rust: 'Rust',
  ruby: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  kotlin: 'Kotlin',
  dart: 'Dart',
  scala: 'Scala',
  sql: 'SQL',
  bash: 'Bash',
  powershell: 'PowerShell',
  xml: 'HTML / XML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  json: 'JSON',
  yaml: 'YAML',
  r: 'R',
  matlab: 'MATLAB',
  perl: 'Perl',
  lua: 'Lua',
  haskell: 'Haskell',
  elixir: 'Elixir',
  clojure: 'Clojure',
  fortran: 'Fortran',
  objectivec: 'Objective-C',
  x86asm: 'Assembly',
  dockerfile: 'Dockerfile',
  graphql: 'GraphQL',
  markdown: 'Markdown',
  plaintext: 'Code',
  code: 'Code',
};

export function normalizeLanguageTag(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw.trim().toLowerCase().replace(/^language-/, '');
  if (!cleaned) return '';
  return LANGUAGE_ALIASES[cleaned] ?? cleaned;
}

export function getLanguageDisplayName(rawLang?: string, rawInfo?: string): string {
  const rawLower = (rawInfo || rawLang || '').trim().toLowerCase();
  if (rawLower === 'html' || rawLower === 'htm') return 'HTML';
  if (rawLower === 'jsx') return 'JSX';
  if (rawLower === 'tsx') return 'TSX';
  const normalized = normalizeLanguageTag(rawLang || rawInfo);
  if (!normalized) return 'Code';
  if (DISPLAY_NAMES[normalized]) return DISPLAY_NAMES[normalized];
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

export interface ContentSegment {
  type: 'text' | 'code';
  content: string;
  language?: string;
  displayLanguage?: string;
}

/**
 * Splits text into narrative/math segments and fenced code block segments using a
 * CommonMark-compatible line scanner so languages like `c++`, `c#`, `\r\n`, and
 * nested backticks inside code strings never corrupt boundaries or whitespace.
 */
export function segmentFencedContent(raw: string): ContentSegment[] {
  if (!raw) return [];
  const normalized = raw.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const segments: ContentSegment[] = [];

  let textBuffer: string[] = [];
  let inFence = false;
  let fenceChar = '`';
  let fenceLen = 3;
  let rawFenceLang = '';
  let codeBuffer: string[] = [];

  const flushText = () => {
    if (textBuffer.length === 0) return;
    const joined = textBuffer.join('\n');
    if (joined.trim().length > 0) {
      segments.push({ type: 'text', content: joined });
    }
    textBuffer = [];
  };

  const flushCode = () => {
    const joined = codeBuffer.join('\n');
    const normalizedLang = normalizeLanguageTag(rawFenceLang);
    segments.push({
      type: 'code',
      content: joined,
      language: normalizedLang || undefined,
      displayLanguage: getLanguageDisplayName(normalizedLang, rawFenceLang),
    });
    codeBuffer = [];
    rawFenceLang = '';
  };

  for (const line of lines) {
    if (!inFence) {
      const openMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2].trim();
        // CommonMark rule: backtick fence info strings cannot contain backticks
        if (!(marker[0] === '`' && info.includes('`'))) {
          flushText();
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          rawFenceLang = info.split(/\s+/)[0] ?? '';
          continue;
        }
      }
      textBuffer.push(line);
    } else {
      const closePattern = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closePattern.test(line)) {
        flushCode();
        inFence = false;
        continue;
      }
      codeBuffer.push(line);
    }
  }

  if (inFence) {
    flushCode();
  }
  flushText();

  return segments;
}

export function inferProgrammingLanguage(code: string, subjectHint?: string): string {
  const hintNorm = normalizeLanguageTag(subjectHint);

  if (
    /^\s*(?:#include\s*[<"]|std::|cout\s*<<|cin\s*>>|using\s+namespace\s+std\b)/m.test(code) ||
    /\b(?:vector|unordered_map|unordered_set|string)\s*</.test(code)
  ) {
    return /\b(?:std::|cout|cin|vector<|iostream|nullptr|class\s+\w+|using\s+namespace)\b/.test(code)
      ? 'cpp'
      : 'c';
  }
  if (
    /^\s*(?:import\s+java\.|package\s+[\w.]+;|public\s+(?:class|interface|enum)\s+\w+)/m.test(code) ||
    /\bSystem\.out\.(?:print|println|printf)\s*\(/.test(code) ||
    /\bpublic\s+static\s+void\s+main\s*\(/.test(code)
  ) {
    return 'java';
  }
  if (
    /^\s*(?:using\s+System\b|namespace\s+\w+)/m.test(code) ||
    /\bConsole\.Write(?:Line)?\s*\(/.test(code)
  ) {
    return 'csharp';
  }
  if (
    /^\s*(?:async\s+)?def\s+\w+\s*\([^)]*\)\s*(?:->\s*[^:]+)?:/m.test(code) ||
    /^\s*(?:from\s+[\w.]+\s+import\s+|if\s+__name__\s*==\s*['"]__main__['"]\s*:|elif\s+)/m.test(
      code
    ) ||
    (/(?:^\s*#.*$|\bprint\s*\(|\brange\s*\()/m.test(code) &&
      !/[;{}]/.test(code) &&
      /:\s*(?:#.*)?$/m.test(code))
  ) {
    return 'python';
  }
  if (
    /\bconsole\.(?:log|warn|error|info)\s*\(/.test(code) ||
    /^\s*(?:export\s+(?:default\s+)?(?:function|const|class|interface|type)\b|interface\s+\w+\s*\{)/m.test(
      code
    ) ||
    /^\s*(?:const|let|var)\s+[a-zA-Z_$][\w$]*\s*=/.test(code) ||
    /=>\s*\{/.test(code)
  ) {
    return /\b(?:interface\s+\w+|type\s+\w+\s*=|:\s*(?:string|number|boolean|void|any|unknown)\b)/.test(
      code
    )
      ? 'typescript'
      : 'javascript';
  }
  if (
    /^\s*(?:package\s+main\b|func\s+\w+\s*\()/m.test(code) ||
    /\bfmt\.Print(?:ln|f)?\s*\(/.test(code) ||
    /:=\s*/.test(code)
  ) {
    return 'go';
  }
  if (
    /^\s*(?:pub\s+)?fn\s+\w+\s*\(/m.test(code) ||
    /\blet\s+mut\s+/.test(code) ||
    /\bprintln!\s*\(/.test(code)
  ) {
    return 'rust';
  }
  if (/^\s*<\?php/m.test(code) || /^\s*\$[a-zA-Z_]\w*\s*=/m.test(code)) {
    return 'php';
  }
  if (
    /^\s*fun\s+\w+\s*\(/m.test(code) ||
    /^\s*(?:val|var)\s+\w+\s*(?::\s*\w+)?\s*=/m.test(code)
  ) {
    return 'kotlin';
  }
  if (/^\s*guard\s+let\b/m.test(code) || /\bfunc\s+\w+\s*\([^)]*\)\s*->/.test(code)) {
    return 'swift';
  }
  if (
    /^\s*(?:SELECT\b[\s\S]+\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|CREATE\s+TABLE\b)/im.test(
      code
    )
  ) {
    return 'sql';
  }
  if (/^\s*#!\/(?:usr\/)?bin\/(?:ba)?sh/m.test(code)) {
    return 'bash';
  }
  if (
    /^\s*<(?:!DOCTYPE|html|head|body|div|span|section|script|style|form|input|table|ul|li|p|h[1-6])\b[^>]*>/im.test(
      code
    )
  ) {
    return 'xml';
  }
  if (/^\s*[.#]?[a-zA-Z_-][\w-]*\s*\{\s*[a-zA-Z-]+\s*:/m.test(code)) {
    return 'css';
  }
  if (/^\s*(?:puts\s+|def\s+\w+[\s\S]*?\n\s*end\b)/m.test(code)) {
    return 'ruby';
  }
  if (
    /\b(?:printf|scanf|malloc|free|sizeof)\s*\(/.test(code) &&
    /[;{}]/.test(code)
  ) {
    return 'c';
  }

  if (hintNorm && lowlight.registered(hintNorm)) {
    return hintNorm;
  }

  try {
    const auto = lowlight.highlightAuto(code);
    const detected = auto.data?.language;
    if (detected && (auto.data?.relevance ?? 0) >= 3) {
      return detected;
    }
  } catch {
    // Fallback to plaintext
  }

  return '';
}

const STRONG_CODE_LINE_PATTERNS: RegExp[] = [
  /^\s*#include\s*[<"]/,
  /^\s*#define\s+[A-Za-z_]\w*/,
  /^\s*(?:async\s+)?def\s+[a-zA-Z_]\w*\s*\(/,
  /^\s*class\s+[a-zA-Z_]\w*\s*(?:\([^)]*\))?\s*[:{]/,
  /^\s*(?:public|private|protected)\s+(?:static\s+)?(?:class|interface|enum|void|int|double|float|boolean|char|long|String|[A-Z]\w*)\b/,
  /^\s*(?:static\s+void\s+main|int\s+main)\s*\(/,
  /^\s*(?:function|async\s+function)\s+[a-zA-Z_$][\w$]*\s*\(/,
  /^\s*(?:export\s+(?:default\s+)?)?(?:const|let|var)\s+[a-zA-Z_$][\w$]*\s*(?::\s*[^=]+)?=/,
  /^\s*(?:import|from)\s+[a-zA-Z_."'{*]/,
  /^\s*package\s+[\w.]+;?$/,
  /^\s*using\s+(?:namespace\s+[\w.:]+|System[\w.]*);/,
  /^\s*(?:fn|pub\s+fn|func|fun)\s+[a-zA-Z_]\w*\s*\(/,
  /^\s*(?:elif|except(?:\s+\w+)?|finally)\s*[:{]/,
  /^\s*(?:for|while|if|else\s+if|switch)\s*\(.*\)\s*\{?\s*$/,
  /^\s*(?:for\s+.+\s+in\s+.+:|while\s+.+:|if\s+.+:|else\s*:)\s*(?:#.*)?$/,
  /\b(?:System\.out\.(?:print|println|printf)|console\.(?:log|error|warn)|Console\.Write(?:Line)?|fmt\.Print(?:ln|f)?|println!|printf|scanf)\s*\(/,
  /\b(?:std::|cout\s*<<|cin\s*>>|nullptr\b)/,
  /^\s*(?:SELECT\b.+\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|CREATE\s+TABLE\b)/i,
  /^\s*<\?php\b/,
  /^\s*#!\/(?:usr\/)?bin\//,
  /^\s*<(?:!DOCTYPE|html|head|body|div|script|style|table|form)\b/i,
];

const MULTI_WORD_SNAKE_IDENT = /\b[a-zA-Z]{2,}_[a-zA-Z0-9_]{2,}\b/;
const DOTTED_CALL = /\b[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)+\s*\(/;

/**
 * Returns true if a single non-empty line clearly represents programming code rather than
 * a mathematical equation, so KaTeX / math normalization never splits or mangles identifiers.
 */
export function isCodeLikeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;

  if (STRONG_CODE_LINE_PATTERNS.some((re) => re.test(line))) {
    return true;
  }

  // Semicolon-terminated statement (e.g., "int x = 5;", "return total_weight;")
  if (/;\s*(?:\/\/.*|\/\*.*)?$/.test(trimmed) && /[A-Za-z_]\w*/.test(trimmed)) {
    return true;
  }

  // C-style comment or Python comment with non-numeric prose
  if (/^\s*(?:\/\/|\/\*|\*\/)/.test(line)) {
    return true;
  }

  // Multi-word snake_case identifier (e.g. total_weight, next_node) used with code syntax/calls
  if (MULTI_WORD_SNAKE_IDENT.test(trimmed) && !/\\(?:frac|sqrt|text|mathrm)/.test(trimmed)) {
    return true;
  }

  // Method calls like System.out.println(...), console.log(...), adj.push_back(...)
  if (DOTTED_CALL.test(trimmed)) {
    return true;
  }

  // Standalone braces or arrow block openers
  if (/^\s*[{}]\s*(?:else\b.*)?$/.test(line) || /=>\s*\{/.test(trimmed)) {
    return true;
  }

  return false;
}

/**
 * Detects whether an unfenced block (such as `step.work` or `finalAnswer`) is raw
 * programming code across ANY language, while carefully preserving pure math blocks.
 */
export function detectUnfencedCode(
  rawText: string,
  subjectHint?: string
): { isCode: boolean; language: string; displayLanguage: string } {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const nonEmptyLines = lines.filter((l) => l.trim().length > 0);
  if (nonEmptyLines.length === 0) {
    return { isCode: false, language: '', displayLanguage: 'Code' };
  }

  // Explicit LaTeX math commands are never treated as unfenced programming code
  if (/\\(?:frac|sqrt|times|div|pm|cdot|begin|end|sum|int|lim)\b/.test(normalized)) {
    return { isCode: false, language: '', displayLanguage: 'Code' };
  }

  let strongMatches = 0;
  let codeLikeLines = 0;
  let indentedLines = 0;
  let braceOrSemiLines = 0;

  for (const line of nonEmptyLines) {
    if (STRONG_CODE_LINE_PATTERNS.some((re) => re.test(line))) {
      strongMatches += 1;
    }
    if (isCodeLikeLine(line)) {
      codeLikeLines += 1;
    }
    if (/^(?: {2,}|\t)\S/.test(line)) {
      indentedLines += 1;
    }
    if (/[{}]\s*$/.test(line.trim()) || /;\s*(?:\/\/.*)?$/.test(line.trim())) {
      braceOrSemiLines += 1;
    }
  }

  const isProgrammingSubject = Boolean(
    subjectHint &&
      /\b(python|java|c\+\+|cpp|c#|csharp|javascript|typescript|coding|programming|algorithm|data\s*structures|sql|bash|shell|rust|golang|go\b|kotlin|swift|php|ruby|html|css|computer\s*science)\b/i.test(
        subjectHint
      )
  );

  const multiSnakeMatches = nonEmptyLines[0].match(/\b[a-zA-Z]{2,}_[a-zA-Z0-9_]{2,}\b/g) ?? [];
  const hasCodeOperatorsOrIndexing =
    /\[[^\]]+\]|->|=>|::|[+\-*/%&|^]=|==|!=|<=|>=|&&|\|\||\/\/|\/\*/.test(nonEmptyLines[0]);

  const isSingleLineCode =
    nonEmptyLines.length === 1 &&
    (strongMatches >= 1 ||
      DOTTED_CALL.test(nonEmptyLines[0]) ||
      /;\s*(?:\/\/.*)?$/.test(nonEmptyLines[0].trim()) ||
      (multiSnakeMatches.length >= 1 &&
        (isProgrammingSubject || hasCodeOperatorsOrIndexing || multiSnakeMatches.length >= 2)));

  const isMultiLineCode =
    nonEmptyLines.length >= 2 &&
    (strongMatches >= 1 ||
      braceOrSemiLines >= 2 ||
      (codeLikeLines >= 2 && codeLikeLines >= Math.ceil(nonEmptyLines.length * 0.45)) ||
      (indentedLines >= 1 && codeLikeLines >= 1) ||
      (isProgrammingSubject && (codeLikeLines >= 1 || indentedLines >= 2)));

  if (!isSingleLineCode && !isMultiLineCode) {
    return { isCode: false, language: '', displayLanguage: 'Code' };
  }

  const language = inferProgrammingLanguage(normalized, subjectHint);
  return {
    isCode: true,
    language,
    displayLanguage: getLanguageDisplayName(language),
  };
}

/**
 * Segments any Solve field (`work`, `explanation`, `finalAnswer`, etc.) into clean,
 * separate code and text/math segments. Supports both fenced markdown blocks and
 * raw unfenced code blocks across all programming languages.
 */
export function segmentSolveContent(
  raw: string,
  options: { detectUnfenced?: boolean; subjectHint?: string } = {}
): ContentSegment[] {
  if (!raw || !raw.trim()) return [];
  const fencedSegments = segmentFencedContent(raw);
  if (!options.detectUnfenced) {
    return fencedSegments;
  }

  const result: ContentSegment[] = [];
  for (const seg of fencedSegments) {
    if (seg.type === 'code') {
      result.push(seg);
      continue;
    }

    const unfenced = detectUnfencedCode(seg.content, options.subjectHint);
    if (!unfenced.isCode) {
      result.push(seg);
      continue;
    }

    // If an unfenced block begins with a standalone non-code prose label (e.g. "Updated Code:"),
    // keep the prose label separate from the CodeBlock.
    const normalizedLines = seg.content.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '').split('\n');
    const firstNonEmptyIdx = normalizedLines.findIndex((l) => l.trim().length > 0);
    if (firstNonEmptyIdx !== -1 && normalizedLines.length - firstNonEmptyIdx >= 2) {
      const firstLine = normalizedLines[firstNonEmptyIdx];
      const restText = normalizedLines.slice(firstNonEmptyIdx + 1).join('\n');
      if (
        !/^\s/.test(firstLine) &&
        !isCodeLikeLine(firstLine) &&
        /[:.]$/.test(firstLine.trim()) &&
        detectUnfencedCode(restText, options.subjectHint).isCode
      ) {
        const leadingText = normalizedLines.slice(0, firstNonEmptyIdx + 1).join('\n').trim();
        if (leadingText) {
          result.push({ type: 'text', content: leadingText });
        }
        const restInfo = detectUnfencedCode(restText, options.subjectHint);
        result.push({
          type: 'code',
          content: restText.replace(/^\n+|\n+$/g, ''),
          language: restInfo.language || undefined,
          displayLanguage: restInfo.displayLanguage,
        });
        continue;
      }
    }

    result.push({
      type: 'code',
      content: seg.content.replace(/^\n+|\n+$/g, ''),
      language: unfenced.language || undefined,
      displayLanguage: unfenced.displayLanguage,
    });
  }

  return result;
}

/**
 * Highlights code using lowlight's HAST AST (zero HTML injection, 100% verbatim
 * whitespace/character preservation across 190+ languages).
 */
export function highlightCodeToHast(
  code: string,
  language?: string
): { tree: Root; resolvedLanguage: string } {
  const normalized = normalizeLanguageTag(language);

  if (normalized && lowlight.registered(normalized)) {
    try {
      const tree = lowlight.highlight(normalized, code);
      return { tree, resolvedLanguage: normalized };
    } catch {
      // Fall through safely
    }
  }

  if (code.trim().length >= 8) {
    try {
      const tree = lowlight.highlightAuto(code);
      const detected = tree.data?.language ?? '';
      return { tree, resolvedLanguage: detected || normalized };
    } catch {
      // Fall through safely
    }
  }

  return {
    tree: {
      type: 'root',
      children: [{ type: 'text', value: code }],
    },
    resolvedLanguage: normalized,
  };
}

export function extractPlainTextFromHast(node: Root | RootContent): string {
  if (node.type === 'text') {
    return node.value;
  }
  if ('children' in node && Array.isArray(node.children)) {
    return (node.children as RootContent[]).map((child) => extractPlainTextFromHast(child)).join('');
  }
  return '';
}

export function getElementClassName(element: Element): string {
  const raw = element.properties?.className;
  if (Array.isArray(raw)) return raw.map(String).join(' ');
  if (typeof raw === 'string') return raw;
  return '';
}
