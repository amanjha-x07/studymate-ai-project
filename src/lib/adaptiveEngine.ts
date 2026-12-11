import type {
  ConceptInfo,
  ConceptPerformance,
  DifficultyLabel,
  DifficultyLevel,
} from '../types/study';

export const DIFFICULTY_META: Record<
  DifficultyLevel,
  {
    level: DifficultyLevel;
    label: DifficultyLabel;
    shortDescription: string;
    badgeClass: string;
    barClass: string;
  }
> = {
  1: {
    level: 1,
    label: 'Foundational',
    shortDescription: 'Core definitions & direct single-step questions',
    badgeClass: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    barClass: 'bg-emerald-500',
  },
  2: {
    level: 2,
    label: 'Intermediate',
    shortDescription: 'Standard application & multi-step reasoning',
    badgeClass: 'text-blue-700 bg-blue-50 border-blue-200',
    barClass: 'bg-blue-600',
  },
  3: {
    level: 3,
    label: 'Challenging',
    shortDescription: 'Complex scenarios, edge cases & deeper analysis',
    badgeClass: 'text-violet-700 bg-violet-50 border-violet-200',
    barClass: 'bg-violet-600',
  },
  4: {
    level: 4,
    label: 'Mastery',
    shortDescription: 'Exam-level synthesis & tricky variations',
    badgeClass: 'text-amber-800 bg-amber-50 border-amber-200',
    barClass: 'bg-amber-600',
  },
};

export function clampDifficultyLevel(raw: number): DifficultyLevel {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 1) return 1;
  const rounded = Math.round(num);
  if (rounded <= 1) return 1;
  if (rounded === 2) return 2;
  if (rounded === 3) return 3;
  return 4;
}

export function getDifficultyLabel(level: DifficultyLevel | number): DifficultyLabel {
  return DIFFICULTY_META[clampDifficultyLevel(level)].label;
}

function stableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Produces a deterministic Firestore-safe ID matching `^[a-zA-Z0-9_-]+$` (1..128 chars)
 * for any language or script.
 */
export function makeConceptKey(subjectTopic: string, conceptName: string): string {
  const normTopic = subjectTopic.trim().toLowerCase();
  const normConcept = conceptName.trim().toLowerCase();
  const slugify = (s: string) =>
    s
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36);

  const topicSlug = slugify(normTopic) || 'topic';
  const conceptSlug = slugify(normConcept) || 'concept';
  const hash = stableHash(`${normTopic}::${normConcept}`);
  return `cm_${topicSlug}_${conceptSlug}_${hash}`.slice(0, 120);
}

export function createInitialConceptPerformance(
  subjectTopic: string,
  conceptName: string,
  initialDifficulty: DifficultyLevel = 2
): ConceptPerformance {
  return {
    conceptKey: makeConceptKey(subjectTopic, conceptName),
    conceptName: conceptName.trim().slice(0, 120),
    subjectTopic: subjectTopic.trim().slice(0, 160),
    masteryScore: 50,
    difficultyLevel: initialDifficulty,
    attempts: 0,
    correctCount: 0,
    streak: 0,
    recentOutcomes: [],
    lastAdjustment: 'steady',
    lastAdjustmentReason: 'Starting at Intermediate baseline.',
    updatedAtMs: Date.now(),
  };
}

export interface AdaptiveAdjustmentResult {
  updated: ConceptPerformance;
  deltaScore: number;
  previousDifficulty: DifficultyLevel;
  newDifficulty: DifficultyLevel;
  adjustment: 'up' | 'down' | 'steady';
  reason: string;
}

const GAIN_BY_DIFFICULTY: Record<DifficultyLevel, number> = {
  1: 12,
  2: 15,
  3: 18,
  4: 20,
};

const PENALTY_BY_DIFFICULTY: Record<DifficultyLevel, number> = {
  1: 14,
  2: 16,
  3: 14,
  4: 12,
};

