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
  'ads_and_hooks_desk',
  'crm_leads_and_pilots',
  'multi_product_tenant_provisioning',
  'client_subscriptions_and_retainers',
  'credential_vault_and_quotas',
  'dr_and_cluster_telemetry',
] as const;

export type HqConsoleModuleId = (typeof HQ_CONSOLE_MODULES)[number];

const MODULE_LABELS: Readonly<Record<HqConsoleModuleId, string>> = {
  founder_overview_mrr: '1. Company Overview',
  ads_and_hooks_desk: '2. Client Ads & Video Hooks',
  crm_leads_and_pilots: '3. Leads & Onboarding',
  multi_product_tenant_provisioning: '4. Client Businesses',
  client_subscriptions_and_retainers: '5. Retainer Billing (KES)',
  credential_vault_and_quotas: '6. Client Keys',
  dr_and_cluster_telemetry: '7. Platform Health',
};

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
  readonly scriptSrc?: string | undefined;
  readonly activeModule: HqConsoleModuleId;
  readonly mfaRequiredPrompt?: boolean | undefined;
  readonly overviewState: AsyncViewState<HqOverviewSnapshot>;
}

function renderOverviewPanel(state: AsyncViewState<HqOverviewSnapshot>): SafeHtmlFragment {
  if (state.status === 'idle' || state.status === 'loading') {
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Sign in above as <strong>7star_founder</strong> to load all your client businesses, active ad campaigns, inbound leads, and monthly KES retainers in one place.</div>`;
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
        <span class="muted">Monthly Recurring Revenue (KES)</span>
        <div class="metric-value">KES ${d.monthlyRecurringRevenueKes.toLocaleString('en-US')}</div>
        <span class="pill pill-emerald">${d.activeSubscriptions} Active Client Accounts</span>
      </article>
      <article class="card">
        <span class="muted">Collected Retainers &amp; Setup Fees</span>
        <div class="metric-value">KES ${d.totalCollectedRevenueKes.toLocaleString('en-US')}</div>
        <span class="muted">Pending Invoices: ${d.pendingInvoicesCount} (KES ${d.pendingInvoicesKes.toLocaleString('en-US')})</span>
      </article>
      <article class="card">
        <span class="muted">Inbound Sales Leads</span>
        <div class="metric-value">${d.openLeads} Open</div>
        <span class="pill pill-gold">${d.convertedLeads} Active Clients</span>
      </article>
      <article class="card">
        <span class="muted">Cloud Backup &amp; Uptime</span>
        <div class="metric-value">${d.latestDrStamp ?? 'Healthy'}</div>
        <span class="pill ${d.latestDrRestoreVerified ? 'pill-emerald' : 'pill-crimson'}">
          ${d.latestDrRestoreVerified ? 'Backup Verified' : 'Check Pending'}
        </span>
      </article>
    </div>
    <div class="card" style="margin-top: 18px;">
      <h3>7Star Labs Lines of Business</h3>
      ${
        d.products.length === 0
          ? safeHtml`<p class="muted">No client workspaces launched yet. Use Client Businesses below to launch in 1 click.</p>`
          : safeHtml`<div class="grid-cards">${joinSafeHtml(
              d.products.map(
                (p) => safeHtml`
                  <div class="status-banner">
                    <strong>${PRODUCT_CATALOG[p.productSlug].displayName}</strong>
                    <p class="muted">Active: ${p.activeTenants} / ${p.totalTenants} | Paused: ${p.suspendedTenants}</p>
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
  const scriptSrc = state.scriptSrc ?? '/app.js';

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>7Star Labs — Central Founder Command Hub</title>
  <style>${buildSevenStarCriticalCss()}</style>
</head>
<body data-api-origin="${state.apiOrigin ?? 'https://api.7starlabs.com'}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>7STAR LABS</span>
        <span class="pill pill-gold">CENTRAL FOUNDER HUB</span>
      </div>
      <div class="nav-tabs" role="navigation" aria-label="Founder Workspace Desks">
        <button type="button" class="btn btn-primary" data-hq-nav="all">All Desks</button>
        ${joinSafeHtml(
          HQ_CONSOLE_MODULES.map(
            (mod) => safeHtml`
              <button type="button" class="btn btn-secondary" data-hq-nav="${mod}">
                ${MODULE_LABELS[mod]}
              </button>
            `
          )
        )}
        <a class="btn btn-secondary" href="https://7starlabs.com/">Public Website</a>
      </div>
    </header>

    <main id="main-content">
      <h1>7Star Labs — One Central Command Center</h1>
      <div id="hq-console-alert" class="status-banner" role="status" aria-live="polite">
        Run your Ads Agency, 24/7 Business Automations, and every Client Master Business System from this single screen in KES.
      </div>

      <section class="card" aria-labelledby="hq-auth-heading" style="margin-bottom: 20px;" id="hq-auth-card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="hq-auth-heading" style="margin:0;">Founder Sign-In</h2>
          <a class="btn btn-secondary" href="https://kadi.7starlabs.com/dashboard" target="_blank" rel="noopener">Open Kadi Loyalty Studio</a>
        </div>
        <form id="hq-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="hq-tenant">Command Scope</label>
            <input id="hq-tenant" name="tenantSlug" type="text" required value="7star_platform" />
          </div>
          <div class="field">
            <label for="hq-email">Founder Username or Email</label>
            <input id="hq-email" name="email" type="text" autocomplete="username" required value="7star_founder" />
          </div>
          <div class="field">
            <label for="hq-password">Founder Password</label>
            <div style="display:flex;gap:8px;">
              <input id="hq-password" name="password" type="password" autocomplete="current-password" required style="flex:1;" placeholder="Enter Founder password" />
              <button type="button" id="hq-toggle-pass" class="btn btn-secondary" aria-label="Show or hide master password">Show</button>
            </div>
          </div>
          <div class="field">
            <label for="hq-totp">6-Digit Verification Code (Only If 2FA Prompted)</label>
            <input id="hq-totp" name="totpCode" type="text" inputmode="numeric" placeholder="Optional" value="${state.mfaRequiredPrompt ? '' : ''}" />
          </div>
          <div class="field" style="justify-content: flex-end; gap: 8px;">
            <button type="submit" class="btn btn-primary" id="hq-login-submit">Sign In to Central Hub</button>
            <button type="button" class="btn btn-secondary" id="hq-refresh-btn" disabled>Refresh All Data</button>
          </div>
        </form>
      </section>

      <section aria-labelledby="hq-overview-heading" data-hq-panel="founder_overview_mrr">
        <h2 id="hq-overview-heading">1. Company Revenue, Ads Retainers &amp; Client Summary (KES)</h2>
        <div id="hq-overview-mount">${renderOverviewPanel(state.overviewState)}</div>
      </section>

      <section class="card" aria-labelledby="hq-ads-heading" data-hq-panel="ads_and_hooks_desk" style="margin-top: 22px;">
        <h2 id="hq-ads-heading">2. Client Ads &amp; 9:16 Video Hook Desk (Instagram, Facebook, TikTok &amp; Google)</h2>
        <p class="muted">Create and manage paid ad campaigns for your clients in KES. Automatically builds their Click-to-WhatsApp funnel link and a ready-to-shoot 4-beat Kenyan video ad script.</p>
        <form id="hq-ads-form" novalidate style="margin-top: 14px;">
          <div class="grid-cards">
            <div class="field">
              <label for="ads-client-name">Client Business Name</label>
              <input id="ads-client-name" name="clientName" type="text" required placeholder="e.g. Savannah Grill / City Pharmacy" />
            </div>
            <div class="field">
              <label for="ads-tenant-select">Link to Existing Client System (Optional)</label>
              <select id="ads-tenant-select" name="tenantId">
                <option value="">— Standalone Ads Client —</option>
              </select>
            </div>
            <div class="field">
              <label for="ads-platform">Ad Platform</label>
              <select id="ads-platform" name="adPlatform">
                <option value="meta_ig_fb">Instagram &amp; Facebook → WhatsApp</option>
                <option value="tiktok_ads">TikTok 9:16 Vertical Video Ads</option>
                <option value="google_search_maps">Google Search &amp; Maps Ads</option>
                <option value="whatsapp_click_to_chat">WhatsApp Click-to-Chat Retargeting</option>
              </select>
            </div>
            <div class="field">
              <label for="ads-offer">Hero Offer &amp; Price (KES)</label>
              <input id="ads-offer" name="offerHeadline" type="text" required placeholder="e.g. Weekend Family Platter + Free Delivery — KES 2,800" />
            </div>
            <div class="field">
              <label for="ads-budget">Client Monthly Ad Spend (KES)</label>
              <input id="ads-budget" name="adBudgetKes" type="number" min="0" step="1000" value="30000" required />
            </div>
            <div class="field">
              <label for="ads-retainer">Your Monthly Ads Retainer Fee (KES)</label>
              <input id="ads-retainer" name="managementRetainerKes" type="number" min="0" step="1000" value="25000" required />
            </div>
            <div class="field">
              <label for="ads-phone">Client WhatsApp Sales Number (Auto-Builds Funnel Link)</label>
              <input id="ads-phone" name="whatsappPhone" type="tel" placeholder="0712 345 678" />
            </div>
            <div class="field" style="justify-content: flex-end;">
              <button type="submit" class="btn btn-primary">Launch Ad Campaign &amp; Generate Video Script</button>
            </div>
          </div>
        </form>
        <div id="hq-ads-mount" class="status-banner" role="status" style="margin-top: 14px;">
          Sign in above to manage active client ad campaigns, copy generated 9:16 video scripts, and track attributed KES sales.
        </div>
      </section>

      <section class="card" aria-labelledby="hq-crm-heading" data-hq-panel="crm_leads_and_pilots" style="margin-top: 22px;">
        <h2 id="hq-crm-heading">3. Inbound Website Leads &amp; Paid Onboarding Pilots</h2>
        <div id="hq-crm-mount" class="status-banner" role="status">
          Sign in above to view every inquiry submitted on 7starlabs.com and send 1-tap M-Pesa retainer prompts.
        </div>
      </section>

      <section class="card" aria-labelledby="hq-prov-heading" data-hq-panel="multi_product_tenant_provisioning" style="margin-top: 22px;">
        <h2 id="hq-prov-heading">4. Client Businesses — 1-Click Launch &amp; Direct Workspace Access</h2>
        <p class="muted">Launch a new client business on their own dedicated subdomain across any industry, or jump straight into any existing client's Business Hub (/pos) or WhatsApp automations.</p>
        <div id="hq-tenants-mount" class="status-banner" role="status" style="margin-bottom: 18px;">
          Sign in above to open any client's live Business Hub (/pos), customer storefront, or trigger their WhatsApp automations.
        </div>
        <h3>Launch a New Client Business</h3>
        <form id="hq-provision-form" novalidate>
          <div class="grid-cards">
            <div class="field">
              <label for="prov-display">Business Name</label>
              <input id="prov-display" name="businessDisplayName" type="text" required placeholder="Savannah Sky Lounge / City Meds Pharmacy" />
            </div>
            <div class="field">
              <label for="prov-industry">Business Industry Mode</label>
              <select id="prov-industry" name="industryMode">
                <option value="hospitality">Hospitality (Lounge, Restaurant, Bar &amp; Café)</option>
                <option value="retail_pharmacy">Retail, Supermarket, Boutique &amp; Pharmacy</option>
                <option value="salon_clinic">Salon, Barbershop, Spa &amp; Medical / Dental Clinic</option>
                <option value="fleet_property">Car Hire, Safari Tours &amp; Real Estate / BnB</option>
              </select>
            </div>
            <div class="field">
              <label for="prov-slug">Subdomain Name (e.g. savannah → savannah.7starlabs.com)</label>
              <input id="prov-slug" name="tenantSlug" type="text" required placeholder="savannah" />
            </div>
            <div class="field">
              <label for="prov-location">City / Area</label>
              <input id="prov-location" name="location" type="text" required placeholder="Westlands, Nairobi" />
            </div>
            <div class="field">
              <label for="prov-tier">Monthly Plan Tier</label>
              <select id="prov-tier" name="planTier">
                <option value="starter">Starter — KES 15,000 / mo (${PLAN_TIER_QUOTAS.starter.maxAiTurnsPerMin} RPM)</option>
                <option value="growth" selected>Growth — KES 30,000 / mo (${PLAN_TIER_QUOTAS.growth.maxAiTurnsPerMin} RPM)</option>
                <option value="enterprise">Enterprise — KES 65,000 / mo (${PLAN_TIER_QUOTAS.enterprise.maxAiTurnsPerMin} RPM)</option>
              </select>
            </div>
            <div class="field">
              <label for="prov-owner-name">Business Owner Full Name</label>
              <input id="prov-owner-name" name="ownerFullName" type="text" required placeholder="Alex Kamau" />
            </div>
            <div class="field">
              <label for="prov-owner-phone">Business Owner M-Pesa / WhatsApp Phone</label>
              <input id="prov-owner-phone" name="ownerPhone" type="tel" required placeholder="0712 345 678" />
            </div>
            <div class="field">
              <label for="prov-owner-pass">Initial Owner Password (12+ chars)</label>
              <input id="prov-owner-pass" name="ownerPassword" type="password" required minlength="12" placeholder="Strong initial password" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary">Launch Client Workspace &amp; Subdomain</button>
        </form>
      </section>

      <section class="card" aria-labelledby="hq-billing-heading" data-hq-panel="client_subscriptions_and_retainers" style="margin-top: 22px;">
        <h2 id="hq-billing-heading">5. Send Client Retainer Payment Prompt (KES)</h2>
        <form id="hq-invoice-checkout-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="hq-inv-id">Pilot Reference (PLT-...) or Invoice Reference</label>
            <input id="hq-inv-id" name="invoiceId" type="text" required placeholder="PLT-261210-1234" />
          </div>
          <div class="field">
            <label for="hq-inv-rail">Payment Method</label>
            <select id="hq-inv-rail" name="paymentMethod">
              <option value="mpesa_stk">M-Pesa STK Prompt (KES)</option>
              <option value="stripe_card">Visa / Mastercard Checkout (KES)</option>
              <option value="paypal_order">PayPal Checkout</option>
            </select>
          </div>
          <div class="field">
            <label for="hq-inv-currency">Currency</label>
            <select id="hq-inv-currency" name="currency">
              <option value="KES">KES (Kenyan Shillings)</option>
            </select>
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Send Retainer Payment Prompt</button>
          </div>
        </form>
      </section>

      <section class="card" aria-labelledby="hq-vault-heading" data-hq-panel="credential_vault_and_quotas" style="margin-top: 22px;">
        <h2 id="hq-vault-heading">6. Connect Client WhatsApp &amp; Payment Keys</h2>
        <form id="hq-vault-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="vlt-tenant">Client Workspace ID</label>
            <input id="vlt-tenant" name="tenantId" type="text" required placeholder="Select a client above or paste ID" />
          </div>
          <div class="field">
            <label for="vlt-product">Service Type</label>
            <select id="vlt-product" name="productSlug">
              ${joinSafeHtml(
                products.map((p) => safeHtml`<option value="${p.slug}">${p.displayName}</option>`)
              )}
            </select>
          </div>
          <div class="field">
            <label for="vlt-kind">Connection Key Type</label>
            <select id="vlt-kind" name="secretKind">
              ${joinSafeHtml(
                secretKinds.map((k) => safeHtml`<option value="${k}">${k}</option>`)
              )}
            </select>
          </div>
          <div class="field">
            <label for="vlt-secret">Key / Token Value (Saved Encrypted)</label>
            <input id="vlt-secret" name="plaintextSecret" type="password" autocomplete="off" required minlength="8" />
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Save Client Key</button>
          </div>
        </form>
      </section>

      <section class="card" aria-labelledby="hq-dr-heading" data-hq-panel="dr_and_cluster_telemetry" style="margin-top: 22px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="hq-dr-heading" style="margin:0;">7. Platform Uptime &amp; Cloud Backup Status</h2>
          <button type="button" class="btn btn-secondary" id="hq-watchdog-btn" disabled>Run Health Check Now</button>
        </div>
        <div id="hq-dr-mount" class="status-banner" role="status">
          Sign in above to check live platform uptime and automated cloud backup status.
        </div>
      </section>
    </main>
  </div>
  <script type="module" src="${scriptSrc}"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
