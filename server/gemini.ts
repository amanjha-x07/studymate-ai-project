import { createHash } from 'node:crypto';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { Content, Part } from '@google/genai';
import { verifyMathSolution, type VerificationSpec } from './mathVerifier.ts';
import {
  validateAdaptiveQuestionCandidate,
  type AdaptiveSchedulingSpec,
  type SessionQuestionHistoryEntry,
} from './adaptiveValidator.ts';
import { getCanonicalConceptsForTopic } from '../src/lib/adaptiveEngine.ts';
import {
  repairNumericalQuizQuestion,
  validateQuizQuestion,
  type QuizCandidateQuestion,
} from './quizValidator.ts';
import { hasRunawayJsonString, parseQuizPayloadSafely } from './quizParser.ts';
import type {
  AdaptiveNextResponse,
  ChatApiMessage,
  ConceptInfo,
  DifficultyLabel,
  DifficultyLevel,
  ExplainResponse,
  LanguageCode,
  LearningModeId,
  QuizResponse,
  SmartNotesResponse,
  SolveResponse,
} from '../src/types/study.ts';

const PRESET_LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  hi: 'Hindi (हिन्दी, written in Devanagari script)',
  es: 'Spanish (Español)',
  fr: 'French (Français)',
  ar: 'Arabic (العربية, written in clear Modern Standard Arabic)',
  zh: 'Chinese (中文)',
  bn: 'Bengali (বাংলা)',
  pt: 'Portuguese (Português)',
  ta: 'Tamil (தமிழ்)',
  ja: 'Japanese (日本語)',
  sw: 'Swahili (Kiswahili)',
};

const LEARNING_MODE_GUIDANCE: Record<LearningModeId, string> = {
  new: "Explain Like I'm New: Use warm, crystal-clear everyday language, relatable analogies, and avoid unnecessary academic jargon. If a technical term must be introduced, explain it immediately in simple terms.",
  revision:
    'Exam Revision Mode: Prioritize high-yield concepts, crisp definitions, cause-and-effect links, distinctions that commonly appear on exams, and concise memorizable points.',
  'step-by-step':
    'Step-by-Step Mode: Structure every idea as a logical, sequential progression where each step builds cleanly upon the previous one from foundational premise to complete understanding.',
  adaptive:
    'Adaptive Practice Mode: Emphasize diagnostic clarity, break the topic into distinct sub-concepts, reinforce foundational prerequisites where gaps appear, and calibrate rigor smoothly from basic intuition to mastery challenges.',
};

class UserSafeStudyError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'UserSafeStudyError';
    this.statusCode = statusCode;
  }
}

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new UserSafeStudyError(
      'The AI service is temporarily unavailable. Please try again later.',
      503
    );
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractGeminiErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'string') {
    return err;
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string') {
      return msg;
    }
  }
  return String(err ?? '');
}

function extractGeminiStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') {
    return undefined;
  }
  const record = err as { status?: unknown; statusCode?: unknown; code?: unknown };
  for (const candidate of [record.status, record.statusCode, record.code]) {
    if (typeof candidate === 'number' && Number.isInteger(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function isUnavailableGeminiError(err: unknown): boolean {
  const statusCode = extractGeminiStatusCode(err);
  if (statusCode === 503) {
    return true;
  }
  const raw = extractGeminiErrorMessage(err);
  const lower = raw.toLowerCase();
  return (
    raw.includes('UNAVAILABLE') ||
    raw.includes('503') ||
    lower.includes('high demand') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('service unavailable') ||
    lower.includes('model is overloaded') ||
    lower.includes('currently overloaded')
  );
}

class TransientAttemptTimeoutError extends Error {
  constructor(message = 'The AI request timed out.') {
    super(message);
    this.name = 'TransientAttemptTimeoutError';
  }
}

export class ClientRequestAbortedError extends Error {
  statusCode = 499;

  constructor(message = 'The request was cancelled.') {
    super(message);
    this.name = 'ClientRequestAbortedError';
  }
}

export function isClientRequestAbortedError(err: unknown): boolean {
  return err instanceof ClientRequestAbortedError;
}

const DEFAULT_TOTAL_REQUEST_BUDGET_MS = 62_000;
const DEFAULT_PER_ATTEMPT_TIMEOUT_MS = 22_000;

async function runWithAbortTimeout<T>(
  timeoutMs: number,
  operation: (abortSignal: AbortSignal) => Promise<T>,
  timeoutMessage = 'The AI request timed out.',
  externalSignal?: AbortSignal
): Promise<T> {
  if (externalSignal?.aborted) {
    throw new ClientRequestAbortedError();
  }

  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort(new ClientRequestAbortedError());
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const boundedMs = Math.max(1_000, timeoutMs);
  const opPromise = Promise.resolve().then(() => operation(controller.signal));
  void opPromise.catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbortRace: (() => void) | undefined;
  try {
    return await Promise.race([
      opPromise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const err = new TransientAttemptTimeoutError(timeoutMessage);
          controller.abort(err);
          reject(err);
        }, boundedMs);

        if (externalSignal) {
          onAbortRace = () => {
            reject(new ClientRequestAbortedError());
          };
          externalSignal.addEventListener('abort', onAbortRace, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
      if (onAbortRace) {
        externalSignal.removeEventListener('abort', onAbortRace);
      }
    }
  }
}

function isTransientGeminiError(err: unknown): boolean {
  if (isClientRequestAbortedError(err)) {
    return false;
  }
  if (err instanceof TransientAttemptTimeoutError) {
    return true;
  }
  if (isUnavailableGeminiError(err)) {
    return true;
  }
  const statusCode = extractGeminiStatusCode(err);
  if (statusCode === 500 || statusCode === 502 || statusCode === 504) {
    return true;
  }
  const raw = extractGeminiErrorMessage(err);
  const lower = raw.toLowerCase();
  return (
    raw.includes('500') ||
    raw.includes('502') ||
    raw.includes('504') ||
    raw.includes('ETIMEDOUT') ||
    raw.includes('ECONNRESET') ||
    raw.includes('EAI_AGAIN') ||
    raw.includes('ENOTFOUND') ||
    lower.includes('fetch failed') ||
    lower.includes('try again later') ||
    /timed out|timeout|deadline exceeded/i.test(raw)
  );
}

interface RateLimitDetails {
  isRateLimit: boolean;
  isDailyOrDisabledQuota: boolean;
  retryDelayMs: number | null;
}

function parseRateLimitDetails(err: unknown): RateLimitDetails {
  const raw = extractGeminiErrorMessage(err);
  const statusCode = extractGeminiStatusCode(err);
  const isRateLimit =
    statusCode === 429 || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429');

  if (!isRateLimit) {
    return {
      isRateLimit: false,
      isDailyOrDisabledQuota: false,
      retryDelayMs: null,
    };
  }

  const lower = raw.toLowerCase();
  const isZeroLimit = /limit:\s*0\b/i.test(raw);
  const isDailyLimit =
    lower.includes('perday') ||
    lower.includes('per_day') ||
    lower.includes('requests per day') ||
    lower.includes('daily');

  let retryDelayMs: number | null = null;

  const jsonDelayMatch = raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (jsonDelayMatch) {
    retryDelayMs = Math.ceil(Number(jsonDelayMatch[1]) * 1000);
  } else {
    const proseDelayMatch = raw.match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i);
    if (proseDelayMatch) {
      retryDelayMs = Math.ceil(Number(proseDelayMatch[1]) * 1000);
    }
  }

  return {
    isRateLimit: true,
    isDailyOrDisabledQuota: isZeroLimit || isDailyLimit,
    retryDelayMs,
  };
}

async function sleepWithAbort(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) {
    throw new ClientRequestAbortedError();
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (abortSignal && onAbort) {
        abortSignal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ClientRequestAbortedError());
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withRetry<T>(
  operation: () => Promise<T>,
  options: {
    maxTransientRetries?: number;
    maxRateLimitRetries?: number;
    baseDelayMs?: number;
    deadlineMs?: number;
    minRemainingAfterSleepMs?: number;
    abortSignal?: AbortSignal;
  } = {}
): Promise<T> {
  const maxTransientRetries = options.maxTransientRetries ?? 2;
  const maxRateLimitRetries = options.maxRateLimitRetries ?? 1;
  const baseDelayMs = options.baseDelayMs ?? 600;
  const minRemainingAfterSleepMs = options.minRemainingAfterSleepMs ?? 4_000;
  let transientAttempts = 0;
  let rateLimitAttempts = 0;

  while (true) {
    if (options.abortSignal?.aborted) {
      throw new ClientRequestAbortedError();
    }
    try {
      return await operation();
    } catch (err: unknown) {
      if (options.abortSignal?.aborted || isClientRequestAbortedError(err)) {
        throw new ClientRequestAbortedError();
      }
      const rateInfo = parseRateLimitDetails(err);

      if (rateInfo.isRateLimit) {
        const canRetryRateLimit =
          !rateInfo.isDailyOrDisabledQuota &&
          rateLimitAttempts < maxRateLimitRetries &&
          rateInfo.retryDelayMs !== null &&
          rateInfo.retryDelayMs > 0 &&
          rateInfo.retryDelayMs <= 2_500;

        if (!canRetryRateLimit) {
          throw err;
        }

        const jitter = Math.floor(Math.random() * 250);
        const sleepMs = Math.min(rateInfo.retryDelayMs! + 250 + jitter, 3_000);
        if (
          options.deadlineMs !== undefined &&
          Date.now() + sleepMs + minRemainingAfterSleepMs > options.deadlineMs
        ) {
          throw err;
        }

        rateLimitAttempts += 1;
        await sleepWithAbort(sleepMs, options.abortSignal);
        continue;
      }

      if (!isTransientGeminiError(err) || transientAttempts >= maxTransientRetries) {
        throw err;
      }

      const jitter = Math.floor(Math.random() * 250);
      const delayMs = Math.min(
        baseDelayMs * Math.pow(2, transientAttempts) + jitter,
        5_000
      );
      if (
        options.deadlineMs !== undefined &&
        Date.now() + delayMs + minRemainingAfterSleepMs > options.deadlineMs
      ) {
        throw err;
      }

      transientAttempts += 1;
      await sleepWithAbort(delayMs, options.abortSignal);
    }
  }
}

// Cross-request result caching is disabled to prevent any cross-user data reuse
// or post-request retention of user prompts, history, mastery context, or images.
export const STUDY_RESPONSE_CACHE_ENABLED = false;

const SAFE_SCOPE_UID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function normalizeCacheScopeUid(userId?: string): string | null {
  if (typeof userId !== 'string') {
    return null;
  }
  const trimmed = userId.trim();
  return SAFE_SCOPE_UID_PATTERN.test(trimmed) ? trimmed : null;
}

export function buildStudyOperationKey(
  feature: 'explain' | 'solve' | 'notes' | 'quiz' | 'adaptive' | 'chat',
  userId: string | undefined,
  canonicalPayload: unknown
): string | null {
  const scopeUid = normalizeCacheScopeUid(userId);
  if (!scopeUid) {
    return null;
  }
  const serialized = JSON.stringify([feature, scopeUid, canonicalPayload]);
  const digest = createHash('sha256').update(serialized).digest('hex');
  return `${feature}:${scopeUid}:${digest}`;
}

export interface InFlightDeduplicator {
  runUserScopedInFlight<T>(
    key: string | null,
    operation: (signal?: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal
  ): Promise<T>;
  getInFlightCount(): number;
}

export function createInFlightDeduplicator(): InFlightDeduplicator {
  const inFlightOperations = new Map<
    string,
    {
      promise: Promise<unknown>;
      waiters: number;
      controller: AbortController;
    }
  >();

  return {
    async runUserScopedInFlight<T>(
      key: string | null,
      operation: (signal?: AbortSignal) => Promise<T>,
      callerSignal?: AbortSignal
    ): Promise<T> {
      if (callerSignal?.aborted) {
        throw new ClientRequestAbortedError();
      }

      // Fail closed: if no valid UID-scoped key exists, never share in-flight promises.
      if (!key) {
        return operation(callerSignal);
      }

      let entry = inFlightOperations.get(key);
      if (!entry) {
        const controller = new AbortController();
        const createdEntry = {
          promise: null as unknown as Promise<unknown>,
          waiters: 0,
          controller,
        };
        createdEntry.promise = (async () => {
          try {
            return await operation(controller.signal);
          } finally {
            if (inFlightOperations.get(key) === createdEntry) {
              inFlightOperations.delete(key);
            }
          }
        })();
        void createdEntry.promise.catch(() => {});
        entry = createdEntry;
        inFlightOperations.set(key, entry);
      }

      entry.waiters += 1;
      let released = false;
      const releaseWaiter = () => {
        if (released) return;
        released = true;
        entry!.waiters = Math.max(0, entry!.waiters - 1);
        if (entry!.waiters === 0) {
          if (inFlightOperations.get(key) === entry) {
            inFlightOperations.delete(key);
          }
          entry!.controller.abort(new ClientRequestAbortedError());
        }
      };

      if (!callerSignal) {
        try {
          return await (entry.promise as Promise<T>);
        } finally {
          if (!released) {
            released = true;
            entry.waiters = Math.max(0, entry.waiters - 1);
          }
        }
      }

      return await new Promise<T>((resolve, reject) => {
        const onCallerAbort = () => {
          releaseWaiter();
          reject(new ClientRequestAbortedError());
        };
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });

        (entry!.promise as Promise<T>).then(
          (val) => {
            callerSignal.removeEventListener('abort', onCallerAbort);
            if (!released) {
              released = true;
              entry!.waiters = Math.max(0, entry!.waiters - 1);
            }
            resolve(val);
          },
          (err) => {
            callerSignal.removeEventListener('abort', onCallerAbort);
            if (!released) {
              released = true;
              entry!.waiters = Math.max(0, entry!.waiters - 1);
            }
            reject(err);
          }
        );
      });
    },
    getInFlightCount(): number {
      return inFlightOperations.size;
    },
  };
}

const defaultInFlightDeduplicator = createInFlightDeduplicator();

export type ModelCooldownStateMap = Record<
  string,
  { until: number; isRateLimit: boolean; isDailyQuota: boolean }
>;

export interface StudyRuntimeDeps {
  getClient?: () => GoogleGenAI;
  inFlight?: InFlightDeduplicator;
  modelCooldownState?: ModelCooldownStateMap;
  abortSignal?: AbortSignal;
  requestBudget?: {
    perAttemptTimeoutMs?: number;
    totalDeadlineMs?: number;
    totalBudgetMs?: number;
    quizStreamTimeoutMs?: number;
    quizAttemptTimeoutMs?: number;
  };
}

export function formatGeminiError(err: unknown): { status: number; message: string } {
  if (isClientRequestAbortedError(err)) {
    return {
      status: 499,
      message: 'The request was cancelled.',
    };
  }
  if (err instanceof UserSafeStudyError) {
    return {
      status: err.statusCode,
      message: err.message,
    };
  }

  const rawMessage = extractGeminiErrorMessage(err);
  const statusCode = extractGeminiStatusCode(err);
  const hasExplicitHttp403Status =
    /"(?:code|status)"\s*:\s*403\b/i.test(rawMessage) ||
    /\bHTTP(?:\/[0-9.]+)?\s+403\b/i.test(rawMessage) ||
    /\bstatus(?:\s*code)?\s*[:=]\s*403\b/i.test(rawMessage) ||
    /\b403\s+(?:Forbidden|Permission\s+Denied)\b/i.test(rawMessage) ||
    /\[403(?:\s+Forbidden)?\]/i.test(rawMessage);

  if (
    statusCode === 403 ||
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED') ||
    hasExplicitHttp403Status
  ) {
    console.error('[StudyMate AI Gemini Error]', { category: 'provider_auth', status: 503 });
    return {
      status: 503,
      message: 'The AI service is temporarily unavailable. Please try again later.',
    };
  }

  const rateInfo = parseRateLimitDetails(err);
  if (rateInfo.isRateLimit) {
    console.error('[StudyMate AI Gemini Error]', {
      category: 'rate_limit',
      status: 429,
      dailyOrDisabled: rateInfo.isDailyOrDisabledQuota,
    });
    if (rateInfo.isDailyOrDisabledQuota) {
      return {
        status: 429,
        message: 'Free-tier AI daily request quota has been reached. Please try again later.',
      };
    }
    if (rateInfo.retryDelayMs) {
      const waitSec = Math.max(1, Math.ceil(rateInfo.retryDelayMs / 1000));
      return {
        status: 429,
        message: `AI rate limit reached. Please wait about ${waitSec} seconds and try again.`,
      };
    }
    return {
      status: 429,
      message: 'AI request quota has been reached for now. Please wait a moment and try again.',
    };
  }

  if (statusCode === 404 || rawMessage.includes('NOT_FOUND') || rawMessage.includes('404')) {
    console.error('[StudyMate AI Gemini Error]', { category: 'model_not_found', status: 502 });
    return {
      status: 502,
      message: 'The AI service could not be reached. Please try again shortly.',
    };
  }

  if (isUnavailableGeminiError(err)) {
    console.error('[StudyMate AI Gemini Error]', { category: 'unavailable', status: 503 });
    return {
      status: 503,
      message:
        'The AI service is temporarily busy. Please try again in a few seconds.',
    };
  }

  if (
    err instanceof SyntaxError ||
    /unterminated string|unexpected token|unexpected end of json|json\.parse/i.test(rawMessage)
  ) {
    console.error('[StudyMate AI Gemini Error]', { category: 'invalid_json_response', status: 502 });
    return {
      status: 502,
      message: 'The AI returned an incomplete response. Please try again.',
    };
  }

  if (/timed out|timeout/i.test(rawMessage)) {
    console.error('[StudyMate AI Gemini Error]', { category: 'timeout', status: 504 });
    return {
      status: 504,
      message: 'The AI request took too long. Please try again.',
    };
  }

  const sanitizeProviderLogText = (rawText: string, maxLen: number): string =>
    rawText
      .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_API_KEY]')
      .replace(/(Bearer\s+)[^\s"']+/gi, '$1[REDACTED]')
      .replace(/([?&](?:key|token|access_token|id_token)=)[^&\s"']+/gi, '$1[REDACTED]')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
      .replace(/(\b(?:uid|user_id|userId)\s*[:=]\s*)[^\s,;}"']+/gi, '$1[REDACTED_UID]')
      .replace(/\busers\/[A-Za-z0-9._-]+/gi, 'users/[REDACTED_UID]')
      .replace(/(?:[A-Za-z]:)?(?:\\[^\s"';,)}]+){2,}/g, '[REDACTED_PATH]')
      .replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, '[REDACTED_PATH]')
      .slice(0, maxLen);

  const providerError = err as {
    status?: unknown;
    statusText?: unknown;
    message?: unknown;
  };
  const safeProviderMessage =
    typeof providerError?.message === 'string'
      ? sanitizeProviderLogText(providerError.message, 500)
      : undefined;

  console.error('[StudyMate AI Gemini Error]', {
    category: 'upstream_failure',
    status: 500,
    errorName: err instanceof Error ? err.name : 'UnknownError',
    providerStatus:
      typeof providerError?.status === 'number' ? providerError.status : undefined,
    providerStatusText:
      typeof providerError?.statusText === 'string'
        ? sanitizeProviderLogText(providerError.statusText, 120)
        : undefined,
    providerMessage: safeProviderMessage,
  });
  return {
    status: 500,
    message: 'Unable to generate study content right now. Please try again.',
  };
}

const GENERAL_PEDAGOGY_GUIDANCE = [
  'You can teach and solve ANY valid academic, technical, scientific, mathematical, humanities, or practical educational subject, topic, question, or concept (including Computer Organization & Architecture / COA, Logical Reasoning, Mathematics, Physics, Chemistry, Programming, AI/ML, History, Literature, Economics, etc.).',
  'If the input is a question or specific problem in the student’s own words, directly answer or solve it and explain the underlying principles.',
  'If the input includes common academic abbreviations (such as COA, OOP, DBMS, CPU, ALU), expand and clarify them clearly.',
  'If the topic is complex or multi-layered, always start from the basic foundational concepts first before progressing smoothly into intermediate and advanced details.',
  'When teaching programming or technical topics, include clean, short, readable code or formula examples where helpful.',
].join(' ');

function buildLanguageInstruction(language: LanguageCode, isChat = false): string {
  const cleaned = language.trim();
  const isAuto = !cleaned || cleaned.toLowerCase() === 'auto';

  const honestyRule =
    'HONESTY & LIMITATION RULE: Never claim fluency or pretend to understand a language, dialect, or script if you cannot reliably interpret it. If the text is in a rare language/dialect you cannot reliably understand, politely explain this limitation (in that language if possible, otherwise in simple clear language) and ask the student to rephrase or provide a bit more context.';

  if (isAuto) {
    return [
      'WORLDWIDE LANGUAGE AUTO-DETECTION (CRITICAL):',
      isChat
        ? "Automatically detect the language, regional language, dialect, transliteration (such as Hinglish, Arabizi, Tanglish, Roman Urdu/Hindi/Bengali/Nepali, etc.), or mixed-language style of the student's LATEST message (or uploaded image if no text was typed)."
        : 'Automatically detect the language, regional language, dialect, transliteration (such as Hinglish, Arabizi, Tanglish, Roman Urdu/Hindi/Bengali/Nepali, etc.), or mixed-language style of the student’s input (or uploaded image if no text was typed).',
      'Respond EVERY field strictly in that exact same detected language, script, dialect, or mixed-language style.',
      isChat
        ? 'If the student switches to a different language in a follow-up message, immediately switch your response language to match their latest message.'
        : '',
      'Understand informal phrasing, regional expressions, transliterated text, and code-mixed messages wherever possible. Keep standard programming syntax, mathematical symbols, and chemical/physical formulas readable.',
      honestyRule,
    ]
      .filter(Boolean)
      .join(' ');
  }

  const targetLanguage = PRESET_LANGUAGE_LABELS[cleaned.toLowerCase()] ?? cleaned;
  return [
    `LANGUAGE INSTRUCTION: Write EVERY field of your response in ${targetLanguage}.`,
    isChat
      ? `However, if the student's latest message clearly switches to a different language, dialect, or mixed-language style (such as Hinglish or another native tongue), switch and reply in the language of their latest message.`
      : `If the student's input itself is written in a different language or mixed/transliterated style and clearly expects an answer in their native wording, respect the student's language naturally while keeping explanations clear.`,
    'Keep standard programming syntax, mathematical symbols, or well-known acronyms intact where appropriate.',
    honestyRule,
  ].join(' ');
}

function parseJsonSafely<T>(rawText: string): T {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(unfenced) as T;
}

export const PRIMARY_MODEL = 'gemini-3.5-flash-lite';
export const FALLBACK_MODEL = 'gemini-3.5-flash';

const defaultModelCooldownState: ModelCooldownStateMap = {};

function recordModelCooldown(
  model: string,
  err: unknown,
  cooldownState: ModelCooldownStateMap = defaultModelCooldownState
) {
  const rateInfo = parseRateLimitDetails(err);
  if (rateInfo.isRateLimit) {
    const cooldownMs = rateInfo.isDailyOrDisabledQuota
      ? 5 * 60 * 1000
      : Math.min(Math.max(rateInfo.retryDelayMs ?? 15_000, 5_000), 60_000);
    cooldownState[model] = {
      until: Date.now() + cooldownMs,
      isRateLimit: true,
      isDailyQuota: rateInfo.isDailyOrDisabledQuota,
    };
    return;
  }

  // Only cool down PRIMARY_MODEL on transient 503/network errors so requests route
  // straight to FALLBACK_MODEL briefly without locking out FALLBACK_MODEL itself.
  if (model === PRIMARY_MODEL && isTransientGeminiError(err)) {
    cooldownState[model] = {
      until: Date.now() + 15_000,
      isRateLimit: false,
      isDailyQuota: false,
    };
  }
}

function isRetryableModelFallback(err: unknown): boolean {
  return parseRateLimitDetails(err).isRateLimit || isTransientGeminiError(err);
}

async function generateContentWithFallback(
  ai: GoogleGenAI,
  contents: string | Content | Content[],
  config: {
    systemInstruction: string;
    responseMimeType?: string;
    responseSchema?: Record<string, unknown>;
  },
  thinkingLevel: ThinkingLevel = ThinkingLevel.LOW,
  cooldownState: ModelCooldownStateMap = defaultModelCooldownState,
  budget?: {
    perAttemptTimeoutMs?: number;
    totalDeadlineMs?: number;
    totalBudgetMs?: number;
    abortSignal?: AbortSignal;
  }
) {
  if (budget?.abortSignal?.aborted) {
    throw new ClientRequestAbortedError();
  }
  const now = Date.now();
  const totalDeadlineMs =
    budget?.totalDeadlineMs ?? now + (budget?.totalBudgetMs ?? DEFAULT_TOTAL_REQUEST_BUDGET_MS);
  const perAttemptTimeoutMs = budget?.perAttemptTimeoutMs ?? DEFAULT_PER_ATTEMPT_TIMEOUT_MS;
  const externalSignal = budget?.abortSignal;
  const primaryCooldown = cooldownState[PRIMARY_MODEL];
  const fallbackCooldown = cooldownState[FALLBACK_MODEL];
  const primaryInCooldown = (primaryCooldown?.until ?? 0) > now;
  const fallbackInCooldown = (fallbackCooldown?.until ?? 0) > now;

  // Fail fast ONLY when both models have active rate-limit/quota cooldowns
  if (
    primaryInCooldown &&
    fallbackInCooldown &&
    primaryCooldown.isRateLimit &&
    fallbackCooldown.isRateLimit
  ) {
    if (primaryCooldown.isDailyQuota && fallbackCooldown.isDailyQuota) {
      throw new UserSafeStudyError(
        'Free-tier AI daily request quota has been reached. Please try again later.',
        429
      );
    }
    const targetExpiryMs =
      primaryCooldown.isDailyQuota !== fallbackCooldown.isDailyQuota
        ? primaryCooldown.isDailyQuota
          ? fallbackCooldown.until
          : primaryCooldown.until
        : Math.max(primaryCooldown.until, fallbackCooldown.until);
    const waitSec = Math.max(1, Math.ceil((targetExpiryMs - now) / 1000));

    throw new UserSafeStudyError(
      `AI rate limit reached (free tier requests per minute). Please wait about ${waitSec} seconds and try again.`,
      429
    );
  }

  const runAttemptWithTimeout = (
    model: string,
    modelConfig: Record<string, unknown>
  ) => {
    if (externalSignal?.aborted) {
      throw new ClientRequestAbortedError();
    }
    const remainingMs = totalDeadlineMs - Date.now();
    if (remainingMs <= 1_000) {
      throw new TransientAttemptTimeoutError('The AI request took too long. Please try again.');
    }
    const attemptTimeoutMs = Math.min(perAttemptTimeoutMs, remainingMs);
    return runWithAbortTimeout(
      attemptTimeoutMs,
      (abortSignal) =>
        ai.models.generateContent({
          model,
          contents,
          config: {
            ...modelConfig,
            abortSignal,
          },
        }),
      'The AI request timed out.',
      externalSignal
    );
  };

  // If primary is cooled down and fallback is available, route directly to fallback with bounded transient retries
  if (primaryInCooldown && !fallbackInCooldown) {
    return await withRetry(
      () =>
        runAttemptWithTimeout(FALLBACK_MODEL, {
          ...config,
          thinkingConfig: { thinkingLevel },
        }),
      {
        maxTransientRetries: 3,
        maxRateLimitRetries: 1,
        baseDelayMs: 700,
        deadlineMs: totalDeadlineMs,
        minRemainingAfterSleepMs: 5_000,
        abortSignal: externalSignal,
      }
    ).catch((err) => {
      recordModelCooldown(FALLBACK_MODEL, err, cooldownState);
      throw err;
    });
  }

  try {
    // Fail over immediately when fallback is available; otherwise retry primary directly
    return await withRetry(
      () =>
        runAttemptWithTimeout(PRIMARY_MODEL, {
          ...config,
          thinkingConfig: { thinkingLevel },
        }),
      fallbackInCooldown
        ? {
            maxTransientRetries: 2,
            maxRateLimitRetries: 1,
            baseDelayMs: 700,
            deadlineMs: totalDeadlineMs,
            minRemainingAfterSleepMs: 5_000,
            abortSignal: externalSignal,
          }
        : { maxTransientRetries: 0, maxRateLimitRetries: 0, abortSignal: externalSignal }
    );
  } catch (err: unknown) {
    if (isClientRequestAbortedError(err) || externalSignal?.aborted) {
      throw new ClientRequestAbortedError();
    }
    if (!isRetryableModelFallback(err)) {
      throw err;
    }
    recordModelCooldown(PRIMARY_MODEL, err, cooldownState);

    if (fallbackInCooldown) {
      throw err;
    }

    try {
      return await withRetry(
        () =>
          runAttemptWithTimeout(FALLBACK_MODEL, {
            ...config,
            thinkingConfig: { thinkingLevel },
          }),
        {
          maxTransientRetries: 3,
          maxRateLimitRetries: 1,
          baseDelayMs: 700,
          deadlineMs: totalDeadlineMs,
          minRemainingAfterSleepMs: 5_000,
          abortSignal: externalSignal,
        }
      );
    } catch (fallbackErr: unknown) {
      recordModelCooldown(FALLBACK_MODEL, fallbackErr, cooldownState);
      throw fallbackErr;
    }
  }
}

interface StreamedContentResult {
  text: string;
  truncated: boolean;
  finishReason?: string;
}

async function collectBoundedStreamResponse(
  streamPromise: Promise<AsyncIterable<{ text?: string; candidates?: Array<{ finishReason?: unknown }> }>>,
  options: {
    timeoutMs: number;
    maxChars: number;
    maxSingleStringLength: number;
    abortController?: AbortController;
  }
): Promise<StreamedContentResult> {
  const signal = options.abortController?.signal;
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new ClientRequestAbortedError();
  }

  const deadline = Date.now() + options.timeoutMs;
  void streamPromise.catch(() => {});

  let initTimer: ReturnType<typeof setTimeout> | undefined;
  let onInitAbort: (() => void) | undefined;
  const stream = await Promise.race([
    streamPromise,
    new Promise<never>((_resolve, reject) => {
      initTimer = setTimeout(() => {
        const timeoutErr = new TransientAttemptTimeoutError('Quiz generation timed out.');
        options.abortController?.abort(timeoutErr);
        reject(timeoutErr);
      }, options.timeoutMs);

      if (signal) {
        onInitAbort = () => {
          reject(signal.reason instanceof Error ? signal.reason : new ClientRequestAbortedError());
        };
        signal.addEventListener('abort', onInitAbort, { once: true });
      }
    }),
  ]).finally(() => {
    if (initTimer !== undefined) clearTimeout(initTimer);
    if (signal && onInitAbort) signal.removeEventListener('abort', onInitAbort);
  });

  let buffer = '';
  let finishReason: string | undefined;
  let truncated = false;

  const iterator = stream[Symbol.asyncIterator]();
  try {
    while (true) {
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new ClientRequestAbortedError();
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        truncated = true;
        options.abortController?.abort();
        break;
      }

      let chunkTimer: ReturnType<typeof setTimeout> | undefined;
      let onChunkAbort: (() => void) | undefined;
      const nextResult = await Promise.race([
        iterator.next(),
        new Promise<never>((_resolve, reject) => {
          chunkTimer = setTimeout(() => {
            const timeoutErr = new TransientAttemptTimeoutError('Quiz stream chunk timed out.');
            options.abortController?.abort(timeoutErr);
            reject(timeoutErr);
          }, remainingMs);

          if (signal) {
            onChunkAbort = () => {
              reject(
                signal.reason instanceof Error ? signal.reason : new ClientRequestAbortedError()
              );
            };
            signal.addEventListener('abort', onChunkAbort, { once: true });
          }
        }),
      ]).finally(() => {
        if (chunkTimer !== undefined) clearTimeout(chunkTimer);
        if (signal && onChunkAbort) signal.removeEventListener('abort', onChunkAbort);
      });

      if (nextResult.done) break;
      const chunk = nextResult.value;
      if (typeof chunk.text === 'string' && chunk.text.length > 0) {
        buffer += chunk.text;
      }

      const reason = chunk.candidates?.[0]?.finishReason;
      if (reason) {
        finishReason = String(reason);
        if (finishReason === 'MAX_TOKENS' || finishReason === 'RECITATION') {
          truncated = true;
        }
      }

      if (
        buffer.length > options.maxChars ||
        hasRunawayJsonString(buffer, options.maxSingleStringLength)
      ) {
        truncated = true;
        options.abortController?.abort();
        break;
      }
    }
  } finally {
    if (typeof iterator.return === 'function') {
      void iterator.return().catch(() => {});
    }
  }

  return {
    text: buffer.trim(),
    truncated,
    finishReason,
  };
}

async function generateQuizStreamWithFallback(
  ai: GoogleGenAI,
  contents: string | Content | Content[],
  config: {
    systemInstruction: string;
    responseMimeType?: string;
    responseSchema?: Record<string, unknown>;
  },
  thinkingLevel: ThinkingLevel = ThinkingLevel.LOW,
  streamLimits: {
    timeoutMs: number;
    perAttemptTimeoutMs?: number;
    maxChars: number;
    maxSingleStringLength: number;
  } = { timeoutMs: 30_000, maxChars: 28_000, maxSingleStringLength: 6_000 },
  cooldownState: ModelCooldownStateMap = defaultModelCooldownState,
  externalSignal?: AbortSignal
): Promise<StreamedContentResult> {
  if (externalSignal?.aborted) {
    throw new ClientRequestAbortedError();
  }
  const now = Date.now();
  const deadlineMs = now + streamLimits.timeoutMs;
  const perAttemptStreamTimeoutMs = Math.min(
    streamLimits.perAttemptTimeoutMs ?? 22_000,
    streamLimits.timeoutMs
  );
  const primaryCooldown = cooldownState[PRIMARY_MODEL];
  const fallbackCooldown = cooldownState[FALLBACK_MODEL];
  const primaryInCooldown = (primaryCooldown?.until ?? 0) > now;
  const fallbackInCooldown = (fallbackCooldown?.until ?? 0) > now;

  if (
    primaryInCooldown &&
    fallbackInCooldown &&
    primaryCooldown.isRateLimit &&
    fallbackCooldown.isRateLimit
  ) {
    if (primaryCooldown.isDailyQuota && fallbackCooldown.isDailyQuota) {
      throw new UserSafeStudyError(
        'Free-tier AI daily request quota has been reached. Please try again later.',
        429
      );
    }
    const targetExpiryMs =
      primaryCooldown.isDailyQuota !== fallbackCooldown.isDailyQuota
        ? primaryCooldown.isDailyQuota
          ? fallbackCooldown.until
          : primaryCooldown.until
        : Math.max(primaryCooldown.until, fallbackCooldown.until);
    const waitSec = Math.max(1, Math.ceil((targetExpiryMs - now) / 1000));

    throw new UserSafeStudyError(
      `AI rate limit reached (free tier requests per minute). Please wait about ${waitSec} seconds and try again.`,
      429
    );
  }

  const runStreamAttempt = async (
    model: string,
    modelConfig: Record<string, unknown>
  ) => {
    if (externalSignal?.aborted) {
      throw new ClientRequestAbortedError();
    }
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 1_000) {
      throw new TransientAttemptTimeoutError('Quiz generation timed out.');
    }
    const abortController = new AbortController();
    const onExternalAbort = () => {
      abortController.abort(new ClientRequestAbortedError());
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
      const result = await collectBoundedStreamResponse(
        ai.models.generateContentStream({
          model,
          contents,
          config: {
            ...modelConfig,
            abortSignal: abortController.signal,
          },
        }),
        {
          ...streamLimits,
          timeoutMs: Math.min(perAttemptStreamTimeoutMs, remainingMs),
          abortController,
        }
      );
      if (externalSignal?.aborted) {
        throw new ClientRequestAbortedError();
      }
      return result;
    } catch (err) {
      if (externalSignal?.aborted) {
        throw new ClientRequestAbortedError();
      }
      throw err;
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };

  const runFallbackStream = () =>
    withRetry(
      () =>
        runStreamAttempt(FALLBACK_MODEL, {
          ...config,
          thinkingConfig: { thinkingLevel },
        }),
      {
      maxTransientRetries: 2,
      maxRateLimitRetries: 1,
      baseDelayMs: 600,
      deadlineMs,
      minRemainingAfterSleepMs: 5_000,
      abortSignal: externalSignal,
    });

  if (primaryInCooldown && !fallbackInCooldown) {
    try {
      return await runFallbackStream();
    } catch (err) {
      recordModelCooldown(FALLBACK_MODEL, err, cooldownState);
      throw err;
    }
  }

  try {
    return await withRetry(
      () =>
        runStreamAttempt(PRIMARY_MODEL, {
          ...config,
          thinkingConfig: { thinkingLevel },
        }),
      fallbackInCooldown
        ? {
            maxTransientRetries: 2,
            maxRateLimitRetries: 1,
            baseDelayMs: 600,
            deadlineMs,
            minRemainingAfterSleepMs: 5_000,
            abortSignal: externalSignal,
          }
        : { maxTransientRetries: 0, maxRateLimitRetries: 0, abortSignal: externalSignal }
    );
  } catch (err: unknown) {
    if (isClientRequestAbortedError(err) || externalSignal?.aborted) {
      throw new ClientRequestAbortedError();
    }
    if (!isRetryableModelFallback(err)) {
      throw err;
    }
    recordModelCooldown(PRIMARY_MODEL, err, cooldownState);

    if (fallbackInCooldown) {
      throw err;
    }

    try {
      return await runFallbackStream();
    } catch (fallbackErr: unknown) {
      recordModelCooldown(FALLBACK_MODEL, fallbackErr, cooldownState);
      throw fallbackErr;
    }
  }
}

function formatOptionalConversationContext(
  conversationHistory?: SolveHistoryTurn[]
): string {
  const recentHistory = (conversationHistory || [])
    .filter((m) => m && typeof m.text === 'string' && m.text.trim().length > 0)
    .slice(-6);
  if (recentHistory.length === 0) return '';
  const formatted = recentHistory
    .map((m) => `${m.role === 'user' ? 'Student' : 'StudyMate AI'}: ${m.text.trim().slice(0, 1200)}`)
    .join('\n---\n');
  return `Previous conversation context (use this context if the student refers to earlier topics, examples, or data):\n${formatted}`;
}

export async function generateExplanation(
  topic: string,
  language: LanguageCode,
  learningMode: LearningModeId,
  conversationHistory?: SolveHistoryTurn[],
  userId?: string,
  runtimeDeps?: StudyRuntimeDeps
): Promise<ExplainResponse> {
  const dedupeKey = buildStudyOperationKey('explain', userId, [
    topic.trim(),
    language,
    learningMode,
    (conversationHistory ?? []).map((m) => [m.role, m.text]),
  ]);
  const inFlight = runtimeDeps?.inFlight ?? defaultInFlightDeduplicator;
  const resolveClient = runtimeDeps?.getClient ?? getClient;
  const cooldownState = runtimeDeps?.modelCooldownState ?? defaultModelCooldownState;

  return inFlight.runUserScopedInFlight(
    dedupeKey,
    async (abortSignal) => {
      const ai = resolveClient();
      const langInstruction = buildLanguageInstruction(language);
      const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];
      const contextBlock = formatOptionalConversationContext(conversationHistory);
      const prompt = [
        contextBlock,
        `Student input (topic, concept, or question): "${topic}"\n\nTeach this clearly and thoroughly for a student.`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const response = await generateContentWithFallback(
        ai,
        prompt,
        {
          systemInstruction: [
              'You are StudyMate AI, a general-purpose, expert multilingual tutor.',
              GENERAL_PEDAGOGY_GUIDANCE,
              langInstruction,
              modeGuidance,
              'Break difficult concepts into 4 to 6 clear, progressive steps starting from fundamentals and moving toward deeper concepts. Include a concrete, relatable real-world example, 3 to 4 crisp takeaways, and a Glossary of 4 to 6 key subject-specific vocabulary terms used in your explanation (each with a crisp definition and short context example).',
            ].join(' '),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                detectedLanguage: {
                  type: Type.STRING,
                  description: 'Human-readable name of the detected/used response language (e.g., "English", "हिन्दी", "Hinglish", "Español", "தமிழ்").',
                },
                title: { type: Type.STRING, description: 'Clear topic title in the target language.' },
                summary: {
                  type: Type.STRING,
                  description: 'A 2-3 sentence intuitive overview of the topic or direct answer to the question.',
                },
                coreExplanation: {
                  type: Type.STRING,
                  description:
                    'A clear, student-friendly explanation starting from basic concepts and building up to advanced ideas, tailored to the chosen learning mode.',
                },
                realWorldExample: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    scenario: {
                      type: Type.STRING,
                      description: 'A concrete everyday or practical scenario illustrating the concept.',
                    },
                    connection: {
                      type: Type.STRING,
                      description: 'How this scenario directly demonstrates the core idea.',
                    },
                  },
                  required: ['title', 'scenario', 'connection'],
                },
                steps: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      stepNumber: { type: Type.INTEGER },
                      heading: { type: Type.STRING },
                      detail: { type: Type.STRING },
                    },
                    required: ['stepNumber', 'heading', 'detail'],
                  },
                },
                keyTakeaways: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                glossary: {
                  type: Type.ARRAY,
                  description:
                    '4 to 6 essential subject-specific vocabulary terms, acronyms, or concepts appearing in this explanation.',
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      term: {
                        type: Type.STRING,
                        description: 'Exact key term, acronym, or concept name.',
                      },
                      definition: {
                        type: Type.STRING,
                        description: 'Clear, beginner-friendly 1 to 2 sentence definition in the target language.',
                      },
                      contextExample: {
                        type: Type.STRING,
                        description: 'Short 1-sentence example showing how the term applies to this topic.',
                      },
                    },
                    required: ['term', 'definition', 'contextExample'],
                  },
                },
              },
              required: [
                'title',
                'summary',
                'coreExplanation',
                'realWorldExample',
                'steps',
                'keyTakeaways',
                'glossary',
              ],
            },
          },
          ThinkingLevel.LOW,
          cooldownState,
          { ...runtimeDeps?.requestBudget, abortSignal }
        );

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new UserSafeStudyError('The AI returned an empty explanation. Please try again.', 502);
      }

      const parsed = parseJsonSafely<ExplainResponse>(rawText);
      const cleanedGlossary = Array.isArray(parsed.glossary)
        ? parsed.glossary
            .filter(
              (item) =>
                item &&
                typeof item.term === 'string' &&
                item.term.trim().length > 0 &&
                typeof item.definition === 'string' &&
                item.definition.trim().length > 0
            )
            .slice(0, 8)
            .map((item) => ({
              term: item.term.trim(),
              definition: item.definition.trim(),
              contextExample:
                typeof item.contextExample === 'string' && item.contextExample.trim()
                  ? item.contextExample.trim()
                  : undefined,
            }))
        : [];

      return {
        ...parsed,
        glossary: cleanedGlossary,
      };
    },
    runtimeDeps?.abortSignal
  );
}

