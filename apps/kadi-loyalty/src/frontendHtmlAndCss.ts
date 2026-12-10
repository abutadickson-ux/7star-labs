/**
 * Kadi v2 (TryTappi-UK Parity + 7Star Multi-Rail Engine) — Typed HTML Shells, CSS & Service Worker
 * Zero inline event handlers (`onclick=`), strict CSP (`script-src 'self'`), full offline PWA support.
 */

export const KADI_STYLE_CSS = `:root{--ink:#122636;--mute:#455B6D;--line:#DDD1BE;--linen:#ECE1D0;--bg:#F5EFE6;--brand:#214660;--brand-dark:#153147;--rose:#C83E76;--rose-soft:#FCEEF4;--gold:#E5A93C;--danger:#BE123C;--ok:#1E8E5A}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background-color:var(--bg);background-image:radial-gradient(ellipse 70% 42% at 14% -4%,rgba(217,91,143,.12),transparent 62%),radial-gradient(ellipse 52% 38% at 88% 10%,rgba(33,70,96,.10),transparent 60%);color:var(--ink);line-height:1.5}
a{color:var(--brand)}
h1,h2,h3{line-height:1.15;margin:0 0 .5em;color:var(--ink)}
.wrap{max-width:1160px;margin:0 auto;padding:0 20px}
.nav{display:flex;align-items:center;justify-content:space-between;padding:18px 0;gap:12px;flex-wrap:wrap}
.logo{font-weight:900;font-size:23px;letter-spacing:-.03em;text-decoration:none;color:var(--ink);display:inline-flex;align-items:center;gap:8px}
.logo span{color:var(--rose)}
.badge-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;background:var(--rose-soft);color:#A6295C;border:1px solid #F3C4D8}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:11px 18px;border-radius:11px;border:1px solid var(--line);background:#FFFDF9;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;color:var(--ink);transition:transform .12s,background .12s,border-color .12s}
.btn:hover{background:var(--linen);border-color:rgba(33,70,96,.32)}
.btn.primary{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.btn.primary:hover{background:var(--brand-dark)}
.btn.brand{background:linear-gradient(135deg,#214660 0%,#163348 58%,#C83E76 140%);color:#FFFDF9;border-color:var(--brand);box-shadow:0 10px 24px rgba(33,70,96,.20)}
.btn.brand:hover{filter:brightness(1.06)}
.btn.small{padding:7px 12px;font-size:13px;border-radius:8px}
.btn:disabled{opacity:.5;cursor:default}
input,select,textarea{width:100%;padding:10px 12px;border:1px solid rgba(33,70,96,.24);border-radius:10px;font:inherit;background:#FFFFFF;color:var(--ink)}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--rose);box-shadow:0 0 0 3px rgba(200,62,118,.14)}
input[type=color]{padding:2px;height:42px}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px;color:var(--brand)}
.card-box{background:#FFFDF9;border:1px solid var(--line);border-radius:20px;padding:22px;box-shadow:0 12px 32px rgba(18,38,54,.06)}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.row3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px}
.muted{color:var(--mute);font-size:14px}
.err{color:var(--danger);font-size:14px;min-height:20px;margin-top:8px}
.hero{display:grid;grid-template-columns:1.12fr .88fr;gap:42px;align-items:center;padding:26px 0 48px}
.hero h1{font-size:clamp(32px,4.8vw,52px);letter-spacing:-.035em}
.hero p.lead{font-size:18px;color:var(--mute);max-width:540px}
.demo-pills{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-bottom:14px}
.demo-pills button{padding:6px 12px;border-radius:99px;border:1px solid var(--line);background:#FFFDF9;font:600 12px system-ui,sans-serif;cursor:pointer;color:var(--mute)}
.demo-pills button.on{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.features{display:grid;grid-template-columns:repeat(auto-fit,minmax(245px,1fr));gap:16px;padding-bottom:46px}
.features .card-box h3{font-size:17px}
.compare-strip{background:linear-gradient(155deg,#17354B 0%,#0C1C2B 100%);color:#FAF6F0;border-radius:22px;padding:28px;margin-bottom:48px;box-shadow:0 22px 52px rgba(18,38,54,.20)}
.compare-strip h2{color:#FAF6F0;font-size:24px}
.compare-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:16px;margin-top:18px}
.compare-item{background:rgba(255,253,249,.07);border:1px solid rgba(236,225,208,.16);border-radius:14px;padding:16px}
.compare-item b{display:block;color:#F28FB2;margin-bottom:4px}
@media(max-width:860px){.hero{grid-template-columns:1fr}.row,.row3{grid-template-columns:1fr}}
footer{padding:30px 0;color:var(--mute);font-size:13px;text-align:center;border-top:1px solid var(--line)}
#toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,40px);background:var(--ink);color:#fff;padding:12px 18px;border-radius:12px;opacity:0;pointer-events:none;transition:.2s;z-index:50;max-width:90vw;font-weight:600}
#toast.show{opacity:1;transform:translate(-50%,0)}#toast.bad{background:var(--danger)}

/* ---- Digital Wallet Pass (All 7 Formats) ---- */
.pass{width:100%;max-width:365px;margin:0 auto;border-radius:24px;padding:22px;background:var(--c1);color:var(--fg);box-shadow:0 18px 40px rgba(0,0,0,.24);position:relative;overflow:hidden}
.pass::before{content:"";position:absolute;right:-60px;top:-70px;width:210px;height:210px;border-radius:50%;background:var(--c2);opacity:.9}
.pass>*{position:relative}
.pass-head{padding-right:64px;min-height:62px}
.pass .format-chip{display:inline-block;font-size:10px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;padding:3px 8px;border-radius:99px;background:rgba(255,255,255,.18);margin-bottom:6px}
.pass .brand{font-weight:900;font-size:22px;text-transform:uppercase;letter-spacing:.02em;line-height:1.05;word-break:break-word}
.pass .tag{font-size:13px;opacity:.9;margin-top:4px}
.goal,.unlocked{margin:14px 0 6px;font-size:13px;font-weight:700;padding:8px 12px;border-radius:10px;background:rgba(255,255,255,.15)}
.unlocked{background:var(--c2);color:var(--c1)}
.stamps{display:grid;gap:9px;margin:14px 0 6px}
.stamp{aspect-ratio:1;border-radius:50%;border:2px dashed var(--fg);display:grid;place-items:center;font-weight:800;font-size:14px;opacity:.9}
.stamp.full{background:var(--c2);color:var(--c1);border:2px solid var(--c2);opacity:1}
.stamp.gift:not(.full){border-color:var(--c2);color:var(--c2);border-style:solid}
.coupon-box{border:2px dashed var(--c2);border-radius:14px;padding:14px;text-align:center;margin:14px 0 6px;background:rgba(0,0,0,.15)}
.coupon-box b{display:block;font-size:20px;letter-spacing:.02em}
.note{font-size:12px;opacity:.88;margin:6px 0 0}
.big{font-size:44px;font-weight:900;line-height:1.05;margin-top:12px}.big small{font-size:14px;font-weight:600;opacity:.88}
.bar{height:12px;background:rgba(255,255,255,.25);border-radius:99px;overflow:hidden;margin:10px 0 4px}
.bar>div{height:100%;background:var(--c2);border-radius:99px}
.tiers{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin-top:12px}
.tier{border:1.5px solid var(--fg);border-radius:10px;padding:7px 8px;font-size:12px;opacity:.65}
.tier.on{opacity:1;background:var(--c2);color:var(--c1);border-color:var(--c2)}.tier b{display:block;font-size:14px}
.pass-foot{display:flex;justify-content:space-between;align-items:flex-end;margin-top:18px;gap:10px}
.who small{display:block;opacity:.8;font-size:11px}.who b{font-size:17px;word-break:break-word}
.qrwrap{text-align:center}.qrbox{width:96px;height:96px;background:#fff;border-radius:10px;padding:7px;color:#000}
.qrbox svg{width:100%;height:100%;display:block}.qrbox.ghost{opacity:.35}
.code{font:700 12px ui-monospace,Consolas,monospace;letter-spacing:.15em;margin-top:4px}
.offline-note,.netbar{background:#fff3cd;color:#664d03;border:1px solid #ffe69c;border-radius:12px;padding:10px 12px;font-size:13px;margin:0 auto 12px;max-width:365px}
.netbar{max-width:none}.netbar.ok{background:#d1e7dd;color:#0a3622;border-color:#a3cfbb}.netbar button{margin-left:8px}

/* ---- Merchant Studio Dashboard ---- */
.dash{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:22px;padding-bottom:50px}
@media(max-width:960px){.dash{grid-template-columns:1fr}}
.tabs{display:flex;gap:6px;margin:10px 0 16px;flex-wrap:wrap}
.tabs button{padding:8px 14px;border-radius:99px;border:1px solid var(--line);background:#FFFDF9;font:inherit;font-weight:600;cursor:pointer;font-size:13.5px;color:var(--ink)}
.tabs button.on{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:14px}
.stat{background:#FFFDF9;border:1px solid var(--line);border-radius:14px;padding:14px}.stat b{display:block;font-size:24px;color:var(--brand)}.stat span{font-size:12px;color:var(--mute)}
table{width:100%;border-collapse:collapse;font-size:13.5px}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line)}th{font-size:11.5px;color:var(--brand);text-transform:uppercase;letter-spacing:.05em}
.table-wrap{overflow-x:auto}
.seg{display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:6px}
.seg button{padding:10px 8px;border:1px solid var(--line);background:#FFFDF9;border-radius:10px;cursor:pointer;font:600 13px system-ui,sans-serif;color:var(--ink)}
.seg button.on{background:var(--brand);color:#FFFDF9;border-color:var(--brand)}
.linkbox{display:flex;gap:6px}.linkbox input{font-size:13px}
.spark{display:flex;align-items:flex-end;gap:4px;height:70px;margin-top:6px}.spark div{flex:1;background:var(--brand);border-radius:4px 4px 0 0;min-height:3px}

/* ---- Customer Card, Tap-to-Review & Staff Scanner ---- */
.center{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px}
.panel{width:100%;max-width:410px}
.wallet-btns{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
.wallet-dark{background:#111;color:#fff;border-color:#111;font-size:13px;padding:11px 12px}
.wallet-dark:hover{background:#222}
.stars{display:flex;justify-content:center;gap:8px;margin:16px 0}
.star-btn{width:52px;height:52px;border-radius:14px;border:1.5px solid var(--line);background:#fff;font-size:26px;cursor:pointer;transition:transform .12s,background .12s}
.star-btn.on{background:#fef3c7;border-color:#f59e0b;color:#d97706;transform:scale(1.06)}
.staff-card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:18px;margin-top:14px}
.actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
.actions .btn{padding:15px 10px;font-size:15px}
video#cam{width:100%;border-radius:14px;background:#000;max-height:280px;object-fit:cover}
.kv{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line);font-size:14.5px}

/* ---- Dedicated Kadi Staff Rewards PWA (Combo 5 Deep Harbor Operator Theme) ---- */
body.staff-pwa{background:#07131E;background-image:radial-gradient(ellipse 70% 42% at 86% 0%,rgba(217,91,143,.16),transparent 56%),radial-gradient(ellipse 60% 45% at 12% 0%,rgba(33,70,96,.44),transparent 60%);color:#FAF6F0;min-height:100vh}
body.staff-pwa h1,body.staff-pwa h2,body.staff-pwa h3,body.staff-pwa .logo{color:#FAF6F0}
body.staff-pwa .muted{color:#D5C8B6}
body.staff-pwa label{color:#ECE1D0}
body.staff-pwa .card-box,body.staff-pwa .staff-card{background:#0D1E2D;border-color:#24435E;color:#FAF6F0;box-shadow:0 18px 44px rgba(0,0,0,.38)}
body.staff-pwa input,body.staff-pwa select{background:#091826;border-color:#24435E;color:#FAF6F0}
body.staff-pwa input:focus,body.staff-pwa select:focus{border-color:#F28FB2;box-shadow:0 0 0 3px rgba(242,143,178,.18)}
body.staff-pwa .btn{background:#162D42;border-color:#24435E;color:#FAF6F0}
body.staff-pwa .btn:hover{background:#1E3B56;border-color:#F28FB2}
body.staff-pwa .btn.brand{background:linear-gradient(135deg,#D95B8F,#B83A6E);border-color:#D95B8F;color:#FAF6F0;box-shadow:0 10px 24px rgba(217,91,143,.30)}
body.staff-pwa .btn.primary{background:#2AB673;border-color:#2AB673;color:#051B11}
body.staff-pwa .badge-pill{background:rgba(217,91,143,.18);border-color:rgba(242,143,178,.45);color:#F28FB2}
body.staff-pwa .kv,body.staff-pwa th,body.staff-pwa td{border-color:#1E3850}
body.staff-pwa th{color:#F4B860}
.verdict-card{border-radius:18px;padding:18px;margin-top:14px;border:2px solid #2AB673;background:rgba(42,182,115,.14);color:#FAF6F0}
.verdict-card.bad{border-color:#FB7185;background:rgba(190,18,60,.22)}

/* ---- Printable A5 Counter & Table Standee ---- */
.poster{width:148mm;min-height:210mm;margin:20px auto;background:var(--c1);color:var(--fg);border-radius:6mm;padding:14mm;text-align:center;position:relative;overflow:hidden}
.poster::before{content:"";position:absolute;right:-40mm;top:-40mm;width:110mm;height:110mm;border-radius:50%;background:var(--c2)}
.poster>*{position:relative}
.poster h1{font-size:14mm;text-transform:uppercase;margin:6mm 0 2mm}
.poster .qrbig{width:88mm;height:88mm;background:#fff;margin:9mm auto 6mm;padding:5mm;border-radius:5mm;color:#000}
.poster .qrbig svg{width:100%;height:100%}
.poster .cta{font-size:8.5mm;font-weight:900}
.poster .sub{font-size:4.8mm;margin-top:3mm}
@media print{@page{size:A5;margin:0}body{background:#fff}.noprint{display:none!important}.poster{margin:0;border-radius:0;width:148mm;height:210mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}.poster *{-webkit-print-color-adjust:exact;print-color-adjust:exact}}`;

