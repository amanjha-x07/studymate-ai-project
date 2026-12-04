import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { GoogleGenAI } from '@google/genai';
import { createApp } from '../server.ts';
import {
  buildStudyOperationKey,
  createStudyHandlers,
  formatGeminiError,
  normalizeCacheScopeUid,
  STUDY_RESPONSE_CACHE_ENABLED,
} from './gemini.ts';
import type { DailyQuotaStore } from './studyQuota.ts';
import { createStudyApiSecurityMiddleware } from './studySecurity.ts';

function makeDecodedToken(uid: string, isAnonymous = false): DecodedIdToken {
  return {
    aud: 'ultimate-reef-6g33w',
    auth_time: 1_700_000_000,
    exp: 1_900_000_000,
    firebase: {
      identities: isAnonymous ? {} : { 'google.com': [uid], email: [`${uid}@example.com`] },
      sign_in_provider: isAnonymous ? 'anonymous' : 'google.com',
    },
    iat: 1_700_000_000,
    iss: 'https://securetoken.google.com/ultimate-reef-6g33w',
    sub: uid,
    uid,
    email: isAnonymous ? undefined : `${uid}@example.com`,
    email_verified: !isAnonymous,
  } as DecodedIdToken;
}

function createInMemoryQuotaStore(): DailyQuotaStore {
  const storeMap = new Map<
    string,
    {
      counts: Record<'explain' | 'solve' | 'notes' | 'quiz' | 'practice' | 'chat', number>;
      updateTime: string;
      createdAtTimestamp: string;
    }
  >();
  let seq = 0;

  return {
    async getUsage(uid, dateKey) {
      const doc = storeMap.get(`${uid}_${dateKey}`);
      return doc ? { ...doc, counts: { ...doc.counts } } : null;
    },
    async createUsage(uid, dateKey, counts) {
      const key = `${uid}_${dateKey}`;
      if (storeMap.has(key)) return 'conflict';
      seq += 1;
      storeMap.set(key, {
        counts: { ...counts },
        updateTime: `ts-${seq}`,
        createdAtTimestamp: 'created-ts',
      });
      return 'ok';
    },
    async incrementUsage(uid, dateKey, existing, nextCounts) {
      const key = `${uid}_${dateKey}`;
      const cur = storeMap.get(key);
      if (!cur || cur.updateTime !== existing.updateTime) return 'conflict';
      seq += 1;
      storeMap.set(key, {
        counts: { ...nextCounts },
        updateTime: `ts-${seq}`,
        createdAtTimestamp: cur.createdAtTimestamp,
      });
      return 'ok';
    },
  };
}

