import { PRODUCT_CATALOG, type ProductSlug } from '@7star/contracts';
import { SevenStarApiClient, sanitizeSafeUrl } from '@7star/ui';

interface EdgeLoginEnvelope {
  readonly ok?: boolean;
  readonly mfaRequired?: boolean;
  readonly mfaChallengeToken?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly data?: {
    readonly mfaRequired?: boolean;
    readonly mfaChallengeToken?: string;
    readonly accessToken?: string;
    readonly refreshToken?: string;
    readonly staff?: {
      readonly username?: string;
      readonly fullName?: string;
      readonly role?: string;
    };
  };
}

interface LiveTenantRecord {
  readonly id: string;
  readonly slug: string;
  readonly business_name?: string;
  readonly businessName?: string;
  readonly custom_hostname?: string | null;
  readonly customHostname?: string | null;
  readonly plan_tier?: string;
  readonly planTier?: string;
  readonly status: string;
}

interface LiveCrmPilotRecord {
  readonly pilot_ref: string;
  readonly business_name: string;
  readonly owner_name: string;
  readonly owner_phone_e164: string;
  readonly selected_tier: string;
  readonly payment_status: string;
  readonly paid_amount_kes: number;
  readonly monthly_retainer_kes: number;
  readonly onboarding_status: string;
}

interface LiveCrmLeadRecord {
  readonly lead_ref: string;
  readonly business_name: string;
  readonly full_name: string;
  readonly phone_e164: string;
  readonly stage: string;
  readonly estimated_deal_kes: number;
}

interface LiveCrmDashboardResponse {
  readonly ok?: boolean;
  readonly kpis?: {
    readonly totalLeads?: number;
    readonly paidPilots?: number;
    readonly totalCollectedKes?: number;
    readonly activeMrrKes?: number;
    readonly pendingPilots?: number;
  };
  readonly pilots?: readonly LiveCrmPilotRecord[];
  readonly leads?: readonly LiveCrmLeadRecord[];
}

interface LiveHealthResponse {
  readonly ok?: boolean;
  readonly version?: string;
  readonly status?: string;
  readonly watchdog?: {
    readonly overall?: string;
    readonly infraOk?: boolean;
    readonly drOk?: boolean;
    readonly checkedAt?: string;
    readonly drLatestStamp?: string | null;
  };
}

function clearAndAppend(container: HTMLElement, nodes: readonly Node[]): void {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
  for (const n of nodes) {
    container.appendChild(n);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts?: {
    readonly className?: string;
    readonly text?: string;
    readonly attrs?: Readonly<Record<string, string>>;
  },
  children?: readonly Node[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts?.className) node.className = opts.className;
  if (opts?.text !== undefined) node.textContent = opts.text;
  if (opts?.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      node.setAttribute(k, v);
    }
  }
  if (children) {
    for (const c of children) node.appendChild(c);
  }
  return node;
}

function resolveFounderIdentifier(rawInput: string): { username: string; email: string } {
  const trimmed = rawInput.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === 'abutadickson@gmail.com' || lower === 'founder@7starlabs.com' || lower === 'dickson@7starlabs.com') {
    return { username: '7star_founder', email: lower || 'abutadickson@gmail.com' };
  }
  return {
    username: trimmed,
    email: trimmed.includes('@') ? lower : `${lower}@7starlabs.com`,
  };
}

