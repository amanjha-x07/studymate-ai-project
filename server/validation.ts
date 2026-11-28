import type { SessionQuestionHistoryEntry } from './adaptiveValidator.ts';
import type { SolveHistoryTurn } from './gemini.ts';
import type {
  ChatApiMessage,
  ConceptInfo,
  DifficultyLevel,
  LanguageCode,
  LearningModeId,
} from '../src/types/study.ts';
import {
  normalizeTopicInput,
  parseLanguageParam,
  parseLearningModeParam,
  PRACTICE_VALIDATION_ERROR,
  STUDY_LIMITS,
} from '../src/utils/studyValidation.ts';

export {
  EXPLAIN_QUIZ_VALIDATION_ERROR,
  NOTES_VALIDATION_ERROR,
  normalizeLanguageParam,
  normalizeTopicInput,
  parseLanguageParam,
  parseLearningModeParam,
  parseStudyRequestBody,
  PRACTICE_VALIDATION_ERROR,
  SOLVE_EMPTY_ERROR,
  SOLVE_LENGTH_ERROR,
  STUDY_LIMITS,
  toShortStudyTopic,
  VALID_LEARNING_MODES,
  validateClientStudySubmission,
  type ParsedStudyBody,
} from '../src/utils/studyValidation.ts';

export interface ValidatedImagePayload {
  mimeType: 'image/png' | 'image/jpeg';
  data: string;
  byteLength: number;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hasValidImageMagicBytes(
  decoded: Buffer,
  mimeType: 'image/png' | 'image/jpeg'
): boolean {
  if (mimeType === 'image/png') {
    return (
      decoded.length >= 8 &&
      decoded[0] === 0x89 &&
      decoded[1] === 0x50 &&
      decoded[2] === 0x4e &&
      decoded[3] === 0x47 &&
      decoded[4] === 0x0d &&
      decoded[5] === 0x0a &&
      decoded[6] === 0x1a &&
      decoded[7] === 0x0a
    );
  }
  return (
    decoded.length >= 3 &&
    decoded[0] === 0xff &&
    decoded[1] === 0xd8 &&
    decoded[2] === 0xff
  );
}

export function parseImagePayload(
  rawImage: unknown
): ValidatedImagePayload | { error: string } | undefined {
  if (rawImage === undefined || rawImage === null) {
    return undefined;
  }

  if (!isPlainObject(rawImage)) {
    return { error: 'Invalid image payload format.' };
  }

  const rawMime =
    typeof rawImage.mimeType === 'string' ? rawImage.mimeType.toLowerCase().trim() : '';
  const rawData = typeof rawImage.data === 'string' ? rawImage.data.trim() : '';

  let normalizedMime: 'image/png' | 'image/jpeg' | null = null;
  if (rawMime === 'image/png') {
    normalizedMime = 'image/png';
  } else if (rawMime === 'image/jpeg' || rawMime === 'image/jpg') {
    normalizedMime = 'image/jpeg';
  }

  if (!normalizedMime) {
    return { error: 'Unsupported image format. Please upload a PNG, JPG, or JPEG file.' };
  }

  if (!rawData) {
    return {
      error: 'Uploaded image data is empty. Please choose a valid PNG, JPG, or JPEG image.',
    };
  }

  let base64Part = rawData;
  if (/^data:/i.test(rawData)) {
    const dataUriMatch = rawData.match(/^data:(image\/(?:png|jpeg|jpg));base64,([\s\S]+)$/i);
    if (!dataUriMatch) {
      return { error: 'Invalid image data URI. Please upload a PNG, JPG, or JPEG image.' };
    }
    const uriMime = dataUriMatch[1].toLowerCase() === 'image/png' ? 'image/png' : 'image/jpeg';
    if (uriMime !== normalizedMime) {
      return { error: 'Image MIME type does not match its encoded data.' };
    }
    base64Part = dataUriMatch[2];
  }

  const cleanedBase64 = base64Part.replace(/\s+/g, '');
  if (!cleanedBase64 || cleanedBase64.length > STUDY_LIMITS.maxImageBase64Length) {
    return { error: 'Image is too large. Please upload an image smaller than 6 MB.' };
  }

  if (cleanedBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanedBase64)) {
    return { error: 'Uploaded image data is malformed. Please choose a valid PNG or JPEG image.' };
  }

