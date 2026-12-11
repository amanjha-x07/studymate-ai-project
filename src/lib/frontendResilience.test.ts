import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clampDifficultyLevel,
  getDifficultyLabel,
  GUEST_MASTERY_STORAGE_KEY,
  loadGuestConceptMastery,
} from './adaptiveEngine.ts';
import { computeQuizScore } from './quizScoring.ts';
import type { QuizQuestion } from '../types/study.ts';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

function createMemorySessionStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const tests: TestCase[] = [
  {
    name: 'clampDifficultyLevel and getDifficultyLabel handle NaN, undefined, and out-of-range values safely',
    run: () => {
      assert.equal(clampDifficultyLevel(Number.NaN), 1);
      assert.equal(clampDifficultyLevel(Number.POSITIVE_INFINITY), 1);
      assert.equal(clampDifficultyLevel(0), 1);
      assert.equal(clampDifficultyLevel(-3), 1);
      assert.equal(clampDifficultyLevel(2.4), 2);
      assert.equal(clampDifficultyLevel(99), 4);

      assert.equal(getDifficultyLabel(Number.NaN), 'Foundational');
      assert.equal(getDifficultyLabel(0), 'Foundational');
      assert.equal(getDifficultyLabel(5), 'Mastery');
    },
  },
  {
    name: 'loadGuestConceptMastery sanitizes malformed sessionStorage payloads and drops invalid rows',
    run: () => {
      const storage = createMemorySessionStorage();
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = { sessionStorage: storage };

      try {
        storage.setItem(GUEST_MASTERY_STORAGE_KEY, '{corrupt-json');
        assert.deepEqual(loadGuestConceptMastery(), []);

        storage.setItem(GUEST_MASTERY_STORAGE_KEY, JSON.stringify({ notAnArray: true }));
        assert.deepEqual(loadGuestConceptMastery(), []);

        storage.setItem(
          GUEST_MASTERY_STORAGE_KEY,
          JSON.stringify([
            null,
            'bad-row',
            { conceptKey: 'missing-fields' },
            {
              conceptKey: 'cm_calc_chain',
              conceptName: 'Chain Rule',
              subjectTopic: 'Calculus',
              masteryScore: Number.NaN,
              difficultyLevel: 99,
              attempts: 3,
              correctCount: 99, // exceeds attempts, must clamp
              streak: -2,
              recentOutcomes: [true, 'corrupt', false, 1],
              lastAdjustment: 'invalid-direction',
              updatedAtMs: 'not-a-number',
            },
          ])
        );

        const loaded = loadGuestConceptMastery();
        assert.equal(loaded.length, 1);
        assert.equal(loaded[0].conceptKey, 'cm_calc_chain');
        assert.equal(loaded[0].masteryScore, 50);
        assert.equal(loaded[0].difficultyLevel, 4);
        assert.equal(loaded[0].attempts, 3);
        assert.equal(loaded[0].correctCount, 3);
        assert.equal(loaded[0].streak, 0);
        assert.deepEqual(loaded[0].recentOutcomes, [true, false]);
        assert.equal(loaded[0].lastAdjustment, 'steady');
        assert.equal(typeof loaded[0].updatedAtMs, 'number');
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          (globalThis as { window?: unknown }).window = prevWindow;
        }
      }
    },
  },
  {
    name: 'computeQuizScore handles non-array questions or malformed question options without throwing',
    run: () => {
      const malformedQuestions = [
        null,
        { id: 1, question: 'Q1', options: 'not-an-array', correctIndex: 0 },
        { id: 2, question: 'Q2', options: ['A', 'B'], correctIndex: 1 },
      ] as unknown as QuizQuestion[];

      const summary = computeQuizScore(malformedQuestions, { 0: 0, 1: 0, 2: 1 }, true);
      assert.equal(summary.totalQuestions, 3);
      assert.equal(summary.answeredCount, 1);
      assert.equal(summary.correctCount, 1);
      assert.equal(summary.percentage, 33);

      const nonArraySummary = computeQuizScore(
        null as unknown as QuizQuestion[],
        {},
        false
      );
      assert.equal(nonArraySummary.totalQuestions, 0);
      assert.equal(nonArraySummary.percentage, 0);
    },
  },
  {
    name: 'Guest Adaptive Practice prevents auth auto-retry loops and waits cleanly on authReady',
    run: () => {
      const practiceSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/AdaptivePracticeView.tsx'),
        'utf8'
      );
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

      // No auto-retry loop watching auth state after errors
      assert.doesNotMatch(practiceSrc, /wasAuthBlockedRef/);
      assert.match(practiceSrc, /pendingInitialFetchRef/);
      assert.match(practiceSrc, /initialBootstrapAttemptedRef/);
      assert.match(practiceSrc, /isAuthError/);

      // Guards DIFFICULTY_META & arrays safely and never falls back to blank null question state
      assert.match(
        practiceSrc,
        /clampDifficultyLevel\(record\.difficultyLevel\);\s*const diffMeta = DIFFICULTY_META\[safeDiff\]/
      );
      assert.match(practiceSrc, /Array\.isArray\(currentQuestion\.options\)/);
      assert.match(practiceSrc, /Array\.isArray\(record\.recentOutcomes\)/);
      assert.match(practiceSrc, /Start Practice/);

      // App eagerly ensures guest session when opening Adaptive Practice and gates canCallApi strictly
      assert.match(appSrc, /handleOpenPracticeFromNav[\s\S]*ensureGuestSession\(\)/);
      assert.match(
        appSrc,
        /canCallApi=\{Boolean\(authReady && user && \(isGuest \|\| isGoogleUser\) && !deletionBlocking\)\}/
      );
    },
  },
  {
    name: 'UI study components and serializers guard optional fields, Array.isArray, matchMedia, and scrollIntoView',
    run: () => {
      const files = [
        'src/components/MasteryRadarChart.tsx',
        'src/components/ExplainView.tsx',
        'src/components/SolveView.tsx',
        'src/components/QuizView.tsx',
        'src/components/SmartNotesView.tsx',
        'src/components/ConversationStream.tsx',
      ];
      for (const rel of files) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
        if (content.includes('matchMedia')) {
          assert.match(content, /typeof window\.matchMedia === 'function'/);
        }
        if (content.includes('scrollIntoView')) {
          assert.match(content, /try\s*\{[\s\S]*scrollIntoView[\s\S]*\}\s*catch/);
        }
      }

      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
      assert.match(appSrc, /Array\.isArray\(solved\.steps\)/);
      assert.match(appSrc, /Array\.isArray\(explained\.steps\)/);
      assert.match(appSrc, /Array\.isArray\(explained\.keyTakeaways\)/);
      assert.match(appSrc, /Array\.isArray\(notes\.sections\)/);
      assert.match(appSrc, /Array\.isArray\(quiz\.questions\)/);
    },
  },
  {
    name: 'StudyMate AI logo component and public favicon.svg are wired across app shell views',
    run: () => {
      const faviconSvg = fs.readFileSync(
        path.resolve(process.cwd(), 'public/favicon.svg'),
        'utf8'
      );
      const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
      const logoComponent = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/StudyMateLogo.tsx'),
        'utf8'
      );

      assert.match(faviconSvg, /<svg[^>]+viewBox="0 0 40 40"/);
      assert.match(indexHtml, /rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/);
      assert.match(logoComponent, /export const StudyMateLogo/);

      const shellConsumers = [
        'src/components/Header.tsx',
        'src/components/WelcomeView.tsx',
        'src/components/ChatSidebar.tsx',
        'src/components/AuthModal.tsx',
        'src/components/ConversationStream.tsx',
      ];
      for (const rel of shellConsumers) {
        const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
        assert.match(src, /StudyMateLogo/, `Expected ${rel} to render StudyMateLogo`);
      }
    },
  },
];

let failed = 0;
for (const testCase of tests) {
  try {
    await testCase.run();
    console.log(`PASS: ${testCase.name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${testCase.name}`);
    console.error(err);
  }
}

if (failed > 0) {
  console.error(`\n${failed} of ${tests.length} frontend resilience tests failed.`);
  process.exit(1);
}

console.log(`\nAll ${tests.length} frontend resilience tests passed.`);
