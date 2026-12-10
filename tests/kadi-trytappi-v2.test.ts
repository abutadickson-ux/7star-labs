import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

    for (const route of ['/', '/dashboard', '/j/demo-shop', '/c/tok_demo123456', '/review/demo-shop', '/staff/demo-shop', '/poster/demo-shop', '/style.css']) {
      const r = await worker.fetch(new Request(`${ORIGIN}${route}`), env);
      expect(r.status, `Expected 200 on ${route}`).toBe(200);
      expect(r.headers.get('strict-transport-security')).toContain('max-age=63072000');
      if ((r.headers.get('content-type') ?? '').includes('text/html')) {
        expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
      }
    }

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

    // Create a Prepaid Wallet programme (£20 top-up + 15% bonus = £23 credit)
    const pRes = await worker.fetch(
      new Request(`${ORIGIN}/api/programs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: mCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Camden Espresso',
          tagline: 'Prepaid Coffee Club',
          reward: '+15% Coffee Bonus Credit',
          kind: 'prepaid',
          currency: '£',
          prepaid_topup_price: 20,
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
        body: JSON.stringify({ name: 'Liam Davies', phone: '+447700900123', birthday: '12-10' }),
      }),
      env
    );
    const joined = (await jRes.json()) as { token: string; code: string };

    // Initiate £20 Stripe checkout -> balance MUST remain £0 while pending!
    const chkRes = await worker.fetch(
      new Request(`${ORIGIN}/api/card/${joined.token}/checkout`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ purchaseKind: 'prepaid_topup', rail: 'stripe_card' }),
      }),
      env
    );
    const chk = (await chkRes.json()) as { checkoutId: string; expectedAmount: number; creditValue: number };
    expect(chk.expectedAmount).toBe(20);
    expect(chk.creditValue).toBe(23);

    const cardBefore = await (await worker.fetch(new Request(`${ORIGIN}/api/card/${joined.token}`), env)).json() as {
      customer: { prepaid_balance: number };
    };
    expect(cardBefore.customer.prepaid_balance).toBe(0);

    // Underpaid webhook (£19 instead of £20) MUST fail with 422 and credit £0!
    const underPayload = JSON.stringify({
      checkoutId: chk.checkoutId,
      providerRef: 'pi_stripe_underpaid_01',
      paidAmount: 19,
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

    // Exact verified settlement (£20) credits £23 (+15% bonus)
    const validPayload = JSON.stringify({
      checkoutId: chk.checkoutId,
      providerRef: 'pi_stripe_settled_01',
      paidAmount: 20,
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

    // Duplicate webhook replay is idempotent (balance stays £23, NOT £46!)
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
    expect(replayJson.customer.prepaid_balance).toBe(23);

    // Staff logs in with PIN 4826, deducts £5 prepaid coffee, then tests 15-min Undo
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
        body: JSON.stringify({ code: joined.code, action: 'prepaid_spend', amount: 5, clientId: 'offline_tx_001' }),
      }),
      env
    );
    expect(spendRes.status).toBe(200);
    const afterSpend = (await spendRes.json()) as { customer: { prepaid_balance: number } };
    expect(afterSpend.customer.prepaid_balance).toBe(18);

    // Offline duplicate replay with same clientId does NOT deduct twice
    const dupSpend = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: joined.code, action: 'prepaid_spend', amount: 5, clientId: 'offline_tx_001' }),
      }),
      env
    );
    const dupJson = (await dupSpend.json()) as { duplicate: boolean; customer: { prepaid_balance: number } };
    expect(dupJson.duplicate).toBe(true);
    expect(dupJson.customer.prepaid_balance).toBe(18);

    // Undo restores prepaid balance back to £23
    const undoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/staff/act`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: sCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: joined.code, action: 'undo' }),
      }),
      env
    );
    const afterUndo = (await undoRes.json()) as { customer: { prepaid_balance: number } };
    expect(afterUndo.customer.prepaid_balance).toBe(23);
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
          name: 'Soho Bistro',
          reward: '£10 Bistro Reward',
          kind: 'points',
          currency: '£',
          spend_per_point: 1,
          point_goal: 100,
          google_review_url: 'https://g.page/r/sohobistro/review',
          tripadvisor_url: 'https://www.tripadvisor.co.uk/SohoBistro',
          review_bonus_points: 30,
          latitude: 51.5136,
          longitude: -0.1365,
          geofence_radius_m: 200,
          geofence_message: 'You are right outside Soho Bistro — pop in for double points!',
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
    expect(rev5Json.redirectUrl).toBe('https://g.page/r/sohobistro/review');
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
    expect(geoJson.welcomeMessage).toContain('Soho Bistro');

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
});
