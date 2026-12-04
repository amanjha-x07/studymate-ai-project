import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isPlainObject } from './validation.ts';

export const STUDY_PROXY_SAFE_REQUEST_HEADER = 'X-StudyMate-Proxy-Safe-Errors';
export const STUDY_PROXY_SAFE_RESPONSE_HEADER = 'X-StudyMate-Proxy-Safe-Error';

export type ProxyInterceptedStatus = 502 | 503 | 504;

const PROXY_INTERCEPTED_STATUSES = new Set<number>([502, 503, 504]);
const LOOPBACK_REMOTE_ADDRESSES = new Set<string>(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCALHOST_HOST_PATTERN = /^localhost(?::([1-9]\d{0,4}))?$/i;

export interface StudyProxySafeErrorsOptions {
  env?: NodeJS.ProcessEnv;
}

export function hasPreviewProxyEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    typeof env.NGINX_PORT === 'string' &&
    env.NGINX_PORT.trim().length > 0 &&
    typeof env.APPLET_ID === 'string' &&
    env.APPLET_ID.trim().length > 0
  );
}

export function isLoopbackSocketAddress(remoteAddress: unknown): boolean {
  if (typeof remoteAddress !== 'string') {
    return false;
  }
  return LOOPBACK_REMOTE_ADDRESSES.has(remoteAddress.trim().toLowerCase());
}

export function isLocalhostHostHeader(hostHeader: unknown): boolean {
  if (typeof hostHeader !== 'string') {
    return false;
  }
  const match = hostHeader.trim().match(LOCALHOST_HOST_PATTERN);
  if (!match) {
    return false;
  }
  if (!match[1]) {
    return true;
  }
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function shouldEnableStudyProxySafeErrors(
  req: Request,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const optInHeader = req.get(STUDY_PROXY_SAFE_REQUEST_HEADER);
  if (typeof optInHeader !== 'string' || optInHeader.trim() !== '1') {
    return false;
  }
  if (!hasPreviewProxyEnv(env)) {
    return false;
  }
  if (!isLoopbackSocketAddress(req.socket?.remoteAddress)) {
    return false;
  }
  if (!isLocalhostHostHeader(req.headers.host)) {
    return false;
  }
  return true;
}

export function createStudyProxySafeErrorsMiddleware(
  options: StudyProxySafeErrorsOptions = {}
): RequestHandler {
  const env = options.env ?? process.env;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!shouldEnableStudyProxySafeErrors(req, env)) {
      next();
      return;
    }

    const originalJson = res.json.bind(res);

    res.json = function proxySafeStudyJson(
      this: Response,
      ...args: [unknown] | [unknown, number] | [number, unknown]
    ): Response {
      let statusToCheck = res.statusCode;
      let payload: unknown = args[0];

      if (args.length === 2) {
        if (typeof args[1] === 'number') {
          statusToCheck = args[1];
        } else if (typeof args[0] === 'number') {
          statusToCheck = args[0];
          payload = args[1];
        }
      }

      const existingContentType = res.getHeader('content-type');
      const isNonJsonContentType =
        typeof existingContentType === 'string' &&
        existingContentType.trim().length > 0 &&
        !existingContentType.toLowerCase().includes('json');

      if (
        !res.headersSent &&
        !isNonJsonContentType &&
        PROXY_INTERCEPTED_STATUSES.has(statusToCheck)
      ) {
        res.setHeader(STUDY_PROXY_SAFE_RESPONSE_HEADER, '1');
        res.statusCode = 500;
        const wrappedPayload = isPlainObject(payload)
          ? { ...payload, upstreamStatus: statusToCheck }
          : {
              error:
                typeof payload === 'string' && payload.trim().length > 0
                  ? payload.trim()
                  : 'The AI service is temporarily unavailable. Please try again.',
              upstreamStatus: statusToCheck,
            };
        return originalJson(wrappedPayload);
      }

      return (originalJson as (...fnArgs: unknown[]) => Response)(...args);
    } as Response['json'];

    next();
  };
}
