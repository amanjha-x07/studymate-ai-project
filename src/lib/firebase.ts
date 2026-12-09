import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  type Auth,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

function initFirebaseAuth(): Auth {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      return initializeAuth(app, {
        persistence: [
          indexedDBLocalPersistence,
          browserLocalPersistence,
          browserSessionPersistence,
          inMemoryPersistence,
        ],
        popupRedirectResolver: browserPopupRedirectResolver,
      });
    } catch {
      return getAuth(app);
    }
  }
  return getAuth(app);
}

export const auth = initFirebaseAuth();

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface SanitizedFirestoreError extends Error {
  code?: string;
}

function getSafeFirestoreCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const raw = String((error as { code?: unknown }).code || '').trim();
    if (raw && /^[a-z0-9/_-]+$/i.test(raw)) {
      return raw.slice(0, 64);
    }
  }
  return undefined;
}

function mapFirestoreUserMessage(code?: string): string {
  const normalized = (code || '').toLowerCase();
  if (normalized === 'unavailable' || normalized === 'network-request-failed') {
    return 'Cloud storage is temporarily unavailable. Please check your connection and try again.';
  }
  if (normalized === 'permission-denied' || normalized === 'unauthenticated') {
    return 'Unable to access saved study data. Please sign in with a verified Google account and try again.';
  }
  if (normalized === 'resource-exhausted') {
    return 'Cloud storage request limit reached. Please try again later.';
  }
  if (normalized === 'not-found') {
    return 'The requested saved study item could not be found.';
  }
  return 'Unable to sync your study data right now. Please try again.';
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  _path: string | null
): never {
  const code = getSafeFirestoreCode(error);
  console.error('Firestore operation failed:', {
    operationType,
    ...(code ? { code } : {}),
  });

  const wrapped: SanitizedFirestoreError = new Error(mapFirestoreUserMessage(code));
  if (code) {
    wrapped.code = code;
  }
  throw wrapped;
}