interface RawSolvePayload extends SolveResponse {
  verificationSpec?: VerificationSpec;
}

const SOLVE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isReadable: {
      type: Type.BOOLEAN,
      description:
        'True if the question from text or image could be read; false if the image is blurry, blank, or contains no readable question.',
    },
    isAmbiguous: {
      type: Type.BOOLEAN,
      description:
        'True if essential values, equations, conditions, or parts of an uploaded image are missing or ambiguous so the question cannot be solved without guessing.',
    },
    clarificationQuestion: {
      type: Type.STRING,
      description:
        'If isAmbiguous is true, ask a concise, specific question in the target language requesting the missing or unclear information.',
    },
    errorReason: {
      type: Type.STRING,
      description: 'If isReadable is false, a clear explanation of why the image could not be solved.',
    },
    detectedLanguage: {
      type: Type.STRING,
      description: 'Human-readable name of the detected/used response language (e.g., "English", "Hinglish", "Español", "العربية").',
    },
    detectedQuestion: {
      type: Type.STRING,
      description:
        'The exact question extracted from the image (preserving all symbols, signs, fractions, powers, and conditions) or restated cleanly from text.',
    },
    givenInfo: {
      type: Type.STRING,
      description:
        'Relevant given values, constraints, units, and what the question is asking us to find.',
    },
    subjectArea: {
      type: Type.STRING,
      description:
        'Subject area in the target language (e.g., Algebra, Calculus, Probability, Linear Algebra, Physics, Python, COA).',
    },
    methodSummary: {
      type: Type.STRING,
      description:
        'Beginner-friendly explanation of the overall method, concepts, and formulas used before diving into the steps.',
    },
    steps: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepNumber: { type: Type.INTEGER },
          stage: {
            type: Type.STRING,
            description:
              'Optional section/stage name for grouping lengthy solutions (e.g., "Stage 1: Setup & Substitution").',
          },
          title: { type: Type.STRING },
          work: {
            type: Type.STRING,
            description:
              'Readable line-by-line math equations, substitutions, intermediate arithmetic, logical trace, or fenced code block (e.g., ```python\\n...\\n```, ```java\\n...\\n```, ```cpp\\n...\\n```, ```javascript\\n...\\n```) for this step. Keep exact indentation and syntax; do not mix narrative prose inside code fences.',
          },
          explanation: {
            type: Type.STRING,
            description:
              'Simple-language explanation of WHY this step is performed, the formula/rule used, and how values are substituted. Use inline backticks for code identifiers (e.g., `total_weight`, `System.out.println`).',
          },
        },
        required: ['stepNumber', 'title', 'work', 'explanation'],
      },
    },
    finalAnswer: {
      type: Type.STRING,
      description:
        'The clear, exact final answer or computed result with units if applicable (or a fenced code block with language tag if the final answer is code).',
    },
    verificationTip: {
      type: Type.STRING,
      description:
        'A concrete explanation showing how to double-check or verify the final answer.',
    },
    keyConceptLearned: {
      type: Type.STRING,
      description:
        'A brief, clear takeaway explaining the main concept or principle learned from this problem.',
    },
    verificationSpec: {
      type: Type.OBJECT,
      description:
        'Structured machine-checkable math specification in standard mathjs syntax (* for multiplication, / for division, ^ for exponent, [[a,b],[c,d]] for matrices) so an independent calculator can verify the work.',
      properties: {
        problemType: {
          type: Type.STRING,
          description:
            'One of: arithmetic, equation, matrix, probability, calculus, algorithm, combinatorics, graph, dp, general',
        },
        expressionToEvaluate: {
          type: Type.STRING,
          description:
            'Exact mathjs expression for the calculation (e.g., "3/4 + 5/8", "[[1,2],[3,4]] * [[5,6],[7,8]]", "(0.6 * 0.03) / (0.6 * 0.03 + 0.4 * 0.05)").',
        },
        expectedNumericOrMatrixResult: {
          type: Type.STRING,
          description:
            'ONLY a pure mathjs literal with NO text, NO units, NO parenthetical notes (e.g., "11/8", "[[19,22],[43,50]]", "9/19").',
        },
        equationLhs: {
          type: Type.STRING,
          description: 'Left-hand side of the original equation in mathjs syntax (e.g., "2*x + 5").',
        },
        equationRhs: {
          type: Type.STRING,
          description: 'Right-hand side of the original equation in mathjs syntax (e.g., "17").',
        },
        variableName: {
          type: Type.STRING,
          description: 'Single variable name solved for (e.g., "x").',
        },
        candidateSolutions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'ONLY pure mathjs numbers/fractions with NO variable names or prose (e.g., ["6"] or ["1/2", "2"]).',
        },
        intermediateChecks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING },
              expression: { type: Type.STRING },
              claimedValue: { type: Type.STRING },
            },
            required: ['label', 'expression', 'claimedValue'],
          },
        },
        derivativeCheck: {
          type: Type.OBJECT,
          properties: {
            originalExpr: { type: Type.STRING },
            variable: { type: Type.STRING },
            claimedDerivative: { type: Type.STRING },
          },
          required: ['originalExpr', 'variable', 'claimedDerivative'],
        },
        algorithmSpec: {
          type: Type.OBJECT,
          description:
            'Populate whenever solving LCS, Subset Sum, Weighted Interval Scheduling, Prim MST, 0/1 Knapsack, Combinatorics (nCr/nPr/factorial), Shortest Path, or CPU Scheduling so our deterministic algorithmic engine can verify correctness and optimality.',
          properties: {
            algorithmType: {
              type: Type.STRING,
              description:
                'One of: lcs, subset_sum, weighted_interval_scheduling, mst_prim, knapsack_01, combinatorics, shortest_path, cpu_scheduling',
            },
            stringA: { type: Type.STRING },
            stringB: { type: Type.STRING },
            claimedLcsLength: { type: Type.INTEGER },
            claimedDistinctLcsCount: { type: Type.INTEGER },
            claimedDistinctLcsStrings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            numbers: {
              type: Type.ARRAY,
              items: { type: Type.NUMBER },
            },
            targetSum: { type: Type.NUMBER },
            claimedSubsetExists: { type: Type.BOOLEAN },
            claimedSubsets: {
              type: Type.ARRAY,
              items: {
                type: Type.ARRAY,
                items: { type: Type.NUMBER },
              },
            },
            claimedSubsetCount: { type: Type.INTEGER },
            requireAllSubsets: { type: Type.BOOLEAN },
            intervals: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  start: { type: Type.NUMBER },
                  end: { type: Type.NUMBER },
                  weight: { type: Type.NUMBER },
                },
                required: ['start', 'end', 'weight'],
              },
            },
            claimedMaxWeight: { type: Type.NUMBER },
            claimedSelectedIntervals: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  start: { type: Type.NUMBER },
                  end: { type: Type.NUMBER },
                  weight: { type: Type.NUMBER },
                },
                required: ['start', 'end', 'weight'],
              },
            },
            vertices: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            edges: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  u: { type: Type.STRING },
                  v: { type: Type.STRING },
                  weight: { type: Type.NUMBER },
                },
                required: ['u', 'v', 'weight'],
              },
            },
            startVertex: { type: Type.STRING },
            claimedMstEdges: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  u: { type: Type.STRING },
                  v: { type: Type.STRING },
                  weight: { type: Type.NUMBER },
                },
                required: ['u', 'v', 'weight'],
              },
            },
            claimedMstWeight: { type: Type.NUMBER },
            knapsackCapacity: { type: Type.INTEGER },
            knapsackItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  weight: { type: Type.INTEGER },
                  value: { type: Type.NUMBER },
                },
                required: ['weight', 'value'],
              },
            },
            claimedKnapsackValue: { type: Type.NUMBER },
            combinatoricsOp: {
              type: Type.STRING,
              description: 'One of: nCr, nPr, factorial',
            },
            n: { type: Type.INTEGER },
            r: { type: Type.INTEGER },
            claimedCount: { type: Type.STRING },
            sourceVertex: { type: Type.STRING },
            targetVertex: { type: Type.STRING },
            claimedShortestDistance: { type: Type.NUMBER },
            claimedPath: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            schedulingAlgorithm: {
              type: Type.STRING,
              description:
                'One of: fcfs, sjf, srtf, priority_np, priority_p, round_robin',
            },
            processes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  pid: { type: Type.STRING },
                  arrivalTime: { type: Type.NUMBER },
                  burstTime: { type: Type.NUMBER },
                  priority: { type: Type.NUMBER },
                },
                required: ['pid', 'arrivalTime', 'burstTime'],
              },
            },
            timeQuantum: { type: Type.NUMBER },
            priorityRule: {
              type: Type.STRING,
              description: 'One of: lower_is_higher, higher_is_higher',
            },
            contextSwitchTime: { type: Type.NUMBER },
            claimedAvgWaitingTime: { type: Type.NUMBER },
            claimedAvgTurnaroundTime: { type: Type.NUMBER },
            claimedCompletionTimes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  pid: { type: Type.STRING },
                  value: { type: Type.NUMBER },
                },
                required: ['pid', 'value'],
              },
            },
            claimedWaitingTimes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  pid: { type: Type.STRING },
                  value: { type: Type.NUMBER },
                },
                required: ['pid', 'value'],
              },
            },
            claimedTurnaroundTimes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  pid: { type: Type.STRING },
                  value: { type: Type.NUMBER },
                },
                required: ['pid', 'value'],
              },
            },
            claimedExecutionOrder: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['algorithmType'],
        },
      },
      required: ['problemType'],
    },
  },
  required: [
    'isReadable',
    'isAmbiguous',
    'detectedQuestion',
    'givenInfo',
    'subjectArea',
    'methodSummary',
    'steps',
    'finalAnswer',
    'verificationTip',
    'keyConceptLearned',
    'verificationSpec',
  ],
};