/**
 * Deterministically updates concept mastery and automatically adjusts difficulty level
 * based on correctness, current difficulty tier, and streak.
 */
export function applyAnswerOutcome(params: {
  existing?: ConceptPerformance;
  subjectTopic: string;
  conceptName: string;
  questionDifficulty: DifficultyLevel;
  isCorrect: boolean;
}): AdaptiveAdjustmentResult {
  const base =
    params.existing ??
    createInitialConceptPerformance(
      params.subjectTopic,
      params.conceptName,
      params.questionDifficulty
    );

  const prevDifficulty = clampDifficultyLevel(params.questionDifficulty);
  const nextAttempts = Math.min(10000, base.attempts + 1);
  const nextCorrectCount = Math.min(nextAttempts, base.correctCount + (params.isCorrect ? 1 : 0));
  const nextOutcomes = [...base.recentOutcomes, params.isCorrect].slice(-10);

  let nextMastery = base.masteryScore;
  let nextStreak = base.streak;
  let nextDifficulty: DifficultyLevel = prevDifficulty;
  let adjustment: 'up' | 'down' | 'steady' = 'steady';
  let reason = '';

  if (params.isCorrect) {
    nextStreak = Math.min(1000, base.streak + 1);
    const streakBonus = nextStreak >= 2 ? 4 : 0;
    const rawGain = GAIN_BY_DIFFICULTY[prevDifficulty] + streakBonus;
    nextMastery = Math.min(100, base.masteryScore + rawGain);

    const shouldStepUp =
      prevDifficulty < 4 &&
      (nextStreak >= 2 ||
        (prevDifficulty === 1 && nextMastery >= 60) ||
        (prevDifficulty === 2 && nextMastery >= 74) ||
        (prevDifficulty === 3 && nextMastery >= 82));

    if (shouldStepUp) {
      nextDifficulty = clampDifficultyLevel(prevDifficulty + 1);
      adjustment = 'up';
      reason = `Strong accuracy on ${base.conceptName} — stepped up from ${getDifficultyLabel(prevDifficulty)} to ${getDifficultyLabel(nextDifficulty)}.`;
    } else if (prevDifficulty === 4) {
      adjustment = 'steady';
      reason = `Answered at Mastery level on ${base.conceptName} — maintaining peak challenge.`;
    } else {
      adjustment = 'steady';
      reason = `Correct on ${base.conceptName} (${nextStreak} in a row) — one more to unlock ${getDifficultyLabel(clampDifficultyLevel(prevDifficulty + 1))}.`;
    }
  } else {
    nextStreak = 0;
    const penalty = PENALTY_BY_DIFFICULTY[prevDifficulty];
    nextMastery = Math.max(5, base.masteryScore - penalty);

    if (prevDifficulty > 1) {
      nextDifficulty = clampDifficultyLevel(prevDifficulty - 1);
      adjustment = 'down';
      reason = `Missed ${getDifficultyLabel(prevDifficulty)} question on ${base.conceptName} — stepped down to ${getDifficultyLabel(nextDifficulty)} to rebuild confidence.`;
    } else {
      nextDifficulty = 1;
      adjustment = 'steady';
      reason = `Reinforcing ${base.conceptName} at Foundational level with simpler core steps.`;
    }
  }

  const deltaScore = nextMastery - base.masteryScore;

  const updated: ConceptPerformance = {
    conceptKey: base.conceptKey,
    conceptName: params.conceptName.trim().slice(0, 120),
    subjectTopic: params.subjectTopic.trim().slice(0, 160),
    masteryScore: Math.round(nextMastery),
    difficultyLevel: nextDifficulty,
    attempts: nextAttempts,
    correctCount: nextCorrectCount,
    streak: nextStreak,
    recentOutcomes: nextOutcomes,
    lastAdjustment: adjustment,
    lastAdjustmentReason: reason.slice(0, 240),
    updatedAtMs: Date.now(),
  };

  return {
    updated,
    deltaScore,
    previousDifficulty: prevDifficulty,
    newDifficulty: nextDifficulty,
    adjustment,
    reason,
  };
}

