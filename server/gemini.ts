import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { Content, Part } from '@google/genai';
import { verifyMathSolution, type VerificationSpec } from './mathVerifier.ts';
import type {
  AdaptiveNextResponse,
  ChatApiMessage,
  ConceptInfo,
  DifficultyLabel,
  DifficultyLevel,
  ExplainResponse,
  LanguageCode,
  LearningModeId,
  QuizResponse,
  SmartNotesResponse,
  SolveResponse,
} from '../src/types/study.ts';

const PRESET_LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  hi: 'Hindi (हिन्दी, written in Devanagari script)',
  es: 'Spanish (Español)',
  fr: 'French (Français)',
  ar: 'Arabic (العربية, written in clear Modern Standard Arabic)',
  zh: 'Chinese (中文)',
  bn: 'Bengali (বাংলা)',
  pt: 'Portuguese (Português)',
  ta: 'Tamil (தமிழ்)',
  ja: 'Japanese (日本語)',
  sw: 'Swahili (Kiswahili)',
};

const LEARNING_MODE_GUIDANCE: Record<LearningModeId, string> = {
  new: "Explain Like I'm New: Use warm, crystal-clear everyday language, relatable analogies, and avoid unnecessary academic jargon. If a technical term must be introduced, explain it immediately in simple terms.",
  revision:
    'Exam Revision Mode: Prioritize high-yield concepts, crisp definitions, cause-and-effect links, distinctions that commonly appear on exams, and concise memorizable points.',
  'step-by-step':
    'Step-by-Step Mode: Structure every idea as a logical, sequential progression where each step builds cleanly upon the previous one from foundational premise to complete understanding.',
  adaptive:
    'Adaptive Practice Mode: Emphasize diagnostic clarity, break the topic into distinct sub-concepts, reinforce foundational prerequisites where gaps appear, and calibrate rigor smoothly from basic intuition to mastery challenges.',
};

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const error = new Error(
      'Gemini API key is not configured. Please add GEMINI_API_KEY in the Settings > Secrets panel.'
    );
    (error as Error & { statusCode?: number }).statusCode = 500;
    throw error;
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function withRetry<T>(operation: () => Promise<T>, maxRetries = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (err: unknown) {
      lastError = err;
      const message = err instanceof Error ? err.message : String(err);
      const isTransient =
        message.includes('503') ||
        message.includes('500') ||
        message.includes('UNAVAILABLE') ||
        message.includes('ETIMEDOUT') ||
        message.includes('ECONNRESET');

      if (!isTransient || attempt === maxRetries) {
        throw err;
      }

      const delayMs = 600 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export function formatGeminiError(err: unknown): { status: number; message: string } {
  if (err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number') {
    return {
      status: err.statusCode,
      message: err instanceof Error ? err.message : 'Server configuration error.',
    };
  }

  const rawMessage = err instanceof Error ? err.message : String(err);
  console.error('[StudyMate AI Gemini Error]', rawMessage);

  let parsedDetail = rawMessage;
  try {
    const jsonMatch = rawMessage.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        parsedDetail = parsed.error.message;
      }
    }
  } catch {
    // Keep rawMessage
  }

  if (
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('403')
  ) {
    return {
      status: 403,
      message:
        'Your Gemini API key could not be verified. Please check your key in the Settings > Secrets panel.',
    };
  }

  if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
    return {
      status: 429,
      message: `Rate limit reached for the AI service (${parsedDetail}). Please wait a moment and try again, or select a billing-enabled API key in Settings > Secrets.`,
    };
  }

  if (rawMessage.includes('NOT_FOUND') || rawMessage.includes('404')) {
    return {
      status: 404,
      message: 'The selected AI model could not be reached. Please try again shortly.',
    };
  }

  if (
    rawMessage.includes('UNAVAILABLE') ||
    rawMessage.includes('503') ||
    rawMessage.toLowerCase().includes('high demand')
  ) {
    return {
      status: 503,
      message:
        'The AI service is temporarily busy. Please try again in a few seconds.',
    };
  }

  return {
    status: 500,
    message: parsedDetail || 'Unable to generate study content right now. Please try again.',
  };
}

