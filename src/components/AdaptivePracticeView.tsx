import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Award,
  BookOpen,
  CheckCircle2,
  Compass,
  HelpCircle,
  Loader2,
  Minus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Target,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import {
  aggregateTopicMastery,
  applyAnswerOutcome,
  clampDifficultyLevel,
  createInitialConceptPerformance,
  DIFFICULTY_META,
  getCanonicalConceptsForTopic,
  getDifficultyLabel,
  makeConceptKey,
  selectNextConceptTarget,
  type AdaptiveAdjustmentResult,
} from '../lib/adaptiveEngine';
import type {
  AdaptiveNextResponse,
  AdaptiveQuestionItem,
  ConceptInfo,
  ConceptPerformance,
  DailyQuotaSummary,
  DifficultyLevel,
  LanguageCode,
} from '../types/study';
import {
  AuthRequiredError,
  formatUserFacingError,
  isAuthRequiredError,
  isQuotaLimitError,
  isRequestCancelledError,
  postApiJson,
  runWithGuestSessionRecovery,
} from '../utils/networkError';
import { MasteryRadarChart, type RadarAxisItem } from './MasteryRadarChart';

interface AdaptivePracticeViewProps {
  topic: string;
  language: LanguageCode;
  masteryRecords: ConceptPerformance[];
  isSignedIn: boolean;
  authReady?: boolean;
  isDeletionBlocked?: boolean;
  canCallApi?: boolean;
  onEnsureGuestSession?: (options?: { recoverIfNeeded?: boolean }) => Promise<boolean>;
  onQuotaUpdated?: (quota: DailyQuotaSummary) => void;
  onSaveConceptRecord: (record: ConceptPerformance) => Promise<void>;
  onClearTopicMastery: (subjectTopic: string) => Promise<void>;
  onExplainConcept: (conceptTopic: string) => void;
  onSwitchTopic?: (nextTopic: string) => void;
  onOpenAuth: (mode: 'signin' | 'signup') => void;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

export const AdaptivePracticeView: React.FC<AdaptivePracticeViewProps> = ({
  topic,
  language,
  masteryRecords,
  isSignedIn,
  authReady = true,
  isDeletionBlocked = false,
  canCallApi = true,
  onEnsureGuestSession,
  onQuotaUpdated,
  onSaveConceptRecord,
  onClearTopicMastery,
  onExplainConcept,
  onSwitchTopic,
  onOpenAuth,
}) => {
  const [availableConcepts, setAvailableConcepts] = useState<ConceptInfo[]>([]);
  const [resolvedTopic, setResolvedTopic] = useState(topic);
  const [detectedLanguage, setDetectedLanguage] = useState<string | undefined>(undefined);
  const [currentQuestion, setCurrentQuestion] = useState<AdaptiveQuestionItem | null>(null);
  const [selectionReason, setSelectionReason] = useState<string>('');

  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [lastAdjustment, setLastAdjustment] = useState<AdaptiveAdjustmentResult | null>(null);

  const [loadingQuestion, setLoadingQuestion] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isAuthError, setIsAuthError] = useState(false);

  const [sessionAnswered, setSessionAnswered] = useState(0);
  const [sessionCorrect, setSessionCorrect] = useState(0);
  const [sessionStreak, setSessionStreak] = useState(0);
  const [recentQuestionStems, setRecentQuestionStems] = useState<string[]>([]);
  const [sessionHistory, setSessionHistory] = useState<
    Array<{
      question: string;
      conceptName: string;
      difficultyLevel: DifficultyLevel;
      wasCorrect?: boolean;
    }>
  >([]);
  const [sessionTestedConcepts, setSessionTestedConcepts] = useState<string[]>([]);
  const [pinnedConcept, setPinnedConcept] = useState<string | undefined>(undefined);
  const [trackerTab, setTrackerTab] = useState<'topic' | 'all'>('topic');
  const [confirmReset, setConfirmReset] = useState(false);
  const [radarScopeOverride, setRadarScopeOverride] = useState<'topics' | 'concepts' | null>(null);
  const [selectedRadarId, setSelectedRadarId] = useState<string | null>(null);

  const lastConceptRef = useRef<string | undefined>(undefined);
  const lastIncorrectRef = useRef<boolean>(false);
  const consecutiveSameRef = useRef<number>(0);
  const activeFetchTopicRef = useRef<string>('');
  const activeFetchAbortRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef<number>(0);
  const isFetchingRef = useRef<boolean>(false);
  const pendingInitialFetchRef = useRef<boolean>(false);
  const initialBootstrapAttemptedRef = useRef<boolean>(false);

  useEffect(() => {
    return () => {
      activeRequestIdRef.current += 1;
      activeFetchAbortRef.current?.abort();
      activeFetchAbortRef.current = null;
      isFetchingRef.current = false;
    };
  }, []);

  const topicRecords = useMemo(() => {
    const normCurrent = topic.trim().toLowerCase();
    const normResolved = resolvedTopic.trim().toLowerCase();
    return masteryRecords.filter((r) => {
      const t = (r.subjectTopic || '').trim().toLowerCase();
      return t === normCurrent || t === normResolved;
    });
  }, [masteryRecords, topic, resolvedTopic]);

  const mergedConceptRows = useMemo(() => {
    const map = new Map<
      string,
      {
        conceptName: string;
        description: string;
        record: ConceptPerformance;
      }
    >();

    for (const c of availableConcepts) {
      const cname = (c.name || '').trim().toLowerCase();
      if (!cname) continue;
      const existing =
        topicRecords.find(
          (r) => (r.conceptName || '').trim().toLowerCase() === cname
        ) ?? createInitialConceptPerformance(resolvedTopic || topic, c.name, 2);

      map.set(cname, {
        conceptName: c.name,
        description: c.description || '',
        record: existing,
      });
    }

    for (const r of topicRecords) {
      const key = (r.conceptName || '').trim().toLowerCase();
      if (key && !map.has(key)) {
        map.set(key, {
          conceptName: r.conceptName,
          description: '',
          record: r,
        });
      }
    }

    return Array.from(map.values()).sort(
      (a, b) => a.record.masteryScore - b.record.masteryScore || b.record.attempts - a.record.attempts
    );
  }, [availableConcepts, topicRecords, resolvedTopic, topic]);

