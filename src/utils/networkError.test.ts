import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationStream } from '../components/ConversationStream.tsx';
import { LEARNING_MODES, SUPPORTED_LANGUAGES } from '../types/study.ts';
import {
  ApiResponseError,
  AuthRequiredError,
  FRIENDLY_STUDY_ERROR_MESSAGE,
  QuotaLimitError,
  RequestCancelledError,
  STUDY_PROXY_SAFE_REQUEST_HEADER,
  STUDY_PROXY_SAFE_RESPONSE_HEADER,
  formatUserFacingError,
  getApiJson,
  hasAiStudioPreviewScript,
  isAuthRequiredError,
  isQuotaLimitError,
  isRequestCancelledError,
  isSameOriginStudyApiUrl,
  postApiJson,
  runWithGuestSessionRecovery,
  type ApiRequestDeps,
} from './networkError.ts';
import { classifyAuthTransition } from '../lib/sessionCleanup.ts';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed += 1;
  }
}

function createMockResponse(options: {
  status: number;
  body?: string;
  contentType?: string;
  extraHeaders?: Record<string, string>;
  type?: ResponseType;
  redirected?: boolean;
  location?: string;
  url?: string;
  textError?: Error;
}): Response {
  const headers = new Headers();
  if (options.contentType !== undefined) {
    headers.set('content-type', options.contentType);
  }
  if (options.location !== undefined) {
    headers.set('location', options.location);
  }
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers.set(k, v);
    }
  }
  const ok = options.status >= 200 && options.status < 300;
  return {
    ok,
    status: options.status,
    type: options.type ?? 'basic',
    redirected: options.redirected ?? false,
    url: options.url ?? '',
    headers,
    text: async () => {
      if (options.textError) {
        throw options.textError;
      }
      return options.body ?? '';
    },
    json: async () => JSON.parse(options.body ?? ''),
  } as unknown as Response;
}

function createMockPreviewDoc(scriptSrcs: string[]): Pick<Document, 'querySelectorAll'> {
  return {
    querySelectorAll: (selector: string) => {
      assert.equal(selector, 'script[src]');
      return scriptSrcs.map((src) => ({
        getAttribute: (attr: string) => (attr === 'src' ? src : null),
      })) as unknown as NodeListOf<Element>;
    },
  };
}

function createDeps(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  token = 'test-id-token'
): ApiRequestDeps {
  return {
    isOffline: () => false,
    getCurrentUser: () => ({
      getIdToken: async (forceRefresh?: boolean) =>
        forceRefresh ? `${token}-refreshed` : token,
    }),
    fetchImpl: fetchImpl as unknown as typeof fetch,
  };
}

function assertNoTechnicalDetails(text: string): void {
  assert.equal(/\bHTTP\b/i.test(text), false, `Unexpected HTTP label in: ${text}`);
  assert.equal(/\b50[023]\b|\b200\b|\b403\b/.test(text), false, `Unexpected status code in: ${text}`);
  assert.equal(/content-type/i.test(text), false, `Unexpected content-type in: ${text}`);
  assert.equal(/text\/html|application\/json|text\/plain/i.test(text), false, `Unexpected MIME type in: ${text}`);
  assert.equal(/proxy|ai studio|<!doctype|<html|bad gateway|service unavailable/i.test(text), false, `Unexpected technical text in: ${text}`);
}

const FALLBACK = 'Unable to load explanation';
const OUTER_FALLBACK = 'Unable to reach StudyMate AI server. Please try again.';

await runTest('returns parsed JSON payload on 200 success for POST and GET with manual redirect and same-origin credentials', async () => {
  let seenInit: RequestInit | undefined;
  const postResult = await postApiJson<{ title: string }>(
    '/api/study/explain',
    { topic: 'Photosynthesis' },
    FALLBACK,
    createDeps(async (_url, init) => {
      seenInit = init;
      return createMockResponse({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ title: 'Photosynthesis Explained' }),
      });
    })
  );
  assert.deepEqual(postResult, { title: 'Photosynthesis Explained' });
  assert.equal(seenInit?.redirect, 'manual');
  assert.equal(seenInit?.credentials, 'same-origin');

  const getResult = await getApiJson<{ remaining: number }>(
    '/api/study/quota',
    'Unable to load quota',
    createDeps(async () =>
      createMockResponse({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ remaining: 10 }),
      })
    )
  );
  assert.deepEqual(getResult, { remaining: 10 });
});