function makePngBase64PairWithIdenticalEdges(): { imgA: string; imgB: string } {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const sharedPrefix = Buffer.alloc(36, 0x11);
  const sharedSuffix = Buffer.alloc(36, 0x22);
  const midA = Buffer.alloc(24, 0xaa);
  const midB = Buffer.alloc(24, 0xbb);

  const imgA = Buffer.concat([pngHeader, sharedPrefix, midA, sharedSuffix]).toString('base64');
  const imgB = Buffer.concat([pngHeader, sharedPrefix, midB, sharedSuffix]).toString('base64');

  assert.equal(imgA.length, imgB.length);
  assert.equal(imgA.slice(0, 32), imgB.slice(0, 32));
  assert.equal(imgA.slice(-32), imgB.slice(-32));
  assert.notEqual(imgA, imgB);

  return { imgA, imgB };
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface MockResponsesByFeature {
  explain: (seq: number) => string;
  solve: (seq: number) => string;
  notes: (seq: number) => string;
  adaptive: (seq: number) => string;
}

const defaultPayloads: MockResponsesByFeature = {
  explain: (seq) =>
    JSON.stringify({
      detectedLanguage: 'English',
      title: `Explain Title #${seq}`,
      summary: `Unique summary #${seq}`,
      coreExplanation: `Core explanation #${seq}`,
      realWorldExample: {
        title: `Example #${seq}`,
        scenario: 'Scenario',
        connection: 'Connection',
      },
      steps: [{ stepNumber: 1, heading: 'Step 1', detail: `Detail #${seq}` }],
      keyTakeaways: [`Takeaway #${seq}`],
      glossary: [{ term: 'Term', definition: 'Def', contextExample: 'Ex' }],
    }),
  solve: (seq) =>
    JSON.stringify({
      isReadable: true,
      isAmbiguous: false,
      detectedLanguage: 'English',
      detectedQuestion: `Question #${seq}`,
      givenInfo: 'Given values',
      subjectArea: 'Mathematics',
      methodSummary: `Method #${seq}`,
      steps: [{ stepNumber: 1, title: 'Step 1', work: '2+2=4', explanation: `Exp #${seq}` }],
      finalAnswer: `Answer #${seq}`,
      verificationTip: 'Check back',
      keyConceptLearned: 'Concept',
      verificationSpec: { problemType: 'general' },
    }),
  notes: (seq) =>
    JSON.stringify({
      detectedLanguage: 'English',
      topicTitle: `Notes #${seq}`,
      overview: `Overview #${seq}`,
      sections: [
        {
          heading: `Section #${seq}`,
          summary: 'Summary',
          bullets: [`Bullet #${seq}`],
          example: 'Example',
        },
      ],
      keyDefinitions: [{ term: 'Term', definition: 'Def' }],
      quickReviewChecklist: [`Check #${seq}`],
    }),
  adaptive: (seq) =>
    JSON.stringify({
      detectedLanguage: 'English',
      subjectTopic: 'Operating Systems',
      availableConcepts: [{ name: 'CPU Scheduling', description: 'Scheduling algorithms' }],
      question: {
        conceptName: 'CPU Scheduling',
        question: `Unique Adaptive Question #${seq}: what distinguishes turnaround time from waiting time in case ${seq}?`,
        options: [`Option A #${seq}`, `Option B #${seq}`, `Option C #${seq}`, `Option D #${seq}`],
        correctIndex: 0,
        hint: 'Think carefully about completion minus arrival.',
        explanation: `Option A is correct because TAT equals completion minus arrival (#${seq}).`,
        whyThisQuestion: 'Tests core metric definition.',
      },
    }),
};

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [
  {
    name: 'Cross-request response cache is completely disabled in server/gemini.ts',
    run: () => {
      assert.equal(STUDY_RESPONSE_CACHE_ENABLED, false);
      const geminiPath = path.resolve(import.meta.dirname, 'gemini.ts');
      const geminiSrc = fs.readFileSync(geminiPath, 'utf8');
      assert.ok(!geminiSrc.includes('studyResultCache'), 'studyResultCache must be removed');
      assert.ok(!geminiSrc.includes('STUDY_CACHE_TTL_MS'), 'STUDY_CACHE_TTL_MS must be removed');
      assert.ok(!geminiSrc.includes('runDeduplicated('), 'unscoped runDeduplicated must be removed');
    },
  },
  {
    name: 'Same-user sequential requests never reuse cached responses across explain, solve, notes, and adaptive',
    run: async () => {
      let callCount = 0;
      const { imgA } = makePngBase64PairWithIdenticalEdges();
      const handlers = createStudyHandlers({
        getClient: () =>
          ({
            models: {
              generateContent: async (args: { config?: { systemInstruction?: string } }) => {
                callCount += 1;
                const sys = args.config?.systemInstruction ?? '';
                if (sys.includes('Adaptive Practice Mode')) {
                  return { text: defaultPayloads.adaptive(callCount) };
                }
                if (sys.includes('SMART NOTES QUALITY')) {
                  return { text: defaultPayloads.notes(callCount) };
                }
                if (sys.includes('DETAILED TUTOR & ACCURACY RULES')) {
                  return { text: defaultPayloads.solve(callCount) };
                }
                return { text: defaultPayloads.explain(callCount) };
              },
            },
          }) as unknown as GoogleGenAI,
      });

      const uid = 'student-seq-1';
      const exp1 = await handlers.generateExplanation('Virtual Memory', 'en', 'new', [], uid);
      const exp2 = await handlers.generateExplanation('Virtual Memory', 'en', 'new', [], uid);
      assert.equal(exp1.title, 'Explain Title #1');
      assert.equal(exp2.title, 'Explain Title #2');
      assert.equal(callCount, 2);

      const solve1 = await handlers.solveQuestion(
        'Solve this',
        { mimeType: 'image/png', data: imgA },
        'en',
        'step-by-step',
        [],
        uid
      );
      const solve2 = await handlers.solveQuestion(
        'Solve this',
        { mimeType: 'image/png', data: imgA },
        'en',
        'step-by-step',
        [],
        uid
      );
      assert.equal(solve1.finalAnswer, 'Answer #3');
      assert.equal(solve2.finalAnswer, 'Answer #4');
      assert.equal(callCount, 4);

      const notes1 = await handlers.generateSmartNotes('CPU Scheduling', 'en', 'revision', [], uid);
      const notes2 = await handlers.generateSmartNotes('CPU Scheduling', 'en', 'revision', [], uid);
      assert.equal(notes1.topicTitle, 'Notes #5');
      assert.equal(notes2.topicTitle, 'Notes #6');
      assert.equal(callCount, 6);

      const adapt1 = await handlers.generateAdaptiveQuestion({
        topic: 'Operating Systems',
        language: 'en',
        targetDifficulty: 2,
        userId: uid,
      });
      const adapt2 = await handlers.generateAdaptiveQuestion({
        topic: 'Operating Systems',
        language: 'en',
        targetDifficulty: 2,
        userId: uid,
      });
      assert.ok(adapt1.question.question.includes('#7'));
      assert.ok(adapt2.question.question.includes('#8'));
      assert.equal(callCount, 8);
      assert.equal(handlers.getInFlightCount(), 0);
    },
  },
  {
    name: 'Concurrent identical requests from different users remain strictly isolated across all 4 cached-risk modes',
    run: async () => {
      let callCount = 0;
      const enteredFirst = createDeferred();
      const releaseFirst = createDeferred();
      const { imgA } = makePngBase64PairWithIdenticalEdges();

      const createIsolatedHandlerSet = () => {
        callCount = 0;
        return createStudyHandlers({
          getClient: () =>
            ({
              models: {
                generateContent: async (args: { config?: { systemInstruction?: string } }) => {
                  callCount += 1;
                  const mySeq = callCount;
                  if (mySeq === 1) {
                    enteredFirst.resolve();
                    await releaseFirst.promise;
                  }
                  const sys = args.config?.systemInstruction ?? '';
                  if (sys.includes('Adaptive Practice Mode')) {
                    return { text: defaultPayloads.adaptive(mySeq) };
                  }
                  if (sys.includes('SMART NOTES QUALITY')) {
                    return { text: defaultPayloads.notes(mySeq) };
                  }
                  if (sys.includes('DETAILED TUTOR & ACCURACY RULES')) {
                    return { text: defaultPayloads.solve(mySeq) };
                  }
                  return { text: defaultPayloads.explain(mySeq) };
                },
              },
            }) as unknown as GoogleGenAI,
        });
      };

      // 1. Explain concurrent cross-user isolation
      {
        const handlers = createIsolatedHandlerSet();
        const pUserA = handlers.generateExplanation('Paging', 'en', 'new', [], 'user-alpha');
        await enteredFirst.promise;
        assert.equal(handlers.getInFlightCount(), 1);
        const pUserB = handlers.generateExplanation('Paging', 'en', 'new', [], 'user-beta');
        const resB = await pUserB;
        assert.equal(resB.title, 'Explain Title #2');
        assert.equal(callCount, 2);
        releaseFirst.resolve();
        const resA = await pUserA;
        assert.equal(resA.title, 'Explain Title #1');
        assert.equal(handlers.getInFlightCount(), 0);
      }

      // 2. Solve with identical image concurrent cross-user isolation
      {
        let seq = 0;
        const firstIn = createDeferred();
        const release1 = createDeferred();
        const handlers = createStudyHandlers({
          getClient: () =>
            ({
              models: {
                generateContent: async () => {
                  seq += 1;
                  const id = seq;
                  if (id === 1) {
                    firstIn.resolve();
                    await release1.promise;
                  }
                  return { text: defaultPayloads.solve(id) };
                },
              },
            }) as unknown as GoogleGenAI,
        });

        const pA = handlers.solveQuestion(
          'Solve image',
          { mimeType: 'image/png', data: imgA },
          'en',
          'new',
          [],
          'user-alpha'
        );
        await firstIn.promise;
        const pB = handlers.solveQuestion(
          'Solve image',
          { mimeType: 'image/png', data: imgA },
          'en',
          'new',
          [],
          'user-beta'
        );
        const resB = await pB;
        assert.equal(resB.finalAnswer, 'Answer #2');
        release1.resolve();
        const resA = await pA;
        assert.equal(resA.finalAnswer, 'Answer #1');
        assert.equal(seq, 2);
        assert.equal(handlers.getInFlightCount(), 0);
      }

      // 3. Notes & Adaptive concurrent cross-user isolation
      {
        let seq = 0;
        const handlers = createStudyHandlers({
          getClient: () =>
            ({
              models: {
                generateContent: async (args: { config?: { systemInstruction?: string } }) => {
                  seq += 1;
                  const id = seq;
                  await new Promise((r) => setTimeout(r, 15));
                  const sys = args.config?.systemInstruction ?? '';
                  return {
                    text: sys.includes('Adaptive Practice Mode')
                      ? defaultPayloads.adaptive(id)
                      : defaultPayloads.notes(id),
                  };
                },
              },
            }) as unknown as GoogleGenAI,
        });

        const [nA, nB] = await Promise.all([
          handlers.generateSmartNotes('Deadlocks', 'en', 'revision', [], 'user-alpha'),
          handlers.generateSmartNotes('Deadlocks', 'en', 'revision', [], 'user-beta'),
        ]);
        assert.notEqual(nA.topicTitle, nB.topicTitle);

        const [aA, aB] = await Promise.all([
          handlers.generateAdaptiveQuestion({
            topic: 'Operating Systems',
            language: 'en',
            targetDifficulty: 2,
            userId: 'user-alpha',
          }),
          handlers.generateAdaptiveQuestion({
            topic: 'Operating Systems',
            language: 'en',
            targetDifficulty: 2,
            userId: 'user-beta',
          }),
        ]);
        assert.notEqual(aA.question.question, aB.question.question);
        assert.equal(seq, 4);
        assert.equal(handlers.getInFlightCount(), 0);
      }
    },
  },
  {
    name: 'Express createApp HTTP routes isolate user A and user B responses and quota accounting',
    run: async () => {
      let aiSeq = 0;
      const { imgA } = makePngBase64PairWithIdenticalEdges();
      const handlers = createStudyHandlers({
        getClient: () =>
          ({
            models: {
              generateContent: async (args: { config?: { systemInstruction?: string } }) => {
                aiSeq += 1;
                const id = aiSeq;
                await new Promise((r) => setTimeout(r, 15));
                const sys = args.config?.systemInstruction ?? '';
                if (sys.includes('Adaptive Practice Mode')) {
                  return { text: defaultPayloads.adaptive(id) };
                }
                if (sys.includes('SMART NOTES QUALITY')) {
                  return { text: defaultPayloads.notes(id) };
                }
                if (sys.includes('DETAILED TUTOR & ACCURACY RULES')) {
                  return { text: defaultPayloads.solve(id) };
                }
                return { text: defaultPayloads.explain(id) };
              },
            },
          }) as unknown as GoogleGenAI,
      });

      const app = await createApp({
        isProd: true,
        quotaStore: createInMemoryQuotaStore(),
        quotaNow: () => new Date('2026-12-01T12:00:00.000Z'),
        studySecurityMiddleware: createStudyApiSecurityMiddleware({
          guestIpMaxRequests: 200,
          guestUserMaxRequests: 200,
          userMaxRequests: 200,
          ipMaxRequests: 200,
          verifyIdToken: async (token) => {
            if (token === 'token-alpha') return makeDecodedToken('uid-alpha');
            if (token === 'token-beta') return makeDecodedToken('uid-beta');
            throw new Error('Unauthorized');
          },
        }),
        studyHandlers: handlers,
      });

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const post = (token: string, route: string, body: unknown) =>
        fetch(`${baseUrl}${route}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });

      try {
        // Concurrent identical requests through full Express middleware + route wiring
        const [expA, expB] = await Promise.all([
          post('token-alpha', '/api/study/explain', { topic: 'Cache Coherence', language: 'en', learningMode: 'new' }),
          post('token-beta', '/api/study/explain', { topic: 'Cache Coherence', language: 'en', learningMode: 'new' }),
        ]);
        assert.equal(expA.status, 200);
        assert.equal(expB.status, 200);
        const expAJson = (await expA.json()) as { title: string; quota: { totalUsed: number } };
        const expBJson = (await expB.json()) as { title: string; quota: { totalUsed: number } };
        assert.notEqual(expAJson.title, expBJson.title);
        assert.equal(expAJson.quota.totalUsed, 1);
        assert.equal(expBJson.quota.totalUsed, 1);

        // Sequential identical requests from User B after User A never hit cache
        const solveA = await post('token-alpha', '/api/study/solve', {
          topic: 'Solve photo',
          image: { mimeType: 'image/png', data: imgA },
          language: 'en',
          learningMode: 'step-by-step',
        });
        const solveB = await post('token-beta', '/api/study/solve', {
          topic: 'Solve photo',
          image: { mimeType: 'image/png', data: imgA },
          language: 'en',
          learningMode: 'step-by-step',
        });
        const solveAJson = (await solveA.json()) as { finalAnswer: string };
        const solveBJson = (await solveB.json()) as { finalAnswer: string };
        assert.notEqual(solveAJson.finalAnswer, solveBJson.finalAnswer);

        const [notesA, notesB] = await Promise.all([
          post('token-alpha', '/api/study/notes', { topic: 'Paging', language: 'en', learningMode: 'revision' }),
          post('token-beta', '/api/study/notes', { topic: 'Paging', language: 'en', learningMode: 'revision' }),
        ]);
        assert.notEqual(
          ((await notesA.json()) as { topicTitle: string }).topicTitle,
          ((await notesB.json()) as { topicTitle: string }).topicTitle
        );

        const [adA, adB] = await Promise.all([
          post('token-alpha', '/api/study/adaptive-next', { topic: 'Operating Systems', targetDifficulty: 2 }),
          post('token-beta', '/api/study/adaptive-next', { topic: 'Operating Systems', targetDifficulty: 2 }),
        ]);
        assert.notEqual(
          ((await adA.json()) as { question: { question: string } }).question.question,
          ((await adB.json()) as { question: { question: string } }).question.question
        );

        assert.equal(aiSeq, 8);
        assert.equal(handlers.getInFlightCount(), 0);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    },
  },
  {
    name: 'Untruncated SHA-256 keys prevent collisions across history, images, adaptive context, and casing',
    run: async () => {
      const { imgA, imgB } = makePngBase64PairWithIdenticalEdges();
      const longPrefix = 'A'.repeat(120);

      // 1. Conversation history differing only in earlier turn or after char 80 of last turn
      const kHist1 = buildStudyOperationKey('explain', 'u1', [
        'Follow up',
        'en',
        'new',
        [
          ['user', 'Earlier context ALPHA'],
          ['user', `${longPrefix} end-1`],
        ],
      ]);
      const kHist2 = buildStudyOperationKey('explain', 'u1', [
        'Follow up',
        'en',
        'new',
        [
          ['user', 'Earlier context BETA'],
          ['user', `${longPrefix} end-1`],
        ],
      ]);
      const kHist3 = buildStudyOperationKey('explain', 'u1', [
        'Follow up',
        'en',
        'new',
        [
          ['user', 'Earlier context ALPHA'],
          ['user', `${longPrefix} end-2`],
        ],
      ]);
      assert.ok(kHist1 && kHist2 && kHist3);
      assert.notEqual(kHist1, kHist2);
      assert.notEqual(kHist1, kHist3);

      // 2. Same-UID concurrent solve calls with identical prefix/suffix images must NOT collide
      let solveSeq = 0;
      const handlers = createStudyHandlers({
        getClient: () =>
          ({
            models: {
              generateContent: async (args: { config?: { systemInstruction?: string } }) => {
                solveSeq += 1;
                const id = solveSeq;
                await new Promise((r) => setTimeout(r, 15));
                const sys = args.config?.systemInstruction ?? '';
                if (sys.includes('Adaptive Practice Mode')) {
                  return { text: defaultPayloads.adaptive(id) };
                }
                if (sys.includes('DETAILED TUTOR & ACCURACY RULES')) {
                  return { text: defaultPayloads.solve(id) };
                }
                return { text: defaultPayloads.explain(id) };
              },
            },
          }) as unknown as GoogleGenAI,
      });

      const [imgResA, imgResB] = await Promise.all([
        handlers.solveQuestion(
          'Solve this image',
          { mimeType: 'image/png', data: imgA },
          'en',
          'new',
          [],
          'u1'
        ),
        handlers.solveQuestion(
          'Solve this image',
          { mimeType: 'image/png', data: imgB },
          'en',
          'new',
          [],
          'u1'
        ),
      ]);
      assert.notEqual(imgResA.finalAnswer, imgResB.finalAnswer);

      // 3. Same-UID concurrent explain calls differing only past char 80 of last history turn
      const [expLongA, expLongB] = await Promise.all([
        handlers.generateExplanation(
          'Compare',
          'en',
          'new',
          [{ role: 'user', text: `${longPrefix} secret A` }],
          'u1'
        ),
        handlers.generateExplanation(
          'Compare',
          'en',
          'new',
          [{ role: 'user', text: `${longPrefix} secret B` }],
          'u1'
        ),
      ]);
      assert.notEqual(expLongA.title, expLongB.title);

      // 4. Same-UID concurrent adaptive calls differing only in conceptStats / earlier recentQuestions / streak
      const [adStatA, adStatB] = await Promise.all([
        handlers.generateAdaptiveQuestion({
          topic: 'Operating Systems',
          language: 'en',
          targetDifficulty: 2,
          conceptStats: [
            { conceptName: 'CPU Scheduling', masteryScore: 20, difficultyLevel: 1, attempts: 2, correctCount: 0 },
          ],
          recentQuestions: ['Q1', 'Q2', 'Q3', 'Q4'],
          sessionStreak: 0,
          userId: 'u1',
        }),
        handlers.generateAdaptiveQuestion({
          topic: 'Operating Systems',
          language: 'en',
          targetDifficulty: 2,
          conceptStats: [
            { conceptName: 'CPU Scheduling', masteryScore: 95, difficultyLevel: 4, attempts: 5, correctCount: 5 },
          ],
          recentQuestions: ['Q0', 'Q2', 'Q3', 'Q4'],
          sessionStreak: 4,
          userId: 'u1',
        }),
      ]);
      assert.notEqual(adStatA.question.question, adStatB.question.question);

      // 5. Case sensitivity preserved
      const kUpper = buildStudyOperationKey('explain', 'u1', ['HTML', 'en', 'new', []]);
      const kLower = buildStudyOperationKey('explain', 'u1', ['html', 'en', 'new', []]);
      assert.notEqual(kUpper, kLower);
      assert.equal(handlers.getInFlightCount(), 0);
    },
  },
  {
    name: 'Concurrent identical requests by the same user coalesce in flight, clean up immediately, and recover on rejection',
    run: async () => {
      let seq = 0;
      let shouldFail = false;
      const inFlightEntered = createDeferred();
      const releaseInFlight = createDeferred();

      const handlers = createStudyHandlers({
        getClient: () =>
          ({
            models: {
              generateContent: async () => {
                seq += 1;
                const id = seq;
                if (id === 1) {
                  inFlightEntered.resolve();
                  await releaseInFlight.promise;
                }
                if (shouldFail) {
                  throw new Error('Upstream transient failure');
                }
                return { text: defaultPayloads.explain(id) };
              },
            },
          }) as unknown as GoogleGenAI,
      });

      const p1 = handlers.generateExplanation('Semaphore', 'en', 'new', [], 'same-user-1');
      await inFlightEntered.promise;
      assert.equal(handlers.getInFlightCount(), 1);
      const p2 = handlers.generateExplanation('Semaphore', 'en', 'new', [], 'same-user-1');
      assert.equal(handlers.getInFlightCount(), 1);

      releaseInFlight.resolve();
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(seq, 1, 'Expected concurrent same-user identical calls to share 1 AI call');
      assert.equal(r1.title, 'Explain Title #1');
      assert.equal(r2.title, 'Explain Title #1');
      assert.equal(handlers.getInFlightCount(), 0, 'In-flight entry must clear immediately after resolution');

      // Sequential call right after completion must execute fresh (no post-request retention)
      const r3 = await handlers.generateExplanation('Semaphore', 'en', 'new', [], 'same-user-1');
      assert.equal(seq, 2);
      assert.equal(r3.title, 'Explain Title #2');
      assert.equal(handlers.getInFlightCount(), 0);

      // Rejected in-flight request cleans up cleanly and subsequent retry succeeds
      shouldFail = true;
      await assert.rejects(() =>
        handlers.generateExplanation('Semaphore', 'en', 'new', [], 'same-user-1')
      );
      assert.equal(handlers.getInFlightCount(), 0);
      shouldFail = false;
      const r4 = await handlers.generateExplanation('Semaphore', 'en', 'new', [], 'same-user-1');
      assert.equal(r4.title, 'Explain Title #4');
    },
  },
  {
    name: 'Fail-closed unscoped UID handling rejects invalid UIDs and never coalesces when userId is missing',
    run: async () => {
      assert.equal(normalizeCacheScopeUid(undefined), null);
      assert.equal(normalizeCacheScopeUid(''), null);
      assert.equal(normalizeCacheScopeUid('   '), null);
      assert.equal(normalizeCacheScopeUid('bad/uid'), null);
      assert.equal(normalizeCacheScopeUid('bad:uid'), null);
      assert.equal(normalizeCacheScopeUid('a'.repeat(129)), null);
      assert.equal(normalizeCacheScopeUid('  valid_UID-123  '), 'valid_UID-123');

      assert.equal(buildStudyOperationKey('explain', undefined, ['topic']), null);
      assert.equal(buildStudyOperationKey('explain', 'bad/uid', ['topic']), null);

      let seq = 0;
      const entered1 = createDeferred();
      const release1 = createDeferred();
      const handlers = createStudyHandlers({
        getClient: () =>
          ({
            models: {
              generateContent: async () => {
                seq += 1;
                const id = seq;
                if (id === 1) {
                  entered1.resolve();
                  await release1.promise;
                }
                return { text: defaultPayloads.explain(id) };
              },
            },
          }) as unknown as GoogleGenAI,
      });

      const p1 = handlers.generateExplanation('Hashing', 'en', 'new', []);
      await entered1.promise;
      assert.equal(handlers.getInFlightCount(), 0, 'Unscoped calls must never populate in-flight map');
      const p2 = handlers.generateExplanation('Hashing', 'en', 'new', []);
      const r2 = await p2;
      release1.resolve();
      const r1 = await p1;

      assert.equal(seq, 2);
      assert.equal(r1.title, 'Explain Title #1');
      assert.equal(r2.title, 'Explain Title #2');
      assert.equal(handlers.getInFlightCount(), 0);
    },
  },
  {
    name: 'Operation keys use hashed digests and server logs never leak user prompts, images, UIDs, or secrets',
    run: async () => {
      const sensitiveTopic = 'PRIVATE_STUDENT_PROMPT_XYZ_998877';
      const sensitiveHistory = 'SECRET_CONVERSATION_DETAIL_554433';
      const sensitiveUid = 'uid-privacy-check-77';
      const { imgA } = makePngBase64PairWithIdenticalEdges();

      const key = buildStudyOperationKey('solve', sensitiveUid, [
        sensitiveTopic,
        ['image/png', imgA],
        'en',
        'new',
        [['user', sensitiveHistory]],
      ]);
      assert.ok(key);
      assert.match(key, /^solve:uid-privacy-check-77:[a-f0-9]{64}$/);
      assert.ok(!key.includes(sensitiveTopic));
      assert.ok(!key.includes(sensitiveHistory));
      assert.ok(!key.includes(imgA.slice(0, 16)));

      const capturedLogs: string[] = [];
      const origLog = console.log;
      const origWarn = console.warn;
      const origError = console.error;
      const capture = (...args: unknown[]) => {
        capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      };
      console.log = capture;
      console.warn = capture;
      console.error = capture;

      try {
        const handlers = createStudyHandlers({
          getClient: () =>
            ({
              models: {
                generateContent: async () => {
                  throw new Error(`Boom API_KEY_INVALID for ${sensitiveTopic} ${sensitiveUid}`);
                },
              },
            }) as unknown as GoogleGenAI,
        });

        try {
          await handlers.solveQuestion(
            sensitiveTopic,
            { mimeType: 'image/png', data: imgA },
            'en',
            'new',
            [{ role: 'user', text: sensitiveHistory }],
            sensitiveUid
          );
          assert.fail('Expected error to be thrown');
        } catch (err) {
          const formatted = formatGeminiError(err);
          assert.equal(formatted.status, 503);
          assert.ok(!formatted.message.includes(sensitiveTopic));
        }
      } finally {
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
      }

      const joinedLogs = capturedLogs.join('\n');
      assert.ok(!joinedLogs.includes(sensitiveTopic), 'Logs must never expose prompt content');
      assert.ok(!joinedLogs.includes(sensitiveHistory), 'Logs must never expose conversation history');
      assert.ok(!joinedLogs.includes(sensitiveUid), 'Logs must never expose user UID');
      assert.ok(!joinedLogs.includes(imgA.slice(0, 20)), 'Logs must never expose image payload');
    },
  },
];

let failed = 0;
for (const t of tests) {
  try {
    await t.run();
    console.log(`PASS: ${t.name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${t.name}`);
    console.error(err);
  }
}

console.log(`\nTotal: ${tests.length}, Passed: ${tests.length - failed}, Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
