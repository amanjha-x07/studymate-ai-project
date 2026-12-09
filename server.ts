import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ClientRequestAbortedError,
  formatGeminiError,
  generateAdaptiveQuestion,
  generateChatReply,
  generateExplanation,
  generateQuiz,
  generateSmartNotes,
  isClientRequestAbortedError,
  solveQuestion,
} from './server/gemini.ts';
import {
  type DailyQuotaStore,
  getDailyQuotaSummary,
  getDefaultQuotaStore,
  QuotaServiceUnavailableError,
  reserveStudyQuotaSlot,
  StudyQuotaCoordinator,
  type StudyQuotaReservation,
} from './server/studyQuota.ts';
import {
  type AuthenticatedStudyRequest,
  createStudyApiSecurityMiddleware,
} from './server/studySecurity.ts';
import { createStudyProxySafeErrorsMiddleware } from './server/studyProxySafeErrors.ts';
import { createSecurityHeadersMiddleware } from './server/securityHeaders.ts';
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

export interface StudyHandlers {
  generateExplanation: typeof generateExplanation;
  solveQuestion: typeof solveQuestion;
  generateSmartNotes: typeof generateSmartNotes;
  generateQuiz: typeof generateQuiz;
  generateAdaptiveQuestion: typeof generateAdaptiveQuestion;
  generateChatReply: typeof generateChatReply;
}

export interface CreateAppOptions {
  isProd?: boolean;
  distDir?: string;
  studyProxySafeErrorsMiddleware?: RequestHandler;
  studySecurityMiddleware?: RequestHandler;
  quotaStore?: DailyQuotaStore;
  quotaNow?: () => Date;
  quotaCoordinator?: StudyQuotaCoordinator;
  studyHandlers?: Partial<StudyHandlers>;
  frameAncestors?: string[];
}

