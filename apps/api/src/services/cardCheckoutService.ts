import { renderSVG } from 'uqr';
import {
  asTenantId,
  type AuthPrincipal,
  type CardGatewayProvider,
  type StaffId,
  type StationType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { hmacSha256Hex, hmacSha512Hex, randomHex, timingSafeEqualStr } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { formatMoneyMinor, moneyConfigFromTenant } from '../lib/countryProfiles.ts';
import { sealTenantSecret, unsealTenantSecret } from '../lib/vault.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getTenantClientOrigin, type PublicTenantRow } from './domainService.ts';
import { buildInventoryDeductionStatements } from './inventoryService.ts';
import { creditSettledOrderAttribution } from './revenueVisibilityService.ts';

interface CardGatewayRow {
  tenant_id: string;
  active_provider: CardGatewayProvider;
  environment: 'sandbox' | 'production';
  card_enabled: number;
  paystack_public_key: string;
  paystack_secret_sealed: string;
  pesapal_consumer_key: string;
  pesapal_secret_sealed: string;
  pesapal_ipn_id: string;
  webhook_token: string;
  updated_by_staff_id: string | null;
  updated_at: string;
  stripe_publishable_key: string;
  stripe_secret_sealed: string;
  stripe_webhook_secret_sealed: string;
}

interface OrderRow {
  id: string;
  tenant_id: string;
  order_ref: string;
  table_label: string;
  guest_id: string | null;
  guest_name: string;
  guest_phone: string;
  subtotal_kes: number;
  total_kes: number;
  paid_kes: number;
  status: string;
}

interface OrderItemRow {
  id: string;
  menu_item_id: string;
  item_name: string;
  station: StationType;
  unit_price_kes: number;
  quantity: number;
  line_total_kes: number;
  notes: string;
}

interface PaymentAttemptRow {
  id: string;
  tenant_id: string;
  order_id: string;
  provider: string;
  checkout_request_id: string;
  merchant_request_id: string;
  phone_e164: string;
  expected_amount_kes: number;
  paid_amount_kes: number;
  mpesa_receipt: string;
  status: string;
}

function maskKey(val: string): string {
  const clean = val.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 6)}••••${clean.slice(-4)}`;
}

function groupItemsByStation(items: Array<{ item_name: string; quantity: number; station: StationType; notes: string }>) {
  const grouped = new Map<StationType, string[]>();
  for (const it of items) {
    const arr = grouped.get(it.station) ?? [];
    const note = it.notes ? ` (${it.notes})` : '';
    arr.push(`${it.quantity}x ${it.item_name}${note}`);
    grouped.set(it.station, arr);
  }
  const out = new Map<StationType, string>();
  for (const [station, lines] of grouped.entries()) {
    out.set(station, lines.join(', '));
  }
  return out;
}

async function getNextFifoSeq(db: D1Database, tenantId: TenantId): Promise<number> {
  const row = await db
    .prepare(`SELECT COALESCE(MAX(fifo_seq), 0) AS max_seq FROM station_tickets WHERE tenant_id = ?`)
    .bind(tenantId)
    .first<{ max_seq: number }>();
  return (row?.max_seq ?? 0) + 1;
}

/**
 * Renders an Error-Correction-H vector SVG QR code strictly scoped to the venue's own
 * client subdomain or official wa.me deep link (blocks open-redirect / phishing QR abuse).
 */
export function renderSafeVenueQrSvg(tenant: PublicTenantRow, rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!clean || clean.length > 512) {
    throw new AppError(400, 'INVALID_QR_TARGET', 'QR target URL must be between 1 and 512 characters.');
  }
  const allowedOrigin = getTenantClientOrigin(tenant).toLowerCase();
  const lower = clean.toLowerCase();
  const isSameVenue = lower.startsWith(`${allowedOrigin}/`) || lower === allowedOrigin;
  const isWaDeepLink = lower.startsWith('https://wa.me/');
  const isKraVerify = lower.startsWith('https://etims.kra.go.ke/') || lower.startsWith('https://etims-sbx.kra.go.ke/');
  if (!isSameVenue && !isWaDeepLink && !isKraVerify) {
    throw new AppError(
      403,
      'QR_ORIGIN_FORBIDDEN',
      'Sovereign QR generator only signs links belonging to this venue domain, WhatsApp, or KRA eTIMS.'
    );
  }
  return renderSVG(clean, { ecc: 'H', border: 1 });
}

async function resolveResolvedCredentials(
  env: AppEnv,
  tenantId: TenantId,
  requestedProvider?: CardGatewayProvider
): Promise<{
  row: CardGatewayRow | null;
  activeProvider: CardGatewayProvider;
  environment: 'sandbox' | 'production';
  cardEnabled: boolean;
  paystackPublicKey: string;
  paystackSecretKey: string;
  pesapalConsumerKey: string;
  pesapalConsumerSecret: string;
  pesapalIpnId: string;
  webhookToken: string;
  stripePublishableKey: string;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
}> {
  const row = await env.DB.prepare(`SELECT * FROM tenant_card_gateways WHERE tenant_id = ? LIMIT 1`)
    .bind(tenantId)
    .first<CardGatewayRow>();

  const activeProvider = requestedProvider ?? row?.active_provider ?? 'paystack';
  const environment = row?.environment ?? env.PESAPAL_ENV ?? 'production';
  const cardEnabled = row ? row.card_enabled === 1 : true;

  let paystackSecretKey = (env.PAYSTACK_SECRET_KEY ?? '').trim();
  if (row?.paystack_secret_sealed) {
    paystackSecretKey = await unsealTenantSecret(env, row.paystack_secret_sealed, `card_paystack:${tenantId}`);
  }

  let pesapalConsumerSecret = (env.PESAPAL_CONSUMER_SECRET ?? '').trim();
  if (row?.pesapal_secret_sealed) {
    pesapalConsumerSecret = await unsealTenantSecret(env, row.pesapal_secret_sealed, `card_pesapal:${tenantId}`);
  }

  // Stripe is merchant-owned only: there is deliberately no platform-wide fallback key.
  let stripeSecretKey = '';
  if (row?.stripe_secret_sealed) {
    stripeSecretKey = await unsealTenantSecret(env, row.stripe_secret_sealed, `card_stripe:${tenantId}`);
  }
  let stripeWebhookSecret = '';
  if (row?.stripe_webhook_secret_sealed) {
    stripeWebhookSecret = await unsealTenantSecret(env, row.stripe_webhook_secret_sealed, `card_stripe_wh:${tenantId}`);
  }

  return {
    row: row ?? null,
    activeProvider,
    environment,
    cardEnabled,
    stripePublishableKey: (row?.stripe_publishable_key || '').trim(),
    stripeSecretKey,
    stripeWebhookSecret,
    paystackPublicKey: (row?.paystack_public_key || env.PAYSTACK_PUBLIC_KEY || '').trim(),
    paystackSecretKey,
    pesapalConsumerKey: (row?.pesapal_consumer_key || env.PESAPAL_CONSUMER_KEY || '').trim(),
    pesapalConsumerSecret,
    pesapalIpnId: (row?.pesapal_ipn_id || env.PESAPAL_IPN_ID || '').trim(),
    webhookToken: (row?.webhook_token || '').trim(),
  };
}

export async function getCardGatewayConfig(env: AppEnv, tenantId: TenantId, tenantSlug: string) {
  const creds = await resolveResolvedCredentials(env, tenantId);
  const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
  const paystackReady = Boolean(creds.paystackSecretKey);
  const pesapalReady = Boolean(creds.pesapalConsumerKey && creds.pesapalConsumerSecret);
  const stripeReady = Boolean(creds.stripeSecretKey);

  return {
    configured: paystackReady || pesapalReady || stripeReady,
    activeProvider: creds.activeProvider,
    environment: creds.environment,
    cardEnabled: creds.cardEnabled,
    stripeReady,
    stripeWebhookConfigured: Boolean(creds.stripeWebhookSecret),
    stripePublishableKey: creds.stripePublishableKey,
    stripeSecretMasked: creds.stripeSecretKey ? maskKey(creds.stripeSecretKey) : '',
    paystackReady,
    paystackPublicKey: creds.paystackPublicKey,
    paystackSecretMasked: creds.paystackSecretKey ? maskKey(creds.paystackSecretKey) : '',
    pesapalReady,
    pesapalConsumerKeyMasked: creds.pesapalConsumerKey ? maskKey(creds.pesapalConsumerKey) : '',
    pesapalSecretMasked: creds.pesapalConsumerSecret ? maskKey(creds.pesapalConsumerSecret) : '',
    pesapalIpnId: creds.pesapalIpnId,
    webhooks: {
      stripeWebhookUrl: `${apiOrigin}/v1/webhooks/stripe/${encodeURIComponent(tenantSlug)}`,
      paystackWebhookUrl: `${apiOrigin}/v1/webhooks/paystack/${encodeURIComponent(tenantSlug)}`,
      pesapalIpnUrl: creds.webhookToken
        ? `${apiOrigin}/v1/webhooks/pesapal/${encodeURIComponent(tenantSlug)}?token=${encodeURIComponent(creds.webhookToken)}`
        : `${apiOrigin}/v1/webhooks/pesapal/${encodeURIComponent(tenantSlug)}`,
    },
    updatedAt: creds.row?.updated_at ?? null,
  };
}

export async function upsertCardGatewayConfig(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    activeProvider: CardGatewayProvider;
    environment: 'sandbox' | 'production';
    cardEnabled: boolean;
    paystackPublicKey: string;
    paystackSecretKey?: string;
    pesapalConsumerKey: string;
    pesapalConsumerSecret?: string;
    pesapalIpnId: string;
    stripePublishableKey?: string;
    stripeSecretKey?: string;
    stripeWebhookSecret?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(`SELECT * FROM tenant_card_gateways WHERE tenant_id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<CardGatewayRow>();

  const stripeSecretSealed =
    input.stripeSecretKey && input.stripeSecretKey.trim()
      ? await sealTenantSecret(env, input.stripeSecretKey.trim(), `card_stripe:${principal.tenantId}`)
      : existing?.stripe_secret_sealed ?? '';
  const stripeWebhookSecretSealed =
    input.stripeWebhookSecret && input.stripeWebhookSecret.trim()
      ? await sealTenantSecret(env, input.stripeWebhookSecret.trim(), `card_stripe_wh:${principal.tenantId}`)
      : existing?.stripe_webhook_secret_sealed ?? '';

  const paystackSecretSealed =
    input.paystackSecretKey && input.paystackSecretKey.trim()
      ? await sealTenantSecret(env, input.paystackSecretKey.trim(), `card_paystack:${principal.tenantId}`)
      : existing?.paystack_secret_sealed ?? '';

  const pesapalSecretSealed =
    input.pesapalConsumerSecret && input.pesapalConsumerSecret.trim()
      ? await sealTenantSecret(env, input.pesapalConsumerSecret.trim(), `card_pesapal:${principal.tenantId}`)
      : existing?.pesapal_secret_sealed ?? '';

  const webhookToken = existing?.webhook_token || randomHex(24);
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tenant_card_gateways (
        tenant_id, active_provider, environment, card_enabled,
        paystack_public_key, paystack_secret_sealed,
        pesapal_consumer_key, pesapal_secret_sealed, pesapal_ipn_id,
        webhook_token, updated_by_staff_id, updated_at,
        stripe_publishable_key, stripe_secret_sealed, stripe_webhook_secret_sealed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        active_provider = excluded.active_provider,
        environment = excluded.environment,
        card_enabled = excluded.card_enabled,
        paystack_public_key = CASE WHEN excluded.paystack_public_key != '' THEN excluded.paystack_public_key ELSE tenant_card_gateways.paystack_public_key END,
        paystack_secret_sealed = excluded.paystack_secret_sealed,
        pesapal_consumer_key = CASE WHEN excluded.pesapal_consumer_key != '' THEN excluded.pesapal_consumer_key ELSE tenant_card_gateways.pesapal_consumer_key END,
        pesapal_secret_sealed = excluded.pesapal_secret_sealed,
        pesapal_ipn_id = CASE WHEN excluded.pesapal_ipn_id != '' THEN excluded.pesapal_ipn_id ELSE tenant_card_gateways.pesapal_ipn_id END,
        stripe_publishable_key = CASE WHEN excluded.stripe_publishable_key != '' THEN excluded.stripe_publishable_key ELSE tenant_card_gateways.stripe_publishable_key END,
        stripe_secret_sealed = excluded.stripe_secret_sealed,
        stripe_webhook_secret_sealed = excluded.stripe_webhook_secret_sealed,
        updated_by_staff_id = excluded.updated_by_staff_id,
        updated_at = excluded.updated_at`
    ).bind(
      principal.tenantId,
      input.activeProvider,
      input.environment,
      input.cardEnabled ? 1 : 0,
      input.paystackPublicKey.trim(),
      paystackSecretSealed,
      input.pesapalConsumerKey.trim(),
      pesapalSecretSealed,
      input.pesapalIpnId.trim(),
      webhookToken,
      principal.staffId,
      nowIso,
      (input.stripePublishableKey ?? '').trim(),
      stripeSecretSealed,
      stripeWebhookSecretSealed
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'erp.card_gateway.upserted',
      resourceType: 'tenant_card_gateways',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        activeProvider: input.activeProvider,
        environment: input.environment,
        cardEnabled: input.cardEnabled,
        updatedPaystackSecret: Boolean(input.paystackSecretKey?.trim()),
        updatedPesapalSecret: Boolean(input.pesapalConsumerSecret?.trim()),
      },
    }),
  ]);

  return getCardGatewayConfig(env, principal.tenantId, principal.tenantSlug);
}

async function getPesapalToken(
  baseUrl: string,
  consumerKey: string,
  consumerSecret: string,
  fetchFn: typeof fetch
): Promise<string> {
  const res = await fetchFn(`${baseUrl}/api/Auth/RequestToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ consumer_key: consumerKey, consumer_secret: consumerSecret }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
  if (!res.ok || !data.token) {
    throw new AppError(
      502,
      'PESAPAL_AUTH_FAILED',
      data.error?.message || 'Could not authenticate with Pesapal v3 card gateway.'
    );
  }
  return data.token;
}

