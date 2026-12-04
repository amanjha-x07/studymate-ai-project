import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PrivacyNoticeModal } from '../components/PrivacyNoticeModal.tsx';
import { ChatSidebar } from '../components/ChatSidebar.tsx';
import {
  clearAccountDeletionBlock,
  hasAccountFirestoreDeleted,
  hasAccountFirestoreFailed,
  hasAccountFullyDeleted,
  isAccountWriteBlocked,
  markAccountFirestoreDeleted,
  markAccountFirestoreFailed,
  markAccountFullyDeleted,
  resetAllAccountDeletionGuardsForTest,
} from './accountDeletionGuard.ts';
import {
  createInitialConceptPerformance,
  loadGuestConceptMastery,
  saveGuestConceptMastery,
} from './adaptiveEngine.ts';
import {
  classifyAuthTransition,
  clearTransientUserState,
} from './sessionCleanup.ts';
import type {
  ChatApiMessage,
  ChatMessage,
  ComposerMode,
  ConceptPerformance,
  DailyQuotaSummary,
  ImageAttachment,
  SavedChatSession,
  StudyFeature,
} from '../types/study.ts';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

function createFakeStorage() {
  const store = new Map<string, string>();
  return {
    store,
    storage: {
      get length() {
        return store.size;
      },
      key(idx: number) {
        return Array.from(store.keys())[idx] ?? null;
      },
      getItem(k: string) {
        return store.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        store.set(k, v);
      },
      removeItem(k: string) {
        store.delete(k);
      },
      clear() {
        store.clear();
      },
    } as Storage,
  };
}

