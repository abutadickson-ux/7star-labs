import { PRODUCT_CATALOG } from '@7star/contracts';
import {
  buildSevenStarCriticalCss,
  renderToHtmlString,
  safeHtml,
} from '@7star/ui';

export const MARKETING_OS_PRODUCT_META = PRODUCT_CATALOG.marketing_os;

export function renderMarketingOsPortalDocument(options?: { readonly apiOrigin?: string | undefined }): string {
  const apiOrigin = options?.apiOrigin ?? 'https://api.7starlabs.com';
  const meta = MARKETING_OS_PRODUCT_META;

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${meta.displayName} — 7Star Labs Command Console</title>
  <style>${buildSevenStarCriticalCss('#38BDF8')}</style>
</head>
<body data-api-origin="${apiOrigin}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>7STAR MARKETING OS</span>
        <span class="pill pill-emerald">META TEMPLATES &amp; VIP RETENTION</span>
      </div>
      <div class="nav-tabs" role="navigation" aria-label="7Star Labs Suite">
        <a class="btn btn-secondary" href="https://hq.7starlabs.com/">7Star HQ</a>
        <a class="btn btn-secondary" href="https://app.7starlabs.com/os/">Hospitality OS</a>
        <a class="btn btn-secondary" href="https://kadi.7starlabs.com/">Kadi Loyalty</a>
        <a class="btn btn-secondary" href="https://studio.7starlabs.com/">Media Studio</a>
      </div>
    </header>

    <main id="main-content">
      <h1>${meta.displayName}</h1>
      <div id="mkt-alert" class="status-banner" role="status" aria-live="polite">
        Opt-In Segmented WhatsApp Campaigns, Birthday VIP Perks &amp; 30-Day Win-Back Automations active.
      </div>

      <section class="card" aria-labelledby="mkt-auth-heading" style="margin-bottom: 20px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="mkt-auth-heading" style="margin:0;">Operator Sign-In &amp; 2FA Verification</h2>
          <a class="btn btn-secondary" href="https://app.7starlabs.com/os/?action=forgot" target="_blank" rel="noopener">Forgot / Reset Password</a>
        </div>
        <form id="mkt-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="mkt-tenant">Workspace / Venue Code</label>
            <input id="mkt-tenant" name="tenantSlug" type="text" required placeholder="Enter workspace slug" />
          </div>
          <div class="field">
            <label for="mkt-user">Username</label>
            <input id="mkt-user" name="username" type="text" autocomplete="username" required value="7star_founder" />
          </div>
          <div class="field">
            <label for="mkt-pass">Password</label>
            <div style="display:flex;gap:8px;">
              <input id="mkt-pass" name="password" type="password" autocomplete="current-password" required style="flex:1;" />
              <button type="button" id="mkt-toggle-pass" class="btn btn-secondary" aria-label="Show or hide password">Show</button>
            </div>
          </div>
          <div class="field">
            <label for="mkt-totp">6-Digit 2FA Code (If Prompted)</label>
            <input id="mkt-totp" name="totpCode" type="text" inputmode="numeric" placeholder="Optional" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Sign In &amp; Sync Campaigns</button>
          </div>
        </form>
      </section>

      <section class="card" aria-labelledby="mkt-auto-heading" style="margin-bottom: 20px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="mkt-auto-heading" style="margin:0;">Autonomous VIP Birthday &amp; Win-Back Engines</h2>
          <button type="button" id="mkt-run-auto-btn" class="btn btn-primary" disabled>Run Due Automations Now</button>
        </div>
        <div id="mkt-automations-mount" class="status-banner" role="status">
          Sign in above to inspect live automation rules and opted-in audience counts.
        </div>
      </section>

      <section class="card" aria-labelledby="mkt-camp-heading">
        <h2 id="mkt-camp-heading">Approved Meta WhatsApp Templates &amp; Broadcast Campaigns</h2>
        <div id="mkt-campaigns-mount" class="status-banner" role="status">
          Sign in above to inspect Meta-approved templates and active broadcast dispatches (STOP opt-out strictly enforced).
        </div>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