function buildSolveSystemInstruction(
  langInstruction: string,
  modeGuidance: string
): string {
  return [
    'You are StudyMate AI, a patient, rigorous, high-quality multilingual tutor who helps students genuinely understand how and why an answer is obtained.',
    GENERAL_PEDAGOGY_GUIDANCE,
    langInstruction,
    modeGuidance,
    'DETAILED TUTOR & ACCURACY RULES:',
    '1. Parse the entire question carefully. Preserve all mathematical symbols, signs, exponents, fractions, matrix brackets, and conditions. If reading an image, transcribe the exact question faithfully in `detectedQuestion`.',
    '2. NEVER invent missing numbers, dimensions, or assumptions. If the question is missing essential information or part of an uploaded image is too unclear/cropped to be certain, set `isAmbiguous` to true and explain what needs clarification in `clarificationQuestion`. If an image is blank or unreadable, set `isReadable` to false and explain in `errorReason`.',
    '3. Explain in a beginner-friendly manner and introduce any formula or rule when it first appears.',
    '4. Use AS MANY STEPS AS NECESSARY — NEVER cap steps and NEVER bundle multiple separate calculations into one step. Each item in `steps` must represent ONE atomic calculation or transformation.',
    '5. For lengthy or multi-part problems, group steps using `stage`. For every important step, show exact work in `work` and explain WHY it is done, the formula used, and how values are substituted in `explanation`.',
    '6. Actually SOLVE the problem completely. Double-check every sign, fraction, matrix row-by-column dot product, probability denominator, DP transition, subset case, distinct count (never double-count duplicates or miss valid cases), and graph edge weight before finalizing.',
    '7. Populate `verificationSpec` accurately in standard `mathjs` syntax (`*`, `/`, `^`, `[[a,b],[c,d]]`) so our independent deterministic verifier can check your result and intermediate steps. For equations, include `equationLhs`, `equationRhs`, `variableName`, and all `candidateSolutions`. For arithmetic/matrices/probability, include `expressionToEvaluate`, `expectedNumericOrMatrixResult`, and `intermediateChecks`. For algorithmic/DP/graph/combinatorics/OS scheduling problems (LCS with distinct LCS strings & count, Subset Sum with all valid subsets, Weighted Interval Scheduling with globally optimal schedule & max weight, Prim\'s MST with BOTH selected edges in selection order and total weight clearly stated in `finalAnswer`, 0/1 Knapsack, nCr/nPr, Dijkstra shortest path, and CPU Scheduling — FCFS, SJF, SRTF, Non-Preemptive Priority, Preemptive Priority, Round Robin), set `problemType` appropriately (`algorithm`, `dp`, `graph`, or `combinatorics`) and ALWAYS populate `verificationSpec.algorithmSpec` with exact problem inputs and claimed outputs (for CPU Scheduling, set `algorithmType: "cpu_scheduling"`, `schedulingAlgorithm`, exact `processes`, `timeQuantum`/`priorityRule`/`contextSwitchTime` if applicable, Gantt execution order, CT, TAT = CT - AT, WT = TAT - BT, `claimedAvgWaitingTime`, and `claimedAvgTurnaroundTime`).',
    '8. CODE FORMATTING RULE (ALL PROGRAMMING LANGUAGES): Whenever a step or final answer contains code in ANY language (Python, Java, C, C++, JavaScript, TypeScript, Go, Rust, C#, SQL, Bash, HTML, CSS, etc.), wrap code inside `work` or `finalAnswer` in a standard fenced markdown block with the exact language tag (e.g., ```python, ```java, ```c, ```cpp, ```javascript, ```sql), preserve exact indentation, line breaks, operators, brackets, comments, strings, and identifiers (never split or add spaces inside `total_weight`, `next_node`, `System.out.println`, `console.log`), and keep narrative explanations separate in `explanation` (referencing code symbols in inline backticks like `total_weight`).',
    '9. CONVERSATION CONTEXT RETENTION: If prior conversation turns are supplied and the student refers back to an earlier problem (e.g. "solve the same problem using non-preemptive scheduling", "now with time quantum 2"), reuse the exact process table, numbers, or equations from the prior conversation rather than asking them to re-enter data.',
    '10. At the end, clearly provide: `finalAnswer`, `verificationTip`, and `keyConceptLearned`.',
  ].join(' ');
}

