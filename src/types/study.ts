export type LanguageCode = string;

export interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
  dir: 'ltr' | 'rtl' | 'auto';
}

export const AUTO_LANGUAGE_CODE = 'auto';

export const SUPPORTED_LANGUAGES: readonly LanguageOption[] = [
  { code: 'auto', name: 'Auto-Detect', nativeName: 'Auto-Detect (Any Language)', dir: 'auto' },
  { code: 'en', name: 'English', nativeName: 'English', dir: 'ltr' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', dir: 'ltr' },
  { code: 'es', name: 'Spanish', nativeName: 'Español', dir: 'ltr' },
  { code: 'fr', name: 'French', nativeName: 'Français', dir: 'ltr' },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية', dir: 'rtl' },
  { code: 'zh', name: 'Chinese', nativeName: '中文', dir: 'ltr' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', dir: 'ltr' },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português', dir: 'ltr' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்', dir: 'ltr' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語', dir: 'ltr' },
  { code: 'sw', name: 'Swahili', nativeName: 'Kiswahili', dir: 'ltr' },
] as const;

const RTL_LANGUAGE_HINTS = [
  'ar',
  'arabic',
  'ur',
  'urdu',
  'fa',
  'persian',
  'farsi',
  'he',
  'hebrew',
  'ps',
  'pashto',
  'sd',
  'sindhi',
  'ku',
  'kurdish',
  'العربية',
  'اردو',
  'فارسی',
  'עברית',
];

export function resolveLanguageOption(codeOrName: string): LanguageOption {
  const cleaned = codeOrName.trim();
  if (!cleaned || cleaned.toLowerCase() === 'auto') {
    return SUPPORTED_LANGUAGES[0];
  }

  const preset = SUPPORTED_LANGUAGES.find(
    (item) =>
      item.code.toLowerCase() === cleaned.toLowerCase() ||
      item.name.toLowerCase() === cleaned.toLowerCase() ||
      item.nativeName.toLowerCase() === cleaned.toLowerCase()
  );
  if (preset) return preset;

  const lower = cleaned.toLowerCase();
  const isRtl = RTL_LANGUAGE_HINTS.some(
    (hint) => lower === hint || lower.includes(hint)
  );

  return {
    code: cleaned,
    name: cleaned,
    nativeName: cleaned,
    dir: isRtl ? 'rtl' : 'auto',
  };
}

export type LearningModeId = 'new' | 'revision' | 'step-by-step' | 'adaptive';

export interface LearningModeOption {
  id: LearningModeId;
  label: string;
  shortDescription: string;
}

export const LEARNING_MODES: readonly LearningModeOption[] = [
  {
    id: 'new',
    label: "Explain Like I'm New",
    shortDescription: 'Everyday analogies, zero jargon, intuitive foundation',
  },
  {
    id: 'revision',
    label: 'Exam Revision Mode',
    shortDescription: 'High-yield takeaways, key terms, and common pitfalls',
  },
  {
    id: 'step-by-step',
    label: 'Step-by-Step Mode',
    shortDescription: 'Methodical sequence building from basics to mastery',
  },
  {
    id: 'adaptive',
    label: 'Adaptive Practice',
    shortDescription: 'Tracks concept mastery and adjusts question difficulty automatically',
  },
] as const;

export type StudyFeature = 'explain' | 'solve' | 'notes' | 'quiz' | 'practice' | 'chat';

export type ComposerMode = 'auto' | StudyFeature;

export type QuotaTier = 'guest' | 'google';

export type FeatureUsageCounts = Record<StudyFeature, number>;

export interface DailyQuotaSummary {
  tier: QuotaTier;
  dateKey: string;
  resetAtUtc: string;
  imageSolvingAllowed: boolean;
  totalLimit: number;
  totalUsed: number;
  totalRemaining: number;
  limits: FeatureUsageCounts;
  used: FeatureUsageCounts;
  remaining: FeatureUsageCounts;
}

export interface ImageAttachment {
  mimeType: 'image/png' | 'image/jpeg';
  data: string;
  previewUrl: string;
  name: string;
}

export interface ExplainStep {
  stepNumber: number;
  heading: string;
  detail: string;
}

export interface RealWorldExample {
  title: string;
  scenario: string;
  connection: string;
}

export interface GlossaryItem {
  term: string;
  definition: string;
  contextExample?: string;
}

export interface ExplainResponse {
  detectedLanguage?: string;
  title: string;
  summary: string;
  coreExplanation: string;
  realWorldExample: RealWorldExample;
  steps: ExplainStep[];
  keyTakeaways: string[];
  glossary?: GlossaryItem[];
  quota?: DailyQuotaSummary;
}

export interface SolveStep {
  stepNumber: number;
  stage?: string;
  title: string;
  work: string;
  explanation: string;
}

export interface SolveResponse {
  isReadable: boolean;
  isAmbiguous?: boolean;
  clarificationQuestion?: string;
  errorReason?: string;
  detectedLanguage?: string;
  detectedQuestion: string;
  givenInfo?: string;
  subjectArea: string;
  methodSummary: string;
  steps: SolveStep[];
  finalAnswer: string;
  verificationTip: string;
  keyConceptLearned?: string;
  verificationStatus?: 'verified' | 'unverified' | 'failed';
  verificationDetails?: string;
  verifiedComputedResult?: string;
  quota?: DailyQuotaSummary;
}

export interface NoteSection {
  heading: string;
  summary: string;
  bullets: string[];
  example: string;
}

export interface KeyDefinition {
  term: string;
  definition: string;
}

export interface SmartNotesResponse {
  detectedLanguage?: string;
  topicTitle: string;
  overview: string;
  sections: NoteSection[];
  keyDefinitions: KeyDefinition[];
  quickReviewChecklist: string[];
  quota?: DailyQuotaSummary;
}

export interface QuizQuestion {
  id: number;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface QuizResponse {
  detectedLanguage?: string;
  topicTitle: string;
  questions: QuizQuestion[];
  quota?: DailyQuotaSummary;
}

export interface ChatMessage {
  id: string;
  firestoreId?: string;
  role: 'user' | 'assistant';
  text: string;
  imagePreviewUrl?: string;
  imageName?: string;
  imageAttachment?: ImageAttachment;
  hasImage?: boolean;
  timestamp: number;
  composerMode?: ComposerMode;
  featureKind?: StudyFeature;
  topicLabel?: string;
  explainData?: ExplainResponse;
  solveData?: SolveResponse;
  notesData?: SmartNotesResponse;
  quizData?: QuizResponse;
}

export interface ChatApiMessage {
  role: 'user' | 'model';
  text: string;
  image?: {
    mimeType: 'image/png' | 'image/jpeg';
    data: string;
  };
}

export interface SavedChatSession {
  id: string;
  ownerId: string;
  title: string;
  language: LanguageCode;
  learningMode: LearningModeId;
  messageCount: number;
  lastMessagePreview: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export type DifficultyLevel = 1 | 2 | 3 | 4;

export type DifficultyLabel =
  | 'Foundational'
  | 'Intermediate'
  | 'Challenging'
  | 'Mastery';

export interface ConceptInfo {
  name: string;
  description: string;
}

export interface ConceptPerformance {
  conceptKey: string;
  conceptName: string;
  subjectTopic: string;
  masteryScore: number;
  difficultyLevel: DifficultyLevel;
  attempts: number;
  correctCount: number;
  streak: number;
  recentOutcomes: boolean[];
  lastAdjustment: 'up' | 'down' | 'steady';
  lastAdjustmentReason: string;
  updatedAtMs: number;
}

export interface AdaptiveQuestionItem {
  id: string;
  conceptName: string;
  difficultyLevel: DifficultyLevel;
  difficultyLabel: DifficultyLabel;
  question: string;
  options: string[];
  correctIndex: number;
  hint: string;
  explanation: string;
  whyThisQuestion: string;
}

export interface AdaptiveNextResponse {
  detectedLanguage?: string;
  subjectTopic: string;
  availableConcepts: ConceptInfo[];
  question: AdaptiveQuestionItem;
  quota?: DailyQuotaSummary;
}
