import {
  PLAN_TIER_QUOTAS,
  PRODUCT_CATALOG,
  VaultSecretKindEnum,
  type ProductSlug,
} from '@7star/contracts';
import {
  buildSevenStarCriticalCss,
  joinSafeHtml,
  renderToHtmlString,
  safeHtml,
  type AsyncViewState,
  type SafeHtmlFragment,
} from '@7star/ui';

export const HQ_CONSOLE_MODULES = [
  'founder_overview_mrr',
  'crm_leads_and_pilots',
  'client_subscriptions_and_retainers',
  'multi_product_tenant_provisioning',
  'credential_vault_and_quotas',
  'dr_and_cluster_telemetry',
] as const;

export type HqConsoleModuleId = (typeof HQ_CONSOLE_MODULES)[number];

export interface HqOverviewSnapshot {
  readonly activeSubscriptions: number;
  readonly monthlyRecurringRevenueKes: number;
  readonly totalCollectedRevenueKes: number;
  readonly pendingInvoicesCount: number;
  readonly pendingInvoicesKes: number;
  readonly openLeads: number;
  readonly convertedLeads: number;
  readonly latestDrStamp: string | null;
  readonly latestDrRestoreVerified: boolean;
  readonly products: ReadonlyArray<{
    readonly productSlug: ProductSlug;
    readonly totalTenants: number;
    readonly activeTenants: number;
    readonly suspendedTenants: number;
    readonly throttledTenants: number;
  }>;
}

export interface HqConsoleRenderState {
  readonly apiOrigin?: string | undefined;
  readonly activeModule: HqConsoleModuleId;
  readonly mfaRequiredPrompt?: boolean | undefined;
  readonly overviewState: AsyncViewState<HqOverviewSnapshot>;
}