await runTest('handles opaqueredirect and 3xx/redirected responses safely without leaking URLs, query strings, headers, or tokens', async () => {
  const originalWarn = console.warn;
  const loggedWarnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    loggedWarnings.push(args);
  };

  try {
    const redirectCases = [
      {
        status: 0,
        type: 'opaqueredirect' as ResponseType,
        location: '/__cookie_check.html?__aistudio_auth_token=SECRET_REDIRECT_TOKEN',
        url: 'https://preview.example/__cookie_check.html?return_url=SECRET_RETURN_URL',
      },
      {
        status: 302,
        contentType: 'text/html',
        location: 'https://aistudio.google.com/applet-auth-bridge?__aistudio_auth_token=SECRET_BRIDGE_TOKEN',
        body: '<html><body>302 Found SECRET_HTML_BODY</body></html>',
      },
      {
        status: 200,
        redirected: true,
        contentType: 'text/html',
        url: 'https://preview.example/__cookie_check.html?__aistudio_auth_token=SECRET_REDIRECTED_URL',
        body: '<!doctype html><html><body>Cookie check SECRET_COOKIE_CHECK_BODY</body></html>',
      },
    ];

    for (const rc of redirectCases) {
      loggedWarnings.length = 0;
      let caught: unknown;
      try {
        await postApiJson(
          '/api/study/explain',
          { topic: 'Confidential student question about mitosis' },
          FALLBACK,
          createDeps(async () => createMockResponse(rc))
        );
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof ApiResponseError);
      assert.equal(caught.category, 'redirect_response');
      assert.equal(caught.status, rc.status);
      assert.equal(caught.message, FRIENDLY_STUDY_ERROR_MESSAGE);
      assert.equal(formatUserFacingError(caught, OUTER_FALLBACK), FRIENDLY_STUDY_ERROR_MESSAGE);
      assertNoTechnicalDetails(caught.message);

      assert.equal(loggedWarnings.length, 1);
      const loggedStr = JSON.stringify(loggedWarnings);
      assert.ok(loggedStr.includes('redirect_response'));
      assert.equal(loggedStr.includes('__aistudio_auth_token'), false);
      assert.equal(loggedStr.includes('__cookie_check'), false);
      assert.equal(loggedStr.includes('SECRET_'), false);
      assert.equal(loggedStr.includes('test-id-token'), false);
      assert.equal(loggedStr.includes('Confidential student question'), false);
    }
  } finally {
    console.warn = originalWarn;
  }
});