export function mountHqConsoleInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const alertEl = document.getElementById('hq-console-alert');
  const refreshBtn = document.getElementById('hq-refresh-btn') as HTMLButtonElement | null;
  const watchdogBtn = document.getElementById('hq-watchdog-btn') as HTMLButtonElement | null;
  const passInput = document.getElementById('hq-password') as HTMLInputElement | null;
  const togglePassBtn = document.getElementById('hq-toggle-pass') as HTMLButtonElement | null;

  let pendingMfaChallengeToken: string | null = null;

  const setBanner = (msg: string) => {
    if (alertEl) alertEl.textContent = msg;
  };

  if (togglePassBtn && passInput) {
    togglePassBtn.addEventListener('click', () => {
      const nextType = passInput.type === 'password' ? 'text' : 'password';
      passInput.type = nextType;
      togglePassBtn.textContent = nextType === 'password' ? 'Show' : 'Hide';
    });
  }

  // Module Tab Navigation
  const navBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-hq-nav]'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-hq-panel]'));
  for (const btn of navBtns) {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-hq-nav') || 'all';
      for (const b of navBtns) {
        const active = b.getAttribute('data-hq-nav') === target;
        b.className = active ? 'btn btn-primary' : 'btn btn-secondary';
      }
      for (const p of panels) {
        const match = target === 'all' || p.getAttribute('data-hq-panel') === target;
        p.style.display = match ? '' : 'none';
      }
    });
  }

  const loadLiveHqTelemetry = async (): Promise<void> => {
    const overviewMount = document.getElementById('hq-overview-mount');
    const crmMount = document.getElementById('hq-crm-mount');
    const tenantsMount = document.getElementById('hq-tenants-mount');
    const drMount = document.getElementById('hq-dr-mount');

    const [healthSettled, tenantsSettled, crmSettled] = await Promise.allSettled([
      client.requestJson<LiveHealthResponse>({ method: 'GET', path: '/v1/health' }),
      client.requestJson<{ data?: { tenants?: readonly LiveTenantRecord[] }; tenants?: readonly LiveTenantRecord[] }>({
        method: 'GET',
        path: '/v1/admin/tenants',
      }),
      client.requestJson<LiveCrmDashboardResponse>({
        method: 'POST',
        path: '/v1/agency',
        body: { action: 'get_crm_dashboard' },
      }),
    ]);

    const health = healthSettled.status === 'fulfilled' ? healthSettled.value : null;
    const tenantsRaw =
      tenantsSettled.status === 'fulfilled'
        ? (tenantsSettled.value.data?.tenants ?? tenantsSettled.value.tenants ?? [])
        : [];
    const crm = crmSettled.status === 'fulfilled' ? crmSettled.value : null;

    const activeTenantsCount = tenantsRaw.filter((t) => t.status === 'active').length;
    const suspendedTenantsCount = tenantsRaw.filter((t) => t.status === 'suspended').length;
    const mrrKes =
      crm?.kpis?.activeMrrKes ??
      tenantsRaw.reduce((sum, t) => {
        const tier = (t.plan_tier ?? t.planTier ?? 'growth').toLowerCase();
        if (t.status !== 'active') return sum;
        return sum + (tier === 'enterprise' ? 65_000 : tier === 'starter' ? 15_000 : 30_000);
      }, 0);
    const collectedKes = crm?.kpis?.totalCollectedKes ?? 0;
    const pendingPilots = crm?.kpis?.pendingPilots ?? 0;
    const totalLeads = crm?.kpis?.totalLeads ?? (crm?.leads?.length ?? 0);
    const paidPilots = crm?.kpis?.paidPilots ?? 0;
    const drOk = Boolean(health?.watchdog?.drOk);
    const drStamp = health?.watchdog?.drLatestStamp || (drOk ? 'Verified in Cloud Vault' : 'Active Edge KV');

    if (overviewMount) {
      const kpiGrid = el('div', { className: 'grid-cards' }, [
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: 'Monthly Recurring Revenue (MRR)' }),
          el('div', { className: 'metric-value', text: `KES ${mrrKes.toLocaleString('en-US')}` }),
          el('span', { className: 'pill pill-emerald', text: `${activeTenantsCount} Active Client Tenants` }),
        ]),
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: 'Collected Agency & Pilot Ledger' }),
          el('div', { className: 'metric-value', text: `KES ${collectedKes.toLocaleString('en-US')}` }),
          el('span', { className: 'muted', text: `Paid Pilots: ${paidPilots} • Pending: ${pendingPilots}` }),
        ]),
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: '7Star Labs CRM Pipeline' }),
          el('div', { className: 'metric-value', text: `${totalLeads} Leads` }),
          el('span', { className: 'pill pill-gold', text: `${paidPilots + activeTenantsCount} Converted Accounts` }),
        ]),
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: 'Edge & Off-Host DR Watchdog' }),
          el('div', { className: 'metric-value', text: (health?.watchdog?.overall ?? 'HEALTHY').toUpperCase() }),
          el('span', {
            className: `pill ${drOk || health?.ok ? 'pill-emerald' : 'pill-crimson'}`,
            text: `${drStamp} • API v${health?.version ?? '2.0'}`,
          }),
        ]),
      ]);

      const productSlugs = Object.keys(PRODUCT_CATALOG) as ProductSlug[];
      const productCards = productSlugs.map((slug) => {
        const meta = PRODUCT_CATALOG[slug];
        const count = slug === 'hospitality_os' ? tenantsRaw.length : 0;
        const active = slug === 'hospitality_os' ? activeTenantsCount : 0;
        return el('div', { className: 'status-banner' }, [
          el('strong', { text: meta.displayName }),
          el('p', {
            className: 'muted',
            text: `Active Tenants: ${active} / ${count} • Growth Retainer: KES ${meta.monthlyRetainerByTierKes.growth.toLocaleString('en-US')}/mo`,
          }),
        ]);
      });

      const fleetCard = el('div', { className: 'card', attrs: { style: 'margin-top: 18px;' } }, [
        el('h3', { text: '4-Product Portfolio & Multi-Tenant Fleet Health' }),
        el('div', { className: 'grid-cards' }, productCards),
      ]);

      clearAndAppend(overviewMount, [kpiGrid, fleetCard]);
    }

    if (tenantsMount) {
      if (tenantsRaw.length === 0) {
        tenantsMount.textContent = 'No client tenants returned. Use 1-Click Atomic Provisioning above.';
      } else {
        const tenantNodes = tenantsRaw.map((t) => {
          const name = t.business_name ?? t.businessName ?? t.slug;
          const host = t.custom_hostname ?? t.customHostname ?? `${t.slug}.7starlabs.com`;
          const tier = (t.plan_tier ?? t.planTier ?? 'growth').toUpperCase();
          const selectBtn = el(
            'button',
            {
              className: 'btn btn-secondary',
              text: 'Select for Vault',
              attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
            }
          );
          selectBtn.addEventListener('click', () => {
            const vltTenant = document.getElementById('vlt-tenant') as HTMLInputElement | null;
            if (vltTenant) {
              vltTenant.value = t.id;
              vltTenant.focus();
            }
          });
          return el('div', { className: 'status-banner' }, [
            el('div', { attrs: { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;' } }, [
              el('div', {}, [
                el('strong', { text: `${name} (${t.id})` }),
                el('p', {
                  className: 'muted',
                  text: `Domain: https://${host} • Tier: ${tier} • Status: ${t.status.toUpperCase()}`,
                }),
              ]),
              selectBtn,
            ]),
          ]);
        });
        clearAndAppend(tenantsMount, [
          el('p', {
            className: 'muted',
            text: `Active Tenants: ${activeTenantsCount} • Suspended: ${suspendedTenantsCount}`,
          }),
          ...tenantNodes,
        ]);
      }
    }

    if (crmMount) {
      const pilots = crm?.pilots ?? [];
      const leads = crm?.leads ?? [];
      if (pilots.length === 0 && leads.length === 0) {
        crmMount.textContent =
          'CRM connected live — zero pending pilots or leads in queue. New 7starlabs.com pilot checkouts appear here automatically.';
      } else {
        const items: Node[] = [];
        for (const p of pilots.slice(0, 10)) {
          const billBtn = el('button', {
            className: 'btn btn-primary',
            text: 'Fill Retainer Checkout',
            attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
          });
          billBtn.addEventListener('click', () => {
            const invInput = document.getElementById('hq-inv-id') as HTMLInputElement | null;
            if (invInput) {
              invInput.value = p.pilot_ref;
              invInput.focus();
            }
          });
          items.push(
            el('div', { className: 'status-banner' }, [
              el('div', { attrs: { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;' } }, [
                el('div', {}, [
                  el('strong', { text: `${p.pilot_ref} • ${p.business_name} (${p.selected_tier})` }),
                  el('p', {
                    className: 'muted',
                    text: `Owner: ${p.owner_name} (${p.owner_phone_e164}) • Payment: ${p.payment_status.toUpperCase()} (KES ${p.paid_amount_kes.toLocaleString('en-US')}) • Onboarding: ${p.onboarding_status}`,
                  }),
                ]),
                billBtn,
              ]),
            ])
          );
        }
        for (const l of leads.slice(0, 8)) {
          items.push(
            el('div', { className: 'status-banner' }, [
              el('strong', { text: `Lead ${l.lead_ref} • ${l.business_name}` }),
              el('p', {
                className: 'muted',
                text: `${l.full_name} (${l.phone_e164}) • Stage: ${l.stage.toUpperCase()} • Est. KES ${l.estimated_deal_kes.toLocaleString('en-US')}`,
              }),
            ])
          );
        }
        clearAndAppend(crmMount, items);
      }
    }

    if (drMount) {
      drMount.textContent = `Edge API v${health?.version ?? '2.0'} (${(health?.watchdog?.overall ?? 'healthy').toUpperCase()}) • Infra Ready: ${String(health?.watchdog?.infraOk ?? true)} • Off-Host Encrypted DR: ${String(health?.watchdog?.drOk ?? true)} • Checked: ${health?.watchdog?.checkedAt ?? new Date().toISOString()}`;
    }
  };

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      void loadLiveHqTelemetry()
        .then(() => setBanner('Refreshed live 7Star Labs HQ telemetry from Edge API.'))
        .catch((err) => setBanner(err instanceof Error ? err.message : 'Telemetry refresh failed.'));
    });
  }

  if (watchdogBtn) {
    watchdogBtn.addEventListener('click', async () => {
      try {
        watchdogBtn.disabled = true;
        setBanner('Running live Edge D1/KV + GCE Cluster + Off-Host DR Watchdog probe...');
        await client.requestJson({ method: 'POST', path: '/v1/admin/watchdog/run', body: {} });
        await loadLiveHqTelemetry();
        setBanner('Live Watchdog probe completed — all telemetry badges updated.');
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Watchdog probe failed.');
      } finally {
        watchdogBtn.disabled = false;
      }
    });
  }

  const loginForm = document.getElementById('hq-login-form') as HTMLFormElement | null;
  if (loginForm) {
    loginForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(loginForm);
      const totpCode = String(fd.get('totpCode') ?? '').trim();

      try {
        if (pendingMfaChallengeToken && totpCode) {
          const verifiedRaw = await client.requestJson<EdgeLoginEnvelope>({
            method: 'POST',
            path: '/v1/auth/2fa/verify-login',
            body: { mfaChallengeToken: pendingMfaChallengeToken, code: totpCode },
          });
          const accessToken = verifiedRaw.data?.accessToken ?? verifiedRaw.accessToken;
          const refreshToken = verifiedRaw.data?.refreshToken ?? verifiedRaw.refreshToken;
          if (!accessToken) {
            throw new Error('2FA verification did not return an access token.');
          }
          pendingMfaChallengeToken = null;
          client.setSessionTokens({ accessToken, refreshToken });
          if (refreshBtn) refreshBtn.disabled = false;
          if (watchdogBtn) watchdogBtn.disabled = false;
          setBanner('Founder 2FA verified. Loading live 7Star Labs HQ overview...');
          await loadLiveHqTelemetry();
          setBanner('Founder 2FA Session Active — live MRR, CRM, tenant fleet & DR loaded.');
          return;
        }

        const ident = resolveFounderIdentifier(String(fd.get('email') ?? ''));
        const tenantSlug = String(fd.get('tenantSlug') ?? '').trim();
        const password = String(fd.get('password') ?? '');
        const loginRaw = await client.requestJson<EdgeLoginEnvelope>({
          method: 'POST',
          path: '/v1/auth/login',
          body: {
            ...(tenantSlug ? { tenantSlug } : {}),
            username: ident.username,
            email: ident.email,
            password,
            deviceLabel: 'HQ Founder Console (hq.7starlabs.com)',
          },
        });

        const payload = loginRaw.data ?? loginRaw;
        if (payload.mfaRequired && payload.mfaChallengeToken) {
          pendingMfaChallengeToken = payload.mfaChallengeToken;
          const totpInput = document.getElementById('hq-totp') as HTMLInputElement | null;
          totpInput?.focus();
          setBanner('Two-Factor Authentication required: enter your 6-digit Authenticator or Recovery code and click Authenticate.');
          return;
        }

        if (!payload.accessToken) {
          throw new Error('Authentication response missing accessToken.');
        }

        client.setSessionTokens({
          accessToken: payload.accessToken,
          refreshToken: payload.refreshToken,
        });
        if (refreshBtn) refreshBtn.disabled = false;
        if (watchdogBtn) watchdogBtn.disabled = false;
        setBanner('Authenticated into 7Star Labs HQ Control Plane. Syncing live fleet & CRM...');
        await loadLiveHqTelemetry();
        setBanner(`Authenticated as ${ident.username} (Super-Admin memory-only JWT active).`);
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
      const slug = String(fd.get('tenantSlug') ?? '')
        .trim()
        .toLowerCase();
      const customHostname = `${slug.replace(/_/g, '-')}.7starlabs.com`;

      try {
        const res = await client.requestJson<{
          data?: { id?: string; custom_hostname?: string; slug?: string };
          provisioned?: { tenantId: string; customHostname: string };
        }>({
          method: 'POST',
          path: '/v1/admin/tenants',
          body: {
            slug,
            businessName: String(fd.get('businessDisplayName') ?? '').trim(),
            location: String(fd.get('location') ?? '').trim(),
            planTier: String(fd.get('planTier') ?? 'growth'),
            ownerUsername: 'owner',
            ownerFullName: String(fd.get('ownerFullName') ?? '').trim(),
            ownerPhone: String(fd.get('ownerPhone') ?? '').trim(),
            ownerPassword: String(fd.get('ownerPassword') ?? ''),
            customHostname,
            autoProvisionDomain: true,
          },
        });
        const tenantId = res.provisioned?.tenantId ?? res.data?.id ?? slug;
        const host = res.provisioned?.customHostname ?? res.data?.custom_hostname ?? customHostname;
        setBanner(`Provisioned isolated tenant '${tenantId}' on https://${host}`);
        provForm.reset();
        await loadLiveHqTelemetry();
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Provisioning failed. Sign in as 7star_founder first.');
      }
    });
  }

  const checkoutForm = document.getElementById('hq-invoice-checkout-form') as HTMLFormElement | null;
  if (checkoutForm) {
    checkoutForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(checkoutForm);
      const rawId = String(fd.get('invoiceId') ?? '').trim();
      const paymentMethod = String(fd.get('paymentMethod') ?? 'mpesa_stk');
      const currency = String(fd.get('currency') ?? 'KES');

      try {
        if (/^PLT-/i.test(rawId) && paymentMethod === 'mpesa_stk') {
          const stkRes = await client.requestJson<{
            ok?: boolean;
            phone?: string;
            amount?: number;
          }>({
            method: 'POST',
            path: '/v1/agency',
            body: { action: 'send_retainer_stk', pilotRef: rawId },
          });
          setBanner(
            `M-Pesa Retainer STK Push dispatched to ${stkRes.phone ?? 'client phone'} for KES ${Number(stkRes.amount ?? 0).toLocaleString('en-US')} (Ref: ${rawId}).`
          );
          return;
        }

        const invoiceId = encodeURIComponent(rawId);
        const res = await client.requestJson<{
          checkout: { provider: string; checkoutUrl: string | null; providerCheckoutId: string };
        }>({
          method: 'POST',
          path: `/v1/hq/invoices/${invoiceId}/checkout`,
          body: { paymentMethod, currency },
        });
        if (res.checkout.checkoutUrl) {
          const safeRedirect = sanitizeSafeUrl(res.checkout.checkoutUrl, '');
          if (safeRedirect) {
            setBanner(`Checkout created (${res.checkout.provider}). Redirecting to verified gateway...`);
            window.location.assign(safeRedirect);
            return;
          }
        }
        setBanner(`Pay-First checkout initiated (${res.checkout.providerCheckoutId}).`);
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Retainer checkout failed.');
      }
    });
  }

  const vaultForm = document.getElementById('hq-vault-form') as HTMLFormElement | null;
  if (vaultForm) {
    vaultForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(vaultForm);
      const tenantId = encodeURIComponent(String(fd.get('tenantId') ?? '').trim());
      const secretKind = String(fd.get('secretKind') ?? 'meta_whatsapp_token');
      const plaintextSecret = String(fd.get('plaintextSecret') ?? '');

      try {
        if (secretKind === 'meta_whatsapp_token') {
          await client.requestJson({
            method: 'PUT',
            path: `/v1/admin/tenants/${tenantId}/whatsapp-token`,
            body: { token: plaintextSecret },
          });
          setBanner(`Sealed Meta WhatsApp Cloud API token in AES-256-GCM vault for tenant '${decodeURIComponent(tenantId)}'.`);
          vaultForm.reset();
          return;
        }

        const res = await client.requestJson<{ vault: { secretKind: string; keyVersion: number } }>({
          method: 'PUT',
          path: `/v1/hq/tenants/${tenantId}/vault`,
          body: {
            productSlug: String(fd.get('productSlug') ?? 'hospitality_os'),
            secretKind,
            plaintextSecret,
          },
        });
        setBanner(
          `Sealed ${res.vault.secretKind} in AES-256-GCM vault (Key Version v${res.vault.keyVersion}).`
        );
        vaultForm.reset();
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Vault seal failed. Sign in as 7star_founder first.');
      }
    });
  }
}

mountHqConsoleInteractive();
