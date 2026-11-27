import {
  formatSchedulingNumber,
  isCpuSchedulingText,
  normalizeSchedulingAlgorithm,
  solveCpuScheduling,
  tryParseCpuSchedulingFromText,
  type CpuProcessInput,
  type CpuScheduleResult,
  type PriorityDirection,
  type SchedulingAlgorithm,
} from './cpuScheduler.ts';

export interface AdaptiveSchedulingSpec {
  isSchedulingNumerical?: boolean;
  algorithm?: string;
  processes?: Array<{
    pid: string;
    arrivalTime: number;
    burstTime: number;
    priority?: number;
  }>;
  timeQuantum?: number;
  priorityRule?: 'lower_is_higher' | 'higher_is_higher';
  contextSwitchTime?: number;
  askedMetric?:
    | 'awt'
    | 'atat'
    | 'ct_of_process'
    | 'wt_of_process'
    | 'tat_of_process'
    | 'ct_map'
    | 'wt_map'
    | 'tat_map'
    | 'order'
    | 'context_switches';
  targetProcessId?: string;
}

export interface SessionQuestionHistoryEntry {
  question: string;
  conceptName?: string;
  difficultyLevel?: number;
  wasCorrect?: boolean;
  patternSignature?: string;
  processTableSignature?: string;
}

export interface AdaptiveValidationResult {
  valid: boolean;
  errors: string[];
  computedSummary?: string;
  patternSignature?: string;
  processTableSignature?: string;
}

export function normalizeOptionText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/→|->|=>|–|—/g, '->')
    .replace(/\s+/g, ' ')
    .replace(/\s*([,;:=()])\s*/g, '$1')
    .replace(/(\d)\s+(ms|s|sec|seconds|cycles)\b/gi, '$1$2');
}

export function parseNumOrFraction(token: string): number | null {
  const fracMatch = token.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fracMatch) {
    const den = Number(fracMatch[2]);
    return den !== 0 ? Number(fracMatch[1]) / den : null;
  }
  const num = Number(token);
  return Number.isFinite(num) ? num : null;
}

const OPTION_UNIT_PATTERN =
  '(?:%|°[CF]?|cycles?|ns|us|µs|ms|s|sec|seconds?|min|minutes?|hrs?|hours?|units?|switches?|context\\s+switches?|ways?|faults?|page\\s+faults?|hits?|misses?|comparisons?|steps?|stages?|states?|bits?|bytes?|kb|mb|gb|tb|kbps|mbps|gbps|bps|hz|khz|mhz|ghz|m\\/s\\^2|m\\/s|km\\/h|cm|mm|km|m|kg|mg|g|kj|j|kw|mw|w|kn|n|kv|mv|v|ma|a|ohms?|Ω|kpa|mpa|pa|mol|k|items?|paths?|edges?|nodes?|vertices|processes|frames?|pages?)';

function extractOptionUnitSuffix(raw: string): string {
  const cleaned = raw.trim().replace(/,/g, '');
  const m = cleaned.match(
    new RegExp(
      `^(?:[$€£₹]\\s*)?-?\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?)?\\s*(${OPTION_UNIT_PATTERN})$`,
      'i'
    )
  );
  if (!m) return '';
  return m[1].trim().toLowerCase().replace(/\s+/g, ' ');
}

export function extractSingleNumeric(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '');
  const m = cleaned.match(
    new RegExp(
      `^(?:[$€£₹]\\s*)?(-?\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?)?)(?:\\s*${OPTION_UNIT_PATTERN})?$`,
      'i'
    )
  );
  if (m) {
    return parseNumOrFraction(m[1].trim());
  }
  const labeled = cleaned.match(
    new RegExp(
      `^(?:awt|atat|ct|wt|tat|average\\s+waiting\\s+time|average\\s+turnaround\\s+time|waiting\\s+time|turnaround\\s+time|completion\\s+time|x|y|ans|answer)\\s*[:=]?\\s*(?:[$€£₹]\\s*)?(-?\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?)?)(?:\\s*${OPTION_UNIT_PATTERN})?$`,
      'i'
    )
  );
  if (labeled) {
    return parseNumOrFraction(labeled[1].trim());
  }
  return null;
}

export function approxEq(a: number, b: number): boolean {
  if (Math.abs(a - b) <= 0.015) return true;
  const r2 = Number(b.toFixed(2));
  return Math.abs(a - r2) <= 0.011;
}