  const decoded = Buffer.from(cleanedBase64, 'base64');
  if (decoded.length === 0 || decoded.length > STUDY_LIMITS.maxImageBinaryBytes) {
    return { error: 'Image is too large or empty. Please upload an image smaller than 6 MB.' };
  }

  if (!hasValidImageMagicBytes(decoded, normalizedMime)) {
    return {
      error: 'Uploaded image content does not match a valid PNG or JPEG file.',
    };
  }

  return {
    mimeType: normalizedMime,
    data: cleanedBase64,
    byteLength: decoded.length,
  };
}

export type ValidationResult<T> = { ok: true; data: T } | { ok: false; error: string };

export function parseConversationHistory(
  rawHistory: unknown
): ValidationResult<SolveHistoryTurn[]> {
  if (rawHistory === undefined || rawHistory === null) {
    return { ok: true, data: [] };
  }

  if (!Array.isArray(rawHistory)) {
    return { ok: false, error: 'Invalid conversation history format.' };
  }

  if (rawHistory.length > STUDY_LIMITS.maxConversationHistoryTurns) {
    return {
      ok: false,
      error: `Conversation history cannot exceed ${STUDY_LIMITS.maxConversationHistoryTurns} turns.`,
    };
  }

  const turns: SolveHistoryTurn[] = [];
  let totalChars = 0;

  for (let i = 0; i < rawHistory.length; i += 1) {
    const item = rawHistory[i];
    if (!isPlainObject(item)) {
      return { ok: false, error: 'Invalid conversation history entry.' };
    }

    const rawRole = item.role;
    let role: 'user' | 'assistant';
    if (rawRole === 'user') {
      role = 'user';
    } else if (rawRole === 'assistant' || rawRole === 'model') {
      role = 'assistant';
    } else {
      return { ok: false, error: 'Invalid role in conversation history.' };
    }

    if (typeof item.text !== 'string' || item.text.includes('\u0000')) {
      return { ok: false, error: 'Invalid text in conversation history.' };
    }

    const text = normalizeTopicInput(item.text);
    if (!text) {
      return { ok: false, error: 'Conversation history cannot contain empty entries.' };
    }
    if (text.length > STUDY_LIMITS.maxChatMessageLength) {
      return {
        ok: false,
        error: `Conversation history entries must be ${STUDY_LIMITS.maxChatMessageLength} characters or fewer.`,
      };
    }

    if (i === 0 && role === 'assistant') {
      return { ok: false, error: 'Conversation history must begin with a user turn.' };
    }
    if (role === 'assistant' && turns[turns.length - 1]?.role === 'assistant') {
      return { ok: false, error: 'Conversation history contains invalid consecutive model turns.' };
    }

    totalChars += text.length;
    if (totalChars > STUDY_LIMITS.maxConversationHistoryTotalChars) {
      return {
        ok: false,
        error: 'Conversation history exceeds maximum allowed size.',
      };
    }

    turns.push({ role, text });
  }

  return { ok: true, data: turns };
}

export interface ParsedChatRequest {
  messages: ChatApiMessage[];
  language: LanguageCode;
  learningMode: LearningModeId;
}