  const averageTopicMastery = useMemo(() => {
    if (topicRecords.length === 0) return 50;
    const sum = topicRecords.reduce((acc, r) => acc + r.masteryScore, 0);
    return Math.round(sum / topicRecords.length);
  }, [topicRecords]);

  const weakestConcept = useMemo(() => {
    const practiced = topicRecords
      .filter((r) => r.attempts > 0)
      .sort((a, b) => a.masteryScore - b.masteryScore);
    return practiced[0];
  }, [topicRecords]);

  const topicSummaries = useMemo(
    () => aggregateTopicMastery(masteryRecords, resolvedTopic || topic),
    [masteryRecords, resolvedTopic, topic]
  );

  const topicRadarItems: RadarAxisItem[] = useMemo(() => {
    const activeNorm = (resolvedTopic || topic).trim().toLowerCase();
    return topicSummaries.slice(0, 8).map((s) => ({
      id: `topic:${s.topicKey}`,
      label: s.topicName,
      masteryScore: s.masteryScore,
      attempts: s.attempts,
      correctCount: s.correctCount,
      difficultyLevel: s.averageDifficulty,
      subtitle:
        s.conceptCount > 0
          ? `${s.conceptCount} concept${s.conceptCount === 1 ? '' : 's'} tracked`
          : 'Starting baseline',
      isCurrent: s.topicKey === activeNorm,
    }));
  }, [topicSummaries, resolvedTopic, topic]);

  const conceptRadarItems: RadarAxisItem[] = useMemo(() => {
    const currentConceptNorm = currentQuestion?.conceptName.trim().toLowerCase();
    return mergedConceptRows.slice(0, 8).map(({ conceptName, record }) => ({
      id: `concept:${conceptName.trim().toLowerCase()}`,
      label: conceptName,
      masteryScore: record.masteryScore,
      attempts: record.attempts,
      correctCount: record.correctCount,
      difficultyLevel: record.difficultyLevel,
      subtitle: `${getDifficultyLabel(record.difficultyLevel)} tier`,
      isCurrent: currentConceptNorm === conceptName.trim().toLowerCase(),
    }));
  }, [mergedConceptRows, currentQuestion]);

  const effectiveRadarScope: 'topics' | 'concepts' =
    radarScopeOverride ??
    (topicRadarItems.length >= 3 || conceptRadarItems.length < 3 ? 'topics' : 'concepts');

  const activeRadarItems =
    effectiveRadarScope === 'topics' ? topicRadarItems : conceptRadarItems;

  const activeInspectedRadarItem = useMemo(() => {
    if (activeRadarItems.length === 0) return null;
    return (
      activeRadarItems.find((item) => item.id === selectedRadarId) ??
      activeRadarItems.find((item) => item.isCurrent) ??
      activeRadarItems[0]
    );
  }, [activeRadarItems, selectedRadarId]);

  const overallMasteryAcrossTopics = useMemo(() => {
    if (topicSummaries.length === 0) return 50;
    const total = topicSummaries.reduce((acc, t) => acc + t.masteryScore, 0);
    return Math.round(total / topicSummaries.length);
  }, [topicSummaries]);

  const totalAttemptsAcrossTopics = useMemo(
    () => topicSummaries.reduce((acc, t) => acc + t.attempts, 0),
    [topicSummaries]
  );

