import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DailyQuotaSummary,
  FeatureUsageCounts,
  QuotaTier,
  StudyFeature,
} from '../src/types/study.ts';

export type { DailyQuotaSummary, FeatureUsageCounts, QuotaTier, StudyFeature };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const STUDY_FEATURES: readonly StudyFeature[] = [
  'explain',
  'solve',
  'notes',
  'quiz',
  'practice',
  'chat',
] as const;

export const FEATURE_DISPLAY_LABELS: Record<StudyFeature, string> = {
  explain: 'Explain',
  solve: 'Solve',
  notes: 'Smart Notes',
  quiz: 'Quiz',
  practice: 'Adaptive Practice',
  chat: 'Chat',
};

export const GUEST_DAILY_TOTAL_LIMIT = 10;
export const REGISTERED_DAILY_TOTAL_LIMIT = 25;

export interface StoredUsageDoc {
  counts: FeatureUsageCounts;
  updateTime: string;
  createdAtTimestamp: string;
}

export type QuotaWriteOutcome = 'ok' | 'conflict';

export interface DailyQuotaStore {
  getUsage(uid: string, dateKey: string, idToken: string): Promise<StoredUsageDoc | null>;
  createUsage(
    uid: string,
    dateKey: string,
    counts: FeatureUsageCounts,
    idToken: string
  ): Promise<QuotaWriteOutcome>;
  incrementUsage(
    uid: string,
    dateKey: string,
    existing: StoredUsageDoc,
    nextCounts: FeatureUsageCounts,
    idToken: string
  ): Promise<QuotaWriteOutcome>;
}

export class QuotaServiceUnavailableError extends Error {
  statusCode = 503;

  constructor(
    message = 'Usage limit service is temporarily unavailable. Please try again shortly.'
  ) {
    super(message);
    this.name = 'QuotaServiceUnavailableError';
  }
}

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

let cachedFirestoreTarget: { projectId: string; databaseId: string } | null = null;

function loadFirestoreTarget(): { projectId: string; databaseId: string } {
  if (cachedFirestoreTarget) {
    return cachedFirestoreTarget;
  }

  const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as FirebaseAppletConfig;
  const projectId = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';
  const databaseId =
    typeof parsed.firestoreDatabaseId === 'string' && parsed.firestoreDatabaseId.trim()
      ? parsed.firestoreDatabaseId.trim()
      : '(default)';

  if (!projectId || projectId === 'remixed-project-id') {
    throw new QuotaServiceUnavailableError(
      'Firebase project configuration is missing. Usage verification is unavailable.'
    );
  }

  cachedFirestoreTarget = { projectId, databaseId };
  return cachedFirestoreTarget;
}

