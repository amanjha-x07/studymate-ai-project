import type {
  ChatApiMessage,
  ChatMessage,
  ComposerMode,
  ImageAttachment,
  LanguageCode,
  LearningModeId,
  StudyFeature,
} from '../types/study.ts';
import { detectStudyIntent } from './intentRouter.ts';
import {
  normalizeTopicInput,
  validateClientStudySubmission,
} from './studyValidation.ts';

export type PrepareMessageEditResult =
  | {
      ok: true;
      editedIndex: number;
      resolvedFeature: StudyFeature;
      cleanTopic: string;
      updatedUserMessage: ChatMessage;
      nextMessages: ChatMessage[];
      nextApiHistory: ChatApiMessage[];
      replacedFirestoreIds: string[];
      image?: ImageAttachment;
    }
  | {
      ok: false;
      error: string;
    };

export function prepareMessageEditTurn(params: {
  messages: ChatMessage[];
  chatApiHistory: ChatApiMessage[];
  messageId: string;
  editedRawText: string;
  language: LanguageCode;
  learningMode: LearningModeId;
}): PrepareMessageEditResult {
  const { messages, chatApiHistory, messageId, editedRawText, language, learningMode } =
    params;

  const editedIndex = messages.findIndex(
    (m) => m.id === messageId && m.role === 'user'
  );
  if (editedIndex === -1) {
    return { ok: false, error: 'Message could not be found to edit.' };
  }

  const targetMsg = messages[editedIndex];
  const editedText = normalizeTopicInput(editedRawText);
  const image = targetMsg.imageAttachment;
  const hasImageInTurn = Boolean(image);
  const priorMessages = messages.slice(0, editedIndex);

  const preservedMode: StudyFeature | undefined =
    targetMsg.featureKind ??
    (targetMsg.composerMode && targetMsg.composerMode !== 'auto'
      ? targetMsg.composerMode
      : undefined);

  const effectiveModeOverride: ComposerMode = preservedMode ?? 'auto';

  const resolvedFeature: StudyFeature = preservedMode
    ? preservedMode
    : detectStudyIntent({
        text: editedText,
        hasImage: hasImageInTurn,
        learningMode,
        hasConversationHistory: priorMessages.length > 0,
        modeOverride: effectiveModeOverride,
      });

  const validation = validateClientStudySubmission({
    feature: resolvedFeature,
    rawText: editedText,
    hasImage: hasImageInTurn,
    language,
    learningMode,
    modeOverride: effectiveModeOverride,
  });

  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const preservedComposerMode: ComposerMode =
    targetMsg.composerMode && targetMsg.composerMode !== 'auto'
      ? targetMsg.composerMode
      : resolvedFeature;

  const updatedUserMessage: ChatMessage = {
    ...targetMsg,
    text: editedText,
    featureKind: resolvedFeature,
    composerMode: preservedComposerMode,
    timestamp: Date.now(),
  };

  const nextMessages = [...priorMessages, updatedUserMessage];

  const priorApiHistory: ChatApiMessage[] = priorMessages.map((msg, idx) => {
    const existingEntry = chatApiHistory[idx];
    const expectedRole = msg.role === 'assistant' ? 'model' : 'user';
    if (existingEntry && existingEntry.role === expectedRole) {
      return existingEntry;
    }
    return {
      role: expectedRole,
      text: msg.text || '[Image Question]',
      ...(msg.imageAttachment
        ? {
            image: {
              mimeType: msg.imageAttachment.mimeType,
              data: msg.imageAttachment.data,
            },
          }
        : {}),
    };
  });

  const nextApiHistory: ChatApiMessage[] = [
    ...priorApiHistory,
    {
      role: 'user',
      text: editedText || '[Image Question]',
      ...(image ? { image: { mimeType: image.mimeType, data: image.data } } : {}),
    },
  ];

  const replacedFirestoreIds = messages
    .slice(editedIndex)
    .map((m) => m.firestoreId)
    .filter((id): id is string => Boolean(id));

  return {
    ok: true,
    editedIndex,
    resolvedFeature,
    cleanTopic: validation.topic,
    updatedUserMessage,
    nextMessages,
    nextApiHistory,
    replacedFirestoreIds,
    image,
  };
}
