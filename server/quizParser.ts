import type { QuizCandidateQuestion } from './quizValidator.ts';

export interface ParsedQuizPayloadResult {
  ok: boolean;
  topicTitle?: string;
  detectedLanguage?: string;
  questions: QuizCandidateQuestion[];
  wasTruncatedOrMalformed: boolean;
  discardedIncompleteCount: number;
  errorMessage?: string;
}

export function stripJsonMarkdownFences(rawText: string): string {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const firstBrace = unfenced.indexOf('{');
  if (firstBrace > 0) {
    return unfenced.slice(firstBrace);
  }
  return unfenced;
}

/**
 * Detects a runaway string literal during streaming JSON generation
 * (e.g. model stuck repeating tokens inside a single string until hitting 150KB).
 */
export function hasRunawayJsonString(
  rawText: string,
  maxSingleStringLength = 6_000
): boolean {
  let inString = false;
  let escaped = false;
  let currentStringLength = 0;

  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        currentStringLength += 1;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        currentStringLength += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
        currentStringLength = 0;
        continue;
      }
      currentStringLength += 1;
      if (currentStringLength > maxSingleStringLength) {
        return true;
      }
    } else if (ch === '"') {
      inString = true;
      currentStringLength = 0;
    }
  }

  return false;
}

/**
 * Repairs only benign JSON glitches (raw unescaped control characters inside string literals
 * and trailing commas before `}` or `]`). Never invents closing braces for truncated objects.
 */
function sanitizeBenignJsonGlitches(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code >= 0 && code < 0x20) {
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
    }
  }

  // Remove trailing commas before closing } or ] outside strings
  let finalOut = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      finalOut += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      finalOut += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) {
        j += 1;
      }
      if (j < out.length && (out[j] === '}' || out[j] === ']')) {
        continue;
      }
    }
    finalOut += ch;
  }

  return finalOut;
}

function isCompleteQuizQuestionCandidate(raw: unknown): raw is QuizCandidateQuestion {
  if (!raw || typeof raw !== 'object') return false;
  const q = raw as Record<string, unknown>;
  if (typeof q.question !== 'string' || q.question.trim().length === 0) return false;
  if (!Array.isArray(q.options) || q.options.length < 4) return false;
  const nonEmptyOpts = q.options.slice(0, 4).filter((o) => typeof o === 'string' && o.trim().length > 0);
  if (nonEmptyOpts.length < 4) return false;
  if (typeof q.correctIndex !== 'number' || !Number.isInteger(q.correctIndex)) return false;
  if (typeof q.explanation !== 'string' || q.explanation.trim().length === 0) return false;
  return true;
}

function extractTopLevelStringField(jsonText: string, fieldName: string): string | undefined {
  const regex = new RegExp(`"${fieldName}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, 'i');
  const match = jsonText.match(regex);
  if (!match) return undefined;
  try {
    const decoded = JSON.parse(`"${match[1]}"`) as string;
    return decoded.trim() || undefined;
  } catch {
    return match[1].trim() || undefined;
  }
}

/**
 * Scans `"questions": [` and extracts ONLY completely closed `{ ... }` objects.
 * Any trailing truncated/unterminated question object is strictly discarded.
 */
function extractCompleteQuestionObjectsFromTruncatedJson(jsonText: string): {
  completeObjects: unknown[];
  hadIncompleteTrailing: boolean;
} {
  const keyMatch = jsonText.match(/"questions"\s*:\s*\[/);
  if (!keyMatch || keyMatch.index === undefined) {
    return { completeObjects: [], hadIncompleteTrailing: true };
  }

  const arrayStart = keyMatch.index + keyMatch[0].length;
  const completeObjects: unknown[] = [];

  let inString = false;
  let escaped = false;
  let objDepth = 0;
  let objStart = -1;
  let closedArray = false;
  let sawOpenBrace = false;

  for (let i = arrayStart; i < jsonText.length; i++) {
    const ch = jsonText[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (objDepth === 0) {
        objStart = i;
        sawOpenBrace = true;
      }
      objDepth += 1;
      continue;
    }

    if (ch === '}') {
      if (objDepth > 0) {
        objDepth -= 1;
        if (objDepth === 0 && objStart !== -1) {
          const objSlice = jsonText.slice(objStart, i + 1);
          objStart = -1;
          sawOpenBrace = false;
          try {
            const parsedObj = JSON.parse(sanitizeBenignJsonGlitches(objSlice));
            completeObjects.push(parsedObj);
          } catch {
            // Skip malformed object
          }
        }
      }
      continue;
    }

    if (ch === ']' && objDepth === 0) {
      closedArray = true;
      break;
    }
  }

  return {
    completeObjects,
    hadIncompleteTrailing: !closedArray || sawOpenBrace || objDepth > 0 || inString,
  };
}

export function parseQuizPayloadSafely(
  rawText: string,
  options: { isTruncated?: boolean } = {}
): ParsedQuizPayloadResult {
  const cleaned = stripJsonMarkdownFences(rawText);
  if (!cleaned) {
    return {
      ok: false,
      questions: [],
      wasTruncatedOrMalformed: true,
      discardedIncompleteCount: 0,
      errorMessage: 'Quiz response was empty.',
    };
  }

  const tryDirectParse = (text: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const direct =
    tryDirectParse(cleaned) ?? tryDirectParse(sanitizeBenignJsonGlitches(cleaned));

  if (direct) {
    const rawQuestions = Array.isArray(direct.questions) ? direct.questions : [];
    const complete: QuizCandidateQuestion[] = [];
    let discarded = 0;

    for (let i = 0; i < rawQuestions.length; i++) {
      const item = rawQuestions[i];
      // If upstream explicitly flagged truncation on the last item, never trust a potentially partial tail item
      if (options.isTruncated && i === rawQuestions.length - 1 && !isCompleteQuizQuestionCandidate(item)) {
        discarded += 1;
        continue;
      }
      if (isCompleteQuizQuestionCandidate(item)) {
        complete.push(item);
      } else {
        discarded += 1;
      }
    }

    return {
      ok: complete.length > 0,
      topicTitle:
        typeof direct.topicTitle === 'string' ? direct.topicTitle.trim() || undefined : undefined,
      detectedLanguage:
        typeof direct.detectedLanguage === 'string'
          ? direct.detectedLanguage.trim() || undefined
          : undefined,
      questions: complete,
      wasTruncatedOrMalformed: Boolean(options.isTruncated) || discarded > 0,
      discardedIncompleteCount: discarded,
    };
  }

  // Malformed or truncated JSON (e.g. "Unterminated string in JSON at position ...")
  // Recover ONLY completely closed, fully populated question objects; strictly discard truncated ones.
  const sanitized = sanitizeBenignJsonGlitches(cleaned);
  const { completeObjects, hadIncompleteTrailing } =
    extractCompleteQuestionObjectsFromTruncatedJson(sanitized);

  const recovered: QuizCandidateQuestion[] = [];
  let discarded = hadIncompleteTrailing ? 1 : 0;

  for (const obj of completeObjects) {
    if (isCompleteQuizQuestionCandidate(obj)) {
      recovered.push(obj);
    } else {
      discarded += 1;
    }
  }

  return {
    ok: recovered.length > 0,
    topicTitle: extractTopLevelStringField(sanitized, 'topicTitle'),
    detectedLanguage: extractTopLevelStringField(sanitized, 'detectedLanguage'),
    questions: recovered,
    wasTruncatedOrMalformed: true,
    discardedIncompleteCount: discarded,
    errorMessage:
      recovered.length === 0
        ? 'Quiz response was incomplete or malformed JSON.'
        : undefined,
  };
}
