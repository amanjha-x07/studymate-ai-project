import type { User } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import {
  AccountDeletionBlockedError,
  acquireAccountDeletionLock,
  assertAccountWritesAllowed,
  clearAccountDeletionBlock,
  getEffectiveCrossTabDeletionStatus,
  getStoredDeletedSummary,
  hasAccountFirestoreDeleted,
  hasAccountFirestoreFailed,
  hasAccountFullyDeleted,
  isAccountDeletionInProgress,
  isAccountWriteBlocked,
  markAccountFirestoreDeleted,
  markAccountFirestoreFailed,
  markAccountFullyDeleted,
  releaseAccountDeletionLock,
  resetAllAccountDeletionGuardsForTest,
  simulateDifferentTabForTest,
  subscribeAccountDeletionState,
  type CrossTabDeletionStatus,
  type StoredDeletionSummary,
} from './accountDeletionGuard';
import {
  deleteAllUserChats,
  deleteUserProfile,
  FIREBASE_LIMITS,
  type ChatDeletionOptions,
} from './chatStorage';
import {
  deleteAllConceptMastery,
  type MasteryDeletionOptions,
} from './conceptMasteryStorage';
import { formatUserFacingError, isNetworkError, OFFLINE_ERROR_MESSAGE } from '../utils/networkError';

export type AccountFirestoreDeletionSummary = StoredDeletionSummary;
export type { CrossTabDeletionStatus };

export {
  AccountDeletionBlockedError,
  acquireAccountDeletionLock,
  assertAccountWritesAllowed,
  clearAccountDeletionBlock,
  getEffectiveCrossTabDeletionStatus,
  hasAccountFirestoreDeleted,
  hasAccountFirestoreFailed,
  hasAccountFullyDeleted,
  isAccountDeletionInProgress,
  isAccountWriteBlocked,
  markAccountFirestoreDeleted,
  markAccountFirestoreFailed,
  markAccountFullyDeleted,
  releaseAccountDeletionLock,
  resetAllAccountDeletionGuardsForTest,
  simulateDifferentTabForTest,
  subscribeAccountDeletionState,
};

export interface AccountFirestoreDeletionOptions {
  firestoreDb?: Firestore;
  batchSize?: number;
  chatPageSize?: number;
  chatOptions?: ChatDeletionOptions;
  masteryOptions?: MasteryDeletionOptions;
}

export type AccountDeletionPhase =
  | 'reauthenticating'
  | 'deleting-data'
  | 'deleting-auth';

export type AccountDeletionOutcome =
  | { status: 'deleted'; summary: AccountFirestoreDeletionSummary }
  | { status: 'cancelled'; message: string }
  | { status: 'reauth-failed'; code?: string; message: string }
  | { status: 'firestore-failed'; code?: string; message: string }
  | {
      status: 'auth-failed-after-firestore';
      code?: string;
      message: string;
      summary: AccountFirestoreDeletionSummary;
    }
  | { status: 'already-in-progress' }
  | { status: 'ineligible'; message: string };

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code || '');
  }
  return '';
}

function isVerifiedGoogleAccount(user: User | null, isGoogleUserFlag?: boolean): user is User {
  if (!user || !user.uid) return false;
  if (isGoogleUserFlag === false) return false;
  if (user.isAnonymous || !user.emailVerified) return false;
  return (
    Array.isArray(user.providerData) &&
    user.providerData.some((info) => info?.providerId === 'google.com')
  );
}

function formatReauthError(
  err: unknown,
  alreadyDeletedFirestore: boolean,
  hadPriorFirestoreFailure: boolean
): {
  cancelled: boolean;
  code: string;
  message: string;
} {
  const code = getErrorCode(err);
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      cancelled: true,
      code,
      message: alreadyDeletedFirestore
        ? 'Verification popup was closed. Your Firestore study data is already deleted, so click Retry Account Deletion to remove your login account.'
        : hadPriorFirestoreFailure
          ? 'Verification popup was closed. Previous cloud data deletion is incomplete, so syncing remains paused. Click Retry Account Deletion to finish.'
          : 'Verification popup was closed before completing. Your account and saved data were not deleted.',
    };
  }
  if (code === 'auth/user-mismatch') {
    return {
      cancelled: false,
      code,
      message: alreadyDeletedFirestore
        ? 'The Google account chosen did not match your signed-in account. Please select the matching Google account to finish removing your login.'
        : hadPriorFirestoreFailure
          ? 'The Google account chosen did not match your signed-in account. Previous cloud data deletion remains incomplete; select the matching Google account to finish.'
          : 'The Google account chosen did not match the signed-in account. No data was deleted.',
    };
  }
  if (code === 'auth/popup-blocked') {
    return {
      cancelled: false,
      code,
      message: 'Your browser blocked the Google verification popup. Please allow popups for this site and try again.',
    };
  }
  if (code === 'auth/network-request-failed' || isNetworkError(err)) {
    return {
      cancelled: false,
      code: code || 'auth/network-request-failed',
      message: OFFLINE_ERROR_MESSAGE,
    };
  }
  return {
    cancelled: false,
    code,
    message: formatUserFacingError(
      err,
      alreadyDeletedFirestore
        ? 'Could not re-verify with Google. Your Firestore data is already deleted; please retry to finish removing your login.'
        : hadPriorFirestoreFailure
          ? 'Could not re-verify with Google. Previous cloud data deletion remains incomplete; please retry to finish.'
          : 'Could not verify your Google account right now. Your account and data were not deleted.'
    ),
  };
}

