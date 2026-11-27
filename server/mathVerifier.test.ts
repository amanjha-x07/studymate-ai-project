import assert from 'node:assert/strict';
import { normalizeMathExpression, verifyMathSolution } from './mathVerifier.ts';

interface TestCase {
  name: string;
  run: () => void;
}

const tests: TestCase[] = [
  {
    name: '150 km / 3 hours = 50 km/h with unitless expectedNumericOrMatrixResult',
    run: () => {
      const res = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its average speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
        },
        '50 km/h'
      );
      assert.equal(res.status, 'verified', res.details);
    },
  },
  {
    name: '150 km / 3 hours = 50,000 m/h (thousands comma + equivalent unit conversion)',
    run: () => {
      const res = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its average speed in m/h.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
        },
        '50,000 m/h'
      );
      assert.equal(res.status, 'verified', res.details);
    },
  },
  {
    name: '150 km / 3 hours with unitless expected in converted unit (50000) and 50,000 m/h',
    run: () => {
      const res = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its average speed in m/h.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / (3 hours)',
          expectedNumericOrMatrixResult: '50000',
        },
        '50,000 m/h'
      );
      assert.equal(res.status, 'verified', res.details);
    },
  },
  {
    name: '150 km / 3 hours rounded conversion to m/s (13.89 m/s)',
    run: () => {
      const res = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its average speed in m/s.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '13.89',
        },
        '13.89 m/s'
      );
      assert.equal(res.status, 'verified', res.details);
    },
  },
  {
    name: 'Equivalent unit conversions across mechanics, energy, power, density, pressure, temperature',
    run: () => {
      const speedRes = verifyMathSolution(
        'Convert 72 km/h to m/s.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '72 km/h',
          expectedNumericOrMatrixResult: '72',
        },
        '20 m/s'
      );
      assert.equal(speedRes.status, 'verified', speedRes.details);

      const energyRes = verifyMathSolution(
        'Work done by 10 N force over 5 m.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '10 N * 5 m',
          expectedNumericOrMatrixResult: '50',
        },
        '50 J'
      );
      assert.equal(energyRes.status, 'verified', energyRes.details);

      const forceRes = verifyMathSolution(
        'Force for mass 5 kg and acceleration 2 m/s^2.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '5 kg * 2 m/s^2',
          expectedNumericOrMatrixResult: '10',
        },
        '10 N'
      );
      assert.equal(forceRes.status, 'verified', forceRes.details);

      const densityRes = verifyMathSolution(
        'Density of water.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '1000 kg / 1 m^3',
          expectedNumericOrMatrixResult: '1000',
        },
        '1 g/cm^3'
      );
      assert.equal(densityRes.status, 'verified', densityRes.details);

      const pressureRes = verifyMathSolution(
        'Force from 200 Pa over 2 m^2.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '200 Pa * 2 m^2',
          expectedNumericOrMatrixResult: '400',
        },
        '400 N'
      );
      assert.equal(pressureRes.status, 'verified', pressureRes.details);

      const powerRes = verifyMathSolution(
        'Power when 100 J is used in 5 s.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '100 J / 5 s',
          expectedNumericOrMatrixResult: '20',
        },
        '20 W'
      );
      assert.equal(powerRes.status, 'verified', powerRes.details);

      const tempRes = verifyMathSolution(
        'Convert 32 °F to Celsius.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '32 °F',
          expectedNumericOrMatrixResult: '32',
        },
        '0 °C'
      );
      assert.equal(tempRes.status, 'verified', tempRes.details);
    },
  },
  {
    name: 'Rejects incorrect numerical magnitudes with valid units',
    run: () => {
      const wrongSameUnit = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
        },
        '100 km/h'
      );
      assert.equal(wrongSameUnit.status, 'failed');

      const wrongConvertedUnit = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
        },
        '50 m/h'
      );
      assert.equal(wrongConvertedUnit.status, 'failed');

      const wrongSpecNumber = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '99',
        },
        '50 km/h'
      );
      assert.equal(wrongSpecNumber.status, 'failed');

      const missingUnitInFinal = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
        },
        '50'
      );
      assert.equal(missingUnitInFinal.status, 'failed');
    },
  },
  {
    name: 'Rejects dimensionally incompatible units',
    run: () => {
      const distInsteadOfSpeed = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
        },
        '50 km'
      );
      assert.equal(distInsteadOfSpeed.status, 'failed');

      const accelInsteadOfSpeed = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50 km/h',
        },
        '50 m/s^2'
      );
      assert.equal(accelInsteadOfSpeed.status, 'failed');

      const jouleInsteadOfWatt = verifyMathSolution(
        'Power when 100 J is used in 5 s.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '100 J / 5 s',
          expectedNumericOrMatrixResult: '20',
        },
        '20 J'
      );
      assert.equal(jouleInsteadOfWatt.status, 'failed');

      const pureMathWithUnit = verifyMathSolution(
        '150 / 3',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 / 3',
          expectedNumericOrMatrixResult: '50',
        },
        '50 km/h'
      );
      assert.equal(pureMathWithUnit.status, 'failed');

      const pureAlgebraWithUnit = verifyMathSolution(
        '2x + 5 = 17',
        {
          problemType: 'equation',
          equationLhs: '2*x + 5',
          equationRhs: '17',
          variableName: 'x',
          candidateSolutions: ['6'],
        },
        'x = 6 m'
      );
      assert.equal(pureAlgebraWithUnit.status, 'failed');
    },
  },
  {
    name: 'Preserves unitless mathematical answers, fractions, decimals, and derivatives',
    run: () => {
      const arith = verifyMathSolution(
        '150 / 3',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 / 3',
          expectedNumericOrMatrixResult: '50',
        },
        '50'
      );
      assert.equal(arith.status, 'verified', arith.details);

      const frac = verifyMathSolution(
        '3/4 + 5/8',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '3/4 + 5/8',
          expectedNumericOrMatrixResult: '11/8',
        },
        '1 3/8'
      );
      assert.equal(frac.status, 'verified', frac.details);

      const roundedDec = verifyMathSolution(
        '1 / 3',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '1 / 3',
          expectedNumericOrMatrixResult: '1/3',
        },
        '0.3333'
      );
      assert.equal(roundedDec.status, 'verified', roundedDec.details);

      const wrongDec = verifyMathSolution(
        '1 / 3',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '1 / 3',
          expectedNumericOrMatrixResult: '1/3',
        },
        '0.34'
      );
      assert.equal(wrongDec.status, 'failed');

      const deriv = verifyMathSolution(
        'Differentiate x^3 + 2x',
        {
          problemType: 'calculus',
          derivativeCheck: {
            originalExpr: 'x^3 + 2*x',
            variable: 'x',
            claimedDerivative: '3*x^2 + 2',
          },
        },
        '3x^2 + 2'
      );
      assert.equal(deriv.status, 'verified', deriv.details);
    },
  },
  {
    name: 'Preserves Complex numbers, Matrices, Equations, and safe comma handling',
    run: () => {
      const comp = verifyMathSolution(
        'Compute (2+3i)(1-i)',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '(2 + 3i) * (1 - i)',
          expectedNumericOrMatrixResult: '5 + i',
        },
        '5 + i'
      );
      assert.equal(comp.status, 'verified', comp.details);

      const mat = verifyMathSolution(
        'Multiply [[1,2],[3,4]] and [[2,0],[1,2]]',
        {
          problemType: 'matrix',
          expressionToEvaluate: '[[1,2],[3,4]] * [[2,0],[1,2]]',
          expectedNumericOrMatrixResult: '[[4,4],[10,8]]',
        },
        '[[4, 4], [10, 8]]'
      );
      assert.equal(mat.status, 'verified', mat.details);

      // Ensure comma-stripping never corrupts matrices or function arguments
      assert.equal(normalizeMathExpression('[[1,000],[2,000]]'), '[[1,000],[2,000]]');
      assert.equal(normalizeMathExpression('max(1,000)'), 'max(1,000)');
      assert.equal(normalizeMathExpression('50,000 m/h'), '50000*m/h');

      const matThousandsPreserved = verifyMathSolution(
        'Add [[1,000],[2,000]] and [[0,1],[1,0]]',
        {
          problemType: 'matrix',
          expressionToEvaluate: '[[1,000],[2,000]] + [[0,1],[1,0]]',
          expectedNumericOrMatrixResult: '[[1,1],[3,0]]',
        },
        '[[1, 1], [3, 0]]'
      );
      assert.equal(matThousandsPreserved.status, 'verified', matThousandsPreserved.details);

      const quad = verifyMathSolution(
        '2x^2 - 5x + 2 = 0',
        {
          problemType: 'equation',
          equationLhs: '2*x^2 - 5*x + 2',
          equationRhs: '0',
          variableName: 'x',
          candidateSolutions: ['0.5', '2'],
        },
        'x = 1/2, x = 2'
      );
      assert.equal(quad.status, 'verified', quad.details);

      const unitEq = verifyMathSolution(
        'v * 3 hours = 150 km',
        {
          problemType: 'equation',
          equationLhs: 'v * (3 hours)',
          equationRhs: '150 km',
          variableName: 'v',
          candidateSolutions: ['50 km/h'],
        },
        '50,000 m/h'
      );
      assert.equal(unitEq.status, 'verified', unitEq.details);
    },
  },
  {
    name: 'Ambiguous or unsupported unit cases are marked unverified, never verified',
    run: () => {
      const unitlessSpecWordProblem = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 / 3',
          expectedNumericOrMatrixResult: '50',
        },
        '50 km/h'
      );
      assert.equal(unitlessSpecWordProblem.status, 'unverified');

      const unitlessEqWordProblem = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed v.',
        {
          problemType: 'equation',
          equationLhs: 'v * 3',
          equationRhs: '150',
          variableName: 'v',
          candidateSolutions: ['50'],
        },
        '50 km/h'
      );
      assert.equal(unitlessEqWordProblem.status, 'unverified');

      const unsupportedProseUnit = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'arithmetic',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
        },
        '50 km per hour'
      );
      assert.equal(unsupportedProseUnit.status, 'unverified');

      const generalWithIntermediateAndProseFinal = verifyMathSolution(
        'A car travels 150 km in 3 hours. Find its speed.',
        {
          problemType: 'general',
          expressionToEvaluate: '150 km / 3 hours',
          expectedNumericOrMatrixResult: '50',
          intermediateChecks: [
            { label: 'Distance', expression: '150', claimedValue: '150' },
          ],
        },
        '50 km per hour'
      );
      assert.equal(generalWithIntermediateAndProseFinal.status, 'unverified');
    },
  },
  {
    name: 'LCS: verifies exact length and distinct LCS strings/count and catches incorrect distinct count, duplicates, and missed strings',
    run: () => {
      // Exact match for "ABCBDAB" vs "BDCABA": LCS length 4, 3 distinct strings: BCBA, BDAB, BCAB
      const validLcs = verifyMathSolution(
        'Find the LCS length and all distinct LCS strings of ABCBDAB and BDCABA.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'lcs',
            stringA: 'ABCBDAB',
            stringB: 'BDCABA',
            claimedLcsLength: 4,
            claimedDistinctLcsCount: 3,
            claimedDistinctLcsStrings: ['BCAB', 'BCBA', 'BDAB'],
          },
        },
        'LCS length = 4; 3 distinct LCS: BCAB, BCBA, BDAB'
      );
      assert.equal(validLcs.status, 'verified', validLcs.details);

      // Correct length (4), wrong count (2 instead of 3) -> MUST fail with corrected result
      const wrongCount = verifyMathSolution(
        'Find the LCS length and number of distinct LCS strings of ABCBDAB and BDCABA.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'lcs',
            stringA: 'ABCBDAB',
            stringB: 'BDCABA',
            claimedLcsLength: 4,
            claimedDistinctLcsCount: 2,
            claimedDistinctLcsStrings: ['BCAB', 'BCBA'],
          },
        },
        'LCS length = 4; 2 distinct LCS: BCAB, BCBA'
      );
      assert.equal(wrongCount.status, 'failed');
      assert.ok(wrongCount.computedResult?.includes('3 distinct LCS'), wrongCount.computedResult);
      assert.ok(wrongCount.details.includes('BDAB'), wrongCount.details);

      // Duplicate LCS strings counted as distinct -> MUST fail
      const duplicateClaim = verifyMathSolution(
        'Count distinct LCS strings of abcb and bdcab.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'lcs',
            stringA: 'abcb',
            stringB: 'bdcab',
            claimedLcsLength: 3,
            claimedDistinctLcsCount: 2,
            claimedDistinctLcsStrings: ['bcb', 'bcb'],
          },
        },
        'LCS length = 3; 2 distinct LCS: bcb, bcb'
      );
      assert.equal(duplicateClaim.status, 'failed');

      // Repeated chars: "aabb" and "baba" -> LCS length 2, distinct LCS strings: aa, ab, bb (3 distinct)
      const repeatedCharValid = verifyMathSolution(
        'Find the LCS length and all distinct LCS of aabb and baba.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'lcs',
            stringA: 'aabb',
            stringB: 'baba',
            claimedLcsLength: 2,
            claimedDistinctLcsCount: 3,
            claimedDistinctLcsStrings: ['aa', 'ab', 'bb'],
          },
        },
        'LCS length = 2; 3 distinct LCS'
      );
      assert.equal(repeatedCharValid.status, 'verified', repeatedCharValid.details);

      // Disjoint strings edge case -> LCS length 0
      const zeroLcs = verifyMathSolution(
        'Find the LCS length of ABC and XYZ.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'lcs',
            stringA: 'ABC',
            stringB: 'XYZ',
            claimedLcsLength: 0,
          },
        },
        '0'
      );
      assert.equal(zeroLcs.status, 'verified', zeroLcs.details);
    },
  },
  {
    name: 'Subset Sum: catches missed valid subsets, duplicate misuse, wrong sums, and verifies complete subset sets',
    run: () => {
      // [3, 34, 4, 12, 5, 2], target 9 -> [4, 5] and [2, 3, 4]
      const complete = verifyMathSolution(
        'Find all subsets of {3, 34, 4, 12, 5, 2} that sum to 9.',
        {
          problemType: 'algorithm',
          algorithmSpec: {
            algorithmType: 'subset_sum',
            numbers: [3, 34, 4, 12, 5, 2],
            targetSum: 9,
            claimedSubsetExists: true,
            claimedSubsets: [
              [4, 5],
              [3, 4, 2],
            ],
            claimedSubsetCount: 2,
            requireAllSubsets: true,
          },
        },
        '[4, 5] and [2, 3, 4]'
      );
      assert.equal(complete.status, 'verified', complete.details);

      // Missed valid subset [2, 3, 4] -> MUST fail and identify missed subset
      const missedSubset = verifyMathSolution(
        'Find all subsets of {3, 34, 4, 12, 5, 2} that sum to 9.',
        {
          problemType: 'algorithm',
          algorithmSpec: {
            algorithmType: 'subset_sum',
            numbers: [3, 34, 4, 12, 5, 2],
            targetSum: 9,
            claimedSubsetExists: true,
            claimedSubsets: [[4, 5]],
            claimedSubsetCount: 1,
            requireAllSubsets: true,
          },
        },
        '[4, 5]'
      );
      assert.equal(missedSubset.status, 'failed');
      assert.ok(missedSubset.details.includes('[2, 3, 4]'), missedSubset.details);

      // FinalAnswer omitted one subset even though spec had both -> MUST fail
      const missedInFinal = verifyMathSolution(
        'Find subsets of {2, 2, 4} summing to 4.',
        {
          problemType: 'algorithm',
          algorithmSpec: {
            algorithmType: 'subset_sum',
            numbers: [2, 2, 4],
            targetSum: 4,
            claimedSubsetExists: true,
            claimedSubsets: [[2, 2], [4]],
            requireAllSubsets: true,
          },
        },
        '[4]'
      );
      assert.equal(missedInFinal.status, 'failed');

      // Reuses single element illegally ([3, 3] when only one 3 exists) -> MUST fail
      const duplicateMisuse = verifyMathSolution(
        'Find a subset of {3, 5, 7} summing to 6.',
        {
          problemType: 'algorithm',
          algorithmSpec: {
            algorithmType: 'subset_sum',
            numbers: [3, 5, 7],
            targetSum: 6,
            claimedSubsetExists: true,
            claimedSubsets: [[3, 3]],
          },
        },
        '[3, 3]'
      );
      assert.equal(duplicateMisuse.status, 'failed');

      // Impossible target verified cleanly
      const noSubset = verifyMathSolution(
        'Does any subset of {2, 4, 6} sum to 5?',
        {
          problemType: 'algorithm',
          algorithmSpec: {
            algorithmType: 'subset_sum',
            numbers: [2, 4, 6],
            targetSum: 5,
            claimedSubsetExists: false,
            claimedSubsets: [],
          },
        },
        'No subset exists'
      );
      assert.equal(noSubset.status, 'verified', noSubset.details);
    },
  },
  {
    name: 'Weighted Interval Scheduling: enforces global optimality and rejects suboptimal or overlapping schedules',
    run: () => {
      const intervals = [
        { id: 'J1', start: 1, end: 3, weight: 5 },
        { id: 'J2', start: 2, end: 5, weight: 6 },
        { id: 'J3', start: 4, end: 6, weight: 5 },
        { id: 'J4', start: 6, end: 7, weight: 4 },
        { id: 'J5', start: 5, end: 8, weight: 11 },
        { id: 'J6', start: 7, end: 9, weight: 2 },
      ];
      // Optimal is J2 (2..5, w=6) + J5 (5..8, w=11) = 17
      const optimal = verifyMathSolution(
        'Find the maximum weight non-overlapping interval schedule.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'weighted_interval_scheduling',
            intervals,
            claimedMaxWeight: 17,
            claimedSelectedIntervals: [
              { id: 'J2', start: 2, end: 5, weight: 6 },
              { id: 'J5', start: 5, end: 8, weight: 11 },
            ],
          },
        },
        'Maximum weight = 17 (select J2 and J5)'
      );
      assert.equal(optimal.status, 'verified', optimal.details);

      // Suboptimal valid non-overlapping schedule (J1 + J3 + J6 = 12 < 17) -> MUST fail
      const suboptimal = verifyMathSolution(
        'Find the maximum weight non-overlapping interval schedule.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'weighted_interval_scheduling',
            intervals,
            claimedMaxWeight: 12,
            claimedSelectedIntervals: [
              { id: 'J1', start: 1, end: 3, weight: 5 },
              { id: 'J3', start: 4, end: 6, weight: 5 },
              { id: 'J6', start: 7, end: 9, weight: 2 },
            ],
          },
        },
        'Maximum weight = 12'
      );
      assert.equal(suboptimal.status, 'failed');
      assert.ok(suboptimal.computedResult?.includes('17'), suboptimal.computedResult);

      // Overlapping intervals (J1 [1,3] + J2 [2,5] + J5 [5,8]) -> MUST fail
      const overlapping = verifyMathSolution(
        'Find the maximum weight non-overlapping interval schedule.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'weighted_interval_scheduling',
            intervals,
            claimedMaxWeight: 22,
            claimedSelectedIntervals: [
              { id: 'J1', start: 1, end: 3, weight: 5 },
              { id: 'J2', start: 2, end: 5, weight: 6 },
              { id: 'J5', start: 5, end: 8, weight: 11 },
            ],
          },
        },
        'Maximum weight = 22'
      );
      assert.equal(overlapping.status, 'failed');
    },
  },
  {
    name: 'Prims Algorithm (MST): verifies selected edges, cut order, connectivity, cycle-freedom, total weight, and clear finalAnswer reporting',
    run: () => {
      const vertices = ['A', 'B', 'C', 'D', 'E'];
      const edges = [
        { u: 'A', v: 'B', weight: 2 },
        { u: 'A', v: 'C', weight: 3 },
        { u: 'B', v: 'C', weight: 1 },
        { u: 'B', v: 'D', weight: 4 },
        { u: 'C', v: 'D', weight: 5 },
        { u: 'C', v: 'E', weight: 6 },
        { u: 'D', v: 'E', weight: 2 },
      ];
      // Prim from A: (A,B,2) -> (B,C,1) -> (B,D,4) -> (D,E,2), total = 9
      const validMst = verifyMathSolution(
        'Find the MST using Prims algorithm starting at A.',
        {
          problemType: 'graph',
          algorithmSpec: {
            algorithmType: 'mst_prim',
            vertices,
            edges,
            startVertex: 'A',
            claimedMstWeight: 9,
            claimedMstEdges: [
              { u: 'A', v: 'B', weight: 2 },
              { u: 'B', v: 'C', weight: 1 },
              { u: 'B', v: 'D', weight: 4 },
              { u: 'D', v: 'E', weight: 2 },
            ],
          },
        },
        'Selected MST edges: (A, B, w=2), (B, C, w=1), (B, D, w=4), (D, E, w=2); Total Weight = 9'
      );
      assert.equal(validMst.status, 'verified', validMst.details);

      // Missing edge list in finalAnswer (only states total weight "9") -> MUST fail
      const unclearFinalAnswer = verifyMathSolution(
        'Find the MST using Prims algorithm starting at A.',
        {
          problemType: 'graph',
          algorithmSpec: {
            algorithmType: 'mst_prim',
            vertices,
            edges,
            startVertex: 'A',
            claimedMstWeight: 9,
            claimedMstEdges: [
              { u: 'A', v: 'B', weight: 2 },
              { u: 'B', v: 'C', weight: 1 },
              { u: 'B', v: 'D', weight: 4 },
              { u: 'D', v: 'E', weight: 2 },
            ],
          },
        },
        'Total weight is 9'
      );
      assert.equal(unclearFinalAnswer.status, 'failed');

      // Cycle in claimed edges -> MUST fail
      const cycleMst = verifyMathSolution(
        'Find the MST using Prims algorithm starting at A.',
        {
          problemType: 'graph',
          algorithmSpec: {
            algorithmType: 'mst_prim',
            vertices,
            edges,
            startVertex: 'A',
            claimedMstWeight: 11,
            claimedMstEdges: [
              { u: 'A', v: 'B', weight: 2 },
              { u: 'B', v: 'C', weight: 1 },
              { u: 'A', v: 'C', weight: 3 },
              { u: 'C', v: 'D', weight: 5 },
            ],
          },
        },
        'Edges: A-B, B-C, A-C, C-D; Total Weight = 11'
      );
      assert.equal(cycleMst.status, 'failed');

      // Wrong Prim cut order (picks D-E before B-D, even though D not in cut yet) -> MUST fail
      const wrongCutOrder = verifyMathSolution(
        'Find the MST using Prims algorithm starting at A.',
        {
          problemType: 'graph',
          algorithmSpec: {
            algorithmType: 'mst_prim',
            vertices,
            edges,
            startVertex: 'A',
            claimedMstWeight: 9,
            claimedMstEdges: [
              { u: 'A', v: 'B', weight: 2 },
              { u: 'B', v: 'C', weight: 1 },
              { u: 'D', v: 'E', weight: 2 },
              { u: 'B', v: 'D', weight: 4 },
            ],
          },
        },
        'Edges: A-B, B-C, D-E, B-D; Total Weight = 9'
      );
      assert.equal(wrongCutOrder.status, 'failed');

      // Tie-weight edges: alternative valid Prim selection accepted
      const tieVertices = ['A', 'B', 'C'];
      const tieEdges = [
        { u: 'A', v: 'B', weight: 2 },
        { u: 'A', v: 'C', weight: 2 },
        { u: 'B', v: 'C', weight: 2 },
      ];
      const validTieMst = verifyMathSolution(
        'Find the MST using Prims algorithm starting at A.',
        {
          problemType: 'graph',
          algorithmSpec: {
            algorithmType: 'mst_prim',
            vertices: tieVertices,
            edges: tieEdges,
            startVertex: 'A',
            claimedMstWeight: 4,
            claimedMstEdges: [
              { u: 'A', v: 'C', weight: 2 },
              { u: 'B', v: 'C', weight: 2 },
            ],
          },
        },
        'Selected edges: (A, C), (B, C); Total weight = 4'
      );
      assert.equal(validTieMst.status, 'verified', validTieMst.details);
    },
  },
  {
    name: 'Combinatorics, 0/1 Knapsack, and Shortest Path deterministic checks and unverified guards',
    run: () => {
      const combOk = verifyMathSolution(
        'Compute C(20, 10).',
        {
          problemType: 'combinatorics',
          algorithmSpec: {
            algorithmType: 'combinatorics',
            combinatoricsOp: 'nCr',
            n: 20,
            r: 10,
            claimedCount: '184756',
          },
        },
        '184,756'
      );
      assert.equal(combOk.status, 'verified', combOk.details);

      const combBad = verifyMathSolution(
        'Compute C(20, 10).',
        {
          problemType: 'combinatorics',
          algorithmSpec: {
            algorithmType: 'combinatorics',
            combinatoricsOp: 'nCr',
            n: 20,
            r: 10,
            claimedCount: '184750',
          },
        },
        '184,750'
      );
      assert.equal(combBad.status, 'failed');

      const knapsackOk = verifyMathSolution(
        '0/1 Knapsack capacity 7.',
        {
          problemType: 'dp',
          algorithmSpec: {
            algorithmType: 'knapsack_01',
            knapsackCapacity: 7,
            knapsackItems: [
              { weight: 1, value: 1 },
              { weight: 3, value: 4 },
              { weight: 4, value: 5 },
              { weight: 5, value: 7 },
            ],
            claimedKnapsackValue: 9,
          },
        },
        '9'
      );
      assert.equal(knapsackOk.status, 'verified', knapsackOk.details);

      const spBad = verifyMathSolution(
        'Shortest path from A to D.',
        {
          problemType: 'graph',
          algorithmSpec: {
            algorithmType: 'shortest_path',
            edges: [
              { u: 'A', v: 'B', weight: 2 },
              { u: 'B', v: 'D', weight: 3 },
              { u: 'A', v: 'C', weight: 4 },
              { u: 'C', v: 'D', weight: 5 },
            ],
            sourceVertex: 'A',
            targetVertex: 'D',
            claimedShortestDistance: 9,
            claimedPath: ['A', 'C', 'D'],
          },
        },
        'Distance 9 via A -> C -> D'
      );
      assert.equal(spBad.status, 'failed');

      // Partial intermediate checks on 'general' MUST stay 'unverified', NEVER 'verified'
      const partialGeneral = verifyMathSolution(
        'Find the distinct LCS strings of ABCBDAB and BDCABA.',
        {
          problemType: 'general',
          intermediateChecks: [{ label: 'Check', expression: '2 + 2', claimedValue: '4' }],
        },
        '4'
      );
      assert.equal(partialGeneral.status, 'unverified');

      // Trivial constant echo on algorithmic problem without algorithmSpec MUST stay 'unverified'
      const constantEchoAlgo = verifyMathSolution(
        'Find the longest common subsequence length and distinct LCS count of ABCBDAB and BDCABA.',
        {
          problemType: 'general',
          expressionToEvaluate: '4',
          expectedNumericOrMatrixResult: '4',
        },
        '4'
      );
      assert.equal(constantEchoAlgo.status, 'unverified');

      // Oversized Subset Sum (n > 22) MUST report 'unverified'
      const oversizedSubset = verifyMathSolution(
        'Find a subset summing to 10.',
        {
          problemType: 'algorithm',
          algorithmSpec: {
            algorithmType: 'subset_sum',
            numbers: Array.from({ length: 24 }, (_, i) => i + 1),
            targetSum: 10,
            claimedSubsetExists: true,
            claimedSubsets: [[1, 9]],
          },
        },
        '[1, 9]'
      );
      assert.equal(oversizedSubset.status, 'unverified');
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
