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

export function getDifficultyLabel(level: DifficultyLevel): DifficultyLabel {
  return DIFFICULTY_META[level].label;
}

export function clampDifficultyLevel(raw: number): DifficultyLevel {
  if (raw <= 1) return 1;
  if (raw === 2) return 2;
  if (raw === 3) return 3;
  return 4;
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
        (prevDifficulty === 2 && nextMastery >= 75) ||
        (prevDifficulty === 3 && nextMastery >= 88));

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

export interface NextTargetDecision {
  conceptName: string;
  difficultyLevel: DifficultyLevel;
  selectionReason: string;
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
}): NextTargetDecision {
  const {
    subjectTopic,
    availableConcepts,
    masteryRecords,
    lastConceptName,
    lastWasIncorrect,
    consecutiveSameConcept = 0,
    pinnedConceptName,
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
    };
  }

  // 2. Immediate recovery step when the student just missed a question
  if (lastWasIncorrect && lastConceptName && consecutiveSameConcept < 2) {
    const rec = findRecord(lastConceptName);
    const diff = rec ? rec.difficultyLevel : 1;
    return {
      conceptName: lastConceptName,
      difficultyLevel: diff,
      selectionReason: `Immediate reinforcement on ${lastConceptName} at ${getDifficultyLabel(diff)} level.`,
    };
  }

  // Build candidate pool from discovered concepts + tracked topic concepts
  const candidateNames = new Map<string, string>();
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
      difficultyLevel: 2,
      selectionReason: 'Assessing baseline mastery.',
    };
  }

  const scored = candidates.map((name) => {
    const rec = findRecord(name);
    return {
      name,
      attempts: rec?.attempts ?? 0,
      mastery: rec?.masteryScore ?? 50,
      difficulty: (rec?.difficultyLevel ?? 2) as DifficultyLevel,
      updatedAtMs: rec?.updatedAtMs ?? 0,
      isLast: lastConceptName ? name.toLowerCase() === lastConceptName.toLowerCase() : false,
    };
  });

  // 3. Prefer weak concepts (< 65% mastery) other than the one just asked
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

  // 4. Explore unassessed concepts so we map the student's baseline across concepts
  const unseen = scored.filter((c) => c.attempts === 0);
  if (unseen.length > 0) {
    const pick = unseen[0];
    return {
      conceptName: pick.name,
      difficultyLevel: pick.difficulty,
      selectionReason: `Checking baseline understanding on "${pick.name}".`,
    };
  }

  // 5. Lowest-mastery / stalest concept (avoid immediate repeat when alternatives exist)
  const pool =
    candidates.length > 1 ? scored.filter((c) => !c.isLast) : scored;
  pool.sort((a, b) => a.mastery - b.mastery || a.updatedAtMs - b.updatedAtMs);
  const pick = pool[0];

  return {
    conceptName: pick.name,
    difficultyLevel: pick.difficulty,
    selectionReason: `Advancing "${pick.name}" at ${getDifficultyLabel(pick.difficulty)} level.`,
  };
}

const GUEST_MASTERY_STORAGE_KEY = 'studymate_guest_concept_mastery_v1';

export function loadGuestConceptMastery(): ConceptPerformance[] {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return [];
    const raw = window.sessionStorage.getItem(GUEST_MASTERY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ConceptPerformance =>
        Boolean(item && typeof item === 'object' && typeof (item as ConceptPerformance).conceptKey === 'string')
    );
  } catch {
    return [];
  }
}

export function saveGuestConceptMastery(records: ConceptPerformance[]): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(GUEST_MASTERY_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}
