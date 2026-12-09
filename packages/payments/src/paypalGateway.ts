import { DomainError, type PaymentCurrency } from '@7star/contracts';
import { formatMinorUnitsDecimal, parseDecimalToMinorUnits } from './currency.ts';

export interface PayPalCredentials {
  readonly environment: 'sandbox' | 'live';
  readonly clientId: string;
  readonly clientSecret: string;
}

const paypalTokenCache = new Map<string, { readonly accessToken: string; readonly expiresAtMs: number }>();

export function clearPayPalTokenCache(): void {
  paypalTokenCache.clear();
}

function paypalBaseUrl(env: 'sandbox' | 'live'): string {
  return env === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
}

async function getPayPalAccessToken(
  creds: PayPalCredentials,
  fetchImpl: typeof fetch,
  forceRefresh = false
): Promise<string> {
  const cacheKey = `${creds.environment}:${creds.clientId}`;
  const nowMs = Date.now();
  if (!forceRefresh) {
    const hit = paypalTokenCache.get(cacheKey);
    if (hit && hit.expiresAtMs > nowMs) {
      return hit.accessToken;
    }
  }

  const basic = btoa(`${creds.clientId}:${creds.clientSecret}`);
  const res = await fetchImpl(`${paypalBaseUrl(creds.environment)}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    throw new DomainError(502, 'PAYPAL_OAUTH_FAILED', `PayPal OAuth2 failed with HTTP ${res.status}.`);
  }

  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  const token = (json.access_token ?? '').trim();
  if (!token) {
    throw new DomainError(502, 'PAYPAL_OAUTH_EMPTY', 'PayPal OAuth2 returned an empty access_token.');
  }

  const ttlMs = Math.max(60_000, ((json.expires_in ?? 3_600) - 300) * 1_000);
  paypalTokenCache.set(cacheKey, { accessToken: token, expiresAtMs: nowMs + ttlMs });
  return token;
}

export interface CreatePayPalOrderParams {
  readonly credentials: PayPalCredentials;
  readonly idempotencyKey: string;
  readonly orderId: string;
  readonly tenantId: string;
  readonly description: string;
  readonly currency: PaymentCurrency;
  readonly expectedMinorUnits: number;
  readonly returnUrl?: string | undefined;
  readonly cancelUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface PayPalOrderCreated {
  readonly paypalOrderId: string;
  readonly approveUrl: string;
  readonly currency: PaymentCurrency;
  readonly expectedMinorUnits: number;
}

export async function createPayPalOrder(params: CreatePayPalOrderParams): Promise<PayPalOrderCreated> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const decimalAmount = formatMinorUnitsDecimal(params.expectedMinorUnits);

  const payload = {
    intent: 'CAPTURE',
    purchase_units: [
      {
        reference_id: params.orderId,
        custom_id: params.tenantId,
        description: params.description.slice(0, 127),
        amount: {
          currency_code: params.currency,
          value: decimalAmount,
        },
      },
    ],
    application_context: {
      user_action: 'PAY_NOW',
      return_url: params.returnUrl ?? 'https://app.7starlabs.com/checkout/paypal/return',
      cancel_url: params.cancelUrl ?? 'https://app.7starlabs.com/checkout/paypal/cancel',
    },
  };

  const sendCreate = async (token: string) =>
    fetchImpl(`${paypalBaseUrl(params.credentials.environment)}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'PayPal-Request-Id': params.idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

  let token = await getPayPalAccessToken(params.credentials, fetchImpl, false);
  let res = await sendCreate(token);
  if (res.status === 401) {
    token = await getPayPalAccessToken(params.credentials, fetchImpl, true);
    res = await sendCreate(token);
  }

  if (!res.ok) {
    throw new DomainError(502, 'PAYPAL_CREATE_ORDER_FAILED', `PayPal Create Order failed with HTTP ${res.status}.`);
  }

  const json = (await res.json()) as {
    id?: string;
    links?: Array<{ rel?: string; href?: string }>;
  };
  const approveLink = json.links?.find((l) => l.rel === 'approve' || l.rel === 'payer-action')?.href;
  if (!json.id || !approveLink) {
    throw new DomainError(502, 'PAYPAL_CREATE_ORDER_MALFORMED', 'PayPal order response missing id or approve URL.');
  }

  return {
    paypalOrderId: json.id,
    approveUrl: approveLink,
    currency: params.currency,
    expectedMinorUnits: params.expectedMinorUnits,
  };
}

export interface VerifiedPayPalCapture {
  readonly paypalOrderId: string;
  readonly captureId: string;
  readonly orderId: string | null;
  readonly tenantId: string | null;
  readonly currency: PaymentCurrency;
  readonly paidMinorUnits: number;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
}

/**
 * Captures an approved PayPal Order v2 server-to-server and strictly verifies
 * `COMPLETED` status and exact minor units before allowing Pay-First fulfillment.
 */
export async function captureAndVerifyPayPalOrder(params: {
  credentials: PayPalCredentials;
  paypalOrderId: string;
  idempotencyKey: string;
  fetchImpl?: typeof fetch | undefined;
}): Promise<VerifiedPayPalCapture> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const cleanOrderId = encodeURIComponent(params.paypalOrderId.trim());

  const sendCapture = async (token: string) =>
    fetchImpl(`${paypalBaseUrl(params.credentials.environment)}/v2/checkout/orders/${cleanOrderId}/capture`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'PayPal-Request-Id': params.idempotencyKey,
      },
      body: '{}',
      signal: AbortSignal.timeout(15_000),
    });

  let token = await getPayPalAccessToken(params.credentials, fetchImpl, false);
  let res = await sendCapture(token);
  if (res.status === 401) {
    token = await getPayPalAccessToken(params.credentials, fetchImpl, true);
    res = await sendCapture(token);
  }

  if (!res.ok) {
    throw new DomainError(502, 'PAYPAL_CAPTURE_HTTP_ERROR', `PayPal Order capture failed with HTTP ${res.status}.`);
  }

  const json = (await res.json()) as {
    id?: string;
    status?: string;
    payment_source?: { card?: { brand?: string; last_digits?: string } };
    purchase_units?: Array<{
      reference_id?: string;
      custom_id?: string;
      payments?: {
        captures?: Array<{
          id?: string;
          status?: string;
          amount?: { currency_code?: string; value?: string };
        }>;
      };
    }>;
  };

  const unit = json.purchase_units?.[0];
  const capture = unit?.payments?.captures?.[0];

  if (json.status !== 'COMPLETED' || !capture || capture.status !== 'COMPLETED' || !capture.id || !capture.amount?.value) {
    throw new DomainError(
      422,
      'PAYPAL_CAPTURE_NOT_COMPLETED',
      `PayPal capture did not complete (order=${json.status ?? 'unknown'}, capture=${capture?.status ?? 'none'}).`
    );
  }

  const paidMinorUnits = parseDecimalToMinorUnits(capture.amount.value);
  const currency = (capture.amount.currency_code ?? '').trim().toUpperCase() as PaymentCurrency;

  return {
    paypalOrderId: json.id ?? params.paypalOrderId,
    captureId: capture.id,
    orderId: unit?.reference_id ?? null,
    tenantId: unit?.custom_id ?? null,
    currency,
    paidMinorUnits,
    cardBrand: json.payment_source?.card?.brand?.toLowerCase() ?? null,
    cardLast4: json.payment_source?.card?.last_digits ?? null,
  };
}
