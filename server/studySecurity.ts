import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AuthenticatedStudyRequest extends Request {
  authUser?: {
    uid: string;
    email?: string;
    emailVerified: boolean;
    isAnonymous: boolean;
    idToken: string;
  };
}

export type TokenVerifier = (idToken: string) => Promise<DecodedIdToken>;

interface FirebaseProjectConfig {
  projectId?: string;
}

let cachedProjectId: string | null = null;
let cachedVerifier: TokenVerifier | null = null;

function loadFirebaseProjectId(): string {
  if (cachedProjectId) {
    return cachedProjectId;
  }

  const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as FirebaseProjectConfig;
  const projectId = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';

  if (!projectId || projectId === 'remixed-project-id') {
    throw new Error(
      'Firebase projectId is not configured in firebase-applet-config.json. Server authentication cannot start.'
    );
  }

  cachedProjectId = projectId;
  return projectId;
}

export function getDefaultFirebaseTokenVerifier(): TokenVerifier {
  if (cachedVerifier) {
    return cachedVerifier;
  }

  const projectId = loadFirebaseProjectId();
  const app = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  const adminAuth = getAuth(app);

  cachedVerifier = (idToken: string) => adminAuth.verifyIdToken(idToken);
  return cachedVerifier;
}

export function extractBearerToken(authorizationHeader: unknown): string | null {
  if (typeof authorizationHeader !== 'string') {
    return null;
  }
  const match = authorizationHeader.trim().match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  maxBuckets?: number;
  now?: () => number;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function createFixedWindowRateLimiter(options: RateLimiterOptions) {
  const { windowMs, maxRequests, maxBuckets = 10_000, now = () => Date.now() } = options;
  const buckets = new Map<string, RateBucket>();

  function pruneExpired(currentTime: number) {
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= currentTime) {
        buckets.delete(key);
      }
    }
    if (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) {
        buckets.delete(oldestKey);
      }
    }
  }

  return {
    consume(key: string): RateLimitDecision {
      const currentTime = now();
      const existing = buckets.get(key);

      if (!existing || existing.resetAt <= currentTime) {
        if (buckets.size >= maxBuckets) {
          pruneExpired(currentTime);
        }
        buckets.set(key, {
          count: 1,
          resetAt: currentTime + windowMs,
        });
        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - 1),
          retryAfterSeconds: Math.ceil(windowMs / 1000),
        };
      }

      if (existing.count >= maxRequests) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - currentTime) / 1000)),
        };
      }

      existing.count += 1;
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - existing.count),
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - currentTime) / 1000)),
      };
    },
  };
}

export interface StudySecurityOptions {
  verifyIdToken?: TokenVerifier;
  now?: () => number;
  ipWindowMs?: number;
  ipMaxRequests?: number;
  guestIpMaxRequests?: number;
  guestUserMaxRequests?: number;
  userWindowMs?: number;
  userMaxRequests?: number;
}

const SAFE_UID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function createStudyApiSecurityMiddleware(
  options: StudySecurityOptions = {}
): RequestHandler {
  const ipLimiter = createFixedWindowRateLimiter({
    windowMs: options.ipWindowMs ?? 60_000,
    maxRequests: options.ipMaxRequests ?? 60,
    now: options.now,
  });

  const guestIpLimiter = createFixedWindowRateLimiter({
    windowMs: options.ipWindowMs ?? 60_000,
    maxRequests: options.guestIpMaxRequests ?? 20,
    now: options.now,
  });

  const guestUserLimiter = createFixedWindowRateLimiter({
    windowMs: options.userWindowMs ?? 60_000,
    maxRequests: options.guestUserMaxRequests ?? 6,
    now: options.now,
  });

  const userLimiter = createFixedWindowRateLimiter({
    windowMs: options.userWindowMs ?? 60_000,
    maxRequests: options.userMaxRequests ?? 25,
    now: options.now,
  });

  const resolveVerifier = (): TokenVerifier =>
    options.verifyIdToken ?? getDefaultFirebaseTokenVerifier();

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const ipDecision = ipLimiter.consume(`ip:${clientIp}`);
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(ipDecision.retryAfterSeconds));
      res.status(429).json({
        error: `Too many requests from this network. Please wait ${ipDecision.retryAfterSeconds} seconds and try again.`,
      });
      return;
    }

    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({
        error: 'Authentication required. Please refresh or sign in with Google to use StudyMate AI.',
      });
      return;
    }

    let verifier: TokenVerifier;
    try {
      verifier = resolveVerifier();
    } catch {
      res.status(503).json({
        error: 'Authentication service is temporarily unavailable. Please try again later.',
      });
      return;
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await verifier(token);
    } catch {
      res.status(401).json({
        error: 'Your session is invalid or expired. Please refresh or sign in again.',
      });
      return;
    }

    if (
      !decoded ||
      typeof decoded.uid !== 'string' ||
      !SAFE_UID_PATTERN.test(decoded.uid.trim())
    ) {
      res.status(401).json({
        error: 'Your session is invalid. Please refresh or sign in again.',
      });
      return;
    }

    const uid = decoded.uid.trim();
    const isAnonymous = decoded.firebase?.sign_in_provider === 'anonymous';

    if (!isAnonymous && decoded.email_verified !== true) {
      res.status(403).json({
        error: 'Please verify your email address with your Google account to use StudyMate AI.',
      });
      return;
    }

    if (req.method === 'POST') {
      if (isAnonymous) {
        const guestIpDecision = guestIpLimiter.consume(`guest_ip:${clientIp}`);
        if (!guestIpDecision.allowed) {
          res.setHeader('Retry-After', String(guestIpDecision.retryAfterSeconds));
          res.status(429).json({
            error: `Too many guest requests from this network. Please wait ${guestIpDecision.retryAfterSeconds} seconds or sign in with Google.`,
          });
          return;
        }

        const guestUserDecision = guestUserLimiter.consume(`guest_uid:${uid}`);
        if (!guestUserDecision.allowed) {
          res.setHeader('Retry-After', String(guestUserDecision.retryAfterSeconds));
          res.status(429).json({
            error: `You are sending requests too quickly in Guest Mode. Please wait ${guestUserDecision.retryAfterSeconds} seconds or sign in with Google.`,
          });
          return;
        }
      } else {
        const userDecision = userLimiter.consume(`uid:${uid}`);
        if (!userDecision.allowed) {
          res.setHeader('Retry-After', String(userDecision.retryAfterSeconds));
          res.status(429).json({
            error: `You are sending requests too quickly. Please wait ${userDecision.retryAfterSeconds} seconds and try again.`,
          });
          return;
        }
      }
    }

    (req as AuthenticatedStudyRequest).authUser = {
      uid,
      email: typeof decoded.email === 'string' ? decoded.email : undefined,
      emailVerified: decoded.email_verified === true,
      isAnonymous,
      idToken: token,
    };

    next();
  };
}
