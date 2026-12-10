import { SevenStarApiClient } from '@7star/ui';

export function mountMarketingOsInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const alertEl = document.getElementById('mkt-alert');
  const passInput = document.getElementById('mkt-pass') as HTMLInputElement | null;
  const toggleBtn = document.getElementById('mkt-toggle-pass') as HTMLButtonElement | null;
  const runAutoBtn = document.getElementById('mkt-run-auto-btn') as HTMLButtonElement | null;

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

  const syncMarketingData = async (): Promise<void> => {
    const autoMount = document.getElementById('mkt-automations-mount');
    const campMount = document.getElementById('mkt-campaigns-mount');

    const [rulesRes, tmplRes, campRes] = await Promise.allSettled([
      client.requestJson<{ data?: { rules?: ReadonlyArray<{ rule_type?: string; enabled?: number | boolean; template_name?: string }> } }>({
        method: 'GET',
        path: '/v1/broadcasts/automations',
      }),
      client.requestJson<{ data?: { templates?: ReadonlyArray<{ template_name?: string; category?: string; meta_approved?: number | boolean }> } }>({
        method: 'GET',
        path: '/v1/broadcasts/templates',
      }),
      client.requestJson<{ data?: { campaigns?: ReadonlyArray<{ name?: string; status?: string; total_recipients?: number; sent_count?: number }> } }>({
        method: 'GET',
        path: '/v1/broadcasts/campaigns',
      }),
    ]);

    if (autoMount && rulesRes.status === 'fulfilled') {
      const rules = rulesRes.value.data?.rules ?? [];
      autoMount.textContent =
        rules.length === 0
          ? 'Zero automation rules configured yet for this workspace.'
          : rules
              .map(
                (r) =>
                  `${(r.rule_type ?? 'rule').toUpperCase()}: ${r.enabled ? 'ENABLED' : 'PAUSED'} (Template: ${r.template_name ?? 'default'})`
              )
              .join(' • ');
    }

    if (campMount) {
      const templates = tmplRes.status === 'fulfilled' ? (tmplRes.value.data?.templates ?? []) : [];
      const campaigns = campRes.status === 'fulfilled' ? (campRes.value.data?.campaigns ?? []) : [];
      campMount.textContent = `Meta Templates: ${templates.length} (${templates.filter((t) => Boolean(t.meta_approved)).length} approved) • Broadcast Campaigns: ${campaigns.length}`;
    }
  };

  const loginForm = document.getElementById('mkt-login-form') as HTMLFormElement | null;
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
          if (runAutoBtn) runAutoBtn.disabled = false;
          await syncMarketingData();
          setAlert('Marketing OS 2FA verified — live campaigns & templates synced.');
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
            deviceLabel: '7Star Marketing OS Console',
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
        if (runAutoBtn) runAutoBtn.disabled = false;
        await syncMarketingData();
        setAlert(`Authenticated into 7Star Marketing OS for workspace '${tenantSlug}'.`);
      } catch (err) {
        setAlert(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    });
  }

  if (runAutoBtn) {
    runAutoBtn.addEventListener('click', async () => {
      try {
        runAutoBtn.disabled = true;
        setAlert('Evaluating opted-in Birthday & 30-Day Win-Back VIP segments...');
        await client.requestJson({ method: 'POST', path: '/v1/broadcasts/automations/run', body: {} });
        await syncMarketingData();
        setAlert('Autonomous VIP retention sweep completed cleanly.');
      } catch (err) {
        setAlert(err instanceof Error ? err.message : 'Automation run failed.');
      } finally {
        runAutoBtn.disabled = false;
      }
    });
  }
}

mountMarketingOsInteractive();