const STRIPE_ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

function toStripeUnitAmount(storedMinor: number, tenantExponent: number, currency: string): number {
  const stripeExp = STRIPE_ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2;
  const diff = stripeExp - tenantExponent;
  if (diff > 0) return Math.round(storedMinor * Math.pow(10, diff));
  if (diff < 0) return Math.round(storedMinor / Math.pow(10, -diff));
  return Math.round(storedMinor);
}

function fromStripeUnitAmount(stripeAmount: number, tenantExponent: number, currency: string): number {
  const stripeExp = STRIPE_ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2;
  const diff = stripeExp - tenantExponent;
  if (diff > 0) return Math.round(stripeAmount / Math.pow(10, diff));
  if (diff < 0) return Math.round(stripeAmount * Math.pow(10, -diff));
  return Math.round(stripeAmount);
}

export async function initiateOrderCardCheckout(
  env: AppEnv,
  tenant: PublicTenantRow,
  orderId: string,
  input: { customerEmail?: string; provider?: CardGatewayProvider },
  actorStaffId: StaffId | null,
  actorRole: string,
  meta: RequestMeta,
  fetchImpl?: typeof fetch
) {
  const tenantId = asTenantId(tenant.id);
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(orderId, tenantId)
    .first<OrderRow>();

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found for this venue.');
  }
  if (order.status === 'paid' || order.status === 'preparing' || order.status === 'dispatched') {
    throw new AppError(409, 'ORDER_ALREADY_PAID', `Order ${order.order_ref} is already settled.`);
  }
  if (order.status === 'void' || order.status === 'refund_flagged') {
    throw new AppError(409, 'ORDER_NOT_PAYABLE', `Order ${order.order_ref} cannot accept payments in status '${order.status}'.`);
  }

  const remainingKes = Math.max(0, order.total_kes - (order.paid_kes ?? 0));
  if (remainingKes <= 0) {
    throw new AppError(409, 'ORDER_ALREADY_PAID', `Order ${order.order_ref} has zero remaining balance.`);
  }

  const clientOrigin = getTenantClientOrigin(tenant);
  const payAtTableUrl = `${clientOrigin}/pay?order=${encodeURIComponent(order.id)}`;
  const payAtTableQrSvg = renderSafeVenueQrSvg(tenant, payAtTableUrl);

  const creds = await resolveResolvedCredentials(env, tenantId, input.provider);
  const fetchFn = fetchImpl ?? fetch;

  // Choose active configured provider (auto-fallback if another merchant-owned provider is configured)
  let chosen: CardGatewayProvider | null = null;
  if (creds.cardEnabled) {
    if (creds.activeProvider === 'stripe' && creds.stripeSecretKey) {
      chosen = 'stripe';
    } else if (creds.activeProvider === 'paystack' && creds.paystackSecretKey) {
      chosen = 'paystack';
    } else if (creds.activeProvider === 'pesapal' && creds.pesapalConsumerKey && creds.pesapalConsumerSecret) {
      chosen = 'pesapal';
    } else if (creds.stripeSecretKey) {
      chosen = 'stripe';
    } else if (creds.paystackSecretKey) {
      chosen = 'paystack';
    } else if (creds.pesapalConsumerKey && creds.pesapalConsumerSecret) {
      chosen = 'pesapal';
    }
  }

  if (!chosen) {
    return {
      orderId: order.id,
      orderRef: order.order_ref,
      expectedAmountKes: remainingKes,
      mode: 'pay_at_table_qr' as const,
      provider: null,
      reference: null,
      checkoutUrl: payAtTableUrl,
      payAtTableUrl,
      payAtTableQrSvg,
      cardQrSvg: payAtTableQrSvg,
      message:
        'Pay@Table QR is ready. Link Stripe, Paystack, or Pesapal in Setup to unlock direct Visa / Mastercard / Apple Pay checkout.',
    };
  }

  const reference = `CRD-${order.order_ref}-${randomHex(4).toUpperCase()}`;
  const money = moneyConfigFromTenant(tenant);
  const safeHost = clientOrigin.replace(/^https?:\/\//i, '').split('/')[0] || `${tenant.slug}.7starlabs.com`;
  const customerEmail =
    input.customerEmail && input.customerEmail.includes('@')
      ? input.customerEmail.trim()
      : `guest.${order.order_ref.toLowerCase()}@${safeHost}`;
  const callbackUrl = `${payAtTableUrl}&card_ref=${encodeURIComponent(reference)}&provider=${chosen}`;

  let checkoutUrl = '';
  let checkoutRequestId = reference;
  let merchantRequestId: string = chosen;

  if (chosen === 'stripe') {
    const stripeForm = new URLSearchParams();
    stripeForm.set('mode', 'payment');
    stripeForm.set('payment_method_types[0]', 'card');
    stripeForm.set('line_items[0][price_data][currency]', money.currency.toLowerCase());
    stripeForm.set(
      'line_items[0][price_data][unit_amount]',
      String(toStripeUnitAmount(remainingKes, money.exponent, money.currency))
    );
    stripeForm.set('line_items[0][price_data][product_data][name]', `${tenant.business_name} Order ${order.order_ref}`);
    stripeForm.set('line_items[0][price_data][product_data][description]', `Ref: ${order.table_label}`);
    stripeForm.set('line_items[0][quantity]', '1');
    stripeForm.set('success_url', `${payAtTableUrl}&session_id={CHECKOUT_SESSION_ID}&provider=stripe`);
    stripeForm.set('cancel_url', payAtTableUrl);
    stripeForm.set('client_reference_id', reference);
    stripeForm.set('customer_email', customerEmail);
    stripeForm.set('metadata[tenant_id]', tenant.id);
    stripeForm.set('metadata[tenant_slug]', tenant.slug);
    stripeForm.set('metadata[order_id]', order.id);
    stripeForm.set('metadata[order_ref]', order.order_ref);

    const res = await fetchFn('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: stripeForm.toString(),
      signal: AbortSignal.timeout(12_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };
    if (!res.ok || !json.id || !json.url) {
      throw new AppError(
        502,
        'CARD_CHECKOUT_INIT_FAILED',
        json.error?.message || 'Stripe card checkout session could not be initialized.'
      );
    }
    checkoutUrl = json.url;
    checkoutRequestId = json.id;
    merchantRequestId = `stripe:${reference}`;
  } else if (chosen === 'paystack') {
    const res = await fetchFn('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.paystackSecretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: customerEmail,
        amount: remainingKes * (money.exponent === 0 ? 100 : 1), // provider subunits (KES has no stored decimals; 2-decimal currencies are already in minor units)
        currency: money.currency,
        reference,
        callback_url: callbackUrl,
        channels: ['card', 'apple_pay', 'mobile_money'],
        metadata: {
          tenant_id: tenant.id,
          tenant_slug: tenant.slug,
          order_id: order.id,
          order_ref: order.order_ref,
          table_label: order.table_label,
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; access_code?: string; reference?: string };
    };
    if (!res.ok || !json.status || !json.data?.authorization_url) {
      throw new AppError(
        502,
        'CARD_CHECKOUT_INIT_FAILED',
        json.message || 'Paystack KES card checkout could not be initialized.'
      );
    }
    checkoutUrl = json.data.authorization_url;
    checkoutRequestId = json.data.reference || reference;
    merchantRequestId = `paystack:${json.data.access_code || reference}`;
  } else {
    const pesapalBase =
      creds.environment === 'sandbox' ? 'https://cybqa.pesapal.com/pesapalv3' : 'https://pay.pesapal.com/v3';
    const bearer = await getPesapalToken(pesapalBase, creds.pesapalConsumerKey, creds.pesapalConsumerSecret, fetchFn);
    const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');

    let ipnId = creds.pesapalIpnId;
    if (!ipnId) {
      const ipnUrl = creds.webhookToken
        ? `${apiOrigin}/v1/webhooks/pesapal/${encodeURIComponent(tenant.slug)}?token=${encodeURIComponent(creds.webhookToken)}`
        : `${apiOrigin}/v1/webhooks/pesapal/${encodeURIComponent(tenant.slug)}`;
      const ipnRes = await fetchFn(`${pesapalBase}/api/URLSetup/RegisterIPN`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearer}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ url: ipnUrl, ipn_notification_type: 'GET' }),
        signal: AbortSignal.timeout(10_000),
      });
      const ipnData = (await ipnRes.json().catch(() => ({}))) as { ipn_id?: string };
      if (ipnRes.ok && ipnData.ipn_id) {
        ipnId = ipnData.ipn_id;
        await env.DB.prepare(`UPDATE tenant_card_gateways SET pesapal_ipn_id = ? WHERE tenant_id = ?`)
          .bind(ipnId, tenantId)
          .run();
      }
    }

    const submitRes = await fetchFn(`${pesapalBase}/api/Transactions/SubmitOrderRequest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        id: reference,
        currency: money.currency,
        amount: remainingKes / Math.pow(10, money.exponent),
        description: `${tenant.business_name} Order ${order.order_ref} (${order.table_label})`,
        callback_url: callbackUrl,
        notification_id: ipnId,
        billing_address: {
          email_address: customerEmail,
          phone_number: order.guest_phone || '',
          first_name: order.guest_name.split(' ')[0] || 'Guest',
          last_name: order.guest_name.split(' ').slice(1).join(' ') || 'VIP',
          country_code: 'KE',
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const submitData = (await submitRes.json().catch(() => ({}))) as {
      order_tracking_id?: string;
      redirect_url?: string;
      error?: { message?: string };
    };
    if (!submitRes.ok || !submitData.redirect_url || !submitData.order_tracking_id) {
      throw new AppError(
        502,
        'CARD_CHECKOUT_INIT_FAILED',
        submitData.error?.message || 'Pesapal v3 Visa/Mastercard checkout could not be initialized.'
      );
    }
    checkoutUrl = submitData.redirect_url;
    checkoutRequestId = submitData.order_tracking_id;
    merchantRequestId = `pesapal:${reference}`;
  }

  const attemptId = `pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO payment_attempts (
        id, tenant_id, order_id, provider, checkout_request_id, merchant_request_id,
        phone_e164, expected_amount_kes, status, result_desc, created_at, updated_at
      ) VALUES (?, ?, ?, 'card_gateway', ?, ?, ?, ?, 'initiated', ?, ?, ?)`
    ).bind(
      attemptId,
      tenantId,
      order.id,
      checkoutRequestId,
      merchantRequestId,
      order.guest_phone || 'card_guest',
      remainingKes,
      `${chosen.toUpperCase()} ${money.currency} card checkout initialized`,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId,
      actorRole,
      action: 'card.checkout_initiated',
      resourceType: 'order',
      resourceId: order.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        attemptId,
        provider: chosen,
        checkoutRequestId,
        reference,
        expectedAmountKes: remainingKes,
      },
    }),
  ]);

  const providerLabel = chosen === 'stripe' ? 'Stripe' : chosen === 'paystack' ? 'Paystack' : 'Pesapal';
  return {
    attemptId,
    orderId: order.id,
    orderRef: order.order_ref,
    expectedAmountKes: remainingKes,
    mode: 'card_live' as const,
    provider: chosen,
    reference: checkoutRequestId,
    merchantReference: reference,
    checkoutUrl,
    payAtTableUrl,
    payAtTableQrSvg,
    cardQrSvg: renderSafeVenueQrSvg(tenant, `${payAtTableUrl}&autocard=1`),
    message: `${providerLabel} Visa / Mastercard / Apple Pay checkout ready (${formatMoneyMinor(remainingKes, money)}).`,
  };
}

export async function verifyAndSettleCardPayment(
  env: AppEnv,
  tenant: PublicTenantRow,
  params: {
    orderId?: string;
    reference: string;
    orderTrackingId?: string;
  },
  meta: RequestMeta,
  fetchImpl?: typeof fetch
) {
  const tenantId = asTenantId(tenant.id);
  const lookupKey = (params.orderTrackingId || params.reference).trim();  const altRef = params.reference.trim();
  const verifyMoney = moneyConfigFromTenant(tenant);

  const attempt = await env.DB.prepare(
    `SELECT * FROM payment_attempts
     WHERE tenant_id = ? AND provider = 'card_gateway'
       AND (checkout_request_id = ? OR checkout_request_id = ? OR merchant_request_id = ? OR merchant_request_id = ? OR merchant_request_id = ?)
     ORDER BY created_at DESC LIMIT 1`
  )
    .bind(tenantId, lookupKey, altRef, `pesapal:${altRef}`, `paystack:${altRef}`, `stripe:${altRef}`)
    .first<PaymentAttemptRow>();

  if (!attempt) {
    throw new AppError(404, 'CARD_ATTEMPT_NOT_FOUND', `Card payment attempt '${lookupKey}' was not found for this venue.`);
  }
  if (params.orderId && attempt.order_id !== params.orderId) {
    throw new AppError(403, 'ORDER_ATTEMPT_MISMATCH', 'Card reference does not belong to the requested order.');
  }

  if (attempt.status === 'settled') {
    return {
      settled: true,
      idempotentReplay: true,
      orderId: attempt.order_id,
      providerReceipt: attempt.mpesa_receipt,
      paidAmountKes: attempt.paid_amount_kes,
      tickets: [] as Array<{ id: string; station: StationType; fifoSeq: number; itemsSummary: string }>,
    };
  }

  const isStripe = attempt.merchant_request_id.startsWith('stripe:');
  const isPesapal = attempt.merchant_request_id.startsWith('pesapal:');
  const verifiedProvider: CardGatewayProvider = isStripe ? 'stripe' : isPesapal ? 'pesapal' : 'paystack';
  const creds = await resolveResolvedCredentials(env, tenantId, verifiedProvider);
  const fetchFn = fetchImpl ?? fetch;

  let verifiedSuccess = false;
  let verifiedCurrency = '';
  let paidAmountKes = 0;
  let providerReceipt = '';
  let rawVerifyJson = '{}';

  if (isStripe) {
    if (!creds.stripeSecretKey) {
      throw new AppError(503, 'CARD_GATEWAY_UNCONFIGURED', 'Stripe secret key is not configured for verification.');
    }
    const res = await fetchFn(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(attempt.checkout_request_id)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${creds.stripeSecretKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      payment_status?: string;
      status?: string;
      currency?: string;
      amount_total?: number;
      payment_intent?: string | { id?: string } | null;
    };
    rawVerifyJson = JSON.stringify(json).slice(0, 4000);
    verifiedSuccess = Boolean(res.ok && json.payment_status === 'paid');
    verifiedCurrency = String(json.currency ?? '').toUpperCase();
    paidAmountKes = fromStripeUnitAmount(Number(json.amount_total ?? 0), verifyMoney.exponent, verifiedCurrency || verifyMoney.currency);
    const piId =
      typeof json.payment_intent === 'string'
        ? json.payment_intent
        : json.payment_intent && typeof json.payment_intent.id === 'string'
          ? json.payment_intent.id
          : attempt.checkout_request_id;
    providerReceipt = `STR-${String(piId || attempt.checkout_request_id).trim().toUpperCase()}`;
  } else if (!isPesapal) {
    if (!creds.paystackSecretKey) {
      throw new AppError(503, 'CARD_GATEWAY_UNCONFIGURED', 'Paystack secret key is not configured for verification.');
    }
    const res = await fetchFn(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(attempt.checkout_request_id)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${creds.paystackSecretKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      data?: {
        status?: string;
        currency?: string;
        amount?: number;
        reference?: string;
        id?: number | string;
        gateway_response?: string;
      };
    };
    rawVerifyJson = JSON.stringify(json).slice(0, 4000);
    verifiedSuccess = Boolean(res.ok && json.status && json.data?.status === 'success');
    verifiedCurrency = String(json.data?.currency ?? '').toUpperCase();
    paidAmountKes = Math.round(Number(json.data?.amount ?? 0) / (verifyMoney.exponent === 0 ? 100 : 1));
    providerReceipt = `PSK-${String(json.data?.reference || attempt.checkout_request_id).trim().toUpperCase()}`;
  } else {
    if (!creds.pesapalConsumerKey || !creds.pesapalConsumerSecret) {
      throw new AppError(503, 'CARD_GATEWAY_UNCONFIGURED', 'Pesapal credentials are not configured for verification.');
    }
    const pesapalBase =
      creds.environment === 'sandbox' ? 'https://cybqa.pesapal.com/pesapalv3' : 'https://pay.pesapal.com/v3';
    const bearer = await getPesapalToken(pesapalBase, creds.pesapalConsumerKey, creds.pesapalConsumerSecret, fetchFn);
    const res = await fetchFn(
      `${pesapalBase}/api/Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(attempt.checkout_request_id)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      payment_status_description?: string;
      status_code?: number;
      amount?: number;
      currency?: string;
      confirmation_code?: string;
    };
    rawVerifyJson = JSON.stringify(json).slice(0, 4000);
    const desc = String(json.payment_status_description ?? '').toLowerCase();
    verifiedSuccess = Boolean(res.ok && (json.status_code === 1 || desc === 'completed'));
    verifiedCurrency = String(json.currency ?? '').toUpperCase();
    paidAmountKes = Math.round(Number(json.amount ?? 0) * Math.pow(10, verifyMoney.exponent));
    providerReceipt = `PSP-${String(json.confirmation_code || attempt.checkout_request_id).trim().toUpperCase()}`;
  }

  const nowIso = new Date().toISOString();

  if (!verifiedSuccess) {
    await env.DB.prepare(
      `UPDATE payment_attempts SET result_desc = ?, raw_callback_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
    )
      .bind('Card payment not yet completed at provider', rawVerifyJson, nowIso, attempt.id, tenantId)
      .run();
    return {
      settled: false,
      idempotentReplay: false,
      orderId: attempt.order_id,
      providerReceipt: '',
      paidAmountKes: 0,
      tickets: [] as Array<{ id: string; station: StationType; fifoSeq: number; itemsSummary: string }>,
    };
  }

  if (verifiedCurrency !== verifyMoney.currency) {
    throw new AppError(
      422,
      'INVALID_PAYMENT_CURRENCY',
      `Pay-first rule requires ${verifyMoney.currency} currency; card gateway reported '${verifiedCurrency || 'UNKNOWN'}'.`
    );
  }

  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(attempt.order_id, tenantId)
    .first<OrderRow>();
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order linked to card payment attempt no longer exists.');
  }

  const alreadyPaid = Math.max(0, Number(order.paid_kes ?? 0));
  const expectedAttemptKes = Math.max(1, Number(attempt.expected_amount_kes || order.total_kes - alreadyPaid));

  if (paidAmountKes < expectedAttemptKes || alreadyPaid + paidAmountKes < order.total_kes) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE payment_attempts
         SET status = 'underpaid', paid_amount_kes = ?, mpesa_receipt = ?, result_desc = ?, raw_callback_json = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(
        paidAmountKes,
        providerReceipt,
        `Card underpayment rejected: paid ${formatMoneyMinor(paidAmountKes, verifyMoney)} < expected ${formatMoneyMinor(expectedAttemptKes, verifyMoney)}`,
        rawVerifyJson,
        nowIso,
        attempt.id,
        tenantId
      ),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: null,
        actorRole: 'card_webhook',
        action: 'card.underpayment_rejected',
        resourceType: 'order',
        resourceId: order.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { expectedAttemptKes, paidAmountKes, providerReceipt },
      }),
    ]);
    throw new AppError(
      422,
      'UNDERPAYMENT_REJECTED',
      `Pay-first rule violated on card checkout: paid ${formatMoneyMinor(paidAmountKes, verifyMoney)} < expected ${formatMoneyMinor(expectedAttemptKes, verifyMoney)}.`
    );
  }

  const existingLedger = await env.DB.prepare(
    `SELECT id, order_id FROM payment_ledger WHERE tenant_id = ? AND provider_receipt = ? LIMIT 1`
  )
    .bind(tenantId, providerReceipt)
    .first<{ id: string; order_id: string }>();

  if (existingLedger) {
    if (existingLedger.order_id === order.id) {
      await env.DB.prepare(
        `UPDATE payment_attempts SET status = 'settled', paid_amount_kes = ?, mpesa_receipt = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
      )
        .bind(paidAmountKes, providerReceipt, nowIso, attempt.id, tenantId)
        .run();
      return {
        settled: true,
        idempotentReplay: true,
        orderId: order.id,
        orderRef: order.order_ref,
        tableLabel: order.table_label,
        providerReceipt,
        paidAmountKes,
        tickets: [] as Array<{ id: string; station: StationType; fifoSeq: number; itemsSummary: string }>,
      };
    }
    throw new AppError(409, 'DUPLICATE_RECEIPT', `Card receipt '${providerReceipt}' was already reconciled.`);
  }

  const [orderItemsRes, nextSeq] = await Promise.all([
    env.DB.prepare(`SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ?`)
      .bind(order.id, tenantId)
      .all<OrderItemRow>(),
    getNextFifoSeq(env.DB, tenantId),
  ]);

  const stationGroups = groupItemsByStation(orderItemsRes.results);
  const ledgerId = `ldg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const pointsEarned = Math.max(10, Math.floor(paidAmountKes / 100));

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE payment_attempts
       SET status = 'settled', paid_amount_kes = ?, mpesa_receipt = ?, result_code = 0, result_desc = 'Card Verified & Settled', raw_callback_json = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(paidAmountKes, providerReceipt, rawVerifyJson, nowIso, attempt.id, tenantId),
    env.DB.prepare(
      `INSERT INTO payment_ledger (
        id, tenant_id, order_id, entry_type, direction, expected_amount_kes, amount_kes,
        provider_receipt, idempotency_key, verified_by_server, actor_staff_id, note, created_at
      ) VALUES (?, ?, ?, 'card_pdq', 'credit', ?, ?, ?, ?, 1, NULL, ?, ?)`
    ).bind(
      ledgerId,
      tenantId,
      order.id,
      expectedAttemptKes,
      paidAmountKes,
      providerReceipt,
      `card_cb:${attempt.checkout_request_id}`,
      `${isStripe ? 'Stripe' : isPesapal ? 'Pesapal' : 'Paystack'} Visa/Mastercard Pay@Table verified`,
      nowIso
    ),
    env.DB.prepare(
      `UPDATE orders
       SET status = 'paid', paid_kes = ?, mpesa_receipt = ?, paid_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(alreadyPaid + paidAmountKes, providerReceipt, nowIso, nowIso, order.id, tenantId),
  ];

  let seq = nextSeq;
  const spawnedTickets: Array<{ id: string; station: StationType; fifoSeq: number; itemsSummary: string }> = [];
  for (const [station, summary] of stationGroups.entries()) {
    const ticketId = `tkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO station_tickets (id, tenant_id, order_id, order_ref, station, table_label, items_summary, status, fifo_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
      ).bind(ticketId, tenantId, order.id, order.order_ref, station, order.table_label, summary, seq, nowIso)
    );
    spawnedTickets.push({ id: ticketId, station, fifoSeq: seq, itemsSummary: summary });
    seq++;
  }

  if (order.guest_id) {
    stmts.push(
      env.DB.prepare(
        `UPDATE guests
         SET loyalty_points = loyalty_points + ?, total_spend_kes = total_spend_kes + ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(pointsEarned, paidAmountKes, nowIso, order.guest_id, tenantId)
    );
  }

  const invDeduct = await buildInventoryDeductionStatements(
    env.DB,
    tenantId,
    orderItemsRes.results.map((oi) => ({
      menuItemId: oi.menu_item_id,
      itemName: oi.item_name,
      quantity: oi.quantity,
    })),
    order.id,
    order.order_ref,
    null,
    nowIso
  );
  stmts.push(...invDeduct.statements);

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId,
      eventType: 'order.paid',
      aggregateId: order.id,
      payload: {
        orderId: order.id,
        orderRef: order.order_ref,
        tableLabel: order.table_label,
        guestName: order.guest_name,
        guestPhone: order.guest_phone,
        paidAmountKes,
        paymentMethod: 'card_pdq',
        providerReceipt,
        pointsEarned,
        tickets: spawnedTickets,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: null,
      actorRole: 'card_webhook',
      action: 'card.payment_settled',
      resourceType: 'order',
      resourceId: order.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        ledgerId,
        provider: verifiedProvider,
        providerReceipt,
        paidAmountKes,
        ticketsSpawned: spawnedTickets.length,
      },
    })
  );

  await env.DB.batch(stmts);
  await creditSettledOrderAttribution(env, tenantId, order.id);

  return {
    settled: true,
    idempotentReplay: false,
    orderId: order.id,
    orderRef: order.order_ref,
    tableLabel: order.table_label,
    providerReceipt,
    paidAmountKes,
    tickets: spawnedTickets,
  };
}

