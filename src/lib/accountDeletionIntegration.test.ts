import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { User } from 'firebase/auth';
import {
  AccountDeletionBlockedError,
  acquireAccountDeletionLock,
  deleteAllUserFirestoreData,
  executeSafeAccountDeletion,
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
  type AccountDeletionPhase,
} from './accountDataDeletion';
import {
  clearGuestConceptMastery,
  createInitialConceptPerformance,
  loadGuestConceptMastery,
  saveGuestConceptMastery,
} from './adaptiveEngine';
import { completeGoogleSignInWithGuard } from '../contexts/AuthContext';
import {
  appendMessageToChat,
  createChatWithMessages,
  deleteChatMessages,
  deleteUserChat,
  ensureUserProfile,
  loadSavedChatWithGuard,
  renameUserChat,
  replaceUserMessageAndTruncateInChat,
  SAFE_DELETE_BATCH_SIZE,
  type ChatDeletionPort,
  type ReplaceMessagePort,
  type UserProfileWritePort,
} from './chatStorage';
import {
  clearTopicConceptMastery,
  deleteSingleConceptMastery,
  saveConceptPerformance,
  type ClearTopicMasteryPort,
  type MasteryDeletionPort,
  type SaveConceptPort,
} from './conceptMasteryStorage';

interface SimStore {
  profiles: Set<string>;
  chats: Map<string, Map<string, Set<string>>>;
  conceptMastery: Map<string, Set<string>>;
  dailyUsage: Map<string, Record<string, number>>;
  log: string[];
}

function makeSimStore(uid: string): SimStore {
  const chatsForUser = new Map<string, Set<string>>();
  chatsForUser.set('chat_1', new Set(['m1', 'm2']));
  chatsForUser.set('chat_2', new Set(['m3']));

  const chatsForOther = new Map<string, Set<string>>();
  chatsForOther.set('other_chat', new Set(['om1']));

  return {
    profiles: new Set([uid, 'otherUser']),
    chats: new Map([
      [uid, chatsForUser],
      ['otherUser', chatsForOther],
    ]),
    conceptMastery: new Map([
      [uid, new Set(['cm_1', 'cm_2'])],
      ['otherUser', new Set(['cm_other'])],
    ]),
    dailyUsage: new Map([
      [`${uid}_2026_11_30`, { explain: 2, solve: 1 }],
    ]),
    log: [],
  };
}

function makePorts(
  store: SimStore,
  hooks?: {
    onDeleteChatDoc?: (chatId: string) => void;
    onDeleteMasteryBatch?: () => void;
  }
): { chatPort: ChatDeletionPort; masteryPort: MasteryDeletionPort } {
  const chatPort: ChatDeletionPort = {
    async listChatIdsPage(uid, pageSize) {
      assert.ok(pageSize >= 1 && pageSize <= SAFE_DELETE_BATCH_SIZE);
      return Array.from(store.chats.get(uid)?.keys() ?? []).slice(0, pageSize);
    },
    async listChatMessageIdsPage(uid, chatId, pageSize) {
      assert.ok(pageSize >= 1 && pageSize <= SAFE_DELETE_BATCH_SIZE);
      return Array.from(store.chats.get(uid)?.get(chatId) ?? []).slice(0, pageSize);
    },
    async deleteChatMessagesBatch(uid, chatId, messageIds) {
      const msgSet = store.chats.get(uid)?.get(chatId);
      assert.ok(msgSet, 'Parent chat must still exist when deleting messages');
      for (const id of messageIds) msgSet.delete(id);
      store.log.push(`deleteMessages:${chatId}:${messageIds.length}`);
    },
    async deleteChatDoc(uid, chatId) {
      hooks?.onDeleteChatDoc?.(chatId);
      const msgSet = store.chats.get(uid)?.get(chatId);
      assert.ok(msgSet && msgSet.size === 0, 'All messages must be deleted before chat');
      store.chats.get(uid)?.delete(chatId);
      store.log.push(`deleteChat:${chatId}`);
    },
    async profileExists(uid) {
      return store.profiles.has(uid);
    },
    async deleteProfileDoc(uid) {
      assert.ok(store.profiles.has(uid), 'Profile must exist before deleteProfileDoc');
      store.profiles.delete(uid);
      store.log.push(`deleteProfile:${uid}`);
    },
  };

  const masteryPort: MasteryDeletionPort = {
    async listMasteryIdsPage(uid, pageSize) {
      return Array.from(store.conceptMastery.get(uid) ?? []).slice(0, pageSize);
    },
    async deleteMasteryBatch(uid, keys) {
      hooks?.onDeleteMasteryBatch?.();
      const set = store.conceptMastery.get(uid);
      if (!set) return;
      for (const k of keys) set.delete(k);
      store.log.push(`deleteMastery:${keys.length}`);
    },
  };

  return { chatPort, masteryPort };
}

function makeFakeUser(overrides?: Partial<User>): User {
  return {
    uid: 'googleUser123',
    email: 'student@example.com',
    displayName: 'Student User',
    isAnonymous: false,
    emailVerified: true,
    providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
    getIdToken: async () => 'fake-token',
    ...overrides,
  } as User;
}

