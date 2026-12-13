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
        Onboarding Setup: <strong>KES ${product.defaultSetupFeeKes.toLocaleString('en-US')}</strong>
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
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Sending your inquiry...</div>`;
  }
  if (state.status === 'error') {
    return safeHtml`<div class="status-banner" role="alert"><strong>${state.code}:</strong> ${state.message}</div>`;
  }
  if (state.status === 'success') {
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Request received for <strong>${state.data.companyName}</strong>. Our team will message you on WhatsApp shortly.</div>`;
  }
  return safeHtml`<div class="status-banner" role="status">${state.message}</div>`;
}

/**
 * Renders the unified, plain-business-language corporate flagship HTML for `7starlabs.com`
 * uniting Paid Ads Services, 24/7 Business Automation, and the 7Star Master Business System.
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
  <meta name="description" content="7Star Labs — Paid Ads That Bring Customers, 24/7 WhatsApp AI Automation, and One Master Business System in KES." />
  <title>7Star Labs — Business Ads, 24/7 Automation &amp; Master Business System</title>
  <style>${buildEditorialLinenCriticalCss()}</style>
</head>
<body data-api-origin="${props?.apiOrigin ?? 'https://api.7starlabs.com'}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>7STAR LABS</span>
        <span class="pill pill-emerald">ADS • AUTOMATION • MASTER SYSTEM</span>
      </div>
      <nav aria-label="Primary navigation" class="nav-tabs">
        <a class="btn btn-secondary" href="#pillars">3-in-1 Growth Engine</a>
        <a class="btn btn-secondary" href="#products">Pricing (KES)</a>
        <a class="btn btn-secondary" href="#roi-calculator">Profit Calculator</a>
        <a class="btn btn-primary" href="#pilot-intake">Get Started</a>
        <a class="btn btn-secondary" href="/command/">Founder Hub</a>
      </nav>
    </header>

    <main id="main-content">
      <section class="card" aria-labelledby="hero-heading">
        <span class="pill pill-gold">7STAR LABS · KENYA</span>
        <h1 id="hero-heading">We Bring You Customers With Ads, Close Sales 24/7 on WhatsApp, and Run Your Whole Business in One System</h1>
        <p class="muted">
          Stop paying for ads that do not convert and juggling separate POS, accounting, and loyalty tools.
          7Star Labs combines customer-getting ads, instant WhatsApp AI sales &amp; bookings, and one complete
          Kenyan Shilling (KES) Master Business System for Hospitality, Retail &amp; Pharmacies, Salons &amp; Clinics, and Car Hire &amp; Property.
        </p>
        <div class="rail-grid">
          <div class="pill pill-emerald">M-Pesa STK &amp; Till</div>
          <div class="pill pill-emerald">Visa &amp; Mastercard</div>
          <div class="pill pill-emerald">PayPal Global</div>
          <div class="pill pill-emerald">Dedicated Business Subdomains</div>
        </div>
      </section>

      <section id="pillars" class="card" aria-labelledby="pillars-heading" style="margin-top: 24px;">
        <h2 id="pillars-heading">One Connected System From Ad Click to Verified Profit</h2>
        <div class="grid-cards">
          <div>
            <span class="pill pill-rose">1. CUSTOMER ACQUISITION</span>
            <h3 style="margin-top:8px;">Paid Ads &amp; Video Hooks</h3>
            <p class="muted">Done-for-you Instagram, Facebook, TikTok, and Google Ads with high-converting Kenyan video hooks that send ready buyers straight into your WhatsApp.</p>
          </div>
          <div>
            <span class="pill pill-gold">2. 24/7 CONVERSION &amp; RETENTION</span>
            <h3 style="margin-top:8px;">WhatsApp AI &amp; Digital Loyalty</h3>
            <p class="muted">Your AI assistant answers instantly day and night, books appointments, collects payment before dispatch, and brings customers back with digital loyalty rewards.</p>
          </div>
          <div>
            <span class="pill pill-emerald">3. COMPLETE OPERATIONS</span>
            <h3 style="margin-top:8px;">7Star Master Business System</h3>
            <p class="muted">Replaces traditional POS, spreadsheets, and complex ERPs—manage counter &amp; online orders, barcode stock, client quotes &amp; invoices, branches, payroll, and KRA tax in KES.</p>
          </div>
        </div>
      </section>

      <section id="superpowers" class="card" aria-labelledby="superpowers-heading" style="margin-top: 24px;">
        <span class="pill pill-emerald">MORE REVENUE • INSTANT PHONE VISIBILITY</span>
        <h2 id="superpowers-heading" style="margin-top: 8px;">Why Businesses Feel Immediate Growth With 7Star</h2>
        <p class="muted">Traditional accounting and ERP software only records expenses after the fact. 7Star actively brings you paying customers and puts live KES visibility in your pocket:</p>
        <div class="grid-cards" style="margin-top: 14px;">
          <div>
            <span class="pill pill-gold">SUPERPOWER 1</span>
            <h3 style="margin-top:8px;">Live Extra Revenue Scoreboard</h3>
            <p class="muted">Open your phone and see the exact extra KES made from ads, 24/7 WhatsApp self-orders, repeat loyalty visits, and 16% KRA input tax savings compared against your plan cost.</p>
          </div>
          <div>
            <span class="pill pill-rose">SUPERPOWER 2</span>
            <h3 style="margin-top:8px;">Ad Shilling &rarr; M-Pesa Shilling Proof</h3>
            <p class="muted">No more guessing if marketing worked. Every Instagram, TikTok, or Flash Offer click is tracked automatically through to verified M-Pesa or Card settlement.</p>
          </div>
          <div>
            <span class="pill pill-emerald">SUPERPOWER 3</span>
            <h3 style="margin-top:8px;">8:00 AM Owner WhatsApp Money Brief</h3>
            <p class="muted">Receive a daily morning WhatsApp summary of verified cash in, stock alerts, and overdue client invoices—and act in one word (BOOST, RESTOCK, or REMIND).</p>
          </div>
          <div>
            <span class="pill pill-gold">SUPERPOWER 4</span>
            <h3 style="margin-top:8px;">Google 5-Star Growth &amp; Slow-Day Booster</h3>
            <p class="muted">Happy 4–5 star buyers are guided straight to your Google Maps listing, 1–3 star issues come privately to you first, and slow afternoons turn around with a 1-tap 3-hour VIP Flash Offer.</p>
          </div>
        </div>
      </section>

      <section id="products" aria-labelledby="products-heading" style="margin-top: 24px;">
        <h2 id="products-heading">7Star Labs Solutions &amp; Transparent KES Packages</h2>
        <div class="grid-cards">
          ${joinSafeHtml(products.map((p) => renderProductCard(p)))}
        </div>
      </section>

      <section id="roi-calculator" class="card" aria-labelledby="roi-heading" style="margin-top: 24px;">
        <h2 id="roi-heading">Monthly Profit &amp; Growth Estimator (KES)</h2>
        <form id="hq-roi-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="roi-product">Solution Package</label>
            <select id="roi-product" name="productSlug">
              ${joinSafeHtml(
                products.map(
                  (p) => safeHtml`<option value="${p.slug}">${p.displayName}</option>`
                )
              )}
            </select>
          </div>
          <div class="field">
            <label for="roi-tier">Business Size Tier</label>
            <select id="roi-tier" name="planTier">
              <option value="starter">Starter</option>
              <option value="growth" selected>Growth</option>
              <option value="enterprise">Enterprise</option>
            </select>
          </div>
          <div class="field">
            <label for="roi-volume">Current Monthly Sales (KES)</label>
            <input id="roi-volume" name="monthlyGrossVolumeKes" type="number" min="50000" step="50000" value="4500000" />
          </div>
          <div class="field">
            <label for="roi-leakage">Estimated Missed Sales / Stock Loss (%)</label>
            <input id="roi-leakage" name="currentLeakagePercent" type="number" min="0" max="35" step="1" value="8" />
          </div>
          <div class="field">
            <label for="roi-inquiries">Monthly WhatsApp / Ad Inquiries</label>
            <input id="roi-inquiries" name="monthlyWhatsAppInquiries" type="number" min="0" step="50" value="900" />
          </div>
        </form>
        <div id="hq-roi-output" class="grid-cards" aria-live="polite" style="margin-top: 12px;">
          <div class="status-banner">
            <span class="muted">Projected Extra Monthly Gain</span>
            <div class="metric-value" data-roi-net>KES ${sampleRoi.netMonthlyGainKes.toLocaleString('en-US')}</div>
            <span class="muted">Estimated Payback: <strong data-roi-payback>${sampleRoi.paybackDays} days</strong></span>
          </div>
        </div>
      </section>

      <section id="pilot-intake" class="card" aria-labelledby="pilot-heading" style="margin-top: 24px;">
        <h2 id="pilot-heading">Book Your Ads, Automation &amp; Master System Setup</h2>
        <div id="hq-lead-status">${renderLeadBanner(props?.leadSubmissionState)}</div>
        <form id="hq-lead-form" novalidate>
          <div class="grid-cards">
            <div class="field">
              <label for="lead-company">Business Name</label>
              <input id="lead-company" name="companyName" type="text" required minlength="2" maxlength="120" placeholder="Savannah Grill / City Pharmacy" />
            </div>
            <div class="field">
              <label for="lead-contact">Your Full Name</label>
              <input id="lead-contact" name="contactName" type="text" required minlength="2" maxlength="100" placeholder="Alex Kamau" />
            </div>
            <div class="field">
              <label for="lead-phone">WhatsApp / Mobile Number</label>
              <input id="lead-phone" name="contactPhone" type="tel" required placeholder="0712 345 678" />
            </div>
            <div class="field">
              <label for="lead-email">Business Email (Optional)</label>
              <input id="lead-email" name="contactEmail" type="email" placeholder="owner@business.co.ke" />
            </div>
            <div class="field">
              <label for="lead-product">What Do You Need Most?</label>
              <select id="lead-product" name="interestedProduct">
                ${joinSafeHtml(
                  products.map(
                    (p) => safeHtml`<option value="${p.slug}">${p.displayName}</option>`
                  )
                )}
              </select>
            </div>
            <div class="field">
              <label for="lead-tier">Plan Size</label>
              <select id="lead-tier" name="targetTier">
                <option value="starter">Starter</option>
                <option value="growth" selected>Growth</option>
                <option value="enterprise">Enterprise / Multi-Branch</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="lead-notes">Tell Us About Your Business &amp; Goals</label>
            <textarea id="lead-notes" name="notes" rows="3" maxlength="1000" placeholder="e.g. Need Instagram Ads + WhatsApp AI + Master POS/Stock System for 2 branches..."></textarea>
          </div>
          <button type="submit" class="btn btn-primary" id="lead-submit-btn">Send Request to 7Star Labs</button>
        </form>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
