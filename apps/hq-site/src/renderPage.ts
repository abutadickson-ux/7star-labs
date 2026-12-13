import {
  PRODUCT_CATALOG,
  type ProductDefinition,
} from '@7star/contracts';
import {
  buildEditorialLinenCriticalCss,
  joinSafeHtml,
  renderToHtmlString,
  safeHtml,
  type AsyncViewState,
  type SafeHtmlFragment,
} from '@7star/ui';
import { computeEnterpriseRoiProjection } from './roiCalculator.ts';

export interface HqSiteRenderProps {
  readonly apiOrigin?: string | undefined;
  readonly leadSubmissionState?: AsyncViewState<{ readonly companyName: string }> | undefined;
}

function renderProductCard(product: ProductDefinition): SafeHtmlFragment {
  return safeHtml`
    <article class="card" data-product-slug="${product.slug}">
      <span class="pill pill-gold">${product.category.replace(/_/g, ' ').toUpperCase()}</span>
      <h3>${product.displayName}</h3>
      <p class="muted">
        Setup Pilot: <strong>KES ${product.defaultSetupFeeKes.toLocaleString('en-US')}</strong>
      </p>
      <ul>
        <li>Starter: KES ${product.monthlyRetainerByTierKes.starter.toLocaleString('en-US')} / mo</li>
        <li>Growth: KES ${product.monthlyRetainerByTierKes.growth.toLocaleString('en-US')} / mo</li>
        <li>Enterprise: KES ${product.monthlyRetainerByTierKes.enterprise.toLocaleString('en-US')} / mo</li>
      </ul>
    </article>
  `;
}

function renderLeadBanner(
  state: AsyncViewState<{ readonly companyName: string }> | undefined
): SafeHtmlFragment {
  if (!state || state.status === 'idle') return safeHtml``;
  if (state.status === 'loading') {
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Submitting your pilot request securely...</div>`;
  }
  if (state.status === 'error') {
    return safeHtml`<div class="status-banner" role="alert"><strong>${state.code}:</strong> ${state.message}</div>`;
  }
  if (state.status === 'success') {
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Pilot request confirmed for <strong>${state.data.companyName}</strong>. A 7Star Labs solutions architect will provision your dedicated subdomain.</div>`;
  }
  return safeHtml`<div class="status-banner" role="status">${state.message}</div>`;
}

/**
 * Renders the complete, zero-client-brand-bleed corporate flagship HTML for `7starlabs.com`.
 */
