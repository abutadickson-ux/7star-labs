import nodeCrypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  createKadiWorkerHandler,
  type KadiD1DatabaseLike,
  type KadiD1PreparedStatement,
  type KadiWorkerEnv,
} from '../apps/kadi-loyalty/src/index.ts';
import {
  buildTransactionalExpiryUtilityCopy,
  KADI_UTILITY_TEMPLATE_NAME,
  runDailyFifoExpiryAndWarningSweep,
} from '../apps/kadi-loyalty/src/fifoExpiryPipeline.ts';
import {
  currentTotpStep,
  deriveWalletTotpSeedHex,
  generateTotp8FromSeedHex,
  TOTP_TIME_STEP_SECONDS,
  verifyRedemptionTotp,
} from '../apps/kadi-loyalty/src/totp120.ts';
import { generateVapidKeyPair, verifyVapidJwtSignature } from '@7star/ui';
import { KADI_VECTOR_POSTER_ENGINE_JS } from '../apps/kadi-loyalty/src/vectorPosterAndWizard.ts';

function createSqliteD1Harness(): KadiD1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  const migDir = resolve(__dirname, '../apps/kadi-loyalty/migrations');
  db.exec(readFileSync(join(migDir, '0001_kadi_core.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0004_trytappi_uk_v2.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0005_auto_stamp_pay_first.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0006_single_use_staff_pwa_rewards.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0007_sprint1_2_totp_wizard_batches.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0008_sprint3_fifo_expiry_pipeline.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0009_sprint4_named_staff_and_billing.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0010_sprint5_pkpass_bridge_and_till_wizard.sql'), 'utf8'));

  return {
    prepare(sql: string): KadiD1PreparedStatement {
      let bound: unknown[] = [];
      const stmt: KadiD1PreparedStatement = {
        bind(...values: unknown[]) {
          bound = values.map((v) => (v === undefined ? null : v));
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          const ps = db.prepare(sql);
          const row = ps.get(...(bound as Array<string | number | null>)) as T | undefined;
          return row ?? null;
        },
        async all<T = Record<string, unknown>>() {
          const ps = db.prepare(sql);
          const rows = ps.all(...(bound as Array<string | number | null>)) as T[];
          return { results: rows };
        },
        async run() {
          const ps = db.prepare(sql);
          const info = ps.run(...(bound as Array<string | number | null>));
          return {
            meta: {
              last_row_id: Number(info.lastInsertRowid),
              changes: Number(info.changes),
            },
          };
        },
      };
      return stmt;
    },
  };
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

function extractCookieValue(res: Response, cookieName: string): string {
  const sc = res.headers.get('set-cookie') ?? '';
  const m = sc.match(new RegExp(`${cookieName}=([^;]+)`));
  return m?.[1] ?? '';
}

