import type { AuthCredential, User } from 'firebase/auth';
import type {
  ChatApiMessage,
  ChatMessage,
  ComposerMode,
  ConceptPerformance,
  LanguageCode,
  LearningModeId,
} from '../types/study';

export const PENDING_GOOGLE_REDIRECT_STORAGE_KEY = 'studymate_pending_google_redirect_v1';
export const PENDING_GOOGLE_REDIRECT_TTL_MS = 15 * 60 * 1000;

export interface PendingGoogleRedirectSnapshot {
  version: 1;
  createdAtMs: number;
  sourceUid: string | null;
  wasGuest: boolean;
  fallbackSignInAttempted: boolean;
  language: LanguageCode;
  learningMode: LearningModeId;
  modeOverride: ComposerMode;
  lastTopicContext: string;
  practiceTopic: string | null;
  practiceTopicDraft: string;
  messages: ChatMessage[];
  chatApiHistory: ChatApiMessage[];
  masteryRecords: ConceptPerformance[];
}

function getDefaultSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function isEmbeddedIframe(win?: Pick<Window, 'self' | 'top'> | null): boolean {
  const targetWindow =
    win !== undefined
      ? win
      : typeof window !== 'undefined'
        ? window
        : null;
  if (!targetWindow) {
    return false;
  }
  try {
    return targetWindow.self !== targetWindow.top;
  } catch {
    // Cross-origin access error confirms execution inside an embedded iframe.
    return true;
  }
}

function sanitizeMessagesForRedirectStorage(messages: ChatMessage[]): ChatMessage[] {
  return messages.slice(-100).map((msg) => {
    const { imagePreviewUrl: _preview, imageAttachment: _attachment, ...rest } = msg;
    return {
      ...rest,
      text: typeof msg.text === 'string' ? msg.text.slice(0, 16_000) : '',
    };
  });
}

function sanitizeApiHistoryForRedirectStorage(history: ChatApiMessage[]): ChatApiMessage[] {
  return history.slice(-40).map((entry) => ({
    role: entry.role === 'model' ? 'model' : 'user',
    text: typeof entry.text === 'string' ? entry.text.slice(0, 16_000) : '',
  }));
}

export function savePendingGoogleRedirectSnapshot(
  snapshot: Omit<PendingGoogleRedirectSnapshot, 'version' | 'createdAtMs' | 'fallbackSignInAttempted'> & {
    createdAtMs?: number;
    fallbackSignInAttempted?: boolean;
  },
  storage: Storage | null = getDefaultSessionStorage()
): boolean {
  if (!storage) return false;

  const payload: PendingGoogleRedirectSnapshot = {
    version: 1,
    createdAtMs: snapshot.createdAtMs ?? Date.now(),
    sourceUid: snapshot.sourceUid ?? null,
    wasGuest: Boolean(snapshot.wasGuest),
    fallbackSignInAttempted: Boolean(snapshot.fallbackSignInAttempted),
    language: snapshot.language,
    learningMode: snapshot.learningMode,
    modeOverride: snapshot.modeOverride,
    lastTopicContext: snapshot.lastTopicContext,
    practiceTopic: snapshot.practiceTopic,
    practiceTopicDraft: snapshot.practiceTopicDraft,
    messages: sanitizeMessagesForRedirectStorage(snapshot.messages),
    chatApiHistory: sanitizeApiHistoryForRedirectStorage(snapshot.chatApiHistory),
    masteryRecords: snapshot.masteryRecords.slice(0, 200),
  };

  try {
    storage.setItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    // Fallback compact payload (omit rich card data if sessionStorage is nearly full)
    try {
      const compactPayload: PendingGoogleRedirectSnapshot = {
        ...payload,
        messages: payload.messages.map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text,
          hasImage: m.hasImage,
          imageName: m.imageName,
          featureKind: m.featureKind,
          composerMode: m.composerMode,
          topicLabel: m.topicLabel,
          timestamp: m.timestamp,
        })),
      };
      storage.setItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY, JSON.stringify(compactPayload));
      return true;
    } catch {
      return false;
    }
  }
}

export function loadPendingGoogleRedirectSnapshot(
  storage: Storage | null = getDefaultSessionStorage(),
  nowMs: number = Date.now()
): PendingGoogleRedirectSnapshot | null {
  if (!storage) return null;

  let raw: string | null = null;
  try {
    raw = storage.getItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<PendingGoogleRedirectSnapshot> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      typeof parsed.createdAtMs !== 'number' ||
      !Number.isFinite(parsed.createdAtMs) ||
      nowMs - parsed.createdAtMs > PENDING_GOOGLE_REDIRECT_TTL_MS ||
      parsed.createdAtMs - nowMs > 60_000
    ) {
      clearPendingGoogleRedirectSnapshot(storage);
      return null;
    }

    return {
      version: 1,
      createdAtMs: parsed.createdAtMs,
      sourceUid: typeof parsed.sourceUid === 'string' ? parsed.sourceUid : null,
      wasGuest: Boolean(parsed.wasGuest),
      fallbackSignInAttempted: Boolean(parsed.fallbackSignInAttempted),
      language: typeof parsed.language === 'string' ? parsed.language : 'auto',
      learningMode:
        parsed.learningMode === 'new' ||
        parsed.learningMode === 'revision' ||
        parsed.learningMode === 'step-by-step' ||
        parsed.learningMode === 'adaptive'
          ? parsed.learningMode
          : 'new',
      modeOverride:
        parsed.modeOverride === 'explain' ||
        parsed.modeOverride === 'solve' ||
        parsed.modeOverride === 'notes' ||
        parsed.modeOverride === 'quiz' ||
        parsed.modeOverride === 'practice' ||
        parsed.modeOverride === 'chat'
          ? parsed.modeOverride
          : 'auto',
      lastTopicContext: typeof parsed.lastTopicContext === 'string' ? parsed.lastTopicContext : '',
      practiceTopic: typeof parsed.practiceTopic === 'string' ? parsed.practiceTopic : null,
      practiceTopicDraft:
        typeof parsed.practiceTopicDraft === 'string' ? parsed.practiceTopicDraft : '',
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      chatApiHistory: Array.isArray(parsed.chatApiHistory) ? parsed.chatApiHistory : [],
      masteryRecords: Array.isArray(parsed.masteryRecords) ? parsed.masteryRecords : [],
    };
  } catch {
    clearPendingGoogleRedirectSnapshot(storage);
    return null;
  }
}

