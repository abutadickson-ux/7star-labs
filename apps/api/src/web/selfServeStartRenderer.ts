export function renderSelfServeStartHtml(apiOrigin: string): string {
  const safeApiOrigin = apiOrigin.replace(/\/+$/, '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Start Your Business on 7Star — Global Self-Serve Setup</title>
  <style>
    :root {
      --bg: #07090f;
      --card: #101420;
      --border: #232b42;
      --text: #f8fafc;
      --muted: #94a3b8;
      --gold: #e5c07b;
      --green: #10b981;
      --red: #ef4444;
      --blue: #3b82f6;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, #131b31 0%, var(--bg) 55%);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.5;
    }
    .wrap { max-width: 820px; margin: 0 auto; padding: 28px 16px 64px; }
    .hero { text-align: center; margin-bottom: 24px; }
    .pill {
      display: inline-block;
      padding: 4px 12px;
      border-radius: 999px;
      border: 1px solid rgba(229,192,123,.4);
      color: var(--gold);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: .04em;
      text-transform: uppercase;
    }
    h1 { margin: 12px 0 8px; font-size: clamp(1.6rem, 4vw, 2.3rem); line-height: 1.15; }
    .sub { color: var(--muted); max-width: 620px; margin: 0 auto; font-size: 0.96rem; }
    .steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 22px 0; }
    .step-chip {
      padding: 10px 8px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: rgba(16,20,32,.75);
      text-align: center;
      font-size: 12px;
      color: var(--muted);
      font-weight: 600;
    }
    .step-chip.active { border-color: var(--gold); color: var(--gold); background: rgba(229,192,123,.09); }
    .step-chip.done { border-color: var(--green); color: var(--green); }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 20px;
      margin-bottom: 16px;
    }
    .card h2 { margin: 0 0 6px; font-size: 1.2rem; }
    .muted { color: var(--muted); font-size: 0.9rem; margin: 0 0 12px; }
    .grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
    @media (max-width: 640px) {
      .grid-2 { grid-template-columns: 1fr; }
      .steps { grid-template-columns: repeat(2, 1fr); }
    }
    label { display: block; font-size: 12px; font-weight: 600; color: var(--muted); margin: 8px 0 4px; }
    input, select, textarea {
      width: 100%;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: #0a0d16;
      color: var(--text);
      font-size: 14px;
    }
    textarea { min-height: 110px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 11px 16px;
      border-radius: 10px;
      border: 0;
      font-weight: 700;
      font-size: 14px;
      cursor: pointer;
    }
    .btn-gold { background: var(--gold); color: #0b0e16; }
    .btn-green { background: var(--green); color: #052e16; }
    .btn-ghost { background: transparent; color: var(--text); border: 1px solid var(--border); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .msg {
      display: none;
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 13px;
    }
    .msg.show { display: block; }
    .msg.ok { background: rgba(16,185,129,.12); border: 1px solid rgba(16,185,129,.45); color: #a7f3d0; }
    .msg.err { background: rgba(239,68,68,.12); border: 1px solid rgba(239,68,68,.45); color: #fecaca; }
    .msg.warn { background: rgba(229,192,123,.12); border: 1px solid rgba(229,192,123,.45); color: #fde68a; }
    .info-box {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: rgba(255,255,255,.02);
      font-size: 13px;
    }
    .draft-item {
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
      margin-top: 10px;
      background: #0a0d16;
    }
    .row-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="hero">
      <span class="pill">Africa • Middle East • Europe • North America</span>
      <h1>Launch Your Business Hub in 5 Minutes</h1>
      <p class="sub">Pick your country and business type, import your products from Shopify, WooCommerce, Excel, or your old POS, and connect your own payment account. Your money goes straight to your account — never held by us.</p>
    </header>

    <div class="steps">
      <div id="stepChip1" class="step-chip active">1. Business &amp; Country</div>
      <div id="stepChip2" class="step-chip">2. Verify &amp; Launch</div>
      <div id="stepChip3" class="step-chip">3. Catalog &amp; AI Copy</div>
      <div id="stepChip4" class="step-chip">4. Payments &amp; Go Live</div>
    </div>

    <!-- STEP 1 -->
    <section id="step1Card" class="card">
      <h2>1. Tell us about your business</h2>
      <p class="muted">We automatically set your currency, tax defaults, and recommended card payment gateway from your country.</p>
      <form id="startStep1Form">
        <div class="grid-2">
          <div>
            <label for="sCountry">Country</label>
            <select id="sCountry" required></select>
          </div>
          <div>
            <label for="sIndustry">Business Type</label>
            <select id="sIndustry" required>
              <option value="hospitality">Restaurant, Cafe, Bar or Hotel</option>
              <option value="retail_pharmacy">Retail Shop, Boutique, Supermarket or Pharmacy</option>
              <option value="salon_clinic">Salon, Barber, Spa or Clinic</option>
              <option value="fleet_property">Car Hire, Tours, Equipment or Property Rental</option>
            </select>
          </div>
        </div>
        <div id="countryPreviewBox" class="info-box">Loading supported countries...</div>
        <div class="grid-2">
          <div>
            <label for="sBusinessName">Business Name</label>
            <input id="sBusinessName" placeholder="e.g. Soho Specialty Roasters" required />
          </div>
          <div>
            <label for="sSlug">Workspace Handle</label>
            <input id="sSlug" placeholder="e.g. soho-roasters" required />
            <div id="slugStatusHint" class="muted" style="font-size:12px;margin:4px 0 0;"></div>
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="sOwnerName">Your Full Name</label>
            <input id="sOwnerName" placeholder="e.g. Sarah Patel" required />
          </div>
          <div>
            <label for="sLocation">City / Area</label>
            <input id="sLocation" placeholder="e.g. London, Dubai, Toronto, Nairobi" />
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="sEmail">Work Email (for 6-digit verification code)</label>
            <input id="sEmail" type="email" placeholder="owner@yourbusiness.com" required />
          </div>
          <div>
            <label for="sPhone">WhatsApp / Phone Number (Optional)</label>
            <input id="sPhone" inputmode="tel" placeholder="+44 7700 900123" />
          </div>
        </div>
        <button id="step1Btn" type="submit" class="btn btn-gold" style="width:100%;margin-top:14px;">Send 6-Digit Verification Code</button>
      </form>
      <div id="step1Msg" class="msg"></div>
    </section>

    <!-- STEP 2 -->
    <section id="step2Card" class="card" style="display:none;">
      <h2>2. Verify email &amp; create your owner password</h2>
      <p id="step2Hint" class="muted">Enter the 6-digit code sent to your email and set a strong owner password.</p>
      <form id="startStep2Form">
        <div class="grid-2">
          <div>
            <label for="sOtpCode">6-Digit Verification Code</label>
            <input id="sOtpCode" inputmode="numeric" maxlength="6" placeholder="123456" required />
          </div>
          <div>
            <label for="sPassword">Owner Password (10+ characters, letters + numbers + symbol)</label>
            <input id="sPassword" type="password" minlength="10" placeholder="Choose a strong password" required />
          </div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;color:var(--text);margin-top:10px;cursor:pointer;">
          <input id="sSeedStarter" type="checkbox" checked style="width:auto;" />
          Pre-load sample starter products for my business type (you can edit or replace anytime)
        </label>
        <div class="row-actions">
          <button id="step2Btn" type="submit" class="btn btn-green" style="flex:1;">Create My Live Workspace</button>
          <button id="backToStep1Btn" type="button" class="btn btn-ghost">Back</button>
        </div>
      </form>
      <div id="step2Msg" class="msg"></div>
    </section>

    <!-- STEP 3 -->
    <section id="step3Card" class="card" style="display:none;">
      <h2>3. Import your products &amp; approve AI descriptions</h2>
      <p class="muted">Drop a CSV export from Shopify, WooCommerce, Square, Loyverse, SimbaPOS, or Excel — or skip straight to AI descriptions.</p>
      <form id="startImportForm">
        <div class="grid-2">
          <div>
            <label for="sImportSource">Export Format</label>
            <select id="sImportSource">
              <option value="auto">Auto-Detect CSV / Spreadsheet</option>
              <option value="shopify">Shopify Products CSV</option>
              <option value="woocommerce">WooCommerce Products CSV</option>
              <option value="square">Square Catalog CSV</option>
              <option value="simbapos">SimbaPOS / Uzapoint / Loyverse</option>
            </select>
          </div>
          <div>
            <label for="sCsvFile">Upload CSV File (Optional)</label>
            <input id="sCsvFile" type="file" accept=".csv,.tsv,.txt" />
          </div>
        </div>
        <label for="sCsvText">Or Paste Rows</label>
        <textarea id="sCsvText" placeholder="Title, Product Category, Variant Price, Cost per item, Variant SKU&#10;House Espresso, Coffee, 4.50, 1.10, COF-ESP"></textarea>
        <div class="row-actions">
          <button id="sImportBtn" type="submit" class="btn btn-gold">Import Products</button>
          <button id="sDraftAiBtn" type="button" class="btn btn-ghost">Draft AI Product Descriptions</button>
          <button id="goStep4Btn" type="button" class="btn btn-green">Continue to Payments</button>
        </div>
      </form>
      <div id="step3Msg" class="msg"></div>
      <div id="aiDraftsList"></div>
    </section>

    <!-- STEP 4 -->
    <section id="step4Card" class="card" style="display:none;">
      <h2>4. Connect your own payment account &amp; go live</h2>
      <p id="step4PaymentHint" class="muted">Connect your own Stripe, Paystack, or Pesapal merchant keys so customer payments settle directly to you.</p>
      <form id="startPayForm">
        <div class="grid-2">
          <div>
            <label for="sPayProvider">Card Payment Provider</label>
            <select id="sPayProvider">
              <option value="stripe">Stripe (Europe, North America, UAE &amp; Global)</option>
              <option value="paystack">Paystack (Africa — Card, Apple Pay &amp; Mobile Money)</option>
              <option value="pesapal">Pesapal v3 (East Africa — Visa, Mastercard &amp; Amex)</option>
            </select>
          </div>
          <div>
            <label for="sPayPub">Publishable / Public Key (Optional now)</label>
            <input id="sPayPub" placeholder="pk_live_..." />
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="sPaySec">Secret Key (Optional now)</label>
            <input id="sPaySec" type="password" placeholder="sk_live_..." />
          </div>
          <div>
            <label for="sPayWh">Stripe Webhook Signing Secret (Optional now)</label>
            <input id="sPayWh" type="password" placeholder="whsec_..." />
          </div>
        </div>
        <div class="row-actions">
          <button id="sSavePayBtn" type="submit" class="btn btn-gold">Save Payment Account</button>
          <a id="openPosLink" href="/pos" class="btn btn-green" style="text-decoration:none;">Open My Business Hub</a>
          <a id="openStoreLink" href="/" class="btn btn-ghost" style="text-decoration:none;">View Customer Storefront</a>
        </div>
      </form>
      <div id="step4Msg" class="msg"></div>
      <div id="readinessBox" class="info-box" style="margin-top:14px;"></div>
    </section>
  </div>

  <script>
    const API_BASE = ${JSON.stringify(safeApiOrigin)};
    let countries = [];
    let activeSignupId = '';
    let ownerToken = '';
    let createdTenant = null;
    let slugTimer = null;

    function esc(s) {
      return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function showMsg(id, text, cls) {
      const el = document.getElementById(id);
      el.textContent = text;
      el.className = 'msg show ' + (cls || 'ok');
    }

    function setActiveStep(stepNum) {
      for (let i = 1; i <= 4; i++) {
        document.getElementById('step' + i + 'Card').style.display = i === stepNum ? 'block' : 'none';
        const chip = document.getElementById('stepChip' + i);
        chip.className = 'step-chip' + (i < stepNum ? ' done' : i === stepNum ? ' active' : '');
      }
    }

    async function apiCall(path, opts) {
      const headers = Object.assign({ 'Content-Type': 'application/json' }, (opts && opts.headers) || {});
      if (ownerToken) headers.Authorization = 'Bearer ' + ownerToken;
      const res = await fetch(API_BASE + path, {
        method: (opts && opts.method) || 'GET',
        headers,
        body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
      });
      const json = await res.json().catch(() => ({ ok: false, error: { message: 'Unexpected server response.' } }));
      if (!res.ok || !json.ok) {
        throw new Error((json.error && json.error.message) || 'Request failed');
      }
      return json.data;
    }

    function renderCountryPreview() {
      const code = document.getElementById('sCountry').value;
      const c = countries.find((x) => x.code === code);
      if (!c) return;
      const taxPct = (Number(c.taxRateBps || 0) / 100).toFixed(1).replace(/\\.0$/, '');
      const cardName = c.cardRails && c.cardRails.length ? c.cardRails.map((r) => r.toUpperCase()).join(' / ') : 'Manual / Cash (no card gateway wired yet)';
      document.getElementById('countryPreviewBox').innerHTML =
        '<strong>Defaults for ' + esc(c.name) + ':</strong> Currency <strong>' + esc(c.currency) +
        '</strong> &bull; Tax <strong>' + esc(c.taxLabel) + ' ' + taxPct + '%</strong> (confirm with your accountant) &bull; Card Rails: <strong>' + esc(cardName) + '</strong>' +
        (c.code === 'KE' ? ' + M-Pesa &amp; eTIMS' : '');
    }

    async function loadCountries() {
      try {
        const data = await apiCall('/v1/public/onboarding/countries');
        countries = data.countries || [];
        const sel = document.getElementById('sCountry');
        sel.innerHTML = countries
          .map((c) => '<option value="' + esc(c.code) + '">' + esc(c.name) + ' (' + esc(c.currency) + ')</option>')
          .join('');
        sel.value = 'KE';
        renderCountryPreview();
      } catch (err) {
        showMsg('step1Msg', err.message || 'Could not load countries.', 'err');
      }
    }

    async function checkSlugLive() {
      const slug = document.getElementById('sSlug').value.trim().toLowerCase();
      const hint = document.getElementById('slugStatusHint');
      if (slug.length < 3) {
        hint.textContent = '';
        return;
      }
      try {
        const d = await apiCall('/v1/public/signup/check-slug?slug=' + encodeURIComponent(slug));
        hint.textContent = d.available
          ? 'Available: ' + d.suggestedHostname
          : (d.reason || 'Handle unavailable');
        hint.style.color = d.available ? '#34d399' : '#fca5a5';
      } catch {}
    }

    document.getElementById('sCountry').addEventListener('change', renderCountryPreview);
    document.getElementById('sBusinessName').addEventListener('input', (e) => {
      const slugEl = document.getElementById('sSlug');
      if (!slugEl.dataset.touched) {
        slugEl.value = String(e.target.value || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 32);
        clearTimeout(slugTimer);
        slugTimer = setTimeout(checkSlugLive, 300);
      }
    });
    document.getElementById('sSlug').addEventListener('input', (e) => {
      e.target.dataset.touched = '1';
      clearTimeout(slugTimer);
      slugTimer = setTimeout(checkSlugLive, 300);
    });

    document.getElementById('startStep1Form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('step1Btn');
      btn.disabled = true;
      try {
        const data = await apiCall('/v1/public/signup/start', {
          method: 'POST',
          body: {
            countryCode: document.getElementById('sCountry').value,
            industryMode: document.getElementById('sIndustry').value,
            businessName: document.getElementById('sBusinessName').value.trim(),
            requestedSlug: document.getElementById('sSlug').value.trim().toLowerCase(),
            ownerFullName: document.getElementById('sOwnerName').value.trim(),
            location: document.getElementById('sLocation').value.trim(),
            email: document.getElementById('sEmail').value.trim(),
            phone: document.getElementById('sPhone').value.trim(),
          },
        });
        activeSignupId = data.signupId;
        document.getElementById('step2Hint').textContent = data.message;
        setActiveStep(2);
        if (!data.emailTransportConfigured) {
          showMsg('step2Msg', data.message, 'warn');
        }
      } catch (err) {
        showMsg('step1Msg', err.message || 'Unable to start signup.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('backToStep1Btn').addEventListener('click', () => setActiveStep(1));

    document.getElementById('startStep2Form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('step2Btn');
      btn.disabled = true;
      try {
        const data = await apiCall('/v1/public/signup/complete', {
          method: 'POST',
          body: {
            signupId: activeSignupId,
            otpCode: document.getElementById('sOtpCode').value.trim(),
            ownerPassword: document.getElementById('sPassword').value,
            seedStarterCatalog: document.getElementById('sSeedStarter').checked,
          },
        });
        ownerToken = data.auth.accessToken;
        createdTenant = data.tenant;
        document.getElementById('sPayProvider').value = data.tenant.recommendedCardProvider || 'stripe';
        document.getElementById('openPosLink').href = data.tenant.instantPosUrl;
        document.getElementById('openStoreLink').href = data.tenant.instantStorefrontUrl;
        setActiveStep(3);
        showMsg('step3Msg', 'Workspace created for ' + data.tenant.businessName + ' (' + data.tenant.currency + '). Import your catalog or draft AI descriptions below.', 'ok');
      } catch (err) {
        showMsg('step2Msg', err.message || 'Could not complete signup.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('sCsvFile').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => { document.getElementById('sCsvText').value = String(r.result || ''); };
      r.readAsText(f);
    });

    document.getElementById('startImportForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawText = document.getElementById('sCsvText').value.trim();
      if (rawText.length < 4) {
        return showMsg('step3Msg', 'Upload a CSV file or paste product rows first.', 'warn');
      }
      const btn = document.getElementById('sImportBtn');
      btn.disabled = true;
      try {
        const res = await apiCall('/v1/erp/onboarding/import-catalog', {
          method: 'POST',
          body: {
            rawText,
            sourceSystem: document.getElementById('sImportSource').value,
            autoBuildBom: false,
            defaultOpeningPacks: 6,
            defaultParPacks: 2,
          },
        });
        showMsg('step3Msg', res.message || ('Imported ' + res.createdCount + ' items.'), 'ok');
      } catch (err) {
        showMsg('step3Msg', err.message || 'Import failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    async function renderAiDrafts() {
      const box = document.getElementById('aiDraftsList');
      try {
        const res = await apiCall('/v1/erp/onboarding/ai-descriptions?status=pending_approval');
        const drafts = res.drafts || [];
        if (drafts.length === 0) {
          box.innerHTML = '';
          return;
        }
        box.innerHTML = drafts.map((d) =>
          '<div class="draft-item" data-draft-id="' + esc(d.id) + '">' +
            '<strong>' + esc(d.item_name) + '</strong> <span class="muted">(' + esc(d.category) + ')</span>' +
            '<textarea id="draftTxt_' + esc(d.id) + '" style="min-height:64px;margin-top:6px;">' + esc(d.draft_description) + '</textarea>' +
            '<div class="row-actions">' +
              '<button type="button" class="btn btn-green" data-decide="approve" data-id="' + esc(d.id) + '">Approve &amp; Publish</button>' +
              '<button type="button" class="btn btn-ghost" data-decide="reject" data-id="' + esc(d.id) + '">Reject</button>' +
            '</div>' +
          '</div>'
        ).join('');
      } catch {}
    }

    document.getElementById('sDraftAiBtn').addEventListener('click', async () => {
      const btn = document.getElementById('sDraftAiBtn');
      btn.disabled = true;
      try {
        const res = await apiCall('/v1/erp/onboarding/ai-descriptions/draft', {
          method: 'POST',
          body: { onlyMissing: true, tone: 'clear_and_direct', limit: 15 },
        });
        showMsg('step3Msg', res.message, 'ok');
        await renderAiDrafts();
      } catch (err) {
        showMsg('step3Msg', err.message || 'Could not draft descriptions.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('aiDraftsList').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-decide]');
      if (!btn) return;
      const id = btn.getAttribute('data-id');
      const decision = btn.getAttribute('data-decide');
      const txtEl = document.getElementById('draftTxt_' + id);
      btn.disabled = true;
      try {
        await apiCall('/v1/erp/onboarding/ai-descriptions/' + encodeURIComponent(id) + '/decide', {
          method: 'POST',
          body: { decision, editedDescription: txtEl ? txtEl.value.trim() : undefined },
        });
        await renderAiDrafts();
      } catch (err) {
        showMsg('step3Msg', err.message || 'Could not update draft.', 'err');
      }
    });

    async function loadReadinessSummary() {
      try {
        const r = await apiCall('/v1/erp/onboarding/readiness');
        const list = (r.checklist || [])
          .map((item) => '<li>' + (item.done ? '✅ ' : '⬜ ') + esc(item.label) + '</li>')
          .join('');
        document.getElementById('readinessBox').innerHTML =
          '<strong>Go-Live Readiness: ' + Number(r.readinessPct || 0) + '%</strong>' +
          '<ul style="margin:8px 0 0 18px;padding:0;">' + list + '</ul>';
      } catch {}
    }

    document.getElementById('goStep4Btn').addEventListener('click', () => {
      setActiveStep(4);
      loadReadinessSummary();
    });

    document.getElementById('startPayForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const provider = document.getElementById('sPayProvider').value;
      const pub = document.getElementById('sPayPub').value.trim();
      const sec = document.getElementById('sPaySec').value.trim();
      const wh = document.getElementById('sPayWh').value.trim();
      const body = { activeProvider: provider, environment: 'production', cardEnabled: true };
      if (provider === 'stripe') {
        body.stripePublishableKey = pub;
        if (sec) body.stripeSecretKey = sec;
        if (wh) body.stripeWebhookSecret = wh;
      } else if (provider === 'paystack') {
        body.paystackPublicKey = pub;
        if (sec) body.paystackSecretKey = sec;
      } else {
        body.pesapalConsumerKey = pub;
        if (sec) body.pesapalConsumerSecret = sec;
      }
      try {
        const res = await apiCall('/v1/erp/payments/card-config', { method: 'PUT', body });
        showMsg('step4Msg', 'Saved ' + res.activeProvider.toUpperCase() + ' payment settings (' + (res.configured ? 'Ready' : 'Keys Pending') + ').', 'ok');
        await loadReadinessSummary();
      } catch (err) {
        showMsg('step4Msg', err.message || 'Could not save payment settings.', 'err');
      }
    });

    loadCountries();
  </script>
</body>
</html>`;
}
