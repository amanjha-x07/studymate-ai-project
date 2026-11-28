import { all, create } from 'mathjs';
import {
  verifyAlgorithmSolution,
  type AlgorithmVerificationSpec,
} from './algorithmVerifier.ts';
import {
  isCpuSchedulingText,
  tryParseCpuSchedulingFromText,
} from './cpuScheduler.ts';

export type { AlgorithmVerificationSpec } from './algorithmVerifier.ts';

const math = create(all, {});

export type VerificationProblemType =
  | 'arithmetic'
  | 'equation'
  | 'matrix'
  | 'probability'
  | 'calculus'
  | 'algorithm'
  | 'combinatorics'
  | 'graph'
  | 'dp'
  | 'general';

export interface IntermediateCheckSpec {
  label: string;
  expression: string;
  claimedValue: string;
}

export interface DerivativeCheckSpec {
  originalExpr: string;
  variable: string;
  claimedDerivative: string;
}

export interface VerificationSpec {
  problemType: VerificationProblemType;
  expressionToEvaluate?: string;
  expectedNumericOrMatrixResult?: string;
  equationLhs?: string;
  equationRhs?: string;
  variableName?: string;
  candidateSolutions?: string[];
  intermediateChecks?: IntermediateCheckSpec[];
  derivativeCheck?: DerivativeCheckSpec;
  algorithmSpec?: AlgorithmVerificationSpec;
}

export interface VerificationResult {
  status: 'verified' | 'unverified' | 'failed';
  details: string;
  computedResult?: string;
  discrepancies: string[];
}

/**
 * Normalizes common human/LaTeX-adjacent math notation into mathjs-compatible syntax.
 * E.g. "2x^2 - 5x + 2" -> "2*x^2 - 5*x + 2", "×" -> "*", "÷" -> "/".
 */
function isValidMathjsUnitToken(unitExpr: string): boolean {
  try {
    const evaluated = math.evaluate(`1 ${unitExpr}`);
    return math.isUnit(evaluated);
  } catch {
    return false;
  }
}