await runTest('retries once after 401 with refreshed token and succeeds on 200 JSON', async () => {
  const seenAuthHeaders: string[] = [];
  let callCount = 0;

  const result = await postApiJson<{ ok: boolean }>(
    '/api/study/explain',
    { topic: 'Gravity' },
    FALLBACK,
    createDeps(async (_url, init) => {
      callCount += 1;
      const headers = init?.headers as Record<string, string>;
      seenAuthHeaders.push(headers.Authorization);
      if (callCount === 1) {
        return createMockResponse({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Token expired' }),
        });
      }
      return createMockResponse({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    })
  );

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(seenAuthHeaders, [
    'Bearer test-id-token',
    'Bearer test-id-token-refreshed',
  ]);
});

await runTest('HTML and non-JSON responses show only the friendly message while preserving diagnostics internally', async () => {
  const originalWarn = console.warn;
  const loggedWarnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    loggedWarnings.push(args);
  };

  try {
    const cases = [
      {
        status: 200,
        contentType: 'text/html; charset=UTF-8',
        body: '<!DOCTYPE html><html><body>SECRET_COOKIE_123 Bearer tok_secret What is my private question</body></html>',
        expectedCategory: 'html_response' as const,
        expectedLoggedType: 'text/html',
      },
      {
        status: 200,
        contentType: 'application/json',
        body: '<!-- proxy warmup --><html><body>Loading SECRET_HTML_BODY</body></html>',
        expectedCategory: 'html_response' as const,
        expectedLoggedType: 'application/json',
      },
      {
        status: 200,
        contentType: 'application/json',
        body: '{invalid-json SECRET_JSON_BODY',
        expectedCategory: 'non_json_response' as const,
        expectedLoggedType: 'application/json',
      },
      {
        status: 200,
        contentType: 'application/json',
        body: '["unexpected-array-secret"]',
        expectedCategory: 'non_json_response' as const,
        expectedLoggedType: 'application/json',
      },
    ];

    for (const c of cases) {
      loggedWarnings.length = 0;
      let caught: unknown;
      try {
        await postApiJson(
          '/api/study/solve',
          { topic: 'Private student question about photosynthesis' },
          'Unable to solve this question',
          createDeps(async () => createMockResponse(c))
        );
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof ApiResponseError);
      assert.equal(caught.category, c.expectedCategory);
      assert.equal(caught.status, c.status);
      assert.equal(caught.contentType, c.expectedLoggedType);
      assert.equal(caught.message, FRIENDLY_STUDY_ERROR_MESSAGE);
      assert.equal(formatUserFacingError(caught, OUTER_FALLBACK), FRIENDLY_STUDY_ERROR_MESSAGE);
      assertNoTechnicalDetails(caught.message);

      assert.equal(loggedWarnings.length, 1);
      const loggedStr = JSON.stringify(loggedWarnings);
      assert.ok(loggedStr.includes(c.expectedCategory));
      assert.ok(loggedStr.includes(String(c.status)));
      assert.ok(loggedStr.includes(c.expectedLoggedType));
      assert.equal(loggedStr.includes('SECRET_'), false);
      assert.equal(loggedStr.includes('Bearer'), false);
      assert.equal(loggedStr.includes('test-id-token'), false);
      assert.equal(loggedStr.includes('Private student question'), false);
    }
  } finally {
    console.warn = originalWarn;
  }
});

await runTest('empty response errors show only the friendly message without crashing', async () => {
  const originalWarn = console.warn;
  console.warn = () => {};

  try {
    for (const status of [200, 502]) {
      let caught: unknown;
      try {
        await postApiJson(
          '/api/study/explain',
          { topic: 'Atoms' },
          FALLBACK,
          createDeps(async () =>
            createMockResponse({
              status,
              contentType: 'text/plain',
              body: '   \n\t ',
            })
          )
        );
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof ApiResponseError);
      assert.equal(caught.category, 'empty_response');
      assert.equal(caught.status, status);
      assert.equal(caught.contentType, 'text/plain');
      assert.equal(caught.message, FRIENDLY_STUDY_ERROR_MESSAGE);
      assert.equal(formatUserFacingError(caught, OUTER_FALLBACK), FRIENDLY_STUDY_ERROR_MESSAGE);
      assertNoTechnicalDetails(caught.message);
    }
  } finally {
    console.warn = originalWarn;
  }
});

await runTest('500/502/503 errors do not expose technical details while preserving safe server messages', async () => {
  const originalWarn = console.warn;
  console.warn = () => {};

  try {
    const technicalCases = [
      {
        status: 500,
        contentType: 'text/plain',
        body: 'Internal Server Error at /app/server.ts',
        expectedCategory: 'non_json_response' as const,
      },
      {
        status: 502,
        contentType: 'text/html',
        body: '<html><title>502 Bad Gateway</title><body>nginx</body></html>',
        expectedCategory: 'html_response' as const,
      },
      {
        status: 503,
        contentType: 'text/html',
        body: '<!DOCTYPE html><html><body>Service Unavailable</body></html>',
        expectedCategory: 'html_response' as const,
      },
      {
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: '502 Bad Gateway from upstream proxy' }),
        expectedCategory: 'http_error' as const,
      },
      {
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({}),
        expectedCategory: 'http_error' as const,
      },
    ];

    for (const c of technicalCases) {
      let caught: unknown;
      try {
        await postApiJson(
          '/api/study/explain',
          { topic: 'Thermodynamics' },
          FALLBACK,
          createDeps(async () => createMockResponse(c))
        );
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof ApiResponseError);
      assert.equal(caught.category, c.expectedCategory);
      assert.equal(caught.status, c.status);
      assert.equal(caught.message, FRIENDLY_STUDY_ERROR_MESSAGE);
      const userFacing = formatUserFacingError(caught, OUTER_FALLBACK);
      assert.equal(userFacing, FRIENDLY_STUDY_ERROR_MESSAGE);
      assertNoTechnicalDetails(userFacing);
    }

    // Safe user-facing JSON message from backend formatGeminiError remains preserved
    const safeBackendMsg = 'The AI service is temporarily busy. Please try again in a few seconds.';
    let safeCaught: unknown;
    try {
      await postApiJson(
        '/api/study/explain',
        { topic: 'Mitosis' },
        FALLBACK,
        createDeps(async () =>
          createMockResponse({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: safeBackendMsg }),
          })
        )
      );
    } catch (err) {
      safeCaught = err;
    }

    assert.ok(safeCaught instanceof ApiResponseError);
    assert.equal(safeCaught.status, 503);
    assert.equal(safeCaught.message, safeBackendMsg);
    assert.equal(formatUserFacingError(safeCaught, OUTER_FALLBACK), safeBackendMsg);
    assertNoTechnicalDetails(safeCaught.message);
  } finally {
    console.warn = originalWarn;
  }
});

