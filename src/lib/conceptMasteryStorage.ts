import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import type { ConceptPerformance, DifficultyLevel } from '../types/study';
import {
  AccountDeletionBlockedError,
  assertAccountWritesAllowed,
} from './accountDeletionGuard';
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

export interface SaveConceptPort {
  conceptExists: (uid: string, conceptKey: string) => Promise<boolean>;
  createConcept: (
    uid: string,
    conceptKey: string,
    payload: Record<string, unknown>
  ) => Promise<void>;
  updateConcept: (
    uid: string,
    conceptKey: string,
    payload: Record<string, unknown>
  ) => Promise<void>;
}

function createFirestoreSaveConceptPort(firestoreDb: Firestore = db): SaveConceptPort {
  return {
    async conceptExists(uid: string, conceptKey: string): Promise<boolean> {
      const snap = await getDoc(doc(firestoreDb, 'users', uid, 'conceptMastery', conceptKey));
      return snap.exists();
    },
    async createConcept(
      uid: string,
      conceptKey: string,
      payload: Record<string, unknown>
    ): Promise<void> {
      await setDoc(doc(firestoreDb, 'users', uid, 'conceptMastery', conceptKey), {
        ownerId: uid,
        conceptKey,
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    },
    async updateConcept(
      uid: string,
      conceptKey: string,
      payload: Record<string, unknown>
    ): Promise<void> {
      await updateDoc(doc(firestoreDb, 'users', uid, 'conceptMastery', conceptKey), {
        ...payload,
        updatedAt: serverTimestamp(),
      });
    },
  };
}

export async function saveConceptPerformance(
  uid: string,
  record: ConceptPerformance,
  port?: SaveConceptPort
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  assertAccountWritesAllowed(safeUid);
  const safeConceptKey = assertValidId(record.conceptKey, 'concept');
  const docPath = `users/${safeUid}/conceptMastery/${safeConceptKey}`;
  const activePort = port ?? createFirestoreSaveConceptPort(db);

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
  };

  let exists: boolean;
  try {
    exists = await activePort.conceptExists(safeUid, safeConceptKey);
  } catch (error) {
    if (error instanceof AccountDeletionBlockedError) throw error;
    handleFirestoreError(error, OperationType.GET, docPath);
  }

  // Re-check after awaited read in case deletion engaged mid-flight or in another tab
  assertAccountWritesAllowed(safeUid);

  if (!exists) {
    try {
      await activePort.createConcept(safeUid, safeConceptKey, payload);
    } catch (error) {
      if (error instanceof AccountDeletionBlockedError) throw error;
      handleFirestoreError(error, OperationType.CREATE, docPath);
    }
  } else {
    try {
      await activePort.updateConcept(safeUid, safeConceptKey, payload);
    } catch (error) {
      if (error instanceof AccountDeletionBlockedError) throw error;
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    }
  }
}

export interface ClearTopicMasteryPort {
  deleteConceptKeysBatch: (uid: string, conceptKeys: string[]) => Promise<void>;
}

function createFirestoreClearTopicMasteryPort(
  firestoreDb: Firestore = db
): ClearTopicMasteryPort {
  return {
    async deleteConceptKeysBatch(uid: string, conceptKeys: string[]): Promise<void> {
      const batch = writeBatch(firestoreDb);
      for (const safeKey of conceptKeys) {
        batch.delete(doc(firestoreDb, 'users', uid, 'conceptMastery', safeKey));
      }
      await batch.commit();
    },
  };
}

export async function clearTopicConceptMastery(
  uid: string,
  records: ConceptPerformance[],
  subjectTopic: string,
  port?: ClearTopicMasteryPort
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  assertAccountWritesAllowed(safeUid);
  const normTopic = subjectTopic.trim().toLowerCase();
  const matching = records.filter(
    (r) => r.subjectTopic.trim().toLowerCase() === normTopic
  );
  if (matching.length === 0) return;

  const activePort = port ?? createFirestoreClearTopicMasteryPort(db);

  try {
    const chunkSize = 400;
    for (let i = 0; i < matching.length; i += chunkSize) {
      const safeKeys = matching
        .slice(i, i + chunkSize)
        .map((item) => assertValidId(item.conceptKey, 'concept'));
      assertAccountWritesAllowed(safeUid);
      await activePort.deleteConceptKeysBatch(safeUid, safeKeys);
    }
  } catch (error) {
    if (error instanceof AccountDeletionBlockedError) throw error;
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
  assertAccountWritesAllowed(safeUid);
  const safeKey = assertValidId(conceptKey, 'concept');
  const docPath = `users/${safeUid}/conceptMastery/${safeKey}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'conceptMastery', safeKey));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

const SAFE_MASTERY_DELETE_BATCH_SIZE = 400;

export interface MasteryDeletionPort {
  listMasteryIdsPage: (uid: string, pageSize: number) => Promise<string[]>;
  deleteMasteryBatch: (uid: string, conceptKeys: string[]) => Promise<void>;
}

export interface MasteryDeletionOptions {
  firestoreDb?: Firestore;
  batchSize?: number;
  port?: MasteryDeletionPort;
}

function normalizeMasteryBatchSize(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return SAFE_MASTERY_DELETE_BATCH_SIZE;
  }
  return Math.max(1, Math.min(SAFE_MASTERY_DELETE_BATCH_SIZE, Math.floor(raw)));
}

export function createFirestoreMasteryDeletionPort(
  firestoreDb: Firestore = db
): MasteryDeletionPort {
  return {
    async listMasteryIdsPage(uid: string, pageSize: number): Promise<string[]> {
      const q = query(
        collection(firestoreDb, 'users', uid, 'conceptMastery'),
        where('ownerId', '==', uid),
        limit(pageSize)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.id);
    },
    async deleteMasteryBatch(uid: string, conceptKeys: string[]): Promise<void> {
      if (conceptKeys.length === 0) return;
      const safeBatchLimit = normalizeMasteryBatchSize(conceptKeys.length);
      for (let i = 0; i < conceptKeys.length; i += safeBatchLimit) {
        const batch = writeBatch(firestoreDb);
        for (const key of conceptKeys.slice(i, i + safeBatchLimit)) {
          const safeKey = assertValidId(key, 'concept');
          batch.delete(doc(firestoreDb, 'users', uid, 'conceptMastery', safeKey));
        }
        await batch.commit();
      }
    },
  };
}

export async function deleteAllConceptMastery(
  uid: string,
  options?: MasteryDeletionOptions
): Promise<{ deletedRecords: number }> {
  const safeUid = assertValidId(uid, 'user');
  const collectionPath = `users/${safeUid}/conceptMastery`;
  const batchSize = normalizeMasteryBatchSize(options?.batchSize);
  const port =
    options?.port ?? createFirestoreMasteryDeletionPort(options?.firestoreDb ?? db);

  try {
    let deletedRecords = 0;
    while (true) {
      const keys = await port.listMasteryIdsPage(safeUid, batchSize);
      if (keys.length === 0) {
        break;
      }
      for (let i = 0; i < keys.length; i += batchSize) {
        const chunk = keys
          .slice(i, i + batchSize)
          .map((key) => assertValidId(key, 'concept'));
        await port.deleteMasteryBatch(safeUid, chunk);
        deletedRecords += chunk.length;
      }
    }
    return { deletedRecords };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, collectionPath);
  }
}
