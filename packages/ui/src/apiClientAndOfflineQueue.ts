import { z } from 'zod';
import { ApiErrorEnvelopeSchema, DomainError } from '@7star/contracts';

/**
 * Explicit discriminated union ensuring every async UI screen handles
 * `loading`, `empty`, `error`, `offline_queued`, and `success` cleanly —
 * zero dead buttons or silent failures.
 */
export type AsyncViewState<TData> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'empty'; readonly message: string }
  | { readonly status: 'offline_queued'; readonly pendingCount: number; readonly message: string }
  | { readonly status: 'error'; readonly code: string; readonly message: string }
  | { readonly status: 'success'; readonly data: TData };

/**
 * Security-Hardened API Client:
 * 1. Holds short-lived Bearer access JWT strictly in private instance closure (`#accessToken`) —
 *    NEVER written to `localStorage` or `sessionStorage` where XSS/extensions could read it!
 * 2. Enforces `Cache-Control: no-store` and `12_000ms` bounded timeouts on every call.
 * 3. Automatically rotates expired tokens once via `POST /v1/auth/refresh` when a refresh callback is bound.
 */
export class SevenStarApiClient {
  #accessToken: string | null = null;
  #refreshToken: string | null = null;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { readonly baseUrl: string; readonly fetchImpl?: typeof fetch | undefined }) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public setSessionTokens(tokens: {
    readonly accessToken: string;
    readonly refreshToken?: string | null | undefined;
  }): void {
    this.#accessToken = tokens.accessToken.trim();
    this.#refreshToken = tokens.refreshToken?.trim() ?? null;
  }

  public clearSession(): void {
    this.#accessToken = null;
    this.#refreshToken = null;
  }

  public get isAuthenticated(): boolean {
    return Boolean(this.#accessToken);
  }

  public async requestJson<TResponse>(params: {
    readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
    readonly idempotencyKey?: string | undefined;
    readonly retryOn401?: boolean | undefined;
  }): Promise<TResponse> {
    if (!params.path.startsWith('/')) {
      throw new DomainError(400, 'INVALID_API_PATH', 'API path must start with "/".');
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Cache-Control': 'no-store',
    };
    if (this.#accessToken) {
      headers['Authorization'] = `Bearer ${this.#accessToken}`;
    }
    if (params.idempotencyKey) {
      headers['Idempotency-Key'] = params.idempotencyKey;
    }
    if (params.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await this.fetchImpl(`${this.baseUrl}${params.path}`, {
      method: params.method,
      headers,
      ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
      signal: AbortSignal.timeout(12_000),
    });

    if (res.status === 401 && params.retryOn401 !== false && this.#refreshToken) {
      const rotated = await this.tryRotateSession();
      if (rotated) {
        return this.requestJson({ ...params, retryOn401: false });
      }
    }

    const rawJson: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const parsedErr = ApiErrorEnvelopeSchema.safeParse(rawJson);
      if (parsedErr.success) {
        throw new DomainError(res.status, parsedErr.data.error.code, parsedErr.data.error.message);
      }
      throw new DomainError(res.status, `HTTP_${res.status}`, `API request failed with HTTP ${res.status}.`);
    }

    return rawJson as TResponse;
  }

  private async tryRotateSession(): Promise<boolean> {
    const rt = this.#refreshToken;
    if (!rt) return false;
    this.#refreshToken = null;

    try {
      const res = await this.fetchImpl(`${this.baseUrl}/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ refreshToken: rt }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.clearSession();
        return false;
      }
      const data = (await res.json()) as { accessToken?: string; refreshToken?: string };
      if (!data.accessToken || !data.refreshToken) {
        this.clearSession();
        return false;
      }
      this.setSessionTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });
      return true;
    } catch {
      this.clearSession();
      return false;
    }
  }
}

// ---------------------------------------------------------------------------
// Idempotent FIFO Offline Floor Mutation Queue (POS / FIFO KDS Wi-Fi Drop Resilience)
// ---------------------------------------------------------------------------
export const QueuedOfflineMutationSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(96),
  tenantId: z.string().trim().min(4).max(64),
  kind: z.enum(['kds_advance_ticket', 'pos_create_order', 'pos_counter_settle', 'create_reservation']),
  method: z.enum(['POST', 'PATCH']),
  path: z.string().trim().regex(/^\/v1\/venues\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9/_-]+$/),
  payload: z.record(z.unknown()),
  queuedAtIso: z.string().datetime(),
  attemptCount: z.number().int().min(0).max(20).default(0),
});
export type QueuedOfflineMutation = z.infer<typeof QueuedOfflineMutationSchema>;

export interface KeyValueStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class OfflineMutationQueue {
  private readonly storage: KeyValueStorageAdapter;
  private readonly storageKey: string;
  private readonly maxItems: number;

  constructor(options: {
    readonly storage: KeyValueStorageAdapter;
    readonly storageKey?: string | undefined;
    readonly maxItems?: number | undefined;
  }) {
    this.storage = options.storage;
    this.storageKey = options.storageKey ?? '7star:pwa:offline_queue:v1';
    this.maxItems = options.maxItems ?? 100;
  }

  public listPending(): QueuedOfflineMutation[] {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return [];
    try {
      const parsed = z.array(QueuedOfflineMutationSchema).safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }

  public enqueue(
    mutation: Omit<QueuedOfflineMutation, 'idempotencyKey' | 'queuedAtIso' | 'attemptCount'> & {
      readonly idempotencyKey?: string | undefined;
    }
  ): QueuedOfflineMutation {
    const current = this.listPending();
    const idem = mutation.idempotencyKey ?? `off_${crypto.randomUUID()}`;

    const duplicate = current.find((m) => m.idempotencyKey === idem);
    if (duplicate) return duplicate;

    if (current.length >= this.maxItems) {
      throw new DomainError(429, 'OFFLINE_QUEUE_FULL', 'Offline floor queue is full; reconnect to sync.');
    }

    const validated = QueuedOfflineMutationSchema.parse({
      ...mutation,
      idempotencyKey: idem,
      payload: {
        ...mutation.payload,
        idempotencyKey: mutation.payload.idempotencyKey ?? idem,
      },
      queuedAtIso: new Date().toISOString(),
      attemptCount: 0,
    });

    current.push(validated);
    this.storage.setItem(this.storageKey, JSON.stringify(current));
    return validated;
  }

  public async flushInFifoOrder(client: SevenStarApiClient): Promise<{
    readonly syncedCount: number;
    readonly remainingCount: number;
    readonly droppedPermanentErrors: number;
  }> {
    const queue = this.listPending();
    const remaining: QueuedOfflineMutation[] = [];
    let syncedCount = 0;
    let droppedPermanentErrors = 0;

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i]!;
      try {
        await client.requestJson({
          method: item.method,
          path: item.path,
          body: item.payload,
          idempotencyKey: item.idempotencyKey,
        });
        syncedCount += 1;
      } catch (err) {
        // 4xx validation/conflict errors (except 401/429) will never succeed on retry -> drop cleanly so queue never deadlocks
        if (
          err instanceof DomainError &&
          err.statusCode >= 400 &&
          err.statusCode < 500 &&
          err.statusCode !== 401 &&
          err.statusCode !== 429
        ) {
          droppedPermanentErrors += 1;
          continue;
        }
        // Network or 5xx transient failure: preserve strict FIFO order by halting replay here
        remaining.push({ ...item, attemptCount: item.attemptCount + 1 }, ...queue.slice(i + 1));
        break;
      }
    }

    this.storage.setItem(this.storageKey, JSON.stringify(remaining));
    return {
      syncedCount,
      remainingCount: remaining.length,
      droppedPermanentErrors,
    };
  }
}

/**
 * Generates the hardened PWA Service Worker (`sw.js`):
 * - Static shell assets (`/`, `/app.js`, `/manifest.webmanifest`) use Stale-While-Revalidate.
 * - Live `/v1/*` API, Auth, Webhook, Payment, POS, and KDS endpoints are STRICTLY Network-Only
 *   so stale financial or session data can NEVER be served from cache!
 * - Handles incoming RFC 8292 VAPID Web Push events for lockscreen VIP/KDS/Ops alerts.
 */
export function buildHardenedServiceWorkerJs(cacheVersion = '7star-pwa-v1'): string {
  return `
const CACHE_NAME = '${cacheVersion.replace(/[^a-zA-Z0-9_-]/g, '')}';
const SHELL_ASSETS = ['/', '/index.html', '/app.js', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // SECURITY & FINANCIAL INTEGRITY: Never cache API, auth, payment, or cross-origin requests!
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/v1/')) {
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return res;
      });
      return cached || networkFetch;
    })
  );
});

self.addEventListener('push', (event) => {
  let payload = { title: '7Star Hospitality Alert', body: 'Open console to view live venue alert.', tag: '7star-ops' };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed.title === 'string') {
        payload = {
          title: String(parsed.title).slice(0, 80),
          body: String(parsed.body || '').slice(0, 200),
          tag: String(parsed.tag || '7star-ops').slice(0, 40),
        };
      }
    }
  } catch {}
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      renotify: true,
    })
  );
});
`.trim();
}

/**
 * Generates strict Cloudflare Pages `_headers` security policy (CSP without `unsafe-eval` or inline handlers,
 * HSTS preload, clickjacking `DENY`, and zero caching on HTML entrypoints).
 */
export function buildHardenedCloudflareHeadersFile(
  apiOrigin = 'https://api.7starlabs.com',
  extraConnectOrigins: readonly string[] = []
): string {
  const connectList = [apiOrigin, ...extraConnectOrigins].filter(Boolean).join(' ');
  return `/*
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(self)
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${connectList}; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'

/index.html
  Cache-Control: no-cache, must-revalidate

/sw.js
  Cache-Control: no-cache, no-store, must-revalidate
`;
}
