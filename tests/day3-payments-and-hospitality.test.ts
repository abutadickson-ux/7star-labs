import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asTenantId } from '@7star/contracts';
import { base64UrlToBytes, hashPasswordPbkdf2 } from '@7star/auth';
import { applyPendingMigrations, withTenantTransaction } from '@7star/db';
import {
  clearDarajaTokenCache,
  clearPayPalTokenCache,
  signStripeWebhookHeaderForTest,
} from '@7star/payments';
import type { VaultKeyConfig } from '@7star/vault';
import { createCoreApiApp } from '../apps/core-api/src/index.ts';
import { createEmbeddedPostgresPool } from './helpers/pglitePool.ts';

function arrayBufferToPkcs8Pem(der: ArrayBuffer): string {
  const bytes = new Uint8Array(der);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  const b64 = btoa(bin);
  const lines = b64.match(/.{1,64}/g) ?? [];
  return ['-----BEGIN PRIVATE KEY-----', ...lines, '-----END PRIVATE KEY-----'].join('\n');
}

describe('7Star Labs Monorepo — Day 3 Multi-Rail Payments (Daraja, Stripe/Visa, PayPal, Visa PDQ) & Hospitality OS Gate', () => {
  let dbHandle!: Awaited<ReturnType<typeof createEmbeddedPostgresPool>>;
  let app!: ReturnType<typeof createCoreApiApp>;
  let walletPublicKey!: CryptoKey;

  const vaultCfg: VaultKeyConfig = {
    masterKey: '7star-day3-production-vault-master-key-64-chars-entropy-verified!',
    environment: 'production',
  };
  const jwtSecret = '7star-day3-hs256-jwt-signing-secret-minimum-32-chars-verified!!';

  const founderEmail = 'founder@7starlabs.com';
  const founderPassword = '7Star!Founder#2026';

  const hqStripeWebhookSecret = 'whsec_hq_7star_test_secret_day3_verified';
  const venueStripeWebhookSecret = 'whsec_venue_azure_test_secret_day3_verified';

  // Stateful mock gateway tracking for Daraja, Stripe, and PayPal HTTP calls
  let darajaForceNext401 = false;
  let darajaOauthCalls = 0;
  let stkCounter = 0;
  let stripeSessionCounter = 0;
  let stripeIntentCounter = 0;
  let paypalOrderCounter = 0;
  const paypalOrdersStore = new Map<
    string,
    { referenceId: string; customId: string; currency: string; value: string }
  >();

  const mockPaymentGatewaysFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // 1. Safaricom Daraja OAuth & STK Push
    if (url.includes('safaricom.co.ke/oauth/v1/generate')) {
      darajaOauthCalls += 1;
      return new Response(
        JSON.stringify({ access_token: `daraja_tok_${darajaOauthCalls}`, expires_in: '3599' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('safaricom.co.ke/mpesa/stkpush/v1/processrequest')) {
      if (darajaForceNext401) {
        darajaForceNext401 = false;
        return new Response(JSON.stringify({ errorMessage: 'Invalid Access Token' }), { status: 401 });
      }
      stkCounter += 1;
      return new Response(
        JSON.stringify({
          MerchantRequestID: `mrq_${stkCounter}`,
          CheckoutRequestID: `ws_CO_DAY3_${stkCounter}`,
          ResponseCode: '0',
          CustomerMessage: 'Success. Request accepted for processing',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 2. Stripe Checkout Sessions & PaymentIntents (Visa / Mastercard)
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      stripeSessionCounter += 1;
      const id = `cs_test_7star_${stripeSessionCounter}`;
      return new Response(
        JSON.stringify({
          id,
          url: `https://checkout.stripe.com/c/pay/${id}`,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === 'https://api.stripe.com/v1/payment_intents') {
      stripeIntentCounter += 1;
      const id = `pi_test_7star_${stripeIntentCounter}`;
      return new Response(
        JSON.stringify({
          id,
          client_secret: `${id}_secret_visa_day3`,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 3. PayPal OAuth2 & Orders v2 (Create + Capture)
    if (url.includes('paypal.com/v1/oauth2/token')) {
      return new Response(
        JSON.stringify({ access_token: 'paypal_oauth_day3_tok', expires_in: 32400 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/v2/checkout/orders') && init?.method === 'POST') {
      paypalOrderCounter += 1;
      const ppId = `PP_ORD_DAY3_${paypalOrderCounter}`;
      const body = JSON.parse(String(init.body ?? '{}')) as {
        purchase_units?: Array<{
          reference_id?: string;
          custom_id?: string;
          amount?: { currency_code?: string; value?: string };
        }>;
      };
      const unit = body.purchase_units?.[0];
      paypalOrdersStore.set(ppId, {
        referenceId: unit?.reference_id ?? '',
        customId: unit?.custom_id ?? '',
        currency: unit?.amount?.currency_code ?? 'USD',
        value: unit?.amount?.value ?? '0.00',
      });
      return new Response(
        JSON.stringify({
          id: ppId,
          status: 'CREATED',
          links: [{ rel: 'approve', href: `https://www.sandbox.paypal.com/checkoutnow?token=${ppId}` }],
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const ppCaptureMatch = /\/v2\/checkout\/orders\/([^/]+)\/capture$/.exec(url);
    if (ppCaptureMatch && init?.method === 'POST') {
      const ppId = decodeURIComponent(ppCaptureMatch[1]!);
      const saved = paypalOrdersStore.get(ppId);
      if (!saved) {
        return new Response(JSON.stringify({ name: 'RESOURCE_NOT_FOUND' }), { status: 404 });
      }
      return new Response(
        JSON.stringify({
          id: ppId,
          status: 'COMPLETED',
          payment_source: { card: { brand: 'VISA', last_digits: '4916' } },
          purchase_units: [
            {
              reference_id: saved.referenceId,
              custom_id: saved.customId,
              payments: {
                captures: [
                  {
                    id: `CAP_${ppId}`,
                    status: 'COMPLETED',
                    amount: {
                      currency_code: saved.currency,
                      value: saved.value,
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected external fetch URL in Day 3 test: ${url}`);
  };

  let founderToken = '';
  let venueATenantId = '';
  let venueADarajaWebhookToken = '';
  let venueAClientId = '';
  let venueASubscriptionId = '';
  let venueAOwnerToken = '';
  let bartenderToken = '';
  let cashierToken = '';
  let managerToken = '';

  let venueBTenantId = '';
  let venueBOwnerToken = '';

  let itemNyamaId = '';
  let itemHennessyId = '';
  let itemDawaId = '';
  let itemDjShoutId = '';
  let settledGuestId = '';

  async function apiJson<T = Record<string, unknown>>(
    method: string,
    path: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string> }
  ): Promise<{ status: number; json: T }> {
    const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
    if (opts?.token) {
      headers['Authorization'] = `Bearer ${opts.token}`;
    }
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await app.request(`http://localhost${path}`, {
      method,
      headers,
      ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const json = (await res.json()) as T;
    return { status: res.status, json };
  }

  beforeAll(async () => {
    clearDarajaTokenCache();
    clearPayPalTokenCache();

    dbHandle = await createEmbeddedPostgresPool();
    const applied = await applyPendingMigrations(dbHandle.pool);
    expect(applied).toContain('0004_day3_multirail_payments_and_venue_ops.sql');

    const founderHash = await hashPasswordPbkdf2(founderPassword);
    const client = await dbHandle.pool.connect();
    try {
      await client.query(
        `INSERT INTO platform.principals (
           id, email, phone_e164, full_name, password_hash, is_founder_admin, active
         ) VALUES ($1, $2, $3, $4, $5, TRUE, TRUE)`,
        ['prc_founder_day3', founderEmail, '254758667974', '7Star Founder', founderHash]
      );
    } finally {
      client.release();
    }

    app = createCoreApiApp({
      pool: dbHandle.pool,
      authConfig: {
        jwtSigningSecret: jwtSecret,
        vault: vaultCfg,
      },
      hqConfig: {
        platformBaseDomain: '7starlabs.com',
        vault: vaultCfg,
        paymentRails: {
          publicApiBaseUrl: 'https://api.7starlabs.com',
          publicAppBaseUrl: 'https://hq.7starlabs.com',
          daraja: {
            environment: 'sandbox',
            consumerKey: 'hq_daraja_ck_test',
            consumerSecret: 'hq_daraja_cs_test',
            shortcode: '174379',
            passkey: 'hq_daraja_passkey_test',
          },
          stripe: {
            secretKey: 'sk_test_hq_7star_mock_key',
            webhookSecret: hqStripeWebhookSecret,
          },
          paypal: {
            environment: 'sandbox',
            clientId: 'hq_paypal_client_id_mock',
            clientSecret: 'hq_paypal_client_secret_mock',
          },
          fetchImpl: mockPaymentGatewaysFetch,
        },
      },
    });
  });

  afterAll(async () => {
    await dbHandle.close();
  });

  it('1. provisions two isolated venues, seals dedicated Stripe/PayPal/Daraja/Wallet secrets in AES-256-GCM vault, onboards station-scoped staff & catalog', async () => {
    const fLogin = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { email: founderEmail, password: founderPassword },
    });
    expect(fLogin.status).toBe(200);
    founderToken = fLogin.json.accessToken;

    // Provision Venue A (Azure Marina)
    const provA = await apiJson<{
      provisioned: {
        clientId: string;
        tenantId: string;
        subscriptionId: string;
        oneTimeSecrets: { mpesaWebhookTokenOnce: string };
      };
    }>('POST', '/v1/hq/clients/provision', {
      token: founderToken,
      body: {
        clientLegalName: 'Azure Marina Hospitality Group Ltd',
        productSlug: 'hospitality_os',
        tenantSlug: 'azure_marina',
        businessDisplayName: 'Azure Marina Lounge',
        location: 'Nyali, Mombasa',
        planTier: 'growth',
        ownerUsername: 'owner',
        ownerFullName: 'Hassan Omar',
        ownerPhone: '0711222333',
        ownerPassword: 'Hassan!StrongPass#2026',
        mpesaShortcode: '409988',
      },
    });
    expect(provA.status).toBe(201);
    venueATenantId = provA.json.provisioned.tenantId;
    venueAClientId = provA.json.provisioned.clientId;
    venueASubscriptionId = provA.json.provisioned.subscriptionId;
    venueADarajaWebhookToken = provA.json.provisioned.oneTimeSecrets.mpesaWebhookTokenOnce;

    // Provision Venue B (Coral Bay) for PostgreSQL RLS isolation checks
    const provB = await apiJson<{ provisioned: { tenantId: string } }>(
      'POST',
      '/v1/hq/clients/provision',
      {
        token: founderToken,
        body: {
          clientLegalName: 'Coral Bay Resort Ltd',
          productSlug: 'hospitality_os',
          tenantSlug: 'coral_bay',
          businessDisplayName: 'Coral Bay Club',
          location: 'Diani Beach',
          planTier: 'starter',
          ownerUsername: 'owner',
          ownerFullName: 'Grace Mwangi',
          ownerPhone: '0799888777',
          ownerPassword: 'Grace!StrongPass#2026',
        },
      }
    );
    expect(provB.status).toBe(201);
    venueBTenantId = provB.json.provisioned.tenantId;

    // Generate ephemeral 2048-bit RSA keypair in memory for RS256 Google Wallet pass test
    const rsaPair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify']
    );
    walletPublicKey = rsaPair.publicKey;
    const pkcs8Der = await crypto.subtle.exportKey('pkcs8', rsaPair.privateKey);
    const walletSaJson = JSON.stringify({
      client_email: 'wallet-signer@7star-labs.iam.gserviceaccount.com',
      private_key: arrayBufferToPkcs8Pem(pkcs8Der),
      issuer_id: '3388000000077777777',
    });

    // Seal dedicated venue payment credentials into AES-256-GCM vault
    const secretsToSeal = [
      { secretKind: 'stripe_secret_key', plaintextSecret: 'sk_test_venue_azure_dedicated_key' },
      { secretKind: 'stripe_webhook_secret', plaintextSecret: venueStripeWebhookSecret },
      { secretKind: 'paypal_client_id', plaintextSecret: 'azure_paypal_client_id_01' },
      { secretKind: 'paypal_client_secret', plaintextSecret: 'azure_paypal_client_secret_01' },
      { secretKind: 'google_wallet_service_account_json', plaintextSecret: walletSaJson },
    ] as const;

    for (const s of secretsToSeal) {
      const res = await apiJson('PUT', `/v1/hq/tenants/${venueATenantId}/vault`, {
        token: founderToken,
        body: { productSlug: 'hospitality_os', ...s },
      });
      expect(res.status).toBe(200);
    }

    // Authenticate Venue A owner & Venue B owner
    const loginA = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { tenantSlug: 'azure_marina', username: 'owner', password: 'Hassan!StrongPass#2026' },
    });
    expect(loginA.status).toBe(200);
    venueAOwnerToken = loginA.json.accessToken;

    const loginB = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { tenantSlug: 'coral_bay', username: 'owner', password: 'Grace!StrongPass#2026' },
    });
    expect(loginB.status).toBe(200);
    venueBOwnerToken = loginB.json.accessToken;

    // Onboard station-scoped bartender, cashier, and floor manager at Venue A
    const staffSpecs = [
      {
        username: 'bar_kevin',
        fullName: 'Kevin Otieno',
        phone: '0712000111',
        password: 'Kevin!BarStaff#2026',
        role: 'bartender',
      },
      {
        username: 'cashier_lucy',
        fullName: 'Lucy Njeri',
        phone: '0712000222',
        password: 'Lucy!Cashier#2026',
        role: 'cashier',
      },
      {
        username: 'mgr_brian',
        fullName: 'Brian Kiprop',
        phone: '0712000333',
        password: 'Brian!Manager#2026',
        role: 'manager',
      },
    ] as const;

    for (const st of staffSpecs) {
      const created = await apiJson('POST', `/v1/venues/${venueATenantId}/staff`, {
        token: venueAOwnerToken,
        body: st,
      });
      expect(created.status).toBe(201);
    }

    bartenderToken = (
      await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
        body: { tenantSlug: 'azure_marina', username: 'bar_kevin', password: 'Kevin!BarStaff#2026' },
      })
    ).json.accessToken;

    cashierToken = (
      await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
        body: { tenantSlug: 'azure_marina', username: 'cashier_lucy', password: 'Lucy!Cashier#2026' },
      })
    ).json.accessToken;

    managerToken = (
      await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
        body: { tenantSlug: 'azure_marina', username: 'mgr_brian', password: 'Brian!Manager#2026' },
      })
    ).json.accessToken;

    // Seed multi-station catalog (Kitchen + Bar with stockQty=1 for Auto-86 + Bar cocktail + DJ)
    const nyama = await apiJson<{ item: { id: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/catalog`,
      {
        token: venueAOwnerToken,
        body: {
          sku: 'NYAMA-PLATTER',
          name: 'Signature Coastal Grill Platter',
          category: 'Mains',
          station: 'kitchen',
          priceKes: 4_500,
        },
      }
    );
    expect(nyama.status).toBe(201);
    itemNyamaId = nyama.json.item.id;

    const hennessy = await apiJson<{ item: { id: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/catalog`,
      {
        token: venueAOwnerToken,
        body: {
          sku: 'HENNESSY-VSOP',
          name: 'Hennessy VSOP 750ml',
          category: 'Cognac',
          station: 'bar',
          priceKes: 18_000,
          stockQty: 1,
        },
      }
    );
    expect(hennessy.status).toBe(201);
    itemHennessyId = hennessy.json.item.id;

    const dawa = await apiJson<{ item: { id: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/catalog`,
      {
        token: venueAOwnerToken,
        body: {
          sku: 'COCKTAIL-DAWA',
          name: 'Marina Spiced Dawa',
          category: 'Cocktails',
          station: 'bar',
          priceKes: 1_200,
          stockQty: 30,
        },
      }
    );
    expect(dawa.status).toBe(201);
    itemDawaId = dawa.json.item.id;

    const dj = await apiJson<{ item: { id: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/catalog`,
      {
        token: venueAOwnerToken,
        body: {
          sku: 'DJ-VIP-SHOUT',
          name: 'DJ Booth VIP Dedication & Request',
          category: 'Entertainment',
          station: 'dj',
          priceKes: 2_500,
        },
      }
    );
    expect(dj.status).toBe(201);
    itemDjShoutId = dj.json.item.id;
  });

  it('2. Rail #1 (M-Pesa Daraja STK): enforces zero KDS before pay, self-heals 401 OAuth, rejects underpayment, settles multi-station order & Auto-86s last bottle', async () => {
    // Create Order #1 (4,500 + 18,000 + 2,500 = KES 25,000 -> upgrades guest straight to Gold VIP on settlement!)
    const ordRes = await apiJson<{
      order: { orderId: string; totalKes: number; status: string; kdsTicketsQueued: number };
    }>('POST', `/v1/venues/${venueATenantId}/orders`, {
      body: {
        idempotencyKey: 'idem_day3_ord_mpesa_1',
        tableLabel: 'VIP-1',
        guestName: 'Zuri Njoroge',
        guestPhone: '0722999888',
        items: [
          { catalogItemId: itemNyamaId, quantity: 1 },
          { catalogItemId: itemHennessyId, quantity: 1 },
          { catalogItemId: itemDjShoutId, quantity: 1 },
        ],
      },
    });
    expect(ordRes.status).toBe(201);
    expect(ordRes.json.order.totalKes).toBe(25_000);
    expect(ordRes.json.order.status).toBe('pending_payment');
    expect(ordRes.json.order.kdsTicketsQueued).toBe(0);
    const order1Id = ordRes.json.order.orderId;

    // Idempotent order creation replay returns 200 with exact same orderId
    const replayOrd = await apiJson<{ order: { orderId: string; idempotentReplay: boolean } }>(
      'POST',
      `/v1/venues/${venueATenantId}/orders`,
      {
        body: {
          idempotencyKey: 'idem_day3_ord_mpesa_1',
          tableLabel: 'VIP-1',
          guestName: 'Zuri Njoroge',
          items: [{ catalogItemId: itemNyamaId, quantity: 1 }],
        },
      }
    );
    expect(replayOrd.status).toBe(200);
    expect(replayOrd.json.order.orderId).toBe(order1Id);
    expect(replayOrd.json.order.idempotentReplay).toBe(true);

    // Verify ZERO station tickets exist in KDS while order is pending_payment!
    const unpaidTickets = await apiJson<{ tickets: unknown[] }>(
      'GET',
      `/v1/venues/${venueATenantId}/kds/tickets`,
      { token: managerToken }
    );
    expect(unpaidTickets.json.tickets).toHaveLength(0);

    // Trigger simulated Daraja HTTP 401 on first STK push -> proves automatic OAuth token refresh self-heal!
    darajaForceNext401 = true;
    const oauthBefore = darajaOauthCalls;
    const stk1 = await apiJson<{ checkout: { providerCheckoutId: string; provider: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/orders/${order1Id}/checkout`,
      {
        body: { paymentMethod: 'mpesa_stk', currency: 'KES' },
      }
    );
    expect(stk1.status).toBe(201);
    expect(stk1.json.checkout.provider).toBe('daraja');
    expect(darajaOauthCalls).toBe(oauthBefore + 2); // Initial OAuth + forced 401 self-heal refresh

    // Forged Daraja webhook token MUST fail with 401
    const forgedCb = await apiJson('POST', `/v1/webhooks/daraja/${venueATenantId}?token=forged_bad`, {
      body: {
        Body: {
          stkCallback: {
            CheckoutRequestID: stk1.json.checkout.providerCheckoutId,
            ResultCode: 0,
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: 25_000 },
                { Name: 'MpesaReceiptNumber', Value: 'FORGED123' },
              ],
            },
          },
        },
      },
    });
    expect(forgedCb.status).toBe(401);

    // UNDERPAID Daraja callback (KES 24,900 < KES 25,000) MUST reject with 422 & keep 0 KDS tickets!
    const underpaidCb = await apiJson<{ error: { code: string } }>(
      'POST',
      `/v1/webhooks/daraja/${venueATenantId}`,
      {
        headers: { 'X-Daraja-Webhook-Token': venueADarajaWebhookToken },
        body: {
          Body: {
            stkCallback: {
              CheckoutRequestID: stk1.json.checkout.providerCheckoutId,
              ResultCode: 0,
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: 24_900 },
                  { Name: 'MpesaReceiptNumber', Value: 'SJK24900UNDER' },
                  { Name: 'PhoneNumber', Value: 254722999888 },
                ],
              },
            },
          },
        },
      }
    );
    expect(underpaidCb.status).toBe(422);
    expect(underpaidCb.json.error.code).toBe('PAY_FIRST_UNDERPAID_REJECTED');

    const stillNoTickets = await apiJson<{ tickets: unknown[] }>(
      'GET',
      `/v1/venues/${venueATenantId}/kds/tickets`,
      { token: managerToken }
    );
    expect(stillNoTickets.json.tickets).toHaveLength(0);

    // Re-initiate STK Push & send valid full KES 25,000 callback
    const stk2 = await apiJson<{ checkout: { providerCheckoutId: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/orders/${order1Id}/checkout`,
      {
        body: { paymentMethod: 'mpesa_stk', currency: 'KES' },
      }
    );
    expect(stk2.status).toBe(201);

    const paidCb = await apiJson<{
      settled: boolean;
      stationTickets: Array<{ station: string }>;
      auto86dCatalogItemIds: string[];
      guestId: string;
      loyaltyPointsAwarded: number;
      vipTier: string;
    }>('POST', `/v1/webhooks/daraja/${venueATenantId}`, {
      headers: { 'X-Daraja-Webhook-Token': venueADarajaWebhookToken },
      body: {
        Body: {
          stkCallback: {
            CheckoutRequestID: stk2.json.checkout.providerCheckoutId,
            ResultCode: 0,
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: 25_000 },
                { Name: 'MpesaReceiptNumber', Value: 'SJK25000VALID' },
                { Name: 'PhoneNumber', Value: 254722999888 },
              ],
            },
          },
        },
      },
    });
    expect(paidCb.status).toBe(200);
    expect(paidCb.json.settled).toBe(true);
    expect(paidCb.json.stationTickets.map((t) => t.station)).toEqual(['kitchen', 'bar', 'dj']);
    expect(paidCb.json.auto86dCatalogItemIds).toEqual([itemHennessyId]);
    expect(paidCb.json.loyaltyPointsAwarded).toBe(250);
    expect(paidCb.json.vipTier).toBe('gold');
    settledGuestId = paidCb.json.guestId;

    // Ordering the Auto-86'd Hennessy VSOP now fails closed with 409 ITEM_SOLD_OUT_86D!
    const soldOutOrder = await apiJson<{ error: { code: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/orders`,
      {
        body: {
          idempotencyKey: 'idem_day3_sold_out_check',
          tableLabel: 'T2',
          items: [{ catalogItemId: itemHennessyId, quantity: 1 }],
        },
      }
    );
    expect(soldOutOrder.status).toBe(409);
    expect(soldOutOrder.json.error.code).toBe('ITEM_SOLD_OUT_86D');
  });

  it('3. Rail #2 (Stripe / Visa Cards): supports Checkout Sessions & PaymentIntents, verifies Stripe-Signature HMAC, ignores unpaid events & settles idempotently', async () => {
    // Create Order #2 (2x Dawa = 2,400 + 1x Nyama = 4,500 -> KES 6,900)
    const ordRes = await apiJson<{ order: { orderId: string; totalKes: number } }>(
      'POST',
      `/v1/venues/${venueATenantId}/orders`,
      {
        body: {
          idempotencyKey: 'idem_day3_ord_stripe_visa',
          tableLabel: 'VIP-2',
          guestName: 'Zuri Njoroge',
          guestPhone: '0722999888',
          items: [
            { catalogItemId: itemDawaId, quantity: 2 },
            { catalogItemId: itemNyamaId, quantity: 1 },
          ],
        },
      }
    );
    expect(ordRes.status).toBe(201);
    expect(ordRes.json.order.totalKes).toBe(6_900);
    const order2Id = ordRes.json.order.orderId;

    // Test embedded Visa Card PaymentIntent mode first
    const intentCheckout = await apiJson<{
      checkout: {
        provider: string;
        currency: string;
        expectedMinorUnits: number;
        clientSecret: string | null;
      };
    }>('POST', `/v1/venues/${venueATenantId}/orders/${order2Id}/checkout`, {
      body: {
        paymentMethod: 'stripe_card',
        currency: 'USD',
        stripeMode: 'payment_intent',
        customerEmail: 'zuri@example.com',
      },
    });
    expect(intentCheckout.status).toBe(201);
    expect(intentCheckout.json.checkout.currency).toBe('USD');
    // ceil(6900 * 100 / 130) = 5308 cents ($53.08)
    expect(intentCheckout.json.checkout.expectedMinorUnits).toBe(5_308);
    expect(intentCheckout.json.checkout.clientSecret).toContain('_secret_visa_day3');

    // Now create Hosted Stripe Visa Checkout Session
    const sessionCheckout = await apiJson<{
      checkout: {
        providerCheckoutId: string;
        checkoutUrl: string | null;
        expectedMinorUnits: number;
      };
    }>('POST', `/v1/venues/${venueATenantId}/orders/${order2Id}/checkout`, {
      body: {
        paymentMethod: 'stripe_card',
        currency: 'USD',
        stripeMode: 'checkout_session',
        customerEmail: 'zuri@example.com',
      },
    });
    expect(sessionCheckout.status).toBe(201);
    expect(sessionCheckout.json.checkout.checkoutUrl).toContain('https://checkout.stripe.com/');
    const csId = sessionCheckout.json.checkout.providerCheckoutId;

    // 1) Tampered Stripe-Signature MUST fail with 401
    const paidPayload = JSON.stringify({
      id: 'evt_visa_paid_day3_01',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: csId,
          payment_intent: 'pi_visa_settled_01',
          payment_status: 'paid',
          amount_total: 5_308,
          currency: 'usd',
          client_reference_id: order2Id,
          metadata: {
            order_id: order2Id,
            tenant_id: venueATenantId,
            card_brand: 'visa',
            card_last4: '4242',
          },
        },
      },
    });

    const badSigRes = await app.request(
      `http://localhost/v1/webhooks/stripe/${venueATenantId}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Stripe-Signature': 't=1700000000,v1=0000000000000000000000000000000000000000000000000000000000000000',
        },
        body: paidPayload,
      }
    );
    expect(badSigRes.status).toBe(401);

    // 2) Official Stripe rule: checkout.session.completed with payment_status='unpaid' MUST NOT fulfill!
    const unpaidPayload = JSON.stringify({
      id: 'evt_visa_unpaid_day3',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: csId,
          payment_status: 'unpaid',
          amount_total: 5_308,
          currency: 'usd',
        },
      },
    });
    const unpaidSig = await signStripeWebhookHeaderForTest(unpaidPayload, venueStripeWebhookSecret);
    const unpaidRes = await app.request(
      `http://localhost/v1/webhooks/stripe/${venueATenantId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': unpaidSig },
        body: unpaidPayload,
      }
    );
    expect(unpaidRes.status).toBe(200);
    const unpaidJson = (await unpaidRes.json()) as { settled: boolean; ignored: boolean };
    expect(unpaidJson.settled).toBe(false);
    expect(unpaidJson.ignored).toBe(true);

    // 3) Valid signed Visa payment_status='paid' webhook settles Order #2 & queues KDS tickets!
    const validSig = await signStripeWebhookHeaderForTest(paidPayload, venueStripeWebhookSecret);
    const validRes = await app.request(
      `http://localhost/v1/webhooks/stripe/${venueATenantId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': validSig },
        body: paidPayload,
      }
    );
    expect(validRes.status).toBe(200);
    const validJson = (await validRes.json()) as {
      settled: boolean;
      idempotentReplay: boolean;
      cardBrand: string;
      cardLast4: string;
      stationTickets: Array<{ station: string }>;
    };
    expect(validJson.settled).toBe(true);
    expect(validJson.idempotentReplay).toBe(false);
    expect(validJson.cardBrand).toBe('visa');
    expect(validJson.cardLast4).toBe('4242');
    expect(validJson.stationTickets.map((t) => t.station)).toEqual(['kitchen', 'bar']);

    // 4) Duplicate Stripe webhook delivery (same event.id) is deduplicated cleanly
    const dupRes = await app.request(
      `http://localhost/v1/webhooks/stripe/${venueATenantId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': validSig },
        body: paidPayload,
      }
    );
    expect(dupRes.status).toBe(200);
    const dupJson = (await dupRes.json()) as { settled: boolean; idempotentReplay: boolean };
    expect(dupJson.settled).toBe(true);
    expect(dupJson.idempotentReplay).toBe(true);
  });

  it('4. Rail #3 (PayPal Orders v2) & Rail #4 (Physical Visa Card PDQ + HQ SaaS Stripe/PayPal Billing): settles end-to-end with server FX quoting', async () => {
    // Order #3 paid via PayPal Orders v2 (3x Dawa = KES 3,600 -> auto-quoted in USD!)
    const ord3 = await apiJson<{ order: { orderId: string; totalKes: number } }>(
      'POST',
      `/v1/venues/${venueATenantId}/orders`,
      {
        body: {
          idempotencyKey: 'idem_day3_ord_paypal',
          tableLabel: 'T4',
          guestName: 'Liam Carter',
          items: [{ catalogItemId: itemDawaId, quantity: 3 }],
        },
      }
    );
    expect(ord3.status).toBe(201);
    expect(ord3.json.order.totalKes).toBe(3_600);

    const ppCheckout = await apiJson<{
      checkout: {
        provider: string;
        currency: string;
        expectedMinorUnits: number;
        providerCheckoutId: string;
        checkoutUrl: string;
      };
    }>('POST', `/v1/venues/${venueATenantId}/orders/${ord3.json.order.orderId}/checkout`, {
      body: {
        paymentMethod: 'paypal_order',
        // Requesting KES on PayPal automatically converts to PayPal-supported USD via server FX!
        currency: 'KES',
      },
    });
    expect(ppCheckout.status).toBe(201);
    expect(ppCheckout.json.checkout.provider).toBe('paypal');
    expect(ppCheckout.json.checkout.currency).toBe('USD');
    // ceil(3600 * 100 / 130) = 2770 cents ($27.70)
    expect(ppCheckout.json.checkout.expectedMinorUnits).toBe(2_770);
    expect(ppCheckout.json.checkout.checkoutUrl).toContain('paypal.com/checkoutnow');

    const ppCapture = await apiJson<{
      settled: {
        settled: boolean;
        idempotentReplay: boolean;
        provider: string;
        currency: string;
        paidMinorUnits: number;
        cardBrand: string;
        cardLast4: string;
      };
    }>(
      'POST',
      `/v1/venues/${venueATenantId}/payments/paypal/${ppCheckout.json.checkout.providerCheckoutId}/capture`,
      { body: { idempotencyKey: 'idem_pp_cap_1' } }
    );
    expect(ppCapture.status).toBe(200);
    expect(ppCapture.json.settled.settled).toBe(true);
    expect(ppCapture.json.settled.idempotentReplay).toBe(false);
    expect(ppCapture.json.settled.provider).toBe('paypal');
    expect(ppCapture.json.settled.currency).toBe('USD');
    expect(ppCapture.json.settled.paidMinorUnits).toBe(2_770);
    expect(ppCapture.json.settled.cardBrand).toBe('visa');
    expect(ppCapture.json.settled.cardLast4).toBe('4916');

    // Order #4 paid in-venue at Cashier POS via Physical Visa Card PDQ (`visa_card_pdq`)
    const ord4 = await apiJson<{ order: { orderId: string; totalKes: number } }>(
      'POST',
      `/v1/venues/${venueATenantId}/orders`,
      {
        token: cashierToken,
        body: {
          idempotencyKey: 'idem_day3_ord_visa_pdq',
          tableLabel: 'T1',
          guestName: 'Walk-In VIP',
          items: [{ catalogItemId: itemDawaId, quantity: 2 }],
        },
      }
    );
    expect(ord4.status).toBe(201);

    const pdqSettle = await apiJson<{
      settled: {
        settled: boolean;
        paymentMethod: string;
        cardBrand: string;
        cardLast4: string;
        settledAmountKes: number;
      };
    }>('POST', `/v1/venues/${venueATenantId}/orders/${ord4.json.order.orderId}/settle-counter`, {
      token: cashierToken,
      body: {
        idempotencyKey: 'idem_pdq_settle_01',
        paymentMethod: 'visa_card_pdq',
        paidAmountKes: 2_400,
        providerReceipt: 'VISA-PDQ-AUTH-88412',
        cardBrand: 'visa',
        cardLast4: '8899',
      },
    });
    expect(pdqSettle.status).toBe(200);
    expect(pdqSettle.json.settled.settled).toBe(true);
    expect(pdqSettle.json.settled.paymentMethod).toBe('visa_card_pdq');
    expect(pdqSettle.json.settled.cardBrand).toBe('visa');
    expect(pdqSettle.json.settled.cardLast4).toBe('8899');

    // 7Star Labs HQ B2B SaaS Retainer Invoices settled via Stripe Visa & PayPal!
    const hqInvStripe = await apiJson<{ invoice: { id: string; totalAmountKes: number } }>(
      'POST',
      '/v1/hq/invoices',
      {
        token: founderToken,
        body: {
          clientId: venueAClientId,
          subscriptionId: venueASubscriptionId,
          invoiceKind: 'monthly_retainer',
          totalAmountKes: 30_000,
        },
      }
    );
    expect(hqInvStripe.status).toBe(201);

    const hqStripeCo = await apiJson<{
      checkout: { providerCheckoutId: string; expectedMinorUnits: number; currency: string };
    }>('POST', `/v1/hq/invoices/${hqInvStripe.json.invoice.id}/checkout`, {
      token: founderToken,
      body: { paymentMethod: 'stripe_card', currency: 'USD' },
    });
    expect(hqStripeCo.status).toBe(201);

    const hqStripePayload = JSON.stringify({
      id: 'evt_hq_stripe_retainer_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: hqStripeCo.json.checkout.providerCheckoutId,
          payment_intent: 'pi_hq_retainer_visa_1',
          payment_status: 'paid',
          amount_total: hqStripeCo.json.checkout.expectedMinorUnits,
          currency: 'usd',
          client_reference_id: hqInvStripe.json.invoice.id,
          metadata: {
            order_id: hqInvStripe.json.invoice.id,
            card_brand: 'visa',
            card_last4: '1111',
          },
        },
      },
    });
    const hqSig = await signStripeWebhookHeaderForTest(hqStripePayload, hqStripeWebhookSecret);
    const hqWhRes = await app.request('http://localhost/v1/webhooks/stripe/hq', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': hqSig },
      body: hqStripePayload,
    });
    expect(hqWhRes.status).toBe(200);

    // Issue HQ Addon Invoice & settle via PayPal Orders v2
    const hqInvPayPal = await apiJson<{ invoice: { id: string } }>('POST', '/v1/hq/invoices', {
      token: founderToken,
      body: {
        clientId: venueAClientId,
        invoiceKind: 'addon',
        totalAmountKes: 13_000,
      },
    });
    const hqPpCo = await apiJson<{ checkout: { providerCheckoutId: string } }>(
      'POST',
      `/v1/hq/invoices/${hqInvPayPal.json.invoice.id}/checkout`,
      {
        token: founderToken,
        body: { paymentMethod: 'paypal_order', currency: 'USD' },
      }
    );
    expect(hqPpCo.status).toBe(201);

    const hqPpCap = await apiJson<{ settled: { processed: boolean; paidAmountKes: number } }>(
      'POST',
      `/v1/hq/payments/paypal/${hqPpCo.json.checkout.providerCheckoutId}/capture`,
      {
        token: founderToken,
        body: { idempotencyKey: 'hq_pp_cap_addon_1' },
      }
    );
    expect(hqPpCap.status).toBe(200);
    expect(hqPpCap.json.settled.processed).toBe(true);
    expect(hqPpCap.json.settled.paidAmountKes).toBe(13_000);

    const hqOverview = await apiJson<{
      overview: { financials: { totalCollectedRevenueKes: number } };
    }>('GET', '/v1/hq/overview', { token: founderToken });
    expect(hqOverview.json.overview.financials.totalCollectedRevenueKes).toBe(43_000);
  });

  it('5. enforces strict FIFO KDS queue & station-scope RBAC, capacity-guarded VIP reservations, verified RS256 Google Wallet passes & PostgreSQL RLS isolation', async () => {
    // Bartender (`stationScope = 'bar'`) CANNOT query kitchen queue
    const crossStationList = await apiJson<{ error: { code: string } }>(
      'GET',
      `/v1/venues/${venueATenantId}/kds/tickets?station=kitchen`,
      { token: bartenderToken }
    );
    expect(crossStationList.status).toBe(403);
    expect(crossStationList.json.error.code).toBe('STATION_SCOPE_FORBIDDEN');

    // Bartender lists bar tickets in strict FIFO order (4 bar tickets from Orders 1..4)
    const barList = await apiJson<{
      tickets: Array<{ id: string; order_id: string; station: string; status: string }>;
    }>('GET', `/v1/venues/${venueATenantId}/kds/tickets`, { token: bartenderToken });
    expect(barList.status).toBe(200);
    expect(barList.json.tickets.length).toBe(4);
    expect(barList.json.tickets.every((t) => t.station === 'bar')).toBe(true);

    const firstBarTicket = barList.json.tickets[0]!;
    const secondBarTicket = barList.json.tickets[1]!;

    // Jumping the FIFO queue (starting secondBarTicket before firstBarTicket) MUST fail with 409 FIFO_QUEUE_VIOLATION!
    const fifoViolation = await apiJson<{ error: { code: string } }>(
      'PATCH',
      `/v1/venues/${venueATenantId}/kds/tickets/${secondBarTicket.id}`,
      {
        token: bartenderToken,
        body: { nextStatus: 'preparing' },
      }
    );
    expect(fifoViolation.status).toBe(409);
    expect(fifoViolation.json.error.code).toBe('FIFO_QUEUE_VIOLATION');

    // Bartender trying managerOverrideFifo=true STILL fails because role is 'bartender'!
    const unauthorizedOverride = await apiJson<{ error: { code: string } }>(
      'PATCH',
      `/v1/venues/${venueATenantId}/kds/tickets/${secondBarTicket.id}`,
      {
        token: bartenderToken,
        body: { nextStatus: 'preparing', managerOverrideFifo: true },
      }
    );
    expect(unauthorizedOverride.status).toBe(409);

    // Floor Manager CAN authorize FIFO override with audit trail!
    const mgrOverride = await apiJson<{
      ticket: { status: string; fifoOverridden: boolean; parentOrderStatus: string };
    }>('PATCH', `/v1/venues/${venueATenantId}/kds/tickets/${secondBarTicket.id}`, {
      token: managerToken,
      body: { nextStatus: 'preparing', managerOverrideFifo: true },
    });
    expect(mgrOverride.status).toBe(200);
    expect(mgrOverride.json.ticket.fifoOverridden).toBe(true);
    expect(mgrOverride.json.ticket.parentOrderStatus).toBe('preparing');

    // Complete ALL 3 station tickets (kitchen, bar, dj) for Order #1 -> parent order rolls up to 'dispatched'!
    const allTickets = await apiJson<{
      tickets: Array<{ id: string; order_id: string; station: string }>;
    }>('GET', `/v1/venues/${venueATenantId}/kds/tickets`, { token: managerToken });
    const order1Tickets = allTickets.json.tickets.filter(
      (t) => t.order_id === firstBarTicket.order_id
    );
    expect(order1Tickets).toHaveLength(3);

    for (const t of order1Tickets) {
      for (const st of ['preparing', 'ready', 'dispatched'] as const) {
        const res = await apiJson('PATCH', `/v1/venues/${venueATenantId}/kds/tickets/${t.id}`, {
          token: managerToken,
          body: { nextStatus: st },
        });
        expect(res.status).toBe(200);
      }
    }

    const order1AfterKds = await apiJson<{ order: { status: string } }>(
      'GET',
      `/v1/venues/${venueATenantId}/orders/${firstBarTicket.order_id}`
    );
    expect(order1AfterKds.json.order.status).toBe('dispatched');

    // VIP Booth Reservations + HMAC Door Check-In QR
    const zonesRes = await apiJson<{
      zones: Array<{ id: string; name: string; capacity: number }>;
    }>('GET', `/v1/venues/${venueATenantId}/zones`);
    const vipZone = zonesRes.json.zones.find((z) => z.name === 'VIP Lounge')!;
    expect(vipZone).toBeDefined();

    for (let i = 1; i <= vipZone.capacity; i++) {
      const rsv = await apiJson<{
        reservation: { reservationCode: string; doorQrToken: string; status: string };
      }>('POST', `/v1/venues/${venueATenantId}/reservations`, {
        body: {
          zoneId: vipZone.id,
          guestName: `VIP Guest ${i}`,
          guestPhone: `073300010${i}`,
          partySize: 4,
          reservationDate: '2026-12-31',
          timeSlot: '21:00',
        },
      });
      expect(rsv.status).toBe(201);
      expect(rsv.json.reservation.doorQrToken).toMatch(/^VIP-[0-9A-F]{6}\.[0-9a-f]{32}$/);
    }

    // Exceeding VIP Lounge slot capacity MUST reject with 409 ZONE_SLOT_AT_CAPACITY
    const overCap = await apiJson<{ error: { code: string } }>(
      'POST',
      `/v1/venues/${venueATenantId}/reservations`,
      {
        body: {
          zoneId: vipZone.id,
          guestName: 'Overflow Guest',
          guestPhone: '0733999999',
          partySize: 4,
          reservationDate: '2026-12-31',
          timeSlot: '21:00',
        },
      }
    );
    expect(overCap.status).toBe(409);
    expect(overCap.json.error.code).toBe('ZONE_SLOT_AT_CAPACITY');

    // Issue RS256 Google Wallet VIP Pass and cryptographically verify the RS256 JWT signature!
    const passRes = await apiJson<{
      pass: {
        mode: string;
        vipTier: string;
        loyaltyPoints: number;
        saveUrl: string;
        jwt: string;
      };
    }>('POST', `/v1/venues/${venueATenantId}/guests/${settledGuestId}/wallet-pass`, {
      token: managerToken,
    });
    expect(passRes.status).toBe(200);
    expect(passRes.json.pass.mode).toBe('rs256_live');
    expect(passRes.json.pass.vipTier).toBe('gold');
    expect(passRes.json.pass.loyaltyPoints).toBe(319); // 250 + 69 points
    expect(passRes.json.pass.saveUrl).toContain('https://pay.google.com/gp/v/save/');

    const jwtParts = passRes.json.pass.jwt.split('.');
    expect(jwtParts).toHaveLength(3);
    const signedBytes = new TextEncoder().encode(`${jwtParts[0]}.${jwtParts[1]}`);
    const signedBuf = new ArrayBuffer(signedBytes.byteLength);
    new Uint8Array(signedBuf).set(signedBytes);
    const sigBytes = base64UrlToBytes(jwtParts[2]!);

    const rs256Valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      walletPublicKey,
      sigBytes.buffer,
      signedBuf
    );
    expect(rs256Valid).toBe(true);

    // Cross-Tenant Isolation Proof (API RBAC + PostgreSQL Engine FORCE ROW LEVEL SECURITY)
    const crossApi = await apiJson<{ error: { code: string } }>(
      'GET',
      `/v1/venues/${venueATenantId}/kds/tickets`,
      { token: venueBOwnerToken }
    );
    expect(crossApi.status).toBe(403);
    expect(crossApi.json.error.code).toBe('CROSS_TENANT_FORBIDDEN');

    const rlsCounts = await withTenantTransaction(
      dbHandle.pool,
      asTenantId(venueBTenantId),
      async (tx) => {
        const orders = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hospitality.orders`);
        const ledger = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hospitality.payment_ledger`);
        const tickets = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hospitality.station_tickets`);
        const guests = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hospitality.guests`);
        return {
          orders: Number(orders.rows[0]?.c ?? -1),
          ledger: Number(ledger.rows[0]?.c ?? -1),
          tickets: Number(tickets.rows[0]?.c ?? -1),
          guests: Number(guests.rows[0]?.c ?? -1),
        };
      }
    );
    expect(rlsCounts).toEqual({ orders: 0, ledger: 0, tickets: 0, guests: 0 });
  });
});