const GENERAL_PEDAGOGY_GUIDANCE = [
  'You can teach and solve ANY valid academic, technical, scientific, mathematical, humanities, or practical educational subject, topic, question, or concept (including Computer Organization & Architecture / COA, Logical Reasoning, Mathematics, Physics, Chemistry, Programming, AI/ML, History, Literature, Economics, etc.).',
  'If the input is a question or specific problem in the student’s own words, directly answer or solve it and explain the underlying principles.',
  'If the input includes common academic abbreviations (such as COA, OOP, DBMS, CPU, ALU), expand and clarify them clearly.',
  'If the topic is complex or multi-layered, always start from the basic foundational concepts first before progressing smoothly into intermediate and advanced details.',
  'When teaching programming or technical topics, include clean, short, readable code or formula examples where helpful.',
].join(' ');

function buildLanguageInstruction(language: LanguageCode, isChat = false): string {
  const cleaned = language.trim();
  const isAuto = !cleaned || cleaned.toLowerCase() === 'auto';

  const honestyRule =
    'HONESTY & LIMITATION RULE: Never claim fluency or pretend to understand a language, dialect, or script if you cannot reliably interpret it. If the text is in a rare language/dialect you cannot reliably understand, politely explain this limitation (in that language if possible, otherwise in simple clear language) and ask the student to rephrase or provide a bit more context.';

  if (isAuto) {
    return [
      'WORLDWIDE LANGUAGE AUTO-DETECTION (CRITICAL):',
      isChat
        ? "Automatically detect the language, regional language, dialect, transliteration (such as Hinglish, Arabizi, Tanglish, Roman Urdu/Hindi/Bengali/Nepali, etc.), or mixed-language style of the student's LATEST message (or uploaded image if no text was typed)."
        : 'Automatically detect the language, regional language, dialect, transliteration (such as Hinglish, Arabizi, Tanglish, Roman Urdu/Hindi/Bengali/Nepali, etc.), or mixed-language style of the student’s input (or uploaded image if no text was typed).',
      'Respond EVERY field strictly in that exact same detected language, script, dialect, or mixed-language style.',
      isChat
        ? 'If the student switches to a different language in a follow-up message, immediately switch your response language to match their latest message.'
        : '',
      'Understand informal phrasing, regional expressions, transliterated text, and code-mixed messages wherever possible. Keep standard programming syntax, mathematical symbols, and chemical/physical formulas readable.',
      honestyRule,
    ]
      .filter(Boolean)
      .join(' ');
  }

  const targetLanguage = PRESET_LANGUAGE_LABELS[cleaned.toLowerCase()] ?? cleaned;
  return [
    `LANGUAGE INSTRUCTION: Write EVERY field of your response in ${targetLanguage}.`,
    isChat
      ? `However, if the student's latest message clearly switches to a different language, dialect, or mixed-language style (such as Hinglish or another native tongue), switch and reply in the language of their latest message.`
      : `If the student's input itself is written in a different language or mixed/transliterated style and clearly expects an answer in their native wording, respect the student's language naturally while keeping explanations clear.`,
    'Keep standard programming syntax, mathematical symbols, or well-known acronyms intact where appropriate.',
    honestyRule,
  ].join(' ');
}

function parseJsonSafely<T>(rawText: string): T {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(unfenced) as T;
}

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';

async function generateContentWithFallback(
  ai: GoogleGenAI,
  contents: string | Content | Content[],
  config: {
    systemInstruction: string;
    responseMimeType?: string;
    responseSchema?: Record<string, unknown>;
  },
  thinkingLevel: ThinkingLevel = ThinkingLevel.LOW
) {
  const isRetryableModelFallback = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : String(err);
    return (
      msg.includes('RESOURCE_EXHAUSTED') ||
      msg.includes('429') ||
      msg.includes('UNAVAILABLE') ||
      msg.includes('503') ||
      msg.toLowerCase().includes('high demand')
    );
  };

  try {
    return await withRetry(() =>
      ai.models.generateContent({
        model: PRIMARY_MODEL,
        contents,
        config: {
          ...config,
          thinkingConfig: { thinkingLevel },
        },
      })
    );
  } catch (err: unknown) {
    if (!isRetryableModelFallback(err)) {
      throw err;
    }

    return await withRetry(() =>
      ai.models.generateContent({
        model: FALLBACK_MODEL,
        contents,
        config,
      })
    );
  }
}

