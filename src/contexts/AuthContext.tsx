import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import type { LanguageCode, LearningModeId } from '../types/study';
import { ensureUserProfile } from '../lib/chatStorage';
import { auth, googleProvider } from '../lib/firebase';
import {
  formatUserFacingError,
  isNetworkError,
  OFFLINE_ERROR_MESSAGE,
} from '../utils/networkError';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  profileReady: boolean;
  signInWithGoogle: (language: LanguageCode, learningMode: LearningModeId) => Promise<boolean>;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function formatAuthError(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = String((err as { code?: unknown }).code || '');
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return 'Sign-in window was closed before completing. You can try again or continue as a guest.';
    }
    if (code === 'auth/popup-blocked') {
      return 'Your browser blocked the sign-in popup. Please allow popups for this site and try again.';
    }
    if (code === 'auth/unauthorized-domain') {
      return 'This domain is not yet authorized in Firebase Authentication settings.';
    }
    if (code === 'auth/network-request-failed') {
      return OFFLINE_ERROR_MESSAGE;
    }
  }
  if (isNetworkError(err)) {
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
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [profileReady, setProfileReady] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setProfileReady(false);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authReady || !user) {
      setProfileReady(false);
      return;
    }

    let cancelled = false;
    void ensureUserProfile(user, language, learningMode)
      .then(() => {
        if (!cancelled) setProfileReady(true);
      })
      .catch((err: unknown) => {
        console.error('Failed to sync user profile:', err);
        if (!cancelled) {
          setAuthError('Signed in, but could not sync your profile with Firestore.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user, language, learningMode]);

  const signInWithGoogle = useCallback(
    async (prefLang: LanguageCode, prefMode: LearningModeId): Promise<boolean> => {
      setAuthBusy(true);
      setAuthError(null);
      try {
        const result = await signInWithPopup(auth, googleProvider);
        if (result.user) {
          await ensureUserProfile(result.user, prefLang, prefMode);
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
      await signOut(auth);
      setProfileReady(false);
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
        authReady,
        authBusy,
        authError,
        profileReady,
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
