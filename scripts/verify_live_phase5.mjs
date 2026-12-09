#!/usr/bin/env node
/**
 * 7Star Enterprise Hospitality OS — Phase 5 Live Production Verification Suite
 *
 * Verifies LIVE on Cloudflare Edge (api.7starlabs.com, tribe.7starlabs.com, app.7starlabs.com, 7starlabs.com):
 * 1. API v1.5.0 health & main domain purity (7starlabs.com & www.7starlabs.com stay 100% pure 7Star Labs SaaS)
 * 2. Read-only Tribe Lounge Phase 5 config: Meta Edge Ingress URL, Phone Number ID, Upstream AI URL, 3 templates & 2 automation rules
 * 3. Full Phase 5 E2E inside an isolated ephemeral smoke tenant (zero pollution to the_tribe_lounge & zero unsolicited WhatsApp sends):
 *    - #1 Zero-SPOF Meta Edge Ingress: GET verify challenge (200/403), multi-guest burst unpack, status/error/reaction/stale drop, automatic STOP opt-out, atomic wamid dedup, queue processing
 *    - #2 Human Takeover Inbox: AI reply mirroring, thread listing & timeline, 1-click Pause AI suppressing upstream AI routing (paused_for_human), direct human staff reply
 *    - #3 VIP Broadcast & Template Engine: template CRUD, dry-run audience preview (0% markup, opt-out exclusion), campaign launch & dispatch, broadcast visibility in Inbox
 * 4. Upgraded Ops Console PWA (https://app.7starlabs.com/os/) + preserved /door/, /sw.js, /icon-192.png, /icon-512.png & zero personal phone leaks
 */

import crypto from 'node:crypto';
import fs from 'node:fs';

const API_BASE = 'https://api.7starlabs.com';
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
    throw new Error(`Phase 5 verification failed: ${name} (${detail})`);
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
    body: { tenantSlug, username, password, deviceLabel: 'phase5-live-verifier' },
  });
  if (res.status !== 200 || !res.json?.ok) {
    throw new Error(`Login failed for ${tenantSlug}/${username}: HTTP ${res.status} ${res.text.slice(0, 200)}`);
  }
  return res.json.data;
}