export const CPU_SCHEDULING_CONCEPTS: readonly ConceptInfo[] = [
  {
    name: 'FCFS',
    description: 'First-Come, First-Served queue order, completion times, and convoy effect',
  },
  {
    name: 'SJF',
    description: 'Non-preemptive Shortest Job First burst selection and waiting time calculation',
  },
  {
    name: 'SRTF',
    description: 'Preemptive Shortest Remaining Time First scheduling and remaining-time comparisons',
  },
  {
    name: 'Preemptive Priority',
    description: 'Preemptive priority preemption rules, tie-breaking, and waiting times',
  },
  {
    name: 'Non-Preemptive Priority',
    description: 'Non-preemptive priority execution order, CT, TAT, and waiting times',
  },
  {
    name: 'Round Robin',
    description: 'Time quantum slices, ready queue rotation, and remaining burst times',
  },
  {
    name: 'Waiting Time and Turnaround Time',
    description: 'Exact CT, TAT = CT - AT, WT = TAT - BT, and response time calculations',
  },
  {
    name: 'Gantt Chart Construction',
    description: 'Timeline segmentation, idle intervals, and execution sequence tracing',
  },
  {
    name: 'Arrival Time and Burst Time',
    description: 'Handling staggered arrivals, simultaneous arrivals, and CPU idle gaps',
  },
  {
    name: 'Context Switching',
    description: 'Dispatcher overhead, PCB save/restore, and context-switch counting',
  },
  {
    name: 'Starvation and Aging',
    description: 'Indefinite blocking in SJF/Priority and aging countermeasures',
  },
  {
    name: 'GATE-Level Mixed Numericals',
    description: 'Exam-grade multi-process scheduling numericals with ties and edge cases',
  },
] as const;

export function isCpuSchedulingTopic(subjectTopic: string): boolean {
  return /\b(cpu\s*schedul(?:ing|er|e)?|process\s*schedul(?:ing|er|e)?|scheduling\s*algorithms?|\bfcfs\b|\bsjf\b|\bsrtf\b|round\s*robin|priority\s*schedul(?:ing)?)\b/i.test(
    subjectTopic.trim()
  );
}

export function getCanonicalConceptsForTopic(subjectTopic: string): ConceptInfo[] {
  if (isCpuSchedulingTopic(subjectTopic)) {
    return CPU_SCHEDULING_CONCEPTS.map((c) => ({ ...c }));
  }
  return [];
}

export interface NextTargetDecision {
  conceptName: string;
  difficultyLevel: DifficultyLevel;
  selectionReason: string;
  reinforceDifferentAngle?: boolean;
}

/**
 * Selects the best next concept and difficulty tier across all concepts for the topic.
 */
