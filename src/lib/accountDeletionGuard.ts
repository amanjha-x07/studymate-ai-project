export class AccountDeletionBlockedError extends Error {
  readonly code = 'account-deletion-blocked';
  constructor(
    message = 'Writes are paused while account deletion is in progress or pending completion.'
  ) {
    super(message);
    this.name = 'AccountDeletionBlockedError';
  }
}

export interface StoredDeletionSummary {
  deletedChats: number;
  deletedMessages: number;
  deletedConceptMastery: number;
  deletedProfile: boolean;
}

export type CrossTabDeletionStatus =
  | 'deleting'
  | 'firestore-failed'
  | 'firestore-deleted'
  | 'deleted';

interface PersistedCrossTabRecord {
  uid: string;
  status: CrossTabDeletionStatus;
  ownerTabId: string;
  updatedAt: number;
}

interface CrossTabSyncMessage {
  uid: string;
  status: CrossTabDeletionStatus | 'cleared';
  ownerTabId: string;
  updatedAt: number;
}

const STORAGE_KEY_PREFIX = 'studymate_acct_del_v1:';
const BROADCAST_CHANNEL_NAME = 'studymate_account_deletion_v1';
const SAFE_UID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

// Active deletion locks from crashed tabs auto-expire after 5 minutes;
// completed deletion tombstones persist for 1 hour (Firebase Auth ID token max lifetime).
const DELETING_TTL_MS = 5 * 60 * 1000;
const DELETED_TOMBSTONE_TTL_MS = 60 * 60 * 1000;

interface RemoteRecordEntry {
  record: PersistedCrossTabRecord;
  seenInStorage: boolean;
}

let activeDeletionUid: string | null = null;
const blockedAfterFailureUids = new Set<string>();
const firestoreDeletedUids = new Set<string>();
const completedDeletedUids = new Map<string, number>();
const remoteRecordsByUid = new Map<string, RemoteRecordEntry>();
const deletedSummariesByUid = new Map<string, StoredDeletionSummary>();
const stateListeners = new Set<(uid: string) => void>();

let currentTabId: string = generateTabId();
let channelInstance: BroadcastChannel | null = null;
let listenersAttached = false;

function generateTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getStorage(): Storage | null {
  try {
    const win = (globalThis as { window?: { localStorage?: Storage } }).window;
    if (win?.localStorage) return win.localStorage;
    const globalStorage = (globalThis as { localStorage?: Storage }).localStorage;
    return globalStorage ?? null;
  } catch {
    return null;
  }
}

function storageKeyForUid(uid: string): string {
  return `${STORAGE_KEY_PREFIX}${uid}`;
}

function isValidStatus(value: unknown): value is CrossTabDeletionStatus {
  return (
    value === 'deleting' ||
    value === 'firestore-failed' ||
    value === 'firestore-deleted' ||
    value === 'deleted'
  );
}

function isRecordExpired(record: PersistedCrossTabRecord, now = Date.now()): boolean {
  const age = now - record.updatedAt;
  if (record.status === 'deleting') {
    return age > DELETING_TTL_MS;
  }
  if (record.status === 'deleted') {
    return age > DELETED_TOMBSTONE_TTL_MS;
  }
  return false;
}

function parsePersistedRecord(raw: string | null, expectedUid: string): PersistedCrossTabRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedCrossTabRecord>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.uid !== expectedUid ||
      !SAFE_UID_PATTERN.test(expectedUid) ||
      !isValidStatus(parsed.status) ||
      typeof parsed.ownerTabId !== 'string' ||
      !parsed.ownerTabId ||
      typeof parsed.updatedAt !== 'number' ||
      !Number.isFinite(parsed.updatedAt)
    ) {
      return null;
    }
    const record: PersistedCrossTabRecord = {
      uid: parsed.uid,
      status: parsed.status,
      ownerTabId: parsed.ownerTabId,
      updatedAt: parsed.updatedAt,
    };
    if (isRecordExpired(record)) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

function notifyStateListeners(uid: string): void {
  for (const listener of stateListeners) {
    try {
      listener(uid);
    } catch {
      // Isolate listener errors
    }
  }
}

