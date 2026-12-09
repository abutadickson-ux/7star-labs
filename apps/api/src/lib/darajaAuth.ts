import type { AppEnv } from '../env.ts';
import { sha256Hex } from './crypto.ts';
import { AppError } from './errors.ts';
import { logEvent } from './logger.ts';

export const DARAJA_OAUTH_MAX_TTL_SECONDS = 3000; // 50 minutes (10-min safety buffer on 3599s token)

export interface DarajaTokenResult {
  accessToken: string;
  cacheHit: boolean;
  cacheKey: string;
  ttlSeconds: number;
}

export function isDarajaTokenExpiredResponse(
  httpStatus: number,
  body?: { errorCode?: string; errorMessage?: string }
): boolean {
  if (httpStatus === 401) return true;
  const code = String(body?.errorCode ?? '').trim();
  if (code.startsWith('401.') || code === '404.001.03') return true;
  return /invalid\s+access\s+token/i.test(String(body?.errorMessage ?? ''));
}

export async function invalidateDarajaAccessToken(env: AppEnv, cacheKey: string): Promise<void> {
  if (!cacheKey) return;
  try {
    await env.RATE_LIMIT_KV.delete(cacheKey);
  } catch {
    // Non-fatal: KV unavailability falls back to fresh token fetch
  }
}

export async function getDarajaAccessToken(
  env: AppEnv,
  params: {
    scopeKey: string;
    consumerKey: string;
    consumerSecret: string;
    baseUrl?: string;
    forceRefresh?: boolean;
    fetchImpl?: typeof fetch;
    logContext?: string;
  }
): Promise<DarajaTokenResult> {
  const consumerKey = params.consumerKey.trim();
  const consumerSecret = params.consumerSecret.trim();
  const baseUrl = (params.baseUrl ?? 'https://api.safaricom.co.ke').replace(/\/+$/, '');
  const fetchFn = params.fetchImpl ?? fetch;
  const keyFingerprint = (await sha256Hex(consumerKey)).slice(0, 12);
  const cacheKey = `daraja:oauth:${params.scopeKey.trim() || 'default'}:${keyFingerprint}`;

  if (!params.forceRefresh) {
    try {
      const cached = await env.RATE_LIMIT_KV.get(cacheKey);
      if (cached && cached.trim()) {
        return {
          accessToken: cached.trim(),
          cacheHit: true,
          cacheKey,
          ttlSeconds: DARAJA_OAUTH_MAX_TTL_SECONDS,
        };
      }
    } catch {
      // Degrade cleanly to direct Daraja OAuth if KV read fails
    }
  }

  const basicAuth = btoa(`${consumerKey}:${consumerSecret}`);
  const tokenRes = await fetchFn(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!tokenRes.ok) {
    const errSnippet = (await tokenRes.text().catch(() => '')).slice(0, 200);
    logEvent('error', params.logContext ?? 'daraja_auth_failed', {
      httpStatus: tokenRes.status,
      errorSnippet: errSnippet,
      scopeKey: params.scopeKey,
    });
    throw new AppError(
      502,
      'DARAJA_AUTH_FAILED',
      tokenRes.status === 400 || tokenRes.status === 401
        ? `Safaricom Daraja rejected OAuth credentials (HTTP ${tokenRes.status}). Verify live Production Consumer Key & Consumer Secret.`
        : `Unable to authenticate with Safaricom Daraja gateway (HTTP ${tokenRes.status}).`
    );
  }

  const tokenData = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: string | number;
  };
  const accessToken = String(tokenData.access_token ?? '').trim();
  if (!accessToken) {
    throw new AppError(502, 'DARAJA_AUTH_FAILED', 'Safaricom Daraja returned an empty access token.');
  }

  const rawExpires = Number(tokenData.expires_in);
  const ttlSeconds =
    Number.isFinite(rawExpires) && rawExpires > 120
      ? Math.min(DARAJA_OAUTH_MAX_TTL_SECONDS, Math.max(60, Math.floor(rawExpires - 599)))
      : DARAJA_OAUTH_MAX_TTL_SECONDS;

  try {
    await env.RATE_LIMIT_KV.put(cacheKey, accessToken, { expirationTtl: ttlSeconds });
  } catch {
    // Non-fatal: still return valid access token even if KV cache write fails
  }

  return {
    accessToken,
    cacheHit: false,
    cacheKey,
    ttlSeconds,
  };
}