function renderOverviewPanel(state: AsyncViewState<HqOverviewSnapshot>): SafeHtmlFragment {
  if (state.status === 'idle' || state.status === 'loading') {
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Loading 7Star Labs HQ real-time telemetry...</div>`;
  }
  if (state.status === 'error') {
    return safeHtml`<div class="status-banner" role="alert"><strong>${state.code}:</strong> ${state.message}</div>`;
  }
  if (state.status === 'empty' || state.status === 'offline_queued') {
    return safeHtml`<div class="status-banner" role="status">${state.message}</div>`;
  }

  const d = state.data;
  return safeHtml`
    <div class="grid-cards">
      <article class="card">
        <span class="muted">Monthly Recurring Revenue (MRR)</span>
        <div class="metric-value">KES ${d.monthlyRecurringRevenueKes.toLocaleString('en-US')}</div>
        <span class="pill pill-emerald">${d.activeSubscriptions} Active Subscriptions</span>
      </article>
      <article class="card">
        <span class="muted">Total Collected Ledger (M-Pesa + Visa/Stripe + PayPal)</span>
        <div class="metric-value">KES ${d.totalCollectedRevenueKes.toLocaleString('en-US')}</div>
        <span class="muted">Pending Invoices: ${d.pendingInvoicesCount} (KES ${d.pendingInvoicesKes.toLocaleString('en-US')})</span>
      </article>
      <article class="card">
        <span class="muted">CRM Pipeline</span>
        <div class="metric-value">${d.openLeads} Open</div>
        <span class="pill pill-gold">${d.convertedLeads} Converted Clients</span>
      </article>
      <article class="card">
        <span class="muted">Off-Host Encrypted DR Vault</span>
        <div class="metric-value">${d.latestDrStamp ?? 'Awaiting Run'}</div>
        <span class="pill ${d.latestDrRestoreVerified ? 'pill-emerald' : 'pill-crimson'}">
          ${d.latestDrRestoreVerified ? 'Scratch Restore Verified' : 'Drill Pending'}
        </span>
      </article>
    </div>
    <div class="card" style="margin-top: 18px;">
      <h3>Multi-Product Fleet Health</h3>
      ${
        d.products.length === 0
          ? safeHtml`<p class="muted">No product tenants provisioned yet. Use 1-Click Provisioning below.</p>`
          : safeHtml`<div class="grid-cards">${joinSafeHtml(
              d.products.map(
                (p) => safeHtml`
                  <div class="status-banner">
                    <strong>${PRODUCT_CATALOG[p.productSlug].displayName}</strong>
                    <p class="muted">Active: ${p.activeTenants} / ${p.totalTenants} | Suspended: ${p.suspendedTenants} | Throttled: ${p.throttledTenants}</p>
                  </div>
                `
              )
            )}</div>`
      }
    </div>
  `;
}

export function renderHqConsoleDocument(state: HqConsoleRenderState): string {
  const products = Object.values(PRODUCT_CATALOG);
  const secretKinds = VaultSecretKindEnum.options;

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>7Star Labs HQ Console — Founder Command Center</title>
  <style>${buildSevenStarCriticalCss()}</style>
</head>
<body data-api-origin="${state.apiOrigin ?? 'https://api.7starlabs.com'}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>7STAR LABS HQ</span>
        <span class="pill pill-gold">FOUNDER COMMAND CENTER</span>
      </div>
      <div class="nav-tabs" role="navigation" aria-label="HQ Console Modules">
        ${joinSafeHtml(
          HQ_CONSOLE_MODULES.map(
            (mod) => safeHtml`
              <button type="button" class="btn ${state.activeModule === mod ? 'btn-primary' : 'btn-secondary'}" data-hq-nav="${mod}">
                ${mod.replace(/_/g, ' ').toUpperCase()}
              </button>
            `
          )
        )}
      </div>
    </header>

    <main id="main-content">
      <h1>7Star Labs Parent Company Control Plane</h1>
      <div id="hq-console-alert" class="status-banner" role="status" aria-live="polite">
        Zero-LocalStorage JWT session &amp; TOTP 2FA protection active.
      </div>

      <section class="card" aria-labelledby="hq-auth-heading" style="margin-bottom: 20px;">
        <h2 id="hq-auth-heading">Founder Sign-In &amp; RFC 6238 TOTP Verification</h2>
        <form id="hq-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="hq-email">Founder Email</label>
            <input id="hq-email" name="email" type="email" autocomplete="username" required placeholder="founder@7starlabs.com" />
          </div>
          <div class="field">
            <label for="hq-password">Master Password</label>
            <input id="hq-password" name="password" type="password" autocomplete="current-password" required />
          </div>
          <div class="field">
            <label for="hq-totp">6-Digit Authenticator / Recovery Code (When 2FA Prompted)</label>
            <input id="hq-totp" name="totpCode" type="text" inputmode="numeric" placeholder="123456" value="${state.mfaRequiredPrompt ? '' : ''}" />
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Authenticate HQ Session</button>
          </div>
        </form>
      </section>

      <section aria-labelledby="hq-overview-heading" data-hq-panel="founder_overview_mrr">
        <h2 id="hq-overview-heading">Executive MRR, Multi-Rail Ledger &amp; Fleet Overview</h2>
        <div id="hq-overview-mount">${renderOverviewPanel(state.overviewState)}</div>
      </section>

      <section class="card" aria-labelledby="hq-prov-heading" data-hq-panel="multi_product_tenant_provisioning" style="margin-top: 22px;">
        <h2 id="hq-prov-heading">1-Click Atomic Multi-Product Client Provisioning</h2>
        <form id="hq-provision-form" novalidate>
          <div class="grid-cards">
            <div class="field">
              <label for="prov-legal">Client Legal Entity Name</label>
              <input id="prov-legal" name="clientLegalName" type="text" required placeholder="Savannah Sky Hospitality Ltd" />
            </div>
            <div class="field">
              <label for="prov-product">7Star Product</label>
              <select id="prov-product" name="productSlug">
                ${joinSafeHtml(
                  products.map((p) => safeHtml`<option value="${p.slug}">${p.displayName}</option>`)
                )}
              </select>
            </div>
            <div class="field">
              <label for="prov-slug">Tenant Subdomain Slug</label>
              <input id="prov-slug" name="tenantSlug" type="text" required placeholder="savannah_sky" />
            </div>
            <div class="field">
              <label for="prov-display">Business Display Name</label>
              <input id="prov-display" name="businessDisplayName" type="text" required placeholder="Savannah Sky Rooftop" />
            </div>
            <div class="field">
              <label for="prov-location">City / Location</label>
              <input id="prov-location" name="location" type="text" required placeholder="Westlands, Nairobi" />
            </div>
            <div class="field">
              <label for="prov-tier">Plan Tier</label>
              <select id="prov-tier" name="planTier">
                <option value="starter">Starter (${PLAN_TIER_QUOTAS.starter.maxAiTurnsPerMin} RPM)</option>
                <option value="growth" selected>Growth (${PLAN_TIER_QUOTAS.growth.maxAiTurnsPerMin} RPM)</option>
                <option value="enterprise">Enterprise (${PLAN_TIER_QUOTAS.enterprise.maxAiTurnsPerMin} RPM)</option>
              </select>
            </div>
            <div class="field">
              <label for="prov-owner-name">Owner Full Name</label>
              <input id="prov-owner-name" name="ownerFullName" type="text" required />
            </div>
            <div class="field">
              <label for="prov-owner-phone">Owner Phone (E.164 / 07...)</label>
              <input id="prov-owner-phone" name="ownerPhone" type="tel" required />
            </div>
            <div class="field">
              <label for="prov-owner-pass">Initial Strong Owner Password (12+ chars)</label>
              <input id="prov-owner-pass" name="ownerPassword" type="password" required minlength="12" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary">Provision Isolated Tenant Atomically</button>
        </form>
      </section>

      <section class="card" aria-labelledby="hq-billing-heading" data-hq-panel="client_subscriptions_and_retainers" style="margin-top: 22px;">
        <h2 id="hq-billing-heading">HQ Retainer Invoicing &amp; Multi-Rail Checkout (M-Pesa, Visa/Stripe, PayPal)</h2>
        <form id="hq-invoice-checkout-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="hq-inv-id">HQ Invoice ID</label>
            <input id="hq-inv-id" name="invoiceId" type="text" required placeholder="inv_..." />
          </div>
          <div class="field">
            <label for="hq-inv-rail">Payment Rail</label>
            <select id="hq-inv-rail" name="paymentMethod">
              <option value="mpesa_stk">Safaricom M-Pesa Daraja STK (KES)</option>
              <option value="stripe_card">Visa / Mastercard via Stripe</option>
              <option value="paypal_order">PayPal Orders v2</option>
            </select>
          </div>
          <div class="field">
            <label for="hq-inv-currency">Billing Currency</label>
            <select id="hq-inv-currency" name="currency">
              <option value="KES">KES</option>
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
              <option value="GBP">GBP</option>
            </select>
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Initiate Pay-First Retainer Checkout</button>
          </div>
        </form>
      </section>

      <section class="card" aria-labelledby="hq-vault-heading" data-hq-panel="credential_vault_and_quotas" style="margin-top: 22px;">
        <h2 id="hq-vault-heading">AES-256-GCM Per-Tenant Credential Vault &amp; Quota Governance</h2>
        <form id="hq-vault-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="vlt-tenant">Target Tenant ID</label>
            <input id="vlt-tenant" name="tenantId" type="text" required placeholder="tnt_..." />
          </div>
          <div class="field">
            <label for="vlt-product">Product Scope (AAD Bound)</label>
            <select id="vlt-product" name="productSlug">
              ${joinSafeHtml(
                products.map((p) => safeHtml`<option value="${p.slug}">${p.displayName}</option>`)
              )}
            </select>
          </div>
          <div class="field">
            <label for="vlt-kind">Secret Slot</label>
            <select id="vlt-kind" name="secretKind">
              ${joinSafeHtml(
                secretKinds.map((k) => safeHtml`<option value="${k}">${k}</option>`)
              )}
            </select>
          </div>
          <div class="field">
            <label for="vlt-secret">Plaintext Credential (Sealed Immediately, Zero Read-Back)</label>
            <input id="vlt-secret" name="plaintextSecret" type="password" autocomplete="off" required minlength="8" />
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Seal Credential in AES-256-GCM Vault</button>
          </div>
        </form>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
