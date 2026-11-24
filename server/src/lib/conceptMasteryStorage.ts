import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { ConceptPerformance, DifficultyLevel } from '../types/study';
import { clampDifficultyLevel } from './adaptiveEngine';
import { db, handleFirestoreError, OperationType } from './firebase';

const MASTERY_LIMITS = {
  idPattern: /^[a-zA-Z0-9_-]+$/,
  maxIdLength: 128,
  maxConceptName: 120,
  maxSubjectTopic: 160,
  maxReasonLength: 240,
  maxRecentOutcomes: 10,
  maxAttempts: 10000,
  maxStreak: 1000,
  maxRecordsQuery: 200,
} as const;

function assertValidId(id: string, label: string): string {
  if (
    !id ||
    id.length > MASTERY_LIMITS.maxIdLength ||
    !MASTERY_LIMITS.idPattern.test(id)
  ) {
    throw new Error(`Invalid ${label} identifier.`);
  }
  return id;
}

function sanitizeText(value: string, maxLength: number, fallback: string): string {
  const cleaned = value.trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLength);
}

function timestampToMs(ts: unknown): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (
    ts &&
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: () => number }).toMillis === 'function'
  ) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

export function subscribeConceptMastery(
  uid: string,
  onRecords: (records: ConceptPerformance[]) => void,
  onError?: (error: Error) => void
): () => void {
  const safeUid = assertValidId(uid, 'user');
  const collectionPath = `users/${safeUid}/conceptMastery`;
  const q = query(
    collection(db, 'users', safeUid, 'conceptMastery'),
    where('ownerId', '==', safeUid),
    limit(MASTERY_LIMITS.maxRecordsQuery)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: ConceptPerformance[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        const rawOutcomes = Array.isArray(data.recentOutcomes)
          ? data.recentOutcomes.filter((x): x is boolean => typeof x === 'boolean').slice(-10)
          : [];
        const adj = data.lastAdjustment;
        const lastAdjustment: 'up' | 'down' | 'steady' =
          adj === 'up' || adj === 'down' ? adj : 'steady';

        return {
          conceptKey: String(data.conceptKey ?? docSnap.id),
          conceptName: String(data.conceptName ?? 'Concept'),
          subjectTopic: String(data.subjectTopic ?? 'General'),
          masteryScore: Math.max(0, Math.min(100, Math.round(Number(data.masteryScore ?? 50)))),
          difficultyLevel: clampDifficultyLevel(Number(data.difficultyLevel ?? 2)) as DifficultyLevel,
          attempts: Math.max(0, Math.round(Number(data.attempts ?? 0))),
          correctCount: Math.max(0, Math.round(Number(data.correctCount ?? 0))),
          streak: Math.max(0, Math.round(Number(data.streak ?? 0))),
          recentOutcomes: rawOutcomes,
          lastAdjustment,
          lastAdjustmentReason: String(data.lastAdjustmentReason ?? ''),
          updatedAtMs: timestampToMs(data.updatedAt),
        };
      });
      items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onRecords(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, collectionPath);
      } catch (wrappedErr) {
        if (onError && wrappedErr instanceof Error) {
          onError(wrappedErr);
        }
      }
    }
  );
}

export async function saveConceptPerformance(
  uid: string,
  record: ConceptPerformance
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  const safeConceptKey = assertValidId(record.conceptKey, 'concept');
  const docPath = `users/${safeUid}/conceptMastery/${safeConceptKey}`;
  const docRef = doc(db, 'users', safeUid, 'conceptMastery', safeConceptKey);

  const safeAttempts = Math.max(
    0,
    Math.min(MASTERY_LIMITS.maxAttempts, Math.round(record.attempts))
  );
  const safeCorrect = Math.max(
    0,
    Math.min(safeAttempts, Math.round(record.correctCount))
  );
  const safeMastery = Math.max(0, Math.min(100, Math.round(record.masteryScore)));
  const safeDifficulty = clampDifficultyLevel(record.difficultyLevel);
  const safeStreak = Math.max(0, Math.min(MASTERY_LIMITS.maxStreak, Math.round(record.streak)));
  const safeOutcomes = record.recentOutcomes
    .slice(-MASTERY_LIMITS.maxRecentOutcomes)
    .map(Boolean);

  const payload = {
    conceptName: sanitizeText(record.conceptName, MASTERY_LIMITS.maxConceptName, 'Concept'),
    subjectTopic: sanitizeText(record.subjectTopic, MASTERY_LIMITS.maxSubjectTopic, 'Study Topic'),
    masteryScore: safeMastery,
    difficultyLevel: safeDifficulty,
    attempts: safeAttempts,
    correctCount: safeCorrect,
    streak: safeStreak,
    recentOutcomes: safeOutcomes,
    lastAdjustment: record.lastAdjustment,
    lastAdjustmentReason: record.lastAdjustmentReason
      .trim()
      .slice(0, MASTERY_LIMITS.maxReasonLength),
    updatedAt: serverTimestamp(),
  };

  let existingSnap;
  try {
    existingSnap = await getDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }

  if (!existingSnap.exists()) {
    try {
      await setDoc(docRef, {
        ownerId: safeUid,
        conceptKey: safeConceptKey,
        ...payload,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, docPath);
    }
  } else {
    try {
      await updateDoc(docRef, payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    }
  }
}

export async function clearTopicConceptMastery(
  uid: string,
  records: ConceptPerformance[],
  subjectTopic: string
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  const normTopic = subjectTopic.trim().toLowerCase();
  const matching = records.filter(
    (r) => r.subjectTopic.trim().toLowerCase() === normTopic
  );
  if (matching.length === 0) return;

  try {
    const chunkSize = 400;
    for (let i = 0; i < matching.length; i += chunkSize) {
      const batch = writeBatch(db);
      for (const item of matching.slice(i, i + chunkSize)) {
        const safeKey = assertValidId(item.conceptKey, 'concept');
        batch.delete(doc(db, 'users', safeUid, 'conceptMastery', safeKey));
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `users/${safeUid}/conceptMastery`
    );
  }
}

export async function deleteSingleConceptMastery(
  uid: string,
  conceptKey: string
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  const safeKey = assertValidId(conceptKey, 'concept');
  const docPath = `users/${safeUid}/conceptMastery/${safeKey}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'conceptMastery', safeKey));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