export async function generateExplanation(
  topic: string,
  language: LanguageCode,
  learningMode: LearningModeId
): Promise<ExplainResponse> {
  const ai = getClient();
  const langInstruction = buildLanguageInstruction(language);
  const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];

  const response = await generateContentWithFallback(
    ai,
    `Student input (topic, concept, or question): "${topic}"\n\nTeach this clearly and thoroughly for a student.`,
    {
      systemInstruction: [
        'You are StudyMate AI, a general-purpose, expert multilingual tutor.',
        GENERAL_PEDAGOGY_GUIDANCE,
        langInstruction,
        modeGuidance,
        'Break difficult concepts into 4 to 6 clear, progressive steps starting from fundamentals and moving toward deeper concepts. Include a concrete, relatable real-world example and 3 to 4 crisp takeaways.',
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: {
            type: Type.STRING,
            description: 'Human-readable name of the detected/used response language (e.g., "English", "हिन्दी", "Hinglish", "Español", "தமிழ்").',
          },
          title: { type: Type.STRING, description: 'Clear topic title in the target language.' },
          summary: {
            type: Type.STRING,
            description: 'A 2-3 sentence intuitive overview of the topic or direct answer to the question.',
          },
          coreExplanation: {
            type: Type.STRING,
            description:
              'A clear, student-friendly explanation starting from basic concepts and building up to advanced ideas, tailored to the chosen learning mode.',
          },
          realWorldExample: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              scenario: {
                type: Type.STRING,
                description: 'A concrete everyday or practical scenario illustrating the concept.',
              },
              connection: {
                type: Type.STRING,
                description: 'How this scenario directly demonstrates the core idea.',
              },
            },
            required: ['title', 'scenario', 'connection'],
          },
          steps: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                stepNumber: { type: Type.INTEGER },
                heading: { type: Type.STRING },
                detail: { type: Type.STRING },
              },
              required: ['stepNumber', 'heading', 'detail'],
            },
          },
          keyTakeaways: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: [
          'title',
          'summary',
          'coreExplanation',
          'realWorldExample',
          'steps',
          'keyTakeaways',
        ],
      },
    }
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('The AI returned an empty explanation. Please try again.');
  }

  return parseJsonSafely<ExplainResponse>(rawText);
}

interface RawSolvePayload extends SolveResponse {
  verificationSpec?: VerificationSpec;
}

const SOLVE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isReadable: {
      type: Type.BOOLEAN,
      description:
        'True if the question from text or image could be read; false if the image is blurry, blank, or contains no readable question.',
    },
    isAmbiguous: {
      type: Type.BOOLEAN,
      description:
        'True if essential values, equations, conditions, or parts of an uploaded image are missing or ambiguous so the question cannot be solved without guessing.',
    },
    clarificationQuestion: {
      type: Type.STRING,
      description:
        'If isAmbiguous is true, ask a concise, specific question in the target language requesting the missing or unclear information.',
    },
    errorReason: {
      type: Type.STRING,
      description: 'If isReadable is false, a clear explanation of why the image could not be solved.',
    },
    detectedLanguage: {
      type: Type.STRING,
      description: 'Human-readable name of the detected/used response language (e.g., "English", "Hinglish", "Español", "العربية").',
    },
    detectedQuestion: {
      type: Type.STRING,
      description:
        'The exact question extracted from the image (preserving all symbols, signs, fractions, powers, and conditions) or restated cleanly from text.',
    },
    givenInfo: {
      type: Type.STRING,
      description:
        'Relevant given values, constraints, units, and what the question is asking us to find.',
    },
    subjectArea: {
      type: Type.STRING,
      description:
        'Subject area in the target language (e.g., Algebra, Calculus, Probability, Linear Algebra, Physics, Python, COA).',
    },
    methodSummary: {
      type: Type.STRING,
      description:
        'Beginner-friendly explanation of the overall method, concepts, and formulas used before diving into the steps.',
    },
    steps: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepNumber: { type: Type.INTEGER },
          stage: {
            type: Type.STRING,
            description:
              'Optional section/stage name for grouping lengthy solutions (e.g., "Stage 1: Setup & Substitution").',
          },
          title: { type: Type.STRING },
          work: {
            type: Type.STRING,
            description:
              'Readable line-by-line math equations, substitutions, intermediate arithmetic, logical trace, or code for this step.',
          },
          explanation: {
            type: Type.STRING,
            description:
              'Simple-language explanation of WHY this step is performed, the formula/rule used, and how values are substituted.',
          },
        },
        required: ['stepNumber', 'title', 'work', 'explanation'],
      },
    },
    finalAnswer: {
      type: Type.STRING,
      description: 'The clear, exact final answer or computed result with units if applicable.',
    },
    verificationTip: {
      type: Type.STRING,
      description:
        'A concrete explanation showing how to double-check or verify the final answer.',
    },
    keyConceptLearned: {
      type: Type.STRING,
      description:
        'A brief, clear takeaway explaining the main concept or principle learned from this problem.',
    },
    verificationSpec: {
      type: Type.OBJECT,
      description:
        'Structured machine-checkable math specification in standard mathjs syntax (* for multiplication, / for division, ^ for exponent, [[a,b],[c,d]] for matrices) so an independent calculator can verify the work.',
      properties: {
        problemType: {
          type: Type.STRING,
          description: 'One of: arithmetic, equation, matrix, probability, calculus, general',
        },
        expressionToEvaluate: {
          type: Type.STRING,
          description:
            'Exact mathjs expression for the calculation (e.g., "3/4 + 5/8", "[[1,2],[3,4]] * [[5,6],[7,8]]", "(0.6 * 0.03) / (0.6 * 0.03 + 0.4 * 0.05)").',
        },
        expectedNumericOrMatrixResult: {
          type: Type.STRING,
          description:
            'ONLY a pure mathjs literal with NO text, NO units, NO parenthetical notes (e.g., "11/8", "[[19,22],[43,50]]", "9/19").',
        },
        equationLhs: {
          type: Type.STRING,
          description: 'Left-hand side of the original equation in mathjs syntax (e.g., "2*x + 5").',
        },
        equationRhs: {
          type: Type.STRING,
          description: 'Right-hand side of the original equation in mathjs syntax (e.g., "17").',
        },
        variableName: {
          type: Type.STRING,
          description: 'Single variable name solved for (e.g., "x").',
        },
        candidateSolutions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'ONLY pure mathjs numbers/fractions with NO variable names or prose (e.g., ["6"] or ["1/2", "2"]).',
        },
        intermediateChecks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING },
              expression: { type: Type.STRING },
              claimedValue: { type: Type.STRING },
            },
            required: ['label', 'expression', 'claimedValue'],
          },
        },
        derivativeCheck: {
          type: Type.OBJECT,
          properties: {
            originalExpr: { type: Type.STRING },
            variable: { type: Type.STRING },
            claimedDerivative: { type: Type.STRING },
          },
          required: ['originalExpr', 'variable', 'claimedDerivative'],
        },
      },
      required: ['problemType'],
    },
  },
  required: [
    'isReadable',
    'isAmbiguous',
    'detectedQuestion',
    'givenInfo',
    'subjectArea',
    'methodSummary',
    'steps',
    'finalAnswer',
    'verificationTip',
    'keyConceptLearned',
    'verificationSpec',
  ],
};

