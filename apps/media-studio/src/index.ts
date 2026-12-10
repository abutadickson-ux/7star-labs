import { PRODUCT_CATALOG } from '@7star/contracts';
import {
  buildSevenStarCriticalCss,
  renderToHtmlString,
  safeHtml,
} from '@7star/ui';

export const MEDIA_STUDIO_PRODUCT_META = PRODUCT_CATALOG.media_studio;

export function renderMediaStudioPortalDocument(options?: { readonly apiOrigin?: string | undefined }): string {
  const apiOrigin = options?.apiOrigin ?? 'https://api.7starlabs.com';
  const meta = MEDIA_STUDIO_PRODUCT_META;

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${meta.displayName} — 7Star Labs Command Console</title>
  <style>${buildSevenStarCriticalCss('#F4B860')}</style>
</head>
<body data-api-origin="${apiOrigin}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>7STAR HOOKFORGE STUDIO</span>
        <span class="pill pill-gold">9:16 REELS &amp; AI STORYBOARDS</span>
      </div>
      <div class="nav-tabs" role="navigation" aria-label="7Star Labs Suite">
        <a class="btn btn-secondary" href="https://hq.7starlabs.com/">7Star HQ</a>
        <a class="btn btn-secondary" href="https://app.7starlabs.com/os/">Hospitality OS</a>
        <a class="btn btn-secondary" href="https://kadi.7starlabs.com/">Kadi Loyalty</a>
        <a class="btn btn-secondary" href="https://marketing.7starlabs.com/">Marketing OS</a>
      </div>
    </header>

    <main id="main-content">
      <h1>${meta.displayName}</h1>
      <div id="studio-alert" class="status-banner" role="status" aria-live="polite">
        High-Conversion East African Vertical Video Hook &amp; Direct WhatsApp Pay-First Storyboard Engine ready.
      </div>

      <section class="card" aria-labelledby="studio-auth-heading" style="margin-bottom: 20px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="studio-auth-heading" style="margin:0;">Producer Sign-In &amp; 2FA Verification</h2>
          <a class="btn btn-secondary" href="https://app.7starlabs.com/os/?action=forgot" target="_blank" rel="noopener">Forgot / Reset Password</a>
        </div>
        <form id="studio-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="studio-tenant">Workspace Code</label>
            <input id="studio-tenant" name="tenantSlug" type="text" required placeholder="Enter workspace slug" />
          </div>
          <div class="field">
            <label for="studio-user">Username</label>
            <input id="studio-user" name="username" type="text" autocomplete="username" required value="7star_founder" />
          </div>
          <div class="field">
            <label for="studio-pass">Password</label>
            <div style="display:flex;gap:8px;">
              <input id="studio-pass" name="password" type="password" autocomplete="current-password" required style="flex:1;" />
              <button type="button" id="studio-toggle-pass" class="btn btn-secondary" aria-label="Show or hide password">Show</button>
            </div>
          </div>
          <div class="field">
            <label for="studio-totp">6-Digit 2FA Code (If Prompted)</label>
            <input id="studio-totp" name="totpCode" type="text" inputmode="numeric" placeholder="Optional" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Authenticate Studio</button>
          </div>
        </form>
      </section>

      <section class="card" aria-labelledby="studio-gen-heading">
        <h2 id="studio-gen-heading">Hookforge 30-Second Viral Reel &amp; Shot-List Architect</h2>
        <form id="studio-brief-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="studio-brand">Client / Brand Name</label>
            <input id="studio-brand" name="brandName" type="text" required placeholder="Savannah Sky Rooftop" />
          </div>
          <div class="field">
            <label for="studio-offer">Hero Offer &amp; Price (KES / USD)</label>
            <input id="studio-offer" name="offer" type="text" required placeholder="VIP Friday Platter &amp; Table Reserve — KES 4,500" />
          </div>
          <div class="field">
            <label for="studio-tone">Language &amp; Cultural Hook Tone</label>
            <select id="studio-tone" name="tone">
              <option value="nairobi_exec">Nairobi Executive English + Subtle Sheng</option>
              <option value="coastal_lux">Coastal Luxury Swahili + English</option>
              <option value="international_vip">International Diaspora &amp; Tourist VIP</option>
            </select>
          </div>
          <div class="field">
            <label for="studio-cta">Direct WhatsApp / QR Pay-First Destination</label>
            <input id="studio-cta" name="ctaUrl" type="url" required placeholder="https://7starlabs.com/pilot/" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Generate 4-Beat Production Script</button>
          </div>
        </form>
        <div id="studio-output" class="status-banner" role="status" style="margin-top:16px;white-space:pre-line;">
          Fill the brief above to generate a camera-ready 4-beat 9:16 storyboard with direct WhatsApp M-Pesa/Visa conversion cues.
        </div>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
