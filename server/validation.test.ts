import assert from 'node:assert/strict';
import { SUPPORTED_LANGUAGES, type ComposerMode, type LearningModeId } from '../src/types/study.ts';
import { detectStudyIntent, extractCleanTopic } from '../src/utils/intentRouter.ts';
import {
  EXPLAIN_QUIZ_VALIDATION_ERROR,
  normalizeTopicInput,
  parseLanguageParam,
  parseLearningModeParam,
  parseStudyRequestBody,
  PRACTICE_VALIDATION_ERROR,
  SOLVE_LENGTH_ERROR,
  toShortStudyTopic,
  validateClientStudySubmission,
} from './validation.ts';
import {
  validateClientStudySubmission as clientValidate,
  toShortStudyTopic as clientShortTopic,
} from '../src/utils/studyValidation.ts';

interface TestCase {
  name: string;
  run: () => void;
}

const tests: TestCase[] = [
  {
    name: 'Valid inputs across all supported languages and learning modes pass both client and server validation',
    run: () => {
      const modes: LearningModeId[] = ['new', 'revision', 'step-by-step', 'adaptive'];
      for (const lang of SUPPORTED_LANGUAGES) {
        for (const mode of modes) {
          const serverParsed = parseStudyRequestBody({
            topic: 'Binary Search Trees',
            language: lang.code,
            learningMode: mode,
          });
          assert.ok(serverParsed, `Server rejected valid (${lang.code}, ${mode})`);
          assert.equal(serverParsed.topic, 'Binary Search Trees');
          assert.equal(serverParsed.language, lang.code);
          assert.equal(serverParsed.learningMode, mode);

          const clientExplain = clientValidate({
            feature: 'explain',
            rawText: '  Binary Search Trees  ',
            hasImage: false,
            language: lang.code,
            learningMode: mode,
            modeOverride: 'explain',
          });
          assert.equal(clientExplain.ok, true, `Client Explain rejected (${lang.code}, ${mode})`);

          const clientQuiz = clientValidate({
            feature: 'quiz',
            rawText: 'Quiz me on Binary Search Trees',
            hasImage: false,
            language: lang.code,
            learningMode: mode,
            modeOverride: 'quiz',
          });
          assert.equal(clientQuiz.ok, true, `Client Quiz rejected (${lang.code}, ${mode})`);
          if (clientQuiz.ok) {
            assert.equal(clientQuiz.topic, 'Binary Search Trees');
          }
        }
      }

      // Natural language names, native names, BCP-47 tags, and regional labels
      assert.equal(parseLanguageParam('English'), 'en');
      assert.equal(parseLanguageParam('हिन्दी'), 'hi');
      assert.equal(parseLanguageParam('German'), 'German');
      assert.equal(parseLanguageParam('en-US'), 'en-US');
      assert.equal(parseLanguageParam('Hinglish'), 'Hinglish');
      assert.equal(parseLanguageParam(''), 'auto');
      assert.equal(parseLanguageParam(undefined), 'auto');
      assert.equal(parseLearningModeParam(' Revision '), 'revision');
    },
  },
  {
    name: 'Empty and whitespace-only inputs are rejected consistently',
    run: () => {
      for (const empty of ['', '   ', '\n\t\r\n', '   \u00A0  ']) {
        // Note: regular ASCII whitespace trims to empty; check normalizeTopicInput
        if (empty.trim() === '') {
          assert.equal(
            parseStudyRequestBody({ topic: empty, language: 'en', learningMode: 'new' }),
            null
          );
          const explainRes = clientValidate({
            feature: 'explain',
            rawText: empty,
            hasImage: false,
            language: 'en',
            learningMode: 'new',
          });
          assert.equal(explainRes.ok, false);
          if (!explainRes.ok) {
            assert.equal(explainRes.error, EXPLAIN_QUIZ_VALIDATION_ERROR);
          }

          const quizRes = clientValidate({
            feature: 'quiz',
            rawText: empty,
            hasImage: false,
            language: 'en',
            learningMode: 'new',
          });
          assert.equal(quizRes.ok, false);
        }
      }

      assert.equal(
        parseStudyRequestBody({ topic: null, language: 'en', learningMode: 'new' }),
        null
      );
      assert.equal(
        parseStudyRequestBody({ topic: 42, language: 'en', learningMode: 'new' }),
        null
      );
    },
  },
  {
    name: 'Exact 1-char and 1000-char inputs (including CRLF and prefixed quiz prompts) pass; 1001-char Explain/Quiz fail cleanly',
    run: () => {
      // 1-char minimum boundary
      const oneChar = parseStudyRequestBody({
        topic: 'x',
        language: 'auto',
        learningMode: 'new',
      });
      assert.ok(oneChar);
      assert.equal(oneChar.topic, 'x');

      // Exact 1000-char limit
      const exact1000 = 'a'.repeat(1000);
      const server1000 = parseStudyRequestBody({
        topic: exact1000,
        language: 'en',
        learningMode: 'step-by-step',
      });
      assert.ok(server1000, 'Exact 1000-char prompt must be accepted');
      assert.equal(server1000.topic.length, 1000);

      const client1000Explain = clientValidate({
        feature: 'explain',
        rawText: `   ${exact1000}   `,
        hasImage: false,
        language: 'en',
        learningMode: 'new',
        modeOverride: 'explain',
      });
      assert.equal(client1000Explain.ok, true);

      // CRLF multiline text whose LF-normalized length is exactly 1000 chars
      const crlf1000 = `${'b'.repeat(499)}\r\n${'c'.repeat(500)}`;
      assert.equal(normalizeTopicInput(crlf1000).length, 1000);
      const serverCrlf = parseStudyRequestBody({
        topic: crlf1000,
        language: 'en',
        learningMode: 'new',
      });
      assert.ok(serverCrlf, '1000-char CRLF input must match textarea LF length');

      // Quiz prompt with prefix + exact 1000-char topic
      const prefixedQuiz = `Quiz me on ${exact1000}`;
      const detected = detectStudyIntent({
        text: prefixedQuiz,
        hasImage: false,
        learningMode: 'new',
        hasConversationHistory: false,
        modeOverride: 'auto',
      });
      assert.equal(detected, 'quiz');
      assert.equal(extractCleanTopic(prefixedQuiz, 'quiz').length, 1000);
      const clientQuiz1000 = clientValidate({
        feature: 'quiz',
        rawText: prefixedQuiz,
        hasImage: false,
        language: 'en',
        learningMode: 'new',
        modeOverride: 'auto',
      });
      assert.equal(clientQuiz1000.ok, true);

      // 1001 chars must be rejected by Explain/Quiz/Practice, accepted by Notes and Solve (<=2000)
      const over1000 = 'z'.repeat(1001);
      assert.equal(
        parseStudyRequestBody({ topic: over1000, language: 'en', learningMode: 'new' }),
        null
      );

      const explainOver = clientValidate({
        feature: 'explain',
        rawText: over1000,
        hasImage: false,
        language: 'en',
        learningMode: 'new',
        modeOverride: 'explain',
      });
      assert.equal(explainOver.ok, false);
      if (!explainOver.ok) {
        assert.equal(explainOver.error, EXPLAIN_QUIZ_VALIDATION_ERROR);
      }

      const practiceOver = clientValidate({
        feature: 'practice',
        rawText: over1000,
        hasImage: false,
        language: 'en',
        learningMode: 'new',
        modeOverride: 'practice',
      });
      assert.equal(practiceOver.ok, false);
      if (!practiceOver.ok) {
        assert.equal(practiceOver.error, PRACTICE_VALIDATION_ERROR);
      }

      const notesOver = clientValidate({
        feature: 'notes',
        rawText: over1000,
        hasImage: false,
        language: 'en',
        learningMode: 'new',
        modeOverride: 'notes',
      });
      assert.equal(notesOver.ok, true);

      const solveOver2000 = clientValidate({
        feature: 'solve',
        rawText: 's'.repeat(2001),
        hasImage: false,
        language: 'en',
        learningMode: 'new',
        modeOverride: 'solve',
      });
      assert.equal(solveOver2000.ok, false);
      if (!solveOver2000.ok) {
        assert.equal(solveOver2000.error, SOLVE_LENGTH_ERROR);
      }
    },
  },
  {
    name: 'Invalid language and mode selections are rejected cleanly on server and client',
    run: () => {
      const invalidModes: unknown[] = ['', '   ', 'invalid-mode', 'expert', null, 123, {}];
      for (const badMode of invalidModes) {
        assert.equal(
          parseStudyRequestBody({
            topic: 'Photosynthesis',
            language: 'en',
            learningMode: badMode,
          }),
          null,
          `Server accepted invalid learningMode: ${String(badMode)}`
        );
      }

      const invalidLanguages: unknown[] = [
        '   ',
        'invalid-lang',
        'xx',
        'foo-bar',
        '12345',
        '<script>',
        'a'.repeat(65),
        null,
        123,
        {},
      ];
      for (const badLang of invalidLanguages) {
        assert.equal(
          parseLanguageParam(badLang),
          null,
          `parseLanguageParam accepted invalid value: ${String(badLang)}`
        );
        assert.equal(
          parseStudyRequestBody({
            topic: 'Photosynthesis',
            language: badLang,
            learningMode: 'new',
          }),
          null,
          `Server accepted invalid language: ${String(badLang)}`
        );
        const clientRes = clientValidate({
          feature: 'explain',
          rawText: 'Photosynthesis',
          hasImage: false,
          language: badLang as string,
          learningMode: 'new',
        });
        assert.equal(clientRes.ok, false);
      }

      const badComposerMode = clientValidate({
        feature: 'explain',
        rawText: 'Photosynthesis',
        hasImage: false,
        language: 'en',
        learningMode: 'new',
        modeOverride: 'invalid-composer-mode' as ComposerMode,
      });
      assert.equal(badComposerMode.ok, false);
    },
  },
  {
    name: 'Long Smart Notes follow-up topic is cleanly bounded for Quiz and Adaptive Practice transitions',
    run: () => {
      const longNotesPrompt = `${'Operating Systems Process Scheduling and Memory Management '.repeat(30)}`;
      assert.ok(longNotesPrompt.length > 1500);

      const shortTopic = clientShortTopic(longNotesPrompt, 900);
      assert.ok(shortTopic.length > 0 && shortTopic.length <= 900);
      assert.equal(shortTopic, toShortStudyTopic(longNotesPrompt, 900));

      const quizFollowUp = clientValidate({
        feature: 'quiz',
        rawText: `Quiz me on ${shortTopic}`,
        hasImage: false,
        language: 'en',
        learningMode: 'revision',
      });
      assert.equal(quizFollowUp.ok, true);

      const serverCheck = validateClientStudySubmission({
        feature: 'quiz',
        rawText: `Quiz me on ${shortTopic}`,
        hasImage: false,
        language: 'en',
        learningMode: 'revision',
      });
      assert.equal(serverCheck.ok, true);
    },
  },
];

let failed = 0;
for (const t of tests) {
  try {
    t.run();
    console.log(`PASS: ${t.name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${t.name}`);
    console.error(err);
  }
}

console.log(`\nTotal: ${tests.length}, Passed: ${tests.length - failed}, Failed: ${failed}`);
if (failed > 0) {
  process.exit(1);
}
