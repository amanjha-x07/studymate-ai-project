import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { AdaptivePracticeView } from './components/AdaptivePracticeView';
import { AuthModal, type AuthModalMode } from './components/AuthModal';
import { BottomComposer } from './components/BottomComposer';
import { ChatSidebar } from './components/ChatSidebar';
import { ConversationStream } from './components/ConversationStream';
import { Header } from './components/Header';
import { PrivacyNoticeModal } from './components/PrivacyNoticeModal';
import { SettingsModal } from './components/SettingsModal';
import { WelcomeView } from './components/WelcomeView';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { AccountDeletionBlockedError, isAccountWriteBlocked } from './lib/accountDataDeletion';
import {
  clearGuestConceptMastery,
  loadGuestConceptMastery,
  saveGuestConceptMastery,
} from './lib/adaptiveEngine';
import { auth } from './lib/firebase';
import {
  clearPendingGoogleRedirectSnapshot,
  loadPendingGoogleRedirectSnapshot,
  type PendingGoogleRedirectSnapshot,
} from './lib/googleAuthRedirect';
import { classifyAuthTransition, clearTransientUserState } from './lib/sessionCleanup';
import {
  appendMessageToChat,
  createChatWithMessages,
  deleteUserChat,
  deriveChatTitleFromInput,
  loadSavedChatWithGuard,
  renameUserChat,
  replaceUserMessageAndTruncateInChat,
  subscribeUserChats,
} from './lib/chatStorage';
import {
  clearTopicConceptMastery,
  saveConceptPerformance,
  subscribeConceptMastery,
} from './lib/conceptMasteryStorage';
import {
  LEARNING_MODES,
  resolveLanguageOption,
  type ChatApiMessage,
  type ChatMessage,
  type ComposerMode,
  type ConceptPerformance,
  type DailyQuotaSummary,
  type ExplainResponse,
  type ImageAttachment,
  type LanguageCode,
  type LearningModeId,
  type QuizResponse,
  type SavedChatSession,
  type SmartNotesResponse,
  type SolveResponse,
  type StudyFeature,
} from './types/study';
import { detectStudyIntent, extractCleanTopic } from './utils/intentRouter';
import { prepareMessageEditTurn } from './utils/messageEdit';
import {
  formatUserFacingError,
  getApiJson,
  isAuthRequiredError,
  isQuotaLimitError,
  isRequestCancelledError,
  postApiJson,
  runWithGuestSessionRecovery,
} from './utils/networkError';
import {
  normalizeTopicInput,
  PRACTICE_VALIDATION_ERROR,
  STUDY_LIMITS,
  toShortStudyTopic,
  validateClientStudySubmission,
} from './utils/studyValidation';

function getSafeErrorLogInfo(err: unknown): { name: string; code?: string } {
  const name = err instanceof Error ? err.name : 'Error';
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '').slice(0, 64)
      : undefined;
  return code ? { name, code } : { name };
}

function buildBoundedChatPayload(history: ChatApiMessage[]): ChatApiMessage[] {
  const normalized: ChatApiMessage[] = [];
  for (const item of history.slice(-STUDY_LIMITS.maxChatMessages)) {
    const role = item.role === 'model' ? 'model' : 'user';
    const maxLen =
      role === 'model'
        ? STUDY_LIMITS.maxChatModelMessageLength
        : STUDY_LIMITS.maxChatMessageLength;
    const text = (item.text || '').trim().slice(0, maxLen);
    const hasImage = role === 'user' && Boolean(item.image);
    if (role === 'model' && !text) continue;
    if (role === 'user' && !text && !hasImage) continue;
    if (normalized.length === 0 && role === 'model') continue;
    if (role === 'model' && normalized[normalized.length - 1]?.role === 'model') continue;

    normalized.push({
      role,
      text,
      ...(hasImage && item.image ? { image: item.image } : {}),
    });
  }

  let keptImages = 0;
  for (let i = normalized.length - 1; i >= 0; i -= 1) {
    if (normalized[i].image) {
      keptImages += 1;
      if (keptImages > STUDY_LIMITS.maxChatImages) {
        const { image: _dropped, ...withoutImg } = normalized[i];
        normalized[i] = withoutImg.text ? withoutImg : { ...withoutImg, text: '[Image Question]' };
      }
    }
  }

  let totalChars = normalized.reduce((sum, m) => sum + m.text.length, 0);
  while (totalChars > STUDY_LIMITS.maxChatTotalChars && normalized.length > 1) {
    const removed = normalized.shift();
    if (removed) totalChars -= removed.text.length;
    while (normalized.length > 1 && normalized[0]?.role === 'model') {
      const leadingModel = normalized.shift();
      if (leadingModel) totalChars -= leadingModel.text.length;
    }
  }

  return normalized;
}

function buildBoundedConversationHistory(
  history: ChatApiMessage[]
): Array<{ role: 'user' | 'assistant'; text: string }> {
  const turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  for (const m of history.slice(0, -1).slice(-STUDY_LIMITS.maxConversationHistoryTurns)) {
    if (typeof m.text !== 'string') continue;
    const text = m.text.trim().slice(0, STUDY_LIMITS.maxChatMessageLength);
    if (!text) continue;
    const role: 'user' | 'assistant' = m.role === 'model' ? 'assistant' : 'user';
    if (turns.length === 0 && role === 'assistant') continue;
    if (role === 'assistant' && turns[turns.length - 1]?.role === 'assistant') continue;
    turns.push({ role, text });
  }

  let totalChars = turns.reduce((sum, t) => sum + t.text.length, 0);
  while (totalChars > STUDY_LIMITS.maxConversationHistoryTotalChars && turns.length > 0) {
    const removed = turns.shift();
    if (removed) totalChars -= removed.text.length;
    while (turns.length > 0 && turns[0]?.role === 'assistant') {
      const leadingAssistant = turns.shift();
      if (leadingAssistant) totalChars -= leadingAssistant.text.length;
    }
  }

  return turns;
}