export const KADI_INDEX_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kadi by 7Star Labs — Digital Wallet Loyalty Cards &amp; Tap-to-Review for Hospitality &amp; Retail</title>
<meta name="description" content="No-app digital loyalty cards for Apple Wallet &amp; Google Wallet, lock-screen geofence push notifications, 0%-commission prepaid passes, and Tap-to-Review stands.">
<link rel="stylesheet" href="/style.css?v=25">
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg" type="image/svg+xml"><meta name="theme-color" content="#214660">
</head>
<body>
<div class="wrap">
  <nav class="nav">
    <a class="logo" href="/">Kadi<span>.</span> <span class="badge-pill">by 7Star Labs</span></a>
    <div style="display:flex;gap:8px;align-items:center">
      <a class="btn small" href="https://7starlabs.com/">7Star Suite</a>
      <a class="btn primary small" href="#auth" id="navLogin">Log in / Start Free Trial</a>
    </div>
  </nav>

  <section class="hero">
    <div>
      <span class="badge-pill" style="margin-bottom:14px">14-Day Free Trial · Unlimited Cards · Zero App Download</span>
      <h1>Digital loyalty cards &amp; tap-to-review that live on your customer's phone.</h1>
      <p class="lead">Built for cafés, bars, restaurants, salons, and gyms. Customers scan a QR or tap your NFC stand to save their card in seconds — with lock-screen push alerts, 0%-commission prepaid passes, and smart Google/TripAdvisor review routing.</p>

      <div id="auth" class="card-box" style="max-width:410px;margin-top:22px">
        <div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:6px">
          <button type="button" id="tabSignup" class="on">Start 14-day trial</button>
          <button type="button" id="tabLogin">Log in</button>
        </div>
        <form id="authForm" autocomplete="on">
          <label for="email">Business Email</label><input id="email" type="email" autocomplete="email" placeholder="you@yourcafe.co.uk" required>
          <label for="password">Password (8+ characters)</label><input id="password" type="password" minlength="8" autocomplete="new-password" required>
          <div class="err" id="authErr" role="alert"></div>
          <button class="btn brand" style="width:100%" id="authBtn">Create my business account</button>
        </form>
        <p style="margin:12px 0 0;font-size:13px" id="forgotWrap" hidden><a href="#" id="forgot">Forgot password? Use recovery key</a></p>
        <form id="resetForm" hidden autocomplete="off">
          <h3 style="margin-top:6px">Reset password</h3>
          <label for="rEmail">Business Email</label><input id="rEmail" type="email" required>
          <label for="rKey">Recovery key (saved at signup)</label><input id="rKey" placeholder="ABCD-EFGH-JKMN-PQRS" autocapitalize="characters" required>
          <label for="rPass">New password (8+ characters)</label><input id="rPass" type="password" minlength="8" autocomplete="new-password" required>
          <div class="err" id="rErr" role="alert"></div>
          <button class="btn brand" style="width:100%">Reset password</button>
          <p style="margin:10px 0 0;font-size:13px"><a href="#" id="backLogin">Back to log in</a></p>
        </form>
        <div id="keyBox" hidden></div>
      </div>
    </div>

    <div>
      <p class="muted" style="text-align:center;margin:0 0 8px;font-weight:600">Preview all 7 card formats live:</p>
      <div class="demo-pills" id="demoPills">
        <button type="button" data-dk="stamp" class="on">Stamps</button>
        <button type="button" data-dk="points">Points</button>
        <button type="button" data-dk="tier">VIP Tiers</button>
        <button type="button" data-dk="prepaid">Prepaid</button>
        <button type="button" data-dk="membership">Membership</button>
        <button type="button" data-dk="multivisit">Punch Pass</button>
        <button type="button" data-dk="coupon">Coupon</button>
      </div>
      <div id="demo"></div>
    </div>
  </section>

  <section class="features">
    <div class="card-box"><h3>📲 Wallet &amp; Home Screen</h3><p class="muted">Customers scan your counter QR or tap an NFC stand — saves straight to Google Wallet, Apple Wallet spec, or phone home screen with zero app store friction.</p></div>
    <div class="card-box"><h3>🎛️ All 7 Loyalty Formats</h3><p class="muted">Stamp cards, points, VIP multiplier tiers, prepaid coffee wallets (+bonus %), monthly memberships, multi-visit punch passes, and instant coupons.</p></div>
    <div class="card-box"><h3>⭐ Tap-to-Review &amp; Recovery</h3><p class="muted">4–5★ ratings route straight to Google Reviews or TripAdvisor (+bonus points). 1–3★ feedback goes privately to your manager inbox so you resolve issues fast.</p></div>
    <div class="card-box"><h3>📍 Lock-Screen Push &amp; Geofence</h3><p class="muted">Send lock-screen push offers, welcome nearby guests automatically when within 150m, and trigger automated Birthday &amp; "We Miss You" rewards.</p></div>
    <div class="card-box"><h3>⚡ Auto-Stamp &amp; 0% Commission</h3><p class="muted">First table QR scan registers Name + Mobile once; every M-Pesa, Stripe, PayPal, or Till payment auto-ticks the guest's stamp automatically.</p></div>
    <div class="card-box"><h3>🔒 Single-Scan Staff Rewards PWA</h3><p class="muted">Normal phone cameras cannot open or fake reward QR tokens. Only your PIN-locked Staff PWA redeems rewards — strictly once per reward, zero screenshot replay.</p></div>
  </section>

  <section class="compare-strip">
    <h2>Everything local venues love — built on 7Star Labs Enterprise Edge</h2>
    <div class="compare-grid">
      <div class="compare-item"><b>Unlimited Members</b>Flat per-location pricing — never penalised as your customer club grows.</div>
      <div class="compare-item"><b>UK &amp; Global Payments</b>Works seamlessly in £ GBP, $ USD, € EUR, and KSh KES across Stripe, PayPal &amp; M-Pesa.</div>
      <div class="compare-item"><b>15-Minute Staff Undo</b>Accidental double-tap shield + 1-tap staff undo keeps your loyalty ledger spotless.</div>
      <div class="compare-item"><b>GDPR Self-Service</b>Customers can export or permanently delete their card &amp; data in one tap.</div>
    </div>
  </section>

  <footer>© 2026 Kadi Loyalty OS · A 7Star Labs Product · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="https://7starlabs.com/">7starlabs.com</a></footer>
