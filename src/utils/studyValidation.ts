import {
  SUPPORTED_LANGUAGES,
  type ComposerMode,
  type LanguageCode,
  type LearningModeId,
  type StudyFeature,
} from '../types/study.ts';
import { extractCleanTopic } from './intentRouter.ts';

export const STUDY_LIMITS = {
  minTopicLength: 1,
  maxExplainTopicLength: 1000,
  maxQuizTopicLength: 1000,
  maxPracticeTopicLength: 1000,
  maxSolveTopicLength: 2000,
  maxNotesTopicLength: 8000,
  maxChatMessageLength: 2000,
  maxChatModelMessageLength: 8000,
  maxChatMessages: 24,
  maxChatTotalChars: 24_000,
  maxChatImages: 3,
  maxChatTotalImageBytes: 10 * 1024 * 1024,
  maxConversationHistoryTurns: 8,
  maxConversationHistoryTotalChars: 12_000,
  maxImageBinaryBytes: 6 * 1024 * 1024,
  maxImageBase64Length: 8_400_000,
  maxLanguageLength: 64,
} as const;

export const EXPLAIN_QUIZ_VALIDATION_ERROR =
  'Please enter a valid topic, concept, or question (1–1000 characters) and select a valid language and mode.';
export const NOTES_VALIDATION_ERROR =
  'Please enter a valid topic, concept, or question (1–8000 characters) and select a valid language and mode.';
export const PRACTICE_VALIDATION_ERROR =
  'Please enter a valid topic or subject (1–1000 characters) to start Adaptive Practice.';
export const SOLVE_LENGTH_ERROR = 'Question text is too long (maximum 2000 characters).';
export const SOLVE_EMPTY_ERROR =
  'Please enter a question to solve or upload a question image (PNG, JPG, JPEG).';

export const VALID_LEARNING_MODES = new Set<LearningModeId>([
  'new',
  'revision',
  'step-by-step',
  'adaptive',
]);

export const VALID_COMPOSER_MODES = new Set<ComposerMode>([
  'auto',
  'solve',
  'explain',
  'notes',
  'quiz',
  'practice',
  'chat',
]);

const EXTRA_LANGUAGE_NAMES = new Set<string>([
  'ur',
  'urdu',
  'fa',
  'persian',
  'farsi',
  'he',
  'hebrew',
  'ps',
  'pashto',
  'sd',
  'sindhi',
  'ku',
  'kurdish',
  'العربية',
  'اردو',
  'فارسی',
  'עברית',
  'hinglish',
  'tanglish',
  'arabizi',
  'banglish',
  'roman urdu',
  'roman hindi',
  'sanskrit',
  'latin',
]);

let cachedIsoDisplayNames: Set<string> | null = null;
let cachedDisplayNamesApi: Intl.DisplayNames | null | undefined = undefined;

function getDisplayNamesApi(): Intl.DisplayNames | null {
  if (cachedDisplayNamesApi !== undefined) {
    return cachedDisplayNamesApi;
  }
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      cachedDisplayNamesApi = new Intl.DisplayNames(['en'], {
        type: 'language',
        fallback: 'none',
      });
    } else {
      cachedDisplayNamesApi = null;
    }
  } catch {
    cachedDisplayNamesApi = null;
  }
  return cachedDisplayNamesApi;
}

function getIsoEnglishLanguageNames(): Set<string> {
  if (cachedIsoDisplayNames) {
    return cachedIsoDisplayNames;
  }
  const names = new Set<string>();
  const api = getDisplayNamesApi();
  if (api) {
    for (let a = 97; a <= 122; a += 1) {
      for (let b = 97; b <= 122; b += 1) {
        const code = String.fromCharCode(a, b);
        try {
          const display = api.of(code);
          if (display) {
            names.add(display.toLowerCase());
          }
        } catch {
          // Ignore invalid code
        }
      }
    }
  }
  cachedIsoDisplayNames = names;
  return names;
}

export function normalizeTopicInput(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n?/g, '\n').trim();
}

export function parseLanguageParam(raw: unknown): LanguageCode | null {
  if (raw === undefined || raw === '') {
    return 'auto';
  }
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.replace(/\r\n?/g, '\n').trim();
  if (!trimmed || trimmed.length > STUDY_LIMITS.maxLanguageLength) {
    return null;
  }

  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'auto') {
    return 'auto';
  }

  const preset = SUPPORTED_LANGUAGES.find(
    (item) =>
      item.code.toLowerCase() === lower ||
      item.name.toLowerCase() === lower ||
      item.nativeName.toLowerCase() === lower
  );
  if (preset) {
    return preset.code;
  }

  if (EXTRA_LANGUAGE_NAMES.has(lower)) {
    return trimmed;
  }

  if (/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(trimmed)) {
    const api = getDisplayNamesApi();
    if (api) {
      try {
        if (api.of(trimmed)) {
          return trimmed;
        }
      } catch {
        return null;
      }
    }
  }

  if (getIsoEnglishLanguageNames().has(lower)) {
    return trimmed;
  }

  return null;
}

export function normalizeLanguageParam(raw: unknown): LanguageCode {
  return parseLanguageParam(raw) ?? 'auto';
}

