import assert from 'node:assert/strict';
import {
  repairNumericalQuizQuestion,
  validateQuizQuestion,
  validateQuizSet,
  type QuizCandidateQuestion,
} from './quizValidator.ts';
import { computeQuizScore } from '../src/lib/quizScoring.ts';
import type { QuizQuestion } from '../src/types/study.ts';

interface TestCase {
  name: string;
  run: () => void;
}

const tests: TestCase[] = [
  // =========================================================================
  // 1. Regression Test: Test 52 (CPU Scheduling Q3 — Non-Preemptive SJF)
  // =========================================================================
  {
    name: 'Regression Test 52: Rejects SJF AWT=2.67 MCQ when 2.67 is missing & explanation self-corrects; repairs to exact 1 matching option',
    run: () => {
      const buggyTest52: QuizCandidateQuestion = {
        id: 3,
        question:
          'Processes (all AT=0): P1 (BT=8), P2 (BT=4), P3 (BT=2). Using SJF non-preemptive scheduling, what is the average waiting time?',
        options: ['2.00', '3.33', '4.00', '4.67'],
        correctIndex: 2,
        explanation:
          'Wait, actually SJF runs P3 -> P2 -> P1 with waiting times 0, 2, 6, so 8/3 = 2.67. None of the options equal 2.67, choosing Option C (4.00).',
      };

      const initialValidation = validateQuizQuestion(buggyTest52);
      assert.equal(initialValidation.valid, false);
      assert.equal(initialValidation.isNumerical, true);
      assert.equal(initialValidation.isCpuScheduling, true);
      assert.deepEqual(initialValidation.matchingOptionIndices, []);
      assert.ok(
        initialValidation.errors.some((e) => e.includes('None of the 4 options match')),
        `Expected missing-option error, got: ${initialValidation.errors.join('; ')}`
      );

      // Repair deterministically
      const repaired = repairNumericalQuizQuestion(buggyTest52);
      assert.ok(repaired, 'Expected deterministic repair to succeed for parseable SJF question');

      const repairedValidation = validateQuizQuestion(repaired!);
      assert.equal(repairedValidation.valid, true, repairedValidation.errors.join('; '));
      assert.equal(repairedValidation.verificationStatus, 'verified');
      assert.equal(repairedValidation.matchingOptionIndices?.length, 1);
      assert.equal(repairedValidation.matchingOptionIndices?.[0], repaired!.correctIndex);

      const correctOpt = repaired!.options[repaired!.correctIndex];
      assert.ok(
        Math.abs(Number(correctOpt) - 2.67) <= 0.01,
        `Expected repaired correct option to equal 2.67, got "${correctOpt}"`
      );
      assert.ok(repaired!.explanation.includes('P3 -> P2 -> P1'));
      assert.ok(repaired!.explanation.includes('2.67'));
      assert.ok(!/wait,\s*actually|none of the options/i.test(repaired!.explanation));
    },
  },

  // =========================================================================
  // 2. Multiple Matching Options Detection & Repair
  // =========================================================================
  {
    name: 'Rejects MCQ when multiple options match verified answer (e.g. 8/3 and 2.67 or 0.5 and 50%) and repairs to unique option',
    run: () => {
      const multiMatchCpu: QuizCandidateQuestion = {
        question:
          'Processes (all AT=0): P1 BT=8, P2 BT=4, P3 BT=2. Find the average waiting time under non-preemptive SJF.',
        options: ['8/3 ms', '2.67 ms', '4.00 ms', '5.33 ms'],
        correctIndex: 1,
        explanation:
          'SJF runs P3 -> P2 -> P1 with waiting times 0, 2, 6. Average waiting time = 2.67 ms.',
      };

      const check = validateQuizQuestion(multiMatchCpu);
      assert.equal(check.valid, false);
      assert.equal(check.matchingOptionIndices?.length, 2);
      assert.ok(check.errors.some((e) => e.includes('Multiple options')));

      const repaired = repairNumericalQuizQuestion(multiMatchCpu);
      assert.ok(repaired);
      const recheck = validateQuizQuestion(repaired!);
      assert.equal(recheck.valid, true, recheck.errors.join('; '));
      assert.equal(recheck.matchingOptionIndices?.length, 1);
      assert.equal(recheck.matchingOptionIndices?.[0], repaired!.correctIndex);

      // Probability equivalent options: 0.5 vs 50%
      const multiMatchProb: QuizCandidateQuestion = {
        question: 'A fair coin is tossed once. What is the probability of getting heads?',
        options: ['0.5', '50%', '0.25', '0.75'],
        correctIndex: 0,
        explanation: 'There is 1 favorable outcome out of 2 equally likely outcomes, so 1/2 = 0.5.',
        verificationSpec: {
          problemType: 'probability',
          expressionToEvaluate: '1 / 2',
          expectedNumericOrMatrixResult: '0.5',
        },
      };
      const probCheck = validateQuizQuestion(multiMatchProb);
      assert.equal(probCheck.valid, false);
      assert.equal(probCheck.matchingOptionIndices?.length, 2);

      const probRepaired = repairNumericalQuizQuestion(multiMatchProb);
      assert.ok(probRepaired);
      const probRecheck = validateQuizQuestion(probRepaired!);
      assert.equal(probRecheck.valid, true, probRecheck.errors.join('; '));
      assert.equal(probRecheck.matchingOptionIndices?.length, 1);
    },
  },

  // =========================================================================
  // 3. Other Numerical Quiz Mode Questions (Non-CPU Scheduling)
  // =========================================================================
  {
    name: 'Validates and repairs non-CPU-scheduling numerical MCQs (arithmetic, percentage, algebra, combinatorics, knapsack) and blocks unverified ones',
    run: () => {
      // 3a. Valid OS Effective Access Time with verificationSpec
      const validEat = validateQuizQuestion({
        question:
          'A TLB has hit ratio 0.8, TLB access time 20 ns, and memory access time 100 ns. Calculate the Effective Access Time (ns).',
        options: ['120', '140', '160', '180'],
        correctIndex: 1,
        explanation: 'EAT = 0.8*(20+100) + 0.2*(20+200) = 96 + 44 = 140.',
        verificationSpec: {
          problemType: 'arithmetic',
          expressionToEvaluate: '0.8 * (20 + 100) + 0.2 * (20 + 200)',
          expectedNumericOrMatrixResult: '140',
        },
      });
      assert.equal(validEat.valid, true, validEat.errors.join('; '));
      assert.equal(validEat.verificationStatus, 'verified');

      // 3b. Standalone percentage without verificationSpec (wrong options -> repair!)
      const wrongPct: QuizCandidateQuestion = {
        question: 'What is 15% of 240?',
        options: ['18', '24', '30', '42'],
        correctIndex: 2,
        explanation: '15% of 240 = 30.',
      };
      assert.equal(validateQuizQuestion(wrongPct).valid, false);
      const repairedPct = repairNumericalQuizQuestion(wrongPct);
      assert.ok(repairedPct);
      assert.equal(validateQuizQuestion(repairedPct!).valid, true);
      assert.equal(repairedPct!.options[repairedPct!.correctIndex], '36');

      // 3c. Algebraic equation without verificationSpec
      const eqValid = validateQuizQuestion({
        question: 'Solve for x: 2x + 6 = 14',
        options: ['3', '4', '5', '6'],
        correctIndex: 1,
        explanation: 'Subtracting 6 gives 2x = 8, so x = 4.',
      });
      assert.equal(eqValid.valid, true, eqValid.errors.join('; '));

      // 3d. Combinatorics nCr with wrong correctIndex -> rejected & repaired
      const wrongCombo: QuizCandidateQuestion = {
        question: 'How many combinations exist for 5C2?',
        options: ['5', '10', '15', '20'],
        correctIndex: 2,
        explanation: '5C2 = 5! / (2! * 3!) = 10.',
      };
      assert.equal(validateQuizQuestion(wrongCombo).valid, false);
      const repairedCombo = repairNumericalQuizQuestion(wrongCombo);
      assert.ok(repairedCombo);
      assert.equal(repairedCombo!.correctIndex, 1);
      assert.equal(validateQuizQuestion(repairedCombo!).valid, true);

      // 3d-2. 0/1 Knapsack with missing optimal value -> rejected & repaired
      const wrongKnapsack: QuizCandidateQuestion = {
        question:
          'Find the maximum 0/1 knapsack value for capacity 5 with items (weight=2, value=3), (weight=3, value=4), (weight=4, value=5).',
        options: ['5', '6', '8', '9'],
        correctIndex: 1,
        explanation: 'Picking weights 2 and 3 yields total value 3 + 4 = 6.',
        verificationSpec: {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'knapsack_01',
            knapsackCapacity: 5,
            knapsackItems: [
              { weight: 2, value: 3 },
              { weight: 3, value: 4 },
              { weight: 4, value: 5 },
            ],
            claimedKnapsackValue: 6,
          },
        },
      };
      assert.equal(validateQuizQuestion(wrongKnapsack).valid, false);
      const repairedKnapsack = repairNumericalQuizQuestion(wrongKnapsack);
      assert.ok(repairedKnapsack);
      assert.equal(repairedKnapsack!.options[repairedKnapsack!.correctIndex], '7');
      assert.equal(validateQuizQuestion(repairedKnapsack!).valid, true);

      // 3e. Unverified numerical MCQ (missing verificationSpec & unparseable math word problem) -> MUST be blocked
      const unverifiedWordNum: QuizCandidateQuestion = {
        question:
          'A cache uses 4-way set associativity with 64 sets and 32-byte blocks. Calculate the total number of tag bits in a 32-bit address.',
        options: ['18', '20', '21', '22'],
        correctIndex: 1,
        explanation: 'Offset is 5 bits and index is 6 bits, leaving 21 bits.',
      };
      const unverifiedRes = validateQuizQuestion(unverifiedWordNum);
      assert.equal(unverifiedRes.valid, false);
      assert.equal(unverifiedRes.verificationStatus, 'unverified');
      assert.equal(repairNumericalQuizQuestion(unverifiedWordNum), null);

      // 3f. Trivial constant echo attack -> rejected!
      const trivialEcho: QuizCandidateQuestion = {
        question: 'Calculate the effective CPI given base CPI 1.5 and 20% stalls of 2 cycles.',
        options: ['1.7', '1.9', '2.1', '2.3'],
        correctIndex: 1,
        explanation: 'Effective CPI = 1.5 + 0.2 * 2 = 1.9.',
        verificationSpec: {
          problemType: 'arithmetic',
          expressionToEvaluate: '1.9',
          expectedNumericOrMatrixResult: '1.9',
        },
      };
      assert.equal(validateQuizQuestion(trivialEcho).valid, false);
    },
  },

  // =========================================================================
  // 4. Invalid / Missing Options & Contradictions
  // =========================================================================
  {
    name: 'Rejects missing/duplicate options and answer-key/explanation contradictions',
    run: () => {
      const missingOpt = validateQuizQuestion({
        question: 'Which data structure does Round Robin use for ready processes?',
        options: ['FIFO Queue', 'Stack', 'Min Heap'],
        correctIndex: 0,
        explanation: 'Round Robin cycles processes using a FIFO ready queue.',
      });
      assert.equal(missingOpt.valid, false);

      const dupOpt = validateQuizQuestion({
        question: 'Which scheduling algorithm is non-preemptive?',
        options: ['FCFS', 'FCFS', 'SRTF', 'Round Robin'],
        correctIndex: 0,
        explanation: 'FCFS runs each process to completion without preemption.',
      });
      assert.equal(dupOpt.valid, false);

      const letterContradiction = validateQuizQuestion({
        question: 'Which scheduling algorithm suffers from the convoy effect?',
        options: ['SRTF', 'FCFS', 'Round Robin', 'Multilevel Feedback Queue'],
        correctIndex: 0,
        explanation: 'Short jobs wait behind long CPU-bound jobs in FCFS, so Option B is correct.',
      });
      assert.equal(letterContradiction.valid, false);

      const conceptualValid = validateQuizQuestion({
        question: 'What technique prevents indefinite starvation in Priority Scheduling?',
        options: ['Aging', 'Thrashing', 'Spooling', 'Belady Anomaly'],
        correctIndex: 0,
        explanation: 'Aging gradually boosts priority of waiting processes over time.',
      });
      assert.equal(conceptualValid.valid, true);
      assert.equal(conceptualValid.verificationStatus, 'conceptual');
    },
  },

  // =========================================================================
  // 5. Score Tracking & Retake Functionality with Repaired Quiz Set
  // =========================================================================
  {
    name: 'Score tracking, submission agreement, and Retake reset operate consistently across repaired numerical MCQs',
    run: () => {
      const repairedQ3 = repairNumericalQuizQuestion({
        id: 3,
        question:
          'Processes (all AT=0): P1 BT=8, P2 BT=4, P3 BT=2. SJF non-preemptive. Find the average waiting time.',
        options: ['2.00', '3.33', '4.00', '4.67'],
        correctIndex: 2,
        explanation: 'Wait, actually 2.67 is not listed.',
      })!;

      const quizQuestions: QuizQuestion[] = [
        {
          id: 1,
          question: 'Which algorithm executes processes strictly in arrival order?',
          options: ['FCFS', 'SJF', 'SRTF', 'Round Robin'],
          correctIndex: 0,
          explanation: 'FCFS schedules ready processes in arrival order.',
        },
        {
          id: 2,
          question: 'What is 10 + 15?',
          options: ['20', '25', '30', '35'],
          correctIndex: 1,
          explanation: '10 + 15 = 25.',
        },
        {
          id: 3,
          question: repairedQ3.question,
          options: repairedQ3.options,
          correctIndex: repairedQ3.correctIndex,
          explanation: repairedQ3.explanation,
        },
        {
          id: 4,
          question: 'What is 5C2?',
          options: ['5', '10', '15', '20'],
          correctIndex: 1,
          explanation: '5C2 = 10.',
        },
        {
          id: 5,
          question: 'Which technique mitigates starvation?',
          options: ['Paging', 'Aging', 'Swapping', 'Fragmentation'],
          correctIndex: 1,
          explanation: 'Aging prevents starvation.',
        },
      ];

      // Full quiz validation check
      const setValidation = validateQuizSet([
        quizQuestions[0],
        {
          ...quizQuestions[1],
          verificationSpec: {
            problemType: 'arithmetic',
            expressionToEvaluate: '10 + 15',
            expectedNumericOrMatrixResult: '25',
          },
        },
        repairedQ3,
        quizQuestions[3],
        quizQuestions[4],
      ]);
      assert.equal(setValidation.valid, true);

      // Before answering all questions
      const partial = computeQuizScore(quizQuestions, { 0: 0, 1: 1 }, false);
      assert.equal(partial.answeredCount, 2);
      assert.equal(partial.allAnswered, false);
      assert.equal(partial.correctCount, 0);

      // First attempt: get 3/5 (60%) — including Q3 (repaired 2.67) right, Q2 & Q4 wrong
      const firstSelected: Record<number, number> = {
        0: 0,
        1: 0, // wrong
        2: repairedQ3.correctIndex, // right (2.67)
        3: 3, // wrong
        4: 1, // right
      };
      const firstSubmitted = computeQuizScore(quizQuestions, firstSelected, true);
      assert.equal(firstSubmitted.allAnswered, true);
      assert.equal(firstSubmitted.correctCount, 3);
      assert.equal(firstSubmitted.percentage, 60);
      assert.equal(firstSubmitted.results[2].isCorrect, true);
      assert.equal(firstSubmitted.results[1].isCorrect, false);

      // Retake: resets selection & submission state cleanly
      const retakeReset = computeQuizScore(quizQuestions, {}, false);
      assert.equal(retakeReset.answeredCount, 0);
      assert.equal(retakeReset.correctCount, 0);
      assert.equal(retakeReset.percentage, 0);

      // Second attempt: 5/5 (100%)
      const secondSelected: Record<number, number> = {
        0: 0,
        1: 1,
        2: repairedQ3.correctIndex,
        3: 1,
        4: 1,
      };
      const secondSubmitted = computeQuizScore(quizQuestions, secondSelected, true);
      assert.equal(secondSubmitted.correctCount, 5);
      assert.equal(secondSubmitted.percentage, 100);
    },
  },

  // =========================================================================
  // 6. Regression Tests: Eliminating False Rejections Causing Partial Quizzes
  // =========================================================================
  {
    name: 'Accepts valid unit-labeled options, 2-decimal rounding, scheduling metric aliases, per-process queries, conceptual counts, and premise-variable explanations',
    run: () => {
      // 6a. Unit-labeled options ("140 ns") with unitless expressionToEvaluate
      const tlbNs = validateQuizQuestion({
        question:
          'A TLB has hit ratio 0.8, TLB access time 20 ns, and memory access time 100 ns. Calculate the Effective Access Time.',
        options: ['120 ns', '140 ns', '160 ns', '180 ns'],
        correctIndex: 1,
        explanation: 'EAT = 0.8*(20+100) + 0.2*(20+200) = 96 + 44 = 140 ns.',
        verificationSpec: {
          problemType: 'arithmetic',
          expressionToEvaluate: '0.8 * (20 + 100) + 0.2 * (20 + 200)',
          expectedNumericOrMatrixResult: '140',
        },
      });
      assert.equal(tlbNs.valid, true, tlbNs.errors.join('; '));
      assert.equal(tlbNs.verificationStatus, 'verified');

      // 6b. Unit conversion options (150 km / 3 hours -> 13.89 m/s)
      const convertedUnit = validateQuizQuestion({
        question: 'A car travels 150 km in 3 hours. Calculate its average speed in m/s.',
        options: ['10.00 m/s', '13.89 m/s', '20.00 m/s', '25.00 m/s'],
        correctIndex: 1,
        explanation: '150 km / 3 hours = 50 km/h = 13.89 m/s.',
        verificationSpec: {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '13.89',
        },
      });
      assert.equal(convertedUnit.valid, true, convertedUnit.errors.join('; '));

      // 6c. Standard 2-decimal rounding (8/3 -> 2.67 and 1/3 -> 33.33%), while still rejecting inaccurate 0.34
      const roundedFrac = validateQuizQuestion({
        question: 'Calculate 8 / 3 rounded to two decimal places.',
        options: ['2.00', '2.67', '3.33', '4.00'],
        correctIndex: 1,
        explanation: '8 / 3 = 2.67.',
        verificationSpec: {
          problemType: 'arithmetic',
          expressionToEvaluate: '8 / 3',
          expectedNumericOrMatrixResult: '2.67',
        },
      });
      assert.equal(roundedFrac.valid, true, roundedFrac.errors.join('; '));

      const roundedPct = validateQuizQuestion({
        question: 'A bag has 1 red and 2 blue balls. What is the probability of drawing red?',
        options: ['25%', '33.33%', '50%', '66.67%'],
        correctIndex: 1,
        explanation: 'The probability is 1/3 = 33.33%.',
        verificationSpec: {
          problemType: 'probability',
          expressionToEvaluate: '1 / 3',
          expectedNumericOrMatrixResult: '33.33%',
        },
      });
      assert.equal(roundedPct.valid, true, roundedPct.errors.join('; '));

      const inaccurateRounding = validateQuizQuestion({
        question: 'What is the probability of rolling a 1 or 2 on a fair 6-sided die?',
        options: ['0.25', '0.34', '0.50', '0.67'],
        correctIndex: 1,
        explanation: 'Probability is 2/6 = 0.34.',
        verificationSpec: {
          problemType: 'probability',
          expressionToEvaluate: '2 / 6',
          expectedNumericOrMatrixResult: '0.34',
        },
      });
      assert.equal(inaccurateRounding.valid, false);

      // 6d. CPU scheduling askedMetric alias ("average_waiting_time") and per-process WT query
      const metricAlias = validateQuizQuestion({
        question:
          'Processes (all AT=0): P1 (BT=8), P2 (BT=4), P3 (BT=2). Using SJF non-preemptive scheduling, what is the average waiting time?',
        options: ['2.00 ms', '2.67 ms', '3.33 ms', '4.00 ms'],
        correctIndex: 1,
        explanation: 'SJF executes P3 -> P2 -> P1 with waiting times 0, 2, 6, so AWT = 2.67 ms.',
        schedulingSpec: {
          isSchedulingNumerical: true,
          algorithm: 'sjf',
          processes: [
            { pid: 'P1', arrivalTime: 0, burstTime: 8 },
            { pid: 'P2', arrivalTime: 0, burstTime: 4 },
            { pid: 'P3', arrivalTime: 0, burstTime: 2 },
          ],
          askedMetric: 'average_waiting_time' as unknown as 'awt',
        },
      });
      assert.equal(metricAlias.valid, true, metricAlias.errors.join('; '));

      const perProcessWt = validateQuizQuestion({
        question:
          'Using Non-Preemptive SJF scheduling (all AT=0): P1(AT=0, BT=8), P2(AT=0, BT=4), P3(AT=0, BT=2). What is the waiting time of P2?',
        options: ['0 ms', '2 ms', '4 ms', '6 ms'],
        correctIndex: 1,
        explanation: 'P3 runs first (0..2), then P2 runs (2..6), so the waiting time of P2 is 2 ms.',
      });
      assert.equal(perProcessWt.valid, true, perProcessWt.errors.join('; '));

      // 6e. Conceptual "How many steps..." and distinct-unit numeric options ("50 bits" vs "50 bytes")
      const conceptualSteps = validateQuizQuestion({
        question: 'How many steps are in the TCP three-way handshake?',
        options: ['2', '3', '4', '5'],
        correctIndex: 1,
        explanation: 'The TCP handshake uses 3 steps: SYN, SYN-ACK, and ACK.',
      });
      assert.equal(conceptualSteps.valid, true, conceptualSteps.errors.join('; '));
      assert.equal(conceptualSteps.verificationStatus, 'conceptual');

      const distinctUnitOpts = validateQuizQuestion({
        question: 'Which IPv4 subnet mask size matches 4 bytes?',
        options: ['32 bits', '32 bytes', '64 bits', '64 bytes'],
        correctIndex: 0,
        explanation: 'An IPv4 address is 4 bytes, which equals 32 bits.',
      });
      assert.equal(distinctUnitOpts.valid, true, distinctUnitOpts.errors.join('; '));

      // 6f. Explanation with premise variable ("at t = 2" / "for n = 4") before final answer
      const premiseVarExp = validateQuizQuestion({
        question: 'Calculate 2^4.',
        options: ['4', '8', '16', '32'],
        correctIndex: 2,
        explanation: 'Therefore, for n = 4 bits, the total number of states is 2^4 = 16.',
        verificationSpec: {
          problemType: 'arithmetic',
          expressionToEvaluate: '2^4',
          expectedNumericOrMatrixResult: '16',
        },
      });
      assert.equal(premiseVarExp.valid, true, premiseVarExp.errors.join('; '));

      // 6g. Standalone log2 and multi-root quadratic options
      const logQ = validateQuizQuestion({
        question: 'Evaluate log2(64).',
        options: ['4', '5', '6', '8'],
        correctIndex: 2,
        explanation: 'Since 2^6 = 64, log2(64) = 6.',
      });
      assert.equal(logQ.valid, true, logQ.errors.join('; '));

      const multiRootQuad = validateQuizQuestion({
        question: 'Solve for x: x^2 - 5x + 6 = 0',
        options: ['x = 1, 2', 'x = 2, 3', 'x = 3, 4', 'x = -2, -3'],
        correctIndex: 1,
        explanation: 'Factoring gives (x - 2)(x - 3) = 0, so x = 2 and x = 3.',
        verificationSpec: {
          problemType: 'equation',
          equationLhs: 'x^2 - 5*x + 6',
          equationRhs: '0',
          variableName: 'x',
          candidateSolutions: ['2', '3'],
        },
      });
      assert.equal(multiRootQuad.valid, true, multiRootQuad.errors.join('; '));
    },
  },

  // =========================================================================
  // 7. Regression Tests: Conceptual verificationSpec Stubs vs Unverified Numericals
  // =========================================================================
  {
    name: 'Accepts conceptual MCQs carrying metadata-only verificationSpec stubs while still blocking unverified numerical MCQs',
    run: () => {
      const defStub = validateQuizQuestion({
        question: 'What defines two mutually exclusive events A and B?',
        options: [
          'They cannot occur at the same time',
          'They always have equal probability',
          'Their probabilities sum to 2',
          'They are always independent',
        ],
        correctIndex: 0,
        explanation: 'Mutually exclusive events have no overlapping outcomes, so they cannot happen simultaneously.',
        verificationSpec: {
          problemType: 'definition' as unknown as 'general',
        },
      });
      assert.equal(defStub.valid, true, defStub.errors.join('; '));
      assert.equal(defStub.verificationStatus, 'conceptual');

      const validationStub = validateQuizQuestion({
        question: 'Which statement explains why 1.05 cannot be a valid probability?',
        options: [
          'Probabilities must lie between 0 and 1 inclusive',
          'Probabilities must always be negative',
          'Probabilities cannot be written as decimals',
          'Probabilities must be integers',
        ],
        correctIndex: 0,
        explanation: 'A valid probability value is always bounded in [0, 1].',
        verificationSpec: {
          problemType: 'validation' as unknown as 'general',
          variableName: 'Range check: 1.05 > 1',
        },
      });
      assert.equal(validationStub.valid, true, validationStub.errors.join('; '));
      assert.equal(validationStub.verificationStatus, 'conceptual');

      const probStubOnRangeConcept = validateQuizQuestion({
        question: 'Which value CANNOT represent the probability of an event?',
        options: ['-0.2', '0.0', '0.5', '1.0'],
        correctIndex: 0,
        explanation: 'Probability cannot be negative, so -0.2 is invalid.',
        verificationSpec: {
          problemType: 'probability',
        },
      });
      assert.equal(probStubOnRangeConcept.valid, true, probStubOnRangeConcept.errors.join('; '));
      assert.equal(probStubOnRangeConcept.verificationStatus, 'conceptual');

      const stillUnverifiedNumerical = validateQuizQuestion({
        question: 'A factory produces 120 defective items out of 600. Calculate the probability of picking two defective items without replacement.',
        options: ['0.039', '0.040', '0.199', '0.200'],
        correctIndex: 0,
        explanation: 'Using (120/600)*(119/599) gives approximately 0.0397.',
        verificationSpec: {
          problemType: 'probability',
          expectedNumericOrMatrixResult: '0.0397',
        },
      });
      assert.equal(stillUnverifiedNumerical.valid, false);
      assert.equal(stillUnverifiedNumerical.isNumerical, true);
    },
  },
];

let passed = 0;
for (const t of tests) {
  t.run();
  passed += 1;
  console.log(`PASS: ${t.name}`);
}
console.log(`\nAll ${passed}/${tests.length} Quiz Validator & Scoring tests passed.`);