</div>
<script src="/qrcode.js?v=25"></script>
<script src="/lib.js?v=25"></script>
<script src="/index.js?v=25"></script>
</body>
</html>`;

export const KADI_DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Merchant Studio · Kadi Loyalty &amp; Reviews</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/style.css?v=25">
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg" type="image/svg+xml"><meta name="theme-color" content="#214660">
</head><body>
<div class="wrap">
  <nav class="nav"><a class="logo" href="/">Kadi<span>.</span> <span class="badge-pill">Merchant Studio</span></a>
    <div style="display:flex;gap:10px;align-items:center"><span class="muted" id="who"></span><button class="btn small" id="logout">Log out</button></div></nav>
  <div id="progbar" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"></div>
  <div class="tabs" id="tabs">
    <button type="button" data-t="overview" class="on">Overview</button>
    <button type="button" data-t="customers">Customers</button>
    <button type="button" data-t="settings">Card &amp; 7 Formats</button>
    <button type="button" data-t="reviews">Tap-to-Review</button>
    <button type="button" data-t="push">Push &amp; Geofence</button>
    <button type="button" data-t="share">QR, NFC &amp; Staff</button>
    <button type="button" data-t="account">Account</button>
  </div>
  <div class="dash">
    <div id="content"><div class="card-box"><p class="muted" style="margin:0">Loading Merchant Studio…</p></div></div>
    <aside><div style="position:sticky;top:16px"><p class="muted" style="margin-top:0;font-weight:600">Live preview of your customer's pass</p><div id="preview"></div></div></aside>
  </div>
</div>
<script src="/qrcode.js?v=25"></script><script src="/lib.js?v=25"></script><script src="/dashboard.js?v=25"></script>
</body></html>`;