function applyIncomingCrossTabMessage(msg: unknown, fromStorageEvent = false): void {
  if (!msg || typeof msg !== 'object') return;
  const candidate = msg as Partial<CrossTabSyncMessage>;
  if (
    typeof candidate.uid !== 'string' ||
    !SAFE_UID_PATTERN.test(candidate.uid) ||
    typeof candidate.ownerTabId !== 'string' ||
    !candidate.ownerTabId ||
    candidate.ownerTabId === currentTabId ||
    typeof candidate.updatedAt !== 'number' ||
    !Number.isFinite(candidate.updatedAt)
  ) {
    return;
  }

  const uid = candidate.uid;
  if (candidate.status === 'cleared') {
    remoteRecordsByUid.delete(uid);
    blockedAfterFailureUids.delete(uid);
    firestoreDeletedUids.delete(uid);
    completedDeletedUids.delete(uid);
    notifyStateListeners(uid);
    return;
  }

  if (!isValidStatus(candidate.status)) return;

  const record: PersistedCrossTabRecord = {
    uid,
    status: candidate.status,
    ownerTabId: candidate.ownerTabId,
    updatedAt: candidate.updatedAt,
  };
  if (isRecordExpired(record)) {
    remoteRecordsByUid.delete(uid);
    return;
  }

  const existing = remoteRecordsByUid.get(uid);
  if (
    existing &&
    !isRecordExpired(existing.record) &&
    existing.record.updatedAt > record.updatedAt
  ) {
    return;
  }

  remoteRecordsByUid.set(uid, {
    record,
    seenInStorage:
      fromStorageEvent ||
      Boolean(existing?.seenInStorage && existing.record.updatedAt === record.updatedAt),
  });
  if (record.status === 'firestore-failed') {
    blockedAfterFailureUids.add(uid);
  } else if (record.status === 'firestore-deleted') {
    blockedAfterFailureUids.delete(uid);
    firestoreDeletedUids.add(uid);
  } else if (record.status === 'deleted') {
    blockedAfterFailureUids.delete(uid);
    firestoreDeletedUids.add(uid);
    completedDeletedUids.set(uid, record.updatedAt);
  }
  notifyStateListeners(uid);
}

function ensureCrossTabListeners(): void {
  if (listenersAttached) return;
  listenersAttached = true;

  const BC = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
  if (typeof BC === 'function') {
    try {
      channelInstance = new BC(BROADCAST_CHANNEL_NAME);
      channelInstance.onmessage = (event: MessageEvent) => {
        applyIncomingCrossTabMessage(event?.data, false);
      };
    } catch {
      channelInstance = null;
    }
  }

  const win = (globalThis as { window?: Window }).window;
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('storage', (event: StorageEvent) => {
      if (!event.key || !event.key.startsWith(STORAGE_KEY_PREFIX)) return;
      const uid = event.key.slice(STORAGE_KEY_PREFIX.length);
      if (!SAFE_UID_PATTERN.test(uid)) return;

      if (event.newValue === null) {
        applyIncomingCrossTabMessage(
          {
            uid,
            status: 'cleared',
            ownerTabId: 'storage-event',
            updatedAt: Date.now(),
          },
          true
        );
        return;
      }

      const parsed = parsePersistedRecord(event.newValue, uid);
      if (parsed) {
        applyIncomingCrossTabMessage(parsed, true);
      } else {
        remoteRecordsByUid.delete(uid);
        notifyStateListeners(uid);
      }
    });
  }
}

function writeAndBroadcastState(uid: string, status: CrossTabDeletionStatus | 'cleared'): void {
  ensureCrossTabListeners();
  const updatedAt = Date.now();
  const storage = getStorage();
  const key = storageKeyForUid(uid);

  if (status === 'cleared') {
    remoteRecordsByUid.delete(uid);
    if (storage) {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore storage quota/security errors
      }
    }
  } else {
    const record: PersistedCrossTabRecord = {
      uid,
      status,
      ownerTabId: currentTabId,
      updatedAt,
    };
    if (storage) {
      try {
        storage.setItem(key, JSON.stringify(record));
      } catch {
        // Ignore storage quota/security errors
      }
    }
  }

  if (channelInstance) {
    try {
      const payload: CrossTabSyncMessage = {
        uid,
        status,
        ownerTabId: currentTabId,
        updatedAt,
      };
      channelInstance.postMessage(payload);
    } catch {
      // Ignore closed channel errors
    }
  }
}