await runTest('authentication and quota errors retain distinct user-friendly messages', async () => {
  const originalWarn = console.warn;
  console.warn = () => {};

  try {
    let jsonAuthErr: unknown;
    try {
      await postApiJson(
        '/api/study/explain',
        { topic: 'Mitosis' },
        FALLBACK,
        createDeps(async () =>
          createMockResponse({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Please sign in with an authorized account.' }),
          })
        )
      );
    } catch (err) {
      jsonAuthErr = err;
    }

    assert.ok(jsonAuthErr instanceof AuthRequiredError);
    assert.equal(isAuthRequiredError(jsonAuthErr), true);
    assert.equal(jsonAuthErr.message, 'Please sign in with an authorized account.');

    let htmlAuthErr: unknown;
    try {
      await postApiJson(
        '/api/study/explain',
        { topic: 'Mitosis' },
        FALLBACK,
        createDeps(async () =>
          createMockResponse({
            status: 403,
            contentType: 'text/html',
            body: '<html><body>SSO Login SECRET_TOKEN_SHOULD_NOT_LEAK</body></html>',
          })
        )
      );
    } catch (err) {
      htmlAuthErr = err;
    }

    assert.equal(isAuthRequiredError(htmlAuthErr), true);
    assert.ok(htmlAuthErr instanceof Error);
    assert.equal(htmlAuthErr.message, 'Please sign in with Google to use StudyMate AI.');
    assertNoTechnicalDetails(htmlAuthErr.message);

    const quota = {
      tier: 'guest' as const,
      dateKey: '2026_12_01',
      resetAtUtc: '2026-12-02T00:00:00.000Z',
      totalLimit: 10,
      totalUsed: 10,
      totalRemaining: 0,
      limits: { explain: 10, solve: 10, notes: 10, quiz: 10, practice: 10, chat: 10 },
      used: { explain: 3, solve: 2, notes: 2, quiz: 1, practice: 1, chat: 1 },
      remaining: { explain: 0, solve: 0, notes: 0, quiz: 0, practice: 0, chat: 0 },
      imageSolvingAllowed: false,
    };

    let jsonQuotaErr: unknown;
    try {
      await postApiJson(
        '/api/study/explain',
        { topic: 'Calculus' },
        FALLBACK,
        createDeps(async () =>
          createMockResponse({
            status: 429,
            contentType: 'application/json',
            body: JSON.stringify({
              error: 'Daily study limit reached.',
              quota,
            }),
          })
        )
      );
    } catch (err) {
      jsonQuotaErr = err;
    }

    assert.ok(jsonQuotaErr instanceof QuotaLimitError);
    assert.equal(isQuotaLimitError(jsonQuotaErr), true);
    assert.equal(jsonQuotaErr.message, 'Daily study limit reached.');
    assert.deepEqual(jsonQuotaErr.quota, quota);

    let htmlQuotaErr: unknown;
    try {
      await postApiJson(
        '/api/study/explain',
        { topic: 'Calculus' },
        FALLBACK,
        createDeps(async () =>
          createMockResponse({
            status: 429,
            contentType: 'text/html',
            body: '<html><body>Rate limited by proxy</body></html>',
          })
        )
      );
    } catch (err) {
      htmlQuotaErr = err;
    }

    assert.equal(isQuotaLimitError(htmlQuotaErr), true);
    assert.ok(htmlQuotaErr instanceof Error);
    assert.equal(
      htmlQuotaErr.message,
      'Daily or burst usage limit reached. Please try again shortly.'
    );
    assertNoTechnicalDetails(htmlQuotaErr.message);
  } finally {
    console.warn = originalWarn;
  }
});