export const KADI_JOIN_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Join Loyalty Club · Kadi</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/style.css?v=25">
</head><body>
<div class="center"><div class="panel">
  <div id="tablePill" class="badge-pill" hidden style="margin:0 auto 12px;display:table"></div>
  <div id="pass"></div>
  <form id="f" class="card-box" style="margin-top:18px" hidden>
    <h3>Add your digital card in 10 seconds</h3>
    <label for="name">Your first &amp; last name</label><input id="name" maxlength="60" required autocomplete="name">
    <label for="phone" id="phoneLbl">Mobile / M-Pesa / WhatsApp Number (required so payments auto-tick your stamp)</label><input id="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="e.g. 0722 000 000 or +44 7700 900123" required>
    <label for="bm">Birthday (optional, for an automatic birthday treat)</label>
    <div class="row"><select id="bm" aria-label="Birth month"><option value="">Month</option></select><select id="bd" aria-label="Birth day"><option value="">Day</option></select></div>
    <div class="err" id="err" role="alert"></div>
    <button class="btn brand" style="width:100%;margin-top:8px" id="btn">Get My Digital Wallet Card</button>
    <p class="muted" style="font-size:12px;margin-top:10px">No app download required. First table scan registers once — future payments auto-tick your stamp. Agreeing to <a href="/terms" target="_blank">Terms</a> &amp; <a href="/privacy" target="_blank">Privacy</a>.</p>
  </form>
  <div id="recoverBox" class="card-box" style="margin-top:14px" hidden>
    <a href="#" id="recoverToggle" style="font-weight:600">Already a member? Find my existing card</a>
    <form id="recoverF" hidden>
      <p class="muted" style="margin:10px 0 0">Enter the name and mobile number you joined with.</p>
      <label for="rname">Your name</label><input id="rname" maxlength="60" required>
      <label for="rphone">Phone number</label><input id="rphone" type="tel" inputmode="tel" required>
      <div class="err" id="rerr" role="alert"></div>
      <button class="btn primary" style="width:100%">Find my card</button>
    </form>
  </div>
  <p id="missing" class="muted" hidden>This QR or NFC link is not active.</p>
