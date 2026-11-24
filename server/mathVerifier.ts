import { all, create } from 'mathjs';

const math = create(all, {});

export type VerificationProblemType =
  | 'arithmetic'
  | 'equation'
  | 'matrix'
  | 'probability'
  | 'calculus'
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
export function normalizeMathExpression(expr: string): string {
  let out = expr
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '(($1)/($2))')
    .replace(/\\(?:times|cdot)/g, '*')
    .replace(/\\div/g, '/')
    .replace(/\\left|\\right/g, '')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/\u2212/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

  // Convert standalone mixed fractions like "1 3/8" -> "(1 + 3/8)" or "-1 3/8" -> "-(1 + 3/8)"
  out = out.replace(/(^|[+\-*/(=,\s])\s*(-?)(\d+)\s+(\d+)\s*\/\s*(\d+)(?=$|[+\-*/)=,\s])/g, (_m, prefix, sign, whole, num, den) => {
    const combined = `(${whole} + ${num}/${den})`;
    return `${prefix}${sign ? `(-${combined})` : combined}`;
  });

  return out
    // Insert * between digit and letter/open-paren (e.g., 2x -> 2*x), avoiding scientific notation like 1e-5
    .replace(/(\d)\s*([a-df-zA-DF-Z(])/g, '$1*$2')
    // Insert * between closing paren and opening paren or letter/digit: )( -> )*(, )x -> )*x
    .replace(/\)\s*([a-zA-Z0-9(])/g, ')*$1');
}

function sanitizeClaimedMathLiteral(raw: string): string {
  let cleaned = raw.trim();
  // Strip leading variable assignment or label like "x = 6", "P(A|B) = 9/19", "Result: 11/8"
  cleaned = cleaned.replace(/^[a-zA-Z][a-zA-Z0-9_()\s|,]*[:=]\s*/, '');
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

function valuesEqual(a: unknown, b: unknown, tolerance = 1e-6): boolean {
  const numA = toNumber(a);
  const numB = toNumber(b);
  if (numA !== null && numB !== null) {
    return Math.abs(numA - numB) <= tolerance * Math.max(1, Math.abs(numA), Math.abs(numB));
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

  const vars = Array.from(new Set((lhs + ' ' + rhs).match(/\b[a-zA-Z]\b/g) || [])).filter(
    (v) => v !== 'e' && v !== 'i'
  );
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
  const cleaned = finalAnswer
    .replace(/\((?:or|approx\.?|approximately|about|≈)[^)]*\)/gi, '')
    .trim();
  // Split on commas, semicolons, or " and " / " or "
  const segments = cleaned
    .split(/,|;|\band\b|\bor\b/i)
    .map((s) => sanitizeClaimedMathLiteral(s))
    .filter((s) => s.length > 0 && trySafeEvaluate(s).ok);
  return Array.from(new Set(segments));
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

  if (!spec) {
    return {
      status: 'unverified',
      details: 'No structured mathematical calculation was available for independent verification.',
      discrepancies: [],
    };
  }

  // 1. Verify intermediate calculations if provided
  if (Array.isArray(spec.intermediateChecks)) {
    for (const check of spec.intermediateChecks) {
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
  const lhs = spec.equationLhs?.trim() || rawEqCrossCheck?.lhs;
  const rhs = spec.equationRhs?.trim() || rawEqCrossCheck?.rhs;
  const variable = spec.variableName?.trim() || rawEqCrossCheck?.variable || 'x';
  const candidateSolutions =
    Array.isArray(spec.candidateSolutions) && spec.candidateSolutions.length > 0
      ? spec.candidateSolutions
      : extractCandidateSolutionsFromFinalAnswer(fallbackFinalAnswer);

  if (spec.problemType === 'equation' || (lhs && rhs && candidateSolutions.length > 0)) {
    primaryVerificationRequired = true;
    if (lhs && rhs && candidateSolutions.length > 0) {
      const checkedRoots: string[] = [];
      const numericRoots: number[] = [];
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

      if (checkedRoots.length > 0 && discrepancies.length === 0) {
        verifiedChecks.push(`Equation substitution verified: ${checkedRoots.join('; ')}`);
        computedResultStr = checkedRoots.join('; ');
        primaryVerificationSatisfied = true;
      }
    } else if (spec.problemType === 'equation') {
      return {
        status: 'unverified',
        details: 'Equation could not be reduced to a deterministic single-variable substitution check.',
        discrepancies: [],
      };
    }
  }

  // 3. Verify direct Expression / Arithmetic / Matrix / Probability calculation
  const rawArithmeticExpr = extractDirectArithmeticExpression(detectedQuestion);
  const exprToEval = spec.expressionToEvaluate?.trim() || rawArithmeticExpr || '';
  const rawClaimedResult = spec.expectedNumericOrMatrixResult?.trim() || fallbackFinalAnswer?.trim() || '';

  if (
    spec.problemType === 'arithmetic' ||
    spec.problemType === 'matrix' ||
    spec.problemType === 'probability'
  ) {
    primaryVerificationRequired = true;
  }

  if (exprToEval && rawClaimedResult) {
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
        if (!valuesEqual(actualEval.value, claimedEval.value)) {
          discrepancies.push(
            `Computed result mismatch: ${exprToEval} evaluates to ${actualFormatted}, but the solution claimed ${formatComputedValue(claimedEval.value)}.`
          );
        } else {
          if (spec.problemType === 'probability') {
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

  // 4. Verify Calculus Derivatives at multiple sample points
  if (spec.problemType === 'calculus') {
    primaryVerificationRequired = true;
  }

  if (spec.derivativeCheck?.originalExpr && spec.derivativeCheck?.claimedDerivative) {
    primaryVerificationRequired = true;
    const v = spec.derivativeCheck.variable || 'x';
    try {
      const symbolicDeriv = math.derivative(
        normalizeMathExpression(spec.derivativeCheck.originalExpr),
        v
      );
      const testPoints = [1.3, 2.7, -0.8];
      let allMatched = true;
      for (const pt of testPoints) {
        const expectedVal = symbolicDeriv.evaluate({ [v]: pt });
        const claimedEval = trySafeEvaluate(
          sanitizeClaimedMathLiteral(spec.derivativeCheck.claimedDerivative),
          { [v]: pt }
        );
        if (!claimedEval.ok || !valuesEqual(expectedVal, claimedEval.value, 1e-5)) {
          allMatched = false;
          discrepancies.push(
            `Derivative mismatch at ${v} = ${pt}: expected ${formatComputedValue(expectedVal)}, got ${claimedEval.ok ? formatComputedValue(claimedEval.value) : 'error'}.`
          );
          break;
        }
      }
      if (allMatched) {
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

  // Never allow intermediateChecks alone to claim 'verified' when a required primary check wasn't satisfied
  if (primaryVerificationRequired && !primaryVerificationSatisfied) {
    return {
      status: 'unverified',
      details:
        verifiedChecks.length > 0
          ? `Only partial intermediate steps were checked (${verifiedChecks.join(' · ')}); the final ${spec.problemType} result could not be independently verified.`
          : 'This calculation could not be independently verified by deterministic computation.',
      computedResult: computedResultStr,
      discrepancies: [],
    };
  }

  if (verifiedChecks.length > 0) {
    return {
      status: 'verified',
      details: `Independently verified using deterministic math evaluation: ${verifiedChecks.join(' · ')}`,
      computedResult: computedResultStr,
      discrepancies: [],
    };
  }

  return {
    status: 'unverified',
    details: 'This problem is conceptual or could not be independently verified by deterministic computation.',
    discrepancies: [],
  };
}