await runTest('ConversationStream renders only friendly error message and Retry button, and retry succeeds', async () => {
  const originalWarn = console.warn;
  console.warn = () => {};

  try {
    let attempt = 0;
    const deps = createDeps(async () => {
      attempt += 1;
      if (attempt === 1) {
        return createMockResponse({
          status: 200,
          contentType: 'text/html',
          body: '<!DOCTYPE html><html><body>AI Studio preview proxy page</body></html>',
        });
      }
      return createMockResponse({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ title: 'Newton Laws', summary: 'Success after retry' }),
      });
    });

    let uiError: string | null = null;
    try {
      await postApiJson('/api/study/explain', { topic: 'Newton Laws' }, FALLBACK, deps);
    } catch (err) {
      uiError = formatUserFacingError(err, FRIENDLY_STUDY_ERROR_MESSAGE);
    }

    assert.equal(uiError, FRIENDLY_STUDY_ERROR_MESSAGE);
    assertNoTechnicalDetails(uiError!);

    const markup = renderToStaticMarkup(
      React.createElement(ConversationStream, {
        messages: [],
        languageInfo: SUPPORTED_LANGUAGES[0],
        learningModeInfo: LEARNING_MODES[0],
        isSending: false,
        sendingFeature: 'explain',
        isLoadingChat: false,
        error: uiError,
        onRetryLast: () => {},
        onTriggerNotes: () => {},
        onTriggerQuiz: () => {},
        onFocusComposer: () => {},
      })
    );

    assert.ok(markup.includes('role="alert"'));
    assert.ok(
      markup.includes("We couldn&#x27;t answer your question right now. Please try again.") ||
        markup.includes(FRIENDLY_STUDY_ERROR_MESSAGE)
    );
    assert.ok(markup.includes('>Retry<'));
    assert.equal(markup.includes('disabled=""'), false);
    const visibleAlertText = markup
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
    assert.equal(
      visibleAlertText,
      `${FRIENDLY_STUDY_ERROR_MESSAGE} Retry`
    );
    assertNoTechnicalDetails(visibleAlertText);

    const retriedResult = await postApiJson<{ title: string; summary: string }>(
      '/api/study/explain',
      { topic: 'Newton Laws' },
      FALLBACK,
      deps
    );
    assert.deepEqual(retriedResult, {
      title: 'Newton Laws',
      summary: 'Success after retry',
    });
    assert.equal(attempt, 2);
  } finally {
    console.warn = originalWarn;
  }
});

