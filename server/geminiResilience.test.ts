import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import {
  ClientRequestAbortedError,
  createStudyHandlers,
  FALLBACK_MODEL,
  formatGeminiError,
  isClientRequestAbortedError,
  PRIMARY_MODEL,
} from './gemini.ts';

assert.equal(PRIMARY_MODEL, 'gemini-3.5-flash-lite');
assert.equal(FALLBACK_MODEL, 'gemini-3.5-flash');

function explainSuccessPayload(title: string) {
  return JSON.stringify({
    detectedLanguage: 'English',
    title,
    summary: 'Summary',
    coreExplanation: 'Core explanation',
    realWorldExample: {
      title: 'Example',
      scenario: 'Scenario',
      connection: 'Connection',
    },
    steps: [{ stepNumber: 1, heading: 'Step 1', detail: 'Detail' }],
    keyTakeaways: ['Takeaway'],
    glossary: [{ term: 'Term', definition: 'Def', contextExample: 'Ex' }],
  });
}

function quizSuccessPayload(topicTitle: string) {
  return JSON.stringify({
    detectedLanguage: 'English',
    topicTitle,
    questions: [1, 2, 3, 4, 5].map((id) => ({
      id,
      question: `Conceptual question #${id} about ${topicTitle}?`,
      options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
      correctIndex: 0,
      explanation: 'Alpha is the accurate conceptual answer.',
    })),
  });
}