describe('7Star Labs — Kadi v2 (TryTappi-UK Parity + Pay-First Multi-Rail & Tap-to-Review Engine)', () => {
  const ORIGIN = 'https://kadi.7starlabs.com';

  it('1. serves all TryTappi-UK web shells with strict CSP, HSTS, and self-serve merchant signup + recovery key reset', async () => {
    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: 'whsec_kadi_test_secret_9911',
    };
    const worker = createKadiWorkerHandler();

    for (const route of ['/', '/start', '/dashboard', '/j/demo-shop', '/c/tok_demo123456', '/review/demo-shop', '/staff', '/staff/demo-shop', '/staff-manifest.webmanifest', '/poster/demo-shop', '/style.css']) {
      const r = await worker.fetch(new Request(`${ORIGIN}${route}`), env);
      expect(r.status, `Expected 200 on ${route}`).toBe(200);
      expect(r.headers.get('strict-transport-security')).toContain('max-age=63072000');
      if ((r.headers.get('content-type') ?? '').includes('text/html')) {
        expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
      }
    }

    // Parse-check EVERY served browser JS bundle via node:vm so client-side SyntaxErrors can NEVER ship
    for (const jsRoute of [
      '/qrcode.js',
      '/lib.js',
      '/index.js',
      '/start.js',
      '/dashboard.js',
      '/join.js',
      '/cardpage.js',
      '/review.js',
      '/staff.js',
      '/poster.js',
      '/sw.js',
    ]) {
      const jsRes = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=36`), env);
      expect(jsRes.status, `Expected 200 on ${jsRoute}`).toBe(200);
      const jsSource = await jsRes.text();
      expect(() => new vm.Script(jsSource, { filename: jsRoute }), `SyntaxError in ${jsRoute}`).not.toThrow();
      // Guard against double-escaped JS string regexes turning \d into literal 'd' inside HTML pattern="" attributes
      expect(jsSource).not.toContain('pattern="\\d');
      expect(jsSource).not.toContain('pattern="d{');
    }

    // Verify both Merchant Studio (/dashboard.js) and Staff PWA (/staff) emit valid [0-9]{4,8} PIN patterns
    const dashJs = await (await worker.fetch(new Request(`${ORIGIN}/dashboard.js?v=27`), env)).text();
    const staffHtml = await (await worker.fetch(new Request(`${ORIGIN}/staff`), env)).text();
    const landingHtml = await (await worker.fetch(new Request(`${ORIGIN}/`), env)).text();
    expect(dashJs).toContain('pattern="[0-9]{4,8}"');
    expect(dashJs.toLowerCase()).not.toContain('tappi');
    expect(staffHtml).toContain('pattern="[0-9]{4,8}"');
    expect(landingHtml).toContain('KSh 1,500');
    expect(landingHtml).toContain('KSh 4,500');
    expect(landingHtml).toContain('KSh 9,500');
    expect(landingHtml).toContain('id="simMpesaBtn"');
    expect(landingHtml).toContain('id="indTabs"');
    expect(landingHtml).toContain('id="counterTrio"');
    expect(landingHtml).toContain('id="roiMonthlyKes"');
    expect(landingHtml).toContain('href="/start?plan=duka"');
    expect(landingHtml).toContain('href="/start?plan=biashara"');
    expect(landingHtml).toContain('href="/start?plan=enterprise"');
    expect(landingHtml).toContain('id="how"');
    expect(landingHtml).toContain('id="faq"');
    expect(landingHtml).toContain('class="serif-em"');
    expect(landingHtml.toLowerCase()).not.toContain('tappi');
    expect(landingHtml.toLowerCase()).not.toContain('loyaltick');
    expect(landingHtml.toLowerCase()).not.toContain('tribe');
    expect(landingHtml).not.toContain('£');
    expect(landingHtml).not.toContain('$');
    const html5PinRegex = new RegExp('^(?:[0-9]{4,8})$');
    expect(html5PinRegex.test('1234')).toBe(true);
    expect(html5PinRegex.test('482910')).toBe(true);
    expect(html5PinRegex.test('12345678')).toBe(true);
    expect(html5PinRegex.test('123')).toBe(false);
    expect(html5PinRegex.test('dddd')).toBe(false);

    // Merchant 14-day trial self-signup
    const signupRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@shoreditchroast.co.uk', password: 'StrongPassword123!' }),
      }),
      env
    );
    expect(signupRes.status).toBe(200);
    const signupJson = (await signupRes.json()) as { ok: boolean; recoveryKey: string };
    expect(signupJson.ok).toBe(true);
    expect(signupJson.recoveryKey).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // Reset password using recovery key
    const resetRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/reset`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'owner@shoreditchroast.co.uk',
          recoveryKey: signupJson.recoveryKey,
          newPassword: 'RotatedPassword456!',
        }),
      }),
      env
    );
    expect(resetRes.status).toBe(200);
  });

  it('2. enforces Pay-First financial integrity on Prepaid, Membership & Multi-Visit Passes (rejects underpayment, blocks replay)', async () => {
    const secret = 'whsec_kadi_payfirst_2026';
    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: secret,
    };
    const worker = createKadiWorkerHandler();

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'finance@camdenespresso.co.uk', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    // Foreign currency (£ / USD) MUST be rejected — strictly Kenyan Shillings (KSh / KES) only!
    const foreignRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Foreign Currency Shop',
          reward: 'Bonus Credit',
          kind: 'prepaid',
          currency: '£',
          prepaid_topup_price: 2000,
          staffPin: '4826',
        }),
      }),
      env
    );
    expect(foreignRes.status).toBe(400);

    // Create a Kenyan Shilling Prepaid Wallet programme (KSh 2,000 top-up + 15% bonus = KSh 2,300 credit)
    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Lavington Espresso',
          tagline: 'Prepaid M-Pesa Coffee Club',
          reward: '+15% Coffee Bonus Credit',
          kind: 'prepaid',
          currency: 'KES',
          prepaid_topup_price: 2000,
          prepaid_bonus_pct: 15,
          staffPin: '4826',
        }),
      }),
      env
    );
    expect(pRes.status).toBe(200);
    const prog = (await pRes.json()) as { id: number; slug: string };

    // Customer joins via QR
    const jRes = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Liam Mwangi', phone: '+254722900123', birthday: '12-10' }),
      }),
      env
    );
    const joined = (await jRes.json()) as { token: string; code: string };

    // Initiate KSh 2,000 Pesapal/Paystack KES checkout -> balance MUST remain KSh 0 while pending!
    const chkRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${joined.token}/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ purchaseKind: 'prepaid_topup', rail: 'pesapal_card' }),
      }),
      env
    );
    const chk = (await chkRes.json()) as { checkoutId: string; expectedAmount: number; creditValue: number; currency: string };
    expect(chk.expectedAmount).toBe(2000);
    expect(chk.creditValue).toBe(2300);
    expect(chk.currency).toBe('KSh ');

    const cardBefore = await (await worker.fetch(new Request(`${ORIGIN}/api/card/${joined.token}`), env)).json() as {
      customer: { prepaid_balance: number };
    };
    expect(cardBefore.customer.prepaid_balance).toBe(0);

    // Underpaid webhook (KSh 1,900 instead of KSh 2,000) MUST fail with 422 and credit KSh 0!
    const underPayload = JSON.stringify({
      checkoutId: chk.checkoutId,
      providerRef: 'pesapal_kes_underpaid_01',
      paidAmount: 1900,
    });
    const underRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(secret, underPayload),
        },
        body: underPayload,
      }),
      env
    );
    expect(underRes.status).toBe(422);

    // Exact verified settlement (KSh 2,000) credits KSh 2,300 (+15% bonus)
    const validPayload = JSON.stringify({
      checkoutId: chk.checkoutId,
      providerRef: 'pesapal_kes_settled_01',
      paidAmount: 2000,
    });
    const sig = await hmacHex(secret, validPayload);
    const okRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-kadi-webhook-signature': sig },
        body: validPayload,
      }),
      env
    );
    expect(okRes.status).toBe(200);

    // Duplicate webhook replay is idempotent (balance stays KSh 2,300, NOT KSh 4,600!)
    const replayRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-kadi-webhook-signature': sig },
        body: validPayload,
      }),
      env
    );
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as { idempotentReplay: boolean; customer: { prepaid_balance: number } };
    expect(replayJson.idempotentReplay).toBe(true);
    expect(replayJson.customer.prepaid_balance).toBe(2300);

    // Staff logs in with PIN 4826, verifies staff lookup never leaks private TOTP seed/code, deducts KSh 500 prepaid coffee with live 2-min TOTP, then tests 15-min Undo
    const stfLogin = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: prog.slug, pin: '4826' }),
      }),
      env
    );
    const sCookie = `kadi_s=${extractCookieValue(stfLogin, 'kadi_s')}`;

    const staffLookupJson = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/staff/lookup?code=${joined.code}`, { headers: { Cookie: sCookie } }), env)
    ).json()) as { customer: Record<string, unknown> };
    expect(staffLookupJson.customer.totp_seed_hex).toBeUndefined();
    expect(staffLookupJson.customer.totp_display_code).toBeNull();

    // Deducting prepaid KSh balance WITHOUT the customer's live 8-digit 2-minute TOTP MUST fail with 401!
    const noTotpSpend = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: joined.code, action: 'prepaid_spend', amount: 500 }),
      }),
      env
    );
    expect(noTotpSpend.status).toBe(401);

    const liveCard = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${joined.token}`), env)).json()) as {
      customer: { totp_display_code: string; totp_seed_hex: string };
    };
    expect(liveCard.customer.totp_display_code).toMatch(/^[0-9]{4}-[0-9]{4}$/);
    expect(liveCard.customer.totp_seed_hex).toMatch(/^[0-9a-f]{64}$/);

    const spendRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: joined.code,
          action: 'prepaid_spend',
          amount: 500,
          totpCode: liveCard.customer.totp_display_code,
          clientId: 'offline_tx_001',
        }),
      }),
      env
    );
    expect(spendRes.status).toBe(200);
    const afterSpend = (await spendRes.json()) as { customer: { prepaid_balance: number } };
    expect(afterSpend.customer.prepaid_balance).toBe(1800);

    // Offline duplicate replay with same clientId does NOT deduct twice
    const dupSpend = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: joined.code,
          action: 'prepaid_spend',
          amount: 500,
          totpCode: liveCard.customer.totp_display_code,
          clientId: 'offline_tx_001',
        }),
      }),
      env
    );
    const dupJson = (await dupSpend.json()) as { duplicate: boolean; customer: { prepaid_balance: number } };
    expect(dupJson.duplicate).toBe(true);
    expect(dupJson.customer.prepaid_balance).toBe(1800);

    // Undo restores prepaid balance back to KSh 2,300
    const undoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: joined.code, action: 'undo' }),
      }),
      env
    );
    const afterUndo = (await undoRes.json()) as { customer: { prepaid_balance: number } };
    expect(afterUndo.customer.prepaid_balance).toBe(2300);
  });

  it('3. routes 4-5 star Tap-to-Review to Google/TripAdvisor (+bonus points) while intercepting 1-3 star complaints privately, plus Geofence & Anti-SSRF Push', async () => {
    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
    };
    const worker = createKadiWorkerHandler();

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'gm@sohobistro.co.uk', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Kilimani Bistro',
          reward: 'KSh 1,500 Bistro Reward',
          kind: 'points',
          currency: 'KSh ',
          spend_per_point: 100,
          point_goal: 100,
          google_review_url: 'https://g.page/r/kilimanibistro/review',
          tripadvisor_url: 'https://www.tripadvisor.com/KilimaniBistro',
          review_bonus_points: 30,
          latitude: 51.5136,
          longitude: -0.1365,
          geofence_radius_m: 200,
          geofence_message: 'You are right outside Kilimani Bistro — pop in for double points!',
          staffPin: '1984',
        }),
      }),
      env
    );
    const prog = (await pRes.json()) as { id: number; slug: string };

    // Join coupon & points test
    const todayMmDd = new Date().toISOString().slice(5, 10);
    const jRes = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Amelia Clarke', phone: '+447700900456', birthday: todayMmDd }),
      }),
      env
    );
    const member = (await jRes.json()) as { token: string; code: string };

    // 5-star review -> redirects to Google & awards +30 bonus points
    const rev5 = await worker.fetch(
      new Request(`${ORIGIN}/api/review/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating: 5,
          guestName: 'Amelia Clarke',
          customerCode: member.code,
          preferredPlatform: 'google',
          comment: 'Brilliant flat white and service!',
        }),
      }),
      env
    );
    const rev5Json = (await rev5.json()) as { mode: string; redirectUrl: string; bonusAwarded: number };
    expect(rev5Json.mode).toBe('public_review');
    expect(rev5Json.redirectUrl).toBe('https://g.page/r/kilimanibistro/review');
    expect(rev5Json.bonusAwarded).toBe(30);

    // 2-star review -> intercepted into private_recovery (redirectUrl === null!)
    const rev2 = await worker.fetch(
      new Request(`${ORIGIN}/api/review/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating: 2,
          guestName: 'Upset Diner',
          guestContact: 'upset@example.co.uk',
          comment: 'Long wait for table',
        }),
      }),
      env
    );
    const rev2Json = (await rev2.json()) as { mode: string; redirectUrl: string | null };
    expect(rev2Json.mode).toBe('private_recovery');
    expect(rev2Json.redirectUrl).toBeNull();

    // Geofence check: 40m away is inside 200m radius
    const geoIn = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${member.token}/geofence-check`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ latitude: 51.5138, longitude: -0.1365 }),
      }),
      env
    );
    const geoJson = (await geoIn.json()) as { insideGeofence: boolean; welcomeMessage: string };
    expect(geoJson.insideGeofence).toBe(true);
    expect(geoJson.welcomeMessage).toContain('Kilimani Bistro');

    // Anti-SSRF Web Push guard blocks non-vendor internal hostnames
    const badPush = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${member.token}/push-subscribe`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://169.254.169.254/latest/meta-data',
          p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg',
          auth: 'auth_secret_token_1234',
        }),
      }),
      env
    );
    expect(badPush.status).toBe(400);

    // Trusted FCM Web Push vendor endpoint succeeds
    const okPush = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${member.token}/push-subscribe`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/sub_amelia_01',
          p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg',
          auth: 'auth_secret_token_1234',
        }),
      }),
      env
    );
    expect(okPush.status).toBe(200);

    // Automated Birthday Retention Sweep awards birthday reward once per year
    const autoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/automations/run`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      env
    );
    const autoJson = (await autoRes.json()) as { birthdayCount: number };
    expect(autoJson.birthdayCount).toBe(1);
  });

  it('4. enforces First-Scan Table Phone Registration, Returning-Phone Reunion, Post-Payment Auto-Stamp Ticking & Split-Bill Anti-Farming Cooldown', async () => {
    const secret = 'whsec_kadi_autostamp_2026';
    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: secret,
    };
    const worker = createKadiWorkerHandler();

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ops@kilimanjaroroast.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    // Launch a 3-stamp loyalty card (1 welcome stamp on join, min spend KSh 500, 30-min anti-farming cooldown)
    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Kilimanjaro Roast House',
          tagline: 'Table QR Loyalty & Espresso Bar',
          reward: 'Complimentary House Brunch & Latte',
          kind: 'stamp',
          currency: 'KSh ',
          stamp_goal: 3,
          stamp_min_spend: 500,
          welcome_stamps: 1,
          mpesa_till: '842910',
          auto_stamp_enabled: true,
          auto_stamp_cooldown_min: 30,
          require_phone_on_join: true,
          staffPin: '7391',
        }),
      }),
      env
    );
    expect(pRes.status).toBe(200);
    const prog = (await pRes.json()) as { id: number; slug: string };

    // 1. First-time table scan WITHOUT a valid phone number is rejected (400)
    const noPhoneJoin = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Wanjiku Kamau', phone: '', tableLabel: 'T4' }),
      }),
      env
    );
    expect(noPhoneJoin.status).toBe(400);

    // 2. First-time table scan WITH Name + Local Phone (0722112233) + Table T4 succeeds
    const join1 = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Wanjiku Kamau', phone: '0722 112 233', tableLabel: 'T4' }),
      }),
      env
    );
    expect(join1.status).toBe(200);
    const card1 = (await join1.json()) as { token: string; code: string; reunitedExistingCard: boolean };
    expect(card1.reunitedExistingCard).toBe(false);

    // 3. Re-scanning on a different phone/browser with international format (+254722112233) reunites the SAME card
    const join2 = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Wanjiku Kamau', phone: '+254722112233', tableLabel: 'VIP-2' }),
      }),
      env
    );
    expect(join2.status).toBe(200);
    const card2 = (await join2.json()) as { token: string; code: string; reunitedExistingCard: boolean };
    expect(card2.reunitedExistingCard).toBe(true);
    expect(card2.token).toBe(card1.token);
    expect(card2.code).toBe(card1.code);

    // 3b. Phone-only Account Takeover Attempt (victim's phone + attacker's name) MUST be blocked with 409!
    const hijackJoin = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Mallory Intruder', phone: '+254722112233', tableLabel: 'T9' }),
      }),
      env
    );
    expect(hijackJoin.status).toBe(409);

    // 4. Returning phone scanning Table T7 updates active_table seamlessly
    const checkinRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${card1.token}/table-checkin`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tableLabel: 'T7' }),
      }),
      env
    );
    expect(checkinRes.status).toBe(200);

    const cardState0 = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${card1.token}`), env)).json()) as {
      customer: { stamps: number; rewards_available: number; active_table: string };
    };
    expect(cardState0.customer.stamps).toBe(1);
    expect(cardState0.customer.active_table).toBe('T7');

    // 5. Direct Card Bill Pay below min spend (KSh 300 < KSh 500) is blocked (400)
    const lowBillRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${card1.token}/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ purchaseKind: 'bill_auto_stamp', rail: 'mpesa_stk', billAmount: 300 }),
      }),
      env
    );
    expect(lowBillRes.status).toBe(400);

    // 6. Valid Bill Auto-Stamp Checkout (KSh 650) -> stays at 1 stamp while pending, rejects underpayment (422), ticks +1 stamp on full settlement
    const billChkRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${card1.token}/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ purchaseKind: 'bill_auto_stamp', rail: 'mpesa_stk', billAmount: 650, tableLabel: 'T7' }),
      }),
      env
    );
    expect(billChkRes.status).toBe(200);
    const billChk = (await billChkRes.json()) as { checkoutId: string; expectedAmount: number };
    expect(billChk.expectedAmount).toBe(650);

    const underBillBody = JSON.stringify({
      checkoutId: billChk.checkoutId,
      providerRef: 'MPESA_UNDER_500',
      paidAmount: 500,
    });
    const underBillRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(secret, underBillBody),
        },
        body: underBillBody,
      }),
      env
    );
    expect(underBillRes.status).toBe(422);

    const settleBillBody = JSON.stringify({
      checkoutId: billChk.checkoutId,
      providerRef: 'SG89KL102A',
      paidAmount: 650,
    });
    const settleBillRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(secret, settleBillBody),
        },
        body: settleBillBody,
      }),
      env
    );
    expect(settleBillRes.status).toBe(200);
    const settled1 = (await settleBillRes.json()) as {
      autoStamped: boolean;
      customer: { stamps: number; rewards_available: number };
    };
    expect(settled1.autoStamped).toBe(true);
    expect(settled1.customer.stamps).toBe(2);

    // 7. Split-Bill Anti-Farming Cooldown: rapid 2nd external M-Pesa Till payment within 30 mins does NOT award an extra stamp
    const rapidSplitBody = JSON.stringify({
      slug: prog.slug,
      providerRef: 'SG89KL102B',
      paidAmount: 700,
      rail: 'mpesa_stk',
      phone: '254722112233',
      tableLabel: 'T7',
    });
    const rapidSplitRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/auto-stamp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(secret, rapidSplitBody),
        },
        body: rapidSplitBody,
      }),
      env
    );
    expect(rapidSplitRes.status).toBe(200);
    const rapidSplitJson = (await rapidSplitRes.json()) as {
      matchedCustomer: boolean;
      autoStamped: boolean;
      cooldownSkipped: boolean;
      customer: { stamps: number };
    };
    expect(rapidSplitJson.matchedCustomer).toBe(true);
    expect(rapidSplitJson.autoStamped).toBe(false);
    expect(rapidSplitJson.cooldownSkipped).toBe(true);
    expect(rapidSplitJson.customer.stamps).toBe(2);

    // 8. Duplicate providerRef replay on /api/webhooks/auto-stamp is idempotent
    const replayAutoBody = JSON.stringify({
      slug: prog.slug,
      providerRef: 'SG89KL102A',
      paidAmount: 650,
      rail: 'mpesa_stk',
      phone: '254722112233',
    });
    const replayAutoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/auto-stamp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(secret, replayAutoBody),
        },
        body: replayAutoBody,
      }),
      env
    );
    expect(replayAutoRes.status).toBe(200);
    const replayAutoJson = (await replayAutoRes.json()) as { idempotentReplay: boolean; autoStamped: boolean };
    expect(replayAutoJson.idempotentReplay).toBe(true);
    expect(replayAutoJson.autoStamped).toBe(false);

    // 9. When cooldown has elapsed (or auto_stamp_cooldown_min=0), external M-Pesa C2B payment matches 254722112233 -> 0722112233, auto-ticks 3rd stamp & unlocks free reward!
    const updProgRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}`, {
        method: 'PUT',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Kilimanjaro Roast House',
          tagline: 'Table QR Loyalty & Espresso Bar',
          reward: 'Complimentary House Brunch & Latte',
          kind: 'stamp',
          currency: 'KSh ',
          stamp_goal: 3,
          stamp_min_spend: 500,
          welcome_stamps: 1,
          mpesa_till: '842910',
          auto_stamp_enabled: true,
          auto_stamp_cooldown_min: 0,
          require_phone_on_join: true,
          staffPin: '',
        }),
      }),
      env
    );
    expect(updProgRes.status).toBe(200);

    const finalPayBody = JSON.stringify({
      slug: prog.slug,
      providerRef: 'SG89KL999Z',
      paidAmount: 950,
      rail: 'mpesa_stk',
      phone: '254722112233',
      tableLabel: 'T7',
    });
    const finalPayRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/auto-stamp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(secret, finalPayBody),
        },
        body: finalPayBody,
      }),
      env
    );
    expect(finalPayRes.status).toBe(200);
    const finalPayJson = (await finalPayRes.json()) as {
      matchedCustomer: boolean;
      autoStamped: boolean;
      customer: { stamps: number; rewards_available: number; visits: number };
    };
    expect(finalPayJson.matchedCustomer).toBe(true);
    expect(finalPayJson.autoStamped).toBe(true);
    expect(finalPayJson.customer.stamps).toBe(0);
    expect(finalPayJson.customer.rewards_available).toBe(1);
    expect(finalPayJson.customer.visits).toBe(2);
  });

  it('5. enforces Staff-Only Single-Use Reward Tokens & Zero-Camera 1-Time Claim Codes (hides QR when 0 rewards, burns after 1 scan, blocks replay with 409)', async () => {
    const secret = 'whsec_kadi_single_scan_2026';
    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: secret,
    };
    const worker = createKadiWorkerHandler();

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'gm@westlandsroastery.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    // Create a 2-stamp programme (0 welcome stamps -> new member starts with 0 rewards and NO QR exposed)
    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Westlands Roastery',
          tagline: 'Specialty Coffee & Pastry',
          reward: 'Free Single-Origin Pour Over',
          kind: 'stamp',
          currency: 'KSh ',
          stamp_goal: 3,
          stamp_min_spend: 400,
          welcome_stamps: 1,
          auto_stamp_enabled: true,
          auto_stamp_cooldown_min: 0,
          require_phone_on_join: true,
          staffPin: '5519',
        }),
      }),
      env
    );
    expect(pRes.status).toBe(200);
    const prog = (await pRes.json()) as { id: number; slug: string };

    // Verify dynamic Staff PWA manifest for this venue
    const dynManifest = await worker.fetch(new Request(`${ORIGIN}/staff/${prog.slug}/manifest.webmanifest`), env);
    expect(dynManifest.status).toBe(200);
    const manifestJson = (await dynManifest.json()) as { display: string; start_url: string };
    expect(manifestJson.display).toBe('standalone');
    expect(manifestJson.start_url).toBe(`/staff/${prog.slug}`);

    // Member A joins -> 0 stamps, 0 rewards -> single_use_qr MUST be null (no QR exposed to phone cameras!)
    const jA = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'David Mwangi', phone: '+254711223344', tableLabel: 'T2' }),
      }),
      env
    );
    const memberA = (await jA.json()) as { token: string; code: string };

    const cardA0 = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${memberA.token}`), env)).json()) as {
      customer: { rewards_available: number; single_use_qr: string | null; single_use_claim_code: string | null };
    };
    expect(cardA0.customer.rewards_available).toBe(0);
    expect(cardA0.customer.single_use_qr).toBeNull();
    expect(cardA0.customer.single_use_claim_code).toBeNull();

    // Auto-stamp 2 qualifying payments -> unlocks 1 reward!
    for (const ref of ['MPESA_A_01', 'MPESA_A_02']) {
      const payBody = JSON.stringify({
        slug: prog.slug,
        providerRef: ref,
        paidAmount: 550,
        rail: 'mpesa_stk',
        phone: '+254711223344',
      });
      const payRes = await worker.fetch(
        new Request(`${ORIGIN}/api/webhooks/auto-stamp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-kadi-webhook-signature': await hmacHex(secret, payBody),
          },
          body: payBody,
        }),
        env
      );
      expect(payRes.status).toBe(200);
    }

    // Card now emits a compact (<42 chars) 2-minute rotating KADI1 TOTP QR + 8-digit TOTP display code + 6-char 1-Time Claim Code
    const cardA1 = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${memberA.token}`), env)).json()) as {
      customer: {
        rewards_available: number;
        single_use_qr: string | null;
        single_use_claim_code: string | null;
        totp_display_code: string | null;
      };
    };
    expect(cardA1.customer.rewards_available).toBe(1);
    expect(cardA1.customer.single_use_qr).toMatch(/^KADI1:[A-Z0-9]{8}:[0-9]{8}$/);
    expect(cardA1.customer.single_use_qr!.length).toBeLessThanOrEqual(42);
    expect(cardA1.customer.single_use_qr).not.toContain('http');
    expect(cardA1.customer.totp_display_code).toMatch(/^[0-9]{4}-[0-9]{4}$/);
    expect(cardA1.customer.single_use_claim_code).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);

    const singleUseQr = cardA1.customer.single_use_qr!;

    // 1. Unauthenticated caller (normal camera / outsider without Staff PIN PWA session) gets 401
    const unauthRedeem = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: singleUseQr }),
      }),
      env
    );
    expect(unauthRedeem.status).toBe(401);

    // Staff logs into the Staff Rewards PWA with PIN 5519
    const stfLogin = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: prog.slug, pin: '5519' }),
      }),
      env
    );
    expect(stfLogin.status).toBe(200);
    const sCookie = `kadi_s=${extractCookieValue(stfLogin, 'kadi_s')}`;

    // 2. Forged signature on KADI-RWD1 token is rejected with 401
    const forgedToken = `KADI-RWD1:${memberA.code}:NONCE123456789:DEADBEEF00112233`;
    const forgedRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: forgedToken }),
      }),
      env
    );
    expect(forgedRes.status).toBe(401);

    // 3. Static KADI:<code> QR string is rejected with 400 (cannot redeem via static QR)
    const staticQrRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: `KADI:${memberA.code}` }),
      }),
      env
    );
    expect(staticQrRes.status).toBe(400);

    // 4. FIRST scan in Staff PWA succeeds -> burns nonce & redeems 1 reward
    const firstScanRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: singleUseQr }),
      }),
      env
    );
    expect(firstScanRes.status).toBe(200);
    const firstScanJson = (await firstScanRes.json()) as {
      ok: boolean;
      singleScanVerified: boolean;
      burnedOnce: boolean;
      customer: { rewards_available: number; rewards_redeemed: number; single_use_qr: string | null };
    };
    expect(firstScanJson.ok).toBe(true);
    expect(firstScanJson.singleScanVerified).toBe(true);
    expect(firstScanJson.burnedOnce).toBe(true);
    expect(firstScanJson.customer.rewards_available).toBe(0);
    expect(firstScanJson.customer.rewards_redeemed).toBe(1);
    expect(firstScanJson.customer.single_use_qr).toBeNull();

    // 5. SECOND scan of the exact same QR (e.g. screenshot replay) is HARD-BLOCKED with 409 Conflict!
    const replayScanRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: singleUseQr }),
      }),
      env
    );
    expect(replayScanRes.status).toBe(409);
    const replayErr = (await replayScanRes.json()) as { error: string };
    expect(replayErr.error).toMatch(/QR_REPLAY_DETECTED|No unlocked reward|ALREADY SCANNED/);

    // 6. Test Zero-Camera 6-Character Single-Use Claim Code flow on Member B (no camera used at all!)
    const jB = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Grace Otieno', phone: '+254799887766', tableLabel: 'T5' }),
      }),
      env
    );
    const memberB = (await jB.json()) as { token: string; code: string };

    for (const ref of ['MPESA_B_01', 'MPESA_B_02']) {
      const payBody = JSON.stringify({
        slug: prog.slug,
        providerRef: ref,
        paidAmount: 600,
        rail: 'mpesa_stk',
        phone: '+254799887766',
      });
      await worker.fetch(
        new Request(`${ORIGIN}/api/webhooks/auto-stamp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-kadi-webhook-signature': await hmacHex(secret, payBody),
          },
          body: payBody,
        }),
        env
      );
    }

    const cardB1 = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${memberB.token}`), env)).json()) as {
      customer: { single_use_claim_code: string | null };
    };
    const claimCode6 = cardB1.customer.single_use_claim_code!;
    expect(claimCode6).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);

    // 1st entry of 6-character code succeeds
    const claim1Res = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: claimCode6 }),
      }),
      env
    );
    expect(claim1Res.status).toBe(200);

    // 2nd entry of the same 6-character code fails with 409 ALREADY REDEEMED
    const claim2Res = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: claimCode6 }),
      }),
      env
    );
    expect(claim2Res.status).toBe(409);
    const claim2Err = (await claim2Res.json()) as { error: string };
    expect(claim2Err.error).toContain('ALREADY REDEEMED');

    // Recent single-scan redemptions audit feed lists both verified redemptions
    const redFeedRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redemptions`, {
        headers: { Cookie: sCookie },
      }),
      env
    );
    expect(redFeedRes.status).toBe(200);
    const redFeed = (await redFeedRes.json()) as { redemptions: Array<{ customer_name: string }> };
    expect(redFeed.redemptions.length).toBe(2);
  });

  it('6. enforces Multi-Layer CSRF Shield (Origin null, cross-site Sec-Fetch-Site, form-urlencoded) & 32 KB Bounded Webhooks', async () => {
    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: 'whsec_csrf_test_2026',
    };
    const worker = createKadiWorkerHandler();

    // 1. Sandboxed iframe Origin: null POST -> 403
    const nullOrigin = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { Origin: 'null', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    expect(nullOrigin.status).toBe(403);

    // 2. Sec-Fetch-Site: cross-site POST (even when Origin omitted) -> 403
    const crossSite = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    expect(crossSite.status).toBe(403);

    // 3. HTML <form> simple-request CSRF (application/x-www-form-urlencoded) -> 415
    const formCsrf = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'csrf=1',
      }),
      env
    );
    expect(formCsrf.status).toBe(415);

    // 4. Oversized (>32 KB) webhook body rejected with 413 before wasting HMAC CPU
    const hugeBody = JSON.stringify({ pad: 'x'.repeat(40_000) });
    const hugeWebhook = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-kadi-webhook-signature': 'deadbeef' },
        body: hugeBody,
      }),
      env
    );
    expect(hugeWebhook.status).toBe(413);
  });

  it('7. Sprint 1 Exit Criteria: 120s Rotating TOTP (±120s drift tolerance, replay lock, expired screenshot block, key rotation) & 365-Day FIFO Point Batches', async () => {
    const masterSecret = 'kadi_kms_sprint1_master_secret_hex_test';
    const baseEpoch = 1_780_000_020; // deterministic timestamp inside a 120s window
    const stepT = currentTotpStep(baseEpoch);
    expect(TOTP_TIME_STEP_SECONDS).toBe(120);

    const seedV1 = await deriveWalletTotpSeedHex({
      masterSecret,
      programId: 7,
      customerId: 42,
      customerCode: 'ABCD2345',
      secretVersion: 1,
    });
    const codeAtT = await generateTotp8FromSeedHex(seedV1, stepT);
    const codeAtMinus1 = await generateTotp8FromSeedHex(seedV1, stepT - 1);
    const codeAtPlus1 = await generateTotp8FromSeedHex(seedV1, stepT + 1);
    const codeExpiredOld = await generateTotp8FromSeedHex(seedV1, stepT - 3); // 6 minutes old screenshot

    // 1. ±120s smartphone clock skew validates cleanly
    const skewBack = await verifyRedemptionTotp({
      masterSecret,
      programId: 7,
      customerId: 42,
      customerCode: 'ABCD2345',
      secretVersion: 1,
      submittedTotp: codeAtMinus1,
      lastRedeemedStep: 0,
      nowUnixSec: baseEpoch,
    });
    expect(skewBack.valid).toBe(true);
    expect(skewBack.matchedStep).toBe(stepT - 1);

    const skewFwd = await verifyRedemptionTotp({
      masterSecret,
      programId: 7,
      customerId: 42,
      customerCode: 'ABCD2345',
      secretVersion: 1,
      submittedTotp: codeAtPlus1,
      lastRedeemedStep: skewBack.matchedStep!,
      nowUnixSec: baseEpoch,
    });
    expect(skewFwd.valid).toBe(true);
    expect(skewFwd.matchedStep).toBe(stepT + 1);

    // 2. Replaying current or older window after stepT+1 is HARD-BLOCKED
    const replaySame = await verifyRedemptionTotp({
      masterSecret,
      programId: 7,
      customerId: 42,
      customerCode: 'ABCD2345',
      secretVersion: 1,
      submittedTotp: codeAtT,
      lastRedeemedStep: stepT + 1,
      nowUnixSec: baseEpoch,
    });
    expect(replaySame.valid).toBe(false);
    expect(replaySame.reason).toBe('REPLAY_BLOCKED');

    // 3. Screenshot older than window fails with EXPIRED_SCREENSHOT_OR_INVALID
    const expiredCheck = await verifyRedemptionTotp({
      masterSecret,
      programId: 7,
      customerId: 42,
      customerCode: 'ABCD2345',
      secretVersion: 1,
      submittedTotp: codeExpiredOld,
      lastRedeemedStep: 0,
      nowUnixSec: baseEpoch,
    });
    expect(expiredCheck.valid).toBe(false);
    expect(expiredCheck.reason).toBe('EXPIRED_SCREENSHOT_OR_INVALID');

    // 4. End-to-end Points FIFO batch creation, key rotation (v1 -> v2), and undo restoration
    const whSecret = 'whsec_sprint1_fifo_2026';
    const db = createSqliteD1Harness();
    const env: KadiWorkerEnv = {
      DB: db,
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: whSecret,
      KADI_MASTER_KMS_KEY: masterSecret,
    };
    const worker = createKadiWorkerHandler();

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@karengrill.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Karen Sunset Grill',
          reward: 'KSh 1,200 Grill Voucher',
          kind: 'points',
          currency: 'KSh ',
          spend_per_point: 100,
          point_goal: 100,
          point_ttl_days: 365,
          staffPin: '3690',
        }),
      }),
      env
    );
    const prog = (await pRes.json()) as { id: number; slug: string };

    const jRes = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Brian Ochieng', phone: '0712345678' }),
      }),
      env
    );
    const patron = (await jRes.json()) as { token: string; code: string };

    const stfLogin = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: prog.slug, pin: '3690' }),
      }),
      env
    );
    const sCookie = `kadi_s=${extractCookieValue(stfLogin, 'kadi_s')}`;

    // Batch 1: Spend KSh 6,000 -> +60 points (ACTIVE batch of 60 pts with 365-day TTL)
    await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: patron.code, action: 'bill', amount: 6000, force: true }),
      }),
      env
    );
    // Batch 2: Spend KSh 7,000 -> +70 points (total 130 -> 100 pts converted FIFO into 1 reward, leaving Batch 1 DEPLETED=0 and Batch 2 ACTIVE=30!)
    await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: patron.code, action: 'bill', amount: 7000, force: true }),
      }),
      env
    );

    const batchesAfterEarn = await db
      .prepare('SELECT points_earned, points_remaining, status, expires_at - earned_at AS ttl FROM loyalty_point_batches ORDER BY id ASC')
      .bind()
      .all<{ points_earned: number; points_remaining: number; status: string; ttl: number }>();
    expect(batchesAfterEarn.results.length).toBe(2);
    expect(batchesAfterEarn.results[0]).toMatchObject({ points_earned: 60, points_remaining: 0, status: 'DEPLETED', ttl: 365 * 86400 });
    expect(batchesAfterEarn.results[1]).toMatchObject({ points_earned: 70, points_remaining: 30, status: 'ACTIVE', ttl: 365 * 86400 });

    // Grab v1 TOTP code, then rotate pass security key -> old v1 TOTP code MUST fail with 401 while new v2 TOTP succeeds!
    const cardBeforeRot = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${patron.token}`), env)).json()) as {
      customer: { totp_display_code: string; qr_secret_version: number };
    };
    expect(cardBeforeRot.customer.qr_secret_version).toBe(1);
    const oldV1Totp = cardBeforeRot.customer.totp_display_code;

    const rotRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${patron.token}/rotate-key`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      env
    );
    expect(rotRes.status).toBe(200);
    const rotJson = (await rotRes.json()) as {
      qrSecretVersion: number;
      customer: { totp_display_code: string };
    };
    expect(rotJson.qrSecretVersion).toBe(2);
    expect(rotJson.customer.totp_display_code).not.toBe(oldV1Totp);

    // Old v1 TOTP rejected (401)
    const oldRedeem = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: oldV1Totp }),
      }),
      env
    );
    expect(oldRedeem.status).toBe(401);

    // New v2 8-digit TOTP (zero camera!) redeems cleanly (200) and blocks immediate replay (409)
    const newRedeem = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: rotJson.customer.totp_display_code }),
      }),
      env
    );
    expect(newRedeem.status).toBe(200);

    const replayV2 = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: rotJson.customer.totp_display_code }),
      }),
      env
    );
    expect(replayV2.status).toBe(409);
  });

  it('8. Sprint 2 Exit Criteria: Phone OTP /start Onboarding, trial_paylock Day-15 Safe Gate, 6-Char join_code Lookup & Vector A5/A4 Bleed PDF Output', async () => {
    const whSecret = 'whsec_sprint2_wizard_2026';
    const db = createSqliteD1Harness();
    const env: KadiWorkerEnv = {
      DB: db,
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: whSecret,
    };
    const worker = createKadiWorkerHandler();

    // 1. Request 4-digit OTP for Safaricom number 0722 555 888
    const otpReq = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '0722 555 888', businessName: 'Nairobi Roast Lab' }),
      }),
      env
    );
    expect(otpReq.status).toBe(200);
    const otpReqJson = (await otpReq.json()) as { ok: boolean; phoneE164: string; instantTrialOtp: string };
    expect(otpReqJson.phoneE164).toBe('+254722555888');
    expect(otpReqJson.instantTrialOtp).toMatch(/^[0-9]{4}$/);

    // 2. Verify OTP -> creates trial_paylock workspace (14 days, 50 Utility alert cap)
    const otpVer = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: '0722 555 888',
          otp: otpReqJson.instantTrialOtp,
          businessName: 'Nairobi Roast Lab',
        }),
      }),
      env
    );
    expect(otpVer.status).toBe(200);
    const mCookie = `kadi_m=${extractCookieValue(otpVer, 'kadi_m')}`;

    const meJson = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/me`, { headers: { Cookie: mCookie } }), env)
    ).json()) as { planTier: string; trialDaysLeft: number; msgQuotaLimit: number };
    expect(meJson.planTier).toBe('trial_paylock');
    expect(meJson.trialDaysLeft).toBeGreaterThanOrEqual(13);
    expect(meJson.msgQuotaLimit).toBe(50);

    // 3. Launch programme via /start payload -> auto-generates unique 6-char join_code (zero TRIBE bleed)
    const createRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Nairobi Roast Lab',
          tagline: 'Specialty Kenyan Coffee',
          industry: 'cafe',
          logo_monogram: 'NR',
          kind: 'stamp',
          currency: 'KSh ',
          reward: 'Free Barista Cappuccino',
          stamp_goal: 6,
          stamp_min_spend: 450,
          welcome_stamps: 1,
          staffPin: '2580',
        }),
      }),
      env
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: number; slug: string; joinCode: string };
    expect(created.joinCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(created.joinCode.toUpperCase()).not.toContain('TRIB');

    // 4. Broken-camera 6-char join_code resolves to slug via /api/public/by-code/:code
    const lookupRes = await worker.fetch(new Request(`${ORIGIN}/api/public/by-code/${created.joinCode}`), env);
    expect(lookupRes.status).toBe(200);
    const lookupJson = (await lookupRes.json()) as { slug: string; joinCode: string };
    expect(lookupJson.slug).toBe(created.slug);

    // 5. Simulate Day-15 trial expiry: CSV export & push broadcast return 402, while customer Auto-Stamp earning stays 100% active!
    const joinRes = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${created.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Faith Njeri', phone: '0733111222' }),
      }),
      env
    );
    expect(joinRes.status).toBe(200);

    await db
      .prepare('UPDATE merchants SET trial_ends_at=?')
      .bind(Math.floor(Date.now() / 1000) - 120)
      .run();

    const expCsv = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${created.id}/export`, { headers: { Cookie: mCookie } }),
      env
    );
    expect(expCsv.status).toBe(402);

    const expPush = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${created.id}/push-broadcast`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetSegment: 'all', title: 'Promo', body: 'Visit today' }),
      }),
      env
    );
    expect(expPush.status).toBe(402);

    const autoBody = JSON.stringify({
      slug: created.slug,
      providerRef: 'MPESA_DAY15_ACTIVE_01',
      paidAmount: 650,
      rail: 'mpesa_stk',
      phone: '254733111222',
    });
    const autoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/auto-stamp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(whSecret, autoBody),
        },
        body: autoBody,
      }),
      env
    );
    expect(autoRes.status).toBe(200);
    const autoJson = (await autoRes.json()) as { autoStamped: boolean };
    expect(autoJson.autoStamped).toBe(true);

    // 6. Verify Client-Side Zero-RAM Vector ISO PDF 1.4 Generator (A5 clean + A4 with 3mm bleed & crop marks)
    const sandbox: Record<string, unknown> = {
      window: {},
      qrcode: () => ({
        addData() {},
        make() {},
        getModuleCount: () => 29,
        isDark: (r: number, c: number) => (r + c) % 2 === 0,
      }),
    };
    vm.runInNewContext(KADI_VECTOR_POSTER_ENGINE_JS, sandbox);
    const engine = (sandbox.window as {
      KadiPosterEngine: {
        wcagContrastRatio(a: string, b: string): number;
        buildVectorPosterPdfBytes(opts: Record<string, unknown>): Uint8Array;
      };
    }).KadiPosterEngine;

    expect(engine.wcagContrastRatio('#214660', '#FAF5ED')).toBeGreaterThan(7.0);

    const a5Bytes = engine.buildVectorPosterPdfBytes({
      format: 'A5',
      includeBleed: false,
      slug: created.slug,
      joinCode: created.joinCode,
      name: 'Nairobi Roast Lab',
      monogram: 'NR',
      reward: 'Free Barista Cappuccino',
      c1: '#214660',
      c2: '#E275A0',
      fg: '#FAF5ED',
      qrUrl: `${ORIGIN}/j/${created.slug}`,
    });
    const a5Text = new TextDecoder().decode(a5Bytes);
    expect(a5Text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(a5Text).toContain('/MediaBox [0 0 419.53 595.28]');
    expect(a5Text).toContain(`Camera broken? Visit kadi.7starlabs.com and enter code: ${created.joinCode}`);
    expect(a5Text).toContain('Secured by Kadi Pay-Lock - Get yours free at kadi.7starlabs.com');
    expect(a5Text.trimEnd().endsWith('%%EOF')).toBe(true);

    const a4BleedBytes = engine.buildVectorPosterPdfBytes({
      format: 'A4',
      includeBleed: true,
      slug: created.slug,
      joinCode: created.joinCode,
      name: 'Nairobi Roast Lab',
      monogram: 'NR',
      reward: 'Free Barista Cappuccino',
      c1: '#214660',
      c2: '#E275A0',
      fg: '#FAF5ED',
      qrUrl: `${ORIGIN}/j/${created.slug}`,
    });
    const a4Text = new TextDecoder().decode(a4BleedBytes);
    // A4 (595.28 x 841.89) + 2 * 8.50pt (3mm bleed) = 612.28 x 858.89
    expect(a4Text).toContain('/MediaBox [0 0 612.28 858.89]');
    expect(a4Text).toContain('/TrimBox [8.50 8.50 603.78 850.39]');
    expect(a4Text.toUpperCase()).not.toContain('TRIBE1');
  });

  it('9. Sprint 3 Exit Criteria A: Atomic FIFO Points Redemption (burns oldest batches first), Reversible 15m Undo & 365-Day BREAKAGE_EXPIRE Liability Retirement', async () => {
    const whSecret = 'whsec_sprint3_fifo_breakage_2026';
    const db = createSqliteD1Harness();
    const env: KadiWorkerEnv = {
      DB: db,
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: whSecret,
    };
    const worker = createKadiWorkerHandler();

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'finance@westlandsterrace.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    // Create a VIP Tier points programme where 1 pt = KSh 2 liability value
    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Westlands Sky Terrace',
          reward: 'VIP Lounge Credit (1 pt = KSh 2)',
          kind: 'tier',
          currency: 'KSh ',
          spend_per_point: 100,
          silver_at: 500,
          gold_at: 1500,
          point_ttl_days: 365,
          ksh_per_point: 2,
          staffPin: '4422',
        }),
      }),
      env
    );
    expect(pRes.status).toBe(200);
    const prog = (await pRes.json()) as { id: number; slug: string };

    const jRes = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Amina Hassan', phone: '0722334455' }),
      }),
      env
    );
    const patron = (await jRes.json()) as { token: string; code: string };
    const custRow = await db
      .prepare('SELECT id FROM customers WHERE code=?')
      .bind(patron.code)
      .first<{ id: number }>();
    const cid = custRow!.id;

    // Seed 3 distinct point batches with staggered expiry dates (total = 150 pts)
    const now = Math.floor(Date.now() / 1000);
    await db
      .prepare(
        `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
         VALUES
           (?,?,'BATCH_OLD_40',40,40,'ACTIVE',?,?),
           (?,?,'BATCH_MID_50',50,50,'ACTIVE',?,?),
           (?,?,'BATCH_NEW_60',60,60,'ACTIVE',?,?)`
      )
      .bind(
        prog.id, cid, now - 355 * 86400, now + 10 * 86400,
        prog.id, cid, now - 275 * 86400, now + 90 * 86400,
        prog.id, cid, now - 65 * 86400, now + 300 * 86400
      )
      .run();
    await db.prepare('UPDATE customers SET points=150, lifetime_points=150 WHERE id=?').bind(cid).run();

    const stfLogin = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: prog.slug, pin: '4422' }),
      }),
      env
    );
    const sCookie = `kadi_s=${extractCookieValue(stfLogin, 'kadi_s')}`;

    // 1. Burning points WITHOUT live 2-minute TOTP is rejected (401)
    const noTotpBurn = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: patron.code, action: 'redeem_points', amount: 70 }),
      }),
      env
    );
    expect(noTotpBurn.status).toBe(401);

    // 2. Burn 70 points with live TOTP -> burns all 40 from BATCH_OLD_40 (DEPLETED) + 30 from BATCH_MID_50 (20 left), leaving BATCH_NEW_60 at 60!
    const livePass = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${patron.token}`), env)).json()) as {
      customer: { totp_display_code: string };
    };
    expect(livePass.customer.totp_display_code).toMatch(/^[0-9]{4}-[0-9]{4}$/);

    const burnRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: patron.code,
          action: 'redeem_points',
          amount: 70,
          totpCode: livePass.customer.totp_display_code,
        }),
      }),
      env
    );
    expect(burnRes.status).toBe(200);
    const burnJson = (await burnRes.json()) as { message: string; customer: { points: number } };
    expect(burnJson.customer.points).toBe(80);
    expect(burnJson.message).toContain('KSh 140');

    const afterBurnBatches = await db
      .prepare('SELECT provider_ref, points_remaining, status FROM loyalty_point_batches WHERE customer_id=? ORDER BY id ASC')
      .bind(cid)
      .all<{ provider_ref: string; points_remaining: number; status: string }>();
    expect(afterBurnBatches.results).toEqual([
      { provider_ref: 'BATCH_OLD_40', points_remaining: 0, status: 'DEPLETED' },
      { provider_ref: 'BATCH_MID_50', points_remaining: 20, status: 'ACTIVE' },
      { provider_ref: 'BATCH_NEW_60', points_remaining: 60, status: 'ACTIVE' },
    ]);

    // 3. 15-Minute Staff Undo restores exact FIFO batches (40, 50, 60) and balance (150)!
    const undoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: patron.code, action: 'undo' }),
      }),
      env
    );
    expect(undoRes.status).toBe(200);
    const afterUndoBatches = await db
      .prepare('SELECT provider_ref, points_remaining, status FROM loyalty_point_batches WHERE customer_id=? ORDER BY id ASC')
      .bind(cid)
      .all<{ provider_ref: string; points_remaining: number; status: string }>();
    expect(afterUndoBatches.results).toEqual([
      { provider_ref: 'BATCH_OLD_40', points_remaining: 40, status: 'ACTIVE' },
      { provider_ref: 'BATCH_MID_50', points_remaining: 50, status: 'ACTIVE' },
      { provider_ref: 'BATCH_NEW_60', points_remaining: 60, status: 'ACTIVE' },
    ]);

    // 4. Advance clock +11 days so BATCH_OLD_40 expires -> run signed /api/webhooks/expiry-cron
    const cronPayload = JSON.stringify({ nowUnixSec: now + 11 * 86400 });
    const cronRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/expiry-cron`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(whSecret, cronPayload),
        },
        body: cronPayload,
      }),
      env
    );
    expect(cronRes.status).toBe(200);
    const cronJson = (await cronRes.json()) as {
      expiredBatchesCount: number;
      expiredPointsTotal: number;
      kshLiabilityRetiredTotal: number;
    };
    expect(cronJson.expiredBatchesCount).toBe(1);
    expect(cronJson.expiredPointsTotal).toBe(40);
    expect(cronJson.kshLiabilityRetiredTotal).toBe(80); // 40 pts * KSh 2/pt

    // Re-running cron at exact same timestamp is 100% idempotent (0 duplicate breakage deductions)
    const cronReplay = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/expiry-cron`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(whSecret, cronPayload),
        },
        body: cronPayload,
      }),
      env
    );
    const cronReplayJson = (await cronReplay.json()) as { expiredBatchesCount: number };
    expect(cronReplayJson.expiredBatchesCount).toBe(0);

    // Merchant Studio stats reflect active liability (110 pts = KSh 220) and retired breakage (40 pts = KSh 80)
    const statsJson = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/programs/${prog.id}/stats`, { headers: { Cookie: mCookie } }), env)
    ).json()) as {
      activePointsLiability: number;
      activeKshLiability: number;
      breakageExpiredPoints: number;
      breakageKshRetired: number;
    };
    expect(statsJson.activePointsLiability).toBe(110);
    expect(statsJson.activeKshLiability).toBe(220);
    expect(statsJson.breakageExpiredPoints).toBe(40);
    expect(statsJson.breakageKshRetired).toBe(80);
  });

  it('10. Sprint 3 Exit Criteria B: Wallet-Consolidated 30d/7d Meta Utility (kadi_points_expiry_notice_v1), Zero Duplicates, SMS Failover & KDPA STOP/TOKA Suppression', async () => {
    // 1. Guardrail check on approved Utility template copy
    const sampleUtil = buildTransactionalExpiryUtilityCopy({
      totalPoints: 245,
      businessName: 'Kilimani Roast Club',
      expiresAtUnixSec: 1_798_761_600,
      passUrl: 'https://kadi.7starlabs.com/c/tok_sample',
    });
    expect(KADI_UTILITY_TEMPLATE_NAME).toBe('kadi_points_expiry_notice_v1');
    expect(sampleUtil.textBody).toContain('Account Notice: You have 245 loyalty points at Kilimani Roast Club scheduled to expire on');
    expect(sampleUtil.textBody).toContain('Reply STOP to mute alerts.');

    const whSecret = 'whsec_sprint3_meta_kdpa_2026';
    const db = createSqliteD1Harness();
    const env: KadiWorkerEnv = {
      DB: db,
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: whSecret,
      META_APP_SECRET: whSecret,
      META_WEBHOOK_VERIFY_TOKEN: 'kadi_meta_verify_tok',
      WHATSAPP_ACCESS_TOKEN: 'wa_live_test_tok',
      WHATSAPP_PHONE_NUMBER_ID: '109876543210',
      SMS_WEBHOOK_URL: 'https://sms-gateway.internal.test/send',
    };
    const worker = createKadiWorkerHandler();

    // Verify Meta GET webhook challenge handshake
    const challengeRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/meta-whatsapp?hub.mode=subscribe&hub.verify_token=kadi_meta_verify_tok&hub.challenge=CHALLENGE_9876`),
      env
    );
    expect(challengeRes.status).toBe(200);
    expect(await challengeRes.text()).toBe('CHALLENGE_9876');

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alerts@kilimaniroast.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Kilimani Roast Club',
          reward: 'KSh 1,000 Coffee Reward',
          kind: 'points',
          currency: 'KSh ',
          spend_per_point: 100,
          point_goal: 200,
          staffPin: '8811',
        }),
      }),
      env
    );
    const prog = (await pRes.json()) as { id: number; slug: string };

    // Join Patron A (4 coffee visits in same week -> must receive 1 consolidated 30d WhatsApp Utility alert!)
    const jA = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Kevin Mutua', phone: '0711999888' }),
      }),
      env
    );
    const patronA = (await jA.json()) as { token: string; code: string };
    const cidA = (await db.prepare('SELECT id FROM customers WHERE code=?').bind(patronA.code).first<{ id: number }>())!.id;

    // Join Patron B (non-WhatsApp feature-phone number -> WhatsApp returns 400 -> must automatically fail over to SMS!)
    const jB = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Mary Wambui', phone: '0733444555' }),
      }),
      env
    );
    const patronB = (await jB.json()) as { token: string; code: string };
    const cidB = (await db.prepare('SELECT id FROM customers WHERE code=?').bind(patronB.code).first<{ id: number }>())!.id;

    const now = 1_790_000_000;
    // Patron A has 4 separate batches expiring in 28-30 days (15 + 20 + 25 + 30 = 90 pts)
    await db
      .prepare(
        `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
         VALUES
           (?,?,'COFFEE_1',15,15,'ACTIVE',?,?),
           (?,?,'COFFEE_2',20,20,'ACTIVE',?,?),
           (?,?,'COFFEE_3',25,25,'ACTIVE',?,?),
           (?,?,'COFFEE_4',30,30,'ACTIVE',?,?)`
      )
      .bind(
        prog.id, cidA, now - 337 * 86400, now + 28 * 86400,
        prog.id, cidA, now - 336 * 86400, now + 29 * 86400,
        prog.id, cidA, now - 335 * 86400, now + 29 * 86400 + 3600,
        prog.id, cidA, now - 335 * 86400, now + 30 * 86400
      )
      .run();

    // Patron B has 1 batch expiring in 6 days (65 pts -> 7-day urgent notice)
    await db
      .prepare(
        `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
         VALUES(?,?,'B_URGENT_65',65,65,'ACTIVE',?,?)`
      )
      .bind(prog.id, cidB, now - 359 * 86400, now + 6 * 86400)
      .run();

    const outboundCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const u = String(input);
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      outboundCalls.push({ url: u, body: parsedBody });

      if (u.includes('graph.facebook.com')) {
        // Patron B (254733444555) is a non-WhatsApp number -> return 400 to trigger immediate SMS failover
        if (parsedBody.to === '254733444555') {
          return new Response(JSON.stringify({ error: { message: 'Recipient not on WhatsApp' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.KEVIN_30D_CONSOLIDATED' }] }), { status: 200 });
      }
      if (u.includes('sms-gateway.internal.test')) {
        return new Response(JSON.stringify({ messageId: 'sms_failover_ok_01' }), { status: 200 });
      }
      return new Response('ok', { status: 200 });
    };

    const envWithMockFetch: KadiWorkerEnv = { ...env, fetchImpl: mockFetch };

    const sweep1 = await runDailyFifoExpiryAndWarningSweep(env, {
      nowUnixSec: now,
      fetchFn: mockFetch,
      throttleDelayMs: 0,
    });
    // Patron A: 1 consolidated 30d WhatsApp message (NOT 4!). Patron B: 1 WhatsApp failed -> 1 SMS failover!
    expect(sweep1.alerts30dSent).toBe(1);
    expect(sweep1.alerts7dSent).toBe(1);
    expect(sweep1.smsFailoversUsed).toBe(1);
    expect(outboundCalls.length).toBe(3); // 1 WA ok (Patron A) + 1 WA 400 (Patron B) + 1 SMS ok (Patron B)

    const kevinWaCall = outboundCalls.find((c) => c.url.includes('graph.facebook.com') && c.body.to === '254711999888')!;
    const tpl = kevinWaCall.body.template as { name: string; components: Array<{ parameters: Array<{ text: string }> }> };
    expect(tpl.name).toBe('kadi_points_expiry_notice_v1');
    expect(tpl.components[0]!.parameters[0]!.text).toBe('90'); // 15+20+25+30 consolidated!

    // 2. Re-running sweep immediately dispatches ZERO duplicates!
    outboundCalls.length = 0;
    const sweep2 = await runDailyFifoExpiryAndWarningSweep(env, {
      nowUnixSec: now + 60,
      fetchFn: mockFetch,
      throttleDelayMs: 0,
    });
    expect(sweep2.alerts30dSent).toBe(0);
    expect(sweep2.alerts7dSent).toBe(0);
    expect(outboundCalls.length).toBe(0);

    // 3. Meta Webhook async failed status on Patron A's wamid triggers SMS failover WITHOUT double-charging quota!
    const quotaBeforeWebhook = await db.prepare('SELECT msg_quota_used FROM merchants').bind().first<{ msg_quota_used: number }>();
    expect(quotaBeforeWebhook?.msg_quota_used).toBe(2);

    const metaStatusBody = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: 'wamid.KEVIN_30D_CONSOLIDATED', status: 'failed' }],
                messages: [{ from: '254711999888', text: { body: 'TOKA' } }],
              },
            },
          ],
        },
      ],
    });
    const metaWhRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/meta-whatsapp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': `sha256=${await hmacHex(whSecret, metaStatusBody)}`,
        },
        body: metaStatusBody,
      }),
      envWithMockFetch
    );
    expect(metaWhRes.status).toBe(200);
    const metaWhJson = (await metaWhRes.json()) as { optOutsApplied: number; smsFailoversTriggered: number };
    expect(metaWhJson.optOutsApplied).toBe(1); // KDPA Swahili 'TOKA' muted Patron A!
    expect(metaWhJson.smsFailoversTriggered).toBe(1);

    const quotaAfterWebhook = await db.prepare('SELECT msg_quota_used FROM merchants').bind().first<{ msg_quota_used: number }>();
    expect(quotaAfterWebhook?.msg_quota_used).toBe(2); // Zero double-billing!

    // 4. Advance +22 days so Patron A enters the 7-day window -> KDPA opt-out suppresses outbound alert with 0 network calls!
    outboundCalls.length = 0;
    const sweep7dMuted = await runDailyFifoExpiryAndWarningSweep(env, {
      nowUnixSec: now + 22 * 86400,
      fetchFn: mockFetch,
      throttleDelayMs: 0,
    });
    expect(sweep7dMuted.suppressedOptOutCount).toBe(1);
    expect(sweep7dMuted.alerts7dSent).toBe(0);
    expect(outboundCalls.length).toBe(0);

    // 5. Customer pass self-serve KDPA preference endpoint + full KDPA card erasure succeed cleanly
    const prefRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${patronB.token}/alerts-pref`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ muteAlerts: true }),
      }),
      env
    );
    expect(prefRes.status).toBe(200);

    const delRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${patronA.token}/delete`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      }),
      env
    );
    expect(delRes.status).toBe(200);
  });

  it('11. Sprint 4: Named Per-Cashier Staff PINs (Uniqueness, Attribution, Instant Suspension, Tier Caps) & Automated Pay-First M-Pesa STK / Ratiba SaaS Billing', async () => {
    const whSecret = 'whsec_sprint4_staff_billing_2026';
    const db = createSqliteD1Harness();
    let capturedDarajaCallbackUrl = '';

    const mockDarajaFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const u = String(input);
      if (u.includes('/oauth/v1/generate')) {
        return new Response(JSON.stringify({ access_token: 'daraja_oauth_tok_test', expires_in: '3599' }), { status: 200 });
      }
      if (u.includes('/mpesa/stkpush/v1/processrequest')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { CallBackURL: string; Amount: number };
        capturedDarajaCallbackUrl = body.CallBackURL;
        return new Response(
          JSON.stringify({
            MerchantRequestID: '29115-34620561-1',
            CheckoutRequestID: 'ws_CO_10122026231500999',
            ResponseCode: '0',
            CustomerMessage: 'Success. Request accepted for processing',
          }),
          { status: 200 }
        );
      }
      return new Response('ok', { status: 200 });
    };

    const env: KadiWorkerEnv = {
      DB: db,
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: whSecret,
      SAAS_BILLING_WEBHOOK_SECRET: whSecret,
      DARAJA_CONSUMER_KEY: 'daraja_key_test',
      DARAJA_CONSUMER_SECRET: 'daraja_sec_test',
      DARAJA_SHORTCODE: '174379',
      DARAJA_PASSKEY: 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919',
      DARAJA_ENV: 'sandbox',
      fetchImpl: mockDarajaFetch,
    };
    const worker = createKadiWorkerHandler();

    // 1. Merchant signs up -> starts on trial_paylock (maxNamedStaff = 3, msgQuotaLimit = 50)
    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@nyalilounge.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Nyali Ocean Lounge',
          reward: 'Complimentary Coastal Cocktail',
          kind: 'stamp',
          currency: 'KSh ',
          stamp_goal: 3,
          stamp_min_spend: 0,
          welcome_stamps: 2,
          staffPin: '2580',
        }),
      }),
      env
    );
    const prog = (await pRes.json()) as { id: number; slug: string };

    // 2. Assigning a staff PIN identical to Master Owner PIN (2580) is rejected with 409
    const dupMasterRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Jane Wanjiku', role: 'waiter', pin: '2580' }),
      }),
      env
    );
    expect(dupMasterRes.status).toBe(409);

    // 3. Create 3 named staff members (fills trial/duka 3-staff cap)
    const stf1 = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Jane Wanjiku', role: 'waiter', pin: '1414' }),
      }),
      env
    );
    expect(stf1.status).toBe(200);
    const jane = ((await stf1.json()) as { staffMember: { id: number } }).staffMember;

    // Duplicate peer PIN (1414) rejected with 409
    const dupPeer = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Brian Ochieng', role: 'barista', pin: '1414' }),
      }),
      env
    );
    expect(dupPeer.status).toBe(409);

    await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Brian Ochieng', role: 'barista', pin: '2828' }),
      }),
      env
    );
    await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Peter Kamau', role: 'cashier', pin: '3939' }),
      }),
      env
    );

    // 4th named staff PIN on trial_paylock (cap 3) is blocked with 402 Upgrade Required!
    const capBlocked = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Mercy Achieng', role: 'waiter', pin: '4747' }),
      }),
      env
    );
    expect(capBlocked.status).toBe(402);

    // 4. Jane Wanjiku logs into /api/staff/login with PIN 1414, stamps a guest & redeems reward -> shift audit attributes both to Jane!
    const janeLogin = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: prog.slug, pin: '1414' }),
      }),
      env
    );
    expect(janeLogin.status).toBe(200);
    const janeLoginJson = (await janeLogin.json()) as { staff: { id: number; name: string } };
    expect(janeLoginJson.staff.name).toBe('Jane Wanjiku (Waiter)');
    const janeCookie = `kadi_s=${extractCookieValue(janeLogin, 'kadi_s')}`;

    const guestJoin = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Hassan Ali', phone: '0712000111' }),
      }),
      env
    );
    const guest = (await guestJoin.json()) as { token: string; code: string };

    // Jane adds 3rd stamp -> unlocks reward
    const stampByJane = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: janeCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: guest.code, action: 'stamp', amount: 1 }),
      }),
      env
    );
    expect(stampByJane.status).toBe(200);

    const guestCard = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${guest.token}`), env)).json()) as {
      customer: { single_use_qr: string };
    };

    // Jane scans & burns the reward
    const redeemByJane = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/redeem-once`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: janeCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: guestCard.customer.single_use_qr }),
      }),
      env
    );
    expect(redeemByJane.status).toBe(200);
    const redeemByJaneJson = (await redeemByJane.json()) as { redeemedByStaff: string };
    expect(redeemByJaneJson.redeemedByStaff).toBe('Jane Wanjiku (Waiter)');

    // Shift redemptions feed shows Jane Wanjiku (Waiter)
    const redFeed = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/staff/redemptions`, { headers: { Cookie: janeCookie } }), env)
    ).json()) as { redemptions: Array<{ staff_name: string }> };
    expect(redFeed.redemptions[0]?.staff_name).toBe('Jane Wanjiku (Waiter)');

    // 5. Manager suspends Jane -> Jane's active session is killed immediately (401), while her shift audit counts stay intact!
    const suspendRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff/${jane.id}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: false }),
      }),
      env
    );
    expect(suspendRes.status).toBe(200);

    const janeAfterSuspend = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/me`, { headers: { Cookie: janeCookie } }),
      env
    );
    expect(janeAfterSuspend.status).toBe(401);

    const staffReport = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, { headers: { Cookie: mCookie } }), env)
    ).json()) as { staff: Array<{ id: number; active: boolean; stamps_and_bills: number; redemptions: number }> };
    const janeRow = staffReport.staff.find((s) => s.id === jane.id)!;
    expect(janeRow).toMatchObject({ active: false, stamps_and_bills: 1, redemptions: 1 });

    // 6. Automated Pay-First M-Pesa STK Push Plan Upgrade to Biashara Growth (KSh 4,500/mo)
    const chkRes = await worker.fetch(
      new Request(`${ORIGIN}/api/billing/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planTier: 'biashara',
          billingCycle: 'monthly',
          rail: 'mpesa_stk',
          phone: '0722 800 900',
        }),
      }),
      env
    );
    expect(chkRes.status).toBe(200);
    const chkJson = (await chkRes.json()) as {
      invoiceId: string;
      accountRef: string;
      expectedAmountKes: number;
      stkPushDispatched: boolean;
      checkoutRequestId: string;
    };
    expect(chkJson.expectedAmountKes).toBe(4500);
    expect(chkJson.stkPushDispatched).toBe(true);
    expect(chkJson.checkoutRequestId).toBe('ws_CO_10122026231500999');
    expect(capturedDarajaCallbackUrl).toContain(`invoice=${chkJson.invoiceId}`);
    expect(capturedDarajaCallbackUrl).toContain('cb_sig=');

    // STRICT PAY-FIRST: Before callback settles, planTier MUST remain trial_paylock!
    const mePending = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/me`, { headers: { Cookie: mCookie } }), env)
    ).json()) as { planTier: string; msgQuotaLimit: number };
    expect(mePending.planTier).toBe('trial_paylock');
    expect(mePending.msgQuotaLimit).toBe(50);

    // Forged unsigned callback is rejected with 401
    const forgedCb = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/saas-billing?invoice=${chkJson.invoiceId}&cb_sig=deadbeef`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Body: { stkCallback: { ResultCode: 0 } } }),
      }),
      env
    );
    expect(forgedCb.status).toBe(401);

    // Underpaid settlement (KSh 1,500 paid on a KSh 4,500 Biashara invoice) is rejected with 422!
    const underBody = JSON.stringify({
      invoiceId: chkJson.invoiceId,
      providerReceipt: 'MPESA_UNDER_1500',
      paidAmountKes: 1500,
    });
    const underRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/saas-billing`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(whSecret, underBody),
        },
        body: underBody,
      }),
      env
    );
    expect(underRes.status).toBe(422);

    // Valid Safaricom Daraja STK Callback (ResultCode=0, Amount=4500, MpesaReceiptNumber='SJK994411M') upgrades automatically!
    const darajaSuccessBody = JSON.stringify({
      Body: {
        stkCallback: {
          MerchantRequestID: '29115-34620561-1',
          CheckoutRequestID: 'ws_CO_10122026231500999',
          ResultCode: 0,
          ResultDesc: 'The service request is processed successfully.',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 4500 },
              { Name: 'MpesaReceiptNumber', Value: 'SJK994411M' },
              { Name: 'PhoneNumber', Value: 254722800900 },
            ],
          },
        },
      },
    });
    const settleStk = await worker.fetch(
      new Request(capturedDarajaCallbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: darajaSuccessBody,
      }),
      env
    );
    expect(settleStk.status).toBe(200);
    const settleStkJson = (await settleStk.json()) as {
      upgraded: boolean;
      planTier: string;
      msgQuotaLimit: number;
      maxNamedStaff: number;
    };
    expect(settleStkJson).toMatchObject({
      upgraded: true,
      planTier: 'biashara',
      msgQuotaLimit: 250,
      maxNamedStaff: 10,
    });

    // Duplicate callback replay is 100% idempotent (does not double-extend period)
    const replayStk = await worker.fetch(
      new Request(capturedDarajaCallbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: darajaSuccessBody,
      }),
      env
    );
    expect(replayStk.status).toBe(200);
    expect(((await replayStk.json()) as { idempotentReplay: boolean }).idempotentReplay).toBe(true);

    // /api/me now reflects Biashara Growth (10 Named Staff, 250 Utility alerts), and adding extra staff PINs now succeeds!
    const meUpgraded = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/me`, { headers: { Cookie: mCookie } }), env)
    ).json()) as { planTier: string; msgQuotaLimit: number; maxNamedStaff: number; paidDaysLeft: number };
    expect(meUpgraded.planTier).toBe('biashara');
    expect(meUpgraded.msgQuotaLimit).toBe(250);
    expect(meUpgraded.maxNamedStaff).toBe(10);
    expect(meUpgraded.paidDaysLeft).toBeGreaterThanOrEqual(29);

    // Re-activating Jane + adding Mercy (4th active staff member) now succeeds on Biashara!
    await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff/${jane.id}`, {
        method: 'PATCH',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: true }),
      }),
      env
    );
    const mercyOk = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/staff`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Mercy Achieng', role: 'waiter', pin: '4747' }),
      }),
      env
    );
    expect(mercyOk.status).toBe(200);

    // 7. Test Daraja C2B / M-Pesa Ratiba Standing Order Annual Enterprise Upgrade (KSh 95,000/yr)
    const ratibaChk = (await (
      await worker.fetch(
        new Request(`${ORIGIN}/api/billing/checkout`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            planTier: 'enterprise',
            billingCycle: 'annual',
            rail: 'mpesa_ratiba',
            phone: '0722 800 900',
          }),
        }),
        env
      )
    ).json()) as { accountRef: string; expectedAmountKes: number };
    expect(ratibaChk.expectedAmountKes).toBe(95000);

    const c2bRatibaBody = JSON.stringify({
      TransID: 'RATIBA95000K',
      TransAmount: '95000.00',
      BillRefNumber: ratibaChk.accountRef,
      MSISDN: '254722800900',
      IsRatiba: true,
    });
    const ratibaSettle = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/saas-billing`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(whSecret, c2bRatibaBody),
        },
        body: c2bRatibaBody,
      }),
      env
    );
    expect(ratibaSettle.status).toBe(200);
    const meEnt = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/me`, { headers: { Cookie: mCookie } }), env)
    ).json()) as { planTier: string; billingCycle: string; ratibaActive: boolean; msgQuotaLimit: number; maxNamedStaff: number };
    expect(meEnt).toMatchObject({
      planTier: 'enterprise',
      billingCycle: 'annual',
      ratibaActive: true,
      msgQuotaLimit: 600,
      maxNamedStaff: 9999,
    });
  });

  it('12. Zero-Trust n8n Daraja Production Vault Bridge: HMAC intent handshake, replay block & end-to-end STK upgrade', async () => {
    const whSecret = 'whsec_kadi_n8n_daraja_bridge_2026';
    const n8nBridgeUrl = 'https://n8n.7starlabs.com/webhook/kadi-daraja-stk-push';
    let verifiedIntentPayload: Record<string, unknown> | null = null;
    let capturedCallbackUrl = '';

    const worker = createKadiWorkerHandler();
    const envRef: { current?: KadiWorkerEnv } = {};

    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: whSecret,
      N8N_DARAJA_STK_WEBHOOK_URL: n8nBridgeUrl,
      SAAS_MPESA_TILL: '6956726',
      fetchImpl: async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr === n8nBridgeUrl) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { invoiceId: string; intentSig: string };
          expect(body.invoiceId).toMatch(/^inv_[a-z0-9]+$/);
          expect(body.intentSig).toMatch(/^[a-f0-9]{64}$/);

          // 1. Tampered signature MUST fail closed (verified: false)
          const badVerify = await worker.fetch(
            new Request(
              `${ORIGIN}/api/webhooks/verify-stk-intent?invoice=${encodeURIComponent(body.invoiceId)}&sig=${'0'.repeat(64)}`
            ),
            envRef.current!
          );
          expect(badVerify.status).toBe(200);
          const badJson = (await badVerify.json()) as { verified: boolean; reason?: string };
          expect(badJson.verified).toBe(false);
          expect(badJson.reason).toBe('invalid_intent_signature');

          // 2. Valid HMAC signature returns authoritative D1 KES invoice details
          const okVerify = await worker.fetch(
            new Request(
              `${ORIGIN}/api/webhooks/verify-stk-intent?invoice=${encodeURIComponent(body.invoiceId)}&sig=${encodeURIComponent(body.intentSig)}`
            ),
            envRef.current!
          );
          expect(okVerify.status).toBe(200);
          const okJson = (await okVerify.json()) as Record<string, unknown>;
          expect(okJson.verified).toBe(true);
          verifiedIntentPayload = okJson;
          capturedCallbackUrl = String(okJson.callbackUrl ?? '');

          return new Response(
            JSON.stringify({
              ok: true,
              ResponseCode: '0',
              CheckoutRequestID: 'ws_CO_N8N_BRIDGE_20261211',
              MerchantRequestID: '8376-6956726-1',
              CustomerMessage: 'Success. Request accepted for processing',
              tillNumber: '6956726',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('unexpected_url', { status: 500 });
      },
    };
    envRef.current = env;

    // Merchant signs up & initiates Duka Starter (KSh 1,500/mo) via M-Pesa STK Push
    const signup = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'n8n-daraja-bridge@7starlabs.com', password: 'StrongPassword2026!' }),
      }),
      env
    );
    expect(signup.status).toBe(200);
    const mCookie = `kadi_m=${extractCookieValue(signup, 'kadi_m')}`;

    const chkRes = await worker.fetch(
      new Request(`${ORIGIN}/api/billing/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planTier: 'duka',
          billingCycle: 'monthly',
          rail: 'mpesa_stk',
          phone: '254758667974',
        }),
      }),
      env
    );
    expect(chkRes.status).toBe(200);
    const chkJson = (await chkRes.json()) as {
      ok: boolean;
      invoiceId: string;
      accountRef: string;
      expectedAmountKes: number;
      stkPushDispatched: boolean;
      checkoutRequestId: string;
      tillNumber: string;
      instructions: string;
    };
    expect(chkJson.ok).toBe(true);
    expect(chkJson.stkPushDispatched).toBe(true);
    expect(chkJson.checkoutRequestId).toBe('ws_CO_N8N_BRIDGE_20261211');
    expect(chkJson.tillNumber).toBe('6956726');
    expect(chkJson.expectedAmountKes).toBe(1500);
    expect(chkJson.instructions).toContain('Till 6956726');

    expect(verifiedIntentPayload).toMatchObject({
      ok: true,
      verified: true,
      invoiceId: chkJson.invoiceId,
      phoneNumber: '254758667974',
      amountKes: 1500,
      accountRef: chkJson.accountRef,
      transactionDesc: 'Kadi Duka',
    });

    // 3. Replaying verify-stk-intent AFTER checkout_request_id is recorded MUST fail closed (stk_already_dispatched)
    const validSigAgain = await hmacHex(whSecret, `kadi_stk_intent:v1:${chkJson.invoiceId}`);
    const replayIntent = await worker.fetch(
      new Request(
        `${ORIGIN}/api/webhooks/verify-stk-intent?invoice=${encodeURIComponent(chkJson.invoiceId)}&sig=${validSigAgain}`
      ),
      env
    );
    const replayIntentJson = (await replayIntent.json()) as { verified: boolean; reason?: string };
    expect(replayIntentJson.verified).toBe(false);
    expect(replayIntentJson.reason).toBe('stk_already_dispatched');

    // 4. Safaricom Daraja STK Callback settles the KSh 1,500 Duka upgrade cleanly
    const settleRes = await worker.fetch(
      new Request(capturedCallbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          Body: {
            stkCallback: {
              MerchantRequestID: '8376-6956726-1',
              CheckoutRequestID: 'ws_CO_N8N_BRIDGE_20261211',
              ResultCode: 0,
              ResultDesc: 'The service request is processed successfully.',
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: 1500 },
                  { Name: 'MpesaReceiptNumber', Value: 'SKD1500N8N' },
                  { Name: 'PhoneNumber', Value: 254758667974 },
                ],
              },
            },
          },
        }),
      }),
      env
    );
    expect(settleRes.status).toBe(200);
    const settleJson = (await settleRes.json()) as { upgraded: boolean; planTier: string };
    expect(settleJson).toMatchObject({ upgraded: true, planTier: 'duka' });
  });

  it('13. Sprint 5A: Native Signed iOS Apple Wallet .pkpass (ZIP + PNG + SHA-1 Manifest + ASN.1 DER CMS/PKCS#7), PassKit Web Service v1 Lock-Screen Push & Zero-Trust n8n WhatsApp / Google Wallet RS256 Bridge', async () => {
    // 1. Generate ephemeral RSA-2048 keypair + valid X.509 v3 DER certificate at runtime (0 static keys in repo)
    const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const spkiDer = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }));
    const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    const derLen = (n: number): Uint8Array => {
      if (n < 128) return new Uint8Array([n]);
      const b: number[] = [];
      let v = n;
      while (v > 0) {
        b.unshift(v & 0xff);
        v >>>= 8;
      }
      return new Uint8Array([0x80 | b.length, ...b]);
    };
    const cat = (...arrs: Uint8Array[]): Uint8Array => {
      const out = new Uint8Array(arrs.reduce((s, a) => s + a.byteLength, 0));
      let o = 0;
      for (const a of arrs) {
        out.set(a, o);
        o += a.byteLength;
      }
      return out;
    };
    const tlv = (tag: number, c: Uint8Array) => cat(new Uint8Array([tag]), derLen(c.byteLength), c);
    const seq = (...items: Uint8Array[]) => tlv(0x30, cat(...items));
    const enc = new TextEncoder();

    // sha256WithRSAEncryption (1.2.840.113549.1.1.11) + NULL
    const sha256WithRsaAlg = seq(
      new Uint8Array([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
      new Uint8Array([0x05, 0x00])
    );
    // CN=pass.com.7starlabs.kadi (2.5.4.3)
    const rdnCn = seq(
      tlv(
        0x31,
        seq(new Uint8Array([0x06, 0x03, 0x55, 0x04, 0x03]), tlv(0x0c, enc.encode('pass.com.7starlabs.kadi')))
      )
    );
    const validity = seq(tlv(0x17, enc.encode('260101000000Z')), tlv(0x17, enc.encode('291231235959Z')));
    const tbsCert = seq(
      new Uint8Array([0xa0, 0x03, 0x02, 0x01, 0x02]), // v3
      new Uint8Array([0x02, 0x05, 0x01, 0x77, 0x88, 0x99, 0xaa]), // serialNumber
      sha256WithRsaAlg,
      rdnCn,
      validity,
      rdnCn,
      spkiDer
    );
    const certSig = new Uint8Array(nodeCrypto.sign('sha256', Buffer.from(tbsCert), privateKey));
    const certDer = seq(tbsCert, sha256WithRsaAlg, tlv(0x03, cat(new Uint8Array([0x00]), certSig)));
    const certPem = `-----BEGIN CERTIFICATE-----\n${Buffer.from(certDer).toString('base64')}\n-----END CERTIFICATE-----`;

    const whSecret = 'whsec_sprint5_pkpass_and_n8n_bridge_2026';
    const db = createSqliteD1Harness();
    const worker = createKadiWorkerHandler();
    const apnsPushes: Array<{ pushToken: string; topic: string }> = [];
    const bridgeActionsSeen: string[] = [];
    let simulateWhatsappFailure = false;
    const smsDispatches: Array<{ to: string; msg: string }> = [];
    const envRef: { current: KadiWorkerEnv | null } = { current: null };

    const env: KadiWorkerEnv = {
      DB: db,
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: whSecret,
      KADI_MASTER_KMS_KEY: '7star_kadi_kms_pkpass_test_2026',
      N8N_DARAJA_STK_WEBHOOK_URL: 'https://n8n.7starlabs.com/webhook/kadi-daraja-stk-push',
      N8N_MESSAGING_WALLET_WEBHOOK_URL: 'https://n8n.7starlabs.com/webhook/kadi-messaging-wallet-bridge',
      AT_SMS_API_KEY: 'atsk_test_failover_9988',
      AT_SMS_USERNAME: '7starlabs',
      APPLE_PASS_TYPE_ID: 'pass.com.7starlabs.kadi',
      APPLE_TEAM_ID: '7STARKE99',
      APPLE_PASS_CERT_PEM: certPem,
      APPLE_PASS_KEY_PEM: pkcs8Pem,
      APPLE_WWDR_CERT_PEM: certPem,
      APPLE_APNS_BRIDGE_URL: 'https://apns-bridge.internal.test/push',
      fetchImpl: async (input, init) => {
        const u = String(input);
        if (u === 'https://apns-bridge.internal.test/push') {
          const b = JSON.parse(String(init?.body ?? '{}')) as { pushToken: string; topic: string };
          apnsPushes.push(b);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (u === 'https://api.africastalking.com/version1/messaging') {
          const params = new URLSearchParams(String(init?.body ?? ''));
          smsDispatches.push({ to: params.get('to') ?? '', msg: params.get('message') ?? '' });
          return new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ status: 'Success' }] } }), {
            status: 201,
          });
        }
        if (u === 'https://n8n.7starlabs.com/webhook/kadi-messaging-wallet-bridge') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { opId: string; opSig: string };

          // Forged signature MUST fail closed
          const badOp = await worker.fetch(
            new Request(`${ORIGIN}/api/webhooks/verify-bridge-op?op=${body.opId}&sig=${'a'.repeat(64)}`),
            envRef.current!
          );
          expect(((await badOp.json()) as { verified: boolean }).verified).toBe(false);

          // Authentic one-time consumption succeeds
          const okOp = await worker.fetch(
            new Request(`${ORIGIN}/api/webhooks/verify-bridge-op?op=${body.opId}&sig=${body.opSig}`),
            envRef.current!
          );
          const opJson = (await okOp.json()) as {
            verified: boolean;
            action: string;
            jwtClaimsJson?: string;
            whatsappPayload?: Record<string, unknown>;
          };
          expect(opJson.verified).toBe(true);
          bridgeActionsSeen.push(opJson.action);

          // Replay of consumed bridge op MUST fail closed (`operation_already_consumed`)
          const replayOp = await worker.fetch(
            new Request(`${ORIGIN}/api/webhooks/verify-bridge-op?op=${body.opId}&sig=${body.opSig}`),
            envRef.current!
          );
          expect((await replayOp.json()) as { verified: boolean; reason: string }).toMatchObject({
            verified: false,
            reason: 'operation_already_consumed',
          });

          if (opJson.action === 'sign_google_wallet') {
            const claims = JSON.parse(opJson.jwtClaimsJson ?? '{}') as { iss: string; typ: string };
            expect(claims.iss).toBe('abuta-732@abutan.iam.gserviceaccount.com');
            expect(claims.typ).toBe('savetowallet');
            return new Response(
              JSON.stringify({
                ok: true,
                action: 'sign_google_wallet',
                saveUrl: 'https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.kadi_rs256_test',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }

          if (simulateWhatsappFailure) {
            return new Response(JSON.stringify({ ok: false, error: 'recipient_not_on_whatsapp' }), { status: 502 });
          }
          return new Response(
            JSON.stringify({ ok: true, action: 'send_whatsapp', messageId: 'wamid.HBgMMjU0NzU4NjY3OTc0' }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('unexpected', { status: 500 });
      },
    };
    envRef.current = env;

    // Create merchant & venue
    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'pkpass-wallet@7starlabs.com', password: 'StrongPassword2026!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    // Verify /api/platform/readiness reports ALL 5 production rails live!
    const readyRes = await worker.fetch(
      new Request(`${ORIGIN}/api/platform/readiness`, { headers: { Cookie: mCookie } }),
      env
    );
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as Record<string, { live: boolean }>;
    expect(readyJson.darajaStkAndRatiba?.live).toBe(true);
    expect(readyJson.metaWhatsappUtility?.live).toBe(true);
    expect(readyJson.googleWalletPassSigning?.live).toBe(true);
    expect(readyJson.africasTalkingSmsFailover?.live).toBe(true);
    expect(readyJson.appleWalletNativePkpass?.live).toBe(true);

    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Lavington Artisanal Roast',
          tagline: 'Specialty Kenyan Espresso',
          reward: 'Complimentary Pour-Over & Pastry',
          kind: 'stamp',
          currency: 'KSh ',
          stamp_goal: 5,
          stamp_min_spend: 450,
          welcome_stamps: 1,
          latitude: -1.2794,
          longitude: 36.7712,
          auto_stamp_enabled: true,
          auto_stamp_cooldown_min: 0,
          staffPin: '3388',
        }),
      }),
      env
    );
    const prog = (await pRes.json()) as { id: number; slug: string };

    const jRes = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Njeri Wambui', phone: '0758667974' }),
      }),
      env
    );
    const patron = (await jRes.json()) as { token: string; code: string };

    // 2. /api/card/:token/wallet signs live Google Wallet URL via n8n RS256 bridge & reports applePkpassSignedReady: true
    const walRes = await worker.fetch(new Request(`${ORIGIN}/api/card/${patron.token}/wallet`), env);
    expect(walRes.status).toBe(200);
    const walJson = (await walRes.json()) as {
      googleWalletSaveUrl: string | null;
      applePkpassSignedReady: boolean;
      applePassDescriptorUrl: string;
    };
    expect(walJson.googleWalletSaveUrl).toBe('https://pay.google.com/gp/v/save/eyJhbGciOiJSUzI1NiJ9.kadi_rs256_test');
    expect(walJson.applePkpassSignedReady).toBe(true);

    // 3. Download binary signed .pkpass archive & inspect ZIP entries, PNG headers, SHA-1 manifest, and CMS signature
    const pkRes = await worker.fetch(new Request(`${ORIGIN}${walJson.applePassDescriptorUrl}`), env);
    expect(pkRes.status).toBe(200);
    expect(pkRes.headers.get('content-type')).toBe('application/vnd.apple.pkpass');
    expect(pkRes.headers.get('content-disposition')).toContain('.pkpass');
    const zipBytes = new Uint8Array(await pkRes.arrayBuffer());
    // ZIP Local File Header magic PK\x03\x04
    expect(Array.from(zipBytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    // Extract stored ZIP entries
    const entries = new Map<string, Uint8Array>();
    const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    let zOff = 0;
    while (zOff + 4 <= zipBytes.byteLength && dv.getUint32(zOff, true) === 0x04034b50) {
      const compSize = dv.getUint32(zOff + 18, true);
      const nameLen = dv.getUint16(zOff + 26, true);
      const extraLen = dv.getUint16(zOff + 28, true);
      const fname = new TextDecoder().decode(zipBytes.subarray(zOff + 30, zOff + 30 + nameLen));
      const dataStart = zOff + 30 + nameLen + extraLen;
      entries.set(fname, zipBytes.subarray(dataStart, dataStart + compSize));
      zOff = dataStart + compSize;
    }

    expect(Array.from(entries.keys()).sort()).toEqual([
      'icon.png',
      'icon@2x.png',
      'logo.png',
      'logo@2x.png',
      'manifest.json',
      'pass.json',
      'signature',
    ]);

    // Check PNG magic header \x89PNG\r\n\x1a\n
    expect(Array.from(entries.get('icon.png')!.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // Check manifest.json SHA-1 hashes match every bundled file byte-for-byte
    const manifestObj = JSON.parse(new TextDecoder().decode(entries.get('manifest.json')!)) as Record<string, string>;
    for (const fn of ['pass.json', 'icon.png', 'icon@2x.png', 'logo.png', 'logo@2x.png']) {
      const actualSha1 = nodeCrypto.createHash('sha1').update(entries.get(fn)!).digest('hex');
      expect(manifestObj[fn]).toBe(actualSha1);
    }

    // Check ASN.1 DER CMS ContentInfo (`0x30`) & OID `1.2.840.113549.1.7.2` (signedData)
    const sigBytes = entries.get('signature')!;
    expect(sigBytes[0]).toBe(0x30);
    expect(Buffer.from(sigBytes).includes(Buffer.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02]))).toBe(true);

    const passObj = JSON.parse(new TextDecoder().decode(entries.get('pass.json')!)) as {
      passTypeIdentifier: string;
      serialNumber: string;
      authenticationToken: string;
      webServiceURL: string;
      storeCard: { primaryFields: Array<{ value: string }> };
    };
    expect(passObj.passTypeIdentifier).toBe('pass.com.7starlabs.kadi');
    expect(passObj.webServiceURL).toBe(`${ORIGIN}/api/apple-wallet`);
    expect(passObj.storeCard.primaryFields[0]?.value).toBe('1/5');

    // 4. Apple PassKit Web Service v1: Device registration, silent APNs push on stamp earn, passesUpdatedSince & pass refresh
    const badAppleReg = await worker.fetch(
      new Request(
        `${ORIGIN}/api/apple-wallet/v1/devices/iphone16_lib_01/registrations/${passObj.passTypeIdentifier}/${passObj.serialNumber}`,
        {
          method: 'POST',
          headers: { Authorization: 'ApplePass forged_token', 'Content-Type': 'application/json' },
          body: JSON.stringify({ pushToken: 'apns_tok_iphone16_9911' }),
        }
      ),
      env
    );
    expect(badAppleReg.status).toBe(401);

    const okAppleReg = await worker.fetch(
      new Request(
        `${ORIGIN}/api/apple-wallet/v1/devices/iphone16_lib_01/registrations/${passObj.passTypeIdentifier}/${passObj.serialNumber}`,
        {
          method: 'POST',
          headers: { Authorization: `ApplePass ${passObj.authenticationToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ pushToken: 'apns_tok_iphone16_9911' }),
        }
      ),
      env
    );
    expect(okAppleReg.status).toBe(201);

    // Auto-stamp a KSh 600 M-Pesa payment -> triggers APNs wake-up & bumps pass_updated_at!
    const beforeStampSec = Math.floor(Date.now() / 1000) - 2;
    const autoBody = JSON.stringify({
      slug: prog.slug,
      providerRef: 'MPESA_PKPASS_UPD_01',
      paidAmount: 600,
      rail: 'mpesa_stk',
      phone: '254758667974',
    });
    const autoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/webhooks/auto-stamp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-kadi-webhook-signature': await hmacHex(whSecret, autoBody),
        },
        body: autoBody,
      }),
      env
    );
    expect(autoRes.status).toBe(200);
    expect(apnsPushes).toEqual([
      { pushToken: 'apns_tok_iphone16_9911', topic: 'pass.com.7starlabs.kadi', payload: {} },
    ]);

    // iOS device polls updated serial numbers
    const pollRes = await worker.fetch(
      new Request(
        `${ORIGIN}/api/apple-wallet/v1/devices/iphone16_lib_01/registrations/${passObj.passTypeIdentifier}?passesUpdatedSince=${beforeStampSec}`
      ),
      env
    );
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as { lastUpdated: string; serialNumbers: string[] };
    expect(pollJson.serialNumbers).toEqual([passObj.serialNumber]);

    // Subsequent poll with latest tag returns 204 No Content
    const poll204 = await worker.fetch(
      new Request(
        `${ORIGIN}/api/apple-wallet/v1/devices/iphone16_lib_01/registrations/${passObj.passTypeIdentifier}?passesUpdatedSince=${pollJson.lastUpdated}`
      ),
      env
    );
    expect(poll204.status).toBe(204);

    // iOS device fetches updated .pkpass binary -> reflects new 2/5 stamp balance!
    const refreshedPassRes = await worker.fetch(
      new Request(`${ORIGIN}/api/apple-wallet/v1/passes/${passObj.passTypeIdentifier}/${passObj.serialNumber}`, {
        headers: { Authorization: `ApplePass ${passObj.authenticationToken}` },
      }),
      env
    );
    expect(refreshedPassRes.status).toBe(200);
    expect(refreshedPassRes.headers.get('content-type')).toBe('application/vnd.apple.pkpass');
    const refreshedText = new TextDecoder().decode(new Uint8Array(await refreshedPassRes.arrayBuffer()));
    expect(refreshedText).toContain('"2/5"');

    // Unregister device returns 200
    const unregRes = await worker.fetch(
      new Request(
        `${ORIGIN}/api/apple-wallet/v1/devices/iphone16_lib_01/registrations/${passObj.passTypeIdentifier}/${passObj.serialNumber}`,
        {
          method: 'DELETE',
          headers: { Authorization: `ApplePass ${passObj.authenticationToken}` },
        }
      ),
      env
    );
    expect(unregRes.status).toBe(200);

    // 5. Verify n8n WhatsApp Utility expiry notice dispatch AND automatic Africa's Talking SMS failover
    const custId = (await db.prepare('SELECT id FROM customers WHERE code=?').bind(patron.code).first<{ id: number }>())!.id;
    const now = Math.floor(Date.now() / 1000);
    await db
      .prepare(
        `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
         VALUES(?,?,'N8N_WA_BATCH',120,120,'ACTIVE',?,?)`
      )
      .bind(prog.id, custId, now - 337 * 86400, now + 28 * 86400)
      .run();

    const waSweep = await runDailyFifoExpiryAndWarningSweep(env, { programId: prog.id, nowUnixSec: now, throttleDelayMs: 0 });
    expect(waSweep.alerts30dSent).toBe(1);
    expect(waSweep.smsFailoversUsed).toBe(0);
    expect(bridgeActionsSeen).toContain('send_whatsapp');

    // Now simulate a non-WhatsApp number failing on WhatsApp -> automatically fails over to Africa's Talking SMS!
    simulateWhatsappFailure = true;
    await db
      .prepare(
        `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
         VALUES(?,?,'AT_SMS_FAILOVER_BATCH',85,85,'ACTIVE',?,?)`
      )
      .bind(prog.id, custId, now - 360 * 86400, now + 5 * 86400)
      .run();
    const smsSweep = await runDailyFifoExpiryAndWarningSweep(env, { programId: prog.id, nowUnixSec: now, throttleDelayMs: 0 });
    expect(smsSweep.alerts7dSent).toBe(1);
    expect(smsSweep.smsFailoversUsed).toBe(1);
    expect(smsDispatches.length).toBe(1);
    expect(smsDispatches[0]?.to).toBe('+254758667974');
  });

  it('14. Sprint 5B: 2-Minute Self-Serve Daraja C2B / Paystack Kenya / Pesapal Till Linking Wizard, Isolated KSh 1 Test Ping & Key Rotation', async () => {
    const env: KadiWorkerEnv = {
      DB: createSqliteD1Harness(),
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: 'whsec_sprint5_till_wizard_2026',
    };
    const worker = createKadiWorkerHandler();

    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'till-wizard@7starlabs.com', password: 'StrongPassword2026!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Kilimani Roast & Bakery',
          tagline: 'Buy Goods Auto-Stamp Café',
          reward: 'Free House Latte',
          kind: 'stamp',
          currency: 'KSh ',
          stamp_goal: 5,
          stamp_min_spend: 450,
          welcome_stamps: 1,
          auto_stamp_enabled: true,
          auto_stamp_cooldown_min: 0,
          require_phone_on_join: true,
          staffPin: '7744',
        }),
      }),
      env
    );
    const prog = (await pRes.json()) as { id: number; slug: string };

    // Register a regular customer with Safaricom mobile 0712345678 (starts with 1 welcome stamp)
    const jRes = await worker.fetch(
      new Request(`${ORIGIN}/api/join/${prog.slug}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Peter Kamau', phone: '0712345678' }),
      }),
      env
    );
    const guest = (await jRes.json()) as { token: string; code: string };

    // 1. Open Till Wizard -> provisions isolated ktill_... token, tillVerified: false
    const wiz0 = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/programs/${prog.id}/till-wizard`, { headers: { Cookie: mCookie } }), env)
    ).json()) as {
      tillWebhookToken: string;
      tillVerified: boolean;
      webhookUrlBase: string;
      webhookUrlWithKey: string;
    };
    expect(wiz0.tillWebhookToken).toMatch(/^ktill_[A-Za-z0-9]{28}$/);
    expect(wiz0.tillVerified).toBe(false);

    // 2. Click "Send Test KSh 1 Auto-Stamp Ping" -> verifies parser & matches Peter Kamau WITHOUT inflating revenue or stamps!
    const pingRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/till-wizard/test-ping`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'daraja_c2b',
          mpesaTill: '6956726',
          samplePhone: '0712345678',
        }),
      }),
      env
    );
    expect(pingRes.status).toBe(200);
    const pingJson = (await pingRes.json()) as {
      verified: boolean;
      dryRunIsolated: boolean;
      pingRef: string;
      matchedMember: { name: string; code: string } | null;
    };
    expect(pingJson.verified).toBe(true);
    expect(pingJson.dryRunIsolated).toBe(true);
    expect(pingJson.pingRef).toMatch(/^TESTPING_/);
    expect(pingJson.matchedMember).toEqual({ name: 'Peter Kamau', code: guest.code });

    // Confirm zero fake revenue and zero fake stamps added by test ping
    const stats0 = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/programs/${prog.id}/stats`, { headers: { Cookie: mCookie } }), env)
    ).json()) as { prepaidRevenue: number };
    expect(stats0.prepaidRevenue).toBe(0);
    const cardAfterPing = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${guest.token}`), env)).json()) as {
      customer: { stamps: number };
    };
    expect(cardAfterPing.customer.stamps).toBe(1);

    // Confirm wizard now shows tillVerified: true and 1 ping log
    const wiz1 = (await (
      await worker.fetch(new Request(`${ORIGIN}/api/programs/${prog.id}/till-wizard`, { headers: { Cookie: mCookie } }), env)
    ).json()) as { tillVerified: boolean; recentPings: Array<{ ping_ref: string }> };
    expect(wiz1.tillVerified).toBe(true);
    expect(wiz1.recentPings.length).toBe(1);

    // 3. Forged / wrong Till key on public webhook is rejected with 401
    const badTillWh = await worker.fetch(
      new Request(`${wiz0.webhookUrlBase}?key=ktill_wrong_forged_token_12345678`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ TransID: 'SJK9911DAR', TransAmount: '650.00', MSISDN: '254712345678' }),
      }),
      env
    );
    expect(badTillWh.status).toBe(401);

    // 4. Live Safaricom Daraja C2B Confirmation (KSh 650) auto-stamps Peter Kamau (1 -> 2 stamps) and returns ResultCode: 0!
    const darajaC2bRes = await worker.fetch(
      new Request(wiz0.webhookUrlWithKey, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          TransactionType: 'Buy Goods',
          TransID: 'SJK9911DAR',
          TransAmount: '650.00',
          BusinessShortCode: '6956726',
          BillRefNumber: 'T3',
          MSISDN: '254712345678',
        }),
      }),
      env
    );
    expect(darajaC2bRes.status).toBe(200);
    const darajaC2bJson = (await darajaC2bRes.json()) as {
      ResultCode: number;
      autoStamped: boolean;
      customer: { stamps: number; active_table: string };
    };
    expect(darajaC2bJson.ResultCode).toBe(0);
    expect(darajaC2bJson.autoStamped).toBe(true);
    expect(darajaC2bJson.customer.stamps).toBe(2);
    expect(darajaC2bJson.customer.active_table).toBe('T3');

    // 5. Live Paystack Kenya charge.success (80000 subunits = KSh 800) signed via x-paystack-signature HMAC-SHA512 auto-stamps (2 -> 3 stamps)!
    const paystackBody = JSON.stringify({
      event: 'charge.success',
      data: {
        reference: 'PSK_KE_8801',
        amount: 80000,
        currency: 'KES',
        customer: { phone: '+254712345678' },
      },
    });
    const paystackSig512 = nodeCrypto.createHmac('sha512', wiz0.tillWebhookToken).update(paystackBody).digest('hex');
    const paystackRes = await worker.fetch(
      new Request(wiz0.webhookUrlBase, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': paystackSig512,
        },
        body: paystackBody,
      }),
      env
    );
    expect(paystackRes.status).toBe(200);
    const paystackJson = (await paystackRes.json()) as { autoStamped: boolean; customer: { stamps: number } };
    expect(paystackJson.autoStamped).toBe(true);
    expect(paystackJson.customer.stamps).toBe(3);

    // 6. Rotating the venue's Till webhook key immediately invalidates the old URL (401) while the new URL works!
    const rotRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/till-wizard/rotate-token`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      env
    );
    expect(rotRes.status).toBe(200);
    const rotJson = (await rotRes.json()) as { webhookUrlWithKey: string; tillWebhookToken: string };
    expect(rotJson.tillWebhookToken).not.toBe(wiz0.tillWebhookToken);

    const oldUrlAttempt = await worker.fetch(
      new Request(wiz0.webhookUrlWithKey, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ TransID: 'SJK9922OLD', TransAmount: '600.00', MSISDN: '254712345678' }),
      }),
      env
    );
    expect(oldUrlAttempt.status).toBe(401);

    const newUrlAttempt = await worker.fetch(
      new Request(rotJson.webhookUrlWithKey, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ OrderTrackingId: 'PESAPAL_V3_7701', Amount: 700, PhoneNumber: '254712345678' }),
      }),
      env
    );
    expect(newUrlAttempt.status).toBe(200);
    expect(((await newUrlAttempt.json()) as { customer: { stamps: number } }).customer.stamps).toBe(4);
  });

  it('15. Audit Verification: RFC 8291 aes128gcm Web Push Encryption + 410 Auto-Unsubscribe, Parameterized Segment SQL, Isolated KADI_MASTER_KMS_KEY & Cron Table Pruning', async () => {
    const vapid = await generateVapidKeyPair();
    const db = createSqliteD1Harness();
    const pushedRequests: Array<{ url: string; headers: Headers; bodyBytes: Uint8Array }> = [];

    const env: KadiWorkerEnv = {
      DB: db,
      PBKDF2_ITERATIONS: '2000',
      PAYMENT_WEBHOOK_SECRET: 'whsec_webhook_only_key_2026',
      KADI_MASTER_KMS_KEY: '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0',
      VAPID_PUBLIC_KEY: vapid.publicKeyBase64Url,
      VAPID_PRIVATE_JWK_JSON: JSON.stringify(vapid.privateJwk),
      VAPID_SUBJECT: 'mailto:support@7starlabs.com',
      fetchImpl: async (input, init) => {
        const targetUrl = String(input);
        const hdrs = new Headers(init?.headers);
        const rawBody =
          init?.body instanceof ArrayBuffer
            ? new Uint8Array(init.body)
            : init?.body instanceof Uint8Array
              ? init.body
              : new Uint8Array(0);
        pushedRequests.push({ url: targetUrl, headers: hdrs, bodyBytes: rawBody });
        if (targetUrl.endsWith('/gone_sub')) {
          return new Response('Gone', { status: 410 });
        }
        return new Response(null, { status: 201 });
      },
    };
    const worker = createKadiWorkerHandler();

    // 1. Signup merchant & create points programme (gold_at = 200)
    const sRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/signup`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'audit@westlandslounge.co.ke', password: 'StrongPassword123!' }),
      }),
      env
    );
    const mCookie = `kadi_m=${extractCookieValue(sRes, 'kadi_m')}`;

    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Westlands Terrace',
          reward: 'Complimentary Sundowner Platter',
          kind: 'points',
          currency: 'KSh ',
          spend_per_point: 100,
          point_goal: 250,
          silver_at: 100,
          gold_at: 200,
          staffPin: '5193',
        }),
      }),
      env
    );
    expect(pRes.status).toBe(200);
    const prog = (await pRes.json()) as { id: number; slug: string };

    // 2. Join VIP customer & regular stale customer
    const j1 = await (
      await worker.fetch(
        new Request(`${ORIGIN}/api/join/${prog.slug}`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Njeri Mwangi', phone: '0711223344' }),
        }),
        env
      )
    ).json() as { token: string; code: string };

    const j2 = await (
      await worker.fetch(
        new Request(`${ORIGIN}/api/join/${prog.slug}`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Brian Otieno', phone: '0722334455' }),
        }),
        env
      )
    ).json() as { token: string; code: string };

    // Elevate Njeri to Gold VIP (lifetime_points = 260)
    await db
      .prepare('UPDATE customers SET points=260, lifetime_points=260, rewards_available=1 WHERE token=?')
      .bind(j1.token)
      .run();

    // Verify GET /api/card/:token exposes vapidPublicKey AND derives TOTP from KADI_MASTER_KMS_KEY (not PAYMENT_WEBHOOK_SECRET)
    const cardRes = await worker.fetch(new Request(`${ORIGIN}/api/card/${j1.token}`), env);
    const cardJson = (await cardRes.json()) as {
      vapidPublicKey: string | null;
      customer: { id?: number; totp_seed_hex: string };
    };
    expect(cardJson.vapidPublicKey).toBe(vapid.publicKeyBase64Url);

    const custRow = await db.prepare('SELECT id FROM customers WHERE token=?').bind(j1.token).first<{ id: number }>();
    const progRow = await db
      .prepare('SELECT staff_pin_salt FROM programs WHERE id=?')
      .bind(prog.id)
      .first<{ staff_pin_salt: string }>();
    const kmsDerivedSeed = await deriveWalletTotpSeedHex({
      masterSecret: `${env.KADI_MASTER_KMS_KEY!}:${progRow!.staff_pin_salt}`,
      programId: prog.id,
      customerId: custRow!.id,
      customerCode: j1.code,
      secretVersion: 1,
    });
    const webhookDerivedSeed = await deriveWalletTotpSeedHex({
      masterSecret: `${env.PAYMENT_WEBHOOK_SECRET!}:${progRow!.staff_pin_salt}`,
      programId: prog.id,
      customerId: custRow!.id,
      customerCode: j1.code,
      secretVersion: 1,
    });
    expect(cardJson.customer.totp_seed_hex).toBe(kmsDerivedSeed);
    expect(cardJson.customer.totp_seed_hex).not.toBe(webhookDerivedSeed);

    // Rotating PAYMENT_WEBHOOK_SECRET leaves customer TOTP pass seeds untouched because KADI_MASTER_KMS_KEY is isolated!
    const rotatedWebhookCardRes = await worker.fetch(new Request(`${ORIGIN}/api/card/${j1.token}`), {
      ...env,
      PAYMENT_WEBHOOK_SECRET: 'whsec_rotated_webhook_secret_99999',
    });
    const rotatedWebhookCardJson = (await rotatedWebhookCardRes.json()) as {
      customer: { totp_seed_hex: string };
    };
    expect(rotatedWebhookCardJson.customer.totp_seed_hex).toBe(kmsDerivedSeed);

    // 3. Generate real browser WebCrypto ECDH P-256 subscription keys for Njeri & Brian
    const toB64Url = (u8: Uint8Array) =>
      Buffer.from(u8).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

    const uaPair1 = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const uaPub1 = new Uint8Array(await crypto.subtle.exportKey('raw', uaPair1.publicKey));
    const uaAuth1 = crypto.getRandomValues(new Uint8Array(16));

    const uaPair2 = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const uaPub2 = new Uint8Array(await crypto.subtle.exportKey('raw', uaPair2.publicKey));
    const uaAuth2 = crypto.getRandomValues(new Uint8Array(16));

    const sub1Res = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${j1.token}/push-subscribe`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/live_vip_sub',
          p256dh: toB64Url(uaPub1),
          auth: toB64Url(uaAuth1),
        }),
      }),
      env
    );
    expect(sub1Res.status).toBe(200);

    const sub2Res = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${j2.token}/push-subscribe`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/gone_sub',
          p256dh: toB64Url(uaPub2),
          auth: toB64Url(uaAuth2),
        }),
      }),
      env
    );
    expect(sub2Res.status).toBe(200);

    // 4. Parameterized `vip_gold` broadcast targets ONLY Njeri (1 targeted, 1 delivered) and decrypts cleanly via RFC 8291!
    const vipPushRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/push-broadcast`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Gold Terrace Night',
          body: 'Double points on sundowners from 5pm tonight!',
          targetSegment: 'vip_gold',
        }),
      }),
      env
    );
    expect(vipPushRes.status).toBe(200);
    const vipPushJson = (await vipPushRes.json()) as {
      targetedCount: number;
      deliveredCount: number;
      deactivatedCount: number;
    };
    expect(vipPushJson).toEqual({ ok: true, targetedCount: 1, deliveredCount: 1, deactivatedCount: 0 });
    expect(pushedRequests.length).toBe(1);

    const req1 = pushedRequests[0]!;
    expect(req1.url).toBe('https://fcm.googleapis.com/fcm/send/live_vip_sub');
    expect(req1.headers.get('content-encoding')).toBe('aes128gcm');
    expect(req1.headers.get('ttl')).toBe('86400');
    const authHdr = req1.headers.get('authorization') ?? '';
    const jwtMatch = authHdr.match(/^vapid t=([^,]+), k=/);
    expect(jwtMatch).not.toBeNull();
    expect(
      await verifyVapidJwtSignature({
        jwt: jwtMatch![1]!,
        publicJwk: vapid.publicJwk,
        expectedAudienceOrigin: 'https://fcm.googleapis.com',
      })
    ).toBe(true);

    // Browser-side RFC 8291 decryption verification of the 86-byte aes128gcm binary frame
    const encBytes = req1.bodyBytes;
    const salt = encBytes.slice(0, 16);
    const idLen = encBytes[20]!;
    expect(idLen).toBe(65);
    const asPublic = encBytes.slice(21, 21 + idLen);
    const ciphertext = encBytes.slice(21 + idLen);

    const asPubKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: asPubKey }, uaPair1.privateKey, 256);
    const enc = new TextEncoder();
    const infoPrefix = enc.encode('WebPush: info\0');
    const webPushInfo = new Uint8Array(infoPrefix.length + uaPub1.length + asPublic.length);
    webPushInfo.set(infoPrefix, 0);
    webPushInfo.set(uaPub1, infoPrefix.length);
    webPushInfo.set(asPublic, infoPrefix.length + uaPub1.length);

    const ecdhHkdf = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveBits']);
    const ikm = await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: uaAuth1, info: webPushInfo },
      ecdhHkdf,
      256
    );
    const ikmHkdf = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    const cek = await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('Content-Encoding: aes128gcm\0') },
      ikmHkdf,
      128
    );
    const nonce = await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('Content-Encoding: nonce\0') },
      ikmHkdf,
      96
    );
    const decKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
    const paddedPlain = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, decKey, ciphertext)
    );
    expect(paddedPlain[paddedPlain.length - 1]).toBe(0x02);
    const decryptedPayload = JSON.parse(new TextDecoder().decode(paddedPlain.slice(0, -1))) as {
      title: string;
      body: string;
      url: string;
    };
    expect(decryptedPayload.title).toBe('Gold Terrace Night');
    expect(decryptedPayload.body).toBe('Double points on sundowners from 5pm tonight!');
    expect(decryptedPayload.url).toBe(`${ORIGIN}/j/${prog.slug}`);

    // 5. All-subscribers broadcast hits `gone_sub` (410 Gone) and auto-deactivates it in D1!
    const allPushRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs/${prog.id}/push-broadcast`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Weekend Jazz',
          body: 'Live acoustic session starts at 7pm.',
          targetSegment: 'all',
        }),
      }),
      env
    );
    const allPushJson = (await allPushRes.json()) as {
      targetedCount: number;
      deliveredCount: number;
      deactivatedCount: number;
    };
    expect(allPushJson).toEqual({ ok: true, targetedCount: 2, deliveredCount: 1, deactivatedCount: 1 });
    const goneRow = await db
      .prepare('SELECT active FROM push_subscriptions WHERE endpoint=?')
      .bind('https://fcm.googleapis.com/fcm/send/gone_sub')
      .first<{ active: number }>();
    expect(goneRow?.active).toBe(0);

    // 6. Scheduled cron prunes expired bridge_operations and merchant_otps
    const oldSec = Math.floor(Date.now() / 1000) - 7200;
    await db
      .prepare(
        "INSERT INTO bridge_operations(id,action,payload_json,status,expires_at,created_at) VALUES('bop_stale12345','send_whatsapp','{}','consumed',?,?)"
      )
      .bind(oldSec, oldSec)
      .run();
    await db
      .prepare(
        "INSERT INTO merchant_otps(phone_norm,phone_e164,otp_hash,otp_salt,expires_at,attempts,created_at) VALUES('799000111','+254799000111','h','s',?,0,?)"
      )
      .bind(oldSec, oldSec)
      .run();

    const scheduledTasks: Array<Promise<unknown>> = [];
    await worker.scheduled({}, env, { waitUntil: (pr) => scheduledTasks.push(pr) });
    await Promise.all(scheduledTasks);

    const remBridge = await db.prepare('SELECT COUNT(*) AS cnt FROM bridge_operations').first<{ cnt: number }>();
    const remOtps = await db.prepare('SELECT COUNT(*) AS cnt FROM merchant_otps').first<{ cnt: number }>();
    expect(Number(remBridge?.cnt ?? 0)).toBe(0);
    expect(Number(remOtps?.cnt ?? 0)).toBe(0);

    // 7. Zero-touch self-activating WhatsApp Login OTP (`kadi_auth_otp_v1`):
    //    - While Meta is PENDING (bridge returns 422), /api/auth/otp/request falls back instantaneously to `instant_trial_code`.
    //    - The moment Meta flips `kadi_auth_otp_v1` to APPROVED (bridge returns 200 wamid), /api/auth/otp/request sends COPY_CODE body+button and switches to `deliveryChannel: "whatsapp"` automatically!
    let metaApproved = false;
    let capturedWaPayload: unknown = null;
    const otpEnv: KadiWorkerEnv = {
      ...env,
      N8N_MESSAGING_WALLET_WEBHOOK_URL: 'https://n8n.7starlabs.com/webhook/kadi-messaging-wallet-bridge',
      WHATSAPP_OTP_TEMPLATE_NAME: 'kadi_auth_otp_v1',
      fetchImpl: async (input, init) => {
        const target = String(input);
        if (target === 'https://n8n.7starlabs.com/webhook/kadi-messaging-wallet-bridge') {
          const bridgeBody = JSON.parse(String(init?.body ?? '{}')) as { opId: string; opSig: string };
          const verifyRes = await worker.fetch(
            new Request(
              `${ORIGIN}/api/webhooks/verify-bridge-op?op=${encodeURIComponent(bridgeBody.opId)}&sig=${encodeURIComponent(bridgeBody.opSig)}`
            ),
            otpEnv
          );
          const verifiedJson = (await verifyRes.json()) as {
            verified: boolean;
            whatsappPayload?: Record<string, unknown>;
          };
          expect(verifiedJson.verified).toBe(true);
          capturedWaPayload = verifiedJson.whatsappPayload ?? null;
          if (!metaApproved) {
            return new Response(
              JSON.stringify({ ok: false, action: 'send_whatsapp', error: 'meta_not_delivered', metaCode: 132001 }),
              { status: 422, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({ ok: true, action: 'send_whatsapp', messageId: 'wamid.HBgM254758667974LIVEOTP' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(null, { status: 201 });
      },
    };

    // State A: Meta still PENDING -> seamless instant fallback without businessName (homepage login flow)
    const pendingOtpRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '0758 667 974' }),
      }),
      otpEnv
    );
    expect(pendingOtpRes.status).toBe(200);
    const pendingOtpJson = (await pendingOtpRes.json()) as {
      deliveryChannel: string;
      instantTrialOtp?: string;
    };
    expect(pendingOtpJson.deliveryChannel).toBe('instant_trial_code');
    expect(pendingOtpJson.instantTrialOtp).toMatch(/^[0-9]{4}$/);

    // State B: Meta flips `kadi_auth_otp_v1` to APPROVED -> live WhatsApp COPY_CODE OTP activates automatically!
    metaApproved = true;
    const approvedOtpRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '0758 667 974' }),
      }),
      otpEnv
    );
    expect(approvedOtpRes.status).toBe(200);
    const approvedOtpJson = (await approvedOtpRes.json()) as {
      deliveryChannel: string;
      whatsappAttempted: boolean;
      instantTrialOtp?: string;
    };
    expect(approvedOtpJson.deliveryChannel).toBe('whatsapp');
    expect(approvedOtpJson.whatsappAttempted).toBe(true);
    expect(approvedOtpJson.instantTrialOtp).toBeUndefined();

    // Verify exact Meta AUTHENTICATION COPY_CODE payload (body + url index 0 button)
    const tmpl = (
      capturedWaPayload as {
        template?: {
          name?: string;
          components?: Array<{ type: string; sub_type?: string; parameters?: Array<{ text: string }> }>;
        };
      } | null
    )?.template;
    expect(tmpl?.name).toBe('kadi_auth_otp_v1');
    expect(tmpl?.components?.length).toBe(2);
    expect(tmpl?.components?.[0]?.type).toBe('body');
    expect(tmpl?.components?.[1]?.type).toBe('button');
    expect(tmpl?.components?.[1]?.sub_type).toBe('url');
    const deliveredDigits = tmpl?.components?.[0]?.parameters?.[0]?.text ?? '';
    expect(deliveredDigits).toMatch(/^[0-9]{4}$/);
    expect(tmpl?.components?.[1]?.parameters?.[0]?.text).toBe(deliveredDigits);

    // Verify passwordless WhatsApp OTP login succeeds with the delivered 4-digit code!
    const verifyLoginRes = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '0758 667 974', otp: deliveredDigits }),
      }),
      otpEnv
    );
    expect(verifyLoginRes.status).toBe(200);
    expect(extractCookieValue(verifyLoginRes, 'kadi_m').length).toBeGreaterThan(20);
    const merchSessionCookie = `kadi_m=${extractCookieValue(verifyLoginRes, 'kadi_m')}`;

    // 8. Zero-Trust Pay-First Paystack Kenya (KES) Card Checkout & Server-to-Server Verification Bridge:
    let paystackTxState: { status: string; amountSubunits: number; currency: string; reference: string } = {
      status: 'abandoned',
      amountSubunits: 450_000,
      currency: 'KES',
      reference: '',
    };
    const cardEnv: KadiWorkerEnv = {
      ...otpEnv,
      N8N_PAYSTACK_CARD_WEBHOOK_URL: 'https://n8n.7starlabs.com/webhook/kadi-paystack-card',
      fetchImpl: async (input, init) => {
        const target = String(input);
        if (target === 'https://n8n.7starlabs.com/webhook/kadi-paystack-card') {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            action: 'initialize' | 'verify';
            invoiceId: string;
            intentSig?: string;
            verifySig?: string;
          };
          const sig = body.action === 'verify' ? body.verifySig ?? '' : body.intentSig ?? '';
          const hsRes = await worker.fetch(
            new Request(
              `${ORIGIN}/api/webhooks/verify-card-intent?mode=${body.action}&invoice=${encodeURIComponent(body.invoiceId)}&sig=${encodeURIComponent(sig)}`
            ),
            cardEnv
          );
          const hsJson = (await hsRes.json()) as {
            verified: boolean;
            accountRef?: string;
            amountSubunits?: number;
            currency?: string;
            returnUrl?: string;
          };
          expect(hsJson.verified).toBe(true);
          expect(hsJson.currency).toBe('KES');

          if (body.action === 'initialize') {
            expect(hsJson.amountSubunits).toBe(450_000); // KSh 4,500 * 100
            paystackTxState.reference = hsJson.accountRef ?? '';
            return new Response(
              JSON.stringify({
                ok: true,
                authorizationUrl: `https://checkout.paystack.com/psk_live_${hsJson.accountRef}`,
                accessCode: `psk_acc_${hsJson.accountRef}`,
                reference: hsJson.accountRef,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }

          return new Response(
            JSON.stringify({
              ok: true,
              txStatus: paystackTxState.status,
              currency: paystackTxState.currency,
              reference: paystackTxState.reference,
              amountSubunits: paystackTxState.amountSubunits,
              transactionId: '9911223344',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(null, { status: 201 });
      },
    };

    // Initiate KSh 4,500 Biashara Visa/Mastercard checkout (without requiring M-Pesa phone!)
    const cardInitRes = await worker.fetch(
      new Request(`${ORIGIN}/api/billing/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: merchSessionCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ planTier: 'biashara', billingCycle: 'monthly', rail: 'paystack_card', phone: '' }),
      }),
      cardEnv
    );
    expect(cardInitRes.status).toBe(200);
    const cardInitJson = (await cardInitRes.json()) as {
      ok: boolean;
      invoiceId: string;
      accountRef: string;
      cardCheckoutDispatched: boolean;
      redirectUrl: string;
    };
    expect(cardInitJson.cardCheckoutDispatched).toBe(true);
    expect(cardInitJson.redirectUrl).toContain('https://checkout.paystack.com/');

    // Reject underpaid card verification (e.g. KSh 1,500 paid on KSh 4,500 invoice)
    paystackTxState = {
      status: 'success',
      amountSubunits: 150_000,
      currency: 'KES',
      reference: cardInitJson.accountRef,
    };
    const underpaidCardRes = await worker.fetch(
      new Request(`${ORIGIN}/api/billing/verify-card`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: merchSessionCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId: cardInitJson.invoiceId }),
      }),
      cardEnv
    );
    expect(underpaidCardRes.status).toBe(422);

    // Confirm full KSh 4,500 KES card payment -> upgrades merchant plan to `biashara`!
    const cardInit2Res = await worker.fetch(
      new Request(`${ORIGIN}/api/billing/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: merchSessionCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ planTier: 'biashara', billingCycle: 'monthly', rail: 'paystack_card', phone: '' }),
      }),
      cardEnv
    );
    const cardInit2Json = (await cardInit2Res.json()) as { invoiceId: string; accountRef: string };
    paystackTxState = {
      status: 'success',
      amountSubunits: 450_000,
      currency: 'KES',
      reference: cardInit2Json.accountRef,
    };
    const paidCardRes = await worker.fetch(
      new Request(`${ORIGIN}/api/billing/verify-card`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: merchSessionCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId: cardInit2Json.invoiceId }),
      }),
      cardEnv
    );
    expect(paidCardRes.status).toBe(200);
    const paidCardJson = (await paidCardRes.json()) as { upgraded: boolean; planTier: string; msgQuotaLimit: number };
    expect(paidCardJson.upgraded).toBe(true);
    expect(paidCardJson.planTier).toBe('biashara');
    expect(paidCardJson.msgQuotaLimit).toBe(250);
  });
});
