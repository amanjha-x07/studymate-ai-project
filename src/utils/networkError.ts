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
    (msg.startsWith('{') && msg.endsWith('}'))
  ) {
    return true;
  }
  return false;
}

export function formatUserFacingError(err: unknown, fallbackMessage: string): string {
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

async function requestApiJson<T>(
  method: 'GET' | 'POST',
  url: string,
  body: unknown,
  fallbackError: string
): Promise<T> {
  if (isOfflineBrowser()) {
    throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new AuthRequiredError('Please refresh or sign in with Google to use StudyMate AI.');
  }

  let idToken: string;
  try {
    idToken = await currentUser.getIdToken();
  } catch (err: unknown) {
    if (isNetworkError(err)) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    throw new AuthRequiredError('Please refresh or sign in with Google to use StudyMate AI.');
  }

  const sendRequest = async (token: string): Promise<Response> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller !== null
        ? setTimeout(() => {
            controller.abort();
          }, REQUEST_TIMEOUT_MS)
        : null;

    try {
      return await fetch(url, {
        method,
        headers: {
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${token}`,
        },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  };

  let response: Response;
  try {
    response = await sendRequest(idToken);
    if (response.status === 401) {
      const refreshedToken = await currentUser.getIdToken(true);
      response = await sendRequest(refreshedToken);
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('The request took too long and timed out. Please try again.');
    }
    if (isNetworkError(err) || err instanceof TypeError) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    throw new Error(formatUserFacingError(err, fallbackError));
  }

  let payload: (T & { error?: string; quota?: DailyQuotaSummary }) | null = null;
  try {
    payload = (await response.json()) as T & { error?: string; quota?: DailyQuotaSummary };
  } catch {
    payload = null;
  }

  if (!response.ok) {
    if (response.status === 0 || isOfflineBrowser()) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    if (response.status === 401 || response.status === 403) {
      throw new AuthRequiredError(
        payload?.error || 'Please sign in with Google to use StudyMate AI.'
      );
    }
    if (response.status === 429) {
      throw new QuotaLimitError(
        payload?.error || 'Daily or burst usage limit reached. Please try again shortly.',
        payload?.quota
      );
    }
    throw new Error(
      payload?.error || `${fallbackError} (status ${response.status}). Please try again.`
    );
  }

  if (!payload) {
    if (isOfflineBrowser()) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    throw new Error(fallbackError);
  }

  return payload;
}

export async function getApiJson<T>(url: string, fallbackError: string): Promise<T> {
  return requestApiJson<T>('GET', url, undefined, fallbackError);
}

export async function postApiJson<T>(
  url: string,
  body: unknown,
  fallbackError: string
): Promise<T> {
  return requestApiJson<T>('POST', url, body, fallbackError);
}