export interface SolveHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export function buildContextAwareSolvePrompt(
  questionText: string,
  conversationHistory?: SolveHistoryTurn[]
): string {
  const cleanQuestion = questionText.trim();
  const recentHistory = (conversationHistory || [])
    .filter((m) => m && typeof m.text === 'string' && m.text.trim().length > 0)
    .slice(-6);

  if (recentHistory.length === 0) {
    return `Read this entire student question or problem carefully. Do not invent missing values. If it is ambiguous, ask for clarification; otherwise teach and solve it completely step by step:\n"${cleanQuestion}"`;
  }

  const formattedHistory = recentHistory
    .map((m) => `${m.role === 'user' ? 'Student' : 'StudyMate AI'}: ${m.text.trim().slice(0, 1500)}`)
    .join('\n---\n');

  return [
    'Previous conversation context (use any process table, parameters, equations, or numbers defined earlier if the student refers back to the same problem or a variation):',
    formattedHistory,
    '',
    `Current student request: "${cleanQuestion}"`,
    '',
    'If the student asks to re-solve "the same problem", "that problem", "above", or switches algorithms/rules (such as non-preemptive vs preemptive or changing time quantum), extract the exact inputs from the previous conversation context above and solve completely without asking them to repeat the data. Only ask for clarification if essential parameters are absent from BOTH the current request and the prior context.',
  ].join('\n');
}

export async function solveQuestion(
  questionText: string,
  image: { mimeType: 'image/png' | 'image/jpeg'; data: string } | undefined,
  language: LanguageCode,
  learningMode: LearningModeId,
  conversationHistory?: SolveHistoryTurn[],
  userId?: string,
  runtimeDeps?: StudyRuntimeDeps
): Promise<SolveResponse> {
  const dedupeKey = buildStudyOperationKey('solve', userId, [
    questionText.trim(),
    image ? [image.mimeType, image.data] : null,
    language,
    learningMode,
    (conversationHistory ?? []).map((m) => [m.role, m.text]),
  ]);
  const inFlight = runtimeDeps?.inFlight ?? defaultInFlightDeduplicator;
  const resolveClient = runtimeDeps?.getClient ?? getClient;
  const cooldownState = runtimeDeps?.modelCooldownState ?? defaultModelCooldownState;

  return inFlight.runUserScopedInFlight(
    dedupeKey,
    async (abortSignal) => {
      const ai = resolveClient();
      const langInstruction = buildLanguageInstruction(language);
      const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];
      const systemInstruction = buildSolveSystemInstruction(langInstruction, modeGuidance);

      const parts: Part[] = [];
      if (image) {
        parts.push({
          inlineData: {
            mimeType: image.mimeType,
            data: image.data,
          },
        });
      }

      const textPrompt = image
        ? questionText
          ? `Read the entire question or problem from the uploaded image carefully (preserving all symbols, numbers, signs, and conditions), following these extra student instructions: "${questionText}". If anything is unclear or missing, ask for clarification instead of guessing; otherwise solve it completely step by step.`
          : 'Read the entire question or problem from the uploaded image carefully (preserving all symbols, numbers, signs, and conditions). If anything is unclear or missing, ask for clarification instead of guessing; otherwise solve it completely step by step.'
        : buildContextAwareSolvePrompt(questionText, conversationHistory);

      parts.push({ text: textPrompt });

      const totalDeadlineMs =
        runtimeDeps?.requestBudget?.totalDeadlineMs ??
        Date.now() + (runtimeDeps?.requestBudget?.totalBudgetMs ?? DEFAULT_TOTAL_REQUEST_BUDGET_MS);

      const response = await generateContentWithFallback(
        ai,
        { role: 'user', parts },
        {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: SOLVE_RESPONSE_SCHEMA,
        },
        ThinkingLevel.MEDIUM,
        cooldownState,
        {
          perAttemptTimeoutMs: runtimeDeps?.requestBudget?.perAttemptTimeoutMs,
          totalDeadlineMs,
          abortSignal,
        }
      );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new UserSafeStudyError('The AI returned an empty solution. Please try again.', 502);
  }

  let parsed = parseJsonSafely<RawSolvePayload>(rawText);

  if (!parsed.isReadable || parsed.isAmbiguous) {
    const { verificationSpec: _ignored, ...cleanPayload } = parsed;
    return {
      ...cleanPayload,
      verificationStatus: 'unverified',
      verificationDetails: parsed.isAmbiguous
        ? 'Question requires clarification before solving.'
        : 'Image could not be read reliably.',
    };
  }

  // Independent deterministic verification via mathjs
  let verification = verifyMathSolution(
    parsed.detectedQuestion || questionText,
    parsed.verificationSpec,
    parsed.finalAnswer
  );

  // Automatic correction pass if deterministic verification detects an error and budget remains
  if (
    verification.status === 'failed' &&
    !abortSignal?.aborted &&
    totalDeadlineMs - Date.now() >= 10_000
  ) {
    const repairPrompt = [
      `Original student input: "${questionText || parsed.detectedQuestion}"`,
      `Your previous answer was: "${parsed.finalAnswer}"`,
      `Independent deterministic verification FAILED with these exact discrepancies:`,
      ...verification.discrepancies.map((d) => `- ${d}`),
      verification.computedResult
        ? `Deterministic exact evaluation/algorithmic check produced: ${verification.computedResult}`
        : '',
      'Carefully re-solve the entire problem from scratch, fix every flawed intermediate step, finalAnswer, and `verificationSpec` (including `algorithmSpec` with exact distinct counts, complete valid subsets, globally optimal schedule, or all selected MST edges and total weight if applicable). Explain every step clearly.',
    ]
      .filter(Boolean)
      .join('\n');

    const repairParts: Part[] = [];
    if (image) {
      repairParts.push({
        inlineData: {
          mimeType: image.mimeType,
          data: image.data,
        },
      });
    }
    repairParts.push({ text: repairPrompt });

    try {
      const repairResponse = await generateContentWithFallback(
        ai,
        { role: 'user', parts: repairParts },
        {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: SOLVE_RESPONSE_SCHEMA,
        },
        ThinkingLevel.MEDIUM,
        cooldownState,
        {
          perAttemptTimeoutMs: runtimeDeps?.requestBudget?.perAttemptTimeoutMs,
          totalDeadlineMs,
          abortSignal,
        }
      );

      const repairRaw = (repairResponse.text ?? '').trim();
      if (repairRaw) {
        parsed = parseJsonSafely<RawSolvePayload>(repairRaw);
        verification = verifyMathSolution(
          parsed.detectedQuestion || questionText,
          parsed.verificationSpec,
          parsed.finalAnswer
        );
      }
    } catch (repairErr) {
      if (isClientRequestAbortedError(repairErr) || abortSignal?.aborted) {
        throw new ClientRequestAbortedError();
      }
      // Keep original parsed response and report honest failed verification status
    }
  }

      const finalVerificationDetails =
        verification.status === 'failed' &&
        verification.computedResult &&
        !verification.details.includes(verification.computedResult)
          ? `${verification.details} Corrected deterministic result: ${verification.computedResult}.`
          : verification.details;

      const { verificationSpec: _ignored, ...cleanResponse } = parsed;
      return {
        ...cleanResponse,
        verificationStatus: verification.status,
        verificationDetails: finalVerificationDetails,
        verifiedComputedResult: verification.computedResult,
      };
    },
    runtimeDeps?.abortSignal
  );
}

export function buildSmartNotesPrompt(
  topic: string,
  learningMode: LearningModeId
): string {
  const modeNote =
    learningMode === 'new'
      ? 'Keep explanations in simple, beginner-friendly language with everyday analogies before formal terms, while still covering every single requested topic in full.'
      : learningMode === 'revision'
        ? 'Emphasize high-yield exam takeaways, key distinctions, common mistakes, and conceptual traps while covering every single requested topic thoroughly.'
        : 'Progress logically step by step and cover every single requested topic thoroughly.';

  return [
    `Student request: "${topic}"`,
    '',
    'Generate comprehensive, well-structured smart study notes that address EVERY topic, subtopic, comparison, diagram/flow, example, conceptual trap, and revision requirement explicitly requested above.',
    modeNote,
    'Do NOT omit or skip any requested topic to make the notes shorter. Use Markdown tables for comparisons, fenced ```text flow/state-transition diagrams where processes or architectures are involved, beginner-friendly examples in every section, and conclude with a Quick Revision Summary section and active-recall checklist.',
  ].join('\n');
}

export function buildSmartNotesSystemInstruction(
  langInstruction: string,
  modeGuidance: string,
  learningMode: LearningModeId
): string {
  return [
    'You are StudyMate AI, a comprehensive, crystal-clear multilingual academic study coach creating high-retention, exam-ready and beginner-accessible revision notes.',
    GENERAL_PEDAGOGY_GUIDANCE,
    langInstruction,
    modeGuidance,
    learningMode === 'new'
      ? 'BEGINNER-FRIENDLY LANGUAGE RULE: Use plain, intuitive everyday wording and analogies before introducing formal jargon, and unpack every technical term immediately without omitting any requested subtopic.'
      : '',
    'SMART NOTES QUALITY & COMPLETENESS RULES:',
    '1. COMPLETE TOPIC COVERAGE (NO OMISSIONS): Identify EVERY topic, subtopic, comparison, diagram, exam point, and example explicitly requested in the student input. Create as many structured `sections` as needed (do NOT cap at 3-4 sections when multiple topics are requested, and NEVER drop or compress away a requested topic just to shorten the notes).',
    '2. MEANINGFUL EXPLANATIONS (NO SHALLOW DEFINITIONS): In each section `summary`, explain WHAT the concept is, WHY it exists, and HOW it works internally in clear, substantive prose. In `bullets`, list concrete mechanisms, components, steps, rules, or properties (typically 4-8 informative bullets per rich topic, avoiding vague 1-liners).',
    '3. TABLES FOR COMPARISONS: Whenever comparing two or more concepts, mechanisms, modes, or policies (e.g., Process vs Thread, Program vs Process, Preemptive vs Non-Preemptive, Paging vs Segmentation), include a clean Markdown pipe table (`| Aspect | Concept A | Concept B |\\n| --- | --- | --- |`) inside `section.summary`.',
    '4. DIAGRAMS & TEXT-BASED FLOWS: Whenever a topic involves a lifecycle, state transition, architecture, pipeline, or step-by-step sequence, include a clean fenced text diagram block (e.g., ```text\\n[New] --(admitted)--> [Ready] --(dispatch)--> [Running] --> [Terminated]\\n```) using crisp ASCII arrows (`-->`, `<-->`, `+-->`) inside `section.summary`, and explain every state/step and transition trigger clearly.',
    '5. EXAM CONCEPTS, COMMON MISTAKES & CONCEPTUAL TRAPS: Whenever requested (or in Exam Revision Mode), include dedicated, explicit coverage of high-yield exam concepts, common student mistakes, and conceptual traps, stating both the misconception and why the correct principle holds.',
    '6. BEGINNER-FRIENDLY EXAMPLES: Every section MUST include a concrete, easy-to-follow `example` (analogy, worked trace, real-world scenario, formula walkthrough, or short code snippet) that helps beginners see the concept in action.',
    '7. DOMAIN THOROUGHNESS (E.G. OPERATING SYSTEMS): When technical/OS process topics are requested, ensure full technical completeness: (a) Process State Transitions must cover New, Ready, Running, Waiting/Blocked, and Terminated (plus Suspended states when relevant) with transition triggers and a state diagram; (b) PCB contents must cover all standard fields (PID/PPID, Process State, Program Counter, CPU Registers/Stack Pointer, Scheduling Info, Memory Management Info, Accounting Info, I/O Status & Open Files) and their purpose; (c) Context Switching must detail every step (trap/interrupt -> kernel mode -> save context to PCB -> queue/scheduler selection -> restore next PCB & registers/memory map/TLB impact -> user mode -> resume) plus overhead cost; (d) Process vs Thread must include a structured comparison table.',
    '8. QUICK REVISION SUMMARY & ZERO FILLER: Avoid unnecessary repetition across `overview`, `summary`, `bullets`, and `keyDefinitions`. End `sections` with a focused final `"Quick Revision Summary"` section synthesizing key takeaways and relationships at a glance, populate `keyDefinitions` with crisp definitions for all important terms introduced, and write a concrete active-recall `quickReviewChecklist` covering all requested topics.',
  ]
    .filter(Boolean)
    .join(' ');
}

