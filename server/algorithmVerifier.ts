import {
  formatSchedulingNumber,
  isCpuSchedulingText,
  normalizeSchedulingAlgorithm,
  solveCpuScheduling,
  tryParseCpuSchedulingFromText,
  type CpuProcessInput,
  type PriorityDirection,
  type SchedulingAlgorithm,
} from './cpuScheduler.ts';

export type AlgorithmType =
  | 'lcs'
  | 'subset_sum'
  | 'weighted_interval_scheduling'
  | 'mst_prim'
  | 'knapsack_01'
  | 'combinatorics'
  | 'shortest_path'
  | 'cpu_scheduling';

export interface AlgorithmInterval {
  id?: string;
  start: number;
  end: number;
  weight: number;
}

export interface AlgorithmEdge {
  u: string;
  v: string;
  weight: number;
}

export interface AlgorithmKnapsackItem {
  weight: number;
  value: number;
}

export interface AlgorithmVerificationSpec {
  algorithmType: AlgorithmType;
  // LCS
  stringA?: string;
  stringB?: string;
  claimedLcsLength?: number;
  claimedDistinctLcsCount?: number;
  claimedDistinctLcsStrings?: string[];
  // Subset Sum
  numbers?: number[];
  targetSum?: number;
  claimedSubsetExists?: boolean;
  claimedSubsets?: number[][];
  claimedSubsetCount?: number;
  requireAllSubsets?: boolean;
  // Weighted Interval Scheduling
  intervals?: AlgorithmInterval[];
  claimedMaxWeight?: number;
  claimedSelectedIntervals?: AlgorithmInterval[];
  // Prim's MST
  vertices?: string[];
  edges?: AlgorithmEdge[];
  startVertex?: string;
  claimedMstEdges?: AlgorithmEdge[];
  claimedMstWeight?: number;
  // 0/1 Knapsack
  knapsackCapacity?: number;
  knapsackItems?: AlgorithmKnapsackItem[];
  claimedKnapsackValue?: number;
  // Combinatorics
  combinatoricsOp?: 'nCr' | 'nPr' | 'factorial';
  n?: number;
  r?: number;
  claimedCount?: string | number;
  // Shortest Path (Dijkstra)
  sourceVertex?: string;
  targetVertex?: string;
  claimedShortestDistance?: number;
  claimedPath?: string[];
  // CPU Scheduling
  schedulingAlgorithm?: string;
  processes?: Array<{
    pid: string;
    arrivalTime: number;
    burstTime: number;
    priority?: number;
  }>;
  timeQuantum?: number;
  priorityRule?: 'lower_is_higher' | 'higher_is_higher';
  contextSwitchTime?: number;
  claimedAvgWaitingTime?: number;
  claimedAvgTurnaroundTime?: number;
  claimedCompletionTimes?: Array<{ pid: string; value: number }>;
  claimedWaitingTimes?: Array<{ pid: string; value: number }>;
  claimedTurnaroundTimes?: Array<{ pid: string; value: number }>;
  claimedExecutionOrder?: string[];
}

export interface AlgorithmVerificationOutcome {
  attempted: boolean;
  status: 'verified' | 'unverified' | 'failed';
  details: string;
  computedResult?: string;
  discrepancies: string[];
  verifiedSummary?: string;
}

const EPS = 1e-6;

function numEq(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b));
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(10)));
}

// ============================================================================
// 1. Longest Common Subsequence (Length + Exact Distinct LCS Strings & Count)
// ============================================================================

function isSubsequence(sub: string, full: string): boolean {
  let i = 0;
  let j = 0;
  while (i < sub.length && j < full.length) {
    if (sub[i] === full[j]) i += 1;
    j += 1;
  }
  return i === sub.length;
}

