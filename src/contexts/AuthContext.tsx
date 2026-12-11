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
  getAdditionalUserInfo,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
  type UserCredential,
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
  tokenEmailVerified?: boolean;
  tokenSignInProvider?: string | null;
  additionalProviderId?: string | null;
  additionalProfileEmailVerified?: boolean;
}

export interface GoogleVerificationContext {
  signInProvider?: string | null;
  tokenEmailVerified?: boolean;
  additionalProviderId?: string | null;
  additionalProfileEmailVerified?: boolean;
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
  ensureGuestSession: (options?: { recoverIfNeeded?: boolean }) => Promise<boolean>;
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

export function isVerifiedGoogleAccountUser(
  firebaseUser: Pick<User, 'isAnonymous' | 'emailVerified' | 'providerData'> | null | undefined,
  context?: GoogleVerificationContext | null
): boolean {
  if (!firebaseUser || firebaseUser.isAnonymous) {
    return false;
  }
  if (context?.signInProvider === 'anonymous') {
    return false;
  }
  if (!hasGoogleProviderInfo(firebaseUser)) {
    return false;
  }

  // Backend studySecurity.ts and firestore.rules require decoded.email_verified === true
  // for all non-anonymous sessions. Never accept a user whose active ID token explicitly
  // reports email_verified === false even if cached User or OIDC metadata differs.
  if (context?.tokenEmailVerified === false) {
    return false;
  }

  // Never bypass email verification when the active sign-in provider is Email/Password.
  if (context?.signInProvider === 'password') {
    return Boolean(firebaseUser.emailVerified || context.tokenEmailVerified === true);
  }

  if (firebaseUser.emailVerified || context?.tokenEmailVerified === true) {
    return true;
  }

  // Firebase User.emailVerified can be false on some Google-authenticated accounts
  // (e.g., linked/multi-provider or accounts:lookup responses). Trust Google sign-in
  // only when the signed Firebase token or Google OIDC profile confirms google.com
  // and neither the ID token nor Google OIDC marked email_verified as false.
  if (
    context?.additionalProviderId === 'google.com' &&
    context?.additionalProfileEmailVerified === true
  ) {
    return true;
  }

  if (
    context?.signInProvider === 'google.com' &&
    context?.additionalProfileEmailVerified !== false
  ) {
    return true;
  }

  return false;
}

export function pickSettledPopupUser<
  TUser extends Pick<User, 'uid' | 'isAnonymous'>
>(currentUser: TUser | null | undefined, candidateUser: TUser): TUser {
  if (currentUser && !currentUser.isAnonymous && currentUser.uid === candidateUser.uid) {
    return currentUser;
  }
  return candidateUser;
}

function toAuthSnapshot(
  firebaseUser: User | null,
  context?: GoogleVerificationContext | null
): AuthSnapshot | null {
  if (!firebaseUser) return null;
  return {
    uid: firebaseUser.uid,
    isAnonymous: Boolean(firebaseUser.isAnonymous),
    emailVerified: Boolean(firebaseUser.emailVerified),
    hasGoogleProvider: hasGoogleProviderInfo(firebaseUser),
    ...(context?.tokenEmailVerified !== undefined
      ? { tokenEmailVerified: context.tokenEmailVerified }
      : {}),
    ...(context?.signInProvider !== undefined
      ? { tokenSignInProvider: context.signInProvider }
      : {}),
    ...(context?.additionalProviderId !== undefined
      ? { additionalProviderId: context.additionalProviderId }
      : {}),
    ...(context?.additionalProfileEmailVerified !== undefined
      ? { additionalProfileEmailVerified: context.additionalProfileEmailVerified }
      : {}),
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
  verificationContext?: GoogleVerificationContext | null;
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

  if (!isVerifiedGoogleAccountUser(deps.resultUser, deps.verificationContext)) {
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
  const isRecoveringGuestRef = useRef(false);
  const profileSyncInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const verificationContextByUidRef = useRef<Map<string, GoogleVerificationContext>>(new Map());
  const redirectResolvedRef = useRef(false);
  const deletionGuardActiveRef = useRef(false);
  const activeUidRef = useRef<string | null>(null);
  const hydrationNonceRef = useRef(0);
  const latestLanguageRef = useRef<LanguageCode>(language);
  const latestLearningModeRef = useRef<LearningModeId>(learningMode);

  useEffect(() => {
    latestLanguageRef.current = language;
    latestLearningModeRef.current = learningMode;
  }, [language, learningMode]);

  const isGuest = Boolean(authSnapshot?.isAnonymous);
  const isGoogleUser = Boolean(
    authSnapshot &&
      isVerifiedGoogleAccountUser(
        {
          isAnonymous: authSnapshot.isAnonymous,
          emailVerified: authSnapshot.emailVerified,
          providerData: authSnapshot.hasGoogleProvider
            ? ([{ providerId: 'google.com' }] as User['providerData'])
            : ([] as User['providerData']),
        },
        {
          signInProvider: authSnapshot.tokenSignInProvider,
          tokenEmailVerified: authSnapshot.tokenEmailVerified,
          additionalProviderId: authSnapshot.additionalProviderId,
          additionalProfileEmailVerified: authSnapshot.additionalProfileEmailVerified,
        }
      )
  );
  const isDeletionGuardActive =
    accountDeletionStatus === 'reauthenticating' ||
    accountDeletionStatus === 'deleting-data' ||
    accountDeletionStatus === 'deleting-auth' ||
    accountDeletionStatus === 'firestore-error' ||
    accountDeletionStatus === 'partial-auth-error' ||
    (authSnapshot ? isAccountWriteBlocked(authSnapshot.uid) : false);

  const inspectGoogleVerificationContext = useCallback(
    async (
      targetUser: User,
      credentialResult?: UserCredential | null,
      forceTokenRefresh = false
    ): Promise<GoogleVerificationContext> => {
      const existing = verificationContextByUidRef.current.get(targetUser.uid);
      const additionalInfo = credentialResult
        ? getAdditionalUserInfo(credentialResult)
        : null;
      const additionalProfile =
        additionalInfo?.profile && typeof additionalInfo.profile === 'object'
          ? (additionalInfo.profile as Record<string, unknown>)
          : null;
      const additionalProfileEmailVerified =
        typeof additionalProfile?.email_verified === 'boolean'
          ? additionalProfile.email_verified
          : existing?.additionalProfileEmailVerified;

      const tokenResult = await targetUser
        .getIdTokenResult(forceTokenRefresh)
        .catch(() =>
          forceTokenRefresh ? targetUser.getIdTokenResult(false).catch(() => null) : null
        );
      const firebaseClaims =
        tokenResult?.claims?.firebase && typeof tokenResult.claims.firebase === 'object'
          ? (tokenResult.claims.firebase as Record<string, unknown>)
          : null;
      const tokenSignInProvider =
        typeof tokenResult?.signInProvider === 'string'
          ? tokenResult.signInProvider
          : typeof firebaseClaims?.sign_in_provider === 'string'
            ? firebaseClaims.sign_in_provider
            : existing?.signInProvider ?? null;
      // When a Firebase ID token result is present, require exact boolean equality with true
      // (matching server studySecurity.ts decoded.email_verified !== true and firestore.rules).
      const tokenEmailVerified = tokenResult
        ? tokenResult.claims?.email_verified === true
        : existing?.tokenEmailVerified;
      const additionalProviderId =
        additionalInfo?.providerId ??
        credentialResult?.providerId ??
        existing?.additionalProviderId ??
        null;

      const nextContext: GoogleVerificationContext = {
        signInProvider: tokenSignInProvider,
        tokenEmailVerified,
        additionalProviderId,
        additionalProfileEmailVerified,
      };
      verificationContextByUidRef.current.set(targetUser.uid, nextContext);
      return nextContext;
    },
    []
  );

  const syncUserProfileOnce = useCallback(
    (
      targetUser: User,
      prefLang: LanguageCode,
      prefMode: LearningModeId,
      trustedGoogleSession?: boolean
    ): Promise<void> => {
      const existing = profileSyncInFlightRef.current.get(targetUser.uid);
      if (existing) {
        return existing;
      }
      const isTrusted =
        trustedGoogleSession ??
        isVerifiedGoogleAccountUser(
          targetUser,
          verificationContextByUidRef.current.get(targetUser.uid)
        );
      const promise = ensureUserProfile(targetUser, prefLang, prefMode, undefined, {
        trustedGoogleSession: isTrusted,
      }).finally(() => {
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
      const hydrationNonce = ++hydrationNonceRef.current;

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

      const cachedContext = verificationContextByUidRef.current.get(firebaseUser.uid) ?? null;
      const needsGoogleTokenHydration =
        !firebaseUser.isAnonymous &&
        hasGoogleProviderInfo(firebaseUser) &&
        cachedContext?.tokenEmailVerified !== true;

      activeUidRef.current = firebaseUser.uid;
      setUser(firebaseUser);
      setAuthSnapshot(toAuthSnapshot(firebaseUser, cachedContext));
      if (markAuthReady && !needsGoogleTokenHydration) {
        setAuthReady(true);
      }
      syncDeletionStateForUid(firebaseUser.uid);

      const verifiedGoogleNow = isVerifiedGoogleAccountUser(firebaseUser, cachedContext);

      if (
        firebaseUser.isAnonymous ||
        !verifiedGoogleNow ||
        deletionGuardActiveRef.current ||
        isAccountWriteBlocked(firebaseUser.uid)
      ) {
        setProfileReady(false);
      }

      if (needsGoogleTokenHydration) {
        void (async () => {
          try {
            await firebaseUser.reload?.().catch(() => undefined);
            const resolvedCtx = await inspectGoogleVerificationContext(firebaseUser, null, true);
            if (
              !mounted ||
              hydrationNonceRef.current !== hydrationNonce ||
              activeUidRef.current !== firebaseUser.uid
            ) {
              return;
            }
            setAuthSnapshot(toAuthSnapshot(firebaseUser, resolvedCtx));
            if (
              !isVerifiedGoogleAccountUser(firebaseUser, resolvedCtx) &&
              !isSigningInRef.current &&
              !signInInFlightRef.current &&
              !isAccountDeletionInProgress()
            ) {
              console.warn(
                '[StudyMate Auth] Restored non-anonymous session lacked verified token claim; signing out.'
              );
              verificationContextByUidRef.current.delete(firebaseUser.uid);
              activeUidRef.current = null;
              setProfileReady(false);
              setUser(null);
              setAuthSnapshot(null);
              setAuthError(
                'Your Google account email is not verified. Please use a verified Google account or continue in Guest Mode.'
              );
              void signOut(auth).catch(() => undefined);
            }
          } finally {
            if (
              mounted &&
              markAuthReady &&
              hydrationNonceRef.current === hydrationNonce
            ) {
              setAuthReady(true);
            }
          }
        })();
      }
      return true;
    };

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (!mounted) return;

      if (firebaseUser) {
        // While signInWithPopup is resolving reload() + getIdTokenResult(true), avoid mid-flight
        // snapshot flicker or starting background token hydration that races signInWithGoogle.
        if (isSigningInRef.current) {
          return;
        }
        applySignedInUserState(firebaseUser, redirectResolvedRef.current);
        return;
      }

      if (isSigningInRef.current || signInInFlightRef.current || isRecoveringGuestRef.current) {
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
        const settledOutcomeUser = pickSettledPopupUser(auth.currentUser, outcome.user);
        const outcomeVerificationCtx = await inspectGoogleVerificationContext(
          settledOutcomeUser,
          null,
          true
        );
        if (!mounted) return;
        setAuthError(null);
        setRedirectAuthErrorPending(false);
        const allowed = applySignedInUserState(settledOutcomeUser, true);
        if (!allowed) {
          return;
        }
        try {
          await completeGoogleSignInWithGuard({
            resultUser: settledOutcomeUser,
            verificationContext: outcomeVerificationCtx,
            prefLang: latestLanguageRef.current,
            prefMode: latestLearningModeRef.current,
            isDeletionGuardActive: () =>
              deletionGuardActiveRef.current || isAccountDeletionInProgress(),
            syncDeletionState: syncDeletionStateForUid,
            ensureProfile: (u, lang, mode) =>
              syncUserProfileOnce(
                u as User,
                lang,
                mode,
                isVerifiedGoogleAccountUser(u, outcomeVerificationCtx)
              ),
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
                verificationContextByUidRef.current.delete(settledOutcomeUser.uid);
                activeUidRef.current = null;
                setProfileReady(false);
                setUser(null);
                setAuthSnapshot(null);
                setAuthError(reason);
                setRedirectAuthErrorPending(true);
                void signOut(auth).catch(() => undefined);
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
  }, [
    inspectGoogleVerificationContext,
    startAnonymousSession,
    syncDeletionStateForUid,
    syncUserProfileOnce,
  ]);

  useEffect(() => {
    if (
      !authReady ||
      !user ||
      isGuest ||
      !isGoogleUser ||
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
    void syncUserProfileOnce(user, language, learningMode, isGoogleUser)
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
    authSnapshot?.tokenEmailVerified,
    authSnapshot?.tokenSignInProvider,
    language,
    learningMode,
    isDeletionGuardActive,
    syncUserProfileOnce,
  ]);

  const ensureGuestSession = useCallback(
    async (options?: { recoverIfNeeded?: boolean }): Promise<boolean> => {
      if (deletionGuardActiveRef.current || isAccountDeletionInProgress()) {
        return false;
      }
      if (isSigningInRef.current || signInInFlightRef.current) {
        return false;
      }

      const recoverIfNeeded = Boolean(options?.recoverIfNeeded);
      const current = auth.currentUser;
      if (current?.isAnonymous && !recoverIfNeeded) {
        setUser(current);
        setAuthSnapshot(toAuthSnapshot(current));
        setAuthReady(true);
        return true;
      }

      // Keep a valid verified account. Replace only an unverified non-guest
      // session when the user continues with typed Guest Mode use, or rotate a
      // broken/expired anonymous session during controlled guest recovery.
      const cachedContext = current ? verificationContextByUidRef.current.get(current.uid) : null;
      if (
        current &&
        !current.isAnonymous &&
        isVerifiedGoogleAccountUser(current, cachedContext)
      ) {
        return true;
      }

      if (current) {
        isRecoveringGuestRef.current = true;
        try {
          await signOut(auth);
          activeUidRef.current = null;
          if (!recoverIfNeeded) {
            setProfileReady(false);
            setUser(null);
            setAuthSnapshot(null);
          }
          anonInitAttemptedRef.current = true;
          return await startAnonymousSession();
        } catch (err: unknown) {
          const code = getFirebaseAuthErrorCode(err);
          console.error('Could not switch to guest session.', code ? { code } : undefined);
          if (!auth.currentUser) {
            setProfileReady(false);
            setUser(null);
            setAuthSnapshot(null);
          }
          return false;
        } finally {
          isRecoveringGuestRef.current = false;
        }
      }

      anonInitAttemptedRef.current = true;
      return startAnonymousSession();
    },
    [startAnonymousSession]
  );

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

      hydrationNonceRef.current += 1;
      isSigningInRef.current = true;
      setAuthBusy(true);
      setAuthError(null);
      setRedirectAuthErrorPending(false);

      const attemptPromise = (async (): Promise<boolean> => {
        try {
          const current = auth.currentUser;
          const currentCachedCtx = current
            ? verificationContextByUidRef.current.get(current.uid)
            : null;
          let candidateUser: User;
          let popupResult: UserCredential | null = null;

          if (current && isVerifiedGoogleAccountUser(current, currentCachedCtx)) {
            candidateUser = current;
          } else {
            // Always use signInWithPopup as the primary sign-in method inside the user click
            // gesture. Guest-to-Google chat & mastery migration is handled by StudyWorkspace.
            popupResult = await signInWithPopup(auth, googleProvider);
            candidateUser = popupResult.user;
          }

          clearPendingGoogleRedirectSnapshot();

          // Reload user & inspect ID token claims + AdditionalUserInfo without ever trusting a stale anonymous user
          await candidateUser.reload().catch((reloadErr: unknown) => {
            const reloadCode = getFirebaseAuthErrorCode(reloadErr);
            console.warn(
              '[StudyMate Auth] Post-popup user.reload() failed; continuing with popup user.',
              reloadCode ? { code: reloadCode } : undefined
            );
          });

          const settledUser = pickSettledPopupUser(auth.currentUser, candidateUser);
          const verificationContext = await inspectGoogleVerificationContext(
            settledUser,
            popupResult,
            true
          );

          const providerIds = Array.isArray(settledUser.providerData)
            ? settledUser.providerData
                .map((info) => info?.providerId)
                .filter((id): id is string => typeof id === 'string' && id.length > 0)
            : [];

          const missingVerifiedTokenClaim =
            !settledUser.emailVerified && verificationContext.tokenEmailVerified !== true;

          console.info('[StudyMate Auth] Google sign-in settled', {
            matchesCurrentUser: Boolean(
              auth.currentUser && auth.currentUser.uid === candidateUser.uid
            ),
            currentUserIsAnonymous: auth.currentUser?.isAnonymous ?? null,
            settledIsAnonymous: settledUser.isAnonymous,
            userEmailVerified: settledUser.emailVerified,
            providerIds,
            tokenSignInProvider: verificationContext.signInProvider ?? null,
            tokenEmailVerified: verificationContext.tokenEmailVerified ?? null,
            hasVerifiedTokenClaim: verificationContext.tokenEmailVerified === true,
            additionalProviderId: verificationContext.additionalProviderId ?? null,
            additionalProfileEmailVerified:
              verificationContext.additionalProfileEmailVerified ?? null,
          });

          if (!isVerifiedGoogleAccountUser(settledUser, verificationContext) || missingVerifiedTokenClaim) {
            const invalidMessage =
              settledUser.isAnonymous || !hasGoogleProviderInfo(settledUser)
                ? 'Google sign-in did not complete with a Google account. Please tap Sign In with Google again.'
                : 'Your Google account email is not verified. Please use a verified Google account or continue in Guest Mode.';
            console.warn('[StudyMate Auth] Google sign-in rejected after verification check', {
              settledIsAnonymous: settledUser.isAnonymous,
              hasGoogleProvider: hasGoogleProviderInfo(settledUser),
              userEmailVerified: settledUser.emailVerified,
              tokenSignInProvider: verificationContext.signInProvider ?? null,
              tokenEmailVerified: verificationContext.tokenEmailVerified ?? null,
              additionalProfileEmailVerified:
                verificationContext.additionalProfileEmailVerified ?? null,
            });
            verificationContextByUidRef.current.delete(settledUser.uid);
            await signOut(auth).catch(() => undefined);
            activeUidRef.current = null;
            setProfileReady(false);
            setUser(null);
            setAuthSnapshot(null);
            setAuthError(invalidMessage);
            return false;
          }

          activeUidRef.current = settledUser.uid;
          setUser(settledUser);
          setAuthSnapshot(toAuthSnapshot(settledUser, verificationContext));
          setAuthReady(true);

          return await completeGoogleSignInWithGuard({
            resultUser: settledUser,
            verificationContext,
            prefLang,
            prefMode,
            isDeletionGuardActive: () => deletionGuardActiveRef.current || isAccountDeletionInProgress(),
            syncDeletionState: syncDeletionStateForUid,
            ensureProfile: (u, lang, mode) =>
              syncUserProfileOnce(u as User, lang, mode, true),
            onProfileReady: () => setProfileReady(true),
            onBlocked: () => setAuthError(DELETION_BLOCKED_SIGN_IN_MESSAGE),
            onInvalidAccount: (reason) => {
              verificationContextByUidRef.current.delete(settledUser.uid);
              activeUidRef.current = null;
              setProfileReady(false);
              setUser(null);
              setAuthSnapshot(null);
              setAuthError(reason);
              void signOut(auth).catch(() => undefined);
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
          const code = getFirebaseAuthErrorCode(err);
          console.warn('[StudyMate Auth] Google popup sign-in failed', code ? { code } : undefined);
          setAuthError(formatAuthError(err));
          return false;
        } finally {
          isSigningInRef.current = false;
          signInInFlightRef.current = null;
          setAuthBusy(false);
          const finalUser = auth.currentUser;
          if (finalUser && !hasAccountFullyDeleted(finalUser.uid)) {
            const finalCtx = verificationContextByUidRef.current.get(finalUser.uid) ?? null;
            if (
              finalUser.isAnonymous ||
              isVerifiedGoogleAccountUser(finalUser, finalCtx)
            ) {
              activeUidRef.current = finalUser.uid;
              setUser(finalUser);
              setAuthSnapshot(toAuthSnapshot(finalUser, finalCtx));
              setAuthReady(true);
            } else {
              activeUidRef.current = null;
              setProfileReady(false);
              setUser(null);
              setAuthSnapshot(null);
            }
          }
        }
      })();

      signInInFlightRef.current = attemptPromise;
      return attemptPromise;
    },
    [inspectGoogleVerificationContext, syncDeletionStateForUid, syncUserProfileOnce]
  );

  const signOutUser = useCallback(async (): Promise<boolean> => {
    setAuthBusy(true);
    setAuthError(null);
    const activeUid = auth.currentUser?.uid ?? user?.uid ?? null;
    try {
      await signOut(auth);
      hydrationNonceRef.current += 1;
      activeUidRef.current = null;
      anonInitAttemptedRef.current = false;
      verificationContextByUidRef.current.clear();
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
      verificationContextByUidRef.current.clear();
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
