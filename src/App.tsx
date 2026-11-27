import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { AdaptivePracticeView } from './components/AdaptivePracticeView';
import { AuthModal, type AuthModalMode } from './components/AuthModal';
import { BottomComposer } from './components/BottomComposer';
import { ChatSidebar } from './components/ChatSidebar';
import { ConversationStream } from './components/ConversationStream';
import { Header } from './components/Header';
import { SettingsModal } from './components/SettingsModal';
import { WelcomeView } from './components/WelcomeView';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { loadGuestConceptMastery, saveGuestConceptMastery } from './lib/adaptiveEngine';
import {
  appendMessageToChat,
  createChatWithMessages,
  deleteUserChat,
  deriveChatTitleFromInput,
  loadChatMessages,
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
import { formatUserFacingError, postApiJson } from './utils/networkError';
import {
  normalizeTopicInput,
  PRACTICE_VALIDATION_ERROR,
  STUDY_LIMITS,
  toShortStudyTopic,
  validateClientStudySubmission,
} from './utils/studyValidation';

function toFirestoreSafeMode(mode: LearningModeId): 'new' | 'revision' | 'step-by-step' {
  return mode === 'adaptive' ? 'new' : mode;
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
  const stepsSummary = (solved.steps || [])
    .map(
      (s) =>
        `${s.stage ? `[${s.stage}] ` : ''}${s.stepNumber}. ${s.title}\n${s.work ? `${s.work}\n` : ''}${s.explanation}`
    )
    .join('\n\n');

  return [
    `**Question:** ${solved.detectedQuestion}`,
    `**Final Answer:** ${solved.finalAnswer}`,
    solved.methodSummary ? `**Method:** ${solved.methodSummary}` : '',
    stepsSummary ? `**Steps:**\n${stepsSummary}` : '',
    solved.verificationDetails ? `**Verification:** ${solved.verificationDetails}` : '',
    solved.verificationTip ? `**How to Check:** ${solved.verificationTip}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function serializeExplainForHistory(explained: ExplainResponse): string {
  const stepsSummary = (explained.steps || [])
    .map((s) => `${s.stepNumber}. **${s.heading}:** ${s.detail}`)
    .join('\n');
  const takeaways = (explained.keyTakeaways || []).map((t) => `- ${t}`).join('\n');

  return [
    `### ${explained.title}`,
    explained.summary,
    explained.coreExplanation,
    explained.realWorldExample
      ? `**Example (${explained.realWorldExample.title}):** ${explained.realWorldExample.scenario}`
      : '',
    stepsSummary ? `**Step-by-Step:**\n${stepsSummary}` : '',
    takeaways ? `**Key Takeaways:**\n${takeaways}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function serializeNotesForHistory(notes: SmartNotesResponse): string {
  const sectionsSummary = (notes.sections || [])
    .map(
      (sec, idx) =>
        `${idx + 1}. **${sec.heading}**\n${sec.summary}\n${(sec.bullets || [])
          .map((b) => `- ${b}`)
          .join('\n')}`
    )
    .join('\n\n');
  const defs = (notes.keyDefinitions || [])
    .map((d) => `- **${d.term}:** ${d.definition}`)
    .join('\n');

  return [
    `### Smart Notes: ${notes.topicTitle}`,
    notes.overview,
    sectionsSummary,
    defs ? `**Key Definitions:**\n${defs}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function serializeQuizForHistory(quiz: QuizResponse): string {
  const qLines = (quiz.questions || [])
    .map((q, idx) => `${idx + 1}. ${q.question}`)
    .join('\n');
  return [`### Practice Quiz: ${quiz.topicTitle}`, qLines].filter(Boolean).join('\n\n');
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
  onLanguageChange: (language: LanguageCode) => void;
  onLearningModeStateChange: (mode: LearningModeId) => void;
}

function StudyWorkspace({
  language,
  learningMode,
  onLanguageChange,
  onLearningModeStateChange,
}: WorkspaceProps) {
  const {
    user,
    authReady,
    authBusy,
    authError,
    profileReady,
    signInWithGoogle,
    signOutUser,
    clearAuthError,
  } = useAuth();

  // Sidebar & modal UI state
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('signin');

  // Composer state
  const [inputText, setInputText] = useState('');
  const [attachedImage, setAttachedImage] = useState<ImageAttachment | undefined>(undefined);
  const [modeOverride, setModeOverride] = useState<ComposerMode>('auto');

  // Conversation & Adaptive Practice state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatApiHistory, setChatApiHistory] = useState<ChatApiMessage[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [sendingFeature, setSendingFeature] = useState<StudyFeature>('chat');
  const [requestError, setRequestError] = useState<string | null>(null);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [practiceTopic, setPracticeTopic] = useState<string | null>(null);
  const [practiceTopicDraft, setPracticeTopicDraft] = useState('');
  const [practiceTopicError, setPracticeTopicError] = useState<string | null>(null);
  const [lastTopicContext, setLastTopicContext] = useState<string>('');

  // Saved chats state (Firestore when signed in)
  const [savedChats, setSavedChats] = useState<SavedChatSession[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [loadingSavedChat, setLoadingSavedChat] = useState(false);

  // Adaptive Practice concept mastery records
  const [masteryRecords, setMasteryRecords] = useState<ConceptPerformance[]>(() =>
    loadGuestConceptMastery()
  );

  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const prevUserIdRef = useRef<string | null>(null);
  const lastRetryRef = useRef<PendingRetryAction | null>(null);
  const activeConversationNonceRef = useRef<number>(0);
  const submitLockRef = useRef<boolean>(false);
  const clientMsgCounterRef = useRef<number>(0);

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

  // Subscribe to Firestore saved chats when authenticated & profile ready
  useEffect(() => {
    const currentUid = user?.uid ?? null;
    const prevUid = prevUserIdRef.current;

    if (prevUid !== currentUid) {
      activeConversationNonceRef.current += 1;
      submitLockRef.current = false;
      setActiveChatId(null);
      setMessages([]);
      setChatApiHistory([]);
      setIsSending(false);
      setRequestError(null);
      setPracticeTopic(null);
      lastRetryRef.current = null;
      prevUserIdRef.current = currentUid;
    }

    if (!authReady || !user || !profileReady) {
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
        console.error('Saved chats subscription error:', err);
        setChatsLoading(false);
      }
    );

    return unsubscribe;
  }, [authReady, user, profileReady]);

  // Subscribe to concept mastery
  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setMasteryRecords(loadGuestConceptMastery());
      return;
    }
    if (!profileReady) return;

    const unsubscribe = subscribeConceptMastery(
      user.uid,
      (records) => {
        setMasteryRecords(records);
      },
      (err) => {
        console.error('Concept mastery subscription error:', err);
      }
    );

    return unsubscribe;
  }, [authReady, user, profileReady]);

  const handleSaveConceptRecord = useCallback(
    async (record: ConceptPerformance) => {
      setMasteryRecords((prev) => {
        const filtered = prev.filter((r) => r.conceptKey !== record.conceptKey);
        const next = [record, ...filtered].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        if (!user) {
          saveGuestConceptMastery(next);
        }
        return next;
      });

      if (user && profileReady) {
        try {
          await saveConceptPerformance(user.uid, record);
        } catch (err) {
          console.error('Failed to persist concept mastery:', err);
        }
      }
    },
    [user, profileReady]
  );

  const handleClearTopicMastery = useCallback(
    async (subjectTopic: string) => {
      const norm = subjectTopic.trim().toLowerCase();
      const snapshot = masteryRecords;
      setMasteryRecords((prev) => {
        const next = prev.filter((r) => r.subjectTopic.trim().toLowerCase() !== norm);
        if (!user) {
          saveGuestConceptMastery(next);
        }
        return next;
      });

      if (user && profileReady) {
        try {
          await clearTopicConceptMastery(user.uid, snapshot, subjectTopic);
        } catch (err) {
          console.error('Failed to clear topic mastery:', err);
        }
      }
    },
    [masteryRecords, user, profileReady]
  );

  const executeStudyTurn = useCallback(
    async (params: PendingRetryAction) => {
      const {
        text,
        image,
        feature,
        apiHistorySnapshot,
        persistedChatId,
        savedCountBeforeAssistant,
      } = params;

      const turnNonce = activeConversationNonceRef.current;
      lastRetryRef.current = params;
      setIsSending(true);
      setSendingFeature(feature);
      setRequestError(null);

      try {
        let assistantMessage: ChatMessage;
        let assistantTextForHistory = '';

        if (feature === 'chat') {
          const payload = await postApiJson<{ reply?: string }>(
            '/api/study/chat',
            {
              messages: apiHistorySnapshot,
              language,
              learningMode,
            },
            'Unable to send message right now'
          );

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
          const safeMode = toFirestoreSafeMode(learningMode);
          const priorTurnHistory = apiHistorySnapshot
            .slice(0, -1)
            .slice(-8)
            .filter((m) => typeof m.text === 'string' && m.text.trim().length > 0)
            .map((m) => ({
              role: m.role,
              text: m.text.trim().slice(0, 2000),
            }));

          if (feature === 'solve') {
            const solved = await postApiJson<SolveResponse>(
              '/api/study/solve',
              {
                topic: cleanTopic,
                language,
                learningMode: safeMode,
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
              'Unable to solve this question'
            );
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
                learningMode: safeMode,
                ...(priorTurnHistory.length > 0
                  ? { conversationHistory: priorTurnHistory }
                  : {}),
              },
              'Unable to load explanation'
            );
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
                learningMode: safeMode,
                ...(priorTurnHistory.length > 0
                  ? { conversationHistory: priorTurnHistory }
                  : {}),
              },
              'Unable to generate smart notes'
            );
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
                learningMode: safeMode,
                ...(priorTurnHistory.length > 0
                  ? { conversationHistory: priorTurnHistory }
                  : {}),
              },
              'Unable to generate practice quiz'
            );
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

        if (activeConversationNonceRef.current !== turnNonce) {
          return;
        }

        lastRetryRef.current = null;
        setMessages((prev) => [...prev, assistantMessage]);
        setChatApiHistory([
          ...apiHistorySnapshot,
          { role: 'model', text: assistantTextForHistory },
        ]);

        if (user && profileReady && persistedChatId) {
          try {
            const savedAssistantMsgId = await appendMessageToChat({
              uid: user.uid,
              chatId: persistedChatId,
              language,
              learningMode: toFirestoreSafeMode(learningMode),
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
            console.error('Failed to persist assistant message:', persistErr);
          }
        }
      } catch (err: unknown) {
        if (activeConversationNonceRef.current !== turnNonce) {
          return;
        }
        setRequestError(
          formatUserFacingError(
            err,
            'Unable to reach StudyMate AI server. Please try again.'
          )
        );
      } finally {
        if (activeConversationNonceRef.current === turnNonce) {
          setIsSending(false);
          submitLockRef.current = false;
        }
      }
    },
    [language, learningMode, user, profileReady, nextClientMsgId]
  );

  const submitPrompt = useCallback(
    async (
      rawText: string,
      image?: ImageAttachment,
      explicitFeature?: StudyFeature
    ) => {
      if (submitLockRef.current || isSending || loadingSavedChat) return;
      const trimmed = normalizeTopicInput(rawText);
      if (!trimmed && !image) return;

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

      submitLockRef.current = true;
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
        submitLockRef.current = false;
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
      let countAfterUser = prevCount + 1;

      if (user && profileReady) {
        try {
          if (!targetChatId) {
            const created = await createChatWithMessages({
              uid: user.uid,
              title: deriveChatTitleFromInput(trimmed, image?.name),
              language,
              learningMode: toFirestoreSafeMode(learningMode),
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
              learningMode: toFirestoreSafeMode(learningMode),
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
          console.error('Failed to persist user message:', persistErr);
        }
      }

      if (activeConversationNonceRef.current !== turnNonce) {
        return;
      }

      void executeStudyTurn({
        text: trimmed,
        image,
        feature: resolvedFeature,
        apiHistorySnapshot: nextApiHistory,
        persistedChatId: targetChatId,
        savedCountBeforeAssistant: countAfterUser,
      });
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
      user,
      profileReady,
      language,
      executeStudyTurn,
      nextClientMsgId,
    ]
  );

  const handleEditMessage = useCallback(
    async (messageId: string, editedRawText: string): Promise<string | null> => {
      if (submitLockRef.current || isSending || loadingSavedChat) {
        return 'Please wait for the current response to finish before editing.';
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

      submitLockRef.current = true;
      const turnNonce = activeConversationNonceRef.current;

      setRequestError(null);
      setComposerError(null);

      if (prepared.cleanTopic) {
        setLastTopicContext(toShortStudyTopic(prepared.cleanTopic));
      }

      setMessages(prepared.nextMessages);
      setChatApiHistory(prepared.nextApiHistory);

      let targetChatId = activeChatId;
      const countAfterEdit = prepared.editedIndex + 1;

      if (user && profileReady) {
        try {
          if (targetChatId) {
            const newFirestoreMsgId = await replaceUserMessageAndTruncateInChat({
              uid: user.uid,
              chatId: targetChatId,
              language,
              learningMode: toFirestoreSafeMode(learningMode),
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
              learningMode: toFirestoreSafeMode(learningMode),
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
          console.error('Failed to persist edited message:', persistErr);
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
        submitLockRef.current = false;
        return null;
      }

      void executeStudyTurn({
        text: prepared.updatedUserMessage.text,
        image: prepared.image,
        feature: prepared.resolvedFeature,
        apiHistorySnapshot: prepared.nextApiHistory,
        persistedChatId: targetChatId,
        savedCountBeforeAssistant: countAfterEdit,
      });

      return null;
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
      user,
      profileReady,
      executeStudyTurn,
    ]
  );

  const handleNewChat = useCallback(() => {
    activeConversationNonceRef.current += 1;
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
      if (!user) return;
      activeConversationNonceRef.current += 1;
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
        const loadedMessages = await loadChatMessages(user.uid, chatId);
        setActiveChatId(chatId);
        setMessages(loadedMessages);
        setChatApiHistory(
          loadedMessages.map((msg) => ({
            role: msg.role === 'assistant' ? 'model' : 'user',
            text: msg.text,
          }))
        );
      } catch (err: unknown) {
        console.error('Failed to load saved chat:', err);
        setRequestError(
          formatUserFacingError(
            err,
            'Unable to load that saved conversation. Please try again.'
          )
        );
      } finally {
        setLoadingSavedChat(false);
      }
    },
    [user]
  );

  const handleRenameSavedChat = useCallback(
    async (chatId: string, newTitle: string) => {
      if (!user) return;
      await renameUserChat(user.uid, chatId, newTitle);
    },
    [user]
  );

  const handleDeleteSavedChat = useCallback(
    async (chatId: string) => {
      if (!user) return;
      await deleteUserChat(user.uid, chatId);
      if (activeChatId === chatId) {
        handleNewChat();
      }
    },
    [user, activeChatId, handleNewChat]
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
  }, [lastTopicContext, activeChatTitle, masteryRecords]);

  const handleOpenAuth = useCallback((mode: AuthModalMode) => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const handleContinueWithGoogle = useCallback(async () => {
    const ok = await signInWithGoogle(language, toFirestoreSafeMode(learningMode));
    if (ok) {
      setAuthModalOpen(false);
    }
  }, [signInWithGoogle, language, learningMode]);

  const handleToggleSidebar = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setDesktopSidebarOpen((prev) => !prev);
    } else {
      setMobileSidebarOpen((prev) => !prev);
    }
  }, []);

  const inPracticeView = practiceTopic !== null;

  const sidebarProps = {
    isSignedIn: Boolean(user),
    user,
    chats: savedChats,
    activeChatId,
    chatsLoading,
    inPracticeView,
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
      setMobileSidebarOpen(false);
      void signOutUser();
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
          authReady={authReady}
          onToggleSidebar={handleToggleSidebar}
          onNewChat={handleNewChat}
          onBackToChat={() => setPracticeTopic(null)}
          onOpenAuth={handleOpenAuth}
          onOpenSettings={() => setSettingsModalOpen(true)}
        />

        {/* Scrollable Content Viewport */}
        <main className="print-layout-body min-h-0 flex-1 overflow-y-auto">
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
                isSignedIn={Boolean(user)}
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
            <WelcomeView onSelectPrompt={(prompt) => void submitPrompt(prompt)} />
          ) : (
            <ConversationStream
              messages={messages}
              languageInfo={activeLanguageInfo}
              learningModeInfo={activeLearningModeInfo}
              isSending={isSending}
              sendingFeature={sendingFeature}
              isLoadingChat={loadingSavedChat}
              error={requestError}
              onRetryLast={() => {
                if (submitLockRef.current || isSending) return;
                if (lastRetryRef.current) {
                  submitLockRef.current = true;
                  void executeStudyTurn(lastRetryRef.current);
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
            isBusy={isSending || loadingSavedChat}
            hasConversationHistory={messages.length > 0}
            languageInfo={activeLanguageInfo}
            validationError={composerError}
            inputRef={composerInputRef}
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
        onLanguageChange={(nextLang) => {
          setComposerError(null);
          onLanguageChange(nextLang);
        }}
        onLearningModeChange={(mode) => {
          setComposerError(null);
          onLearningModeStateChange(mode);
          if (mode === 'adaptive') {
            setSettingsModalOpen(false);
            handleOpenPracticeFromNav();
          }
        }}
        onOpenAuth={handleOpenAuth}
        onSignOut={() => void signOutUser()}
        onClose={() => setSettingsModalOpen(false)}
      />

      {/* Optional Account Modal */}
      <AuthModal
        isOpen={authModalOpen}
        initialMode={authModalMode}
        authBusy={authBusy}
        authError={authError}
        hasGuestChatMessages={!user && messages.length > 0}
        onClose={() => setAuthModalOpen(false)}
        onContinueWithGoogle={handleContinueWithGoogle}
        onClearError={clearAuthError}
      />
    </div>
  );
}

export default function App() {
  const [language, setLanguage] = useState<LanguageCode>('auto');
  const [learningMode, setLearningMode] = useState<LearningModeId>('new');

  return (
    <AuthProvider language={language} learningMode={toFirestoreSafeMode(learningMode)}>
      <StudyWorkspace
        language={language}
        learningMode={learningMode}
        onLanguageChange={setLanguage}
        onLearningModeStateChange={setLearningMode}
      />
    </AuthProvider>
  );
}
