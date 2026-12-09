import { DomainError, type PaymentCurrency } from '@7star/contracts';
import { bytesToHex, hexToBytes } from '@7star/auth';

const enc = new TextEncoder();

export interface StripeCheckoutCreateParams {
  readonly secretKey: string;
  readonly idempotencyKey: string;
  readonly mode: 'checkout_session' | 'payment_intent';
  readonly orderId: string;
  readonly tenantId: string;
  readonly productLabel: string;
  readonly currency: PaymentCurrency;
  readonly expectedMinorUnits: number;
  readonly customerEmail?: string | undefined;
  readonly successUrl?: string | undefined;
  readonly cancelUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface StripeCheckoutCreated {
  readonly providerCheckoutId: string;
  readonly checkoutUrl: string | null;
  readonly clientSecret: string | null;
  readonly currency: PaymentCurrency;
  readonly expectedMinorUnits: number;
}

/**
 * Creates either a hosted Stripe Checkout Session (Visa, Mastercard, Amex, Apple Pay, Google Pay)
 * or a PaymentIntent (`automatic_payment_methods[enabled]=true` for embedded Visa Card Elements).
 */
export async function createStripeCardCheckout(
  params: StripeCheckoutCreateParams
): Promise<StripeCheckoutCreated> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const stripeCurrency = params.currency.toLowerCase();

  if (params.mode === 'payment_intent') {
    const form = new URLSearchParams({
      amount: String(params.expectedMinorUnits),
      currency: stripeCurrency,
      'automatic_payment_methods[enabled]': 'true',
      description: params.productLabel,
      'metadata[order_id]': params.orderId,
      'metadata[tenant_id]': params.tenantId,
    });
    if (params.customerEmail) {
      form.set('receipt_email', params.customerEmail);
    }

    const res = await fetchImpl('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': params.idempotencyKey,
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      throw new DomainError(502, 'STRIPE_INTENT_CREATE_FAILED', `Stripe PaymentIntent creation failed with HTTP ${res.status}.`);
    }
    const json = (await res.json()) as { id?: string; client_secret?: string };
    if (!json.id || !json.client_secret) {
      throw new DomainError(502, 'STRIPE_INTENT_MALFORMED', 'Stripe PaymentIntent response missing id or client_secret.');
    }
    return {
      providerCheckoutId: json.id,
      checkoutUrl: null,
      clientSecret: json.client_secret,
      currency: params.currency,
      expectedMinorUnits: params.expectedMinorUnits,
    };
  }

  const form = new URLSearchParams({
    mode: 'payment',
    'payment_method_types[0]': 'card',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': stripeCurrency,
    'line_items[0][price_data][unit_amount]': String(params.expectedMinorUnits),
    'line_items[0][price_data][product_data][name]': params.productLabel,
    client_reference_id: params.orderId,
    'metadata[order_id]': params.orderId,
    'metadata[tenant_id]': params.tenantId,
    success_url: params.successUrl ?? 'https://app.7starlabs.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: params.cancelUrl ?? 'https://app.7starlabs.com/checkout/cancel',
  });
  if (params.customerEmail) {
    form.set('customer_email', params.customerEmail);
  }

  const res = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': params.idempotencyKey,
    },
    body: form.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new DomainError(502, 'STRIPE_CHECKOUT_CREATE_FAILED', `Stripe Checkout Session failed with HTTP ${res.status}.`);
  }
  const json = (await res.json()) as { id?: string; url?: string };
  if (!json.id || !json.url) {
    throw new DomainError(502, 'STRIPE_CHECKOUT_MALFORMED', 'Stripe Checkout response missing id or redirect url.');
  }

  return {
    providerCheckoutId: json.id,
    checkoutUrl: json.url,
    clientSecret: null,
    currency: params.currency,
    expectedMinorUnits: params.expectedMinorUnits,
  };
}

/**
 * Verifies Stripe's `Stripe-Signature` header (`t=<unix>,v1=<hmac_sha256>`) over
 * the exact unparsed raw request body using WebCrypto constant-time HMAC verification.
 * Supports multiple `v1=` signatures during zero-downtime secret rotation.
 */