export function getUtcDateKey(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}_${now.getUTCMonth() + 1}_${now.getUTCDate()}`;
}

export function getNextUtcMidnightIso(now: Date = new Date()): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  ).toISOString();
}

export function getDailyTotalLimitForTier(tier: QuotaTier): number {
  return tier === 'guest' ? GUEST_DAILY_TOTAL_LIMIT : REGISTERED_DAILY_TOTAL_LIMIT;
}

export function getDailyLimitsForTier(tier: QuotaTier): FeatureUsageCounts {
  const totalLimit = getDailyTotalLimitForTier(tier);
  return {
    explain: totalLimit,
    solve: totalLimit,
    notes: totalLimit,
    quiz: totalLimit,
    practice: totalLimit,
    chat: totalLimit,
  };
}

export function zeroUsageCounts(): FeatureUsageCounts {
  return {
    explain: 0,
    solve: 0,
    notes: 0,
    quiz: 0,
    practice: 0,
    chat: 0,
  };
}

export function sumUsageCounts(counts: FeatureUsageCounts): number {
  let total = 0;
  for (const feature of STUDY_FEATURES) {
    total += counts[feature] ?? 0;
  }
  return total;
}

export function buildQuotaSummary(
  tier: QuotaTier,
  dateKey: string,
  used: FeatureUsageCounts,
  now: Date = new Date()
): DailyQuotaSummary {
  const totalLimit = getDailyTotalLimitForTier(tier);
  const totalUsed = sumUsageCounts(used);
  const totalRemaining = Math.max(0, totalLimit - totalUsed);
  const limits = getDailyLimitsForTier(tier);
  const remaining = zeroUsageCounts();
  for (const feature of STUDY_FEATURES) {
    remaining[feature] = totalRemaining;
  }
  return {
    tier,
    dateKey,
    resetAtUtc: getNextUtcMidnightIso(now),
    imageSolvingAllowed: tier === 'google',
    totalLimit,
    totalUsed,
    totalRemaining,
    limits,
    used: { ...used },
    remaining,
  };
}

function parseIntField(value: unknown): number {
  if (!value || typeof value !== 'object') return 0;
  const raw = (value as { integerValue?: unknown }).integerValue;
  const num = Number(raw);
  return Number.isInteger(num) && num >= 0 ? num : 0;
}

function parseTimestampField(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const raw = (value as { timestampValue?: unknown }).timestampValue;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function buildRestFields(uid: string, dateKey: string, counts: FeatureUsageCounts) {
  return {
    uid: { stringValue: uid },
    dateKey: { stringValue: dateKey },
    explain: { integerValue: String(counts.explain) },
    solve: { integerValue: String(counts.solve) },
    notes: { integerValue: String(counts.notes) },
    quiz: { integerValue: String(counts.quiz) },
    practice: { integerValue: String(counts.practice) },
    chat: { integerValue: String(counts.chat) },
  };
}

export class FirestoreRestQuotaStore implements DailyQuotaStore {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options?: {
    projectId?: string;
    databaseId?: string;
    fetchImpl?: typeof fetch;
  }) {
    if (options?.projectId && options?.databaseId) {
      this.projectId = options.projectId;
      this.databaseId = options.databaseId;
    } else {
      const target = loadFirestoreTarget();
      this.projectId = options?.projectId ?? target.projectId;
      this.databaseId = options?.databaseId ?? target.databaseId;
    }
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getDocRelativeName(docId: string): string {
    return `projects/${this.projectId}/databases/${this.databaseId}/documents/dailyUsage/${docId}`;
  }

  private getDocUrl(docId: string): string {
    return `https://firestore.googleapis.com/v1/${this.getDocRelativeName(docId)}`;
  }

  private getCommitUrl(): string {
    return `https://firestore.googleapis.com/v1/projects/${this.projectId}/databases/${this.databaseId}/documents:commit`;
  }

  async getUsage(
    uid: string,
    dateKey: string,
    idToken: string
  ): Promise<StoredUsageDoc | null> {
    const docId = `${uid}_${dateKey}`;
    let response: Response;
    try {
      response = await this.fetchImpl(this.getDocUrl(docId), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new QuotaServiceUnavailableError();
    }

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      console.error('[StudyMate AI Quota Error]', { op: 'get', status: response.status });
      throw new QuotaServiceUnavailableError();
    }

    const payload = (await response.json()) as {
      updateTime?: unknown;
      fields?: Record<string, unknown>;
    };
    const fields = payload.fields ?? {};
    const updateTime =
      typeof payload.updateTime === 'string' && payload.updateTime.trim()
        ? payload.updateTime.trim()
        : '';
    const createdAtTimestamp = parseTimestampField(fields.createdAt);
    if (!updateTime || !createdAtTimestamp) {
      throw new QuotaServiceUnavailableError();
    }

    return {
      updateTime,
      createdAtTimestamp,
      counts: {
        explain: parseIntField(fields.explain),
        solve: parseIntField(fields.solve),
        notes: parseIntField(fields.notes),
        quiz: parseIntField(fields.quiz),
        practice: parseIntField(fields.practice),
        chat: parseIntField(fields.chat),
      },
    };
  }

  async createUsage(
    uid: string,
    dateKey: string,
    counts: FeatureUsageCounts,
    idToken: string
  ): Promise<QuotaWriteOutcome> {
    const docId = `${uid}_${dateKey}`;
    return this.commitWrite(
      {
        update: {
          name: this.getDocRelativeName(docId),
          fields: buildRestFields(uid, dateKey, counts),
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: false },
      },
      idToken
    );
  }

  async incrementUsage(
    uid: string,
    dateKey: string,
    existing: StoredUsageDoc,
    nextCounts: FeatureUsageCounts,
    idToken: string
  ): Promise<QuotaWriteOutcome> {
    const docId = `${uid}_${dateKey}`;
    return this.commitWrite(
      {
        update: {
          name: this.getDocRelativeName(docId),
          fields: {
            ...buildRestFields(uid, dateKey, nextCounts),
            createdAt: { timestampValue: existing.createdAtTimestamp },
          },
        },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { updateTime: existing.updateTime },
      },
      idToken
    );
  }

  private async commitWrite(
    write: Record<string, unknown>,
    idToken: string
  ): Promise<QuotaWriteOutcome> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.getCommitUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ writes: [write] }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new QuotaServiceUnavailableError();
    }

    if (response.ok) {
      return 'ok';
    }

    if (response.status === 409 || response.status === 400) {
      const bodyText = await response.text().catch(() => '');
      if (
        response.status === 409 ||
        bodyText.includes('FAILED_PRECONDITION') ||
        bodyText.includes('ALREADY_EXISTS') ||
        bodyText.includes('ABORTED')
      ) {
        return 'conflict';
      }
    }

    console.error('[StudyMate AI Quota Error]', { op: 'commit', status: response.status });
    throw new QuotaServiceUnavailableError();
  }
}

