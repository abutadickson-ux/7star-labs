import { DomainError } from '@7star/contracts';

export interface DarajaCredentials {
  readonly environment: 'sandbox' | 'production';
  readonly consumerKey: string;
  readonly consumerSecret: string;
  readonly shortcode: string;
  readonly partyB?: string | undefined;
  readonly passkey: string;
  readonly transactionType?: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline' | undefined;
  readonly callbackUrl: string;
}

export interface DarajaStkPushRequest {
  readonly credentials: DarajaCredentials;
  readonly phoneE164: string;
  readonly amountKes: number;
  readonly accountReference: string;
  readonly transactionDesc: string;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface DarajaStkPushResponse {
  readonly checkoutRequestId: string;
  readonly merchantRequestId: string;
  readonly responseCode: string;
  readonly customerMessage: string;
}

const darajaTokenCache = new Map<string, { readonly accessToken: string; readonly expiresAtMs: number }>();

export function clearDarajaTokenCache(): void {
  darajaTokenCache.clear();
}

function darajaBaseUrl(env: 'sandbox' | 'production'): string {
  return env === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
}

function formatDarajaTimestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(now.getUTCFullYear()) +
    pad(now.getUTCMonth() + 1) +
    pad(now.getUTCDate()) +
    pad(now.getUTCHours()) +
    pad(now.getUTCMinutes()) +
    pad(now.getUTCSeconds())
  );
}

async function getDarajaAccessToken(
  creds: DarajaCredentials,
  fetchImpl: typeof fetch,
  forceRefresh = false
): Promise<string> {
  const cacheKey = `${creds.environment}:${creds.consumerKey}`;
  const nowMs = Date.now();
  if (!forceRefresh) {
    const hit = darajaTokenCache.get(cacheKey);
    if (hit && hit.expiresAtMs > nowMs) {
      return hit.accessToken;
    }
  }

  const basic = btoa(`${creds.consumerKey}:${creds.consumerSecret}`);
  const res = await fetchImpl(
    `${darajaBaseUrl(creds.environment)}/oauth/v1/generate?grant_type=client_credentials`,
    {
      method: 'GET',
      headers: { Authorization: `Basic ${basic}` },
      signal: AbortSignal.timeout(12_000),
    }
  );

  if (!res.ok) {
    throw new DomainError(502, 'DARAJA_OAUTH_FAILED', `Safaricom Daraja OAuth failed with HTTP ${res.status}.`);
  }

  const body = (await res.json()) as { access_token?: string; expires_in?: string | number };
  const token = (body.access_token ?? '').trim();
  if (!token) {
    throw new DomainError(502, 'DARAJA_OAUTH_EMPTY', 'Safaricom Daraja OAuth returned an empty access token.');
  }

  // Cache for 50 minutes (safe margin below Safaricom's 3599s expiry)
  darajaTokenCache.set(cacheKey, {
    accessToken: token,
    expiresAtMs: nowMs + 50 * 60 * 1_000,
  });
  return token;
}

export async function initiateDarajaStkPush(req: DarajaStkPushRequest): Promise<DarajaStkPushResponse> {
  if (!Number.isInteger(req.amountKes) || req.amountKes <= 0) {
    throw new DomainError(400, 'INVALID_STK_AMOUNT', 'Daraja STK Push amount must be a positive integer KES.');
  }

  const fetchImpl = req.fetchImpl ?? fetch;
  const creds = req.credentials;
  const timestamp = formatDarajaTimestamp();
  const password = btoa(`${creds.shortcode}${creds.passkey}${timestamp}`);
  const payload = {
    BusinessShortCode: creds.shortcode,
    Password: password,
    Timestamp: timestamp,
    TransactionType: creds.transactionType ?? 'CustomerPayBillOnline',
    Amount: req.amountKes,
    PartyA: req.phoneE164,
    PartyB: creds.partyB ?? creds.shortcode,
    PhoneNumber: req.phoneE164,
    CallBackURL: creds.callbackUrl,
    AccountReference: req.accountReference.slice(0, 12),
    TransactionDesc: req.transactionDesc.slice(0, 20),
  };

  const sendPush = async (accessToken: string) =>
    fetchImpl(`${darajaBaseUrl(creds.environment)}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

  let token = await getDarajaAccessToken(creds, fetchImpl, false);
  let res = await sendPush(token);

  // Automatic 401 Invalid Access Token self-heal
  if (res.status === 401) {
    token = await getDarajaAccessToken(creds, fetchImpl, true);
    res = await sendPush(token);
  }

  if (!res.ok) {
    throw new DomainError(502, 'DARAJA_STK_HTTP_ERROR', `Daraja STK Push failed with HTTP ${res.status}.`);
  }

  const json = (await res.json()) as {
    MerchantRequestID?: string;
    CheckoutRequestID?: string;
    ResponseCode?: string;
    CustomerMessage?: string;
  };
  if (json.ResponseCode !== '0' || !json.CheckoutRequestID) {
    throw new DomainError(
      502,
      'DARAJA_STK_REJECTED',
      `Daraja rejected STK Push (ResponseCode=${json.ResponseCode ?? 'unknown'}).`
    );
  }

  return {
    checkoutRequestId: json.CheckoutRequestID,
    merchantRequestId: json.MerchantRequestID ?? '',
    responseCode: json.ResponseCode,
    customerMessage: json.CustomerMessage ?? 'Enter your M-Pesa PIN on your phone to complete payment.',
  };
}

export type ParsedDarajaCallback =
  | {
      readonly succeeded: false;
      readonly checkoutRequestId: string;
      readonly resultCode: number;
      readonly resultDesc: string;
    }
  | {
      readonly succeeded: true;
      readonly checkoutRequestId: string;
      readonly resultCode: 0;
      readonly paidAmountKes: number;
      readonly mpesaReceipt: string;
      readonly phoneE164: string;
    };

export function parseDarajaStkCallback(rawPayload: unknown): ParsedDarajaCallback {
  const stk = (rawPayload as { Body?: { stkCallback?: Record<string, unknown> } } | null)?.Body?.stkCallback;
  if (!stk || typeof stk.CheckoutRequestID !== 'string' || typeof stk.ResultCode !== 'number') {
    throw new DomainError(400, 'INVALID_DARAJA_CALLBACK', 'Malformed Safaricom Daraja stkCallback payload.');
  }

  const checkoutRequestId = stk.CheckoutRequestID.trim();
  const resultCode = stk.ResultCode;
  const resultDesc = typeof stk.ResultDesc === 'string' ? stk.ResultDesc : '';

  if (resultCode !== 0) {
    return { succeeded: false, checkoutRequestId, resultCode, resultDesc };
  }

  const items =
    (stk.CallbackMetadata as { Item?: Array<{ Name?: string; Value?: unknown }> } | undefined)?.Item ?? [];
  const findVal = (name: string) => items.find((i) => i.Name === name)?.Value;

  const amountVal = Number(findVal('Amount'));
  const receiptVal = String(findVal('MpesaReceiptNumber') ?? '').trim();
  const phoneVal = String(findVal('PhoneNumber') ?? '').trim();

  if (!Number.isFinite(amountVal) || amountVal <= 0 || !receiptVal) {
    throw new DomainError(422, 'INCOMPLETE_DARAJA_METADATA', 'Daraja callback missing Amount or MpesaReceiptNumber.');
  }

  return {
    succeeded: true,
    checkoutRequestId,
    resultCode: 0,
    paidAmountKes: Math.round(amountVal),
    mpesaReceipt: receiptVal,
    phoneE164: phoneVal,
  };
}