function formatAuthDeleteError(err: unknown): { code: string; message: string } {
  const code = getErrorCode(err);
  if (code === 'auth/requires-recent-login') {
    return {
      code,
      message:
        'Your saved chats, concept mastery, and profile were deleted from Firestore, but Firebase Authentication requires a fresh login check before deleting the account. Click Retry Account Deletion to complete removal.',
    };
  }
  if (code === 'auth/network-request-failed' || isNetworkError(err)) {
    return {
      code: code || 'auth/network-request-failed',
      message:
        'Your saved study data was deleted from Firestore, but a network error prevented removing your Firebase Authentication account. Click Retry Account Deletion once reconnected.',
    };
  }
  return {
    code,
    message: formatUserFacingError(
      err,
      'Your saved study data was deleted from Firestore, but your Firebase Authentication account could not be removed yet. Click Retry Account Deletion to finish.'
    ),
  };
}

/**
 * Orchestrates deletion of all user-owned Firestore data in strict rules-safe order:
 * 1. Each chat's messages (paginated, <= 400 per batch), then the parent chat doc
 * 2. All /users/{uid}/conceptMastery documents (paginated, <= 400 per batch)
 * 3. /users/{uid} profile document LAST
 *
 * Intentionally does NOT touch dailyUsage or call Firebase Auth deleteUser().
 * Any Firestore failure propagates immediately so callers never treat partial deletion as complete.
 */
export async function deleteAllUserFirestoreData(
  uid: string,
  options?: AccountFirestoreDeletionOptions
): Promise<AccountFirestoreDeletionSummary> {
  if (
    !uid ||
    uid.length > FIREBASE_LIMITS.maxIdLength ||
    !FIREBASE_LIMITS.idPattern.test(uid)
  ) {
    throw new Error('Invalid user identifier.');
  }

  const sharedChatOptions: ChatDeletionOptions = {
    ...(options?.firestoreDb ? { firestoreDb: options.firestoreDb } : {}),
    ...(options?.batchSize !== undefined ? { batchSize: options.batchSize } : {}),
    ...(options?.chatPageSize !== undefined ? { chatPageSize: options.chatPageSize } : {}),
    ...options?.chatOptions,
  };

  const sharedMasteryOptions: MasteryDeletionOptions = {
    ...(options?.firestoreDb ? { firestoreDb: options.firestoreDb } : {}),
    ...(options?.batchSize !== undefined ? { batchSize: options.batchSize } : {}),
    ...options?.masteryOptions,
  };

  // 1 & 2. Delete every chat's messages before its parent chat document
  const { deletedChats, deletedMessages } = await deleteAllUserChats(uid, sharedChatOptions);

  // 3. Delete all conceptMastery records
  const { deletedRecords: deletedConceptMastery } = await deleteAllConceptMastery(
    uid,
    sharedMasteryOptions
  );

  // 4. Delete the user's profile document strictly LAST
  const deletedProfile = await deleteUserProfile(uid, sharedChatOptions);

  return {
    deletedChats,
    deletedMessages,
    deletedConceptMastery,
    deletedProfile,
  };
}

export interface SafeAccountDeletionParams {
  user: User | null;
  isGoogleUser?: boolean;
  reauthenticate: (user: User) => Promise<void>;
  deleteAuthUser: (user: User) => Promise<void>;
  deleteFirestoreData?: (uid: string) => Promise<AccountFirestoreDeletionSummary>;
  clearLocalData?: () => void;
  onBeforeStart?: (uid: string) => void;
  onPhaseChange?: (phase: AccountDeletionPhase) => void;
}

/**
 * End-to-end self-service account deletion orchestrator for verified Google users:
 * 1. Enforces verified Google user & single-flight duplicate-submission lock
 * 2. Activates write/profile/migration/listener guards
 * 3. Reauthenticates with Google before deleting any data
 * 4. Deletes Firestore data in strict order (messages -> chats -> conceptMastery -> profile)
 * 5. Marks Firestore deleted (so profile/data can never be recreated) and clears local guest mastery
 * 6. Deletes Firebase Auth user strictly AFTER Firestore deletion succeeds
 */
