import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthCredential, User } from 'firebase/auth';
import { createInitialConceptPerformance } from './adaptiveEngine.ts';
import {
  clearPendingGoogleRedirectSnapshot,
  isEmbeddedIframe,
  isMissingInitialStateError,
  loadPendingGoogleRedirectSnapshot,
  PENDING_GOOGLE_REDIRECT_STORAGE_KEY,
  PENDING_GOOGLE_REDIRECT_TTL_MS,
  resolveGoogleRedirectOutcome,
  savePendingGoogleRedirectSnapshot,
} from './googleAuthRedirect.ts';
import {
  completeGoogleSignInWithGuard,
  isVerifiedGoogleAccountUser,
  pickSettledPopupUser,
} from '../contexts/AuthContext.tsx';
import { classifyAuthTransition } from './sessionCleanup.ts';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

function createMemoryStorage(options?: { failFirstSetItem?: boolean }): Storage {
  const map = new Map<string, string>();
  let failOnce = Boolean(options?.failFirstSetItem);
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (failOnce) {
        failOnce = false;
        throw new Error('QuotaExceededError');
      }
      map.set(key, value);
    },
  };
}

const tests: TestCase[] = [
  {
    name: 'isEmbeddedIframe returns false for top-level window and null, true inside iframes',
    run: () => {
      const topWin = {} as { self: unknown; top: unknown };
      topWin.self = topWin;
      topWin.top = topWin;
      assert.equal(isEmbeddedIframe(topWin as Pick<Window, 'self' | 'top'>), false);

      const parentWin = {};
      const childWin = { top: parentWin } as { self: unknown; top: unknown };
      childWin.self = childWin;
      assert.equal(isEmbeddedIframe(childWin as Pick<Window, 'self' | 'top'>), true);

      const crossOriginWin = {
        get self() {
          return this;
        },
        get top(): Window {
          throw new Error('SecurityError: blocked cross-origin frame access');
        },
      };
      assert.equal(isEmbeddedIframe(crossOriginWin as Pick<Window, 'self' | 'top'>), true);
      assert.equal(isEmbeddedIframe(null), false);
    },
  },
  {
    name: 'save/load/clear snapshot preserves guest study session & mastery and strips binary image payloads',
    run: () => {
      const storage = createMemoryStorage();
      const record = {
        ...createInitialConceptPerformance('Calculus', 'Chain Rule'),
        attempts: 3,
        correctAttempts: 2,
      };
      const saved = savePendingGoogleRedirectSnapshot(
        {
          sourceUid: 'anon-123',
          wasGuest: true,
          language: 'hi',
          learningMode: 'step-by-step',
          modeOverride: 'solve',
          lastTopicContext: 'Chain Rule',
          practiceTopic: 'Calculus',
          practiceTopicDraft: 'Calculus',
          messages: [
            {
              id: 'user-1',
              role: 'user',
              text: 'Differentiate sin(2x)',
              hasImage: true,
              imageName: 'math.png',
              imagePreviewUrl: 'data:image/png;base64,AAAA',
              imageAttachment: {
                name: 'math.png',
                mimeType: 'image/png',
                data: 'AAAA',
                previewUrl: 'data:image/png;base64,AAAA',
              },
              featureKind: 'solve',
              timestamp: 1000,
            },
          ],
          chatApiHistory: [{ role: 'user', text: 'Differentiate sin(2x)' }],
          masteryRecords: [record],
        },
        storage
      );

      assert.equal(saved, true);
      const loaded = loadPendingGoogleRedirectSnapshot(storage);
      assert.ok(loaded);
      assert.equal(loaded.wasGuest, true);
      assert.equal(loaded.sourceUid, 'anon-123');
      assert.equal(loaded.language, 'hi');
      assert.equal(loaded.learningMode, 'step-by-step');
      assert.equal(loaded.practiceTopic, 'Calculus');
      assert.equal(loaded.messages.length, 1);
      assert.equal(loaded.messages[0].text, 'Differentiate sin(2x)');
      assert.equal(loaded.messages[0].imagePreviewUrl, undefined);
      assert.equal(loaded.messages[0].imageAttachment, undefined);
      assert.equal(loaded.masteryRecords.length, 1);
      assert.equal(loaded.masteryRecords[0].attempts, 3);

      clearPendingGoogleRedirectSnapshot(storage);
      assert.equal(loadPendingGoogleRedirectSnapshot(storage), null);
    },
  },
  {
    name: 'snapshot falls back to compact format on storage quota error and expires after TTL',
    run: () => {
      const storage = createMemoryStorage({ failFirstSetItem: true });
      const saved = savePendingGoogleRedirectSnapshot(
        {
          sourceUid: 'anon-1',
          wasGuest: true,
          language: 'auto',
          learningMode: 'new',
          modeOverride: 'auto',
          lastTopicContext: 'Optics',
          practiceTopic: null,
          practiceTopicDraft: '',
          messages: [
            {
              id: 'msg-1',
              role: 'assistant',
              text: 'Refraction explanation',
              featureKind: 'explain',
              timestamp: 2000,
            },
          ],
          chatApiHistory: [{ role: 'model', text: 'Refraction explanation' }],
          masteryRecords: [],
          createdAtMs: 10_000,
        },
        storage
      );
      assert.equal(saved, true);
      assert.ok(loadPendingGoogleRedirectSnapshot(storage, 10_000 + 60_000));

      // Expired snapshot is discarded and removed
      assert.equal(
        loadPendingGoogleRedirectSnapshot(storage, 10_000 + PENDING_GOOGLE_REDIRECT_TTL_MS + 1),
        null
      );
      assert.equal(storage.getItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY), null);

      // Corrupt JSON is safely discarded
      storage.setItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY, '{bad-json');
      assert.equal(loadPendingGoogleRedirectSnapshot(storage), null);
      assert.equal(storage.getItem(PENDING_GOOGLE_REDIRECT_STORAGE_KEY), null);
    },
  },
  {
    name: 'resolveGoogleRedirectOutcome handles no pending redirect cleanly',
    run: async () => {
      const outcome = await resolveGoogleRedirectOutcome({
        getRedirectResult: async () => null,
        getCredentialFromError: () => null,
        signInWithCredential: async () => {
          throw new Error('should not be called');
        },
        fallbackSignInWithRedirect: async () => {
          throw new Error('should not be called');
        },
        refreshIdToken: async () => undefined,
        storage: createMemoryStorage(),
      });
      assert.deepEqual(outcome, { status: 'none' });
    },
  },
  {
    name: 'resolveGoogleRedirectOutcome resolves linked/signed-in Google user and refreshes token',
    run: async () => {
      let refreshed = false;
      const fakeUser = { uid: 'google-uid-1', isAnonymous: false };
      const outcome = await resolveGoogleRedirectOutcome({
        getRedirectResult: async () => ({ user: fakeUser }),
        getCredentialFromError: () => null,
        signInWithCredential: async () => {
          throw new Error('should not be called');
        },
        fallbackSignInWithRedirect: async () => {
          throw new Error('should not be called');
        },
        refreshIdToken: async (u) => {
          assert.equal(u.uid, 'google-uid-1');
          refreshed = true;
        },
        storage: createMemoryStorage(),
      });
      assert.equal(refreshed, true);
      assert.deepEqual(outcome, {
        status: 'signed-in',
        user: fakeUser,
        switchedFromGuestLink: false,
      });
    },
  },
  {
    name: 'resolveGoogleRedirectOutcome handles auth/credential-already-in-use by switching with signInWithCredential',
    run: async () => {
      const fakeCred = { providerId: 'google.com' } as AuthCredential;
      const existingGoogleUser = { uid: 'existing-google-uid', isAnonymous: false };
      let refreshedUid = '';
      let fallbackCalled = false;

      const outcome = await resolveGoogleRedirectOutcome({
        getRedirectResult: async () => {
          throw { code: 'auth/credential-already-in-use' };
        },
        getCredentialFromError: () => fakeCred,
        signInWithCredential: async (cred) => {
          assert.equal(cred, fakeCred);
          return { user: existingGoogleUser };
        },
        fallbackSignInWithRedirect: async () => {
          fallbackCalled = true;
        },
        refreshIdToken: async (u) => {
          refreshedUid = u.uid;
        },
        storage: createMemoryStorage(),
      });

      assert.equal(fallbackCalled, false);
      assert.equal(refreshedUid, 'existing-google-uid');
      assert.deepEqual(outcome, {
        status: 'signed-in',
        user: existingGoogleUser,
        switchedFromGuestLink: true,
      });

      // Transition classifier preserves guest upgrade session so messages & mastery migrate non-destructively
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon-123',
          currentUid: existingGoogleUser.uid,
          wasGoogle: false,
          isGoogleUser: true,
          hasPendingGuestMigration: true,
          deletionBlocking: false,
        }),
        'guest-upgrade'
      );
    },
  },
  {
    name: 'resolveGoogleRedirectOutcome performs single-shot signInWithRedirect fallback only once when credential is missing',
    run: async () => {
      const storage = createMemoryStorage();
      let redirectCalls = 0;

      const firstOutcome = await resolveGoogleRedirectOutcome({
        getRedirectResult: async () => {
          throw { code: 'auth/email-already-in-use' };
        },
        getCredentialFromError: () => null,
        signInWithCredential: async () => {
          throw new Error('should not run without credential');
        },
        fallbackSignInWithRedirect: async () => {
          redirectCalls += 1;
        },
        refreshIdToken: async () => undefined,
        storage,
        nowMs: 50_000,
      });
      assert.equal(redirectCalls, 1);
      assert.deepEqual(firstOutcome, { status: 'redirecting' });

      // Second attempt on the same pending fallback must NOT trigger an infinite redirect loop
      const secondOutcome = await resolveGoogleRedirectOutcome({
        getRedirectResult: async () => {
          throw { code: 'auth/email-already-in-use' };
        },
        getCredentialFromError: () => null,
        signInWithCredential: async () => {
          throw new Error('should not run without credential');
        },
        fallbackSignInWithRedirect: async () => {
          redirectCalls += 1;
        },
        refreshIdToken: async () => undefined,
        storage,
        nowMs: 51_000,
      });
      assert.equal(redirectCalls, 1);
      assert.equal(secondOutcome.status, 'error');
    },
  },
  {
    name: 'resolveGoogleRedirectOutcome surfaces auth/unauthorized-domain, cancellation, and missing-initial-state errors and clears snapshot',
    run: async () => {
      for (const errObj of [
        { code: 'auth/unauthorized-domain' },
        { code: 'auth/redirect-cancelled-by-user' },
        { code: 'auth/missing-initial-state' },
        new Error(
          'Unable to process request due to missing initial state. This may happen if browser sessionStorage is inaccessible or accidentally cleared.'
        ),
      ]) {
        const storage = createMemoryStorage();
        savePendingGoogleRedirectSnapshot(
          {
            sourceUid: 'anon-1',
            wasGuest: true,
            language: 'auto',
            learningMode: 'new',
            modeOverride: 'auto',
            lastTopicContext: '',
            practiceTopic: null,
            practiceTopicDraft: '',
            messages: [],
            chatApiHistory: [],
            masteryRecords: [],
          },
          storage
        );
        let fallbackCalled = false;
        const outcome = await resolveGoogleRedirectOutcome({
          getRedirectResult: async () => {
            throw errObj;
          },
          getCredentialFromError: () => null,
          signInWithCredential: async () => {
            throw new Error('unexpected');
          },
          fallbackSignInWithRedirect: async () => {
            fallbackCalled = true;
          },
          refreshIdToken: async () => undefined,
          storage,
        });
        assert.equal(fallbackCalled, false);
        assert.equal(outcome.status, 'error');
        assert.equal(loadPendingGoogleRedirectSnapshot(storage), null);
      }

      assert.equal(isMissingInitialStateError({ code: 'auth/missing-initial-state' }), true);
      assert.equal(
        isMissingInitialStateError(
          new Error(
            'Unable to process request due to missing initial state. This may happen if browser sessionStorage is inaccessible or accidentally cleared.'
          )
        ),
        true
      );
      assert.equal(isMissingInitialStateError({ code: 'auth/popup-blocked' }), false);

      // Cold page load with no pending redirect snapshot ignores benign auth/missing-initial-state
      const benignOutcome = await resolveGoogleRedirectOutcome({
        getRedirectResult: async () => {
          throw { code: 'auth/missing-initial-state' };
        },
        getCredentialFromError: () => null,
        signInWithCredential: async () => {
          throw new Error('unexpected');
        },
        refreshIdToken: async () => undefined,
        storage: createMemoryStorage(),
      });
      assert.deepEqual(benignOutcome, { status: 'none' });
    },
  },
  {
    name: 'completeGoogleSignInWithGuard rejects anonymous, non-Google, or unverified users instead of silently returning true',
    run: async () => {
      const invalidCases = [
        {
          label: 'anonymous user',
          user: {
            uid: 'anon-still',
            isAnonymous: true,
            emailVerified: false,
            providerData: [] as User['providerData'],
          },
        },
        {
          label: 'missing google provider',
          user: {
            uid: 'non-google-1',
            isAnonymous: false,
            emailVerified: true,
            providerData: [{ providerId: 'password' } as User['providerData'][number]],
          },
        },
        {
          label: 'unverified email',
          user: {
            uid: 'unverified-1',
            isAnonymous: false,
            emailVerified: false,
            providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
          },
        },
      ];

      for (const testCase of invalidCases) {
        let ensureCalled = false;
        let readyCalled = false;
        let invalidReason = '';
        const ok = await completeGoogleSignInWithGuard({
          resultUser: testCase.user,
          prefLang: 'en',
          prefMode: 'new',
          isDeletionGuardActive: () => false,
          isUidBlocked: () => false,
          syncDeletionState: () => {},
          ensureProfile: async () => {
            ensureCalled = true;
          },
          onProfileReady: () => {
            readyCalled = true;
          },
          onBlocked: () => {
            throw new Error('should not block');
          },
          onInvalidAccount: (reason) => {
            invalidReason = reason;
          },
        });
        assert.equal(ok, false, `Expected ${testCase.label} to return false`);
        assert.equal(ensureCalled, false);
        assert.equal(readyCalled, false);
        assert.ok(invalidReason.length > 0, `Expected error message for ${testCase.label}`);
      }
    },
  },
  {
    name: 'source integration check verifies primary signInWithPopup auth, persistence setup, race guards, and safe error handling',
    run: () => {
      const firebaseSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/lib/firebase.ts'),
        'utf8'
      );
      const authContextSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/contexts/AuthContext.tsx'),
        'utf8'
      );
      const authModalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/AuthModal.tsx'),
        'utf8'
      );
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

      // Firebase Auth configures resilient persistence + popupRedirectResolver
      assert.match(firebaseSrc, /initializeAuth\(/);
      assert.match(firebaseSrc, /indexedDBLocalPersistence/);
      assert.match(firebaseSrc, /browserLocalPersistence/);
      assert.match(firebaseSrc, /browserPopupRedirectResolver/);

      // Primary sign-in uses signInWithPopup directly (no signInWithRedirect, linkWithRedirect, or linkWithPopup conflict)
      assert.doesNotMatch(authContextSrc, /linkWithRedirect\(/);
      assert.doesNotMatch(authContextSrc, /signInWithRedirect\(/);
      assert.doesNotMatch(authContextSrc, /linkWithPopup\(/);
      assert.match(authContextSrc, /signInWithPopup\(auth, googleProvider\)/);
      assert.match(authContextSrc, /getAdditionalUserInfo/);
      assert.match(authContextSrc, /getIdTokenResult/);
      assert.match(authContextSrc, /pickSettledPopupUser/);
      assert.match(authContextSrc, /isVerifiedGoogleAccountUser/);
      assert.match(authContextSrc, /\[StudyMate Auth\] Google sign-in settled/);
      assert.match(authContextSrc, /authStateReady/);
      assert.match(authContextSrc, /reload\(\)/);
      assert.match(authContextSrc, /signInInFlightRef/);
      assert.match(authContextSrc, /isSigningInRef/);
      assert.match(authContextSrc, /syncUserProfileOnce/);
      assert.match(authContextSrc, /isMissingInitialStateError/);
      assert.match(authContextSrc, /auth\/popup-blocked/);
      assert.match(authContextSrc, /auth\/popup-closed-by-user/);
      assert.match(authContextSrc, /auth\/unauthorized-domain/);
      assert.match(authContextSrc, /auth\/operation-not-allowed/);

      // Ensure diagnostic logs never print raw tokens, emails, or UIDs
      const authLogBlocks =
        authContextSrc.match(/console\.(?:info|warn|error)\(\s*'\[StudyMate Auth\][^;]+;/g) ?? [];
      assert.ok(authLogBlocks.length >= 3);
      for (const block of authLogBlocks) {
        assert.doesNotMatch(block, /email\s*:|uid\s*:|accessToken|idToken|refreshToken/i);
      }

      // AuthModal keeps Guest Mode and does not auto-clear errors on open
      assert.match(authModalSrc, /Continue in Guest Mode/);
      assert.doesNotMatch(
        authModalSrc,
        /useEffect\(\(\) => \{\s*if \(isOpen\) \{\s*setMode\(initialMode\);\s*onClearError\(\);/
      );

      // App guards duplicate clicks with authBusy, preserves guest migration during authBusy, and keeps modal open on error
      assert.match(appSrc, /if \(deletionBlocking \|\| authBusy\) return;/);
      assert.match(appSrc, /if \(!authReady \|\| authBusy\) return;/);
      assert.doesNotMatch(appSrc, /savePendingGoogleRedirectSnapshot/);
      assert.match(appSrc, /redirectAuthErrorPending/);
    },
  },
  {
    name: 'isVerifiedGoogleAccountUser trusts verified Google token/OIDC sessions while rejecting Email/Password, anonymous, and explicitly unverified accounts',
    run: () => {
      const googleUserFalseEmailVerified = {
        isAnonymous: false,
        emailVerified: false,
        providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
      };

      // Google user with User.emailVerified=false is accepted when ID token claim confirms email_verified
      assert.equal(
        isVerifiedGoogleAccountUser(googleUserFalseEmailVerified, {
          signInProvider: 'google.com',
          tokenEmailVerified: true,
        }),
        true
      );

      // Google user with User.emailVerified=false is accepted when Google OIDC AdditionalUserInfo confirms email_verified
      assert.equal(
        isVerifiedGoogleAccountUser(googleUserFalseEmailVerified, {
          additionalProviderId: 'google.com',
          additionalProfileEmailVerified: true,
        }),
        true
      );

      // Google user authenticated via google.com provider is accepted unless Google explicitly marked email_verified=false
      assert.equal(
        isVerifiedGoogleAccountUser(googleUserFalseEmailVerified, {
          signInProvider: 'google.com',
        }),
        true
      );

      // Explicitly unverified Google ID token must ALWAYS be rejected so client matches
      // server studySecurity.ts and firestore.rules (even if OIDC profile or User differs)
      assert.equal(
        isVerifiedGoogleAccountUser(googleUserFalseEmailVerified, {
          signInProvider: 'google.com',
          tokenEmailVerified: false,
          additionalProviderId: 'google.com',
          additionalProfileEmailVerified: false,
        }),
        false
      );
      assert.equal(
        isVerifiedGoogleAccountUser(googleUserFalseEmailVerified, {
          signInProvider: 'google.com',
          tokenEmailVerified: false,
          additionalProviderId: 'google.com',
          additionalProfileEmailVerified: true,
        }),
        false
      );
      assert.equal(
        isVerifiedGoogleAccountUser(
          {
            isAnonymous: false,
            emailVerified: true,
            providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
          },
          {
            signInProvider: 'google.com',
            tokenEmailVerified: false,
          }
        ),
        false
      );

      // Without trusted context and with User.emailVerified=false, fallback stays rejected
      assert.equal(isVerifiedGoogleAccountUser(googleUserFalseEmailVerified, null), false);

      // Email/Password sign-in must NEVER bypass email verification even if linked with Google
      assert.equal(
        isVerifiedGoogleAccountUser(googleUserFalseEmailVerified, {
          signInProvider: 'password',
          tokenEmailVerified: false,
          additionalProviderId: 'google.com',
          additionalProfileEmailVerified: true,
        }),
        false
      );
      assert.equal(
        isVerifiedGoogleAccountUser(
          {
            isAnonymous: false,
            emailVerified: false,
            providerData: [{ providerId: 'password' } as User['providerData'][number]],
          },
          {
            signInProvider: 'google.com',
            tokenEmailVerified: true,
          }
        ),
        false
      );

      // Anonymous guest users must always be rejected
      assert.equal(
        isVerifiedGoogleAccountUser(
          {
            isAnonymous: true,
            emailVerified: false,
            providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
          },
          {
            signInProvider: 'google.com',
            tokenEmailVerified: true,
          }
        ),
        false
      );
      assert.equal(
        isVerifiedGoogleAccountUser(
          {
            isAnonymous: false,
            emailVerified: true,
            providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
          },
          {
            signInProvider: 'anonymous',
            tokenEmailVerified: true,
          }
        ),
        false
      );
    },
  },
  {
    name: 'pickSettledPopupUser prevents inspecting a stale anonymous auth.currentUser instead of popupResult.user',
    run: () => {
      const staleAnonUser = { uid: 'anon-stale-1', isAnonymous: true };
      const popupGoogleUser = { uid: 'google-uid-2', isAnonymous: false };
      assert.equal(pickSettledPopupUser(staleAnonUser, popupGoogleUser).uid, 'google-uid-2');

      const freshGoogleCurrentUser = { uid: 'google-uid-2', isAnonymous: false };
      assert.equal(
        pickSettledPopupUser(freshGoogleCurrentUser, popupGoogleUser),
        freshGoogleCurrentUser
      );

      // Different non-anonymous UID falls back to popup candidateUser rather than stale currentUser
      const otherCurrentUser = { uid: 'google-uid-old', isAnonymous: false };
      assert.equal(pickSettledPopupUser(otherCurrentUser, popupGoogleUser).uid, 'google-uid-2');
    },
  },
  {
    name: 'completeGoogleSignInWithGuard completes sign-in when User.emailVerified is false but trusted Google context is verified, and keeps guest transition working',
    run: async () => {
      const googleUser = {
        uid: 'google-verified-oidc-1',
        isAnonymous: false,
        emailVerified: false,
        providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
      };
      let ensuredUid = '';
      let profileReady = false;
      let invalidReason = '';

      const ok = await completeGoogleSignInWithGuard({
        resultUser: googleUser,
        verificationContext: {
          signInProvider: 'google.com',
          tokenEmailVerified: true,
          additionalProviderId: 'google.com',
          additionalProfileEmailVerified: true,
        },
        prefLang: 'en',
        prefMode: 'new',
        isDeletionGuardActive: () => false,
        isUidBlocked: () => false,
        syncDeletionState: () => {},
        ensureProfile: async (u) => {
          ensuredUid = u.uid;
        },
        onProfileReady: () => {
          profileReady = true;
        },
        onBlocked: () => {
          throw new Error('should not block');
        },
        onInvalidAccount: (reason) => {
          invalidReason = reason;
        },
      });

      assert.equal(ok, true);
      assert.equal(ensuredUid, 'google-verified-oidc-1');
      assert.equal(profileReady, true);
      assert.equal(invalidReason, '');

      // Guest session remains classified as guest when not upgraded
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon-1',
          currentUid: 'anon-1',
          wasGoogle: false,
          isGoogleUser: false,
          hasPendingGuestMigration: false,
          deletionBlocking: false,
        }),
        'none'
      );
      // Guest upgrading to verified Google user preserves migration
      assert.equal(
        classifyAuthTransition({
          prevUid: 'anon-1',
          currentUid: googleUser.uid,
          wasGoogle: false,
          isGoogleUser: true,
          hasPendingGuestMigration: true,
          deletionBlocking: false,
        }),
        'guest-upgrade'
      );
    },
  },
  {
    name: 'AuthContext refreshes restored non-anonymous Google tokens, avoids popup/hydration races, and enforces strict token email_verified claims',
    run: async () => {
      const authContextSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/contexts/AuthContext.tsx'),
        'utf8'
      );
      const settingsModalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/SettingsModal.tsx'),
        'utf8'
      );

      // Restored Google sessions without confirmed tokenEmailVerified force reload + ID token refresh
      // and hold authReady until token verification completes
      assert.match(authContextSrc, /cachedContext\?\.tokenEmailVerified !== true/);
      assert.match(authContextSrc, /if \(markAuthReady && !needsGoogleTokenHydration\)/);
      assert.match(authContextSrc, /inspectGoogleVerificationContext\(firebaseUser,\s*null,\s*true\)/);
      assert.match(authContextSrc, /inspectGoogleVerificationContext\(\s*settledOutcomeUser,\s*null,\s*true\s*\)/);

      // Strict ID token email_verified boolean check (omitted/non-true claims resolve to false when tokenResult exists)
      assert.match(authContextSrc, /tokenResult\s*\?\s*tokenResult\.claims\?\.email_verified === true/);
      assert.match(authContextSrc, /missingVerifiedTokenClaim/);

      // onAuthStateChanged does not race mid-popup while isSigningInRef.current is active
      assert.match(authContextSrc, /if \(firebaseUser\) \{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(isSigningInRef\.current\)/);

      // Rejected unverified sign-ins sign out and are never re-adopted in finally
      assert.match(authContextSrc, /await signOut\(auth\)\.catch/);
      assert.match(authContextSrc, /finalUser\.isAnonymous \|\|\s*isVerifiedGoogleAccountUser\(finalUser, finalCtx\)/);

      // SettingsModal & AuthContext deletion guard remain strictly gated on verified non-anonymous users
      assert.match(settingsModalSrc, /isGoogleUser && user && !user\.isAnonymous && user\.emailVerified/);

      // providerData alone with tokenEmailVerified: false is strictly rejected even if OIDC profile says true
      let unverifiedInvalidReason = '';
      const rejected = await completeGoogleSignInWithGuard({
        resultUser: {
          uid: 'unverified-google-token-1',
          isAnonymous: false,
          emailVerified: false,
          providerData: [{ providerId: 'google.com' } as User['providerData'][number]],
        },
        verificationContext: {
          signInProvider: 'google.com',
          tokenEmailVerified: false,
          additionalProviderId: 'google.com',
          additionalProfileEmailVerified: true,
        },
        prefLang: 'en',
        prefMode: 'new',
        isDeletionGuardActive: () => false,
        isUidBlocked: () => false,
        syncDeletionState: () => {},
        ensureProfile: async () => {
          throw new Error('should not ensure profile for unverified token');
        },
        onProfileReady: () => {
          throw new Error('should not mark profile ready for unverified token');
        },
        onBlocked: () => {
          throw new Error('should not block');
        },
        onInvalidAccount: (reason) => {
          unverifiedInvalidReason = reason;
        },
      });
      assert.equal(rejected, false);
      assert.equal(
        unverifiedInvalidReason,
        'Your Google account email is not verified. Please use a verified Google account or continue in Guest Mode.'
      );
    },
  },
];

let failed = 0;
for (const testCase of tests) {
  try {
    await testCase.run();
    console.log(`PASS: ${testCase.name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${testCase.name}`);
    console.error(err);
  }
}

if (failed > 0) {
  console.error(`\n${failed} of ${tests.length} Google redirect auth tests failed.`);
  process.exit(1);
}

console.log(`\nAll ${tests.length} Google redirect auth tests passed.`);