await runTest('sends X-StudyMate-Proxy-Safe-Errors only for same-origin /api/study/ URLs when /_aistudio-iframe.js is present', async () => {
  const previewDoc = createMockPreviewDoc(['/_aistudio-iframe.js?v=659ba4cc', '/src/main.tsx']);
  const previewDocNoQuery = createMockPreviewDoc(['/_aistudio-iframe.js']);
  const nonPreviewDoc = createMockPreviewDoc(['/src/main.tsx']);
  const spoofedDoc = createMockPreviewDoc([
    'https://evil.example/_aistudio-iframe.js?v=1',
    '/_aistudio-iframe.js.evil.js',
  ]);

  assert.equal(hasAiStudioPreviewScript(previewDoc), true);
  assert.equal(hasAiStudioPreviewScript(previewDocNoQuery), true);
  assert.equal(hasAiStudioPreviewScript(nonPreviewDoc), false);
  assert.equal(hasAiStudioPreviewScript(spoofedDoc), false);
  assert.equal(hasAiStudioPreviewScript(null), false);

  assert.equal(isSameOriginStudyApiUrl('/api/study/explain', 'https://ais-dev.example'), true);
  assert.equal(isSameOriginStudyApiUrl('/api/study/quota?t=1', 'https://ais-dev.example'), true);
  assert.equal(
    isSameOriginStudyApiUrl('https://ais-dev.example/api/study/chat', 'https://ais-dev.example'),
    true
  );
  assert.equal(
    isSameOriginStudyApiUrl('https://evil.example/api/study/explain', 'https://ais-dev.example'),
    false
  );
  assert.equal(
    isSameOriginStudyApiUrl('https://ais-dev.example/api/study/explain', null),
    false
  );
  assert.equal(isSameOriginStudyApiUrl('//evil.example/api/study/explain', 'https://ais-dev.example'), false);
  assert.equal(isSameOriginStudyApiUrl('/\\evil.example/api/study/explain', 'https://ais-dev.example'), false);
  assert.equal(isSameOriginStudyApiUrl('/api/study/../admin', 'https://ais-dev.example'), false);
  assert.equal(isSameOriginStudyApiUrl('/api/study', 'https://ais-dev.example'), false);
  assert.equal(isSameOriginStudyApiUrl('/api/health', 'https://ais-dev.example'), false);

  const captureHeader = async (
    url: string,
    doc: Pick<Document, 'querySelectorAll'> | null,
    origin: string | null = 'https://ais-dev.example'
  ): Promise<string | undefined> => {
    let capturedHeaders: Record<string, string> = {};
    await getApiJson<{ ok: boolean }>(url, FALLBACK, {
      ...createDeps(async (_u, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return createMockResponse({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
      }),
      document: doc,
      currentOrigin: origin,
    });
    return capturedHeaders[STUDY_PROXY_SAFE_REQUEST_HEADER];
  };

  assert.equal(await captureHeader('/api/study/quota', previewDoc), '1');
  assert.equal(
    await captureHeader('https://ais-dev.example/api/study/explain', previewDocNoQuery),
    '1'
  );
  assert.equal(await captureHeader('/api/study/quota', nonPreviewDoc), undefined);
  assert.equal(await captureHeader('/api/study/quota', spoofedDoc), undefined);
  assert.equal(await captureHeader('/api/health', previewDoc), undefined);
  assert.equal(
    await captureHeader('https://evil.example/api/study/explain', previewDoc),
    undefined
  );
  assert.equal(await captureHeader('//evil.example/api/study/explain', previewDoc), undefined);
});

await runTest('restores 502/503/504 status on valid proxy-safe response and rejects spoofed or invalid markers', async () => {
  const originalWarn = console.warn;
  console.warn = () => {};

  try {
    // 1. Valid proxy-safe 502/503/504 restoration preserves safe message & logical status
    for (const upstreamStatus of [502, 503, 504] as const) {
      let caught: unknown;
      try {
        await postApiJson(
          '/api/study/explain',
          { topic: 'Thermodynamics' },
          FALLBACK,
          createDeps(async () =>
            createMockResponse({
              status: 500,
              contentType: 'application/json; charset=utf-8',
              extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '1' },
              body: JSON.stringify({
                error: 'The AI service is temporarily busy. Please try again in a few seconds.',
                upstreamStatus,
              }),
            })
          )
        );
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof ApiResponseError);
      assert.equal(caught.category, 'http_error');
      assert.equal(caught.status, upstreamStatus);
      assert.equal(
        caught.message,
        'The AI service is temporarily busy. Please try again in a few seconds.'
      );
      assert.equal(
        formatUserFacingError(caught, OUTER_FALLBACK),
        'The AI service is temporarily busy. Please try again in a few seconds.'
      );
    }

    // 2. Reject spoofed/invalid markers (never restore non-502/503/504 statuses or accept without header/error/JSON)
    const invalidRestorationCases = [
      {
        label: 'missing response marker header',
        response: createMockResponse({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Busy', upstreamStatus: 503 }),
        }),
        expectedStatus: 500,
      },
      {
        label: 'wrong marker header value',
        response: createMockResponse({
          status: 500,
          contentType: 'application/json',
          extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '0' },
          body: JSON.stringify({ error: 'Busy', upstreamStatus: 503 }),
        }),
        expectedStatus: 500,
      },
      {
        label: 'spoofed upstreamStatus 403 must NOT trigger AuthRequiredError or restore 403',
        response: createMockResponse({
          status: 500,
          contentType: 'application/json',
          extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '1' },
          body: JSON.stringify({ error: 'Busy', upstreamStatus: 403 }),
        }),
        expectedStatus: 500,
      },
      {
        label: 'spoofed upstreamStatus 429 must NOT trigger QuotaLimitError or restore 429',
        response: createMockResponse({
          status: 500,
          contentType: 'application/json',
          extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '1' },
          body: JSON.stringify({ error: 'Busy', upstreamStatus: 429 }),
        }),
        expectedStatus: 500,
      },
      {
        label: 'spoofed upstreamStatus 200 rejected',
        response: createMockResponse({
          status: 500,
          contentType: 'application/json',
          extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '1' },
          body: JSON.stringify({ error: 'Busy', upstreamStatus: 200 }),
        }),
        expectedStatus: 500,
      },
      {
        label: 'non-integer/string upstreamStatus rejected',
        response: createMockResponse({
          status: 500,
          contentType: 'application/json',
          extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '1' },
          body: JSON.stringify({ error: 'Busy', upstreamStatus: '503' }),
        }),
        expectedStatus: 500,
      },
      {
        label: 'missing non-empty error string rejected',
        response: createMockResponse({
          status: 500,
          contentType: 'application/json',
          extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '1' },
          body: JSON.stringify({ error: '   ', upstreamStatus: 503 }),
        }),
        expectedStatus: 500,
      },
    ];

    for (const c of invalidRestorationCases) {
      let caught: unknown;
      try {
        await postApiJson(
          '/api/study/explain',
          { topic: 'Gravity' },
          FALLBACK,
          createDeps(async () => c.response)
        );
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof ApiResponseError, `Expected ApiResponseError for ${c.label}`);
      assert.equal(caught.status, c.expectedStatus, `Failed status check for ${c.label}`);
    }

    // 3. Spoofed marker on wire 403/429 still behaves as native 403/429
    let err403: unknown;
    try {
      await postApiJson(
        '/api/study/explain',
        { topic: 'Gravity' },
        FALLBACK,
        createDeps(async () =>
          createMockResponse({
            status: 403,
            contentType: 'application/json',
            extraHeaders: { [STUDY_PROXY_SAFE_RESPONSE_HEADER]: '1' },
            body: JSON.stringify({ error: 'Sign in required.', upstreamStatus: 503 }),
          })
        )
      );
    } catch (err) {
      err403 = err;
    }
    assert.ok(err403 instanceof AuthRequiredError);
  } finally {
    console.warn = originalWarn;
  }
});