</div></div>
<script src="/qrcode.js?v=25"></script><script src="/lib.js?v=25"></script><script src="/join.js?v=25"></script>
</body></html>`;

export const KADI_CARD_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>My Digital Wallet Card</title><meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#214660" id="theme">
<link rel="stylesheet" href="/style.css?v=25">
</head><body>
<div class="center"><div class="panel">
  <div id="tableBanner" class="badge-pill" hidden style="margin:0 auto 10px;display:table"></div>
  <div id="geoBanner" class="netbar ok" hidden style="max-width:365px;margin-bottom:12px"></div>
  <div id="pass"><p class="muted" style="text-align:center">Loading your card…</p></div>

  <div id="extras" hidden style="margin-top:16px">
    <p class="muted" id="hint" style="margin:0 0 10px;text-align:center">Show this QR code to staff when you pay.</p>

    <div class="wallet-btns">
      <button type="button" class="btn wallet-dark" id="btnGoogleWallet">📱 Google Wallet</button>
      <button type="button" class="btn wallet-dark" id="btnAppleWallet"> Apple Wallet / iOS</button>
    </div>

    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:8px">
      <button type="button" class="btn small" id="install" hidden>📲 Install App Icon</button>
      <button type="button" class="btn small" id="btnPush">🔔 Lock-Screen &amp; Nearby Alerts</button>
      <a class="btn small" id="btnReview" href="#">⭐ Rate Visit</a>
      <button type="button" class="btn small" id="share">🔗 Save Link</button>
    </div>

    <div id="buyBox" class="card-box" hidden style="margin-top:14px">
      <h3 id="buyTitle" style="font-size:16px;margin-bottom:4px">0% Commission Pass / Top-Up</h3>
      <p class="muted" id="buyDesc" style="margin:0 0 10px;font-size:13px"></p>
      <div id="billFields" hidden>
        <div class="row">
          <div>
            <label for="billAmt" id="billAmtLbl">Bill Amount</label>
            <input id="billAmt" type="number" inputmode="numeric" min="1" placeholder="Enter bill total">
          </div>
          <div>
            <label for="billTable">Table / Counter (optional)</label>
            <input id="billTable" maxlength="24" placeholder="e.g. T4">
          </div>
        </div>
      </div>
      <label for="buyRail">Payment Method</label>
      <select id="buyRail">
        <option value="mpesa_stk">M-Pesa (Auto-Ticks Stamp)</option>
        <option value="stripe_card">Visa / Mastercard / Apple Pay (Stripe)</option>
        <option value="paypal">PayPal</option>
        <option value="till_verified">Pay at Counter Till (Card / Cash)</option>
      </select>
      <button type="button" class="btn brand" id="buyBtn" style="width:100%;margin-top:10px">Continue to Payment</button>
      <div id="buyStatus" class="muted" style="margin-top:10px;font-size:12.5px"></div>
    </div>

    <p class="muted" id="iosHint" hidden style="font-size:13px;text-align:center;margin-top:10px">On iPhone Safari: tap <b>Share</b> → <b>Add to Home Screen</b> for 1-tap lock-screen access.</p>
    <p style="font-size:12px;margin-top:14px;text-align:center"><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="#" id="del" style="color:#b42318">Delete my card &amp; data</a></p>
  </div>
  <p class="err" id="err" style="text-align:center"></p>
</div></div>
<script src="/qrcode.js?v=25"></script><script src="/lib.js?v=25"></script><script src="/cardpage.js?v=25"></script>
</body></html>`;