export async function executeSafeAccountDeletion(
  params: SafeAccountDeletionParams
): Promise<AccountDeletionOutcome> {
  const {
    user,
    isGoogleUser,
    reauthenticate,
    deleteAuthUser,
    deleteFirestoreData = (uid: string) => deleteAllUserFirestoreData(uid),
    clearLocalData,
    onBeforeStart,
    onPhaseChange,
  } = params;

  if (!isVerifiedGoogleAccount(user, isGoogleUser)) {
    return {
      status: 'ineligible',
      message: 'Account deletion is only available for verified Google-authenticated accounts.',
    };
  }

  const uid = user.uid;
  if (
    !uid ||
    uid.length > FIREBASE_LIMITS.maxIdLength ||
    !FIREBASE_LIMITS.idPattern.test(uid)
  ) {
    return {
      status: 'ineligible',
      message: 'Invalid user identifier.',
    };
  }

  const alreadyDeletedFirestore = hasAccountFirestoreDeleted(uid);
  const hadPriorFirestoreFailure = hasAccountFirestoreFailed(uid);

  if (!acquireAccountDeletionLock(uid)) {
    return { status: 'already-in-progress' };
  }

  try {
    onBeforeStart?.(uid);

    // 1. Require recent Google reauthentication before modifying/deleting any data
    onPhaseChange?.('reauthenticating');
    try {
      await reauthenticate(user);
    } catch (reauthErr) {
      const formatted = formatReauthError(
        reauthErr,
        alreadyDeletedFirestore,
        hadPriorFirestoreFailure
      );
      if (alreadyDeletedFirestore) {
        const priorSummary = getStoredDeletedSummary(uid) ?? {
          deletedChats: 0,
          deletedMessages: 0,
          deletedConceptMastery: 0,
          deletedProfile: false,
        };
        markAccountFirestoreDeleted(uid, priorSummary);
        return {
          status: 'auth-failed-after-firestore',
          ...(formatted.code ? { code: formatted.code } : {}),
          message: formatted.message,
          summary: priorSummary,
        };
      }

      if (hadPriorFirestoreFailure) {
        markAccountFirestoreFailed(uid);
        return {
          status: 'firestore-failed',
          ...(formatted.code ? { code: formatted.code } : {}),
          message: formatted.message,
        };
      }

      // If no Firestore deletion has ever started for this UID, safely release all write blocks
      clearAccountDeletionBlock(uid);

      return formatted.cancelled
        ? { status: 'cancelled', message: formatted.message }
        : {
            status: 'reauth-failed',
            ...(formatted.code ? { code: formatted.code } : {}),
            message: formatted.message,
          };
    }

    // 2. Delete all user Firestore data in strict order (profile strictly last)
    onPhaseChange?.('deleting-data');
    let summary: AccountFirestoreDeletionSummary;
    try {
      summary = await deleteFirestoreData(uid);
    } catch (firestoreErr) {
      markAccountFirestoreFailed(uid);
      const code = getErrorCode(firestoreErr);
      return {
        status: 'firestore-failed',
        ...(code ? { code } : {}),
        message: formatUserFacingError(
          firestoreErr,
          'Could not delete all saved data from cloud storage. Your login account was not deleted. Please try again.'
        ),
      };
    }

    // Profile & study data are now deleted: permanently block profile/data recreation for this UID
    const prior = getStoredDeletedSummary(uid);
    const combinedSummary = prior
      ? {
          deletedChats: prior.deletedChats + summary.deletedChats,
          deletedMessages: prior.deletedMessages + summary.deletedMessages,
          deletedConceptMastery: prior.deletedConceptMastery + summary.deletedConceptMastery,
          deletedProfile: prior.deletedProfile || summary.deletedProfile,
        }
      : summary;

    markAccountFirestoreDeleted(uid, combinedSummary);

    try {
      clearLocalData?.();
    } catch {
      // Non-fatal local storage clear error
    }

    // 3. Delete Firebase Authentication user strictly AFTER all Firestore deletions succeed
    onPhaseChange?.('deleting-auth');
    try {
      await deleteAuthUser(user);
    } catch (authDeleteErr) {
      const formatted = formatAuthDeleteError(authDeleteErr);
      return {
        status: 'auth-failed-after-firestore',
        ...(formatted.code ? { code: formatted.code } : {}),
        message: formatted.message,
        summary: combinedSummary,
      };
    }

    markAccountFullyDeleted(uid);
    return { status: 'deleted', summary: combinedSummary };
  } finally {
    releaseAccountDeletionLock(uid);
  }
}