await runTest('external AbortSignal throws RequestCancelledError distinct from timeout and ConversationStream renders Cancel during isSending', async () => {
  const abortController = new AbortController();
  const pending = postApiJson(
    '/api/study/explain',
    { topic: 'Paging' },
    FALLBACK,
    {
      ...createDeps((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The user aborted a request.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      }),
      signal: abortController.signal,
    }
  );

  setTimeout(() => abortController.abort(), 15);
  let caught: unknown;
  try {
    await pending;
  } catch (err) {
    caught = err;
  }
  assert.equal(isRequestCancelledError(caught), true);
  assert.ok(caught instanceof RequestCancelledError);
  assert.equal(formatUserFacingError(caught, OUTER_FALLBACK), 'The request was cancelled.');

  // Internal AbortError without external signal continues to report timeout message
  const timeoutErr = new Error('Signal aborted');
  timeoutErr.name = 'AbortError';
  assert.equal(
    formatUserFacingError(timeoutErr, OUTER_FALLBACK),
    'The request took too long and timed out. Please try again.'
  );

  const sendingMarkup = renderToStaticMarkup(
    React.createElement(ConversationStream, {
      messages: [],
      languageInfo: SUPPORTED_LANGUAGES[0],
      learningModeInfo: LEARNING_MODES[0],
      isSending: true,
      sendingFeature: 'explain',
      isLoadingChat: false,
      error: null,
      onRetryLast: () => {},
      onCancelTurn: () => {},
      onTriggerNotes: () => {},
      onTriggerQuiz: () => {},
      onFocusComposer: () => {},
    })
  );
  assert.ok(sendingMarkup.includes('role="status"'));
  assert.ok(sendingMarkup.includes('>Cancel<'));
});

await runTest('401 token-refresh auth error throws AuthRequiredError and runWithGuestSessionRecovery performs at most one controlled guest recovery', async () => {
  // 1. 401 followed by failing getIdToken(true) throws AuthRequiredError (not generic Error)
  let err401Refresh: unknown;
  try {
    await postApiJson(
      '/api/study/explain',
      { topic: 'Deadlocks' },
      FALLBACK,
      {
        isOffline: () => false,
        getCurrentUser: () => ({
          getIdToken: async (forceRefresh?: boolean) => {
            if (forceRefresh) {
              throw Object.assign(new Error('Token revoked'), { code: 'auth/user-token-expired' });
            }
            return 'stale-token';
          },
        }),
        fetchImpl: async () =>
          createMockResponse({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Expired token' }),
          }),
      }
    );
  } catch (err) {
    err401Refresh = err;
  }
  assert.ok(err401Refresh instanceof AuthRequiredError);

  // 2. Non-image Guest Mode AuthRequiredError recovers once and succeeds without throwing
  let attempts = 0;
  let recoveryCalls = 0;
  const okResult = await runWithGuestSessionRecovery(
    async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new AuthRequiredError('Expired guest token');
      }
      return 'recovered-answer';
    },
    {
      requiresGoogleAuth: false,
      isGoogleUser: false,
      canAttemptGuestRecovery: true,
      recoverGuestSession: async () => {
        recoveryCalls += 1;
        return true;
      },
    }
  );
  assert.equal(okResult, 'recovered-answer');
  assert.equal(attempts, 2);
  assert.equal(recoveryCalls, 1);

  // 3. Persistent AuthRequiredError does NOT retry indefinitely (strictly 1 recovery attempt)
  let loopAttempts = 0;
  let loopRecoveries = 0;
  await assert.rejects(
    () =>
      runWithGuestSessionRecovery(
        async () => {
          loopAttempts += 1;
          throw new AuthRequiredError('Still unauthorized');
        },
        {
          requiresGoogleAuth: false,
          isGoogleUser: false,
          canAttemptGuestRecovery: true,
          recoverGuestSession: async () => {
            loopRecoveries += 1;
            return true;
          },
        }
      ),
    (err) => err instanceof AuthRequiredError
  );
  assert.equal(loopAttempts, 2);
  assert.equal(loopRecoveries, 1);

  // 4. Image requests requiring Google auth skip guest recovery and open AuthModal path immediately
  let imageRecoveries = 0;
  await assert.rejects(
    () =>
      runWithGuestSessionRecovery(
        async () => {
          throw new AuthRequiredError('Image solving requires Google Sign-In.');
        },
        {
          requiresGoogleAuth: true,
          isGoogleUser: false,
          canAttemptGuestRecovery: true,
          recoverGuestSession: async () => {
            imageRecoveries += 1;
            return true;
          },
        }
      ),
    (err) => err instanceof AuthRequiredError
  );
  assert.equal(imageRecoveries, 0);

  // 5. Intentional guest-session recovery preserves active guest conversation state while direct switch resets
  assert.equal(
    classifyAuthTransition({
      prevUid: 'anon_old',
      currentUid: 'anon_recovered',
      wasGoogle: false,
      isGoogleUser: false,
      hasPendingGuestMigration: false,
      deletionBlocking: false,
      isRecoveringGuestSession: true,
    }),
    'none'
  );
  assert.equal(
    classifyAuthTransition({
      prevUid: 'anon_old',
      currentUid: 'anon_other',
      wasGoogle: false,
      isGoogleUser: false,
      hasPendingGuestMigration: false,
      deletionBlocking: false,
    }),
    'reset'
  );
});

