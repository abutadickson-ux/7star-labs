#!/usr/bin/env node
/**
 * 7Star Enterprise Hospitality OS — Phase 4 Live Production Verification Suite
 *
 * Verifies LIVE on Cloudflare Edge (api.7starlabs.com, tribe.7starlabs.com, app.7starlabs.com, 7starlabs.com):
 * 1. API v1.4.0 health & main domain purity (7starlabs.com & www.7starlabs.com stay 100% pure 7Star Labs SaaS)
 * 2. Dedicated client subdomain Phase 4 portals (/reserve, fail-closed 404 on api.7starlabs.com, /v1/public/card/:code/wallet-link with geofence)
 * 3. Read-only Tribe Lounge Phase 4 telemetry (/v1/reports/integrity, /v1/ops/pulse, /v1/analytics/executive, /v1/tenant/integrations tableQrPack)
 * 4. Full Phase 4 E2E write flows inside an isolated ephemeral cloned smoke tenant (keeping the_tribe_lounge ledger 100% pristine!):
 *    - Real-time Inventory stock tracking, 409 INSUFFICIENT_STOCK oversell block, atomic settlement deduction & Auto-86, restock auto-reenable & immutable /v1/inventory/movements
 *    - VIP Booth Reservations, 409 TABLE_ALREADY_RESERVED double-book block, 1-click Confirm with auto-issued single-use VIP Door Pass, bouncer admission & replay block
 *    - Cryptographically chained Shift Z-Reports (#1 & #2), physical Cash/PDQ variance reconciliation, SHA-256 chain integrity verifier, RFC-4180 formula-neutralized Accountant CSV exports
 *    - Automated Subdomain Provisioner guardrail (structured manual_required when CF API token secret isn't bound)
 * 5. Upgraded Ops Console PWA (https://app.7starlabs.com/os/) Phase 4 modules & zero personal phone leaks
 */

import crypto from 'node:crypto';
import fs from 'node:fs';

const API_BASE = 'https://api.7starlabs.com';
const TRIBE_BASE = 'https://tribe.7starlabs.com';
const APEX_BASE = 'https://7starlabs.com';
const WWW_BASE = 'https://www.7starlabs.com';
const APP_BASE = 'https://app.7starlabs.com';

const CREDS_PATH =
  process.env.BOOTSTRAP_CREDS_PATH ||
  'C:\\Users\\RACHEL\\.gemini\\antigravity\\brain\\0cc91395-6489-4444-9643-d44b39967538\\scratch\\bootstrap_staff_credentials.json';

const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!passed) {
    throw new Error(`Phase 4 verification failed: ${name} (${detail})`);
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
    body: { tenantSlug, username, password, deviceLabel: 'phase4-live-verifier' },
  });
  if (res.status !== 200 || !res.json?.ok) {
    throw new Error(`Login failed for ${tenantSlug}/${username}: HTTP ${res.status} ${res.text.slice(0, 200)}`);
  }
  return res.json.data;
}