function getNonExpiredInMemoryRemoteRecord(uid: string): PersistedCrossTabRecord | null {
  const entry = remoteRecordsByUid.get(uid);
  if (!entry) return null;
  if (isRecordExpired(entry.record)) {
    remoteRecordsByUid.delete(uid);
    return null;
  }
  return entry.record;
}

function readRemoteRecordFromStorage(uid: string): PersistedCrossTabRecord | null {
  if (!uid || !SAFE_UID_PATTERN.test(uid)) return null;
  const storage = getStorage();
  if (!storage) {
    return getNonExpiredInMemoryRemoteRecord(uid);
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(storageKeyForUid(uid));
  } catch {
    return getNonExpiredInMemoryRemoteRecord(uid);
  }

  if (!raw) {
    const entry = remoteRecordsByUid.get(uid);
    if (entry && !entry.seenInStorage) {
      return getNonExpiredInMemoryRemoteRecord(uid);
    }
    remoteRecordsByUid.delete(uid);
    return null;
  }

  const parsed = parsePersistedRecord(raw, uid);
  if (!parsed) {
    try {
      storage.removeItem(storageKeyForUid(uid));
    } catch {
      // Ignore
    }
    remoteRecordsByUid.delete(uid);
    return null;
  }

  if (parsed.ownerTabId !== currentTabId) {
    const existing = getNonExpiredInMemoryRemoteRecord(uid);
    if (existing && existing.updatedAt > parsed.updatedAt) {
      return existing;
    }
    remoteRecordsByUid.set(uid, { record: parsed, seenInStorage: true });
    return parsed;
  }

  return getNonExpiredInMemoryRemoteRecord(uid);
}