export async function handlePaystackWebhook(
  env: AppEnv,
  tenant: PublicTenantRow,
  rawBodyBytes: Uint8Array,
  signatureHex: string,
  meta: RequestMeta,
  fetchImpl?: typeof fetch
) {
  const tenantId = asTenantId(tenant.id);
  const creds = await resolveResolvedCredentials(env, tenantId, 'paystack');
  if (!creds.paystackSecretKey) {
    throw new AppError(503, 'CARD_GATEWAY_UNCONFIGURED', 'Paystack webhook secret is not configured for this venue.');
  }
  const cleanSig = signatureHex.trim().toLowerCase();
  if (!cleanSig) {
    throw new AppError(401, 'INVALID_CARD_WEBHOOK_SIGNATURE', 'Missing x-paystack-signature header.');
  }
  const expectedSig = await hmacSha512Hex(creds.paystackSecretKey, rawBodyBytes);
  if (!(await timingSafeEqualStr(cleanSig, expectedSig))) {
    throw new AppError(401, 'INVALID_CARD_WEBHOOK_SIGNATURE', 'Invalid Paystack HMAC-SHA512 webhook signature.');
  }

  let parsed: { event?: string; data?: { reference?: string } };
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBodyBytes)) as { event?: string; data?: { reference?: string } };
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Paystack webhook body must be valid JSON.');
  }

  if (parsed.event !== 'charge.success' || !parsed.data?.reference) {
    return { ignored: true, event: parsed.event ?? 'unknown' };
  }

  return verifyAndSettleCardPayment(
    env,
    tenant,
    { reference: parsed.data.reference },
    meta,
    fetchImpl
  );
}

