import { all, create } from 'mathjs';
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
import {
  normalizeMathExpression,
  verifyMathSolution,
  type VerificationSpec,
} from './mathVerifier.ts';
import {
  approxEq,
  detectExplanationContradiction,
  extractSingleNumeric,
  normalizeSchedulingAskedMetric,
  normalizeSchedulingPriorityRule,
  optionMatchesSchedulingResult,
  parseNumOrFraction,
  validateAdaptiveOptions,
  type AdaptiveSchedulingSpec,
} from './adaptiveValidator.ts';

const math = create(all, {});

export interface QuizCandidateQuestion {
  id?: number;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  schedulingSpec?: AdaptiveSchedulingSpec;
  verificationSpec?: VerificationSpec;
}

export interface QuizValidationResult {
  valid: boolean;
  errors: string[];
  isNumerical: boolean;
  isCpuScheduling: boolean;
  verificationStatus: 'verified' | 'unverified' | 'failed' | 'conceptual';
  computedResult?: string;
  matchingOptionIndices?: number[];
}

function isTrivialConstantOnlyExpression(expr: string): boolean {
  const cleaned = expr.trim();
  if (!cleaned) return true;
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    return true;
  }
  return false;
}

function detectDistractorUnitSuffix(options: string[]): string {
  for (const opt of options) {
    const m = opt.trim().match(/^-?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?\s*(%|°[CF]?|cycles?|ns|us|µs|ms|s|sec|seconds?|units?|ways?|bytes?|bits?|kb|mb|gb|tb|hz|khz|mhz|ghz|km\/h|m\/s|j|w|n|v|a)\s*$/i);
    if (m) {
      return m[1] === '%' ? '%' : ` ${m[1]}`;
    }
  }
  return '';
}

function formatScalarForQuiz(
  value: number,
  options: string[],
  allowPercentScale = false
): string {
  const unitSuffix = detectDistractorUnitSuffix(options);
  const displayValue =
    allowPercentScale && unitSuffix === '%' && value >= 0 && value <= 1.0001
      ? value * 100
      : value;
  const rounded = Number.isInteger(displayValue)
    ? String(displayValue)
    : Math.abs(displayValue - Math.round(displayValue)) <= 1e-6
      ? String(Math.round(displayValue))
      : Number(displayValue.toFixed(2)).toString();
  // Preserve 2 decimals if other options consistently show 2 decimals (e.g. 2.00, 3.33, 4.00)
  const twoDecCount = options.filter((o) => /\.\d{2}\b/.test(o)).length;
  const formatted =
    !Number.isInteger(displayValue) && twoDecCount >= 2 ? displayValue.toFixed(2) : rounded;
  return `${formatted}${unitSuffix}`;
}

function optionMatchesNumericValue(
  optionText: string,
  expectedValue: number,
  allowPercentScale: boolean
): boolean {
  const cleaned = optionText.trim();
  const isPercentOpt = /%\s*$/.test(cleaned);
  const num = extractSingleNumeric(cleaned);
  if (num !== null) {
    if (isPercentOpt && allowPercentScale && expectedValue >= 0 && expectedValue <= 1.0001) {
      if (approxEq(num / 100, expectedValue)) return true;
    }
    if (approxEq(num, expectedValue)) return true;
  }
  return false;
}

function buildDistinctNumericDistractor(
  baseValue: number,
  unitSuffix: string,
  existingOptions: string[],
  allowPercentScale: boolean,
  attemptOffset: number
): string {
  const displayBase =
    allowPercentScale && unitSuffix === '%' && baseValue >= 0 && baseValue <= 1.0001
      ? baseValue * 100
      : baseValue;
  const step = Math.abs(displayBase) < 1 ? 0.15 : Math.abs(displayBase) < 10 ? 0.67 : Math.max(1, Math.round(Math.abs(displayBase) * 0.2));
  const candidates = [
    displayBase + step * (attemptOffset + 1),
    Math.max(0, displayBase - step * (attemptOffset + 1)),
    displayBase + (attemptOffset + 2) * (Number.isInteger(displayBase) ? 2 : 1.33),
    Math.max(0, displayBase * 1.5 + attemptOffset + 1),
    displayBase + attemptOffset + 3.25,
  ];

  for (const cand of candidates) {
    const rounded = Number.isInteger(displayBase)
      ? Math.round(cand)
      : Number(cand.toFixed(2));
    const compareVal =
      allowPercentScale && unitSuffix === '%' && baseValue >= 0 && baseValue <= 1.0001
        ? rounded / 100
        : rounded;
    if (approxEq(compareVal, baseValue)) continue;
    const text = `${!Number.isInteger(displayBase) && existingOptions.some((o) => /\.\d{2}\b/.test(o)) ? rounded.toFixed(2) : rounded}${unitSuffix}`;
    const collides = existingOptions.some((existing) => {
      if (!existing) return false;
      const exNum = extractSingleNumeric(existing);
      if (exNum !== null && approxEq(exNum, rounded)) return true;
      return optionMatchesNumericValue(existing, compareVal, allowPercentScale);
    });
    if (!collides) {
      return text;
    }
  }

  return `${Number((displayBase + attemptOffset + 5.5).toFixed(2))}${unitSuffix}`;
}