export function parseChatRequestBody(rawBody: unknown): ValidationResult<ParsedChatRequest> {
  if (!isPlainObject(rawBody)) {
    return { ok: false, error: 'Invalid request payload.' };
  }

  const language = parseLanguageParam(rawBody.language);
  const learningMode = parseLearningModeParam(rawBody.learningMode);

  if (!learningMode) {
    return { ok: false, error: 'Please select a valid learning mode.' };
  }
  if (!language) {
    return { ok: false, error: 'Please select a valid language.' };
  }

  if (!Array.isArray(rawBody.messages) || rawBody.messages.length === 0) {
    return { ok: false, error: 'Please enter a message to start chatting.' };
  }

  if (rawBody.messages.length > STUDY_LIMITS.maxChatMessages) {
    return {
      ok: false,
      error: `Chat request cannot exceed ${STUDY_LIMITS.maxChatMessages} messages.`,
    };
  }

  const sanitizedMessages: ChatApiMessage[] = [];
  let totalChars = 0;
  let totalImages = 0;
  let totalImageBytes = 0;

  for (let i = 0; i < rawBody.messages.length; i += 1) {
    const item = rawBody.messages[i];
    if (!isPlainObject(item)) {
      return { ok: false, error: 'Invalid chat message entry.' };
    }

    if (item.role !== 'user' && item.role !== 'model') {
      return { ok: false, error: 'Invalid chat message role.' };
    }
    const role = item.role;

    if (role === 'model' && item.image !== undefined && item.image !== null) {
      return { ok: false, error: 'Model messages cannot include image attachments.' };
    }

    if (item.text !== undefined && typeof item.text !== 'string') {
      return { ok: false, error: 'Invalid chat message text.' };
    }

    const text = normalizeTopicInput(item.text ?? '');
    if (text.includes('\u0000')) {
      return { ok: false, error: 'Invalid characters in chat message.' };
    }

    const maxChars =
      role === 'model' ? STUDY_LIMITS.maxChatModelMessageLength : STUDY_LIMITS.maxChatMessageLength;
    if (text.length > maxChars) {
      return {
        ok: false,
        error: `Chat ${role === 'model' ? 'history' : 'message'} exceeds maximum length of ${maxChars} characters.`,
      };
    }

    const parsedImage = parseImagePayload(item.image);
    if (parsedImage && 'error' in parsedImage) {
      return { ok: false, error: parsedImage.error };
    }

    if (role === 'model' && !text) {
      return { ok: false, error: 'Model history entries must include text.' };
    }
    if (role === 'user' && !text && !parsedImage) {
      return { ok: false, error: 'Please enter a message or attach an image.' };
    }

    if (i === 0 && role !== 'user') {
      return { ok: false, error: 'Chat conversation must begin with a user message.' };
    }
    if (role === 'model' && sanitizedMessages[sanitizedMessages.length - 1]?.role === 'model') {
      return { ok: false, error: 'Chat conversation cannot contain consecutive model messages.' };
    }

    totalChars += text.length;
    if (totalChars > STUDY_LIMITS.maxChatTotalChars) {
      return {
        ok: false,
        error: 'Conversation history exceeds maximum total character limit.',
      };
    }

    if (parsedImage) {
      totalImages += 1;
      totalImageBytes += parsedImage.byteLength;
      if (
        totalImages > STUDY_LIMITS.maxChatImages ||
        totalImageBytes > STUDY_LIMITS.maxChatTotalImageBytes
      ) {
        return {
          ok: false,
          error: 'Chat request exceeds maximum allowed image attachments.',
        };
      }
    }

    sanitizedMessages.push({
      role,
      text,
      ...(parsedImage
        ? {
            image: {
              mimeType: parsedImage.mimeType,
              data: parsedImage.data,
            },
          }
        : {}),
    });
  }

  if (sanitizedMessages[sanitizedMessages.length - 1]?.role !== 'user') {
    return { ok: false, error: 'The latest message in chat must be from the user.' };
  }

  return {
    ok: true,
    data: {
      messages: sanitizedMessages,
      language,
      learningMode,
    },
  };
}

export interface ParsedAdaptiveRequest {
  topic: string;
  language: LanguageCode;
  targetDifficulty: DifficultyLevel;
  targetConcept?: string;
  availableConcepts: ConceptInfo[];
  conceptStats: Array<{
    conceptName: string;
    masteryScore: number;
    difficultyLevel: number;
    attempts: number;
    correctCount: number;
  }>;
  recentQuestions: string[];
  sessionHistory: SessionQuestionHistoryEntry[];
  sessionStreak: number;
  reinforceDifferentAngle: boolean;
}

