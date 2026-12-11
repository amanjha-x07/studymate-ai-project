import { auth } from '../lib/firebase';
import type { DailyQuotaSummary } from '../types/study';

export const OFFLINE_ERROR_MESSAGE =
  'No internet connection. Please check your internet connection and try again.';

export class NetworkConnectionError extends Error {
  constructor(message = OFFLINE_ERROR_MESSAGE) {
    super(message);
    this.name = 'NetworkConnectionError';
  }
}

export class AuthRequiredError extends Error {
  constructor(message = 'Please sign in with Google to use StudyMate AI.') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export function isAuthRequiredError(err: unknown): err is AuthRequiredError {
  return err instanceof AuthRequiredError;
}

export class QuotaLimitError extends Error {
  quota?: DailyQuotaSummary;

  constructor(message: string, quota?: DailyQuotaSummary) {
    super(message);
    this.name = 'QuotaLimitError';
    this.quota = quota;
  }
}

export function isQuotaLimitError(err: unknown): err is QuotaLimitError {
  return err instanceof QuotaLimitError;
}

export class RequestCancelledError extends Error {
  constructor(message = 'The request was cancelled.') {
    super(message);
    this.name = 'RequestCancelledError';
  }
}

export function isRequestCancelledError(err: unknown): err is RequestCancelledError {
  return err instanceof RequestCancelledError;
}

const RAW_NETWORK_ERROR_PATTERNS = [
  'failed to fetch',
  'fetch failed',
  'load failed',
  'networkerror',
  'network error',
  'network request failed',
  'the internet connection appears to be offline',
  'internet connection appears to be offline',
  'err_internet_disconnected',
  'err_network_changed',
  'err_name_not_resolved',
  'err_connection_refused',
  'err_connection_reset',
  'err_connection_timed_out',
  'err_address_unreachable',
  'unable to connect',
  'networkerror when attempting to fetch resource',
];

export const FRIENDLY_STUDY_ERROR_MESSAGE =
  "We couldn't answer your question right now. Please try again.";

export type ApiResponseErrorCategory =
  | 'redirect_response'
  | 'html_response'
  | 'empty_response'
  | 'non_json_response'
  | 'http_error';

export class ApiResponseError extends Error {
  category: ApiResponseErrorCategory;
  status: number;
  contentType: string;

  constructor(
    message: string,
    details: {
      category: ApiResponseErrorCategory;
      status: number;
      contentType: string;
    }
  ) {
    super(message);
    this.name = 'ApiResponseError';
    this.category = details.category;
    this.status = details.status;
    this.contentType = details.contentType;
  }
}

const TECHNICAL_PARSE_ERROR_PATTERNS = [
  'unexpected token',
  'unexpected end of json input',
  'unterminated string',
  'is not valid json',
  'json.parse',
];

const REQUEST_TIMEOUT_MS = 75_000;

export function isOfflineBrowser(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function isNetworkError(err: unknown): boolean {
  if (err instanceof NetworkConnectionError) {
    return true;
  }

  if (isOfflineBrowser()) {
    return true;
  }

  if (err && typeof err === 'object' && 'code' in err) {
    const code = String((err as { code?: unknown }).code || '').toLowerCase();
    if (
      code === 'auth/network-request-failed' ||
      code === 'unavailable' ||
      code === 'network-request-failed'
    ) {
      return true;
    }
  }

  if (err instanceof TypeError) {
    const msg = (err.message || '').toLowerCase();
    if (
      !msg ||
      RAW_NETWORK_ERROR_PATTERNS.some((pattern) => msg.includes(pattern)) ||
      msg.includes('fetch') ||
      msg.includes('network')
    ) {
      return true;
    }
  }

  if (err instanceof Error) {
    const msg = (err.message || '').toLowerCase();
    if (RAW_NETWORK_ERROR_PATTERNS.some((pattern) => msg.includes(pattern))) {
      return true;
    }
  }

  if (typeof err === 'string') {
    const msg = err.toLowerCase();
    return RAW_NETWORK_ERROR_PATTERNS.some((pattern) => msg.includes(pattern));
  }

  return false;
}

function containsSensitiveOrRawErrorDetail(msg: string): boolean {
  const lower = msg.toLowerCase();
  if (TECHNICAL_PARSE_ERROR_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return true;
  }
  if (
    /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(msg) ||
    /\busers\/[a-z0-9_-]+/i.test(msg) ||
    /\bprojects\/[a-z0-9_-]+/i.test(msg) ||
    /\b(AIza[0-9A-Za-z_-]{10,}|Bearer\s+\S+)/.test(msg) ||
    /\b(firestore|googleapis\.com|authInfo|providerInfo|stack\b)/i.test(msg) ||
    /<!doctype\s+html|<\/?(?:html|head|body|script|title|pre|div)\b/i.test(msg) ||
    /\bcontent-type\s*:/i.test(msg) ||
    /\b(?:http|status)\s*(?:code)?\s*[:=]?\s*[45]\d{2}\b/i.test(msg) ||
    /\b(?:ai studio preview|preview\/proxy|upstream proxy|bad gateway|gateway timeout|service unavailable|internal server error|upstream error|socket hang up|econnrefused|econnreset|enotfound|etimedout|nginx|cloudflare)\b/i.test(
      msg
    ) ||
    (msg.startsWith('{') && msg.endsWith('}'))
  ) {
    return true;
  }
  return false;
}

export function formatUserFacingError(err: unknown, fallbackMessage: string): string {
  if (isRequestCancelledError(err)) {
    return err.message || 'The request was cancelled.';
  }

  if (isNetworkError(err)) {
    return OFFLINE_ERROR_MESSAGE;
  }

  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return 'The request took too long and timed out. Please try again.';
    }
    const msg = err.message.trim();
    if (!msg) {
      return fallbackMessage;
    }
    if (containsSensitiveOrRawErrorDetail(msg)) {
      return isOfflineBrowser() ? OFFLINE_ERROR_MESSAGE : fallbackMessage;
    }
    return msg;
  }