function serializeSolveForHistory(solved: SolveResponse): string {
  if (solved.isReadable === false) {
    return solved.errorReason || 'Could not read the uploaded question clearly.';
  }
  if (solved.isAmbiguous) {
    return [
      solved.detectedQuestion ? `Detected Question: ${solved.detectedQuestion}` : '',
      solved.clarificationQuestion || 'More information is needed to solve this accurately.',
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  const stepsSummary = (Array.isArray(solved.steps) ? solved.steps : [])
    .map(
      (s) =>
        `${s.stage ? `[${s.stage}] ` : ''}${s.stepNumber}. ${s.title}\n${s.work ? `${s.work}\n` : ''}${s.explanation}`
    )
    .join('\n\n');

  return [
    `**Question:** ${solved.detectedQuestion || ''}`,
    `**Final Answer:** ${solved.finalAnswer || ''}`,
    solved.methodSummary ? `**Method:** ${solved.methodSummary}` : '',
    stepsSummary ? `**Steps:**\n${stepsSummary}` : '',
    solved.verificationDetails ? `**Verification:** ${solved.verificationDetails}` : '',
    solved.verificationTip ? `**How to Check:** ${solved.verificationTip}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function serializeExplainForHistory(explained: ExplainResponse): string {
  const stepsSummary = (Array.isArray(explained.steps) ? explained.steps : [])
    .map((s) => `${s.stepNumber}. **${s.heading}:** ${s.detail}`)
    .join('\n');
  const takeaways = (Array.isArray(explained.keyTakeaways) ? explained.keyTakeaways : [])
    .map((t) => `- ${t}`)
    .join('\n');

  return [
    `### ${explained.title || ''}`,
    explained.summary || '',
    explained.coreExplanation || '',
    explained.realWorldExample
      ? `**Example (${explained.realWorldExample.title || ''}):** ${explained.realWorldExample.scenario || ''}`
      : '',
    stepsSummary ? `**Step-by-Step:**\n${stepsSummary}` : '',
    takeaways ? `**Key Takeaways:**\n${takeaways}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function serializeNotesForHistory(notes: SmartNotesResponse): string {
  const sectionsSummary = (Array.isArray(notes.sections) ? notes.sections : [])
    .map(
      (sec, idx) =>
        `${idx + 1}. **${sec.heading || ''}**\n${sec.summary || ''}\n${(Array.isArray(sec.bullets)
          ? sec.bullets
          : []
        )
          .map((b) => `- ${b}`)
          .join('\n')}`
    )
    .join('\n\n');
  const defs = (Array.isArray(notes.keyDefinitions) ? notes.keyDefinitions : [])
    .map((d) => `- **${d.term}:** ${d.definition}`)
    .join('\n');

  return [
    `### Smart Notes: ${notes.topicTitle || ''}`,
    notes.overview || '',
    sectionsSummary,
    defs ? `**Key Definitions:**\n${defs}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function serializeQuizForHistory(quiz: QuizResponse): string {
  const qLines = (Array.isArray(quiz.questions) ? quiz.questions : [])
    .map((q, idx) => `${idx + 1}. ${q.question}`)
    .join('\n');
  return [`### Practice Quiz: ${quiz.topicTitle || ''}`, qLines].filter(Boolean).join('\n\n');
}

interface PendingRetryAction {
  text: string;
  image?: ImageAttachment;
  feature: Exclude<StudyFeature, 'practice'>;
  apiHistorySnapshot: ChatApiMessage[];
  persistedChatId: string | null;
  savedCountBeforeAssistant: number;
}

interface WorkspaceProps {
  language: LanguageCode;
  learningMode: LearningModeId;
  initialRedirectSnapshot: PendingGoogleRedirectSnapshot | null;
  onLanguageChange: (language: LanguageCode) => void;
  onLearningModeStateChange: (mode: LearningModeId) => void;
}

function StudyWorkspace({
  language,
  learningMode,
  initialRedirectSnapshot,
  onLanguageChange,
  onLearningModeStateChange,
}: WorkspaceProps) {
  const {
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
  } = useAuth();

  const deletionBlocking =
    isDeletionGuardActive || (user ? isAccountWriteBlocked(user.uid) : false);

  // Sidebar & modal UI state
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('signin');
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);
  const [accountDeletedNotice, setAccountDeletedNotice] = useState(false);

  // Composer state
  const [inputText, setInputText] = useState('');
  const [attachedImage, setAttachedImage] = useState<ImageAttachment | undefined>(undefined);
  const [modeOverride, setModeOverride] = useState<ComposerMode>(
    () => initialRedirectSnapshot?.modeOverride ?? 'auto'
  );

  // Conversation & Adaptive Practice state
  const [messages, setMessages] = useState<ChatMessage[]>(
    () => initialRedirectSnapshot?.messages ?? []
  );
  const [chatApiHistory, setChatApiHistory] = useState<ChatApiMessage[]>(
    () => initialRedirectSnapshot?.chatApiHistory ?? []
  );
  const [isSending, setIsSending] = useState(false);
  const [sendingFeature, setSendingFeature] = useState<StudyFeature>('chat');
  const [requestError, setRequestError] = useState<string | null>(null);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [practiceTopic, setPracticeTopic] = useState<string | null>(
    () => initialRedirectSnapshot?.practiceTopic ?? null
  );
  const [practiceTopicDraft, setPracticeTopicDraft] = useState<string>(
    () => initialRedirectSnapshot?.practiceTopicDraft ?? ''
  );
  const [practiceTopicError, setPracticeTopicError] = useState<string | null>(null);
  const [lastTopicContext, setLastTopicContext] = useState<string>(
    () => initialRedirectSnapshot?.lastTopicContext ?? ''
  );
  const [quotaSummary, setQuotaSummary] = useState<DailyQuotaSummary | null>(null);

  // Saved chats state (Firestore when signed in with Google)
  const [savedChats, setSavedChats] = useState<SavedChatSession[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [loadingSavedChat, setLoadingSavedChat] = useState(false);

  // Adaptive Practice concept mastery records
  const [masteryRecords, setMasteryRecords] = useState<ConceptPerformance[]>(() => {
    const guestStored = loadGuestConceptMastery();
    if (guestStored.length > 0) return guestStored;
    return initialRedirectSnapshot?.masteryRecords ?? [];
  });

  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const prevUserIdRef = useRef<string | null>(null);
  const prevIsGoogleUserRef = useRef<boolean>(false);
  const pendingGuestMigrationRef = useRef<{
    messages: ChatMessage[];
    masteryRecords: ConceptPerformance[];
    language: LanguageCode;
    learningMode: LearningModeId;
  } | null>(
    initialRedirectSnapshot?.wasGuest
      ? {
          messages: initialRedirectSnapshot.messages.slice(),
          masteryRecords: (loadGuestConceptMastery().length > 0
            ? loadGuestConceptMastery()
            : initialRedirectSnapshot.masteryRecords
          ).slice(),
          language: initialRedirectSnapshot.language,
          learningMode: initialRedirectSnapshot.learningMode,
        }
      : null
  );
  const lastRetryRef = useRef<PendingRetryAction | null>(null);
  const guestRecoveryPreservingStateRef = useRef<boolean>(false);
  const activeConversationNonceRef = useRef<number>(0);
  const activeTurnAbortControllerRef = useRef<AbortController | null>(null);
  const userCancelledTurnRef = useRef<boolean>(false);
  const submitLockRef = useRef<boolean>(false);
  const clientMsgCounterRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      activeTurnAbortControllerRef.current?.abort();
      activeTurnAbortControllerRef.current = null;
    };
  }, []);

  const nextClientMsgId = useCallback((prefix: 'user' | 'assistant') => {
    clientMsgCounterRef.current += 1;
    return `${prefix}-${Date.now()}-${clientMsgCounterRef.current}`;
  }, []);

  const activeLanguageInfo = useMemo(() => resolveLanguageOption(language), [language]);
  const activeLearningModeInfo = useMemo(
    () => LEARNING_MODES.find((m) => m.id === learningMode) ?? LEARNING_MODES[0],
    [learningMode]
  );

  const activeChatTitle = useMemo(() => {
    if (activeChatId) {
      return savedChats.find((c) => c.id === activeChatId)?.title;
    }
    if (messages.length > 0) {
      const firstUserMsg = messages.find((m) => m.role === 'user');
      if (firstUserMsg) {
        return deriveChatTitleFromInput(firstUserMsg.text, firstUserMsg.imageName);
      }
    }
    return undefined;
  }, [activeChatId, savedChats, messages]);

  // Close mobile drawer on Escape key
  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileSidebarOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [mobileSidebarOpen]);

  // Clear one-time redirect snapshot once initial auth state settles; if sign-in is not active
  // and user is not a verified Google user, drop stale redirect migration intent.
  useEffect(() => {
    if (!authReady || authBusy) return;
    clearPendingGoogleRedirectSnapshot();
    if (!isGoogleUser) {
      pendingGuestMigrationRef.current = null;
    }
  }, [authReady, authBusy, isGoogleUser]);

  // Surface OAuth redirect errors (such as unauthorized-domain or cancelled sign-in) visibly
  useEffect(() => {
    if (!authReady || !redirectAuthErrorPending) return;
    consumeRedirectAuthErrorPending();
    setAuthModalMode('signin');
    setAuthModalOpen(true);
  }, [authReady, redirectAuthErrorPending, consumeRedirectAuthErrorPending]);

  // Load daily quota summary whenever active Firebase identity or tier changes
  useEffect(() => {
    if (!authReady || !user) {
      setQuotaSummary(null);
      return;
    }

    let cancelled = false;
    setQuotaSummary(null);
    void getApiJson<DailyQuotaSummary>(
      '/api/study/quota',
      'Unable to load daily usage limits'
    )
      .then((summary) => {
        if (!cancelled) setQuotaSummary(summary);
      })
      .catch(() => {
        // Non-fatal: quota also arrives in study POST responses
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user?.uid, isGoogleUser]);

  // Clear attached image if user is not signed in with Google
  useEffect(() => {
    if (!isGoogleUser) {
      setAttachedImage(undefined);
    }
  }, [isGoogleUser]);

  // Immediately invalidate in-flight AI turns and guest migrations whenever deletion guard engages
  useEffect(() => {
    if (!deletionBlocking) return;
    activeConversationNonceRef.current += 1;
    userCancelledTurnRef.current = false;
    activeTurnAbortControllerRef.current?.abort();
    activeTurnAbortControllerRef.current = null;
    submitLockRef.current = false;
    pendingGuestMigrationRef.current = null;
    lastRetryRef.current = null;
    setIsSending(false);
  }, [deletionBlocking]);

  // Subscribe to Firestore saved chats when authenticated with verified Google account
  useEffect(() => {
    const currentUid = user?.uid ?? null;
    const prevUid = prevUserIdRef.current;
    const wasGoogle = prevIsGoogleUserRef.current;

    const transition = classifyAuthTransition({
      prevUid,
      currentUid,
      wasGoogle,
      isGoogleUser,
      hasPendingGuestMigration: Boolean(pendingGuestMigrationRef.current),
      deletionBlocking,
      isRecoveringGuestSession: guestRecoveryPreservingStateRef.current,
    });

    if (currentUid !== null && currentUid !== prevUid) {
      guestRecoveryPreservingStateRef.current = false;
    }

    prevUserIdRef.current = currentUid;
    prevIsGoogleUserRef.current = isGoogleUser;

    if (transition === 'reset') {
      activeConversationNonceRef.current += 1;
      userCancelledTurnRef.current = false;
      activeTurnAbortControllerRef.current?.abort();
      activeTurnAbortControllerRef.current = null;
      submitLockRef.current = false;
      pendingGuestMigrationRef.current = null;
      lastRetryRef.current = null;
      clearTransientUserState({
        setActiveChatId,
        setSavedChats,
        setChatsLoading,
        setLoadingSavedChat,
        setMessages,
        setChatApiHistory,
        setInputText,
        setAttachedImage,
        setModeOverride,
        setLastTopicContext,
        setIsSending,
        setSendingFeature,
        setRequestError,
        setComposerError,
        setPracticeTopic,
        setPracticeTopicDraft,
        setPracticeTopicError,
        setQuotaSummary,
        setMasteryRecords,
      });
    } else if (transition === 'guest-upgrade') {
      setActiveChatId(null);
    }

    if (!authReady || !user || !isGoogleUser || !profileReady || deletionBlocking) {
      setSavedChats([]);
      setChatsLoading(false);
      return;
    }

    setChatsLoading(true);
    const unsubscribe = subscribeUserChats(
      user.uid,
      (chats) => {
        setSavedChats(chats);
        setChatsLoading(false);
      },
      (err) => {
        console.error('Saved chats subscription failed:', getSafeErrorLogInfo(err));
        setChatsLoading(false);
      }
    );

    return unsubscribe;
  }, [authReady, user, isGoogleUser, profileReady, deletionBlocking]);

  // Migrate pending guest conversation to Firestore once Google profile is ready
  useEffect(() => {
    if (
      !authReady ||
      !user ||
      !isGoogleUser ||
      !profileReady ||
      isSending ||
      activeChatId ||
      deletionBlocking ||
      isAccountWriteBlocked(user.uid)
    ) {
      return;
    }
    const pending = pendingGuestMigrationRef.current;
    if (!pending || pending.messages.length === 0) {
      return;
    }

    const messagesToPersist = pending.messages.slice();
    pending.messages = [];

    const firstUser = messagesToPersist.find((m) => m.role === 'user');
    const title = firstUser
      ? deriveChatTitleFromInput(firstUser.text, firstUser.imageName)
      : 'Study Chat';

    void createChatWithMessages({
      uid: user.uid,
      title,
      language: pending.language,
      learningMode: pending.learningMode,
      messages: messagesToPersist.map((m) => ({
        role: m.role,
        text: m.text || (m.hasImage ? '[Image Question]' : 'Message'),
        hasImage: Boolean(m.hasImage),
        imageName: m.imageName,
        featureKind: m.featureKind,
        composerMode: m.composerMode,
      })),
    })
      .then((created) => {
        if (isAccountWriteBlocked(user.uid)) return;
        setActiveChatId(created.chatId);
        setMessages((prev) =>
          prev.map((m, idx) =>
            created.messageIds[idx] ? { ...m, firestoreId: created.messageIds[idx] } : m
          )
        );
      })
      .catch((err) => {
        console.error('Failed to migrate guest conversation:', getSafeErrorLogInfo(err));
      });
  }, [authReady, user, isGoogleUser, profileReady, isSending, activeChatId, deletionBlocking]);

  // Subscribe to concept mastery (and migrate guest concept mastery upon Google sign-in)
  useEffect(() => {
    if (!authReady) return;
    if (!user || !isGoogleUser) {
      setMasteryRecords(loadGuestConceptMastery());
      return;
    }
    if (!profileReady || deletionBlocking || isAccountWriteBlocked(user.uid)) {
      if (
        deletionBlocking ||
        isAccountWriteBlocked(user.uid) ||
        !pendingGuestMigrationRef.current
      ) {
        setMasteryRecords([]);
      }
      return;
    }

    const unsubscribe = subscribeConceptMastery(
      user.uid,
      (records) => {
        if (isAccountWriteBlocked(user.uid)) return;
        setMasteryRecords(records);

        const pending = pendingGuestMigrationRef.current;
        if (pending && pending.masteryRecords.length > 0) {
          const toMigrate = pending.masteryRecords.slice();
          pending.masteryRecords = [];

          const existingByKey = new Map(records.map((r) => [r.conceptKey, r]));
          const candidates = toMigrate.filter((guestRec) => {
            if (guestRec.attempts <= 0) return false;
            const existing = existingByKey.get(guestRec.conceptKey);
            return !existing || existing.attempts === 0;
          });

          if (candidates.length > 0 && !isAccountWriteBlocked(user.uid)) {
            void Promise.all(
              candidates.map((rec) =>
                saveConceptPerformance(user.uid, rec).catch((err) => {
                  console.error(
                    'Failed to migrate guest concept mastery:',
                    getSafeErrorLogInfo(err)
                  );
                })
              )
            );
          }
        }
        clearGuestConceptMastery();
      },
      (err) => {
        console.error('Concept mastery subscription failed:', getSafeErrorLogInfo(err));
      }
    );

    return unsubscribe;
  }, [authReady, user, isGoogleUser, profileReady, deletionBlocking]);

  const handleSaveConceptRecord = useCallback(
    async (record: ConceptPerformance) => {
      if (deletionBlocking || (user && isAccountWriteBlocked(user.uid))) {
        return;
      }
      setMasteryRecords((prev) => {
        const filtered = prev.filter((r) => r.conceptKey !== record.conceptKey);
        const next = [record, ...filtered].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        if (!user || !isGoogleUser) {
          saveGuestConceptMastery(next);
        }
        return next;
      });

      if (user && isGoogleUser && profileReady && !isAccountWriteBlocked(user.uid)) {
        try {
          await saveConceptPerformance(user.uid, record);
        } catch (err) {
          console.error('Failed to persist concept mastery:', getSafeErrorLogInfo(err));
        }
      }
    },
    [user, isGoogleUser, profileReady, deletionBlocking]
  );

  const handleClearTopicMastery = useCallback(
    async (subjectTopic: string) => {
      if (deletionBlocking || (user && isAccountWriteBlocked(user.uid))) {
        return;
      }
      const norm = subjectTopic.trim().toLowerCase();
      const snapshot = masteryRecords;
      setMasteryRecords((prev) => {
        const next = prev.filter((r) => r.subjectTopic.trim().toLowerCase() !== norm);
        if (!user || !isGoogleUser) {
          saveGuestConceptMastery(next);
        }
        return next;
      });

      if (user && isGoogleUser && profileReady && !isAccountWriteBlocked(user.uid)) {
        try {
          await clearTopicConceptMastery(user.uid, snapshot, subjectTopic);
        } catch (err) {
          console.error('Failed to clear topic mastery:', getSafeErrorLogInfo(err));
        }
      }
    },
    [masteryRecords, user, isGoogleUser, profileReady, deletionBlocking]
  );

  const recoverGuestSessionForRetry = useCallback(async (): Promise<boolean> => {
    if (deletionBlocking || (user && isAccountWriteBlocked(user.uid))) {
      return false;
    }
    const uidBefore = user?.uid ?? auth.currentUser?.uid ?? null;
    guestRecoveryPreservingStateRef.current = true;
    let recovered = false;
    try {
      recovered = await ensureGuestSession({ recoverIfNeeded: true });
      return recovered;
    } finally {
      const uidAfter = auth.currentUser?.uid ?? null;
      if (!recovered || !uidAfter || uidAfter === uidBefore) {
        guestRecoveryPreservingStateRef.current = false;
      }
    }
  }, [deletionBlocking, ensureGuestSession, user]);

  const executeStudyTurn = useCallback(
    async (
      params: PendingRetryAction,
      options?: { guestRecoveryAttempted?: boolean }
    ) => {
      const {
        text,
        image,
        feature,
        apiHistorySnapshot,
        persistedChatId,
        savedCountBeforeAssistant,
      } = params;

      if (deletionBlocking || (user && isAccountWriteBlocked(user.uid))) {
        submitLockRef.current = false;
        return;
      }

      const turnNonce = activeConversationNonceRef.current;
      activeTurnAbortControllerRef.current?.abort();
      const turnAbortController = new AbortController();
      activeTurnAbortControllerRef.current = turnAbortController;
      userCancelledTurnRef.current = false;

      const isTurnAborted = () =>
        activeConversationNonceRef.current !== turnNonce ||
        turnAbortController.signal.aborted ||
        deletionBlocking ||
        Boolean(user && isAccountWriteBlocked(user.uid));

      lastRetryRef.current = params;
      setIsSending(true);
      setSendingFeature(feature);
      setRequestError(null);

      try {
        const runStudyAttempt = async (): Promise<{
          assistantMessage: ChatMessage;
          assistantTextForHistory: string;
        } | null> => {
          let assistantMessage: ChatMessage;
          let assistantTextForHistory = '';

        if (feature === 'chat') {
          const payload = await postApiJson<{ reply?: string; quota?: DailyQuotaSummary }>(
            '/api/study/chat',
            {
              messages: buildBoundedChatPayload(apiHistorySnapshot),
              language,
              learningMode,
            },
            'Unable to send message right now',
            { signal: turnAbortController.signal }
          );

          if (isTurnAborted()) {
            return null;
          }

          if (payload.quota) {
            setQuotaSummary(payload.quota);
          }

          if (!payload.reply) {
            throw new Error('Unable to send message right now. Please try again.');
          }

          assistantTextForHistory = payload.reply;
          assistantMessage = {
            id: nextClientMsgId('assistant'),
            role: 'assistant',
            text: payload.reply,
            featureKind: 'chat',
            timestamp: Date.now(),
          };
        } else {
          const cleanTopic = extractCleanTopic(text, feature);
          const priorTurnHistory = buildBoundedConversationHistory(apiHistorySnapshot);

          if (feature === 'solve') {
            const solved = await postApiJson<SolveResponse>(
              '/api/study/solve',
              {
                topic: cleanTopic,
                language,
                learningMode,
                ...(priorTurnHistory.length > 0
                  ? { conversationHistory: priorTurnHistory }
                  : {}),
                ...(image
                  ? {
                      image: {
                        mimeType: image.mimeType,
                        data: image.data,
                      },
                    }
                  : {}),
              },
              'Unable to solve this question',
              { signal: turnAbortController.signal }
            );
            if (isTurnAborted()) {
              return null;
            }
            if (solved.quota) {
              setQuotaSummary(solved.quota);
            }
            assistantTextForHistory = serializeSolveForHistory(solved);
            if (solved.detectedQuestion) {
              setLastTopicContext(toShortStudyTopic(solved.detectedQuestion));
            }
            assistantMessage = {
              id: nextClientMsgId('assistant'),
              role: 'assistant',
              text: assistantTextForHistory,
              imagePreviewUrl: image?.previewUrl,
              featureKind: 'solve',
              topicLabel: solved.detectedQuestion || cleanTopic,
              solveData: solved,
              timestamp: Date.now(),
            };
          } else if (feature === 'explain') {
            const explained = await postApiJson<ExplainResponse>(
              '/api/study/explain',
              {
                topic: cleanTopic,
                language,
                learningMode,
                ...(priorTurnHistory.length > 0
                  ? { conversationHistory: priorTurnHistory }
                  : {}),
              },
              'Unable to load explanation',
              { signal: turnAbortController.signal }
            );
            if (isTurnAborted()) {
              return null;
            }
            if (explained.quota) {
              setQuotaSummary(explained.quota);
            }
            assistantTextForHistory = serializeExplainForHistory(explained);
            setLastTopicContext(toShortStudyTopic(explained.title || cleanTopic));
            assistantMessage = {
              id: nextClientMsgId('assistant'),
              role: 'assistant',
              text: assistantTextForHistory,
              featureKind: 'explain',
              topicLabel: explained.title || cleanTopic,
              explainData: explained,
              timestamp: Date.now(),
            };
          } else if (feature === 'notes') {
            const notes = await postApiJson<SmartNotesResponse>(
              '/api/study/notes',
              {
                topic: cleanTopic,
                language,
                learningMode,
                ...(priorTurnHistory.length > 0
                  ? { conversationHistory: priorTurnHistory }
                  : {}),
              },
              'Unable to generate smart notes',
              { signal: turnAbortController.signal }
            );
            if (isTurnAborted()) {
              return null;
            }
            if (notes.quota) {
              setQuotaSummary(notes.quota);
            }
            assistantTextForHistory = serializeNotesForHistory(notes);
            setLastTopicContext(toShortStudyTopic(notes.topicTitle || cleanTopic));
            assistantMessage = {
              id: nextClientMsgId('assistant'),
              role: 'assistant',
              text: assistantTextForHistory,
              featureKind: 'notes',
              topicLabel: notes.topicTitle || cleanTopic,
              notesData: notes,
              timestamp: Date.now(),
            };
          } else {
            const quiz = await postApiJson<QuizResponse>(
              '/api/study/quiz',
              {
                topic: cleanTopic,
                language,
                learningMode,
                ...(priorTurnHistory.length > 0
                  ? { conversationHistory: priorTurnHistory }
                  : {}),
              },
              'Unable to generate practice quiz',
              { signal: turnAbortController.signal }
            );
            if (isTurnAborted()) {
              return null;
            }
            if (quiz.quota) {
              setQuotaSummary(quiz.quota);
            }
            assistantTextForHistory = serializeQuizForHistory(quiz);
            setLastTopicContext(toShortStudyTopic(quiz.topicTitle || cleanTopic));
            assistantMessage = {
              id: nextClientMsgId('assistant'),
              role: 'assistant',
              text: assistantTextForHistory,
              featureKind: 'quiz',
              topicLabel: quiz.topicTitle || cleanTopic,
              quizData: quiz,
              timestamp: Date.now(),
            };
          }
        }

          return { assistantMessage, assistantTextForHistory };
        };

        const attemptOutcome = await runWithGuestSessionRecovery(runStudyAttempt, {
          requiresGoogleAuth: Boolean(image),
          isGoogleUser,
          canAttemptGuestRecovery:
            !isGoogleUser &&
            !deletionBlocking &&
            !(user && isAccountWriteBlocked(user.uid)) &&
            (!user || isGuest),
          alreadyAttemptedRecovery: Boolean(options?.guestRecoveryAttempted),
          recoverGuestSession: recoverGuestSessionForRetry,
          isAborted: isTurnAborted,
        });

        if (!attemptOutcome || isTurnAborted()) {
          return;
        }
        const { assistantMessage, assistantTextForHistory } = attemptOutcome;

        lastRetryRef.current = null;
        setMessages((prev) => [...prev, assistantMessage]);
        setChatApiHistory([
          ...apiHistorySnapshot,
          { role: 'model', text: assistantTextForHistory },
        ]);

        if (
          user &&
          isGoogleUser &&
          profileReady &&
          persistedChatId &&
          !deletionBlocking &&
          !isAccountWriteBlocked(user.uid)
        ) {
          try {
            const savedAssistantMsgId = await appendMessageToChat({
              uid: user.uid,
              chatId: persistedChatId,
              language,
              learningMode,
              nextMessageCount: savedCountBeforeAssistant + 1,
              message: {
                role: 'assistant',
                text: assistantTextForHistory,
                hasImage: false,
                featureKind: assistantMessage.featureKind,
              },
            });
            if (activeConversationNonceRef.current === turnNonce) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMessage.id
                    ? { ...m, firestoreId: savedAssistantMsgId }
                    : m
                )
              );
            }
          } catch (persistErr) {
            console.error('Failed to persist assistant message:', getSafeErrorLogInfo(persistErr));
          }
        }
      } catch (err: unknown) {
        if (isRequestCancelledError(err) || turnAbortController.signal.aborted || isTurnAborted()) {
          if (
            userCancelledTurnRef.current &&
            activeConversationNonceRef.current === turnNonce &&
            !deletionBlocking
          ) {
            setRequestError(
              'Request cancelled. You can edit your message or click Retry to try again.'
            );
          }
          return;
        }
        if (isQuotaLimitError(err) && err.quota) {
          setQuotaSummary(err.quota);
        }
        if (isAuthRequiredError(err)) {
          setAuthModalMode('signin');
          setAuthModalOpen(true);
        }
        setRequestError(
          formatUserFacingError(
            err,
            'Unable to reach StudyMate AI server. Please try again.'
          )
        );
      } finally {
        if (activeTurnAbortControllerRef.current === turnAbortController) {
          activeTurnAbortControllerRef.current = null;
        }
        if (activeConversationNonceRef.current === turnNonce) {
          setIsSending(false);
          submitLockRef.current = false;
        }
      }
    },
    [
      language,
      learningMode,
      user,
      isGuest,
      isGoogleUser,
      profileReady,
      deletionBlocking,
      nextClientMsgId,
      recoverGuestSessionForRetry,
    ]
  );

  const handleCancelTurn = useCallback(() => {
    if (!activeTurnAbortControllerRef.current && !isSending) return;
    userCancelledTurnRef.current = true;
    activeTurnAbortControllerRef.current?.abort();
    activeTurnAbortControllerRef.current = null;
    submitLockRef.current = false;
    setIsSending(false);
    setRequestError('Request cancelled. You can edit your message or click Retry to try again.');
  }, [isSending]);

  const submitPrompt = useCallback(
    async (
      rawText: string,
      image?: ImageAttachment,
      explicitFeature?: StudyFeature
    ) => {
      if (submitLockRef.current || isSending || loadingSavedChat || deletionBlocking) return;
      if (user && isAccountWriteBlocked(user.uid)) return;
      setAccountDeletedNotice(false);
      const trimmed = normalizeTopicInput(rawText);
      if (!trimmed && !image) return;

      if (!authReady) return;
      submitLockRef.current = true;
      let handoffToExecute = false;

      try {
        if (!user || (!isGuest && !isGoogleUser && !image)) {
          const guestStarted = await ensureGuestSession();
          if (!guestStarted) {
            setComposerError('Unable to start your session. Please check your connection or sign in with Google.');
            setAuthModalMode('signin');
            setAuthModalOpen(true);
            return;
          }
        }

        if (image && !isGoogleUser) {
          setComposerError(
            'Image solving requires Google Sign-In. Sign in with Google to upload photos, or type your question in Guest Mode.'
          );
          setAuthModalMode('signin');
          setAuthModalOpen(true);
          return;
        }

        const resolvedFeature =
          explicitFeature ??
          detectStudyIntent({
            text: trimmed,
            hasImage: Boolean(image),
            learningMode,
            hasConversationHistory: messages.length > 0,
            modeOverride,
          });

        const validation = validateClientStudySubmission({
          feature: resolvedFeature,
          rawText: trimmed,
          hasImage: Boolean(image),
          language,
          learningMode,
          modeOverride,
        });

        if (!validation.ok) {
          setComposerError(validation.error);
          return;
        }

        const turnNonce = activeConversationNonceRef.current;

        // Clear composer only after input, language, and mode pass validation
        const usedComposerMode: ComposerMode = explicitFeature ?? modeOverride;
        setInputText('');
        setAttachedImage(undefined);
        setModeOverride('auto');
        setRequestError(null);
        setComposerError(null);

        if (resolvedFeature === 'practice') {
          const cleanTopic =
            validation.topic ||
            toShortStudyTopic(lastTopicContext) ||
            'Quadratic Equations';
          setPracticeTopic(cleanTopic);
          setPracticeTopicDraft(cleanTopic);
          setPracticeTopicError(null);
          return;
        }

        // Ensure we are in conversation view
        setPracticeTopic(null);

        const cleanTopic = validation.topic;
        if (cleanTopic) {
          setLastTopicContext(toShortStudyTopic(cleanTopic));
        }

        const userUiMessage: ChatMessage = {
          id: nextClientMsgId('user'),
          role: 'user',
          text: trimmed,
          imagePreviewUrl: image?.previewUrl,
          imageName: image?.name,
          imageAttachment: image,
          hasImage: Boolean(image),
          composerMode: usedComposerMode,
          featureKind: resolvedFeature,
          timestamp: Date.now(),
        };

        const nextApiHistory: ChatApiMessage[] = [
          ...chatApiHistory,
          {
            role: 'user',
            text: trimmed || '[Image Question]',
            ...(image ? { image: { mimeType: image.mimeType, data: image.data } } : {}),
          },
        ];

        const prevCount = messages.length;
        setMessages((prev) => [...prev, userUiMessage]);
        setChatApiHistory(nextApiHistory);

        let targetChatId = activeChatId;
        const persistedTotalSoFar = targetChatId
          ? (savedChats.find((c) => c.id === targetChatId)?.messageCount ?? prevCount)
          : prevCount;
        let countAfterUser = persistedTotalSoFar + 1;

        if (
          user &&
          isGoogleUser &&
          profileReady &&
          !deletionBlocking &&
          !isAccountWriteBlocked(user.uid)
        ) {
          try {
            if (!targetChatId) {
              const created = await createChatWithMessages({
                uid: user.uid,
                title: deriveChatTitleFromInput(trimmed, image?.name),
                language,
                learningMode,
                messages: [
                  {
                    role: 'user',
                    text: trimmed || '[Image Question]',
                    hasImage: Boolean(image),
                    imageName: image?.name,
                    featureKind: resolvedFeature,
                    composerMode: usedComposerMode,
                  },
                ],
              });
              targetChatId = created.chatId;
              countAfterUser = 1;
              if (activeConversationNonceRef.current === turnNonce) {
                setActiveChatId(targetChatId);
                const savedUserMsgId = created.messageIds[0];
                if (savedUserMsgId) {
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === userUiMessage.id ? { ...m, firestoreId: savedUserMsgId } : m
                    )
                  );
                }
              }
            } else {
              const savedUserMsgId = await appendMessageToChat({
                uid: user.uid,
                chatId: targetChatId,
                language,
                learningMode,
                nextMessageCount: countAfterUser,
                message: {
                  role: 'user',
                  text: trimmed || '[Image Question]',
                  hasImage: Boolean(image),
                  imageName: image?.name,
                  featureKind: resolvedFeature,
                  composerMode: usedComposerMode,
                },
              });
              if (activeConversationNonceRef.current === turnNonce) {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === userUiMessage.id ? { ...m, firestoreId: savedUserMsgId } : m
                  )
                );
              }
            }
          } catch (persistErr) {
            console.error('Failed to persist user message:', getSafeErrorLogInfo(persistErr));
          }
        }

        if (activeConversationNonceRef.current !== turnNonce) {
          return;
        }

        handoffToExecute = true;
        void executeStudyTurn({
          text: trimmed,
          image,
          feature: resolvedFeature,
          apiHistorySnapshot: nextApiHistory,
          persistedChatId: targetChatId,
          savedCountBeforeAssistant: countAfterUser,
        });
      } finally {
        if (!handoffToExecute) {
          submitLockRef.current = false;
        }
      }
    },
    [
      isSending,
      loadingSavedChat,
      learningMode,
      messages.length,
      modeOverride,
      lastTopicContext,
      chatApiHistory,
      activeChatId,
      savedChats,
      authReady,
      user,
      isGuest,
      isGoogleUser,
      profileReady,
      language,
      deletionBlocking,
      ensureGuestSession,
      executeStudyTurn,
      nextClientMsgId,
    ]
  );

  const handleEditMessage = useCallback(
    async (messageId: string, editedRawText: string): Promise<string | null> => {
      if (submitLockRef.current || isSending || loadingSavedChat) {
        return 'Please wait for the current response to finish before editing.';
      }
      if (deletionBlocking || (user && isAccountWriteBlocked(user.uid))) {
        return 'Account deletion is active. Complete or cancel account deletion before editing messages.';
      }
      if (!authReady) {
        return 'Checking your session. Please try again in a moment.';
      }
      submitLockRef.current = true;
      let handoffToExecute = false;

      try {
        if (!user) {
          const guestStarted = await ensureGuestSession();
          if (!guestStarted) {
            setAuthModalMode('signin');
            setAuthModalOpen(true);
            return 'Unable to start your session. Please check your connection or sign in with Google.';
          }
        }

        const prepared = prepareMessageEditTurn({
          messages,
          chatApiHistory,
          messageId,
          editedRawText,
          language,
          learningMode,
        });

        if (!prepared.ok) {
          return prepared.error;
        }

        if (prepared.image && !isGoogleUser) {
          setAuthModalMode('signin');
          setAuthModalOpen(true);
          return 'Image solving requires Google Sign-In. Please sign in with Google to edit image prompts.';
        }

        const turnNonce = activeConversationNonceRef.current;

        setRequestError(null);
        setComposerError(null);

        if (prepared.cleanTopic) {
          setLastTopicContext(toShortStudyTopic(prepared.cleanTopic));
        }

        setMessages(prepared.nextMessages);
        setChatApiHistory(prepared.nextApiHistory);

        let targetChatId = activeChatId;
        const persistedTotalBeforeEdit = targetChatId
          ? (savedChats.find((c) => c.id === targetChatId)?.messageCount ?? prepared.editedIndex)
          : prepared.editedIndex;
        const countAfterEdit = targetChatId
          ? persistedTotalBeforeEdit + 1
          : prepared.editedIndex + 1;

        if (
          user &&
          isGoogleUser &&
          profileReady &&
          !deletionBlocking &&
          !isAccountWriteBlocked(user.uid)
        ) {
          try {
            if (targetChatId) {
              const newFirestoreMsgId = await replaceUserMessageAndTruncateInChat({
                uid: user.uid,
                chatId: targetChatId,
                language,
                learningMode,
                editedIndex: prepared.editedIndex,
                replacedMessageIds: prepared.replacedFirestoreIds,
                editedMessage: {
                  text: prepared.updatedUserMessage.text || '[Image Question]',
                  hasImage: Boolean(prepared.updatedUserMessage.hasImage),
                  imageName: prepared.updatedUserMessage.imageName,
                  featureKind: prepared.updatedUserMessage.featureKind,
                  composerMode: prepared.updatedUserMessage.composerMode,
                },
              });
              if (activeConversationNonceRef.current === turnNonce) {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === prepared.updatedUserMessage.id
                      ? { ...m, firestoreId: newFirestoreMsgId }
                      : m
                  )
                );
              }
            } else {
              const created = await createChatWithMessages({
                uid: user.uid,
                title: deriveChatTitleFromInput(
                  prepared.updatedUserMessage.text,
                  prepared.updatedUserMessage.imageName
                ),
                language,
                learningMode,
                messages: prepared.nextMessages.map((m) => ({
                  role: m.role,
                  text: m.text || (m.hasImage ? '[Image Question]' : 'Message'),
                  hasImage: Boolean(m.hasImage),
                  imageName: m.imageName,
                  featureKind: m.featureKind,
                  composerMode: m.composerMode,
                })),
              });
              targetChatId = created.chatId;
              if (activeConversationNonceRef.current === turnNonce) {
                setActiveChatId(targetChatId);
                setMessages((prev) =>
                  prev.map((m, idx) =>
                    created.messageIds[idx] ? { ...m, firestoreId: created.messageIds[idx] } : m
                  )
                );
              }
            }
          } catch (persistErr) {
            console.error('Failed to persist edited message:', getSafeErrorLogInfo(persistErr));
          }
        }

        if (activeConversationNonceRef.current !== turnNonce) {
          return null;
        }

        if (prepared.resolvedFeature === 'practice') {
          const cleanTopic =
            prepared.cleanTopic ||
            toShortStudyTopic(lastTopicContext) ||
            'Quadratic Equations';
          setPracticeTopic(cleanTopic);
          setPracticeTopicDraft(cleanTopic);
          setPracticeTopicError(null);
          return null;
        }

        handoffToExecute = true;
        void executeStudyTurn({
          text: prepared.updatedUserMessage.text,
          image: prepared.image,
          feature: prepared.resolvedFeature,
          apiHistorySnapshot: prepared.nextApiHistory,
          persistedChatId: targetChatId,
          savedCountBeforeAssistant: countAfterEdit,
        });

        return null;
      } finally {
        if (!handoffToExecute) {
          submitLockRef.current = false;
        }
      }
    },
    [
      isSending,
      loadingSavedChat,
      messages,
      chatApiHistory,
      language,
      learningMode,
      lastTopicContext,
      activeChatId,
      savedChats,
      authReady,
      user,
      isGoogleUser,
      profileReady,
      deletionBlocking,
      ensureGuestSession,
      executeStudyTurn,
    ]
  );

  const handleNewChat = useCallback(() => {
    activeConversationNonceRef.current += 1;
    userCancelledTurnRef.current = false;
    activeTurnAbortControllerRef.current?.abort();
    activeTurnAbortControllerRef.current = null;
    submitLockRef.current = false;
    setActiveChatId(null);
    setMessages([]);
    setChatApiHistory([]);
    setIsSending(false);
    setRequestError(null);
    setComposerError(null);
    setPracticeTopic(null);
    setPracticeTopicError(null);
    setAttachedImage(undefined);
    setInputText('');
    setModeOverride('auto');
    lastRetryRef.current = null;
    setMobileSidebarOpen(false);
    setTimeout(() => composerInputRef.current?.focus(), 60);
  }, []);

  const handleSelectSavedChat = useCallback(
    async (chatId: string) => {
      if (!user || !isGoogleUser || deletionBlocking || isAccountWriteBlocked(user.uid)) return;
      const selectionNonce = activeConversationNonceRef.current + 1;
      activeConversationNonceRef.current = selectionNonce;
      userCancelledTurnRef.current = false;
      activeTurnAbortControllerRef.current?.abort();
      activeTurnAbortControllerRef.current = null;
      submitLockRef.current = false;
      setLoadingSavedChat(true);
      setIsSending(false);
      setRequestError(null);
      setComposerError(null);
      setPracticeTopic(null);
      setPracticeTopicError(null);
      setMobileSidebarOpen(false);
      lastRetryRef.current = null;

      try {
        const loadedMessages = await loadSavedChatWithGuard(user.uid, chatId);
        if (
          activeConversationNonceRef.current !== selectionNonce ||
          deletionBlocking ||
          isAccountWriteBlocked(user.uid)
        ) {
          return;
        }
        setActiveChatId(chatId);
        setMessages(loadedMessages);
        setChatApiHistory(
          loadedMessages.map((msg) => ({
            role: msg.role === 'assistant' ? 'model' : 'user',
            text: msg.text,
          }))
        );
      } catch (err: unknown) {
        if (
          err instanceof AccountDeletionBlockedError ||
          activeConversationNonceRef.current !== selectionNonce ||
          deletionBlocking ||
          isAccountWriteBlocked(user.uid)
        ) {
          return;
        }
        console.error('Failed to load saved chat:', getSafeErrorLogInfo(err));
        setRequestError(
          formatUserFacingError(
            err,
            'Unable to load that saved conversation. Please try again.'
          )
        );
      } finally {
        if (
          activeConversationNonceRef.current === selectionNonce ||
          deletionBlocking ||
          isAccountWriteBlocked(user.uid)
        ) {
          setLoadingSavedChat(false);
        }
      }
    },
    [user, isGoogleUser, deletionBlocking]
  );

  const handleRenameSavedChat = useCallback(
    async (chatId: string, newTitle: string) => {
      if (!user || !isGoogleUser || deletionBlocking || isAccountWriteBlocked(user.uid)) return;
      await renameUserChat(user.uid, chatId, newTitle);
    },
    [user, isGoogleUser, deletionBlocking]
  );

  const handleDeleteSavedChat = useCallback(
    async (chatId: string) => {
      if (!user || !isGoogleUser || deletionBlocking || isAccountWriteBlocked(user.uid)) return;
      await deleteUserChat(user.uid, chatId);
      if (activeChatId === chatId) {
        handleNewChat();
      }
    },
    [user, isGoogleUser, activeChatId, handleNewChat, deletionBlocking]
  );

  const handleOpenPracticeFromNav = useCallback(() => {
    setMobileSidebarOpen(false);
    const defaultTopic =
      toShortStudyTopic(lastTopicContext) ||
      toShortStudyTopic(activeChatTitle || '') ||
      toShortStudyTopic(masteryRecords[0]?.subjectTopic || '') ||
      'Quadratic Equations';
    setPracticeTopic(defaultTopic);
    setPracticeTopicDraft(defaultTopic);
    setPracticeTopicError(null);
    if (authReady && !deletionBlocking && (!user || (!isGuest && !isGoogleUser))) {
      void ensureGuestSession();
    }
  }, [
    lastTopicContext,
    activeChatTitle,
    masteryRecords,
    authReady,
    deletionBlocking,
    user,
    isGuest,
    isGoogleUser,
    ensureGuestSession,
  ]);

  const handleOpenAuth = useCallback(
    (mode: AuthModalMode) => {
      clearAuthError();
      setAuthModalMode(mode);
      setAuthModalOpen(true);
    },
    [clearAuthError]
  );

  const handleContinueWithGoogle = useCallback(async () => {
    if (deletionBlocking || authBusy) return;
    const hasGuestActivity =
      isGuest || messages.length > 0 || masteryRecords.some((r) => r.attempts > 0);
    if (!isGoogleUser && hasGuestActivity) {
      pendingGuestMigrationRef.current = {
        messages: messages.slice(),
        masteryRecords: masteryRecords.slice(),
        language,
        learningMode,
      };
    } else {
      pendingGuestMigrationRef.current = null;
    }

    const ok = await signInWithGoogle(language, learningMode);
    if (ok) {
      setAccountDeletedNotice(false);
      setComposerError(null);
      setAuthModalOpen(false);
    } else {
      pendingGuestMigrationRef.current = null;
      clearPendingGoogleRedirectSnapshot();
      setAuthModalOpen(true);
    }
  }, [
    deletionBlocking,
    authBusy,
    isGuest,
    isGoogleUser,
    messages,
    masteryRecords,
    language,
    learningMode,
    signInWithGoogle,
  ]);

  const handleSignOut = useCallback(async () => {
    setMobileSidebarOpen(false);
    const ok = await signOutUser();
    if (!ok) {
      if (messages.length > 0) {
        setRequestError('Unable to sign out right now. Please try again.');
      } else {
        setComposerError('Unable to sign out right now. Please try again.');
      }
    }
  }, [signOutUser, messages.length]);

  const handleDeleteAccount = useCallback(async () => {
    activeConversationNonceRef.current += 1;
    userCancelledTurnRef.current = false;
    activeTurnAbortControllerRef.current?.abort();
    activeTurnAbortControllerRef.current = null;
    submitLockRef.current = false;
    pendingGuestMigrationRef.current = null;
    lastRetryRef.current = null;
    setIsSending(false);

    const outcome = await deleteGoogleAccount();
    if (outcome.status === 'deleted') {
      clearTransientUserState({
        setActiveChatId,
        setSavedChats,
        setChatsLoading,
        setLoadingSavedChat,
        setMessages,
        setChatApiHistory,
        setInputText,
        setAttachedImage,
        setModeOverride,
        setLastTopicContext,
        setIsSending,
        setSendingFeature,
        setRequestError,
        setComposerError,
        setPracticeTopic,
        setPracticeTopicDraft,
        setPracticeTopicError,
        setQuotaSummary,
        setMasteryRecords,
      });
      setSettingsModalOpen(false);
      setAccountDeletedNotice(true);
    }
  }, [deleteGoogleAccount]);

  const handleToggleSidebar = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setDesktopSidebarOpen((prev) => !prev);
    } else {
      setMobileSidebarOpen((prev) => !prev);
    }
  }, []);

  const inPracticeView = practiceTopic !== null;

  const sidebarProps = {
    isSignedIn: isGoogleUser,
    user,
    chats: savedChats,
    activeChatId,
    chatsLoading,
    inPracticeView,
    quotaSummary,
    onNewChat: handleNewChat,
    onSelectChat: (chatId: string) => void handleSelectSavedChat(chatId),
    onRenameChat: handleRenameSavedChat,
    onDeleteChat: handleDeleteSavedChat,
    onOpenAuth: (mode: AuthModalMode) => {
      setMobileSidebarOpen(false);
      handleOpenAuth(mode);
    },
    onOpenPractice: handleOpenPracticeFromNav,
    onOpenSettings: () => {
      setMobileSidebarOpen(false);
      setSettingsModalOpen(true);
    },
    onSignOut: () => {
      void handleSignOut();
    },
  };

  return (
    <div className="print-layout-root flex h-[100dvh] w-full overflow-hidden bg-slate-50 text-slate-900">
      {/* Desktop Collapsible Sidebar */}
      {desktopSidebarOpen && (
        <div className="no-print hidden w-[272px] shrink-0 border-r border-slate-200/80 lg:block">
          <ChatSidebar
            {...sidebarProps}
            onCloseSidebar={() => setDesktopSidebarOpen(false)}
          />
        </div>
      )}

      {/* Mobile Slide-Over Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation and chat history"
          className="no-print fixed inset-0 z-50 flex lg:hidden"
        >
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <div className="relative z-10 h-full w-[84vw] max-w-[300px] bg-slate-50 shadow-2xl">
            <ChatSidebar
              {...sidebarProps}
              onCloseSidebar={() => setMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main Conversational Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <Header
          title={activeChatTitle}
          sidebarOpen={desktopSidebarOpen}
          inPracticeView={inPracticeView}
          user={user}
          isGoogleUser={isGoogleUser}
          authReady={authReady}
          onToggleSidebar={handleToggleSidebar}
          onNewChat={handleNewChat}
          onBackToChat={() => setPracticeTopic(null)}
          onOpenAuth={handleOpenAuth}
          onOpenSettings={() => setSettingsModalOpen(true)}
        />

        {/* Scrollable Content Viewport */}
        <main className="print-layout-body min-h-0 flex-1 overflow-y-auto">
          {accountDeletedNotice && (
            <div className="mx-auto mt-3 w-full max-w-3xl px-3 sm:px-6">
              <div
                role="status"
                className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900"
              >
                <span>
                  Your Google account and saved study data (profile, saved chats, and concept mastery) have been permanently deleted.
                </span>
                <button
                  type="button"
                  onClick={() => setAccountDeletedNotice(false)}
                  className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
          {inPracticeView ? (
            <div className="mx-auto w-full max-w-5xl space-y-5 px-3 py-5 sm:px-6 sm:py-7">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = normalizeTopicInput(practiceTopicDraft);
                  if (!next || next.length > STUDY_LIMITS.maxPracticeTopicLength) {
                    setPracticeTopicError(PRACTICE_VALIDATION_ERROR);
                    return;
                  }
                  setPracticeTopicError(null);
                  setPracticeTopic(next);
                }}
                className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-3"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <label htmlFor="practice-topic-switcher" className="sr-only">
                    Adaptive Practice subject
                  </label>
                  <input
                    id="practice-topic-switcher"
                    type="text"
                    value={practiceTopicDraft}
                    onChange={(e) => {
                      setPracticeTopicError(null);
                      setPracticeTopicDraft(e.target.value);
                    }}
                    placeholder="Switch Adaptive Practice subject (e.g. Quadratic Equations, Python)..."
                    className="min-h-[42px] flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!practiceTopicDraft.trim()}
                    className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                  >
                    <span>Practice Topic</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                {practiceTopicError && (
                  <p role="alert" className="px-1 text-xs font-medium text-rose-700">
                    {practiceTopicError}
                  </p>
                )}
              </form>

              <AdaptivePracticeView
                topic={practiceTopic}
                language={language}
                masteryRecords={masteryRecords}
                isSignedIn={isGoogleUser}
                authReady={authReady}
                isDeletionBlocked={deletionBlocking}
                canCallApi={Boolean(authReady && user && (isGuest || isGoogleUser) && !deletionBlocking)}
                onEnsureGuestSession={async (opts) =>
                  opts?.recoverIfNeeded
                    ? recoverGuestSessionForRetry()
                    : ensureGuestSession()
                }
                onQuotaUpdated={setQuotaSummary}
                onSaveConceptRecord={handleSaveConceptRecord}
                onClearTopicMastery={handleClearTopicMastery}
                onExplainConcept={(conceptTopic) => {
                  setPracticeTopic(null);
                  void submitPrompt(conceptTopic, undefined, 'explain');
                }}
                onSwitchTopic={(nextTopic) => {
                  setPracticeTopicError(null);
                  setPracticeTopic(nextTopic);
                  setPracticeTopicDraft(nextTopic);
                }}
                onOpenAuth={handleOpenAuth}
              />
            </div>
          ) : messages.length === 0 && !loadingSavedChat ? (
            <WelcomeView
              onSelectPrompt={(prompt) => void submitPrompt(prompt)}
              onOpenPrivacy={() => setPrivacyModalOpen(true)}
            />
          ) : (
            <ConversationStream
              messages={messages}
              languageInfo={activeLanguageInfo}
              learningModeInfo={activeLearningModeInfo}
              isSending={isSending}
              sendingFeature={sendingFeature}
              isLoadingChat={loadingSavedChat}
              error={requestError}
              onCancelTurn={handleCancelTurn}
              onRetryLast={() => {
                if (submitLockRef.current || isSending || deletionBlocking) return;
                if (lastRetryRef.current) {
                  const pendingRetry = lastRetryRef.current;
                  if (pendingRetry.image && !isGoogleUser) {
                    setRequestError(
                      'Image solving requires Google Sign-In. Sign in with Google to upload photos, or type your question in Guest Mode.'
                    );
                    setAuthModalMode('signin');
                    setAuthModalOpen(true);
                    return;
                  }
                  submitLockRef.current = true;
                  if (
                    !pendingRetry.image &&
                    !isGoogleUser &&
                    (!user || !isGuest || !auth.currentUser)
                  ) {
                    void (async () => {
                      const recovered = await recoverGuestSessionForRetry();
                      if (!recovered) {
                        submitLockRef.current = false;
                        setRequestError(
                          'Unable to restore your Guest Mode session. Please check your connection or sign in with Google.'
                        );
                        setAuthModalMode('signin');
                        setAuthModalOpen(true);
                        return;
                      }
                      await executeStudyTurn(pendingRetry, { guestRecoveryAttempted: true });
                    })();
                    return;
                  }
                  void executeStudyTurn(pendingRetry);
                } else if (activeChatId) {
                  void handleSelectSavedChat(activeChatId);
                } else {
                  setRequestError(null);
                }
              }}
              onEditMessage={handleEditMessage}
              onTriggerNotes={(topic) =>
                void submitPrompt(`Create Smart Notes on ${topic}`, undefined, 'notes')
              }
              onTriggerQuiz={(topic) =>
                void submitPrompt(
                  `Quiz me on ${toShortStudyTopic(topic, 900) || 'this topic'}`,
                  undefined,
                  'quiz'
                )
              }
              onFocusComposer={() => composerInputRef.current?.focus()}
            />
          )}
        </main>

        {/* Bottom-Docked Rounded Message Input */}
        {!inPracticeView && (
          <BottomComposer
            inputText={inputText}
            onInputTextChange={(val) => {
              setComposerError(null);
              setInputText(val);
            }}
            attachedImage={attachedImage}
            onAttachedImageChange={(img) => {
              setComposerError(null);
              setAttachedImage(img);
            }}
            modeOverride={modeOverride}
            onModeOverrideChange={(nextMode) => {
              setComposerError(null);
              setModeOverride(nextMode);
              if (nextMode === 'practice' && lastTopicContext) {
                // Keep composer focused so user can type or submit right away
                composerInputRef.current?.focus();
              }
            }}
            learningMode={learningMode}
            isBusy={isSending || loadingSavedChat || deletionBlocking}
            canUploadImage={isGoogleUser}
            quotaSummary={quotaSummary}
            hasConversationHistory={messages.length > 0}
            languageInfo={activeLanguageInfo}
            validationError={composerError}
            inputRef={composerInputRef}
            onRequireSignInForImage={() => handleOpenAuth('signin')}
            onSend={(text, image) => void submitPrompt(text, image)}
          />
        )}
      </div>

      {/* Settings Modal */}
      <SettingsModal
        isOpen={settingsModalOpen}
        language={language}
        learningMode={learningMode}
        user={user}
        isGoogleUser={isGoogleUser}
        quotaSummary={quotaSummary}
        accountDeletionStatus={accountDeletionStatus}
        accountDeletionError={accountDeletionError}
        onLanguageChange={(nextLang) => {
          if (deletionBlocking) return;
          setComposerError(null);
          onLanguageChange(nextLang);
        }}
        onLearningModeChange={(mode) => {
          if (deletionBlocking) return;
          setComposerError(null);
          onLearningModeStateChange(mode);
          if (mode === 'adaptive') {
            setSettingsModalOpen(false);
            handleOpenPracticeFromNav();
          }
        }}
        onOpenAuth={handleOpenAuth}
        onSignOut={() => void handleSignOut()}
        onDeleteAccount={handleDeleteAccount}
        onClearAccountDeletionError={clearAccountDeletionError}
        onOpenPrivacy={() => setPrivacyModalOpen(true)}
        onClose={() => setSettingsModalOpen(false)}
      />

      {/* Optional Account Modal */}
      <AuthModal
        isOpen={authModalOpen}
        initialMode={authModalMode}
        authBusy={authBusy}
        authError={authError}
        hasGuestChatMessages={
          !isGoogleUser &&
          (messages.length > 0 || masteryRecords.some((r) => r.attempts > 0))
        }
        onClose={() => {
          clearAuthError();
          setAuthModalOpen(false);
        }}
        onContinueWithGoogle={handleContinueWithGoogle}
        onClearError={clearAuthError}
        onOpenPrivacy={() => setPrivacyModalOpen(true)}
      />

      {/* Privacy & Data Handling Notice Modal */}
      <PrivacyNoticeModal
        isOpen={privacyModalOpen}
        onClose={() => setPrivacyModalOpen(false)}
      />
    </div>
  );
}

export default function App() {
  const [initialRedirectSnapshot] = useState<PendingGoogleRedirectSnapshot | null>(() =>
    loadPendingGoogleRedirectSnapshot()
  );
  const [language, setLanguage] = useState<LanguageCode>(
    () => initialRedirectSnapshot?.language ?? 'auto'
  );
  const [learningMode, setLearningMode] = useState<LearningModeId>(
    () => initialRedirectSnapshot?.learningMode ?? 'new'
  );

  return (
    <AuthProvider language={language} learningMode={learningMode}>
      <StudyWorkspace
        language={language}
        learningMode={learningMode}
        initialRedirectSnapshot={initialRedirectSnapshot}
        onLanguageChange={setLanguage}
        onLearningModeStateChange={setLearningMode}
      />
    </AuthProvider>
  );
}