export function validateAdaptiveOptions(
  options: unknown,
  correctIndex: unknown
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!Array.isArray(options) || options.length !== 4) {
    errors.push(
      `Question must have exactly 4 distinct answer options (got ${Array.isArray(options) ? options.length : 0}).`
    );
    return { valid: false, errors };
  }

  if (
    typeof correctIndex !== 'number' ||
    !Number.isInteger(correctIndex) ||
    correctIndex < 0 ||
    correctIndex >= 4
  ) {
    errors.push(`correctIndex must be an integer between 0 and 3 (got ${String(correctIndex)}).`);
  }

  const seenNormalized = new Set<string>();
  const numericValues: Array<number | null> = [];
  const optionUnits: string[] = [];

  for (let i = 0; i < options.length; i++) {
    const opt = typeof options[i] === 'string' ? options[i].trim() : '';
    if (!opt) {
      errors.push(`Option ${i + 1} is empty.`);
      numericValues.push(null);
      optionUnits.push('');
      continue;
    }
    const norm = normalizeOptionText(opt);
    if (seenNormalized.has(norm)) {
      errors.push(`Duplicate answer option detected: "${opt}". All 4 options must be distinct.`);
    }
    seenNormalized.add(norm);
    numericValues.push(extractSingleNumeric(opt));
    optionUnits.push(extractOptionUnitSuffix(opt));
  }

  // Ensure two options do not represent the exact same numerical magnitude with compatible units
  for (let i = 0; i < numericValues.length; i++) {
    for (let j = i + 1; j < numericValues.length; j++) {
      const a = numericValues[i];
      const b = numericValues[j];
      const unitA = optionUnits[i];
      const unitB = optionUnits[j];
      const unitsCompatible = !unitA || !unitB || unitA === unitB;
      if (a !== null && b !== null && unitsCompatible && Math.abs(a - b) <= 1e-6) {
        errors.push(
          `Options ${i + 1} ("${options[i]}") and ${j + 1} ("${options[j]}") represent the same numeric value.`
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function detectExplanationContradiction(params: {
  options: string[];
  correctIndex: number;
  explanation: string;
  hint?: string;
}): string[] {
  const errors: string[] = [];
  const { options, correctIndex, explanation, hint } = params;
  const correctOpt = (options[correctIndex] || '').trim();
  const exp = (explanation || '').trim();

  if (!exp) {
    errors.push('Explanation is empty.');
    return errors;
  }

  // 1. Check explicit self-correction / hesitant / missing-option wording
  if (
    /\b(wait,?\s+actually|let\s+me\s+recalculate|oops|my\s+earlier\s+calculation|initially\s+calculated.*but\s+actually|however,?\s+recalculating|none\s+of\s+(?:the\s+)?(?:given\s+)?options|not\s+(?:listed|present)\s+(?:in|among)\s+(?:the\s+)?options|closest\s+(?:available\s+)?(?:option|choice|value)|error\s+in\s+(?:the\s+)?options)\b/i.test(
      exp
    )
  ) {
    errors.push(
      'Explanation contains contradictory self-correction or missing-option hedging language instead of a clean verified derivation.'
    );
  }

  // 2. Check explicit Option Letter contradiction (e.g., "Option B is correct" when correctIndex = 0)
  const letterMap: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };
  const letterPatterns = [
    /\bcorrect\s+(?:answer|option|choice)\s*(?:is|:)\s*(?:option\s+)?\(?([A-D])\)?\b/i,
    /\b(?:option|choice)\s+\(?([A-D])\)?\s+is\s+(?:the\s+)?correct\b/i,
    /\bchoosing\s+(?:closest\s+)?(?:option\s+)?\(?([A-D])\)?\b/i,
  ];
  for (const re of letterPatterns) {
    const m = exp.match(re);
    if (m) {
      const mentionedIdx = letterMap[m[1].toUpperCase()];
      if (mentionedIdx !== undefined && mentionedIdx !== correctIndex) {
        errors.push(
          `Explanation states Option ${m[1].toUpperCase()} is correct, contradicting correctIndex=${correctIndex} (${String.fromCharCode(65 + correctIndex)}).`
        );
      }
    }
  }

  // 3. Check explicit final numerical conclusion against options
  const conclusionClauseRe =
    /\b(?:therefore|thus|so|hence|final\s+answer|correct\s+(?:answer|value|result)|the\s+answer|average\s+waiting\s+time|\bawt\b|average\s+turnaround\s+time|\batat\b)\b([^.\n!?]*)/gi;
  const numericConclusionRe =
    /(?:\bis\b|\bequals\b|=|:|≈)\s*(-?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)(?=\s*(?:%|ms|s|sec|seconds?|units?|ns|us|µs|bytes?|bits?|\b|$|[),;]))/gi;
  const concludedNumbers: number[] = [];

  let clauseMatch: RegExpExecArray | null;
  while ((clauseMatch = conclusionClauseRe.exec(exp)) !== null) {
    const rawClause = (clauseMatch[1] || '').replace(
      /\b(?:at|for|when|with|where|if|given|let)\s+[a-zA-Z]\s*=\s*-?\d+(?:\.\d+)?/gi,
      ''
    );
    let lastClauseVal: number | null = null;
    let numMatch: RegExpExecArray | null;
    numericConclusionRe.lastIndex = 0;
    while ((numMatch = numericConclusionRe.exec(rawClause)) !== null) {
      const val = parseNumOrFraction(numMatch[1].trim());
      if (val !== null) lastClauseVal = val;
    }
    if (lastClauseVal !== null) {
      concludedNumbers.push(lastClauseVal);
    }
  }

  const correctNum = extractSingleNumeric(correctOpt);
  if (correctNum !== null && concludedNumbers.length > 0) {
    const lastConcluded = concludedNumbers[concludedNumbers.length - 1];
    const matchesWrongOption = options.some(
      (opt, idx) =>
        idx !== correctIndex &&
        (() => {
          const n = extractSingleNumeric(opt);
          return n !== null && approxEq(n, lastConcluded);
        })()
    );
    if (!approxEq(lastConcluded, correctNum)) {
      if (matchesWrongOption) {
        errors.push(
          `Explanation concludes ${lastConcluded}, which matches a DIFFERENT option rather than correctIndex=${correctIndex} ("${correctOpt}").`
        );
      } else {
        errors.push(
          `Explanation concludes ${lastConcluded}, which disagrees with the marked correct option "${correctOpt}".`
        );
      }
    }
  }

  // 4. Hint should not directly reveal the exact non-trivial answer option
  if (hint && correctOpt.length >= 4) {
    const normHint = normalizeOptionText(hint);
    const normCorrect = normalizeOptionText(correctOpt);
    if (normHint.includes(normCorrect) && options.filter((o) => normHint.includes(normalizeOptionText(o))).length === 1) {
      errors.push(`Hint directly reveals the exact answer option ("${correctOpt}").`);
    }
  }

  return errors;
}

function normalizeProcessOrderList(raw: string): string[] | null {
  if (!/(?:->|→|,)/.test(raw)) return null;
  const parts = raw
    .split(/->|→|,|then/i)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^P\d+$/.test(s));
  return parts.length >= 2 ? parts : null;
}

function parsePidNumberMap(raw: string): Map<string, number> | null {
  const map = new Map<string, number>();
  const pidPairRe = /\b(P\d+)\s*[:=]\s*(-?\d+(?:\.\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = pidPairRe.exec(raw)) !== null) {
    map.set(m[1].toUpperCase(), Number(m[2]));
  }
  if (map.size >= 2) return map;

  // Bare comma-separated list for P1, P2, P3... e.g. "12, 10, 6" or "0, 2, 6"
  const bareNums = raw
    .replace(/ms|s|sec/gi, '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
  if (bareNums.length >= 2) {
    bareNums.forEach((val, idx) => {
      map.set(`__POS_${idx}`, val);
    });
    return map;
  }
  return null;
}

export function normalizeSchedulingPriorityRule(
  raw: unknown
): PriorityDirection | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'higher_is_higher' || s === 'higher_number_higher_priority' || s === 'largest_highest') {
    return 'higher_is_higher';
  }
  if (s === 'lower_is_higher' || s === 'smaller_is_higher' || s === 'lowest_highest') {
    return 'lower_is_higher';
  }
  return null;
}