export function subscribeAccountDeletionState(
  listener: (uid: string) => void
): () => void {
  ensureCrossTabListeners();
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function getEffectiveCrossTabDeletionStatus(
  uid: string
): CrossTabDeletionStatus | 'none' {
  if (!uid || !SAFE_UID_PATTERN.test(uid)) return 'none';
  ensureCrossTabListeners();

  if (activeDeletionUid === uid) return 'deleting';

  const completedAt = completedDeletedUids.get(uid);
  if (completedAt !== undefined) {
    if (Date.now() - completedAt <= DELETED_TOMBSTONE_TTL_MS) {
      return 'deleted';
    }
    completedDeletedUids.delete(uid);
  }

  const remote = readRemoteRecordFromStorage(uid);
  if (remote) {
    if (remote.status === 'deleted') return 'deleted';
    if (remote.status === 'firestore-deleted') return 'firestore-deleted';
    if (remote.status === 'firestore-failed') return 'firestore-failed';
    if (remote.status === 'deleting') return 'deleting';
  }

  if (firestoreDeletedUids.has(uid)) return 'firestore-deleted';
  if (blockedAfterFailureUids.has(uid)) return 'firestore-failed';

  return 'none';
}

export function acquireAccountDeletionLock(uid: string): boolean {
  if (!uid || !SAFE_UID_PATTERN.test(uid) || activeDeletionUid !== null) {
    return false;
  }
  const effective = getEffectiveCrossTabDeletionStatus(uid);
  // Prevent another tab from running duplicate deletion while this or another tab is actively deleting
  // or already completed Auth deletion.
  if (effective === 'deleting' || effective === 'deleted') {
    return false;
  }
  activeDeletionUid = uid;
  writeAndBroadcastState(uid, 'deleting');
  notifyStateListeners(uid);
  return true;
}

export function releaseAccountDeletionLock(uid: string): void {
  if (activeDeletionUid === uid) {
    activeDeletionUid = null;
    // Restore persisted cross-tab status if partial failure or completion happened;
    // otherwise remove active 'deleting' marker if nothing remains blocked.
    if (completedDeletedUids.has(uid)) {
      writeAndBroadcastState(uid, 'deleted');
    } else if (firestoreDeletedUids.has(uid)) {
      writeAndBroadcastState(uid, 'firestore-deleted');
    } else if (blockedAfterFailureUids.has(uid)) {
      writeAndBroadcastState(uid, 'firestore-failed');
    } else {
      const remote = readRemoteRecordFromStorage(uid);
      if (!remote || remote.status === 'deleting') {
        writeAndBroadcastState(uid, 'cleared');
      }
    }
    notifyStateListeners(uid);
  }
}

export function markAccountFirestoreFailed(uid: string): void {
  if (!uid) return;
  blockedAfterFailureUids.add(uid);
  writeAndBroadcastState(uid, 'firestore-failed');
  notifyStateListeners(uid);
}

export function markAccountFirestoreDeleted(
  uid: string,
  summary?: StoredDeletionSummary
): void {
  if (!uid) return;
  blockedAfterFailureUids.delete(uid);
  firestoreDeletedUids.add(uid);
  if (summary) {
    deletedSummariesByUid.set(uid, summary);
  }
  writeAndBroadcastState(uid, 'firestore-deleted');
  notifyStateListeners(uid);
}

export function markAccountFullyDeleted(uid: string): void {
  if (!uid) return;
  if (activeDeletionUid === uid) {
    activeDeletionUid = null;
  }
  blockedAfterFailureUids.delete(uid);
  firestoreDeletedUids.add(uid);
  completedDeletedUids.set(uid, Date.now());
  deletedSummariesByUid.delete(uid);
  writeAndBroadcastState(uid, 'deleted');
  notifyStateListeners(uid);
}

export function getStoredDeletedSummary(uid: string): StoredDeletionSummary | undefined {
  return deletedSummariesByUid.get(uid);
}

export function clearAccountDeletionBlock(uid: string): void {
  if (activeDeletionUid === uid) {
    activeDeletionUid = null;
  }
  blockedAfterFailureUids.delete(uid);
  firestoreDeletedUids.delete(uid);
  completedDeletedUids.delete(uid);
  deletedSummariesByUid.delete(uid);
  writeAndBroadcastState(uid, 'cleared');
  notifyStateListeners(uid);
}

export function isAccountDeletionInProgress(uid?: string): boolean {
  if (!uid) {
    return activeDeletionUid !== null;
  }
  return getEffectiveCrossTabDeletionStatus(uid) === 'deleting';
}

export function hasAccountFirestoreDeleted(uid: string): boolean {
  if (!uid) return false;
  if (firestoreDeletedUids.has(uid)) return true;
  const effective = getEffectiveCrossTabDeletionStatus(uid);
  return effective === 'firestore-deleted' || effective === 'deleted';
}

export function hasAccountFirestoreFailed(uid: string): boolean {
  if (!uid) return false;
  if (blockedAfterFailureUids.has(uid)) return true;
  return getEffectiveCrossTabDeletionStatus(uid) === 'firestore-failed';
}

export function hasAccountFullyDeleted(uid: string): boolean {
  if (!uid) return false;
  return getEffectiveCrossTabDeletionStatus(uid) === 'deleted';
}

export function isAccountWriteBlocked(uid: string): boolean {
  if (!uid) return false;
  return getEffectiveCrossTabDeletionStatus(uid) !== 'none';
}

export function assertAccountWritesAllowed(uid: string): void {
  if (isAccountWriteBlocked(uid)) {
    throw new AccountDeletionBlockedError();
  }
}

export function simulateDifferentTabForTest(nextTabId?: string): string {
  const prev = currentTabId;
  currentTabId = nextTabId || generateTabId();
  activeDeletionUid = null;
  blockedAfterFailureUids.clear();
  firestoreDeletedUids.clear();
  completedDeletedUids.clear();
  remoteRecordsByUid.clear();
  deletedSummariesByUid.clear();
  if (channelInstance) {
    try {
      channelInstance.close();
    } catch {
      // Ignore
    }
    channelInstance = null;
  }
  listenersAttached = false;
  return prev;
}

export function resetAllAccountDeletionGuardsForTest(): void {
  const storage = getStorage();
  if (storage) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(STORAGE_KEY_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const k of keysToRemove) {
        storage.removeItem(k);
      }
    } catch {
      // Ignore
    }
  }
  activeDeletionUid = null;
  blockedAfterFailureUids.clear();
  firestoreDeletedUids.clear();
  completedDeletedUids.clear();
  remoteRecordsByUid.clear();
  deletedSummariesByUid.clear();
  stateListeners.clear();
  if (channelInstance) {
    try {
      channelInstance.close();
    } catch {
      // Ignore
    }
    channelInstance = null;
  }
  listenersAttached = false;
  currentTabId = generateTabId();
}
