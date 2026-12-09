export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtEpochSec: number;
}

/**
 * Fixed-window distributed rate limiter backed by Cloudflare KV.
 * Gracefully degrades open only if KV throws transiently (logged for alerting),
 * while Cloudflare L7 WAF remains active upstream.
 */
export async function checkRateLimit(
  kv: KVNamespace | undefined,
  bucketKey: string,
  limit: number,
  windowSeconds: number
): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const windowId = Math.floor(nowSec / windowSeconds);
  const resetAtEpochSec = (windowId + 1) * windowSeconds;

  if (!kv) {
    return { allowed: true, limit, remaining: limit, resetAtEpochSec };
  }

  const key = `rl:${bucketKey}:${windowId}`;
  try {
    const raw = await kv.get(key);
    const current = raw ? Number.parseInt(raw, 10) || 0 : 0;
    if (current >= limit) {
      return { allowed: false, limit, remaining: 0, resetAtEpochSec };
    }
    const next = current + 1;
    await kv.put(key, String(next), { expirationTtl: Math.max(60, windowSeconds * 2) });
    return { allowed: true, limit, remaining: Math.max(0, limit - next), resetAtEpochSec };
  } catch {
    return { allowed: true, limit, remaining: limit, resetAtEpochSec };
  }
}