function buildSolveSystemInstruction(
  langInstruction: string,
  modeGuidance: string
): string {
  return [
    'You are StudyMate AI, a patient, rigorous, high-quality multilingual tutor who helps students genuinely understand how and why an answer is obtained.',
    GENERAL_PEDAGOGY_GUIDANCE,
    langInstruction,
    modeGuidance,
    'DETAILED TUTOR & ACCURACY RULES:',
    '1. Parse the entire question carefully. Preserve all mathematical symbols, signs, exponents, fractions, matrix brackets, and conditions. If reading an image, transcribe the exact question faithfully in `detectedQuestion`.',
    '2. NEVER invent missing numbers, dimensions, or assumptions. If the question is missing essential information or part of an uploaded image is too unclear/cropped to be certain, set `isAmbiguous` to true and explain what needs clarification in `clarificationQuestion`. If an image is blank or unreadable, set `isReadable` to false and explain in `errorReason`.',
    '3. Explain in a beginner-friendly manner and introduce any formula or rule when it first appears.',
    '4. Use AS MANY STEPS AS NECESSARY — NEVER cap steps and NEVER bundle multiple separate calculations into one step. Each item in `steps` must represent ONE atomic calculation or transformation.',
    '5. For lengthy or multi-part problems, group steps using `stage`. For every important step, show exact work in `work` and explain WHY it is done, the formula used, and how values are substituted in `explanation`.',
    '6. Actually SOLVE the problem completely. Double-check every sign, fraction, matrix row-by-column dot product, and probability denominator before finalizing.',
    '7. Populate `verificationSpec` accurately in standard `mathjs` syntax (`*`, `/`, `^`, `[[a,b],[c,d]]`) so our independent deterministic calculator can verify your result and intermediate steps. For equations, always include `equationLhs`, `equationRhs`, `variableName`, and all `candidateSolutions`. For arithmetic/matrices/probability, always include `expressionToEvaluate`, `expectedNumericOrMatrixResult`, and `intermediateChecks`.',
    '8. At the end, clearly provide: `finalAnswer`, `verificationTip`, and `keyConceptLearned`.',
  ].join(' ');
}