export function normalizeSchedulingAskedMetric(
  raw: unknown,
  targetProcessId?: string
): AdaptiveSchedulingSpec['askedMetric'] | 'unknown' {
  if (typeof raw !== 'string') return 'unknown';
  const s = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!s) return 'unknown';

  const exact: Record<string, AdaptiveSchedulingSpec['askedMetric']> = {
    awt: 'awt',
    average_waiting_time: 'awt',
    avg_waiting_time: 'awt',
    avg_wt: 'awt',
    atat: 'atat',
    average_turnaround_time: 'atat',
    avg_turnaround_time: 'atat',
    avg_tat: 'atat',
    ct_of_process: 'ct_of_process',
    wt_of_process: 'wt_of_process',
    tat_of_process: 'tat_of_process',
    ct_map: 'ct_map',
    completion_times: 'ct_map',
    wt_map: 'wt_map',
    waiting_times: 'wt_map',
    tat_map: 'tat_map',
    turnaround_times: 'tat_map',
    order: 'order',
    execution_order: 'order',
    gantt_order: 'order',
    gantt_chart: 'order',
    context_switches: 'context_switches',
    context_switch_count: 'context_switches',
    num_context_switches: 'context_switches',
  };
  if (exact[s]) return exact[s];

  if (targetProcessId?.trim()) {
    if (s === 'completion_time' || s === 'completion_time_of_process') return 'ct_of_process';
    if (s === 'waiting_time' || s === 'waiting_time_of_process') return 'wt_of_process';
    if (s === 'turnaround_time' || s === 'turnaround_time_of_process') return 'tat_of_process';
  }
  return 'unknown';
}

