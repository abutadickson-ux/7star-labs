import { PRODUCT_CATALOG } from '@7star/contracts';
import {
  buildSevenStarCriticalCss,
  renderToHtmlString,
  safeHtml,
} from '@7star/ui';

export const KADI_PRODUCT_META = PRODUCT_CATALOG.kadi_loyalty;
export * from './contracts.ts';
export * from './workerApi.ts';
export * from './worker.ts';

export function renderKadiLoyaltyPortalDocument(options?: { readonly apiOrigin?: string | undefined }): string {
  const apiOrigin = options?.apiOrigin ?? 'https://api.7starlabs.com';
  const meta = KADI_PRODUCT_META;

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${meta.displayName} — 7Star Labs Command Console</title>
  <style>${buildSevenStarCriticalCss('#10B981')}</style>
</head>
<body data-api-origin="${apiOrigin}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>KADI LOYALTY OS</span>
        <span class="pill pill-emerald">GOOGLE WALLET &amp; VIP TIERS</span>
      </div>
      <div class="nav-tabs" role="navigation" aria-label="7Star Labs Suite">
        <a class="btn btn-secondary" href="https://hq.7starlabs.com/">7Star HQ</a>
        <a class="btn btn-secondary" href="https://app.7starlabs.com/os/">Hospitality OS</a>
        <a class="btn btn-secondary" href="https://marketing.7starlabs.com/">Marketing OS</a>
        <a class="btn btn-secondary" href="https://studio.7starlabs.com/">Media Studio</a>
      </div>
    </header>

    <main id="main-content">
      <h1>${meta.displayName}</h1>
      <div id="kadi-alert" class="status-banner" role="status" aria-live="polite">
        RS256 Google Wallet VIP Pass Engine &amp; Automated Stamp-to-Tier Loyalty active.
      </div>

      <section class="card" aria-labelledby="kadi-auth-heading" style="margin-bottom: 20px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="kadi-auth-heading" style="margin:0;">Operator Sign-In &amp; 2FA Verification</h2>
          <a class="btn btn-secondary" href="https://app.7starlabs.com/os/?action=forgot" target="_blank" rel="noopener">Forgot / Reset Password</a>
        </div>
        <form id="kadi-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="kadi-tenant">Workspace / Venue Code</label>
            <input id="kadi-tenant" name="tenantSlug" type="text" required placeholder="Enter workspace slug" />
          </div>
          <div class="field">
            <label for="kadi-user">Username</label>
            <input id="kadi-user" name="username" type="text" autocomplete="username" required value="7star_founder" />
          </div>
          <div class="field">
            <label for="kadi-pass">Password</label>
            <div style="display:flex;gap:8px;">
              <input id="kadi-pass" name="password" type="password" autocomplete="current-password" required style="flex:1;" />
              <button type="button" id="kadi-toggle-pass" class="btn btn-secondary" aria-label="Show or hide password">Show</button>
            </div>
          </div>
          <div class="field">
            <label for="kadi-totp">6-Digit 2FA Code (If Prompted)</label>
            <input id="kadi-totp" name="totpCode" type="text" inputmode="numeric" placeholder="Optional" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Sign In to Kadi OS</button>
          </div>
        </form>
      </section>

      <section class="card" aria-labelledby="kadi-enroll-heading" style="margin-bottom: 20px;">
        <h2 id="kadi-enroll-heading">1-Tap VIP Member Enrollment &amp; Google Wallet Pass Issuance</h2>
        <form id="kadi-enroll-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="kadi-enr-tenant">Target Merchant Workspace Slug</label>
            <input id="kadi-enr-tenant" name="tenantSlug" type="text" required placeholder="e.g. savannah_sky" />
          </div>
          <div class="field">
            <label for="kadi-enr-name">Member Full Name</label>
            <input id="kadi-enr-name" name="fullName" type="text" required placeholder="Amani Wanjiku" />
          </div>
          <div class="field">
            <label for="kadi-enr-phone">WhatsApp Phone (E.164 / 07...)</label>
            <input id="kadi-enr-phone" name="phone" type="tel" required placeholder="0722000111" />
          </div>
          <div class="field">
            <label for="kadi-enr-dob">Birthday (YYYY-MM-DD for VIP Perks)</label>
            <input id="kadi-enr-dob" name="birthDate" type="text" placeholder="1995-08-14" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Issue Living VIP Card</button>
          </div>
        </form>
        <div id="kadi-enroll-result" class="status-banner" role="status" style="margin-top:14px;">
          Issued VIP card code and RS256 Google Wallet save link will appear here.
        </div>
      </section>

      <section class="card" aria-labelledby="kadi-lookup-heading">
        <h2 id="kadi-lookup-heading">Live VIP Card Balance, Tier &amp; Wallet Inspector</h2>
        <form id="kadi-lookup-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="kadi-lkp-tenant">Merchant Workspace Slug</label>
            <input id="kadi-lkp-tenant" name="tenantSlug" type="text" required placeholder="e.g. savannah_sky" />
          </div>
          <div class="field">
            <label for="kadi-lkp-code">VIP Card Code</label>
            <input id="kadi-lkp-code" name="cardCode" type="text" required placeholder="VIP-XXXXXX" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-secondary">Inspect Live VIP Card</button>
          </div>
        </form>
        <div id="kadi-lookup-result" class="status-banner" role="status" style="margin-top:14px;">
          Enter any active card code to inspect live points, stamps, spend tier, and Google Wallet JWT link.
        </div>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
