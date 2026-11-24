import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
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
import type {
  ChatApiMessage,
  ConceptInfo,
  DifficultyLevel,
  LanguageCode,
  LearningModeId,
} from './src/types/study.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_MODES = new Set<LearningModeId>(['new', 'revision', 'step-by-step', 'adaptive']);
const MAX_IMAGE_BASE64_LENGTH = 9_000_000; // ~6.7MB binary

function normalizeLanguageParam(raw: unknown): LanguageCode {
  if (typeof raw !== 'string') return 'auto';
  const trimmed = raw.trim().slice(0, 64);
  return trimmed || 'auto';
}

function parseImagePayload(
  rawImage: unknown
): { mimeType: 'image/png' | 'image/jpeg'; data: string } | { error: string } | undefined {
  if (!rawImage || typeof rawImage !== 'object') {
    return undefined;
  }

  const candidate = rawImage as Record<string, unknown>;
  const rawMime = typeof candidate.mimeType === 'string' ? candidate.mimeType.toLowerCase().trim() : '';
  const rawData = typeof candidate.data === 'string' ? candidate.data.trim() : '';

  if (!rawData) {
    return { error: 'Uploaded image data is empty. Please choose a valid PNG, JPG, or JPEG image.' };
  }

  let normalizedMime: 'image/png' | 'image/jpeg' | null = null;
  if (rawMime === 'image/png') {
    normalizedMime = 'image/png';
  } else if (rawMime === 'image/jpeg' || rawMime === 'image/jpg') {
    normalizedMime = 'image/jpeg';
  }

  if (!normalizedMime) {
    return { error: 'Unsupported image format. Please upload a PNG, JPG, or JPEG file.' };
  }

  const cleanedBase64 = rawData.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
  if (cleanedBase64.length > MAX_IMAGE_BASE64_LENGTH) {
    return { error: 'Image is too large. Please upload an image smaller than 6 MB.' };
  }

  return {
    mimeType: normalizedMime,
    data: cleanedBase64,
  };
}

