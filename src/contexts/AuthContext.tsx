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
  deleteUser,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import type { LanguageCode, LearningModeId } from '../types/study';
import {
  AccountDeletionBlockedError,
  clearAccountDeletionBlock,
  deleteAllUserFirestoreData,
  executeSafeAccountDeletion,
  getEffectiveCrossTabDeletionStatus,
  hasAccountFirestoreDeleted,
  hasAccountFirestoreFailed,
  hasAccountFullyDeleted,
  isAccountDeletionInProgress,
  isAccountWriteBlocked,
  subscribeAccountDeletionState,
  type AccountDeletionOutcome,
} from '../lib/accountDataDeletion';
import { clearGuestConceptMastery } from '../lib/adaptiveEngine';
import { ensureUserProfile } from '../lib/chatStorage';
import { auth, googleProvider } from '../lib/firebase';
import {
  clearPendingGoogleRedirectSnapshot,
  getFirebaseAuthErrorCode,
  isLinkConflictErrorCode,
  isMissingInitialStateError,
  resolveGoogleRedirectOutcome,
} from '../lib/googleAuthRedirect';
import {
  formatUserFacingError,
  isNetworkError,
  OFFLINE_ERROR_MESSAGE,
} from '../utils/networkError';

export type AccountDeletionStatus =
  | 'idle'
  | 'reauthenticating'
  | 'deleting-data'
  | 'deleting-auth'
  | 'reauth-error'
  | 'firestore-error'
  | 'partial-auth-error';

interface AuthSnapshot {
  uid: string;
  isAnonymous: boolean;
  emailVerified: boolean;
  hasGoogleProvider: boolean;
}

interface AuthContextValue {
  user: User | null;
  isGuest: boolean;
  isGoogleUser: boolean;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  redirectAuthErrorPending: boolean;
  profileReady: boolean;
  accountDeletionStatus: AccountDeletionStatus;
  accountDeletionError: string | null;
  isDeletionGuardActive: boolean;
  ensureGuestSession: () => Promise<boolean>;
  signInWithGoogle: (language: LanguageCode, learningMode: LearningModeId) => Promise<boolean>;
  signOutUser: () => Promise<boolean>;
  deleteGoogleAccount: () => Promise<AccountDeletionOutcome>;
  clearAuthError: () => void;
  consumeRedirectAuthErrorPending: () => void;
  clearAccountDeletionError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function hasGoogleProviderInfo(
  firebaseUser: Pick<User, 'providerData'> | null | undefined
): boolean {
  return Boolean(
    firebaseUser &&
      Array.isArray(firebaseUser.providerData) &&
      firebaseUser.providerData.some((info) => info?.providerId === 'google.com')
  );
}

function isVerifiedGoogleAccountUser(
  firebaseUser: Pick<User, 'isAnonymous' | 'emailVerified' | 'providerData'> | null | undefined
): boolean {
  return Boolean(
    firebaseUser &&
      !firebaseUser.isAnonymous &&
      firebaseUser.emailVerified &&
      hasGoogleProviderInfo(firebaseUser)
  );
}

function toAuthSnapshot(firebaseUser: User | null): AuthSnapshot | null {
  if (!firebaseUser) return null;
  return {
    uid: firebaseUser.uid,
    isAnonymous: Boolean(firebaseUser.isAnonymous),
    emailVerified: Boolean(firebaseUser.emailVerified),
    hasGoogleProvider: hasGoogleProviderInfo(firebaseUser),
  };
}

function formatAuthError(
  err: unknown,
  fallbackMessage = 'Unable to sign in right now. Please try again.'
): string {
  const code = getFirebaseAuthErrorCode(err);
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Sign-in window was closed before completing. You can try again or continue in Guest Mode.';
  }
  if (code === 'auth/redirect-cancelled-by-user') {
    return 'Google sign-in was cancelled before completing. You can try again or continue in Guest Mode.';
  }
  if (code === 'auth/redirect-operation-pending') {
    return 'A Google sign-in attempt is already in progress. Please wait a moment and try again.';
  }
  if (isMissingInitialStateError(err)) {
    return 'Browser storage blocked the redirect sign-in state. Please tap Sign In with Google again to sign in directly, or continue in Guest Mode.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the Google sign-in popup. Please allow popups for this site and tap Sign In with Google again, or continue in Guest Mode.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not yet authorized in Firebase Authentication settings.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Google Sign-In is not enabled in Firebase Authentication settings.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'Google sign-in popup is not supported in this browser environment. Please open StudyMate AI in Chrome, Safari, or another standard browser, or continue in Guest Mode.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'An account already exists with this email using a different sign-in method.';
  }
  if (code === 'auth/user-disabled') {
    return 'This Google account has been disabled. You can continue in Guest Mode or try another account.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/user-token-expired') {
    return 'Your Google sign-in session expired or could not be verified. Please tap Sign In with Google again.';
  }
  if (code === 'auth/web-storage-unsupported') {
    return 'Browser storage is blocked or disabled, preventing Google sign-in. Please allow site storage/cookies and try again.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many sign-in attempts. Please wait a moment and try again.';
  }
  if (code === 'auth/internal-error') {
    return 'Google authentication encountered a temporary internal error. Please try again.';
  }
  if (isLinkConflictErrorCode(code)) {
    return 'That Google account is already linked to an existing account. Please try signing in again.';
  }
  if (code === 'auth/network-request-failed' || isNetworkError(err)) {
    return OFFLINE_ERROR_MESSAGE;
  }
  const safeFallback = code ? `${fallbackMessage} (${code})` : fallbackMessage;
  return formatUserFacingError(err, safeFallback);
}