  const fetchNextQuestion = useCallback(
    async (opts?: {
      overrideTopic?: string;
      overrideConcepts?: ConceptInfo[];
      overrideRecords?: ConceptPerformance[];
      overrideRecent?: string[];
      overrideHistory?: Array<{
        question: string;
        conceptName: string;
        difficultyLevel: DifficultyLevel;
        wasCorrect?: boolean;
      }>;
      overrideTestedConcepts?: string[];
      overrideStreak?: number;
      overridePinned?: string;
    }) => {
      const targetTopic = (opts?.overrideTopic ?? topic).trim();
      if (!targetTopic) return;
      if (
        isFetchingRef.current &&
        !opts?.overrideTopic &&
        opts?.overridePinned === undefined
      ) {
        return;
      }

      activeFetchAbortRef.current?.abort();
      const abortController = new AbortController();
      activeFetchAbortRef.current = abortController;
      activeRequestIdRef.current += 1;
      const requestId = activeRequestIdRef.current;

      const conceptsPool = opts?.overrideConcepts ?? availableConcepts;
      const recordsPool = opts?.overrideRecords ?? masteryRecords;
      const recentPool = opts?.overrideRecent ?? recentQuestionStems;
      const historyPool = opts?.overrideHistory ?? sessionHistory;
      const testedPool = opts?.overrideTestedConcepts ?? sessionTestedConcepts;
      const streakPool = opts?.overrideStreak ?? sessionStreak;
      const pin = opts?.overridePinned !== undefined ? opts.overridePinned : pinnedConcept;
      const effectiveSubject = opts?.overrideTopic ? targetTopic : resolvedTopic || targetTopic;

      const decision = selectNextConceptTarget({
        subjectTopic: effectiveSubject,
        availableConcepts: conceptsPool,
        masteryRecords: recordsPool,
        lastConceptName: lastConceptRef.current,
        lastWasIncorrect: lastIncorrectRef.current,
        consecutiveSameConcept: consecutiveSameRef.current,
        pinnedConceptName: pin,
        sessionTestedConcepts: testedPool,
        sessionStreak: streakPool,
      });

      isFetchingRef.current = true;
      activeFetchTopicRef.current = targetTopic;
      pendingInitialFetchRef.current = false;
      setLoadingQuestion(true);
      setError(null);
      setIsAuthError(false);
      setSelectedOption(null);
      setSubmitted(false);
      setShowHint(false);

      try {
        if (isDeletionBlocked) {
          throw new AuthRequiredError(
            'Account deletion is in progress or incomplete for this account. Open Study Preferences to finish deletion or sign out.'
          );
        }

        const statsPayload = recordsPool
          .filter((r) => {
            const t = (r.subjectTopic || '').trim().toLowerCase();
            return (
              t === targetTopic.toLowerCase() ||
              (!opts?.overrideTopic && t === (resolvedTopic || '').trim().toLowerCase())
            );
          })
          .map((r) => ({
            conceptName: r.conceptName,
            masteryScore: r.masteryScore,
            difficultyLevel: clampDifficultyLevel(r.difficultyLevel),
            attempts: r.attempts,
            correctCount: r.correctCount,
          }));

        let alreadyAttemptedRecovery = false;
        if (!isSignedIn && !canCallApi && onEnsureGuestSession) {
          const restored = await onEnsureGuestSession({ recoverIfNeeded: true });
          if (abortController.signal.aborted || activeRequestIdRef.current !== requestId) {
            return;
          }
          if (!restored) {
            throw new AuthRequiredError(
              'Unable to restore your Guest Mode session. Please check your connection or sign in with Google.'
            );
          }
          alreadyAttemptedRecovery = true;
        } else if (!canCallApi) {
          throw new AuthRequiredError(
            'Unable to verify your session right now. Please tap Retry or sign in with Google.'
          );
        }

        const payload = await runWithGuestSessionRecovery(
          () =>
            postApiJson<AdaptiveNextResponse>(
              '/api/study/adaptive-next',
              {
                topic: targetTopic,
                language,
                targetDifficulty: decision.difficultyLevel,
                targetConcept: conceptsPool.length > 0 || pin ? decision.conceptName : undefined,
                availableConcepts: conceptsPool,
                conceptStats: statsPayload,
                recentQuestions: recentPool.slice(-20),
                sessionHistory: historyPool.slice(-20),
                sessionStreak: streakPool,
                reinforceDifferentAngle: Boolean(decision.reinforceDifferentAngle),
              },
              'Failed to load adaptive question',
              { signal: abortController.signal }
            ),
          {
            requiresGoogleAuth: false,
            isGoogleUser: isSignedIn,
            canAttemptGuestRecovery: !isSignedIn && Boolean(onEnsureGuestSession),
            alreadyAttemptedRecovery,
            recoverGuestSession: onEnsureGuestSession
              ? () => onEnsureGuestSession({ recoverIfNeeded: true })
              : undefined,
            isAborted: () =>
              abortController.signal.aborted || activeRequestIdRef.current !== requestId,
          }
        );
        if (abortController.signal.aborted || activeRequestIdRef.current !== requestId) {
          return;
        }
        if (!payload.question) {
          throw new Error('Failed to load adaptive question. Please try again.');
        }

        if (payload.quota) {
          onQuotaUpdated?.(payload.quota);
        }

        if (activeFetchTopicRef.current !== targetTopic) {
          return;
        }

        setIsAuthError(false);
        setResolvedTopic(payload.subjectTopic || targetTopic);
        setDetectedLanguage(payload.detectedLanguage);
        setAvailableConcepts(Array.isArray(payload.availableConcepts) ? payload.availableConcepts : []);
        setCurrentQuestion(payload.question);
        setSelectionReason(
          conceptsPool.length > 0 || pin
            ? decision.selectionReason
            : payload.question.whyThisQuestion
        );
        setRecentQuestionStems((prev) =>
          [...prev, payload.question.question].slice(-24)
        );
        setSessionHistory((prev) =>
          [
            ...prev,
            {
              question: payload.question.question,
              conceptName: payload.question.conceptName,
              difficultyLevel: clampDifficultyLevel(payload.question.difficultyLevel),
            },
          ].slice(-24)
        );
        setSessionTestedConcepts((prev) => {
          const nextName = (payload.question.conceptName || '').trim();
          if (
            !nextName ||
            prev.some((c) => c.toLowerCase() === nextName.toLowerCase())
          ) {
            return prev;
          }
          return [...prev, nextName];
        });
      } catch (err: unknown) {
        if (
          isRequestCancelledError(err) ||
          abortController.signal.aborted ||
          activeRequestIdRef.current !== requestId
        ) {
          return;
        }
        if (isQuotaLimitError(err) && err.quota) {
          onQuotaUpdated?.(err.quota);
        }
        setIsAuthError(isAuthRequiredError(err));
        setError(
          formatUserFacingError(
            err,
            'Unable to reach StudyMate AI server. Please try again.'
          )
        );
      } finally {
        if (activeRequestIdRef.current === requestId) {
          isFetchingRef.current = false;
          setLoadingQuestion(false);
          if (activeFetchAbortRef.current === abortController) {
            activeFetchAbortRef.current = null;
          }
        }
      }
    },
    [
      topic,
      availableConcepts,
      masteryRecords,
      recentQuestionStems,
      sessionHistory,
      sessionTestedConcepts,
      sessionStreak,
      pinnedConcept,
      resolvedTopic,
      language,
      isSignedIn,
      isDeletionBlocked,
      canCallApi,
      onEnsureGuestSession,
      onQuotaUpdated,
    ]
  );

  const handleCancelFetch = useCallback(() => {
    activeRequestIdRef.current += 1;
    activeFetchAbortRef.current?.abort();
    activeFetchAbortRef.current = null;
    isFetchingRef.current = false;
    setLoadingQuestion(false);
    setError('Request cancelled. Click Retry when you are ready for your next question.');
  }, []);

