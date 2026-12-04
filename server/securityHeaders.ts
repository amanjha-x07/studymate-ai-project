import type { NextFunction, Request, RequestHandler, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_FRAME_ANCESTORS = ["'self'", 'https://aistudio.google.com'];

const API_CONTENT_SECURITY_POLICY =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const PERMISSIONS_POLICY_VALUE =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

const SAFE_CSP_TOKEN_PATTERN = /^[a-zA-Z0-9'*:._/-]+$/;
const SAFE_HOST_PATTERN = /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

interface FirebaseClientConfig {
  authDomain?: unknown;
}

export interface SecurityHeadersOptions {
  isProd: boolean;
  frameAncestors?: string[];
  firebaseAuthOrigin?: string | null;
}

export function loadFirebaseAuthOrigin(): string | null {
  try {
    const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as FirebaseClientConfig;
    const authDomain = typeof parsed.authDomain === 'string' ? parsed.authDomain.trim() : '';
    if (!authDomain || !SAFE_HOST_PATTERN.test(authDomain)) {
      return null;
    }
    return `https://${authDomain}`;
  } catch {
    return null;
  }
}

export function resolveFrameAncestors(override?: string[]): string[] {
  const candidates =
    override && override.length > 0
      ? override
      : process.env.CSP_FRAME_ANCESTORS
        ? process.env.CSP_FRAME_ANCESTORS.split(/\s+/).filter(Boolean)
        : DEFAULT_FRAME_ANCESTORS;

  const trimmed = candidates.map((token) => token.trim()).filter(Boolean);
  if (trimmed.length === 0 || trimmed.some((token) => !SAFE_CSP_TOKEN_PATTERN.test(token))) {
    return [...DEFAULT_FRAME_ANCESTORS];
  }

  return trimmed;
}

export function isLoopbackHost(hostValue: string | undefined | null): boolean {
  if (!hostValue) return true;
  const trimmed = hostValue.trim().toLowerCase();
  if (!trimmed) return true;

  if (trimmed.startsWith('[')) {
    const bracketEnd = trimmed.indexOf(']');
    const ipv6Host = bracketEnd >= 0 ? trimmed.slice(1, bracketEnd) : trimmed;
    return ipv6Host === '::1' || ipv6Host === '0:0:0:0:0:0:0:1';
  }

  const hostOnly = trimmed.split(':')[0] || '';
  return (
    hostOnly === 'localhost' ||
    hostOnly === '127.0.0.1' ||
    hostOnly === '::1' ||
    hostOnly.endsWith('.localhost')
  );
}

export function isConfirmedHttpsRequest(req: Request): boolean {
  if (!req.secure) {
    return false;
  }
  const hostHeader = req.hostname || req.get('host') || '';
  return !isLoopbackHost(hostHeader);
}

export function buildFrontendContentSecurityPolicy(options: {
  isProd: boolean;
  frameAncestors: string[];
  firebaseAuthOrigin?: string | null;
}): string {
  const authOrigin = options.firebaseAuthOrigin ?? null;

  const scriptSources = options.isProd
    ? ["'self'", 'https://apis.google.com', 'https://www.gstatic.com']
    : ["'self'", "'unsafe-inline'", 'https://apis.google.com', 'https://www.gstatic.com'];

  const connectSources = [
    "'self'",
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://firestore.googleapis.com',
    'https://apis.google.com',
    'https://www.googleapis.com',
    'https://firebase.googleapis.com',
    'https://firebaseinstallations.googleapis.com',
    ...(authOrigin ? [authOrigin] : []),
    ...(options.isProd ? [] : ['ws:', 'wss:']),
  ];

  const frameSources = [
    "'self'",
    ...(authOrigin ? [authOrigin] : []),
    'https://accounts.google.com',
    'https://apis.google.com',
  ];

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    `frame-ancestors ${options.frameAncestors.join(' ')}`,
    `script-src ${scriptSources.join(' ')}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    `connect-src ${connectSources.join(' ')}`,
    `frame-src ${frameSources.join(' ')}`,
    "worker-src 'self' blob:",
  ];

  return directives.join('; ');
}

export function createSecurityHeadersMiddleware(
  options: SecurityHeadersOptions
): RequestHandler {
  const frameAncestors = resolveFrameAncestors(options.frameAncestors);
  const firebaseAuthOrigin =
    options.firebaseAuthOrigin !== undefined
      ? options.firebaseAuthOrigin
      : loadFirebaseAuthOrigin();
  const frontendCsp = buildFrontendContentSecurityPolicy({
    isProd: options.isProd,
    frameAncestors,
    firebaseAuthOrigin,
  });

  const strictXFrameOption: 'DENY' | 'SAMEORIGIN' | null =
    frameAncestors.length === 1 && frameAncestors[0] === "'none'"
      ? 'DENY'
      : frameAncestors.length === 1 && frameAncestors[0] === "'self'"
        ? 'SAMEORIGIN'
        : null;

  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY_VALUE);
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');

    if (options.isProd && isConfirmedHttpsRequest(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }

    const isApiRequest = req.path === '/api' || req.path.startsWith('/api/');
    if (isApiRequest) {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', API_CONTENT_SECURITY_POLICY);
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.setHeader('Content-Security-Policy', frontendCsp);
      if (strictXFrameOption) {
        res.setHeader('X-Frame-Options', strictXFrameOption);
      }
    }

    next();
  };
}