export async function solveQuestion(
  questionText: string,
  image: { mimeType: 'image/png' | 'image/jpeg'; data: string } | undefined,
  language: LanguageCode,
  learningMode: LearningModeId
): Promise<SolveResponse> {
  const ai = getClient();
  const langInstruction = buildLanguageInstruction(language);
  const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];
  const systemInstruction = buildSolveSystemInstruction(langInstruction, modeGuidance);

  const parts: Part[] = [];
  if (image) {
    parts.push({
      inlineData: {
        mimeType: image.mimeType,
        data: image.data,
      },
    });
  }

  const textPrompt = image
    ? questionText
      ? `Read the entire question or problem from the uploaded image carefully (preserving all symbols, numbers, signs, and conditions), following these extra student instructions: "${questionText}". If anything is unclear or missing, ask for clarification instead of guessing; otherwise solve it completely step by step.`
      : 'Read the entire question or problem from the uploaded image carefully (preserving all symbols, numbers, signs, and conditions). If anything is unclear or missing, ask for clarification instead of guessing; otherwise solve it completely step by step.'
    : `Read this entire student question or problem carefully. Do not invent missing values. If it is ambiguous, ask for clarification; otherwise teach and solve it completely step by step:\n"${questionText}"`;

  parts.push({ text: textPrompt });

  const response = await generateContentWithFallback(
    ai,
    { role: 'user', parts },
    {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: SOLVE_RESPONSE_SCHEMA,
    },
    ThinkingLevel.MEDIUM
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('The AI returned an empty solution. Please try again.');
  }

  let parsed = parseJsonSafely<RawSolvePayload>(rawText);

  if (!parsed.isReadable || parsed.isAmbiguous) {
    const { verificationSpec: _ignored, ...cleanPayload } = parsed;
    return {
      ...cleanPayload,
      verificationStatus: 'unverified',
      verificationDetails: parsed.isAmbiguous
        ? 'Question requires clarification before solving.'
        : 'Image could not be read reliably.',
    };
  }

  // Independent deterministic verification via mathjs
  let verification = verifyMathSolution(
    parsed.detectedQuestion || questionText,
    parsed.verificationSpec,
    parsed.finalAnswer
  );

  // Automatic correction pass if deterministic verification detects an error
  if (verification.status === 'failed') {
    const repairPrompt = [
      `Original student input: "${questionText || parsed.detectedQuestion}"`,
      `Your previous answer was: "${parsed.finalAnswer}"`,
      `Independent deterministic calculation check FAILED with these exact errors:`,
      ...verification.discrepancies.map((d) => `- ${d}`),
      verification.computedResult
        ? `Deterministic mathjs evaluation produced: ${verification.computedResult}`
        : '',
      'Carefully re-solve the entire problem from scratch, fix every flawed intermediate calculation and final answer, explain every step clearly, and output a corrected JSON solution and `verificationSpec`.',
    ]
      .filter(Boolean)
      .join('\n');

    const repairParts: Part[] = [];
    if (image) {
      repairParts.push({
        inlineData: {
          mimeType: image.mimeType,
          data: image.data,
        },
      });
    }
    repairParts.push({ text: repairPrompt });

    try {
      const repairResponse = await generateContentWithFallback(
        ai,
        { role: 'user', parts: repairParts },
        {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: SOLVE_RESPONSE_SCHEMA,
        },
        ThinkingLevel.MEDIUM
      );

      const repairRaw = (repairResponse.text ?? '').trim();
      if (repairRaw) {
        parsed = parseJsonSafely<RawSolvePayload>(repairRaw);
        verification = verifyMathSolution(
          parsed.detectedQuestion || questionText,
          parsed.verificationSpec,
          parsed.finalAnswer
        );
      }
    } catch {
      // Keep original parsed response and report honest failed verification status
    }
  }

  const { verificationSpec: _ignored, ...cleanResponse } = parsed;
  return {
    ...cleanResponse,
    verificationStatus: verification.status,
    verificationDetails: verification.details,
    verifiedComputedResult: verification.computedResult,
  };
}

