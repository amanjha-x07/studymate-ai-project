import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  ChatMessage,
  LanguageCode,
  LearningModeId,
  SavedChatSession,
} from '../types/study';
import { db, handleFirestoreError, OperationType } from './firebase';

// Validation Synchronicity constants matching firebase-blueprint.json & firestore.rules
export const FIREBASE_LIMITS = {
  idPattern: /^[a-zA-Z0-9_-]+$/,
  maxIdLength: 128,
  maxDisplayName: 100,
  maxEmail: 254,
  maxChatTitle: 120,
  maxPreviewLength: 240,
  maxMessageText: 16000,
  maxImageName: 160,
  maxMessagesPerChat: 500,
  maxLanguageLength: 64,
} as const;

function sanitizeText(value: string, maxLength: number, fallback: string): string {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

function sanitizeOptionalText(value: string | undefined, maxLength: number): string {
  if (!value) return '';
  return value.trim().slice(0, maxLength);
}

function assertValidId(id: string, label: string): string {
  if (
    !id ||
    id.length > FIREBASE_LIMITS.maxIdLength ||
    !FIREBASE_LIMITS.idPattern.test(id)
  ) {
    throw new Error(`Invalid ${label} identifier.`);
  }
  return id;
}

export function generateSafeDocId(prefix: 'chat' | 'msg'): string {
  const rawUuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9_-]/g, '')
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rawUuid}`.slice(0, FIREBASE_LIMITS.maxIdLength);
}

export function deriveChatTitleFromInput(text: string, imageName?: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned) {
    return cleaned.length > 64
      ? `${cleaned.slice(0, 61).trimEnd()}...`
      : cleaned.slice(0, FIREBASE_LIMITS.maxChatTitle);
  }
  if (imageName) {
    return sanitizeText(
      `Image: ${imageName}`,
      FIREBASE_LIMITS.maxChatTitle,
      'Image Question'
    );
  }
  return 'New Study Chat';
}

function timestampToMs(ts: unknown): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

export async function ensureUserProfile(
  user: User,
  preferredLanguage: LanguageCode,
  preferredMode: LearningModeId
): Promise<void> {
  if (!user.emailVerified || !user.email) return;
  const uid = assertValidId(user.uid, 'user');
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  const displayName = sanitizeText(
    user.displayName || user.email.split('@')[0] || 'Student',
    FIREBASE_LIMITS.maxDisplayName,
    'Student'
  );
  const email = sanitizeText(user.email, FIREBASE_LIMITS.maxEmail, 'student@example.com');

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const safeLang = sanitizeText(preferredLanguage, FIREBASE_LIMITS.maxLanguageLength, 'auto');

  if (!existingSnap.exists()) {
    try {
      const batch = writeBatch(db);
      batch.set(userRef, {
        uid,
        displayName,
        email,
        preferredLanguage: safeLang,
        preferredMode,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  } else {
    try {
      await updateDoc(userRef, {
        displayName,
        email,
        preferredLanguage: safeLang,
        preferredMode,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userPath);
    }
  }
}

export function subscribeUserChats(
  uid: string,
  onChats: (chats: SavedChatSession[]) => void,
  onError?: (error: Error) => void
): () => void {
  const safeUid = assertValidId(uid, 'user');
  const chatsPath = `users/${safeUid}/chats`;
  const q = query(
    collection(db, 'users', safeUid, 'chats'),
    where('ownerId', '==', safeUid),
    limit(100)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const sessions: SavedChatSession[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          ownerId: String(data.ownerId ?? safeUid),
          title: String(data.title ?? 'Untitled Chat'),
          language: (data.language ?? 'en') as LanguageCode,
          learningMode: (data.learningMode ?? 'new') as LearningModeId,
          messageCount: Number(data.messageCount ?? 0),
          lastMessagePreview: String(data.lastMessagePreview ?? ''),
          createdAtMs: timestampToMs(data.createdAt),
          updatedAtMs: timestampToMs(data.updatedAt),
        };
      });
      sessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onChats(sessions);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, chatsPath);
      } catch (wrappedErr) {
        if (onError && wrappedErr instanceof Error) {
          onError(wrappedErr);
        }
      }
    }
  );
}

export async function loadChatMessages(
  uid: string,
  chatId: string
): Promise<ChatMessage[]> {
  const safeUid = assertValidId(uid, 'user');
  const safeChatId = assertValidId(chatId, 'chat');
  const messagesPath = `users/${safeUid}/chats/${safeChatId}/messages`;

  try {
    const q = query(
      collection(db, 'users', safeUid, 'chats', safeChatId, 'messages'),
      where('ownerId', '==', safeUid),
      limit(FIREBASE_LIMITS.maxMessagesPerChat)
    );
    const snap = await getDocs(q);

    const loaded = snap.docs.map((docSnap) => {
      const data = docSnap.data();
      return {
        id: docSnap.id,
        role: (data.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        text: String(data.text ?? ''),
        hasImage: Boolean(data.hasImage),
        imageName: data.imageName ? String(data.imageName) : undefined,
        timestamp: timestampToMs(data.createdAt),
      };
    });

    loaded.sort((a, b) => {
      if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
      if (a.role === b.role) return a.id.localeCompare(b.id);
      return a.role === 'user' ? -1 : 1;
    });

    return loaded;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, messagesPath);
  }
}

export async function createChatWithMessages(params: {
  uid: string;
  title: string;
  language: LanguageCode;
  learningMode: LearningModeId;
  messages: Array<{
    role: 'user' | 'assistant';
    text: string;
    hasImage?: boolean;
    imageName?: string;
  }>;
}): Promise<string> {
  const safeUid = assertValidId(params.uid, 'user');
  const chatId = generateSafeDocId('chat');
  const chatPath = `users/${safeUid}/chats/${chatId}`;

  const safeTitle = sanitizeText(params.title, FIREBASE_LIMITS.maxChatTitle, 'New Study Chat');
  const safeLang = sanitizeText(params.language, FIREBASE_LIMITS.maxLanguageLength, 'auto');
  const lastMsg = params.messages[params.messages.length - 1];
  const lastPreview = sanitizeOptionalText(
    lastMsg ? lastMsg.text.replace(/\s+/g, ' ') : '',
    FIREBASE_LIMITS.maxPreviewLength
  );

  try {
    const batch = writeBatch(db);
    const chatRef = doc(db, 'users', safeUid, 'chats', chatId);

    batch.set(chatRef, {
      ownerId: safeUid,
      title: safeTitle,
      language: safeLang,
      learningMode: params.learningMode,
      messageCount: Math.min(params.messages.length, FIREBASE_LIMITS.maxMessagesPerChat),
      lastMessagePreview: lastPreview,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const msg of params.messages) {
      const msgId = generateSafeDocId('msg');
      const msgRef = doc(db, 'users', safeUid, 'chats', chatId, 'messages', msgId);
      const safeText = sanitizeText(
        msg.text,
        FIREBASE_LIMITS.maxMessageText,
        msg.hasImage ? '[Image Question]' : 'Message'
      );
      batch.set(msgRef, {
        ownerId: safeUid,
        chatId,
        role: msg.role,
        text: safeText,
        hasImage: Boolean(msg.hasImage),
        imageName: sanitizeOptionalText(msg.imageName, FIREBASE_LIMITS.maxImageName),
        createdAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return chatId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, chatPath);
  }
}

export async function appendMessageToChat(params: {
  uid: string;
  chatId: string;
  title?: string;
  language: LanguageCode;
  learningMode: LearningModeId;
  nextMessageCount: number;
  message: {
    role: 'user' | 'assistant';
    text: string;
    hasImage?: boolean;
    imageName?: string;
  };
}): Promise<string> {
  const safeUid = assertValidId(params.uid, 'user');
  const safeChatId = assertValidId(params.chatId, 'chat');
  const msgId = generateSafeDocId('msg');
  const msgPath = `users/${safeUid}/chats/${safeChatId}/messages/${msgId}`;

  if (params.nextMessageCount > FIREBASE_LIMITS.maxMessagesPerChat) {
    throw new Error('This chat has reached the maximum saved message limit. Please start a New Chat.');
  }

  const safeText = sanitizeText(
    params.message.text,
    FIREBASE_LIMITS.maxMessageText,
    params.message.hasImage ? '[Image Question]' : 'Message'
  );
  const safePreview = sanitizeOptionalText(
    safeText.replace(/\s+/g, ' '),
    FIREBASE_LIMITS.maxPreviewLength
  );

  try {
    const batch = writeBatch(db);
    const chatRef = doc(db, 'users', safeUid, 'chats', safeChatId);
    const msgRef = doc(db, 'users', safeUid, 'chats', safeChatId, 'messages', msgId);

    const safeLang = sanitizeText(params.language, FIREBASE_LIMITS.maxLanguageLength, 'auto');
    const chatUpdates: Record<string, unknown> = {
      language: safeLang,
      learningMode: params.learningMode,
      messageCount: params.nextMessageCount,
      lastMessagePreview: safePreview,
      updatedAt: serverTimestamp(),
    };
    if (params.title) {
      chatUpdates.title = sanitizeText(params.title, FIREBASE_LIMITS.maxChatTitle, 'Study Chat');
    }

    batch.update(chatRef, chatUpdates);
    batch.set(msgRef, {
      ownerId: safeUid,
      chatId: safeChatId,
      role: params.message.role,
      text: safeText,
      hasImage: Boolean(params.message.hasImage),
      imageName: sanitizeOptionalText(params.message.imageName, FIREBASE_LIMITS.maxImageName),
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    return msgId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, msgPath);
  }
}

export async function renameUserChat(
  uid: string,
  chatId: string,
  newTitle: string
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  const safeChatId = assertValidId(chatId, 'chat');
  const chatPath = `users/${safeUid}/chats/${safeChatId}`;
  const cleanedTitle = sanitizeText(newTitle, FIREBASE_LIMITS.maxChatTitle, '');
  if (!cleanedTitle) {
    throw new Error('Chat title cannot be empty.');
  }

  try {
    await updateDoc(doc(db, 'users', safeUid, 'chats', safeChatId), {
      title: cleanedTitle,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, chatPath);
  }
}

export async function deleteUserChat(uid: string, chatId: string): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  const safeChatId = assertValidId(chatId, 'chat');
  const chatPath = `users/${safeUid}/chats/${safeChatId}`;

  try {
    const msgsQuery = query(
      collection(db, 'users', safeUid, 'chats', safeChatId, 'messages'),
      where('ownerId', '==', safeUid),
      limit(FIREBASE_LIMITS.maxMessagesPerChat)
    );
    const snap = await getDocs(msgsQuery);

    const refs = snap.docs.map((d) => d.ref);
    const chunkSize = 400;
    for (let i = 0; i < refs.length; i += chunkSize) {
      const batch = writeBatch(db);
      for (const ref of refs.slice(i, i + chunkSize)) {
        batch.delete(ref);
      }
      if (i + chunkSize >= refs.length) {
        batch.delete(doc(db, 'users', safeUid, 'chats', safeChatId));
      }
      await batch.commit();
    }

    if (refs.length === 0) {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'users', safeUid, 'chats', safeChatId));
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, chatPath);
  }
}
