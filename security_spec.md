# StudyMate AI Firestore Security Specification

## Phase 0: Data Invariants
1. **Guest Isolation**: Unauthenticated (guest) sessions never read from or write to Firestore. All guest chats remain purely in local browser memory for the active session.
2. **Verified Identity Ownership**: Only authenticated users with a verified email (`request.auth.token.email_verified == true`) can read or write `/users/{userId}`, `/users/{userId}/chats/{chatId}`, `/users/{userId}/chats/{chatId}/messages/{messageId}`, or `/users/{userId}/conceptMastery/{conceptId}`, and exclusively where `request.auth.uid == userId`.
3. **PII Isolation**: User emails and profile metadata live only in `/users/{userId}` with `allow list: if false` and `allow get` strictly restricted to the verified owner.
4. **Master Gate & Atomicity**:
   - Creating a chat or concept mastery record requires `/users/{userId}` to exist (`existsAfter`).
   - Creating a chat message requires the parent `/users/{userId}/chats/{chatId}` to exist after the batch, belong to `request.auth.uid`, and atomically update `updatedAt == request.time`.
5. **Immutable Audit Fields & Strict Keys**: `uid`, `ownerId`, `chatId`, `conceptKey`, and `createdAt` cannot be modified after creation. Unknown ("ghost") fields and oversized strings/counts/arrays are rejected.
6. **Owner-Only Profile Deletion & Quota Immutability**: Deleting `/users/{userId}` is restricted to the verified owner (`isOwner(userId)`) whose existing profile document passes ownership (`existing().uid == request.auth.uid`) and `isValidUserProfile` validation, without enabling recursive subcollection deletion. Deleting `/dailyUsage/{usageId}` remains strictly forbidden (`allow delete: if false`).

## The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Guest attempts `getDoc('/users/user123/chats/chat1')` or `addDoc('/users/user123/chats', ...)`.
2. **Cross-User Chat Read**: Signed-in User B (`uid: userB`) attempts to read `/users/userA/chats/chat1`.
3. **Cross-User List Enumeration**: Signed-in User B attempts `getDocs('/users')` or `getDocs('/users/userA/chats')`.
4. **Unverified Email Spoof**: Token has `email` set but `email_verified == false` attempting to create `/users/{uid}`.
5. **OwnerId Spoofing on Create**: User A creates `/users/userA/chats/chat1` with `ownerId: "userB"`.
6. **Ghost / Shadow Field Injection**: User A creates or updates a chat with extra property `isAdmin: true` or `role: "moderator"`.
7. **Server Timestamp Forgery**: User A creates a chat or message with a client-supplied past `createdAt` or future `updatedAt` != `request.time`.
8. **Immutable Field Tampering**: User A updates a chat trying to alter `createdAt` or `ownerId`.
9. **ID Poisoning**: User A writes to `/users/userA/chats/../../admin` or a 500-char invalid `chatId`.
10. **Oversized Denial-of-Wallet Payload**: User A submits a `title` > 120 chars or message `text` > 16000 chars or `messageCount` > 500.
11. **Orphaned Message Write (Bypassing Atomicity)**: User A writes directly to `/users/userA/chats/nonexistent/messages/m1` without creating/updating the parent chat's `updatedAt == request.time` in the same batch.
12. **Message History Tampering**: User A attempts an `update` on `/users/userA/chats/chat1/messages/m1` (`allow update: if false`).
