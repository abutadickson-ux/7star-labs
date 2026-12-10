import { SevenStarApiClient } from '@7star/ui';

export function mountMediaStudioInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const alertEl = document.getElementById('studio-alert');
  const passInput = document.getElementById('studio-pass') as HTMLInputElement | null;
  const toggleBtn = document.getElementById('studio-toggle-pass') as HTMLButtonElement | null;

  let pendingMfaToken: string | null = null;
  const setAlert = (msg: string) => {
    if (alertEl) alertEl.textContent = msg;
  };

  if (toggleBtn && passInput) {
    toggleBtn.addEventListener('click', () => {
      const next = passInput.type === 'password' ? 'text' : 'password';
      passInput.type = next;
      toggleBtn.textContent = next === 'password' ? 'Show' : 'Hide';
    });
  }

  const loginForm = document.getElementById('studio-login-form') as HTMLFormElement | null;
  if (loginForm) {
    loginForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(loginForm);
      const totpCode = String(fd.get('totpCode') ?? '').trim();
      const tenantSlug = String(fd.get('tenantSlug') ?? '').trim();
      try {
        if (pendingMfaToken && totpCode) {
          const res = await client.requestJson<{
            accessToken?: string;
            refreshToken?: string;
            data?: { accessToken?: string; refreshToken?: string };
          }>({
            method: 'POST',
            path: '/v1/auth/2fa/verify-login',
            body: { mfaChallengeToken: pendingMfaToken, code: totpCode },
          });
          const token = res.data?.accessToken ?? res.accessToken;
          if (!token) throw new Error('Missing access token.');
          pendingMfaToken = null;
          client.setSessionTokens({ accessToken: token, refreshToken: res.data?.refreshToken ?? res.refreshToken ?? null });
          setAlert('Hookforge Studio 2FA verified — producer session active.');
          return;
        }
        const res = await client.requestJson<{
          mfaRequired?: boolean;
          mfaChallengeToken?: string;
          accessToken?: string;
          refreshToken?: string;
          data?: {
            mfaRequired?: boolean;
            mfaChallengeToken?: string;
            accessToken?: string;
            refreshToken?: string;
          };
        }>({
          method: 'POST',
          path: '/v1/auth/login',
          body: {
            tenantSlug,
            username: String(fd.get('username') ?? '').trim(),
            password: String(fd.get('password') ?? ''),
            deviceLabel: '7Star Hookforge Studio',
          },
        });
        const payload = res.data ?? res;
        if (payload.mfaRequired && payload.mfaChallengeToken) {
          pendingMfaToken = payload.mfaChallengeToken;
          setAlert('Enter your 6-digit 2FA Authenticator code and click Authenticate Studio again.');
          return;
        }
        if (!payload.accessToken) throw new Error('Authentication failed.');
        client.setSessionTokens({ accessToken: payload.accessToken, refreshToken: payload.refreshToken ?? null });
        setAlert(`Authenticated into Hookforge & AI Film Studio for workspace '${tenantSlug}'.`);
      } catch (err) {
        setAlert(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    });
  }

  const briefForm = document.getElementById('studio-brief-form') as HTMLFormElement | null;
  if (briefForm) {
    briefForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const fd = new FormData(briefForm);
      const brand = String(fd.get('brandName') ?? '').trim() || '7Star Client';
      const offer = String(fd.get('offer') ?? '').trim() || 'Signature VIP Experience';
      const tone = String(fd.get('tone') ?? 'nairobi_exec');
      const cta = String(fd.get('ctaUrl') ?? '').trim() || 'https://7starlabs.com/pilot/';
      const outEl = document.getElementById('studio-output');
      if (!outEl) return;

      const hookLine =
        tone === 'coastal_lux'
          ? `Karibu ${brand} — skip the queue and lock in ${offer} straight on WhatsApp in 10 seconds.`
          : tone === 'international_vip'
            ? `Visiting ${brand}? Reserve ${offer} instantly with Visa, PayPal, or M-Pesa — zero waiting.`
            : `Stop waiting 20 minutes for the bill at ${brand} — tap once on WhatsApp for ${offer} and instant M-Pesa STK.`;

      outEl.textContent = [
        `HOOKFORGE 9:16 PRODUCTION SCRIPT — ${brand.toUpperCase()}`,
        `[00:00–00:03 HOOK]: "${hookLine}" (Tight macro hero shot + dynamic kinetic gold caption)`,
        `[00:03–00:12 PROOF]: Split-screen showing guest scanning table QR / tapping WhatsApp button -> instant STK Push / Visa prompt.`,
        `[00:12–00:22 PAYOFF]: Paid ticket lands directly on FIFO Station KDS while ${offer} arrives hot at the table.`,
        `[00:22–00:30 CTA]: "Tap the WhatsApp link or scan now: ${cta}"`,
      ].join('\n\n');
    });
  }
}

mountMediaStudioInteractive();
