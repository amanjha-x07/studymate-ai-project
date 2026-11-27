import assert from 'node:assert/strict';
import {
  hasRunawayJsonString,
  parseQuizPayloadSafely,
  stripJsonMarkdownFences,
} from './quizParser.ts';
import {
  repairNumericalQuizQuestion,
  validateQuizQuestion,
} from './quizValidator.ts';

interface TestCase {
  name: string;
  run: () => void;
}

const completeQ1 = {
  id: 1,
  question: 'P1 (BT=8), P2 (BT=4), P3 (BT=2), all AT=0 under non-preemptive SJF. What is the average waiting time?',
  options: ['2.67 ms', '4.00 ms', '5.33 ms', '6.00 ms'],
  correctIndex: 0,
  explanation: 'Order is P3(0-2), P2(2-6), P1(6-14). Waiting times: P3=0, P2=2, P1=6. Avg = 8/3 = 2.67 ms.',
  schedulingSpec: {
    algorithm: 'SJF',
    processes: [
      { pid: 'P1', arrivalTime: 0, burstTime: 8 },
      { pid: 'P2', arrivalTime: 0, burstTime: 4 },
      { pid: 'P3', arrivalTime: 0, burstTime: 2 },
    ],
    askedMetric: 'awt' as const,
  },
};

const completeQ2 = {
  id: 2,
  question: 'Which scheduling algorithm can suffer from indefinite blocking (starvation) for long processes?',
  options: ['SJF', 'FCFS', 'Round Robin', 'FIFO'],
  correctIndex: 0,
  explanation: 'SJF continuously prioritizes shorter incoming jobs, which can starve long burst processes.',
};

const completeQ3 = {
  id: 3,
  question: 'What is 15 * 4 + 12 / 3?',
  options: ['64', '58', '72', '48'],
  correctIndex: 0,
  explanation: '15 * 4 = 60 and 12 / 3 = 4, so 60 + 4 = 64.',
  verificationSpec: {
    problemType: 'arithmetic' as const,
    expressionToEvaluate: '15 * 4 + 12 / 3',
    expectedNumericOrMatrixResult: '64',
  },
};