await runTest('non-anonymous 403 reloads and refreshes Firebase ID token once before succeeding or surfacing AuthRequiredError; guest 403 skips refresh', async () => {
  // 1. Stale cached non-anonymous token receives 403 -> reloads user & refreshes token -> succeeds on retry
  let reloadCalls = 0;
  let forceRefreshCalls = 0;
  const seenAuthHeaders: string[] = [];
  const recovered = await postApiJson<{ title: string }>(
    '/api/study/explain',
    { topic: 'Thermodynamics' },
    FALLBACK,
    {
      isOffline: () => false,
      getCurrentUser: () => ({
        isAnonymous: false,
        reload: async () => {
          reloadCalls += 1;
        },
        getIdToken: async (forceRefresh?: boolean) => {
          if (forceRefresh) {
            forceRefreshCalls += 1;
            return 'fresh-verified-token';
          }
          return 'stale-unverified-token';
        },
      }),
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const authHeader = ((init?.headers ?? {}) as Record<string, string>).Authorization ?? '';
        seenAuthHeaders.push(authHeader);
        if (authHeader === 'Bearer stale-unverified-token') {
          return createMockResponse({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({
              error: 'Please verify your email address with your Google account to use StudyMate AI.',
            }),
          });
        }
        return createMockResponse({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ title: 'Laws of Thermodynamics' }),
        });
      }) as unknown as typeof fetch,
    }
  );
  assert.deepEqual(recovered, { title: 'Laws of Thermodynamics' });
  assert.equal(reloadCalls, 1);
  assert.equal(forceRefreshCalls, 1);
  assert.deepEqual(seenAuthHeaders, [
    'Bearer stale-unverified-token',
    'Bearer fresh-verified-token',
  ]);

  // 2. Persistently unverified Google account returns AuthRequiredError after single refresh without looping
  let persistentAttempts = 0;
  let persistentErr: unknown;
  try {
    await postApiJson(
      '/api/study/explain',
      { topic: 'Thermodynamics' },
      FALLBACK,
      {
        isOffline: () => false,
        getCurrentUser: () => ({
          isAnonymous: false,
          reload: async () => {},
          getIdToken: async (forceRefresh?: boolean) =>
            forceRefresh ? 'still-unverified-token' : 'initial-unverified-token',
        }),
        fetchImpl: (async () => {
          persistentAttempts += 1;
          return createMockResponse({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({
              error: 'Please verify your email address with your Google account to use StudyMate AI.',
            }),
          });
        }) as unknown as typeof fetch,
      }
    );
  } catch (err) {
    persistentErr = err;
  }
  assert.ok(persistentErr instanceof AuthRequiredError);
  assert.equal(
    persistentErr.message,
    'Please verify your email address with your Google account to use StudyMate AI.'
  );
  assert.equal(persistentAttempts, 2);

  // 3. Anonymous guest 403 (e.g., photo solve restriction) does not reload or retry
  let guestAttempts = 0;
  let guestReloads = 0;
  await assert.rejects(
    () =>
      postApiJson(
        '/api/study/solve',
        { question: 'Solve' },
        FALLBACK,
        {
          isOffline: () => false,
          getCurrentUser: () => ({
            isAnonymous: true,
            reload: async () => {
              guestReloads += 1;
            },
            getIdToken: async () => 'guest-token',
          }),
          fetchImpl: (async () => {
            guestAttempts += 1;
            return createMockResponse({
              status: 403,
              contentType: 'application/json',
              body: JSON.stringify({
                error: 'Image problem solving requires signing in with Google.',
              }),
            });
          }) as unknown as typeof fetch,
        }
      ),
    (err) => err instanceof AuthRequiredError
  );
  assert.equal(guestAttempts, 1);
  assert.equal(guestReloads, 0);
});

console.log(`\nTotal: ${passed + failed}, Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) {
  process.exit(1);
}
process.exit(0);