export function optionMatchesSchedulingResult(
  optionText: string,
  result: CpuScheduleResult,
  askedMetric: AdaptiveSchedulingSpec['askedMetric'] | 'unknown',
  targetProcessId?: string
): boolean | null {
  const optNum = extractSingleNumeric(optionText);

  if (askedMetric === 'awt') {
    return optNum !== null ? approxEq(optNum, result.averageWaitingTime) : false;
  }
  if (askedMetric === 'atat') {
    return optNum !== null ? approxEq(optNum, result.averageTurnaroundTime) : false;
  }
  if (askedMetric === 'context_switches') {
    return optNum !== null ? Math.abs(optNum - result.contextSwitches) < 1e-6 : false;
  }
  if (
    (askedMetric === 'ct_of_process' ||
      askedMetric === 'wt_of_process' ||
      askedMetric === 'tat_of_process') &&
    targetProcessId
  ) {
    const proc = result.metrics.find(
      (m) => m.pid.toLowerCase() === targetProcessId.trim().toLowerCase()
    );
    if (!proc || optNum === null) return false;
    const expected =
      askedMetric === 'ct_of_process'
        ? proc.completionTime
        : askedMetric === 'wt_of_process'
          ? proc.waitingTime
          : proc.turnaroundTime;
    return approxEq(optNum, expected);
  }
  if (askedMetric === 'order') {
    const parsedOrder = normalizeProcessOrderList(optionText);
    if (!parsedOrder) return false;
    const exactOrder = result.executionOrder.map((p) => p.toUpperCase());
    return (
      parsedOrder.length === exactOrder.length &&
      parsedOrder.every((p, idx) => p === exactOrder[idx])
    );
  }
  if (askedMetric === 'ct_map' || askedMetric === 'wt_map' || askedMetric === 'tat_map') {
    const parsedMap = parsePidNumberMap(optionText);
    if (!parsedMap) return false;
    const field =
      askedMetric === 'ct_map'
        ? 'completionTime'
        : askedMetric === 'wt_map'
          ? 'waitingTime'
          : 'turnaroundTime';
    // Check named P1=..., P2=... match
    const namedEntries = Array.from(parsedMap.entries()).filter(([k]) => !k.startsWith('__POS_'));
    if (namedEntries.length >= result.metrics.length) {
      return namedEntries.every(([pid, val]) => {
        const proc = result.metrics.find((m) => m.pid.toUpperCase() === pid);
        return proc ? approxEq(val, proc[field]) : false;
      });
    }
    // Positional list matching either P1..Pn or execution order
    const vals = Array.from(parsedMap.values());
    if (vals.length === result.metrics.length) {
      const pidOrderMatch = result.metrics.every((m, idx) => approxEq(vals[idx], m[field]));
      if (pidOrderMatch) return true;
      const ganttOrderProcs = Array.from(new Set(result.executionOrder))
        .map((pid) => result.metrics.find((m) => m.pid === pid)!)
        .filter(Boolean);
      if (ganttOrderProcs.length === vals.length) {
        return ganttOrderProcs.every((m, idx) => approxEq(vals[idx], m[field]));
      }
    }
    return false;
  }

  return null;
}

