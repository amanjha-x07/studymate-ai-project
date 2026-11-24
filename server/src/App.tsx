import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { AdaptivePracticeView } from './components/AdaptivePracticeView';
import { AuthModal, type AuthModalMode } from './components/AuthModal';
import { ChatView } from './components/ChatView';
import { ExplainView } from './components/ExplainView';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { QuizView } from './components/QuizView';
import { SmartNotesView } from './components/SmartNotesView';
import { SolveView } from './components/SolveView';
import { WelcomeView } from './components/WelcomeView';
import { WorkspaceToolbar } from './components/WorkspaceToolbar';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { loadGuestConceptMastery, saveGuestConceptMastery } from './lib/adaptiveEngine';
import {
  appendMessageToChat,
  createChatWithMessages,
  deleteUserChat,
  deriveChatTitleFromInput,
  loadChatMessages,
  renameUserChat,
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

type StudyResultData = ExplainResponse | SolveResponse | SmartNotesResponse | QuizResponse;

interface CachedEntry {
  data: StudyResultData;
  imagePreviewUrl?: string;
}

function makeCacheKey(
  topic: string,
  feature: StudyFeature,
  language: LanguageCode,
  learningMode: LearningModeId,
  imageKey?: string
): string {
  return `${topic.trim().toLowerCase()}::${feature}::${language}::${learningMode}::${imageKey ?? ''}`;
}

interface WorkspaceProps {
  language: LanguageCode;
  learningMode: LearningModeId;
  onLearningModeStateChange: (mode: LearningModeId) => void;
}

function StudyWorkspace({
  language,
  learningMode,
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

  const [view, setView] = useState<'welcome' | 'workspace'>('welcome');
  const [topicInput, setTopicInput] = useState('');
  const [activeTopic, setActiveTopic] = useState('');
  const [pendingImage, setPendingImage] = useState<ImageAttachment | undefined>(undefined);
  const [activeImage, setActiveImage] = useState<ImageAttachment | undefined>(undefined);
  const [activeFeature, setActiveFeature] = useState<StudyFeature>('explain');
  const [recentTopics, setRecentTopics] = useState<string[]>([]);

  const [cache, setCache] = useState<Record<string, CachedEntry>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Optional Auth modal state (never opened automatically)
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('signin');

  // Conversational Chat & Saved History state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatApiHistory, setChatApiHistory] = useState<ChatApiMessage[]>([]);
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [savedChats, setSavedChats] = useState<SavedChatSession[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [loadingSavedChat, setLoadingSavedChat] = useState(false);

  // Adaptive Practice concept mastery records (Firestore for signed-in users, sessionStorage for guests)
  const [masteryRecords, setMasteryRecords] = useState<ConceptPerformance[]>(() =>
    loadGuestConceptMastery()
  );

  const topicInputRef = useRef<HTMLInputElement | null>(null);
  const prevUserIdRef = useRef<string | null>(null);

  const activeLanguageInfo = useMemo(
    () => resolveLanguageOption(language),
    [language]
  );

  const activeLearningModeInfo = useMemo(
    () => LEARNING_MODES.find((m) => m.id === learningMode) ?? LEARNING_MODES[0],
    [learningMode]
  );

  const activeChatTitle = useMemo(() => {
    if (!activeChatId) return undefined;
    return savedChats.find((c) => c.id === activeChatId)?.title;
  }, [activeChatId, savedChats]);

  // Subscribe to Firestore saved chats ONLY when authenticated and profile is synced
  useEffect(() => {
    const currentUid = user?.uid ?? null;
    const prevUid = prevUserIdRef.current;

    if (prevUid !== currentUid) {
      // Transitioning between Guest <-> Signed-in or switching users:
      // keep temporary guest chat separate from saved account chats
      setActiveChatId(null);
      setChatMessages([]);
      setChatApiHistory([]);
      setChatError(null);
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

  // Subscribe to Firestore concept mastery ONLY when authenticated and profile is synced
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

  const fetchStudyContent = useCallback(
    async (
      targetTopic: string,
      targetFeature: Exclude<StudyFeature, 'chat' | 'practice'>,
      targetLanguage: LanguageCode,
      targetMode: LearningModeId,
      imageAttachment?: ImageAttachment,
      forceRefresh = false
    ) => {
      const cleanedTopic = targetTopic.trim();
      if (!cleanedTopic && !imageAttachment) return;

      const imageKey = imageAttachment
        ? `${imageAttachment.name}-${imageAttachment.data.length}`
        : '';
      const key = makeCacheKey(cleanedTopic, targetFeature, targetLanguage, targetMode, imageKey);

      if (!forceRefresh && cache[key]) {
        setError(null);
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const bodyPayload =
          targetFeature === 'solve'
            ? {
                topic: cleanedTopic,
                language: targetLanguage,
                learningMode: targetMode,
                ...(imageAttachment
                  ? {
                      image: {
                        mimeType: imageAttachment.mimeType,
                        data: imageAttachment.data,
                      },
                    }
                  : {}),
              }
            : {
                topic: cleanedTopic,
                language: targetLanguage,
                learningMode: targetMode,
              };

        const response = await fetch(`/api/study/${targetFeature}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
        });

        const payload = (await response.json()) as StudyResultData & { error?: string };

        if (!response.ok) {
          throw new Error(
            payload.error || `Request failed with status ${response.status}. Please try again.`
          );
        }

        setCache((prev) => ({
          ...prev,
          [key]: {
            data: payload,
            imagePreviewUrl: imageAttachment?.previewUrl,
          },
        }));

        if (targetFeature === 'solve' && imageAttachment && !cleanedTopic) {
          const solved = payload as SolveResponse;
          if (solved.detectedQuestion) {
            setActiveTopic(solved.detectedQuestion);
            setTopicInput(solved.detectedQuestion);
          }
        }
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : 'Unable to reach StudyMate AI server. Please try again.';
        setError(message);
      } finally {
        setLoading(false);
      }
    },
    [cache]
  );

  const startStudying = useCallback(
    (
      topicOverride?: string,
      featureOverride?: StudyFeature,
      imageOverride?: ImageAttachment
    ) => {
      const targetTopic = (topicOverride ?? topicInput).trim();
      const imageToUse = imageOverride ?? pendingImage;

      if (featureOverride === 'chat') {
        setActiveFeature('chat');
        setView('workspace');
        return;
      }

      if (!targetTopic && !imageToUse) {
        topicInputRef.current?.focus();
        return;
      }

      const resolvedFeature: Exclude<StudyFeature, 'chat'> = imageToUse
        ? 'solve'
        : featureOverride
          ? featureOverride
          : learningMode === 'adaptive'
            ? 'practice'
            : activeFeature === 'chat'
              ? 'explain'
              : activeFeature;

      const displayTopic =
        targetTopic || (imageToUse ? `Image: ${imageToUse.name}` : '');

      setTopicInput(targetTopic);
      setActiveTopic(displayTopic);
      setActiveImage(imageToUse);
      setPendingImage(undefined);
      setActiveFeature(resolvedFeature);
      if (resolvedFeature === 'practice' && learningMode !== 'adaptive') {
        onLearningModeStateChange('adaptive');
      }
      setView('workspace');

      if (targetTopic) {
        setRecentTopics((prev) => {
          const filtered = prev.filter((t) => t.toLowerCase() !== targetTopic.toLowerCase());
          return [targetTopic, ...filtered].slice(0, 6);
        });
      }

      if (resolvedFeature !== 'practice') {
        void fetchStudyContent(
          targetTopic,
          resolvedFeature,
          language,
          learningMode,
          resolvedFeature === 'solve' ? imageToUse : undefined
        );
      } else {
        setError(null);
      }
    },
    [
      topicInput,
      pendingImage,
      activeFeature,
      language,
      learningMode,
      fetchStudyContent,
      onLearningModeStateChange,
    ]
  );

  const handleSelectFeature = useCallback(
    (feature: StudyFeature) => {
      setActiveFeature(feature);
      if (feature === 'practice' && learningMode !== 'adaptive') {
        onLearningModeStateChange('adaptive');
      }

      if (feature === 'chat') {
        setView('workspace');
        setError(null);
        return;
      }

      if (feature === 'practice') {
        if (view === 'workspace' && activeTopic) {
          setError(null);
          return;
        }
        if (view === 'welcome' && topicInput.trim()) {
          startStudying(topicInput.trim(), 'practice');
          return;
        }
        setView('welcome');
        setTimeout(() => topicInputRef.current?.focus(), 50);
        return;
      }

      if (view === 'workspace' && (activeTopic || (feature === 'solve' && activeImage))) {
        void fetchStudyContent(
          activeTopic,
          feature,
          language,
          learningMode,
          feature === 'solve' ? activeImage : undefined
        );
      } else if (view === 'welcome' && (topicInput.trim() || (feature === 'solve' && pendingImage))) {
        startStudying(topicInput.trim(), feature, pendingImage);
      } else {
        setView('welcome');
        setTimeout(() => topicInputRef.current?.focus(), 50);
      }
    },
    [
      view,
      activeTopic,
      activeImage,
      topicInput,
      pendingImage,
      language,
      learningMode,
      fetchStudyContent,
      startStudying,
      onLearningModeStateChange,
    ]
  );

  const handleLearningModeChange = useCallback(
    (newMode: LearningModeId) => {
      onLearningModeStateChange(newMode);
      if (newMode === 'adaptive') {
        if (view === 'workspace' && activeTopic) {
          setActiveFeature('practice');
          setError(null);
        }
        return;
      }
      if (view === 'workspace' && activeFeature === 'practice' && activeTopic) {
        setActiveFeature('explain');
        void fetchStudyContent(activeTopic, 'explain', language, newMode);
        return;
      }
      if (
        view === 'workspace' &&
        activeFeature !== 'chat' &&
        activeFeature !== 'practice' &&
        (activeTopic || activeImage)
      ) {
        void fetchStudyContent(
          activeTopic,
          activeFeature,
          language,
          newMode,
          activeFeature === 'solve' ? activeImage : undefined
        );
      }
    },
    [
      onLearningModeStateChange,
      view,
      activeFeature,
      activeTopic,
      activeImage,
      language,
      fetchStudyContent,
    ]
  );

  // Chat Handlers (supports both temporary Guest Mode and persisted Signed-In Mode)
  const sendChatHistory = useCallback(
    async (
      nextApiHistory: ChatApiMessage[],
      persistedChatId: string | null,
      currentSavedCount: number
    ) => {
      setChatSending(true);
      setChatError(null);

      try {
        const response = await fetch('/api/study/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: nextApiHistory,
            language,
            learningMode,
          }),
        });

        const payload = (await response.json()) as { reply?: string; error?: string };
        if (!response.ok || !payload.reply) {
          throw new Error(
            payload.error || `Chat request failed with status ${response.status}.`
          );
        }

        const assistantUiMessage: ChatMessage = {
          id: `assistant-${Date.now()}`,
          role: 'assistant',
          text: payload.reply,
          timestamp: Date.now(),
        };

        setChatMessages((prev) => [...prev, assistantUiMessage]);
        setChatApiHistory([...nextApiHistory, { role: 'model', text: payload.reply }]);

        if (user && profileReady && persistedChatId) {
          try {
            await appendMessageToChat({
              uid: user.uid,
              chatId: persistedChatId,
              language,
              learningMode,
              nextMessageCount: currentSavedCount + 1,
              message: {
                role: 'assistant',
                text: payload.reply,
                hasImage: false,
              },
            });
          } catch (persistErr) {
            console.error('Failed to persist assistant message:', persistErr);
          }
        }
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Unable to send message right now.';
        setChatError(message);
      } finally {
        setChatSending(false);
      }
    },
    [language, learningMode, user, profileReady]
  );

  const handleSendChatMessage = useCallback(
    async (text: string, image?: ImageAttachment) => {
      const userUiMessage: ChatMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        text,
        imagePreviewUrl: image?.previewUrl,
        imageName: image?.name,
        hasImage: Boolean(image),
        timestamp: Date.now(),
      };

      const nextApiHistory: ChatApiMessage[] = [
        ...chatApiHistory,
        {
          role: 'user',
          text,
          ...(image ? { image: { mimeType: image.mimeType, data: image.data } } : {}),
        },
      ];

      const prevCount = chatMessages.length;
      setChatMessages((prev) => [...prev, userUiMessage]);
      setChatApiHistory(nextApiHistory);

      let targetChatId = activeChatId;
      let countAfterUser = prevCount + 1;

      if (user && profileReady) {
        try {
          if (!targetChatId) {
            targetChatId = await createChatWithMessages({
              uid: user.uid,
              title: deriveChatTitleFromInput(text, image?.name),
              language,
              learningMode,
              messages: [
                {
                  role: 'user',
                  text: text || '[Image Question]',
                  hasImage: Boolean(image),
                  imageName: image?.name,
                },
              ],
            });
            setActiveChatId(targetChatId);
            countAfterUser = 1;
          } else {
            await appendMessageToChat({
              uid: user.uid,
              chatId: targetChatId,
              language,
              learningMode,
              nextMessageCount: countAfterUser,
              message: {
                role: 'user',
                text: text || '[Image Question]',
                hasImage: Boolean(image),
                imageName: image?.name,
              },
            });
          }
        } catch (persistErr) {
          console.error('Failed to persist user message:', persistErr);
          setChatError(
            'Could not save this message to your account history, continuing session.'
          );
        }
      }

      void sendChatHistory(nextApiHistory, targetChatId, countAfterUser);
    },
    [
      chatApiHistory,
      chatMessages.length,
      activeChatId,
      user,
      profileReady,
      language,
      learningMode,
      sendChatHistory,
    ]
  );

  const handleNewChat = useCallback(() => {
    setActiveChatId(null);
    setChatMessages([]);
    setChatApiHistory([]);
    setChatError(null);
    setActiveFeature('chat');
    setView('workspace');
  }, []);

  const handleSelectSavedChat = useCallback(
    async (chatId: string) => {
      if (!user) return;
      setLoadingSavedChat(true);
      setChatError(null);
      setActiveFeature('chat');
      setView('workspace');

      try {
        const loadedMessages = await loadChatMessages(user.uid, chatId);
        setActiveChatId(chatId);
        setChatMessages(loadedMessages);
        setChatApiHistory(
          loadedMessages.map((msg) => ({
            role: msg.role === 'assistant' ? 'model' : 'user',
            text: msg.text,
          }))
        );
      } catch (err: unknown) {
        console.error('Failed to load saved chat:', err);
        setChatError('Unable to load that saved conversation. Please try again.');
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
        setActiveChatId(null);
        setChatMessages([]);
        setChatApiHistory([]);
        setChatError(null);
      }
    },
    [user, activeChatId]
  );

  const handleAskFollowUpFromSolve = useCallback(
    async (solved: SolveResponse) => {
      const seedUserText = `Question: ${solved.detectedQuestion}`;
      const stepsSummary = solved.steps
        .map(
          (s) =>
            `${s.stage ? `[${s.stage}] ` : ''}${s.stepNumber}. ${s.title}\n${s.work}\n${s.explanation}`
        )
        .join('\n\n');
      const seedModelText = [
        `Final Answer: ${solved.finalAnswer}`,
        `Method: ${solved.methodSummary}`,
        `Steps:\n${stepsSummary}`,
        solved.verificationTip ? `Check: ${solved.verificationTip}` : '',
        solved.keyConceptLearned ? `Main Concept: ${solved.keyConceptLearned}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const now = Date.now();
      setChatMessages([
        { id: `user-seed-${now}`, role: 'user', text: seedUserText, timestamp: now },
        { id: `model-seed-${now}`, role: 'assistant', text: seedModelText, timestamp: now + 1 },
      ]);
      setChatApiHistory([
        { role: 'user', text: seedUserText },
        { role: 'model', text: seedModelText },
      ]);
      setChatError(null);
      setActiveChatId(null);
      setActiveFeature('chat');
      setView('workspace');

      if (user && profileReady) {
        try {
          const newChatId = await createChatWithMessages({
            uid: user.uid,
            title: deriveChatTitleFromInput(solved.detectedQuestion),
            language,
            learningMode,
            messages: [
              { role: 'user', text: seedUserText, hasImage: false },
              { role: 'assistant', text: seedModelText, hasImage: false },
            ],
          });
          setActiveChatId(newChatId);
        } catch (err) {
          console.error('Failed to save follow-up chat:', err);
        }
      }
    },
    [user, profileReady, language, learningMode]
  );

  const handleGoHome = () => {
    setView('welcome');
    setError(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePrimaryHeaderAction = () => {
    if (view === 'workspace') {
      setView('welcome');
      setTopicInput('');
      setPendingImage(undefined);
      setError(null);
      setTimeout(() => topicInputRef.current?.focus(), 60);
    } else {
      topicInputRef.current?.focus();
    }
  };

  const handleOpenAuth = useCallback((mode: AuthModalMode) => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const handleContinueWithGoogle = useCallback(async () => {
    const ok = await signInWithGoogle(language, learningMode);
    if (ok) {
      setAuthModalOpen(false);
    }
  }, [signInWithGoogle, language, learningMode]);

  const activeImageKey =
    activeFeature === 'solve' && activeImage
      ? `${activeImage.name}-${activeImage.data.length}`
      : '';
  const currentCacheKey =
    activeTopic || activeImageKey
      ? makeCacheKey(activeTopic, activeFeature, language, learningMode, activeImageKey)
      : '';
  const currentEntry = currentCacheKey ? cache[currentCacheKey] : undefined;

  const userDisplayName =
    user?.displayName?.trim() || user?.email?.split('@')[0] || undefined;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <Header
        inWorkspace={view === 'workspace'}
        activeFeature={activeFeature}
        user={user}
        authReady={authReady}
        onGoHome={handleGoHome}
        onSelectFeature={handleSelectFeature}
        onPrimaryAction={handlePrimaryHeaderAction}
        onOpenAuth={handleOpenAuth}
        onOpenChatHistory={() => {
          setActiveFeature('chat');
          setView('workspace');
        }}
        onNewChat={handleNewChat}
        onSignOut={() => void signOutUser()}
      />

      {view === 'welcome' ? (
        <WelcomeView
          topicInput={topicInput}
          onTopicInputChange={setTopicInput}
          pendingImage={pendingImage}
          onPendingImageChange={setPendingImage}
          learningMode={learningMode}
          onLearningModeChange={handleLearningModeChange}
          selectedFeature={activeFeature}
          onFeatureChange={setActiveFeature}
          onStartStudy={startStudying}
          onOpenChat={() => {
            setActiveFeature('chat');
            setView('workspace');
          }}
          topicInputRef={topicInputRef}
        />
      ) : (
        <div className="flex-1">
          <WorkspaceToolbar
            activeTopic={activeTopic}
            activeFeature={activeFeature}
            pendingImage={pendingImage}
            learningMode={learningMode}
            recentTopics={recentTopics}
            isLoading={loading}
            onPendingImageChange={setPendingImage}
            onSubmitNewTopic={(topic, image) =>
              startStudying(topic, image ? 'solve' : activeFeature, image)
            }
            onSelectFeature={handleSelectFeature}
            onLearningModeChange={handleLearningModeChange}
          />

          <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
            {activeFeature === 'chat' ? (
              <ChatView
                messages={chatMessages}
                languageInfo={activeLanguageInfo}
                learningModeInfo={activeLearningModeInfo}
                isSending={chatSending}
                isLoadingChat={loadingSavedChat}
                error={chatError}
                isSignedIn={Boolean(user)}
                userDisplayName={userDisplayName}
                savedChats={savedChats}
                activeChatId={activeChatId}
                activeChatTitle={activeChatTitle}
                chatsLoading={chatsLoading}
                onSendMessage={(text, image) => void handleSendChatMessage(text, image)}
                onNewChat={handleNewChat}
                onSelectChat={(chatId) => void handleSelectSavedChat(chatId)}
                onRenameChat={handleRenameSavedChat}
                onDeleteChat={handleDeleteSavedChat}
                onOpenAuth={handleOpenAuth}
                onRetryLast={() =>
                  void sendChatHistory(chatApiHistory, activeChatId, chatMessages.length)
                }
              />
            ) : activeFeature === 'practice' ? (
              <AdaptivePracticeView
                topic={activeTopic}
                language={language}
                masteryRecords={masteryRecords}
                isSignedIn={Boolean(user)}
                onSaveConceptRecord={handleSaveConceptRecord}
                onClearTopicMastery={handleClearTopicMastery}
                onExplainConcept={(conceptTopic) => startStudying(conceptTopic, 'explain')}
                onOpenAuth={handleOpenAuth}
              />
            ) : loading && !currentEntry ? (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white px-6 py-20 text-center"
              >
                <Loader2 className="h-9 w-9 animate-spin text-blue-600" aria-hidden="true" />
                <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
                  {activeFeature === 'solve'
                    ? 'Solving your question step by step'
                    : activeFeature === 'explain'
                      ? 'Preparing your explanation'
                      : activeFeature === 'notes'
                        ? 'Preparing your smart notes'
                        : 'Preparing your practice quiz'}
                </h2>
                <p className="mt-1.5 text-sm text-slate-600">
                  {activeTopic || activeImage?.name} · {activeLearningModeInfo.label}
                </p>
              </div>
            ) : error ? (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 bg-rose-50/70 p-6 sm:p-8"
              >
                <div className="flex items-start gap-3">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-700" aria-hidden="true" />
                  <div className="space-y-3">
                    <h2 className="font-display text-lg font-semibold text-rose-950">
                      {activeFeature === 'solve'
                        ? 'Could not solve this question'
                        : 'Could not load study content'}
                    </h2>
                    <p className="text-sm leading-relaxed text-rose-900">{error}</p>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          activeFeature === 'explain' ||
                          activeFeature === 'solve' ||
                          activeFeature === 'notes' ||
                          activeFeature === 'quiz'
                        ) {
                          void fetchStudyContent(
                            activeTopic,
                            activeFeature,
                            language,
                            learningMode,
                            activeFeature === 'solve' ? activeImage : undefined,
                            true
                          );
                        }
                      }}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-rose-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-rose-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-700"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      <span>Try Again</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : currentEntry ? (
              <div className="relative">
                {loading && (
                  <div
                    role="status"
                    className="mb-4 flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-medium text-blue-900"
                  >
                    <Loader2 className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
                    <span>Updating study content...</span>
                  </div>
                )}

                {activeFeature === 'explain' && (
                  <ExplainView
                    data={currentEntry.data as ExplainResponse}
                    languageInfo={activeLanguageInfo}
                    learningModeInfo={activeLearningModeInfo}
                    onSwitchToNotes={() => handleSelectFeature('notes')}
                    onSwitchToQuiz={() => handleSelectFeature('quiz')}
                  />
                )}

                {activeFeature === 'solve' && (
                  <SolveView
                    data={currentEntry.data as SolveResponse}
                    uploadedImagePreview={currentEntry.imagePreviewUrl}
                    languageInfo={activeLanguageInfo}
                    learningModeInfo={activeLearningModeInfo}
                    onAskFollowUpInChat={() =>
                      void handleAskFollowUpFromSolve(currentEntry.data as SolveResponse)
                    }
                    onSwitchToNotes={() => handleSelectFeature('notes')}
                  />
                )}

                {activeFeature === 'notes' && (
                  <SmartNotesView
                    data={currentEntry.data as SmartNotesResponse}
                    languageInfo={activeLanguageInfo}
                    learningModeInfo={activeLearningModeInfo}
                    onSwitchToQuiz={() => handleSelectFeature('quiz')}
                  />
                )}

                {activeFeature === 'quiz' && (
                  <QuizView
                    data={currentEntry.data as QuizResponse}
                    languageInfo={activeLanguageInfo}
                    learningModeInfo={activeLearningModeInfo}
                    isRegenerating={loading}
                    onRegenerateQuiz={() =>
                      void fetchStudyContent(
                        activeTopic,
                        'quiz',
                        language,
                        learningMode,
                        undefined,
                        true
                      )
                    }
                  />
                )}
              </div>
            ) : null}
          </main>
        </div>
      )}

      <Footer />

      <AuthModal
        isOpen={authModalOpen}
        initialMode={authModalMode}
        authBusy={authBusy}
        authError={authError}
        hasGuestChatMessages={!user && chatMessages.length > 0}
        onClose={() => setAuthModalOpen(false)}
        onContinueWithGoogle={handleContinueWithGoogle}
        onClearError={clearAuthError}
      />
    </div>
  );
}

export default function App() {
  const language: LanguageCode = 'auto';
  const [learningMode, setLearningMode] = useState<LearningModeId>('new');

  return (
    <AuthProvider language={language} learningMode={learningMode}>
      <StudyWorkspace
        language={language}
        learningMode={learningMode}
        onLearningModeStateChange={setLearningMode}
      />
    </AuthProvider>
  );
}
