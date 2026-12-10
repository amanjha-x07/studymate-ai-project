import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import type {
  ChatMessage,
  ComposerMode,
  LanguageCode,
  LearningModeId,
  SavedChatSession,
  StudyFeature,
} from '../types/study';
import { detectStudyIntent } from '../utils/intentRouter';
import { parseLearningModeParam } from '../utils/studyValidation';
import {
  AccountDeletionBlockedError,
  assertAccountWritesAllowed,
} from './accountDeletionGuard';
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

const VALID_FEATURES = new Set<StudyFeature>([
  'explain',
  'solve',
  'notes',
  'quiz',
  'practice',
  'chat',
]);

const VALID_COMPOSER_MODES = new Set<ComposerMode>([
  'auto',
  'explain',
  'solve',
  'notes',
  'quiz',
  'practice',
  'chat',
]);

function parseFeatureKind(value: unknown): StudyFeature | undefined {
  return typeof value === 'string' && VALID_FEATURES.has(value as StudyFeature)
    ? (value as StudyFeature)
    : undefined;
}

function parseComposerMode(value: unknown): ComposerMode | undefined {
  return typeof value === 'string' && VALID_COMPOSER_MODES.has(value as ComposerMode)
    ? (value as ComposerMode)
    : undefined;
}

function inferFeatureFromAssistantReply(text: string): StudyFeature | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('### Smart Notes:')) return 'notes';
  if (trimmed.startsWith('### Practice Quiz:')) return 'quiz';
  if (trimmed.startsWith('**Question:**') || trimmed.startsWith('Detected Question:')) {
    return 'solve';
  }
  if (
    trimmed.startsWith('### ') &&
    (trimmed.includes('**Key Takeaways:**') ||
      trimmed.includes('**Step-by-Step:**') ||
      trimmed.includes('**Example ('))
  ) {
    return 'explain';
  }
  return undefined;
}