export function verifyAdaptiveCpuSchedulingQuestion(params: {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  schedulingSpec?: AdaptiveSchedulingSpec;
}): { errors: string[]; computedSummary?: string; processTableSignature?: string } {
  const { question, options, correctIndex, explanation, schedulingSpec } = params;
  const parsedText = tryParseCpuSchedulingFromText(question);

  const hasSpecProcesses =
    Array.isArray(schedulingSpec?.processes) && schedulingSpec!.processes!.length >= 2;

  if (!parsedText && !hasSpecProcesses) {
    return { errors: [] };
  }

  const errors: string[] = [];

  // Cross-check question text table against structured schedulingSpec if both exist
  if (parsedText && hasSpecProcesses) {
    const specProcs = schedulingSpec!.processes!;
    if (parsedText.processes.length !== specProcs.length) {
      errors.push(
        `Question stem defines ${parsedText.processes.length} processes, but schedulingSpec has ${specProcs.length}.`
      );
    } else {
      for (const tp of parsedText.processes) {
        const sp = specProcs.find((p) => p.pid.toUpperCase() === tp.pid.toUpperCase());
        if (
          !sp ||
          Math.abs(Number(sp.arrivalTime) - tp.arrivalTime) > 1e-6 ||
          Math.abs(Number(sp.burstTime) - tp.burstTime) > 1e-6 ||
          (tp.priority !== undefined && Math.abs(Number(sp.priority) - tp.priority) > 1e-6)
        ) {
          errors.push(
            `Process ${tp.pid} in question text does not match structured schedulingSpec.`
          );
          break;
        }
      }
    }
  }

  const algorithm: SchedulingAlgorithm | null =
    (typeof schedulingSpec?.algorithm === 'string'
      ? normalizeSchedulingAlgorithm(schedulingSpec.algorithm)
      : null) ?? parsedText?.algorithm ?? null;

  const processes: CpuProcessInput[] = hasSpecProcesses
    ? schedulingSpec!.processes!.map((p, i) => ({
        pid: String(p.pid || `P${i + 1}`).trim().toUpperCase(),
        arrivalTime: Number(p.arrivalTime),
        burstTime: Number(p.burstTime),
        ...(typeof p.priority === 'number' ? { priority: Number(p.priority) } : {}),
      }))
    : parsedText?.processes ?? [];

  if (!algorithm || processes.length < 2) {
    return { errors };
  }

  const priorityDirection: PriorityDirection =
    normalizeSchedulingPriorityRule(schedulingSpec?.priorityRule) ??
    parsedText?.priorityDirection ??
    'lower_is_higher';

  const timeQuantum =
    typeof schedulingSpec?.timeQuantum === 'number' && schedulingSpec.timeQuantum > 0
      ? schedulingSpec.timeQuantum
      : parsedText?.timeQuantum;

  const contextSwitchTime =
    typeof schedulingSpec?.contextSwitchTime === 'number' && schedulingSpec.contextSwitchTime >= 0
      ? schedulingSpec.contextSwitchTime
      : parsedText?.contextSwitchTime ?? 0;

  let result: CpuScheduleResult;
  try {
    result = solveCpuScheduling({
      algorithm,
      processes,
      timeQuantum,
      priorityDirection,
      contextSwitchTime,
    });
  } catch (err: unknown) {
    errors.push(
      `Invalid CPU Scheduling parameters: ${err instanceof Error ? err.message : 'simulation failed'}.`
    );
    return { errors };
  }

  const processTableSignature = [
    algorithm,
    timeQuantum ?? '',
    priorityDirection,
    processes
      .map((p) => `${p.pid}:${p.arrivalTime},${p.burstTime},${p.priority ?? ''}`)
      .join(';'),
  ].join('|');

  const computedSummary = `Order=${result.executionOrder.join('->')}; AWT=${formatSchedulingNumber(result.averageWaitingTime)} ms; ATAT=${formatSchedulingNumber(result.averageTurnaroundTime)} ms`;

  const targetProcessId =
    schedulingSpec?.targetProcessId?.trim() || parsedText?.askedProcessId;
  const specMetric = normalizeSchedulingAskedMetric(
    schedulingSpec?.askedMetric,
    targetProcessId
  );
  const askedMetric =
    specMetric !== 'unknown' ? specMetric : parsedText?.askedMetric ?? 'unknown';

  if (askedMetric !== 'unknown') {
    const matchFlags = options.map((opt) =>
      optionMatchesSchedulingResult(opt, result, askedMetric, targetProcessId)
    );
    if (matchFlags[correctIndex] === false) {
      errors.push(
        `Correct option "${options[correctIndex]}" does NOT match deterministic ${algorithm.toUpperCase()} result (${computedSummary}).`
      );
    }
    const matchingCount = matchFlags.filter((f) => f === true).length;
    if (matchingCount > 1) {
      errors.push(
        `Multiple answer options match the verified ${algorithm.toUpperCase()} result (${computedSummary}). Exactly one option must be correct.`
      );
    }
  }

  // Cross-check explicit AWT / ATAT claims inside the explanation text
  const expAwtMatch = explanation.match(
    /(?:average\s+waiting\s+time|\bawt\b|avg\.?\s*wt)\s*(?:is|=|:|≈)?\s*(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)\s*(?:ms)?/i
  );
  if (expAwtMatch) {
    const claimedAwt = parseNumOrFraction(expAwtMatch[1].trim());
    if (claimedAwt !== null && !approxEq(claimedAwt, result.averageWaitingTime)) {
      errors.push(
        `Explanation states AWT = ${expAwtMatch[1].trim()} ms, whereas exact ${algorithm.toUpperCase()} AWT is ${formatSchedulingNumber(result.averageWaitingTime)} ms.`
      );
    }
  }

  const expAtatMatch = explanation.match(
    /(?:average\s+turnaround\s+time|\batat\b|avg\.?\s*tat)\s*(?:is|=|:|≈)?\s*(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)\s*(?:ms)?/i
  );
  if (expAtatMatch) {
    const claimedAtat = parseNumOrFraction(expAtatMatch[1].trim());
    if (claimedAtat !== null && !approxEq(claimedAtat, result.averageTurnaroundTime)) {
      errors.push(
        `Explanation states ATAT = ${expAtatMatch[1].trim()} ms, whereas exact ${algorithm.toUpperCase()} ATAT is ${formatSchedulingNumber(result.averageTurnaroundTime)} ms.`
      );
    }
  }

  return { errors, computedSummary, processTableSignature };
}