export async function generateSmartNotes(
  topic: string,
  language: LanguageCode,
  learningMode: LearningModeId,
  conversationHistory?: SolveHistoryTurn[],
  userId?: string,
  runtimeDeps?: StudyRuntimeDeps
): Promise<SmartNotesResponse> {
  const dedupeKey = buildStudyOperationKey('notes', userId, [
    topic.trim(),
    language,
    learningMode,
    (conversationHistory ?? []).map((m) => [m.role, m.text]),
  ]);
  const inFlight = runtimeDeps?.inFlight ?? defaultInFlightDeduplicator;
  const resolveClient = runtimeDeps?.getClient ?? getClient;
  const cooldownState = runtimeDeps?.modelCooldownState ?? defaultModelCooldownState;

  return inFlight.runUserScopedInFlight(
    dedupeKey,
    async (abortSignal) => {
      const ai = resolveClient();
      const langInstruction = buildLanguageInstruction(language);
      const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];
      const contextBlock = formatOptionalConversationContext(conversationHistory);
      const basePrompt = buildSmartNotesPrompt(topic, learningMode);
      const prompt = contextBlock ? `${contextBlock}\n\n${basePrompt}` : basePrompt;
      const systemInstruction = buildSmartNotesSystemInstruction(
        langInstruction,
        modeGuidance,
        learningMode
      );

      const response = await generateContentWithFallback(
        ai,
        prompt,
          {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                detectedLanguage: {
                  type: Type.STRING,
                  description: 'Human-readable name of the detected/used response language.',
                },
                topicTitle: {
                  type: Type.STRING,
                  description: 'Clear, accurate title reflecting all requested topics.',
                },
                overview: {
                  type: Type.STRING,
                  description:
                    'Concise high-level orientation explaining how the covered topics connect together, without repeating section details verbatim.',
                },
                sections: {
                  type: Type.ARRAY,
                  description:
                    'Ordered list of structured sections covering EVERY topic and subtopic explicitly requested by the user (use as many sections as needed; never omit requested topics to save space), plus exam traps if requested and a concluding Quick Revision Summary section.',
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      heading: {
                        type: Type.STRING,
                        description: 'Clear section heading naming the specific topic/subtopic.',
                      },
                      summary: {
                        type: Type.STRING,
                        description:
                          'Substantive conceptual explanation of what it is, why it matters, and how it works. Include Markdown pipe tables (| Col | Col |\\n| --- | --- |) for comparisons and fenced ```text flow/state-transition diagrams where processes, lifecycles, or architectures apply.',
                      },
                      bullets: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description:
                          'Substantive, non-repetitive bullet points detailing mechanisms, components, transition triggers, rules, or pitfalls.',
                      },
                      example: {
                        type: Type.STRING,
                        description:
                          'Concrete beginner-friendly walkthrough, everyday analogy, trace, or short code/formula example illustrating the concept.',
                      },
                    },
                    required: ['heading', 'summary', 'bullets', 'example'],
                  },
                },
                keyDefinitions: {
                  type: Type.ARRAY,
                  description:
                    'Crisp formal definitions for all important technical terms covered across the requested topics.',
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      term: { type: Type.STRING },
                      definition: { type: Type.STRING },
                    },
                    required: ['term', 'definition'],
                  },
                },
                quickReviewChecklist: {
                  type: Type.ARRAY,
                  description:
                    'Actionable active-recall revision checklist items covering every requested topic, comparison, and exam trap.',
                  items: { type: Type.STRING },
                },
              },
              required: ['topicTitle', 'overview', 'sections', 'keyDefinitions', 'quickReviewChecklist'],
            },
          },
          ThinkingLevel.MEDIUM,
          cooldownState,
          { ...runtimeDeps?.requestBudget, abortSignal }
        );

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          throw new UserSafeStudyError('The AI returned empty notes. Please try again.', 502);
        }

        const parsed = parseJsonSafely<SmartNotesResponse>(rawText);
        return {
          detectedLanguage: parsed.detectedLanguage,
          topicTitle: (parsed.topicTitle || topic).trim(),
          overview: (parsed.overview || '').trim(),
          sections: Array.isArray(parsed.sections)
            ? parsed.sections.map((section) => ({
                heading: String(section?.heading || '').trim(),
                summary: String(section?.summary || '').trim(),
                bullets: Array.isArray(section?.bullets)
                  ? section.bullets.map((b) => String(b || '').trim()).filter(Boolean)
                  : [],
                example: String(section?.example || '').trim(),
              }))
            : [],
          keyDefinitions: Array.isArray(parsed.keyDefinitions)
            ? parsed.keyDefinitions
                .map((def) => ({
                  term: String(def?.term || '').trim(),
                  definition: String(def?.definition || '').trim(),
                }))
                .filter((def) => def.term && def.definition)
            : [],
          quickReviewChecklist: Array.isArray(parsed.quickReviewChecklist)
            ? parsed.quickReviewChecklist.map((item) => String(item || '').trim()).filter(Boolean)
            : [],
        };
    },
    runtimeDeps?.abortSignal
  );
}