export function detectNumericalQuizIntent(
  question: string,
  options: string[],
  verificationSpec?: VerificationSpec,
  schedulingSpec?: AdaptiveSchedulingSpec
): { isNumerical: boolean; isCpuScheduling: boolean } {
  const trimmedQ = question.trim();
  const parsedCpu = tryParseCpuSchedulingFromText(trimmedQ);
  const isCpuScheduling = Boolean(
    parsedCpu ||
      schedulingSpec?.isSchedulingNumerical ||
      (Array.isArray(schedulingSpec?.processes) && schedulingSpec!.processes!.length >= 2) ||
      verificationSpec?.algorithmSpec?.algorithmType === 'cpu_scheduling'
  );

  if (isCpuScheduling) {
    return { isNumerical: true, isCpuScheduling: true };
  }

  const hasStructuredSpec = Boolean(
    verificationSpec &&
      (verificationSpec.expressionToEvaluate?.trim() ||
        verificationSpec.equationLhs?.trim() ||
        verificationSpec.expectedNumericOrMatrixResult?.trim() ||
        (Array.isArray(verificationSpec.candidateSolutions) &&
          verificationSpec.candidateSolutions.length > 0) ||
        verificationSpec.derivativeCheck ||
        verificationSpec.algorithmSpec)
  );

  if (hasStructuredSpec) {
    return { isNumerical: true, isCpuScheduling: false };
  }

  const numericOptCount = options.filter((o) => extractSingleNumeric(o) !== null).length;
  const lower = trimmedQ.toLowerCase();

  const isPureLabelOrYearQuestion =
    /\b(which\s+year|what\s+year|in\s+what\s+year|port\s+number|http\s+status|status\s+code|rfc\s+number|version\s+of|atomic\s+number|how\s+many\s+(?:layers|phases|stages|steps|chromosomes|bits\s+in\s+(?:an?\s+)?ipv[46]|bytes\s+in))\b/i.test(
      lower
    ) && !/[+\-*/^=]/.test(trimmedQ);

  if (isPureLabelOrYearQuestion) {
    return { isNumerical: false, isCpuScheduling: false };
  }

  const hasMathVerbOrTopic =
    /\b(calculate|compute|find\s+the\s+(?:value|average|sum|total|probability|percentage|ratio|mean|median|waiting|turnaround|completion|derivative|integral|speedup|throughput|effective|hit)|evaluate|solve\s+(?:for|the\s+equation)|simplify|differentiate|integrate|how\s+many\s+(?:ways|combinations|permutations|context\s+switches|page\s+faults|comparisons)|what\s+is\s+(?:\d|%|\(|the\s+(?:value|average|sum|product|quotient|remainder|probability|percentage|waiting\s+time|turnaround\s+time|completion\s+time|effective\s+access\s+time|speedup|throughput)))\b/i.test(
      lower
    ) ||
    /(?:\d+\s*[+\-*/^]\s*\d+|\b\d+\s*%|\b\d+\s*[CP]\s*\d+\b|\b\d+\s*!|d\/dx)/i.test(trimmedQ);

  const hasSchedulingMetricsWithoutTable =
    isCpuSchedulingText(trimmedQ) && numericOptCount >= 2;

  return {
    isNumerical:
      hasSchedulingMetricsWithoutTable ||
      (numericOptCount >= 2 && hasMathVerbOrTopic),
    isCpuScheduling: false,
  };
}

export function tryParseStandaloneMathFromQuestion(question: string): VerificationSpec | null {
  const q = question.trim();
  if (!q) return null;

  // 1. "X% of Y"
  const pctMatch = q.match(/\b(\d+(?:\.\d+)?)\s*%\s+of\s+(-?\d+(?:\.\d+)?)/i);
  if (pctMatch) {
    return {
      problemType: 'arithmetic',
      expressionToEvaluate: `(${pctMatch[1]} / 100) * ${pctMatch[2]}`,
    };
  }

  // 2. Combinations / Permutations / Factorial: "5C2", "5P2", "5!"
  const nCrMatch = q.match(/\b(\d+)\s*C\s*(\d+)\b/);
  if (nCrMatch) {
    return {
      problemType: 'combinatorics',
      algorithmSpec: {
        algorithmType: 'combinatorics',
        combinatoricsOp: 'nCr',
        n: Number(nCrMatch[1]),
        r: Number(nCrMatch[2]),
      },
    };
  }
  const nPrMatch = q.match(/\b(\d+)\s*P\s*(\d+)\b/);
  if (nPrMatch) {
    return {
      problemType: 'combinatorics',
      algorithmSpec: {
        algorithmType: 'combinatorics',
        combinatoricsOp: 'nPr',
        n: Number(nPrMatch[1]),
        r: Number(nPrMatch[2]),
      },
    };
  }
  const factMatch = q.match(/\b(\d+)\s*!/);
  if (factMatch && Number(factMatch[1]) <= 20) {
    return {
      problemType: 'combinatorics',
      algorithmSpec: {
        algorithmType: 'combinatorics',
        combinatoricsOp: 'factorial',
        n: Number(factMatch[1]),
      },
    };
  }

  // 3. Linear/algebraic equation e.g. "Solve for x: 2x + 6 = 14"
  const eqMatch = q.match(
    /(?:solve(?:\s+for\s+([a-zA-Z]))?\s*[:,-]?\s*|equation\s*[:,-]?\s*)([0-9a-zA-Z.+\-*/^()\s]+)=\s*([0-9a-zA-Z+\-*/^()\s]+(?:\.\d+[0-9a-zA-Z+\-*/^()\s]*)?)/i
  );
  if (eqMatch) {
    const lhs = eqMatch[2].trim();
    const rhs = eqMatch[3].trim().replace(/[?.!]+$/, '').trim();
    const varMatch = (eqMatch[1] || `${lhs} ${rhs}`.match(/\b([a-zA-Z])\b/)?.[1] || 'x').trim();
    if (lhs && rhs && /[a-zA-Z]/.test(lhs + rhs)) {
      return {
        problemType: 'equation',
        equationLhs: lhs,
        equationRhs: rhs,
        variableName: varMatch,
      };
    }
  }

  // 4. Direct arithmetic expression e.g. "Evaluate (12 + 8) / 4", "What is 15 * 4 + 10?", or "Evaluate log2(64)"
  const exprMatch = q.match(
    /(?:evaluate|calculate|compute|simplify|what\s+is)\s*(?:the\s+value\s+of\s*)?([(\da-zA-Z][0-9a-zA-Z.+\-*/^(),\s_]{1,})/i
  );
  if (exprMatch) {
    const candidateExpr = exprMatch[1].trim().replace(/[?.!]+$/, '').trim();
    const allowedTokens = new Set([
      'sqrt',
      'log2',
      'log10',
      'log',
      'abs',
      'sin',
      'cos',
      'tan',
      'factorial',
      'combinations',
      'permutations',
      'pi',
      'e',
    ]);
    const identifiers = candidateExpr.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) || [];
    const allAllowed = identifiers.every((id) => allowedTokens.has(id.toLowerCase()));
    const hasComputation = /[+\-*/^]/.test(candidateExpr) || identifiers.some((id) => id !== 'pi' && id !== 'e');
    if (allAllowed && hasComputation && /\d/.test(candidateExpr)) {
      try {
        const res = math.evaluate(normalizeMathExpression(candidateExpr));
        if (typeof res === 'number' && Number.isFinite(res)) {
          return {
            problemType: 'arithmetic',
            expressionToEvaluate: candidateExpr,
          };
        }
      } catch {
        // Ignore non-evaluable prose
      }
    }
  }

  return null;
}

interface CpuGroundTruth {
  result: CpuScheduleResult;
  algorithm: SchedulingAlgorithm;
  askedMetric: AdaptiveSchedulingSpec['askedMetric'] | 'unknown';
  targetProcessId?: string;
  computedSummary: string;
  scalarExpected?: number;
  orderExpected?: string[];
}

function resolveCpuGroundTruth(candidate: QuizCandidateQuestion): {
  truth: CpuGroundTruth | null;
  errors: string[];
} {
  const errors: string[] = [];
  const parsedText = tryParseCpuSchedulingFromText(candidate.question);
  const spec = candidate.schedulingSpec;
  const hasSpecProcs = Array.isArray(spec?.processes) && spec!.processes!.length >= 2;

  if (!parsedText && !hasSpecProcs) {
    return { truth: null, errors };
  }

  if (parsedText && hasSpecProcs) {
    const specProcs = spec!.processes!;
    if (parsedText.processes.length !== specProcs.length) {
      errors.push(
        `Question defines ${parsedText.processes.length} processes, whereas schedulingSpec defines ${specProcs.length}.`
      );
    } else {
      for (const tp of parsedText.processes) {
        const sp = specProcs.find(
          (p) => String(p?.pid ?? '').trim().toUpperCase() === tp.pid.toUpperCase()
        );
        if (
          !sp ||
          Math.abs(Number(sp.arrivalTime) - tp.arrivalTime) > 1e-6 ||
          Math.abs(Number(sp.burstTime) - tp.burstTime) > 1e-6 ||
          (tp.priority !== undefined && Math.abs(Number(sp.priority) - tp.priority) > 1e-6)
        ) {
          errors.push(`Process ${tp.pid} in question does not match schedulingSpec.`);
          break;
        }
      }
    }
  }

  const algorithm: SchedulingAlgorithm | null =
    (typeof spec?.algorithm === 'string'
      ? normalizeSchedulingAlgorithm(spec.algorithm)
      : null) ?? parsedText?.algorithm ?? null;

  const processes: CpuProcessInput[] = hasSpecProcs
    ? spec!.processes!.map((p, i) => ({
        pid: String(p.pid || `P${i + 1}`).trim().toUpperCase(),
        arrivalTime: Number(p.arrivalTime),
        burstTime: Number(p.burstTime),
        ...(typeof p.priority === 'number' ? { priority: Number(p.priority) } : {}),
      }))
    : parsedText?.processes ?? [];

  if (!algorithm || processes.length < 2) {
    return { truth: null, errors };
  }

  const priorityDirection: PriorityDirection =
    normalizeSchedulingPriorityRule(spec?.priorityRule) ??
    parsedText?.priorityDirection ??
    'lower_is_higher';

  const timeQuantum =
    typeof spec?.timeQuantum === 'number' && spec.timeQuantum > 0
      ? spec.timeQuantum
      : parsedText?.timeQuantum;

  const contextSwitchTime =
    typeof spec?.contextSwitchTime === 'number' && spec.contextSwitchTime >= 0
      ? spec.contextSwitchTime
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
      `Invalid CPU Scheduling input: ${err instanceof Error ? err.message : 'simulation failed'}.`
    );
    return { truth: null, errors };
  }

  const targetProcessId = spec?.targetProcessId?.trim() || parsedText?.askedProcessId;
  const specMetric = normalizeSchedulingAskedMetric(spec?.askedMetric, targetProcessId);
  const askedMetric: AdaptiveSchedulingSpec['askedMetric'] | 'unknown' =
    specMetric !== 'unknown' ? specMetric : parsedText?.askedMetric ?? 'unknown';

  let scalarExpected: number | undefined;
  let orderExpected: string[] | undefined;

  if (askedMetric === 'awt') {
    scalarExpected = result.averageWaitingTime;
  } else if (askedMetric === 'atat') {
    scalarExpected = result.averageTurnaroundTime;
  } else if (askedMetric === 'context_switches') {
    scalarExpected = result.contextSwitches;
  } else if (
    (askedMetric === 'ct_of_process' ||
      askedMetric === 'wt_of_process' ||
      askedMetric === 'tat_of_process') &&
    targetProcessId
  ) {
    const proc = result.metrics.find(
      (m) => m.pid.toLowerCase() === targetProcessId.trim().toLowerCase()
    );
    if (proc) {
      scalarExpected =
        askedMetric === 'ct_of_process'
          ? proc.completionTime
          : askedMetric === 'wt_of_process'
            ? proc.waitingTime
            : proc.turnaroundTime;
    }
  } else if (askedMetric === 'order') {
    orderExpected = result.executionOrder;
  }

  const computedSummary = `Order=${result.executionOrder.join('->')}; AWT=${formatSchedulingNumber(result.averageWaitingTime)}; ATAT=${formatSchedulingNumber(result.averageTurnaroundTime)}`;

  return {
    truth: {
      result,
      algorithm,
      askedMetric,
      targetProcessId,
      computedSummary,
      scalarExpected,
      orderExpected,
    },
    errors,
  };
}

