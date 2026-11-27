export const OFFLINE_ERROR_MESSAGE =
  'No internet connection. Please check your internet connection and try again.';

export class NetworkConnectionError extends Error {
  constructor(message = OFFLINE_ERROR_MESSAGE) {
    super(message);
    this.name = 'NetworkConnectionError';
  }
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

export function formatUserFacingError(err: unknown, fallbackMessage: string): string {
  if (isNetworkError(err)) {
    return OFFLINE_ERROR_MESSAGE;
  }

  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return 'The request took too long and timed out. Please try again.';
    }
    const msg = err.message.trim();
    const lower = msg.toLowerCase();
    if (!msg) {
      return fallbackMessage;
    }
    if (TECHNICAL_PARSE_ERROR_PATTERNS.some((pattern) => lower.includes(pattern))) {
      return isOfflineBrowser() ? OFFLINE_ERROR_MESSAGE : fallbackMessage;
    }
    return msg;
  }

  return fallbackMessage;
}

export async function postApiJson<T>(
  url: string,
  body: unknown,
  fallbackError: string
): Promise<T> {
  if (isOfflineBrowser()) {
    throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId =
    controller !== null
      ? setTimeout(() => {
          controller.abort();
        }, REQUEST_TIMEOUT_MS)
      : null;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err: unknown) {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('The request took too long and timed out. Please try again.');
    }
    if (isNetworkError(err) || err instanceof TypeError) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
    }
    throw new Error(formatUserFacingError(err, fallbackError));
  }

  if (timeoutId !== null) clearTimeout(timeoutId);

  let payload: (T & { error?: string }) | null = null;
  try {
    payload = (await response.json()) as T & { error?: string };
  } catch {
    payload = null;
  }

  if (!response.ok) {
    if (response.status === 0 || isOfflineBrowser()) {
      throw new NetworkConnectionError(OFFLINE_ERROR_MESSAGE);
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