export async function verifyStripeWebhookSignature(params: {
  rawBody: string;
  stripeSignatureHeader: string;
  webhookSecret: string;
  toleranceSeconds?: number | undefined;
  nowMs?: number | undefined;
}): Promise<void> {
  const header = params.stripeSignatureHeader.trim();
  if (!header) {
    throw new DomainError(401, 'MISSING_STRIPE_SIGNATURE', 'Missing Stripe-Signature header.');
  }

  let timestampStr = '';
  const v1Signatures: string[] = [];

  for (const part of header.split(',')) {
    const [k, v] = part.trim().split('=', 2);
    if (k === 't' && v) {
      timestampStr = v;
    } else if (k === 'v1' && v && /^[0-9a-f]{64}$/i.test(v)) {
      v1Signatures.push(v.toLowerCase());
    }
  }

  const timestampSec = Number.parseInt(timestampStr, 10);
  if (!Number.isFinite(timestampSec) || v1Signatures.length === 0) {
    throw new DomainError(401, 'MALFORMED_STRIPE_SIGNATURE', 'Malformed Stripe-Signature header.');
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1_000);
  const tolerance = params.toleranceSeconds ?? 300;
  if (Math.abs(nowSec - timestampSec) > tolerance) {
    throw new DomainError(401, 'STRIPE_SIGNATURE_TIMESTAMP_EXPIRED', 'Stripe webhook timestamp is outside tolerance window.');
  }

  const secretRaw = enc.encode(params.webhookSecret.trim());
  const secretBuf = new ArrayBuffer(secretRaw.byteLength);
  new Uint8Array(secretBuf).set(secretRaw);

  const hmacKey = await crypto.subtle.importKey(
    'raw',
    secretBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signedPayloadRaw = enc.encode(`${timestampSec}.${params.rawBody}`);
  const signedPayloadBuf = new ArrayBuffer(signedPayloadRaw.byteLength);
  new Uint8Array(signedPayloadBuf).set(signedPayloadRaw);

  for (const v1Hex of v1Signatures) {
    const sigBytes = hexToBytes(v1Hex);
    const ok = await crypto.subtle.verify('HMAC', hmacKey, sigBytes.buffer, signedPayloadBuf);
    if (ok) return;
  }

  throw new DomainError(401, 'INVALID_STRIPE_SIGNATURE', 'Stripe webhook v1 HMAC signature verification failed.');
}

export async function signStripeWebhookHeaderForTest(
  rawBody: string,
  webhookSecret: string,
  timestampSec = Math.floor(Date.now() / 1_000)
): Promise<string> {
  const secretRaw = enc.encode(webhookSecret);
  const secretBuf = new ArrayBuffer(secretRaw.byteLength);
  new Uint8Array(secretBuf).set(secretRaw);
  const key = await crypto.subtle.importKey('raw', secretBuf, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);

  const payloadRaw = enc.encode(`${timestampSec}.${rawBody}`);
  const payloadBuf = new ArrayBuffer(payloadRaw.byteLength);
  new Uint8Array(payloadBuf).set(payloadRaw);
  const mac = await crypto.subtle.sign('HMAC', key, payloadBuf);
  return `t=${timestampSec},v1=${bytesToHex(new Uint8Array(mac))}`;
}

export type ExtractedStripeSettlement =
  | { readonly actionable: false; readonly reason: string }
  | {
      readonly actionable: true;
      readonly eventId: string;
      readonly eventType: string;
      readonly providerCheckoutId: string;
      readonly providerReceipt: string;
      readonly orderId: string | null;
      readonly tenantId: string | null;
      readonly currency: PaymentCurrency;
      readonly paidMinorUnits: number;
      readonly cardBrand: string | null;
      readonly cardLast4: string | null;
    };

export function extractStripeSettlementFromEvent(rawBody: string): ExtractedStripeSettlement {
  let evt: {
    id?: string;
    type?: string;
    data?: { object?: Record<string, unknown> };
  };
  try {
    evt = JSON.parse(rawBody) as typeof evt;
  } catch {
    throw new DomainError(400, 'INVALID_STRIPE_JSON', 'Malformed JSON in Stripe webhook body.');
  }

  const eventId = (evt.id ?? '').trim();
  const eventType = (evt.type ?? '').trim();
  const obj = evt.data?.object;
  if (!eventId || !eventType || !obj) {
    throw new DomainError(400, 'MALFORMED_STRIPE_EVENT', 'Stripe event missing id, type, or data.object.');
  }

  if (eventType === 'checkout.session.completed' || eventType === 'checkout.session.async_payment_succeeded') {
    // Per Stripe official docs: never fulfill checkout.session.completed unless payment_status === 'paid'
    if (obj.payment_status !== 'paid') {
      return { actionable: false, reason: `checkout_session_payment_status_${String(obj.payment_status)}` };
    }
    const sessionId = String(obj.id ?? '').trim();
    const paymentIntentId = String(obj.payment_intent ?? sessionId).trim();
    const amountTotal = Number(obj.amount_total ?? 0);
    const currencyUpper = String(obj.currency ?? '').trim().toUpperCase() as PaymentCurrency;
    const meta = (obj.metadata as Record<string, string> | undefined) ?? {};

    return {
      actionable: true,
      eventId,
      eventType,
      providerCheckoutId: sessionId,
      providerReceipt: paymentIntentId,
      orderId: meta.order_id ?? (typeof obj.client_reference_id === 'string' ? obj.client_reference_id : null),
      tenantId: meta.tenant_id ?? null,
      currency: currencyUpper,
      paidMinorUnits: amountTotal,
      cardBrand: typeof meta.card_brand === 'string' ? meta.card_brand : 'visa',
      cardLast4: typeof meta.card_last4 === 'string' ? meta.card_last4 : null,
    };
  }

  if (eventType === 'payment_intent.succeeded') {
    if (obj.status !== 'succeeded') {
      return { actionable: false, reason: `payment_intent_status_${String(obj.status)}` };
    }
    const intentId = String(obj.id ?? '').trim();
    const amountReceived = Number(obj.amount_received ?? obj.amount ?? 0);
    const currencyUpper = String(obj.currency ?? '').trim().toUpperCase() as PaymentCurrency;
    const meta = (obj.metadata as Record<string, string> | undefined) ?? {};
    const chargesData = (
      obj.latest_charge_details as { card?: { brand?: string; last4?: string } } | undefined
    )?.card;

    return {
      actionable: true,
      eventId,
      eventType,
      providerCheckoutId: intentId,
      providerReceipt: intentId,
      orderId: meta.order_id ?? null,
      tenantId: meta.tenant_id ?? null,
      currency: currencyUpper,
      paidMinorUnits: amountReceived,
      cardBrand: chargesData?.brand ?? (typeof meta.card_brand === 'string' ? meta.card_brand : null),
      cardLast4: chargesData?.last4 ?? (typeof meta.card_last4 === 'string' ? meta.card_last4 : null),
    };
  }

  return { actionable: false, reason: `ignored_event_type_${eventType}` };
}