export const KADI_REVIEW_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>How was your visit? · Tap-to-Review</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/style.css?v=25">
</head><body>
<div class="center"><div class="panel">
  <div class="card-box" id="revBox">
    <span class="badge-pill" id="revBadge">Tap-to-Review</span>
    <h2 id="revBiz" style="margin-top:10px">How was your experience today?</h2>
    <p class="muted" id="revSub">Tap a star below — takes 15 seconds.</p>

    <div class="stars" id="starRow" role="radiogroup" aria-label="Star rating">
      <button type="button" class="star-btn" data-star="1" aria-label="1 star">★</button>
      <button type="button" class="star-btn" data-star="2" aria-label="2 stars">★</button>
      <button type="button" class="star-btn" data-star="3" aria-label="3 stars">★</button>
      <button type="button" class="star-btn" data-star="4" aria-label="4 stars">★</button>
      <button type="button" class="star-btn" data-star="5" aria-label="5 stars">★</button>
    </div>

    <form id="revForm" hidden>
      <div id="revRouteNote" class="netbar ok" style="max-width:none;margin-bottom:10px"></div>
      <label for="revName">Your name</label>
      <input id="revName" maxlength="60" required placeholder="Your name">
      <label for="revCode">Loyalty card code (optional — earns bonus points on 4–5★)</label>
      <input id="revCode" maxlength="16" autocapitalize="characters" placeholder="e.g. AB23CD45">
      <div id="revContactWrap" hidden>
        <label for="revContact">Phone or email so the manager can reply personally</label>
        <input id="revContact" maxlength="80" placeholder="Mobile or email">
      </div>
      <div id="revPlatWrap" hidden>
        <label for="revPlat">Where would you like to share your public review?</label>
        <select id="revPlat">
          <option value="google">Google Reviews</option>
          <option value="tripadvisor">TripAdvisor</option>
        </select>
      </div>
      <label for="revComment" id="revCommentLbl">Quick note about your visit</label>
      <textarea id="revComment" rows="3" maxlength="500" placeholder="Tell us what stood out..."></textarea>
      <div class="err" id="revErr" role="alert"></div>
      <button class="btn brand" id="revSubmit" style="width:100%;margin-top:10px">Submit Feedback</button>
    </form>

    <div id="revDone" hidden style="text-align:center;padding:12px 0"></div>
  </div>