const DELETION_BLOCKED_SIGN_IN_MESSAGE =
  'Account deletion is in progress or incomplete for this account. Open Study Preferences to finish deletion or sign out.';

export interface GoogleSignInCompletionDeps {
  resultUser: Pick<User, 'uid' | 'isAnonymous' | 'emailVerified' | 'providerData'>;
  prefLang: LanguageCode;
  prefMode: LearningModeId;
  isDeletionGuardActive: () => boolean;
  isUidBlocked?: (uid: string) => boolean;
  syncDeletionState: (uid: string) => void;
  ensureProfile: (
    user: Pick<User, 'uid' | 'isAnonymous' | 'emailVerified' | 'providerData'>,
    prefLang: LanguageCode,
    prefMode: LearningModeId
  ) => Promise<void>;
  onProfileReady: () => void;
  onBlocked: () => void;
  onInvalidAccount?: (reason: string) => void;
}

export async function completeGoogleSignInWithGuard(
  deps: GoogleSignInCompletionDeps
): Promise<boolean> {
  const checkBlocked = deps.isUidBlocked ?? isAccountWriteBlocked;
  const uid = deps.resultUser.uid;
  if (deps.isDeletionGuardActive() || checkBlocked(uid)) {
    deps.syncDeletionState(uid);
    deps.onBlocked();
    return false;
  }

  const hasGoogle = hasGoogleProviderInfo(deps.resultUser);
  if (deps.resultUser.isAnonymous || !hasGoogle) {
    deps.onInvalidAccount?.(
      'Google sign-in did not return a Google account session. Please tap Sign In with Google again.'
    );
    return false;
  }

  if (!deps.resultUser.emailVerified) {
    deps.onInvalidAccount?.(
      'Your Google account email is not verified. Please use a verified Google account or continue in Guest Mode.'
    );
    return false;
  }

  try {
    await deps.ensureProfile(deps.resultUser, deps.prefLang, deps.prefMode);
  } catch (err: unknown) {
    if (err instanceof AccountDeletionBlockedError) {
      deps.syncDeletionState(uid);
      deps.onBlocked();
      return false;
    }
    throw err;
  }
  if (deps.isDeletionGuardActive() || checkBlocked(uid)) {
    deps.syncDeletionState(uid);
    deps.onBlocked();
    return false;
  }
  deps.onProfileReady();

  return true;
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
  const [redirectAuthErrorPending, setRedirectAuthErrorPending] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [accountDeletionStatus, setAccountDeletionStatus] =
    useState<AccountDeletionStatus>('idle');
  const [accountDeletionError, setAccountDeletionError] = useState<string | null>(null);
  const [, setCrossTabSyncTick] = useState(0);

  const anonInitAttemptedRef = useRef(false);
  const anonInitInFlightRef = useRef<Promise<boolean> | null>(null);
  const signInInFlightRef = useRef<Promise<boolean> | null>(null);
  const isSigningInRef = useRef(false);
  const profileSyncInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const redirectResolvedRef = useRef(false);
  const deletionGuardActiveRef = useRef(false);
  const activeUidRef = useRef<string | null>(null);
  const latestLanguageRef = useRef<LanguageCode>(language);
  const latestLearningModeRef = useRef<LearningModeId>(learningMode);

  useEffect(() => {
    latestLanguageRef.current = language;
    latestLearningModeRef.current = learningMode;
  }, [language, learningMode]);

  const isGuest = Boolean(authSnapshot?.isAnonymous);
  const isGoogleUser = Boolean(
    authSnapshot &&
      !authSnapshot.isAnonymous &&
      authSnapshot.emailVerified &&
      authSnapshot.hasGoogleProvider
  );
  const isDeletionGuardActive =
    accountDeletionStatus === 'reauthenticating' ||
    accountDeletionStatus === 'deleting-data' ||
    accountDeletionStatus === 'deleting-auth' ||
    accountDeletionStatus === 'firestore-error' ||
    accountDeletionStatus === 'partial-auth-error' ||
    (authSnapshot ? isAccountWriteBlocked(authSnapshot.uid) : false);

  const syncUserProfileOnce = useCallback(
    (targetUser: User, prefLang: LanguageCode, prefMode: LearningModeId): Promise<void> => {
      const existing = profileSyncInFlightRef.current.get(targetUser.uid);
      if (existing) {
        return existing;
      }
      const promise = ensureUserProfile(targetUser, prefLang, prefMode).finally(() => {
        profileSyncInFlightRef.current.delete(targetUser.uid);
      });
      profileSyncInFlightRef.current.set(targetUser.uid, promise);
      return promise;
    },
    []
  );

  const startAnonymousSession = useCallback(async (): Promise<boolean> => {
    if (isSigningInRef.current || signInInFlightRef.current) {
      return false;
    }

    if (auth.currentUser) {
      if (hasAccountFullyDeleted(auth.currentUser.uid)) {
        return false;
      }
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
        if (
          isSigningInRef.current ||
          signInInFlightRef.current ||
          (auth.currentUser && !auth.currentUser.isAnonymous)
        ) {
          return true;
        }
        activeUidRef.current = cred.user.uid;
        setUser(cred.user);
        setAuthSnapshot(toAuthSnapshot(cred.user));
        setAuthReady(true);
        return true;
      })
      .catch((err: unknown) => {
        const code = getFirebaseAuthErrorCode(err);
        console.error('Anonymous guest sign-in failed.', code ? { code } : undefined);
        if (!isSigningInRef.current && !auth.currentUser) {
          setUser(null);
          setAuthSnapshot(null);
          setAuthReady(true);
        }
        return false;
      })
      .finally(() => {
        anonInitInFlightRef.current = null;
      });

    anonInitInFlightRef.current = promise;
    return promise;
  }, []);

  const syncDeletionStateForUid = useCallback((targetUid: string) => {
    const effective = getEffectiveCrossTabDeletionStatus(targetUid);
    if (effective === 'deleted') {
      deletionGuardActiveRef.current = true;
      setProfileReady(false);
      setAccountDeletionStatus('idle');
      setAccountDeletionError(null);
      anonInitAttemptedRef.current = false;
      setCrossTabSyncTick((n) => n + 1);
      if (auth.currentUser?.uid === targetUid) {
        setUser(null);
        setAuthSnapshot(null);
        void signOut(auth).catch(() => undefined);
      }
      return;
    }

    if (effective === 'deleting') {
      deletionGuardActiveRef.current = true;
      setProfileReady(false);
      setAccountDeletionStatus((prev) =>
        prev === 'reauthenticating' || prev === 'deleting-auth' ? prev : 'deleting-data'
      );
      setCrossTabSyncTick((n) => n + 1);
      return;
    }

    if (effective === 'firestore-failed') {
      deletionGuardActiveRef.current = true;
      setProfileReady(false);
      setAccountDeletionStatus('firestore-error');
      setAccountDeletionError(
        (prev) =>
          prev ??
          'Cloud data deletion was incomplete in another tab. Syncing is paused until you retry and complete account deletion.'
      );
      setCrossTabSyncTick((n) => n + 1);
      return;
    }

    if (effective === 'firestore-deleted') {
      deletionGuardActiveRef.current = true;
      setProfileReady(false);
      setAccountDeletionStatus('partial-auth-error');
      setAccountDeletionError(
        (prev) =>
          prev ??
          'Your saved study data was deleted from Firestore, but your authentication account still exists. Click Retry Account Deletion to complete removal.'
      );
      setCrossTabSyncTick((n) => n + 1);
      return;
    }

    // Remote state cleared (e.g. another tab cancelled pre-Firestore reauthentication)
    if (!isAccountDeletionInProgress(targetUid)) {
      deletionGuardActiveRef.current = false;
      setAccountDeletionStatus((prev) => {
        if (
          prev === 'deleting-data' ||
          prev === 'firestore-error' ||
          prev === 'partial-auth-error'
        ) {
          setAccountDeletionError(null);
          return 'idle';
        }
        return prev;
      });
      setCrossTabSyncTick((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeAccountDeletionState((changedUid) => {
      if (activeUidRef.current && changedUid === activeUidRef.current) {
        syncDeletionStateForUid(changedUid);
      }
    });
    return unsubscribe;
  }, [syncDeletionStateForUid]);

  useEffect(() => {
    let mounted = true;
    redirectResolvedRef.current = false;

    const applySignedInUserState = (firebaseUser: User, markAuthReady: boolean) => {
      if (hasAccountFullyDeleted(firebaseUser.uid)) {
        activeUidRef.current = null;
        deletionGuardActiveRef.current = true;
        setProfileReady(false);
        setUser(null);
        setAuthSnapshot(null);
        if (markAuthReady) {
          setAuthReady(true);
        }
        anonInitAttemptedRef.current = false;
        void signOut(auth).catch(() => undefined);
        return false;
      }

      activeUidRef.current = firebaseUser.uid;
      setUser(firebaseUser);
      setAuthSnapshot(toAuthSnapshot(firebaseUser));
      if (markAuthReady) {
        setAuthReady(true);
      }
      syncDeletionStateForUid(firebaseUser.uid);

      if (
        firebaseUser.isAnonymous ||
        !firebaseUser.emailVerified ||
        deletionGuardActiveRef.current ||
        isAccountWriteBlocked(firebaseUser.uid)
      ) {
        setProfileReady(false);
      }
      return true;
    };

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (!mounted) return;

      if (firebaseUser) {
        if (isSigningInRef.current && firebaseUser.isAnonymous) {
          return;
        }
        applySignedInUserState(firebaseUser, redirectResolvedRef.current);
        return;
      }

      if (isSigningInRef.current || signInInFlightRef.current) {
        return;
      }

      activeUidRef.current = null;
      if (!isAccountDeletionInProgress()) {
        deletionGuardActiveRef.current = false;
      }
      setProfileReady(false);

      if (!redirectResolvedRef.current) {
        return;
      }

      if (!anonInitAttemptedRef.current) {
        anonInitAttemptedRef.current = true;
        void startAnonymousSession();
      } else if (!anonInitInFlightRef.current) {
        setUser(null);
        setAuthSnapshot(null);
        setAuthReady(true);
      }
    });

    void (async () => {
      if (typeof auth.authStateReady === 'function') {
        await auth.authStateReady().catch(() => undefined);
      }
      if (!mounted) return;

      const outcome = await resolveGoogleRedirectOutcome({
        getRedirectResult: () => getRedirectResult(auth),
        getCredentialFromError: (err) =>
          GoogleAuthProvider.credentialFromError(err as FirebaseError),
        signInWithCredential: (credential) => signInWithCredential(auth, credential),
        refreshIdToken: async (u) => {
          await u.reload?.().catch(() => undefined);
          await u.getIdToken(true).catch(() => undefined);
        },
      });

      if (!mounted) return;

      if (outcome.status === 'redirecting') {
        return;
      }

      redirectResolvedRef.current = true;

      if (outcome.status === 'signed-in') {
        const settledOutcomeUser = auth.currentUser ?? outcome.user;
        setAuthError(null);
        setRedirectAuthErrorPending(false);
        const allowed = applySignedInUserState(settledOutcomeUser, true);
        if (!allowed) {
          return;
        }
        try {
          await completeGoogleSignInWithGuard({
            resultUser: settledOutcomeUser,
            prefLang: latestLanguageRef.current,
            prefMode: latestLearningModeRef.current,
            isDeletionGuardActive: () =>
              deletionGuardActiveRef.current || isAccountDeletionInProgress(),
            syncDeletionState: syncDeletionStateForUid,
            ensureProfile: (u, lang, mode) => syncUserProfileOnce(u as User, lang, mode),
            onProfileReady: () => {
              if (mounted) setProfileReady(true);
            },
            onBlocked: () => {
              if (mounted) {
                setAuthError(DELETION_BLOCKED_SIGN_IN_MESSAGE);
                setRedirectAuthErrorPending(true);
              }
            },
            onInvalidAccount: (reason) => {
              if (mounted) {
                setProfileReady(false);
                setAuthError(reason);
                setRedirectAuthErrorPending(true);
              }
            },
          });
        } catch (err: unknown) {
          if (!mounted) return;
          if (err instanceof AccountDeletionBlockedError) {
            syncDeletionStateForUid(settledOutcomeUser.uid);
            setAuthError(DELETION_BLOCKED_SIGN_IN_MESSAGE);
            setRedirectAuthErrorPending(true);
          } else {
            const code = getFirebaseAuthErrorCode(err);
            console.error('Failed to sync profile after redirect sign-in.', code ? { code } : undefined);
            setAuthError('Signed in, but could not sync your profile with Firestore.');
          }
        }
        return;
      }

      if (outcome.status === 'error') {
        if (outcome.error instanceof AccountDeletionBlockedError) {
          const blockedUid = auth.currentUser?.uid ?? activeUidRef.current;
          if (blockedUid) {
            syncDeletionStateForUid(blockedUid);
          }
          setAuthError(DELETION_BLOCKED_SIGN_IN_MESSAGE);
        } else {
          setAuthError(formatAuthError(outcome.error));
        }
        setRedirectAuthErrorPending(true);
      }

      if (isSigningInRef.current || signInInFlightRef.current) {
        return;
      }

      const settledUser = auth.currentUser;
      if (settledUser) {
        applySignedInUserState(settledUser, true);
        return;
      }

      if (!anonInitAttemptedRef.current) {
        anonInitAttemptedRef.current = true;
        void startAnonymousSession();
      } else if (!anonInitInFlightRef.current) {
        setUser(null);
        setAuthSnapshot(null);
        setAuthReady(true);
      }
    })();

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [startAnonymousSession, syncDeletionStateForUid, syncUserProfileOnce]);

  useEffect(() => {
    if (
      !authReady ||
      !user ||
      isGuest ||
      !user.emailVerified ||
      !hasGoogleProviderInfo(user) ||
      isSigningInRef.current ||
      isDeletionGuardActive ||
      deletionGuardActiveRef.current ||
      isAccountWriteBlocked(user.uid)
    ) {
      if (!isGoogleUser || isDeletionGuardActive || deletionGuardActiveRef.current) {
        setProfileReady(false);
      }
      return;
    }

    let cancelled = false;
    void syncUserProfileOnce(user, language, learningMode)
      .then(() => {
        if (!cancelled && !deletionGuardActiveRef.current && !isAccountWriteBlocked(user.uid)) {
          setProfileReady(true);
        }
      })
      .catch((err: unknown) => {
        if (err instanceof AccountDeletionBlockedError || deletionGuardActiveRef.current) {
          return;
        }
        const code = getFirebaseAuthErrorCode(err);
        console.error('Failed to sync user profile.', code ? { code } : undefined);
        if (!cancelled) {
          setAuthError('Signed in, but could not sync your profile with Firestore.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    user,
    isGuest,
    isGoogleUser,
    authSnapshot?.emailVerified,
    authSnapshot?.hasGoogleProvider,
    language,
    learningMode,
    isDeletionGuardActive,
    syncUserProfileOnce,
  ]);

  const ensureGuestSession = useCallback(async (): Promise<boolean> => {
    if (deletionGuardActiveRef.current || isAccountDeletionInProgress()) {
      return false;
    }
    if (isSigningInRef.current || signInInFlightRef.current) {
      return false;
    }

    const current = auth.currentUser;
    if (current?.isAnonymous) {
      setUser(current);
      setAuthSnapshot(toAuthSnapshot(current));
      setAuthReady(true);
      return true;
    }

    // Keep a valid verified account. Replace only an unverified non-guest
    // session when the user explicitly continues with typed Guest Mode use.
    if (current && current.emailVerified) {
      return true;
    }

    if (current) {
      try {
        await signOut(auth);
        activeUidRef.current = null;
        setProfileReady(false);
        setUser(null);
        setAuthSnapshot(null);
      } catch (err: unknown) {
        const code = getFirebaseAuthErrorCode(err);
        console.error('Could not switch to guest session.', code ? { code } : undefined);
        return false;
      }
    }

    anonInitAttemptedRef.current = true;
    return startAnonymousSession();
  }, [startAnonymousSession]);

  const signInWithGoogle = useCallback(
    async (prefLang: LanguageCode, prefMode: LearningModeId): Promise<boolean> => {
      if (signInInFlightRef.current) {
        return signInInFlightRef.current;
      }

      if (
        deletionGuardActiveRef.current ||
        isAccountDeletionInProgress() ||
        (auth.currentUser && isAccountWriteBlocked(auth.currentUser.uid))
      ) {
        setAuthError('Account deletion is pending. Please finish deletion or sign out first.');
        return false;
      }

      isSigningInRef.current = true;
      setAuthBusy(true);
      setAuthError(null);
      setRedirectAuthErrorPending(false);

      const attemptPromise = (async (): Promise<boolean> => {
        try {
          const current = auth.currentUser;
          let candidateUser: User;

          if (current && isVerifiedGoogleAccountUser(current)) {
            candidateUser = current;
          } else {
            // Always use signInWithPopup as the primary sign-in method inside the user click
            // gesture. Guest-to-Google chat & mastery migration is handled by StudyWorkspace.
            const popupResult = await signInWithPopup(auth, googleProvider);
            candidateUser = popupResult.user;
          }

          clearPendingGoogleRedirectSnapshot();

          // Reload user & refresh ID token so emailVerified and providerData are current
          await candidateUser.reload().catch(() => undefined);
          await candidateUser.getIdToken(true).catch(() => undefined);

          const settledUser = auth.currentUser ?? candidateUser;

          if (!isVerifiedGoogleAccountUser(settledUser)) {
            const invalidMessage =
              settledUser.isAnonymous || !hasGoogleProviderInfo(settledUser)
                ? 'Google sign-in did not complete with a Google account. Please tap Sign In with Google again.'
                : 'Your Google account email is not verified. Please use a verified Google account or continue in Guest Mode.';
            setProfileReady(false);
            setAuthError(invalidMessage);
            return false;
          }

          activeUidRef.current = settledUser.uid;
          setUser(settledUser);
          setAuthSnapshot(toAuthSnapshot(settledUser));
          setAuthReady(true);

          return await completeGoogleSignInWithGuard({
            resultUser: settledUser,
            prefLang,
            prefMode,
            isDeletionGuardActive: () => deletionGuardActiveRef.current || isAccountDeletionInProgress(),
            syncDeletionState: syncDeletionStateForUid,
            ensureProfile: (u, lang, mode) => syncUserProfileOnce(u as User, lang, mode),
            onProfileReady: () => setProfileReady(true),
            onBlocked: () => setAuthError(DELETION_BLOCKED_SIGN_IN_MESSAGE),
            onInvalidAccount: (reason) => {
              setProfileReady(false);
              setAuthError(reason);
            },
          });
        } catch (err: unknown) {
          clearPendingGoogleRedirectSnapshot();
          if (err instanceof AccountDeletionBlockedError) {
            const blockedUid = auth.currentUser?.uid ?? activeUidRef.current;
            if (blockedUid) {
              syncDeletionStateForUid(blockedUid);
            }
            setAuthError(DELETION_BLOCKED_SIGN_IN_MESSAGE);
            return false;
          }
          setAuthError(formatAuthError(err));
          return false;
        } finally {
          isSigningInRef.current = false;
          signInInFlightRef.current = null;
          setAuthBusy(false);
          const finalUser = auth.currentUser;
          if (finalUser && !hasAccountFullyDeleted(finalUser.uid)) {
            activeUidRef.current = finalUser.uid;
            setUser(finalUser);
            setAuthSnapshot(toAuthSnapshot(finalUser));
            setAuthReady(true);
          }
        }
      })();

      signInInFlightRef.current = attemptPromise;
      return attemptPromise;
    },
    [syncDeletionStateForUid, syncUserProfileOnce]
  );

  const signOutUser = useCallback(async (): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    const activeUid = auth.currentUser?.uid ?? user?.uid ?? null;
    try {
      await signOut(auth);
      activeUidRef.current = null;
      anonInitAttemptedRef.current = false;
      setProfileReady(false);
      setUser(null);
      setAuthSnapshot(null);
      clearGuestConceptMastery();
      clearPendingGoogleRedirectSnapshot();
      if (
        activeUid &&
        !hasAccountFullyDeleted(activeUid) &&
        !hasAccountFirestoreDeleted(activeUid) &&
        !hasAccountFirestoreFailed(activeUid)
      ) {
        clearAccountDeletionBlock(activeUid);
      }
      deletionGuardActiveRef.current = false;
      setAccountDeletionStatus('idle');
      setAccountDeletionError(null);
      return true;
    } catch (err: unknown) {
      setAuthError(formatAuthError(err, 'Unable to sign out right now. Please try again.'));
      return false;
    } finally {
      setAuthBusy(false);
    }
  }, [user?.uid]);

  const deleteGoogleAccount = useCallback(async (): Promise<AccountDeletionOutcome> => {
    const activeUser = auth.currentUser ?? user;
    const targetUid = activeUser?.uid ?? null;
    const verifiedGoogle = Boolean(
      activeUser && !activeUser.isAnonymous && activeUser.emailVerified && isGoogleUser
    );

    const outcome = await executeSafeAccountDeletion({
      user: activeUser,
      isGoogleUser: verifiedGoogle,
      onBeforeStart: () => {
        deletionGuardActiveRef.current = true;
        setProfileReady(false);
        setAccountDeletionError(null);
      },
      onPhaseChange: (phase) => {
        setAccountDeletionStatus(phase);
      },
      reauthenticate: async (targetUser) => {
        await reauthenticateWithPopup(targetUser, googleProvider);
        await targetUser.getIdToken(true).catch(() => undefined);
      },
      deleteFirestoreData: (uid) => deleteAllUserFirestoreData(uid),
      clearLocalData: () => {
        clearGuestConceptMastery();
      },
      deleteAuthUser: async (targetUser) => {
        anonInitAttemptedRef.current = false;
        await deleteUser(targetUser);
      },
    });

    if (outcome.status === 'already-in-progress') {
      return outcome;
    }

    if (outcome.status === 'deleted') {
      deletionGuardActiveRef.current = false;
      setProfileReady(false);
      setAccountDeletionStatus('idle');
      setAccountDeletionError(null);
      if (!auth.currentUser) {
        activeUidRef.current = null;
        setUser(null);
        setAuthSnapshot(null);
      }
      return outcome;
    }

    if (outcome.status === 'cancelled' || outcome.status === 'reauth-failed') {
      if (targetUid && hasAccountFirestoreDeleted(targetUid)) {
        deletionGuardActiveRef.current = true;
        setProfileReady(false);
        setAccountDeletionStatus('partial-auth-error');
        setAccountDeletionError(outcome.message);
        return outcome;
      }
      if (targetUid && hasAccountFirestoreFailed(targetUid)) {
        deletionGuardActiveRef.current = true;
        setProfileReady(false);
        setAccountDeletionStatus('firestore-error');
        setAccountDeletionError(outcome.message);
        return outcome;
      }
      deletionGuardActiveRef.current = false;
      setAccountDeletionStatus(outcome.status === 'cancelled' ? 'idle' : 'reauth-error');
      setAccountDeletionError(outcome.message);
      return outcome;
    }

    if (outcome.status === 'firestore-failed') {
      deletionGuardActiveRef.current = true;
      setProfileReady(false);
      setAccountDeletionStatus('firestore-error');
      setAccountDeletionError(outcome.message);
      return outcome;
    }

    if (outcome.status === 'auth-failed-after-firestore') {
      deletionGuardActiveRef.current = true;
      setProfileReady(false);
      setAccountDeletionStatus('partial-auth-error');
      setAccountDeletionError(outcome.message);
      return outcome;
    }

    // ineligible
    deletionGuardActiveRef.current = false;
    setAccountDeletionStatus('reauth-error');
    setAccountDeletionError(outcome.message);
    return outcome;
  }, [user, isGoogleUser]);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
    setRedirectAuthErrorPending(false);
  }, []);
  const consumeRedirectAuthErrorPending = useCallback(() => {
    setRedirectAuthErrorPending(false);
  }, []);
  const clearAccountDeletionError = useCallback(() => {
    const activeUid = auth.currentUser?.uid ?? user?.uid ?? null;
    if (
      activeUid &&
      (hasAccountFirestoreDeleted(activeUid) || hasAccountFirestoreFailed(activeUid))
    ) {
      return;
    }
    setAccountDeletionError(null);
    setAccountDeletionStatus((prev) => (prev === 'reauth-error' ? 'idle' : prev));
  }, [user?.uid]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isGuest,
        isGoogleUser,
        authReady,
        authBusy,
        authError,
        redirectAuthErrorPending,
        profileReady,
        accountDeletionStatus,
        accountDeletionError,
        isDeletionGuardActive,
        ensureGuestSession,
        signInWithGoogle,
        signOutUser,
        deleteGoogleAccount,
        clearAuthError,
        consumeRedirectAuthErrorPending,
        clearAccountDeletionError,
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
