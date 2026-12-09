#!/usr/bin/env node
/**
 * 7Star Enterprise Hospitality OS — Phase 3 Live Production Verification Suite
 *
 * Verifies:
 * 1. Main domain purity (`https://7starlabs.com` & `https://www.7starlabs.com` remain 100% pure 7Star Labs SaaS)
 * 2. Dedicated white-label client subdomain (`https://tribe.7starlabs.com` portals, public APIs, rotating QR links)
 * 3. Reserved platform hostname & SSRF guardrails (`422 RESERVED_HOSTNAME`, `422 SSRF_BLOCKED`)
 * 4. Zero-Trust M-Pesa Daraja callback reconciliation, underpayment 422, idempotency, WhatsApp failed-message filter,
 *    and Outbox processing inside an isolated ephemeral cloned smoke tenant (keeping `the_tribe_lounge` ledger pristine)
 * 5. Upgraded Platform Ops PWA (`https://app.7starlabs.com/os/`) & zero-downtime legacy route regression
 */

import crypto from 'node:crypto';
import fs from 'node:fs';

const API_BASE = 'https://api.7starlabs.com';
const TRIBE_BASE = 'https://tribe.7starlabs.com';
const APEX_BASE = 'https://7starlabs.com';
const WWW_BASE = 'https://www.7starlabs.com';
const APP_BASE = 'https://app.7starlabs.com';
const VIP_BASE = 'https://vip.7starlabs.com';

const CREDS_PATH =
  process.env.BOOTSTRAP_CREDS_PATH ||
  'C:\\Users\\RACHEL\\.gemini\\antigravity\\brain\\0cc91395-6489-4444-9643-d44b39967538\\scratch\\bootstrap_staff_credentials.json';

const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!passed) {
    throw new Error(`Phase 3 verification failed: ${name} (${detail})`);
  }
}

function assert(cond, name, detail = '') {
  record(name, Boolean(cond), detail);
}