  return fallbackMessage;
}

export const STUDY_PROXY_SAFE_REQUEST_HEADER = 'X-StudyMate-Proxy-Safe-Errors';
export const STUDY_PROXY_SAFE_RESPONSE_HEADER = 'X-StudyMate-Proxy-Safe-Error';

export interface ApiRequestDeps {
  getCurrentUser?: () => {
    getIdToken: (forceRefresh?: boolean) => Promise<string>;
    isAnonymous?: boolean;
    reload?: () => Promise<void>;
  } | null;
  fetchImpl?: typeof fetch;
  isOffline?: () => boolean;
  document?: Pick<Document, 'querySelectorAll'> | null;
  currentOrigin?: string | null;
  signal?: AbortSignal;
}

const MIME_TYPE_REGEX = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;
const HTML_PREFIX_REGEX =
  /^(?:<!--[\s\S]*?-->\s*)*<(?:!doctype|html|head|body|title|meta|link|script|style|div|main|section|header|footer|p|h[1-6]|pre|center)\b/i;

export function isSameOriginStudyApiUrl(
  rawUrl: string,
  currentOrigin?: string | null
): boolean {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('\\')) {
    return false;
  }

  const resolvedOrigin =
    currentOrigin !== undefined
      ? currentOrigin
      : typeof window !== 'undefined' &&
          window.location?.origin &&
          window.location.origin !== 'null'
        ? window.location.origin
        : null;

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      return false;
    }
    const baseOrigin =
      resolvedOrigin && resolvedOrigin !== 'null'
        ? resolvedOrigin
        : 'https://studymate.invalid';
    try {
      const parsed = new URL(trimmed, baseOrigin);
      const expectedBase = new URL(baseOrigin);
      return (
        parsed.origin === expectedBase.origin &&
        parsed.pathname.startsWith('/api/study/')
      );
    } catch {
      return false;
    }
  }

  if (!resolvedOrigin || resolvedOrigin === 'null') {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    const base = new URL(resolvedOrigin);
    return (
      parsed.origin === base.origin &&
      parsed.pathname.startsWith('/api/study/')
    );
  } catch {
    return false;
  }
}

