import assert from 'node:assert/strict';
import {
  clearGuestConceptMastery,
  createInitialConceptPerformance,
  loadGuestConceptMastery,
  saveGuestConceptMastery,
} from './adaptiveEngine';
import {
  deleteAllUserFirestoreData,
  type AccountFirestoreDeletionSummary,
} from './accountDataDeletion';
import {
  deleteAllUserChats,
  deleteUserChat,
  deleteUserProfile,
  SAFE_DELETE_BATCH_SIZE,
  type ChatDeletionPort,
} from './chatStorage';
import {
  deleteAllConceptMastery,
  type MasteryDeletionPort,
} from './conceptMasteryStorage';

interface SimulatedStore {
  profiles: Set<string>;
  chats: Map<string, Map<string, Set<string>>>; // uid -> chatId -> messageIds
  conceptMastery: Map<string, Set<string>>; // uid -> conceptKeys
  dailyUsage: Map<string, Record<string, number>>;
  operationLog: string[];
  batchSizes: number[];
}

function createSimulatedStore(seed?: {
  profiles?: string[];
  chats?: Record<string, Record<string, string[]>>;
  conceptMastery?: Record<string, string[]>;
  dailyUsage?: Record<string, Record<string, number>>;
}): SimulatedStore {
  const store: SimulatedStore = {
    profiles: new Set(seed?.profiles ?? []),
    chats: new Map(),
    conceptMastery: new Map(),
    dailyUsage: new Map(Object.entries(seed?.dailyUsage ?? {})),
    operationLog: [],
    batchSizes: [],
  };

  if (seed?.chats) {
    for (const [uid, chatMap] of Object.entries(seed.chats)) {
      const uidChats = new Map<string, Set<string>>();
      for (const [chatId, msgIds] of Object.entries(chatMap)) {
        uidChats.set(chatId, new Set(msgIds));
      }
      store.chats.set(uid, uidChats);
    }
  }

  if (seed?.conceptMastery) {
    for (const [uid, keys] of Object.entries(seed.conceptMastery)) {
      store.conceptMastery.set(uid, new Set(keys));
    }
  }

  return store;
}

