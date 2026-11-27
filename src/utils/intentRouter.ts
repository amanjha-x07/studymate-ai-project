import type { ComposerMode, LearningModeId, StudyFeature } from '../types/study';

export interface IntentDetectionInput {
  text: string;
  hasImage: boolean;
  learningMode: LearningModeId;
  hasConversationHistory: boolean;
  modeOverride?: ComposerMode;
}

const QUIZ_PATTERN =
  /\b(quiz\s+me|make\s+(?:a|an|me\s+a)?\s*quiz|create\s+(?:a\s+)?quiz|generate\s+(?:a\s+)?quiz|mcq\b|multiple[\s-]choice|test\s+me(?:\s+on)?|practice\s+quiz|\d+\s+questions\s+(?:on|about))\b/i;

const NOTES_PATTERN =
  /\b(smart\s*notes|study\s*notes|revision\s*notes|make\s+(?:me\s+)?notes|create\s+(?:me\s+)?notes|generate\s+notes|cheat\s*sheet|study\s*guide|revision\s*sheet|notes\s+(?:on|for|about))\b/i;

const PRACTICE_PATTERN =
  /\b(adaptive\s+practice|start\s+adaptive|adaptive\s+mode|drill\s+me\s+adaptively|adaptive\s+quiz)\b/i;

const GREETING_OR_META_CHAT_PATTERN =
  /^(hi|hello|hey|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|help|who\s+are\s+you|what\s+can\s+you\s+do)[!.?\s]*$/i;

const SOLVE_EXPLICIT_PATTERN =
  /\b(solve|calculate|compute|evaluate|simplify|factor|factorize|differentiate|integrate|derive|find\s+(?:the\s+)?(?:value|roots?|zeros?|x|y|z|n|k|area|volume|perimeter|circumference|velocity|speed|acceleration|distance|displacement|time|force|mass|weight|momentum|work|energy|power|pressure|density|current|voltage|resistance|frequency|wavelength|probability|mean|median|mode|variance|standard\s+deviation|slope|gradient|derivative|integral|limit|sum|product|remainder|quotient|percent|percentage|ratio)|how\s+(?:fast|far|long|much|many|tall|high)|convert\s+\d|what\s+is\s+\d)\b/i;

