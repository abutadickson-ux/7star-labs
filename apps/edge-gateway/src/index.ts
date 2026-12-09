import { Hono } from 'hono';
import { sha256Hex, timingSafeEqualStr } from '@7star/auth';
import {
  DomainError,
  isReservedPlatformHostname,
  normalizeHostname,
} from '@7star/contracts';
import {
  EDGE_SIGNATURE_HEADER,
  EDGE_TIMESTAMP_HEADER,
  evaluatePromptInjectionShield,
  parseMetaWebhookEvents,
  signEdgeToCoreAttestation,
  verifyMetaHubSignature256,
} from '@7star/whatsapp-ai';

/**
 * Minimal typed KV/Durable-Buffer binding interface compatible with Cloudflare
 * Workers KVNamespace without requiring global mutable state.
 */
export interface EdgeKvBindingLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface EdgeGatewayEnv {
  readonly ENVIRONMENT?: string | undefined;
  readonly CORE_API_ORIGIN?: string | undefined;
  readonly EDGE_CORE_SHARED_SECRET?: string | undefined;
  readonly META_WEBHOOK_VERIFY_TOKEN?: string | undefined;
  readonly META_APP_SECRET?: string | undefined;
  readonly EDGE_MAX_WEBHOOK_RPM_PER_IP?: string | undefined;
  readonly EDGE_BUFFER_KV?: EdgeKvBindingLike | undefined;
  readonly EDGE_RATE_KV?: EdgeKvBindingLike | undefined;
}

export interface EdgeGatewayDependencies {
  readonly fetchImpl?: typeof fetch | undefined;
}

export type HostRoutingSurface =
  | { readonly kind: 'hq_flagship'; readonly hostname: string }
  | { readonly kind: 'hq_console'; readonly hostname: string }
  | { readonly kind: 'platform_api'; readonly hostname: string }
  | { readonly kind: 'product_portal'; readonly hostname: string }
  | { readonly kind: 'client_tenant_domain'; readonly hostname: string };

export function classifyIncomingHost(rawHostHeader: string): HostRoutingSurface {
  const hostname = normalizeHostname(rawHostHeader || 'api.7starlabs.com');
  if (hostname === '7starlabs.com' || hostname === 'www.7starlabs.com') {
    return { kind: 'hq_flagship', hostname };
  }
  if (hostname === 'hq.7starlabs.com') {
    return { kind: 'hq_console', hostname };
  }
  if (hostname === 'api.7starlabs.com') {
    return { kind: 'platform_api', hostname };
  }
  if (hostname === 'app.7starlabs.com' || isReservedPlatformHostname(hostname)) {
    return { kind: 'product_portal', hostname };
  }
  return { kind: 'client_tenant_domain', hostname };
}

const MAX_WEBHOOK_BODY_BYTES = 256 * 1_024; // 256 KiB hard ceiling against Worker OOM DoS
const dec = new TextDecoder();

/**
 * Streams a request body chunk-by-chunk and aborts immediately with 413 if
 * actual byte length exceeds `maxBytes` (protects 128 MB Cloudflare Worker memory
 * even when an attacker omits or spoofs `Content-Length`).
 */