function createSimulatedPorts(
  store: SimulatedStore,
  hooks?: {
    onListChatIds?: () => void;
    onDeleteMessagesBatch?: (chatId: string, batchSize: number) => void;
    onDeleteChatDoc?: (chatId: string) => void;
    onDeleteMasteryBatch?: (batchSize: number) => void;
    onDeleteProfile?: () => void;
  }
): { chatPort: ChatDeletionPort; masteryPort: MasteryDeletionPort } {
  const chatPort: ChatDeletionPort = {
    async listChatIdsPage(uid, pageSize) {
      assert.ok(pageSize >= 1 && pageSize <= SAFE_DELETE_BATCH_SIZE, `Unsafe chat pageSize ${pageSize}`);
      hooks?.onListChatIds?.();
      const uidChats = store.chats.get(uid);
      if (!uidChats) return [];
      return Array.from(uidChats.keys()).slice(0, pageSize);
    },
    async listChatMessageIdsPage(uid, chatId, pageSize) {
      assert.ok(pageSize >= 1 && pageSize <= SAFE_DELETE_BATCH_SIZE, `Unsafe msg pageSize ${pageSize}`);
      const msgSet = store.chats.get(uid)?.get(chatId);
      if (!msgSet) return [];
      return Array.from(msgSet).slice(0, pageSize);
    },
    async deleteChatMessagesBatch(uid, chatId, messageIds) {
      assert.ok(
        messageIds.length <= SAFE_DELETE_BATCH_SIZE,
        `Batch size ${messageIds.length} exceeded safe limit ${SAFE_DELETE_BATCH_SIZE}`
      );
      hooks?.onDeleteMessagesBatch?.(chatId, messageIds.length);
      const chatMap = store.chats.get(uid);
      const msgSet = chatMap?.get(chatId);
      // Mirrors firestore.rules:419: parent chat doc MUST still exist when deleting messages
      if (!msgSet) {
        const err = new Error('Missing parent chat document during message delete');
        (err as Error & { code?: string }).code = 'permission-denied';
        throw err;
      }
      store.batchSizes.push(messageIds.length);
      for (const id of messageIds) {
        msgSet.delete(id);
      }
      store.operationLog.push(`deleteMessages:${uid}/${chatId}:${messageIds.length}`);
    },
    async deleteChatDoc(uid, chatId) {
      hooks?.onDeleteChatDoc?.(chatId);
      const chatMap = store.chats.get(uid);
      const msgSet = chatMap?.get(chatId);
      if (!msgSet) {
        const err = new Error('Missing chat document on delete');
        (err as Error & { code?: string }).code = 'permission-denied';
        throw err;
      }
      // Verify all messages for this chat were deleted BEFORE parent chat delete
      assert.equal(
        msgSet.size,
        0,
        `Chat ${chatId} deleted while ${msgSet.size} messages still existed`
      );
      chatMap?.delete(chatId);
      store.operationLog.push(`deleteChat:${uid}/${chatId}`);
    },
    async profileExists(uid) {
      store.operationLog.push(`profileExists:${uid}`);
      return store.profiles.has(uid);
    },
    async deleteProfileDoc(uid) {
      hooks?.onDeleteProfile?.();
      // Mirrors firestore.rules:332: resource != null
      if (!store.profiles.has(uid)) {
        const err = new Error('Missing profile document on delete');
        (err as Error & { code?: string }).code = 'permission-denied';
        throw err;
      }
      store.profiles.delete(uid);
      store.operationLog.push(`deleteProfile:${uid}`);
    },
  };

  const masteryPort: MasteryDeletionPort = {
    async listMasteryIdsPage(uid, pageSize) {
      assert.ok(pageSize >= 1 && pageSize <= SAFE_DELETE_BATCH_SIZE, `Unsafe mastery pageSize ${pageSize}`);
      const keySet = store.conceptMastery.get(uid);
      if (!keySet) return [];
      return Array.from(keySet).slice(0, pageSize);
    },
    async deleteMasteryBatch(uid, conceptKeys) {
      assert.ok(
        conceptKeys.length <= SAFE_DELETE_BATCH_SIZE,
        `Mastery batch size ${conceptKeys.length} exceeded safe limit ${SAFE_DELETE_BATCH_SIZE}`
      );
      hooks?.onDeleteMasteryBatch?.(conceptKeys.length);
      const keySet = store.conceptMastery.get(uid);
      if (!keySet) return;
      store.batchSizes.push(conceptKeys.length);
      for (const k of conceptKeys) {
        keySet.delete(k);
      }
      store.operationLog.push(`deleteMastery:${uid}:${conceptKeys.length}`);
    },
  };

  return { chatPort, masteryPort };
}

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [
  {
    name: 'Paginates deletion beyond UI limits (>100 chats, >500 messages, >200 mastery records) with <=400 batch sizes',
    run: async () => {
      const uid = 'userA';
      const userAChats: Record<string, string[]> = {};

      // 125 chats (> 100 UI limit); chat_000 has 850 messages (> 500 UI limit), others have 2 messages
      for (let c = 0; c < 125; c++) {
        const chatId = `chat_${String(c).padStart(3, '0')}`;
        const msgCount = c === 0 ? 850 : 2;
        userAChats[chatId] = Array.from({ length: msgCount }, (_, m) => `msg_${m}`);
      }

      // 450 conceptMastery records (> 200 UI limit)
      const masteryA = Array.from({ length: 450 }, (_, i) => `cm_${i}`);

      const store = createSimulatedStore({
        profiles: [uid, 'userB'],
        chats: {
          [uid]: userAChats,
          userB: { chat_other: ['m1', 'm2'] },
        },
        conceptMastery: {
          [uid]: masteryA,
          userB: ['cm_other'],
        },
        dailyUsage: {
          [`${uid}_2026_11_30`]: { explain: 3, chat: 2 },
        },
      });

      const { chatPort, masteryPort } = createSimulatedPorts(store);
      const summary: AccountFirestoreDeletionSummary = await deleteAllUserFirestoreData(uid, {
        chatOptions: { port: chatPort },
        masteryOptions: { port: masteryPort },
      });

      assert.equal(summary.deletedChats, 125);
      assert.equal(summary.deletedMessages, 850 + 124 * 2);
      assert.equal(summary.deletedConceptMastery, 450);
      assert.equal(summary.deletedProfile, true);

      // Verify all batches obeyed <= 400 operations per batch
      assert.ok(store.batchSizes.length > 0);
      for (const size of store.batchSizes) {
        assert.ok(size >= 1 && size <= 400);
      }
      // Specifically verify chat_000 (850 msgs) split into 400 + 400 + 50
      assert.equal(store.operationLog[0], 'deleteMessages:userA/chat_000:400');
      assert.equal(store.operationLog[1], 'deleteMessages:userA/chat_000:400');
      assert.equal(store.operationLog[2], 'deleteMessages:userA/chat_000:50');
      assert.equal(store.operationLog[3], 'deleteChat:userA/chat_000');

      // Verify userA collections and profile are completely cleared
      assert.equal(store.chats.get(uid)?.size ?? 0, 0);
      assert.equal(store.conceptMastery.get(uid)?.size ?? 0, 0);
      assert.equal(store.profiles.has(uid), false);

      // Verify dailyUsage and other users remain completely untouched
      assert.equal(store.dailyUsage.has(`${uid}_2026_11_30`), true);
      assert.equal(store.profiles.has('userB'), true);
      assert.equal(store.chats.get('userB')?.get('chat_other')?.size, 2);
      assert.equal(store.conceptMastery.get('userB')?.size, 1);
    },
  },
  {
    name: 'Orchestration deletes messages before parent chats, conceptMastery next, and profile strictly LAST',
    run: async () => {
      const uid = 'userOrder';
      const store = createSimulatedStore({
        profiles: [uid],
        chats: {
          [uid]: {
            chat1: ['m1', 'm2', 'm3'],
            chat2: ['m4'],
          },
        },
        conceptMastery: {
          [uid]: ['cm1', 'cm2', 'cm3'],
        },
      });

      const { chatPort, masteryPort } = createSimulatedPorts(store);
      await deleteAllUserFirestoreData(uid, {
        chatOptions: { port: chatPort },
        masteryOptions: { port: masteryPort },
      });

      const lastOp = store.operationLog[store.operationLog.length - 1];
      assert.equal(lastOp, `deleteProfile:${uid}`);

      const lastChatIdx = Math.max(
        store.operationLog.indexOf(`deleteChat:${uid}/chat1`),
        store.operationLog.indexOf(`deleteChat:${uid}/chat2`)
      );
      const masteryIdx = store.operationLog.findIndex((op) =>
        op.startsWith(`deleteMastery:${uid}:`)
      );
      const profileIdx = store.operationLog.indexOf(`deleteProfile:${uid}`);

      assert.ok(lastChatIdx >= 0);
      assert.ok(masteryIdx > lastChatIdx, 'conceptMastery must delete after all chats');
      assert.ok(profileIdx > masteryIdx, 'profile must delete strictly after conceptMastery');
    },
  },
  {
    name: 'Single deleteUserChat helper paginates >500 messages in <=400 batches before deleting parent chat',
    run: async () => {
      const uid = 'userSingle';
      const msgIds = Array.from({ length: 920 }, (_, i) => `m_${i}`);
      const store = createSimulatedStore({
        profiles: [uid],
        chats: {
          [uid]: {
            bigChat: msgIds,
            keepChat: ['k1'],
          },
        },
      });
      const { chatPort } = createSimulatedPorts(store);

      await deleteUserChat(uid, 'bigChat', { port: chatPort });

      assert.equal(store.chats.get(uid)?.has('bigChat'), false);
      assert.equal(store.chats.get(uid)?.get('keepChat')?.size, 1);
      assert.deepEqual(store.operationLog, [
        `deleteMessages:${uid}/bigChat:400`,
        `deleteMessages:${uid}/bigChat:400`,
        `deleteMessages:${uid}/bigChat:120`,
        `deleteChat:${uid}/bigChat`,
      ]);
    },
  },
  {
    name: 'deleteAllConceptMastery clamps oversized batchSize to <=400 and paginates all records',
    run: async () => {
      const uid = 'userMastery';
      const keys = Array.from({ length: 520 }, (_, i) => `cm_${i}`);
      const store = createSimulatedStore({
        conceptMastery: { [uid]: keys },
      });
      const { masteryPort } = createSimulatedPorts(store);

      const res = await deleteAllConceptMastery(uid, {
        port: masteryPort,
        batchSize: 9999, // intentionally oversized, must clamp to 400
      });

      assert.equal(res.deletedRecords, 520);
      assert.equal(store.conceptMastery.get(uid)?.size, 0);
      assert.deepEqual(store.batchSizes, [400, 120]);
    },
  },
  {
    name: 'Failure propagation stops execution immediately and never deletes user profile',
    run: async () => {
      const uid = 'userFail';
      const store = createSimulatedStore({
        profiles: [uid],
        chats: {
          [uid]: {
            c1: Array.from({ length: 5 }, (_, i) => `m_${i}`),
            c2: ['m_0'],
          },
        },
        conceptMastery: { [uid]: ['cm_1', 'cm_2'] },
      });

      let batchCalls = 0;
      const { chatPort, masteryPort } = createSimulatedPorts(store, {
        onDeleteMessagesBatch() {
          batchCalls += 1;
          if (batchCalls === 2) {
            const err = new Error('Simulated network drop');
            (err as Error & { code?: string }).code = 'unavailable';
            throw err;
          }
        },
      });

      let caught: unknown;
      try {
        await deleteAllUserFirestoreData(uid, {
          batchSize: 3,
          chatOptions: { port: chatPort },
          masteryOptions: { port: masteryPort },
        });
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof Error, 'Failure must propagate');
      assert.equal((caught as Error & { code?: string }).code, 'unavailable');
      // Parent chat c1, conceptMastery, and profile MUST NOT have been deleted after failure
      assert.equal(store.chats.get(uid)?.has('c1'), true);
      assert.equal(store.conceptMastery.get(uid)?.size, 2);
      assert.equal(store.profiles.has(uid), true);
    },
  },
  {
    name: 'Retry after partial failure and repeated execution are safe and idempotent',
    run: async () => {
      const uid = 'userRetry';
      const store = createSimulatedStore({
        profiles: [uid],
        chats: {
          [uid]: {
            c1: ['m1', 'm2'],
            c2: ['m3', 'm4', 'm5'],
          },
        },
        conceptMastery: { [uid]: ['cm1', 'cm2', 'cm3', 'cm4', 'cm5'] },
      });

      let failOnce = true;
      const failingPorts = createSimulatedPorts(store, {
        onDeleteMasteryBatch() {
          if (failOnce) {
            failOnce = false;
            const err = new Error('Transient Firestore error');
            (err as Error & { code?: string }).code = 'unavailable';
            throw err;
          }
        },
      });

      await assert.rejects(
        () =>
          deleteAllUserFirestoreData(uid, {
            batchSize: 2,
            chatOptions: { port: failingPorts.chatPort },
            masteryOptions: { port: failingPorts.masteryPort },
          }),
        /Cloud storage is temporarily unavailable/
      );

      // Chats finished, conceptMastery still intact, profile still intact
      assert.equal(store.chats.get(uid)?.size, 0);
      assert.equal(store.conceptMastery.get(uid)?.size, 5);
      assert.equal(store.profiles.has(uid), true);

      // Retry without transient error finishes remaining deletions cleanly
      const retryPorts = createSimulatedPorts(store);
      const retrySummary = await deleteAllUserFirestoreData(uid, {
        batchSize: 2,
        chatOptions: { port: retryPorts.chatPort },
        masteryOptions: { port: retryPorts.masteryPort },
      });

      assert.equal(retrySummary.deletedChats, 0);
      assert.equal(retrySummary.deletedMessages, 0);
      assert.equal(retrySummary.deletedConceptMastery, 5);
      assert.equal(retrySummary.deletedProfile, true);
      assert.equal(store.profiles.has(uid), false);

      // Third run (fully empty + missing profile) succeeds idempotently without permission-denied
      const thirdSummary = await deleteAllUserFirestoreData(uid, {
        batchSize: 2,
        chatOptions: { port: retryPorts.chatPort },
        masteryOptions: { port: retryPorts.masteryPort },
      });
      assert.deepEqual(thirdSummary, {
        deletedChats: 0,
        deletedMessages: 0,
        deletedConceptMastery: 0,
        deletedProfile: false,
      });
    },
  },
  {
    name: 'deleteUserProfile propagates permission errors and rejects invalid UIDs without deleting',
    run: async () => {
      const store = createSimulatedStore({ profiles: ['validUser'] });
      const { chatPort } = createSimulatedPorts(store, {
        onDeleteProfile() {
          const err = new Error('Permission denied');
          (err as Error & { code?: string }).code = 'permission-denied';
          throw err;
        },
      });

      await assert.rejects(() => deleteUserProfile('../bad/uid', { port: chatPort }), /Invalid user/);
      await assert.rejects(() => deleteAllUserChats('../bad/uid', { port: chatPort }), /Invalid user/);
      await assert.rejects(() => deleteUserProfile('validUser', { port: chatPort }), /verified Google/);
      assert.equal(store.profiles.has('validUser'), true);
    },
  },
  {
    name: 'clearGuestConceptMastery clears guest Adaptive Practice sessionStorage without touching unrelated keys',
    run: () => {
      const backing = new Map<string, string>();
      const fakeStorage = {
        getItem: (k: string) => backing.get(k) ?? null,
        setItem: (k: string, v: string) => {
          backing.set(k, v);
        },
        removeItem: (k: string) => {
          backing.delete(k);
        },
      };

      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = { sessionStorage: fakeStorage };

      try {
        fakeStorage.setItem('unrelated_ui_flag', '1');
        saveGuestConceptMastery([
          createInitialConceptPerformance('Quadratic Equations', 'Factoring', 2),
        ]);
        assert.equal(loadGuestConceptMastery().length, 1);

        clearGuestConceptMastery();
        assert.equal(loadGuestConceptMastery().length, 0);
        assert.equal(fakeStorage.getItem('unrelated_ui_flag'), '1');
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as { window?: unknown }).window;
        } else {
          (globalThis as { window?: unknown }).window = prevWindow;
        }
      }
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
  console.log(`\nTotal: ${tests.length}, Passed: ${tests.length - failed}, Failed: ${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

await main();