const tests: TestCase[] = [
  {
    name: 'classifyAuthTransition preserves initial hydration and same-user renders while resetting on sign-out and account switching',
    run: () => {
      // 1. Initial hydration / page refresh: never wipes guest sessionStorage or active draft
      assert.equal(
        classifyAuthTransition({
          prevUid: null,
          currentUid: 'anon_1',
          wasGoogle: false,
          isGoogleUser: false,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'none'
      );
      assert.equal(
        classifyAuthTransition({
          prevUid: null,
          currentUid: 'google_1',
          wasGoogle: false,
          isGoogleUser: true,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'none'
      );

      // 2. Same user remains signed in (normal re-renders / token refreshes)
      assert.equal(
        classifyAuthTransition({
          prevUid: 'google_1',
          currentUid: 'google_1',
          wasGoogle: true,
          isGoogleUser: true,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'none'
      );
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon_1',
          currentUid: 'anon_1',
          wasGoogle: false,
          isGoogleUser: false,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'none'
      );

      // 3. Guest -> Google linkWithPopup (same UID upgrade)
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon_1',
          currentUid: 'anon_1',
          wasGoogle: false,
          isGoogleUser: true,
          hasPendingGuestMigration: true,
          deletionBlocking: false,
        }),
        'none'
      );

      // 4. Guest -> Google sign-in into existing Google account (different UID upgrade)
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon_1',
          currentUid: 'google_1',
          wasGoogle: false,
          isGoogleUser: true,
          hasPendingGuestMigration: true,
          deletionBlocking: false,
        }),
        'guest-upgrade'
      );

      // 5. Guest -> Google blocked by deletion guard or without pending migration -> reset
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon_1',
          currentUid: 'google_blocked',
          wasGoogle: false,
          isGoogleUser: true,
          hasPendingGuestMigration: true,
          deletionBlocking: true,
        }),
        'reset'
      );
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon_1',
          currentUid: 'google_1',
          wasGoogle: false,
          isGoogleUser: true,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'reset'
      );

      // 6. Sign-out (Google -> null, Google -> anon_2, tier downgrade on same UID, or guest -> null)
      assert.equal(
        classifyAuthTransition({
          prevUid: 'google_1',
          currentUid: null,
          wasGoogle: true,
          isGoogleUser: false,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'reset'
      );
      assert.equal(
        classifyAuthTransition({
          prevUid: 'google_1',
          currentUid: 'anon_2',
          wasGoogle: true,
          isGoogleUser: false,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'reset'
      );
      assert.equal(
        classifyAuthTransition({
          prevUid: 'uid_same',
          currentUid: 'uid_same',
          wasGoogle: true,
          isGoogleUser: false,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'reset'
      );

      // 7. Direct account switch (Google A -> Google B, Guest A -> Guest B)
      assert.equal(
        classifyAuthTransition({
          prevUid: 'google_1',
          currentUid: 'google_2',
          wasGoogle: true,
          isGoogleUser: true,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'reset'
      );
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon_1',
          currentUid: 'anon_2',
          wasGoogle: false,
          isGoogleUser: false,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'reset'
      );
    },
  },
  {
    name: 'clearTransientUserState clears all audited UI state and studymate_guest_concept_mastery_v1 without touching unrelated sessionStorage keys',
    run: () => {
      const fakeSession = createFakeStorage();
      const fakeLocal = createFakeStorage();
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = {
        sessionStorage: fakeSession.storage,
        localStorage: fakeLocal.storage,
      };

      try {
        // Seed guest mastery + an unrelated sessionStorage key
        const masterySample = createInitialConceptPerformance('Operating Systems', 'Deadlocks', 2);
        saveGuestConceptMastery([masterySample]);
        fakeSession.storage.setItem('unrelated_tab_key', 'keep-me');
        fakeLocal.storage.setItem('studymate_acct_del_v1:otherUid', '{"uid":"otherUid"}');
        assert.equal(loadGuestConceptMastery().length, 1);

        let activeChatId: string | null = 'chat_123';
        let savedChats: SavedChatSession[] = [
          {
            id: 'chat_123',
            ownerId: 'google_1',
            title: 'Private Study Chat',
            language: 'en',
            learningMode: 'new',
            messageCount: 2,
            lastMessagePreview: 'Secret preview',
            createdAtMs: 1,
            updatedAtMs: 2,
          },
        ];
        let chatsLoading = true;
        let loadingSavedChat = true;
        let messages: ChatMessage[] = [
          { id: 'm1', role: 'user', text: 'Private prompt', timestamp: 1 },
        ];
        let chatApiHistory: ChatApiMessage[] = [{ role: 'user', text: 'Private prompt' }];
        let inputText = 'Unsent sensitive draft';
        let attachedImage: ImageAttachment | undefined = {
          name: 'homework.png',
          mimeType: 'image/png',
          data: 'ZmFrZQ==',
          previewUrl: 'data:image/png;base64,ZmFrZQ==',
        };
        let modeOverride: ComposerMode = 'solve';
        let lastTopicContext = 'Organic Chemistry';
        let isSending = true;
        let sendingFeature: StudyFeature = 'solve';
        let requestError: string | null = 'Previous error';
        let composerError: string | null = 'Composer error';
        let practiceTopic: string | null = 'Linear Algebra';
        let practiceTopicDraft = 'Linear Algebra Draft';
        let practiceTopicError: string | null = 'Draft error';
        const zeroCounts = { explain: 0, solve: 0, notes: 0, quiz: 0, practice: 0, chat: 0 };
        let quotaSummary: DailyQuotaSummary | null = {
          tier: 'google',
          dateKey: '2026_12_01',
          totalLimit: 25,
          totalUsed: 4,
          totalRemaining: 21,
          imageSolvingAllowed: true,
          resetAtUtc: '2026-12-02T00:00:00.000Z',
          limits: { ...zeroCounts, explain: 25, solve: 25, notes: 25, quiz: 25, practice: 25, chat: 25 },
          used: { ...zeroCounts, chat: 4 },
          remaining: { ...zeroCounts, explain: 21, solve: 21, notes: 21, quiz: 21, practice: 21, chat: 21 },
        };
        let masteryRecords: ConceptPerformance[] = [masterySample];

        clearTransientUserState({
          setActiveChatId: (v) => {
            activeChatId = v;
          },
          setSavedChats: (v) => {
            savedChats = v;
          },
          setChatsLoading: (v) => {
            chatsLoading = v;
          },
          setLoadingSavedChat: (v) => {
            loadingSavedChat = v;
          },
          setMessages: (v) => {
            messages = v;
          },
          setChatApiHistory: (v) => {
            chatApiHistory = v;
          },
          setInputText: (v) => {
            inputText = v;
          },
          setAttachedImage: (v) => {
            attachedImage = v;
          },
          setModeOverride: (v) => {
            modeOverride = v;
          },
          setLastTopicContext: (v) => {
            lastTopicContext = v;
          },
          setIsSending: (v) => {
            isSending = v;
          },
          setSendingFeature: (v) => {
            sendingFeature = v;
          },
          setRequestError: (v) => {
            requestError = v;
          },
          setComposerError: (v) => {
            composerError = v;
          },
          setPracticeTopic: (v) => {
            practiceTopic = v;
          },
          setPracticeTopicDraft: (v) => {
            practiceTopicDraft = v;
          },
          setPracticeTopicError: (v) => {
            practiceTopicError = v;
          },
          setQuotaSummary: (v) => {
            quotaSummary = v;
          },
          setMasteryRecords: (v) => {
            masteryRecords = v;
          },
        });

        assert.equal(activeChatId, null);
        assert.deepEqual(savedChats, []);
        assert.equal(chatsLoading, false);
        assert.equal(loadingSavedChat, false);
        assert.deepEqual(messages, []);
        assert.deepEqual(chatApiHistory, []);
        assert.equal(inputText, '');
        assert.equal(attachedImage, undefined);
        assert.equal(modeOverride, 'auto');
        assert.equal(lastTopicContext, '');
        assert.equal(isSending, false);
        assert.equal(sendingFeature, 'chat');
        assert.equal(requestError, null);
        assert.equal(composerError, null);
        assert.equal(practiceTopic, null);
        assert.equal(practiceTopicDraft, '');
        assert.equal(practiceTopicError, null);
        assert.equal(quotaSummary, null);
        assert.deepEqual(masteryRecords, []);

        assert.equal(
          fakeSession.storage.getItem('studymate_guest_concept_mastery_v1'),
          null,
          'studymate_guest_concept_mastery_v1 must be removed from sessionStorage'
        );
        assert.deepEqual(loadGuestConceptMastery(), []);
        assert.equal(fakeSession.storage.getItem('unrelated_tab_key'), 'keep-me');
        assert.equal(
          fakeLocal.storage.getItem('studymate_acct_del_v1:otherUid'),
          '{"uid":"otherUid"}',
          'Cleanup must never delete another account guard record'
        );
        saveGuestConceptMastery([masterySample]);
        assert.ok(fakeSession.storage.getItem('studymate_guest_concept_mastery_v1'));
        saveGuestConceptMastery([]);
        assert.equal(fakeSession.storage.getItem('studymate_guest_concept_mastery_v1'), null);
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
    name: 'AuthContext failed sign-out preserves session & deletion retry protection, while successful sign-out preserves partial deletion retry blocks per UID',
    run: () => {
      const fakeLocal = createFakeStorage();
      const fakeSession = createFakeStorage();
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = {
        localStorage: fakeLocal.storage,
        sessionStorage: fakeSession.storage,
      };

      try {
        resetAllAccountDeletionGuardsForTest();

        // Simulate retry-pending UID 'uid_retry' and another unrelated UID 'uid_other'
        markAccountFirestoreFailed('uid_retry');
        assert.equal(hasAccountFirestoreFailed('uid_retry'), true);
        assert.equal(isAccountWriteBlocked('uid_retry'), true);
        assert.equal(isAccountWriteBlocked('uid_other'), false);

        // Simulate partial auth error ('firestore-deleted')
        markAccountFirestoreDeleted('uid_partial');
        assert.equal(hasAccountFirestoreDeleted('uid_partial'), true);
        assert.equal(isAccountWriteBlocked('uid_partial'), true);

        // Simulate completed tombstone ('deleted')
        markAccountFullyDeleted('uid_done');
        assert.equal(hasAccountFullyDeleted('uid_done'), true);

        // Verify AuthContext.tsx signOutUser ordering & guards:
        // 1. await signOut(auth) runs BEFORE clearing user, profileReady, or guest sessionStorage
        // 2. Retry-pending states (firestore-deleted, firestore-failed) and deleted tombstones are NOT cleared on sign-out
        // 3. Catch block keeps active user state intact and returns false
        const authCtxSrc = fs.readFileSync(path.resolve('src/contexts/AuthContext.tsx'), 'utf8');
        const signOutMatch = authCtxSrc.match(
          /const signOutUser = useCallback\(async \(\): Promise<boolean> => \{[\s\S]*?\n  \}, \[user\?\.uid\]\);/
        );
        assert.ok(signOutMatch, 'Expected signOutUser block in AuthContext.tsx');
        const signOutBody = signOutMatch[0];

        const signOutAwaitIdx = signOutBody.indexOf('await signOut(auth);');
        const clearProfileIdx = signOutBody.indexOf('setProfileReady(false);');
        const clearUserIdx = signOutBody.indexOf('setUser(null);');
        const clearMasteryIdx = signOutBody.indexOf('clearGuestConceptMastery();');
        assert.ok(signOutAwaitIdx > 0);
        assert.ok(clearProfileIdx > signOutAwaitIdx, 'setProfileReady(false) must run only after await signOut(auth)');
        assert.ok(clearUserIdx > signOutAwaitIdx, 'setUser(null) must run only after await signOut(auth)');
        assert.ok(clearMasteryIdx > signOutAwaitIdx, 'clearGuestConceptMastery() must run only after await signOut(auth)');

        assert.match(signOutBody, /!hasAccountFullyDeleted\(activeUid\)/);
        assert.match(signOutBody, /!hasAccountFirestoreDeleted\(activeUid\)/);
        assert.match(signOutBody, /!hasAccountFirestoreFailed\(activeUid\)/);
        assert.match(signOutBody, /catch[\s\S]*return false;/);

        // Verify transient lock cleared by clearAccountDeletionBlock still leaves retry-pending/deleted UIDs blocked when guarded
        clearAccountDeletionBlock('uid_transient_only');
        assert.equal(isAccountWriteBlocked('uid_transient_only'), false);
        assert.equal(isAccountWriteBlocked('uid_retry'), true);
        assert.equal(isAccountWriteBlocked('uid_partial'), true);
        assert.equal(isAccountWriteBlocked('uid_done'), true);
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
    name: 'App.tsx and ChatSidebar.tsx wire quota reset, mastery cleanup after migration, and error-safe sign-out',
    run: () => {
      const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
      assert.match(appSrc, /classifyAuthTransition\(/);
      assert.match(appSrc, /clearTransientUserState\(/);
      assert.match(appSrc, /setQuotaSummary\(null\);\s*void getApiJson/);
      assert.match(appSrc, /clearGuestConceptMastery\(\);/);
      assert.match(appSrc, /const handleSignOut = useCallback\(async \(\) => \{/);
      assert.match(appSrc, /onSignOut=\{\(\) => void handleSignOut\(\)\}/);

      const sidebarSrc = fs.readFileSync(path.resolve('src/components/ChatSidebar.tsx'), 'utf8');
      assert.match(sidebarSrc, /useEffect\(\(\) => \{[\s\S]*setEditingChatId\(null\)[\s\S]*\[user\?\.uid, isSignedIn\]\)/);

      const guestSidebarHtml = renderToStaticMarkup(
        React.createElement(ChatSidebar, {
          isSignedIn: false,
          user: null,
          chats: [],
          activeChatId: null,
          chatsLoading: false,
          inPracticeView: false,
          onNewChat: () => {},
          onSelectChat: () => {},
          onRenameChat: async () => {},
          onDeleteChat: async () => {},
          onOpenAuth: () => {},
          onOpenPractice: () => {},
          onOpenSettings: () => {},
          onSignOut: () => {},
        })
      );
      assert.ok(guestSidebarHtml.includes('Guest Session'));
      assert.ok(!guestSidebarHtml.includes('Private Study Chat'));
    },
  },
  {
    name: 'PrivacyNoticeModal displays December 1, 2026 and accurately discloses studymate_acct_del_v1:{uid} purpose and retention without leaking private data',
    run: () => {
      const html = renderToStaticMarkup(
        React.createElement(PrivacyNoticeModal, {
          isOpen: true,
          onClose: () => {},
        })
      );

      assert.ok(html.includes('Last Updated: December 1, 2026'));
      assert.ok(!html.includes('November 30, 2026'));
      assert.ok(html.includes('studymate_acct_del_v1:{uid}'));
      assert.ok(html.includes('localStorage'));
      assert.ok(html.includes('sessionStorage'));
      assert.ok(html.includes('5 minutes'));
      assert.ok(html.includes('do not expire automatically'));
      assert.ok(html.includes('1 hour'));
      assert.ok(html.includes('cross-request AI response caching is disabled'));
      assert.ok(!html.includes('optional short-lived in-memory response caches'));
      // Must not expose any real user identifiers or account email
      assert.ok(!html.includes('googleUser'));
      assert.ok(!html.includes('@gmail.com'));
    },
  },
];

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
process.exit(failed > 0 ? 1 : 0);