export async function generateQuiz(
  topic: string,
  language: LanguageCode,
  learningMode: LearningModeId,
  conversationHistory?: SolveHistoryTurn[],
  runtimeDeps?: StudyRuntimeDeps,
  userId?: string
): Promise<QuizResponse> {
  const dedupeKey = buildStudyOperationKey('quiz', userId, [
    topic.trim(),
    language,
    learningMode,
    (conversationHistory ?? []).map((m) => [m.role, m.text]),
  ]);
  const inFlight = runtimeDeps?.inFlight ?? defaultInFlightDeduplicator;
  const resolveClient = runtimeDeps?.getClient ?? getClient;
  const cooldownState = runtimeDeps?.modelCooldownState ?? defaultModelCooldownState;

  return inFlight.runUserScopedInFlight(
    dedupeKey,
    async (abortSignal) => {
      const ai = resolveClient();
      const langInstruction = buildLanguageInstruction(language);
      const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];
      const contextBlock = formatOptionalConversationContext(conversationHistory);

  const quizSystemInstruction = [
    'You are StudyMate AI, a general-purpose educational assessment designer.',
    GENERAL_PEDAGOGY_GUIDANCE,
    langInstruction,
    modeGuidance,
    'QUIZ ACCURACY & VALIDATION RULES:',
    '1. Create multiple-choice questions progressing from foundational recall to applied problem solving. Each question MUST have EXACTLY 4 genuinely distinct options, a valid 0-based `correctIndex` (0, 1, 2, or 3), and a clear educational `explanation` agreeing 100% with `options[correctIndex]`.',
    '2. NUMERICAL / MATHEMATICAL / ALGORITHMIC MCQS: Calculate the exact answer FIRST before writing options. Ensure EXACTLY ONE option matches the verified numerical answer (never put two equivalent values like "8/3" and "2.67" or "0.5" and "50%", and never omit the true answer).',
    '3. MANDATORY VERIFICATION METADATA: Whenever ANY question is numerical, mathematical, algebraic, probabilistic, combinatorial, algorithmic, or CPU scheduling, populate EITHER `schedulingSpec` (with `isSchedulingNumerical: true`, `algorithm`, `processes`, `askedMetric`) OR `verificationSpec` so our deterministic engine can independently verify the answer. Inside `verificationSpec`, ALWAYS use concrete numerical `mathjs` syntax in `expressionToEvaluate` (e.g., "0.8 * (20 + 100) + 0.2 * (20 + 200)", "32 - log2(64) - log2(32)", "combinations(5, 2)"; NEVER a bare constant like "21", NEVER symbolic variable names like "n" or "k", and NEVER unsupported functions like "integrate(...)" or "limit(...)"), OR provide `equationLhs`/`equationRhs`/`variableName`/`candidateSolutions`, `derivativeCheck`, or `algorithmSpec`. Omit `schedulingSpec` and `verificationSpec` ONLY on purely conceptual, theoretical, or asymptotic Big-O questions; avoid numerical stateful-trace questions (like manual page-fault arrays) unless expressible via `schedulingSpec`, `algorithmSpec`, or a concrete `mathjs` expression.',
    '4. ZERO CONTRADICTIONS OR HEDGING: Never write self-corrections or hedging in `explanation` (e.g., "wait, actually", "let me recalculate", "none of the options", "closest value"). Your explanation, `correctIndex`, option text, and verification calculation must all agree identically.',
    '5. CONCISE & BOUNDED JSON OUTPUT: Keep every `question` focused (1–3 sentences), every option concise, and every `explanation` crisp (2–3 sentences, under 350 characters). Never repeat text, emit trailing whitespace loops, or add filler.',
  ].join(' ');

  const quizResponseSchema = {
    type: Type.OBJECT,
    properties: {
      detectedLanguage: {
        type: Type.STRING,
        description: 'Human-readable name of the detected/used response language.',
      },
      topicTitle: {
        type: Type.STRING,
        description: 'Concise quiz title.',
      },
      questions: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.INTEGER },
            question: {
              type: Type.STRING,
              description: 'Concise question stem (1 to 3 sentences).',
            },
            options: {
              type: Type.ARRAY,
              description: 'Exactly 4 short, distinct answer options.',
              items: { type: Type.STRING },
            },
            correctIndex: { type: Type.INTEGER },
            explanation: {
              type: Type.STRING,
              description: 'Clear, concise 2 to 3 sentence explanation under 350 characters.',
            },
            schedulingSpec: {
              type: Type.OBJECT,
              description:
                'Populate ONLY when this quiz question is a CPU Scheduling numerical calculation.',
              properties: {
                isSchedulingNumerical: { type: Type.BOOLEAN },
                algorithm: {
                  type: Type.STRING,
                  description: 'One of: fcfs, sjf, srtf, priority_np, priority_p, round_robin',
                },
                processes: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      pid: { type: Type.STRING },
                      arrivalTime: { type: Type.NUMBER },
                      burstTime: { type: Type.NUMBER },
                      priority: { type: Type.NUMBER },
                    },
                    required: ['pid', 'arrivalTime', 'burstTime'],
                  },
                },
                timeQuantum: { type: Type.NUMBER },
                priorityRule: {
                  type: Type.STRING,
                  description: 'One of: lower_is_higher, higher_is_higher',
                },
                contextSwitchTime: { type: Type.NUMBER },
                askedMetric: {
                  type: Type.STRING,
                  description:
                    'One of: awt, atat, ct_of_process, wt_of_process, tat_of_process, ct_map, wt_map, tat_map, order, context_switches',
                },
                targetProcessId: { type: Type.STRING },
              },
            },
            verificationSpec: {
              type: Type.OBJECT,
              description:
                'Populate ONLY when this quiz question requires numerical, algebraic, probability, calculus, or algorithmic calculation.',
              properties: {
                problemType: {
                  type: Type.STRING,
                  description:
                    'One of: arithmetic, equation, matrix, probability, calculus, algorithm, combinatorics, graph, dp',
                },
                expressionToEvaluate: {
                  type: Type.STRING,
                  description:
                    'Concrete numerical mathjs expression (e.g., "0.8*(20+100)+0.2*(20+200)", "32 - log2(64) - log2(32)"). NEVER a single constant or prose.',
                },
                expectedNumericOrMatrixResult: {
                  type: Type.STRING,
                  description:
                    'Pure mathjs number/fraction/matrix with NO units or prose (e.g., "140", "11/8", "[[4,4],[10,8]]").',
                },
                equationLhs: {
                  type: Type.STRING,
                  description: 'Left-hand side of equation in mathjs syntax (e.g., "2*x + 6").',
                },
                equationRhs: {
                  type: Type.STRING,
                  description: 'Right-hand side of equation in mathjs syntax (e.g., "14").',
                },
                variableName: { type: Type.STRING },
                candidateSolutions: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Pure mathjs numbers/fractions solved for variableName (e.g., ["4"]).',
                },
                derivativeCheck: {
                  type: Type.OBJECT,
                  properties: {
                    originalExpr: { type: Type.STRING },
                    variable: { type: Type.STRING },
                    claimedDerivative: { type: Type.STRING },
                  },
                },
                algorithmSpec: {
                  type: Type.OBJECT,
                  properties: {
                    algorithmType: {
                      type: Type.STRING,
                      description:
                        'One of: lcs, subset_sum, weighted_interval_scheduling, mst_prim, knapsack_01, combinatorics, shortest_path',
                    },
                    stringA: { type: Type.STRING },
                    stringB: { type: Type.STRING },
                    claimedLcsLength: { type: Type.INTEGER },
                    claimedDistinctLcsCount: { type: Type.INTEGER },
                    claimedDistinctLcsStrings: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    numbers: {
                      type: Type.ARRAY,
                      items: { type: Type.NUMBER },
                    },
                    targetSum: { type: Type.NUMBER },
                    claimedSubsetExists: { type: Type.BOOLEAN },
                    claimedSubsets: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.ARRAY,
                        items: { type: Type.NUMBER },
                      },
                    },
                    claimedSubsetCount: { type: Type.INTEGER },
                    intervals: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          start: { type: Type.NUMBER },
                          end: { type: Type.NUMBER },
                          weight: { type: Type.NUMBER },
                        },
                      },
                    },
                    claimedMaxWeight: { type: Type.NUMBER },
                    vertices: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    edges: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          u: { type: Type.STRING },
                          v: { type: Type.STRING },
                          weight: { type: Type.NUMBER },
                        },
                      },
                    },
                    startVertex: { type: Type.STRING },
                    claimedMstWeight: { type: Type.NUMBER },
                    sourceVertex: { type: Type.STRING },
                    targetVertex: { type: Type.STRING },
                    claimedShortestDistance: { type: Type.NUMBER },
                    combinatoricsOp: {
                      type: Type.STRING,
                      description: 'One of: nCr, nPr, factorial',
                    },
                    n: { type: Type.INTEGER },
                    r: { type: Type.INTEGER },
                    claimedCount: { type: Type.STRING },
                    knapsackCapacity: { type: Type.INTEGER },
                    knapsackItems: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          weight: { type: Type.INTEGER },
                          value: { type: Type.NUMBER },
                        },
                      },
                    },
                    claimedKnapsackValue: { type: Type.NUMBER },
                  },
                },
              },
            },
          },
          required: ['id', 'question', 'options', 'correctIndex', 'explanation'],
        },
      },
    },
    required: ['topicTitle', 'questions'],
  };

  const TARGET_COUNT = 5;
  const MAX_ATTEMPTS = 4;
  const TOTAL_BUDGET_MS = 65_000;
  const startedAt = Date.now();

  const acceptedQuestions: Array<{
    id: number;
    question: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  }> = [];
  const seenStems = new Set<string>();

  let detectedLanguage: string | undefined;
  let topicTitle = '';
  let rejectionFeedback: string[] = [];
  let sawParseOrTruncationFailure = false;
  let lastTimeoutError: unknown = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS && acceptedQuestions.length < TARGET_COUNT; attempt++) {
    if (abortSignal?.aborted) {
      throw new ClientRequestAbortedError();
    }
    const remainingBudgetMs = TOTAL_BUDGET_MS - (Date.now() - startedAt);
    if (remainingBudgetMs < 5_000) {
      break;
    }

    const needed = TARGET_COUNT - acceptedQuestions.length;
    const requestCount = attempt === 1 ? TARGET_COUNT : Math.min(TARGET_COUNT, needed + 2);
    const promptParts = [
      contextBlock,
      `Student input (topic, concept, or question): "${topic}"`,
      attempt === 1
        ? `Generate a ${TARGET_COUNT}-question multiple-choice quiz testing both foundational understanding and applied reasoning on this subject.`
        : `We still need ${needed} more verified question(s). Generate ${requestCount} replacement multiple-choice question(s) on this subject that DO NOT repeat these already-accepted questions:\n${acceptedQuestions.map((q, i) => `${i + 1}. ${q.question}`).join('\n')}`,
      rejectionFeedback.length > 0
        ? `PREVIOUS ATTEMPT ISSUES (fix EVERY issue below; populate concrete mathjs expressions/schedulingSpec for numericals, or use clear conceptual questions without verificationSpec; keep text concise and valid JSON):\n${rejectionFeedback.join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const perAttemptTimeoutMs = Math.min(
      runtimeDeps?.requestBudget?.quizStreamTimeoutMs ?? 30_000,
      remainingBudgetMs
    );
    const thinkingLevel =
      attempt === 1 && !sawParseOrTruncationFailure ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM;

    let streamRes: StreamedContentResult;
    try {
      streamRes = await generateQuizStreamWithFallback(
        ai,
        promptParts,
        {
          systemInstruction: quizSystemInstruction,
          responseMimeType: 'application/json',
          responseSchema: quizResponseSchema,
        },
        thinkingLevel,
        {
          timeoutMs: perAttemptTimeoutMs,
          perAttemptTimeoutMs: runtimeDeps?.requestBudget?.quizAttemptTimeoutMs,
          maxChars: 28_000,
          maxSingleStringLength: 6_000,
        },
        cooldownState,
        abortSignal
      );
    } catch (err: unknown) {
      if (isClientRequestAbortedError(err) || abortSignal?.aborted) {
        throw new ClientRequestAbortedError();
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (/timed out/i.test(msg)) {
        lastTimeoutError = err;
        rejectionFeedback = [
          '- Previous attempt took too long. Return concise questions, options, and short explanations under 250 characters.',
        ];
        continue;
      }
      throw err;
    }

    const rawText = streamRes.text;
    if (!rawText) {
      sawParseOrTruncationFailure = true;
      rejectionFeedback = ['- Previous response was empty. Return complete valid JSON questions.'];
      continue;
    }

    const parsed = parseQuizPayloadSafely(rawText, { isTruncated: streamRes.truncated });
    if (parsed.wasTruncatedOrMalformed) {
      sawParseOrTruncationFailure = true;
    }
    if (!detectedLanguage && parsed.detectedLanguage) {
      detectedLanguage = parsed.detectedLanguage;
    }
    if (!topicTitle && parsed.topicTitle) {
      topicTitle = parsed.topicTitle;
    }

    const candidates = parsed.questions;
    const currentFeedback: string[] = [];

    if (parsed.wasTruncatedOrMalformed) {
      currentFeedback.push(
        '- Previous JSON output was truncated or malformed. Keep every explanation under 250 characters and avoid repetition.'
      );
    }

    for (const rawQ of candidates) {
      if (acceptedQuestions.length >= TARGET_COUNT) break;
      if (!rawQ || typeof rawQ.question !== 'string' || !Array.isArray(rawQ.options)) {
        currentFeedback.push('- Candidate question missed required `question` or `options` array.');
        continue;
      }

      const normStem = rawQ.question.trim().toLowerCase();
      if (!normStem || seenStems.has(normStem)) {
        continue;
      }

      const candidate: QuizCandidateQuestion = {
        id: rawQ.id,
        question: rawQ.question.trim(),
        options: rawQ.options.map((o) => String(o ?? '').trim()).slice(0, 4),
        correctIndex:
          typeof rawQ.correctIndex === 'number' && Number.isInteger(rawQ.correctIndex)
            ? rawQ.correctIndex
            : -1,
        explanation: (rawQ.explanation || '').trim(),
        schedulingSpec: rawQ.schedulingSpec,
        verificationSpec: rawQ.verificationSpec,
      };

      const validation = validateQuizQuestion(candidate);
      if (validation.valid) {
        seenStems.add(normStem);
        acceptedQuestions.push({
          id: acceptedQuestions.length + 1,
          question: candidate.question,
          options: candidate.options,
          correctIndex: candidate.correctIndex,
          explanation: candidate.explanation,
        });
        continue;
      }

      const repaired = repairNumericalQuizQuestion(candidate);
      if (repaired && validateQuizQuestion(repaired).valid) {
        seenStems.add(normStem);
        acceptedQuestions.push({
          id: acceptedQuestions.length + 1,
          question: repaired.question.trim(),
          options: repaired.options,
          correctIndex: repaired.correctIndex,
          explanation: repaired.explanation.trim(),
        });
        continue;
      }

      currentFeedback.push(
        `- Rejected "${candidate.question.slice(0, 110)}": ${validation.errors.join(' ')}`
      );
    }

    rejectionFeedback = currentFeedback;
  }

  if (acceptedQuestions.length < TARGET_COUNT) {
    if (lastTimeoutError && acceptedQuestions.length === 0) {
      throw lastTimeoutError;
    }
    if (sawParseOrTruncationFailure && acceptedQuestions.length === 0) {
      throw new UserSafeStudyError(
        'Could not generate a complete quiz because the AI response was incomplete. Please try again.',
        502
      );
    }
    throw new UserSafeStudyError(
      `Could not verify a mathematically accurate ${TARGET_COUNT}-question quiz (${acceptedQuestions.length}/${TARGET_COUNT} verified). Please try again.`,
      502
    );
  }

  return {
    detectedLanguage,
    topicTitle: topicTitle || topic,
    questions: acceptedQuestions,
  };
    },
    runtimeDeps?.abortSignal
  );
}

export async function generateChatReply(
  messages: ChatApiMessage[],
  language: LanguageCode,
  learningMode: LearningModeId,
  runtimeDeps?: StudyRuntimeDeps,
  userId?: string
): Promise<string> {
  const dedupeKey = buildStudyOperationKey('chat', userId, [
    language,
    learningMode,
    messages.map((m) => [m.role, m.text.trim(), m.image ? [m.image.mimeType, m.image.data] : null]),
  ]);
  const inFlight = runtimeDeps?.inFlight ?? defaultInFlightDeduplicator;
  const resolveClient = runtimeDeps?.getClient ?? getClient;
  const cooldownState = runtimeDeps?.modelCooldownState ?? defaultModelCooldownState;

  return inFlight.runUserScopedInFlight(
    dedupeKey,
    async (abortSignal) => {
      const ai = resolveClient();
      const langInstruction = buildLanguageInstruction(language, true);
      const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];

      const contents: Content[] = messages.map((msg) => {
        const parts: Part[] = [];
        if (msg.image) {
          parts.push({
            inlineData: {
              mimeType: msg.image.mimeType,
              data: msg.image.data,
            },
          });
        }
        const textContent =
          msg.text.trim() ||
          (msg.image ? 'Please read this image and solve or explain what is shown.' : '');
        if (textContent) {
          parts.push({ text: textContent });
        }
        return {
          role: msg.role,
          parts,
        };
      });

      const response = await generateContentWithFallback(
        ai,
        contents,
        {
          systemInstruction: [
            'You are StudyMate AI in interactive Conversational Chat Mode — a patient, high-quality multilingual tutor.',
            GENERAL_PEDAGOGY_GUIDANCE,
            langInstruction,
            modeGuidance,
            'CONVERSATIONAL & TUTORING GUIDELINES:',
            '1. Maintain full context from previous turns in this conversation. If the student says "solve the same problem using non-preemptive scheduling", "repeat with Round Robin", "change quantum to 2", or refers to prior data/tables/equations, reuse the exact process table, numbers, and rules from the earlier conversation turn immediately without asking them to re-enter it.',
            '2. FOLLOW-UP RULE (CRITICAL): When the student asks a follow-up question about a specific step, formula, or detail (e.g., "why did we do step 2?", "explain that part more simply", "where did that number come from?"), focus directly on explaining THAT specific step or detail in simpler, beginner-friendly words with concrete intermediate values — do NOT restart the whole solution from Step 1 unless they ask.',
            '3. Allow the student to switch topics naturally at any moment without telling them to start over.',
            '4. SOLVING RULE: Whenever the student presents a math, numerical, calculus, probability, physics, chemistry, COA, OS scheduling, logical reasoning, or programming problem (via text or an uploaded image), solve it completely in as many steps as needed (never rushing or capping steps). For CPU scheduling, verify Gantt chart, CT, TAT = CT - AT, WT = TAT - BT, and averages carefully. Show every calculation/substitution, explain WHY each step is done and any formula when it first appears, use readable headings/equations/bullets, and finish with: Final Answer, Verification/Check, and Main Concept Learned. Adjust depth to difficulty.',
          ].join(' '),
        },
        ThinkingLevel.MEDIUM,
        cooldownState,
        { ...runtimeDeps?.requestBudget, abortSignal }
      );

      const replyText = (response.text ?? '').trim();
      if (!replyText) {
        throw new UserSafeStudyError('The AI returned an empty response. Please try again.', 502);
      }

      return replyText;
    },
    runtimeDeps?.abortSignal
  );
}

const DIFFICULTY_SPEC: Record<
  DifficultyLevel,
  { label: DifficultyLabel; guidance: string }
> = {
  1: {
    label: 'Foundational',
    guidance:
      'Level 1 (Foundational): Test core definitions, basic recognition, or a direct single-step calculation/example with clear, accessible wording.',
  },
  2: {
    label: 'Intermediate',
    guidance:
      'Level 2 (Intermediate): Test standard conceptual application, cause-and-effect reasoning, or a 2-step problem requiring genuine understanding.',
  },
  3: {
    label: 'Challenging',
    guidance:
      'Level 3 (Challenging): Test multi-step problem solving, edge cases, comparing competing mechanisms, or spotting subtle misconceptions.',
  },
  4: {
    label: 'Mastery',
    guidance:
      'Level 4 (Mastery): Test deep analytical synthesis, non-obvious variations, tricky exam-level scenarios, or multi-concept reasoning.',
  },
};

export interface AdaptiveConceptStatInput {
  conceptName: string;
  masteryScore: number;
  difficultyLevel: number;
  attempts: number;
  correctCount: number;
}

export async function generateAdaptiveQuestion(
  params: {
    topic: string;
    language: LanguageCode;
    targetDifficulty: DifficultyLevel;
    targetConcept?: string;
    availableConcepts?: ConceptInfo[];
    conceptStats?: AdaptiveConceptStatInput[];
    recentQuestions?: string[];
    sessionHistory?: SessionQuestionHistoryEntry[];
    sessionStreak?: number;
    reinforceDifferentAngle?: boolean;
    userId?: string;
  },
  runtimeDeps?: StudyRuntimeDeps
): Promise<AdaptiveNextResponse> {
  const dedupeKey = buildStudyOperationKey('adaptive', params.userId, [
    params.topic.trim(),
    params.language,
    params.targetDifficulty,
    params.targetConcept ?? null,
    (params.availableConcepts ?? []).map((c) => [c.name, c.description]),
    (params.conceptStats ?? []).map((s) => [
      s.conceptName,
      s.masteryScore,
      s.difficultyLevel,
      s.attempts,
      s.correctCount,
    ]),
    params.recentQuestions ?? [],
    (params.sessionHistory ?? []).map((h) => [
      h.question,
      h.conceptName ?? null,
      h.difficultyLevel ?? null,
      h.wasCorrect ?? null,
    ]),
    params.sessionStreak ?? 0,
    Boolean(params.reinforceDifferentAngle),
  ]);
  const inFlight = runtimeDeps?.inFlight ?? defaultInFlightDeduplicator;
  const resolveClient = runtimeDeps?.getClient ?? getClient;
  const cooldownState = runtimeDeps?.modelCooldownState ?? defaultModelCooldownState;

  return inFlight.runUserScopedInFlight(
    dedupeKey,
    async (abortSignal) => {
      const ai = resolveClient();
      const langInstruction = buildLanguageInstruction(params.language);
      const diffSpec = DIFFICULTY_SPEC[params.targetDifficulty];

      const canonicalConcepts = getCanonicalConceptsForTopic(params.topic);
      const seededConcepts =
        params.availableConcepts && params.availableConcepts.length > 0
          ? params.availableConcepts.slice(0, 12)
          : canonicalConcepts.slice(0, 12);

      const statsSummary =
        params.conceptStats && params.conceptStats.length > 0
          ? params.conceptStats
              .map(
                (s) =>
                  `- ${s.conceptName}: mastery=${s.masteryScore}%, difficulty=L${s.difficultyLevel}, attempts=${s.attempts}, correct=${s.correctCount}`
              )
              .join('\n')
          : 'No prior attempts yet — start by identifying core sub-concepts for this topic.';

      const knownConceptsList =
        seededConcepts.length > 0
          ? seededConcepts.map((c) => `${c.name} (${c.description})`).join('; ')
          : '';

      const priorQuestionTexts = Array.from(
        new Set([
          ...(params.recentQuestions || []),
          ...((params.sessionHistory || []).map((h) => h.question).filter(Boolean)),
        ])
      ).slice(-20);

      const recentList =
        priorQuestionTexts.length > 0
          ? priorQuestionTexts.map((q, i) => `${i + 1}. ${q}`).join('\n')
          : 'None yet.';

      const sessionHistoryEntries: SessionQuestionHistoryEntry[] =
        params.sessionHistory && params.sessionHistory.length > 0
          ? params.sessionHistory
          : (params.recentQuestions || []).map((q) => ({ question: q }));

      const basePrompt = [
        `Subject / Topic: "${params.topic}"`,
        params.targetConcept
          ? `Target Concept to test right now: "${params.targetConcept}"`
          : 'Choose the most logical core concept to test first.',
        `Target Difficulty: Level ${params.targetDifficulty}/4 — ${diffSpec.label}`,
        typeof params.sessionStreak === 'number' && params.sessionStreak >= 3
          ? `Current consecutive correct streak: ${params.sessionStreak} — escalate to GATE-level or tricky multi-step edge-case numerical reasoning.`
          : '',
        params.reinforceDifferentAngle
          ? `IMPORTANT REINFORCEMENT RULE: The student struggled on "${params.targetConcept || params.topic}" previously. Test the SAME concept from a COMPLETELY DIFFERENT angle, scenario, or numerical/code perspective — never repeat the prior wording or identical process table.`
          : '',
        knownConceptsList ? `Existing topic concepts: ${knownConceptsList}` : '',
        `Student performance across concepts:\n${statsSummary}`,
        `Previously asked questions in this session (DO NOT repeat, slightly reword, tweak numbers superficially, or test the same pattern):\n${recentList}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const adaptiveSystemInstruction = [
        'You are StudyMate AI in Adaptive Practice Mode — an expert diagnostic tutor who builds custom, difficulty-calibrated practice questions across sub-concepts.',
        GENERAL_PEDAGOGY_GUIDANCE,
        langInstruction,
        diffSpec.guidance,
        'ADAPTIVE PRACTICE RULES:',
        '1. Return `availableConcepts` preserving all `Existing topic concepts` (or 4 to 12 distinct sub-concepts covering the topic if none were provided).',
        '2. The `question` MUST directly assess `Target Concept` (if specified) or one of the `availableConcepts`, and its `conceptName` MUST match one of the names in `availableConcepts`.',
        `3. Calibrate the cognitive rigor strictly to Level ${params.targetDifficulty} (${diffSpec.label}). At Level 3-4 or when streak >= 3 on technical topics, use multi-step analytical or GATE-level numericals with edge cases (simultaneous arrivals, preemption mid-execution, priority ties, convoy effect, starvation/aging).`,
        '4. STRICT OPTION & ANSWER KEY ACCURACY: Provide EXACTLY 4 genuinely distinct, non-duplicate options with distinct numeric values (never put mathematically equivalent representations like "8/3 ms" and "2.67 ms" in separate options). Double-check that `correctIndex` (0..3) points to the 100% mathematically and factually verified option.',
        '5. STRICT EXPLANATION CONSISTENCY: Include a helpful `hint` that guides thinking WITHOUT revealing the correct option or final number, and a clean step-by-step `explanation` whose concluded option letter and calculated value match `options[correctIndex]` with zero self-corrections ("wait, actually...") or contradictions.',
        '6. CPU SCHEDULING NUMERICALS: Whenever creating a CPU Scheduling numerical problem (FCFS, SJF, SRTF, Non-Preemptive Priority, Preemptive Priority, Round Robin), explicitly specify tie-breaking rules and priority direction (e.g., lower number = higher priority), verify Gantt chart, CT, TAT = CT - AT, WT = TAT - BT, AWT, and ATAT deterministically, AND populate `question.schedulingSpec` (`isSchedulingNumerical: true`, `algorithm`, `processes`, `timeQuantum`, `priorityRule`, `askedMetric`, `targetProcessId`) so our deterministic CPU scheduling engine verifies the exact numbers.',
        '7. NEVER REPEAT PATTERNS OR TABLES: Do not ask the same conceptual trap (e.g., repeating SRTF preemption condition or Round Robin time-quantum tradeoff) or reuse the same process table from `Previously asked questions`.',
        '8. Provide a short 1-sentence `whyThisQuestion` explaining the concept and difficulty focus.',
      ].join(' ');

      const adaptiveResponseSchema = {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: {
            type: Type.STRING,
            description: 'Human-readable name of the detected/used response language.',
          },
          subjectTopic: { type: Type.STRING },
          availableConcepts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                description: { type: Type.STRING },
              },
              required: ['name', 'description'],
            },
          },
          question: {
            type: Type.OBJECT,
            properties: {
              conceptName: { type: Type.STRING },
              question: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              correctIndex: { type: Type.INTEGER },
              hint: { type: Type.STRING },
              explanation: { type: Type.STRING },
              whyThisQuestion: { type: Type.STRING },
              schedulingSpec: {
                type: Type.OBJECT,
                description:
                  'Populate whenever the question is a CPU Scheduling numerical calculation so our deterministic scheduler can verify every option and metric.',
                properties: {
                  isSchedulingNumerical: { type: Type.BOOLEAN },
                  algorithm: {
                    type: Type.STRING,
                    description:
                      'One of: fcfs, sjf, srtf, priority_np, priority_p, round_robin',
                  },
                  processes: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        pid: { type: Type.STRING },
                        arrivalTime: { type: Type.NUMBER },
                        burstTime: { type: Type.NUMBER },
                        priority: { type: Type.NUMBER },
                      },
                      required: ['pid', 'arrivalTime', 'burstTime'],
                    },
                  },
                  timeQuantum: { type: Type.NUMBER },
                  priorityRule: {
                    type: Type.STRING,
                    description: 'One of: lower_is_higher, higher_is_higher',
                  },
                  contextSwitchTime: { type: Type.NUMBER },
                  askedMetric: {
                    type: Type.STRING,
                    description:
                      'One of: awt, atat, ct_of_process, wt_of_process, tat_of_process, ct_map, wt_map, tat_map, order, context_switches',
                  },
                  targetProcessId: { type: Type.STRING },
                },
              },
            },
            required: [
              'conceptName',
              'question',
              'options',
              'correctIndex',
              'hint',
              'explanation',
              'whyThisQuestion',
            ],
          },
        },
        required: ['subjectTopic', 'availableConcepts', 'question'],
      };

      type RawAdaptivePayload = {
        detectedLanguage?: string;
        subjectTopic?: string;
        availableConcepts?: ConceptInfo[];
        question?: {
          conceptName?: string;
          question?: string;
          options?: string[];
          correctIndex?: number;
          hint?: string;
          explanation?: string;
          whyThisQuestion?: string;
          schedulingSpec?: AdaptiveSchedulingSpec;
        };
      };

      const MAX_ATTEMPTS = 3;
      const totalDeadlineMs =
        runtimeDeps?.requestBudget?.totalDeadlineMs ??
        Date.now() + (runtimeDeps?.requestBudget?.totalBudgetMs ?? 60_000);
      let retryFeedback = '';
      let lastValidationErrors: string[] = [];

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (abortSignal?.aborted) {
          throw new ClientRequestAbortedError();
        }
        if (attempt > 1 && totalDeadlineMs - Date.now() < 6_000) {
          break;
        }
        const attemptPrompt = retryFeedback
          ? `${basePrompt}\n\nPREVIOUS CANDIDATE REJECTED BY DETERMINISTIC VERIFIER (fix EVERY error below and generate a clean, valid replacement):\n${retryFeedback}`
          : basePrompt;

        const response = await generateContentWithFallback(
          ai,
          attemptPrompt,
          {
            systemInstruction: adaptiveSystemInstruction,
            responseMimeType: 'application/json',
            responseSchema: adaptiveResponseSchema,
          },
          ThinkingLevel.MEDIUM,
          cooldownState,
          {
            perAttemptTimeoutMs: runtimeDeps?.requestBudget?.perAttemptTimeoutMs,
            totalDeadlineMs,
            abortSignal,
          }
        );

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          lastValidationErrors = ['The AI returned an empty adaptive question.'];
          retryFeedback = '- Previous response was empty. Return a complete valid JSON question.';
          continue;
        }

        const parsed = parseJsonSafely<RawAdaptivePayload>(rawText);
        const rawQuestion = parsed.question;
        if (!rawQuestion || !rawQuestion.question || !Array.isArray(rawQuestion.options)) {
          lastValidationErrors = ['Malformed adaptive question payload.'];
          retryFeedback = '- Previous JSON missed required question or options fields.';
          continue;
        }

        const conceptMap = new Map<string, ConceptInfo>();
        for (const c of seededConcepts) {
          conceptMap.set(c.name.trim().toLowerCase(), c);
        }
        for (const c of parsed.availableConcepts || []) {
          if (c && typeof c.name === 'string' && c.name.trim()) {
            const key = c.name.trim().toLowerCase();
            if (!conceptMap.has(key)) {
              conceptMap.set(key, {
                name: c.name.trim().slice(0, 120),
                description: (c.description || '').trim().slice(0, 220),
              });
            }
          }
        }
        const normalizedConcepts: ConceptInfo[] = Array.from(conceptMap.values()).slice(0, 12);

        const resolvedConceptName =
          (params.targetConcept && params.targetConcept.trim()) ||
          rawQuestion.conceptName?.trim() ||
          normalizedConcepts[0]?.name ||
          params.topic;

        if (
          !normalizedConcepts.some(
            (c) => c.name.toLowerCase() === resolvedConceptName.toLowerCase()
          )
        ) {
          normalizedConcepts.unshift({
            name: resolvedConceptName.slice(0, 120),
            description: `Core concept within ${params.topic}`,
          });
        }

        const options = rawQuestion.options.map((opt) => String(opt || '').trim()).slice(0, 4);
        const correctIndex =
          typeof rawQuestion.correctIndex === 'number' &&
          Number.isInteger(rawQuestion.correctIndex)
            ? rawQuestion.correctIndex
            : -1;

        const validation = validateAdaptiveQuestionCandidate({
          question: rawQuestion.question.trim(),
          options,
          correctIndex,
          explanation: (rawQuestion.explanation || '').trim(),
          hint: (rawQuestion.hint || '').trim(),
          conceptName: resolvedConceptName,
          schedulingSpec: rawQuestion.schedulingSpec,
          sessionHistory: sessionHistoryEntries,
        });

        if (!validation.valid) {
          lastValidationErrors = validation.errors;
          retryFeedback = [
            ...validation.errors.map((e) => `- ${e}`),
            validation.computedSummary
              ? `- Deterministic scheduler reference: ${validation.computedSummary}`
              : '',
          ]
            .filter(Boolean)
            .join('\n');
          continue;
        }

        return {
          detectedLanguage: parsed.detectedLanguage,
          subjectTopic: (parsed.subjectTopic || params.topic).trim().slice(0, 160),
          availableConcepts: normalizedConcepts.slice(0, 12),
          question: {
            id: `aq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            conceptName: resolvedConceptName.slice(0, 120),
            difficultyLevel: params.targetDifficulty,
            difficultyLabel: diffSpec.label,
            question: rawQuestion.question.trim(),
            options,
            correctIndex,
            hint: (rawQuestion.hint || '').trim(),
            explanation: (rawQuestion.explanation || '').trim(),
            whyThisQuestion:
              (rawQuestion.whyThisQuestion || '').trim() ||
              `${diffSpec.label} practice on ${resolvedConceptName}.`,
          },
        };
      }

      throw new UserSafeStudyError(
        'Could not verify an accurate, non-duplicate adaptive practice question. Please try again.',
        502
      );
    },
    runtimeDeps?.abortSignal
  );
}

export function createStudyHandlers(deps: StudyRuntimeDeps = {}) {
  const inFlight = deps.inFlight ?? createInFlightDeduplicator();
  const modelCooldownState: ModelCooldownStateMap = deps.modelCooldownState ?? {};
  const baseDeps: StudyRuntimeDeps = {
    getClient: deps.getClient,
    inFlight,
    modelCooldownState,
    requestBudget: deps.requestBudget,
  };
  const withSignal = (abortSignal?: AbortSignal): StudyRuntimeDeps =>
    abortSignal ? { ...baseDeps, abortSignal } : baseDeps;

  return {
    generateExplanation: (
      topic: string,
      language: LanguageCode,
      learningMode: LearningModeId,
      conversationHistory?: SolveHistoryTurn[],
      userId?: string,
      requestDeps?: StudyRuntimeDeps
    ) =>
      generateExplanation(
        topic,
        language,
        learningMode,
        conversationHistory,
        userId,
        requestDeps?.abortSignal ? withSignal(requestDeps.abortSignal) : baseDeps
      ),
    solveQuestion: (
      questionText: string,
      image: { mimeType: 'image/png' | 'image/jpeg'; data: string } | undefined,
      language: LanguageCode,
      learningMode: LearningModeId,
      conversationHistory?: SolveHistoryTurn[],
      userId?: string,
      requestDeps?: StudyRuntimeDeps
    ) =>
      solveQuestion(
        questionText,
        image,
        language,
        learningMode,
        conversationHistory,
        userId,
        requestDeps?.abortSignal ? withSignal(requestDeps.abortSignal) : baseDeps
      ),
    generateSmartNotes: (
      topic: string,
      language: LanguageCode,
      learningMode: LearningModeId,
      conversationHistory?: SolveHistoryTurn[],
      userId?: string,
      requestDeps?: StudyRuntimeDeps
    ) =>
      generateSmartNotes(
        topic,
        language,
        learningMode,
        conversationHistory,
        userId,
        requestDeps?.abortSignal ? withSignal(requestDeps.abortSignal) : baseDeps
      ),
    generateQuiz: (
      topic: string,
      language: LanguageCode,
      learningMode: LearningModeId,
      conversationHistory?: SolveHistoryTurn[],
      requestDeps?: StudyRuntimeDeps,
      userId?: string
    ) =>
      generateQuiz(
        topic,
        language,
        learningMode,
        conversationHistory,
        requestDeps?.abortSignal ? withSignal(requestDeps.abortSignal) : baseDeps,
        userId
      ),
    generateAdaptiveQuestion: (
      params: {
        topic: string;
        language: LanguageCode;
        targetDifficulty: DifficultyLevel;
        targetConcept?: string;
        availableConcepts?: ConceptInfo[];
        conceptStats?: AdaptiveConceptStatInput[];
        recentQuestions?: string[];
        sessionHistory?: SessionQuestionHistoryEntry[];
        sessionStreak?: number;
        reinforceDifferentAngle?: boolean;
        userId?: string;
      },
      requestDeps?: StudyRuntimeDeps
    ) =>
      generateAdaptiveQuestion(
        params,
        requestDeps?.abortSignal ? withSignal(requestDeps.abortSignal) : baseDeps
      ),
    generateChatReply: (
      messages: ChatApiMessage[],
      language: LanguageCode,
      learningMode: LearningModeId,
      requestDeps?: StudyRuntimeDeps,
      userId?: string
    ) =>
      generateChatReply(
        messages,
        language,
        learningMode,
        requestDeps?.abortSignal ? withSignal(requestDeps.abortSignal) : baseDeps,
        userId
      ),
    getInFlightCount: () => inFlight.getInFlightCount(),
  };
}