export function selectNextConceptTarget(params: {
  subjectTopic: string;
  availableConcepts: ConceptInfo[];
  masteryRecords: ConceptPerformance[];
  lastConceptName?: string;
  lastWasIncorrect?: boolean;
  consecutiveSameConcept?: number;
  pinnedConceptName?: string;
  sessionTestedConcepts?: string[];
  sessionStreak?: number;
}): NextTargetDecision {
  const {
    subjectTopic,
    availableConcepts,
    masteryRecords,
    lastConceptName,
    lastWasIncorrect,
    consecutiveSameConcept = 0,
    pinnedConceptName,
    sessionTestedConcepts = [],
    sessionStreak = 0,
  } = params;

  const findRecord = (name: string): ConceptPerformance | undefined => {
    const key = makeConceptKey(subjectTopic, name);
    return (
      masteryRecords.find((r) => r.conceptKey === key) ||
      masteryRecords.find(
        (r) =>
          r.subjectTopic.toLowerCase() === subjectTopic.trim().toLowerCase() &&
          r.conceptName.toLowerCase() === name.trim().toLowerCase()
      )
    );
  };

  // 1. User manually focused on a specific concept
  if (pinnedConceptName) {
    const rec = findRecord(pinnedConceptName);
    const diff = rec ? rec.difficultyLevel : 2;
    return {
      conceptName: pinnedConceptName,
      difficultyLevel: diff,
      selectionReason: `Focused practice on ${pinnedConceptName} at ${getDifficultyLabel(diff)} level.`,
      reinforceDifferentAngle: Boolean(lastWasIncorrect && lastConceptName?.toLowerCase() === pinnedConceptName.toLowerCase()),
    };
  }

  // 2. Immediate recovery / repeated-mistake reinforcement with a DIFFERENT question
  if (lastWasIncorrect && lastConceptName && consecutiveSameConcept < 3) {
    const rec = findRecord(lastConceptName);
    const diff = rec ? rec.difficultyLevel : 1;
    const repeatedMiss = consecutiveSameConcept >= 2;
    return {
      conceptName: lastConceptName,
      difficultyLevel: diff,
      selectionReason: repeatedMiss
        ? `Repeated mistake on ${lastConceptName} — switching to a different ${getDifficultyLabel(diff)} angle to reinforce the concept.`
        : `Immediate reinforcement on ${lastConceptName} at ${getDifficultyLabel(diff)} level.`,
      reinforceDifferentAngle: true,
    };
  }

  // Build candidate pool from canonical topic concepts (if any) + discovered concepts + tracked records
  const candidateNames = new Map<string, string>();
  for (const c of getCanonicalConceptsForTopic(subjectTopic)) {
    candidateNames.set(c.name.trim().toLowerCase(), c.name.trim());
  }
  for (const c of availableConcepts) {
    if (c.name.trim()) {
      candidateNames.set(c.name.trim().toLowerCase(), c.name.trim());
    }
  }
  for (const r of masteryRecords) {
    if (
      r.subjectTopic.trim().toLowerCase() === subjectTopic.trim().toLowerCase() &&
      r.conceptName.trim()
    ) {
      candidateNames.set(r.conceptName.trim().toLowerCase(), r.conceptName.trim());
    }
  }

  const candidates = Array.from(candidateNames.values());
  if (candidates.length === 0) {
    return {
      conceptName: subjectTopic,
      difficultyLevel: sessionStreak >= 3 ? 4 : sessionStreak >= 2 ? 3 : 2,
      selectionReason: 'Assessing baseline mastery.',
    };
  }

  const testedInSessionSet = new Set(sessionTestedConcepts.map((c) => c.trim().toLowerCase()));

  const scored = candidates.map((name) => {
    const rec = findRecord(name);
    const normName = name.toLowerCase();
    return {
      name,
      attempts: rec?.attempts ?? 0,
      mastery: rec?.masteryScore ?? 50,
      difficulty: (rec?.difficultyLevel ?? 2) as DifficultyLevel,
      updatedAtMs: rec?.updatedAtMs ?? 0,
      isLast: lastConceptName ? normName === lastConceptName.toLowerCase() : false,
      testedInSession: testedInSessionSet.has(normName),
    };
  });

  // 3. Consistent strong streak (>= 3): introduce GATE-Level / Mastery application question
  if (sessionStreak >= 3) {
    const gateCandidate = scored.find(
      (c) => /gate|mixed\s+numerical|synthesis/i.test(c.name) && !c.isLast
    );
    if (gateCandidate) {
      const targetDiff: DifficultyLevel = gateCandidate.difficulty >= 3 ? 4 : 3;
      return {
        conceptName: gateCandidate.name,
        difficultyLevel: targetDiff,
        selectionReason: `Strong ${sessionStreak}-question streak — advancing to ${getDifficultyLabel(targetDiff)} GATE-level application on "${gateCandidate.name}".`,
      };
    }
  }

  // 4. Prioritize concepts that have not yet been tested at all (or not yet tested this session)
  const neverTested = scored.filter((c) => c.attempts === 0 && !c.testedInSession && !c.isLast);
  if (neverTested.length > 0) {
    const pick = neverTested[0];
    const diff: DifficultyLevel =
      sessionStreak >= 4 ? 4 : sessionStreak >= 2 && pick.difficulty < 3 ? 3 : pick.difficulty;
    return {
      conceptName: pick.name,
      difficultyLevel: diff,
      selectionReason: `Expanding topic coverage to untested concept "${pick.name}" (${getDifficultyLabel(diff)} level).`,
    };
  }

  const notTestedThisSession = scored.filter((c) => !c.testedInSession && !c.isLast);
  if (notTestedThisSession.length > 0) {
    notTestedThisSession.sort((a, b) => a.mastery - b.mastery || a.attempts - b.attempts);
    const pick = notTestedThisSession[0];
    const diff: DifficultyLevel =
      sessionStreak >= 3 && pick.difficulty < 4
        ? clampDifficultyLevel(pick.difficulty + 1)
        : pick.difficulty;
    return {
      conceptName: pick.name,
      difficultyLevel: diff,
      selectionReason: `Balancing session coverage on "${pick.name}" (${pick.mastery}% mastery).`,
    };
  }

  // 5. Target weak concepts (< 65% mastery) other than the one just asked
  const weakOthers = scored
    .filter((c) => c.attempts > 0 && c.mastery < 65 && (!c.isLast || candidates.length === 1))
    .sort((a, b) => a.mastery - b.mastery || a.updatedAtMs - b.updatedAtMs);

  if (weakOthers.length > 0) {
    const pick = weakOthers[0];
    return {
      conceptName: pick.name,
      difficultyLevel: pick.difficulty,
      selectionReason: `Targeting weaker concept "${pick.name}" (${pick.mastery}% mastery).`,
    };
  }

  // 6. Lowest-mastery / stalest concept (avoid immediate repeat when alternatives exist)
  const pool = candidates.length > 1 ? scored.filter((c) => !c.isLast) : scored;
  pool.sort((a, b) => a.mastery - b.mastery || a.updatedAtMs - b.updatedAtMs);
  const pick = pool[0];
  const escalatedDiff: DifficultyLevel =
    sessionStreak >= 3 && pick.difficulty < 4
      ? clampDifficultyLevel(pick.difficulty + 1)
      : pick.difficulty;

  return {
    conceptName: pick.name,
    difficultyLevel: escalatedDiff,
    selectionReason: `Advancing "${pick.name}" at ${getDifficultyLabel(escalatedDiff)} level.`,
  };
}