function sanitizeText(value: string, maxLength: number, fallback: string): string {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

function sanitizeOptionalText(value: string | undefined, maxLength: number): string {
  if (!value) return '';
  return value.trim().slice(0, maxLength);
}

function sanitizeLearningMode(mode: unknown): LearningModeId {
  return parseLearningModeParam(mode) ?? 'new';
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

export interface UserProfileWritePort {
  profileExists: (uid: string) => Promise<boolean>;
  createProfile: (uid: string, data: Record<string, unknown>) => Promise<void>;
  updateProfile: (uid: string, data: Record<string, unknown>) => Promise<void>;
}

function createFirestoreUserProfileWritePort(firestoreDb: Firestore = db): UserProfileWritePort {
  return {
    async profileExists(uid: string): Promise<boolean> {
      const snap = await getDoc(doc(firestoreDb, 'users', uid));
      return snap.exists();
    },
    async createProfile(uid: string, data: Record<string, unknown>): Promise<void> {
      const batch = writeBatch(firestoreDb);
      batch.set(doc(firestoreDb, 'users', uid), {
        ...data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    },
    async updateProfile(uid: string, data: Record<string, unknown>): Promise<void> {
      await updateDoc(doc(firestoreDb, 'users', uid), {
        ...data,
        updatedAt: serverTimestamp(),
      });
    },
  };
}

export async function ensureUserProfile(
  user: User,
  preferredLanguage: LanguageCode,
  preferredMode: LearningModeId,
  port?: UserProfileWritePort,
  options?: { trustedGoogleSession?: boolean }
): Promise<void> {
  const hasGoogleProvider =
    Array.isArray(user.providerData) &&
    user.providerData.some((info) => info?.providerId === 'google.com');
  const isVerifiedOrTrustedGoogle =
    Boolean(user.emailVerified) ||
    Boolean(options?.trustedGoogleSession && !user.isAnonymous && hasGoogleProvider);
  if (!isVerifiedOrTrustedGoogle || !user.email) return;
  const uid = assertValidId(user.uid, 'user');
  assertAccountWritesAllowed(uid);
  const userPath = `users/${uid}`;
  const activePort = port ?? createFirestoreUserProfileWritePort(db);

  const displayName = sanitizeText(
    user.displayName || user.email.split('@')[0] || 'Student',
    FIREBASE_LIMITS.maxDisplayName,
    'Student'
  );
  const email = sanitizeText(user.email, FIREBASE_LIMITS.maxEmail, 'student@example.com');

  let exists: boolean;
  try {
    exists = await activePort.profileExists(uid);
  } catch (error) {
    if (error instanceof AccountDeletionBlockedError) throw error;
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  // Re-check after awaited read in case deletion engaged mid-flight or in another tab
  assertAccountWritesAllowed(uid);

  const safeLang = sanitizeText(preferredLanguage, FIREBASE_LIMITS.maxLanguageLength, 'auto');
  const safeMode = sanitizeLearningMode(preferredMode);

  if (!exists) {
    try {
      await activePort.createProfile(uid, {
        uid,
        displayName,
        email,
        preferredLanguage: safeLang,
        preferredMode: safeMode,
      });
    } catch (error) {
      if (error instanceof AccountDeletionBlockedError) throw error;
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  } else {
    try {
      await activePort.updateProfile(uid, {
        displayName,
        email,
        preferredLanguage: safeLang,
        preferredMode: safeMode,
      });
    } catch (error) {
      if (error instanceof AccountDeletionBlockedError) throw error;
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
          learningMode: sanitizeLearningMode(data.learningMode),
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

    const loaded: ChatMessage[] = snap.docs.map((docSnap) => {
      const data = docSnap.data();
      const featureKind = parseFeatureKind(data.featureKind);
      const composerMode = parseComposerMode(data.composerMode);
      return {
        id: docSnap.id,
        firestoreId: docSnap.id,
        role: (data.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        text: String(data.text ?? ''),
        hasImage: Boolean(data.hasImage),
        imageName: data.imageName ? String(data.imageName) : undefined,
        ...(featureKind ? { featureKind } : {}),
        ...(composerMode ? { composerMode } : {}),
        timestamp: timestampToMs(data.createdAt),
      };
    });

    loaded.sort((a, b) => {
      if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
      if (a.role === b.role) return a.id.localeCompare(b.id);
      return a.role === 'user' ? -1 : 1;
    });

    // Recover mode metadata for legacy saved messages written before featureKind was stored
    for (let i = 0; i < loaded.length; i++) {
      const msg = loaded[i];
      if (!msg.featureKind && msg.role === 'user') {
        const nextMsg = loaded[i + 1];
        const inferredFromReply =
          nextMsg && nextMsg.role === 'assistant'
            ? inferFeatureFromAssistantReply(nextMsg.text)
            : undefined;
        const resolvedFeature =
          inferredFromReply ??
          detectStudyIntent({
            text: msg.text,
            hasImage: Boolean(msg.hasImage),
            learningMode: 'new',
            hasConversationHistory: i > 0,
            modeOverride: msg.composerMode ?? 'auto',
          });
        msg.featureKind = resolvedFeature;
        if (!msg.composerMode || msg.composerMode === 'auto') {
          msg.composerMode = resolvedFeature;
        }
      }
    }

    return loaded;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, messagesPath);
  }
}

export async function loadSavedChatWithGuard(
  uid: string,
  chatId: string,
  loader: (uid: string, chatId: string) => Promise<ChatMessage[]> = loadChatMessages
): Promise<ChatMessage[]> {
  const safeUid = assertValidId(uid, 'user');
  assertAccountWritesAllowed(safeUid);
  const safeChatId = assertValidId(chatId, 'chat');
  const loaded = await loader(safeUid, safeChatId);
  assertAccountWritesAllowed(safeUid);
  return loaded;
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
    featureKind?: StudyFeature;
    composerMode?: ComposerMode;
  }>;
}): Promise<{ chatId: string; messageIds: string[] }> {
  const safeUid = assertValidId(params.uid, 'user');
  assertAccountWritesAllowed(safeUid);
  const chatId = generateSafeDocId('chat');
  const chatPath = `users/${safeUid}/chats/${chatId}`;

  if (
    params.messages.length === 0 ||
    params.messages.length > FIREBASE_LIMITS.maxMessagesPerChat
  ) {
    throw new Error('This chat exceeds the maximum saved message limit. Please start a New Chat.');
  }

  const safeTitle = sanitizeText(params.title, FIREBASE_LIMITS.maxChatTitle, 'New Study Chat');
  const safeLang = sanitizeText(params.language, FIREBASE_LIMITS.maxLanguageLength, 'auto');
  const safeMode = sanitizeLearningMode(params.learningMode);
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
      learningMode: safeMode,
      messageCount: params.messages.length,
      lastMessagePreview: lastPreview,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const messageIds: string[] = [];
    for (const msg of params.messages) {
      const msgId = generateSafeDocId('msg');
      messageIds.push(msgId);
      const msgRef = doc(db, 'users', safeUid, 'chats', chatId, 'messages', msgId);
      const safeText = sanitizeText(
        msg.text,
        FIREBASE_LIMITS.maxMessageText,
        msg.hasImage ? '[Image Question]' : 'Message'
      );
      const safeFeature = parseFeatureKind(msg.featureKind);
      const safeComposer = parseComposerMode(msg.composerMode);
      batch.set(msgRef, {
        ownerId: safeUid,
        chatId,
        role: msg.role,
        text: safeText,
        hasImage: Boolean(msg.hasImage),
        imageName: sanitizeOptionalText(msg.imageName, FIREBASE_LIMITS.maxImageName),
        ...(safeFeature ? { featureKind: safeFeature } : {}),
        ...(safeComposer ? { composerMode: safeComposer } : {}),
        createdAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return { chatId, messageIds };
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
    featureKind?: StudyFeature;
    composerMode?: ComposerMode;
  };
}): Promise<string> {
  const safeUid = assertValidId(params.uid, 'user');
  assertAccountWritesAllowed(safeUid);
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
    const safeMode = sanitizeLearningMode(params.learningMode);
    const chatUpdates: Record<string, unknown> = {
      language: safeLang,
      learningMode: safeMode,
      messageCount: increment(1),
      lastMessagePreview: safePreview,
      updatedAt: serverTimestamp(),
    };
    if (params.title) {
      chatUpdates.title = sanitizeText(params.title, FIREBASE_LIMITS.maxChatTitle, 'Study Chat');
    }

    const safeFeature = parseFeatureKind(params.message.featureKind);
    const safeComposer = parseComposerMode(params.message.composerMode);

    batch.update(chatRef, chatUpdates);
    batch.set(msgRef, {
      ownerId: safeUid,
      chatId: safeChatId,
      role: params.message.role,
      text: safeText,
      hasImage: Boolean(params.message.hasImage),
      imageName: sanitizeOptionalText(params.message.imageName, FIREBASE_LIMITS.maxImageName),
      ...(safeFeature ? { featureKind: safeFeature } : {}),
      ...(safeComposer ? { composerMode: safeComposer } : {}),
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    return msgId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, msgPath);
  }
}

export interface ReplaceMessagePort {
  loadMessageIds: (uid: string, chatId: string) => Promise<string[]>;
  commitDeleteIdsBatch: (uid: string, chatId: string, deleteIds: string[]) => Promise<void>;
  commitTruncateAndReplace: (args: {
    uid: string;
    chatId: string;
    newMsgId: string;
    finalDeleteIds: string[];
    language: string;
    learningMode: LearningModeId;
    lastMessagePreview: string;
    newMessageFields: {
      text: string;
      hasImage: boolean;
      imageName: string;
      featureKind?: StudyFeature;
      composerMode?: ComposerMode;
    };
  }) => Promise<void>;
}

function createFirestoreReplaceMessagePort(firestoreDb: Firestore = db): ReplaceMessagePort {
  return {
    async loadMessageIds(uid: string, chatId: string): Promise<string[]> {
      const existing = await loadChatMessages(uid, chatId);
      return existing.map((m) => m.id);
    },
    async commitDeleteIdsBatch(
      uid: string,
      chatId: string,
      deleteIds: string[]
    ): Promise<void> {
      const deleteBatch = writeBatch(firestoreDb);
      for (const delId of deleteIds) {
        deleteBatch.delete(doc(firestoreDb, 'users', uid, 'chats', chatId, 'messages', delId));
      }
      await deleteBatch.commit();
    },
    async commitTruncateAndReplace(args): Promise<void> {
      const { uid, chatId, newMsgId, finalDeleteIds, language, learningMode, lastMessagePreview, newMessageFields } =
        args;
      const batch = writeBatch(firestoreDb);
      const chatRef = doc(firestoreDb, 'users', uid, 'chats', chatId);
      const newMsgRef = doc(firestoreDb, 'users', uid, 'chats', chatId, 'messages', newMsgId);

      for (const delId of finalDeleteIds) {
        batch.delete(doc(firestoreDb, 'users', uid, 'chats', chatId, 'messages', delId));
      }

      batch.update(chatRef, {
        language,
        learningMode,
        messageCount: increment(1),
        lastMessagePreview,
        updatedAt: serverTimestamp(),
      });

      batch.set(newMsgRef, {
        ownerId: uid,
        chatId,
        role: 'user',
        text: newMessageFields.text,
        hasImage: newMessageFields.hasImage,
        imageName: newMessageFields.imageName,
        ...(newMessageFields.featureKind ? { featureKind: newMessageFields.featureKind } : {}),
        ...(newMessageFields.composerMode ? { composerMode: newMessageFields.composerMode } : {}),
        createdAt: serverTimestamp(),
      });

      await batch.commit();
    },
  };
}

export async function replaceUserMessageAndTruncateInChat(
  params: {
    uid: string;
    chatId: string;
    language: LanguageCode;
    learningMode: LearningModeId;
    editedIndex: number;
    replacedMessageIds: string[];
    editedMessage: {
      text: string;
      hasImage?: boolean;
      imageName?: string;
      featureKind?: StudyFeature;
      composerMode?: ComposerMode;
    };
  },
  port?: ReplaceMessagePort
): Promise<string> {
  const safeUid = assertValidId(params.uid, 'user');
  assertAccountWritesAllowed(safeUid);
  const safeChatId = assertValidId(params.chatId, 'chat');
  const newMsgId = generateSafeDocId('msg');
  const msgPath = `users/${safeUid}/chats/${safeChatId}/messages/${newMsgId}`;
  const activePort = port ?? createFirestoreReplaceMessagePort(db);

  const safeText = sanitizeText(
    params.editedMessage.text,
    FIREBASE_LIMITS.maxMessageText,
    params.editedMessage.hasImage ? '[Image Question]' : 'Message'
  );
  const safePreview = sanitizeOptionalText(
    safeText.replace(/\s+/g, ' '),
    FIREBASE_LIMITS.maxPreviewLength
  );
  const safeLang = sanitizeText(params.language, FIREBASE_LIMITS.maxLanguageLength, 'auto');
  const safeMode = sanitizeLearningMode(params.learningMode);

  try {
    let deleteIds = params.replacedMessageIds.filter(
      (id) => id && id.length <= FIREBASE_LIMITS.maxIdLength && FIREBASE_LIMITS.idPattern.test(id)
    );

    if (deleteIds.length === 0) {
      const existingIds = await activePort.loadMessageIds(safeUid, safeChatId);
      assertAccountWritesAllowed(safeUid);
      deleteIds = existingIds
        .slice(params.editedIndex)
        .filter((id) => FIREBASE_LIMITS.idPattern.test(id));
    }

    const chunkSize = 400;
    for (let i = 0; i + chunkSize < deleteIds.length; i += chunkSize) {
      assertAccountWritesAllowed(safeUid);
      await activePort.commitDeleteIdsBatch(
        safeUid,
        safeChatId,
        deleteIds.slice(i, i + chunkSize)
      );
    }

    const tailStart =
      deleteIds.length > chunkSize
        ? deleteIds.length - (deleteIds.length % chunkSize || chunkSize)
        : 0;
    const finalDeletes = deleteIds.slice(tailStart);

    const safeFeature = parseFeatureKind(params.editedMessage.featureKind);
    const safeComposer = parseComposerMode(params.editedMessage.composerMode);

    assertAccountWritesAllowed(safeUid);
    await activePort.commitTruncateAndReplace({
      uid: safeUid,
      chatId: safeChatId,
      newMsgId,
      finalDeleteIds: finalDeletes,
      language: safeLang,
      learningMode: safeMode,
      lastMessagePreview: safePreview,
      newMessageFields: {
        text: safeText,
        hasImage: Boolean(params.editedMessage.hasImage),
        imageName: sanitizeOptionalText(
          params.editedMessage.imageName,
          FIREBASE_LIMITS.maxImageName
        ),
        ...(safeFeature ? { featureKind: safeFeature } : {}),
        ...(safeComposer ? { composerMode: safeComposer } : {}),
      },
    });
    return newMsgId;
  } catch (error) {
    if (error instanceof AccountDeletionBlockedError) throw error;
    handleFirestoreError(error, OperationType.WRITE, msgPath);
  }
}

export async function renameUserChat(
  uid: string,
  chatId: string,
  newTitle: string
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  assertAccountWritesAllowed(safeUid);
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

export const SAFE_DELETE_BATCH_SIZE = 400;
const DEFAULT_CHAT_DELETE_PAGE_SIZE = 100;

export interface ChatDeletionPort {
  listChatIdsPage: (uid: string, pageSize: number) => Promise<string[]>;
  listChatMessageIdsPage: (uid: string, chatId: string, pageSize: number) => Promise<string[]>;
  deleteChatMessagesBatch: (uid: string, chatId: string, messageIds: string[]) => Promise<void>;
  deleteChatDoc: (uid: string, chatId: string) => Promise<void>;
  profileExists: (uid: string) => Promise<boolean>;
  deleteProfileDoc: (uid: string) => Promise<void>;
}

export interface ChatDeletionOptions {
  firestoreDb?: Firestore;
  batchSize?: number;
  chatPageSize?: number;
  port?: ChatDeletionPort;
}

function normalizeDeleteLimit(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(SAFE_DELETE_BATCH_SIZE, Math.floor(raw)));
}

export function createFirestoreChatDeletionPort(firestoreDb: Firestore = db): ChatDeletionPort {
  return {
    async listChatIdsPage(uid: string, pageSize: number): Promise<string[]> {
      const q = query(
        collection(firestoreDb, 'users', uid, 'chats'),
        where('ownerId', '==', uid),
        limit(pageSize)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.id);
    },
    async listChatMessageIdsPage(
      uid: string,
      chatId: string,
      pageSize: number
    ): Promise<string[]> {
      const q = query(
        collection(firestoreDb, 'users', uid, 'chats', chatId, 'messages'),
        where('ownerId', '==', uid),
        limit(pageSize)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.id);
    },
    async deleteChatMessagesBatch(
      uid: string,
      chatId: string,
      messageIds: string[]
    ): Promise<void> {
      if (messageIds.length === 0) return;
      const safeBatchLimit = normalizeDeleteLimit(messageIds.length, SAFE_DELETE_BATCH_SIZE);
      for (let i = 0; i < messageIds.length; i += safeBatchLimit) {
        const batch = writeBatch(firestoreDb);
        for (const msgId of messageIds.slice(i, i + safeBatchLimit)) {
          const safeMsgId = assertValidId(msgId, 'message');
          batch.delete(doc(firestoreDb, 'users', uid, 'chats', chatId, 'messages', safeMsgId));
        }
        await batch.commit();
      }
    },
    async deleteChatDoc(uid: string, chatId: string): Promise<void> {
      await deleteDoc(doc(firestoreDb, 'users', uid, 'chats', chatId));
    },
    async profileExists(uid: string): Promise<boolean> {
      const snap = await getDoc(doc(firestoreDb, 'users', uid));
      return snap.exists();
    },
    async deleteProfileDoc(uid: string): Promise<void> {
      await deleteDoc(doc(firestoreDb, 'users', uid));
    },
  };
}

function resolveChatDeletionPort(options?: ChatDeletionOptions): ChatDeletionPort {
  return options?.port ?? createFirestoreChatDeletionPort(options?.firestoreDb ?? db);
}

async function deleteChatMessagesWithPort(
  safeUid: string,
  safeChatId: string,
  batchSize: number,
  port: ChatDeletionPort,
  beforeBatch?: () => void
): Promise<number> {
  let deletedMessages = 0;
  while (true) {
    beforeBatch?.();
    const messageIds = await port.listChatMessageIdsPage(safeUid, safeChatId, batchSize);
    if (messageIds.length === 0) {
      break;
    }
    for (let i = 0; i < messageIds.length; i += batchSize) {
      const chunk = messageIds
        .slice(i, i + batchSize)
        .map((id) => assertValidId(id, 'message'));
      beforeBatch?.();
      await port.deleteChatMessagesBatch(safeUid, safeChatId, chunk);
      deletedMessages += chunk.length;
    }
  }
  return deletedMessages;
}

export async function deleteChatMessages(
  uid: string,
  chatId: string,
  options?: ChatDeletionOptions
): Promise<number> {
  const safeUid = assertValidId(uid, 'user');
  assertAccountWritesAllowed(safeUid);
  const safeChatId = assertValidId(chatId, 'chat');
  const batchSize = normalizeDeleteLimit(options?.batchSize, SAFE_DELETE_BATCH_SIZE);
  const port = resolveChatDeletionPort(options);
  const messagesPath = `users/${safeUid}/chats/${safeChatId}/messages`;

  try {
    return await deleteChatMessagesWithPort(safeUid, safeChatId, batchSize, port, () =>
      assertAccountWritesAllowed(safeUid)
    );
  } catch (error) {
    if (error instanceof AccountDeletionBlockedError) throw error;
    handleFirestoreError(error, OperationType.DELETE, messagesPath);
  }
}

export async function deleteUserChat(
  uid: string,
  chatId: string,
  options?: ChatDeletionOptions
): Promise<void> {
  const safeUid = assertValidId(uid, 'user');
  assertAccountWritesAllowed(safeUid);
  const safeChatId = assertValidId(chatId, 'chat');
  const chatPath = `users/${safeUid}/chats/${safeChatId}`;
  const batchSize = normalizeDeleteLimit(options?.batchSize, SAFE_DELETE_BATCH_SIZE);
  const port = resolveChatDeletionPort(options);

  try {
    await deleteChatMessagesWithPort(safeUid, safeChatId, batchSize, port, () =>
      assertAccountWritesAllowed(safeUid)
    );
    assertAccountWritesAllowed(safeUid);
    await port.deleteChatDoc(safeUid, safeChatId);
  } catch (error) {
    if (error instanceof AccountDeletionBlockedError) throw error;
    handleFirestoreError(error, OperationType.DELETE, chatPath);
  }
}

export async function deleteAllUserChats(
  uid: string,
  options?: ChatDeletionOptions
): Promise<{ deletedChats: number; deletedMessages: number }> {
  const safeUid = assertValidId(uid, 'user');
  const chatsPath = `users/${safeUid}/chats`;
  const batchSize = normalizeDeleteLimit(options?.batchSize, SAFE_DELETE_BATCH_SIZE);
  const chatPageSize = normalizeDeleteLimit(
    options?.chatPageSize,
    DEFAULT_CHAT_DELETE_PAGE_SIZE
  );
  const port = resolveChatDeletionPort(options);

  try {
    let deletedChats = 0;
    let deletedMessages = 0;

    while (true) {
      const chatIds = await port.listChatIdsPage(safeUid, chatPageSize);
      if (chatIds.length === 0) {
        break;
      }

      for (const rawChatId of chatIds) {
        const safeChatId = assertValidId(rawChatId, 'chat');
        const msgCount = await deleteChatMessagesWithPort(
          safeUid,
          safeChatId,
          batchSize,
          port
        );
        deletedMessages += msgCount;
        await port.deleteChatDoc(safeUid, safeChatId);
        deletedChats += 1;
      }
    }

    return { deletedChats, deletedMessages };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, chatsPath);
  }
}

export async function deleteUserProfile(
  uid: string,
  options?: ChatDeletionOptions
): Promise<boolean> {
  const safeUid = assertValidId(uid, 'user');
  const userPath = `users/${safeUid}`;
  const port = resolveChatDeletionPort(options);

  try {
    const exists = await port.profileExists(safeUid);
    if (!exists) {
      return false;
    }
    await port.deleteProfileDoc(safeUid);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, userPath);
  }
}