async function httpReq(baseUrl, method, path, { token, headers: extraHeaders = {}, body } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function login(tenantSlug, username, password) {
  await sleep(250);
  const res = await httpReq(API_BASE, 'POST', '/v1/auth/login', {
    body: { tenantSlug, username, password, deviceLabel: 'phase3-live-verifier' },
  });
  if (res.status !== 200 || !res.json?.ok) {
    throw new Error(`Login failed for ${tenantSlug}/${username}: HTTP ${res.status} ${res.text.slice(0, 200)}`);
  }
  return res.json.data;
}

async function waitForTribeSubdomain() {
  for (let i = 1; i <= 20; i++) {
    try {
      const res = await httpReq(TRIBE_BASE, 'GET', '/v1/public/venue');
      if (res.status === 200 && res.json?.ok) {
        return res;
      }
      console.log(`Waiting for ${TRIBE_BASE} (${i}/20): HTTP ${res.status}`);
    } catch (err) {
      console.log(`Waiting for ${TRIBE_BASE} TLS/DNS (${i}/20): ${err.message}`);
    }
    await sleep(3000);
  }
  throw new Error(`${TRIBE_BASE} did not become reachable over HTTPS in time`);
}

async function main() {
  const credsRaw = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
  const byUser = Object.fromEntries(credsRaw.staff.map((s) => [s.username, s]));

  console.log('\n=== 1. MAIN DOMAIN PURITY (7STARLABS.COM STAYS 100% 7STAR LABS SAAS) ===');
  for (const base of [APEX_BASE, WWW_BASE]) {
    const res = await httpReq(base, 'GET', '/');
    const lower = res.text.toLowerCase();
    assert(res.status === 200, `GET ${base}/ returns HTTP 200`);
    assert(lower.includes('7star'), `${base} serves 7Star Labs corporate SaaS`);
    assert(!lower.includes('the tribe lounge') && !res.text.includes('TRIBE-'), `${base} has ZERO client Tribe Lounge content (HAS_TRIBE=false)`);
  }

  console.log('\n=== 2. DEDICATED WHITE-LABEL CLIENT SUBDOMAIN (TRIBE.7STARLABS.COM) ===');
  const venueRes = await waitForTribeSubdomain();
  assert(
    venueRes.json.data?.venue?.slug === 'the_tribe_lounge' &&
      venueRes.json.data?.venue?.customHostname === 'tribe.7starlabs.com',
    'GET https://tribe.7starlabs.com/v1/public/venue resolves The Tribe Lounge by Host header',
    `hostname=${venueRes.json.data?.venue?.customHostname}`
  );

  for (const pagePath of ['/', '/join', '/card/TRIBE-FB1A78', '/pay', '/ops']) {
    const page = await httpReq(TRIBE_BASE, 'GET', pagePath);
    assert(page.status === 200, `GET ${TRIBE_BASE}${pagePath} returns HTTP 200`);
    assert(page.text.includes('The Tribe Lounge'), `${TRIBE_BASE}${pagePath} renders The Tribe Lounge white-label branding`);
    assert(page.text.includes('tribe.7starlabs.com'), `${TRIBE_BASE}${pagePath} binds links to tribe.7starlabs.com`);
    assert(!page.text.includes('https://7starlabs.com'), `${TRIBE_BASE}${pagePath} has ZERO links pointing to apex 7starlabs.com`);
    assert(!page.text.includes('758667974'), `${TRIBE_BASE}${pagePath} has ZERO personal phone leaks`);
  }

  const pubCard = await httpReq(TRIBE_BASE, 'GET', '/v1/public/card/TRIBE-FB1A78');
  assert(
    pubCard.status === 200 &&
      typeof pubCard.json?.data?.rotatingQr?.verifyUrl === 'string' &&
      pubCard.json.data.rotatingQr.verifyUrl.startsWith('https://tribe.7starlabs.com/door?'),
    'Public VIP card rotating QR URL strictly rooted at https://tribe.7starlabs.com/door?',
    pubCard.json?.data?.rotatingQr?.verifyUrl?.slice(0, 60)
  );

  const apiJoin = await httpReq(API_BASE, 'GET', '/join');
  assert(apiJoin.status === 404, 'Client portal /join fails closed 404 on platform host api.7starlabs.com');

  console.log('\n=== 3. RESERVED HOSTNAME, SSRF GUARDRAILS & TRIBE INTEGRATIONS ===');
  const founder = await login('the_tribe_lounge', '7star_founder', byUser['7star_founder'].password);
  const owner = await login('the_tribe_lounge', 'owner', byUser['owner'].password);

  for (const forbidden of ['7starlabs.com', 'www.7starlabs.com', 'api.7starlabs.com', 'app.7starlabs.com']) {
    const blocked = await httpReq(API_BASE, 'POST', '/v1/admin/tenants', {
      token: founder.accessToken,
      body: {
        slug: `blocked_${forbidden.replace(/\./g, '_')}`,
        businessName: 'Blocked Apex Attempt',
        location: 'Nairobi',
        ownerPassword: 'StrongPassword#2026',
        customHostname: forbidden,
      },
    });
    assert(
      blocked.status === 422 && blocked.json?.error?.code === 'RESERVED_HOSTNAME',
      `Provisioning blocks reserved platform hostname '${forbidden}' with 422 RESERVED_HOSTNAME`
    );
  }

  const tribeInt = await httpReq(API_BASE, 'GET', '/v1/tenant/integrations', { token: owner.accessToken });
  assert(
    tribeInt.status === 200 &&
      tribeInt.json.data?.customHostname === 'tribe.7starlabs.com' &&
      tribeInt.json.data?.qrStudioUrls?.gateRegistration === 'https://tribe.7starlabs.com/join' &&
      tribeInt.json.data?.mpesa?.webhookSecretConfigured === true &&
      tribeInt.json.data?.whatsapp?.webhookSecretConfigured === true,
    'GET /v1/tenant/integrations returns tribe.7starlabs.com QR studio & configured webhook secrets'
  );

  const hostHijack = await httpReq(API_BASE, 'PATCH', '/v1/tenant/integrations', {
    token: owner.accessToken,
    body: { customHostname: '7starlabs.com' },
  });
  assert(
    hostHijack.status === 422 && hostHijack.json?.error?.code === 'RESERVED_HOSTNAME',
    'PATCH /v1/tenant/integrations blocks apex 7starlabs.com takeover (422 RESERVED_HOSTNAME)'
  );

  const ssrfBlock = await httpReq(API_BASE, 'PATCH', '/v1/tenant/integrations', {
    token: owner.accessToken,
    body: { outboxWebhookUrl: 'https://127.0.0.1/internal' },
  });
  assert(
    ssrfBlock.status === 422 && ssrfBlock.json?.error?.code === 'SSRF_BLOCKED',
    'PATCH /v1/tenant/integrations blocks loopback/private SSRF webhook URL (422 SSRF_BLOCKED)'
  );

  const tribeLedgerBefore = await httpReq(API_BASE, 'GET', '/v1/ledger', { token: owner.accessToken });
  assert(
    tribeLedgerBefore.status === 200 && (tribeLedgerBefore.json.data?.entries || []).length === 0,
    'The Tribe Lounge live financial ledger stays pristine (0 synthetic entries)'
  );

  console.log('\n=== 4. LIVE ISOLATED SMOKE TENANT: M-PESA DARAJA, WHATSAPP FILTER & OUTBOX ===');
  const suffix = crypto.randomBytes(3).toString('hex');
  const smokeSlug = `smoke_p3_${suffix}`;
  const smokeHost = `smoke-p3-${suffix}.7starlabs.com`;
  const smokePass = `SmokeP3!${suffix}9#`;

  const cloned = await httpReq(API_BASE, 'POST', '/v1/admin/tenants', {
    token: founder.accessToken,
    body: {
      slug: smokeSlug,
      businessName: `Smoke Phase3 Lounge ${suffix}`,
      location: 'Kilimani, Nairobi',
      ownerUsername: 'p3_owner',
      ownerFullName: 'Phase3 Smoke Owner',
      ownerPassword: smokePass,
      cloneFromSlug: 'the_tribe_lounge',
      customHostname: smokeHost,
    },
  });
  assert(
    cloned.status === 201 &&
      cloned.json.data?.customHostname === smokeHost &&
      cloned.json.data?.clientPortalUrl === `https://${smokeHost}`,
    '1-Click Clone provisions isolated venue with dedicated client subdomain',
    `hostname=${cloned.json.data?.customHostname}`
  );
  const smokeTenantId = cloned.json.data.id;

  try {
    const smokeOwner = await login(smokeSlug, 'p3_owner', smokePass);

    // Rotate webhook tokens once to obtain live secrets for smoke verification
    const rotInt = await httpReq(API_BASE, 'PATCH', '/v1/tenant/integrations', {
      token: smokeOwner.accessToken,
      body: { rotateMpesaSecret: true, rotateWhatsappSecret: true },
    });
    const mpesaSecret = rotInt.json?.data?.newMpesaWebhookSecretOnce;
    const waSecret = rotInt.json?.data?.newWhatsappWebhookSecretOnce;
    assert(
      rotInt.status === 200 && typeof mpesaSecret === 'string' && mpesaSecret.length >= 32 && typeof waSecret === 'string' && waSecret.length >= 32,
      'PATCH /v1/tenant/integrations rotates cryptographic M-Pesa & WhatsApp webhook tokens (one-time reveal)'
    );

    // Fetch cloned menu items for kitchen + bar
    const menuRes = await httpReq(API_BASE, 'GET', '/v1/menu', { token: smokeOwner.accessToken });
    const items = menuRes.json.data.items;
    const kitchenItem = items.find((m) => m.station === 'kitchen');
    const barItem = items.find((m) => m.station === 'bar');
    const expectedTotal = kitchenItem.price_kes + barItem.price_kes * 2;

    // Public Guest Pay-First Order
    const pubOrder = await httpReq(API_BASE, 'POST', '/v1/public/orders', {
      body: {
        tenantSlug: smokeSlug,
        idempotencyKey: `p3-daraja-${suffix}`,
        tableLabel: 'VIP-1',
        guestName: 'Phase3 Smoke Guest',
        guestPhone: '0700000091',
        items: [
          { menuItemId: kitchenItem.id, quantity: 1 },
          { menuItemId: barItem.id, quantity: 2 },
        ],
      },
    });
    assert(
      pubOrder.status === 201 &&
        pubOrder.json.data?.order?.total_kes === expectedTotal &&
        pubOrder.json.data?.payUrl?.startsWith(`https://${smokeHost}/pay?order=`),
      'POST /v1/public/orders computes server total & binds payUrl to client subdomain',
      `totalKes=${pubOrder.json.data?.order?.total_kes}`
    );
    const orderId = pubOrder.json.data.order.id;

    // Initiate traceable M-Pesa STK Push attempt
    const stk = await httpReq(API_BASE, 'POST', `/v1/public/orders/${orderId}/mpesa-stk`, {
      body: { tenantSlug: smokeSlug, phone: '0700000091' },
    });
    assert(stk.status === 201 && Boolean(stk.json.data?.checkoutRequestId), 'POST /v1/public/orders/:id/mpesa-stk logs traceable payment_attempt');
    const checkoutId = stk.json.data.checkoutRequestId;

    // 1) Forged M-Pesa token -> 401
    const forgedMpesa = await httpReq(API_BASE, 'POST', `/v1/webhooks/mpesa/${smokeSlug}?token=forged_invalid_token`, {
      body: {
        Body: {
          stkCallback: {
            MerchantRequestID: `MR-${suffix}`,
            CheckoutRequestID: checkoutId,
            ResultCode: 0,
            ResultDesc: 'Forged attempt',
          },
        },
      },
    });
    assert(forgedMpesa.status === 401, 'Zero-Trust M-Pesa webhook rejects forged token with HTTP 401');

    // 2) Daraja underpayment -> 422 UNDERPAYMENT_REJECTED & 0 tickets
    const underpay = await httpReq(API_BASE, 'POST', `/v1/webhooks/mpesa/${smokeSlug}`, {
      headers: { 'x-webhook-token': mpesaSecret },
      body: {
        Body: {
          stkCallback: {
            MerchantRequestID: `MR-${suffix}`,
            CheckoutRequestID: checkoutId,
            ResultCode: 0,
            ResultDesc: 'Success',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: Math.max(1, expectedTotal - 400) },
                { Name: 'MpesaReceiptNumber', Value: `SHORT${suffix.toUpperCase()}` },
                { Name: 'PhoneNumber', Value: 254700000091 },
              ],
            },
          },
        },
      },
    });
    assert(
      underpay.status === 422 && underpay.json?.error?.code === 'UNDERPAYMENT_REJECTED',
      'M-Pesa Daraja callback strictly rejects underpayment (422 UNDERPAYMENT_REJECTED)'
    );

    const statusBefore = await httpReq(API_BASE, 'GET', `/v1/public/orders/${orderId}?tenant=${smokeSlug}`);
    assert((statusBefore.json?.data?.tickets || []).length === 0, 'Underpaid order emits ZERO station tickets');

    // 3) Valid Daraja callback -> atomic ledger settlement + FIFO Kitchen & Bar tickets
    const receipt = `P3LIVE${suffix.toUpperCase()}`;
    const validCb = await httpReq(API_BASE, 'POST', `/v1/webhooks/mpesa/${smokeSlug}`, {
      headers: { 'x-webhook-token': mpesaSecret },
      body: {
        Body: {
          stkCallback: {
            MerchantRequestID: `MR-${suffix}`,
            CheckoutRequestID: checkoutId,
            ResultCode: 0,
            ResultDesc: 'The service request is processed successfully.',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: expectedTotal },
                { Name: 'MpesaReceiptNumber', Value: receipt },
                { Name: 'PhoneNumber', Value: 254700000091 },
              ],
            },
          },
        },
      },
    });
    assert(
      validCb.status === 200 &&
        validCb.json.data?.settled === true &&
        validCb.json.data?.idempotentReplay === false &&
        (validCb.json.data?.ticketsSpawned || []).length === 2,
      'Valid M-Pesa Daraja callback atomically settles ledger & spawns Kitchen + Bar FIFO tickets',
      `receipt=${receipt}`
    );

    // 4) Duplicate Daraja callback replay -> idempotentReplay=true & still 1 ledger entry
    const replayCb = await httpReq(API_BASE, 'POST', `/v1/webhooks/mpesa/${smokeSlug}`, {
      headers: { 'x-webhook-token': mpesaSecret },
      body: {
        Body: {
          stkCallback: {
            MerchantRequestID: `MR-${suffix}`,
            CheckoutRequestID: checkoutId,
            ResultCode: 0,
            ResultDesc: 'Duplicate callback retry',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: expectedTotal },
                { Name: 'MpesaReceiptNumber', Value: receipt },
              ],
            },
          },
        },
      },
    });
    assert(
      replayCb.status === 200 && replayCb.json.data?.idempotentReplay === true,
      'Duplicate Daraja callback safely returns idempotentReplay=true'
    );

    const smokeLedger = await httpReq(API_BASE, 'GET', '/v1/ledger', { token: smokeOwner.accessToken });
    assert((smokeLedger.json.data?.entries || []).length === 1, 'Immutable payment_ledger has exactly 1 settled row');

    const attemptsRes = await httpReq(API_BASE, 'GET', '/v1/payments/attempts', { token: smokeOwner.accessToken });
    assert(
      attemptsRes.status === 200 &&
        (attemptsRes.json.data?.attempts || []).some((a) => a.checkout_request_id === checkoutId && a.status === 'settled'),
      'GET /v1/payments/attempts reflects settled Daraja attempt'
    );

    // 5) WhatsApp Ingress Failed-Message & Echo Protection
    const waForged = await httpReq(API_BASE, 'POST', `/v1/webhooks/whatsapp/${smokeSlug}?token=bad`, {
      body: { event: 'messages.upsert', text: 'Hi' },
    });
    assert(waForged.status === 401, 'WhatsApp webhook rejects forged token with HTTP 401');

    const waFailed = await httpReq(API_BASE, 'POST', `/v1/webhooks/whatsapp/${smokeSlug}`, {
      headers: { 'x-webhook-token': waSecret },
      body: { event: 'messages.update', status: 'failed', senderPhone: '254700000091', text: 'Undelivered msg', error: 'timeout' },
    });
    assert(waFailed.status === 200 && waFailed.json.data?.ignored === true, 'WhatsApp ingress drops failed delivery events (ignored=true)');

    const waEcho = await httpReq(API_BASE, 'POST', `/v1/webhooks/whatsapp/${smokeSlug}`, {
      headers: { 'x-webhook-token': waSecret },
      body: { event: 'messages.upsert', fromMe: true, senderPhone: '254700000091', text: 'Agent reply echo' },
    });
    assert(waEcho.status === 200 && waEcho.json.data?.ignored === true, 'WhatsApp ingress drops outbound echo (fromMe=true, ignored=true)');

    const waGood = await httpReq(API_BASE, 'POST', `/v1/webhooks/whatsapp/${smokeSlug}`, {
      headers: { 'x-webhook-token': waSecret },
      body: { event: 'messages.upsert', fromMe: false, senderPhone: '254700000091', text: 'Reserve VIP-2 for tonight' },
    });
    assert(waGood.status === 200 && waGood.json.data?.ignored === false, 'WhatsApp ingress queues genuine inbound guest message (ignored=false)');

    // 6) Outbox manual drain & append-only delivery log endpoint
    const drainRes = await httpReq(API_BASE, 'POST', '/v1/ops/outbox/process', { token: smokeOwner.accessToken });
    assert(drainRes.status === 200 && drainRes.json?.ok === true, 'POST /v1/ops/outbox/process executes cleanly on live Edge');

    const delivRes = await httpReq(API_BASE, 'GET', '/v1/ops/outbox/deliveries', { token: smokeOwner.accessToken });
    assert(delivRes.status === 200 && Array.isArray(delivRes.json.data?.deliveries), 'GET /v1/ops/outbox/deliveries returns append-only delivery history');
  } finally {
    const archived = await httpReq(API_BASE, 'PATCH', `/v1/admin/tenants/${smokeTenantId}/status`, {
      token: founder.accessToken,
      body: { status: 'archived' },
    });
    assert(archived.status === 200, 'Archived temporary Phase 3 smoke tenant cleanly', smokeSlug);
  }

  // Re-verify Tribe Lounge ledger remained 100% untouched
  const tribeLedgerAfter = await httpReq(API_BASE, 'GET', '/v1/ledger', { token: owner.accessToken });
  assert(
    tribeLedgerAfter.status === 200 && (tribeLedgerAfter.json.data?.entries || []).length === 0,
    'The Tribe Lounge live ledger verified still 0 synthetic entries after smoke suite'
  );

  console.log('\n=== 5. UPGRADED PLATFORM OPS PWA & ZERO-DOWNTIME LEGACY REGRESSION ===');
  const osRes = await httpReq(APP_BASE, 'GET', '/os/');
  assert(osRes.status === 200, 'GET https://app.7starlabs.com/os/ returns HTTP 200');
  assert(
    osRes.text.includes('Subdomain QR') && osRes.text.includes('Process Due Now') && !osRes.text.includes('758667974'),
    'Upgraded Ops PWA ships Phase 3 Subdomain QR, M-Pesa Reconciliation & Outbox Replay controls with zero phone leaks'
  );

  const legacyUrls = [
    `${APP_BASE}/`,
    `${APP_BASE}/client/`,
    `${APP_BASE}/door/`,
    `${APP_BASE}/station/`,
    `${APP_BASE}/qr/tribe-pilot/`,
    `${APP_BASE}/join/`,
    `${APP_BASE}/pay/`,
    `${VIP_BASE}/card/TRIBE-FB1A78`,
    `${VIP_BASE}/vip/TRIBE-FB1A78`,
  ];
  for (const url of legacyUrls) {
    const r = await fetch(url);
    assert(r.status === 200, `Zero-downtime legacy route HTTP 200: ${url}`);
  }

  console.log(`\n=============================================================`);
  console.log(`ALL ${results.length} PHASE 3 LIVE PRODUCTION CHECKS PASSED 100%!`);
  console.log(`=============================================================\n`);
}

main().catch((err) => {
  console.error('\n[FATAL]', err);
  process.exit(1);
});