export function extractQuestionPatternSignature(question: string, conceptName?: string): string | undefined {
  const lower = `${conceptName || ''} ${question}`.toLowerCase();
  if (
    /srtf|shortest\s+remaining/.test(lower) &&
    /\b(preempt(?:ion|s|ed)?|when\s+does.*interrupt|condition\s+(?:for|triggers?)\s+preemption|switch.*remaining)\b/.test(
      lower
    )
  ) {
    return 'srtf_preemption_condition';
  }
  if (/round\s*robin/.test(lower) && /\b(time\s*quantum|quantum\s+is\s+(?:very\s+)?(?:large|small|infinite)|behaves?\s+like\s+fcfs|overhead.*quantum)\b/.test(lower)) {
    return 'rr_quantum_behavior';
  }
  if (/fcfs|first[\s-]*come/.test(lower) && /\bconvoy\s+effect\b/.test(lower)) {
    return 'fcfs_convoy_effect';
  }
  if (/starvation|aging/.test(lower) && /\b(aging|prevent\s+starvation|indefinite\s+blocking)\b/.test(lower) && !/\bP1\b/i.test(question)) {
    return 'starvation_aging_theory';
  }
  if (/\bsjf\b/.test(lower) && /\b(optimal|minimum\s+average\s+waiting\s+time|provably\s+optimal)\b/.test(lower) && !/\bP1\b/i.test(question)) {
    return 'sjf_optimality_theory';
  }
  return undefined;
}

