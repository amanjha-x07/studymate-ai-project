import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { FirebaseError } from 'firebase/app';
import {
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import type { LanguageCode, LearningModeId } from '../types/study';
import { ensureUserProfile } from '../lib/chatStorage';
import { auth, googleProvider } from '../lib/firebase';
import {
  formatUserFacingError,
  isNetworkError,
  OFFLINE_ERROR_MESSAGE,
} from '../utils/networkError';

interface AuthSnapshot {
  uid: string;
  isAnonymous: boolean;
  emailVerified: boolean;
}

interface AuthContextValue {
  user: User | null;
  isGuest: boolean;
  isGoogleUser: boolean;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  profileReady: boolean;
  ensureGuestSession: () => Promise<boolean>;
  signInWithGoogle: (language: LanguageCode, learningMode: LearningModeId) => Promise<boolean>;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function toAuthSnapshot(firebaseUser: User | null): AuthSnapshot | null {
  if (!firebaseUser) return null;
  return {
    uid: firebaseUser.uid,
    isAnonymous: Boolean(firebaseUser.isAnonymous),
    emailVerified: Boolean(firebaseUser.emailVerified),
  };
}

function getFirebaseErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code || '');
  }
  return '';
}

function formatAuthError(err: unknown): string {
  const code = getFirebaseErrorCode(err);
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Sign-in window was closed before completing. You can try again or continue in Guest Mode.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the sign-in popup. Please allow popups for this site and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not yet authorized in Firebase Authentication settings.';
  }
  if (code === 'auth/network-request-failed' || isNetworkError(err)) {
    return OFFLINE_ERROR_MESSAGE;
  }
  return formatUserFacingError(err, 'Unable to sign in right now. Please try again.');
}

export const AuthProvider: React.FC<{
  children: React.ReactNode;
  language: LanguageCode;
  learningMode: LearningModeId;
}> = ({ children, language, learningMode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authSnapshot, setAuthSnapshot] = useState<AuthSnapshot | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [profileReady, setProfileReady] = useState(false);

  const anonInitAttemptedRef = useRef(false);
  const anonInitInFlightRef = useRef<Promise<boolean> | null>(null);

  const isGuest = Boolean(authSnapshot?.isAnonymous);
  const isGoogleUser = Boolean(
    authSnapshot && !authSnapshot.isAnonymous && authSnapshot.emailVerified
  );

  const startAnonymousSession = useCallback(async (): Promise<boolean> => {
    if (auth.currentUser) {
      setUser(auth.currentUser);
      setAuthSnapshot(toAuthSnapshot(auth.currentUser));
      setAuthReady(true);
      return true;
    }

    if (anonInitInFlightRef.current) {
      return anonInitInFlightRef.current;
    }

    const promise = signInAnonymously(auth)
      .then((cred) => {
        setUser(cred.user);
        setAuthSnapshot(toAuthSnapshot(cred.user));
        setAuthReady(true);
        return true;
      })
      .catch((err: unknown) => {
        const code = getFirebaseErrorCode(err);
        console.error('Anonymous guest sign-in failed.', code ? { code } : undefined);
        setUser(null);
        setAuthSnapshot(null);
        setAuthReady(true);
        return false;
      })
      .finally(() => {
        anonInitInFlightRef.current = null;
      });

    anonInitInFlightRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (!mounted) return;

      if (firebaseUser) {
        setUser(firebaseUser);
        setAuthSnapshot(toAuthSnapshot(firebaseUser));
        setAuthReady(true);
        if (firebaseUser.isAnonymous || !firebaseUser.emailVerified) {
          setProfileReady(false);
        }
        return;
      }

      setProfileReady(false);

      if (!anonInitAttemptedRef.current) {
        anonInitAttemptedRef.current = true;
        void startAnonymousSession();
      } else if (!anonInitInFlightRef.current) {
        setUser(null);
        setAuthSnapshot(null);
        setAuthReady(true);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [startAnonymousSession]);

  useEffect(() => {
    if (!authReady || !user || isGuest || !user.emailVerified) {
      setProfileReady(false);
      return;
    }

    let cancelled = false;
    void ensureUserProfile(user, language, learningMode)
      .then(() => {
        if (!cancelled) setProfileReady(true);
      })
      .catch((err: unknown) => {
        const code = getFirebaseErrorCode(err);
        console.error('Failed to sync user profile.', code ? { code } : undefined);
        if (!cancelled) {
          setAuthError('Signed in, but could not sync your profile with Firestore.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user, isGuest, authSnapshot?.emailVerified, language, learningMode]);

  const ensureGuestSession = useCallback(async (): Promise<boolean> => {
    if (auth.currentUser) {
      return true;
    }
    anonInitAttemptedRef.current = true;
    return startAnonymousSession();
  }, [startAnonymousSession]);

  const signInWithGoogle = useCallback(
    async (prefLang: LanguageCode, prefMode: LearningModeId): Promise<boolean> => {
      setAuthBusy(true);
      setAuthError(null);
      try {
        const current = auth.currentUser;
        let resultUser: User;

        if (current && current.isAnonymous) {
          try {
            const linked = await linkWithPopup(current, googleProvider);
            resultUser = linked.user;
          } catch (linkErr: unknown) {
            const code = getFirebaseErrorCode(linkErr);
            if (
              code === 'auth/credential-already-in-use' ||
              code === 'auth/email-already-in-use' ||
              code === 'auth/provider-already-linked'
            ) {
              const credential = GoogleAuthProvider.credentialFromError(linkErr as FirebaseError);
              if (credential) {
                const switched = await signInWithCredential(auth, credential);
                resultUser = switched.user;
              } else {
                const switched = await signInWithPopup(auth, googleProvider);
                resultUser = switched.user;
              }
            } else {
              throw linkErr;
            }
          }
        } else {
          const result = await signInWithPopup(auth, googleProvider);
          resultUser = result.user;
        }

        // Force token refresh so claims reflect upgraded Google provider immediately
        await resultUser.getIdToken(true).catch(() => undefined);

        setUser(resultUser);
        setAuthSnapshot(toAuthSnapshot(resultUser));
        setAuthReady(true);

        if (!resultUser.isAnonymous && resultUser.emailVerified) {
          await ensureUserProfile(resultUser, prefLang, prefMode);
          setProfileReady(true);
        }
        return true;
      } catch (err: unknown) {
        setAuthError(formatAuthError(err));
        return false;
      } finally {
        setAuthBusy(false);
      }
    },
    []
  );

  const signOutUser = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      anonInitAttemptedRef.current = false;
      setProfileReady(false);
      await signOut(auth);
    } catch (err: unknown) {
      setAuthError(formatAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isGuest,
        isGoogleUser,
        authReady,
        authBusy,
        authError,
        profileReady,
        ensureGuestSession,
        signInWithGoogle,
        signOutUser,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