</div></div>
<script src="/qrcode.js?v=25"></script><script src="/lib.js?v=25"></script><script src="/review.js?v=25"></script>
</body></html>`;

export const KADI_STAFF_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Kadi Staff Rewards PWA · Single-Scan Verification</title><meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Kadi Staff">
<meta name="theme-color" content="#0D1E2D">
<link rel="manifest" id="staffManifest" href="/staff-manifest.webmanifest">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css?v=25">
</head><body class="staff-pwa">
<div class="wrap" style="max-width:490px;padding-top:16px;padding-bottom:44px">
  <div class="nav">
    <span class="logo">Kadi<span>.</span> <span class="badge-pill" id="biz">Staff PWA</span></span>
    <div style="display:flex;gap:8px;align-items:center">
      <button type="button" class="btn small brand" id="installStaffBtn">📲 Install App</button>
      <button type="button" class="btn small" id="logout" hidden>Lock</button>
    </div>
  </div>
  <div id="staffIosHint" class="netbar" hidden style="background:#162D42;color:#FAF6F0;border-color:#F28FB2;margin-bottom:12px">
    📲 <b>Install Kadi Staff App:</b> On iPhone Safari tap <b>Share</b> → <b>Add to Home Screen</b>. On Android/Chrome tap browser menu → <b>Install App</b>.
  </div>
  <div id="net" class="netbar" hidden></div>
  <div id="queueBox"></div>

  <form id="loginF" class="card-box" hidden>
    <span class="badge-pill" style="margin-bottom:10px">PIN-Locked Staff Terminal</span>
    <h3>Unlock Staff Rewards PWA</h3>
    <p class="muted" style="margin-top:4px">Only this authenticated Staff App can verify and burn customer rewards. Regular phone cameras cannot open or fake Kadi reward tokens.</p>
    <div id="slugWrap">
      <label for="venueSlug">Venue Code / Slug</label>
      <input id="venueSlug" placeholder="e.g. 7star-ai-en84" maxlength="64" autocapitalize="none" autocomplete="off" required>
    </div>
    <label for="pin">4–8 Digit Staff PIN</label>
    <input id="pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" title="Enter 4 to 8 digits (0-9)" autocomplete="off" placeholder="e.g. 1234" required>
    <div class="err" id="loginErr" role="alert"></div>
    <button class="btn brand" style="width:100%;margin-top:10px">Unlock Staff Rewards App</button>
  </form>

  <div id="main" hidden>
    <div class="card-box">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        <span class="badge-pill">🔒 Single-Use Protocol · Scans Once Only</span>
        <span class="muted" style="font-size:12px" id="rewardSummary"></span>
      </div>
      <h3 style="margin-bottom:4px">Redeem Customer Reward</h3>
      <p class="muted" style="margin:0 0 12px;font-size:13px">Enter the guest&#39;s <b>6-character 1-Time Reward Code</b> (zero camera needed) or tap Single-Scan Reader below. Token burns immediately after 1 use.</p>

      <video id="cam" playsinline muted hidden style="margin-bottom:10px;border:2px solid #F28FB2"></video>

      <label for="claimIn" style="margin-top:0">1-Time Reward Claim Code (Zero-Camera) or Token</label>
      <div class="row" style="grid-template-columns:1fr auto">
        <input id="claimIn" placeholder="e.g. R7K-94P" maxlength="140" autocapitalize="characters" autocomplete="off" style="font:800 17px ui-monospace,Consolas,monospace;letter-spacing:.12em">
        <button type="button" class="btn primary" id="redeemOnceBtn">✓ Redeem Once</button>
      </div>

      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button type="button" class="btn" style="flex:1" id="nfcBtn" hidden>📡 Tap Guest NFC</button>
        <button type="button" class="btn" style="flex:1" id="scanOnceBtn">🎯 In-App 1-Scan Reader</button>
      </div>
      <div class="err" id="err" role="alert"></div>
    </div>

    <div id="verdictBox"></div>

    <div class="staff-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <h3 style="margin:0;font-size:16px">Recent Single-Use Redemptions</h3>
        <button type="button" class="btn small" id="refreshRedBtn">Refresh</button>
      </div>
      <div id="redemptionsBox" class="muted" style="font-size:13px">No rewards redeemed yet this shift.</div>
    </div>

    <details class="staff-card" id="manualTools">
      <summary style="cursor:pointer;font-weight:700;color:#F4B860">Cash / Manual Till Backup Tools (Member Code Lookup)</summary>
      <div style="margin-top:12px">
        <label for="code" style="margin-top:0">8-Character Member ID (for cash stamps or till settlement)</label>
        <div class="row" style="grid-template-columns:1fr auto">
          <input id="code" placeholder="8-char Member ID" maxlength="14" autocapitalize="characters" autocomplete="off">
          <button type="button" class="btn" id="find">Lookup</button>
        </div>
        <div id="cust"></div>
      </div>
    </details>
  </div>
</div>
<script src="/qrcode.js?v=25"></script><script src="/lib.js?v=25"></script><script src="/staff.js?v=25"></script>
</body></html>`;