export interface QuotaCheckResult {
  allowed: boolean;
  summary: DailyQuotaSummary;
  errorMessage?: string;
}

export interface QuotaAuthContext {
  uid: string;
  isAnonymous: boolean;
  idToken: string;
}

let defaultQuotaStore: DailyQuotaStore | null = null;

export function getDefaultQuotaStore(): DailyQuotaStore {
  if (!defaultQuotaStore) {
    defaultQuotaStore = new FirestoreRestQuotaStore();
  }
  return defaultQuotaStore;
}

export function formatQuotaExceededMessage(
  tier: QuotaTier,
  _feature?: StudyFeature,
  limit: number = getDailyTotalLimitForTier(tier)
): string {
  if (tier === 'guest') {
    return `You have used all ${limit} free Guest study questions for today across all modes. Sign in with Google for up to ${REGISTERED_DAILY_TOTAL_LIMIT} study questions per day.`;
  }
  return `You have reached today's daily limit of ${limit} study questions across all modes (${limit}/${limit}). Your quota resets at midnight UTC.`;
}

export async function getDailyQuotaSummary(
  authUser: QuotaAuthContext,
  store: DailyQuotaStore = getDefaultQuotaStore(),
  nowProvider: () => Date = () => new Date()
): Promise<DailyQuotaSummary> {
  const now = nowProvider();
  const dateKey = getUtcDateKey(now);
  const tier: QuotaTier = authUser.isAnonymous ? 'guest' : 'google';
  const existing = await store.getUsage(authUser.uid, dateKey, authUser.idToken);
  const used = existing ? existing.counts : zeroUsageCounts();
  return buildQuotaSummary(tier, dateKey, used, now);
}

export async function consumeDailyFeatureQuota(
  authUser: QuotaAuthContext,
  feature: StudyFeature,
  store: DailyQuotaStore = getDefaultQuotaStore(),
  nowProvider: () => Date = () => new Date()
): Promise<QuotaCheckResult> {
  const tier: QuotaTier = authUser.isAnonymous ? 'guest' : 'google';
  const totalLimit = getDailyTotalLimitForTier(tier);
  const maxAttempts = 8;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const now = nowProvider();
    const dateKey = getUtcDateKey(now);
    const existing = await store.getUsage(authUser.uid, dateKey, authUser.idToken);
    const currentCounts = existing ? existing.counts : zeroUsageCounts();
    const currentTotal = sumUsageCounts(currentCounts);

    if (currentTotal >= totalLimit) {
      return {
        allowed: false,
        summary: buildQuotaSummary(tier, dateKey, currentCounts, now),
        errorMessage: formatQuotaExceededMessage(tier, feature, totalLimit),
      };
    }

    const nextCounts: FeatureUsageCounts = {
      ...currentCounts,
      [feature]: currentCounts[feature] + 1,
    };

    const outcome = existing
      ? await store.incrementUsage(authUser.uid, dateKey, existing, nextCounts, authUser.idToken)
      : await store.createUsage(authUser.uid, dateKey, nextCounts, authUser.idToken);

    if (outcome === 'ok') {
      return {
        allowed: true,
        summary: buildQuotaSummary(tier, dateKey, nextCounts, now),
      };
    }
  }

  throw new QuotaServiceUnavailableError(
    'Unable to verify daily usage quota due to concurrent requests. Please try again.'
  );
}