export function hasAiStudioPreviewScript(
  doc?: Pick<Document, 'querySelectorAll'> | null
): boolean {
  const targetDoc =
    doc !== undefined
      ? doc
      : typeof document !== 'undefined'
        ? document
        : null;
  if (!targetDoc || typeof targetDoc.querySelectorAll !== 'function') {
    return false;
  }
  try {
    const scripts = targetDoc.querySelectorAll('script[src]');
    for (let i = 0; i < scripts.length; i += 1) {
      const rawSrc = scripts[i]?.getAttribute?.('src')?.trim() ?? '';
      if (
        rawSrc === '/_aistudio-iframe.js' ||
        rawSrc.startsWith('/_aistudio-iframe.js?')
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function getSanitizedContentType(response: Response): string {
  try {
    const rawHeader = response.headers?.get?.('content-type');
    if (!rawHeader) {
      return '';
    }
    const mediaType = rawHeader.split(';')[0].trim().toLowerCase();
    return MIME_TYPE_REGEX.test(mediaType) ? mediaType : '';
  } catch {
    return '';
  }
}

function isPlainJsonObject(
  value: unknown
): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDevLoggingEnabled(): boolean {
  const metaEnv = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
  if (metaEnv && typeof metaEnv.DEV === 'boolean') {
    return metaEnv.DEV;
  }
  return typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';
}

function logApiDiagnostic(details: {
  category: string;
  status: number;
  contentType: string;
}): void {
  if (!isDevLoggingEnabled()) {
    return;
  }
  console.warn('[StudyMate AI API Diagnostic]', {
    category: details.category,
    status: details.status,
    contentType: details.contentType || 'none',
  });
}

export async function parseApiJsonResponse<T>(
  response: Response,
  _fallbackError: string,
  isOfflineFn: () => boolean = isOfflineBrowser
): Promise<T> {
  const wireStatus = typeof response.status === 'number' ? response.status : 0;
  const contentType = getSanitizedContentType(response);
  const isRedirect =
    response.type === 'opaqueredirect' ||
    (wireStatus >= 300 && wireStatus < 400) ||
    Boolean((response as { redirected?: boolean }).redirected);

  if (isRedirect) {
    logApiDiagnostic({
      category: 'redirect_response',
      status: wireStatus,
      contentType,
    });
    throw new ApiResponseError(FRIENDLY_STUDY_ERROR_MESSAGE, {
      category: 'redirect_response',
      status: wireStatus,
      contentType,
    });
  }

  let payload:
    | (T & { error?: string; quota?: DailyQuotaSummary; upstreamStatus?: unknown })
    | null = null;
  let isEmpty = false;
  let isHtml =
    contentType === 'text/html' || contentType === 'application/xhtml+xml';

  if (typeof response.text === 'function') {
    let rawText = '';
    let readFailed = false;
    try {
      rawText = await response.text();
    } catch {
      readFailed = true;
    }

    const trimmed = rawText.trim();
    isEmpty = !readFailed && trimmed.length === 0;
    if (!readFailed && trimmed.length > 0 && HTML_PREFIX_REGEX.test(trimmed)) {
      isHtml = true;
    }

    if (!readFailed && trimmed.length > 0 && !isHtml) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isPlainJsonObject(parsed)) {
          payload = parsed as T & {
            error?: string;
            quota?: DailyQuotaSummary;
            upstreamStatus?: unknown;
          };
        }
      } catch {
        payload = null;
      }
    }
  } else if (typeof response.json === 'function') {
    try {
      const parsed: unknown = await response.json();
      if (isPlainJsonObject(parsed)) {
        payload = parsed as T & {
          error?: string;
          quota?: DailyQuotaSummary;
          upstreamStatus?: unknown;
        };
      }
    } catch {
      payload = null;
    }
  }

  const nonJsonCategory: ApiResponseErrorCategory = isHtml
    ? 'html_response'
    : isEmpty
      ? 'empty_response'
      : 'non_json_response';

  const proxySafeMarker =
    response.headers?.get?.(STUDY_PROXY_SAFE_RESPONSE_HEADER)?.trim() === '1';
  const rawUpstreamStatus = payload?.upstreamStatus;
  const hasValidRestoredUpstreamStatus =
    wireStatus === 500 &&
    !response.ok &&
    !isHtml &&
    contentType === 'application/json' &&
    proxySafeMarker &&
    typeof payload?.error === 'string' &&
    payload.error.trim().length > 0 &&
    typeof rawUpstreamStatus === 'number' &&
    Number.isInteger(rawUpstreamStatus) &&
    (rawUpstreamStatus === 502 ||
      rawUpstreamStatus === 503 ||
      rawUpstreamStatus === 504);

  const status = hasValidRestoredUpstreamStatus ? rawUpstreamStatus : wireStatus;

  if (!response.ok) {
    if (wireStatus === 0 || isOfflineFn()) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }

    if (wireStatus === 401 || wireStatus === 403) {
      const rawAuthError =
        typeof payload?.error === 'string' ? payload.error.trim() : '';
      const safeAuthError =
        rawAuthError && !containsSensitiveOrRawErrorDetail(rawAuthError)
          ? rawAuthError
          : '';
      if (!safeAuthError) {
        logApiDiagnostic({
          category: payload ? 'auth_http_error' : `auth_${nonJsonCategory}`,
          status: wireStatus,
          contentType,
        });
      }
      throw new AuthRequiredError(
        safeAuthError || 'Please sign in with Google to use StudyMate AI.'
      );
    }

    if (wireStatus === 429) {
      const rawQuotaError =
        typeof payload?.error === 'string' ? payload.error.trim() : '';
      const safeQuotaError =
        rawQuotaError && !containsSensitiveOrRawErrorDetail(rawQuotaError)
          ? rawQuotaError
          : '';
      if (!payload || (rawQuotaError && !safeQuotaError)) {
        logApiDiagnostic({
          category: payload ? 'quota_http_error' : `quota_${nonJsonCategory}`,
          status: wireStatus,
          contentType,
        });
      }
      throw new QuotaLimitError(
        safeQuotaError || 'Daily or burst usage limit reached. Please try again shortly.',
        payload?.quota
      );
    }

    const rawJsonError =
      typeof payload?.error === 'string' ? payload.error.trim() : '';
    if (rawJsonError && !containsSensitiveOrRawErrorDetail(rawJsonError)) {
      throw new ApiResponseError(rawJsonError, {
        category: 'http_error',
        status,
        contentType,
      });
    }

    const category: ApiResponseErrorCategory = payload
      ? 'http_error'
      : nonJsonCategory;
    logApiDiagnostic({ category, status, contentType });
    throw new ApiResponseError(FRIENDLY_STUDY_ERROR_MESSAGE, {
      category,
      status,
      contentType,
    });
  }

  if (!payload) {
    if (isOfflineFn()) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    logApiDiagnostic({ category: nonJsonCategory, status: wireStatus, contentType });
    throw new ApiResponseError(FRIENDLY_STUDY_ERROR_MESSAGE, {
      category: nonJsonCategory,
      status: wireStatus,
      contentType,
    });
  }

  return payload;
}