export async function handlePesapalWebhook(
  env: AppEnv,
  tenant: PublicTenantRow,
  providedToken: string,
  orderTrackingId: string,
  merchantReference: string,
  meta: RequestMeta,
  fetchImpl?: typeof fetch
) {
  const tenantId = asTenantId(tenant.id);
  const creds = await resolveResolvedCredentials(env, tenantId, 'pesapal');
  if (creds.webhookToken) {
    if (!providedToken || !(await timingSafeEqualStr(providedToken.trim(), creds.webhookToken))) {
      throw new AppError(401, 'INVALID_CARD_WEBHOOK_TOKEN', 'Invalid Pesapal IPN authentication token.');
    }
  }
  if (!orderTrackingId.trim()) {
    throw new AppError(400, 'MISSING_ORDER_TRACKING_ID', 'Pesapal IPN requires OrderTrackingId.');
  }
  return verifyAndSettleCardPayment(
    env,
    tenant,
    {
      reference: merchantReference || orderTrackingId,
      orderTrackingId,
    },
    meta,
    fetchImpl
  );
}

export async function handleStripeWebhook(
  env: AppEnv,
  tenant: PublicTenantRow,
  rawBodyBytes: Uint8Array,
  stripeSignatureHeader: string,
  meta: RequestMeta,
  fetchImpl?: typeof fetch
) {
  const tenantId = asTenantId(tenant.id);
  const creds = await resolveResolvedCredentials(env, tenantId, 'stripe');
  if (!creds.stripeWebhookSecret || !creds.stripeSecretKey) {
    throw new AppError(
      503,
      'CARD_GATEWAY_UNCONFIGURED',
      'Stripe secret key and webhook signing secret must be configured for this business.'
    );
  }

  const rawHeader = stripeSignatureHeader.trim();
  if (!rawHeader) {
    throw new AppError(401, 'INVALID_CARD_WEBHOOK_SIGNATURE', 'Missing Stripe-Signature header.');
  }

  let timestampStr = '';
  const v1Signatures: string[] = [];
  for (const part of rawHeader.split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === 't' && /^\d+$/.test(val)) {
      timestampStr = val;
    } else if (key === 'v1' && /^[0-9a-fA-F]{64}$/.test(val)) {
      v1Signatures.push(val.toLowerCase());
    }
  }

  if (!timestampStr || v1Signatures.length === 0) {
    throw new AppError(401, 'INVALID_CARD_WEBHOOK_SIGNATURE', 'Malformed Stripe-Signature header.');
  }

  const timestampSec = Number(timestampStr);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestampSec) || Math.abs(nowSec - timestampSec) > 300) {
    throw new AppError(
      401,
      'INVALID_CARD_WEBHOOK_SIGNATURE',
      'Stripe webhook timestamp is outside the 5-minute replay protection window.'
    );
  }

  const rawBodyText = new TextDecoder().decode(rawBodyBytes);
  const expectedSig = await hmacSha256Hex(creds.stripeWebhookSecret, `${timestampStr}.${rawBodyText}`);
  let sigMatched = false;
  for (const candidate of v1Signatures) {
    if (await timingSafeEqualStr(candidate, expectedSig)) {
      sigMatched = true;
      break;
    }
  }
  if (!sigMatched) {
    throw new AppError(401, 'INVALID_CARD_WEBHOOK_SIGNATURE', 'Invalid Stripe HMAC-SHA256 webhook signature.');
  }

  let parsed: {
    type?: string;
    data?: { object?: { id?: string; client_reference_id?: string; payment_status?: string } };
  };
  try {
    parsed = JSON.parse(rawBodyText) as typeof parsed;
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Stripe webhook body must be valid JSON.');
  }

  const eventType = String(parsed.type ?? 'unknown');
  const sessionId = String(parsed.data?.object?.id ?? '').trim();
  if (
    (eventType !== 'checkout.session.completed' && eventType !== 'checkout.session.async_payment_succeeded') ||
    !sessionId
  ) {
    return { ignored: true, event: eventType };
  }

  return verifyAndSettleCardPayment(
    env,
    tenant,
    { reference: sessionId },
    meta,
    fetchImpl
  );
}
