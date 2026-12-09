import { SevenStarApiClient, sanitizeSafeUrl } from '@7star/ui';

export function mountHqConsoleInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const alertEl = document.getElementById('hq-console-alert');

  let pendingMfaChallengeToken: string | null = null;

  const setBanner = (msg: string) => {
    if (alertEl) alertEl.textContent = msg;
  };

  const loginForm = document.getElementById('hq-login-form') as HTMLFormElement | null;
  if (loginForm) {
    loginForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(loginForm);
      const totpCode = String(fd.get('totpCode') ?? '').trim();

      try {
        if (pendingMfaChallengeToken && totpCode) {
          const verified = await client.requestJson<{
            accessToken: string;
            refreshToken: string;
          }>({
            method: 'POST',
            path: '/v1/auth/2fa/verify-login',
            body: { mfaChallengeToken: pendingMfaChallengeToken, code: totpCode },
          });
          pendingMfaChallengeToken = null;
          client.setSessionTokens(verified);
          setBanner('Founder 2FA verified. Loading live 7Star Labs HQ overview...');
          return;
        }

        const loginRes = await client.requestJson<
          | { mfaRequired: true; mfaChallengeToken: string }
          | { mfaRequired: false; accessToken: string; refreshToken: string }
        >({
          method: 'POST',
          path: '/v1/auth/login',
          body: {
            email: String(fd.get('email') ?? ''),
            password: String(fd.get('password') ?? ''),
            deviceLabel: 'HQ Founder Console',
          },
        });

        if (loginRes.mfaRequired) {
          pendingMfaChallengeToken = loginRes.mfaChallengeToken;
          setBanner('Enter your 6-digit RFC 6238 Authenticator code to complete Founder sign-in.');
          return;
        }

        client.setSessionTokens(loginRes);
        setBanner('Authenticated into 7Star Labs HQ Control Plane (memory-only JWT active).');
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Authentication failed.');
      }
    });
  }

  const provForm = document.getElementById('hq-provision-form') as HTMLFormElement | null;
  if (provForm) {
    provForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(provForm);
      try {
        const res = await client.requestJson<{
          provisioned: { tenantId: string; customHostname: string };
        }>({
          method: 'POST',
          path: '/v1/hq/clients/provision',
          body: {
            clientLegalName: String(fd.get('clientLegalName') ?? ''),
            productSlug: String(fd.get('productSlug') ?? 'hospitality_os'),
            tenantSlug: String(fd.get('tenantSlug') ?? ''),
            businessDisplayName: String(fd.get('businessDisplayName') ?? ''),
            location: String(fd.get('location') ?? ''),
            planTier: String(fd.get('planTier') ?? 'growth'),
            ownerFullName: String(fd.get('ownerFullName') ?? ''),
            ownerPhone: String(fd.get('ownerPhone') ?? ''),
            ownerPassword: String(fd.get('ownerPassword') ?? ''),
          },
        });
        setBanner(
          `Provisioned ${res.provisioned.tenantId} on https://${res.provisioned.customHostname}`
        );
        provForm.reset();
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Provisioning failed.');
      }
    });
  }

  const checkoutForm = document.getElementById('hq-invoice-checkout-form') as HTMLFormElement | null;
  if (checkoutForm) {
    checkoutForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(checkoutForm);
      const invoiceId = encodeURIComponent(String(fd.get('invoiceId') ?? '').trim());
      try {
        const res = await client.requestJson<{
          checkout: { provider: string; checkoutUrl: string | null; providerCheckoutId: string };
        }>({
          method: 'POST',
          path: `/v1/hq/invoices/${invoiceId}/checkout`,
          body: {
            paymentMethod: String(fd.get('paymentMethod') ?? 'mpesa_stk'),
            currency: String(fd.get('currency') ?? 'KES'),
          },
        });
        if (res.checkout.checkoutUrl) {
          const safeRedirect = sanitizeSafeUrl(res.checkout.checkoutUrl, '');
          if (safeRedirect) {
            setBanner(`Checkout created (${res.checkout.provider}). Redirecting to verified gateway...`);
            window.location.assign(safeRedirect);
            return;
          }
        }
        setBanner(`M-Pesa STK Push sent (${res.checkout.providerCheckoutId}).`);
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Invoice checkout failed.');
      }
    });
  }

  const vaultForm = document.getElementById('hq-vault-form') as HTMLFormElement | null;
  if (vaultForm) {
    vaultForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(vaultForm);
      const tenantId = encodeURIComponent(String(fd.get('tenantId') ?? '').trim());
      try {
        const res = await client.requestJson<{ vault: { secretKind: string; keyVersion: number } }>({
          method: 'PUT',
          path: `/v1/hq/tenants/${tenantId}/vault`,
          body: {
            productSlug: String(fd.get('productSlug') ?? 'hospitality_os'),
            secretKind: String(fd.get('secretKind') ?? 'meta_whatsapp_token'),
            plaintextSecret: String(fd.get('plaintextSecret') ?? ''),
          },
        });
        setBanner(
          `Sealed ${res.vault.secretKind} in AES-256-GCM vault (Key Version v${res.vault.keyVersion}).`
        );
        vaultForm.reset();
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Vault seal failed.');
      }
    });
  }
}

mountHqConsoleInteractive();