export const KADI_POSTER_HTML = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Printable A5 QR &amp; NFC Standee · Kadi</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/style.css?v=25">
</head><body>
<div class="noprint" style="text-align:center;padding:14px;display:flex;gap:8px;justify-content:center;align-items:center;flex-wrap:wrap">
  <button type="button" class="btn primary" id="modeJoin">Loyalty Club Standee</button>
  <button type="button" class="btn" id="modeReview">Tap-to-Review Standee</button>
  <input id="tableIn" aria-label="Optional table number" placeholder="Optional Table # (e.g. T4)" maxlength="24" style="width:205px">
  <button type="button" class="btn brand" id="print">🖨️ Print A5 / Save PDF</button>
</div>
<div id="poster"></div>
<script src="/qrcode.js?v=25"></script><script src="/lib.js?v=25"></script><script src="/poster.js?v=25"></script>
</body></html>`;

export const KADI_SW_JS = `const CACHE = "kadi-trytappi-v2.5-pin-fix";
const SHELL = [
  "/", "/dashboard", "/card", "/join", "/review", "/staff", "/poster", "/privacy", "/terms",
  "/style.css", "/lib.js", "/qrcode.js", "/index.js", "/dashboard.js", "/cardpage.js", "/join.js", "/review.js", "/staff.js", "/poster.js",
  "/icon.svg", "/manifest.webmanifest", "/staff-manifest.webmanifest"
];
function shellFor(path) {
  if (path.startsWith("/c/")) return "/card";
  if (path.startsWith("/j/")) return "/join";
  if (path.startsWith("/review/")) return "/review";
  if (path.startsWith("/staff/")) return "/staff";
  if (path.startsWith("/poster/")) return "/poster";
  return path.replace(/\\/$/, "") || "/";
}
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: "reload" })))))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;
  if (url.pathname.length > 20 && /\\/(manifest\\.webmanifest|icon\\.svg)$/.test(url.pathname)) return;
  const key = req.mode === "navigate" ? shellFor(url.pathname) : url.pathname;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(key, copy));
      }
      return res;
    }).catch(async () => (await caches.match(key)) || new Response("Offline", { status: 503 }))
  );
});`;