async function runTests() {
  // 1. Primary 429 daily quota fails over to fallback and retries transient "high demand" / 503 errors
  {
    const modelsCalled: string[] = [];
    const thinkingLevelsPassed: unknown[] = [];
    let fallbackAttempts = 0;

    const handlers = createStudyHandlers({
      getClient: () =>
        ({
          models: {
            generateContent: async (args: {
              model: string;
              config?: { thinkingConfig?: { thinkingLevel?: unknown } };
            }) => {
              modelsCalled.push(args.model);
              thinkingLevelsPassed.push(args.config?.thinkingConfig?.thinkingLevel);
              if (args.model === PRIMARY_MODEL) {
                throw new Error(
                  '{"error":{"code":429,"message":"Generate content requests per day limit exceeded on Free Tier.","status":"RESOURCE_EXHAUSTED"}}'
                );
              }
              fallbackAttempts += 1;
              if (fallbackAttempts === 1) {
                throw new Error('This model is currently experiencing high demand.');
              }
              if (fallbackAttempts === 2) {
                throw Object.assign(new Error('Service temporarily busy'), { status: 503 });
              }
              if (fallbackAttempts === 3) {
                throw new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}');
              }
              return { text: explainSuccessPayload('Recovered After 3 Fallback Retries') };
            },
          },
        }) as unknown as GoogleGenAI,
    });

    const result = await handlers.generateExplanation('Paging', 'en', 'new', [], 'user-1');
    assert.equal(result.title, 'Recovered After 3 Fallback Retries');
    assert.deepEqual(modelsCalled, [
      PRIMARY_MODEL,
      FALLBACK_MODEL,
      FALLBACK_MODEL,
      FALLBACK_MODEL,
      FALLBACK_MODEL,
    ]);
    assert.equal(
      thinkingLevelsPassed.every((lvl) => Boolean(lvl)),
      true,
      'Both primary and fallback models must receive thinkingConfig.thinkingLevel'
    );
    console.log('PASS: Primary 429 fails over and retries 3 transient 503/high-demand errors on fallback');
  }

  // 2. Fallback 503 exhaustion does NOT trigger a 15s lockout cooldown on subsequent requests
  {
    let fallbackCalls = 0;
    let shouldFailFallback = true;

    const handlers = createStudyHandlers({
      getClient: () =>
        ({
          models: {
            generateContent: async (args: { model: string }) => {
              if (args.model === PRIMARY_MODEL) {
                throw new Error(
                  '{"error":{"code":429,"message":"Generate content requests per day limit exceeded on Free Tier.","status":"RESOURCE_EXHAUSTED"}}'
                );
              }
              fallbackCalls += 1;
              if (shouldFailFallback) {
                throw new Error(
                  '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
                );
              }
              return { text: explainSuccessPayload('Immediate Next-Request Recovery') };
            },
          },
        }) as unknown as GoogleGenAI,
    });

    await assert.rejects(() =>
      handlers.generateExplanation('Deadlocks', 'en', 'new', [], 'user-2')
    );
    const callsAfterFirstFailure = fallbackCalls;
    assert.equal(callsAfterFirstFailure, 4);

    // Subsequent call immediately hits fallback again instead of failing fast for 15s
    shouldFailFallback = false;
    const recovered = await handlers.generateExplanation('Deadlocks', 'en', 'new', [], 'user-2');
    assert.equal(recovered.title, 'Immediate Next-Request Recovery');
    assert.equal(fallbackCalls, callsAfterFirstFailure + 1);
    console.log('PASS: Fallback 503 exhaustion does not lock out subsequent user retries');
  }

  // 3. Both models in active 429 rate-limit cooldown fail fast cleanly with 429
  {
    let apiCalls = 0;
    const handlers = createStudyHandlers({
      getClient: () =>
        ({
          models: {
            generateContent: async () => {
              apiCalls += 1;
              throw new Error(
                '{"error":{"code":429,"message":"Requests per day limit exceeded.","status":"RESOURCE_EXHAUSTED"}}'
              );
            },
          },
        }) as unknown as GoogleGenAI,
    });

    await assert.rejects(() =>
      handlers.generateExplanation('Semaphores', 'en', 'new', [], 'user-3')
    );
    const firstBatchCalls = apiCalls;
    assert.equal(firstBatchCalls, 2);

    let caughtSecond: unknown;
    try {
      await handlers.generateExplanation('Semaphores', 'en', 'new', [], 'user-3');
      assert.fail('Expected fast-fail 429 error');
    } catch (err) {
      caughtSecond = err;
    }
    assert.equal(apiCalls, firstBatchCalls, 'Must fail fast without extra API calls when both models hit 429');
    const formatted = formatGeminiError(caughtSecond);
    assert.equal(formatted.status, 429);
    assert.ok(formatted.message.includes('daily request quota'));
    assert.equal(formatted.message.includes('requests per minute'), false);
    console.log('PASS: Both models hitting 429 daily quota fail fast cleanly with accurate daily-quota 429 message');
  }

  // 4. Streaming quiz generation retries transient 503 errors on fallback stream
  {
    let fallbackStreamAttempts = 0;
    const handlers = createStudyHandlers({
      getClient: () =>
        ({
          models: {
            generateContentStream: async (args: { model: string }) => {
              if (args.model === PRIMARY_MODEL) {
                throw new Error('{"error":{"code":429,"message":"Requests per day limit exceeded.","status":"RESOURCE_EXHAUSTED"}}');
              }
              fallbackStreamAttempts += 1;
              if (fallbackStreamAttempts <= 2) {
                throw new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}');
              }
              return (async function* () {
                yield { text: quizSuccessPayload('CPU Scheduling') };
              })();
            },
          },
        }) as unknown as GoogleGenAI,
    });

    const quiz = await handlers.generateQuiz('CPU Scheduling', 'en', 'new');
    assert.equal(quiz.questions.length, 5);
    assert.equal(fallbackStreamAttempts, 3);
    console.log('PASS: Streaming Quiz mode retries transient 503 errors on fallback and succeeds');
  }

  // 5. formatGeminiError maps 503 / high demand / status object safely
  {
    const origError = console.error;
    console.error = () => {};
    try {
      for (const err of [
        new Error('This model is currently experiencing high demand.'),
        Object.assign(new Error('Upstream busy'), { status: 503 }),
        new Error('503 UNAVAILABLE'),
      ]) {
        const formatted = formatGeminiError(err);
        assert.equal(formatted.status, 503);
        assert.equal(
          formatted.message,
          'The AI service is temporarily busy. Please try again in a few seconds.'
        );
      }
    } finally {
      console.error = origError;
    }
    console.log('PASS: formatGeminiError classifies all 503/high-demand shapes cleanly');
  }

  // 6. Stalled generateContent call is aborted via abortSignal at perAttemptTimeoutMs, retried, and succeeds within budget
  {
    let fallbackAttempts = 0;
    let observedAbortSignalFired = false;

    const handlers = createStudyHandlers({
      requestBudget: {
        perAttemptTimeoutMs: 1_000,
        totalBudgetMs: 12_000,
      },
      getClient: () =>
        ({
          models: {
            generateContent: async (args: {
              model: string;
              config?: { abortSignal?: AbortSignal };
            }) => {
              if (args.model === PRIMARY_MODEL) {
                throw new Error(
                  '{"error":{"code":429,"message":"Requests per day limit exceeded.","status":"RESOURCE_EXHAUSTED"}}'
                );
              }
              fallbackAttempts += 1;
              if (fallbackAttempts === 1) {
                return await new Promise((_resolve, reject) => {
                  const sig = args.config?.abortSignal;
                  if (sig) {
                    sig.addEventListener('abort', () => {
                      observedAbortSignalFired = true;
                      reject(new Error('Aborted stalled attempt'));
                    });
                  }
                });
              }
              return { text: explainSuccessPayload('Recovered After Upstream Hang') };
            },
          },
        }) as unknown as GoogleGenAI,
    });

    const res = await handlers.generateExplanation('Virtual Memory', 'en', 'new', [], 'user-timeout-recover');
    assert.equal(res.title, 'Recovered After Upstream Hang');
    assert.equal(observedAbortSignalFired, true, 'abortSignal must abort stalled SDK request');
    assert.equal(fallbackAttempts, 2);
    console.log('PASS: Stalled generateContent call aborts via abortSignal and retries to success');
  }

  // 7. Exhausted attempt timeouts stay bounded within budget and map to HTTP 504
  {
    let fallbackAttempts = 0;
    const handlers = createStudyHandlers({
      requestBudget: {
        perAttemptTimeoutMs: 1_000,
        totalBudgetMs: 2_500,
      },
      getClient: () =>
        ({
          models: {
            generateContent: async (args: {
              model: string;
              config?: { abortSignal?: AbortSignal };
            }) => {
              if (args.model === PRIMARY_MODEL) {
                throw new Error(
                  '{"error":{"code":429,"message":"Requests per day limit exceeded.","status":"RESOURCE_EXHAUSTED"}}'
                );
              }
              fallbackAttempts += 1;
              return await new Promise((_resolve, reject) => {
                args.config?.abortSignal?.addEventListener('abort', () => {
                  reject(new Error('Aborted stalled request'));
                });
              });
            },
          },
        }) as unknown as GoogleGenAI,
    });

    let caught: unknown;
    try {
      await handlers.generateExplanation('Paging', 'en', 'new', [], 'user-timeout-fail');
      assert.fail('Expected timeout error when all attempts hang');
    } catch (err) {
      caught = err;
    }

    assert.ok(fallbackAttempts >= 1);
    const origError = console.error;
    console.error = () => {};
    try {
      const formatted = formatGeminiError(caught);
      assert.equal(formatted.status, 504);
      assert.equal(formatted.message, 'The AI request took too long. Please try again.');
    } finally {
      console.error = origError;
    }
    console.log('PASS: Repeated upstream hangs stop within total budget and map to HTTP 504');
  }

  // 8. Stalled generateContentStream in Quiz mode aborts via abortSignal and retries cleanly
  {
    let fallbackStreamAttempts = 0;
    let streamAbortObserved = false;

    const handlers = createStudyHandlers({
      requestBudget: {
        quizAttemptTimeoutMs: 1_000,
        quizStreamTimeoutMs: 12_000,
      },
      getClient: () =>
        ({
          models: {
            generateContentStream: async (args: {
              model: string;
              config?: { abortSignal?: AbortSignal };
            }) => {
              if (args.model === PRIMARY_MODEL) {
                throw new Error(
                  '{"error":{"code":429,"message":"Requests per day limit exceeded.","status":"RESOURCE_EXHAUSTED"}}'
                );
              }
              fallbackStreamAttempts += 1;
              if (fallbackStreamAttempts === 1) {
                return await new Promise((_resolve, reject) => {
                  args.config?.abortSignal?.addEventListener('abort', () => {
                    streamAbortObserved = true;
                    reject(new Error('Stream aborted after timeout'));
                  });
                });
              }
              return (async function* () {
                yield { text: quizSuccessPayload('Probability') };
              })();
            },
          },
        }) as unknown as GoogleGenAI,
    });

    const quiz = await handlers.generateQuiz('Probability', 'en', 'new');
    assert.equal(quiz.questions.length, 5);
    assert.equal(streamAbortObserved, true, 'abortSignal must abort stalled quiz stream');
    assert.equal(fallbackStreamAttempts, 2);
    console.log('PASS: Stalled quiz stream aborts via abortSignal and retries to success');
  }

  // 9. External client abort immediately cancels in-flight Gemini request and stops retries
  {
    let calls = 0;
    let sdkAbortObserved = false;
    const externalController = new AbortController();

    const handlers = createStudyHandlers({
      getClient: () =>
        ({
          models: {
            generateContent: async (args: { config?: { abortSignal?: AbortSignal } }) => {
              calls += 1;
              return await new Promise((_resolve, reject) => {
                args.config?.abortSignal?.addEventListener('abort', () => {
                  sdkAbortObserved = true;
                  reject(new Error('SDK request aborted'));
                });
              });
            },
          },
        }) as unknown as GoogleGenAI,
    });

    const pending = handlers.generateExplanation(
      'Threads',
      'en',
      'new',
      [],
      'abort-user-1',
      { abortSignal: externalController.signal }
    );
    setTimeout(() => externalController.abort(), 30);

    let caught: unknown;
    try {
      await pending;
      assert.fail('Expected ClientRequestAbortedError');
    } catch (err) {
      caught = err;
    }
    assert.equal(isClientRequestAbortedError(caught), true);
    assert.equal(sdkAbortObserved, true);
    assert.equal(calls, 1, 'Aborted call must not fail over or retry fallback model');
    assert.equal(formatGeminiError(caught).status, 499);
    assert.equal(handlers.getInFlightCount(), 0);
    console.log('PASS: External abort signal stops retries and cancels upstream Gemini request immediately');
  }

  // 10. Waiter-ref-counted in-flight deduplication across Quiz and Chat keeps twin alive if 1 caller cancels
  {
    let chatCalls = 0;
    let releaseChat!: () => void;
    const chatEntered = new Promise<void>((r) => {
      const check = setInterval(() => {
        if (chatCalls > 0) {
          clearInterval(check);
          r();
        }
      }, 5);
    });
    const chatGate = new Promise<void>((r) => {
      releaseChat = r;
    });

    let quizCalls = 0;
    let releaseQuiz!: () => void;
    const quizGate = new Promise<void>((r) => {
      releaseQuiz = r;
    });

    const handlers = createStudyHandlers({
      getClient: () =>
        ({
          models: {
            generateContent: async () => {
              chatCalls += 1;
              await chatGate;
              return { text: 'Coalesced chat reply' };
            },
            generateContentStream: async () => {
              quizCalls += 1;
              await quizGate;
              return (async function* () {
                yield { text: quizSuccessPayload('Databases') };
              })();
            },
          },
        }) as unknown as GoogleGenAI,
    });

    const abortCallerA = new AbortController();
    const abortCallerB = new AbortController();

    const pChatA = handlers.generateChatReply(
      [{ role: 'user', text: 'What is indexing?' }],
      'en',
      'new',
      { abortSignal: abortCallerA.signal },
      'uid-coalesce-1'
    );
    await chatEntered;
    const pChatB = handlers.generateChatReply(
      [{ role: 'user', text: 'What is indexing?' }],
      'en',
      'new',
      { abortSignal: abortCallerB.signal },
      'uid-coalesce-1'
    );

    // Caller A cancels, Caller B stays connected -> upstream must NOT abort and Caller B gets reply
    abortCallerA.abort();
    await assert.rejects(() => pChatA, (err) => err instanceof ClientRequestAbortedError);
    releaseChat();
    const replyB = await pChatB;
    assert.equal(replyB, 'Coalesced chat reply');
    assert.equal(chatCalls, 1);

    // Quiz coalescing for same UID
    const [q1, q2] = await Promise.all([
      handlers.generateQuiz('Databases', 'en', 'new', [], undefined, 'uid-coalesce-1'),
      (() => {
        setTimeout(releaseQuiz, 15);
        return handlers.generateQuiz('Databases', 'en', 'new', [], undefined, 'uid-coalesce-1');
      })(),
    ]);
    assert.equal(q1.questions.length, 5);
    assert.equal(q2.questions.length, 5);
    assert.equal(quizCalls, 1);
    assert.equal(handlers.getInFlightCount(), 0);
    console.log('PASS: Quiz and Chat coalesce same-UID requests with waiter-ref-counted abort safety');
  }

  // 11. HTTP 403 detection does not misclassify unrelated text containing "403"
  {
    const origError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(JSON.stringify(args));
    };
    try {
      const unrelated = formatGeminiError(
        new Error('Unexpected upstream parser error near token 40312 on problem 403')
      );
      assert.equal(unrelated.status, 500);
      assert.equal(
        unrelated.message,
        'Unable to generate study content right now. Please try again.'
      );
      assert.equal(logged.some((entry) => entry.includes('provider_auth')), false);

      logged.length = 0;
      const explicit403 = formatGeminiError(
        Object.assign(new Error('Forbidden'), { status: 403 })
      );
      assert.equal(explicit403.status, 503);
      assert.equal(
        explicit403.message,
        'The AI service is temporarily unavailable. Please try again later.'
      );
      assert.equal(logged.some((entry) => entry.includes('provider_auth')), true);

      logged.length = 0;
      const json403 = formatGeminiError(
        new Error('{"error":{"code":403,"message":"Access denied","status":"PERMISSION_DENIED"}}')
      );
      assert.equal(json403.status, 503);
      assert.equal(logged.some((entry) => entry.includes('provider_auth')), true);
    } finally {
      console.error = origError;
    }
    console.log('PASS: HTTP 403 detection ignores unrelated "403" substrings and catches genuine 403/auth errors');
  }
}

runTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