export interface StudyQuotaReservation {
  allowed: boolean;
  summary: DailyQuotaSummary;
  errorMessage?: string;
  commit: () => Promise<QuotaCheckResult>;
  release: () => void;
}

/**
 * Coordinates per-UID in-flight study requests on this server so concurrent requests
 * near the 10 (guest) or 25 (Google) daily boundary cannot race past the limit,
 * while ensuring failed AI calls or rejected solves are released without consuming
 * persistent Firestore quota.
 */
export class StudyQuotaCoordinator {
  private readonly pendingByKey = new Map<string, number>();
  private readonly locksByKey = new Map<string, Promise<void>>();

  private async withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locksByKey.get(key) ?? Promise.resolve();
    let releaseLock!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const chained = prev.catch(() => undefined).then(() => current);
    this.locksByKey.set(key, chained);

    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      releaseLock();
      if (this.locksByKey.get(key) === chained) {
        this.locksByKey.delete(key);
      }
    }
  }

  async reserve(
    authUser: QuotaAuthContext,
    feature: StudyFeature,
    store: DailyQuotaStore = getDefaultQuotaStore(),
    nowProvider: () => Date = () => new Date()
  ): Promise<StudyQuotaReservation> {
    const now = nowProvider();
    const dateKey = getUtcDateKey(now);
    const tier: QuotaTier = authUser.isAnonymous ? 'guest' : 'google';
    const totalLimit = getDailyTotalLimitForTier(tier);
    const key = `${authUser.uid}:${dateKey}`;

    return this.withKeyLock(key, async () => {
      const existing = await store.getUsage(authUser.uid, dateKey, authUser.idToken);
      const currentCounts = existing ? existing.counts : zeroUsageCounts();
      const persistedTotal = sumUsageCounts(currentCounts);
      const pending = this.pendingByKey.get(key) ?? 0;

      if (persistedTotal + pending >= totalLimit) {
        return {
          allowed: false,
          summary: buildQuotaSummary(tier, dateKey, currentCounts, now),
          errorMessage: formatQuotaExceededMessage(tier, feature, totalLimit),
          commit: async () => ({
            allowed: false,
            summary: buildQuotaSummary(tier, dateKey, currentCounts, now),
            errorMessage: formatQuotaExceededMessage(tier, feature, totalLimit),
          }),
          release: () => {},
        };
      }

      this.pendingByKey.set(key, pending + 1);
      let settled = false;

      const release = () => {
        if (settled) return;
        settled = true;
        const currentPending = this.pendingByKey.get(key) ?? 0;
        if (currentPending <= 1) {
          this.pendingByKey.delete(key);
        } else {
          this.pendingByKey.set(key, currentPending - 1);
        }
      };

      const commit = async (): Promise<QuotaCheckResult> => {
        return this.withKeyLock(key, async () => {
          try {
            return await consumeDailyFeatureQuota(authUser, feature, store, nowProvider);
          } finally {
            release();
          }
        });
      };

      return {
        allowed: true,
        summary: buildQuotaSummary(tier, dateKey, currentCounts, now),
        commit,
        release,
      };
    });
  }
}

const defaultQuotaCoordinator = new StudyQuotaCoordinator();

export function reserveStudyQuotaSlot(
  authUser: QuotaAuthContext,
  feature: StudyFeature,
  store: DailyQuotaStore = getDefaultQuotaStore(),
  nowProvider: () => Date = () => new Date(),
  coordinator: StudyQuotaCoordinator = defaultQuotaCoordinator
): Promise<StudyQuotaReservation> {
  return coordinator.reserve(authUser, feature, store, nowProvider);
}
