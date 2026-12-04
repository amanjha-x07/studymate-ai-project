import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';

const DEMO_PROJECT_ID = 'demo-studymate-rules-test';
const EMULATOR_HOST = '127.0.0.1';
const EMULATOR_PORT = 8088;

function getDb(context: RulesTestContext): Firestore {
  return context.firestore() as unknown as Firestore;
}

function getCurrentUtcDateKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}_${now.getUTCMonth() + 1}_${now.getUTCDate()}`;
}

function makeValidProfileData(uid: string, email = `${uid}@example.com`) {
  const now = Timestamp.now();
  return {
    uid,
    displayName: `Student ${uid}`,
    email,
    preferredLanguage: 'en',
    preferredMode: 'new',
    createdAt: now,
    updatedAt: now,
  };
}

function makeValidChatData(ownerId: string, messageCount = 1) {
  const now = Timestamp.now();
  return {
    ownerId,
    title: 'Quadratic Equations',
    language: 'en',
    learningMode: 'new',
    messageCount,
    lastMessagePreview: 'Solve x^2 - 5x + 6 = 0',
    createdAt: now,
    updatedAt: now,
  };
}

function makeValidMessageData(ownerId: string, chatId: string, text = 'Hello StudyMate') {
  return {
    ownerId,
    chatId,
    role: 'user',
    text,
    hasImage: false,
    imageName: '',
    featureKind: 'solve',
    composerMode: 'solve',
    createdAt: Timestamp.now(),
  };
}

function makeValidConceptMasteryData(ownerId: string, conceptKey: string) {
  const now = Timestamp.now();
  return {
    ownerId,
    conceptKey,
    conceptName: 'Factoring Quadratics',
    subjectTopic: 'Quadratic Equations',
    masteryScore: 70,
    difficultyLevel: 2,
    attempts: 4,
    correctCount: 3,
    streak: 2,
    recentOutcomes: [true, false, true, true],
    lastAdjustment: 'up',
    lastAdjustmentReason: 'Consistent accuracy on recent questions.',
    createdAt: now,
    updatedAt: now,
  };
}

function makeValidDailyUsageData(uid: string, dateKey: string) {
  const now = Timestamp.now();
  return {
    uid,
    dateKey,
    explain: 1,
    solve: 0,
    notes: 0,
    quiz: 0,
    practice: 0,
    chat: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function createVerifiedGoogleContext(testEnv: RulesTestEnvironment, uid: string) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: true,
    firebase: {
      sign_in_provider: 'google.com',
    },
  });
}

function createUnverifiedUserContext(testEnv: RulesTestEnvironment, uid: string) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: false,
    firebase: {
      sign_in_provider: 'google.com',
    },
  });
}

function createAnonymousContext(testEnv: RulesTestEnvironment, uid: string) {
  return testEnv.authenticatedContext(uid, {
    firebase: {
      sign_in_provider: 'anonymous',
    },
  });
}

interface RuleTestCase {
  name: string;
  run: (testEnv: RulesTestEnvironment) => Promise<void>;
}

const tests: RuleTestCase[] = [
  {
    name: 'Owner-only profile delete allowed for valid verified Google user',
    run: async (testEnv) => {
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        await setDoc(doc(getDb(adminCtx), 'users', 'userA'), makeValidProfileData('userA'));
      });

      const userACtx = createVerifiedGoogleContext(testEnv, 'userA');
      await assertSucceeds(deleteDoc(doc(getDb(userACtx), 'users', 'userA')));

      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const snap = await getDoc(doc(getDb(adminCtx), 'users', 'userA'));
        assert.equal(snap.exists(), false);
      });
    },
  },
  {
    name: 'Cross-user profile deletion denied',
    run: async (testEnv) => {
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        await setDoc(doc(getDb(adminCtx), 'users', 'userA'), makeValidProfileData('userA'));
      });

      const userBCtx = createVerifiedGoogleContext(testEnv, 'userB');
      await assertFails(deleteDoc(doc(getDb(userBCtx), 'users', 'userA')));

      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const snap = await getDoc(doc(getDb(adminCtx), 'users', 'userA'));
        assert.equal(snap.exists(), true);
      });
    },
  },
  {
    name: 'Anonymous and unauthenticated profile deletion denied',
    run: async (testEnv) => {
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const db = getDb(adminCtx);
        await setDoc(doc(db, 'users', 'userA'), makeValidProfileData('userA'));
        await setDoc(doc(db, 'users', 'anon1'), makeValidProfileData('anon1'));
      });

      const anonCtx = createAnonymousContext(testEnv, 'anon1');
      const unauthedCtx = testEnv.unauthenticatedContext();

      await assertFails(deleteDoc(doc(getDb(anonCtx), 'users', 'anon1')));
      await assertFails(deleteDoc(doc(getDb(anonCtx), 'users', 'userA')));
      await assertFails(deleteDoc(doc(getDb(unauthedCtx), 'users', 'userA')));
    },
  },
  {
    name: 'Unverified user profile deletion denied',
    run: async (testEnv) => {
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        await setDoc(
          doc(getDb(adminCtx), 'users', 'unverified1'),
          makeValidProfileData('unverified1')
        );
      });

      const unverifiedCtx = createUnverifiedUserContext(testEnv, 'unverified1');
      await assertFails(deleteDoc(doc(getDb(unverifiedCtx), 'users', 'unverified1')));
    },
  },
  {
    name: 'Missing profile deletion denied',
    run: async (testEnv) => {
      const userACtx = createVerifiedGoogleContext(testEnv, 'userA');
      await assertFails(deleteDoc(doc(getDb(userACtx), 'users', 'userA')));
    },
  },
  {
    name: 'Invalid profile schema deletion denied (missing field, ghost field, mismatched uid, bad mode)',
    run: async (testEnv) => {
      const base = makeValidProfileData('userA');

      // 1. Missing required email field
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const { email: _omitted, ...missingEmail } = base;
        await setDoc(doc(getDb(adminCtx), 'users', 'userA'), missingEmail);
      });
      const userACtx = createVerifiedGoogleContext(testEnv, 'userA');
      await assertFails(deleteDoc(doc(getDb(userACtx), 'users', 'userA')));

      // 2. Extra ghost field
      await testEnv.clearFirestore();
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        await setDoc(doc(getDb(adminCtx), 'users', 'userA'), {
          ...base,
          isAdmin: true,
        });
      });
      await assertFails(deleteDoc(doc(getDb(userACtx), 'users', 'userA')));

      // 3. Mismatched uid field
      await testEnv.clearFirestore();
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        await setDoc(doc(getDb(adminCtx), 'users', 'userA'), {
          ...base,
          uid: 'userB',
        });
      });
      await assertFails(deleteDoc(doc(getDb(userACtx), 'users', 'userA')));

      // 4. Invalid preferredMode enum
      await testEnv.clearFirestore();
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        await setDoc(doc(getDb(adminCtx), 'users', 'userA'), {
          ...base,
          preferredMode: 'unsupported-mode',
        });
      });
      await assertFails(deleteDoc(doc(getDb(userACtx), 'users', 'userA')));
    },
  },
  {
    name: 'dailyUsage deletion and list remain forbidden across verified, anonymous, and unauthenticated users',
    run: async (testEnv) => {
      const dateKey = getCurrentUtcDateKey();
      const googleUsageId = `userA_${dateKey}`;
      const anonUsageId = `anon1_${dateKey}`;

      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const db = getDb(adminCtx);
        await setDoc(doc(db, 'dailyUsage', googleUsageId), makeValidDailyUsageData('userA', dateKey));
        await setDoc(doc(db, 'dailyUsage', anonUsageId), makeValidDailyUsageData('anon1', dateKey));
      });

      const userACtx = createVerifiedGoogleContext(testEnv, 'userA');
      const anonCtx = createAnonymousContext(testEnv, 'anon1');
      const unauthedCtx = testEnv.unauthenticatedContext();

      await assertFails(deleteDoc(doc(getDb(userACtx), 'dailyUsage', googleUsageId)));
      await assertFails(deleteDoc(doc(getDb(anonCtx), 'dailyUsage', anonUsageId)));
      await assertFails(deleteDoc(doc(getDb(unauthedCtx), 'dailyUsage', googleUsageId)));
      await assertFails(getDocs(collection(getDb(userACtx), 'dailyUsage')));
      await assertFails(getDocs(collection(getDb(anonCtx), 'dailyUsage')));
    },
  },
  {
    name: 'dailyUsage enforces unified limits (10 guest, 25 verified Google) across all modes and monotonic +1 updates',
    run: async (testEnv) => {
      const dateKey = getCurrentUtcDateKey();
      const guestUsageId = `anonQuota_${dateKey}`;
      const googleUsageId = `googleQuota_${dateKey}`;

      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const db = getDb(adminCtx);
        // Existing guest doc across multiple modes totaling 9
        await setDoc(doc(db, 'dailyUsage', guestUsageId), {
          uid: 'anonQuota',
          dateKey,
          explain: 2,
          solve: 2,
          notes: 2,
          quiz: 1,
          practice: 1,
          chat: 1,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
        // Existing verified Google doc across multiple modes totaling 24
        await setDoc(doc(db, 'dailyUsage', googleUsageId), {
          uid: 'googleQuota',
          dateKey,
          explain: 5,
          solve: 5,
          notes: 4,
          quiz: 4,
          practice: 3,
          chat: 3,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
      });

      const guestDb = getDb(createAnonymousContext(testEnv, 'anonQuota'));
      const googleDb = getDb(createVerifiedGoogleContext(testEnv, 'googleQuota'));

      // Guest can increment 9 -> 10 on any mode (e.g. notes)
      await assertSucceeds(
        updateDoc(doc(guestDb, 'dailyUsage', guestUsageId), {
          notes: 3,
          updatedAt: serverTimestamp(),
        })
      );
      // 11th total request across any mode (e.g. chat) is denied
      await assertFails(
        updateDoc(doc(guestDb, 'dailyUsage', guestUsageId), {
          chat: 2,
          updatedAt: serverTimestamp(),
        })
      );
      // Decrementing a counter is strictly denied
      await assertFails(
        updateDoc(doc(guestDb, 'dailyUsage', guestUsageId), {
          notes: 2,
          updatedAt: serverTimestamp(),
        })
      );

      // Verified Google user can increment 24 -> 25
      await assertSucceeds(
        updateDoc(doc(googleDb, 'dailyUsage', googleUsageId), {
          practice: 4,
          updatedAt: serverTimestamp(),
        })
      );
      // 26th total request is denied
      await assertFails(
        updateDoc(doc(googleDb, 'dailyUsage', googleUsageId), {
          explain: 6,
          updatedAt: serverTimestamp(),
        })
      );
    },
  },
  {
    name: 'Existing message/chat deletion dependency enforced (messages must be deleted before parent chat)',
    run: async (testEnv) => {
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const db = getDb(adminCtx);
        await setDoc(doc(db, 'users', 'userA'), makeValidProfileData('userA'));
        await setDoc(doc(db, 'users', 'userA', 'chats', 'chat1'), makeValidChatData('userA', 1));
        await setDoc(
          doc(db, 'users', 'userA', 'chats', 'chat1', 'messages', 'msg1'),
          makeValidMessageData('userA', 'chat1')
        );
        await setDoc(doc(db, 'users', 'userA', 'chats', 'chat2'), makeValidChatData('userA', 1));
        await setDoc(
          doc(db, 'users', 'userA', 'chats', 'chat2', 'messages', 'msg2'),
          makeValidMessageData('userA', 'chat2')
        );
      });

      const dbA = getDb(createVerifiedGoogleContext(testEnv, 'userA'));

      // Correct order: delete message while parent chat1 exists, then delete chat1
      await assertSucceeds(deleteDoc(doc(dbA, 'users', 'userA', 'chats', 'chat1', 'messages', 'msg1')));
      await assertSucceeds(deleteDoc(doc(dbA, 'users', 'userA', 'chats', 'chat1')));

      // Wrong order: deleting chat2 first breaks parent get() check on msg2 deletion
      await assertSucceeds(deleteDoc(doc(dbA, 'users', 'userA', 'chats', 'chat2')));
      await assertFails(deleteDoc(doc(dbA, 'users', 'userA', 'chats', 'chat2', 'messages', 'msg2')));
    },
  },
  {
    name: 'Profile deletion does not recursively delete chats, messages, or conceptMastery subcollections',
    run: async (testEnv) => {
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const db = getDb(adminCtx);
        await setDoc(doc(db, 'users', 'userA'), makeValidProfileData('userA'));
        await setDoc(doc(db, 'users', 'userA', 'chats', 'chat1'), makeValidChatData('userA', 1));
        await setDoc(
          doc(db, 'users', 'userA', 'chats', 'chat1', 'messages', 'msg1'),
          makeValidMessageData('userA', 'chat1')
        );
        await setDoc(
          doc(db, 'users', 'userA', 'conceptMastery', 'factoring_quadratics'),
          makeValidConceptMasteryData('userA', 'factoring_quadratics')
        );
      });

      const dbA = getDb(createVerifiedGoogleContext(testEnv, 'userA'));
      await assertSucceeds(deleteDoc(doc(dbA, 'users', 'userA')));

      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const db = getDb(adminCtx);
        const profileSnap = await getDoc(doc(db, 'users', 'userA'));
        const chatSnap = await getDoc(doc(db, 'users', 'userA', 'chats', 'chat1'));
        const msgSnap = await getDoc(doc(db, 'users', 'userA', 'chats', 'chat1', 'messages', 'msg1'));
        const masterySnap = await getDoc(
          doc(db, 'users', 'userA', 'conceptMastery', 'factoring_quadratics')
        );

        assert.equal(profileSnap.exists(), false);
        assert.equal(chatSnap.exists(), true);
        assert.equal(msgSnap.exists(), true);
        assert.equal(masterySnap.exists(), true);
      });
    },
  },
  {
    name: 'Unchanged profile, chat, message, and conceptMastery access restrictions remain enforced',
    run: async (testEnv) => {
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const db = getDb(adminCtx);
        await setDoc(doc(db, 'users', 'userA'), makeValidProfileData('userA'));
        await setDoc(doc(db, 'users', 'userA', 'chats', 'chat1'), makeValidChatData('userA', 1));
        await setDoc(
          doc(db, 'users', 'userA', 'chats', 'chat1', 'messages', 'msg1'),
          makeValidMessageData('userA', 'chat1')
        );
        await setDoc(
          doc(db, 'users', 'userA', 'conceptMastery', 'factoring_quadratics'),
          makeValidConceptMasteryData('userA', 'factoring_quadratics')
        );
      });

      const dbA = getDb(createVerifiedGoogleContext(testEnv, 'userA'));
      const dbB = getDb(createVerifiedGoogleContext(testEnv, 'userB'));
      const dbAnon = getDb(createAnonymousContext(testEnv, 'anon1'));
      const dbUnverified = getDb(createUnverifiedUserContext(testEnv, 'userA'));

      // Verified owner can read/list own subcollections and delete own conceptMastery
      await assertSucceeds(getDoc(doc(dbA, 'users', 'userA')));
      await assertSucceeds(
        getDocs(query(collection(dbA, 'users', 'userA', 'chats'), where('ownerId', '==', 'userA')))
      );
      await assertSucceeds(
        getDocs(
          query(
            collection(dbA, 'users', 'userA', 'chats', 'chat1', 'messages'),
            where('ownerId', '==', 'userA')
          )
        )
      );
      await assertSucceeds(
        getDocs(
          query(
            collection(dbA, 'users', 'userA', 'conceptMastery'),
            where('ownerId', '==', 'userA')
          )
        )
      );

      // Profile list stays denied; message update stays denied even for owner
      await assertFails(getDocs(collection(dbA, 'users')));
      await assertFails(
        updateDoc(doc(dbA, 'users', 'userA', 'chats', 'chat1', 'messages', 'msg1'), {
          text: 'Tampered',
        })
      );

      // Cross-user access denied across profile, chats, messages, conceptMastery
      await assertFails(getDoc(doc(dbB, 'users', 'userA')));
      await assertFails(getDoc(doc(dbB, 'users', 'userA', 'chats', 'chat1')));
      await assertFails(
        getDocs(query(collection(dbB, 'users', 'userA', 'chats'), where('ownerId', '==', 'userA')))
      );
      await assertFails(deleteDoc(doc(dbB, 'users', 'userA', 'chats', 'chat1')));
      await assertFails(
        deleteDoc(doc(dbB, 'users', 'userA', 'chats', 'chat1', 'messages', 'msg1'))
      );
      await assertFails(
        deleteDoc(doc(dbB, 'users', 'userA', 'conceptMastery', 'factoring_quadratics'))
      );

      // Anonymous and unverified access denied across subcollections
      await assertFails(getDoc(doc(dbAnon, 'users', 'userA', 'chats', 'chat1')));
      await assertFails(deleteDoc(doc(dbAnon, 'users', 'userA', 'chats', 'chat1')));
      await assertFails(getDoc(doc(dbUnverified, 'users', 'userA')));
      await assertFails(deleteDoc(doc(dbUnverified, 'users', 'userA', 'chats', 'chat1')));

      // Owner can delete own conceptMastery
      await assertSucceeds(
        deleteDoc(doc(dbA, 'users', 'userA', 'conceptMastery', 'factoring_quadratics'))
      );

      // Owner batch creation of chat + message still requires valid serverTimestamp & parent profile
      const batch = writeBatch(dbA);
      batch.set(doc(dbA, 'users', 'userA', 'chats', 'chatNew'), {
        ownerId: 'userA',
        title: 'New Chat',
        language: 'en',
        learningMode: 'new',
        messageCount: 1,
        lastMessagePreview: 'Hi',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(dbA, 'users', 'userA', 'chats', 'chatNew', 'messages', 'msgNew'), {
        ownerId: 'userA',
        chatId: 'chatNew',
        role: 'user',
        text: 'Hi',
        hasImage: false,
        imageName: '',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());
    },
  },
];

async function run(): Promise<void> {
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST?.trim() || '';
  const requireEmulator = process.env.REQUIRE_FIRESTORE_EMULATOR === '1';

  if (!emulatorHost) {
    if (requireEmulator) {
      throw new Error(
        'FIRESTORE_EMULATOR_HOST is required when REQUIRE_FIRESTORE_EMULATOR=1. Run via: npm run test:rules'
      );
    }
    console.log(
      'SKIP: server/firestoreRules.emulator.test.ts requires the local Firestore Emulator (run `npm run test:rules` in an environment with Java installed).'
    );
    return;
  }

  if (!emulatorHost.startsWith('127.0.0.1:') && !emulatorHost.startsWith('localhost:')) {
    throw new Error(
      `Refusing to run Firestore rules tests against non-local host "${emulatorHost}".`
    );
  }

  const rulesPath = path.resolve(import.meta.dirname, '..', 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  const testEnv = await initializeTestEnvironment({
    projectId: DEMO_PROJECT_ID,
    firestore: {
      host: EMULATOR_HOST,
      port: EMULATOR_PORT,
      rules,
    },
  });

  let failed = 0;
  try {
    for (const tc of tests) {
      await testEnv.clearFirestore();
      try {
        await tc.run(testEnv);
        console.log(`PASS: ${tc.name}`);
      } catch (err) {
        failed += 1;
        console.error(`FAIL: ${tc.name}`);
        console.error(err);
      }
    }
  } finally {
    await testEnv.cleanup();
  }

  console.log(`\nTotal: ${tests.length}, Passed: ${tests.length - failed}, Failed: ${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

await run();