export async function generateSmartNotes(
  topic: string,
  language: LanguageCode,
  learningMode: LearningModeId
): Promise<SmartNotesResponse> {
  const ai = getClient();
  const langInstruction = buildLanguageInstruction(language);
  const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];

  const response = await generateContentWithFallback(
    ai,
    `Student input (topic, concept, or question): "${topic}"\n\nCreate structured, easy-to-revise smart study notes covering fundamentals through key advanced points.`,
    {
      systemInstruction: [
        'You are StudyMate AI, a general-purpose multilingual academic study coach.',
        GENERAL_PEDAGOGY_GUIDANCE,
        langInstruction,
        modeGuidance,
        'Produce well-organized revision notes with 3 to 4 structured sections progressing from core foundations to deeper concepts (each with a heading, brief summary, 3 to 5 crisp bullet points, and a concrete example or code/formula snippet), 4 to 6 key definitions, and a 3 to 5 item quick review checklist.',
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: {
            type: Type.STRING,
            description: 'Human-readable name of the detected/used response language.',
          },
          topicTitle: { type: Type.STRING },
          overview: { type: Type.STRING },
          sections: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                heading: { type: Type.STRING },
                summary: { type: Type.STRING },
                bullets: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                example: { type: Type.STRING },
              },
              required: ['heading', 'summary', 'bullets', 'example'],
            },
          },
          keyDefinitions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                term: { type: Type.STRING },
                definition: { type: Type.STRING },
              },
              required: ['term', 'definition'],
            },
          },
          quickReviewChecklist: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['topicTitle', 'overview', 'sections', 'keyDefinitions', 'quickReviewChecklist'],
      },
    }
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('The AI returned empty notes. Please try again.');
  }

  return parseJsonSafely<SmartNotesResponse>(rawText);
}

export async function generateQuiz(
  topic: string,
  language: LanguageCode,
  learningMode: LearningModeId
): Promise<QuizResponse> {
  const ai = getClient();
  const langInstruction = buildLanguageInstruction(language);
  const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];

  const response = await generateContentWithFallback(
    ai,
    `Student input (topic, concept, or question): "${topic}"\n\nGenerate a 5-question multiple-choice quiz testing both foundational understanding and applied reasoning on this subject.`,
    {
      systemInstruction: [
        'You are StudyMate AI, a general-purpose educational assessment designer.',
        GENERAL_PEDAGOGY_GUIDANCE,
        langInstruction,
        modeGuidance,
        'Create EXACTLY 5 multiple-choice questions progressing from foundational recall to conceptual application. Each question MUST have EXACTLY 4 distinct options, a valid 0-based correctIndex (0, 1, 2, or 3), and a clear educational explanation stating why the correct answer is right.',
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: {
            type: Type.STRING,
            description: 'Human-readable name of the detected/used response language.',
          },
          topicTitle: { type: Type.STRING },
          questions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.INTEGER },
                question: { type: Type.STRING },
                options: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                correctIndex: { type: Type.INTEGER },
                explanation: { type: Type.STRING },
              },
              required: ['id', 'question', 'options', 'correctIndex', 'explanation'],
            },
          },
        },
        required: ['topicTitle', 'questions'],
      },
    }
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('The AI returned an empty quiz. Please try again.');
  }

  const parsed = parseJsonSafely<QuizResponse>(rawText);
  const normalizedQuestions = (parsed.questions || []).slice(0, 5).map((q, idx) => ({
    id: idx + 1,
    question: q.question,
    options: (q.options || []).slice(0, 4),
    correctIndex:
      typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < 4
        ? q.correctIndex
        : 0,
    explanation: q.explanation,
  }));

  if (normalizedQuestions.length === 0) {
    throw new Error('Could not generate valid quiz questions. Please try again.');
  }

  return {
    detectedLanguage: parsed.detectedLanguage,
    topicTitle: parsed.topicTitle || topic,
    questions: normalizedQuestions,
  };
}