function extractScalarFromComputedResult(computedResult: string): number | null {
  const direct = extractSingleNumeric(computedResult);
  if (direct !== null) return direct;

  // e.g. "8/3 (2.6666667)"
  const fracWithParen = computedResult.match(
    /^(-?\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?)\s*\([^)]+\)$/
  );
  if (fracWithParen) {
    return parseNumOrFraction(fracWithParen[1]);
  }

  // e.g. "Max Weight = 17 via ...", "Shortest Distance = 5 (...)", "Total Weight = 9", "LCS length = 4; ..."
  const labeledScalar = computedResult.match(
    /(?:max\s+weight|shortest\s+distance|total\s+weight|lcs\s+length)\s*=\s*(-?\d+(?:\.\d+)?)/i
  );
  if (labeledScalar) {
    const n = Number(labeledScalar[1]);
    return Number.isFinite(n) ? n : null;
  }

  return null;
}

function resolveMathScalarGroundTruth(
  question: string,
  spec: VerificationSpec
): {
  scalarExpected: number | null;
  displayResult: string | null;
  isUnitExpression: boolean;
  unitEvaluated?: unknown;
} {
  if (spec.expressionToEvaluate?.trim() && !isTrivialConstantOnlyExpression(spec.expressionToEvaluate)) {
    try {
      const evaluated = math.evaluate(normalizeMathExpression(spec.expressionToEvaluate));
      if (typeof evaluated === 'number' && Number.isFinite(evaluated)) {
        return {
          scalarExpected: evaluated,
          displayResult: formatSchedulingNumber(evaluated, 4),
          isUnitExpression: false,
        };
      }
      if (
        evaluated &&
        typeof evaluated === 'object' &&
        ('isFraction' in evaluated || 'isBigNumber' in evaluated)
      ) {
        const val = Number((evaluated as { valueOf: () => number }).valueOf());
        if (Number.isFinite(val)) {
          return {
            scalarExpected: val,
            displayResult: formatSchedulingNumber(val, 4),
            isUnitExpression: false,
          };
        }
      }
      if (evaluated && typeof evaluated === 'object' && math.isUnit(evaluated)) {
        const unitStr = String(evaluated);
        const sciMatch = unitStr.match(/^([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i);
        const numericPart = sciMatch ? Number(sciMatch[1]) : NaN;
        if (Number.isFinite(numericPart)) {
          return {
            scalarExpected: numericPart,
            displayResult: unitStr,
            isUnitExpression: true,
            unitEvaluated: evaluated,
          };
        }
      }
    } catch {
      // fall through to verifyMathSolution
    }
  }

  // Fallback via verifyMathSolution computedResult
  const outcome = verifyMathSolution(question, spec, undefined);
  if (outcome.computedResult) {
    const num = extractScalarFromComputedResult(outcome.computedResult);
    if (num !== null) {
      return {
        scalarExpected: num,
        displayResult: outcome.computedResult,
        isUnitExpression: false,
      };
    }
  }
  return {
    scalarExpected: null,
    displayResult: outcome.computedResult ?? null,
    isUnitExpression: false,
  };
}

export function validateQuizQuestion(candidate: QuizCandidateQuestion): QuizValidationResult {
  const errors: string[] = [];
  const questionText = (candidate.question || '').trim();
  const options = Array.isArray(candidate.options)
    ? candidate.options.map((o) => String(o ?? '').trim())
    : [];
  const correctIndex = candidate.correctIndex;
  const explanation = (candidate.explanation || '').trim();

  if (!questionText) {
    errors.push('Question stem is empty.');
  }

  const optValidation = validateAdaptiveOptions(options, correctIndex);
  errors.push(...optValidation.errors);

  const intent = detectNumericalQuizIntent(
    questionText,
    options,
    candidate.verificationSpec,
    candidate.schedulingSpec
  );

  if (optValidation.valid) {
    const contradictionErrors = detectExplanationContradiction({
      options,
      correctIndex,
      explanation,
    });
    errors.push(...contradictionErrors);
  }

  // Conceptual non-numerical MCQ
  if (!intent.isNumerical) {
    return {
      valid: errors.length === 0,
      errors,
      isNumerical: false,
      isCpuScheduling: false,
      verificationStatus: 'conceptual',
    };
  }

  // Check CPU Scheduling deterministically
  if (intent.isCpuScheduling) {
    const { truth, errors: cpuInitErrors } = resolveCpuGroundTruth(candidate);
    errors.push(...cpuInitErrors);

    if (!truth) {
      if (cpuInitErrors.length === 0) {
        errors.push(
          'CPU Scheduling numerical MCQ lacked complete process table/algorithm parameters for independent deterministic verification.'
        );
      }
      return {
        valid: false,
        errors,
        isNumerical: true,
        isCpuScheduling: true,
        verificationStatus: 'unverified',
      };
    }

    if (truth.askedMetric === 'unknown') {
      errors.push(
        'CPU Scheduling numerical MCQ did not clearly identify which metric (AWT, ATAT, CT, WT, TAT, order) is being asked.'
      );
      return {
        valid: false,
        errors,
        isNumerical: true,
        isCpuScheduling: true,
        verificationStatus: 'unverified',
        computedResult: truth.computedSummary,
      };
    }

    const matchFlags = optValidation.valid
      ? options.map((opt) =>
          optionMatchesSchedulingResult(opt, truth.result, truth.askedMetric, truth.targetProcessId)
        )
      : [];
    const matchingIndices = matchFlags
      .map((matched, idx) => (matched === true ? idx : -1))
      .filter((idx) => idx >= 0);

    if (optValidation.valid) {
      if (matchingIndices.length === 0) {
        errors.push(
          `None of the 4 options match the verified ${truth.algorithm.toUpperCase()} result (${truth.computedSummary}).`
        );
      } else if (matchingIndices.length > 1) {
        errors.push(
          `Multiple options (${matchingIndices.map((i) => options[i]).join(', ')}) match the verified ${truth.algorithm.toUpperCase()} result (${truth.computedSummary}). Exactly one option must match.`
        );
      } else if (matchingIndices[0] !== correctIndex) {
        errors.push(
          `correctIndex=${correctIndex} ("${options[correctIndex]}") disagrees with the verified matching option at index ${matchingIndices[0]} ("${options[matchingIndices[0]]}").`
        );
      }
    }

    // Cross-check AWT / ATAT claims inside explanation
    const expAwtMatch = explanation.match(
      /(?:average\s+waiting\s+time|\bawt\b|avg\.?\s*wt)\s*(?:is|=|:|≈)?\s*(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)\s*(?:ms)?/i
    );
    if (expAwtMatch) {
      const claimedAwt = parseNumOrFraction(expAwtMatch[1].trim());
      if (claimedAwt !== null && !approxEq(claimedAwt, truth.result.averageWaitingTime)) {
        errors.push(
          `Explanation states AWT = ${expAwtMatch[1].trim()}, contradicting verified ${truth.algorithm.toUpperCase()} AWT = ${formatSchedulingNumber(truth.result.averageWaitingTime)}.`
        );
      }
    }
    const expAtatMatch = explanation.match(
      /(?:average\s+turnaround\s+time|\batat\b|avg\.?\s*tat)\s*(?:is|=|:|≈)?\s*(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)\s*(?:ms)?/i
    );
    if (expAtatMatch) {
      const claimedAtat = parseNumOrFraction(expAtatMatch[1].trim());
      if (claimedAtat !== null && !approxEq(claimedAtat, truth.result.averageTurnaroundTime)) {
        errors.push(
          `Explanation states ATAT = ${expAtatMatch[1].trim()}, contradicting verified ${truth.algorithm.toUpperCase()} ATAT = ${formatSchedulingNumber(truth.result.averageTurnaroundTime)}.`
        );
      }
    }

    const failed = errors.length > 0;
    return {
      valid: !failed,
      errors,
      isNumerical: true,
      isCpuScheduling: true,
      verificationStatus: failed ? 'failed' : 'verified',
      computedResult: truth.computedSummary,
      matchingOptionIndices: matchingIndices,
    };
  }

  // General Numerical / Mathematical / Algorithmic Verification (Requirement 9)
  const specToUse: VerificationSpec | null =
    candidate.verificationSpec ?? tryParseStandaloneMathFromQuestion(questionText);

  if (!specToUse) {
    errors.push(
      'Numerical MCQ lacked deterministic verification parameters (verificationSpec) and could not be independently verified.'
    );
    return {
      valid: false,
      errors,
      isNumerical: true,
      isCpuScheduling: false,
      verificationStatus: 'unverified',
    };
  }

  if (
    specToUse.problemType === 'arithmetic' &&
    specToUse.expressionToEvaluate &&
    isTrivialConstantOnlyExpression(specToUse.expressionToEvaluate) &&
    !specToUse.equationLhs &&
    !specToUse.derivativeCheck &&
    !specToUse.algorithmSpec
  ) {
    errors.push(
      'Numerical MCQ used a trivial constant expression instead of a verifiable formula or calculation.'
    );
    return {
      valid: false,
      errors,
      isNumerical: true,
      isCpuScheduling: false,
      verificationStatus: 'unverified',
    };
  }

  const chosenOptionText =
    optValidation.valid && correctIndex >= 0 && correctIndex < options.length
      ? options[correctIndex]
      : '';

  const { scalarExpected, displayResult, isUnitExpression, unitEvaluated } =
    resolveMathScalarGroundTruth(questionText, specToUse);
  const allowPercentScale = specToUse.problemType === 'probability' || /probability/i.test(questionText);

  const optionMatchesGroundTruth = (opt: string): boolean => {
    if (isUnitExpression && unitEvaluated) {
      try {
        const optEval = math.evaluate(normalizeMathExpression(opt));
        if (
          optEval &&
          typeof optEval === 'object' &&
          math.isUnit(optEval) &&
          math.isUnit(unitEvaluated) &&
          optEval.equalBase(unitEvaluated)
        ) {
          const unitName = optEval.formatUnits();
          if (unitName) {
            const actualInOptUnit = unitEvaluated.toNumber(unitName);
            const optVal = optEval.toNumber(unitName);
            if (Number.isFinite(actualInOptUnit) && Number.isFinite(optVal)) {
              return approxEq(optVal, actualInOptUnit);
            }
          }
        }
      } catch {
        // Fall through to scalar match
      }
    }
    return scalarExpected !== null
      ? optionMatchesNumericValue(opt, scalarExpected, allowPercentScale)
      : false;
  };

  // Coordinate Quiz-mode 2-decimal rounding and unitless-spec vs labeled-option checks cleanly
  // without weakening accuracy verification against wrong values or incompatible units.
  let specForMathVerifier: VerificationSpec = specToUse;
  let finalAnswerForMathVerifier: string | undefined = chosenOptionText;

  if (scalarExpected !== null && isUnitExpression && unitEvaluated && optValidation.valid) {
    try {
      const chosenEval = math.evaluate(normalizeMathExpression(chosenOptionText));
      if (
        chosenEval &&
        typeof chosenEval === 'object' &&
        math.isUnit(chosenEval) &&
        math.isUnit(unitEvaluated) &&
        chosenEval.equalBase(unitEvaluated)
      ) {
        const unitName = chosenEval.formatUnits();
        if (unitName) {
          const exactInOptUnit = unitEvaluated.toNumber(unitName);
          const chosenInOptUnit = chosenEval.toNumber(unitName);
          if (
            Number.isFinite(exactInOptUnit) &&
            Number.isFinite(chosenInOptUnit) &&
            approxEq(chosenInOptUnit, exactInOptUnit)
          ) {
            finalAnswerForMathVerifier = `${exactInOptUnit} ${unitName}`;
            const rawExpected = specToUse.expectedNumericOrMatrixResult?.trim();
            if (rawExpected) {
              const parsedExp = extractSingleNumeric(rawExpected);
              if (
                parsedExp !== null &&
                Math.abs(parsedExp - exactInOptUnit) <= 0.0055 &&
                Math.abs(parsedExp - Number(exactInOptUnit.toFixed(2))) <= 1e-6
              ) {
                specForMathVerifier = {
                  ...specToUse,
                  expectedNumericOrMatrixResult: String(exactInOptUnit),
                };
              }
            }
          }
        }
      }
    } catch {
      // Leave defaults for verifyMathSolution
    }
  } else if (scalarExpected !== null && !isUnitExpression && optValidation.valid) {
    const rawExpected = specToUse.expectedNumericOrMatrixResult?.trim();
    if (rawExpected) {
      const isPctExpected = /%\s*$/.test(rawExpected);
      const parsedExpected = extractSingleNumeric(rawExpected);
      if (parsedExpected !== null) {
        const scaledExpected =
          isPctExpected && allowPercentScale && scalarExpected >= 0 && scalarExpected <= 1.0001
            ? parsedExpected / 100
            : parsedExpected;
        const rounded2 = Number(scalarExpected.toFixed(2));
        const pctRounded2 = Number((scalarExpected * 100).toFixed(2));
        const matchesTwoDecRounding =
          Math.abs(scaledExpected - scalarExpected) <= 0.0055 &&
          (Math.abs(scaledExpected - rounded2) <= 1e-6 ||
            (isPctExpected && Math.abs(parsedExpected - pctRounded2) <= 1e-6));
        if (matchesTwoDecRounding) {
          specForMathVerifier = {
            ...specToUse,
            expectedNumericOrMatrixResult: String(scalarExpected),
          };
        }
      }
    }

    const chosenNum = extractSingleNumeric(chosenOptionText);
    if (chosenNum !== null) {
      const isPercentOpt = /%\s*$/.test(chosenOptionText.trim());
      const normalizedChosenNum =
        isPercentOpt && allowPercentScale && scalarExpected >= 0 && scalarExpected <= 1.0001
          ? chosenNum / 100
          : chosenNum;
      if (approxEq(normalizedChosenNum, scalarExpected)) {
        finalAnswerForMathVerifier =
          specForMathVerifier.expectedNumericOrMatrixResult?.trim() || String(scalarExpected);
      } else {
        finalAnswerForMathVerifier = String(normalizedChosenNum);
      }
    }
  }

  const mathOutcome = verifyMathSolution(
    questionText,
    specForMathVerifier,
    finalAnswerForMathVerifier
  );

  let matchingIndices: number[] | undefined;

  if (scalarExpected !== null && optValidation.valid) {
    matchingIndices = options
      .map((opt, idx) => (optionMatchesGroundTruth(opt) ? idx : -1))
      .filter((idx) => idx >= 0);

    if (matchingIndices.length === 0) {
      errors.push(
        `None of the 4 options match the independently verified answer (${displayResult ?? formatSchedulingNumber(scalarExpected)}).`
      );
    } else if (matchingIndices.length > 1) {
      errors.push(
        `Multiple options (${matchingIndices.map((i) => options[i]).join(', ')}) match the independently verified answer (${displayResult ?? formatSchedulingNumber(scalarExpected)}). Exactly one option must match.`
      );
    } else if (matchingIndices[0] !== correctIndex) {
      errors.push(
        `correctIndex=${correctIndex} ("${options[correctIndex]}") disagrees with the verified matching option at index ${matchingIndices[0]} ("${options[matchingIndices[0]]}").`
      );
    }
  } else if (
    specToUse.problemType === 'equation' &&
    specToUse.equationLhs &&
    specToUse.equationRhs &&
    optValidation.valid
  ) {
    const varName = specToUse.variableName?.trim() || 'x';
    const optionSatisfiesEquation = (opt: string): boolean => {
      const single = extractSingleNumeric(opt);
      const candidates =
        single !== null
          ? [single]
          : opt
              .replace(/^[a-zA-Z]\s*=\s*/, '')
              .split(/,|;|\band\b|\bor\b/i)
              .map((part) => extractSingleNumeric(part.replace(/^[a-zA-Z]\s*=\s*/, '')))
              .filter((v): v is number => v !== null);
      if (candidates.length === 0) return false;
      return candidates.every((num) => {
        try {
          const lhsVal = math.evaluate(normalizeMathExpression(specToUse.equationLhs!), { [varName]: num });
          const rhsVal = math.evaluate(normalizeMathExpression(specToUse.equationRhs!), { [varName]: num });
          return typeof lhsVal === 'number' && typeof rhsVal === 'number' && approxEq(lhsVal, rhsVal);
        } catch {
          return false;
        }
      });
    };

    matchingIndices = options
      .map((opt, idx) => (optionSatisfiesEquation(opt) ? idx : -1))
      .filter((idx) => idx >= 0);

    if (matchingIndices.length === 0) {
      errors.push('None of the 4 options satisfy the equation.');
    } else if (matchingIndices.length > 1) {
      errors.push(
        `Multiple options (${matchingIndices.map((i) => options[i]).join(', ')}) satisfy the equation.`
      );
    } else if (matchingIndices[0] !== correctIndex) {
      errors.push(
        `correctIndex=${correctIndex} disagrees with the unique equation root at index ${matchingIndices[0]} ("${options[matchingIndices[0]]}").`
      );
    }
  }

  if (mathOutcome.status === 'failed') {
    for (const d of mathOutcome.discrepancies) {
      if (!errors.includes(d)) errors.push(d);
    }
  } else if (mathOutcome.status === 'unverified') {
    errors.push(
      mathOutcome.details || 'Numerical MCQ could not be deterministically verified.'
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    isNumerical: true,
    isCpuScheduling: false,
    verificationStatus:
      errors.length === 0
        ? 'verified'
        : mathOutcome.status === 'unverified' && errors.length === 1
          ? 'unverified'
          : 'failed',
    computedResult: displayResult ?? mathOutcome.computedResult,
    matchingOptionIndices: matchingIndices,
  };
}

function buildCleanCpuExplanation(truth: CpuGroundTruth): string {
  const { result, algorithm, askedMetric, targetProcessId } = truth;
  const algName: Record<SchedulingAlgorithm, string> = {
    fcfs: 'FCFS',
    sjf: 'Non-Preemptive SJF',
    srtf: 'SRTF',
    priority_np: 'Non-Preemptive Priority',
    priority_p: 'Preemptive Priority',
    round_robin: 'Round Robin',
  };

  const wtDetails = result.metrics
    .map((m) => `${m.pid}=${formatSchedulingNumber(m.waitingTime)}`)
    .join(', ');
  const ctDetails = result.metrics
    .map((m) => `${m.pid}=${formatSchedulingNumber(m.completionTime)}`)
    .join(', ');
  const tatDetails = result.metrics
    .map((m) => `${m.pid}=${formatSchedulingNumber(m.turnaroundTime)}`)
    .join(', ');
  const n = result.metrics.length;
  const sumWt = result.metrics.reduce((acc, m) => acc + m.waitingTime, 0);
  const sumTat = result.metrics.reduce((acc, m) => acc + m.turnaroundTime, 0);

  if (askedMetric === 'atat') {
    return `${algName[algorithm]} execution order: ${result.executionOrder.join(' -> ')}. Completion times: ${ctDetails}. Turnaround times (TAT = CT - AT): ${tatDetails}. Therefore, Average Turnaround Time = ${formatSchedulingNumber(sumTat)} / ${n} = ${formatSchedulingNumber(result.averageTurnaroundTime)}.`;
  }
  if (askedMetric === 'order') {
    return `Under ${algName[algorithm]} scheduling (${result.tieBreakRule}), processes execute in the order ${result.executionOrder.join(' -> ')}.`;
  }
  if (askedMetric === 'ct_of_process' && targetProcessId) {
    const proc = result.metrics.find((m) => m.pid.toUpperCase() === targetProcessId.toUpperCase());
    if (proc) {
      return `${algName[algorithm]} execution order: ${result.executionOrder.join(' -> ')}. Completion time of ${proc.pid} is ${formatSchedulingNumber(proc.completionTime)}.`;
    }
  }
  if (askedMetric === 'wt_of_process' && targetProcessId) {
    const proc = result.metrics.find((m) => m.pid.toUpperCase() === targetProcessId.toUpperCase());
    if (proc) {
      return `${algName[algorithm]} execution order: ${result.executionOrder.join(' -> ')}. For ${proc.pid}, CT = ${formatSchedulingNumber(proc.completionTime)}, TAT = ${formatSchedulingNumber(proc.turnaroundTime)}, so Waiting Time = ${formatSchedulingNumber(proc.waitingTime)}.`;
    }
  }
  if (askedMetric === 'tat_of_process' && targetProcessId) {
    const proc = result.metrics.find((m) => m.pid.toUpperCase() === targetProcessId.toUpperCase());
    if (proc) {
      return `${algName[algorithm]} execution order: ${result.executionOrder.join(' -> ')}. For ${proc.pid}, CT = ${formatSchedulingNumber(proc.completionTime)}, so Turnaround Time = CT - AT = ${formatSchedulingNumber(proc.turnaroundTime)}.`;
    }
  }

  return `${algName[algorithm]} execution order: ${result.executionOrder.join(' -> ')}. Completion times: ${ctDetails}. Waiting times (WT = TAT - BT): ${wtDetails}. Therefore, Average Waiting Time = ${formatSchedulingNumber(sumWt)} / ${n} = ${formatSchedulingNumber(result.averageWaitingTime)}.`;
}

/**
 * Attempts deterministic repair of a failing numerical MCQ ONLY when an exact
 * independent deterministic computation succeeded (e.g., CPU Scheduling or mathjs).
 * Never repairs by trusting a contradictory AI explanation. Returns null if not
 * cleanly repairable or if the repaired result still fails `validateQuizQuestion`.
 */
export function repairNumericalQuizQuestion(
  candidate: QuizCandidateQuestion
): QuizCandidateQuestion | null {
  const rawOptions = Array.isArray(candidate.options)
    ? candidate.options.map((o) => String(o ?? '').trim()).slice(0, 4)
    : [];
  const intent = detectNumericalQuizIntent(
    candidate.question,
    rawOptions,
    candidate.verificationSpec,
    candidate.schedulingSpec
  );
  if (!intent.isNumerical) return null;

  let scalarExpected: number | null = null;
  let cleanExplanation: string | null = null;
  let allowPercentScale = false;
  let orderExpected: string[] | undefined;

  if (intent.isCpuScheduling) {
    const { truth } = resolveCpuGroundTruth(candidate);
    if (!truth) return null;
    if (typeof truth.scalarExpected === 'number') {
      scalarExpected = truth.scalarExpected;
      cleanExplanation = buildCleanCpuExplanation(truth);
    } else if (truth.orderExpected) {
      orderExpected = truth.orderExpected;
      cleanExplanation = buildCleanCpuExplanation(truth);
    } else {
      return null;
    }
  } else {
    const specToUse =
      candidate.verificationSpec ?? tryParseStandaloneMathFromQuestion(candidate.question);
    if (!specToUse) return null;
    if (
      specToUse.problemType === 'arithmetic' &&
      specToUse.expressionToEvaluate &&
      isTrivialConstantOnlyExpression(specToUse.expressionToEvaluate)
    ) {
      return null;
    }
    const resolved = resolveMathScalarGroundTruth(candidate.question, specToUse);
    if (resolved.scalarExpected === null) return null;
    scalarExpected = resolved.scalarExpected;
    allowPercentScale =
      specToUse.problemType === 'probability' || /probability/i.test(candidate.question);
    const exprDisplay = specToUse.expressionToEvaluate?.trim() || candidate.question;
    cleanExplanation = `Evaluating ${exprDisplay} yields ${formatSchedulingNumber(scalarExpected)}. Therefore, the correct answer is ${formatScalarForQuiz(scalarExpected, rawOptions, allowPercentScale)}.`;
  }

  const repairedOptions = [...rawOptions];
  while (repairedOptions.length < 4) {
    repairedOptions.push('');
  }

  const unitSuffix = detectDistractorUnitSuffix(repairedOptions);
  const preferredIdx =
    Number.isInteger(candidate.correctIndex) &&
    candidate.correctIndex >= 0 &&
    candidate.correctIndex < 4
      ? candidate.correctIndex
      : 0;

  let finalCorrectIdx = preferredIdx;

  if (orderExpected) {
    const targetOrderStr = orderExpected.join(' -> ');
    repairedOptions[preferredIdx] = targetOrderStr;
    finalCorrectIdx = preferredIdx;
  } else if (scalarExpected !== null) {
    const exactMatches = repairedOptions
      .map((opt, idx) =>
        opt && optionMatchesNumericValue(opt, scalarExpected!, allowPercentScale) ? idx : -1
      )
      .filter((idx) => idx >= 0);

    if (exactMatches.length === 1) {
      finalCorrectIdx = exactMatches[0];
    } else if (exactMatches.length > 1) {
      // Keep preferred matching option (or first match); replace colliding duplicates
      const keepIdx = exactMatches.includes(preferredIdx) ? preferredIdx : exactMatches[0];
      finalCorrectIdx = keepIdx;
      for (const dupIdx of exactMatches) {
        if (dupIdx !== keepIdx) {
          repairedOptions[dupIdx] = buildDistinctNumericDistractor(
            scalarExpected,
            unitSuffix,
            repairedOptions,
            allowPercentScale,
            dupIdx
          );
        }
      }
    } else {
      // No option matched: place verified answer at preferredIdx
      finalCorrectIdx = preferredIdx;
      repairedOptions[finalCorrectIdx] = formatScalarForQuiz(
        scalarExpected,
        repairedOptions,
        allowPercentScale
      );
    }

    // Also eliminate any empty or pairwise colliding distractors
    for (let i = 0; i < 4; i++) {
      if (i === finalCorrectIdx) continue;
      const opt = repairedOptions[i];
      const val = opt ? extractSingleNumeric(opt) : null;
      const isDuplicateOrEmpty =
        !opt ||
        optionMatchesNumericValue(opt, scalarExpected, allowPercentScale) ||
        repairedOptions.some((other, j) => {
          if (j >= i || !other) return false;
          if (other.trim().toLowerCase() === opt.trim().toLowerCase()) return true;
          const otherVal = extractSingleNumeric(other);
          return val !== null && otherVal !== null && approxEq(val, otherVal);
        });
      if (isDuplicateOrEmpty) {
        repairedOptions[i] = buildDistinctNumericDistractor(
          scalarExpected,
          unitSuffix,
          repairedOptions,
          allowPercentScale,
          i
        );
      }
    }
  }

  // Decide whether existing explanation is clean or needs verified replacement
  const tempCandidate: QuizCandidateQuestion = {
    ...candidate,
    options: repairedOptions,
    correctIndex: finalCorrectIdx,
  };
  const expErrors = detectExplanationContradiction({
    options: repairedOptions,
    correctIndex: finalCorrectIdx,
    explanation: candidate.explanation,
  });

  // Also replace explanation if it lacks or contradicts the repaired value
  const explanationMatchesVerified =
    expErrors.length === 0 &&
    validateQuizQuestion(tempCandidate).valid;

  const repairedCandidate: QuizCandidateQuestion = {
    ...tempCandidate,
    explanation: explanationMatchesVerified
      ? candidate.explanation.trim()
      : (cleanExplanation || candidate.explanation.trim()),
  };

  // Update verificationSpec expected value so validateQuizQuestion stays aligned
  if (repairedCandidate.verificationSpec && scalarExpected !== null) {
    const formattedVal = formatSchedulingNumber(scalarExpected, 4);
    const updatedSpec: VerificationSpec = {
      ...repairedCandidate.verificationSpec,
      expectedNumericOrMatrixResult: formattedVal,
    };
    if (updatedSpec.problemType === 'equation') {
      updatedSpec.candidateSolutions = [formattedVal];
    }
    if (updatedSpec.algorithmSpec) {
      updatedSpec.algorithmSpec = {
        ...updatedSpec.algorithmSpec,
        ...(updatedSpec.algorithmSpec.algorithmType === 'combinatorics'
          ? { claimedCount: formattedVal }
          : {}),
        ...(updatedSpec.algorithmSpec.algorithmType === 'knapsack_01'
          ? { claimedKnapsackValue: Number(formattedVal) }
          : {}),
        ...(updatedSpec.algorithmSpec.algorithmType === 'shortest_path'
          ? { claimedShortestDistance: Number(formattedVal) }
          : {}),
        ...(updatedSpec.algorithmSpec.algorithmType === 'weighted_interval_scheduling'
          ? { claimedMaxWeight: Number(formattedVal) }
          : {}),
        ...(updatedSpec.algorithmSpec.algorithmType === 'mst_prim'
          ? { claimedMstWeight: Number(formattedVal) }
          : {}),
      };
    }
    repairedCandidate.verificationSpec = updatedSpec;
  }

  const finalCheck = validateQuizQuestion(repairedCandidate);
  return finalCheck.valid ? repairedCandidate : null;
}

export function validateQuizSet(questions: QuizCandidateQuestion[]): {
  valid: boolean;
  results: QuizValidationResult[];
} {
  const results = questions.map((q) => validateQuizQuestion(q));
  return {
    valid: results.length > 0 && results.every((r) => r.valid),
    results,
  };
}