export function renderHqFlagshipDocument(props?: HqSiteRenderProps): string {
  const products = Object.values(PRODUCT_CATALOG);
  const sampleRoi = computeEnterpriseRoiProjection({
    productSlug: 'hospitality_os',
    planTier: 'growth',
    monthlyGrossVolumeKes: 4_500_000,
    currentLeakagePercent: 8,
    monthlyWhatsAppInquiries: 900,
  });

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="description" content="7Star Labs — Enterprise Multi-Product AI, Pay-First Financial Guardrails, and Autonomous Operations Platforms." />
  <title>7Star Labs — Enterprise AI &amp; Pay-First Operations Platforms</title>
  <style>${buildEditorialLinenCriticalCss()}</style>
</head>
<body data-api-origin="${props?.apiOrigin ?? 'https://api.7starlabs.com'}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>7STAR LABS</span>
        <span class="pill pill-emerald">ENTERPRISE AI STUDIO</span>
      </div>
      <nav aria-label="Primary navigation" class="nav-tabs">
        <a class="btn btn-secondary" href="#products">Products</a>
        <a class="btn btn-secondary" href="#architecture">Zero-Trust Stack</a>
        <a class="btn btn-secondary" href="#roi-calculator">ROI Calculator</a>
        <a class="btn btn-primary" href="#pilot-intake">Launch Pilot</a>
      </nav>
    </header>

    <main id="main-content">
      <section class="card" aria-labelledby="hero-heading">
        <span class="pill pill-gold">7STAR LABS · NAIROBI</span>
        <h1 id="hero-heading">24/7 AI Sales, Loyalty &amp; Verified Payment Automation</h1>
        <p class="muted">
          We build business software that captures orders, answers customers around the clock,
          and verifies M-Pesa, Visa/Mastercard, and PayPal payments automatically before fulfillment.
        </p>
        <div class="rail-grid">
          <div class="pill pill-emerald">M-Pesa STK &amp; Till</div>
          <div class="pill pill-emerald">Visa &amp; Mastercard</div>
          <div class="pill pill-emerald">PayPal Global</div>
          <div class="pill pill-emerald">Dedicated Business Subdomains</div>
        </div>
      </section>

      <section id="products" aria-labelledby="products-heading" style="margin-top: 24px;">
        <h2 id="products-heading">7Star Labs Product Portfolio</h2>
        <div class="grid-cards">
          ${joinSafeHtml(products.map((p) => renderProductCard(p)))}
        </div>
      </section>

      <section id="architecture" class="card" aria-labelledby="arch-heading" style="margin-top: 24px;">
        <h2 id="arch-heading">Built for Reliability &amp; Financial Control</h2>
        <div class="grid-cards">
          <div>
            <h3>Verified Payments First</h3>
            <p class="muted">Orders and subscriptions confirm automatically only after full settlement is verified.</p>
          </div>
          <div>
            <h3>Isolated Client Workspaces</h3>
            <p class="muted">Every business operates on its own dedicated subdomain with isolated customer data and encrypted backups.</p>
          </div>
          <div>
            <h3>Scam &amp; Fake-SMS Protection</h3>
            <p class="muted">Automatically blocks fake payment messages and unauthorized requests before staff ever see them.</p>
          </div>
        </div>
      </section>

      <section id="roi-calculator" class="card" aria-labelledby="roi-heading" style="margin-top: 24px;">
        <h2 id="roi-heading">Pay-First Leakage &amp; AI Conversion ROI Calculator</h2>
        <form id="hq-roi-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="roi-product">7Star Product Vertical</label>
            <select id="roi-product" name="productSlug">
              ${joinSafeHtml(
                products.map(
                  (p) => safeHtml`<option value="${p.slug}">${p.displayName}</option>`
                )
              )}
            </select>
          </div>
          <div class="field">
            <label for="roi-tier">Plan Tier</label>
            <select id="roi-tier" name="planTier">
              <option value="starter">Starter</option>
              <option value="growth" selected>Growth</option>
              <option value="enterprise">Enterprise</option>
            </select>
          </div>
          <div class="field">
            <label for="roi-volume">Monthly Gross Volume (KES)</label>
            <input id="roi-volume" name="monthlyGrossVolumeKes" type="number" min="50000" step="50000" value="4500000" />
          </div>
          <div class="field">
            <label for="roi-leakage">Estimated Revenue Leakage (%)</label>
            <input id="roi-leakage" name="currentLeakagePercent" type="number" min="0" max="35" step="1" value="8" />
          </div>
          <div class="field">
            <label for="roi-inquiries">Monthly WhatsApp Inquiries</label>
            <input id="roi-inquiries" name="monthlyWhatsAppInquiries" type="number" min="0" step="50" value="900" />
          </div>
        </form>
        <div id="hq-roi-output" class="grid-cards" aria-live="polite" style="margin-top: 12px;">
          <div class="status-banner">
            <span class="muted">Projected Net Monthly Gain</span>
            <div class="metric-value" data-roi-net>KES ${sampleRoi.netMonthlyGainKes.toLocaleString('en-US')}</div>
            <span class="muted">Estimated Payback: <strong data-roi-payback>${sampleRoi.paybackDays} days</strong></span>
          </div>
        </div>
      </section>

      <section id="pilot-intake" class="card" aria-labelledby="pilot-heading" style="margin-top: 24px;">
        <h2 id="pilot-heading">Request Dedicated Enterprise Pilot</h2>
        <div id="hq-lead-status">${renderLeadBanner(props?.leadSubmissionState)}</div>
        <form id="hq-lead-form" novalidate>
          <div class="grid-cards">
            <div class="field">
              <label for="lead-company">Company Legal or Trading Name</label>
              <input id="lead-company" name="companyName" type="text" required minlength="2" maxlength="120" placeholder="Savannah Sky Hospitality Ltd" />
            </div>
            <div class="field">
              <label for="lead-contact">Decision-Maker Full Name</label>
              <input id="lead-contact" name="contactName" type="text" required minlength="2" maxlength="100" placeholder="Alex Kamau" />
            </div>
            <div class="field">
              <label for="lead-phone">WhatsApp / Mobile Phone</label>
              <input id="lead-phone" name="contactPhone" type="tel" required placeholder="0712 345 678" />
            </div>
            <div class="field">
              <label for="lead-email">Corporate Email (Optional)</label>
              <input id="lead-email" name="contactEmail" type="email" placeholder="ops@savannahsky.co.ke" />
            </div>
            <div class="field">
              <label for="lead-product">Target Product</label>
              <select id="lead-product" name="interestedProduct">
                ${joinSafeHtml(
                  products.map(
                    (p) => safeHtml`<option value="${p.slug}">${p.displayName}</option>`
                  )
                )}
              </select>
            </div>
            <div class="field">
              <label for="lead-tier">Target Plan Tier</label>
              <select id="lead-tier" name="targetTier">
                <option value="starter">Starter</option>
                <option value="growth" selected>Growth</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="lead-notes">Deployment Notes &amp; Payment Rails Needed</label>
            <textarea id="lead-notes" name="notes" rows="3" maxlength="1000" placeholder="Number of branches, M-Pesa / Visa Stripe / PayPal needs..."></textarea>
          </div>
          <button type="submit" class="btn btn-primary" id="lead-submit-btn">Request Pilot Architecture</button>
        </form>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
