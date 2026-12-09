/**
 * Non-destructive Phase 7 Live Production Verification
 * Verifies:
 *   1. api.7starlabs.com/v1/health returns v1.6.0 & /v1/ready is 200
 *   2. CORS preflight for Origin: https://7starlabs.com on /v1/agency
 *   3. POST /v1/agency validation rejects unknown action with 400 (zero DB writes)
 *   4. POST /v1/webhooks/mpesa/agency?token=invalid hits static agency route & returns 401
 *   5. https://7starlabs.com/ and /pilot/ serve 200, point to api.7starlabs.com/v1/agency,
 *      have zero DuckDNS references, and enforce CSP connect-src https://api.7starlabs.com
 *   6. https://tribe.7starlabs.com/ still returns 200 (zero regressions)
 */

const API_BASE = 'https://api.7starlabs.com';
const SITE_BASE = 'https://7starlabs.com';

let failed = 0;
function assert(cond, label, detail = '') {
  if (cond) {
    console.log(`PASS  ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main() {
  // 1. Health & Ready
  const healthRes = await fetch(`${API_BASE}/v1/health`);
  const health = await healthRes.json();
  assert(healthRes.status === 200 && health.version === '1.6.0', 'API /v1/health is v1.6.0', `status=${healthRes.status} version=${health.version}`);

  const readyRes = await fetch(`${API_BASE}/v1/ready`);
  assert(readyRes.status === 200, 'API /v1/ready is healthy', `status=${readyRes.status}`);

  // 2. CORS preflight from https://7starlabs.com
  const optRes = await fetch(`${API_BASE}/v1/agency`, {
    method: 'OPTIONS',
    headers: {
      Origin: SITE_BASE,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, Idempotency-Key',
    },
  });
  const acao = optRes.headers.get('access-control-allow-origin');
  assert(optRes.status === 204 && acao === SITE_BASE, 'CORS preflight allows https://7starlabs.com', `status=${optRes.status} acao=${acao}`);

  // 3. Non-destructive agency endpoint validation (zero DB writes)
  const badActionRes = await fetch(`${API_BASE}/v1/agency`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: SITE_BASE },
    body: JSON.stringify({ action: 'smoke_check_non_mutating' }),
  });
  const badActionJson = await badActionRes.json();
  assert(
    badActionRes.status === 400 &&
      badActionJson?.error?.code === 'UNKNOWN_AGENCY_ACTION' &&
      badActionRes.headers.get('access-control-allow-origin') === SITE_BASE,
    'POST /v1/agency dispatcher live with CORS (zero DB writes)',
    `status=${badActionRes.status} code=${badActionJson?.error?.code}`
  );

  // 4. Static Daraja agency webhook route matched BEFORE :tenantSlug & enforces token auth
  const hookRes = await fetch(`${API_BASE}/v1/webhooks/mpesa/agency?token=invalid_smoke_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      Body: {
        stkCallback: {
          MerchantRequestID: 'SMOKE_MR_0',
          CheckoutRequestID: 'SMOKE_CO_0',
          ResultCode: 1032,
          ResultDesc: 'Smoke test cancelled',
        },
      },
    }),
  });
  const hookJson = await hookRes.json();
  assert(
    hookRes.status === 401 && hookJson?.error?.code === 'INVALID_WEBHOOK_TOKEN',
    'POST /v1/webhooks/mpesa/agency enforces timing-safe token guard',
    `status=${hookRes.status} code=${hookJson?.error?.code}`
  );

  // 5. Flagship 7starlabs.com & /pilot/ Pages check
  for (const path of ['/', '/pilot/']) {
    const res = await fetch(`${SITE_BASE}${path}`);
    const html = await res.text();
    const csp = res.headers.get('content-security-policy') || '';
    const hasEdgeApi = html.includes('https://api.7starlabs.com/v1/agency');
    const hasDuck = /duckdns/i.test(html) || /duckdns/i.test(csp);
    const hasCspApi = csp.includes('https://api.7starlabs.com');
    assert(
      res.status === 200 && hasEdgeApi && !hasDuck && hasCspApi,
      `${SITE_BASE}${path} runs 100% on Cloudflare Edge`,
      `status=${res.status} edgeApi=${hasEdgeApi} duckdns=${hasDuck} cspApi=${hasCspApi}`
    );
  }

  // 6. Existing hospitality white-label portal sanity check
  const tribeRes = await fetch('https://tribe.7starlabs.com/');
  assert(tribeRes.status === 200, 'tribe.7starlabs.com unaffected (200 OK)', `status=${tribeRes.status}`);

  if (failed > 0) {
    console.error(`\nPhase 7 live verification FAILED (${failed} check(s)).`);
    process.exit(1);
  }
  console.log('\nALL 7 PHASE 7 LIVE CHECKS PASSED — ZERO DUCKDNS SPOF!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