export const GUEST_MASTERY_STORAGE_KEY = 'studymate_guest_concept_mastery_v1';

export function loadGuestConceptMastery(): ConceptPerformance[] {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return [];
    const raw = window.sessionStorage.getItem(GUEST_MASTERY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const sanitized: ConceptPerformance[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<ConceptPerformance>;
      const conceptKey = typeof rec.conceptKey === 'string' ? rec.conceptKey.trim() : '';
      const conceptName = typeof rec.conceptName === 'string' ? rec.conceptName.trim() : '';
      const subjectTopic = typeof rec.subjectTopic === 'string' ? rec.subjectTopic.trim() : '';
      if (!conceptKey || !conceptName || !subjectTopic) continue;

      const masteryScore =
        typeof rec.masteryScore === 'number' && Number.isFinite(rec.masteryScore)
          ? Math.max(0, Math.min(100, Math.round(rec.masteryScore)))
          : 50;
      const attempts =
        typeof rec.attempts === 'number' && Number.isFinite(rec.attempts) && rec.attempts >= 0
          ? Math.floor(rec.attempts)
          : 0;
      const rawCorrect =
        typeof rec.correctCount === 'number' &&
        Number.isFinite(rec.correctCount) &&
        rec.correctCount >= 0
          ? Math.floor(rec.correctCount)
          : 0;
      const correctCount = Math.min(attempts, rawCorrect);
      const streak =
        typeof rec.streak === 'number' && Number.isFinite(rec.streak) && rec.streak >= 0
          ? Math.floor(rec.streak)
          : 0;
      const recentOutcomes = Array.isArray(rec.recentOutcomes)
        ? rec.recentOutcomes.filter((x): x is boolean => typeof x === 'boolean').slice(-10)
        : [];
      const lastAdjustment =
        rec.lastAdjustment === 'up' || rec.lastAdjustment === 'down' || rec.lastAdjustment === 'steady'
          ? rec.lastAdjustment
          : 'steady';
      const updatedAtMs =
        typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs)
          ? rec.updatedAtMs
          : Date.now();

      sanitized.push({
        conceptKey,
        conceptName,
        subjectTopic,
        masteryScore,
        difficultyLevel: clampDifficultyLevel(Number(rec.difficultyLevel ?? 2)),
        attempts,
        correctCount,
        streak,
        recentOutcomes,
        lastAdjustment,
        lastAdjustmentReason:
          typeof rec.lastAdjustmentReason === 'string' ? rec.lastAdjustmentReason : '',
        updatedAtMs,
      });
    }
    return sanitized;
  } catch {
    return [];
  }
}

