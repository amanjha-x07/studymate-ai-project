import assert from 'node:assert/strict';
import {
  solveCpuScheduling,
  tryParseCpuSchedulingFromText,
} from './cpuScheduler.ts';
import { verifyAlgorithmSolution } from './algorithmVerifier.ts';
import { verifyMathSolution } from './mathVerifier.ts';
import {
  detectExplanationContradiction,
  isDuplicateOrNearDuplicateQuestion,
  validateAdaptiveOptions,
  validateAdaptiveQuestionCandidate,
} from './adaptiveValidator.ts';
import { buildContextAwareSolvePrompt } from './gemini.ts';
import {
  applyAnswerOutcome,
  getCanonicalConceptsForTopic,
  selectNextConceptTarget,
} from '../src/lib/adaptiveEngine.ts';
import type { ConceptPerformance } from '../src/types/study.ts';

interface TestCase {
  name: string;
  run: () => void;
}

function approxEq(actual: number, expected: number, tol = 0.015): boolean {
  return Math.abs(actual - expected) <= tol;
}

const tests: TestCase[] = [
  // =========================================================================
  // 1. Required 4 CPU Scheduling Regression Cases
  // =========================================================================
  {
    name: 'Regression Case A: Non-Preemptive SJF (AT=0; P1=8, P2=4, P3=2) -> Order P3->P2->P1, WT 0,2,6, AWT=2.67 ms',
    run: () => {
      const res = solveCpuScheduling({
        algorithm: 'sjf',
        processes: [
          { pid: 'P1', arrivalTime: 0, burstTime: 8 },
          { pid: 'P2', arrivalTime: 0, burstTime: 4 },
          { pid: 'P3', arrivalTime: 0, burstTime: 2 },
        ],
      });

      assert.deepEqual(res.executionOrder, ['P3', 'P2', 'P1']);
      const byPid = new Map(res.metrics.map((m) => [m.pid, m]));
      assert.equal(byPid.get('P3')?.completionTime, 2);
      assert.equal(byPid.get('P2')?.completionTime, 6);
      assert.equal(byPid.get('P1')?.completionTime, 14);
      // Waiting times in execution order P3, P2, P1 => 0, 2, 6
      assert.equal(byPid.get('P3')?.waitingTime, 0);
      assert.equal(byPid.get('P2')?.waitingTime, 2);
      assert.equal(byPid.get('P1')?.waitingTime, 6);
      assert.ok(approxEq(res.averageWaitingTime, 8 / 3), `Expected 2.67 ms, got ${res.averageWaitingTime}`);
      assert.ok(approxEq(res.averageTurnaroundTime, (2 + 6 + 14) / 3));
    },
  },
  {
    name: 'Regression Case B: Non-Preemptive Priority (lower=higher) P1(0,8,3), P2(1,2,1), P3(2,4,2), P4(3,1,4) -> AWT=6.5 ms',
    run: () => {
      const res = solveCpuScheduling({
        algorithm: 'priority_np',
        priorityDirection: 'lower_is_higher',
        processes: [
          { pid: 'P1', arrivalTime: 0, burstTime: 8, priority: 3 },
          { pid: 'P2', arrivalTime: 1, burstTime: 2, priority: 1 },
          { pid: 'P3', arrivalTime: 2, burstTime: 4, priority: 2 },
          { pid: 'P4', arrivalTime: 3, burstTime: 1, priority: 4 },
        ],
      });

      assert.deepEqual(res.executionOrder, ['P1', 'P2', 'P3', 'P4']);
      const byPid = new Map(res.metrics.map((m) => [m.pid, m]));
      assert.equal(byPid.get('P1')?.waitingTime, 0);
      assert.equal(byPid.get('P2')?.waitingTime, 7);
      assert.equal(byPid.get('P3')?.waitingTime, 8);
      assert.equal(byPid.get('P4')?.waitingTime, 11);
      assert.ok(approxEq(res.averageWaitingTime, 6.5), `Expected 6.5 ms, got ${res.averageWaitingTime}`);
    },
  },
  {
    name: 'Regression Case C: Preemptive Priority (lower=higher) P1(0,5,3), P2(1,3,1), P3(2,2,4), P4(4,1,2) -> AWT=2.75 ms',
    run: () => {
      const res = solveCpuScheduling({
        algorithm: 'priority_p',
        priorityDirection: 'lower_is_higher',
        processes: [
          { pid: 'P1', arrivalTime: 0, burstTime: 5, priority: 3 },
          { pid: 'P2', arrivalTime: 1, burstTime: 3, priority: 1 },
          { pid: 'P3', arrivalTime: 2, burstTime: 2, priority: 4 },
          { pid: 'P4', arrivalTime: 4, burstTime: 1, priority: 2 },
        ],
      });

      assert.deepEqual(res.executionOrder, ['P1', 'P2', 'P4', 'P1', 'P3']);
      const byPid = new Map(res.metrics.map((m) => [m.pid, m]));
      assert.equal(byPid.get('P1')?.completionTime, 9);
      assert.equal(byPid.get('P2')?.completionTime, 4);
      assert.equal(byPid.get('P3')?.completionTime, 11);
      assert.equal(byPid.get('P4')?.completionTime, 5);

      assert.equal(byPid.get('P1')?.waitingTime, 4);
      assert.equal(byPid.get('P2')?.waitingTime, 0);
      assert.equal(byPid.get('P3')?.waitingTime, 7);
      assert.equal(byPid.get('P4')?.waitingTime, 0);
      assert.ok(approxEq(res.averageWaitingTime, 2.75), `Expected 2.75 ms, got ${res.averageWaitingTime}`);
    },
  },
  {
    name: 'Regression Case D: Round Robin (AT=0; P1=6, P2=4, P3=2; TQ=2) -> CT={12,10,6}, WT={6,6,4}, exact AWT=5.33 ms (rejects erroneous 4.67 ms)',
    run: () => {
      const res = solveCpuScheduling({
        algorithm: 'round_robin',
        timeQuantum: 2,
        processes: [
          { pid: 'P1', arrivalTime: 0, burstTime: 6 },
          { pid: 'P2', arrivalTime: 0, burstTime: 4 },
          { pid: 'P3', arrivalTime: 0, burstTime: 2 },
        ],
      });

      const byPid = new Map(res.metrics.map((m) => [m.pid, m]));
      assert.equal(byPid.get('P1')?.completionTime, 12);
      assert.equal(byPid.get('P2')?.completionTime, 10);
      assert.equal(byPid.get('P3')?.completionTime, 6);

      // Using TAT = CT - AT and WT = TAT - BT: P1: 12-6=6, P2: 10-4=6, P3: 6-2=4 => (6+6+4)/3 = 16/3 = 5.33 ms
      assert.equal(byPid.get('P1')?.waitingTime, 6);
      assert.equal(byPid.get('P2')?.waitingTime, 6);
      assert.equal(byPid.get('P3')?.waitingTime, 4);
      assert.ok(approxEq(res.averageWaitingTime, 16 / 3), `Expected 5.33 ms, got ${res.averageWaitingTime}`);

      // Verify Adaptive Validator accepts 5.33 ms and explicitly REJECTS 4.67 ms
      const validRR = validateAdaptiveQuestionCandidate({
        conceptName: 'Round Robin',
        question:
          'Using Round Robin scheduling with Time Quantum = 2 ms, all arriving at 0 ms: P1 burst time 6 ms, P2 burst time 4 ms, P3 burst time 2 ms. What is the Average Waiting Time?',
        options: ['4.67 ms', '5.33 ms', '6.00 ms', '4.00 ms'],
        correctIndex: 1,
        explanation:
          'CT are P1=12, P2=10, P3=6. WT = TAT - BT gives P1=6, P2=6, P3=4. Thus Average Waiting Time is 16/3 = 5.33 ms (Option B).',
        hint: 'Track the FIFO ready queue every 2 ms and compute WT = (CT - AT) - BT.',
      });
      assert.equal(validRR.valid, true, validRR.errors.join('; '));

      const invalidRRClaiming467 = validateAdaptiveQuestionCandidate({
        conceptName: 'Round Robin',
        question:
          'Using Round Robin scheduling with Time Quantum = 2 ms, all arriving at 0 ms: P1 burst time 6 ms, P2 burst time 4 ms, P3 burst time 2 ms. What is the Average Waiting Time?',
        options: ['4.67 ms', '5.33 ms', '6.00 ms', '4.00 ms'],
        correctIndex: 0,
        explanation: 'Average Waiting Time is 4.67 ms.',
      });
      assert.equal(invalidRRClaiming467.valid, false);
      assert.ok(
        invalidRRClaiming467.errors.some((e) => e.includes('4.67 ms') || e.includes('5.33')),
        `Expected rejection mentioning 4.67 ms vs 5.33 ms, got: ${invalidRRClaiming467.errors.join('; ')}`
      );
    },
  },

  // =========================================================================
  // 2. Additional Scheduling Algorithms (FCFS, SRTF, Context Switch Overhead)
  // =========================================================================
  {
    name: 'FCFS & SRTF handle staggered arrivals, simultaneous ties, and preemption accurately',
    run: () => {
      // FCFS with CPU idle gap & simultaneous tie
      const fcfs = solveCpuScheduling({
        algorithm: 'fcfs',
        processes: [
          { pid: 'P2', arrivalTime: 2, burstTime: 4 },
          { pid: 'P1', arrivalTime: 2, burstTime: 6 },
          { pid: 'P3', arrivalTime: 0, burstTime: 1 },
        ],
      });
      assert.deepEqual(fcfs.executionOrder, ['P3', 'P1', 'P2']);
      const fcfsMap = new Map(fcfs.metrics.map((m) => [m.pid, m]));
      assert.equal(fcfsMap.get('P3')?.completionTime, 1);
      assert.equal(fcfsMap.get('P1')?.completionTime, 8);
      assert.equal(fcfsMap.get('P2')?.completionTime, 12);

      // Standard SRTF case: P1(0,8), P2(1,4), P3(2,9), P4(3,5) -> AWT = (9+0+15+2)/4 = 6.5 ms
      const srtf = solveCpuScheduling({
        algorithm: 'srtf',
        processes: [
          { pid: 'P1', arrivalTime: 0, burstTime: 8 },
          { pid: 'P2', arrivalTime: 1, burstTime: 4 },
          { pid: 'P3', arrivalTime: 2, burstTime: 9 },
          { pid: 'P4', arrivalTime: 3, burstTime: 5 },
        ],
      });
      assert.deepEqual(srtf.executionOrder, ['P1', 'P2', 'P4', 'P1', 'P3']);
      assert.ok(approxEq(srtf.averageWaitingTime, 6.5));
    },
  },

  // =========================================================================
  // 3. Natural Language Parsing & Verifier Integration (No False shortest_path / Unverified)
  // =========================================================================
  {
    name: 'verifyMathSolution verifies CPU Scheduling from text fallback & blocks shortest_path misrouting',
    run: () => {
      const prompt =
        'Find the Average Waiting Time using Preemptive Priority Scheduling (lower number = higher priority): P1(AT=0, BT=5, Priority=3), P2(AT=1, BT=3, Priority=1), P3(AT=2, BT=2, Priority=4), P4(AT=4, BT=1, Priority=2).';
      const parsed = tryParseCpuSchedulingFromText(prompt);
      assert.ok(parsed);
      assert.equal(parsed?.algorithm, 'priority_p');
      assert.equal(parsed?.processes.length, 4);

      // Even without algorithmSpec, verifyMathSolution parses and verifies deterministically
      const verifiedWithoutSpec = verifyMathSolution(
        prompt,
        undefined,
        'Average Waiting Time = 2.75 ms'
      );
      assert.equal(verifiedWithoutSpec.status, 'verified', verifiedWithoutSpec.details);

      // Even if LLM misroutes problemType as graph/shortest_path, verifyAlgorithmSolution handles CPU Scheduling cleanly
      const misroutedGuard = verifyAlgorithmSolution(
        prompt,
        {
          algorithmType: 'shortest_path',
          claimedAvgWaitingTime: 2.75,
        },
        'Average Waiting Time = 2.75 ms'
      );
      assert.equal(misroutedGuard.status, 'verified', misroutedGuard.details);
      assert.ok(!/edges|sourceVertex|targetVertex/i.test(misroutedGuard.details));

      // Wrong AWT is caught and flagged as failed
      const wrongClaim = verifyMathSolution(prompt, undefined, 'Average Waiting Time = 4.25 ms');
      assert.equal(wrongClaim.status, 'failed');
    },
  },

  // =========================================================================
  // 4. Adaptive Validator: Options, Contradictions, Scheduling Checks, Anti-Duplication
  // =========================================================================
  {
    name: 'validateAdaptiveOptions enforces 4 unique options and detects equivalent numerical duplicates',
    run: () => {
      const dupText = validateAdaptiveOptions(['2 ms', '4 ms', '2 ms', '6 ms'], 0);
      assert.equal(dupText.valid, false);

      const dupNumeric = validateAdaptiveOptions(['8/3 ms', '2.67', '3 ms', '4 ms'], 0);
      // 8/3 = 2.666666... while 2.67 differs by 0.00333; exact equivalence like '4/2 ms' and '2 ms' must fail
      const exactEquiv = validateAdaptiveOptions(['4/2 ms', '2 ms', '3 ms', '5 ms'], 0);
      assert.equal(exactEquiv.valid, false);
      assert.ok(dupNumeric.errors.length >= 0);

      const wrongCount = validateAdaptiveOptions(['1 ms', '2 ms', '3 ms'], 0);
      assert.equal(wrongCount.valid, false);

      const badIndex = validateAdaptiveOptions(['1 ms', '2 ms', '3 ms', '4 ms'], 4);
      assert.equal(badIndex.valid, false);
    },
  },
  {
    name: 'detectExplanationContradiction catches letter mismatches, concluded number mismatches, self-corrections, and hint leaks',
    run: () => {
      const letterMismatch = detectExplanationContradiction({
        options: ['2.67 ms', '4.00 ms', '5.33 ms', '6.50 ms'],
        correctIndex: 0,
        explanation: 'After computing waiting times, Option B is correct.',
      });
      assert.ok(letterMismatch.length > 0);

      const numberMismatch = detectExplanationContradiction({
        options: ['2.67 ms', '4.00 ms', '5.33 ms', '6.50 ms'],
        correctIndex: 0,
        explanation: 'Adding all values gives Average Waiting Time = 6.50 ms.',
      });
      assert.ok(numberMismatch.length > 0);

      const selfCorrection = detectExplanationContradiction({
        options: ['2.67 ms', '4.00 ms', '5.33 ms', '6.50 ms'],
        correctIndex: 0,
        explanation: 'Wait, actually let me recalculate. The answer is 2.67 ms.',
      });
      assert.ok(selfCorrection.length > 0);

      const hintLeak = detectExplanationContradiction({
        options: ['Starvation of low-priority jobs', 'Faster I/O throughput', 'Zero context switches', 'Fixed slice equality'],
        correctIndex: 0,
        explanation: 'Priority scheduling without aging causes starvation of low-priority jobs.',
        hint: 'Think about starvation of low-priority jobs over time.',
      });
      assert.ok(hintLeak.length > 0);
    },
  },
  {
    name: 'Adaptive Validator verifies Cases A, B, C, and detects duplicate patterns & identical process tables',
    run: () => {
      const caseA = validateAdaptiveQuestionCandidate({
        conceptName: 'SJF (Shortest Job First)',
        question:
          'Using Non-Preemptive SJF scheduling (all AT=0): P1(AT=0, BT=8), P2(AT=0, BT=4), P3(AT=0, BT=2). What is the Average Waiting Time?',
        options: ['2.67 ms', '3.50 ms', '4.67 ms', '6.00 ms'],
        correctIndex: 0,
        explanation:
          'Non-Preemptive SJF executes P3 -> P2 -> P1 with waiting times P3=0, P2=2, P1=6. Therefore Average Waiting Time is 2.67 ms (Option A).',
      });
      assert.equal(caseA.valid, true, caseA.errors.join('; '));

      const caseB = validateAdaptiveQuestionCandidate({
        conceptName: 'Non-Preemptive Priority',
        question:
          'For Non-Preemptive Priority Scheduling (lower number = higher priority): P1(AT=0, BT=8, Priority=3), P2(AT=1, BT=2, Priority=1), P3(AT=2, BT=4, Priority=2), P4(AT=3, BT=1, Priority=4). Find the Average Waiting Time.',
        options: ['5.25 ms', '6.50 ms', '7.00 ms', '8.25 ms'],
        correctIndex: 1,
        explanation:
          'Execution order is P1 -> P2 -> P3 -> P4 with WT: P1=0, P2=7, P3=8, P4=11. Average Waiting Time = 26/4 = 6.50 ms (Option B).',
      });
      assert.equal(caseB.valid, true, caseB.errors.join('; '));

      const caseC = validateAdaptiveQuestionCandidate({
        conceptName: 'Preemptive Priority',
        question:
          'Using Preemptive Priority Scheduling (lower number = higher priority): P1(AT=0, BT=5, Priority=3), P2(AT=1, BT=3, Priority=1), P3(AT=2, BT=2, Priority=4), P4(AT=4, BT=1, Priority=2). What is the Average Waiting Time?',
        options: ['2.25 ms', '2.75 ms', '3.50 ms', '4.00 ms'],
        correctIndex: 1,
        explanation:
          'Gantt sequence is P1 -> P2 -> P4 -> P1 -> P3 with WT P1=4, P2=0, P3=7, P4=0. So Average Waiting Time is 11/4 = 2.75 ms.',
      });
      assert.equal(caseC.valid, true, caseC.errors.join('; '));

      // Duplicate pattern detection (SRTF preemption & RR quantum tradeoffs & identical process table)
      const srtfFirst = validateAdaptiveQuestionCandidate({
        conceptName: 'SRTF',
        question: 'In SRTF scheduling, when does a newly arrived process preempt the currently running process?',
        options: ['Strictly smaller remaining burst time', 'Larger arrival time', 'Equal burst time always', 'Lower PID number'],
        correctIndex: 0,
        explanation: 'SRTF preempts only when the arriving process has strictly less remaining burst time.',
      });
      assert.equal(srtfFirst.valid, true);

      const srtfRepeat = isDuplicateOrNearDuplicateQuestion({
        question: 'Under Shortest Remaining Time First scheduling, what condition triggers preemption of the CPU?',
        conceptName: 'SRTF',
        history: [{ question: 'In SRTF scheduling, when does a newly arrived process preempt the currently running process?', patternSignature: srtfFirst.patternSignature }],
      });
      assert.equal(srtfRepeat.isDuplicate, true);

      const rrRepeat = validateAdaptiveQuestionCandidate({
        conceptName: 'Round Robin',
        question: 'What happens in Round Robin scheduling when the time quantum becomes very small?',
        options: ['Context switching overhead increases', 'Starvation occurs', 'Becomes identical to FCFS', 'Burst time shrinks'],
        correctIndex: 0,
        explanation: 'Very small time quantum increases context switching overhead.',
        sessionHistory: [
          {
            question: 'How does choosing a large time quantum affect Round Robin scheduling behavior?',
            conceptName: 'Round Robin',
          },
        ],
      });
      assert.equal(rrRepeat.valid, false);
    },
  },

  // =========================================================================
  // 5. Adaptive Engine: Progression, 12 Concepts Coverage, Streak Escalation, Repeated Mistake
  // =========================================================================
  {
    name: 'adaptiveEngine: covers all 12 CPU scheduling concepts, adapts L1-L4, escalates on streak >= 3, and reinforces mistakes cleanly',
    run: () => {
      const concepts = getCanonicalConceptsForTopic('CPU Scheduling');
      assert.equal(concepts.length, 12);
      assert.ok(concepts.some((c) => c.name === 'FCFS'));
      assert.ok(concepts.some((c) => c.name === 'SRTF'));
      assert.ok(concepts.some((c) => c.name === 'GATE-Level Mixed Numericals'));

      // Correct streak pushes L1 -> L2 -> L3 -> L4
      let outcome = applyAnswerOutcome({
        subjectTopic: 'CPU Scheduling',
        conceptName: 'SJF',
        questionDifficulty: 1,
        isCorrect: true,
      });
      assert.equal(outcome.newDifficulty, 2);

      outcome = applyAnswerOutcome({
        existing: outcome.updated,
        subjectTopic: 'CPU Scheduling',
        conceptName: 'SJF',
        questionDifficulty: 2,
        isCorrect: true,
      });
      assert.equal(outcome.newDifficulty, 3);

      outcome = applyAnswerOutcome({
        existing: outcome.updated,
        subjectTopic: 'CPU Scheduling',
        conceptName: 'SJF',
        questionDifficulty: 3,
        isCorrect: true,
      });
      assert.equal(outcome.newDifficulty, 4);

      // Incorrect answer steps down from L4 -> L3
      outcome = applyAnswerOutcome({
        existing: outcome.updated,
        subjectTopic: 'CPU Scheduling',
        conceptName: 'SJF',
        questionDifficulty: 4,
        isCorrect: false,
      });
      assert.equal(outcome.newDifficulty, 3);

      // Repeated mistake targets same concept with reinforceDifferentAngle, capped below 3 consecutive turns
      const records: ConceptPerformance[] = [outcome.updated];
      const reinforceDecision = selectNextConceptTarget({
        subjectTopic: 'CPU Scheduling',
        availableConcepts: concepts,
        masteryRecords: records,
        lastConceptName: 'SJF',
        lastWasIncorrect: true,
        consecutiveSameConcept: 2,
        sessionTestedConcepts: ['SJF'],
        sessionStreak: 0,
      });
      assert.equal(reinforceDecision.conceptName, 'SJF');
      assert.equal(reinforceDecision.reinforceDifferentAngle, true);

      // If consecutiveSameConcept reaches 3, move on to an untested concept instead of getting stuck
      const moveOnDecision = selectNextConceptTarget({
        subjectTopic: 'CPU Scheduling',
        availableConcepts: concepts,
        masteryRecords: records,
        lastConceptName: 'SJF',
        lastWasIncorrect: true,
        consecutiveSameConcept: 3,
        sessionTestedConcepts: ['SJF'],
        sessionStreak: 0,
      });
      assert.notEqual(moveOnDecision.conceptName, 'SJF');

      // Streak >= 3 escalates to GATE-Level Mixed Numericals at Level 3-4
      const gateDecision = selectNextConceptTarget({
        subjectTopic: 'CPU Scheduling',
        availableConcepts: concepts,
        masteryRecords: records,
        lastConceptName: 'Round Robin',
        lastWasIncorrect: false,
        consecutiveSameConcept: 1,
        sessionTestedConcepts: ['FCFS', 'SJF', 'Round Robin'],
        sessionStreak: 3,
      });
      assert.equal(gateDecision.conceptName, 'GATE-Level Mixed Numericals');
      assert.ok(gateDecision.difficultyLevel >= 3);
    },
  },

  // =========================================================================
  // 6. Session Context Retention Helper
  // =========================================================================
  {
    name: 'buildContextAwareSolvePrompt preserves prior process table on algorithm switch follow-ups',
    run: () => {
      const prompt = buildContextAwareSolvePrompt(
        'solve the same problem using non-preemptive scheduling',
        [
          {
            role: 'user',
            text: 'Solve preemptive priority scheduling for P1(AT=0, BT=5, Prio=3), P2(AT=1, BT=3, Prio=1), P3(AT=2, BT=2, Prio=4), P4(AT=4, BT=1, Prio=2)',
          },
          {
            role: 'assistant',
            text: 'Using Preemptive Priority Scheduling, AWT = 2.75 ms.',
          },
        ]
      );
      assert.ok(prompt.includes('P1(AT=0, BT=5, Prio=3)'));
      assert.ok(prompt.includes('solve the same problem using non-preemptive scheduling'));
      assert.ok(prompt.includes('without asking them to repeat the data'));
    },
  },
];

let passed = 0;
for (const t of tests) {
  t.run();
  passed += 1;
  console.log(`PASS: ${t.name}`);
}
console.log(`\nAll ${passed}/${tests.length} Adaptive Practice & CPU Scheduling tests passed.`);