async function assertWriteHelpersBlocked(user: User): Promise<void> {
  const sampleConcept = createInitialConceptPerformance('Algebra', 'Linear Equations', 2);

  await assert.rejects(
    () => ensureUserProfile(user, 'en', 'new'),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () =>
      createChatWithMessages({
        uid: user.uid,
        title: 'Blocked Chat',
        language: 'en',
        learningMode: 'new',
        messages: [{ role: 'user', text: 'Should block' }],
      }),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () =>
      appendMessageToChat({
        uid: user.uid,
        chatId: 'chat_1',
        language: 'en',
        learningMode: 'new',
        nextMessageCount: 2,
        message: { role: 'assistant', text: 'Should block' },
      }),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () =>
      replaceUserMessageAndTruncateInChat({
        uid: user.uid,
        chatId: 'chat_1',
        language: 'en',
        learningMode: 'new',
        editedIndex: 0,
        replacedMessageIds: ['m1'],
        editedMessage: { text: 'Edited while deleting' },
      }),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () => renameUserChat(user.uid, 'chat_1', 'Renamed'),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () => deleteUserChat(user.uid, 'chat_1'),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () => saveConceptPerformance(user.uid, sampleConcept),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () => clearTopicConceptMastery(user.uid, [sampleConcept], 'Algebra'),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
  await assert.rejects(
    () => deleteSingleConceptMastery(user.uid, sampleConcept.conceptKey),
    (err: unknown) => err instanceof AccountDeletionBlockedError
  );
}

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [
  {
    name: 'Guest, unverified, or non-Google users cannot invoke Google account deletion',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      let called = false;
      const failIfCalled = async () => {
        called = true;
      };

      const guestUser = makeFakeUser({
        uid: 'anon123',
        isAnonymous: true,
        emailVerified: false,
        providerData: [],
      });
      const unverifiedUser = makeFakeUser({ emailVerified: false });
      const passwordUser = makeFakeUser({
        providerData: [{ providerId: 'password' } as User['providerData'][number]],
      });
      const emptyProviderUser = makeFakeUser({
        providerData: [],
      });

      const r1 = await executeSafeAccountDeletion({
        user: guestUser,
        isGoogleUser: false,
        reauthenticate: failIfCalled,
        deleteAuthUser: failIfCalled,
      });
      const r2 = await executeSafeAccountDeletion({
        user: unverifiedUser,
        isGoogleUser: false,
        reauthenticate: failIfCalled,
        deleteAuthUser: failIfCalled,
      });
      const r3 = await executeSafeAccountDeletion({
        user: passwordUser,
        isGoogleUser: true,
        reauthenticate: failIfCalled,
        deleteAuthUser: failIfCalled,
      });
      const r4 = await executeSafeAccountDeletion({
        user: emptyProviderUser,
        isGoogleUser: true,
        reauthenticate: failIfCalled,
        deleteAuthUser: failIfCalled,
      });
      const r5 = await executeSafeAccountDeletion({
        user: null,
        isGoogleUser: false,
        reauthenticate: failIfCalled,
        deleteAuthUser: failIfCalled,
      });

      assert.equal(r1.status, 'ineligible');
      assert.equal(r2.status, 'ineligible');
      assert.equal(r3.status, 'ineligible');
      assert.equal(r4.status, 'ineligible');
      assert.equal(r5.status, 'ineligible');
      assert.equal(called, false);
    },
  },
  {
    name: 'Happy path executes reauth -> Firestore deletion (profile last) -> local clear -> Auth deleteUser and preserves dailyUsage',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser();
      const store = makeSimStore(user.uid);
      const { chatPort, masteryPort } = makePorts(store);
      const phases: AccountDeletionPhase[] = [];

      const backing = new Map<string, string>();
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = {
        sessionStorage: {
          getItem: (k: string) => backing.get(k) ?? null,
          setItem: (k: string, v: string) => backing.set(k, v),
          removeItem: (k: string) => backing.delete(k),
        },
      };

      try {
        saveGuestConceptMastery([
          createInitialConceptPerformance('Physics', 'Kinematics', 2),
        ]);
        assert.equal(loadGuestConceptMastery().length, 1);

        const outcome = await executeSafeAccountDeletion({
          user,
          isGoogleUser: true,
          onBeforeStart: (uid) => {
            store.log.push(`beforeStart:${uid}`);
          },
          onPhaseChange: (phase) => {
            phases.push(phase);
          },
          reauthenticate: async (u) => {
            assert.equal(isAccountWriteBlocked(u.uid), true);
            store.log.push(`reauth:${u.uid}`);
          },
          deleteFirestoreData: (uid) =>
            deleteAllUserFirestoreData(uid, {
              chatOptions: { port: chatPort },
              masteryOptions: { port: masteryPort },
            }),
          clearLocalData: () => {
            clearGuestConceptMastery();
            store.log.push('clearLocalData');
          },
          deleteAuthUser: async (u) => {
            assert.equal(store.profiles.has(u.uid), false, 'Profile must be deleted before deleteAuthUser');
            assert.equal(store.chats.get(u.uid)?.size ?? 0, 0);
            assert.equal(store.conceptMastery.get(u.uid)?.size ?? 0, 0);
            store.log.push(`deleteAuthUser:${u.uid}`);
          },
        });

        assert.equal(outcome.status, 'deleted');
        if (outcome.status === 'deleted') {
          assert.deepEqual(outcome.summary, {
            deletedChats: 2,
            deletedMessages: 3,
            deletedConceptMastery: 2,
            deletedProfile: true,
          });
        }
        assert.deepEqual(phases, ['reauthenticating', 'deleting-data', 'deleting-auth']);
        assert.equal(store.log[0], `beforeStart:${user.uid}`);
        assert.equal(store.log[1], `reauth:${user.uid}`);
        assert.equal(store.log[store.log.length - 3], `deleteProfile:${user.uid}`);
        assert.equal(store.log[store.log.length - 2], 'clearLocalData');
        assert.equal(store.log[store.log.length - 1], `deleteAuthUser:${user.uid}`);

        // dailyUsage and other users remain intact
        assert.equal(store.dailyUsage.has(`${user.uid}_2026_11_30`), true);
        assert.equal(store.profiles.has('otherUser'), true);
        assert.equal(store.chats.get('otherUser')?.get('other_chat')?.size, 1);
        assert.equal(loadGuestConceptMastery().length, 0);
        // Deleted tombstone remains active for deleted UID (blocking stale tabs) while never blocking other UIDs
        assert.equal(isAccountDeletionInProgress(user.uid), false);
        assert.equal(hasAccountFullyDeleted(user.uid), true);
        assert.equal(isAccountWriteBlocked(user.uid), true);
        assert.equal(isAccountWriteBlocked('otherUser'), false);
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          (globalThis as { window?: unknown }).window = prevWindow;
        }
      }
    },
  },
  {
    name: 'Deletion guards block concurrent AI/chat/concept writes and profile recreation during deletion',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser();
      const store = makeSimStore(user.uid);
      const { chatPort, masteryPort } = makePorts(store);

      let releaseDelete!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });

      const deletePromise = executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {
          await gate;
        },
        deleteFirestoreData: (uid) =>
          deleteAllUserFirestoreData(uid, {
            chatOptions: { port: chatPort },
            masteryOptions: { port: masteryPort },
          }),
        deleteAuthUser: async () => {},
      });

      // Wait a tick for reauth to start
      await Promise.resolve();
      assert.equal(isAccountDeletionInProgress(user.uid), true);
      assert.equal(isAccountWriteBlocked(user.uid), true);

      // Every single Firestore write / profile creation helper must abort immediately
      await assertWriteHelpersBlocked(user);

      // Duplicate submission must also be rejected while in progress
      let duplicateReauthCalled = false;
      const duplicateOutcome = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {
          duplicateReauthCalled = true;
        },
        deleteAuthUser: async () => {},
      });
      assert.equal(duplicateOutcome.status, 'already-in-progress');
      assert.equal(duplicateReauthCalled, false);

      releaseDelete();
      const finished = await deletePromise;
      assert.equal(finished.status, 'deleted');
    },
  },
  {
    name: 'Reauthentication failure or cancellation deletes zero data, skips Auth delete, and safely resets guards',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser();
      const store = makeSimStore(user.uid);
      let firestoreCalled = false;
      let authDeleteCalled = false;

      const cancelOutcome = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {
          const err = new Error('Closed popup');
          (err as Error & { code?: string }).code = 'auth/popup-closed-by-user';
          throw err;
        },
        deleteFirestoreData: async () => {
          firestoreCalled = true;
          return { deletedChats: 0, deletedMessages: 0, deletedConceptMastery: 0, deletedProfile: false };
        },
        deleteAuthUser: async () => {
          authDeleteCalled = true;
        },
      });

      assert.equal(cancelOutcome.status, 'cancelled');
      assert.equal(firestoreCalled, false);
      assert.equal(authDeleteCalled, false);
      assert.equal(store.profiles.has(user.uid), true);
      assert.equal(store.chats.get(user.uid)?.size, 2);
      assert.equal(store.conceptMastery.get(user.uid)?.size, 2);
      assert.equal(isAccountWriteBlocked(user.uid), false);
      assert.equal(isAccountDeletionInProgress(), false);

      const mismatchOutcome = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {
          const err = new Error('Wrong account');
          (err as Error & { code?: string }).code = 'auth/user-mismatch';
          throw err;
        },
        deleteFirestoreData: async () => {
          firestoreCalled = true;
          return { deletedChats: 0, deletedMessages: 0, deletedConceptMastery: 0, deletedProfile: false };
        },
        deleteAuthUser: async () => {
          authDeleteCalled = true;
        },
      });

      assert.equal(mismatchOutcome.status, 'reauth-failed');
      if (mismatchOutcome.status === 'reauth-failed') {
        assert.equal(mismatchOutcome.code, 'auth/user-mismatch');
      }
      assert.equal(firestoreCalled, false);
      assert.equal(authDeleteCalled, false);
      assert.equal(isAccountWriteBlocked(user.uid), false);
    },
  },
  {
    name: 'Firestore failure aborts before Auth deleteUser, blocks background writes, and retries cleanly',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser();
      const store = makeSimStore(user.uid);
      let failMastery = true;
      let authDeleteCalled = false;

      const { chatPort, masteryPort } = makePorts(store, {
        onDeleteMasteryBatch() {
          if (failMastery) {
            failMastery = false;
            const err = new Error('Network unavailable');
            (err as Error & { code?: string }).code = 'unavailable';
            throw err;
          }
        },
      });

      const firstOutcome = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {},
        deleteFirestoreData: (uid) =>
          deleteAllUserFirestoreData(uid, {
            chatOptions: { port: chatPort },
            masteryOptions: { port: masteryPort },
          }),
        deleteAuthUser: async () => {
          authDeleteCalled = true;
        },
      });

      assert.equal(firstOutcome.status, 'firestore-failed');
      assert.equal(authDeleteCalled, false, 'deleteAuthUser MUST NOT run if Firestore deletion failed');
      assert.equal(store.profiles.has(user.uid), true);
      assert.equal(hasAccountFirestoreFailed(user.uid), true);
      assert.equal(isAccountDeletionInProgress(), false);

      // Background writes / profile recreation remain blocked after partial Firestore failure
      assert.equal(isAccountWriteBlocked(user.uid), true);
      await assertWriteHelpersBlocked(user);

      // Retrying finishes remaining mastery + profile deletion and deletes Auth user
      const retryOutcome = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {},
        deleteFirestoreData: (uid) =>
          deleteAllUserFirestoreData(uid, {
            chatOptions: { port: chatPort },
            masteryOptions: { port: masteryPort },
          }),
        deleteAuthUser: async () => {
          authDeleteCalled = true;
        },
      });

      assert.equal(retryOutcome.status, 'deleted');
      assert.equal(authDeleteCalled, true);
      assert.equal(store.profiles.has(user.uid), false);
      assert.equal(store.conceptMastery.get(user.uid)?.size, 0);
      assert.equal(hasAccountFullyDeleted(user.uid), true);
      assert.equal(isAccountWriteBlocked(user.uid), true);
      assert.equal(isAccountWriteBlocked('otherUser'), false);
    },
  },
  {
    name: 'Auth deletion failure after Firestore deletion stays locked against profile recreation and retries safely',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser();
      const store = makeSimStore(user.uid);
      const { chatPort, masteryPort } = makePorts(store);
      let failAuthDelete = true;

      const partialOutcome = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {},
        deleteFirestoreData: (uid) =>
          deleteAllUserFirestoreData(uid, {
            chatOptions: { port: chatPort },
            masteryOptions: { port: masteryPort },
          }),
        deleteAuthUser: async () => {
          if (failAuthDelete) {
            failAuthDelete = false;
            const err = new Error('Requires recent login');
            (err as Error & { code?: string }).code = 'auth/requires-recent-login';
            throw err;
          }
        },
      });

      assert.equal(partialOutcome.status, 'auth-failed-after-firestore');
      assert.equal(hasAccountFirestoreDeleted(user.uid), true);
      assert.equal(store.profiles.has(user.uid), false);
      assert.equal(isAccountDeletionInProgress(), false);

      // Language/mode change or sign-in re-init calling ensureUserProfile or writes MUST be blocked
      assert.equal(isAccountWriteBlocked(user.uid), true);
      await assertWriteHelpersBlocked(user);

      // Even if user closes popup during retry reauth, partial-auth-error lock MUST remain intact!
      const cancelledRetry = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {
          const err = new Error('Popup closed');
          (err as Error & { code?: string }).code = 'auth/popup-closed-by-user';
          throw err;
        },
        deleteAuthUser: async () => {},
      });
      assert.equal(cancelledRetry.status, 'auth-failed-after-firestore');
      assert.equal(hasAccountFirestoreDeleted(user.uid), true);
      assert.equal(isAccountWriteBlocked(user.uid), true);

      // Successful retry finishes Auth user removal cleanly and releases guard
      let authDeletedOnRetry = false;
      const completedOutcome = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {},
        deleteFirestoreData: (uid) =>
          deleteAllUserFirestoreData(uid, {
            chatOptions: { port: chatPort },
            masteryOptions: { port: masteryPort },
          }),
        deleteAuthUser: async () => {
          authDeletedOnRetry = true;
        },
      });

      assert.equal(completedOutcome.status, 'deleted');
      assert.equal(authDeletedOnRetry, true);
      if (completedOutcome.status === 'deleted') {
        assert.deepEqual(completedOutcome.summary, {
          deletedChats: 2,
          deletedMessages: 3,
          deletedConceptMastery: 2,
          deletedProfile: true,
        });
      }
      assert.equal(hasAccountFirestoreDeleted(user.uid), true);
      assert.equal(hasAccountFullyDeleted(user.uid), true);
      assert.equal(isAccountWriteBlocked(user.uid), true);
      assert.equal(isAccountWriteBlocked('otherUser'), false);
    },
  },
  {
    name: 'AuthContext, App.tsx, SettingsModal, and PrivacyNoticeModal enforce safeguards and accurate disclosures',
    run: () => {
      const authCtx = fs.readFileSync(path.resolve('src/contexts/AuthContext.tsx'), 'utf8');
      const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
      const settingsModal = fs.readFileSync(path.resolve('src/components/SettingsModal.tsx'), 'utf8');
      const privacyModal = fs.readFileSync(path.resolve('src/components/PrivacyNoticeModal.tsx'), 'utf8');

      // AuthContext must use reauthenticateWithPopup, deleteUser, cross-tab sync, and retry-cancellation guards
      assert.match(authCtx, /reauthenticateWithPopup\(/);
      assert.match(authCtx, /deleteUser\(/);
      assert.match(authCtx, /subscribeAccountDeletionState\(/);
      assert.match(authCtx, /hasAccountFullyDeleted\(/);
      assert.match(authCtx, /hasAccountFirestoreDeleted\(/);
      assert.match(authCtx, /hasAccountFirestoreFailed\(/);
      assert.match(authCtx, /providerId === 'google\.com'/);
      assert.match(authCtx, /isDeletionGuardActive/);
      assert.match(authCtx, /isAccountWriteBlocked\(/);

      // App.tsx must gate chat/mastery listeners, guest migration, AI turns, edits, and language/mode handlers
      assert.match(appTsx, /subscribeUserChats[\s\S]*deletionBlocking/);
      assert.match(appTsx, /subscribeConceptMastery/);
      assert.match(appTsx, /pendingGuestMigrationRef\.current\s*=\s*null/);
      assert.match(appTsx, /isAccountWriteBlocked\(user\.uid\)/);
      assert.match(appTsx, /onDeleteAccount=\{handleDeleteAccount\}/);

      // SettingsModal must gate delete UI exclusively behind verified Google user check
      assert.match(
        settingsModal,
        /isGoogleUser\s*&&\s*user\s*&&\s*!user\.isAnonymous\s*&&\s*user\.emailVerified/
      );
      assert.match(settingsModal, /Retry Account Deletion/);
      assert.match(settingsModal, /Confirm & Delete Account/);

      // PrivacyNoticeModal must accurately document self-service deletion & no longer claim it is unavailable
      assert.doesNotMatch(privacyModal, /not currently available/i);
      assert.match(privacyModal, /Study Preferences/);
      assert.match(privacyModal, /Delete Account/);
      assert.match(privacyModal, /dailyUsage/);
      assert.match(privacyModal, /Guest Mode/i);
    },
  },
  {
    name: 'Cross-tab coordination propagates locks, blocks Tab B writes/profile recreation, and isolates other UIDs',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const uid = 'googleUserCrossTab';
      const otherUser = makeFakeUser({ uid: 'unrelatedUser999' });
      const targetUser = makeFakeUser({ uid });

      // Fake shared localStorage + BroadcastChannel hub across simulated tabs
      const lsMap = new Map<string, string>();
      const windowListeners = new Map<string, Set<(e: unknown) => void>>();
      const bcChannels = new Set<{ name: string; onmessage: ((ev: MessageEvent) => void) | null }>();

      class FakeBroadcastChannel {
        name: string;
        onmessage: ((ev: MessageEvent) => void) | null = null;
        constructor(name: string) {
          this.name = name;
          bcChannels.add(this);
        }
        postMessage(data: unknown) {
          for (const ch of bcChannels) {
            if (ch !== this && ch.name === this.name && ch.onmessage) {
              ch.onmessage({ data } as MessageEvent);
            }
          }
        }
        close() {
          bcChannels.delete(this);
        }
      }

      const prevWindow = (globalThis as { window?: unknown }).window;
      const prevBC = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;

      (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeBroadcastChannel;
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          get length() {
            return lsMap.size;
          },
          key(idx: number) {
            return Array.from(lsMap.keys())[idx] ?? null;
          },
          getItem: (k: string) => lsMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            lsMap.set(k, v);
          },
          removeItem: (k: string) => {
            lsMap.delete(k);
          },
        },
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          if (!windowListeners.has(type)) windowListeners.set(type, new Set());
          windowListeners.get(type)!.add(fn);
        },
      };

      try {
        resetAllAccountDeletionGuardsForTest();
        // Tab A acquires lock and updates shared storage
        assert.equal(acquireAccountDeletionLock(uid), true);

        // Switch to Tab B (fresh in-memory globals, reads persisted storage)
        simulateDifferentTabForTest('tab_B');
        const notifiedUids: string[] = [];
        const unsub = subscribeAccountDeletionState((changedUid) => {
          notifiedUids.push(changedUid);
        });

        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'deleting');
        assert.equal(isAccountDeletionInProgress(uid), true);
        assert.equal(isAccountWriteBlocked(uid), true);
        // Tab B cannot acquire duplicate deletion lock for same UID
        assert.equal(acquireAccountDeletionLock(uid), false);
        // All write/profile paths in Tab B reject immediately
        await assertWriteHelpersBlocked(targetUser);

        // Unrelated user in Tab B is completely unaffected!
        assert.equal(getEffectiveCrossTabDeletionStatus(otherUser.uid), 'none');
        assert.equal(isAccountWriteBlocked(otherUser.uid), false);

        // Simulate cross-tab BroadcastChannel + localStorage transition from Tab A to 'firestore-deleted'
        const tabAChannel = new FakeBroadcastChannel('studymate_account_deletion_v1');
        const firestoreDeletedPayload = {
          uid,
          status: 'firestore-deleted',
          ownerTabId: 'tab_A',
          updatedAt: Date.now(),
        };
        lsMap.set(`studymate_acct_del_v1:${uid}`, JSON.stringify(firestoreDeletedPayload));
        tabAChannel.postMessage(firestoreDeletedPayload);
        assert.ok(notifiedUids.includes(uid));
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'firestore-deleted');
        assert.equal(hasAccountFirestoreDeleted(uid), true);
        await assertWriteHelpersBlocked(targetUser);

        // Simulate window 'storage' event transitioning to 'deleted' tombstone (even without BroadcastChannel)
        const deletedPayload = {
          uid,
          status: 'deleted',
          ownerTabId: 'tab_A',
          updatedAt: Date.now(),
        };
        const serializedDeleted = JSON.stringify(deletedPayload);
        lsMap.set(`studymate_acct_del_v1:${uid}`, serializedDeleted);
        for (const fn of windowListeners.get('storage') ?? []) {
          fn({
            key: `studymate_acct_del_v1:${uid}`,
            newValue: serializedDeleted,
          });
        }
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'deleted');
        assert.equal(hasAccountFullyDeleted(uid), true);
        assert.equal(isAccountWriteBlocked(uid), true);
        await assertWriteHelpersBlocked(targetUser);

        // Simulate BroadcastChannel + storage clear of a separate transient lock
        const transientUid = 'transientCrossTabUser';
        const deletingPayload = {
          uid: transientUid,
          status: 'deleting',
          ownerTabId: 'tab_A',
          updatedAt: Date.now(),
        };
        lsMap.set(`studymate_acct_del_v1:${transientUid}`, JSON.stringify(deletingPayload));
        tabAChannel.postMessage(deletingPayload);
        assert.equal(isAccountWriteBlocked(transientUid), true);
        lsMap.delete(`studymate_acct_del_v1:${transientUid}`);
        for (const fn of windowListeners.get('storage') ?? []) {
          fn({
            key: `studymate_acct_del_v1:${transientUid}`,
            newValue: null,
          });
        }
        assert.equal(isAccountWriteBlocked(transientUid), false);

        unsub();
        tabAChannel.close();
      } finally {
        resetAllAccountDeletionGuardsForTest();
        if (prevWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          (globalThis as { window?: unknown }).window = prevWindow;
        }
        if (prevBC === undefined) {
          delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
        } else {
          (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = prevBC;
        }
      }
    },
  },
  {
    name: 'Tab initialization enforces persisted locks/tombstones and expires stale crashed deleting locks',
    run: () => {
      resetAllAccountDeletionGuardsForTest();
      const uid = 'tabInitUser';
      const lsMap = new Map<string, string>();
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          get length() {
            return lsMap.size;
          },
          key(idx: number) {
            return Array.from(lsMap.keys())[idx] ?? null;
          },
          getItem: (k: string) => lsMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            lsMap.set(k, v);
          },
          removeItem: (k: string) => {
            lsMap.delete(k);
          },
        },
      };

      try {
        resetAllAccountDeletionGuardsForTest();

        // 1. Fresh tab opens while another tab has partial 'firestore-failed' persisted
        markAccountFirestoreFailed(uid);
        simulateDifferentTabForTest('tab_init_1');
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'firestore-failed');
        assert.equal(hasAccountFirestoreFailed(uid), true);
        assert.equal(isAccountWriteBlocked(uid), true);

        // 2. Fresh tab opens after 'deleted' tombstone persisted in storage
        markAccountFullyDeleted(uid);
        simulateDifferentTabForTest('tab_init_2');
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'deleted');
        assert.equal(hasAccountFullyDeleted(uid), true);
        assert.equal(isAccountWriteBlocked(uid), true);

        // 3. Stale crashed 'deleting' record older than 5 minutes auto-expires on tab init
        lsMap.set(
          `studymate_acct_del_v1:${uid}`,
          JSON.stringify({
            uid,
            status: 'deleting',
            ownerTabId: 'crashed_tab',
            updatedAt: Date.now() - 6 * 60 * 1000,
          })
        );
        simulateDifferentTabForTest('tab_init_3');
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'none');
        assert.equal(isAccountWriteBlocked(uid), false);
      } finally {
        resetAllAccountDeletionGuardsForTest();
        if (prevWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          (globalThis as { window?: unknown }).window = prevWindow;
        }
      }
    },
  },
  {
    name: 'Reauthentication cancellation after prior Firestore failure preserves firestore-failed lock until retry finishes',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser({ uid: 'partialRetryCancelUser' });
      const store = makeSimStore(user.uid);
      let failOnce = true;

      const { chatPort, masteryPort } = makePorts(store, {
        onDeleteMasteryBatch() {
          if (failOnce) {
            failOnce = false;
            const err = new Error('Temporary Firestore outage');
            (err as Error & { code?: string }).code = 'unavailable';
            throw err;
          }
        },
      });

      const first = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {},
        deleteFirestoreData: (uid) =>
          deleteAllUserFirestoreData(uid, {
            chatOptions: { port: chatPort },
            masteryOptions: { port: masteryPort },
          }),
        deleteAuthUser: async () => {},
      });
      assert.equal(first.status, 'firestore-failed');
      assert.equal(hasAccountFirestoreFailed(user.uid), true);
      assert.equal(isAccountWriteBlocked(user.uid), true);

      // User clicks Retry Account Deletion, then closes Google popup -> MUST remain 'firestore-failed' & locked!
      const cancelledRetry = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {
          const err = new Error('Popup closed');
          (err as Error & { code?: string }).code = 'auth/popup-closed-by-user';
          throw err;
        },
        deleteAuthUser: async () => {},
      });

      assert.equal(cancelledRetry.status, 'firestore-failed');
      assert.equal(hasAccountFirestoreFailed(user.uid), true);
      assert.equal(isAccountWriteBlocked(user.uid), true);
      await assertWriteHelpersBlocked(user);

      // Next retry succeeds completely
      let authDeleted = false;
      const finalRetry = await executeSafeAccountDeletion({
        user,
        isGoogleUser: true,
        reauthenticate: async () => {},
        deleteFirestoreData: (uid) =>
          deleteAllUserFirestoreData(uid, {
            chatOptions: { port: chatPort },
            masteryOptions: { port: masteryPort },
          }),
        deleteAuthUser: async () => {
          authDeleted = true;
        },
      });
      assert.equal(finalRetry.status, 'deleted');
      assert.equal(authDeleted, true);
      assert.equal(hasAccountFullyDeleted(user.uid), true);
    },
  },
  {
    name: 'Pre-commit guards block writes engaged after awaited reads and before batch commits',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser({ uid: 'midflightGuardUser' });
      const sampleConcept = createInitialConceptPerformance('Algebra', 'Quadratics', 2);

      // 1. ensureUserProfile: lock engages during awaited profileExists read
      let profileWriteCalled = false;
      const profilePort: UserProfileWritePort = {
        async profileExists(uid) {
          assert.equal(acquireAccountDeletionLock(uid), true);
          return false;
        },
        async createProfile() {
          profileWriteCalled = true;
        },
        async updateProfile() {
          profileWriteCalled = true;
        },
      };
      await assert.rejects(
        () => ensureUserProfile(user, 'en', 'new', profilePort),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(profileWriteCalled, false);
      releaseAccountDeletionLock(user.uid);

      // 2. saveConceptPerformance: lock engages during awaited conceptExists read
      let conceptWriteCalled = false;
      const conceptPort: SaveConceptPort = {
        async conceptExists(uid) {
          assert.equal(acquireAccountDeletionLock(uid), true);
          return true;
        },
        async createConcept() {
          conceptWriteCalled = true;
        },
        async updateConcept() {
          conceptWriteCalled = true;
        },
      };
      await assert.rejects(
        () => saveConceptPerformance(user.uid, sampleConcept, conceptPort),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(conceptWriteCalled, false);
      releaseAccountDeletionLock(user.uid);

      // 3. replaceUserMessageAndTruncateInChat: lock engages between chunked delete batch and final batch commit
      const manyIds = Array.from({ length: 405 }, (_, idx) => `msg_${idx}`);
      let deleteChunksCommitted = 0;
      let finalBatchCommitted = false;
      const replacePort: ReplaceMessagePort = {
        async loadMessageIds() {
          return manyIds;
        },
        async commitDeleteIdsBatch(uid) {
          deleteChunksCommitted += 1;
          // Engage deletion lock before final truncate/replace batch!
          acquireAccountDeletionLock(uid);
        },
        async commitTruncateAndReplace() {
          finalBatchCommitted = true;
        },
      };
      await assert.rejects(
        () =>
          replaceUserMessageAndTruncateInChat(
            {
              uid: user.uid,
              chatId: 'chat_1',
              language: 'en',
              learningMode: 'new',
              editedIndex: 0,
              replacedMessageIds: manyIds,
              editedMessage: { text: 'Edited prompt' },
            },
            replacePort
          ),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(deleteChunksCommitted, 1);
      assert.equal(finalBatchCommitted, false);
      releaseAccountDeletionLock(user.uid);

      // 4. clearTopicConceptMastery: lock engages before second 400-doc chunk commit
      const manyMastery = Array.from({ length: 405 }, (_, idx) => ({
        ...sampleConcept,
        conceptKey: `concept_${idx}`,
      }));
      let masteryChunksCommitted = 0;
      const clearPort: ClearTopicMasteryPort = {
        async deleteConceptKeysBatch(uid) {
          masteryChunksCommitted += 1;
          if (masteryChunksCommitted === 1) {
            acquireAccountDeletionLock(uid);
          }
        },
      };
      await assert.rejects(
        () => clearTopicConceptMastery(user.uid, manyMastery, 'Algebra', clearPort),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(masteryChunksCommitted, 1);
      releaseAccountDeletionLock(user.uid);

      // 5. deleteUserChat: lock engages after messages deletion before chat doc delete
      let messagesDeleted = false;
      let chatDocDeleted = false;
      const singleChatDeletePort: ChatDeletionPort = {
        async listChatIdsPage() {
          return [];
        },
        async listChatMessageIdsPage() {
          return messagesDeleted ? [] : ['m1'];
        },
        async deleteChatMessagesBatch(uid) {
          messagesDeleted = true;
          // Engage deletion lock right after deleting message page and before deleteChatDoc
          markAccountFirestoreFailed(uid);
        },
        async deleteChatDoc() {
          chatDocDeleted = true;
        },
        async profileExists() {
          return true;
        },
        async deleteProfileDoc() {},
      };
      await assert.rejects(
        () => deleteUserChat(user.uid, 'chat_1', { port: singleChatDeletePort }),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(chatDocDeleted, false);
    },
  },
  {
    name: 'Regression: normal profile, concept mastery, message edit, and chat delete writes succeed when no deletion is active',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const user = makeFakeUser({ uid: 'normalWriteUser' });
      const sampleConcept = createInitialConceptPerformance('Calculus', 'Derivatives', 3);

      // Profile create + update
      let profileExistsFlag = false;
      let createdCalls = 0;
      let updatedCalls = 0;
      const profilePort: UserProfileWritePort = {
        async profileExists() {
          return profileExistsFlag;
        },
        async createProfile() {
          createdCalls += 1;
          profileExistsFlag = true;
        },
        async updateProfile() {
          updatedCalls += 1;
        },
      };
      await ensureUserProfile(user, 'en', 'new', profilePort);
      await ensureUserProfile(user, 'es', 'revision', profilePort);
      assert.equal(createdCalls, 1);
      assert.equal(updatedCalls, 1);

      // Concept mastery create + update
      let conceptExistsFlag = false;
      let conceptCreates = 0;
      let conceptUpdates = 0;
      const conceptPort: SaveConceptPort = {
        async conceptExists() {
          return conceptExistsFlag;
        },
        async createConcept() {
          conceptCreates += 1;
          conceptExistsFlag = true;
        },
        async updateConcept() {
          conceptUpdates += 1;
        },
      };
      await saveConceptPerformance(user.uid, sampleConcept, conceptPort);
      await saveConceptPerformance(user.uid, sampleConcept, conceptPort);
      assert.equal(conceptCreates, 1);
      assert.equal(conceptUpdates, 1);

      // Truncate & replace message
      let finalReplacedId = '';
      const replacePort: ReplaceMessagePort = {
        async loadMessageIds() {
          return ['m1', 'm2'];
        },
        async commitDeleteIdsBatch() {},
        async commitTruncateAndReplace(args) {
          finalReplacedId = args.newMsgId;
          assert.deepEqual(args.finalDeleteIds, ['m2']);
        },
      };
      const returnedId = await replaceUserMessageAndTruncateInChat(
        {
          uid: user.uid,
          chatId: 'chat_1',
          language: 'en',
          learningMode: 'new',
          editedIndex: 1,
          replacedMessageIds: [],
          editedMessage: { text: 'Updated question' },
        },
        replacePort
      );
      assert.equal(returnedId, finalReplacedId);

      // Clear topic concept mastery
      const clearedKeys: string[] = [];
      await clearTopicConceptMastery(user.uid, [sampleConcept], 'Calculus', {
        async deleteConceptKeysBatch(_uid, keys) {
          clearedKeys.push(...keys);
        },
      });
      assert.deepEqual(clearedKeys, [sampleConcept.conceptKey]);

      // Delete single user chat
      const store = makeSimStore(user.uid);
      const { chatPort } = makePorts(store);
      await deleteUserChat(user.uid, 'chat_1', { port: chatPort });
      assert.equal(store.chats.get(user.uid)?.has('chat_1'), false);
    },
  },
  {
    name: 'Step 6.4.4: deleteChatMessages and deleteUserChat enforce deletion guard before and between pagination batches',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const uid = 'chatDeletePaginatedGuardUser';

      // 1. deleteChatMessages blocked at entry
      acquireAccountDeletionLock(uid);
      let listCallsWhenBlocked = 0;
      await assert.rejects(
        () =>
          deleteChatMessages(uid, 'chat_1', {
            port: {
              async listChatIdsPage() {
                return [];
              },
              async listChatMessageIdsPage() {
                listCallsWhenBlocked += 1;
                return ['m1'];
              },
              async deleteChatMessagesBatch() {},
              async deleteChatDoc() {},
              async profileExists() {
                return false;
              },
              async deleteProfileDoc() {},
            },
          }),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(listCallsWhenBlocked, 0);
      releaseAccountDeletionLock(uid);

      // 2. deleteChatMessages blocked mid-pagination between message batches
      const remainingMessages = ['m1', 'm2', 'm3', 'm4', 'm5'];
      let msgBatchesCommitted = 0;
      const midPaginatedPort: ChatDeletionPort = {
        async listChatIdsPage() {
          return [];
        },
        async listChatMessageIdsPage(_u, _c, pageSize) {
          return remainingMessages.slice(0, pageSize);
        },
        async deleteChatMessagesBatch(_u, _c, ids) {
          msgBatchesCommitted += 1;
          for (const id of ids) {
            const idx = remainingMessages.indexOf(id);
            if (idx >= 0) remainingMessages.splice(idx, 1);
          }
          if (msgBatchesCommitted === 1) {
            acquireAccountDeletionLock(uid);
          }
        },
        async deleteChatDoc() {
          throw new Error('deleteChatDoc should not run during deleteChatMessages');
        },
        async profileExists() {
          return false;
        },
        async deleteProfileDoc() {},
      };
      await assert.rejects(
        () => deleteChatMessages(uid, 'chat_1', { port: midPaginatedPort, batchSize: 2 }),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(msgBatchesCommitted, 1);
      assert.deepEqual(remainingMessages, ['m3', 'm4', 'm5']);
      releaseAccountDeletionLock(uid);

      // Unblocked deleteChatMessages completes all remaining messages
      const deletedCount = await deleteChatMessages(uid, 'chat_1', {
        port: midPaginatedPort,
        batchSize: 2,
      });
      assert.equal(deletedCount, 3);
      assert.equal(remainingMessages.length, 0);

      // 3. deleteUserChat blocked between >400-message pagination batches never calls 2nd batch or deleteChatDoc
      const largeMessages = Array.from({ length: 450 }, (_, i) => `msg_${i}`);
      let largeBatches = 0;
      let parentChatDeleted = false;
      const largeChatPort: ChatDeletionPort = {
        async listChatIdsPage() {
          return [];
        },
        async listChatMessageIdsPage(_u, _c, pageSize) {
          return largeMessages.slice(0, pageSize);
        },
        async deleteChatMessagesBatch(_u, _c, ids) {
          largeBatches += 1;
          for (const id of ids) {
            const idx = largeMessages.indexOf(id);
            if (idx >= 0) largeMessages.splice(idx, 1);
          }
          if (largeBatches === 1) {
            acquireAccountDeletionLock(uid);
          }
        },
        async deleteChatDoc() {
          parentChatDeleted = true;
        },
        async profileExists() {
          return true;
        },
        async deleteProfileDoc() {},
      };
      await assert.rejects(
        () => deleteUserChat(uid, 'chat_large', { port: largeChatPort }),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(largeBatches, 1);
      assert.equal(parentChatDeleted, false);
      assert.equal(largeMessages.length, 50);
    },
  },
  {
    name: 'Step 6.4.4: BroadcastChannel deleting state remains effective in memory when localStorage write fails and still expires/clears cleanly',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const uid = 'quotaExceededBcUser';
      const otherUid = 'quotaExceededOtherUser';
      const lsMap = new Map<string, string>();
      const bcChannels = new Set<{ name: string; onmessage: ((ev: MessageEvent) => void) | null }>();

      class FakeBroadcastChannel {
        name: string;
        onmessage: ((ev: MessageEvent) => void) | null = null;
        constructor(name: string) {
          this.name = name;
          bcChannels.add(this);
        }
        postMessage(data: unknown) {
          for (const ch of bcChannels) {
            if (ch !== this && ch.name === this.name && ch.onmessage) {
              ch.onmessage({ data } as MessageEvent);
            }
          }
        }
        close() {
          bcChannels.delete(this);
        }
      }

      const prevWindow = (globalThis as { window?: unknown }).window;
      const prevBC = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
      const prevDateNow = Date.now;

      let fakeNow = 1_700_000_000_000;
      Date.now = () => fakeNow;
      (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeBroadcastChannel;
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          get length() {
            return lsMap.size;
          },
          key(idx: number) {
            return Array.from(lsMap.keys())[idx] ?? null;
          },
          getItem: (k: string) => lsMap.get(k) ?? null,
          setItem: () => {
            const quotaErr = new Error('QuotaExceededError');
            quotaErr.name = 'QuotaExceededError';
            throw quotaErr;
          },
          removeItem: (k: string) => {
            lsMap.delete(k);
          },
        },
        addEventListener: () => {},
      };

      try {
        resetAllAccountDeletionGuardsForTest();
        // Switch to Tab B (with its own tabId) and attach cross-tab listeners
        simulateDifferentTabForTest('tab_B_quota');
        const notified: string[] = [];
        const unsub = subscribeAccountDeletionState((changedUid) => notified.push(changedUid));

        // Simulate Tab A (with a separate channel) broadcasting 'deleting' while localStorage.setItem fails
        const senderChannel = new FakeBroadcastChannel('studymate_account_deletion_v1');
        senderChannel.postMessage({
          uid,
          status: 'deleting',
          ownerTabId: 'tab_A_quota',
          updatedAt: fakeNow,
        });

        assert.equal(lsMap.get(`studymate_acct_del_v1:${uid}`), undefined);
        assert.ok(notified.includes(uid));
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'deleting');
        assert.equal(isAccountDeletionInProgress(uid), true);
        assert.equal(isAccountWriteBlocked(uid), true);
        assert.equal(isAccountWriteBlocked(otherUid), false);

        // 'cleared' message clears the in-memory fallback record
        senderChannel.postMessage({
          uid,
          status: 'cleared',
          ownerTabId: 'tab_A_quota',
          updatedAt: fakeNow + 100,
        });
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'none');
        assert.equal(isAccountWriteBlocked(uid), false);

        // Re-broadcast 'deleting' and verify 5-minute TTL still expires crashed lock instead of locking indefinitely
        senderChannel.postMessage({
          uid,
          status: 'deleting',
          ownerTabId: 'tab_A_quota',
          updatedAt: fakeNow + 200,
        });
        assert.equal(isAccountWriteBlocked(uid), true);

        fakeNow += 5 * 60 * 1000 + 1000;
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'none');
        assert.equal(isAccountWriteBlocked(uid), false);

        // Partial-failure / deleted tombstones from BroadcastChannel remain durable even without localStorage
        senderChannel.postMessage({
          uid,
          status: 'firestore-deleted',
          ownerTabId: 'tab_A_quota',
          updatedAt: fakeNow,
        });
        fakeNow += 60 * 60 * 1000;
        assert.equal(getEffectiveCrossTabDeletionStatus(uid), 'firestore-deleted');
        assert.equal(hasAccountFirestoreDeleted(uid), true);
        assert.equal(isAccountWriteBlocked(uid), true);

        unsub();
        senderChannel.close();
      } finally {
        Date.now = prevDateNow;
        resetAllAccountDeletionGuardsForTest();
        if (prevWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          (globalThis as { window?: unknown }).window = prevWindow;
        }
        if (prevBC === undefined) {
          delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
        } else {
          (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = prevBC;
        }
      }
    },
  },
  {
    name: 'Step 6.4.4: handleSelectSavedChat / loadSavedChatWithGuard re-checks deletion guard after awaited loadChatMessages',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const uid = 'savedChatGuardUser';

      // Normal unblocked load returns messages
      const okLoaded = await loadSavedChatWithGuard(uid, 'chat_ok', async () => [
        { id: 'm1', role: 'user', text: 'Hello', timestamp: 1 },
      ]);
      assert.equal(okLoaded.length, 1);

      // Post-await guard rejects if deletion engages while loader is in flight
      await assert.rejects(
        () =>
          loadSavedChatWithGuard(uid, 'chat_race', async () => {
            acquireAccountDeletionLock(uid);
            return [{ id: 'm2', role: 'assistant', text: 'Should not apply', timestamp: 2 }];
          }),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );

      // Verify App.tsx wires loadSavedChatWithGuard and checks nonce + blocked UID after await
      const appTsx = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
      assert.match(appTsx, /loadSavedChatWithGuard\(user\.uid,\s*chatId\)/);
      assert.match(
        appTsx,
        /activeConversationNonceRef\.current\s*!==\s*selectionNonce[\s\S]*isAccountWriteBlocked\(user\.uid\)/
      );
    },
  },
  {
    name: 'Step 6.4.4: signInWithGoogle completion guard returns false on deletion-blocked UID without calling ensureUserProfile',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const googleUser = makeFakeUser({ uid: 'blockedGoogleSignInUser' });

      // 1. Pre-existing block on signed-in UID -> returns false, syncs deletion state, skips ensureProfile
      markAccountFirestoreDeleted(googleUser.uid);
      let syncedUid = '';
      let blockedNotified = false;
      let ensureProfileCalls = 0;
      let profileReadyCalls = 0;

      const blockedResult = await completeGoogleSignInWithGuard({
        resultUser: googleUser,
        prefLang: 'en',
        prefMode: 'new',
        isDeletionGuardActive: () => false,
        syncDeletionState: (u) => {
          syncedUid = u;
        },
        ensureProfile: async () => {
          ensureProfileCalls += 1;
        },
        onProfileReady: () => {
          profileReadyCalls += 1;
        },
        onBlocked: () => {
          blockedNotified = true;
        },
      });
      assert.equal(blockedResult, false);
      assert.equal(syncedUid, googleUser.uid);
      assert.equal(blockedNotified, true);
      assert.equal(ensureProfileCalls, 0);
      assert.equal(profileReadyCalls, 0);

      // 2. Block engaging mid-ensureProfile -> returns false and does not mark profileReady
      resetAllAccountDeletionGuardsForTest();
      const midSignInUser = makeFakeUser({ uid: 'midSignInBlockedUser' });
      let midSynced = '';
      let midBlocked = false;
      let midReady = false;
      const midResult = await completeGoogleSignInWithGuard({
        resultUser: midSignInUser,
        prefLang: 'en',
        prefMode: 'new',
        isDeletionGuardActive: () => false,
        syncDeletionState: (u) => {
          midSynced = u;
        },
        ensureProfile: async (u) => {
          acquireAccountDeletionLock(u.uid);
        },
        onProfileReady: () => {
          midReady = true;
        },
        onBlocked: () => {
          midBlocked = true;
        },
      });
      assert.equal(midResult, false);
      assert.equal(midSynced, midSignInUser.uid);
      assert.equal(midBlocked, true);
      assert.equal(midReady, false);

      // 3. Normal unblocked Google user -> ensures profile, sets profileReady, returns true
      resetAllAccountDeletionGuardsForTest();
      const healthyUser = makeFakeUser({ uid: 'healthyGoogleSignInUser' });
      let healthyEnsured = false;
      let healthyReady = false;
      let healthyBlocked = false;
      const okResult = await completeGoogleSignInWithGuard({
        resultUser: healthyUser,
        prefLang: 'en',
        prefMode: 'new',
        isDeletionGuardActive: () => false,
        syncDeletionState: () => {},
        ensureProfile: async () => {
          healthyEnsured = true;
        },
        onProfileReady: () => {
          healthyReady = true;
        },
        onBlocked: () => {
          healthyBlocked = true;
        },
      });
      assert.equal(okResult, true);
      assert.equal(healthyEnsured, true);
      assert.equal(healthyReady, true);
      assert.equal(healthyBlocked, false);
    },
  },
  {
    name: 'Step 6.4.4: replaceUserMessageAndTruncateInChat blocks after loadMessageIds when replacedMessageIds is empty',
    run: async () => {
      resetAllAccountDeletionGuardsForTest();
      const uid = 'emptyReplacedIdsGuardUser';
      let loadCalls = 0;
      let chunkCommits = 0;
      let finalReplaceCommits = 0;

      const replacePort: ReplaceMessagePort = {
        async loadMessageIds() {
          loadCalls += 1;
          markAccountFirestoreFailed(uid);
          return ['m1', 'm2', 'm3'];
        },
        async commitDeleteIdsBatch() {
          chunkCommits += 1;
        },
        async commitTruncateAndReplace() {
          finalReplaceCommits += 1;
        },
      };

      await assert.rejects(
        () =>
          replaceUserMessageAndTruncateInChat(
            {
              uid,
              chatId: 'chat_1',
              language: 'en',
              learningMode: 'new',
              editedIndex: 1,
              replacedMessageIds: [],
              editedMessage: { text: 'Edited prompt after reload' },
            },
            replacePort
          ),
        (err: unknown) => err instanceof AccountDeletionBlockedError
      );
      assert.equal(loadCalls, 1);
      assert.equal(chunkCommits, 0);
      assert.equal(finalReplaceCommits, 0);
    },
  },
];

async function main() {
  let failed = 0;
  for (const tc of tests) {
    try {
      await tc.run();
      console.log(`PASS: ${tc.name}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL: ${tc.name}`);
      console.error(err);
    }
  }
  resetAllAccountDeletionGuardsForTest();
  console.log(`\nTotal: ${tests.length}, Passed: ${tests.length - failed}, Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

await main();