async function main() {
  const credsRaw = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
  const byUser = Object.fromEntries(credsRaw.staff.map((s) => [s.username, s]));

  console.log('\n=== 1. LIVE API v1.4.0 HEALTH & MAIN DOMAIN PURITY ===');
  const health = await httpReq(API_BASE, 'GET', '/v1/health');
  assert(
    health.status === 200 && health.json?.ok === true && health.json?.version === '1.4.0',
    'GET https://api.7starlabs.com/v1/health returns Phase 4 version 1.4.0',
    `version=${health.json?.version}`
  );

  for (const base of [APEX_BASE, WWW_BASE]) {
    const res = await httpReq(base, 'GET', '/');
    const lower = res.text.toLowerCase();
    assert(res.status === 200, `GET ${base}/ returns HTTP 200`);
    assert(lower.includes('7star'), `${base} serves 7Star Labs corporate SaaS`);
    assert(
      !lower.includes('the tribe lounge') && !res.text.includes('TRIBE-'),
      `${base} has ZERO client Tribe Lounge content (HAS_TRIBE=false)`
    );
  }

  console.log('\n=== 2. CLIENT SUBDOMAIN PHASE 4 PORTAL (/reserve & GOOGLE WALLET LINK) ===');
  const reservePage = await httpReq(TRIBE_BASE, 'GET', '/reserve');
  assert(reservePage.status === 200, 'GET https://tribe.7starlabs.com/reserve returns HTTP 200');
  assert(reservePage.text.includes('The Tribe Lounge'), '/reserve renders white-label The Tribe Lounge branding');
  assert(!reservePage.text.includes('https://7starlabs.com'), '/reserve has ZERO links to apex 7starlabs.com');
  assert(!reservePage.text.includes('758667974'), '/reserve has ZERO personal phone leaks');

  const apiReserveBlocked = await httpReq(API_BASE, 'GET', '/reserve');
  assert(apiReserveBlocked.status === 404, 'GET https://api.7starlabs.com/reserve fails closed with HTTP 404');

  const walletLink = await httpReq(TRIBE_BASE, 'GET', '/v1/public/card/TRIBE-FB1A78/wallet-link');
  assert(
    walletLink.status === 200 &&
      walletLink.json?.ok === true &&
      walletLink.json?.data?.geofenceEnabled === true &&
      typeof walletLink.json?.data?.signedDoorBarcodeUrl === 'string' &&
      walletLink.json.data.signedDoorBarcodeUrl.startsWith(
        'https://tribe.7starlabs.com/door?code=TRIBE-FB1A78&mode=wallet&sig='
      ),
    'GET /v1/public/card/TRIBE-FB1A78/wallet-link returns geofence-enabled signed door barcode URL',
    `mode=${walletLink.json?.data?.mode}`
  );

  console.log('\n=== 3. READ-ONLY TRIBE LOUNGE PHASE 4 TELEMETRY & ZERO SYNTHETIC LEDGER ===');
  const founder = await login('the_tribe_lounge', '7star_founder', byUser['7star_founder'].password);
  const owner = await login('the_tribe_lounge', 'owner', byUser['owner'].password);

  const tribeLedgerBefore = await httpReq(API_BASE, 'GET', '/v1/ledger', { token: owner.accessToken });
  assert(
    tribeLedgerBefore.status === 200 && (tribeLedgerBefore.json.data?.entries || []).length === 0,
    'The Tribe Lounge live ledger starts pristine with 0 synthetic rows'
  );

  const tribeIntegrity = await httpReq(API_BASE, 'GET', '/v1/reports/integrity', { token: owner.accessToken });
  assert(
    tribeIntegrity.status === 200 && tribeIntegrity.json.data?.chainValid === true,
    'GET /v1/reports/integrity confirms valid SHA-256 chain on the_tribe_lounge',
    `checkedCount=${tribeIntegrity.json.data?.checkedCount}`
  );

  const tribePulse = await httpReq(API_BASE, 'GET', '/v1/ops/pulse', { token: owner.accessToken });
  assert(tribePulse.status === 200 && tribePulse.json?.ok === true, 'GET /v1/ops/pulse returns live KDS pulse snapshot');

  const tribeExec = await httpReq(API_BASE, 'GET', '/v1/analytics/executive', { token: owner.accessToken });
  assert(
    tribeExec.status === 200 && tribeExec.json.data?.zReportIntegrityChain?.chainValid === true,
    'GET /v1/analytics/executive returns live executive analytics with valid Z-Report chain'
  );

  const tribeInt = await httpReq(API_BASE, 'GET', '/v1/tenant/integrations', { token: owner.accessToken });
  assert(
    tribeInt.status === 200 &&
      tribeInt.json.data?.domainStatus === 'active' &&
      tribeInt.json.data?.qrStudioUrls?.reserveBooth === 'https://tribe.7starlabs.com/reserve' &&
      Array.isArray(tribeInt.json.data?.tableQrPack) &&
      tribeInt.json.data.tableQrPack.length > 0,
    'GET /v1/tenant/integrations returns active domainStatus, /reserve QR link & non-empty tableQrPack',
    `tables=${tribeInt.json.data?.tableQrPack?.length}`
  );

  console.log('\n=== 4. ISOLATED EPHEMERAL PHASE 4 SMOKE TENANT E2E (ZERO TRIBE POLLUTION) ===');
  const rand = crypto.randomBytes(3).toString('hex');
  const smokeSlug = `smoke_p4_${rand}`;
  const smokeHost = `smoke-p4-${rand}.7starlabs.com`;
  const smokePass = `SmokeP4#${rand}2026`;

  const created = await httpReq(API_BASE, 'POST', '/v1/admin/tenants', {
    token: founder.accessToken,
    body: {
      slug: smokeSlug,
      customHostname: smokeHost,
      businessName: `Phase4 Smoke Lounge ${rand}`,
      location: 'Westlands, Nairobi',
      ownerPassword: smokePass,
      cloneFromSlug: 'the_tribe_lounge',
    },
  });
  assert(
    created.status === 201 && created.json?.ok === true,
    'Provisioned isolated Phase 4 smoke tenant cloned from the_tribe_lounge',
    `slug=${smokeSlug}, host=${smokeHost}`
  );
  const smokeTenantId = created.json.data.id;

  try {
    // 4A. Automated Subdomain Provisioner Guardrail
    const prov = await httpReq(API_BASE, 'POST', `/v1/admin/tenants/${smokeTenantId}/provision-domain`, {
      token: founder.accessToken,
      body: {},
    });
    assert(
      prov.status === 200 && prov.json.data?.mode === 'manual_required' && Array.isArray(prov.json.data?.requiredSecrets),
      'POST /v1/admin/tenants/:id/provision-domain returns structured manual_required when CF token is unbound',
      `requiredSecrets=${prov.json.data?.requiredSecrets?.join(',')}`
    );

    const smokeOwner = await login(smokeSlug, 'owner', smokePass);

    // Fetch cloned menu items on smoke tenant
    const menuRes = await httpReq(API_BASE, 'GET', '/v1/menu', { token: smokeOwner.accessToken });
    const items = menuRes.json.data?.items || [];
    assert(menuRes.status === 200 && items.length >= 2, 'Cloned smoke tenant has menu items', `count=${items.length}`);
    const stockItem = items[0];
    const cashItem = items[1];

    // 4B. Real-Time Inventory Auto-86
    const setStock = await httpReq(API_BASE, 'POST', `/v1/menu/${stockItem.id}/inventory`, {
      token: smokeOwner.accessToken,
      body: { movementType: 'restock', setAbsoluteQty: 2, lowStockThreshold: 1, note: 'Phase 4 smoke par count' },
    });
    assert(
      setStock.status === 200 && setStock.json.data?.qtyAfter === 2,
      'POST /v1/menu/:id/inventory configures tracked stockQty=2 & threshold=1',
      `item=${stockItem.name}`
    );

    const oversell = await httpReq(API_BASE, 'POST', '/v1/orders', {
      token: smokeOwner.accessToken,
      body: {
        idempotencyKey: `p4-over-${rand}`,
        tableLabel: 'VIP-1',
        guestName: 'Oversell Test',
        items: [{ menuItemId: stockItem.id, quantity: 3 }],
      },
    });
    assert(
      oversell.status === 409 && oversell.json.error?.code === 'INSUFFICIENT_STOCK',
      'Ordering qty=3 when stockQty=2 fails fast with HTTP 409 INSUFFICIENT_STOCK'
    );

    const sale1 = await httpReq(API_BASE, 'POST', '/v1/orders', {
      token: smokeOwner.accessToken,
      body: {
        idempotencyKey: `p4-sale1-${rand}`,
        tableLabel: 'VIP-1',
        guestName: '=CMD|" /C calc"!A0',
        items: [{ menuItemId: stockItem.id, quantity: 1 }],
        immediatePayment: { paymentMethod: 'cash', paidAmountKes: stockItem.price_kes, providerReceipt: `P4-CASH1-${rand}` },
      },
    });
    assert(sale1.status === 201, 'Settled 1st unit (drops stock 2 -> 1, triggers inventory.low_stock)');

    const sale2 = await httpReq(API_BASE, 'POST', '/v1/orders', {
      token: smokeOwner.accessToken,
      body: {
        idempotencyKey: `p4-sale2-${rand}`,
        tableLabel: 'VIP-2',
        guestName: 'Last Unit Guest',
        items: [{ menuItemId: stockItem.id, quantity: 1 }],
        immediatePayment: { paymentMethod: 'mpesa_stk', paidAmountKes: stockItem.price_kes, providerReceipt: `P4-MPESA2-${rand}` },
      },
    });
    assert(sale2.status === 201, 'Settled 2nd unit (drops stock 1 -> 0, triggers Auto-86 available=0)');

    const afterAuto86 = await httpReq(API_BASE, 'POST', '/v1/orders', {
      token: smokeOwner.accessToken,
      body: {
        idempotencyKey: `p4-after86-${rand}`,
        tableLabel: 'VIP-3',
        guestName: 'Post-86 Guest',
        items: [{ menuItemId: stockItem.id, quantity: 1 }],
      },
    });
    assert(
      afterAuto86.status === 422 && afterAuto86.json.error?.code === 'MENU_ITEM_UNAVAILABLE',
      'Auto-86 blocks subsequent order with HTTP 422 MENU_ITEM_UNAVAILABLE'
    );

    const restock = await httpReq(API_BASE, 'POST', `/v1/menu/${stockItem.id}/inventory`, {
      token: smokeOwner.accessToken,
      body: { movementType: 'restock', deltaQty: 5, note: 'Smoke replenishment' },
    });
    assert(
      restock.status === 200 && restock.json.data?.qtyAfter === 5 && restock.json.data?.available === true,
      'Restocking +5 automatically restores availability & records movement'
    );

    const movs = await httpReq(API_BASE, 'GET', '/v1/inventory/movements', { token: smokeOwner.accessToken });
    assert(
      movs.status === 200 && (movs.json.data?.movements || []).length >= 4,
      'GET /v1/inventory/movements returns immutable stock audit trail',
      `movements=${movs.json.data?.movements?.length}`
    );

    // 4C. VIP Table & Booth Reservations + Auto-Issued Single-Use VIP Door Pass
    const book1 = await httpReq(API_BASE, 'POST', '/v1/reservations', {
      token: smokeOwner.accessToken,
      body: {
        guestName: 'Amina Hassan',
        guestPhone: '0712345678',
        zoneName: 'VIP Lounge',
        tableLabel: 'VIP-1',
        reservationDate: '2026-12-19',
        timeSlot: '21:30',
        partySize: 6,
        bottlePackage: 'Azul Reposado + Mixers',
      },
    });
    assert(book1.status === 201 && book1.json.data?.reservation?.id, 'POST /v1/reservations creates VIP booth reservation');
    const resId = book1.json.data.reservation.id;

    const bookDup = await httpReq(API_BASE, 'POST', '/v1/reservations', {
      token: smokeOwner.accessToken,
      body: {
        guestName: 'Double Booker',
        guestPhone: '0722334455',
        zoneName: 'VIP Lounge',
        tableLabel: 'VIP-1',
        reservationDate: '2026-12-19',
        timeSlot: '21:30',
        partySize: 4,
      },
    });
    assert(
      bookDup.status === 409 && bookDup.json.error?.code === 'TABLE_ALREADY_RESERVED',
      'Duplicate table + date + slot blocked with HTTP 409 TABLE_ALREADY_RESERVED'
    );

    const confirmRes = await httpReq(API_BASE, 'PATCH', `/v1/reservations/${resId}`, {
      token: smokeOwner.accessToken,
      body: { status: 'confirmed', issueDoorPass: true },
    });
    const doorPass = confirmRes.json.data?.issuedDoorPass;
    assert(
      confirmRes.status === 200 &&
        doorPass?.passCode?.startsWith('PASS-') &&
        doorPass?.qrPayloadUrl?.includes(`https://${smokeHost}/door?`),
      'Confirming VIP booking auto-issues signed single-use VIP Door Pass rooted at client subdomain',
      `passCode=${doorPass?.passCode}`
    );

    const scan1 = await httpReq(API_BASE, 'POST', '/v1/door/verify', {
      token: smokeOwner.accessToken,
      body: { raw: doorPass.qrPayloadUrl },
    });
    assert(scan1.status === 200 && scan1.json.data?.admitted === true, '1st scan of reservation VIP Door Pass ADMITTED');

    const scan2 = await httpReq(API_BASE, 'POST', '/v1/door/verify', {
      token: smokeOwner.accessToken,
      body: { raw: doorPass.qrPayloadUrl },
    });
    assert(
      scan2.status === 200 && scan2.json.data?.admitted === false && scan2.json.data?.verificationStatus === 'ALREADY_USED',
      '2nd replay scan of reservation VIP Door Pass atomically BLOCKED (ALREADY_USED)'
    );

    // 4D. Cryptographically Chained Shift Z-Reports & Formula-Safe CSV Exports
    const preview = await httpReq(API_BASE, 'GET', '/v1/reports/z-report/preview', { token: smokeOwner.accessToken });
    assert(
      preview.status === 200 &&
        preview.json.data?.nextShiftSeq === 1 &&
        preview.json.data?.expectedCashKes === stockItem.price_kes &&
        preview.json.data?.mpesaVerifiedKes === stockItem.price_kes,
      'GET /v1/reports/z-report/preview separates expected Cash vs verified M-Pesa',
      `cash=${preview.json.data?.expectedCashKes}, mpesa=${preview.json.data?.mpesaVerifiedKes}`
    );

    const declaredShort = Math.max(0, stockItem.price_kes - 200);
    const close1 = await httpReq(API_BASE, 'POST', '/v1/reports/z-report/close', {
      token: smokeOwner.accessToken,
      body: { shiftLabel: 'Smoke Shift #1', declaredCashKes: declaredShort, declaredPdqKes: 0, notes: 'Short 200 variance test' },
    });
    assert(
      close1.status === 201 &&
        close1.json.data?.report?.shift_seq === 1 &&
        close1.json.data?.report?.cash_variance_kes === declaredShort - stockItem.price_kes &&
        close1.json.data?.report?.prev_close_hash === '0'.repeat(64),
      'POST /v1/reports/z-report/close locks Shift #1 with variance detection & genesis SHA-256 hash',
      `variance=${close1.json.data?.report?.cash_variance_kes}`
    );
    const z1 = close1.json.data.report;

    // Settle 1 more order for Shift #2
    const sale3 = await httpReq(API_BASE, 'POST', '/v1/orders', {
      token: smokeOwner.accessToken,
      body: {
        idempotencyKey: `p4-sale3-${rand}`,
        tableLabel: 'VIP-4',
        guestName: 'Shift Two Guest',
        items: [{ menuItemId: cashItem.id, quantity: 1 }],
        immediatePayment: { paymentMethod: 'card_pdq', paidAmountKes: cashItem.price_kes, providerReceipt: `P4-PDQ-${rand}` },
      },
    });
    assert(sale3.status === 201, 'Settled PDQ card order in Shift #2');

    const close2 = await httpReq(API_BASE, 'POST', '/v1/reports/z-report/close', {
      token: smokeOwner.accessToken,
      body: { shiftLabel: 'Smoke Shift #2', declaredCashKes: 0, declaredPdqKes: cashItem.price_kes, notes: 'Clean PDQ close' },
    });
    assert(
      close2.status === 201 &&
        close2.json.data?.report?.shift_seq === 2 &&
        close2.json.data?.report?.prev_close_hash === z1.close_hash &&
        close2.json.data?.report?.pdq_variance_kes === 0,
      'POST /v1/reports/z-report/close chains Shift #2 prev_close_hash -> Shift #1 close_hash'
    );

    const integrity = await httpReq(API_BASE, 'GET', '/v1/reports/integrity', { token: smokeOwner.accessToken });
    assert(
      integrity.status === 200 &&
        integrity.json.data?.chainValid === true &&
        integrity.json.data?.checkedCount === 2 &&
        integrity.json.data?.latestShiftSeq === 2,
      'GET /v1/reports/integrity verifies full 2-shift SHA-256 cryptographic chain on live D1'
    );

    const zCsv = await httpReq(API_BASE, 'GET', `/v1/reports/z-reports/${z1.id}/export.csv`, { token: smokeOwner.accessToken });
    assert(
      zCsv.status === 200 &&
        (zCsv.headers.get('content-type') || '').includes('text/csv') &&
        zCsv.text.includes(`"'=CMD|"" /C calc""!A0"`) &&
        zCsv.text.includes(`P4-CASH1-${rand}`),
      'GET /v1/reports/z-reports/:id/export.csv returns RFC-4180 CSV with Excel formula injection neutralized'
    );

    const ledgerCsv = await httpReq(API_BASE, 'GET', '/v1/reports/ledger/export.csv', { token: smokeOwner.accessToken });
    assert(
      ledgerCsv.status === 200 &&
        (ledgerCsv.headers.get('content-type') || '').includes('text/csv') &&
        ledgerCsv.text.includes(`P4-PDQ-${rand}`),
      'GET /v1/reports/ledger/export.csv streams full live payment ledger CSV'
    );

    const smokeOutbox = await httpReq(API_BASE, 'GET', '/v1/ops/outbox', { token: smokeOwner.accessToken });
    const outboxTypes = (smokeOutbox.json.data?.events || []).map((e) => e.event_type);
    assert(
      outboxTypes.includes('inventory.low_stock') &&
        outboxTypes.includes('inventory.auto_86') &&
        outboxTypes.includes('shift.z_report_closed') &&
        outboxTypes.includes('reservation.confirmed'),
      'Transactional outbox captured Phase 4 inventory, Z-Report & reservation domain events'
    );
  } finally {
    const archived = await httpReq(API_BASE, 'PATCH', `/v1/admin/tenants/${smokeTenantId}/status`, {
      token: founder.accessToken,
      body: { status: 'archived' },
    });
    assert(archived.status === 200, 'Archived temporary Phase 4 smoke tenant cleanly', smokeSlug);
  }

  // Re-verify Tribe Lounge ledger remained 100% pristine
  const tribeLedgerAfter = await httpReq(API_BASE, 'GET', '/v1/ledger', { token: owner.accessToken });
  assert(
    tribeLedgerAfter.status === 200 && (tribeLedgerAfter.json.data?.entries || []).length === 0,
    'The Tribe Lounge live ledger verified STILL 0 synthetic entries after Phase 4 E2E suite'
  );

  console.log('\n=== 5. UPGRADED OPS CONSOLE PWA PHASE 4 VERIFICATION ===');
  const osRes = await httpReq(APP_BASE, 'GET', '/os/');
  assert(osRes.status === 200, 'GET https://app.7starlabs.com/os/ returns HTTP 200');
  assert(
    osRes.text.includes('Z-Reports') &&
      osRes.text.includes('Reservations') &&
      osRes.text.includes('Auto-86') &&
      osRes.text.includes('Printable') &&
      !osRes.text.includes('758667974'),
    'Upgraded Ops PWA ships Phase 4 Z-Reports, VIP Reservations, Auto-86 Stock & Printable QR Pack with zero phone leaks'
  );

  console.log(`\n=============================================================`);
  console.log(`ALL ${results.length} PHASE 4 LIVE PRODUCTION CHECKS PASSED 100%!`);
  console.log(`=============================================================\n`);
}

main().catch((err) => {
  console.error('\n[FATAL]', err);
  process.exit(1);
});
