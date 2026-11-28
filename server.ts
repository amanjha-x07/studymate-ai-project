import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatGeminiError,
  generateAdaptiveQuestion,
  generateChatReply,
  generateExplanation,
  generateQuiz,
  generateSmartNotes,
  solveQuestion,
} from './server/gemini.ts';
import {
  consumeDailyFeatureQuota,
  type DailyQuotaSummary,
  getDailyQuotaSummary,
  QuotaServiceUnavailableError,
} from './server/studyQuota.ts';
import {
  type AuthenticatedStudyRequest,
  createStudyApiSecurityMiddleware,
} from './server/studySecurity.ts';
import type { StudyFeature } from './src/types/study.ts';
import {
  EXPLAIN_QUIZ_VALIDATION_ERROR,
  isPlainObject,
  NOTES_VALIDATION_ERROR,
  normalizeTopicInput,
  parseAdaptiveRequestBody,
  parseChatRequestBody,
  parseConversationHistory,
  parseImagePayload,
  parseLanguageParam,
  parseLearningModeParam,
  parseStudyRequestBody,
  SOLVE_EMPTY_ERROR,
  SOLVE_LENGTH_ERROR,
  STUDY_LIMITS,
} from './server/validation.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseStudyBody(
  req: Request,
  maxTopicLength: number = STUDY_LIMITS.maxExplainTopicLength
) {
  return parseStudyRequestBody(req.body, { maxTopicLength });
}