export function parseLearningModeParam(raw: unknown): LearningModeId | null {
  if (raw === undefined) {
    return 'new';
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase() as LearningModeId;
  return VALID_LEARNING_MODES.has(normalized) ? normalized : null;
}

export interface ParsedStudyBody {
  topic: string;
  language: LanguageCode;
  learningMode: LearningModeId;
}

export function parseStudyRequestBody(
  body: unknown,
  options: { maxTopicLength?: number } = {}
): ParsedStudyBody | null {
  const requestedLimit = options.maxTopicLength;
  const maxTopicLength =
    typeof requestedLimit === 'number' &&
    Number.isFinite(requestedLimit) &&
    requestedLimit >= STUDY_LIMITS.minTopicLength
      ? Math.min(Math.floor(requestedLimit), STUDY_LIMITS.maxNotesTopicLength)
      : STUDY_LIMITS.maxExplainTopicLength;

  const record =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : undefined;

  const topic = normalizeTopicInput(record?.topic);
  const language = parseLanguageParam(record?.language);
  const learningMode = parseLearningModeParam(record?.learningMode);

  if (!topic || topic.includes('\u0000')) {
    return null;
  }
  if (topic.length > maxTopicLength) {
    return null;
  }
  if (!language || !learningMode) {
    return null;
  }

  return { topic, language, learningMode };
}

export function toShortStudyTopic(raw: string, maxLength = 240): string {
  const collapsed = normalizeTopicInput(raw).replace(/\s+/g, ' ');
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  const slice = collapsed.slice(0, maxLength);
  const lastSpace = slice.lastIndexOf(' ');
  const bounded =
    lastSpace > Math.floor(maxLength * 0.6) ? slice.slice(0, lastSpace) : slice;
  return bounded.trim();
}

export type ClientStudyValidationResult =
  | {
      ok: true;
      topic: string;
      language: LanguageCode;
      learningMode: LearningModeId;
    }
  | {
      ok: false;
      error: string;
    };

export function validateClientStudySubmission(params: {
  feature: StudyFeature;
  rawText: string;
  hasImage: boolean;
  language: LanguageCode;
  learningMode: LearningModeId;
  modeOverride?: ComposerMode;
}): ClientStudyValidationResult {
  const { feature, rawText, hasImage, modeOverride } = params;

  if (modeOverride !== undefined && !VALID_COMPOSER_MODES.has(modeOverride)) {
    return { ok: false, error: EXPLAIN_QUIZ_VALIDATION_ERROR };
  }

  const parsedLanguage = parseLanguageParam(params.language);
  const parsedMode = parseLearningModeParam(params.learningMode);
  const normalizedRaw = normalizeTopicInput(rawText);

  if (feature === 'notes') {
    const cleanTopic = extractCleanTopic(normalizedRaw, 'notes');
    if (
      !cleanTopic ||
      cleanTopic.length > STUDY_LIMITS.maxNotesTopicLength ||
      !parsedLanguage ||
      !parsedMode
    ) {
      return { ok: false, error: NOTES_VALIDATION_ERROR };
    }
    return {
      ok: true,
      topic: cleanTopic,
      language: parsedLanguage,
      learningMode: parsedMode,
    };
  }

  if (feature === 'explain' || feature === 'quiz') {
    const cleanTopic = extractCleanTopic(normalizedRaw, feature);
    if (
      !cleanTopic ||
      cleanTopic.length > STUDY_LIMITS.maxExplainTopicLength ||
      !parsedLanguage ||
      !parsedMode
    ) {
      return { ok: false, error: EXPLAIN_QUIZ_VALIDATION_ERROR };
    }
    return {
      ok: true,
      topic: cleanTopic,
      language: parsedLanguage,
      learningMode: parsedMode,
    };
  }

  if (feature === 'practice') {
    if (!parsedLanguage || !parsedMode) {
      return { ok: false, error: PRACTICE_VALIDATION_ERROR };
    }
    const cleanTopic = extractCleanTopic(normalizedRaw, 'practice');
    if (cleanTopic.length > STUDY_LIMITS.maxPracticeTopicLength) {
      return { ok: false, error: PRACTICE_VALIDATION_ERROR };
    }
    return {
      ok: true,
      topic: cleanTopic,
      language: parsedLanguage,
      learningMode: parsedMode,
    };
  }

  if (feature === 'solve') {
    if (!parsedMode || !parsedLanguage) {
      return {
        ok: false,
        error: 'Please select a valid language and learning mode.',
      };
    }
    if (normalizedRaw.length > STUDY_LIMITS.maxSolveTopicLength) {
      return { ok: false, error: SOLVE_LENGTH_ERROR };
    }
    if (!normalizedRaw && !hasImage) {
      return { ok: false, error: SOLVE_EMPTY_ERROR };
    }
    return {
      ok: true,
      topic: normalizedRaw,
      language: parsedLanguage,
      learningMode: parsedMode,
    };
  }

  // chat
  if (!parsedMode || !parsedLanguage) {
    return {
      ok: false,
      error: 'Please select a valid language and learning mode.',
    };
  }
  if (normalizedRaw.length > STUDY_LIMITS.maxChatMessageLength) {
    return {
      ok: false,
      error: 'Message is too long (maximum 2000 characters).',
    };
  }
  if (!normalizedRaw && !hasImage) {
    return {
      ok: false,
      error: 'Please enter a message or attach an image.',
    };
  }
  return {
    ok: true,
    topic: normalizedRaw,
    language: parsedLanguage,
    learningMode: parsedMode,
  };
}