const MATH_EXPRESSION_PATTERN =
  /(?:[=^√∫∑]|(?:\d|\b[xyz]\b)\s*[-+*/]\s*(?:\d|\b[xyz]\b)|\d+\s*[a-zA-Z]\s*[-+=]|\b(?:sin|cos|tan|log|ln|sqrt)\s*\(|\d+\s*(?:km|m|cm|mm|mi|hr|hrs|hours?|min|sec|s|kg|g|mg|N|J|W|V|A|Hz|mol|L|mL|°C|°F|K|%)\b)/i;

const CODE_TASK_PATTERN =
  /\b(write\s+(?:a\s+)?(?:python|java|c\+\+|c|javascript|typescript|sql|html|css|bash|program|function|script|loop|code)|debug\s+(?:this|my)\s+code|fix\s+(?:this|my)\s+code)\b/i;

const FOLLOW_UP_PATTERN =
  /^(why|how\s+come|wait|but|and|so|what\s+about|can\s+you\s+(?:explain|simplify|clarify|recheck|show|give)|could\s+you|in\s+step\s+\d|step\s+\d|that\s+step|another\s+example|more\s+examples?|simpler|elaborate|tell\s+me\s+more)\b/i;

/**
 * Automatically selects the best StudyMate AI workflow without forcing users
 * to pick a mode manually upfront.
 */
export function detectStudyIntent({
  text,
  hasImage,
  learningMode,
  hasConversationHistory,
  modeOverride,
}: IntentDetectionInput): StudyFeature {
  if (modeOverride && modeOverride !== 'auto') {
    if (hasImage && modeOverride !== 'chat' && modeOverride !== 'solve') {
      return 'solve';
    }
    return modeOverride;
  }

  const trimmed = text.trim();

  if (hasImage) {
    if (!hasConversationHistory || !trimmed || SOLVE_EXPLICIT_PATTERN.test(trimmed)) {
      return 'solve';
    }
    if (NOTES_PATTERN.test(trimmed)) return 'notes';
    if (QUIZ_PATTERN.test(trimmed)) return 'quiz';
    return 'chat';
  }

  if (PRACTICE_PATTERN.test(trimmed)) {
    return 'practice';
  }
  if (QUIZ_PATTERN.test(trimmed)) {
    return 'quiz';
  }
  if (NOTES_PATTERN.test(trimmed)) {
    return 'notes';
  }

  if (learningMode === 'adaptive' && !hasConversationHistory) {
    return 'practice';
  }

  if (GREETING_OR_META_CHAT_PATTERN.test(trimmed) || CODE_TASK_PATTERN.test(trimmed)) {
    return 'chat';
  }

  if (hasConversationHistory) {
    // Inside an ongoing conversation, natural follow-ups stay conversational in /api/study/chat,
    // while brand-new explicit equations or numerical problems still trigger verified Solve.
    if (FOLLOW_UP_PATTERN.test(trimmed)) {
      return 'chat';
    }
    if (SOLVE_EXPLICIT_PATTERN.test(trimmed) || /[=^√∫∑]/.test(trimmed)) {
      return 'solve';
    }
    return 'chat';
  }

  // Fresh conversation: decide between verified Solve vs rich Explain
  if (SOLVE_EXPLICIT_PATTERN.test(trimmed) || MATH_EXPRESSION_PATTERN.test(trimmed)) {
    return 'solve';
  }

  return 'explain';
}

/**
 * Strips wrapper phrases like "quiz me on" or "make smart notes about" so
 * structured endpoints receive a clean subject/topic while preserving full
 * math/physics problems for Solve.
 */
export function extractCleanTopic(text: string, feature: StudyFeature): string {
  const trimmed = text.replace(/\r\n?/g, '\n').trim();
  if (!trimmed || feature === 'solve' || feature === 'chat') {
    return trimmed;
  }

  let cleaned = trimmed;
  if (feature === 'quiz') {
    cleaned = trimmed.replace(
      /^(?:please\s+)?(?:quiz\s+me\s+(?:on|about)?|make\s+(?:a|an|me\s+a)?\s*quiz\s+(?:on|about|for)?|create\s+(?:a\s+)?quiz\s+(?:on|about|for)?|generate\s+(?:a\s+)?quiz\s+(?:on|about|for)?|test\s+me\s+(?:on|about)?|give\s+me\s+(?:a\s+)?(?:\d+\s+)?(?:mcq|quiz|practice\s+questions)\s+(?:on|about|for)?)\s*/i,
      ''
    );
  } else if (feature === 'notes') {
    cleaned = trimmed.replace(
      /^(?:please\s+)?(?:make|create|generate|write|give\s+me)\s+(?:some\s+)?(?:smart\s*|study\s*|revision\s*)?(?:notes|cheat\s*sheet|study\s*guide|revision\s*sheet)\s+(?:on|about|for)?\s*/i,
      ''
    );
  } else if (feature === 'practice') {
    cleaned = trimmed.replace(
      /^(?:please\s+)?(?:start\s+)?(?:adaptive\s+practice|practice\s+mode|drill\s+me\s+adaptively)\s*(?:on|about|for)?\s*/i,
      ''
    );
  }

  return cleaned.trim().replace(/^[:"'\s-]+|[:"'\s]+$/g, '') || trimmed;
}

export function getFeatureDisplayLabel(feature: StudyFeature): string {
  switch (feature) {
    case 'solve':
      return 'Step-by-Step Solve';
    case 'explain':
      return 'Concept Explanation';
    case 'notes':
      return 'Smart Notes';
    case 'quiz':
      return 'Practice Quiz';
    case 'practice':
      return 'Adaptive Practice';
    case 'chat':
    default:
      return 'Study Chat';
  }
}