async function requestApiJson<T>(
  method: 'GET' | 'POST',
  url: string,
  body: unknown,
  fallbackError: string,
  deps?: ApiRequestDeps
): Promise<T> {
  const isOfflineFn = deps?.isOffline ?? isOfflineBrowser;
  const fetchFn = deps?.fetchImpl ?? fetch;
  const getCurrentUserFn = deps?.getCurrentUser ?? (() => auth.currentUser);

  const externalSignal = deps?.signal;
  if (externalSignal?.aborted) {
    throw new RequestCancelledError();
  }

  if (isOfflineFn()) {
    throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
  }

  const currentUser = getCurrentUserFn();
  if (!currentUser) {
    throw new AuthRequiredError('Please refresh or sign in with Google to use StudyMate AI.');
  }

  let idToken: string;
  try {
    idToken = await currentUser.getIdToken();
  } catch (err: unknown) {
    if (externalSignal?.aborted) {
      throw new RequestCancelledError();
    }
    if (isNetworkError(err)) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    throw new AuthRequiredError('Please refresh or sign in with Google to use StudyMate AI.');
  }

  if (externalSignal?.aborted) {
    throw new RequestCancelledError();
  }

  const includeProxySafeErrorsHeader =
    isSameOriginStudyApiUrl(url, deps?.currentOrigin) &&
    hasAiStudioPreviewScript(deps?.document);

  let timedOut = false;
  let externalCancelled = false;

  const sendRequest = async (token: string): Promise<Response> => {
    if (externalSignal?.aborted) {
      externalCancelled = true;
      throw new RequestCancelledError();
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller !== null
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, REQUEST_TIMEOUT_MS)
        : null;
    const onExternalAbort = () => {
      externalCancelled = true;
      controller?.abort();
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      return await fetchFn(url, {
        method,
        credentials: 'same-origin',
        redirect: 'manual',
        headers: {
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          ...(includeProxySafeErrorsHeader
            ? { [STUDY_PROXY_SAFE_REQUEST_HEADER]: '1' }
            : {}),
          Authorization: `Bearer ${token}`,
        },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
        ...(controller ? { signal: controller.signal } : externalSignal ? { signal: externalSignal } : {}),
      });
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };

  let response: Response;
  try {
    response = await sendRequest(idToken);
    if (response.status === 401) {
      if (externalSignal?.aborted || externalCancelled) {
        throw new RequestCancelledError();
      }
      let refreshedToken: string;
      try {
        refreshedToken = await currentUser.getIdToken(true);
      } catch (refreshErr: unknown) {
        if (isRequestCancelledError(refreshErr) || externalCancelled || externalSignal?.aborted) {
          throw new RequestCancelledError();
        }
        if (isNetworkError(refreshErr) || refreshErr instanceof TypeError) {
          throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
        }
        throw new AuthRequiredError('Please refresh or sign in with Google to use StudyMate AI.');
      }
      response = await sendRequest(refreshedToken);
    } else if (response.status === 403 && currentUser.isAnonymous !== true) {
      if (externalSignal?.aborted || externalCancelled) {
        throw new RequestCancelledError();
      }
      await currentUser.reload?.().catch(() => undefined);
      let refreshedToken: string | null = null;
      try {
        refreshedToken = await currentUser.getIdToken(true);
      } catch (refreshErr: unknown) {
        if (isRequestCancelledError(refreshErr) || externalCancelled || externalSignal?.aborted) {
          throw new RequestCancelledError();
        }
        if (isNetworkError(refreshErr) || refreshErr instanceof TypeError) {
          throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
        }
        refreshedToken = null;
      }
      if (externalSignal?.aborted || externalCancelled) {
        throw new RequestCancelledError();
      }
      if (refreshedToken && refreshedToken !== idToken) {
        response = await sendRequest(refreshedToken);
      }
    }
  } catch (err: unknown) {
    if (isRequestCancelledError(err) || externalCancelled || externalSignal?.aborted) {
      throw new RequestCancelledError();
    }
    if (isAuthRequiredError(err) || err instanceof NetworkConnectionError) {
      throw err;
    }
    if (timedOut || (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'))) {
      throw new Error('The request took too long and timed out. Please try again.');
    }
    if (isNetworkError(err) || err instanceof TypeError) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    throw new Error(formatUserFacingError(err, FRIENDLY_STUDY_ERROR_MESSAGE));
  }

  if (externalCancelled || externalSignal?.aborted) {
    throw new RequestCancelledError();
  }

  return parseApiJsonResponse<T>(response, fallbackError, isOfflineFn);
}

export async function runWithGuestSessionRecovery<T>(
  operation: () => Promise<T>,
  options: {
    requiresGoogleAuth: boolean;
    isGoogleUser: boolean;
    canAttemptGuestRecovery: boolean;
    alreadyAttemptedRecovery?: boolean;
    recoverGuestSession?: () => Promise<boolean>;
    isAborted?: () => boolean;
  }
): Promise<T> {
  let recoveredOnce = Boolean(options.alreadyAttemptedRecovery);
  while (true) {
    try {
      return await operation();
    } catch (err: unknown) {
      if (options.isAborted?.() || isRequestCancelledError(err)) {
        throw err;
      }
      if (
        !isAuthRequiredError(err) ||
        options.requiresGoogleAuth ||
        options.isGoogleUser ||
        !options.canAttemptGuestRecovery ||
        recoveredOnce ||
        !options.recoverGuestSession
      ) {
        throw err;
      }

      recoveredOnce = true;
      const recovered = await options.recoverGuestSession();
      if (options.isAborted?.()) {
        throw new RequestCancelledError();
      }
      if (!recovered) {
        throw new AuthRequiredError(
          'Unable to restore your Guest Mode session. Please check your connection or sign in with Google.'
        );
      }
    }
  }
}

export async function getApiJson<T>(
  url: string,
  fallbackError: string,
  deps?: ApiRequestDeps
): Promise<T> {
  return requestApiJson<T>('GET', url, undefined, fallbackError, deps);
}

export async function postApiJson<T>(
  url: string,
  body: unknown,
  fallbackError: string,
  deps?: ApiRequestDeps
): Promise<T> {
  return requestApiJson<T>('POST', url, body, fallbackError, deps);
}