export function markPendingGoogleRedirectFallbackAttempted(
  storage: Storage | null = getDefaultSessionStorage(),
  nowMs: number = Date.now()
): boolean {
  const existing = loadPendingGoogleRedirectSnapshot(storage, nowMs);
  if (!existing) {
    if (!storage) return false;
    try {
      const minimal: PendingGoogleRedirectSnapshot = {
        version: 1,
        createdAtMs: nowMs,
        sourceUid: null,
        wasGuest: false,
        fallbackSignInAttempted: true,
        language: 'auto',
        learningMode: 'new',
        modeOverride: 'auto',
        lastTopicContext: '',
        practiceTopic: null,
        practiceTopicDraft: '',
        messages: [],
        chatApiHistory: [],
        masteryRecords: [],
      };
      storage.setItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY, JSON.stringify(minimal));
      return true;
    } catch {
      return false;
    }
  }
  return savePendingGoogleRedirectSnapshot(
    {
      ...existing,
      fallbackSignInAttempted: true,
    },
    storage
  );
}

export function clearPendingGoogleRedirectSnapshot(
  storage: Storage | null = getDefaultSessionStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function isLinkConflictErrorCode(code: string): boolean {
  return (
    code === 'auth/credential-already-in-use' ||
    code === 'auth/email-already-in-use' ||
    code === 'auth/provider-already-linked'
  );
}

export function getFirebaseAuthErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code || '');
  }
  return '';
}

export function isMissingInitialStateError(err: unknown): boolean {
  const code = getFirebaseAuthErrorCode(err);
  if (code === 'auth/missing-initial-state') {
    return true;
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message || '');
    return /missing initial state|sessionStorage is inaccessible/i.test(msg);
  }
  if (typeof err === 'string') {
    return /missing initial state|sessionStorage is inaccessible/i.test(err);
  }
  return false;
}

export interface RedirectResolutionDeps<TUser = User> {
  getRedirectResult: () => Promise<{ user: TUser } | null>;
  getCredentialFromError: (err: unknown) => AuthCredential | null;
  signInWithCredential: (credential: AuthCredential) => Promise<{ user: TUser }>;
  fallbackSignInWithRedirect?: (() => Promise<void>) | null;
  refreshIdToken: (user: TUser) => Promise<void>;
  storage?: Storage | null;
  nowMs?: number;
}

export type RedirectOutcome<TUser = User> =
  | { status: 'none' }
  | { status: 'signed-in'; user: TUser; switchedFromGuestLink: boolean }
  | { status: 'redirecting' }
  | { status: 'error'; error: unknown };

export async function resolveGoogleRedirectOutcome<TUser = User>(
  deps: RedirectResolutionDeps<TUser>
): Promise<RedirectOutcome<TUser>> {
  const storage = deps.storage !== undefined ? deps.storage : getDefaultSessionStorage();
  const pendingSnapshot = loadPendingGoogleRedirectSnapshot(storage, deps.nowMs);
  try {
    const result = await deps.getRedirectResult();
    if (!result || !result.user) {
      return { status: 'none' };
    }
    clearPendingGoogleRedirectSnapshot(storage);
    await deps.refreshIdToken(result.user);
    return {
      status: 'signed-in',
      user: result.user,
      switchedFromGuestLink: false,
    };
  } catch (err: unknown) {
    const code = getFirebaseAuthErrorCode(err);
    if (isLinkConflictErrorCode(code)) {
      const credential = deps.getCredentialFromError(err);
      if (credential) {
        try {
          const switched = await deps.signInWithCredential(credential);
          clearPendingGoogleRedirectSnapshot(storage);
          await deps.refreshIdToken(switched.user);
          return {
            status: 'signed-in',
            user: switched.user,
            switchedFromGuestLink: true,
          };
        } catch (switchErr: unknown) {
          clearPendingGoogleRedirectSnapshot(storage);
          return { status: 'error', error: switchErr };
        }
      }

      if (deps.fallbackSignInWithRedirect && !pendingSnapshot?.fallbackSignInAttempted) {
        markPendingGoogleRedirectFallbackAttempted(storage, deps.nowMs);
        try {
          await deps.fallbackSignInWithRedirect();
          return { status: 'redirecting' };
        } catch (redirectErr: unknown) {
          clearPendingGoogleRedirectSnapshot(storage);
          return { status: 'error', error: redirectErr };
        }
      }
    }

    clearPendingGoogleRedirectSnapshot(storage);
    if (
      !pendingSnapshot &&
      (isMissingInitialStateError(err) || code === 'auth/web-storage-unsupported')
    ) {
      return { status: 'none' };
    }
    return { status: 'error', error: err };
  }
}