export function saveGuestConceptMastery(records: ConceptPerformance[]): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (records.length === 0) {
      window.sessionStorage.removeItem(GUEST_MASTERY_STORAGE_KEY);
      return;
    }
    window.sessionStorage.setItem(GUEST_MASTERY_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

export function clearGuestConceptMastery(): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.removeItem(GUEST_MASTERY_STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export interface TopicMasterySummary {
  topicKey: string;
  topicName: string;
  masteryScore: number;
  conceptCount: number;
  attempts: number;
  correctCount: number;
  averageDifficulty: DifficultyLevel;
  updatedAtMs: number;
}

export function aggregateTopicMastery(
  records: ConceptPerformance[],
  currentTopic?: string
): TopicMasterySummary[] {
  const grouped = new Map<
    string,
    {
      topicName: string;
      totalMastery: number;
      totalDifficulty: number;
      conceptCount: number;
      attempts: number;
      correctCount: number;
      updatedAtMs: number;
    }
  >();

  for (const rec of records) {
    const cleanTopic = rec.subjectTopic.trim();
    if (!cleanTopic) continue;
    const key = cleanTopic.toLowerCase();
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        topicName: cleanTopic,
        totalMastery: rec.masteryScore,
        totalDifficulty: rec.difficultyLevel,
        conceptCount: 1,
        attempts: rec.attempts,
        correctCount: rec.correctCount,
        updatedAtMs: rec.updatedAtMs,
      });
    } else {
      existing.totalMastery += rec.masteryScore;
      existing.totalDifficulty += rec.difficultyLevel;
      existing.conceptCount += 1;
      existing.attempts += rec.attempts;
      existing.correctCount += rec.correctCount;
      if (rec.updatedAtMs > existing.updatedAtMs) {
        existing.updatedAtMs = rec.updatedAtMs;
        existing.topicName = cleanTopic;
      }
    }
  }

  const trimmedCurrent = currentTopic?.trim();
  if (trimmedCurrent) {
    const currentKey = trimmedCurrent.toLowerCase();
    if (!grouped.has(currentKey)) {
      grouped.set(currentKey, {
        topicName: trimmedCurrent,
        totalMastery: 50,
        totalDifficulty: 2,
        conceptCount: 0,
        attempts: 0,
        correctCount: 0,
        updatedAtMs: Date.now(),
      });
    }
  }

  return Array.from(grouped.entries())
    .map(([topicKey, agg]) => {
      const denom = Math.max(1, agg.conceptCount);
      return {
        topicKey,
        topicName: agg.topicName,
        masteryScore: Math.round(agg.totalMastery / denom),
        conceptCount: agg.conceptCount,
        attempts: agg.attempts,
        correctCount: agg.correctCount,
        averageDifficulty: clampDifficultyLevel(Math.round(agg.totalDifficulty / denom)),
        updatedAtMs: agg.updatedAtMs,
      };
    })
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

