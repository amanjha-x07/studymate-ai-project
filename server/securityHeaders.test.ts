import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApp } from '../server.ts';
import {
  createSecurityHeadersMiddleware,
  resolveFrameAncestors,
} from './securityHeaders.ts';
import { createStudyApiSecurityMiddleware } from './studySecurity.ts';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

function makeDecodedToken(uid: string): DecodedIdToken {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    aud: 'ultimate-reef-6g33w',
    auth_time: nowSec,
    email: `${uid}@example.com`,
    email_verified: true,
    exp: nowSec + 3600,
    firebase: {
      identities: { 'google.com': [uid], email: [`${uid}@example.com`] },
      sign_in_provider: 'google.com',
    },
    iat: nowSec,
    iss: 'https://securetoken.google.com/ultimate-reef-6g33w',
    sub: uid,
    uid,
  };
}

async function withServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

const tests: TestCase[] = [
  {
    name: 'API JSON responses and unmatched API 404s receive strict security headers while preserving JSON payloads',
    run: async () => {
      const tempDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studymate-sec-hdr-'));
      fs.writeFileSync(
        path.join(tempDistDir, 'index.html'),
        '<!doctype html><html><body><div id="root">StudyMate SPA</div></body></html>',
        'utf8'
      );

      const app = await createApp({
        isProd: true,
        distDir: tempDistDir,
        studySecurityMiddleware: createStudyApiSecurityMiddleware({
          verifyIdToken: async (token) => {
            if (token === 'valid-token') {
              return makeDecodedToken('u-sec-headers');
            }
            throw new Error('Invalid token');
          },
        }),
      });

      try {
        await withServer(app, async (baseUrl) => {
          const healthRes = await fetch(`${baseUrl}/api/health`);
          assert.equal(healthRes.status, 200);
          assert.deepEqual(await healthRes.json(), { ok: true });
          assert.equal(healthRes.headers.get('x-powered-by'), null);
          assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
          assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
          assert.equal(healthRes.headers.get('cache-control'), 'no-store');
          assert.equal(healthRes.headers.get('x-dns-prefetch-control'), 'off');
          assert.equal(healthRes.headers.get('x-permitted-cross-domain-policies'), 'none');
          assert.equal(
            healthRes.headers.get('permissions-policy'),
            'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
          );
          assert.equal(
            healthRes.headers.get('content-security-policy'),
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
          );
          assert.equal(healthRes.headers.get('strict-transport-security'), null);

          // Auth 401 response keeps JSON and strict API headers
          const unauthRes = await fetch(`${baseUrl}/api/study/explain`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ topic: 'Calculus' }),
          });
          assert.equal(unauthRes.status, 401);
          assert.ok((unauthRes.headers.get('content-type') || '').includes('application/json'));
          assert.equal(unauthRes.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(unauthRes.headers.get('x-frame-options'), 'DENY');
          assert.equal(unauthRes.headers.get('cache-control'), 'no-store');

          // Unmatched /api/* still returns JSON 404 (not SPA HTML) with strict API headers
          const unknownApiRes = await fetch(`${baseUrl}/api/nonexistent-route`);
          assert.equal(unknownApiRes.status, 404);
          assert.ok((unknownApiRes.headers.get('content-type') || '').includes('application/json'));
          assert.deepEqual(await unknownApiRes.json(), { error: 'API endpoint not found.' });
          assert.equal(unknownApiRes.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(unknownApiRes.headers.get('x-frame-options'), 'DENY');
          assert.equal(
            unknownApiRes.headers.get('content-security-policy'),
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
          );

          // Authenticated unmatched method on /api/study/* returns JSON 404 with strict API headers
          const authWrongMethod = await fetch(`${baseUrl}/api/study/explain`, {
            headers: { Authorization: 'Bearer valid-token' },
          });
          assert.equal(authWrongMethod.status, 404);
          assert.deepEqual(await authWrongMethod.json(), { error: 'API endpoint not found.' });
          assert.equal(authWrongMethod.headers.get('x-content-type-options'), 'nosniff');
        });
      } finally {
        fs.rmSync(tempDistDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'Frontend HTML and static assets set compatible CSP for AI Studio preview, Firebase, Fonts, KaTeX, and image uploads',
    run: async () => {
      const tempDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studymate-fe-hdr-'));
      fs.mkdirSync(path.join(tempDistDir, 'assets'), { recursive: true });
      fs.writeFileSync(
        path.join(tempDistDir, 'index.html'),
        '<!doctype html><html><body><div id="root">StudyMate SPA</div></body></html>',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tempDistDir, 'assets', 'app.js'),
        'console.log("studymate");',
        'utf8'
      );

      const app = await createApp({
        isProd: true,
        distDir: tempDistDir,
        studySecurityMiddleware: createStudyApiSecurityMiddleware({
          verifyIdToken: async () => makeDecodedToken('u-unused'),
        }),
      });

      try {
        await withServer(app, async (baseUrl) => {
          for (const route of ['/', '/study/abc-123', '/assets/app.js']) {
            const res = await fetch(`${baseUrl}${route}`);
            assert.equal(res.status, 200);
            assert.equal(res.headers.get('x-powered-by'), null);
            assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
            assert.equal(res.headers.get('x-dns-prefetch-control'), 'off');
            assert.equal(res.headers.get('x-permitted-cross-domain-policies'), 'none');
            assert.equal(
              res.headers.get('permissions-policy'),
              'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
            );

            // Must NOT send X-Frame-Options DENY/SAMEORIGIN so AI Studio preview iframe is not blocked
            assert.equal(res.headers.get('x-frame-options'), null);

            // Must NOT send COOP: same-origin or COEP: require-corp (breaks OAuth popup & Fonts)
            assert.equal(res.headers.get('cross-origin-opener-policy'), null);
            assert.equal(res.headers.get('cross-origin-embedder-policy'), null);

            // Static assets must NOT have Cache-Control: no-store forced on them
            assert.notEqual(res.headers.get('cache-control'), 'no-store');

            const csp = res.headers.get('content-security-policy') || '';
            assert.ok(csp.includes("default-src 'self'"));
            assert.ok(csp.includes("base-uri 'self'"));
            assert.ok(csp.includes("object-src 'none'"));
            assert.ok(csp.includes("form-action 'self'"));
            assert.ok(csp.includes("frame-ancestors 'self' https://aistudio.google.com"));

            // Production script-src allows Firebase gapi without unsafe-inline/unsafe-eval
            assert.ok(csp.includes("script-src 'self' https://apis.google.com https://www.gstatic.com"));
            assert.ok(!csp.includes("'unsafe-eval'"));

            // Styles, Fonts, Images, Firebase/Auth connections, Auth frames
            assert.ok(csp.includes("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com"));
            assert.ok(csp.includes("font-src 'self' https://fonts.gstatic.com data:"));
            assert.ok(csp.includes("img-src 'self' data: blob:"));
            assert.ok(csp.includes('https://identitytoolkit.googleapis.com'));
            assert.ok(csp.includes('https://securetoken.googleapis.com'));
            assert.ok(csp.includes('https://firestore.googleapis.com'));
            assert.ok(csp.includes('https://ultimate-reef-6g33w.firebaseapp.com'));
            assert.ok(csp.includes("frame-src 'self' https://ultimate-reef-6g33w.firebaseapp.com https://accounts.google.com https://apis.google.com"));
            assert.ok(!csp.includes(' ws:'));
          }
        });
      } finally {
        fs.rmSync(tempDistDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'HSTS is sent ONLY in production behind confirmed non-loopback HTTPS proxy and never in dev or plain HTTP',
    run: async () => {
      // 1. Production Express app
      const tempDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studymate-hsts-'));
      fs.writeFileSync(path.join(tempDistDir, 'index.html'), '<html></html>', 'utf8');
      const prodApp = await createApp({
        isProd: true,
        distDir: tempDistDir,
        studySecurityMiddleware: createStudyApiSecurityMiddleware({
          verifyIdToken: async () => makeDecodedToken('u-unused'),
        }),
      });

      const httpGet = (
        baseUrl: string,
        reqPath: string,
        headers: Record<string, string>
      ): Promise<{ status: number; headers: http.IncomingHttpHeaders }> =>
        new Promise((resolve, reject) => {
          const url = new URL(reqPath, baseUrl);
          const req = http.request(
            {
              hostname: url.hostname,
              port: url.port,
              path: url.pathname + url.search,
              method: 'GET',
              headers,
            },
            (res) => {
              res.resume();
              res.on('end', () => {
                resolve({ status: res.statusCode ?? 0, headers: res.headers });
              });
            }
          );
          req.on('error', reject);
          req.end();
        });

      try {
        await withServer(prodApp, async (baseUrl) => {
          // Plain HTTP to non-loopback host -> NO HSTS
          const plainHttp = await httpGet(baseUrl, '/api/health', {
            Host: 'studymate.example.com',
          });
          assert.equal(plainHttp.headers['strict-transport-security'], undefined);

          // HTTPS proxy header on loopback -> NO HSTS
          const loopbackHttps = await httpGet(baseUrl, '/api/health', {
            Host: '127.0.0.1:3000',
            'X-Forwarded-Proto': 'https',
          });
          assert.equal(loopbackHttps.headers['strict-transport-security'], undefined);

          const localhostHttps = await httpGet(baseUrl, '/', {
            Host: 'localhost:3000',
            'X-Forwarded-Proto': 'https',
          });
          assert.equal(localhostHttps.headers['strict-transport-security'], undefined);

          // Production + trust proxy X-Forwarded-Proto: https + public host -> HSTS IS sent
          const prodApiHttps = await httpGet(baseUrl, '/api/health', {
            Host: 'studymate.example.com',
            'X-Forwarded-Proto': 'https',
          });
          assert.equal(prodApiHttps.headers['strict-transport-security'], 'max-age=31536000');

          const prodSpaHttps = await httpGet(baseUrl, '/', {
            Host: 'studymate.example.com',
            'X-Forwarded-Proto': 'https',
          });
          assert.equal(prodSpaHttps.headers['strict-transport-security'], 'max-age=31536000');
        });
      } finally {
        fs.rmSync(tempDistDir, { recursive: true, force: true });
      }

      // 2. Development mode middleware: never sends HSTS even with X-Forwarded-Proto: https,
      // and allows Vite dev inline preamble + ws/wss
      const devApp = express();
      devApp.set('trust proxy', 1);
      devApp.disable('x-powered-by');
      devApp.use(createSecurityHeadersMiddleware({ isProd: false }));
      devApp.get('/', (_req, res) => res.type('html').send('<html></html>'));

      await withServer(devApp, async (baseUrl) => {
        const devRes = await httpGet(baseUrl, '/', {
          Host: 'ais-dev-preview.asia-southeast1.run.app',
          'X-Forwarded-Proto': 'https',
        });
        assert.equal(devRes.status, 200);
        assert.equal(devRes.headers['strict-transport-security'], undefined);
        const csp = String(devRes.headers['content-security-policy'] || '');
        assert.ok(csp.includes("frame-ancestors 'self' https://aistudio.google.com"));
        assert.ok(csp.includes("script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com"));
        assert.ok(csp.includes(' ws: wss:'));
      });
    },
  },
  {
    name: 'Standalone frameAncestors tightening and CSP token sanitization work safely',
    run: async () => {
      // Malicious env tokens with semicolons/control chars must be rejected
      const prevEnv = process.env.CSP_FRAME_ANCESTORS;
      try {
        process.env.CSP_FRAME_ANCESTORS = "'self'; script-src *";
        assert.deepEqual(resolveFrameAncestors(), ["'self'", 'https://aistudio.google.com']);
      } finally {
        if (prevEnv === undefined) {
          delete process.env.CSP_FRAME_ANCESTORS;
        } else {
          process.env.CSP_FRAME_ANCESTORS = prevEnv;
        }
      }

      const tempDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studymate-strict-xfo-'));
      fs.writeFileSync(path.join(tempDistDir, 'index.html'), '<html></html>', 'utf8');

      try {
        const strictNoneApp = await createApp({
          isProd: true,
          distDir: tempDistDir,
          frameAncestors: ["'none'"],
          studySecurityMiddleware: createStudyApiSecurityMiddleware({
            verifyIdToken: async () => makeDecodedToken('u-unused'),
          }),
        });
        await withServer(strictNoneApp, async (baseUrl) => {
          const res = await fetch(`${baseUrl}/`);
          assert.equal(res.headers.get('x-frame-options'), 'DENY');
          assert.ok((res.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));
        });

        const strictSelfApp = await createApp({
          isProd: true,
          distDir: tempDistDir,
          frameAncestors: ["'self'"],
          studySecurityMiddleware: createStudyApiSecurityMiddleware({
            verifyIdToken: async () => makeDecodedToken('u-unused'),
          }),
        });
        await withServer(strictSelfApp, async (baseUrl) => {
          const res = await fetch(`${baseUrl}/`);
          assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
          assert.ok((res.headers.get('content-security-policy') || '').includes("frame-ancestors 'self'"));
        });
      } finally {
        fs.rmSync(tempDistDir, { recursive: true, force: true });
      }
    },
  },
];

let failed = 0;
for (const tc of tests) {
  try {
    await tc.run();
    console.log(`PASS: ${tc.name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${tc.name}`);
    console.error(err);
  }
}

console.log(`\nTotal: ${tests.length}, Passed: ${tests.length - failed}, Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