const tests: TestCase[] = [
  {
    name: 'hasRunawayJsonString detects runaway single-string loops while allowing normal quiz payloads',
    run: () => {
      const normalJson = JSON.stringify({
        topicTitle: 'CPU Scheduling',
        detectedLanguage: 'English',
        questions: [completeQ1, completeQ2, completeQ3],
      });
      assert.equal(hasRunawayJsonString(normalJson, 6_000), false);

      const runawayString = `${'{"topicTitle":"CPU Scheduling","questions":[{"explanation":"'}${'repeat '.repeat(1200)}`;
      assert.equal(hasRunawayJsonString(runawayString, 6_000), true);
    },
  },
  {
    name: 'parseQuizPayloadSafely handles complete clean and markdown-fenced payloads',
    run: () => {
      const cleanJson = JSON.stringify({
        topicTitle: 'CPU Scheduling',
        detectedLanguage: 'English',
        questions: [completeQ1, completeQ2],
      });
      const res1 = parseQuizPayloadSafely(cleanJson);
      assert.equal(res1.ok, true);
      assert.equal(res1.wasTruncatedOrMalformed, false);
      assert.equal(res1.discardedIncompleteCount, 0);
      assert.equal(res1.questions.length, 2);
      assert.equal(res1.topicTitle, 'CPU Scheduling');

      const fenced = `Here is the quiz:\n\`\`\`json\n${cleanJson}\n\`\`\``;
      const stripped = stripJsonMarkdownFences(fenced);
      assert.equal(stripped.startsWith('{'), true);
      const res2 = parseQuizPayloadSafely(fenced);
      assert.equal(res2.ok, true);
      assert.equal(res2.questions.length, 2);
    },
  },
  {
    name: 'BUG 2: Unterminated runaway JSON string after complete Q1-Q3 recovers verified Q1-Q3 and discards incomplete Q4',
    run: () => {
      const prefix = JSON.stringify({
        topicTitle: 'CPU Scheduling',
        detectedLanguage: 'English',
        questions: [completeQ1, completeQ2, completeQ3],
      });
      // Replace closing `]}` with an incomplete 4th question whose explanation runs away (150KB style unterminated string)
      const runawayLoop = ' and then P1 waits '.repeat(8000);
      const truncatedPayload =
        prefix.slice(0, -2) +
        `,{"id":4,"question":"Calculate avg TAT","options":["5","6","7","8"],"correctIndex":0,"explanation":"${runawayLoop}`;

      const parsed = parseQuizPayloadSafely(truncatedPayload, { isTruncated: true });
      assert.equal(parsed.ok, true);
      assert.equal(parsed.wasTruncatedOrMalformed, true);
      assert.equal(parsed.discardedIncompleteCount >= 1, true);
      assert.equal(parsed.questions.length, 3);
      assert.equal(parsed.topicTitle, 'CPU Scheduling');
      assert.equal(parsed.detectedLanguage, 'English');

      for (const q of parsed.questions) {
        const check = validateQuizQuestion(q);
        assert.equal(check.valid, true, `Recovered question ${q.id} must pass validateQuizQuestion: ${check.errors.join('; ')}`);
      }
    },
  },
  {
    name: 'BUG 2: Unterminated string inside the very first question returns ok=false without crashing or emitting partial MCQ',
    run: () => {
      const brokenFirstQuestion =
        '{"topicTitle":"Graphs","detectedLanguage":"English","questions":[{"id":1,"question":"What is Prim","options":["A","B","C","D"],"correctIndex":0,"explanation":"unterminated ' +
        'loop '.repeat(500);

      const parsed = parseQuizPayloadSafely(brokenFirstQuestion, { isTruncated: true });
      assert.equal(parsed.ok, false);
      assert.equal(parsed.questions.length, 0);
      assert.equal(parsed.wasTruncatedOrMalformed, true);
      assert.equal(parsed.discardedIncompleteCount >= 1, true);
    },
  },
  {
    name: 'BUG 2: Truncation flag on structurally closed JSON rejects incomplete tail item with fewer than 4 options',
    run: () => {
      const payloadWithPartialTail = JSON.stringify({
        topicTitle: 'Math & OS',
        detectedLanguage: 'English',
        questions: [
          completeQ1,
          {
            id: 2,
            question: 'Incomplete tail',
            options: ['1', '2'],
            correctIndex: 0,
            explanation: '',
          },
        ],
      });

      const parsed = parseQuizPayloadSafely(payloadWithPartialTail, { isTruncated: true });
      assert.equal(parsed.ok, true);
      assert.equal(parsed.wasTruncatedOrMalformed, true);
      assert.equal(parsed.discardedIncompleteCount, 1);
      assert.equal(parsed.questions.length, 1);
      assert.equal(parsed.questions[0].id, 1);
    },
  },
  {
    name: 'BUG 2: Benign unescaped newlines inside string literals and trailing commas are parsed safely without weakening validation',
    run: () => {
      const rawWithGlitches = `{
  "topicTitle": "Scheduling",
  "detectedLanguage": "English",
  "questions": [
    {
      "id": 1,
      "question": "P1 (BT=8), P2 (BT=4), P3 (BT=2), all AT=0 under non-preemptive SJF. What is the average waiting time?",
      "options": ["4.00 ms", "5.00 ms", "6.00 ms", "7.00 ms"],
      "correctIndex": 0,
      "explanation": "Line 1
Line 2 wrong calculation 4.00 ms",
      "schedulingSpec": {
        "algorithm": "SJF",
        "processes": [
          {"pid": "P1", "arrivalTime": 0, "burstTime": 8},
          {"pid": "P2", "arrivalTime": 0, "burstTime": 4},
          {"pid": "P3", "arrivalTime": 0, "burstTime": 2},
        ],
        "askedMetric": "awt",
      },
    },
  ],
}`;

      const parsed = parseQuizPayloadSafely(rawWithGlitches);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.questions.length, 1);

      // Even after parsing cleanly, wrong mathematical option must still fail validateQuizQuestion and get repaired deterministically
      const initialCheck = validateQuizQuestion(parsed.questions[0]);
      assert.equal(initialCheck.valid, false);

      const repaired = repairNumericalQuizQuestion(parsed.questions[0]);
      assert.notEqual(repaired, null);
      assert.equal(validateQuizQuestion(repaired!).valid, true);
      assert.equal(repaired!.options[repaired!.correctIndex].includes('2.67'), true);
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