  // Reset and fetch first question whenever the active topic changes
  useEffect(() => {
    activeRequestIdRef.current += 1;
    activeFetchAbortRef.current?.abort();
    activeFetchAbortRef.current = null;
    isFetchingRef.current = false;
    pendingInitialFetchRef.current = false;
    initialBootstrapAttemptedRef.current = false;
    setLoadingQuestion(false);
    setError(null);
    setIsAuthError(false);

    const cleaned = topic.trim();
    if (!cleaned) return;

    const canonicalConcepts = getCanonicalConceptsForTopic(cleaned);
    const trackedConcepts: ConceptInfo[] = masteryRecords
      .filter((r) => (r.subjectTopic || '').trim().toLowerCase() === cleaned.toLowerCase())
      .map((r) => ({
        name: r.conceptName,
        description: `Tracked mastery: ${r.masteryScore}%`,
      }));

    const conceptMap = new Map<string, ConceptInfo>();
    for (const c of canonicalConcepts) {
      conceptMap.set(c.name.trim().toLowerCase(), c);
    }
    for (const c of trackedConcepts) {
      const key = c.name.trim().toLowerCase();
      if (key && !conceptMap.has(key)) {
        conceptMap.set(key, c);
      }
    }
    const seededConcepts = Array.from(conceptMap.values());

    setResolvedTopic(cleaned);
    setAvailableConcepts(seededConcepts);
    setCurrentQuestion(null);
    setSelectedOption(null);
    setSubmitted(false);
    setShowHint(false);
    setLastAdjustment(null);
    setRecentQuestionStems([]);
    setSessionHistory([]);
    setSessionTestedConcepts([]);
    setPinnedConcept(undefined);
    setConfirmReset(false);
    lastConceptRef.current = undefined;
    lastIncorrectRef.current = false;
    consecutiveSameRef.current = 0;

    if (isDeletionBlocked) {
      setIsAuthError(true);
      setError(
        'Account deletion is in progress or incomplete for this account. Open Study Preferences to finish deletion or sign out.'
      );
      return;
    }

    if (!authReady) {
      pendingInitialFetchRef.current = true;
      return;
    }

    if (canCallApi) {
      void fetchNextQuestion({
        overrideTopic: cleaned,
        overrideConcepts: seededConcepts,
        overrideRecords: masteryRecords,
        overrideRecent: [],
        overrideHistory: [],
        overrideTestedConcepts: [],
        overrideStreak: 0,
        overridePinned: undefined,
      });
    } else if (!isSignedIn && onEnsureGuestSession) {
      initialBootstrapAttemptedRef.current = true;
      void fetchNextQuestion({
        overrideTopic: cleaned,
        overrideConcepts: seededConcepts,
        overrideRecords: masteryRecords,
        overrideRecent: [],
        overrideHistory: [],
        overrideTestedConcepts: [],
        overrideStreak: 0,
        overridePinned: undefined,
      });
    } else {
      setIsAuthError(true);
      setError('Unable to start your session. Please tap Retry or sign in with Google.');
    }
    // Only trigger fresh session initialization when topic changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic]);

  // Run the deferred initial fetch once Firebase auth finishes hydrating (never loops after errors)
  useEffect(() => {
    if (!pendingInitialFetchRef.current || !authReady || currentQuestion || loadingQuestion) {
      return;
    }
    pendingInitialFetchRef.current = false;

    if (isDeletionBlocked) {
      setIsAuthError(true);
      setError(
        'Account deletion is in progress or incomplete for this account. Open Study Preferences to finish deletion or sign out.'
      );
      return;
    }

    if (canCallApi) {
      void fetchNextQuestion();
      return;
    }

    if (!isSignedIn && !initialBootstrapAttemptedRef.current && onEnsureGuestSession) {
      initialBootstrapAttemptedRef.current = true;
      void fetchNextQuestion();
      return;
    }

    setIsAuthError(true);
    setError('Unable to start your session. Please tap Retry or sign in with Google.');
  }, [
    authReady,
    canCallApi,
    isSignedIn,
    isDeletionBlocked,
    currentQuestion,
    loadingQuestion,
    fetchNextQuestion,
    onEnsureGuestSession,
  ]);

  const handleCheckAnswer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentQuestion || selectedOption === null || submitted) return;

    const isCorrect = selectedOption === currentQuestion.correctIndex;
    const targetSubject = resolvedTopic || topic;
    const conceptKey = makeConceptKey(targetSubject, currentQuestion.conceptName);
    const existingRecord =
      masteryRecords.find((r) => r.conceptKey === conceptKey) ||
      masteryRecords.find(
        (r) =>
          r.subjectTopic.trim().toLowerCase() === targetSubject.trim().toLowerCase() &&
          r.conceptName.trim().toLowerCase() === currentQuestion.conceptName.trim().toLowerCase()
      );

    const outcome = applyAnswerOutcome({
      existing: existingRecord,
      subjectTopic: targetSubject,
      conceptName: currentQuestion.conceptName,
      questionDifficulty: currentQuestion.difficultyLevel,
      isCorrect,
    });

    if (
      lastConceptRef.current &&
      lastConceptRef.current.toLowerCase() === currentQuestion.conceptName.toLowerCase()
    ) {
      consecutiveSameRef.current += 1;
    } else {
      consecutiveSameRef.current = 1;
    }
    lastConceptRef.current = currentQuestion.conceptName;
    lastIncorrectRef.current = !isCorrect;

    setSubmitted(true);
    setLastAdjustment(outcome);
    setSessionAnswered((prev) => prev + 1);
    setSessionHistory((prev) => {
      if (prev.length === 0) return prev;
      const updated = [...prev];
      updated[updated.length - 1] = {
        ...updated[updated.length - 1],
        wasCorrect: isCorrect,
      };
      return updated;
    });
    if (isCorrect) {
      setSessionCorrect((prev) => prev + 1);
      setSessionStreak((prev) => prev + 1);
    } else {
      setSessionStreak(0);
    }

    await onSaveConceptRecord(outcome.updated);
  };

