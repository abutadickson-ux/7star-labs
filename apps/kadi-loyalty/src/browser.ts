import { SevenStarApiClient, sanitizeSafeUrl } from '@7star/ui';

export function mountKadiLoyaltyInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const alertEl = document.getElementById('kadi-alert');
  const passInput = document.getElementById('kadi-pass') as HTMLInputElement | null;
  const toggleBtn = document.getElementById('kadi-toggle-pass') as HTMLButtonElement | null;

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

  const loginForm = document.getElementById('kadi-login-form') as HTMLFormElement | null;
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
          setAlert('Kadi Loyalty OS 2FA verified — operator session active.');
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
            deviceLabel: 'Kadi Loyalty Console',
          },
        });
        const payload = res.data ?? res;
        if (payload.mfaRequired && payload.mfaChallengeToken) {
          pendingMfaToken = payload.mfaChallengeToken;
          setAlert('Enter your 6-digit 2FA Authenticator code and click Sign In again.');
          return;
        }
        if (!payload.accessToken) throw new Error('Authentication failed.');
        client.setSessionTokens({ accessToken: payload.accessToken, refreshToken: payload.refreshToken ?? null });
        const enrTenant = document.getElementById('kadi-enr-tenant') as HTMLInputElement | null;
        const lkpTenant = document.getElementById('kadi-lkp-tenant') as HTMLInputElement | null;
        if (enrTenant && !enrTenant.value) enrTenant.value = tenantSlug;
        if (lkpTenant && !lkpTenant.value) lkpTenant.value = tenantSlug;
        setAlert(`Authenticated into Kadi Loyalty OS for workspace '${tenantSlug}'.`);
      } catch (err) {
        setAlert(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    });
  }

  const enrollForm = document.getElementById('kadi-enroll-form') as HTMLFormElement | null;
  if (enrollForm) {
    enrollForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(enrollForm);
      const outEl = document.getElementById('kadi-enroll-result');
      const birthDate = String(fd.get('birthDate') ?? '').trim();
      try {
        const res = await client.requestJson<{
          data?: {
            guest?: { card_code?: string; vip_tier?: string; loyalty_points?: number };
            cardUrl?: string;
          };
        }>({
          method: 'POST',
          path: '/v1/public/register',
          body: {
            tenantSlug: String(fd.get('tenantSlug') ?? '').trim(),
            fullName: String(fd.get('fullName') ?? '').trim(),
            phone: String(fd.get('phone') ?? '').trim(),
            ...(birthDate ? { birthDate } : {}),
          },
        });
        const guest = res.data?.guest;
        if (outEl) {
          outEl.textContent = `Issued Card ${guest?.card_code ?? 'OK'} • Tier: ${(guest?.vip_tier ?? 'bronze').toUpperCase()} • Points: ${guest?.loyalty_points ?? 0}`;
        }
      } catch (err) {
        if (outEl) outEl.textContent = err instanceof Error ? err.message : 'Enrollment failed.';
      }
    });
  }

  const lookupForm = document.getElementById('kadi-lookup-form') as HTMLFormElement | null;
  if (lookupForm) {
    lookupForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(lookupForm);
      const outEl = document.getElementById('kadi-lookup-result');
      const tenant = encodeURIComponent(String(fd.get('tenantSlug') ?? '').trim());
      const code = encodeURIComponent(String(fd.get('cardCode') ?? '').trim());
      try {
        const res = await client.requestJson<{
          data?: {
            guest?: {
              full_name?: string;
              card_code?: string;
              vip_tier?: string;
              loyalty_points?: number;
              loyalty_stamps?: number;
              total_spend_kes?: number;
            };
          };
        }>({
          method: 'GET',
          path: `/v1/public/card/${code}?tenant=${tenant}`,
        });
        const g = res.data?.guest;
        if (!outEl) return;
        while (outEl.firstChild) outEl.removeChild(outEl.firstChild);
        const summary = document.createElement('div');
        summary.textContent = `${g?.full_name ?? 'VIP Member'} (${g?.card_code ?? decodeURIComponent(code)}) • Tier: ${(g?.vip_tier ?? 'bronze').toUpperCase()} • Points: ${g?.loyalty_points ?? 0} • Stamps: ${g?.loyalty_stamps ?? 0} • Lifetime Spend: KES ${Number(g?.total_spend_kes ?? 0).toLocaleString('en-US')}`;
        outEl.appendChild(summary);

        const walletRes = await client
          .requestJson<{ data?: { saveUrl?: string } }>({
            method: 'GET',
            path: `/v1/public/card/${code}/wallet-link?tenant=${tenant}`,
          })
          .catch(() => null);
        const safeWallet = walletRes?.data?.saveUrl ? sanitizeSafeUrl(walletRes.data.saveUrl, '') : '';
        if (safeWallet) {
          const link = document.createElement('a');
          link.className = 'btn btn-primary';
          link.style.marginTop = '10px';
          link.href = safeWallet;
          link.target = '_blank';
          link.rel = 'noopener';
          link.textContent = 'Add Living Pass to Google Wallet';
          outEl.appendChild(link);
        }
      } catch (err) {
        if (outEl) outEl.textContent = err instanceof Error ? err.message : 'Card lookup failed.';
      }
    });
  }
}

mountKadiLoyaltyInteractive();