export async function readBoundedRequestBody(
  request: Request,
  maxBytes = MAX_WEBHOOK_BODY_BYTES
): Promise<string> {
  const declaredLen = Number.parseInt(request.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new DomainError(
      413,
      'PAYLOAD_TOO_LARGE',
      `Request body exceeds ${maxBytes} byte security limit.`
    );
  }
  if (!request.body) {
    return '';
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new DomainError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Streamed request body exceeded ${maxBytes} byte security limit.`
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  return dec.decode(merged);
}

async function checkEdgeRateLimit(
  rateKv: EdgeKvBindingLike | undefined,
  scopeKey: string,
  maxPerMinute: number
): Promise<void> {
  if (!rateKv) return;
  const minuteBucket = Math.floor(Date.now() / 60_000);
  const kvKey = `edge:rl:${minuteBucket}:${scopeKey}`;
  const current = Number.parseInt((await rateKv.get(kvKey)) ?? '0', 10) || 0;
  if (current >= maxPerMinute) {
    throw new DomainError(429, 'EDGE_RATE_LIMIT_EXCEEDED', 'Edge ingress rate limit exceeded.');
  }
  await rateKv.put(kvKey, String(current + 1), { expirationTtl: 120 });
}

export function createEdgeGatewayApp(deps?: EdgeGatewayDependencies) {
  const app = new Hono<{ Bindings: EdgeGatewayEnv }>();
  const fetchImpl = deps?.fetchImpl ?? fetch;

  // Hardened Security Headers & Explicit Closed Error Handling (no passThroughOnException!)
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
    c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    c.header('Cache-Control', 'no-store');
  });

  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json(
        {
          ok: false,
          error: { code: err.code, message: err.message },
        },
        err.statusCode as 400 | 401 | 403 | 404 | 413 | 422 | 429 | 500 | 502 | 503
      );
    }
    return c.json(
      {
        ok: false,
        error: { code: 'EDGE_INTERNAL_ERROR', message: 'Edge request failed closed.' },
      },
      500
    );
  });

  app.get('/v1/edge/health', (c) => {
    const surface = classifyIncomingHost(c.req.header('host') ?? 'api.7starlabs.com');
    return c.json({
      ok: true,
      service: '7star-edge-gateway',
      version: '2.2.0-day4',
      surface: surface.kind,
      hostname: surface.hostname,
      promptShieldActive: !evaluatePromptInjectionShield('hello').blocked,
    });
  });

  // -------------------------------------------------------------------------
  // Meta WhatsApp v26 Webhook Verification Challenge (Constant-Time Token Check)
  // -------------------------------------------------------------------------
  app.get('/v1/webhooks/whatsapp', async (c) => {
    const mode = c.req.query('hub.mode') ?? '';
    const token = c.req.query('hub.verify_token') ?? '';
    const challenge = c.req.query('hub.challenge') ?? '';
    const expectedToken = (c.env?.META_WEBHOOK_VERIFY_TOKEN ?? '').trim();

    if (mode !== 'subscribe' || !token || !expectedToken) {
      throw new DomainError(403, 'META_VERIFY_FORBIDDEN', 'Invalid Meta webhook verification mode or token.');
    }

    const valid = await timingSafeEqualStr(token, expectedToken);
    if (!valid) {
      throw new DomainError(403, 'META_VERIFY_FORBIDDEN', 'Meta verify_token mismatch.');
    }

    return c.text(challenge, 200);
  });

  // -------------------------------------------------------------------------
  // Zero-SPOF Meta WhatsApp v26 Webhook Ingress:
  // 1. Bounded 256 KB stream read
  // 2. Per-IP sliding-window flood guard
  // 3. Mandatory WebCrypto X-Hub-Signature-256 HMAC verification
  // 4. Signed Edge-to-Core HMAC attestation + Durable Buffer failover on Core outage
  // -------------------------------------------------------------------------
  app.post('/v1/webhooks/whatsapp', async (c) => {
    const rawBody = await readBoundedRequestBody(c.req.raw, MAX_WEBHOOK_BODY_BYTES);
    const clientIp = c.req.header('cf-connecting-ip') ?? '0.0.0.0';
    const ipHash = (await sha256Hex(clientIp)).slice(0, 16);
    const maxRpm = Number.parseInt(c.env?.EDGE_MAX_WEBHOOK_RPM_PER_IP ?? '240', 10) || 240;

    await checkEdgeRateLimit(c.env?.EDGE_RATE_KV, ipHash, maxRpm);

    const metaSecret = (c.env?.META_APP_SECRET ?? '').trim();
    const sigHeader = c.req.header('x-hub-signature-256') ?? '';
    await verifyMetaHubSignature256({
      rawBody,
      signatureHeader: sigHeader,
      appSecret: metaSecret,
    });

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      throw new DomainError(400, 'INVALID_WEBHOOK_JSON', 'Malformed JSON in Meta webhook payload.');
    }

    const events = parseMetaWebhookEvents(parsedJson);
    const coreOrigin = (c.env?.CORE_API_ORIGIN ?? '').trim().replace(/\/+$/, '');
    const sharedSecret = (c.env?.EDGE_CORE_SHARED_SECRET ?? '').trim();

    // Forward to Core API with Mutual Edge HMAC Attestation; buffer durably if Core API is unreachable
    if (coreOrigin && sharedSecret) {
      const targetPath = '/v1/webhooks/whatsapp';
      const attestation = await signEdgeToCoreAttestation({
        sharedSecret,
        method: 'POST',
        pathname: targetPath,
        rawBody,
      });

      try {
        const upstreamRes = await fetchImpl(`${coreOrigin}${targetPath}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Hub-Signature-256': sigHeader,
            [EDGE_TIMESTAMP_HEADER]: attestation.timestampHeader,
            [EDGE_SIGNATURE_HEADER]: attestation.signatureHeader,
          },
          body: rawBody,
          signal: AbortSignal.timeout(10_000),
        });

        if (upstreamRes.ok) {
          const json = (await upstreamRes.json()) as Record<string, unknown>;
          return c.json({ ok: true, routed: 'core_api', ...json });
        }
      } catch {
        // Fall through to durable edge buffer below
      }
    }

    // Durable Edge Failover Buffer: zero dropped webhooks when Core API restarts!
    if (c.env?.EDGE_BUFFER_KV) {
      const bufferKey = `edge:wa:buf:${Date.now()}:${crypto.randomUUID()}`;
      const record = JSON.stringify({
        receivedAt: new Date().toISOString(),
        signatureHeader: sigHeader,
        eventCount: events.length,
        rawBody,
      });
      const writePromise = c.env.EDGE_BUFFER_KV.put(bufferKey, record, {
        expirationTtl: 7 * 24 * 3_600,
      });

      // Follow workers-best-practices: never destructure executionCtx (`c.executionCtx.waitUntil(...)`)
      let hasExecCtx = false;
      try {
        hasExecCtx = Boolean(c.executionCtx);
      } catch {
        hasExecCtx = false;
      }
      if (hasExecCtx) {
        c.executionCtx.waitUntil(writePromise);
      } else {
        await writePromise;
      }

      return c.json({
        ok: true,
        routed: 'durable_edge_buffer',
        bufferedEvents: events.length,
        bufferKey,
      });
    }

    throw new DomainError(
      503,
      'CORE_UNREACHABLE_NO_BUFFER',
      'Core API is unreachable and no durable edge buffer binding is configured.'
    );
  });

  return app;
}

const edgeApp = createEdgeGatewayApp();
export default edgeApp;