async function main() {
  const credsRaw = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
  const byUser = Object.fromEntries(credsRaw.staff.map((s) => [s.username, s]));

  console.log('\n=== 1. LIVE API v1.5.0 HEALTH & MAIN DOMAIN PURITY ===');
  const health = await httpReq(API_BASE, 'GET', '/v1/health');
  assert(
    health.status === 200 && health.json?.ok === true && health.json?.version === '1.5.0',
    'GET https://api.7starlabs.com/v1/health returns Phase 5 version 1.5.0',
    `version=${health.json?.version}`
  );

  for (const base of [APEX_BASE, WWW_BASE]) {
    const res = await httpReq(base, 'GET', '/');
    const lower = res.text.toLowerCase();
    assert(res.status === 200, `GET ${base}/ returns HTTP 200`);
    assert(lower.includes('7star'), `${base} serves 7Star Labs corporate SaaS`);
    assert(
      !lower.includes('the tribe lounge') && !res.text.includes('TRIBE-'),
      `${base} has ZERO client Tribe Lounge content`
    );
  }

  console.log('\n=== 2. READ-ONLY TRIBE LOUNGE PHASE 5 READINESS ===');
  const founder = await login('the_tribe_lounge', '7star_founder', byUser['7star_founder'].password);
  const owner = await login('the_tribe_lounge', 'owner', byUser['owner'].password);

  const tribeInt = await httpReq(API_BASE, 'GET', '/v1/tenant/integrations', { token: owner.accessToken });
  const wa = tribeInt.json?.data?.whatsapp || {};
  assert(
    tribeInt.status === 200 &&
      wa.metaEdgeIngressEndpoint === 'https://api.7starlabs.com/v1/webhooks/meta/the_tribe_lounge' &&
      wa.phoneNumberId === '1365302496667215' &&
      wa.upstreamUrl === 'https://sonnyai.duckdns.org/webhook/the-tribe/whatsapp' &&
      wa.verifyTokenConfigured === true,
    'Tribe Lounge seeded with Zero-SPOF Meta Edge Ingress URL, Phone ID, Upstream AI URL & Verify Token',
    `endpoint=${wa.metaEdgeIngressEndpoint}`
  );

  const tribeTpls = await httpReq(API_BASE, 'GET', '/v1/broadcasts/templates', { token: owner.accessToken });
  assert(
    tribeTpls.status === 200 && (tribeTpls.json.data?.templates || []).length >= 3,
    'Tribe Lounge seeded with 3 Meta Broadcast Templates',
    `count=${tribeTpls.json.data?.templates?.length}`
  );

  const tribeAutos = await httpReq(API_BASE, 'GET', '/v1/broadcasts/automations', { token: owner.accessToken });
  assert(
    tribeAutos.status === 200 && (tribeAutos.json.data?.rules || []).length >= 2,
    'Tribe Lounge seeded with Birthday VIP & Win-Back automation rules',
    `count=${tribeAutos.json.data?.rules?.length}`
  );

  const tribeLedgerBefore = await httpReq(API_BASE, 'GET', '/v1/ledger', { token: owner.accessToken });
  assert(
    tribeLedgerBefore.status === 200 && (tribeLedgerBefore.json.data?.entries || []).length === 0,
    'The Tribe Lounge live ledger starts pristine with 0 synthetic rows'
  );

  console.log('\n=== 3. ISOLATED EPHEMERAL PHASE 5 SMOKE TENANT E2E ===');
  const rand = crypto.randomBytes(3).toString('hex');
  const smokeSlug = `smoke_p5_${rand}`;
  const smokeHost = `smoke-p5-${rand}.7starlabs.com`;
  const smokePass = `SmokeP5#${rand}2026`;

  const created = await httpReq(API_BASE, 'POST', '/v1/admin/tenants', {
    token: founder.accessToken,
    body: {
      slug: smokeSlug,
      customHostname: smokeHost,
      businessName: `Phase5 Smoke Lounge ${rand}`,
      location: 'Westlands, Nairobi',
      ownerPassword: smokePass,
      cloneFromSlug: 'the_tribe_lounge',
    },
  });
  assert(created.status === 201 && created.json?.ok === true, 'Provisioned isolated Phase 5 smoke tenant', smokeSlug);
  const smokeTenantId = created.json.data.id;

  try {
    const smokeOwner = await login(smokeSlug, 'owner', smokePass);

    // 3A. Rotate Verify Token & WhatsApp Mirror Secret for deterministic live testing
    const rotRes = await httpReq(API_BASE, 'PATCH', '/v1/tenant/integrations', {
      token: smokeOwner.accessToken,
      body: { rotateWhatsappVerifyToken: true, rotateWhatsappSecret: true, whatsappUpstreamUrl: '' },
    });
    const verifyToken = rotRes.json?.data?.newWhatsappVerifyTokenOnce;
    const mirrorSecret = rotRes.json?.data?.newWhatsappWebhookSecretOnce;
    assert(
      rotRes.status === 200 && Boolean(verifyToken) && Boolean(mirrorSecret),
      'Rotated Meta Verify Token & WhatsApp Mirror Secret on smoke tenant'
    );

    // Verify Meta GET Challenge (403 on bad token, 200 echo on valid token)
    const badChal = await httpReq(
      API_BASE,
      'GET',
      `/v1/webhooks/meta/${smokeSlug}?hub.mode=subscribe&hub.verify_token=bad_tok&hub.challenge=ch_1`
    );
    assert(badChal.status === 403, 'GET /v1/webhooks/meta/:slug rejects invalid verify token with HTTP 403');

    const okChal = await httpReq(
      API_BASE,
      'GET',
      `/v1/webhooks/meta/${smokeSlug}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=edge_chal_${rand}`
    );
    assert(
      okChal.status === 200 && okChal.text === `edge_chal_${rand}`,
      'GET /v1/webhooks/meta/:slug echoes Meta challenge with HTTP 200'
    );

    // 3B. Multi-guest burst ingress: 2 valid + 1 STOP opt-out + 1 error + 1 reaction + 1 stale
    const nowSec = Math.floor(Date.now() / 1000);
    const burst = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_smoke',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '254799999999', phone_number_id: '1365302496667215' },
                contacts: [
                  { wa_id: '254712345611', profile: { name: 'Amina Smoke' } },
                  { wa_id: '254712345612', profile: { name: 'Brian Smoke' } },
                  { wa_id: '254712345613', profile: { name: 'OptOut Smoke' } },
                ],
                messages: [
                  { id: `wamid.${rand}.1`, from: '254712345611', timestamp: String(nowSec), type: 'text', text: { body: 'Hi, can we book VIP-1 for 6 tonight?' } },
                  { id: `wamid.${rand}.2`, from: '254712345612', timestamp: String(nowSec), type: 'text', text: { body: 'Send cocktail menu' } },
                  { id: `wamid.${rand}.stop`, from: '254712345613', timestamp: String(nowSec), type: 'text', text: { body: 'STOP' } },
                  { id: `wamid.${rand}.err`, from: '254712345611', timestamp: String(nowSec), type: 'text', text: { body: 'Err' }, errors: [{ code: 131051 }] },
                  { id: `wamid.${rand}.react`, from: '254712345611', timestamp: String(nowSec), type: 'reaction' },
                  { id: `wamid.${rand}.stale`, from: '254712345611', timestamp: String(nowSec - 600), type: 'text', text: { body: 'Old' } },
                ],
              },
            },
          ],
        },
      ],
    };

    const ing1 = await httpReq(API_BASE, 'POST', `/v1/webhooks/meta/${smokeSlug}`, { body: burst });
    const d1 = ing1.json?.data || {};
    assert(
      ing1.status === 200 &&
        d1.enqueuedForAi === 2 &&
        d1.optOutsHandled === 1 &&
        d1.droppedErrors === 1 &&
        d1.droppedIgnoredTypes === 1 &&
        d1.droppedStale === 1,
      'POST /v1/webhooks/meta/:slug unpacked burst, honored STOP opt-out & dropped error/reaction/stale noise',
      `enqueued=${d1.enqueuedForAi}, optOut=${d1.optOutsHandled}`
    );

    const ingDup = await httpReq(API_BASE, 'POST', `/v1/webhooks/meta/${smokeSlug}`, { body: burst });
    assert(
      ingDup.status === 200 && ingDup.json?.data?.enqueuedForAi === 0 && ingDup.json?.data?.deduplicated === 3,
      'Exact duplicate Meta webhook replay atomically deduplicated in D1 (0 double enqueues)'
    );

    const procIng = await httpReq(API_BASE, 'POST', '/v1/ops/ingress/process', { token: smokeOwner.accessToken });
    assert(procIng.status === 200, 'POST /v1/ops/ingress/process processed durable queue cleanly');

    // 3C. Human Takeover Inbox: Mirror AI reply, Pause AI -> next message held as paused_for_human, Human Reply
    const mir = await httpReq(API_BASE, 'POST', `/v1/webhooks/whatsapp/${smokeSlug}/mirror`, {
      headers: { 'x-webhook-token': mirrorSecret },
      body: {
        phone: '254712345611',
        direction: 'outbound',
        senderType: 'ai_concierge',
        body: 'Karibu! VIP-1 is open tonight. Let me connect our Lounge Manager for your custom bottle package.',
        externalMessageId: `wamid.${rand}.ai1`,
      },
    });
    assert(mir.status === 200 && mir.json?.data?.mirrored === true, 'Mirrored outbound AI Concierge reply into Inbox timeline');

    const pauseRes = await httpReq(API_BASE, 'POST', '/v1/inbox/threads/254712345611/takeover', {
      token: smokeOwner.accessToken,
      body: { hours: 4 },
    });
    assert(pauseRes.status === 200 && pauseRes.json?.data?.aiPaused === true, '1-Click Human Takeover paused AI for 4h');

    const heldMsg = await httpReq(API_BASE, 'POST', `/v1/webhooks/meta/${smokeSlug}`, {
      body: {
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ value: { messages: [{ id: `wamid.${rand}.held`, from: '254712345611', timestamp: String(nowSec), type: 'text', text: { body: 'Can we add a birthday cake too?' } }] } }] }],
      },
    });
    assert(
      heldMsg.status === 200 && heldMsg.json?.data?.enqueuedForAi === 0 && heldMsg.json?.data?.pausedForHuman === 1,
      'Inbound message while AI paused is held in Manager Inbox (paused_for_human=1, enqueuedForAi=0)'
    );

    const humanReply = await httpReq(API_BASE, 'POST', '/v1/inbox/reply', {
      token: smokeOwner.accessToken,
      body: { phone: '254712345611', body: 'Yes! Manager here — birthday sparkler & cake sorted for VIP-1.', autoPauseHours: 4 },
    });
    assert(humanReply.status === 201 && Boolean(humanReply.json?.data?.messageId), 'Direct Human Staff reply recorded & queued');

    const threadDetail = await httpReq(API_BASE, 'GET', '/v1/inbox/threads/254712345611', { token: smokeOwner.accessToken });
    const msgTypes = (threadDetail.json?.data?.messages || []).map((m) => m.sender_type);
    assert(
      threadDetail.status === 200 &&
        msgTypes.includes('guest') &&
        msgTypes.includes('ai_concierge') &&
        msgTypes.includes('human_staff') &&
        msgTypes.includes('system'),
      'GET /v1/inbox/threads/:id returns complete Guest + AI + System + Human Staff timeline'
    );

    // 3D. VIP Broadcast & Template Engine (Dry-Run Preview, Opt-Out Exclusion, Launch & Dispatch)
    const tpls = await httpReq(API_BASE, 'GET', '/v1/broadcasts/templates', { token: smokeOwner.accessToken });
    const firstTplId = tpls.json?.data?.templates?.[0]?.id;
    assert(tpls.status === 200 && Boolean(firstTplId), 'Cloned smoke tenant auto-seeded starter Meta Broadcast Templates');

    const pv = await httpReq(API_BASE, 'POST', '/v1/broadcasts/preview', {
      token: smokeOwner.accessToken,
      body: { templateId: firstTplId, segmentType: 'all_opted_in' },
    });
    assert(
      pv.status === 200 &&
        pv.json?.data?.audience?.eligibleCount === 1 &&
        pv.json?.data?.audience?.excludedOptOut === 1 &&
        pv.json?.data?.costEstimate?.platformMarkupPercent === 0,
      'POST /v1/broadcasts/preview strictly excluded STOP opt-out guest & verified 0% Wati markup',
      `eligible=${pv.json?.data?.audience?.eligibleCount}, excludedOptOut=${pv.json?.data?.audience?.excludedOptOut}`
    );

    const launch = await httpReq(API_BASE, 'POST', '/v1/broadcasts/campaigns', {
      token: smokeOwner.accessToken,
      body: { name: 'Phase 5 Smoke Broadcast', templateId: firstTplId, segmentType: 'all_opted_in' },
    });
    assert(launch.status === 201 && launch.json?.data?.totalRecipients === 1, 'POST /v1/broadcasts/campaigns launched compliant campaign');

    const procBc = await httpReq(API_BASE, 'POST', '/v1/broadcasts/process', { token: smokeOwner.accessToken });
    assert(procBc.status === 200, 'POST /v1/broadcasts/process executed rate-paced broadcast worker');

    const cmpList = await httpReq(API_BASE, 'GET', '/v1/broadcasts/campaigns', { token: smokeOwner.accessToken });
    const topCmp = cmpList.json?.data?.campaigns?.[0];
    assert(
      cmpList.status === 200 && topCmp?.status === 'completed' && topCmp?.sent_count === 1,
      'Broadcast campaign completed cleanly (sent_count=1/1, status=completed)'
    );
  } finally {
    const archived = await httpReq(API_BASE, 'PATCH', `/v1/admin/tenants/${smokeTenantId}/status`, {
      token: founder.accessToken,
      body: { status: 'archived' },
    });
    assert(archived.status === 200, 'Archived temporary Phase 5 smoke tenant cleanly', smokeSlug);
  }

  // Re-verify Tribe Lounge ledger remained 100% pristine
  const tribeLedgerAfter = await httpReq(API_BASE, 'GET', '/v1/ledger', { token: owner.accessToken });
  assert(
    tribeLedgerAfter.status === 200 && (tribeLedgerAfter.json.data?.entries || []).length === 0,
    'The Tribe Lounge live ledger verified STILL 0 synthetic entries after Phase 5 E2E suite'
  );

  console.log('\n=== 4. UPGRADED OPS CONSOLE PWA & PORTAL INTEGRITY ===');
  const osRes = await httpReq(APP_BASE, 'GET', '/os/');
  assert(osRes.status === 200, 'GET https://app.7starlabs.com/os/ returns HTTP 200');
  assert(
    osRes.text.includes('WhatsApp Live Inbox') &&
      osRes.text.includes('VIP Broadcasts') &&
      osRes.text.includes('Edge Ingress') &&
      osRes.text.includes('HUMAN TAKEOVER ACTIVE') &&
      !osRes.text.includes('758667974'),
    'Upgraded Ops Console PWA ships Live Inbox, VIP Broadcasts & Edge Ingress with zero phone leaks'
  );

  for (const path of ['/door/', '/sw.js', '/icon-192.png', '/icon-512.png']) {
    const check = await fetch(`${APP_BASE}${path}`);
    await check.body?.cancel();
    assert(check.status === 200, `Preserved portal asset ${APP_BASE}${path} returns HTTP 200`);
  }

  console.log(`\n=============================================================`);
  console.log(`ALL ${results.length} PHASE 5 LIVE PRODUCTION CHECKS PASSED 100%!`);
  console.log(`=============================================================\n`);
}

main().catch((err) => {
  console.error('\n[FATAL]', err);
  process.exit(1);
});
