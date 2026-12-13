import type { MiddlewareHandler } from 'hono';
import type { AuthPrincipal } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { logEvent } from '../lib/logger.ts';

export interface AppVariables {
  requestId: string;
  ipHash: string;
  principal?: AuthPrincipal;
}

export type AppContextEnv = {
  Bindings: AppEnv;
  Variables: AppVariables;
};

function isOriginAllowed(origin: string | undefined, rawAllowed: string | undefined, environment: string): boolean {
  if (!origin) return false;
  const list = (rawAllowed ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const set = new Set<string>(list);
  if (environment !== 'production') {
    set.add('http://localhost:3000');
    set.add('http://localhost:8787');
    set.add('http://127.0.0.1:8787');
  }
  if (set.has(origin)) return true;
  // Allow flagship domain (https://7starlabs.com) and multi-tenant subdomains (https://tribe.7starlabs.com) strictly on HTTPS
  if (/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?\.)?7starlabs\.com$/i.test(origin)) {
    return true;
  }
  return false;
}

export const securityAndTelemetryMiddleware: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  const startedAt = Date.now();
  const incomingReqId = c.req.header('x-request-id')?.trim();
  const requestId =
    incomingReqId && /^[a-zA-Z0-9._-]{8,64}$/.test(incomingReqId)
      ? incomingReqId
      : `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

  const rawIp =
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    '0.0.0.0';
  const ipHash = (await sha256Hex(rawIp)).slice(0, 16);

  c.set('requestId', requestId);
  c.set('ipHash', ipHash);

  const origin = c.req.header('origin');
  const originAllowed = isOriginAllowed(origin, c.env.ALLOWED_ORIGINS, c.env.ENVIRONMENT ?? 'production');

  if (c.req.method === 'OPTIONS') {
    const headers = new Headers();
    if (originAllowed && origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
      headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Request-Id, Idempotency-Key');
      headers.set('Access-Control-Max-Age', '86400');
    }
    headers.set('X-Request-Id', requestId);
    return new Response(null, { status: 204, headers });
  }

  await next();

  c.header('X-Request-Id', requestId);
  c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(self), usb=(self), bluetooth=(self)');
  c.header('Cache-Control', 'no-store');

  if (originAllowed && origin) {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Vary', 'Origin');
    c.header('Access-Control-Expose-Headers', 'X-Request-Id');
  }

  const principal = c.get('principal');
  logEvent('info', 'http_request', {
    requestId,
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    durationMs: Date.now() - startedAt,
    ipHash,
    tenantId: principal?.tenantId ?? null,
    staffId: principal?.staffId ?? null,
    role: principal?.role ?? null,
  });
  return;
};