function solveLcsExact(s1: string, s2: string): {
  length: number;
  distinctCount: bigint;
  distinctStrings: string[];
  enumerationTruncated: boolean;
} | null {
  const m = s1.length;
  const n = s2.length;
  if (m * n > 4000) {
    return null;
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      if (s1[i - 1] === s2[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  const lcsLength = dp[m][n];
  if (lcsLength === 0) {
    return {
      length: 0,
      distinctCount: 0n,
      distinctStrings: [],
      enumerationTruncated: false,
    };
  }

  // Exact DP count of distinct non-empty LCS strings
  const cnt: bigint[][] = Array.from({ length: m + 1 }, () => Array<bigint>(n + 1).fill(0n));
  for (let i = 0; i <= m; i += 1) {
    for (let j = 0; j <= n; j += 1) {
      if (dp[i][j] === 0) {
        cnt[i][j] = 1n;
      } else if (s1[i - 1] === s2[j - 1]) {
        cnt[i][j] = cnt[i - 1][j - 1];
      } else {
        let ways = 0n;
        if (dp[i - 1][j] === dp[i][j]) ways += cnt[i - 1][j];
        if (dp[i][j - 1] === dp[i][j]) ways += cnt[i][j - 1];
        if (dp[i - 1][j - 1] === dp[i][j]) ways -= cnt[i - 1][j - 1];
        cnt[i][j] = ways;
      }
    }
  }

  // Memoized deduplicated enumeration (capped safely at 300 distinct strings)
  const MAX_DISTINCT_STRINGS = 300;
  let enumerationTruncated = false;
  const memo = new Map<number, Set<string>>();
  const stride = n + 1;

  const collect = (i: number, j: number): Set<string> => {
    if (dp[i][j] === 0) return new Set(['']);
    const key = i * stride + j;
    const cached = memo.get(key);
    if (cached) return cached;

    const out = new Set<string>();
    if (s1[i - 1] === s2[j - 1]) {
      const prev = collect(i - 1, j - 1);
      for (const str of prev) {
        out.add(str + s1[i - 1]);
        if (out.size > MAX_DISTINCT_STRINGS) {
          enumerationTruncated = true;
          break;
        }
      }
    } else {
      if (dp[i - 1][j] === dp[i][j]) {
        for (const str of collect(i - 1, j)) {
          out.add(str);
          if (out.size > MAX_DISTINCT_STRINGS) {
            enumerationTruncated = true;
            break;
          }
        }
      }
      if (!enumerationTruncated && dp[i][j - 1] === dp[i][j]) {
        for (const str of collect(i, j - 1)) {
          out.add(str);
          if (out.size > MAX_DISTINCT_STRINGS) {
            enumerationTruncated = true;
            break;
          }
        }
      }
    }

    memo.set(key, out);
    return out;
  };

  const distinctSet = collect(m, n);
  const distinctStrings = Array.from(distinctSet).sort();

  return {
    length: lcsLength,
    distinctCount: cnt[m][n],
    distinctStrings,
    enumerationTruncated,
  };
}

function extractDistinctCountFromText(text: string): number | null {
  const patterns = [
    /\b(\d+)\s+distinct\s+(?:lcs|longest\s+common\s+subsequences?|subsequences?)\b/i,
    /\bdistinct\s+(?:lcs(?:\s+strings?)?\s*)?(?:count|number)\s*[:=]\s*(\d+)\b/i,
    /\bnumber\s+of\s+distinct\s+lcs(?:\s+strings?)?\s*(?:is|=|:)\s*(\d+)\b/i,
    /\btotal\s+distinct\s+(?:lcs(?:\s+strings?)?)?\s*(?:is|=|:)\s*(\d+)\b/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

function extractLcsLengthFromText(text: string): number | null {
  const patterns = [
    /\blcs\s+length\s*(?:is|=|:)\s*(\d+)\b/i,
    /\blength\s*(?:of\s+(?:the\s+)?lcs)?\s*(?:is|=|:)\s*(\d+)\b/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return Number(m[1]);
  }
  if (/^\s*\d+\s*$/.test(text)) {
    return Number(text.trim());
  }
  return null;
}

function verifyLCS(
  spec: AlgorithmVerificationSpec,
  detectedQuestion: string,
  finalAnswer?: string
): AlgorithmVerificationOutcome {
  const discrepancies: string[] = [];
  if (typeof spec.stringA !== 'string' || typeof spec.stringB !== 'string') {
    return {
      attempted: true,
      status: 'unverified',
      details: 'LCS input strings were not provided in a verifiable format.',
      discrepancies: [],
    };
  }

  const solved = solveLcsExact(spec.stringA, spec.stringB);
  if (!solved) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'LCS inputs exceed deterministic verification size bounds.',
      discrepancies: [],
    };
  }

  const finalStr = finalAnswer?.trim() || '';
  const asksDistinct =
    /\b(distinct|unique|all\s+lcs|how\s+many\s+(?:distinct\s+)?lcs|count)\b/i.test(
      detectedQuestion
    ) ||
    spec.claimedDistinctLcsCount !== undefined ||
    (Array.isArray(spec.claimedDistinctLcsStrings) && spec.claimedDistinctLcsStrings.length > 0);

  const distinctListPreview = solved.enumerationTruncated
    ? `${solved.distinctCount.toString()} distinct LCS strings (more than 300 total)`
    : solved.length === 0
      ? 'none (length 0)'
      : `${solved.distinctCount.toString()} distinct LCS (${solved.distinctStrings.join(', ')})`;

  const computedResult = `LCS length = ${solved.length}; ${distinctListPreview}`;

  const claimedLen =
    typeof spec.claimedLcsLength === 'number'
      ? spec.claimedLcsLength
      : extractLcsLengthFromText(finalStr);

  if (claimedLen === null && !Array.isArray(spec.claimedDistinctLcsStrings)) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Could not extract claimed LCS length or subsequences from the solution for deterministic comparison.',
      computedResult,
      discrepancies: [],
    };
  }

  if (claimedLen !== null && claimedLen !== solved.length) {
    discrepancies.push(
      `LCS length mismatch for "${spec.stringA}" and "${spec.stringB}": claimed ${claimedLen}, but the exact LCS length is ${solved.length} (${distinctListPreview}).`
    );
  }

  const claimedDistinctCount =
    typeof spec.claimedDistinctLcsCount === 'number'
      ? spec.claimedDistinctLcsCount
      : extractDistinctCountFromText(finalStr);

  if (asksDistinct && claimedDistinctCount !== null && BigInt(claimedDistinctCount) !== solved.distinctCount) {
    discrepancies.push(
      `Distinct LCS count mismatch: claimed ${claimedDistinctCount}, but there ${solved.distinctCount === 1n ? 'is' : 'are'} exactly ${solved.distinctCount.toString()} distinct LCS string(s)${
        !solved.enumerationTruncated && solved.distinctStrings.length > 0
          ? `: ${solved.distinctStrings.join(', ')}`
          : ''
      }.`
    );
  }

  if (Array.isArray(spec.claimedDistinctLcsStrings)) {
    const claimedList = spec.claimedDistinctLcsStrings.map((s) => String(s));
    const uniqueClaimed = new Set(claimedList);
    if (uniqueClaimed.size !== claimedList.length) {
      discrepancies.push(
        `Duplicate LCS strings were counted as distinct: claimed [${claimedList.join(', ')}] contains duplicates.`
      );
    }

    for (const candidate of uniqueClaimed) {
      if (candidate.length !== solved.length) {
        discrepancies.push(
          `Claimed LCS "${candidate}" has length ${candidate.length}, expected ${solved.length}.`
        );
      } else if (!isSubsequence(candidate, spec.stringA) || !isSubsequence(candidate, spec.stringB)) {
        discrepancies.push(
          `Claimed LCS "${candidate}" is not a common subsequence of both "${spec.stringA}" and "${spec.stringB}".`
        );
      }
    }

    if (!solved.enumerationTruncated && solved.length > 0) {
      const missing = solved.distinctStrings.filter((s) => !uniqueClaimed.has(s));
      if (missing.length > 0) {
        discrepancies.push(
          `Missed valid distinct LCS string(s): ${missing.join(', ')}. Exact distinct LCS set (${solved.distinctCount.toString()}): ${solved.distinctStrings.join(', ')}.`
        );
      }
    }
  } else if (asksDistinct && claimedDistinctCount === null) {
    return {
      attempted: true,
      status: 'unverified',
      details: `Exact LCS length (${solved.length}) matched, but distinct LCS count could not be independently verified from the answer.`,
      computedResult,
      discrepancies: [],
    };
  }

  if (discrepancies.length > 0) {
    return {
      attempted: true,
      status: 'failed',
      details: discrepancies.join(' '),
      computedResult,
      discrepancies,
    };
  }

  if (asksDistinct && solved.enumerationTruncated && !Array.isArray(spec.claimedDistinctLcsStrings)) {
    return {
      attempted: true,
      status: 'verified',
      details: `Independently verified via exact DP: LCS length = ${solved.length}, distinct LCS count = ${solved.distinctCount.toString()}.`,
      computedResult,
      discrepancies: [],
      verifiedSummary: `LCS DP verified (length = ${solved.length}, distinct count = ${solved.distinctCount.toString()})`,
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified via exact LCS dynamic programming and deduplicated backtracking: ${computedResult}.`,
    computedResult,
    discrepancies: [],
    verifiedSummary: `LCS DP verified (${computedResult})`,
  };
}

// ============================================================================
// 2. Subset Sum (Exact Backtracking for Existence, Validity & Completeness)
// ============================================================================

function parseSubsetsFromFinalAnswer(finalAnswer: string): number[][] {
  const matches = finalAnswer.match(/[\[{]\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)*\s*[\]}]/g);
  if (!matches) return [];
  const subsets: number[][] = [];
  for (const m of matches) {
    const nums = m
      .slice(1, -1)
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (nums.length > 0) subsets.push(nums);
  }
  return subsets;
}

function canonicalSubsetKey(vals: number[]): string {
  return JSON.stringify([...vals].sort((a, b) => a - b));
}

function isValidMultisetSubset(candidate: number[], pool: number[]): boolean {
  const counts = new Map<number, number>();
  for (const val of pool) {
    counts.set(val, (counts.get(val) ?? 0) + 1);
  }
  for (const item of candidate) {
    const avail = counts.get(item) ?? 0;
    if (avail <= 0) return false;
    counts.set(item, avail - 1);
  }
  return true;
}

function verifySubsetSum(
  spec: AlgorithmVerificationSpec,
  detectedQuestion: string,
  finalAnswer?: string
): AlgorithmVerificationOutcome {
  const discrepancies: string[] = [];
  if (!Array.isArray(spec.numbers) || typeof spec.targetSum !== 'number' || !Number.isFinite(spec.targetSum)) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Subset Sum input numbers or target sum were missing or invalid.',
      discrepancies: [],
    };
  }

  const numbers = spec.numbers;
  const target = spec.targetSum;
  if (numbers.length > 22 || numbers.some((n) => !Number.isFinite(n))) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Subset Sum input size exceeds exact exhaustive subset enumeration bounds (n <= 22).',
      discrepancies: [],
    };
  }

  const MAX_SUBSETS = 500;
  const allIndexSubsets: number[][] = [];
  const uniqueByValues = new Map<string, number[]>();
  let truncated = false;

  const totalMasks = 1 << numbers.length;
  for (let mask = 0; mask < totalMasks; mask += 1) {
    const subset: number[] = [];
    let sum = 0;
    for (let i = 0; i < numbers.length; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        subset.push(numbers[i]);
        sum += numbers[i];
      }
    }
    if (numEq(sum, target)) {
      // Skip empty subset unless target === 0 and explicitly empty
      if (subset.length === 0 && target !== 0) continue;
      allIndexSubsets.push(subset);
      const key = canonicalSubsetKey(subset);
      if (!uniqueByValues.has(key)) {
        uniqueByValues.set(key, [...subset].sort((a, b) => a - b));
      }
      if (allIndexSubsets.length > MAX_SUBSETS) {
        truncated = true;
        break;
      }
    }
  }

  if (truncated) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Subset Sum has more than 500 valid subsets; exhaustive enumeration was capped.',
      discrepancies: [],
    };
  }

  const uniqueSubsets = Array.from(uniqueByValues.values());
  const exists = allIndexSubsets.length > 0;
  const finalStr = finalAnswer?.trim() || '';

  const parsedFinalSubsets = finalStr ? parseSubsetsFromFinalAnswer(finalStr) : [];
  const claimedSubsets =
    Array.isArray(spec.claimedSubsets) && spec.claimedSubsets.length > 0
      ? spec.claimedSubsets
      : parsedFinalSubsets;

  const hasDuplicatesInInput = new Set(numbers).size !== numbers.length;
  const asksAllOrCount =
    Boolean(spec.requireAllSubsets) ||
    typeof spec.claimedSubsetCount === 'number' ||
    /\b(all\s+(?:possible\s+)?subsets|every\s+subset|list\s+(?:all\s+)?subsets|find\s+(?:all\s+)?subsets|how\s+many\s+subsets|count\s+subsets)\b/i.test(
      detectedQuestion
    ) ||
    (/\bsubsets\b/i.test(detectedQuestion) &&
      !/\b(?:a|one|any|whether\s+a)\s+subset\b/i.test(detectedQuestion)) ||
    claimedSubsets.length > 1;

  const computedResult = exists
    ? `${uniqueSubsets.length} distinct-value subset(s) (${allIndexSubsets.length} index subset(s)): ${uniqueSubsets
        .slice(0, 12)
        .map((s) => `[${s.join(', ')}]`)
        .join(', ')}${uniqueSubsets.length > 12 ? ', ...' : ''}`
    : `No subset sums to ${formatNum(target)}`;

  if (typeof spec.claimedSubsetExists === 'boolean' && spec.claimedSubsetExists !== exists) {
    discrepancies.push(
      `Subset existence mismatch for target ${formatNum(target)}: claimed ${spec.claimedSubsetExists}, but exact search found ${exists ? `valid subset(s): ${computedResult}` : 'no valid subset'}.`
    );
  }

  // Validate each claimed subset
  const claimedKeys = new Set<string>();
  for (const sub of claimedSubsets) {
    if (!Array.isArray(sub) || sub.some((x) => !Number.isFinite(x))) {
      discrepancies.push('A claimed subset contained non-numeric values.');
      continue;
    }
    if (!isValidMultisetSubset(sub, numbers)) {
      discrepancies.push(
        `Claimed subset [${sub.join(', ')}] uses elements or multiplicities not present in [${numbers.join(', ')}].`
      );
      continue;
    }
    const subSum = sub.reduce((acc, v) => acc + v, 0);
    if (!numEq(subSum, target)) {
      discrepancies.push(
        `Claimed subset [${sub.join(', ')}] sums to ${formatNum(subSum)}, not target ${formatNum(target)}.`
      );
      continue;
    }
    claimedKeys.add(canonicalSubsetKey(sub));
  }

  if (typeof spec.claimedSubsetCount === 'number') {
    const validCounts = hasDuplicatesInInput
      ? [allIndexSubsets.length, uniqueSubsets.length]
      : [uniqueSubsets.length];
    if (!validCounts.includes(spec.claimedSubsetCount)) {
      discrepancies.push(
        `Subset count mismatch: claimed ${spec.claimedSubsetCount}, expected ${
          hasDuplicatesInInput
            ? `${allIndexSubsets.length} index subset(s) / ${uniqueSubsets.length} unique value subset(s)`
            : `${uniqueSubsets.length}`
        }.`
      );
    }
  }

  // Cross-check missing subsets when listing all subsets or comparing against finalAnswer
  if (asksAllOrCount && exists) {
    const missing = uniqueSubsets.filter((s) => !claimedKeys.has(canonicalSubsetKey(s)));
    if (missing.length > 0) {
      discrepancies.push(
        `Missed valid subset(s) summing to ${formatNum(target)}: ${missing
          .map((s) => `[${s.join(', ')}]`)
          .join(', ')}. Complete set: ${uniqueSubsets.map((s) => `[${s.join(', ')}]`).join(', ')}.`
      );
    }
    if (parsedFinalSubsets.length > 0 && spec.claimedSubsets && spec.claimedSubsets.length > 0) {
      const finalKeys = new Set(parsedFinalSubsets.map((s) => canonicalSubsetKey(s)));
      const missingInFinal = uniqueSubsets.filter((s) => !finalKeys.has(canonicalSubsetKey(s)));
      if (missingInFinal.length > 0) {
        discrepancies.push(
          `Displayed final answer missed valid subset(s): ${missingInFinal
            .map((s) => `[${s.join(', ')}]`)
            .join(', ')}.`
        );
      }
    }
  }

  if (!exists && claimedSubsets.length === 0 && spec.claimedSubsetExists === undefined) {
    const saysNo = /\b(no\s+subset|none|not\s+possible|false|does\s+not\s+exist|0)\b/i.test(finalStr);
    if (!saysNo) {
      return {
        attempted: true,
        status: 'unverified',
        details: 'No subset exists, but could not confirm whether finalAnswer stated no subset exists.',
        computedResult,
        discrepancies: [],
      };
    }
  } else if (exists && claimedSubsets.length === 0 && spec.claimedSubsetCount === undefined && spec.claimedSubsetExists === undefined) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Subset Sum solution did not provide verifiable subset(s) or count.',
      computedResult,
      discrepancies: [],
    };
  }

  if (discrepancies.length > 0) {
    return {
      attempted: true,
      status: 'failed',
      details: discrepancies.join(' '),
      computedResult,
      discrepancies,
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified via exhaustive Subset Sum check: ${computedResult}.`,
    computedResult,
    discrepancies: [],
    verifiedSummary: `Subset Sum verified (${computedResult})`,
  };
}

// ============================================================================
// 3. Weighted Interval Scheduling (Exact DP + Global Optimality Check)
// ============================================================================

function intervalKey(iv: AlgorithmInterval): string {
  return `${iv.start}|${iv.end}|${iv.weight}`;
}

function solveWeightedIntervalScheduling(intervals: AlgorithmInterval[]): {
  maxWeight: number;
  selected: AlgorithmInterval[];
} {
  const sorted = [...intervals].sort(
    (a, b) => a.end - b.end || a.start - b.start || a.weight - b.weight
  );
  const n = sorted.length;
  if (n === 0) return { maxWeight: 0, selected: [] };

  // Compute p[i]: latest compatible interval index j < i with sorted[j].end <= sorted[i].start
  const p: number[] = Array(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    let lo = 0;
    let hi = i - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].end <= sorted[i].start) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    p[i] = best;
  }

  const dp: number[] = Array(n).fill(0);
  const take: boolean[] = Array(n).fill(false);
  for (let i = 0; i < n; i += 1) {
    const incl = sorted[i].weight + (p[i] >= 0 ? dp[p[i]] : 0);
    const excl = i > 0 ? dp[i - 1] : 0;
    if (incl >= excl) {
      dp[i] = incl;
      take[i] = true;
    } else {
      dp[i] = excl;
      take[i] = false;
    }
  }

  const selected: AlgorithmInterval[] = [];
  let idx = n - 1;
  while (idx >= 0) {
    if (take[idx]) {
      selected.push(sorted[idx]);
      idx = p[idx];
    } else {
      idx -= 1;
    }
  }
  selected.reverse();

  return { maxWeight: dp[n - 1], selected };
}