function stripSafeThousandsCommas(input: string): string {
  let out = '';
  let bracketDepth = 0;
  const parenKinds: Array<'group' | 'func'> = [];

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (ch === '[') {
      bracketDepth += 1;
      out += ch;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth > 0) bracketDepth -= 1;
      out += ch;
      continue;
    }
    if (ch === '(') {
      const prevNonSpace = out.trimEnd().slice(-1);
      const isFuncCall = /[a-zA-Z_]/.test(prevNonSpace);
      parenKinds.push(isFuncCall ? 'func' : 'group');
      out += ch;
      continue;
    }
    if (ch === ')') {
      parenKinds.pop();
      out += ch;
      continue;
    }

    const insideFuncArgs = parenKinds.includes('func');
    if (ch === ',' && bracketDepth === 0 && !insideFuncArgs) {
      const beforeMatch = out.match(/(?:^|[^\d.])(\d{1,3})$/);
      const afterSlice = input.slice(i);
      const restGroupMatch = afterSlice.match(/^(?:,\d{3})+(?=$|[^\d,])/);
      if (beforeMatch && restGroupMatch) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

export function normalizeMathExpression(expr: string): string {
  let out = stripSafeThousandsCommas(expr)
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '(($1)/($2))')
    .replace(/\\(?:times|cdot)/g, '*')
    .replace(/\\div/g, '/')
    .replace(/\\left|\\right/g, '')
    .replace(/\\pi\b|π/g, 'pi')
    .replace(/\\?log_\{?2\}?/gi, 'log2')
    .replace(/\\?log_\{?10\}?/gi, 'log10')
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, 'sqrt($1)')
    .replace(/√\s*\(/g, 'sqrt(')
    .replace(/√\s*(\d+(?:\.\d+)?|[a-zA-Z])/g, 'sqrt($1)')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/\u2212/g, '-')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/°\s*C\b/g, ' degC')
    .replace(/°\s*F\b/g, ' degF')
    .replace(/\/\s*sec(?!\s*\()\b/gi, '/s')
    .replace(/\s+/g, ' ')
    .trim();

  // Convert standalone mixed fractions like "1 3/8" -> "(1 + 3/8)" or "-1 3/8" -> "-(1 + 3/8)"
  out = out.replace(/(^|[+\-*/(=,\s])\s*(-?)(\d+)\s+(\d+)\s*\/\s*(\d+)(?=$|[+\-*/)=,\s])/g, (_m, prefix, sign, whole, num, den) => {
    const combined = `(${whole} + ${num}/${den})`;
    return `${prefix}${sign ? `(-${combined})` : combined}`;
  });

  // Preserve "<number> <unit>" grouping after "/" so denominator units stay in the denominator
  out = out.replace(
    /(\/\s*)(\d+(?:\.\d+)?)\s+([a-zA-Z]+(?:\^[+-]?\d+)?(?:\s*\/\s*[a-zA-Z]+(?:\^[+-]?\d+)?)?)(?!\s*\()/g,
    (full, slash: string, num: string, unitExpr: string) =>
      isValidMathjsUnitToken(unitExpr) ? `${slash}(${num} ${unitExpr})` : full
  );

  return out
    // Insert * between digit and letter/open-paren (e.g., 2x -> 2*x), preserving identifiers like log2/log10 and scientific notation like 1e-5
    .replace(
      /([a-zA-Z_][a-zA-Z0-9_]*)|(\d)\s*([a-df-zA-DF-Z(])/g,
      (_m, ident?: string, digit?: string, next?: string) =>
        ident ? ident : `${digit}*${next}`
    )
    // Insert * between closing paren and opening paren or letter/digit: )( -> )*(, )x -> )*x
    .replace(/\)\s*([a-zA-Z0-9(])/g, ')*$1');
}

function sanitizeClaimedMathLiteral(raw: string): string {
  let cleaned = raw.trim();
  // Strip leading variable/function assignment or label like "x = 6", "f'(x) = 2x", "dy/dx = 2x", "P(A|B) = 9/19", "Result: 11/8"
  cleaned = cleaned.replace(/^[a-zA-Z][a-zA-Z0-9_()'/\s|,]*=\s*/, '');
  cleaned = cleaned.replace(/^[a-zA-Z][a-zA-Z0-9_()\s|,]*:\s*/, '');
  // Strip trailing approximate or prose parentheticals like "11/8 (or 1 3/8)" or "9/19 (approx 0.47)"
  cleaned = cleaned.replace(/\s*\((?:or|approx\.?|approximately|about|i\.e\.|≈|~)[^)]*\)\s*$/i, '');
  cleaned = cleaned.replace(/\s*(?:≈|~=|approx\.?)\s*.*$/i, '');
  cleaned = cleaned.replace(/[?.!]+$/, '').trim();
  // Convert percentage literal like "47.5%" into "(47.5/100)"
  if (/^-?\d+(?:\.\d+)?%$/.test(cleaned)) {
    cleaned = `(${cleaned.slice(0, -1)}/100)`;
  }
  return cleaned;
}

function toNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (val && typeof val === 'object' && 'isFraction' in val) {
    return Number((val as { valueOf: () => number }).valueOf());
  }
  return null;
}

function extractMatrixArray(val: unknown): unknown[] | null {
  if (Array.isArray(val)) return val;
  if (val && typeof val === 'object' && 'toArray' in val && typeof (val as { toArray: () => unknown[] }).toArray === 'function') {
    return (val as { toArray: () => unknown[] }).toArray();
  }
  return null;
}

function toComplexParts(val: unknown): { re: number; im: number } | null {
  if (math.isComplex(val)) {
    return Number.isFinite(val.re) && Number.isFinite(val.im)
      ? { re: val.re, im: val.im }
      : null;
  }
  const num = toNumber(val);
  if (num !== null) {
    return { re: num, im: 0 };
  }
  return null;
}

function numbersEqualWithTolerance(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
}

function valuesEqual(a: unknown, b: unknown, tolerance = 1e-6): boolean {
  const numA = toNumber(a);
  const numB = toNumber(b);
  if (numA !== null && numB !== null) {
    return numbersEqualWithTolerance(numA, numB, tolerance);
  }

  if (math.isUnit(a) || math.isUnit(b)) {
    if (!math.isUnit(a) || !math.isUnit(b)) {
      return false;
    }
    if (!a.equalBase(b)) {
      return false;
    }
    try {
      const targetUnit = b.formatUnits();
      if (targetUnit) {
        const valA = a.toNumber(targetUnit);
        const valB = b.toNumber(targetUnit);
        if (Number.isFinite(valA) && Number.isFinite(valB)) {
          return numbersEqualWithTolerance(valA, valB, tolerance);
        }
      }
      const convertedA = targetUnit ? a.to(targetUnit) : a;
      return valuesEqual(convertedA.value, b.value, tolerance);
    } catch {
      return false;
    }
  }

  if (math.isComplex(a) || math.isComplex(b)) {
    const compA = toComplexParts(a);
    const compB = toComplexParts(b);
    if (!compA || !compB) {
      return false;
    }
    return (
      numbersEqualWithTolerance(compA.re, compB.re, tolerance) &&
      numbersEqualWithTolerance(compA.im, compB.im, tolerance)
    );
  }

  const arrA = extractMatrixArray(a);
  const arrB = extractMatrixArray(b);
  if (arrA && arrB) {
    if (arrA.length !== arrB.length) return false;
    return arrA.every((item, idx) => valuesEqual(item, arrB[idx], tolerance));
  }

  try {
    return Boolean(
      math.deepEqual(
        a as Parameters<typeof math.deepEqual>[0],
        b as Parameters<typeof math.deepEqual>[1]
      )
    );
  } catch {
    return false;
  }
}

function unitMatchesUnitlessNumber(
  unitVal: unknown,
  unitlessNum: number,
  rawUnitlessLiteral: string,
  displayUnitRef?: unknown
): boolean {
  if (!math.isUnit(unitVal)) return false;

  const checkInUnit = (unitRef: unknown): boolean => {
    if (!math.isUnit(unitRef) || !unitVal.equalBase(unitRef)) return false;
    const unitStr = unitRef.formatUnits();
    if (!unitStr) return false;
    try {
      const mag = unitVal.toNumber(unitStr);
      if (!Number.isFinite(mag)) return false;
      return (
        numbersEqualWithTolerance(mag, unitlessNum, 1e-6) ||
        matchesRoundedDisplayDecimal(mag, unitlessNum, rawUnitlessLiteral)
      );
    } catch {
      return false;
    }
  };

  return checkInUnit(unitVal) || (displayUnitRef ? checkInUnit(displayUnitRef) : false);
}

function matchesRoundedDisplayDecimal(
  actualVal: unknown,
  finalVal: unknown,
  rawFinalLiteral: string
): boolean {
  const trimmed = stripSafeThousandsCommas(rawFinalLiteral.trim());
  let actualNum: number | null = null;
  let claimedNum: number | null = null;
  let decimalStr: string | null = null;

  const numA = toNumber(actualVal);
  const numF = toNumber(finalVal);
  if (numA !== null && numF !== null) {
    if (!/^[+-]?\d+\.\d+$/.test(trimmed)) return false;
    actualNum = numA;
    claimedNum = numF;
    decimalStr = trimmed;
  } else if (math.isUnit(actualVal) && math.isUnit(finalVal) && actualVal.equalBase(finalVal)) {
    const unitMatch = trimmed.match(/^([+-]?\d+\.\d+)\s*(?:[a-zA-Z°].*)$/);
    if (!unitMatch) return false;
    const targetUnit = finalVal.formatUnits();
    if (!targetUnit) return false;
    try {
      actualNum = actualVal.toNumber(targetUnit);
      claimedNum = finalVal.toNumber(targetUnit);
      decimalStr = unitMatch[1];
    } catch {
      return false;
    }
  } else {
    return false;
  }

  if (
    actualNum === null ||
    claimedNum === null ||
    !Number.isFinite(actualNum) ||
    !Number.isFinite(claimedNum) ||
    actualNum === 0 ||
    !decimalStr
  ) {
    return false;
  }

  const fracPart = decimalStr.split('.')[1] ?? '';
  const decimalPlaces = fracPart.length;
  if (decimalPlaces < 2) return false;

  const sigDigits = decimalStr.replace(/^[+-]?0*\.?0*/, '').replace('.', '').length;
  if (decimalPlaces < 3 && sigDigits < 4) return false;

  if (Math.abs(actualNum - claimedNum) > 1e-3 * Math.abs(actualNum)) {
    return false;
  }

  const scale = Math.pow(10, decimalPlaces);
  const rounded = (Math.sign(actualNum) * Math.round(Math.abs(actualNum) * scale)) / scale;

  // Require the exact value to actually have non-zero remainder beyond decimalPlaces
  if (Math.abs(actualNum - rounded) <= 1e-9) {
    return false;
  }

  if (Math.abs(claimedNum - rounded) <= 1e-9) {
    return true;
  }
  const scaledFrac = Math.abs(actualNum) * scale;
  const isHalfwayTie = Math.abs((scaledFrac % 1) - 0.5) < 1e-9;
  return isHalfwayTie && Math.abs(actualNum - claimedNum) <= 0.500001 / scale;
}

function formatComputedValue(val: unknown): string {
  const arr = extractMatrixArray(val);
  if (arr) {
    return JSON.stringify(arr);
  }
  const num = toNumber(val);
  if (num !== null) {
    try {
      const frac = math.fraction(num);
      const denom = Number(frac.d);
      if (Math.abs(denom) <= 1000 && Math.abs(num - frac.valueOf()) < 1e-9 && denom !== 1) {
        const sign = Number(frac.s) < 0 ? '-' : '';
        return `${sign}${frac.n}/${frac.d} (${Number(num.toPrecision(8))})`;
      }
    } catch {
      // Fallback to decimal formatting
    }
    return String(Number(num.toPrecision(10)));
  }
  return math.format(val, { precision: 10 });
}

function trySafeEvaluate(expr: string, scope?: Record<string, unknown>): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    const normalized = normalizeMathExpression(expr);
    if (!normalized) return { ok: false, error: 'Empty expression' };
    const value = scope ? math.evaluate(normalized, scope) : math.evaluate(normalized);
    if (typeof value === 'function') {
      return { ok: false, error: 'Expression evaluated to a function rather than a value' };
    }
    return { ok: true, value };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Attempts to extract a direct "LHS = RHS" single-variable equation directly from the raw question text
 * as an independent cross-check so verification does not rely solely on the AI's restated equation.
 */
function extractEquationFromQuestionText(questionText: string): {
  lhs: string;
  rhs: string;
  variable: string;
} | null {
  const cleaned = questionText
    .replace(/^(solve|find\s+[a-z]|calculate|determine|evaluate|simplify)\s*[:\-]?\s*/i, '')
    .trim();
  if (!cleaned.includes('=')) return null;

  const parts = cleaned.split('=');
  if (parts.length !== 2) return null;

  const lhs = parts[0].trim();
  const rhs = parts[1].trim().replace(/[?.!]+$/, '').trim();

  if (!lhs || !rhs || lhs.length > 120 || rhs.length > 120) return null;
  if (/[^0-9a-zA-Z+\-*/^().\s×÷−]/.test(lhs) || /[^0-9a-zA-Z+\-*/^().\s×÷−]/.test(rhs)) {
    return null;
  }

  // Reject multi-letter prose words (allow standard math functions)
  const allowedFuncs = new Set(['sin', 'cos', 'tan', 'log', 'ln', 'sqrt', 'abs']);
  const multiLetterTokens = (lhs + ' ' + rhs).match(/[a-zA-Z]{2,}/g) || [];
  if (multiLetterTokens.some((tok) => !allowedFuncs.has(tok.toLowerCase()))) {
    return null;
  }

  const vars = Array.from(
    new Set((lhs + ' ' + rhs).match(/(?<![a-zA-Z])[a-zA-Z](?![a-zA-Z])/g) || [])
  ).filter((v) => v !== 'e' && v !== 'i');
  if (vars.length !== 1) return null;

  return { lhs, rhs, variable: vars[0] };
}

/**
 * Attempts to extract a direct arithmetic or matrix expression from a raw question string
 * (e.g., "3/4 + 5/8", "Calculate (2 + 3) * 4") so we can cross-check even without trusting the spec's restatement.
 */
function extractDirectArithmeticExpression(questionText: string): string | null {
  const cleaned = questionText
    .replace(/^(solve|calculate|compute|evaluate|simplify|find)\s*[:\-]?\s*/i, '')
    .replace(/[?.!]+$/, '')
    .trim();
  if (!cleaned || cleaned.includes('=') || cleaned.length > 150) return null;
  if (/[^0-9+\-*/^()[\],\s.×÷−]/.test(cleaned)) return null;
  if (!/[+\-*/^×÷−]/.test(cleaned)) return null;
  const evalCheck = trySafeEvaluate(cleaned);
  return evalCheck.ok ? cleaned : null;
}

function checkQuadraticCompleteness(
  lhs: string,
  rhs: string,
  variable: string,
  candidateNumbers: number[]
): string | null {
  const expr = `(${lhs}) - (${rhs})`;
  const f = (x: number): number | null => {
    const res = trySafeEvaluate(expr, { [variable]: x });
    return res.ok ? toNumber(res.value) : null;
  };

  const y0 = f(0);
  const y1 = f(1);
  const ym1 = f(-1);
  const y3 = f(3);
  if (y0 === null || y1 === null || ym1 === null || y3 === null) return null;

  const c = y0;
  const a = (y1 + ym1 - 2 * y0) / 2;
  const b = (y1 - ym1) / 2;

  // Confirm it really behaves as a quadratic polynomial at x = 3
  if (Math.abs(a) < 1e-8) return null;
  if (Math.abs(9 * a + 3 * b + c - y3) > 1e-6) return null;

  const disc = b * b - 4 * a * c;
  if (disc <= 1e-7) return null;

  const r1 = (-b + Math.sqrt(disc)) / (2 * a);
  const r2 = (-b - Math.sqrt(disc)) / (2 * a);

  const hasR1 = candidateNumbers.some((x) => Math.abs(x - r1) < 1e-5);
  const hasR2 = candidateNumbers.some((x) => Math.abs(x - r2) < 1e-5);

  if (!hasR1 || !hasR2) {
    return `Quadratic equation has two distinct real roots (${variable} = ${formatComputedValue(r1)} and ${variable} = ${formatComputedValue(r2)}), but the candidate solutions did not include both.`;
  }
  return null;
}

function extractCandidateSolutionsFromFinalAnswer(finalAnswer: string | undefined): string[] {
  if (!finalAnswer) return [];
  const cleaned = stripSafeThousandsCommas(
    finalAnswer
      .replace(/\((?:or|approx\.?|approximately|about|≈)[^)]*\)/gi, '')
      .trim()
  );
  // Split on commas, semicolons, or " and " / " or "
  const segments = cleaned
    .split(/,|;|\band\b|\bor\b/i)
    .map((s) => sanitizeClaimedMathLiteral(s))
    .filter((s) => s.length > 0 && trySafeEvaluate(s).ok);
  return Array.from(new Set(segments));
}

function isExplicitAlgorithmQuestion(questionText: string): boolean {
  return (
    isCpuSchedulingText(questionText) ||
    /\b(longest\s+common\s+subsequence|distinct\s+lcs|subset\s+sum|weighted\s+interval\s+scheduling|prim'?s\s+algorithm|minimum\s+spanning\s+tree|0\/1\s+knapsack|dijkstra'?s?\s+(?:algorithm|shortest\s+path))\b/i.test(
      questionText
    )
  );
}

function isTrivialConstantEcho(expr: string): boolean {
  const trimmed = expr.trim();
  return /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
}

export function verifyMathSolution(
  detectedQuestion: string,
  spec: VerificationSpec | undefined,
  fallbackFinalAnswer?: string
): VerificationResult {
  const discrepancies: string[] = [];
  const verifiedChecks: string[] = [];
  let computedResultStr: string | undefined;
  let primaryVerificationSatisfied = false;
  let primaryVerificationRequired = false;
  let unverifiedReasonDetail: string | undefined;

  const parsedSchedulingFallback =
    !spec?.algorithmSpec?.algorithmType && isCpuSchedulingText(detectedQuestion)
      ? tryParseCpuSchedulingFromText(detectedQuestion)
      : null;

  if (!spec && !parsedSchedulingFallback) {
    return {
      status: 'unverified',
      details: 'No structured mathematical calculation was available for independent verification.',
      discrepancies: [],
    };
  }

  // 0. Verify Algorithmic / DP / Graph / Combinatorics / CPU Scheduling problems deterministically
  const isAlgoProblemType =
    spec?.problemType === 'algorithm' ||
    spec?.problemType === 'combinatorics' ||
    spec?.problemType === 'graph' ||
    spec?.problemType === 'dp';

  if (isAlgoProblemType || parsedSchedulingFallback) {
    primaryVerificationRequired = true;
  }

  const effectiveAlgoSpec: AlgorithmVerificationSpec | undefined = spec?.algorithmSpec?.algorithmType
    ? spec.algorithmSpec
    : parsedSchedulingFallback
      ? {
          algorithmType: 'cpu_scheduling',
          schedulingAlgorithm: parsedSchedulingFallback.algorithm,
          processes: parsedSchedulingFallback.processes,
          timeQuantum: parsedSchedulingFallback.timeQuantum,
          priorityRule: parsedSchedulingFallback.priorityDirection,
          contextSwitchTime: parsedSchedulingFallback.contextSwitchTime,
        }
      : undefined;

  if (effectiveAlgoSpec?.algorithmType) {
    primaryVerificationRequired = true;
    const algoOutcome = verifyAlgorithmSolution(
      detectedQuestion,
      effectiveAlgoSpec,
      fallbackFinalAnswer
    );
    if (algoOutcome.computedResult) {
      computedResultStr = algoOutcome.computedResult;
    }
    if (algoOutcome.status === 'failed') {
      discrepancies.push(...algoOutcome.discrepancies);
    } else if (algoOutcome.status === 'verified') {
      verifiedChecks.push(algoOutcome.verifiedSummary || algoOutcome.details);
      primaryVerificationSatisfied = true;
    } else if (algoOutcome.details) {
      unverifiedReasonDetail = algoOutcome.details;
    }
  }

  const effectiveSpec: VerificationSpec = spec ?? { problemType: 'algorithm' };

  // 1. Verify intermediate calculations if provided
  if (Array.isArray(effectiveSpec.intermediateChecks)) {
    for (const check of effectiveSpec.intermediateChecks) {
      if (!check.expression || !check.claimedValue) continue;
      const evalExpr = trySafeEvaluate(check.expression);
      const evalClaim = trySafeEvaluate(sanitizeClaimedMathLiteral(check.claimedValue));
      if (evalExpr.ok && evalClaim.ok) {
        if (!valuesEqual(evalExpr.value, evalClaim.value)) {
          discrepancies.push(
            `Intermediate step "${check.label}" failed: ${check.expression} evaluates to ${formatComputedValue(evalExpr.value)}, not ${formatComputedValue(evalClaim.value)}.`
          );
        } else {
          verifiedChecks.push(`${check.label} (${check.expression} = ${formatComputedValue(evalExpr.value)})`);
        }
      }
    }
  }

  // 2. Verify Algebraic Equations via deterministic substitution
  const rawEqCrossCheck = extractEquationFromQuestionText(detectedQuestion);
  const lhs = effectiveSpec.equationLhs?.trim() || rawEqCrossCheck?.lhs;
  const rhs = effectiveSpec.equationRhs?.trim() || rawEqCrossCheck?.rhs;
  const variable = effectiveSpec.variableName?.trim() || rawEqCrossCheck?.variable || 'x';
  const candidateSolutions =
    Array.isArray(effectiveSpec.candidateSolutions) && effectiveSpec.candidateSolutions.length > 0
      ? effectiveSpec.candidateSolutions
      : extractCandidateSolutionsFromFinalAnswer(fallbackFinalAnswer);

  if (effectiveSpec.problemType === 'equation' || (lhs && rhs && candidateSolutions.length > 0)) {
    primaryVerificationRequired = true;
    if (lhs && rhs && candidateSolutions.length > 0) {
      const checkedRoots: string[] = [];
      const numericRoots: number[] = [];
      const verifiedSpecValues: unknown[] = [];
      let equationFinalAnswerUnconfirmed = false;

      for (const candidateRaw of candidateSolutions) {
        const sanitizedCandidate = sanitizeClaimedMathLiteral(candidateRaw);
        const candidateEval = trySafeEvaluate(sanitizedCandidate);
        if (!candidateEval.ok) {
          discrepancies.push(`Could not parse candidate solution "${candidateRaw}": ${candidateEval.error}`);
          continue;
        }
        const numRoot = toNumber(candidateEval.value);
        if (numRoot !== null) numericRoots.push(numRoot);

        // Test against spec equation
        const lhsEval = trySafeEvaluate(lhs, { [variable]: candidateEval.value });
        const rhsEval = trySafeEvaluate(rhs, { [variable]: candidateEval.value });
        if (!lhsEval.ok || !rhsEval.ok) {
          discrepancies.push(`Could not evaluate equation ${lhs} = ${rhs} at ${variable} = ${candidateRaw}.`);
          continue;
        }

        if (!valuesEqual(lhsEval.value, rhsEval.value)) {
          discrepancies.push(
            `Equation substitution failed at ${variable} = ${candidateRaw}: LHS (${lhs}) = ${formatComputedValue(lhsEval.value)}, whereas RHS (${rhs}) = ${formatComputedValue(rhsEval.value)}.`
          );
        } else {
          verifiedSpecValues.push(candidateEval.value);
          checkedRoots.push(
            `${variable} = ${formatComputedValue(candidateEval.value)} (${formatComputedValue(lhsEval.value)} = ${formatComputedValue(rhsEval.value)})`
          );
        }

        // Independent cross-check against raw question equation if different
        if (rawEqCrossCheck && (rawEqCrossCheck.lhs !== lhs || rawEqCrossCheck.rhs !== rhs)) {
          const rawLhs = trySafeEvaluate(rawEqCrossCheck.lhs, {
            [rawEqCrossCheck.variable]: candidateEval.value,
          });
          const rawRhs = trySafeEvaluate(rawEqCrossCheck.rhs, {
            [rawEqCrossCheck.variable]: candidateEval.value,
          });
          if (rawLhs.ok && rawRhs.ok && !valuesEqual(rawLhs.value, rawRhs.value)) {
            discrepancies.push(
              `Cross-check against original question equation (${rawEqCrossCheck.lhs} = ${rawEqCrossCheck.rhs}) failed at ${rawEqCrossCheck.variable} = ${candidateRaw}.`
            );
          }
        }
      }

      if (discrepancies.length === 0 && numericRoots.length > 0) {
        const quadErr = checkQuadraticCompleteness(lhs, rhs, variable, numericRoots);
        if (quadErr) {
          discrepancies.push(quadErr);
        }
      }

      // Cross-check displayed finalAnswer against verified candidateSolutions when spec supplied them
      const trimmedFinalAnswer = fallbackFinalAnswer?.trim() || '';
      if (
        discrepancies.length === 0 &&
        Array.isArray(effectiveSpec.candidateSolutions) &&
        effectiveSpec.candidateSolutions.length > 0 &&
        trimmedFinalAnswer
      ) {
        const finalCandidates = extractCandidateSolutionsFromFinalAnswer(trimmedFinalAnswer);
        if (finalCandidates.length === 0) {
          equationFinalAnswerUnconfirmed = true;
        } else {
          const finalValues: unknown[] = [];
          const specAllUnitless = verifiedSpecValues.every((sv) => !math.isUnit(sv));

          for (const fc of finalCandidates) {
            const fcEval = trySafeEvaluate(sanitizeClaimedMathLiteral(fc));
            if (!fcEval.ok) {
              equationFinalAnswerUnconfirmed = true;
              continue;
            }

            if (specAllUnitless && math.isUnit(fcEval.value)) {
              const lhsFinal = trySafeEvaluate(lhs, { [variable]: fcEval.value });
              const rhsFinal = trySafeEvaluate(rhs, { [variable]: fcEval.value });
              if (lhsFinal.ok && rhsFinal.ok && valuesEqual(lhsFinal.value, rhsFinal.value)) {
                finalValues.push(fcEval.value);
                continue;
              }
              if (rawEqCrossCheck !== null) {
                discrepancies.push(
                  `Displayed final answer root ${variable} = ${fc} included unexpected physical units for pure algebraic equation ${lhs} = ${rhs}.`
                );
              } else {
                equationFinalAnswerUnconfirmed = true;
                unverifiedReasonDetail =
                  `Equation calculation matched (${lhs} = ${rhs}), but physical units in the displayed final answer ("${trimmedFinalAnswer}") could not be independently verified from a unitless equation specification.`;
              }
              continue;
            }

            finalValues.push(fcEval.value);
            const lhsFinal = trySafeEvaluate(lhs, { [variable]: fcEval.value });
            const rhsFinal = trySafeEvaluate(rhs, { [variable]: fcEval.value });
            if (!lhsFinal.ok || !rhsFinal.ok || !valuesEqual(lhsFinal.value, rhsFinal.value)) {
              discrepancies.push(
                `Displayed final answer root ${variable} = ${fc} failed equation substitution for ${lhs} = ${rhs}.`
              );
            }
          }

          if (discrepancies.length === 0 && !equationFinalAnswerUnconfirmed) {
            const missingInFinal = verifiedSpecValues.some(
              (specVal) => !finalValues.some((fv) => valuesEqual(specVal, fv))
            );
            const extraInFinal = finalValues.some(
              (fv) => !verifiedSpecValues.some((specVal) => valuesEqual(specVal, fv))
            );
            if (missingInFinal || extraInFinal) {
              discrepancies.push(
                `Displayed final answer ("${trimmedFinalAnswer}") does not match the verified solution set.`
              );
            }
          }
        }
      }

      if (checkedRoots.length > 0 && discrepancies.length === 0 && !equationFinalAnswerUnconfirmed) {
        verifiedChecks.push(`Equation substitution verified: ${checkedRoots.join('; ')}`);
        computedResultStr = checkedRoots.join('; ');
        primaryVerificationSatisfied = true;
      }
    } else if (effectiveSpec.problemType === 'equation') {
      return {
        status: 'unverified',
        details: 'Equation could not be reduced to a deterministic single-variable substitution check.',
        discrepancies: [],
      };
    }
  }

  // 3. Verify direct Expression / Arithmetic / Matrix / Probability calculation
  const rawArithmeticExpr = extractDirectArithmeticExpression(detectedQuestion);
  const exprToEval = effectiveSpec.expressionToEvaluate?.trim() || rawArithmeticExpr || '';
  const rawClaimedResult =
    effectiveSpec.expectedNumericOrMatrixResult?.trim() || fallbackFinalAnswer?.trim() || '';

  if (
    effectiveSpec.problemType === 'arithmetic' ||
    effectiveSpec.problemType === 'matrix' ||
    effectiveSpec.problemType === 'probability'
  ) {
    primaryVerificationRequired = true;
  }

  const skipTrivialAlgoEcho =
    !effectiveAlgoSpec?.algorithmType &&
    (isAlgoProblemType || isExplicitAlgorithmQuestion(detectedQuestion)) &&
    Boolean(exprToEval) &&
    isTrivialConstantEcho(exprToEval);

  if (skipTrivialAlgoEcho) {
    primaryVerificationRequired = true;
    unverifiedReasonDetail =
      unverifiedReasonDetail ||
      'This algorithmic or combinatorial problem did not include structured algorithmSpec parameters for independent verification.';
  }

  if (exprToEval && rawClaimedResult && !skipTrivialAlgoEcho) {
    const actualEval = trySafeEvaluate(exprToEval);
    const claimedEval = trySafeEvaluate(sanitizeClaimedMathLiteral(rawClaimedResult));

    if (actualEval.ok) {
      const actualFormatted = formatComputedValue(actualEval.value);
      computedResultStr = actualFormatted;

      // Cross-check against raw direct arithmetic expression if the question itself is a pure expression
      if (rawArithmeticExpr && rawArithmeticExpr !== exprToEval) {
        const rawEval = trySafeEvaluate(rawArithmeticExpr);
        if (rawEval.ok && !valuesEqual(rawEval.value, actualEval.value)) {
          discrepancies.push(
            `Expression cross-check mismatch: original question expression (${rawArithmeticExpr}) evaluates to ${formatComputedValue(rawEval.value)}, whereas solution used ${exprToEval} = ${actualFormatted}.`
          );
        }
      }

      if (claimedEval.ok) {
        const trimmedExpected = effectiveSpec.expectedNumericOrMatrixResult?.trim() || '';
        const sanitizedExpected = trimmedExpected ? sanitizeClaimedMathLiteral(trimmedExpected) : '';
        const trimmedFinal = fallbackFinalAnswer?.trim() || '';
        const sanitizedFinal = trimmedFinal ? sanitizeClaimedMathLiteral(trimmedFinal) : '';
        const claimedNum = toNumber(claimedEval.value);

        if (
          math.isUnit(actualEval.value) &&
          trimmedExpected &&
          claimedNum !== null
        ) {
          if (!trimmedFinal) {
            discrepancies.push(
              `Computed result mismatch: ${exprToEval} evaluates to ${actualFormatted}, but the solution claimed ${formatComputedValue(claimedEval.value)}.`
            );
          } else {
            const finalEval = trySafeEvaluate(sanitizedFinal);
            if (!finalEval.ok) {
              primaryVerificationRequired = true;
              if (
                !unitMatchesUnitlessNumber(
                  actualEval.value,
                  claimedNum,
                  sanitizedExpected
                )
              ) {
                discrepancies.push(
                  `Computed result mismatch: ${exprToEval} evaluates to ${actualFormatted}, but the solution claimed ${formatComputedValue(claimedEval.value)}.`
                );
              } else {
                unverifiedReasonDetail =
                  `Computed value matched (${exprToEval} = ${actualFormatted}), but displayed final answer ("${trimmedFinal}") could not be parsed for unit verification.`;
              }
            } else if (!math.isUnit(finalEval.value)) {
              discrepancies.push(
                `Displayed final answer mismatch: ${exprToEval} evaluates to ${actualFormatted}, whereas finalAnswer stated unitless value ${formatComputedValue(finalEval.value)}.`
              );
            } else {
              const finalMatchesActual =
                valuesEqual(actualEval.value, finalEval.value) ||
                matchesRoundedDisplayDecimal(actualEval.value, finalEval.value, sanitizedFinal);
              if (!finalMatchesActual) {
                discrepancies.push(
                  `Displayed final answer mismatch: ${exprToEval} evaluates to ${actualFormatted}, whereas finalAnswer stated ${formatComputedValue(finalEval.value)}.`
                );
              } else if (
                !unitMatchesUnitlessNumber(
                  actualEval.value,
                  claimedNum,
                  sanitizedExpected,
                  finalEval.value
                )
              ) {
                discrepancies.push(
                  `Computed result mismatch: ${exprToEval} evaluates to ${actualFormatted}, but the solution claimed ${formatComputedValue(claimedEval.value)}.`
                );
              } else {
                verifiedChecks.push(`Deterministic evaluation verified: ${exprToEval} = ${actualFormatted}`);
                primaryVerificationSatisfied = true;
              }
            }
          }
        } else if (!valuesEqual(actualEval.value, claimedEval.value)) {
          discrepancies.push(
            `Computed result mismatch: ${exprToEval} evaluates to ${actualFormatted}, but the solution claimed ${formatComputedValue(claimedEval.value)}.`
          );
        } else {
          let finalAnswerConfirmed = true;
          if (trimmedExpected && trimmedFinal) {
            const finalEval = trySafeEvaluate(sanitizedFinal);
            if (!finalEval.ok) {
              finalAnswerConfirmed = false;
              primaryVerificationRequired = true;
            } else if (!math.isUnit(actualEval.value) && math.isUnit(finalEval.value)) {
              finalAnswerConfirmed = false;
              primaryVerificationRequired = true;
              if (rawArithmeticExpr !== null) {
                discrepancies.push(
                  `Displayed final answer mismatch: pure numeric expression ${exprToEval} evaluates to ${actualFormatted}, whereas finalAnswer included unexpected unit ${formatComputedValue(finalEval.value)}.`
                );
              } else {
                unverifiedReasonDetail =
                  `Numeric calculation matched (${exprToEval} = ${actualFormatted}), but physical units in the displayed final answer (${formatComputedValue(finalEval.value)}) could not be independently verified from a unitless specification.`;
              }
            } else if (
              !valuesEqual(actualEval.value, finalEval.value) &&
              !matchesRoundedDisplayDecimal(actualEval.value, finalEval.value, sanitizedFinal)
            ) {
              finalAnswerConfirmed = false;
              discrepancies.push(
                `Displayed final answer mismatch: ${exprToEval} evaluates to ${actualFormatted}, whereas finalAnswer stated ${formatComputedValue(finalEval.value)}.`
              );
            }
          }

          if (finalAnswerConfirmed) {
            if (effectiveSpec.problemType === 'probability') {
              const probNum = toNumber(actualEval.value);
              if (probNum !== null && (probNum < -1e-9 || probNum > 1 + 1e-9)) {
                discrepancies.push(
                  `Invalid probability value ${probNum}: probabilities must lie between 0 and 1.`
                );
              } else {
                verifiedChecks.push(`Probability range [0, 1] and expression verified: ${exprToEval} = ${actualFormatted}`);
                primaryVerificationSatisfied = true;
              }
            } else {
              verifiedChecks.push(`Deterministic evaluation verified: ${exprToEval} = ${actualFormatted}`);
              primaryVerificationSatisfied = true;
            }
          }
        }
      }
    }
  }

  // 4. Verify Calculus Derivatives at multiple sample points
  if (effectiveSpec.problemType === 'calculus') {
    primaryVerificationRequired = true;
  }

  if (effectiveSpec.derivativeCheck?.originalExpr && effectiveSpec.derivativeCheck?.claimedDerivative) {
    primaryVerificationRequired = true;
    const v = effectiveSpec.derivativeCheck.variable || 'x';
    try {
      const symbolicDeriv = math.derivative(
        normalizeMathExpression(effectiveSpec.derivativeCheck.originalExpr),
        v
      );
      const testPoints = [1.3, 2.7, -0.8];
      let allMatched = true;
      let finalAnswerDerivativeConfirmed = true;
      const trimmedFinal = fallbackFinalAnswer?.trim() || '';
      const sanitizedFinalDeriv = trimmedFinal ? sanitizeClaimedMathLiteral(trimmedFinal) : '';

      for (const pt of testPoints) {
        const expectedVal = symbolicDeriv.evaluate({ [v]: pt });
        const claimedEval = trySafeEvaluate(
          sanitizeClaimedMathLiteral(effectiveSpec.derivativeCheck.claimedDerivative),
          { [v]: pt }
        );
        if (!claimedEval.ok || !valuesEqual(expectedVal, claimedEval.value, 1e-5)) {
          allMatched = false;
          discrepancies.push(
            `Derivative mismatch at ${v} = ${pt}: expected ${formatComputedValue(expectedVal)}, got ${claimedEval.ok ? formatComputedValue(claimedEval.value) : 'error'}.`
          );
          break;
        }

        if (sanitizedFinalDeriv) {
          const finalDerivEval = trySafeEvaluate(sanitizedFinalDeriv, { [v]: pt });
          if (!finalDerivEval.ok) {
            finalAnswerDerivativeConfirmed = false;
          } else if (!valuesEqual(expectedVal, finalDerivEval.value, 1e-5)) {
            allMatched = false;
            finalAnswerDerivativeConfirmed = false;
            discrepancies.push(
              `Displayed final answer derivative mismatch at ${v} = ${pt}: expected ${formatComputedValue(expectedVal)}, got ${formatComputedValue(finalDerivEval.value)}.`
            );
            break;
          }
        }
      }
      if (allMatched && finalAnswerDerivativeConfirmed) {
        computedResultStr = symbolicDeriv.toString();
        verifiedChecks.push(`Symbolic derivative verified at test points (${v} = 1.3, 2.7, -0.8): ${computedResultStr}`);
        primaryVerificationSatisfied = true;
      }
    } catch {
      // Non-differentiable or unsupported syntax — fall through honestly
    }
  }

  if (discrepancies.length > 0) {
    return {
      status: 'failed',
      details: discrepancies.join(' '),
      computedResult: computedResultStr,
      discrepancies,
    };
  }

  // Never display Verified unless an independent primary verification actually succeeded
  if (!primaryVerificationSatisfied) {
    return {
      status: 'unverified',
      details:
        unverifiedReasonDetail ||
        (verifiedChecks.length > 0
          ? `Only partial intermediate checks succeeded (${verifiedChecks.join(' · ')}); the complete solution could not be independently verified.`
          : primaryVerificationRequired
            ? 'This calculation or algorithmic solution could not be independently verified by deterministic computation.'
            : 'This problem is conceptual or could not be independently verified by deterministic computation.'),
      computedResult: computedResultStr,
      discrepancies: [],
    };
  }

  return {
    status: 'verified',
    details: `Independently verified using deterministic computation: ${verifiedChecks.join(' · ')}`,
    computedResult: computedResultStr,
    discrepancies: [],
  };
}