export function parseAdaptiveRequestBody(
  rawBody: unknown
): ValidationResult<ParsedAdaptiveRequest> {
  if (!isPlainObject(rawBody)) {
    return { ok: false, error: PRACTICE_VALIDATION_ERROR };
  }

  const topic = normalizeTopicInput(rawBody.topic);
  const language = parseLanguageParam(rawBody.language);
  if (!topic || topic.includes('\u0000') || topic.length > STUDY_LIMITS.maxPracticeTopicLength || !language) {
    return { ok: false, error: PRACTICE_VALIDATION_ERROR };
  }

  const rawDiff = rawBody.targetDifficulty === undefined ? 2 : Number(rawBody.targetDifficulty);
  if (!Number.isFinite(rawDiff)) {
    return { ok: false, error: 'Invalid target difficulty level.' };
  }
  const roundedDiff = Math.round(rawDiff);
  const targetDifficulty: DifficultyLevel =
    roundedDiff <= 1 ? 1 : roundedDiff === 2 ? 2 : roundedDiff === 3 ? 3 : 4;

  if (rawBody.targetConcept !== undefined && typeof rawBody.targetConcept !== 'string') {
    return { ok: false, error: 'Invalid target concept.' };
  }
  const targetConcept =
    typeof rawBody.targetConcept === 'string'
      ? normalizeTopicInput(rawBody.targetConcept).slice(0, 120) || undefined
      : undefined;

  if (rawBody.availableConcepts !== undefined && !Array.isArray(rawBody.availableConcepts)) {
    return { ok: false, error: 'Invalid availableConcepts payload.' };
  }
  const availableConcepts: ConceptInfo[] = Array.isArray(rawBody.availableConcepts)
    ? rawBody.availableConcepts
        .filter(
          (c): c is Record<string, unknown> =>
            isPlainObject(c) && typeof c.name === 'string' && c.name.trim().length > 0
        )
        .slice(0, 12)
        .map((c) => ({
          name: normalizeTopicInput(c.name).slice(0, 120),
          description:
            typeof c.description === 'string' ? normalizeTopicInput(c.description).slice(0, 220) : '',
        }))
    : [];

  if (rawBody.conceptStats !== undefined && !Array.isArray(rawBody.conceptStats)) {
    return { ok: false, error: 'Invalid conceptStats payload.' };
  }
  const conceptStats = Array.isArray(rawBody.conceptStats)
    ? rawBody.conceptStats
        .filter(
          (s): s is Record<string, unknown> =>
            isPlainObject(s) &&
            typeof s.conceptName === 'string' &&
            s.conceptName.trim().length > 0
        )
        .slice(0, 16)
        .map((s) => {
          const mastery = Number(s.masteryScore ?? 50);
          const diff = Number(s.difficultyLevel ?? 2);
          const attempts = Number(s.attempts ?? 0);
          const correct = Number(s.correctCount ?? 0);
          return {
            conceptName: normalizeTopicInput(s.conceptName).slice(0, 120),
            masteryScore: Number.isFinite(mastery)
              ? Math.max(0, Math.min(100, Math.round(mastery)))
              : 50,
            difficultyLevel: Number.isFinite(diff)
              ? Math.max(1, Math.min(4, Math.round(diff)))
              : 2,
            attempts: Number.isFinite(attempts) ? Math.max(0, Math.round(attempts)) : 0,
            correctCount: Number.isFinite(correct) ? Math.max(0, Math.round(correct)) : 0,
          };
        })
    : [];

  if (rawBody.recentQuestions !== undefined && !Array.isArray(rawBody.recentQuestions)) {
    return { ok: false, error: 'Invalid recentQuestions payload.' };
  }
  const recentQuestions = Array.isArray(rawBody.recentQuestions)
    ? rawBody.recentQuestions
        .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
        .slice(-20)
        .map((q) => normalizeTopicInput(q).slice(0, 1000))
    : [];

  if (rawBody.sessionHistory !== undefined && !Array.isArray(rawBody.sessionHistory)) {
    return { ok: false, error: 'Invalid sessionHistory payload.' };
  }
  const sessionHistory: SessionQuestionHistoryEntry[] = Array.isArray(rawBody.sessionHistory)
    ? rawBody.sessionHistory
        .filter(
          (h): h is Record<string, unknown> =>
            isPlainObject(h) && typeof h.question === 'string' && h.question.trim().length > 0
        )
        .slice(-20)
        .map((h) => ({
          question: normalizeTopicInput(h.question).slice(0, 1000),
          conceptName:
            typeof h.conceptName === 'string'
              ? normalizeTopicInput(h.conceptName).slice(0, 120)
              : undefined,
          difficultyLevel:
            typeof h.difficultyLevel === 'number' && Number.isFinite(h.difficultyLevel)
              ? Math.max(1, Math.min(4, Math.round(h.difficultyLevel)))
              : undefined,
          wasCorrect: typeof h.wasCorrect === 'boolean' ? h.wasCorrect : undefined,
        }))
    : [];

  const sessionStreak =
    typeof rawBody.sessionStreak === 'number' && Number.isFinite(rawBody.sessionStreak)
      ? Math.max(0, Math.round(rawBody.sessionStreak))
      : 0;
  const reinforceDifferentAngle = rawBody.reinforceDifferentAngle === true;

  return {
    ok: true,
    data: {
      topic,
      language,
      targetDifficulty,
      targetConcept,
      availableConcepts,
      conceptStats,
      recentQuestions,
      sessionHistory,
      sessionStreak,
      reinforceDifferentAngle,
    },
  };
}