function parseStudyBody(req: Request): {
  topic: string;
  language: LanguageCode;
  learningMode: LearningModeId;
} | null {
  const body = req.body as Record<string, unknown> | undefined;
  const topic = typeof body?.topic === 'string' ? body.topic.trim() : '';
  const language = normalizeLanguageParam(body?.language);
  const learningMode =
    typeof body?.learningMode === 'string' ? (body.learningMode as LearningModeId) : 'new';

  if (!topic || topic.length > 1000) {
    return null;
  }
  if (!VALID_MODES.has(learningMode)) {
    return null;
  }

  return { topic, language, learningMode };
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  app.post('/api/study/explain', async (req: Request, res: Response) => {
    const parsed = parseStudyBody(req);
    if (!parsed) {
      res.status(400).json({
        error:
          'Please enter a valid topic, concept, or question (1–1000 characters) and select a valid language and mode.',
      });
      return;
    }

    try {
      const data = await generateExplanation(parsed.topic, parsed.language, parsed.learningMode);
      res.json(data);
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/solve', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const topic = typeof body?.topic === 'string' ? body.topic.trim() : '';
    const language = normalizeLanguageParam(body?.language);
    const learningMode =
      typeof body?.learningMode === 'string' ? (body.learningMode as LearningModeId) : 'new';

    if (!VALID_MODES.has(learningMode)) {
      res.status(400).json({ error: 'Please select a valid learning mode.' });
      return;
    }

    if (topic.length > 2000) {
      res.status(400).json({ error: 'Question text is too long (maximum 2000 characters).' });
      return;
    }

    const parsedImage = parseImagePayload(body?.image);
    if (parsedImage && 'error' in parsedImage) {
      res.status(400).json({ error: parsedImage.error });
      return;
    }

    if (!topic && !parsedImage) {
      res.status(400).json({
        error: 'Please enter a question to solve or upload a question image (PNG, JPG, JPEG).',
      });
      return;
    }

    try {
      const data = await solveQuestion(topic, parsedImage, language, learningMode);
      if (!data.isReadable) {
        res.status(422).json({
          error:
            data.errorReason ||
            'Could not read a clear question from the uploaded image. Please try a sharper photo or type the question.',
        });
        return;
      }
      res.json(data);
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/notes', async (req: Request, res: Response) => {
    const parsed = parseStudyBody(req);
    if (!parsed) {
      res.status(400).json({
        error:
          'Please enter a valid topic, concept, or question (1–1000 characters) and select a valid language and mode.',
      });
      return;
    }

    try {
      const data = await generateSmartNotes(parsed.topic, parsed.language, parsed.learningMode);
      res.json(data);
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/quiz', async (req: Request, res: Response) => {
    const parsed = parseStudyBody(req);
    if (!parsed) {
      res.status(400).json({
        error:
          'Please enter a valid topic, concept, or question (1–1000 characters) and select a valid language and mode.',
      });
      return;
    }

    try {
      const data = await generateQuiz(parsed.topic, parsed.language, parsed.learningMode);
      res.json(data);
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/adaptive-next', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const topic = typeof body?.topic === 'string' ? body.topic.trim() : '';
    const language = normalizeLanguageParam(body?.language);
    const rawDiff = Number(body?.targetDifficulty ?? 2);
    const targetDifficulty: DifficultyLevel =
      rawDiff <= 1 ? 1 : rawDiff === 2 ? 2 : rawDiff === 3 ? 3 : 4;
    const targetConcept =
      typeof body?.targetConcept === 'string'
        ? body.targetConcept.trim().slice(0, 120)
        : undefined;

    if (!topic || topic.length > 1000) {
      res.status(400).json({
        error: 'Please enter a valid topic or subject (1–1000 characters) to start Adaptive Practice.',
      });
      return;
    }

    const availableConcepts: ConceptInfo[] = Array.isArray(body?.availableConcepts)
      ? body.availableConcepts
          .filter(
            (c): c is Record<string, unknown> =>
              Boolean(c && typeof c === 'object' && typeof (c as Record<string, unknown>).name === 'string')
          )
          .slice(0, 8)
          .map((c) => ({
            name: String(c.name).trim().slice(0, 120),
            description: typeof c.description === 'string' ? c.description.trim().slice(0, 220) : '',
          }))
      : [];

    const conceptStats = Array.isArray(body?.conceptStats)
      ? body.conceptStats
          .filter(
            (s): s is Record<string, unknown> =>
              Boolean(s && typeof s === 'object' && typeof (s as Record<string, unknown>).conceptName === 'string')
          )
          .slice(0, 16)
          .map((s) => ({
            conceptName: String(s.conceptName).trim().slice(0, 120),
            masteryScore: Math.max(0, Math.min(100, Math.round(Number(s.masteryScore ?? 50)))),
            difficultyLevel: Math.max(1, Math.min(4, Math.round(Number(s.difficultyLevel ?? 2)))),
            attempts: Math.max(0, Math.round(Number(s.attempts ?? 0))),
            correctCount: Math.max(0, Math.round(Number(s.correctCount ?? 0))),
          }))
      : [];

    const recentQuestions = Array.isArray(body?.recentQuestions)
      ? body.recentQuestions
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .slice(-6)
          .map((q) => q.trim().slice(0, 300))
      : [];

    try {
      const data = await generateAdaptiveQuestion({
        topic,
        language,
        targetDifficulty,
        targetConcept: targetConcept || undefined,
        availableConcepts,
        conceptStats,
        recentQuestions,
      });
      res.json(data);
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/study/chat', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const language = normalizeLanguageParam(body?.language);
    const learningMode =
      typeof body?.learningMode === 'string' ? (body.learningMode as LearningModeId) : 'new';

    if (!VALID_MODES.has(learningMode)) {
      res.status(400).json({ error: 'Please select a valid learning mode.' });
      return;
    }

    const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
    if (rawMessages.length === 0) {
      res.status(400).json({ error: 'Please enter a message to start chatting.' });
      return;
    }

    const sanitizedMessages: ChatApiMessage[] = [];
    for (const item of rawMessages.slice(-24)) {
      if (!item || typeof item !== 'object') continue;
      const msg = item as Record<string, unknown>;
      const role = msg.role === 'model' ? 'model' : 'user';
      const maxChars = role === 'model' ? 16000 : 2000;
      const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, maxChars) : '';
      const parsedImage = parseImagePayload(msg.image);

      if (parsedImage && 'error' in parsedImage) {
        res.status(400).json({ error: parsedImage.error });
        return;
      }

      if (!text && !parsedImage) continue;

      sanitizedMessages.push({
        role,
        text,
        ...(parsedImage ? { image: parsedImage } : {}),
      });
    }

    if (sanitizedMessages.length === 0) {
      res.status(400).json({ error: 'Please enter a message or attach an image.' });
      return;
    }

    try {
      const reply = await generateChatReply(sanitizedMessages, language, learningMode);
      res.json({ reply });
    } catch (err: unknown) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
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
    console.log(`StudyMate AI server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start StudyMate AI server:', err);
  process.exit(1);
});