function tokenizeNormalized(text: string, stripNumbers: boolean): Set<string> {
  let cleaned = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ');
  if (stripNumbers) {
    cleaned = cleaned.replace(/\b\d+(?:\.\d+)?\b/g, '#');
  }
  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length > 2 && !['the', 'and', 'for', 'are', 'with', 'that', 'this', 'what', 'which', 'following'].includes(t));
  return new Set(tokens);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function isDuplicateOrNearDuplicateQuestion(params: {
  question: string;
  conceptName?: string;
  processTableSignature?: string;
  patternSignature?: string;
  history: SessionQuestionHistoryEntry[];
}): { isDuplicate: boolean; reason?: string } {
  const { question, conceptName, processTableSignature, patternSignature, history } = params;
  const normCandidate = question.trim().toLowerCase().replace(/\s+/g, ' ');
  const candWords = tokenizeNormalized(question, false);
  const candTemplateWords = tokenizeNormalized(question, true);
  const candPattern = patternSignature ?? extractQuestionPatternSignature(question, conceptName);

  for (const prev of history) {
    const normPrev = prev.question.trim().toLowerCase().replace(/\s+/g, ' ');
    if (normCandidate === normPrev) {
      return { isDuplicate: true, reason: 'Exact duplicate of a previously asked question in this session.' };
    }

    if (processTableSignature && prev.processTableSignature && processTableSignature === prev.processTableSignature) {
      return {
        isDuplicate: true,
        reason: 'Repeats the exact same CPU scheduling process table and algorithm from earlier in this session.',
      };
    }

    if (candPattern) {
      const prevPattern =
        prev.patternSignature ?? extractQuestionPatternSignature(prev.question, prev.conceptName);
      if (prevPattern === candPattern) {
        return {
          isDuplicate: true,
          reason: `Repeats the same conceptual question pattern (${candPattern}) already asked in this session.`,
        };
      }
    }

    const prevWords = tokenizeNormalized(prev.question, false);
    const wordSim = jaccardSimilarity(candWords, prevWords);
    if (wordSim >= 0.72) {
      return {
        isDuplicate: true,
        reason: `Near-duplicate wording (${Math.round(wordSim * 100)}% overlap) with a prior session question.`,
      };
    }

    const prevTemplateWords = tokenizeNormalized(prev.question, true);
    const templateSim = jaccardSimilarity(candTemplateWords, prevTemplateWords);
    if (templateSim >= 0.8 && !processTableSignature) {
      return {
        isDuplicate: true,
        reason: `Only minor wording/numeric tweak (${Math.round(templateSim * 100)}% structural overlap) of a prior session question.`,
      };
    }
  }

  return { isDuplicate: false };
}

export function validateAdaptiveQuestionCandidate(params: {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  hint?: string;
  conceptName?: string;
  schedulingSpec?: AdaptiveSchedulingSpec;
  sessionHistory?: SessionQuestionHistoryEntry[];
}): AdaptiveValidationResult {
  const errors: string[] = [];

  const optValidation = validateAdaptiveOptions(params.options, params.correctIndex);
  errors.push(...optValidation.errors);

  if (optValidation.valid) {
    const contradictionErrors = detectExplanationContradiction({
      options: params.options,
      correctIndex: params.correctIndex,
      explanation: params.explanation,
      hint: params.hint,
    });
    errors.push(...contradictionErrors);
  }

  let computedSummary: string | undefined;
  let processTableSignature: string | undefined;

  if (
    isCpuSchedulingText(params.question) ||
    Boolean(params.schedulingSpec?.isSchedulingNumerical) ||
    (Array.isArray(params.schedulingSpec?.processes) && params.schedulingSpec!.processes!.length >= 2)
  ) {
    const schedCheck = verifyAdaptiveCpuSchedulingQuestion({
      question: params.question,
      options: params.options,
      correctIndex: params.correctIndex,
      explanation: params.explanation,
      schedulingSpec: params.schedulingSpec,
    });
    errors.push(...schedCheck.errors);
    computedSummary = schedCheck.computedSummary;
    processTableSignature = schedCheck.processTableSignature;
  }

  const patternSignature = extractQuestionPatternSignature(params.question, params.conceptName);

  if (Array.isArray(params.sessionHistory) && params.sessionHistory.length > 0) {
    const dup = isDuplicateOrNearDuplicateQuestion({
      question: params.question,
      conceptName: params.conceptName,
      processTableSignature,
      patternSignature,
      history: params.sessionHistory,
    });
    if (dup.isDuplicate && dup.reason) {
      errors.push(dup.reason);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    computedSummary,
    patternSignature,
    processTableSignature,
  };
}