  const nextTargetPreview = useMemo(() => {
    if (!submitted || !currentQuestion) return null;
    return selectNextConceptTarget({
      subjectTopic: resolvedTopic || topic,
      availableConcepts,
      masteryRecords,
      lastConceptName: lastConceptRef.current,
      lastWasIncorrect: lastIncorrectRef.current,
      consecutiveSameConcept: consecutiveSameRef.current,
      pinnedConceptName: pinnedConcept,
      sessionTestedConcepts,
      sessionStreak,
    });
  }, [
    submitted,
    currentQuestion,
    resolvedTopic,
    topic,
    availableConcepts,
    masteryRecords,
    pinnedConcept,
    sessionTestedConcepts,
    sessionStreak,
  ]);

  const handleResetTopicProgress = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    await onClearTopicMastery(resolvedTopic || topic);
    setSessionAnswered(0);
    setSessionCorrect(0);
    setSessionStreak(0);
    setSessionHistory([]);
    setSessionTestedConcepts([]);
    setLastAdjustment(null);
    setPinnedConcept(undefined);
    lastConceptRef.current = undefined;
    lastIncorrectRef.current = false;
    consecutiveSameRef.current = 0;
  };

  const currentDiffLevel: DifficultyLevel = clampDifficultyLevel(
    currentQuestion?.difficultyLevel ?? 2
  );
  const currentDiffMeta = DIFFICULTY_META[currentDiffLevel] ?? DIFFICULTY_META[2];

  return (
    <section
      aria-label="Adaptive Practice session"
      className="space-y-6"
    >
      {/* Top Overview & Performance Metrics */}
      <header className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-7">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
              <span className="font-semibold text-violet-700">Adaptive Practice</span>
              {detectedLanguage && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{detectedLanguage}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className={isSignedIn ? 'font-medium text-emerald-700' : 'text-slate-600'}>
                {isSignedIn ? 'Mastery saved to account' : 'Guest session (temporary)'}
              </span>
            </div>

            <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
              {resolvedTopic || topic}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Questions adapt automatically to your answers — leveling up when you succeed and
              reinforcing weaker concepts when you miss.
            </p>
          </div>

          {!isSignedIn && (
            <button
              type="button"
              onClick={() => onOpenAuth('signin')}
              className="shrink-0 self-start rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2 text-xs font-semibold text-blue-800 transition-colors hover:bg-blue-100 whitespace-nowrap"
            >
              Sign in to save mastery across sessions
            </button>
          )}
        </div>

        {/* 3 Live Metric Tiles */}
        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {/* Difficulty Tier Meter */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">Question Difficulty</span>
              <span
                className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${currentDiffMeta.badgeClass}`}
              >
                L{currentDiffLevel}/4 · {currentDiffMeta.label}
              </span>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-1.5" aria-hidden="true">
              {([1, 2, 3, 4] as DifficultyLevel[]).map((lvl) => (
                <div
                  key={lvl}
                  className={`h-2 rounded-full transition-colors ${
                    lvl <= currentDiffLevel ? currentDiffMeta.barClass : 'bg-slate-200'
                  }`}
                />
              ))}
            </div>
          </div>

          {/* Topic Mastery */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">Topic Concept Mastery</span>
              <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                {averageTopicMastery}%
              </span>
            </div>
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-gradient-to-r from-blue-600 to-violet-600 transition-all duration-300"
                style={{ width: `${averageTopicMastery}%` }}
              />
            </div>
          </div>

          {/* Accuracy & Streak */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">Session Accuracy & Streak</span>
              <TrendingUp className="h-4 w-4 text-emerald-600" aria-hidden="true" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2">
              <span className="font-display text-lg font-bold text-slate-900 tabular-nums">
                {sessionCorrect} / {sessionAnswered}
                {sessionAnswered > 0
                  ? ` (${Math.round((sessionCorrect / sessionAnswered) * 100)}%)`
                  : ''}
              </span>
              <span className="text-xs font-semibold text-violet-700 tabular-nums">
                Streak: {sessionStreak}
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Two-Column Adaptive Layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Active Adaptive Question */}
        <div className="space-y-5 lg:col-span-8">
          {/* Adaptive Difficulty Shift Banner */}
          {lastAdjustment && (
            <div
              role="status"
              className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
                lastAdjustment.adjustment === 'up'
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                  : lastAdjustment.adjustment === 'down'
                    ? 'border-amber-200 bg-amber-50/70 text-amber-950'
                    : 'border-blue-200 bg-blue-50/60 text-blue-950'
              }`}
            >
              {lastAdjustment.adjustment === 'up' ? (
                <ArrowUpRight className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
              ) : lastAdjustment.adjustment === 'down' ? (
                <ArrowDownRight className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
              ) : (
                <Minus className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {lastAdjustment.adjustment === 'up'
                    ? `Difficulty Increased: ${getDifficultyLabel(lastAdjustment.previousDifficulty)} -> ${getDifficultyLabel(lastAdjustment.newDifficulty)}`
                    : lastAdjustment.adjustment === 'down'
                      ? `Difficulty Adjusted: ${getDifficultyLabel(lastAdjustment.previousDifficulty)} -> ${getDifficultyLabel(lastAdjustment.newDifficulty)}`
                      : `Mastery Updated (${lastAdjustment.deltaScore >= 0 ? `+${lastAdjustment.deltaScore}` : lastAdjustment.deltaScore}% on ${lastAdjustment.updated.conceptName})`}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed opacity-90 sm:text-sm">
                  {lastAdjustment.reason}
                </p>
              </div>
            </div>
          )}

          {(loadingQuestion || !authReady) && !currentQuestion && !error ? (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white px-6 py-20 text-center"
            >
              <Loader2 className="h-8 w-8 animate-spin text-violet-600" aria-hidden="true" />
              <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
                Calibrating your next practice question
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Mapping concepts and matching difficulty to your current mastery...
              </p>
              {loadingQuestion && (
                <button
                  type="button"
                  onClick={handleCancelFetch}
                  className="mt-5 inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              )}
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
                    Could not load next adaptive question
                  </h2>
                  <p className="text-sm leading-relaxed text-rose-900">{error}</p>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {!isSignedIn && isAuthError && (
                      <button
                        type="button"
                        onClick={() => onOpenAuth('signin')}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700"
                      >
                        <span>Sign in with Google</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={loadingQuestion}
                      onClick={() => void fetchNextQuestion()}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-rose-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-rose-800 disabled:opacity-60"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      <span>Retry</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : currentQuestion ? (
            <form
              onSubmit={(e) => void handleCheckAnswer(e)}
              dir="auto"
              className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8"
            >
              {/* Concept & Difficulty Context */}
              <div
                dir="ltr"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700">
                    <Target className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{currentQuestion.conceptName}</span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Level {currentQuestion.difficultyLevel}: {currentQuestion.difficultyLabel}
                  </span>
                </div>

                {pinnedConcept && (
                  <button
                    type="button"
                    onClick={() => {
                      setPinnedConcept(undefined);
                      void fetchNextQuestion({ overridePinned: undefined });
                    }}
                    className="text-xs font-semibold text-violet-700 hover:underline"
                  >
                    Return to Auto-Select
                  </button>
                )}
              </div>

              {selectionReason && (
                <p dir="ltr" className="text-xs text-slate-500">
                  {selectionReason}
                </p>
              )}

              {/* Question Stem */}
              <h2 className="whitespace-pre-line font-display text-lg font-semibold leading-snug text-slate-900 sm:text-xl">
                {currentQuestion.question}
              </h2>

              {/* Optional Hint */}
              {!submitted && currentQuestion.hint && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowHint((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-700 hover:underline"
                  >
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{showHint ? 'Hide Hint' : 'Need a Hint?'}</span>
                  </button>
                  {showHint && (
                    <div className="mt-2 rounded-xl border border-violet-200 bg-violet-50/50 p-3.5 text-sm leading-relaxed text-violet-950">
                      {currentQuestion.hint}
                    </div>
                  )}
                </div>
              )}

              {/* Answer Options */}
              <div className="grid grid-cols-1 gap-2.5">
                {(Array.isArray(currentQuestion.options) ? currentQuestion.options : []).map(
                  (option, optIdx) => {
                  const isSelected = selectedOption === optIdx;
                  const isCorrectOpt = currentQuestion.correctIndex === optIdx;

                  let optionStyle =
                    'border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:bg-blue-50/40';
                  let badgeStyle = 'border-slate-300 bg-slate-50 text-slate-700';

                  if (!submitted && isSelected) {
                    optionStyle =
                      'border-blue-600 bg-blue-50/70 text-blue-950 ring-1 ring-blue-600';
                    badgeStyle = 'border-blue-600 bg-blue-600 text-white';
                  } else if (submitted && isCorrectOpt) {
                    optionStyle = 'border-emerald-500 bg-emerald-50/70 text-emerald-950';
                    badgeStyle = 'border-emerald-600 bg-emerald-600 text-white';
                  } else if (submitted && isSelected && !isCorrectOpt) {
                    optionStyle = 'border-rose-400 bg-rose-50/70 text-rose-950';
                    badgeStyle = 'border-rose-600 bg-rose-600 text-white';
                  }

                  return (
                    <button
                      key={optIdx}
                      type="button"
                      disabled={submitted || loadingQuestion}
                      onClick={() => setSelectedOption(optIdx)}
                      aria-pressed={isSelected}
                      className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-start text-sm font-medium transition-colors sm:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${optionStyle}`}
                    >
                      <div className="flex items-center gap-3">
                        <span
                          dir="ltr"
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-semibold ${badgeStyle}`}
                        >
                          {OPTION_LETTERS[optIdx] ?? optIdx + 1}
                        </span>
                        <span>{option}</span>
                      </div>

                      {submitted && isCorrectOpt && (
                        <span
                          dir="ltr"
                          className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-700"
                        >
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          <span>Correct</span>
                        </span>
                      )}

                      {submitted && isSelected && !isCorrectOpt && (
                        <span
                          dir="ltr"
                          className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-rose-700"
                        >
                          <XCircle className="h-4 w-4" aria-hidden="true" />
                          <span>Your Choice</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Explanation & Next Step */}
              {submitted ? (
                <div className="space-y-4 border-t border-slate-200 pt-5">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm leading-relaxed text-slate-800 sm:text-base">
                    <p className="font-display font-semibold text-slate-900">
                      Step-by-Step Explanation
                    </p>
                    <p className="mt-1.5 whitespace-pre-line">{currentQuestion.explanation}</p>
                  </div>

                  <div
                    dir="ltr"
                    className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center"
                  >
                    <div className="text-xs text-slate-600">
                      {nextTargetPreview && (
                        <span>
                          <span className="font-semibold text-slate-800">Next adaptive step: </span>
                          {nextTargetPreview.conceptName} (Level {nextTargetPreview.difficultyLevel}:{' '}
                          {getDifficultyLabel(nextTargetPreview.difficultyLevel)})
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {loadingQuestion && (
                        <button
                          type="button"
                          onClick={handleCancelFetch}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap shrink-0"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={loadingQuestion}
                        onClick={() => void fetchNextQuestion()}
                        className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
                      >
                        {loadingQuestion ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            <span>Generating Next...</span>
                          </>
                        ) : (
                          <>
                            <span>Next Adaptive Question</span>
                            <ArrowRight className="h-4 w-4" aria-hidden="true" />
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  dir="ltr"
                  className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4"
                >
                  <span className="text-xs text-slate-500">
                    Select an option to check your answer and update concept mastery.
                  </span>
                  <button
                    type="submit"
                    disabled={selectedOption === null || loadingQuestion}
                    className="min-h-[44px] rounded-xl bg-blue-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
                  >
                    Check Answer
                  </button>
                </div>
              )}
            </form>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white px-6 py-16 text-center">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Ready for Adaptive Practice
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Load a difficulty-calibrated question on {resolvedTopic || topic}.
              </p>
              <button
                type="button"
                onClick={() => void fetchNextQuestion()}
                className="mt-5 inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Start Practice</span>
              </button>
            </div>
          )}
        </div>

        {/* Right: Concept Performance & Mastery Tracker */}
        <aside
          aria-label="Concept mastery tracker"
          className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-4"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3.5">
            <div className="flex items-center gap-2">
              <Award className="h-5 w-5 text-violet-600 shrink-0" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-slate-900">
                Concept Mastery
              </h2>
            </div>

            <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setTrackerTab('topic')}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  trackerTab === 'topic'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                This Topic
              </button>
              <button
                type="button"
                onClick={() => setTrackerTab('all')}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  trackerTab === 'all'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All ({masteryRecords.length})
              </button>
            </div>
          </div>

          <div className="mt-4 flex-1 space-y-3 overflow-y-auto max-h-[520px] pr-0.5">
            {trackerTab === 'topic' ? (
              mergedConceptRows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-4 text-center text-xs text-slate-500">
                  <Sparkles className="mx-auto mb-2 h-5 w-5 text-violet-500" aria-hidden="true" />
                  Concepts for this topic will appear here as soon as your first question loads.
                </div>
              ) : (
                mergedConceptRows.map(({ conceptName, description, record }) => {
                  const safeDiff = clampDifficultyLevel(record.difficultyLevel);
                  const diffMeta = DIFFICULTY_META[safeDiff] ?? DIFFICULTY_META[2];
                  const isFocused =
                    pinnedConcept?.toLowerCase() === conceptName.toLowerCase();
                  const isActiveTarget =
                    (currentQuestion?.conceptName || '').toLowerCase() === conceptName.toLowerCase();

                  return (
                    <div
                      key={record.conceptKey}
                      className={`rounded-xl border p-3.5 transition-colors ${
                        isActiveTarget
                          ? 'border-blue-300 bg-blue-50/40'
                          : 'border-slate-200 bg-slate-50/40'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900">
                            {conceptName}
                          </p>
                          {description && (
                            <p className="mt-0.5 text-xs text-slate-500 line-clamp-2">
                              {description}
                            </p>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-xs font-bold text-slate-800 tabular-nums">
                          {record.masteryScore}%
                        </span>
                      </div>

                      {/* Mastery Progress Bar */}
                      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            record.masteryScore >= 75
                              ? 'bg-emerald-500'
                              : record.masteryScore >= 45
                                ? 'bg-blue-600'
                                : 'bg-amber-500'
                          }`}
                          style={{ width: `${record.masteryScore}%` }}
                        />
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 text-slate-600">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${diffMeta.badgeClass}`}
                          >
                            {diffMeta.label}
                          </span>
                          <span className="tabular-nums">
                            {record.attempts > 0
                              ? `${record.correctCount}/${record.attempts}`
                              : 'Not tested'}
                          </span>
                        </div>

                        <button
                          type="button"
                          disabled={loadingQuestion}
                          onClick={() => {
                            const nextPin = isFocused ? undefined : conceptName;
                            setPinnedConcept(nextPin);
                            void fetchNextQuestion({ overridePinned: nextPin });
                          }}
                          className={`font-semibold transition-colors ${
                            isFocused
                              ? 'text-violet-700 hover:underline'
                              : 'text-blue-700 hover:underline'
                          }`}
                        >
                          {isFocused ? 'Focused' : 'Drill'}
                        </button>
                      </div>

                      {Array.isArray(record.recentOutcomes) && record.recentOutcomes.length > 0 && (
                        <div
                          className="mt-2 flex items-center gap-1"
                          aria-label="Recent attempt outcomes"
                        >
                          {record.recentOutcomes.map((ok, idx) => (
                            <span
                              key={idx}
                              title={ok ? 'Correct' : 'Incorrect'}
                              className={`h-1.5 w-3 rounded-full ${
                                ok ? 'bg-emerald-500' : 'bg-rose-400'
                              }`}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )
            ) : masteryRecords.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-4 text-center text-xs text-slate-500">
                Answer practice questions to build your cross-subject concept mastery history.
              </div>
            ) : (
              masteryRecords.map((rec) => {
                const safeRecDiff = clampDifficultyLevel(rec.difficultyLevel);
                const diffMeta = DIFFICULTY_META[safeRecDiff] ?? DIFFICULTY_META[2];
                return (
                  <div
                    key={rec.conceptKey}
                    className="rounded-xl border border-slate-200 bg-slate-50/40 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {rec.conceptName}
                        </p>
                        <p className="truncate text-xs text-slate-500">{rec.subjectTopic}</p>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-bold text-slate-800 tabular-nums">
                        {rec.masteryScore}%
                      </span>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs text-slate-600">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${diffMeta.badgeClass}`}
                      >
                        {diffMeta.label}
                      </span>
                      <span className="tabular-nums">
                        {rec.correctCount}/{rec.attempts} correct
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Helpful Study Actions */}
          <div className="mt-4 space-y-2 border-t border-slate-100 pt-4">
            {weakestConcept && weakestConcept.masteryScore < 75 && (
              <button
                type="button"
                onClick={() =>
                  onExplainConcept(`${resolvedTopic || topic}: ${weakestConcept.conceptName}`)
                }
                className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/60 px-3 py-2 text-xs font-semibold text-blue-800 transition-colors hover:bg-blue-100"
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  Explain Weakest: {weakestConcept.conceptName}
                </span>
              </button>
            )}

            {topicRecords.length > 0 && (
              <button
                type="button"
                onClick={() => void handleResetTopicProgress()}
                onBlur={() => setConfirmReset(false)}
                className="flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
              >
                {confirmReset ? (
                  <>
                    <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Click again to confirm reset</span>
                  </>
                ) : (
                  <>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reset Topic Progress</span>
                  </>
                )}
              </button>
            )}
          </div>
        </aside>
      </div>

      {/* Progress Overview: D3 Radar Chart Visualizer */}
      <section
        aria-label="Progress Overview radar chart"
        className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-7"
      >
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-5 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display text-xl font-bold tracking-tight text-slate-900">
              Progress Overview
            </h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-slate-500">
              <span className="tabular-nums">
                {topicSummaries.length} {topicSummaries.length === 1 ? 'Topic' : 'Topics'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Avg {overallMasteryAcrossTopics}% Mastery
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {totalAttemptsAcrossTopics} Total {totalAttemptsAcrossTopics === 1 ? 'Attempt' : 'Attempts'}
              </span>
              {effectiveRadarScope === 'concepts' && topicSummaries.length < 3 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Showing sub-concepts in {resolvedTopic || topic} (practice 3+ topics to expand cross-topic polygon)
                  </span>
                </>
              )}
            </p>
          </div>

          <div
            role="group"
            aria-label="Progress Overview scope"
            className="inline-flex self-start rounded-lg bg-slate-100 p-0.5 text-xs font-semibold sm:self-auto"
          >
            <button
              type="button"
              onClick={() => {
                setRadarScopeOverride('topics');
                setSelectedRadarId(null);
              }}
              className={`rounded-md px-3 py-1.5 transition-colors whitespace-nowrap shrink-0 ${
                effectiveRadarScope === 'topics'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Across Topics ({topicRadarItems.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setRadarScopeOverride('concepts');
                setSelectedRadarId(null);
              }}
              className={`rounded-md px-3 py-1.5 transition-colors whitespace-nowrap shrink-0 ${
                effectiveRadarScope === 'concepts'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Topic Concepts ({conceptRadarItems.length})
            </button>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
          {/* Left Stage: D3 Radar Chart */}
          <div className="lg:col-span-7">
            <MasteryRadarChart
              items={activeRadarItems}
              selectedId={activeInspectedRadarItem?.id ?? null}
              onSelect={setSelectedRadarId}
              ariaLabel={
                effectiveRadarScope === 'topics'
                  ? 'Radar chart showing mastery percentage across practiced topics'
                  : `Radar chart showing mastery percentage across concepts in ${resolvedTopic || topic}`
              }
            />
          </div>

          {/* Right Deck: Inspected Axis Details & Topic Breakdown */}
          <div className="space-y-5 lg:col-span-5">
            {activeInspectedRadarItem && (
              <div className="border-b border-slate-200 pb-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-500">
                      {effectiveRadarScope === 'topics' ? 'Selected Topic' : 'Selected Concept'}
                      {activeInspectedRadarItem.isCurrent ? ' · Active' : ''}
                    </p>
                    <h3 className="mt-0.5 truncate font-display text-lg font-bold text-slate-900">
                      {activeInspectedRadarItem.label}
                    </h3>
                    {activeInspectedRadarItem.subtitle && (
                      <p className="mt-0.5 text-xs text-slate-500">
                        {activeInspectedRadarItem.subtitle}
                      </p>
                    )}
                  </div>

                  <span className="shrink-0 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {activeInspectedRadarItem.masteryScore}%
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                  <span className="font-semibold text-slate-800">
                    Level {activeInspectedRadarItem.difficultyLevel}/4 ·{' '}
                    {getDifficultyLabel(activeInspectedRadarItem.difficultyLevel)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {activeInspectedRadarItem.attempts > 0
                      ? `${activeInspectedRadarItem.correctCount}/${activeInspectedRadarItem.attempts} correct (${Math.round(
                          (activeInspectedRadarItem.correctCount / activeInspectedRadarItem.attempts) *
                            100
                        )}%)`
                      : 'No attempts recorded yet'}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {effectiveRadarScope === 'topics' &&
                    onSwitchTopic &&
                    !activeInspectedRadarItem.isCurrent && (
                      <button
                        type="button"
                        onClick={() => onSwitchTopic(activeInspectedRadarItem.label)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap"
                      >
                        <span>Practice This Topic</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}

                  {effectiveRadarScope === 'concepts' && (
                    <button
                      type="button"
                      disabled={loadingQuestion}
                      onClick={() => {
                        setPinnedConcept(activeInspectedRadarItem.label);
                        void fetchNextQuestion({ overridePinned: activeInspectedRadarItem.label });
                      }}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Target className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Drill This Concept</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      onExplainConcept(
                        effectiveRadarScope === 'topics'
                          ? activeInspectedRadarItem.label
                          : `${resolvedTopic || topic}: ${activeInspectedRadarItem.label}`
                      )
                    }
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 whitespace-nowrap"
                  >
                    <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Explain</span>
                  </button>
                </div>
              </div>
            )}

            {/* Topic / Concept Breakdown List */}
            <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto pr-1">
              {activeRadarItems.map((item) => {
                const isSelected = activeInspectedRadarItem?.id === item.id;
                const tierBarClass =
                  item.masteryScore >= 75
                    ? 'bg-emerald-600'
                    : item.masteryScore >= 45
                      ? 'bg-blue-600'
                      : 'bg-amber-600';

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedRadarId(item.id)}
                    className={`w-full py-2.5 px-2 text-left transition-colors rounded-lg ${
                      isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate text-sm font-semibold text-slate-800">
                        {item.label}
                      </span>
                      <span className="shrink-0 font-mono text-xs font-bold text-slate-900 tabular-nums">
                        {item.masteryScore}%
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-3">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${tierBarClass}`}
                          style={{ width: `${item.masteryScore}%` }}
                        />
                      </div>
                      <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">
                        {item.attempts > 0 ? `${item.correctCount}/${item.attempts}` : 'Baseline'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>
    </section>
  );
};