async function reserveStudyQuotaOrRespond(
  req: Request,
  res: Response,
  feature: StudyFeature
): Promise<DailyQuotaSummary | null> {
  const authUser = (req as AuthenticatedStudyRequest).authUser;
  if (!authUser) {
    res.status(401).json({
      error: 'Authentication required. Please refresh or sign in with Google to use StudyMate AI.',
    });
    return null;
  }

  try {
    const quotaResult = await consumeDailyFeatureQuota(authUser, feature);
    if (!quotaResult.allowed) {
      res.status(429).json({
        error: quotaResult.errorMessage || 'Daily usage limit reached. Please try again tomorrow.',
        quota: quotaResult.summary,
      });
      return null;
    }
    return quotaResult.summary;
  } catch (err: unknown) {
    if (err instanceof QuotaServiceUnavailableError) {
      res.status(err.statusCode).json({ error: err.message });
      return null;
    }
    res.status(503).json({
      error: 'Usage limit verification is temporarily unavailable. Please try again shortly.',
    });
    return null;
  }
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.set('trust proxy', 1);
  app.use('/api/study', createStudyApiSecurityMiddleware());

  const textStudyJsonParser = express.json({ limit: '64kb' });
  const mediaStudyJsonParser = express.json({ limit: '10mb' });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/study/quota', async (req: Request, res: Response) => {
    const authUser = (req as AuthenticatedStudyRequest).authUser;
    if (!authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      const summary = await getDailyQuotaSummary(authUser);
      res.json(summary);
    } catch (err: unknown) {
      if (err instanceof QuotaServiceUnavailableError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(503).json({
        error: 'Unable to load usage limits right now. Please try again shortly.',
      });
    }
  });

  app.post('/api/study/explain', textStudyJsonParser, async (req: Request, res: Response) => {
    const parsed = parseStudyBody(req, STUDY_LIMITS.maxExplainTopicLength);
    if (!parsed) {
      res.status(400).json({
        error: EXPLAIN_QUIZ_VALIDATION_ERROR,
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const historyResult = parseConversationHistory(body.conversationHistory);
    if (!historyResult.ok) {
      res.status(400).json({ error: historyResult.error });
      return;
    }

    const quota = await reserveStudyQuotaOrRespond(req, res, 'explain');
    if (!quota) return;

    try {
      const data = await generateExplanation(
        parsed.topic,
        parsed.language,
        parsed.learningMode,
        historyResult.data
      );
      res.json({ ...data, quota });
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/solve', mediaStudyJsonParser, async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      res.status(400).json({ error: SOLVE_EMPTY_ERROR });
      return;
    }

    const body = req.body;
    const topic = normalizeTopicInput(body.topic);
    const language = parseLanguageParam(body.language);
    const learningMode = parseLearningModeParam(body.learningMode);

    if (!learningMode) {
      res.status(400).json({ error: 'Please select a valid learning mode.' });
      return;
    }

    if (!language) {
      res.status(400).json({ error: 'Please select a valid language.' });
      return;
    }

    if (topic.includes('\u0000') || topic.length > STUDY_LIMITS.maxSolveTopicLength) {
      res.status(400).json({ error: SOLVE_LENGTH_ERROR });
      return;
    }

    const parsedImage = parseImagePayload(body.image);
    if (parsedImage && 'error' in parsedImage) {
      res.status(400).json({ error: parsedImage.error });
      return;
    }

    const authUser = (req as AuthenticatedStudyRequest).authUser;
    if (parsedImage && authUser?.isAnonymous) {
      res.status(403).json({
        error:
          'Image solving requires Google Sign-In. Continue in Guest Mode with typed questions, or sign in with Google to upload photos.',
      });
      return;
    }

    if (!topic && !parsedImage) {
      res.status(400).json({
        error: SOLVE_EMPTY_ERROR,
      });
      return;
    }

    const historyResult = parseConversationHistory(body.conversationHistory);
    if (!historyResult.ok) {
      res.status(400).json({ error: historyResult.error });
      return;
    }

    const quota = await reserveStudyQuotaOrRespond(req, res, 'solve');
    if (!quota) return;

    try {
      const data = await solveQuestion(
        topic,
        parsedImage ? { mimeType: parsedImage.mimeType, data: parsedImage.data } : undefined,
        language,
        learningMode,
        historyResult.data
      );
      if (!data.isReadable) {
        res.status(422).json({
          error:
            data.errorReason ||
            'Could not read a clear question from the uploaded image. Please try a sharper photo or type the question.',
        });
        return;
      }
      res.json({ ...data, quota });
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/notes', textStudyJsonParser, async (req: Request, res: Response) => {
    const parsed = parseStudyBody(req, STUDY_LIMITS.maxNotesTopicLength);
    if (!parsed) {
      res.status(400).json({
        error: NOTES_VALIDATION_ERROR,
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const historyResult = parseConversationHistory(body.conversationHistory);
    if (!historyResult.ok) {
      res.status(400).json({ error: historyResult.error });
      return;
    }

    const quota = await reserveStudyQuotaOrRespond(req, res, 'notes');
    if (!quota) return;

    try {
      const data = await generateSmartNotes(
        parsed.topic,
        parsed.language,
        parsed.learningMode,
        historyResult.data
      );
      res.json({ ...data, quota });
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/quiz', textStudyJsonParser, async (req: Request, res: Response) => {
    const parsed = parseStudyBody(req, STUDY_LIMITS.maxQuizTopicLength);
    if (!parsed) {
      res.status(400).json({
        error: EXPLAIN_QUIZ_VALIDATION_ERROR,
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const historyResult = parseConversationHistory(body.conversationHistory);
    if (!historyResult.ok) {
      res.status(400).json({ error: historyResult.error });
      return;
    }

    const quota = await reserveStudyQuotaOrRespond(req, res, 'quiz');
    if (!quota) return;

    try {
      const data = await generateQuiz(
        parsed.topic,
        parsed.language,
        parsed.learningMode,
        historyResult.data
      );
      res.json({ ...data, quota });
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/adaptive-next', textStudyJsonParser, async (req: Request, res: Response) => {
    const parsed = parseAdaptiveRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const quota = await reserveStudyQuotaOrRespond(req, res, 'practice');
    if (!quota) return;

    try {
      const data = await generateAdaptiveQuestion(parsed.data);
      res.json({ ...data, quota });
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/chat', mediaStudyJsonParser, async (req: Request, res: Response) => {
    const parsed = parseChatRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const authUser = (req as AuthenticatedStudyRequest).authUser;
    if (authUser?.isAnonymous && parsed.data.messages.some((m) => Boolean(m.image))) {
      res.status(403).json({
        error:
          'Image attachments require Google Sign-In. Please sign in with Google to send images in chat.',
      });
      return;
    }

    const quota = await reserveStudyQuotaOrRespond(req, res, 'chat');
    if (!quota) return;

    try {
      const reply = await generateChatReply(
        parsed.data.messages,
        parsed.data.language,
        parsed.data.learningMode
      );
      res.json({ reply, quota });
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Catch JSON parsing / payload-too-large errors cleanly without leaking stack traces or paths
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err || typeof err !== 'object') {
      next();
      return;
    }
    const typed = err as { type?: string; status?: number };
    if (typed.type === 'entity.too.large' || typed.status === 413) {
      res.status(413).json({ error: 'Request payload is too large. Please shorten your input or upload a smaller image.' });
      return;
    }
    if (typed.type === 'entity.parse.failed' || typed.status === 400) {
      res.status(400).json({ error: 'Invalid JSON request payload.' });
      return;
    }
    console.error('[StudyMate AI Server Error]', { status: typed.status ?? 500 });
    res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Application build not found.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`StudyMate AI server listening on port ${port}`);
  });
}

startServer().catch((err: unknown) => {
  console.error('Failed to start StudyMate AI server:', err instanceof Error ? err.name : 'StartupError');
  process.exit(1);
});
