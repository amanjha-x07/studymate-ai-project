import { clearGuestConceptMastery } from './adaptiveEngine';
import type {
  ChatApiMessage,
  ChatMessage,
  ComposerMode,
  ConceptPerformance,
  DailyQuotaSummary,
  ImageAttachment,
  SavedChatSession,
  StudyFeature,
} from '../types/study';

export interface AuthTransitionInput {
  prevUid: string | null;
  currentUid: string | null;
  wasGoogle: boolean;
  isGoogleUser: boolean;
  hasPendingGuestMigration: boolean;
  deletionBlocking: boolean;
  isRecoveringGuestSession?: boolean;
}

export type AuthTransitionDecision = 'none' | 'guest-upgrade' | 'reset';

/**
 * Classifies an auth state transition so transient user state is cleared on sign-out
 * and account switches, preserved during initial hydration or same-user renders, and
 * kept intact when upgrading an active guest session to Google or recovering a guest session.
 */
export function classifyAuthTransition(input: AuthTransitionInput): AuthTransitionDecision {
  const {
    prevUid,
    currentUid,
    wasGoogle,
    isGoogleUser,
    hasPendingGuestMigration,
    deletionBlocking,
    isRecoveringGuestSession = false,
  } = input;

  if (prevUid === null) {
    return wasGoogle && !isGoogleUser ? 'reset' : 'none';
  }

  if (prevUid === currentUid) {
    return wasGoogle && !isGoogleUser ? 'reset' : 'none';
  }

  if (isRecoveringGuestSession && currentUid !== null && !wasGoogle && !isGoogleUser && !deletionBlocking) {
    return 'none';
  }

  const keepGuestUpgradeSession = Boolean(
    isGoogleUser && !wasGoogle && hasPendingGuestMigration && !deletionBlocking
  );
  return keepGuestUpgradeSession ? 'guest-upgrade' : 'reset';
}

export interface TransientUserStateSetters {
  setActiveChatId: (value: string | null) => void;
  setSavedChats: (value: SavedChatSession[]) => void;
  setChatsLoading: (value: boolean) => void;
  setLoadingSavedChat: (value: boolean) => void;
  setMessages: (value: ChatMessage[]) => void;
  setChatApiHistory: (value: ChatApiMessage[]) => void;
  setInputText: (value: string) => void;
  setAttachedImage: (value: ImageAttachment | undefined) => void;
  setModeOverride: (value: ComposerMode) => void;
  setLastTopicContext: (value: string) => void;
  setIsSending: (value: boolean) => void;
  setSendingFeature: (value: StudyFeature) => void;
  setRequestError: (value: string | null) => void;
  setComposerError: (value: string | null) => void;
  setPracticeTopic: (value: string | null) => void;
  setPracticeTopicDraft: (value: string) => void;
  setPracticeTopicError: (value: string | null) => void;
  setQuotaSummary: (value: DailyQuotaSummary | null) => void;
  setMasteryRecords: (value: ConceptPerformance[]) => void;
}

export function clearTransientUserState(setters: TransientUserStateSetters): void {
  clearGuestConceptMastery();
  setters.setActiveChatId(null);
  setters.setSavedChats([]);
  setters.setChatsLoading(false);
  setters.setLoadingSavedChat(false);
  setters.setMessages([]);
  setters.setChatApiHistory([]);
  setters.setInputText('');
  setters.setAttachedImage(undefined);
  setters.setModeOverride('auto');
  setters.setLastTopicContext('');
  setters.setIsSending(false);
  setters.setSendingFeature('chat');
  setters.setRequestError(null);
  setters.setComposerError(null);
  setters.setPracticeTopic(null);
  setters.setPracticeTopicDraft('');
  setters.setPracticeTopicError(null);
  setters.setQuotaSummary(null);
  setters.setMasteryRecords([]);
}
