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

function createSqliteD1Harness(): KadiD1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  const migDir = resolve(__dirname, '../apps/kadi-loyalty/migrations');
  db.exec(readFileSync(join(migDir, '0001_kadi_core.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0004_trytappi_uk_v2.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0005_auto_stamp_pay_first.sql'), 'utf8'));
  db.exec(readFileSync(join(migDir, '0006_single_use_staff_pwa_rewards.sql'), 'utf8'));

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

    for (const route of ['/', '/dashboard', '/j/demo-shop', '/c/tok_demo123456', '/review/demo-shop', '/staff', '/staff/demo-shop', '/staff-manifest.webmanifest', '/poster/demo-shop', '/style.css']) {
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
      '/dashboard.js',
      '/join.js',
      '/cardpage.js',
      '/review.js',
      '/staff.js',
      '/poster.js',
      '/sw.js',
    ]) {
      const jsRes = await worker.fetch(new Request(`${ORIGIN}${jsRoute}?v=27`), env);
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
    expect(landingHtml.toLowerCase()).not.toContain('tappi');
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

    // Staff logs in with PIN 4826, deducts KSh 500 prepaid coffee, then tests 15-min Undo
    const stfLogin = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: prog.slug, pin: '4826' }),
      }),
      env
    );
    const sCookie = `kadi_s=${extractCookieValue(stfLogin, 'kadi_s')}`;

    const spendRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: joined.code, action: 'prepaid_spend', amount: 500, clientId: 'offline_tx_001' }),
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
        body: JSON.stringify({ code: joined.code, action: 'prepaid_spend', amount: 500, clientId: 'offline_tx_001' }),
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

    // Card now emits an opaque non-URL HMAC-signed Staff-Only Single-Use QR + 6-char Zero-Camera Claim Code
    const cardA1 = (await (await worker.fetch(new Request(`${ORIGIN}/api/card/${memberA.token}`), env)).json()) as {
      customer: { rewards_available: number; single_use_qr: string | null; single_use_claim_code: string | null };
    };
    expect(cardA1.customer.rewards_available).toBe(1);
    expect(cardA1.customer.single_use_qr).toMatch(/^KADI-RWD1:[A-Z0-9]{8}:[A-Z0-9]{14}:[0-9A-F]{16}$/);
    expect(cardA1.customer.single_use_qr).not.toContain('http');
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
    expect(replayErr.error).toContain('ALREADY SCANNED & REDEEMED');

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
});