export async function generateChatReply(
  messages: ChatApiMessage[],
  language: LanguageCode,
  learningMode: LearningModeId
): Promise<string> {
  const ai = getClient();
  const langInstruction = buildLanguageInstruction(language, true);
  const modeGuidance = LEARNING_MODE_GUIDANCE[learningMode];

  const contents: Content[] = messages.map((msg) => {
    const parts: Part[] = [];
    if (msg.image) {
      parts.push({
        inlineData: {
          mimeType: msg.image.mimeType,
          data: msg.image.data,
        },
      });
    }
    const textContent =
      msg.text.trim() ||
      (msg.image ? 'Please read this image and solve or explain what is shown.' : '');
    if (textContent) {
      parts.push({ text: textContent });
    }
    return {
      role: msg.role,
      parts,
    };
  });

  const response = await generateContentWithFallback(
    ai,
    contents,
    {
      systemInstruction: [
        'You are StudyMate AI in interactive Conversational Chat Mode — a patient, high-quality multilingual tutor.',
        GENERAL_PEDAGOGY_GUIDANCE,
        langInstruction,
        modeGuidance,
        'CONVERSATIONAL & TUTORING GUIDELINES:',
        '1. Maintain full context from previous turns in this conversation.',
        '2. FOLLOW-UP RULE (CRITICAL): When the student asks a follow-up question about a specific step, formula, or detail (e.g., "why did we do step 2?", "explain that part more simply", "where did that number come from?"), focus directly on explaining THAT specific step or detail in simpler, beginner-friendly words with concrete intermediate values — do NOT restart the whole solution from Step 1 unless they ask.',
        '3. Allow the student to switch topics naturally at any moment without telling them to start over.',
        '4. SOLVING RULE: Whenever the student presents a math, numerical, calculus, probability, physics, chemistry, COA, logical reasoning, or programming problem (via text or an uploaded image), solve it completely in as many steps as needed (never rushing or capping steps). Show every calculation/substitution, explain WHY each step is done and any formula when it first appears, use readable headings/equations/bullets, and finish with: Final Answer, Verification/Check, and Main Concept Learned. Adjust depth to difficulty.',
      ].join(' '),
    },
    ThinkingLevel.MEDIUM
  );

  const replyText = (response.text ?? '').trim();
  if (!replyText) {
    throw new Error('The AI returned an empty response. Please try again.');
  }

  return replyText;
}

const DIFFICULTY_SPEC: Record<
  DifficultyLevel,
  { label: DifficultyLabel; guidance: string }
> = {
  1: {
    label: 'Foundational',
    guidance:
      'Level 1 (Foundational): Test core definitions, basic recognition, or a direct single-step calculation/example with clear, accessible wording.',
  },
  2: {
    label: 'Intermediate',
    guidance:
      'Level 2 (Intermediate): Test standard conceptual application, cause-and-effect reasoning, or a 2-step problem requiring genuine understanding.',
  },
  3: {
    label: 'Challenging',
    guidance:
      'Level 3 (Challenging): Test multi-step problem solving, edge cases, comparing competing mechanisms, or spotting subtle misconceptions.',
  },
  4: {
    label: 'Mastery',
    guidance:
      'Level 4 (Mastery): Test deep analytical synthesis, non-obvious variations, tricky exam-level scenarios, or multi-concept reasoning.',
  },
};

export interface AdaptiveConceptStatInput {
  conceptName: string;
  masteryScore: number;
  difficultyLevel: number;
  attempts: number;
  correctCount: number;
}