function verifyWeightedIntervalScheduling(
  spec: AlgorithmVerificationSpec,
  _detectedQuestion: string,
  finalAnswer?: string
): AlgorithmVerificationOutcome {
  const discrepancies: string[] = [];
  if (!Array.isArray(spec.intervals) || spec.intervals.length === 0) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Interval list was not provided for deterministic Weighted Interval Scheduling verification.',
      discrepancies: [],
    };
  }

  for (const iv of spec.intervals) {
    if (
      typeof iv.start !== 'number' ||
      typeof iv.end !== 'number' ||
      typeof iv.weight !== 'number' ||
      !Number.isFinite(iv.start) ||
      !Number.isFinite(iv.end) ||
      !Number.isFinite(iv.weight) ||
      iv.start > iv.end
    ) {
      return {
        attempted: true,
        status: 'unverified',
        details: 'One or more intervals have invalid start/end/weight values.',
        discrepancies: [],
      };
    }
  }

  const optimal = solveWeightedIntervalScheduling(spec.intervals);
  const formattedOptimalSet = optimal.selected
    .map((iv) => `${iv.id ? `${iv.id}:` : ''}[${iv.start}, ${iv.end}](w=${formatNum(iv.weight)})`)
    .join(', ');
  const computedResult = `Max Weight = ${formatNum(optimal.maxWeight)} via {${formattedOptimalSet}}`;

  // Validate claimed selected intervals if supplied
  if (Array.isArray(spec.claimedSelectedIntervals) && spec.claimedSelectedIntervals.length > 0) {
    const availCounts = new Map<string, number>();
    for (const iv of spec.intervals) {
      const k = intervalKey(iv);
      availCounts.set(k, (availCounts.get(k) ?? 0) + 1);
    }

    let claimedSum = 0;
    let validPool = true;
    for (const iv of spec.claimedSelectedIntervals) {
      const k = intervalKey(iv);
      const avail = availCounts.get(k) ?? 0;
      if (avail <= 0) {
        discrepancies.push(
          `Claimed interval [${iv.start}, ${iv.end}](w=${formatNum(iv.weight)}) is not in the input set.`
        );
        validPool = false;
      } else {
        availCounts.set(k, avail - 1);
        claimedSum += iv.weight;
      }
    }

    if (validPool) {
      const sortedClaimed = [...spec.claimedSelectedIntervals].sort((a, b) => a.end - b.end || a.start - b.start);
      for (let i = 1; i < sortedClaimed.length; i += 1) {
        if (sortedClaimed[i].start < sortedClaimed[i - 1].end) {
          discrepancies.push(
            `Selected intervals overlap: [${sortedClaimed[i - 1].start}, ${sortedClaimed[i - 1].end}] and [${sortedClaimed[i].start}, ${sortedClaimed[i].end}].`
          );
          break;
        }
      }

      if (!numEq(claimedSum, optimal.maxWeight)) {
        discrepancies.push(
          `Selected interval schedule is suboptimal/incorrect: its total weight is ${formatNum(claimedSum)}, whereas the global maximum weight is ${formatNum(optimal.maxWeight)} (${formattedOptimalSet}).`
        );
      }
    }
  }

  const extractWeightFromFinal = (text: string): number | null => {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const m = trimmed.match(
      /(?:max(?:imum)?\s*(?:total\s*)?(?:weight|profit|value)|total\s*(?:weight|profit|value)|optimal\s*(?:weight|profit|value))\s*(?:is|=|:)\s*(-?\d+(?:\.\d+)?)/i
    );
    if (m) return Number(m[1]);
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
    return null;
  };

  const finalWeight = extractWeightFromFinal(finalAnswer || '');
  const claimedMaxWeight =
    typeof spec.claimedMaxWeight === 'number' ? spec.claimedMaxWeight : finalWeight;

  if (claimedMaxWeight !== null && !numEq(claimedMaxWeight, optimal.maxWeight)) {
    discrepancies.push(
      `Global maximum weight mismatch: claimed ${formatNum(claimedMaxWeight)}, whereas DP optimality check computed ${formatNum(optimal.maxWeight)} (${formattedOptimalSet}).`
    );
  } else if (finalWeight !== null && !numEq(finalWeight, optimal.maxWeight)) {
    discrepancies.push(
      `Displayed final answer weight (${formatNum(finalWeight)}) does not match the optimal DP weight ${formatNum(optimal.maxWeight)} (${formattedOptimalSet}).`
    );
  }

  if (
    claimedMaxWeight === null &&
    (!Array.isArray(spec.claimedSelectedIntervals) || spec.claimedSelectedIntervals.length === 0)
  ) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Could not extract claimed maximum weight or selected intervals for verification.',
      computedResult,
      discrepancies: [],
    };
  }

  if (discrepancies.length > 0) {
    return {
      attempted: true,
      status: 'failed',
      details: discrepancies.join(' '),
      computedResult,
      discrepancies,
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified global optimality via Weighted Interval Scheduling DP: ${computedResult}.`,
    computedResult,
    discrepancies: [],
    verifiedSummary: `Weighted Interval Scheduling verified (${computedResult})`,
  };
}

// ============================================================================
// 4. Prim's Algorithm / Minimum Spanning Tree (Connectivity, Cycle, Cut & Total Weight)
// ============================================================================

function undirectedEdgeKey(u: string, v: string): string {
  const a = u.trim();
  const b = v.trim();
  return a <= b ? `${a}\0${b}` : `${b}\0${a}`;
}

function solvePrimsMst(
  verticesInput: string[],
  edges: AlgorithmEdge[],
  startVertex?: string
): {
  connected: boolean;
  totalWeight: number;
  selectedEdges: AlgorithmEdge[];
  allVertices: string[];
} {
  const vertexSet = new Set<string>(verticesInput.map((v) => v.trim()).filter(Boolean));
  for (const e of edges) {
    vertexSet.add(e.u.trim());
    vertexSet.add(e.v.trim());
  }
  const allVertices = Array.from(vertexSet).sort();
  if (allVertices.length === 0) {
    return { connected: false, totalWeight: 0, selectedEdges: [], allVertices: [] };
  }

  const start =
    startVertex && vertexSet.has(startVertex.trim()) ? startVertex.trim() : allVertices[0];
  const inTree = new Set<string>([start]);
  const selectedEdges: AlgorithmEdge[] = [];
  let totalWeight = 0;

  while (inTree.size < allVertices.length) {
    let bestEdge: AlgorithmEdge | null = null;
    for (const edge of edges) {
      const u = edge.u.trim();
      const v = edge.v.trim();
      const crosses = (inTree.has(u) && !inTree.has(v)) || (inTree.has(v) && !inTree.has(u));
      if (!crosses) continue;
      if (
        !bestEdge ||
        edge.weight < bestEdge.weight - EPS ||
        (numEq(edge.weight, bestEdge.weight) &&
          `${u}-${v}`.localeCompare(`${bestEdge.u}-${bestEdge.v}`) < 0)
      ) {
        bestEdge = inTree.has(u)
          ? { u, v, weight: edge.weight }
          : { u: v, v: u, weight: edge.weight };
      }
    }

    if (!bestEdge) {
      return {
        connected: false,
        totalWeight,
        selectedEdges,
        allVertices,
      };
    }

    inTree.add(bestEdge.v);
    selectedEdges.push(bestEdge);
    totalWeight += bestEdge.weight;
  }

  return {
    connected: true,
    totalWeight,
    selectedEdges,
    allVertices,
  };
}

class UnionFind {
  private parent = new Map<string, string>();
  constructor(items: string[]) {
    for (const item of items) this.parent.set(item, item);
  }
  find(x: string): string {
    const p = this.parent.get(x);
    if (!p || p === x) return x;
    const root = this.find(p);
    this.parent.set(x, root);
    return root;
  }
  union(a: string, b: string): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    this.parent.set(ra, rb);
    return true;
  }
}

function verifyPrimsMst(
  spec: AlgorithmVerificationSpec,
  _detectedQuestion: string,
  finalAnswer?: string
): AlgorithmVerificationOutcome {
  const discrepancies: string[] = [];
  if (!Array.isArray(spec.edges) || spec.edges.length === 0) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Graph edges were not provided for deterministic MST verification.',
      discrepancies: [],
    };
  }

  for (const e of spec.edges) {
    if (!e.u || !e.v || typeof e.weight !== 'number' || !Number.isFinite(e.weight)) {
      return {
        attempted: true,
        status: 'unverified',
        details: 'One or more graph edges have invalid endpoints or weights.',
        discrepancies: [],
      };
    }
  }

  const mst = solvePrimsMst(spec.vertices ?? [], spec.edges, spec.startVertex);
  if (!mst.connected) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Input graph is disconnected; a single spanning tree does not exist across all vertices.',
      discrepancies: [],
    };
  }

  const edgesFormatted = mst.selectedEdges
    .map((e) => `(${e.u}, ${e.v}, w=${formatNum(e.weight)})`)
    .join(', ');
  const computedResult = `MST edges = [${edgesFormatted}]; Total Weight = ${formatNum(mst.totalWeight)}`;

  if (!Array.isArray(spec.claimedMstEdges) || spec.claimedMstEdges.length === 0) {
    discrepancies.push(
      `Selected MST edges were not explicitly reported. Expected ${mst.allVertices.length - 1} edges (${edgesFormatted}) with total weight ${formatNum(mst.totalWeight)}.`
    );
  }

  if (typeof spec.claimedMstWeight !== 'number' || !Number.isFinite(spec.claimedMstWeight)) {
    discrepancies.push(
      `Total MST weight was not explicitly reported. Expected total weight = ${formatNum(mst.totalWeight)}.`
    );
  } else if (!numEq(spec.claimedMstWeight, mst.totalWeight)) {
    discrepancies.push(
      `MST total weight mismatch: claimed ${formatNum(spec.claimedMstWeight)}, whereas exact minimum spanning tree weight is ${formatNum(mst.totalWeight)} (${edgesFormatted}).`
    );
  }

  if (Array.isArray(spec.claimedMstEdges) && spec.claimedMstEdges.length > 0) {
    // Map input edges by undirected pair (supporting multigraphs by storing list of weights)
    const graphEdgeWeights = new Map<string, number[]>();
    for (const e of spec.edges) {
      const k = undirectedEdgeKey(e.u, e.v);
      const list = graphEdgeWeights.get(k) ?? [];
      list.push(e.weight);
      graphEdgeWeights.set(k, list);
    }

    const uf = new UnionFind(mst.allVertices);
    let claimedEdgesSum = 0;
    let hasCycle = false;
    let invalidEdgeFound = false;

    for (const ce of spec.claimedMstEdges) {
      const u = (ce.u || '').trim();
      const v = (ce.v || '').trim();
      if (!u || !v || u === v) {
        discrepancies.push(`Invalid MST self-loop or empty edge (${u}, ${v}).`);
        invalidEdgeFound = true;
        continue;
      }
      const k = undirectedEdgeKey(u, v);
      const weights = graphEdgeWeights.get(k);
      const idx = weights ? weights.findIndex((w) => numEq(w, ce.weight)) : -1;
      if (!weights || idx === -1) {
        discrepancies.push(
          `Claimed MST edge (${u}, ${v}, w=${formatNum(ce.weight)}) does not exist in the input graph.`
        );
        invalidEdgeFound = true;
        continue;
      }
      weights.splice(idx, 1);
      claimedEdgesSum += ce.weight;

      if (!uf.union(u, v)) {
        hasCycle = true;
        discrepancies.push(
          `Claimed MST edges form a cycle when adding edge (${u}, ${v}).`
        );
      }
    }

    const expectedCount = mst.allVertices.length - 1;
    if (spec.claimedMstEdges.length !== expectedCount) {
      discrepancies.push(
        `MST must contain exactly |V| - 1 = ${expectedCount} edges, but ${spec.claimedMstEdges.length} edges were reported.`
      );
    }

    if (!hasCycle && !invalidEdgeFound) {
      const roots = new Set(mst.allVertices.map((v) => uf.find(v)));
      if (roots.size !== 1) {
        discrepancies.push(
          `Claimed MST edges do not connect all ${mst.allVertices.length} vertices (${roots.size} disconnected components remain).`
        );
      }

      if (!numEq(claimedEdgesSum, mst.totalWeight)) {
        discrepancies.push(
          `Claimed MST edges sum to ${formatNum(claimedEdgesSum)}, which is not optimal (minimum spanning tree weight is ${formatNum(mst.totalWeight)}).`
        );
      }

      // Verify Prim's cut property if startVertex was provided
      if (spec.startVertex && mst.allVertices.includes(spec.startVertex.trim())) {
        const visited = new Set<string>([spec.startVertex.trim()]);
        let validPrimCutOrder = true;
        for (const ce of spec.claimedMstEdges) {
          const u = ce.u.trim();
          const v = ce.v.trim();
          const crosses = (visited.has(u) && !visited.has(v)) || (visited.has(v) && !visited.has(u));
          if (!crosses) {
            validPrimCutOrder = false;
            break;
          }
          // Check minimum crossing edge weight from current visited cut
          let minCutWeight = Infinity;
          for (const ge of spec.edges) {
            const gu = ge.u.trim();
            const gv = ge.v.trim();
            if ((visited.has(gu) && !visited.has(gv)) || (visited.has(gv) && !visited.has(gu))) {
              if (ge.weight < minCutWeight) minCutWeight = ge.weight;
            }
          }
          if (!numEq(ce.weight, minCutWeight)) {
            validPrimCutOrder = false;
            break;
          }
          visited.add(u);
          visited.add(v);
        }
        if (!validPrimCutOrder) {
          discrepancies.push(
            `Reported edge sequence does not follow Prim's minimum-cut selection order starting from "${spec.startVertex.trim()}". Valid Prim MST: ${computedResult}.`
          );
        }
      }
    }
  }

  // Ensure finalAnswer clearly displays BOTH selected edges and total weight
  const finalStr = finalAnswer?.trim() || '';
  if (finalStr) {
    const weightToken = formatNum(mst.totalWeight).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hasWeightMention = new RegExp(`(?:^|[^0-9.])${weightToken}(?:$|[^0-9.])`).test(finalStr);
    const edgeMatches =
      finalStr.match(
        /(?:\([A-Za-z0-9_]+\s*,\s*[A-Za-z0-9_]+|[A-Za-z0-9_]+\s*(?:-|—|–|->|↔)\s*[A-Za-z0-9_]+)/g
      ) ?? [];
    const expectedMinEdgeMentions = Math.min(2, Math.max(1, mst.allVertices.length - 1));
    if (!hasWeightMention || edgeMatches.length < expectedMinEdgeMentions) {
      discrepancies.push(
        `Final answer must clearly report both the selected MST edges and the total weight (${computedResult}).`
      );
    }
  }

  if (discrepancies.length > 0) {
    return {
      attempted: true,
      status: 'failed',
      details: discrepancies.join(' '),
      computedResult,
      discrepancies,
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified Prim's MST (connectivity, cycle-free |V|-1 edges, cut optimality, and total weight): ${computedResult}.`,
    computedResult,
    discrepancies: [],
    verifiedSummary: `Prim's MST verified (${computedResult})`,
  };
}

// ============================================================================
// 5. Combinatorics (nCr, nPr, factorial), 0/1 Knapsack, Shortest Path
// ============================================================================

function factorialBig(n: number): bigint {
  let res = 1n;
  for (let i = 2n; i <= BigInt(n); i += 1n) res *= i;
  return res;
}

function nCrBig(n: number, r: number): bigint {
  if (r < 0 || r > n) return 0n;
  const k = Math.min(r, n - r);
  let res = 1n;
  for (let i = 1; i <= k; i += 1) {
    res = (res * BigInt(n - k + i)) / BigInt(i);
  }
  return res;
}

function nPrBig(n: number, r: number): bigint {
  if (r < 0 || r > n) return 0n;
  let res = 1n;
  for (let i = 0; i < r; i += 1) {
    res *= BigInt(n - i);
  }
  return res;
}

function verifyCombinatorics(
  spec: AlgorithmVerificationSpec,
  finalAnswer?: string
): AlgorithmVerificationOutcome {
  if (!spec.combinatoricsOp || typeof spec.n !== 'number' || !Number.isInteger(spec.n) || spec.n < 0 || spec.n > 500) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Combinatorics parameters out of verifiable bounds.',
      discrepancies: [],
    };
  }

  let exact: bigint;
  let exprLabel: string;
  if (spec.combinatoricsOp === 'factorial') {
    exact = factorialBig(spec.n);
    exprLabel = `${spec.n}!`;
  } else {
    if (typeof spec.r !== 'number' || !Number.isInteger(spec.r) || spec.r < 0 || spec.r > spec.n) {
      return {
        attempted: true,
        status: 'unverified',
        details: 'Invalid r parameter for combinatorics check.',
        discrepancies: [],
      };
    }
    if (spec.combinatoricsOp === 'nCr') {
      exact = nCrBig(spec.n, spec.r);
      exprLabel = `C(${spec.n}, ${spec.r})`;
    } else {
      exact = nPrBig(spec.n, spec.r);
      exprLabel = `P(${spec.n}, ${spec.r})`;
    }
  }

  const computedResult = exact.toString();
  const rawClaim =
    spec.claimedCount !== undefined
      ? String(spec.claimedCount).replace(/,/g, '').trim()
      : (finalAnswer || '').replace(/,/g, '').match(/\b\d+\b/)?.[0] ?? '';

  if (!/^\d+$/.test(rawClaim)) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Could not extract integer combinatorics count from final answer.',
      computedResult,
      discrepancies: [],
    };
  }

  if (BigInt(rawClaim) !== exact) {
    return {
      attempted: true,
      status: 'failed',
      details: `Combinatorics mismatch: ${exprLabel} equals ${computedResult}, not ${rawClaim}.`,
      computedResult,
      discrepancies: [`${exprLabel} = ${computedResult}, claimed ${rawClaim}.`],
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified exact BigInt combinatorics: ${exprLabel} = ${computedResult}.`,
    computedResult,
    discrepancies: [],
    verifiedSummary: `${exprLabel} = ${computedResult}`,
  };
}

function verifyKnapsack01(spec: AlgorithmVerificationSpec): AlgorithmVerificationOutcome {
  if (
    typeof spec.knapsackCapacity !== 'number' ||
    !Number.isInteger(spec.knapsackCapacity) ||
    spec.knapsackCapacity < 0 ||
    !Array.isArray(spec.knapsackItems) ||
    spec.knapsackItems.length === 0 ||
    spec.knapsackItems.length * spec.knapsackCapacity > 100000
  ) {
    return {
      attempted: true,
      status: 'unverified',
      details: '0/1 Knapsack parameters missing or exceed DP verification bounds.',
      discrepancies: [],
    };
  }

  const cap = spec.knapsackCapacity;
  const dp = Array<number>(cap + 1).fill(0);
  for (const item of spec.knapsackItems) {
    if (!Number.isInteger(item.weight) || item.weight < 0 || !Number.isFinite(item.value)) {
      return {
        attempted: true,
        status: 'unverified',
        details: 'Knapsack items require non-negative integer weights for DP check.',
        discrepancies: [],
      };
    }
    for (let w = cap; w >= item.weight; w -= 1) {
      dp[w] = Math.max(dp[w], dp[w - item.weight] + item.value);
    }
  }

  const exactMax = dp[cap];
  if (typeof spec.claimedKnapsackValue !== 'number') {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Claimed optimal knapsack value was not provided.',
      computedResult: formatNum(exactMax),
      discrepancies: [],
    };
  }

  if (!numEq(spec.claimedKnapsackValue, exactMax)) {
    return {
      attempted: true,
      status: 'failed',
      details: `0/1 Knapsack optimal value mismatch: claimed ${formatNum(spec.claimedKnapsackValue)}, whereas exact DP maximum value is ${formatNum(exactMax)}.`,
      computedResult: formatNum(exactMax),
      discrepancies: [`Expected max value ${formatNum(exactMax)}, claimed ${formatNum(spec.claimedKnapsackValue)}.`],
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified 0/1 Knapsack optimal value = ${formatNum(exactMax)}.`,
    computedResult: formatNum(exactMax),
    discrepancies: [],
    verifiedSummary: `0/1 Knapsack max value = ${formatNum(exactMax)}`,
  };
}