export async function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const isProd = options.isProd ?? process.env.NODE_ENV === 'production';
  const distDir = options.distDir ?? path.resolve(__dirname, 'dist');
  const quotaStore = options.quotaStore ?? getDefaultQuotaStore();
  const quotaNow = options.quotaNow ?? (() => new Date());
  const quotaCoordinator = options.quotaCoordinator ?? new StudyQuotaCoordinator();
  const handlers: StudyHandlers = {
    generateExplanation: options.studyHandlers?.generateExplanation ?? generateExplanation,
    solveQuestion: options.studyHandlers?.solveQuestion ?? solveQuestion,
    generateSmartNotes: options.studyHandlers?.generateSmartNotes ?? generateSmartNotes,
    generateQuiz: options.studyHandlers?.generateQuiz ?? generateQuiz,
    generateAdaptiveQuestion:
      options.studyHandlers?.generateAdaptiveQuestion ?? generateAdaptiveQuestion,
    generateChatReply: options.studyHandlers?.generateChatReply ?? generateChatReply,
  };

  async function reserveStudyQuotaOrRespond(
    req: Request,
    res: Response,
    feature: StudyFeature
  ): Promise<StudyQuotaReservation | null> {
    const authUser = (req as AuthenticatedStudyRequest).authUser;
    if (!authUser) {
      res.status(401).json({
        error: 'Authentication required. Please refresh or sign in with Google to use StudyMate AI.',
      });
      return null;
    }

    try {
      const reservation = await reserveStudyQuotaSlot(
        authUser,
        feature,
        quotaStore,
        quotaNow,
        quotaCoordinator
      );
      if (!reservation.allowed) {
        res.status(429).json({
          error: reservation.errorMessage || 'Daily usage limit reached. Please try again tomorrow.',
          quota: reservation.summary,
        });
        return null;
      }
      return reservation;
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

  function trackClientAbort(res: Response): {
    signal: AbortSignal;
    cleanup: () => void;
    isAborted: () => boolean;
  } {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded && !controller.signal.aborted) {
        controller.abort(new ClientRequestAbortedError());
      }
    };
    const cleanup = () => {
      res.off('close', onClose);
      res.off('finish', cleanup);
    };
    res.on('close', onClose);
    res.on('finish', cleanup);
    return {
      signal: controller.signal,
      cleanup,
      isAborted: () => controller.signal.aborted || res.destroyed || res.writableEnded,
    };
  }

  function handleAbortedStudyRequest(
    res: Response,
    reservation: StudyQuotaReservation
  ): void {
    reservation.release();
    if (!res.writableEnded && !res.headersSent) {
      res.status(499).json({ error: 'The request was cancelled.' });
    }
  }

  function handleStudyErrorResponse(
    res: Response,
    reservation: StudyQuotaReservation,
    requestAbort: { signal: AbortSignal },
    err: unknown
  ): void {
    if (isClientRequestAbortedError(err) || requestAbort.signal.aborted) {
      handleAbortedStudyRequest(res, reservation);
      return;
    }
    reservation.release();
    if (!res.writableEnded && !res.headersSent) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  }

  async function commitStudyQuotaOrRespond(
    res: Response,
    reservation: StudyQuotaReservation
  ) {
    try {
      const commitResult = await reservation.commit();
      if (!commitResult.allowed) {
        res.status(429).json({
          error: commitResult.errorMessage || 'Daily usage limit reached. Please try again tomorrow.',
          quota: commitResult.summary,
        });
        return null;
      }
      return commitResult.summary;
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

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    createSecurityHeadersMiddleware({
      isProd,
      frameAncestors: options.frameAncestors,
    })
  );
  app.use(
    '/api/study',
    options.studyProxySafeErrorsMiddleware ?? createStudyProxySafeErrorsMiddleware()
  );
  app.use('/api/study', options.studySecurityMiddleware ?? createStudyApiSecurityMiddleware());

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
      const summary = await getDailyQuotaSummary(authUser, quotaStore, quotaNow);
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

    const reservation = await reserveStudyQuotaOrRespond(req, res, 'explain');
    if (!reservation) return;

    const uid = (req as AuthenticatedStudyRequest).authUser?.uid;
    const requestAbort = trackClientAbort(res);
    try {
      const data = await handlers.generateExplanation(
        parsed.topic,
        parsed.language,
        parsed.learningMode,
        historyResult.data,
        uid,
        { abortSignal: requestAbort.signal }
      );
      if (requestAbort.isAborted()) {
        handleAbortedStudyRequest(res, reservation);
        return;
      }
      const quota = await commitStudyQuotaOrRespond(res, reservation);
      if (!quota) return;
      res.json({ ...data, quota });
    } catch (err: unknown) {
      handleStudyErrorResponse(res, reservation, requestAbort, err);
    } finally {
      requestAbort.cleanup();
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

    const reservation = await reserveStudyQuotaOrRespond(req, res, 'solve');
    if (!reservation) return;

    const requestAbort = trackClientAbort(res);
    try {
      const data = await handlers.solveQuestion(
        topic,
        parsedImage ? { mimeType: parsedImage.mimeType, data: parsedImage.data } : undefined,
        language,
        learningMode,
        historyResult.data,
        authUser?.uid,
        { abortSignal: requestAbort.signal }
      );
      if (requestAbort.isAborted()) {
        handleAbortedStudyRequest(res, reservation);
        return;
      }
      if (!data.isReadable) {
        reservation.release();
        res.status(422).json({
          error:
            data.errorReason ||
            'Could not read a clear question from the uploaded image. Please try a sharper photo or type the question.',
        });
        return;
      }
      const quota = await commitStudyQuotaOrRespond(res, reservation);
      if (!quota) return;
      res.json({ ...data, quota });
    } catch (err: unknown) {
      handleStudyErrorResponse(res, reservation, requestAbort, err);
    } finally {
      requestAbort.cleanup();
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

    const reservation = await reserveStudyQuotaOrRespond(req, res, 'notes');
    if (!reservation) return;

    const uid = (req as AuthenticatedStudyRequest).authUser?.uid;
    const requestAbort = trackClientAbort(res);
    try {
      const data = await handlers.generateSmartNotes(
        parsed.topic,
        parsed.language,
        parsed.learningMode,
        historyResult.data,
        uid,
        { abortSignal: requestAbort.signal }
      );
      if (requestAbort.isAborted()) {
        handleAbortedStudyRequest(res, reservation);
        return;
      }
      const quota = await commitStudyQuotaOrRespond(res, reservation);
      if (!quota) return;
      res.json({ ...data, quota });
    } catch (err: unknown) {
      handleStudyErrorResponse(res, reservation, requestAbort, err);
    } finally {
      requestAbort.cleanup();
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

    const reservation = await reserveStudyQuotaOrRespond(req, res, 'quiz');
    if (!reservation) return;

    const uid = (req as AuthenticatedStudyRequest).authUser?.uid;
    const requestAbort = trackClientAbort(res);
    try {
      const data = await handlers.generateQuiz(
        parsed.topic,
        parsed.language,
        parsed.learningMode,
        historyResult.data,
        { abortSignal: requestAbort.signal },
        uid
      );
      if (requestAbort.isAborted()) {
        handleAbortedStudyRequest(res, reservation);
        return;
      }
      const quota = await commitStudyQuotaOrRespond(res, reservation);
      if (!quota) return;
      res.json({ ...data, quota });
    } catch (err: unknown) {
      handleStudyErrorResponse(res, reservation, requestAbort, err);
    } finally {
      requestAbort.cleanup();
    }
  });

  app.post('/api/study/adaptive-next', textStudyJsonParser, async (req: Request, res: Response) => {
    const parsed = parseAdaptiveRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const reservation = await reserveStudyQuotaOrRespond(req, res, 'practice');
    if (!reservation) return;

    const uid = (req as AuthenticatedStudyRequest).authUser?.uid;
    const requestAbort = trackClientAbort(res);
    try {
      const data = await handlers.generateAdaptiveQuestion(
        {
          ...parsed.data,
          userId: uid,
        },
        { abortSignal: requestAbort.signal }
      );
      if (requestAbort.isAborted()) {
        handleAbortedStudyRequest(res, reservation);
        return;
      }
      const quota = await commitStudyQuotaOrRespond(res, reservation);
      if (!quota) return;
      res.json({ ...data, quota });
    } catch (err: unknown) {
      handleStudyErrorResponse(res, reservation, requestAbort, err);
    } finally {
      requestAbort.cleanup();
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

    const reservation = await reserveStudyQuotaOrRespond(req, res, 'chat');
    if (!reservation) return;

    const requestAbort = trackClientAbort(res);
    try {
      const reply = await handlers.generateChatReply(
        parsed.data.messages,
        parsed.data.language,
        parsed.data.learningMode,
        { abortSignal: requestAbort.signal },
        authUser?.uid
      );
      if (requestAbort.isAborted()) {
        handleAbortedStudyRequest(res, reservation);
        return;
      }
      const quota = await commitStudyQuotaOrRespond(res, reservation);
      if (!quota) return;
      res.json({ reply, quota });
    } catch (err: unknown) {
      handleStudyErrorResponse(res, reservation, requestAbort, err);
    } finally {
      requestAbort.cleanup();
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

  // Prevent unmatched or wrong-method /api/* requests from falling through to Vite/static SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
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

  return app;
}

export async function startServer() {
  const port = Number(process.env.PORT) || 3000;
  const app = await createApp();

  app.listen(port, '0.0.0.0', () => {
    console.log(`StudyMate AI server listening on port ${port}`);
  });
}

function isDirectServerExecution(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isDirectServerExecution()) {
  startServer().catch((err: unknown) => {
    console.error(
      'Failed to start StudyMate AI server:',
      err instanceof Error ? err.name : 'StartupError'
    );
    process.exit(1);
  });
}