export async function generateAdaptiveQuestion(params: {
  topic: string;
  language: LanguageCode;
  targetDifficulty: DifficultyLevel;
  targetConcept?: string;
  availableConcepts?: ConceptInfo[];
  conceptStats?: AdaptiveConceptStatInput[];
  recentQuestions?: string[];
}): Promise<AdaptiveNextResponse> {
  const ai = getClient();
  const langInstruction = buildLanguageInstruction(params.language);
  const diffSpec = DIFFICULTY_SPEC[params.targetDifficulty];

  const statsSummary =
    params.conceptStats && params.conceptStats.length > 0
      ? params.conceptStats
          .map(
            (s) =>
              `- ${s.conceptName}: mastery=${s.masteryScore}%, difficulty=L${s.difficultyLevel}, attempts=${s.attempts}, correct=${s.correctCount}`
          )
          .join('\n')
      : 'No prior attempts yet — start by identifying 3 to 5 core sub-concepts for this topic.';

  const knownConceptsList =
    params.availableConcepts && params.availableConcepts.length > 0
      ? params.availableConcepts.map((c) => `${c.name} (${c.description})`).join('; ')
      : '';

  const recentList =
    params.recentQuestions && params.recentQuestions.length > 0
      ? params.recentQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')
      : 'None yet.';

  const prompt = [
    `Subject / Topic: "${params.topic}"`,
    params.targetConcept
      ? `Target Concept to test right now: "${params.targetConcept}"`
      : 'Choose the most logical core concept to test first.',
    `Target Difficulty: Level ${params.targetDifficulty}/4 — ${diffSpec.label}`,
    knownConceptsList ? `Existing topic concepts: ${knownConceptsList}` : '',
    `Student performance across concepts:\n${statsSummary}`,
    `Previously asked questions (DO NOT repeat or closely paraphrase these):\n${recentList}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const response = await generateContentWithFallback(
    ai,
    prompt,
    {
      systemInstruction: [
        'You are StudyMate AI in Adaptive Practice Mode — an expert diagnostic tutor who builds custom, difficulty-calibrated practice questions across sub-concepts.',
        GENERAL_PEDAGOGY_GUIDANCE,
        langInstruction,
        diffSpec.guidance,
        'ADAPTIVE PRACTICE RULES:',
        '1. Return `availableConcepts` containing 3 to 5 clear, distinct sub-concepts that cover this topic (if `Existing topic concepts` were provided, preserve those exact concept names unless adding a crucial missing one).',
        '2. The `question` MUST directly assess `Target Concept` (if specified) or one of the `availableConcepts`, and its `conceptName` MUST match one of the names in `availableConcepts`.',
        `3. Calibrate the cognitive rigor strictly to Level ${params.targetDifficulty} (${diffSpec.label}).`,
        '4. Provide EXACTLY 4 distinct, plausible options, and verify carefully that `correctIndex` (0..3) points to the 100% mathematically/factually correct option.',
        '5. Include a helpful `hint` that guides thinking without revealing the answer, and a clear step-by-step `explanation` explaining why the right option is correct and why common mistakes fail.',
        '6. Provide a short 1-sentence `whyThisQuestion` explaining the concept and difficulty focus.',
      ].join(' '),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: {
            type: Type.STRING,
            description: 'Human-readable name of the detected/used response language.',
          },
          subjectTopic: { type: Type.STRING },
          availableConcepts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                description: { type: Type.STRING },
              },
              required: ['name', 'description'],
            },
          },
          question: {
            type: Type.OBJECT,
            properties: {
              conceptName: { type: Type.STRING },
              question: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              correctIndex: { type: Type.INTEGER },
              hint: { type: Type.STRING },
              explanation: { type: Type.STRING },
              whyThisQuestion: { type: Type.STRING },
            },
            required: [
              'conceptName',
              'question',
              'options',
              'correctIndex',
              'hint',
              'explanation',
              'whyThisQuestion',
            ],
          },
        },
        required: ['subjectTopic', 'availableConcepts', 'question'],
      },
    },
    ThinkingLevel.MEDIUM
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('The AI returned an empty adaptive question. Please try again.');
  }

  const parsed = parseJsonSafely<{
    detectedLanguage?: string;
    subjectTopic?: string;
    availableConcepts?: ConceptInfo[];
    question?: {
      conceptName?: string;
      question?: string;
      options?: string[];
      correctIndex?: number;
      hint?: string;
      explanation?: string;
      whyThisQuestion?: string;
    };
  }>(rawText);

  const rawQuestion = parsed.question;
  if (!rawQuestion || !rawQuestion.question || !Array.isArray(rawQuestion.options)) {
    throw new Error('Could not generate a valid adaptive practice question. Please try again.');
  }

  const normalizedConcepts: ConceptInfo[] = (parsed.availableConcepts || [])
    .filter((c) => c && typeof c.name === 'string' && c.name.trim())
    .slice(0, 6)
    .map((c) => ({
      name: c.name.trim().slice(0, 120),
      description: (c.description || '').trim().slice(0, 220),
    }));

  const resolvedConceptName =
    (params.targetConcept && params.targetConcept.trim()) ||
    rawQuestion.conceptName?.trim() ||
    normalizedConcepts[0]?.name ||
    params.topic;

  if (
    !normalizedConcepts.some(
      (c) => c.name.toLowerCase() === resolvedConceptName.toLowerCase()
    )
  ) {
    normalizedConcepts.unshift({
      name: resolvedConceptName.slice(0, 120),
      description: `Core concept within ${params.topic}`,
    });
  }

  const options = rawQuestion.options.slice(0, 4);
  if (options.length < 2) {
    throw new Error('Generated adaptive question did not include enough answer options.');
  }

  const correctIndex =
    typeof rawQuestion.correctIndex === 'number' &&
    rawQuestion.correctIndex >= 0 &&
    rawQuestion.correctIndex < options.length
      ? rawQuestion.correctIndex
      : 0;

  return {
    detectedLanguage: parsed.detectedLanguage,
    subjectTopic: (parsed.subjectTopic || params.topic).trim().slice(0, 160),
    availableConcepts: normalizedConcepts,
    question: {
      id: `aq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      conceptName: resolvedConceptName.slice(0, 120),
      difficultyLevel: params.targetDifficulty,
      difficultyLabel: diffSpec.label,
      question: rawQuestion.question.trim(),
      options,
      correctIndex,
      hint: (rawQuestion.hint || '').trim(),
      explanation: (rawQuestion.explanation || '').trim(),
      whyThisQuestion:
        (rawQuestion.whyThisQuestion || '').trim() ||
        `${diffSpec.label} practice on ${resolvedConceptName}.`,
    },
  };
}