function verifyShortestPath(spec: AlgorithmVerificationSpec): AlgorithmVerificationOutcome {
  if (
    !Array.isArray(spec.edges) ||
    spec.edges.length === 0 ||
    !spec.sourceVertex ||
    !spec.targetVertex
  ) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Shortest path graph or source/target vertices were incomplete.',
      discrepancies: [],
    };
  }

  if (spec.edges.some((e) => !Number.isFinite(e.weight) || e.weight < 0)) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Dijkstra verification requires non-negative edge weights.',
      discrepancies: [],
    };
  }

  const adj = new Map<string, Array<{ to: string; weight: number }>>();
  const ensureNode = (v: string) => {
    if (!adj.has(v)) adj.set(v, []);
  };
  for (const e of spec.edges) {
    const u = e.u.trim();
    const v = e.v.trim();
    ensureNode(u);
    ensureNode(v);
    adj.get(u)!.push({ to: v, weight: e.weight });
    adj.get(v)!.push({ to: u, weight: e.weight });
  }

  const src = spec.sourceVertex.trim();
  const dst = spec.targetVertex.trim();
  const dist = new Map<string, number>();
  const visited = new Set<string>();
  for (const k of adj.keys()) dist.set(k, Infinity);
  if (!dist.has(src) || !dist.has(dst)) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Source or target vertex not found in graph.',
      discrepancies: [],
    };
  }
  dist.set(src, 0);

  while (visited.size < adj.size) {
    let bestNode: string | null = null;
    let bestDist = Infinity;
    for (const [node, d] of dist.entries()) {
      if (!visited.has(node) && d < bestDist) {
        bestDist = d;
        bestNode = node;
      }
    }
    if (!bestNode || !Number.isFinite(bestDist)) break;
    visited.add(bestNode);
    for (const edge of adj.get(bestNode) ?? []) {
      const alt = bestDist + edge.weight;
      if (alt < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, alt);
      }
    }
  }

  const exactDist = dist.get(dst) ?? Infinity;
  if (!Number.isFinite(exactDist)) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Target vertex is unreachable from source.',
      discrepancies: [],
    };
  }

  const discrepancies: string[] = [];
  if (typeof spec.claimedShortestDistance !== 'number') {
    return {
      attempted: true,
      status: 'unverified',
      details: 'Claimed shortest distance was not provided.',
      computedResult: formatNum(exactDist),
      discrepancies: [],
    };
  }

  if (!numEq(spec.claimedShortestDistance, exactDist)) {
    discrepancies.push(
      `Shortest distance from ${src} to ${dst} is ${formatNum(exactDist)}, not ${formatNum(spec.claimedShortestDistance)}.`
    );
  }

  if (Array.isArray(spec.claimedPath) && spec.claimedPath.length > 0) {
    const path = spec.claimedPath.map((v) => v.trim());
    if (path[0] !== src || path[path.length - 1] !== dst) {
      discrepancies.push(`Claimed path must start at ${src} and end at ${dst}.`);
    } else {
      let pathWeight = 0;
      for (let i = 1; i < path.length; i += 1) {
        const candidates = (adj.get(path[i - 1]) ?? []).filter((e) => e.to === path[i]);
        if (candidates.length === 0) {
          discrepancies.push(`Edge (${path[i - 1]}, ${path[i]}) in claimed path does not exist.`);
          break;
        }
        pathWeight += Math.min(...candidates.map((c) => c.weight));
      }
      if (discrepancies.length === 0 && !numEq(pathWeight, exactDist)) {
        discrepancies.push(
          `Claimed path weight sums to ${formatNum(pathWeight)}, whereas optimal shortest distance is ${formatNum(exactDist)}.`
        );
      }
    }
  }

  if (discrepancies.length > 0) {
    return {
      attempted: true,
      status: 'failed',
      details: discrepancies.join(' '),
      computedResult: formatNum(exactDist),
      discrepancies,
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified shortest path distance (${src} -> ${dst}) = ${formatNum(exactDist)}.`,
    computedResult: formatNum(exactDist),
    discrepancies: [],
    verifiedSummary: `Dijkstra shortest distance verified (${formatNum(exactDist)})`,
  };
}

// ============================================================================
// 6. CPU Scheduling (FCFS, SJF, SRTF, Priority NP/P, Round Robin)
// ============================================================================

function approxMetricMatch(claimed: number, exact: number): boolean {
  if (Math.abs(claimed - exact) <= 0.015) return true;
  const rounded2 = Number(exact.toFixed(2));
  const rounded1 = Number(exact.toFixed(1));
  return Math.abs(claimed - rounded2) <= 0.011 || Math.abs(claimed - rounded1) <= 0.051;
}

function verifyCpuScheduling(
  spec: AlgorithmVerificationSpec,
  detectedQuestion: string,
  finalAnswer?: string
): AlgorithmVerificationOutcome {
  const parsedFromQuestion = tryParseCpuSchedulingFromText(detectedQuestion);

  let algorithm: SchedulingAlgorithm | null =
    typeof spec.schedulingAlgorithm === 'string'
      ? normalizeSchedulingAlgorithm(spec.schedulingAlgorithm)
      : null;
  if (!algorithm && parsedFromQuestion) {
    algorithm = parsedFromQuestion.algorithm;
  }

  const processes: CpuProcessInput[] =
    Array.isArray(spec.processes) && spec.processes.length > 0
      ? spec.processes.map((p, i) => ({
          pid: String(p.pid || `P${i + 1}`).trim(),
          arrivalTime: Number(p.arrivalTime),
          burstTime: Number(p.burstTime),
          ...(typeof p.priority === 'number' ? { priority: Number(p.priority) } : {}),
        }))
      : parsedFromQuestion?.processes ?? [];

  if (!algorithm || processes.length === 0) {
    return {
      attempted: true,
      status: 'unverified',
      details:
        'CPU Scheduling algorithm or process table was incomplete for deterministic verification.',
      discrepancies: [],
    };
  }

  const priorityDirection: PriorityDirection =
    spec.priorityRule === 'higher_is_higher' || spec.priorityRule === 'lower_is_higher'
      ? spec.priorityRule
      : parsedFromQuestion?.priorityDirection ?? 'lower_is_higher';

  const timeQuantum =
    typeof spec.timeQuantum === 'number' && spec.timeQuantum > 0
      ? spec.timeQuantum
      : parsedFromQuestion?.timeQuantum;

  const contextSwitchTime =
    typeof spec.contextSwitchTime === 'number' && spec.contextSwitchTime >= 0
      ? spec.contextSwitchTime
      : parsedFromQuestion?.contextSwitchTime ?? 0;

  let result;
  try {
    result = solveCpuScheduling({
      algorithm,
      processes,
      timeQuantum,
      priorityDirection,
      contextSwitchTime,
    });
  } catch (err: unknown) {
    return {
      attempted: true,
      status: 'unverified',
      details:
        err instanceof Error
          ? err.message
          : 'CPU Scheduling inputs could not be deterministically simulated.',
      discrepancies: [],
    };
  }

  const wtSummary = result.metrics.map((m) => `${m.pid}=${formatSchedulingNumber(m.waitingTime)}`).join(', ');
  const ctSummary = result.metrics.map((m) => `${m.pid}=${formatSchedulingNumber(m.completionTime)}`).join(', ');
  const computedResult = `Order: ${result.executionOrder.join(' -> ')}; WT: {${wtSummary}}; CT: {${ctSummary}}; AWT = ${formatSchedulingNumber(result.averageWaitingTime)} ms; ATAT = ${formatSchedulingNumber(result.averageTurnaroundTime)} ms`;

  const discrepancies: string[] = [];
  let checkedAnyClaim = false;

  if (typeof spec.claimedAvgWaitingTime === 'number' && Number.isFinite(spec.claimedAvgWaitingTime)) {
    checkedAnyClaim = true;
    if (!approxMetricMatch(spec.claimedAvgWaitingTime, result.averageWaitingTime)) {
      discrepancies.push(
        `Average Waiting Time mismatch: claimed ${formatSchedulingNumber(spec.claimedAvgWaitingTime)} ms, whereas exact ${algorithm.toUpperCase()} calculation gives ${formatSchedulingNumber(result.averageWaitingTime)} ms (WT: ${wtSummary}).`
      );
    }
  }

  if (typeof spec.claimedAvgTurnaroundTime === 'number' && Number.isFinite(spec.claimedAvgTurnaroundTime)) {
    checkedAnyClaim = true;
    if (!approxMetricMatch(spec.claimedAvgTurnaroundTime, result.averageTurnaroundTime)) {
      discrepancies.push(
        `Average Turnaround Time mismatch: claimed ${formatSchedulingNumber(spec.claimedAvgTurnaroundTime)} ms, whereas exact ${algorithm.toUpperCase()} calculation gives ${formatSchedulingNumber(result.averageTurnaroundTime)} ms.`
      );
    }
  }

  const checkPerProcess = (
    claimedList: Array<{ pid: string; value: number }> | undefined,
    field: 'completionTime' | 'waitingTime' | 'turnaroundTime',
    label: string
  ) => {
    if (!Array.isArray(claimedList) || claimedList.length === 0) return;
    checkedAnyClaim = true;
    for (const item of claimedList) {
      const m = result.metrics.find(
        (row) => row.pid.toLowerCase() === String(item.pid || '').trim().toLowerCase()
      );
      if (!m) continue;
      if (!approxMetricMatch(Number(item.value), m[field])) {
        discrepancies.push(
          `${label} mismatch for ${m.pid}: claimed ${item.value}, expected ${formatSchedulingNumber(m[field])}.`
        );
      }
    }
  };

  checkPerProcess(spec.claimedCompletionTimes, 'completionTime', 'Completion Time');
  checkPerProcess(spec.claimedWaitingTimes, 'waitingTime', 'Waiting Time');
  checkPerProcess(spec.claimedTurnaroundTimes, 'turnaroundTime', 'Turnaround Time');

  if (Array.isArray(spec.claimedExecutionOrder) && spec.claimedExecutionOrder.length > 0) {
    checkedAnyClaim = true;
    const normClaimed = spec.claimedExecutionOrder.map((p) => p.trim().toUpperCase()).filter(Boolean);
    const normExact = result.executionOrder.map((p) => p.toUpperCase());
    if (
      normClaimed.length !== normExact.length ||
      normClaimed.some((p, idx) => p !== normExact[idx])
    ) {
      discrepancies.push(
        `Execution order mismatch: claimed ${normClaimed.join(' -> ')}, whereas exact ${algorithm.toUpperCase()} Gantt chart order is ${result.executionOrder.join(' -> ')}.`
      );
    }
  }

  // Also cross-check explicit AWT / ATAT mentions in finalAnswer
  const parseFractionOrNum = (token: string): number => {
    const m = token.trim().match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
    if (m) {
      const den = Number(m[2]);
      return den !== 0 ? Number(m[1]) / den : NaN;
    }
    return Number(token.trim());
  };

  const finalStr = (finalAnswer || '').trim();
  if (finalStr) {
    const awtMatch = finalStr.match(
      /(?:average\s+waiting\s+time|\bawt\b|avg\.?\s*wt)\s*(?:is|=|:|≈)?\s*(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)/i
    );
    if (awtMatch) {
      checkedAnyClaim = true;
      const val = parseFractionOrNum(awtMatch[1]);
      if (!Number.isFinite(val) || !approxMetricMatch(val, result.averageWaitingTime)) {
        discrepancies.push(
          `Displayed finalAnswer AWT (${awtMatch[1].trim()} ms) does not match exact ${algorithm.toUpperCase()} AWT = ${formatSchedulingNumber(result.averageWaitingTime)} ms.`
        );
      }
    }
    const atatMatch = finalStr.match(
      /(?:average\s+turnaround\s+time|\batat\b|avg\.?\s*tat)\s*(?:is|=|:|≈)?\s*(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)/i
    );
    if (atatMatch) {
      checkedAnyClaim = true;
      const val = parseFractionOrNum(atatMatch[1]);
      if (!Number.isFinite(val) || !approxMetricMatch(val, result.averageTurnaroundTime)) {
        discrepancies.push(
          `Displayed finalAnswer ATAT (${atatMatch[1].trim()} ms) does not match exact ${algorithm.toUpperCase()} ATAT = ${formatSchedulingNumber(result.averageTurnaroundTime)} ms.`
        );
      }
    }
    if (!awtMatch && !atatMatch && /^\s*\d+(?:\.\d+)?(?:\s*ms)?\s*$/i.test(finalStr)) {
      const bareVal = Number(finalStr.replace(/[^\d.]/g, ''));
      if (Number.isFinite(bareVal)) {
        checkedAnyClaim = true;
        if (
          parsedFromQuestion?.askedMetric === 'atat'
            ? !approxMetricMatch(bareVal, result.averageTurnaroundTime)
            : !approxMetricMatch(bareVal, result.averageWaitingTime) &&
              !approxMetricMatch(bareVal, result.averageTurnaroundTime)
        ) {
          discrepancies.push(
            `Displayed finalAnswer (${finalStr}) does not match computed scheduling result (${computedResult}).`
          );
        }
      }
    }
  }

  if (discrepancies.length > 0) {
    return {
      attempted: true,
      status: 'failed',
      details: discrepancies.join(' '),
      computedResult,
      discrepancies,
    };
  }

  if (!checkedAnyClaim) {
    return {
      attempted: true,
      status: 'unverified',
      details: 'CPU Scheduling table was simulated, but no claimed metric values were found in the answer to compare.',
      computedResult,
      discrepancies: [],
    };
  }

  return {
    attempted: true,
    status: 'verified',
    details: `Independently verified ${algorithm.toUpperCase()} CPU Scheduling (TAT = CT - AT, WT = TAT - BT): ${computedResult}.`,
    computedResult,
    discrepancies: [],
    verifiedSummary: `${algorithm.toUpperCase()} CPU Scheduling verified (${computedResult})`,
  };
}

// ============================================================================
// Dispatcher
// ============================================================================

export function verifyAlgorithmSolution(
  detectedQuestion: string,
  spec: AlgorithmVerificationSpec | undefined,
  finalAnswer?: string
): AlgorithmVerificationOutcome {
  if (!spec || !spec.algorithmType) {
    return {
      attempted: false,
      status: 'unverified',
      details: '',
      discrepancies: [],
    };
  }

  // Guard against misrouted shortest_path verification on CPU Scheduling problems
  if (spec.algorithmType === 'shortest_path' && isCpuSchedulingText(detectedQuestion)) {
    return verifyCpuScheduling(
      { ...spec, algorithmType: 'cpu_scheduling' },
      detectedQuestion,
      finalAnswer
    );
  }

  switch (spec.algorithmType) {
    case 'lcs':
      return verifyLCS(spec, detectedQuestion, finalAnswer);
    case 'subset_sum':
      return verifySubsetSum(spec, detectedQuestion, finalAnswer);
    case 'weighted_interval_scheduling':
      return verifyWeightedIntervalScheduling(spec, detectedQuestion, finalAnswer);
    case 'mst_prim':
      return verifyPrimsMst(spec, detectedQuestion, finalAnswer);
    case 'combinatorics':
      return verifyCombinatorics(spec, finalAnswer);
    case 'knapsack_01':
      return verifyKnapsack01(spec);
    case 'shortest_path':
      return verifyShortestPath(spec);
    case 'cpu_scheduling':
      return verifyCpuScheduling(spec, detectedQuestion, finalAnswer);
    default:
      return {
        attempted: true,
        status: 'unverified',
        details: 'Algorithmic problem type could not be deterministically verified.',
        discrepancies: [],
      };
  }
}
