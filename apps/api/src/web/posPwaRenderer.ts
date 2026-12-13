import type { PublicTenantRow } from '../services/domainService.ts';
import { getTenantClientOrigin } from '../services/domainService.ts';
import { moneyConfigFromTenant } from '../lib/countryProfiles.ts';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeAccent(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#DC2626';
}

function buildPwaIconDataUri(businessName: string, accent: string, size: number): string {
  const monogram =
    businessName
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('') || '7S';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0B0E16"/>
        <stop offset="100%" stop-color="#171D2E"/>
      </linearGradient>
    </defs>
    <rect width="256" height="256" rx="56" fill="url(#bg)"/>
    <rect x="14" y="14" width="228" height="228" rx="44" fill="none" stroke="${accent}" stroke-width="6" stroke-opacity="0.75"/>
    <text x="128" y="138" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-weight="900" font-size="88" fill="#F8FAFC">${esc(monogram)}</text>
    <text x="128" y="192" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-weight="800" font-size="28" letter-spacing="4" fill="#E5C07B">POS</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function renderPosManifestJson(tenant: PublicTenantRow): string {
  const accent = safeAccent(tenant.brand_accent);
  const shortName = `${tenant.business_name.slice(0, 18).trim()} POS`;
  return JSON.stringify(
    {
      id: '/pos',
      name: `${tenant.business_name} — Business Hub`,
      short_name: shortName,
      description: `Orders, Stock, Team & Business Assistant for ${tenant.business_name}.`,
      start_url: '/pos',
      scope: '/',
      display: 'standalone',
      orientation: 'any',
      background_color: '#07080C',
      theme_color: '#07080C',
      icons: [
        {
          src: buildPwaIconDataUri(tenant.business_name, accent, 192),
          sizes: '192x192',
          type: 'image/svg+xml',
          purpose: 'any maskable',
        },
        {
          src: buildPwaIconDataUri(tenant.business_name, accent, 512),
          sizes: '512x512',
          type: 'image/svg+xml',
          purpose: 'any maskable',
        },
      ],
    },
    null,
    2
  );
}

export function renderPosServiceWorkerJs(): string {
  return `// 7Star Business App Service Worker (Network-First, Always Fresh)
const SHELL_CACHE = '7star-pos-shell-v7';
const SHELL_URLS = ['/pos', '/pos-manifest.webmanifest'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_URLS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // NEVER cache authenticated, ledger, stock, or public live API endpoints
  if (url.pathname.startsWith('/v1/')) return;
  if (url.pathname === '/pos' || url.pathname === '/pos-manifest.webmanifest') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
`;
}

/**
 * Staff app HTML. Non-Kenyan tenants see their own currency, and the Kenya-only back-office modules
 * (statutory payroll, KRA eTIMS, stock costing in KES, B2B VAT 16%) are hidden until local packs exist.
 */
export function renderStaffPosPwaHtml(tenant: PublicTenantRow): string {
  let html = renderStaffPosPwaHtmlBase(tenant);
  const money = moneyConfigFromTenant(tenant);
  if (money.currency !== 'KES') {
    html = html.split('(KES)').join('(' + money.currency + ')').split('>KES 0<').join('>' + money.currency + ' 0<');
  }
  return html;
}

function renderStaffPosPwaHtmlBase(tenant: PublicTenantRow): string {
  const accent = safeAccent(tenant.brand_accent);
  const origin = getTenantClientOrigin(tenant);
  const hostLabel = origin.replace(/^https:\/\//, '');
  const name = esc(tenant.business_name);
  const initialIndustryMode = tenant.industry_mode ?? 'hospitality';
  const icon192 = buildPwaIconDataUri(tenant.business_name, accent, 192);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#07080C" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="${name} POS" />
  <link rel="manifest" href="/pos-manifest.webmanifest" />
  <link rel="icon" type="image/svg+xml" href="${esc(icon192)}" />
  <link rel="apple-touch-icon" href="${esc(icon192)}" />
  <title>${name} — Business Hub</title>
  <style>
    :root {
      --bg: #07080C;
      --bg2: #0F121B;
      --card: #151926;
      --card2: #1D2335;
      --accent: ${accent};
      --gold: #E5C07B;
      --green: #22C55E;
      --amber: #F59E0B;
      --red: #EF4444;
      --text: #F8FAFC;
      --muted: #94A3B8;
      --border: rgba(255,255,255,0.11);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif;
      background: radial-gradient(circle at top right, rgba(229,192,123,0.09), transparent 45%),
                  radial-gradient(circle at bottom left, rgba(220,38,38,0.09), transparent 45%), var(--bg);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.45;
    }
    a { color: inherit; text-decoration: none; }
    .app-shell { max-width: 1280px; margin: 0 auto; padding: 14px 14px 72px; }
    .topbar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 16px; border-radius: 16px; border: 1px solid var(--border);
      background: rgba(15,18,27,0.92); backdrop-filter: blur(12px); margin-bottom: 14px; flex-wrap: wrap;
    }
    .brand h1 { font-size: 1.08rem; font-weight: 900; letter-spacing: 0.01em; }
    .brand p { font-size: 0.76rem; color: var(--muted); }
    .badge {
      display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
      font-size: 0.74rem; font-weight: 800; border: 1px solid var(--border); background: var(--card2);
    }
    .badge.ok { border-color: rgba(34,197,94,0.45); color: #86EFAC; background: rgba(34,197,94,0.13); }
    .badge.warn { border-color: rgba(245,158,11,0.45); color: #FDE68A; background: rgba(245,158,11,0.13); }
    .badge.err { border-color: rgba(239,68,68,0.45); color: #FCA5A5; background: rgba(239,68,68,0.13); }
    .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; align-items: center; }
    .tab-btn {
      padding: 11px 16px; border-radius: 13px; border: 1px solid var(--border);
      background: var(--card); color: var(--text); font-weight: 800; font-size: 0.9rem; cursor: pointer;
      transition: transform .08s, background .15s, border-color .15s;
    }
    .tab-btn:hover { border-color: rgba(229,192,123,0.5); }
    .tab-btn.active { background: var(--accent); color: #fff; border-color: transparent; box-shadow: 0 6px 18px rgba(220,38,38,0.28); }
    .sub-tabs-drawer {
      display: none; gap: 8px; flex-wrap: wrap; padding: 12px; margin-bottom: 14px;
      border-radius: 14px; background: rgba(15,18,27,0.92); border: 1px solid rgba(229,192,123,0.3);
    }
    .sub-tabs-drawer.open { display: flex; }
    .role-chip-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(112px, 1fr)); gap: 8px; margin: 10px 0 12px;
    }
    .role-chip {
      padding: 10px 8px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg2);
      color: var(--text); font-weight: 800; font-size: 0.82rem; text-align: center; cursor: pointer;
    }
    .role-chip.active, .role-chip:hover {
      border-color: var(--gold); background: rgba(229,192,123,0.16); color: var(--gold);
    }
    .pass-wrap { position: relative; display: flex; align-items: center; }
    .pass-wrap input { padding-right: 74px; }
    .pass-eye-btn {
      position: absolute; right: 6px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--card2); color: var(--gold); font-size: 0.76rem; font-weight: 800; cursor: pointer;
    }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(4,6,11,0.78); backdrop-filter: blur(6px);
      display: none; align-items: center; justify-content: center; padding: 16px; z-index: 999;
    }
    .modal-backdrop.open { display: flex; }
    .modal-card {
      width: 100%; max-width: 620px; max-height: 90vh; overflow-y: auto;
      background: var(--card); border: 1px solid rgba(229,192,123,0.4); border-radius: 18px; padding: 20px;
    }
    .quick-action-bar {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; margin-bottom: 14px;
    }
    .quick-act-card {
      display: flex; align-items: center; gap: 10px; padding: 13px 15px; border-radius: 14px;
      border: 1px solid var(--border); background: var(--card2); color: var(--text); cursor: pointer;
      font-weight: 800; font-size: 0.9rem; text-align: left;
    }
    .quick-act-card:hover { border-color: var(--gold); }
    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: 16px;
      padding: 16px; margin-bottom: 14px;
    }
    .pos-split {
      display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr); gap: 14px; align-items: start;
    }
    @media (max-width: 900px) {
      .pos-split { grid-template-columns: 1fr; }
    }
    .grid { display: grid; gap: 12px; }
    .grid-2 { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
    .grid-3 { grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }
    .grid-4 { grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); }
    .menu-tiles {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 10px; margin-top: 12px;
    }
    .tile {
      display: flex; flex-direction: column; justify-content: space-between; text-align: left;
      padding: 12px; border-radius: 14px; border: 1px solid var(--border); background: var(--bg2);
      color: var(--text); cursor: pointer; min-height: 104px; transition: transform .08s, border-color .12s;
    }
    .tile:active { transform: scale(0.98); }
    .tile:hover { border-color: rgba(229,192,123,0.55); }
    .tile.soldout { opacity: 0.45; cursor: not-allowed; }
    .tile-name { font-weight: 800; font-size: 0.9rem; margin-bottom: 6px; }
    .tile-price { font-weight: 900; color: var(--gold); font-size: 0.96rem; }
    .pill-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .pill {
      padding: 6px 11px; border-radius: 999px; border: 1px solid var(--border);
      background: var(--bg2); color: var(--muted); font-size: 0.78rem; font-weight: 700; cursor: pointer;
    }
    .pill.active { background: rgba(229,192,123,0.18); color: var(--gold); border-color: rgba(229,192,123,0.55); }
    label { display: block; font-size: 0.78rem; color: var(--muted); margin: 8px 0 4px; font-weight: 700; }
    input, select, textarea {
      width: 100%; padding: 10px 12px; border-radius: 11px; border: 1px solid var(--border);
      background: var(--bg2); color: var(--text); font-size: 0.92rem; outline: none;
    }
    input:focus, select:focus, textarea:focus { border-color: var(--gold); }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 7px;
      padding: 11px 15px; border-radius: 12px; border: none; cursor: pointer;
      font-weight: 800; font-size: 0.88rem; background: var(--accent); color: #fff;
    }
    .btn:disabled { opacity: 0.52; cursor: not-allowed; }
    .btn-gold { background: linear-gradient(135deg, #E5C07B, #C69847); color: #0B0D12; }
    .btn-green { background: linear-gradient(135deg, #22C55E, #16A34A); color: #051B0D; }
    .btn-ghost { background: var(--card2); color: var(--text); border: 1px solid var(--border); }
    .btn-sm { padding: 7px 11px; font-size: 0.78rem; border-radius: 9px; }
    .cart-line {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 9px 10px; border-radius: 11px; background: var(--bg2); border: 1px solid var(--border);
    }
    .qty-box { display: inline-flex; align-items: center; gap: 6px; }
    .qty-btn {
      width: 28px; height: 28px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--card2); color: var(--text); font-weight: 900; cursor: pointer;
    }
    .muted { color: var(--muted); font-size: 0.84rem; }
    .msg { padding: 11px 13px; border-radius: 12px; font-size: 0.86rem; margin-top: 10px; display: none; }
    .msg.show { display: block; }
    .msg.ok { background: rgba(34,197,94,0.14); border: 1px solid rgba(34,197,94,0.45); color: #BBF7D0; }
    .msg.warn { background: rgba(245,158,11,0.14); border: 1px solid rgba(245,158,11,0.45); color: #FDE68A; }
    .msg.err { background: rgba(239,68,68,0.14); border: 1px solid rgba(239,68,68,0.45); color: #FECACA; }
    .kpi-val { font-size: 1.32rem; font-weight: 900; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
    th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { color: var(--muted); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; }
    #thermalPrintStage, #tentPrintStage { display: none; }
    .tent-card-preview {
      background: #fff; color: #0B0E16; border-radius: 14px; padding: 14px; text-align: center;
      border: 2px solid rgba(229,192,123,0.7);
    }
    .tent-card-preview svg { width: 138px; height: 138px; display: block; margin: 8px auto; }
    @media print {
      body { background: #fff !important; color: #000 !important; }
      .app-shell { display: none !important; }
      body.print-mode-thermal #thermalPrintStage {
        display: block !important; width: 72mm; margin: 0; padding: 2mm 1mm;
        font-family: 'Courier New', Consolas, monospace; font-size: 12px; color: #000; line-height: 1.32;
      }
      body.print-mode-thermal.paper-58 #thermalPrintStage { width: 48mm; font-size: 11px; }
      body.print-mode-tents #tentPrintStage {
        display: grid !important; grid-template-columns: repeat(2, 1fr); gap: 10mm; padding: 6mm;
        background: #fff; color: #000;
      }
      .print-tent-box {
        border: 2px solid #111; border-radius: 10px; padding: 12px; text-align: center;
        page-break-inside: avoid; break-inside: avoid;
      }
      .print-tent-box svg { width: 150px; height: 150px; display: block; margin: 8px auto; }
    }
  </style>
</head>
<body>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <h1>✨ ${name} — Business Hub</h1>
        <p>${esc(hostLabel)} &bull; Orders &bull; Stock &bull; Team &bull; Profit &amp; Tax</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span id="industryModeBadge" class="badge">🍸 Hospitality OS</span>
        <button id="installPwaBtn" class="btn btn-gold btn-sm" type="button" style="display:none;">📲 Install App</button>
        <button id="offlineSyncBtn" class="btn btn-gold btn-sm" type="button" style="display:none;">🔄 0 Offline Queued</button>
        <button id="topPrinterBtn" class="btn btn-ghost btn-sm" type="button" style="display:none;">🖨 80mm Printer</button>
        <button id="topQuickClockBtn" class="btn btn-ghost btn-sm" type="button" style="display:none;">📍 Clock In</button>
        <button id="topPasswordBtn" class="btn btn-ghost btn-sm" type="button" style="display:none;">🔑 Passwords</button>
        <span id="netBadge" class="badge ok">● Online</span>
        <span id="authBadge" class="badge warn">Sign In</span>
        <button id="logoutBtn" class="btn btn-ghost btn-sm" type="button" style="display:none;">Log Out</button>
      </div>
    </header>

    <section id="loginSection" class="card" style="max-width:520px;margin:20px auto;padding:22px;">
      <h2 style="font-size:1.3rem;">Welcome to ${name}</h2>
      <p class="muted" style="margin-top:4px;">Tap your role below, enter your password, and stay signed in for 7 days.</p>

      <div class="role-chip-grid" id="quickRolePills">
        <button type="button" class="role-chip active" data-pick-user="owner">👑 Owner</button>
        <button type="button" class="role-chip" data-pick-user="manager">👔 Manager</button>
        <button type="button" class="role-chip" data-pick-user="cashier">💵 Cashier</button>
        <button type="button" class="role-chip" data-pick-user="bar">🍸 Bar</button>
        <button type="button" class="role-chip" data-pick-user="kitchen">🍳 Kitchen</button>
        <button type="button" class="role-chip" data-pick-user="dj">🎧 DJ</button>
        <button type="button" class="role-chip" data-pick-user="gate">🛡 Gate</button>
      </div>

      <form id="loginForm" action="javascript:void(0)" style="margin-top:8px;">
        <label for="loginUser">Username</label>
        <input id="loginUser" value="owner" autocomplete="username" placeholder="owner / cashier / bar / kitchen" required />

        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
          <label for="loginPass" style="margin:0;">Password</label>
          <button id="toggleForgotBtn" type="button" style="background:none;border:none;color:var(--gold);font-size:0.78rem;font-weight:700;cursor:pointer;">Forgot password?</button>
        </div>
        <div class="pass-wrap" style="margin-top:4px;">
          <input id="loginPass" type="password" autocomplete="current-password" placeholder="Enter your password" required />
          <button id="toggleLoginPassBtn" class="pass-eye-btn" type="button">👁 Show</button>
        </div>

        <label style="display:flex;align-items:center;gap:8px;margin-top:10px;cursor:pointer;color:var(--text);font-weight:600;">
          <input id="rememberDeviceChk" type="checkbox" checked style="width:auto;" />
          Keep me signed in for 7 days on this phone / computer
        </label>

        <button id="loginBtn" class="btn btn-gold" type="submit" style="width:100%;margin-top:14px;padding:13px;font-size:0.96rem;">
          Sign In &rarr;
        </button>
      </form>

      <form id="mfaForm" action="javascript:void(0)" style="margin-top:12px;display:none;">
        <label for="mfaCode">6-Digit Authenticator Code</label>
        <input id="mfaCode" inputmode="numeric" placeholder="Enter 6-digit code" required />
        <button class="btn btn-gold" type="submit" style="width:100%;margin-top:12px;">Verify &amp; Open App</button>
      </form>

      <div id="forgotPassBox" class="card" style="display:none;margin-top:14px;background:var(--bg2);margin-bottom:0;">
        <h3 style="font-size:0.96rem;">🔑 Reset Forgotten Password</h3>
        <p class="muted" style="font-size:0.8rem;margin-top:3px;">Enter your username or recovery phone/email to receive a 6-digit reset code on WhatsApp.</p>
        <div id="forgotStep1" style="margin-top:8px;">
          <input id="forgotIdentifier" placeholder="Username (e.g. owner) or 0712..." />
          <button id="sendResetCodeBtn" type="button" class="btn btn-gold btn-sm" style="width:100%;margin-top:8px;">Send 6-Digit Reset Code</button>
        </div>
        <div id="forgotStep2" style="display:none;margin-top:10px;">
          <label for="resetOtpCode">6-Digit Code</label>
          <input id="resetOtpCode" inputmode="numeric" maxlength="6" placeholder="123456" />
          <label for="resetNewPass">New Password (12+ chars, e.g. CrownBoss#2026!)</label>
          <div class="pass-wrap">
            <input id="resetNewPass" type="password" placeholder="Create new password" />
            <button id="toggleResetPassBtn" class="pass-eye-btn" type="button">👁 Show</button>
          </div>
          <button id="confirmResetPassBtn" type="button" class="btn btn-green btn-sm" style="width:100%;margin-top:10px;">Save New Password &amp; Sign In</button>
        </div>
      </div>

      <div id="loginMsg" class="msg"></div>
    </section>

    <main id="workspace" style="display:none;">
      <div id="navTabs">
        <div class="tabs">
          <button type="button" class="tab-btn" data-tab="copilot" id="tabBtnCopilot" style="display:none;">🧠 Owner Home</button>
          <button type="button" class="tab-btn active" data-tab="pos" id="tabBtnPos">🍹 Take Order</button>
          <button type="button" class="tab-btn" data-tab="kds" id="tabBtnKds">🍳 Active Orders</button>
          <button type="button" class="tab-btn" data-tab="vertical" id="tabBtnVertical" style="display:none;">🏢 Bookings &amp; Batches</button>
          <button type="button" class="tab-btn" data-tab="blind" id="tabBtnBlind">🔒 Closing Stock Count</button>
          <button type="button" class="tab-btn" data-tab="payroll" id="tabBtnPayroll">⏱ Shift &amp; Payroll</button>
          <button type="button" class="tab-btn" id="toggleMoreTabsBtn" style="display:none;background:var(--card2);color:var(--gold);border-color:rgba(229,192,123,0.4);">⚙️ Back-Office &amp; Setup ▾</button>
        </div>
        <div id="moreTabsDrawer" class="sub-tabs-drawer">
          <button type="button" class="tab-btn" data-tab="launch" id="tabBtnLaunch" style="display:none;">🚀 5-Min Switch, QRs &amp; Printers</button>
          <button type="button" class="tab-btn" data-tab="erp" id="tabBtnErp" style="display:none;">📦 Stock &amp; Portions</button>
          <button type="button" class="tab-btn" data-tab="receiving" id="tabBtnReceiving" style="display:none;">🚚 Supplier Deliveries</button>
          <button type="button" class="tab-btn" data-tab="b2b" id="tabBtnB2b" style="display:none;">💼 Quotes, Invoices &amp; Deals</button>
          <button type="button" class="tab-btn" data-tab="branches" id="tabBtnBranches" style="display:none;">🏬 Branches &amp; Pack Sizes</button>
          <button type="button" class="tab-btn" data-tab="pnl" id="tabBtnPnl" style="display:none;">📈 Expenses &amp; Profit</button>
          <button type="button" class="tab-btn" data-tab="etims" id="tabBtnEtims" style="display:none;">🧾 KRA Tax</button>
        </div>
      </div>

      <!-- TAB 0: SOVEREIGN AI OWNER CO-PILOT & AUTONOMOUS EXCEPTION COCKPIT -->
      <section id="panelCopilot" style="display:none;">
        <div class="quick-action-bar">
          <button type="button" class="quick-act-card" data-jump-tab="pos">
            <span style="font-size:1.35rem;">🍹</span>
            <div><div>Take Walk-In Order</div><div class="muted" style="font-size:0.75rem;font-weight:500;">M-Pesa, Card QR, or Cash</div></div>
          </button>
          <button type="button" class="quick-act-card" data-jump-tab="kds">
            <span style="font-size:1.35rem;">🍳</span>
            <div><div>Live Kitchen &amp; Bar</div><div class="muted" style="font-size:0.75rem;font-weight:500;">See &amp; print active paid orders</div></div>
          </button>
          <button type="button" class="quick-act-card" data-jump-tab="launch">
            <span style="font-size:1.35rem;">🏷</span>
            <div><div>Table QRs, Import &amp; Printers</div><div class="muted" style="font-size:0.75rem;font-weight:500;">Print table tents &amp; pair 80mm printer</div></div>
          </button>
          <button type="button" class="quick-act-card" id="heroOpenPasswordsBtn">
            <span style="font-size:1.35rem;">🔑</span>
            <div><div>Passwords &amp; Team</div><div class="muted" style="font-size:0.75rem;font-weight:500;">Change yours or reset staff logins</div></div>
          </button>
        </div>

        <div class="card" style="background:linear-gradient(135deg, rgba(229,192,123,0.13), rgba(21,25,38,0.96));border-color:rgba(229,192,123,0.4);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <h2 style="font-size:1.18rem;">🧠 Owner Home &amp; AI Business Assistant</h2>
              <p class="muted">Customers order &amp; pay straight from WhatsApp or Table QR. Stock, kitchen tickets, and KRA tax update automatically.</p>
            </div>
            <span id="autonomyStatusBadge" class="badge ok">ALL SYSTEMS RUNNING</span>
          </div>
        </div>

        <div class="card" style="background:linear-gradient(135deg, rgba(34,197,94,0.13), rgba(229,192,123,0.10), rgba(16,19,28,0.96));border-color:rgba(34,197,94,0.45);">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-size:0.78rem;font-weight:900;text-transform:uppercase;letter-spacing:0.06em;color:#86EFAC;">🚀 Extra Revenue &amp; Value Made by 7Star (30 Days)</span>
                <span id="growthRoiMultipleBadge" class="badge ok">Live KES Tracking</span>
              </div>
              <div id="growthHeroTotalKes" style="font-size:1.85rem;font-weight:900;color:var(--gold);margin-top:4px;">KES 0</div>
              <p id="growthHeroSub" class="muted" style="margin-top:2px;">Tracking Ads &rarr; M-Pesa sales, 24/7 digital self-orders, repeat VIP sales, and Google 5-Star visibility.</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button id="btnLaunchFlashBoost" type="button" class="btn btn-gold btn-sm">⚡ Boost Today's Sales</button>
              <button id="btnSendOwnerBrief" type="button" class="btn btn-green btn-sm">📲 Send Money Brief to My WhatsApp</button>
              <button id="btnToggleVisibilitySetup" type="button" class="btn btn-ghost btn-sm">⭐ Google Maps &amp; Owner Phone</button>
            </div>
          </div>

          <div id="growthBreakdownGrid" class="grid grid-4" style="margin-top:14px;"></div>

          <div id="growthBoostBox" class="card" style="display:none;margin-top:12px;margin-bottom:0;background:var(--bg2);border-color:rgba(229,192,123,0.45);">
            <h4 style="font-size:0.95rem;">⚡ 1-Tap Slow-Day Instant Cash Booster (3-Hour Tracked VIP Offer)</h4>
            <p class="muted" style="margin-top:2px;">Sends a tracked offer link to your past buyers. Every resulting M-Pesa order is credited live in KES.</p>
            <div class="grid grid-2" style="margin-top:8px;">
              <div>
                <label for="growthBoostOfferInput">VIP Offer Headline</label>
                <input id="growthBoostOfferInput" value="VIP 3-Hour Flash Treat — Order Now for Priority Bonus" maxlength="160" />
              </div>
              <div>
                <label for="growthBoostSegmentSelect">Who Receives This Offer</label>
                <select id="growthBoostSegmentSelect">
                  <option value="top_regulars">Past Paying Customers &amp; Regulars</option>
                  <option value="vip_gold_diamond">Gold &amp; Diamond VIP Members Only</option>
                  <option value="all_opted_in">All Opted-In Club Members</option>
                </select>
              </div>
            </div>
            <button id="growthBoostConfirmBtn" type="button" class="btn btn-gold" style="margin-top:10px;width:100%;">🚀 Launch 3-Hour Cash Booster Now</button>
          </div>

          <div id="growthSetupBox" class="card" style="display:none;margin-top:12px;margin-bottom:0;background:var(--bg2);">
            <h4 style="font-size:0.95rem;">⭐ Daily 8:00 AM WhatsApp Money Brief &amp; Google Maps 5-Star Link</h4>
            <p class="muted" style="margin-top:2px;">4&ndash;5 star ratings go straight to your Google Maps listing; 1&ndash;3 star feedback comes privately to you with a customer recovery code. Public rating page: <code id="growthReviewLinkDisplay">/review</code></p>
            <div class="grid grid-2" style="margin-top:8px;">
              <div>
                <label for="growthOwnerPhoneInput">Owner WhatsApp Number (for 8:00 AM Daily Brief)</label>
                <input id="growthOwnerPhoneInput" inputmode="tel" placeholder="0712 345 678" />
              </div>
              <div>
                <label for="growthGoogleUrlInput">Your Google Maps Review Link</label>
                <input id="growthGoogleUrlInput" placeholder="https://g.page/r/.../review" />
              </div>
            </div>
            <button id="growthSaveSettingsBtn" type="button" class="btn btn-green" style="margin-top:10px;width:100%;">✅ Save Owner WhatsApp &amp; Google Maps Link</button>
          </div>

          <div id="growthPrivateReviewsBox" class="grid" style="display:none;margin-top:12px;"></div>
          <div id="growthActionMsg" class="msg"></div>
        </div>

        <div class="grid grid-4" id="copilotKpis"></div>

        <div class="pos-split">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3>🎙 Ask Your Business Assistant or Paste Any Expense SMS</h3>
              <button id="copilotMicBtn" type="button" class="btn btn-ghost btn-sm">🎙 Voice Command</button>
            </div>
            <p class="muted" style="margin-top:4px;">Ask about sales, profit, missing stock, or tax, speak a quick update (e.g. <em>"Mark Nyama Platter sold out"</em>), or paste any M-Pesa payment SMS to record an expense in one tap.</p>

            <div class="pill-row" id="copilotQuickPrompts" style="margin-top:10px;">
              <button type="button" class="pill" data-ai-prompt="Give me a 30-day summary of sales, net profit, and best-selling items.">📊 30-Day Profit Summary</button>
              <button type="button" class="pill" data-ai-prompt="Check for any missing stock or closing stock shortages.">🕵️ Stock Loss Check</button>
              <button type="button" class="pill" data-ai-prompt="How much KRA VAT and payroll tax do I owe, and where can I save tax?">🇰🇪 KRA Tax Summary</button>
              <button type="button" class="pill" data-ai-prompt="Prepare supplier restock orders for all low-stock items.">🚚 Restock Low Items</button>
              <button type="button" class="pill" data-ai-prompt="Auto-build stock items and automatic portion tracking from my menu.">⚡ Auto-Setup Stock Tracking</button>
            </div>

            <form id="copilotForm" style="margin-top:10px;">
              <textarea id="copilotPromptInput" rows="3" placeholder="Ask anything or paste an M-Pesa SMS (e.g. 'SJC84KPLC1 Confirmed. Ksh18,500.00 paid to KENYA POWER...')"></textarea>
              <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
                <button id="copilotAskBtn" type="submit" class="btn btn-gold" style="flex:1;">✨ Ask Assistant</button>
                <button id="refreshCockpitBtn" type="button" class="btn btn-ghost">↻ Refresh</button>
              </div>
            </form>

            <div id="copilotProposedCard" class="card" style="display:none;margin-top:12px;background:var(--bg2);border-color:rgba(34,197,94,0.5);margin-bottom:0;"></div>
            <div id="copilotAnswerBox" class="card" style="display:none;margin-top:12px;background:var(--bg2);white-space:pre-line;font-size:0.9rem;margin-bottom:0;"></div>
            <div id="copilotMsg" class="msg"></div>
          </div>

          <div class="card">
            <h3>⚡ Action Items (1-Tap Approval)</h3>
            <p class="muted">Everything runs automatically in the background. Only items needing your decision appear here.</p>
            <div id="copilotExceptionsBox" class="grid" style="margin-top:12px;">
              <div class="muted">Loading business summary...</div>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 1: STAFF TAP-POS -->
      <section id="panelPos">
        <div class="pos-split">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 id="posCatalogHeading">Tap Menu Items</h3>
              <button id="reloadMenuBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Menu</button>
            </div>
            <form id="barcodeQuickScanForm" style="display:flex;gap:8px;margin-top:10px;">
              <input id="posBarcodeScanInput" autocomplete="off" placeholder="🔍 Scan USB/Bluetooth Barcode or Enter SKU + Enter" />
              <button id="posBarcodeScanBtn" type="submit" class="btn btn-gold btn-sm" style="white-space:nowrap;">Scan / Add</button>
            </form>
            <input id="menuSearch" placeholder="Search drinks, bottles, platters, SKU..." style="margin-top:8px;" />
            <div id="catPills" class="pill-row"></div>
            <div id="menuGrid" class="menu-tiles">
              <div class="muted">Loading live venue menu...</div>
            </div>
          </div>

          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <h3>Current Order Ticket</h3>
              <button id="clearCartBtn" type="button" class="btn btn-ghost btn-sm">Clear</button>
            </div>

            <label id="posLocationLabel">Table / Zone</label>
            <div class="pill-row" id="quickTablePills" style="margin-top:4px;margin-bottom:8px;">
              <button type="button" class="pill active" data-table="Counter">Counter</button>
              <button type="button" class="pill" data-table="Main Floor">Main Floor</button>
              <button type="button" class="pill" data-table="VIP-1">VIP-1</button>
              <button type="button" class="pill" data-table="VIP-2">VIP-2</button>
            </div>
            <input id="posTable" value="Counter" placeholder="VIP-1 or Counter" />

            <div class="grid grid-2" style="margin-top:4px;">
              <div>
                <label for="posGuestName">Guest Name</label>
                <input id="posGuestName" value="Walk-In Guest" placeholder="Alex Kamau" />
              </div>
              <div>
                <label for="posGuestPhone">Customer M-Pesa Phone</label>
                <input id="posGuestPhone" inputmode="tel" placeholder="0712 345 678" />
              </div>
            </div>

            <div id="cartList" class="grid" style="margin-top:12px;"></div>

            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">
              <span style="font-weight:800;color:var(--muted);">Order Total</span>
              <span id="cartTotalLabel" style="font-size:1.45rem;font-weight:900;color:var(--gold);">KES 0</span>
            </div>

            <div style="margin-top:12px;display:grid;gap:8px;">
              <button id="stkCheckoutBtn" type="button" class="btn btn-green" style="width:100%;padding:13px;">
                📲 Send M-Pesa Payment Prompt
              </button>
              <button id="cardPayTableBtn" type="button" class="btn" style="width:100%;background:linear-gradient(135deg,#2563EB,#1D4ED8);">
                💳 Show Customer QR / Card Payment
              </button>
              <button id="toggleImmediateBtn" type="button" class="btn btn-gold" style="width:100%;display:none;">
                💵 Record Cash / 💳 Card Machine / 🧾 Till Payment
              </button>
            </div>

            <div id="immediatePayBox" class="card" style="margin-top:10px;display:none;background:var(--bg2);margin-bottom:0;">
              <h4 style="font-size:0.9rem;margin-bottom:6px;">Record Counter Payment</h4>
              <div class="grid grid-2">
                <div>
                  <label for="immMethod">Payment Method</label>
                  <select id="immMethod">
                    <option value="cash">Cash (KES)</option>
                    <option value="card_pdq">Card Machine (Visa / Mastercard)</option>
                    <option value="manual_till">Confirmed M-Pesa Till Code</option>
                  </select>
                </div>
                <div>
                  <label for="immPaidKes">Amount Received (KES)</label>
                  <input id="immPaidKes" type="number" min="0" step="1" />
                </div>
              </div>
              <div id="cashChangeHint" class="muted" style="margin-top:6px;color:#86EFAC;font-weight:700;"></div>
              <label for="immReceipt">Receipt / Reference Code</label>
              <input id="immReceipt" placeholder="Auto-filled for Cash or enter M-Pesa / Card ref" />
              <button id="confirmImmediateBtn" type="button" class="btn btn-gold" style="width:100%;margin-top:10px;">
                ✅ Confirm Payment &amp; Send Order
              </button>
            </div>

            <div id="liveOrderMonitor" class="card" style="margin-top:10px;display:none;background:var(--bg2);border-color:rgba(229,192,123,0.45);margin-bottom:0;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong id="monOrderRef">ORD-000000</strong>
                <span id="monStatusBadge" class="badge warn">AWAITING PIN</span>
              </div>
              <p id="monDetail" class="muted" style="margin-top:6px;"></p>
              <div id="monQrContainer" style="display:none;margin-top:10px;text-align:center;background:#fff;color:#0B0E16;padding:12px;border-radius:12px;"></div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
                <button id="monResendStkBtn" type="button" class="btn btn-ghost btn-sm">Resend STK Prompt</button>
                <button id="monPrintReceiptBtn" type="button" class="btn btn-ghost btn-sm">🖨 Print 80mm Receipt</button>
                <button id="monNewOrderBtn" type="button" class="btn btn-gold btn-sm">Start Next Order</button>
              </div>
            </div>

            <div id="posMsg" class="msg"></div>
          </div>
        </div>
      </section>

      <!-- TAB 2: ANTI-THEFT BLIND CLOSING STOCK COUNT -->
      <section id="panelBlind" style="display:none;">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div>
              <h2>🔒 Closing Physical Stock Count</h2>
              <p class="muted">Enter physical sealed bottles/packs and open units on the shelf at close of shift.</p>
            </div>
            <button id="reloadBlindBtn" type="button" class="btn btn-ghost btn-sm">↻ Reload Sheet</button>
          </div>

          <div class="grid grid-3" style="margin-top:12px;">
            <div>
              <label for="blindStation">Station Sheet</label>
              <select id="blindStation">
                <option value="all">All Stations</option>
                <option value="bar">Bar (Liquor, Beer &amp; Mixers)</option>
                <option value="kitchen">Kitchen (Meats &amp; Portions)</option>
              </select>
            </div>
            <div>
              <label for="blindShiftLabel">Shift Label</label>
              <input id="blindShiftLabel" value="Closing Blind Shift Count" placeholder="Saturday 4:00 AM Close" />
            </div>
            <div>
              <label for="blindNotes">Handover Notes (Optional)</label>
              <input id="blindNotes" placeholder="e.g. 1 broken glass logged earlier" />
            </div>
          </div>

          <div id="blindItemsContainer" class="grid" style="margin-top:14px;">
            <div class="muted">Loading blind count sheet...</div>
          </div>

          <div style="margin-top:16px;display:flex;justify-content:flex-end;">
            <button id="submitBlindBtn" type="button" class="btn btn-gold" style="padding:13px 22px;">
              🔒 Save Closing Stock Count
            </button>
          </div>
          <div id="blindMsg" class="msg"></div>
        </div>
      </section>

      <!-- TAB 3: LIVE STATION KDS -->
      <section id="panelKds" style="display:none;">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <h2>🍳 Active Paid Orders</h2>
              <p class="muted">Confirmed paid orders appear here automatically in the order received. Connect a receipt printer for hands-free paper tickets.</p>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--gold);font-size:0.8rem;">
                <input id="autoPrintKdsToggle" type="checkbox" style="width:auto;" /> 🖨 Auto-Print New Order Tickets
              </label>
              <button id="kdsPairPrinterBtn" type="button" class="btn btn-ghost btn-sm">🔌 Connect Printer</button>
              <button id="reloadKdsBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Orders</button>
            </div>
          </div>
          <div id="kdsList" class="grid" style="margin-top:12px;"></div>
          <div id="kdsMsg" class="msg"></div>
        </div>
      </section>

      <!-- TAB 4: MANAGER / OWNER STOCK ERP, RECIPE BOM & SHRINKAGE FORENSICS -->
      <section id="panelErp" style="display:none;">
        <div class="grid grid-4" id="erpKpis"></div>

        <div class="grid grid-2">
          <!-- Raw Stock Upsert -->
          <div class="card">
            <h3>1. Stock Items (Bottles, Packs &amp; Ingredients)</h3>
            <p class="muted">Track drinks in <code>ml</code> (e.g. 750 ml bottle), food portions in <code>g</code> (e.g. 1000 g per kg), and packaged items in <code>unit</code>.</p>
            <form id="upsertStockForm" style="margin-top:8px;">
              <div class="grid grid-3">
                <div>
                  <label for="stCode">Stock Code</label>
                  <input id="stCode" placeholder="LIQ-JAMESON-ML" required />
                </div>
                <div>
                  <label for="stName">Item Name</label>
                  <input id="stName" placeholder="Jameson Irish Whiskey (750ml)" required />
                </div>
                <div>
                  <label for="stBarcode">EAN / Case Barcode</label>
                  <input id="stBarcode" placeholder="5011007003234" />
                </div>
              </div>
              <div class="grid grid-3">
                <div>
                  <label for="stStation">Station</label>
                  <select id="stStation">
                    <option value="bar">Bar</option>
                    <option value="kitchen">Kitchen</option>
                    <option value="dj">DJ / Merch</option>
                  </select>
                </div>
                <div>
                  <label for="stUnit">Base Unit</label>
                  <select id="stUnit">
                    <option value="ml">Milliliters (ml)</option>
                    <option value="g">Grams (g)</option>
                    <option value="unit">Single Units</option>
                  </select>
                </div>
                <div>
                  <label for="stPackSize">Pack Size</label>
                  <input id="stPackSize" type="number" min="1" value="750" required />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="stCostKes">Wholesale Cost / Pack (KES)</label>
                  <input id="stCostKes" type="number" min="0" value="2800" required />
                </div>
                <div>
                  <label for="stRetailKes">Retail Yield / Pack (KES)</label>
                  <input id="stRetailKes" type="number" min="0" value="6250" required />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="stInitialQty">Opening Raw Qty (New Item)</label>
                  <input id="stInitialQty" type="number" min="0" value="3000" />
                </div>
                <div>
                  <label for="stParQty">Low-Stock Par Alert Qty</label>
                  <input id="stParQty" type="number" min="0" value="1500" />
                </div>
              </div>
              <button class="btn btn-gold" type="submit" style="margin-top:12px;width:100%;">Save Raw Stock Item</button>
            </form>
            <div id="stockFormMsg" class="msg"></div>
          </div>

          <!-- Recipe BOM Builder -->
          <div class="card">
            <h3>2. Automatic Stock Deduction per Sale</h3>
            <p class="muted">Set how much stock is used per sale (e.g. Double Shot = <code>60 ml</code>, Bottle = <code>750 ml</code>, Platter = <code>600 g</code>).</p>
            <form id="bomForm" style="margin-top:8px;">
              <label for="bomMenuSelect">Menu Item</label>
              <select id="bomMenuSelect" required></select>
              <div class="grid grid-2">
                <div>
                  <label for="bomStockSelect">Raw Stock Ingredient</label>
                  <select id="bomStockSelect" required></select>
                </div>
                <div>
                  <label for="bomQty">Deplete Qty per 1 Sale</label>
                  <input id="bomQty" type="number" min="1" value="60" required />
                </div>
              </div>
              <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
                <button id="addBomDraftBtn" type="button" class="btn btn-ghost btn-sm">+ Add Ingredient to Recipe</button>
                <button id="clearBomDraftBtn" type="button" class="btn btn-ghost btn-sm">Clear Recipe Lines</button>
              </div>
              <div id="bomDraftList" class="grid" style="margin-top:10px;"></div>
              <button class="btn btn-gold" type="submit" style="margin-top:12px;width:100%;">Save Portion &amp; Margin</button>
            </form>
            <div id="bomMsg" class="msg"></div>
          </div>
        </div>

        <!-- Live Raw Stock Inventory & Quick Restock -->
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3>Live Raw Stock Levels &amp; Delivery Restock</h3>
            <button id="refreshErpBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh ERP Data</button>
          </div>
          <div style="overflow-x:auto;margin-top:10px;">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Station</th>
                  <th>Expected Stock</th>
                  <th>Pack Cost / Retail</th>
                  <th>Stock Value</th>
                  <th>Quick Action</th>
                </tr>
              </thead>
              <tbody id="erpStockTbody">
                <tr><td colspan="6" class="muted">Loading stock ledger...</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Menu Recipe Margins Table -->
        <div class="card">
          <h3>Item Cost &amp; Profit Margins</h3>
          <div style="overflow-x:auto;margin-top:10px;">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Selling Price</th>
                  <th>Stock Used per Sale</th>
                  <th>Unit Cost</th>
                  <th>Profit Margin</th>
                </tr>
              </thead>
              <tbody id="erpRecipesTbody">
                <tr><td colspan="5" class="muted">Loading item margins...</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Closing Stock Variance -->
        <div class="card">
          <h3>🔍 Closing Stock Variance Report</h3>
          <p class="muted">Comparison of expected stock versus physical closing counts submitted by staff.</p>
          <div id="erpBlindForensics" class="grid" style="margin-top:10px;"></div>
        </div>
      </section>

      <!-- TAB 5: SUPPLIER PROCUREMENT, BARCODE GOODS RECEIVED NOTES (GRN) & PAYABLES -->
      <section id="panelReceiving" style="display:none;">
        <div class="grid grid-2">
          <div class="card">
            <h3>1. Supplier Registry &amp; KRA PIN</h3>
            <p class="muted">Register beverage distributors &amp; butcheries with their 11-character KRA PIN so 16% Input VAT is claimable on deliveries.</p>
            <form id="supplierForm" style="margin-top:8px;">
              <div class="grid grid-2">
                <div>
                  <label for="supName">Supplier Name</label>
                  <input id="supName" placeholder="EABL / Viva Global Distributors" required />
                </div>
                <div>
                  <label for="supPin">Supplier KRA PIN</label>
                  <input id="supPin" placeholder="P051234567X" />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="supPhone">Contact Phone</label>
                  <input id="supPhone" placeholder="0712 345 678" />
                </div>
                <div>
                  <label for="supTerms">Credit Terms (Days)</label>
                  <input id="supTerms" type="number" min="0" value="14" />
                </div>
              </div>
              <button class="btn btn-gold" type="submit" style="margin-top:12px;width:100%;">Save Supplier</button>
            </form>
            <div id="supMsg" class="msg"></div>
          </div>

          <div class="card">
            <h3>2. Record Supplier Delivery</h3>
            <p class="muted">Scan barcodes or select delivered items. Updates your stock automatically and flags any supplier price increases.</p>
            <form id="grnForm" style="margin-top:8px;">
              <div class="grid grid-2">
                <div>
                  <label for="grnSupplier">Supplier</label>
                  <select id="grnSupplier" required></select>
                </div>
                <div>
                  <label for="grnInvRef">Delivery / Invoice Ref</label>
                  <input id="grnInvRef" placeholder="INV-2026-8841" />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="grnEtimsCu">Supplier KRA eTIMS CU Invoice No</label>
                  <input id="grnEtimsCu" placeholder="KRACU01000234/8841" />
                </div>
                <div>
                  <label for="grnPaidKes">Paid on Delivery (KES)</label>
                  <input id="grnPaidKes" type="number" min="0" value="0" />
                </div>
              </div>

              <label for="barcodeScanInput">Scan EAN Barcode or Enter Stock Code</label>
              <div style="display:flex;gap:8px;">
                <input id="barcodeScanInput" placeholder="Scan barcode (e.g. 5011007003234) or code..." />
                <button id="barcodeLookupBtn" type="button" class="btn btn-ghost">Scan / Add</button>
              </div>

              <div class="grid grid-3" style="margin-top:6px;">
                <div>
                  <label for="grnStockSelect">Or Select Item</label>
                  <select id="grnStockSelect"></select>
                </div>
                <div>
                  <label for="grnPacks">Received Packs</label>
                  <input id="grnPacks" type="number" min="1" value="6" />
                </div>
                <div>
                  <label for="grnPackCost">Invoice Cost / Pack (KES)</label>
                  <input id="grnPackCost" type="number" min="0" value="3000" />
                </div>
              </div>
              <button id="addGrnLineBtn" type="button" class="btn btn-ghost btn-sm" style="margin-top:8px;">+ Add Delivery Line</button>

              <div id="grnDraftList" class="grid" style="margin-top:10px;"></div>
              <button class="btn btn-green" type="submit" style="margin-top:12px;width:100%;">
                🚚 Save Delivery &amp; Update Stock
              </button>
            </form>
            <div id="grnMsg" class="msg"></div>
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3>Supplier Payables &amp; Claimable Input VAT Summary</h3>
            <button id="refreshReceivingBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Receiving</button>
          </div>
          <div style="overflow-x:auto;margin-top:10px;">
            <table>
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>KRA PIN</th>
                  <th>GRNs</th>
                  <th>Total Purchased</th>
                  <th>Outstanding Payable</th>
                  <th>16% Input VAT Claimable</th>
                </tr>
              </thead>
              <tbody id="suppliersTbody">
                <tr><td colspan="6" class="muted">Loading suppliers...</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <h3>Recent Goods Received Notes (GRNs) &amp; Price-Creep Audit</h3>
          <div id="grnHistoryBox" class="grid" style="margin-top:10px;"></div>
        </div>
      </section>

      <!-- TAB 6: KRA eTIMS OSCU TAX COMPLIANCE & VAT RETURN ENGINE -->
      <section id="panelEtims" style="display:none;">
        <div class="grid grid-4" id="etimsKpis"></div>

        <div class="grid grid-2">
          <div class="card">
            <h3>🧾 Issue Official KRA eTIMS Tax Invoice (QR)</h3>
            <p class="muted">Generate a sequential KRA eTIMS receipt for any settled order, with optional Corporate Buyer KRA PIN for client tax deduction.</p>
            <form id="issueEtimsForm" style="margin-top:8px;">
              <label for="etimsOrderSelect">Settled Order</label>
              <select id="etimsOrderSelect" required></select>
              <div class="grid grid-2">
                <div>
                  <label for="etimsBuyerPin">Buyer KRA PIN (Optional Corporate)</label>
                  <input id="etimsBuyerPin" placeholder="P051234567X" />
                </div>
                <div>
                  <label for="etimsBuyerName">Buyer / Company Name</label>
                  <input id="etimsBuyerName" placeholder="Alex Kamau / Acme Kenya Ltd" />
                </div>
              </div>
              <button class="btn btn-gold" type="submit" style="margin-top:12px;width:100%;">
                🧾 Generate KRA eTIMS Tax Invoice &amp; QR
              </button>
            </form>
            <div id="etimsIssueMsg" class="msg"></div>
            <div id="etimsPreviewCard" class="card" style="display:none;margin-top:12px;background:var(--bg2);margin-bottom:0;"></div>
          </div>

          <div class="card" id="etimsConfigCard" style="display:none;">
            <h3>🔐 KRA eTIMS Tax Setup (Owner)</h3>
            <p class="muted">Connect your business KRA PIN and branch details to issue official tax invoices automatically.</p>
            <form id="etimsConfigForm" style="margin-top:8px;">
              <div class="grid grid-3">
                <div>
                  <label for="cfgKraPin">Venue KRA PIN</label>
                  <input id="cfgKraPin" placeholder="P051234567X" required />
                </div>
                <div>
                  <label for="cfgBhfId">Branch ID</label>
                  <input id="cfgBhfId" value="00" maxlength="2" required />
                </div>
                <div>
                  <label for="cfgEnv">Environment</label>
                  <select id="cfgEnv">
                    <option value="sandbox">KRA Sandbox</option>
                    <option value="production">KRA Production</option>
                  </select>
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="cfgSerial">OSCU Device / SDC Serial</label>
                  <input id="cfgSerial" placeholder="KRACU01000001" />
                </div>
                <div>
                  <label for="cfgTaxType">Default VAT Code</label>
                  <select id="cfgTaxType">
                    <option value="B">Code B — Standard 16% VAT</option>
                    <option value="E">Code E — 8% VAT</option>
                    <option value="A">Code A — VAT Exempt</option>
                    <option value="C">Code C — Zero-Rated 0%</option>
                  </select>
                </div>
              </div>
              <label for="cfgOscuUrl">KRA eTIMS Service URL (Optional)</label>
              <input id="cfgOscuUrl" placeholder="https://etims-api.kra.go.ke/etims-api" />
              <label for="cfgCmcKey">KRA Communication Key (Leave blank to keep saved key)</label>
              <input id="cfgCmcKey" type="password" placeholder="Enter your KRA communication key" />
              <button class="btn btn-gold" type="submit" style="margin-top:12px;width:100%;">Save KRA eTIMS Configuration</button>
            </form>
            <div id="etimsCfgMsg" class="msg"></div>
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3>Sequential KRA eTIMS Fiscal Invoice &amp; Credit Note Register</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button id="retryOscuBtn" type="button" class="btn btn-ghost btn-sm" style="display:none;">↻ Flush Queued to KRA OSCU</button>
              <button id="downloadVatCsvBtn" type="button" class="btn btn-gold btn-sm">⬇ Download KRA VAT Return CSV</button>
            </div>
          </div>
          <div style="overflow-x:auto;margin-top:10px;">
            <table>
              <thead>
                <tr>
                  <th>Seq #</th>
                  <th>CU Invoice No</th>
                  <th>Order</th>
                  <th>Buyer / PIN</th>
                  <th>Taxable</th>
                  <th>16% VAT</th>
                  <th>Gross KES</th>
                  <th>OSCU Status</th>
                </tr>
              </thead>
              <tbody id="etimsInvoicesTbody">
                <tr><td colspan="8" class="muted">Loading fiscal register...</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- TAB 7: GEOFENCED SHIFT ATTENDANCE & KENYAN STATUTORY PAYROLL -->
      <section id="panelPayroll" style="display:none;">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <h2>⏱ Staff Shift Clock</h2>
              <p class="muted">Tap Clock In when arriving on site and Clock Out when finishing your shift.</p>
            </div>
            <span id="myShiftBadge" class="badge warn">Checking Shift...</span>
          </div>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px;">
            <input id="clockNoteInput" placeholder="Optional shift note (e.g. Main Bar Night Shift)" style="max-width:340px;" />
            <button id="clockInBtn" type="button" class="btn btn-green">📍 Verify GPS &amp; Clock In</button>
            <button id="clockOutBtn" type="button" class="btn btn-gold" style="display:none;">⏹ Complete Shift &amp; Clock Out</button>
          </div>
          <div id="clockMsg" class="msg"></div>
          <div id="myRecentShifts" class="grid" style="margin-top:12px;"></div>
        </div>

        <div id="managerRosterBox" class="card" style="display:none;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3>Live Venue Attendance &amp; Geofence Audit</h3>
            <span id="rosterSummaryBadge" class="badge ok">0 On Duty</span>
          </div>
          <div style="overflow-x:auto;margin-top:10px;">
            <table>
              <thead>
                <tr>
                  <th>Staff</th>
                  <th>Role</th>
                  <th>Clock In</th>
                  <th>Duration</th>
                  <th>Geofence</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody id="rosterTbody">
                <tr><td colspan="6" class="muted">Loading attendance...</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div id="ownerPayrollBox" style="display:none;">
          <div class="grid grid-2">
            <div class="card">
              <h3>1. Staff Compensation &amp; Sales Commission Profile</h3>
              <p class="muted">Configure Monthly Salaried (PAYE / SHIF / NSSF / Housing Levy) or Casual Daily shift rates + automatic settled POS sales commission.</p>
              <form id="compProfileForm" style="margin-top:8px;">
                <label for="cpStaffSelect">Staff Member</label>
                <select id="cpStaffSelect" required></select>
                <div class="grid grid-2">
                  <div>
                    <label for="cpType">Contract Type</label>
                    <select id="cpType">
                      <option value="monthly_salaried">Monthly Salaried (Statutory)</option>
                      <option value="casual_daily">Casual Daily Shift Rate</option>
                    </select>
                  </div>
                  <div>
                    <label for="cpBaseKes">Monthly / Daily Rate (KES)</label>
                    <input id="cpBaseKes" type="number" min="0" value="35000" required />
                  </div>
                </div>
                <div class="grid grid-3">
                  <div>
                    <label for="cpCommPct">Sales Comm (%)</label>
                    <input id="cpCommPct" type="number" min="0" max="50" step="0.5" value="2" />
                  </div>
                  <div>
                    <label for="cpPhone">M-Pesa Payout Phone</label>
                    <input id="cpPhone" placeholder="0712 345 678" />
                  </div>
                  <div>
                    <label for="cpKraPin">Employee KRA PIN</label>
                    <input id="cpKraPin" placeholder="A012345678Z" />
                  </div>
                </div>
                <button class="btn btn-gold" type="submit" style="margin-top:12px;width:100%;">Save Compensation Profile</button>
              </form>
              <div id="cpMsg" class="msg"></div>
            </div>

            <div class="card">
              <h3>2. Run Kenyan Statutory Payroll (PAYE / SHIF / NSSF / AHL)</h3>
              <p class="muted">Automatically pulls verified clocked shifts &amp; settled POS sales for the selected window and generates M-Pesa B2C + KRA P10 CSV.</p>
              <form id="payrollRunForm" style="margin-top:8px;">
                <label for="prLabel">Payroll Period Label</label>
                <input id="prLabel" value="Monthly Payroll Run" placeholder="December 2026 Payroll" required />
                <div class="grid grid-2">
                  <div>
                    <label for="prDaysBack">Lookback Window (Days)</label>
                    <input id="prDaysBack" type="number" min="1" max="62" value="30" required />
                  </div>
                  <div style="display:flex;align-items:flex-end;">
                    <button class="btn btn-green" type="submit" style="width:100%;">🇰🇪 Generate Approved Payroll Run</button>
                  </div>
                </div>
              </form>
              <div id="prMsg" class="msg"></div>
              <div style="overflow-x:auto;margin-top:12px;">
                <table>
                  <thead>
                    <tr>
                      <th>Staff</th>
                      <th>Type</th>
                      <th>Base KES</th>
                      <th>Comm</th>
                    </tr>
                  </thead>
                  <tbody id="compProfilesTbody"></tbody>
                </table>
              </div>
            </div>
          </div>

          <div class="card">
            <h3>Approved Payroll Runs &amp; M-Pesa B2C / KRA P10 Exports</h3>
            <div id="payrollRunsList" class="grid" style="margin-top:10px;"></div>
          </div>
        </div>
      </section>

      <!-- TAB 8: OPERATING EXPENSES (OPEX) & REAL-TIME EXECUTIVE P&L -->
      <section id="panelPnl" style="display:none;">
        <div class="grid grid-4" id="pnlKpis"></div>

        <div class="grid grid-2">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3>📊 Real-Time Executive Profit &amp; Loss (30-Day Rolling)</h3>
              <button id="downloadPnlCsvBtn" type="button" class="btn btn-gold btn-sm">⬇ Export Accountant P&amp;L CSV</button>
            </div>
            <div style="overflow-x:auto;margin-top:10px;">
              <table>
                <tbody id="pnlStatementTbody">
                  <tr><td class="muted">Loading 30-day profit &amp; loss summary...</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <h3>Record Operating Expense (OPEX &amp; Input VAT)</h3>
            <p class="muted">Log Rent, KPLC/Generator Fuel, DJ/Artist Fees, Security, or County Permits. Include Vendor KRA PIN + eTIMS CU No to claim 16% Input VAT.</p>
            <form id="opexForm" style="margin-top:8px;">
              <div class="grid grid-2">
                <div>
                  <label for="oxCat">Expense Category</label>
                  <select id="oxCat">
                    <option value="utilities_power">KPLC Power / Generator Fuel</option>
                    <option value="rent">Venue Commercial Rent</option>
                    <option value="entertainment_dj">DJ / Live Band / MC</option>
                    <option value="security">Security &amp; Bouncers</option>
                    <option value="licenses_permits">County Liquor / NEMA / Music Permits</option>
                    <option value="repairs_maintenance">Repairs &amp; Sound Maintenance</option>
                    <option value="cleaning_supplies">Cleaning &amp; Washroom Supplies</option>
                    <option value="marketing">Marketing &amp; Promotions</option>
                    <option value="transport_logistics">Transport &amp; Logistics</option>
                    <option value="other">Other Operating Expense</option>
                  </select>
                </div>
                <div>
                  <label for="oxAmount">Amount (KES)</label>
                  <input id="oxAmount" type="number" min="1" placeholder="15000" required />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="oxVendor">Vendor / Payee Name</label>
                  <input id="oxVendor" placeholder="Kenya Power (KPLC) / DJ Fully Focus" required />
                </div>
                <div>
                  <label for="oxMethod">Paid Via</label>
                  <select id="oxMethod">
                    <option value="mpesa_stk">M-Pesa Business / Till</option>
                    <option value="cash">Petty Cash</option>
                    <option value="card_pdq">Bank / Card</option>
                  </select>
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="oxPin">Vendor KRA PIN (Optional 16% VAT)</label>
                  <input id="oxPin" placeholder="P051234567X" />
                </div>
                <div>
                  <label for="oxCu">Vendor eTIMS CU Invoice No</label>
                  <input id="oxCu" placeholder="KRACU010099/5521" />
                </div>
              </div>
              <label for="oxDesc">Description / Payment Ref</label>
              <input id="oxDesc" placeholder="Weekend generator diesel &amp; token top-up" />
              <button class="btn btn-gold" type="submit" style="margin-top:12px;width:100%;">Record Operating Expense</button>
            </form>
            <div id="oxMsg" class="msg"></div>
          </div>
        </div>

        <div class="card">
          <h3>Recent Operating Expenses Ledger</h3>
          <div style="overflow-x:auto;margin-top:10px;">
            <table>
              <thead>
                <tr>
                  <th>Ref</th>
                  <th>Category</th>
                  <th>Vendor</th>
                  <th>Gross KES</th>
                  <th>16% Input VAT</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody id="opexTbody">
                <tr><td colspan="6" class="muted">Loading expenses...</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="grid grid-2">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <h3>⚖️ Accountant Balance Sheet &amp; Trial Balance</h3>
                <p class="muted">Automatically balanced in KES for your accountant and annual tax filing.</p>
              </div>
              <button id="downloadCpaCsvBtn" type="button" class="btn btn-gold btn-sm">⬇ Export CPA Pack CSV</button>
            </div>
            <div id="cpaBalanceBadge" class="pill-row" style="margin-top:8px;"></div>
            <div style="overflow-x:auto;margin-top:10px;">
              <table>
                <thead>
                  <tr>
                    <th>Code &amp; Account</th>
                    <th>Type</th>
                    <th style="text-align:right;">Debit (KES)</th>
                    <th style="text-align:right;">Credit (KES)</th>
                  </tr>
                </thead>
                <tbody id="cpaPackTbody">
                  <tr><td colspan="4" class="muted">Loading accountant pack...</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <h3>🏦 M-Pesa Till &amp; Bank Statement Auto-Matcher</h3>
            <p class="muted">Paste statement lines (<code>ReceiptCode, AmountKES, Details</code>) to check every transaction against your sales and expenses.</p>
            <form id="reconForm" style="margin-top:8px;">
              <label for="reconSourceSelect">Statement Type</label>
              <select id="reconSourceSelect">
                <option value="mpesa_till">M-Pesa Buy Goods / Paybill Statement</option>
                <option value="bank_account">Business Bank Statement</option>
              </select>
              <label for="reconCsvTextarea">Paste Statement Rows (Receipt, Amount in KES, Note)</label>
              <textarea id="reconCsvTextarea" rows="4" style="font-family:monospace;font-size:0.82rem;" placeholder="SJC991A2B3, 4500, Table 4 payment&#10;SJC991KPLC, 18500, Kenya Power bill"></textarea>
              <button type="submit" class="btn btn-gold" style="margin-top:10px;width:100%;">🔍 Match Statement Lines</button>
            </form>
            <div id="reconMsg" class="msg"></div>
            <div id="reconResultBox" class="grid" style="margin-top:10px;"></div>
          </div>
        </div>

        <div class="card" id="b2cOwnerCard" style="display:none;">
          <h3>📲 Owner 1-Tap Mobile Payouts (Salaries &amp; Suppliers)</h3>
          <p class="muted">Approve and record direct M-Pesa payouts for staff payroll runs, supplier deliveries, or service vendors. Restricted strictly to the Business Owner.</p>
          <div class="grid grid-2" style="margin-top:10px;">
            <form id="b2cForm">
              <div class="grid grid-2">
                <div>
                  <label for="b2cTypeSelect">Payout Purpose</label>
                  <select id="b2cTypeSelect">
                    <option value="supplier_bill">Supplier Delivery Bill</option>
                    <option value="payroll_run">Staff Payroll Run</option>
                    <option value="adhoc_vendor">Direct Service Vendor</option>
                  </select>
                </div>
                <div>
                  <label for="b2cAmountInput">Amount (KES)</label>
                  <input id="b2cAmountInput" type="number" min="10" placeholder="12500" required />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="b2cNameInput">Recipient Name</label>
                  <input id="b2cNameInput" placeholder="Supplier / Staff Name" required />
                </div>
                <div>
                  <label for="b2cPhoneInput">Recipient M-Pesa Phone</label>
                  <input id="b2cPhoneInput" inputmode="tel" placeholder="0712 345 678" required />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="b2cSourceIdInput">Linked Payroll / Delivery ID (Optional)</label>
                  <input id="b2cSourceIdInput" placeholder="Optional record ID" />
                </div>
                <div>
                  <label for="b2cNotesInput">Reference Note</label>
                  <input id="b2cNotesInput" placeholder="April wages / Beverage delivery" />
                </div>
              </div>
              <button type="submit" class="btn btn-green" style="margin-top:10px;width:100%;">✅ Approve &amp; Send Payout (KES)</button>
              <div id="b2cMsg" class="msg"></div>
            </form>
            <div>
              <div style="overflow-x:auto;">
                <table>
                  <thead>
                    <tr>
                      <th>Ref</th>
                      <th>Recipient</th>
                      <th>Type</th>
                      <th>Amount</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody id="b2cTbody">
                    <tr><td colspan="5" class="muted">No payouts recorded yet.</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 9: 5-MIN COMPETITOR SWITCH, CARD PAY@TABLE VAULT, 80MM THERMAL PRINTERS & TABLE QR TENT STUDIO -->
      <section id="panelLaunch" style="display:none;">
        <div class="card" style="background:linear-gradient(135deg, rgba(37,99,235,0.14), rgba(21,25,38,0.96));border-color:rgba(229,192,123,0.45);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <h3>🌍 Business Type</h3>
              <p class="muted">Choose your business category so order screens, bookings, and stock tools match your daily workflow.</p>
            </div>
            <span id="launchCurrentIndustryBadge" class="badge ok">🍸 Hospitality</span>
          </div>
          <div class="grid grid-3" style="margin-top:12px;align-items:end;">
            <div>
              <label for="industryModeSelect">Business Category</label>
              <select id="industryModeSelect">
                <option value="hospitality">🍸 Hospitality (Lounge, Bar, Club, Restaurant &amp; Café)</option>
                <option value="retail_pharmacy">🛒 Retail, Supermarket, Boutique &amp; Pharmacy</option>
                <option value="salon_clinic">💈 Salon, Barbershop, Spa &amp; Medical / Dental Clinic</option>
                <option value="fleet_property">🚗 Car Hire, Safari Tours, Equipment &amp; Real Estate / BnB</option>
              </select>
            </div>
            <div>
              <label style="display:flex;align-items:center;gap:8px;cursor:pointer;color:var(--text);padding-bottom:10px;">
                <input id="seedIndustryBlueprintChk" type="checkbox" style="width:auto;" />
                Add sample Kenyan KES starter items for this business type
              </label>
            </div>
            <div>
              <button id="saveIndustryModeBtn" type="button" class="btn btn-gold" style="width:100%;">
                ⚡ Save Business Type
              </button>
            </div>
          </div>
          <div id="industryModeMsg" class="msg"></div>
        </div>

        <div class="grid grid-4" id="launchKpis"></div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <h3>✅ Business Go-Live Checklist</h3>
              <p class="muted">Everything needed to start serving customers in minutes.</p>
            </div>
            <button id="reloadLaunchBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Checklist</button>
          </div>
          <div id="launchPillarsGrid" class="grid grid-2" style="margin-top:12px;"></div>
        </div>

        <div class="grid grid-2">
          <!-- 1-Click Price List Importer -->
          <div class="card">
            <h3>⚡ 1. Quick Menu &amp; Price List Import</h3>
            <p class="muted">Upload a CSV/Excel export from your old POS or paste rows below (Item Name, Category, Selling Price, Buying Cost).</p>
            <form id="importCatalogForm" style="margin-top:10px;">
              <div class="grid grid-2">
                <div>
                  <label for="importSourceSelect">Migrating From</label>
                  <select id="importSourceSelect">
                    <option value="auto">Auto-Detect CSV / Paste Format</option>
                    <option value="simbapos">SimbaPOS Export</option>
                    <option value="uzapoint">Uzapoint Export</option>
                    <option value="loyverse">Loyverse POS CSV</option>
                    <option value="micros">Oracle Micros CSV</option>
                  </select>
                </div>
                <div>
                  <label for="importCsvFile">Upload .CSV / .TXT File (Optional)</label>
                  <input id="importCsvFile" type="file" accept=".csv,.tsv,.txt" style="padding:7px;" />
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
                <label for="importRawTextarea" style="margin:0;">Menu / Stock Rows (Name, Category, KES Price, Optional Cost)</label>
                <button id="loadSampleCsvBtn" type="button" class="btn btn-ghost btn-sm">Load Sample CSV</button>
              </div>
              <textarea id="importRawTextarea" rows="5" style="margin-top:6px;font-family:monospace;font-size:0.82rem;" placeholder="Item Name, Category, Selling Price, Buying Cost&#10;Jameson 750ml, Whiskey, 6500, 2800&#10;Tusker Malt, Beers, 400, 190&#10;Mbuzi Choma Platter 1Kg, Grill, 2800, 1050"></textarea>
              <label style="display:flex;align-items:center;gap:8px;margin-top:8px;cursor:pointer;color:var(--text);">
                <input id="importAutoBomChk" type="checkbox" checked style="width:auto;" />
                Automatically track stock levels for imported items
              </label>
              <button id="importSubmitBtn" class="btn btn-gold" type="submit" style="width:100%;margin-top:10px;">
                ⚡ Import Items &amp; Prices
              </button>
            </form>
            <div id="importMsg" class="msg"></div>
          </div>

          <!-- Thermal Receipt & Ticket Printer -->
          <div class="card">
            <h3>🖨 2. Receipt &amp; Order Ticket Printer</h3>
            <p class="muted">Connect any USB or Bluetooth 80mm/58mm receipt printer for instant paper tickets, or print from any phone or computer.</p>
            <div class="pill-row" style="margin-top:10px;">
              <span id="printerConnStatus" class="badge warn">Printer: Standard Phone / Computer Print</span>
            </div>
            <div class="grid grid-2" style="margin-top:10px;">
              <button id="pairUsbPrinterBtn" type="button" class="btn btn-gold">🔌 Connect USB Printer</button>
              <button id="pairBlePrinterBtn" type="button" class="btn btn-ghost">📶 Connect Bluetooth Printer</button>
            </div>
            <div class="grid grid-2" style="margin-top:10px;">
              <div>
                <label for="printerWidthSelect">Thermal Roll Width</label>
                <select id="printerWidthSelect">
                  <option value="80">80mm Standard Counter/Kitchen (48 cols)</option>
                  <option value="58">58mm Portable Belt/Bar Printer (32 cols)</option>
                </select>
              </div>
              <div>
                <label>Hardware Automation</label>
                <label style="display:flex;align-items:center;gap:6px;margin-top:6px;color:var(--text);cursor:pointer;">
                  <input id="printerKickDrawerChk" type="checkbox" checked style="width:auto;" /> Kick RJ11 Cash Drawer on Cash
                </label>
                <label style="display:flex;align-items:center;gap:6px;margin-top:6px;color:var(--text);cursor:pointer;">
                  <input id="printerAutoReceiptChk" type="checkbox" style="width:auto;" /> Auto-Print Receipt on Counter Sale
                </label>
              </div>
            </div>
            <button id="testThermalChitBtn" type="button" class="btn btn-green" style="width:100%;margin-top:12px;">
              🖨 Print Test Receipt
            </button>
            <div id="printerHubMsg" class="msg"></div>
          </div>
        </div>

        <div class="grid grid-2">
          <!-- Card Payments Setup -->
          <div class="card">
            <h3>💳 3. Visa, Mastercard &amp; Apple Pay Setup</h3>
            <p class="muted">Let customers pay by card directly from their phone in your local currency using your own Stripe, Paystack, or Pesapal merchant account.</p>
            <form id="cardGatewayForm" style="margin-top:10px;">
              <div class="grid grid-2">
                <div>
                  <label for="cgProvider">Active Card Gateway</label>
                  <select id="cgProvider">
                    <option value="stripe">Stripe (Global — Europe, North America, UAE)</option>
                    <option value="paystack">Paystack (Africa — Card + Apple Pay + Mobile Money)</option>
                    <option value="pesapal">Pesapal API 3.0 (East Africa — Visa + Mastercard + Amex)</option>
                  </select>
                </div>
                <div>
                  <label for="cgEnv">Environment</label>
                  <select id="cgEnv">
                    <option value="production">Production (Live)</option>
                    <option value="sandbox">Sandbox / Test</option>
                  </select>
                </div>
              </div>
              <div class="grid grid-3">
                <div>
                  <label for="cgStripePub">Stripe Publishable Key</label>
                  <input id="cgStripePub" placeholder="pk_live_..." />
                </div>
                <div>
                  <label for="cgStripeSec">Stripe Secret Key</label>
                  <input id="cgStripeSec" type="password" placeholder="sk_live_... (leave blank to keep)" />
                </div>
                <div>
                  <label for="cgStripeWhSec">Stripe Webhook Secret</label>
                  <input id="cgStripeWhSec" type="password" placeholder="whsec_... (leave blank to keep)" />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="cgPaystackPub">Paystack Public Key</label>
                  <input id="cgPaystackPub" placeholder="pk_live_..." />
                </div>
                <div>
                  <label for="cgPaystackSec">Paystack Secret Key</label>
                  <input id="cgPaystackSec" type="password" placeholder="sk_live_... (leave blank to keep)" />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="cgPesapalKey">Pesapal Consumer Key</label>
                  <input id="cgPesapalKey" placeholder="Pesapal Consumer Key" />
                </div>
                <div>
                  <label for="cgPesapalSec">Pesapal Consumer Secret</label>
                  <input id="cgPesapalSec" type="password" placeholder="Pesapal Secret (leave blank to keep)" />
                </div>
              </div>
              <div id="cgWebhooksHint" class="muted" style="margin-top:8px;font-size:0.76rem;word-break:break-all;"></div>
              <button class="btn btn-gold" type="submit" style="width:100%;margin-top:10px;">🔒 Save Card Payment Settings</button>
            </form>
            <div id="cgMsg" class="msg"></div>
          </div>

          <!-- Printable Customer QR Cards -->
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <h3>🏷 4. Printable Customer QR Cards</h3>
                <p class="muted">Customers scan to browse and pay via M-Pesa or Visa/Mastercard with no app download.</p>
              </div>
              <button id="printAllTentsBtn" type="button" class="btn btn-gold btn-sm">🖨 Print All QR Cards (A4)</button>
            </div>
            <div style="display:flex;gap:8px;margin-top:10px;">
              <input id="customTablesInput" placeholder="Add tables e.g. VIP-3, VIP-4, Patio-1, Patio-2" />
              <button id="addCustomTablesBtn" type="button" class="btn btn-ghost btn-sm">Generate QRs</button>
            </div>
            <div id="tableTentsGrid" class="grid grid-2" style="margin-top:12px;max-height:420px;overflow-y:auto;"></div>
          </div>
        </div>
      </section>

      <!-- TAB 10: MULTI-INDUSTRY VERTICAL OPERATIONS STUDIO (RETAIL/PHARMACY • SALON/CLINIC • FLEET/PROPERTY) -->
      <section id="panelVertical" style="display:none;">
        <!-- 10A: RETAIL, SUPERMARKET & PHARMACY (FEFO BATCH / LOT & EXPIRY QUARANTINE) -->
        <div id="verticalRetailBox" style="display:none;">
          <div class="grid grid-4" id="lotBatchKpis"></div>
          <div class="pos-split">
            <div class="card">
              <h3>💊 Receive Product Batch &amp; Expiry Date</h3>
              <p class="muted">Record batch numbers and expiry dates on deliveries. Expired batches are automatically blocked from sale at the counter.</p>
              <form id="lotBatchForm" style="margin-top:10px;">
                <label for="lotStockSelect">Barcoded / Raw Stock Item</label>
                <select id="lotStockSelect" required></select>
                <div class="grid grid-2">
                  <div>
                    <label for="lotBatchNoInput">Batch / Lot Number</label>
                    <input id="lotBatchNoInput" placeholder="e.g. BATCH-2027-09A" required />
                  </div>
                  <div>
                    <label for="lotExpiryInput">Expiry Date (YYYY-MM-DD)</label>
                    <input id="lotExpiryInput" type="date" required />
                  </div>
                </div>
                <div class="grid grid-2">
                  <div>
                    <label for="lotQtyInput">Units Received</label>
                    <input id="lotQtyInput" type="number" min="1" value="24" required />
                  </div>
                  <div>
                    <label for="lotSupplierInput">Supplier / Delivery Ref</label>
                    <input id="lotSupplierInput" placeholder="e.g. MEDS / Surgipharm INV-991" />
                  </div>
                </div>
                <label style="display:flex;align-items:center;gap:8px;margin-top:8px;cursor:pointer;color:var(--text);">
                  <input id="lotAddRestockChk" type="checkbox" checked style="width:auto;" />
                  Also add received units to live Stock Ledger quantity
                </label>
                <button type="submit" class="btn btn-gold" style="width:100%;margin-top:10px;">✅ Save FEFO Batch &amp; Expiry</button>
              </form>
              <div id="lotBatchMsg" class="msg"></div>
            </div>

            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <h3>🛡️ Live FEFO Expiry Radar &amp; 1-Tap Quarantine</h3>
                <button id="reloadVerticalRetailBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Lots</button>
              </div>
              <div style="overflow-x:auto;margin-top:10px;">
                <table>
                  <thead>
                    <tr>
                      <th>Product &amp; Lot</th>
                      <th>Expiry Date</th>
                      <th>Remaining</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody id="lotBatchTbody">
                    <tr><td colspan="5" class="muted">Loading batch &amp; expiry ledger...</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        <!-- 10B: SALON, BARBERSHOP, SPA & MEDICAL / DENTAL CLINIC (APPOINTMENTS & SPECIALIST ROOMS) -->
        <div id="verticalSalonBox" style="display:none;">
          <div class="pos-split">
            <div class="card">
              <h3>📅 Book Specialist / Doctor / Stylist Appointment</h3>
              <p class="muted">Prevents double-booking across chairs &amp; consult rooms, auto-generates a Pay-First M-Pesa/Card order, and attributes practitioner sales commission.</p>
              <form id="appointmentForm" style="margin-top:10px;">
                <div class="grid grid-2">
                  <div>
                    <label for="aptClientName">Client / Patient Name</label>
                    <input id="aptClientName" placeholder="e.g. Wanjiku Njeri" required />
                  </div>
                  <div>
                    <label for="aptClientPhone">Client M-Pesa Phone</label>
                    <input id="aptClientPhone" inputmode="tel" placeholder="0712 345 678" required />
                  </div>
                </div>
                <label for="aptServiceSelect">Treatment / Consultation Service</label>
                <select id="aptServiceSelect"></select>
                <div class="grid grid-2">
                  <div>
                    <label for="aptSpecialistName">Specialist / Doctor / Stylist</label>
                    <input id="aptSpecialistName" placeholder="e.g. Dr. Otieno / Master Stylist Faith" required />
                  </div>
                  <div>
                    <label for="aptRoomChair">Chair / Consult Room</label>
                    <input id="aptRoomChair" value="Chair 1" placeholder="Chair 1 or Consult Room 2" required />
                  </div>
                </div>
                <div class="grid grid-3">
                  <div>
                    <label for="aptDateInput">Date</label>
                    <input id="aptDateInput" type="date" required />
                  </div>
                  <div>
                    <label for="aptTimeInput">Start Time</label>
                    <input id="aptTimeInput" type="time" value="10:00" required />
                  </div>
                  <div>
                    <label for="aptDurationInput">Duration (Mins)</label>
                    <input id="aptDurationInput" type="number" min="10" max="600" value="45" required />
                  </div>
                </div>
                <label for="aptNotesInput">Clinical / Styling Notes (Optional)</label>
                <input id="aptNotesInput" placeholder="e.g. First-time consultation / gentle scalp care" />
                <button type="submit" class="btn btn-gold" style="width:100%;margin-top:10px;">📅 Confirm Slot &amp; Create Pay-First Bill</button>
              </form>
              <div id="aptMsg" class="msg"></div>
            </div>

            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <h3>🩺 Live Specialist &amp; Room Schedule</h3>
                <button id="reloadVerticalSalonBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Schedule</button>
              </div>
              <div id="appointmentsListBox" class="grid" style="margin-top:10px;">
                <div class="muted">Loading appointments...</div>
              </div>
            </div>
          </div>
        </div>

        <!-- 10C: CAR HIRE, SAFARI TOURS, EQUIPMENT & REAL ESTATE / BnB (FLEET/UNITS & DATE BOOKINGS) -->
        <div id="verticalFleetBox" style="display:none;">
          <div class="grid grid-2">
            <div class="card">
              <h3>🚗 1. Register Vehicle, Safari Package or Property Unit</h3>
              <p class="muted">Every unit auto-syncs a payable catalog SKU for M-Pesa STK Push, Visa/Mastercard Pay@Table, and KRA eTIMS.</p>
              <form id="assetUpsertForm" style="margin-top:10px;">
                <div class="grid grid-2">
                  <div>
                    <label for="astCodeInput">Plate / Unit Code</label>
                    <input id="astCodeInput" placeholder="e.g. KDP-441X or UNIT-B4" required />
                  </div>
                  <div>
                    <label for="astCategorySelect">Category</label>
                    <select id="astCategorySelect">
                      <option value="vehicle">Vehicle / Car Hire</option>
                      <option value="safari_package">Safari / Tour Package</option>
                      <option value="property_unit">BnB / Real Estate Unit</option>
                      <option value="equipment">Commercial Equipment</option>
                    </select>
                  </div>
                </div>
                <label for="astNameInput">Asset / Unit Title</label>
                <input id="astNameInput" placeholder="e.g. Toyota Land Cruiser Prado TX (4x4)" required />
                <div class="grid grid-3">
                  <div>
                    <label for="astRateInput">Rate (KES)</label>
                    <input id="astRateInput" type="number" min="50" value="14500" required />
                  </div>
                  <div>
                    <label for="astUnitSelect">Billing Basis</label>
                    <select id="astUnitSelect">
                      <option value="per_day">Per Day</option>
                      <option value="per_night">Per Night</option>
                      <option value="per_month">Per Month</option>
                      <option value="fixed">Fixed Package</option>
                    </select>
                  </div>
                  <div>
                    <label for="astStatusSelect">Status</label>
                    <select id="astStatusSelect">
                      <option value="available">Available</option>
                      <option value="maintenance">In Maintenance</option>
                      <option value="inactive">Inactive</option>
                    </select>
                  </div>
                </div>
                <div class="grid grid-2">
                  <div>
                    <label for="astServiceDateInput">Next Service / Inspection Date</label>
                    <input id="astServiceDateInput" type="date" />
                  </div>
                  <div>
                    <label for="astSpecsInput">Key Specs</label>
                    <input id="astSpecsInput" placeholder="7-Seater Diesel • Comprehensive Ins." />
                  </div>
                </div>
                <button type="submit" class="btn btn-gold" style="width:100%;margin-top:10px;">💾 Save Fleet / Property Unit</button>
              </form>
              <div id="astFormMsg" class="msg"></div>
            </div>

            <div class="card">
              <h3>🗓️ 2. Lock Date-Range Reservation &amp; Pay-First Invoice</h3>
              <p class="muted">Enforces overlap protection so two clients can never double-book the same vehicle or suite on overlapping dates.</p>
              <form id="assetBookingForm" style="margin-top:10px;">
                <label for="bkgAssetSelect">Select Available Vehicle / Unit</label>
                <select id="bkgAssetSelect" required></select>
                <div class="grid grid-2">
                  <div>
                    <label for="bkgClientName">Client Name</label>
                    <input id="bkgClientName" placeholder="e.g. David Mwangi" required />
                  </div>
                  <div>
                    <label for="bkgClientPhone">Client M-Pesa Phone</label>
                    <input id="bkgClientPhone" inputmode="tel" placeholder="0712 345 678" required />
                  </div>
                </div>
                <div class="grid grid-3">
                  <div>
                    <label for="bkgIdNumber">National ID / Passport</label>
                    <input id="bkgIdNumber" placeholder="ID / Passport No" />
                  </div>
                  <div>
                    <label for="bkgStartDate">Start / Check-In Date</label>
                    <input id="bkgStartDate" type="date" required />
                  </div>
                  <div>
                    <label for="bkgEndDate">End / Check-Out Date</label>
                    <input id="bkgEndDate" type="date" required />
                  </div>
                </div>
                <label for="bkgNotes">Handover / Pickup Notes</label>
                <input id="bkgNotes" placeholder="e.g. JKIA Terminal 1A pickup at 09:00" />
                <button type="submit" class="btn btn-green" style="width:100%;margin-top:10px;">🔒 Reserve Dates &amp; Generate Pay-First Order</button>
              </form>
              <div id="bkgFormMsg" class="msg"></div>
            </div>
          </div>

          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3>🔑 Fleet / Property Availability &amp; Active Reservations</h3>
              <button id="reloadVerticalFleetBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Fleet &amp; Bookings</button>
            </div>
            <div id="fleetAssetsGrid" class="grid grid-3" style="margin-top:10px;"></div>
            <div id="fleetBookingsBox" class="grid" style="margin-top:12px;"></div>
          </div>
        </div>
      </section>

      <!-- TAB 11: B2B QUOTES, PROFORMA & CREDIT INVOICES + CLIENT DEALS PIPELINE -->
      <section id="panelB2b" style="display:none;">
        <div class="grid grid-4" id="b2bKpis"></div>

        <div class="pos-split">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3>💼 Create Quote, Proforma or Credit Invoice</h3>
              <button id="remindOverdueB2bBtn" type="button" class="btn btn-ghost btn-sm">💬 Remind Overdue Clients</button>
            </div>
            <p class="muted">Send corporate quotes, accept partial deposits, and track 30/60/90-day client balances in KES.</p>
            <form id="b2bDocForm" style="margin-top:10px;">
              <div class="grid grid-2">
                <div>
                  <label for="b2bDocType">Document Type</label>
                  <select id="b2bDocType">
                    <option value="quote">Quotation (QTE)</option>
                    <option value="proforma">Proforma Invoice (PRF)</option>
                    <option value="credit_invoice">Credit Invoice (INV)</option>
                  </select>
                </div>
                <div>
                  <label for="b2bDueDate">Payment Due Date</label>
                  <input id="b2bDueDate" type="date" required />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="b2bClientName">Company / Client Name</label>
                  <input id="b2bClientName" placeholder="e.g. Safaricom Events / Apex Ltd" required />
                </div>
                <div>
                  <label for="b2bClientPhone">Client WhatsApp / Phone</label>
                  <input id="b2bClientPhone" inputmode="tel" placeholder="0712 345 678" />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="b2bClientPin">Client KRA PIN (Optional)</label>
                  <input id="b2bClientPin" placeholder="P051234567X" />
                </div>
                <div>
                  <label for="b2bLpoRef">Client LPO / PO Number (Optional)</label>
                  <input id="b2bLpoRef" placeholder="LPO-2026-441" />
                </div>
              </div>
              <label for="b2bMenuSelect">Link Menu / Catalog Item (Auto-Deducts Stock When Paid)</label>
              <select id="b2bMenuSelect"></select>
              <div class="grid grid-3">
                <div>
                  <label for="b2bItemDesc">Item / Service Description</label>
                  <input id="b2bItemDesc" placeholder="Corporate Dinner Package" required />
                </div>
                <div>
                  <label for="b2bItemQty">Quantity</label>
                  <input id="b2bItemQty" type="number" min="1" value="1" required />
                </div>
                <div>
                  <label for="b2bItemPrice">Unit Price (KES)</label>
                  <input id="b2bItemPrice" type="number" min="50" placeholder="25000" required />
                </div>
              </div>
              <label style="display:flex;align-items:center;gap:8px;margin-top:8px;cursor:pointer;color:var(--text);">
                <input id="b2bVatChk" type="checkbox" checked style="width:auto;" />
                Add 16% VAT to total
              </label>
              <button type="submit" class="btn btn-gold" style="margin-top:10px;width:100%;">📄 Save Document</button>
            </form>
            <div id="b2bDocMsg" class="msg"></div>
          </div>

          <div class="card">
            <h3>🤝 Client Inquiries &amp; Sales Deals</h3>
            <p class="muted">Track big event bookings, wholesale inquiries, or corporate contracts and turn any deal into a quote in 1 tap.</p>
            <form id="crmDealForm" style="margin-top:10px;">
              <div class="grid grid-2">
                <div>
                  <label for="crmClientName">Client Name</label>
                  <input id="crmClientName" placeholder="e.g. KCB End-Year Dinner" required />
                </div>
                <div>
                  <label for="crmClientPhone">Client Phone</label>
                  <input id="crmClientPhone" inputmode="tel" placeholder="0722 000 111" required />
                </div>
              </div>
              <div class="grid grid-3">
                <div>
                  <label for="crmDealTitle">What They Need</label>
                  <input id="crmDealTitle" placeholder="80-Guest Platter &amp; Drinks" required />
                </div>
                <div>
                  <label for="crmDealVal">Expected Value (KES)</label>
                  <input id="crmDealVal" type="number" min="50" placeholder="180000" required />
                </div>
                <div>
                  <label for="crmFollowDate">Follow-Up Date</label>
                  <input id="crmFollowDate" type="date" />
                </div>
              </div>
              <button type="submit" class="btn btn-ghost" style="margin-top:10px;width:100%;">+ Save Client Deal</button>
            </form>
            <div id="crmDealMsg" class="msg"></div>
            <div id="crmDealsBox" class="grid" style="margin-top:12px;"></div>
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3>📋 Quotes, Proformas &amp; Client Balances (30/60/90-Day Tracker)</h3>
            <button id="reloadB2bBtn" type="button" class="btn btn-ghost btn-sm">↻ Refresh Documents</button>
          </div>
          <div style="overflow-x:auto;margin-top:10px;">
            <table>
              <thead>
                <tr>
                  <th>Doc No</th>
                  <th>Client &amp; LPO</th>
                  <th>Total</th>
                  <th>Paid</th>
                  <th>Balance Due</th>
                  <th>Due Date</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="b2bDocsTbody">
                <tr><td colspan="7" class="muted">Loading quotes and invoices...</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- TAB 12: MULTI-BRANCH ROLLUP, STOCK TRANSFERS, PACK SIZES & BATCH PREP -->
      <section id="panelBranches" style="display:none;">
        <div class="grid grid-4" id="branchGroupKpis"></div>

        <div class="grid grid-2">
          <div class="card">
            <h3>🏬 Multi-Branch Overview &amp; Group Link (Owner)</h3>
            <p class="muted">View combined sales and stock across all your branches, or link another branch you own.</p>
            <div id="branchesSummaryBox" class="grid" style="margin-top:10px;"></div>
            <form id="branchGroupForm" style="margin-top:12px;">
              <div class="grid grid-2">
                <div>
                  <label for="bgGroupCode">Business Group Code</label>
                  <input id="bgGroupCode" placeholder="e.g. TRIBE-GROUP" required />
                </div>
                <div>
                  <label for="bgBranchLabel">This Branch Name</label>
                  <input id="bgBranchLabel" placeholder="e.g. Westlands HQ" required />
                </div>
              </div>
              <div class="grid grid-3">
                <div>
                  <label for="bgSiblingSlug">Link Another Branch ID (Optional)</label>
                  <input id="bgSiblingSlug" placeholder="e.g. tribe-kilimani" />
                </div>
                <div>
                  <label for="bgSiblingUser">Other Branch Owner Login</label>
                  <input id="bgSiblingUser" placeholder="owner" />
                </div>
                <div>
                  <label for="bgSiblingPass">Other Branch Owner Password</label>
                  <input id="bgSiblingPass" type="password" placeholder="Verify ownership" />
                </div>
              </div>
              <button type="submit" class="btn btn-gold btn-sm" style="margin-top:10px;width:100%;">🔗 Save Branch Group</button>
            </form>
            <div id="branchGroupMsg" class="msg"></div>
          </div>

          <div class="card">
            <h3>🚚 Move Stock (Storeroom → Counter or Branch → Branch)</h3>
            <p class="muted">Move stock from your main storeroom to the front counter, or send stock directly to another linked branch.</p>
            <form id="stockTransferForm" style="margin-top:10px;">
              <div class="grid grid-2">
                <div>
                  <label for="trfScopeSelect">Transfer Type</label>
                  <select id="trfScopeSelect">
                    <option value="internal_store">Inside This Branch (Storeroom → Counter)</option>
                    <option value="inter_branch">To Another Linked Branch</option>
                  </select>
                </div>
                <div>
                  <label for="trfStockSelect">Stock Item</label>
                  <select id="trfStockSelect" required></select>
                </div>
              </div>
              <div class="grid grid-3">
                <div>
                  <label for="trfQtyInput">Quantity to Move</label>
                  <input id="trfQtyInput" type="number" min="1" value="5" required />
                </div>
                <div>
                  <label for="trfFromInput">From Location</label>
                  <input id="trfFromInput" value="Main Storeroom" required />
                </div>
                <div>
                  <label for="trfToInput">To Location</label>
                  <input id="trfToInput" value="Front Counter" required />
                </div>
              </div>
              <div id="trfTargetBranchWrap" style="display:none;">
                <label for="trfTargetSlugInput">Destination Branch ID</label>
                <input id="trfTargetSlugInput" placeholder="e.g. tribe-kilimani" />
              </div>
              <button type="submit" class="btn btn-green" style="margin-top:10px;width:100%;">🚚 Complete Stock Transfer</button>
            </form>
            <div id="trfMsg" class="msg"></div>
            <div id="transfersHistoryBox" class="grid" style="margin-top:12px;"></div>
          </div>
        </div>

        <div class="grid grid-2">
          <div class="card">
            <h3>📦 Pack Sizes &amp; Product Variants (Box / Strip / Single or Size / Color)</h3>
            <p class="muted">Sell the same stock in different pack sizes or options (e.g. Single Tablet = 1, Strip = 10, Box = 100) with automatic stock deduction.</p>
            <form id="variantForm" style="margin-top:10px;">
              <label for="varStockSelect">Shared Stock Pool</label>
              <select id="varStockSelect" required></select>
              <div class="grid grid-2">
                <div>
                  <label for="varLabelInput">Pack / Option Name</label>
                  <input id="varLabelInput" placeholder="e.g. Strip of 10 / Size 42 Black" required />
                </div>
                <div>
                  <label for="varSkuInput">Variant Code (SKU)</label>
                  <input id="varSkuInput" placeholder="e.g. PANA-STRIP-10" required />
                </div>
              </div>
              <div class="grid grid-3">
                <div>
                  <label for="varBarcodeInput">Barcode (Optional)</label>
                  <input id="varBarcodeInput" placeholder="6161100010" />
                </div>
                <div>
                  <label for="varDepleteInput">Units Deducted per Sale</label>
                  <input id="varDepleteInput" type="number" min="1" value="10" required />
                </div>
                <div>
                  <label for="varPriceInput">Selling Price (KES)</label>
                  <input id="varPriceInput" type="number" min="50" placeholder="150" required />
                </div>
              </div>
              <button type="submit" class="btn btn-gold" style="margin-top:10px;width:100%;">+ Save Pack Size / Variant</button>
            </form>
            <div id="varMsg" class="msg"></div>
            <div id="variantsListBox" class="grid" style="margin-top:12px;"></div>
          </div>

          <div class="card">
            <h3>🍲 Batch Prep &amp; Production Run</h3>
            <p class="muted">Convert bulk raw ingredients into prepared portions (e.g. 5,000g raw meat → 10 platters, or bulk mix → 25 bottles) while keeping exact stock cost.</p>
            <form id="batchPrepForm" style="margin-top:10px;">
              <div class="grid grid-2">
                <div>
                  <label for="batInStockSelect">Raw Ingredient Used</label>
                  <select id="batInStockSelect" required></select>
                </div>
                <div>
                  <label for="batInQtyInput">Quantity Used</label>
                  <input id="batInQtyInput" type="number" min="1" value="1000" required />
                </div>
              </div>
              <div class="grid grid-2">
                <div>
                  <label for="batOutStockSelect">Prepared Item Produced</label>
                  <select id="batOutStockSelect" required></select>
                </div>
                <div>
                  <label for="batOutQtyInput">Portions / Units Produced</label>
                  <input id="batOutQtyInput" type="number" min="1" value="10" required />
                </div>
              </div>
              <button type="submit" class="btn btn-green" style="margin-top:10px;width:100%;">⚙️ Record Batch Prep</button>
            </form>
            <div id="batMsg" class="msg"></div>
            <div id="batchRunsListBox" class="grid" style="margin-top:12px;"></div>
          </div>
        </div>
      </section>
    </main>
  </div>
  <div id="passwordModal" class="modal-backdrop" aria-hidden="true">
    <div class="modal-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
        <h3>🔑 Passwords &amp; Team Access</h3>
        <button id="closePasswordModalBtn" type="button" class="btn btn-ghost btn-sm">✕ Close</button>
      </div>

      <div class="card" style="background:var(--bg2);">
        <h4>Change My Password</h4>
        <p class="muted" style="font-size:0.8rem;margin-top:2px;">Use 12+ characters with capital, small letter, number &amp; symbol (e.g. <code>CrownBoss#2026!</code>).</p>
        <form id="changeMyPassForm" style="margin-top:8px;">
          <label for="curPassInput">Current Password</label>
          <div class="pass-wrap">
            <input id="curPassInput" type="password" required placeholder="Current password" />
            <button type="button" class="pass-eye-btn" data-eye-for="curPassInput">👁 Show</button>
          </div>
          <label for="newPassInput">New Password</label>
          <div class="pass-wrap">
            <input id="newPassInput" type="password" required minlength="10" placeholder="New strong password" />
            <button type="button" class="pass-eye-btn" data-eye-for="newPassInput">👁 Show</button>
          </div>
          <button type="submit" class="btn btn-gold btn-sm" style="margin-top:10px;width:100%;">Update My Password</button>
        </form>
        <div id="changeMyPassMsg" class="msg"></div>
      </div>

      <div id="teamPassManagerBox" class="card" style="background:var(--bg2);display:none;margin-bottom:0;">
        <h4>👥 Team Passwords &amp; 1-Tap Unlock (Owner Only)</h4>
        <p class="muted" style="font-size:0.8rem;margin-top:2px;">Reset any staff password or unlock a locked account immediately.</p>
        <div id="teamStaffList" class="grid" style="margin-top:10px;"></div>
        <div id="teamPassMsg" class="msg"></div>
      </div>
    </div>
  </div>
  <div id="thermalPrintStage" aria-hidden="true"></div>
  <div id="tentPrintStage" aria-hidden="true"></div>

  <script>
    const TENANT_SLUG = ${JSON.stringify(tenant.slug)};
    const TOKEN_KEY = '7star_ops_token_' + TENANT_SLUG;
    const REFRESH_KEY = '7star_ops_refresh_' + TENANT_SLUG;
    const CART_KEY = '7star_pos_cart_' + TENANT_SLUG;
    const MENU_CACHE_KEY = '7star_menu_cache_' + TENANT_SLUG;
    const BLIND_CACHE_KEY = '7star_blind_cache_' + TENANT_SLUG;
    const STAFF_CACHE_KEY = '7star_staff_cache_' + TENANT_SLUG;
    const OFFLINE_OUTBOX_KEY = '7star_offline_outbox_' + TENANT_SLUG;
    const VENUE_NAME = ${JSON.stringify(tenant.business_name)};
    const INITIAL_INDUSTRY_MODE = ${JSON.stringify(initialIndustryMode)};
    const CLIENT_ORIGIN = ${JSON.stringify(origin)};
    const MONEY = ${JSON.stringify(moneyConfigFromTenant(tenant))};
    const KENYA_PACK = ${JSON.stringify((tenant.country_code ?? 'KE') === 'KE')};
    const PRINTER_WIDTH_KEY = '7star_printer_width_' + TENANT_SLUG;
    const AUTO_KDS_PRINT_KEY = '7star_autoprint_kds_' + TENANT_SLUG;
    const AUTO_RECEIPT_KEY = '7star_autoreceipt_' + TENANT_SLUG;
    const DRAWER_KICK_KEY = '7star_drawerkick_' + TENANT_SLUG;
    const PRINTED_KDS_SET_KEY = '7star_printed_kds_ids_' + TENANT_SLUG;

    let token = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
    let refreshToken = localStorage.getItem(REFRESH_KEY) || sessionStorage.getItem(REFRESH_KEY) || '';
    let rememberDevice = true;

    function persistAuthTokens(accTok, refTok) {
      token = accTok || '';
      if (refTok) refreshToken = refTok;
      try {
        if (rememberDevice) {
          if (token) localStorage.setItem(TOKEN_KEY, token);
          if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
        }
        if (token) sessionStorage.setItem(TOKEN_KEY, token);
        if (refreshToken) sessionStorage.setItem(REFRESH_KEY, refreshToken);
      } catch {}
    }

    function clearAuthTokens() {
      token = '';
      refreshToken = '';
      try {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(REFRESH_KEY);
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(REFRESH_KEY);
      } catch {}
    }
    let staff = null;
    let permissions = [];
    let pendingMfaChallenge = '';
    let stagedAiProposal = null;
    let isFlushingOffline = false;
    let lastSettledReceiptOrder = null;
    let usbPrinterDevice = null;
    let usbPrinterEndpoint = null;
    let blePrinterChar = null;
    let activeTableTents = [];
    let currentIndustryMode = INITIAL_INDUSTRY_MODE || 'hospitality';

    const INDUSTRY_UI_MAP = {
      hospitality: {
        badge: '🍸 Hospitality OS',
        posBtn: '🍹 Take Order',
        kdsBtn: '🍳 Kitchen & Bar Orders',
        verticalBtn: '',
        catalogHeading: 'Tap Menu Items',
        searchPlaceholder: 'Search drinks, bottles, platters, SKU...',
        locLabel: 'Table / Zone',
        locPlaceholder: 'VIP-1 or Counter',
        quickLocs: ['Counter', 'Main Floor', 'VIP-1', 'VIP-2'],
      },
      retail_pharmacy: {
        badge: '🛒 Retail & Pharmacy OS',
        posBtn: '🛒 Barcode & Counter Till',
        kdsBtn: '📦 Packing & Dispatch',
        verticalBtn: '💊 Batches & Expiry',
        catalogHeading: 'Scan Barcode or Tap Products',
        searchPlaceholder: 'Search medicines, groceries, barcode, SKU...',
        locLabel: 'Channel / Counter',
        locPlaceholder: 'Till 1, Click & Collect, Rider Delivery',
        quickLocs: ['Till 1', 'Pharmacy Counter', 'Click & Collect', 'Rider Delivery'],
      },
      salon_clinic: {
        badge: '💈 Salon & Clinic OS',
        posBtn: '💈 Reception & Billing',
        kdsBtn: '🩺 Active Rooms & Chairs',
        verticalBtn: '📅 Appointments & Chairs',
        catalogHeading: 'Treatments, Consultations & Products',
        searchPlaceholder: 'Search treatments, dental/clinic procedures, SKU...',
        locLabel: 'Chair / Consult Room',
        locPlaceholder: 'Chair 1, Spa Suite A, Consult Room 1',
        quickLocs: ['Chair 1', 'Chair 2', 'Spa Suite A', 'Consult Room 1'],
      },
      fleet_property: {
        badge: '🚗 Fleet & Property OS',
        posBtn: '🧾 Booking & Checkout',
        kdsBtn: '🔑 Prep & Handover Queue',
        verticalBtn: '🚗 Fleet & Units',
        catalogHeading: 'Vehicles, Safari Packages & Units',
        searchPlaceholder: 'Search vehicles, plates, safari packages, suites...',
        locLabel: 'Unit / Pickup Ref',
        locPlaceholder: 'Front Desk, JKIA Pickup, Suite B4',
        quickLocs: ['Front Desk', 'JKIA Pickup', 'Unit Check-In', 'Safari Dispatch'],
      },
    };

    function applyIndustryUiProfile(mode) {
      currentIndustryMode = INDUSTRY_UI_MAP[mode] ? mode : 'hospitality';
      const cfg = INDUSTRY_UI_MAP[currentIndustryMode];
      const topBadge = document.getElementById('industryModeBadge');
      if (topBadge) topBadge.textContent = cfg.badge;
      const launchBadge = document.getElementById('launchCurrentIndustryBadge');
      if (launchBadge) launchBadge.textContent = cfg.badge;
      const modeSel = document.getElementById('industryModeSelect');
      if (modeSel) modeSel.value = currentIndustryMode;

      const posBtn = document.getElementById('tabBtnPos');
      if (posBtn) posBtn.textContent = cfg.posBtn;
      const kdsBtn = document.getElementById('tabBtnKds');
      if (kdsBtn) kdsBtn.textContent = cfg.kdsBtn;
      const vBtn = document.getElementById('tabBtnVertical');
      if (vBtn) {
        if (cfg.verticalBtn && (hasPerm('orders:create') || hasPerm('inventory:write'))) {
          vBtn.textContent = cfg.verticalBtn;
          vBtn.style.display = 'inline-flex';
        } else {
          vBtn.style.display = 'none';
        }
      }

      const catHead = document.getElementById('posCatalogHeading');
      if (catHead) catHead.textContent = cfg.catalogHeading;
      const searchEl = document.getElementById('menuSearch');
      if (searchEl) searchEl.placeholder = cfg.searchPlaceholder;
      const locLabel = document.getElementById('posLocationLabel');
      if (locLabel) locLabel.textContent = cfg.locLabel;
      const locInp = document.getElementById('posTable');
      if (locInp) {
        locInp.placeholder = cfg.locPlaceholder;
        if (!locInp.value || locInp.value === 'Counter' || locInp.value === 'Till 1' || locInp.value === 'Chair 1' || locInp.value === 'Front Desk') {
          locInp.value = cfg.quickLocs[0];
        }
      }
      const pillsEl = document.getElementById('quickTablePills');
      if (pillsEl) {
        pillsEl.innerHTML = cfg.quickLocs
          .map(
            (loc, idx) =>
              '<button type="button" class="pill' + (idx === 0 ? ' active' : '') + '" data-table="' + escHtml(loc) + '">' + escHtml(loc) + '</button>'
          )
          .join('');
      }
    }

    let menuItems = [];
    let activeCategory = 'ALL';
    let cart = [];
    let cartIdempotencyKey = '';
    let monitoredOrderId = '';
    let monitorTimer = null;

    let blindSheetItems = [];
    let managerStockItems = [];
    let managerRecipes = [];
    let bomDraftLines = [];
    let suppliersList = [];
    let grnDraftLines = [];
    let deferredInstallPrompt = null;

    function escHtml(v) {
      return String(v == null ? '' : v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function fmtKes(n) {
      const v = Number(n || 0);
      if (MONEY.currency === 'KES' && MONEY.exponent === 0) return 'KES ' + Math.round(v).toLocaleString();
      const major = v / Math.pow(10, MONEY.exponent);
      try {
        return new Intl.NumberFormat(MONEY.locale, { style: 'currency', currency: MONEY.currency, minimumFractionDigits: MONEY.exponent, maximumFractionDigits: MONEY.exponent }).format(major);
      } catch (_e) {
        return MONEY.currency + ' ' + major.toFixed(MONEY.exponent);
      }
    }

    function newIdem(prefix) {
      const rand = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      return prefix + '-' + rand;
    }

    function showMsg(id, text, kind) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.className = 'msg show ' + (kind || 'ok');
    }

    function hideMsg(id) {
      const el = document.getElementById(id);
      if (el) el.className = 'msg';
    }

    function hasPerm(p) {
      return permissions.indexOf(p) !== -1;
    }

    async function api(path, opts = {}) {
      const sendReq = async () => {
        const headers = { ...(opts.headers || {}) };
        if (token) headers.Authorization = 'Bearer ' + token;
        if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
        return fetch(path, {
          method: opts.method || 'GET',
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        });
      };
      let res = await sendReq();
      // Silent 7-Day Session Auto-Refresh if the 15-minute accessToken expired
      if (res.status === 401 && refreshToken && path.indexOf('/v1/auth/') === -1) {
        try {
          const refRes = await fetch('/v1/auth/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken }),
          });
          const refJson = await refRes.json().catch(() => ({ ok: false }));
          if (refRes.ok && refJson.ok && refJson.data && refJson.data.accessToken) {
            persistAuthTokens(refJson.data.accessToken, refJson.data.refreshToken);
            res = await sendReq();
          }
        } catch {}
      }
      const json = await res.json().catch(() => ({ ok: false }));
      if (!res.ok || !json.ok) {
        const msg = (json && json.error && json.error.message) ? json.error.message : ('HTTP ' + res.status);
        throw new Error(msg);
      }
      return json.data;
    }

    // Service Worker & Install Prompt
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/pos-sw.js').catch(() => {});
      });
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      document.getElementById('installPwaBtn').style.display = 'inline-flex';
    });
    document.getElementById('installPwaBtn').addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => {});
      deferredInstallPrompt = null;
      document.getElementById('installPwaBtn').style.display = 'none';
    });

    function getOfflineOutbox() {
      try {
        const raw = localStorage.getItem(OFFLINE_OUTBOX_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
      } catch {
        return [];
      }
    }

    function setOfflineOutbox(arr) {
      try {
        localStorage.setItem(OFFLINE_OUTBOX_KEY, JSON.stringify(arr));
      } catch {}
      renderOfflineOutboxBadge();
    }

    function renderOfflineOutboxBadge() {
      const btn = document.getElementById('offlineSyncBtn');
      if (!btn) return;
      const q = getOfflineOutbox();
      if (q.length > 0) {
        btn.style.display = 'inline-flex';
        btn.textContent = isFlushingOffline
          ? '🔄 Syncing ' + q.length + '...'
          : '🔄 ' + q.length + ' Offline Queued — Tap to Sync';
      } else {
        btn.style.display = 'none';
      }
    }

    function isLikelyNetworkOfflineError(err) {
      if (!navigator.onLine) return true;
      const msg = String((err && err.message) || '');
      return /failed to fetch|networkerror|load failed|network request failed/i.test(msg);
    }

    async function apiOrQueueOffline(path, body, label) {
      if (!navigator.onLine) {
        const q = getOfflineOutbox();
        q.push({ id: newIdem('offq'), path, body, label, queuedAt: new Date().toISOString() });
        setOfflineOutbox(q);
        return { queuedOffline: true, pendingCount: q.length };
      }
      try {
        const data = await api(path, { method: 'POST', body });
        return { queuedOffline: false, data };
      } catch (err) {
        if (isLikelyNetworkOfflineError(err)) {
          const q = getOfflineOutbox();
          q.push({ id: newIdem('offq'), path, body, label, queuedAt: new Date().toISOString() });
          setOfflineOutbox(q);
          return { queuedOffline: true, pendingCount: q.length };
        }
        throw err;
      }
    }

    async function flushOfflineOutbox() {
      if (isFlushingOffline || !navigator.onLine || !token) return;
      const q = getOfflineOutbox();
      if (!q.length) return;
      isFlushingOffline = true;
      renderOfflineOutboxBadge();
      const remaining = [];
      for (let i = 0; i < q.length; i++) {
        const item = q[i];
        try {
          await api(item.path, { method: 'POST', body: item.body });
        } catch (err) {
          if (isLikelyNetworkOfflineError(err)) {
            remaining.push(...q.slice(i));
            break;
          }
          // Non-retryable 4xx validation/business conflict is dropped cleanly so queue never deadlocks
        }
      }
      isFlushingOffline = false;
      setOfflineOutbox(remaining);
      if (remaining.length === 0) {
        loadPosMenu().catch(() => {});
      }
    }

    document.getElementById('offlineSyncBtn').addEventListener('click', () => {
      flushOfflineOutbox();
    });
    setInterval(() => {
      if (navigator.onLine && token && getOfflineOutbox().length > 0) {
        flushOfflineOutbox();
      }
    }, 12000);

    function syncNetworkBadge() {
      const b = document.getElementById('netBadge');
      if (navigator.onLine) {
        b.textContent = '● Online';
        b.className = 'badge ok';
        flushOfflineOutbox().catch(() => {});
      } else {
        b.textContent = '⚡ Offline Auto-Sync Mode';
        b.className = 'badge warn';
      }
      renderOfflineOutboxBadge();
    }
    window.addEventListener('online', syncNetworkBadge);
    window.addEventListener('offline', syncNetworkBadge);
    syncNetworkBadge();

    // Cart Draft Persistence
    function loadCartDraft() {
      try {
        const raw = localStorage.getItem(CART_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.cart)) cart = parsed.cart;
          if (parsed.idem) cartIdempotencyKey = parsed.idem;
        }
      } catch {}
      if (!cartIdempotencyKey) cartIdempotencyKey = newIdem('posord');
    }

    function saveCartDraft() {
      try {
        localStorage.setItem(CART_KEY, JSON.stringify({ cart, idem: cartIdempotencyKey }));
      } catch {}
    }

    function resetCartForNextGuest() {
      cart = [];
      cartIdempotencyKey = newIdem('posord');
      saveCartDraft();
      renderCart();
      document.getElementById('immediatePayBox').style.display = 'none';
    }

    function cartTotalKes() {
      return cart.reduce((sum, line) => sum + line.priceKes * line.quantity, 0);
    }

    function addToCart(item) {
      if (!item || item.available === 0) return;
      const existing = cart.find((c) => c.menuItemId === item.id);
      const nextQty = (existing ? existing.quantity : 0) + 1;
      if (item.stock_qty !== null && item.stock_qty !== undefined && nextQty > Number(item.stock_qty)) {
        showMsg('posMsg', item.name + ' only has ' + item.stock_qty + ' left in stock.', 'warn');
        return;
      }
      if (existing) {
        existing.quantity = nextQty;
      } else {
        cart.push({
          menuItemId: item.id,
          name: item.name,
          priceKes: Number(item.price_kes),
          station: item.station,
          quantity: 1,
        });
      }
      hideMsg('posMsg');
      saveCartDraft();
      renderCart();
    }

    function changeCartQty(menuItemId, delta) {
      const idx = cart.findIndex((c) => c.menuItemId === menuItemId);
      if (idx === -1) return;
      cart[idx].quantity += delta;
      if (cart[idx].quantity <= 0) cart.splice(idx, 1);
      saveCartDraft();
      renderCart();
    }

    function renderCart() {
      const box = document.getElementById('cartList');
      const total = cartTotalKes();
      document.getElementById('cartTotalLabel').textContent = fmtKes(total);
      const immPaid = document.getElementById('immPaidKes');
      if (immPaid && (!immPaid.dataset.touched || Number(immPaid.value) < total)) {
        immPaid.value = String(total);
      }
      updateCashChangeHint();

      if (!cart.length) {
        box.innerHTML = '<div class="muted" style="padding:10px 0;">Tap any drink, bottle, or grill item to build an order.</div>';
        return;
      }
      box.innerHTML = cart
        .map(
          (c) =>
            '<div class="cart-line">' +
              '<div><div style="font-weight:800;font-size:0.88rem;">' + escHtml(c.name) + '</div>' +
              '<div class="muted" style="font-size:0.76rem;">' + fmtKes(c.priceKes) + ' &bull; ' + escHtml(String(c.station).toUpperCase()) + '</div></div>' +
              '<div class="qty-box">' +
                '<button type="button" class="qty-btn" data-cart-dec="' + escHtml(c.menuItemId) + '">&minus;</button>' +
                '<strong style="min-width:20px;text-align:center;">' + c.quantity + '</strong>' +
                '<button type="button" class="qty-btn" data-cart-inc="' + escHtml(c.menuItemId) + '">+</button>' +
              '</div>' +
            '</div>'
        )
        .join('');
    }

    document.getElementById('cartList').addEventListener('click', (e) => {
      const dec = e.target.closest('[data-cart-dec]');
      if (dec) return changeCartQty(dec.getAttribute('data-cart-dec'), -1);
      const inc = e.target.closest('[data-cart-inc]');
      if (inc) return changeCartQty(inc.getAttribute('data-cart-inc'), 1);
    });

    document.getElementById('clearCartBtn').addEventListener('click', () => {
      resetCartForNextGuest();
      hideMsg('posMsg');
    });

    // Quick Table Pills
    document.getElementById('quickTablePills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-table]');
      if (!btn) return;
      document.querySelectorAll('#quickTablePills .pill').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('posTable').value = btn.getAttribute('data-table');
    });

    // Menu Loading & Filtering (with Offline Local Snapshot Cache!)
    async function loadPosMenu() {
      try {
        const data = await api('/v1/menu');
        menuItems = (data && data.items) ? data.items : [];
        try { localStorage.setItem(MENU_CACHE_KEY, JSON.stringify(menuItems)); } catch {}
      } catch {
        try {
          const pub = await api('/v1/public/menu?tenant=' + encodeURIComponent(TENANT_SLUG));
          menuItems = (pub && pub.menu) ? pub.menu : [];
          try { localStorage.setItem(MENU_CACHE_KEY, JSON.stringify(menuItems)); } catch {}
        } catch {
          try {
            const cached = JSON.parse(localStorage.getItem(MENU_CACHE_KEY) || '[]');
            if (Array.isArray(cached)) menuItems = cached;
          } catch {}
        }
      }
      renderCategoryPills();
      renderMenuGrid();
    }

    function renderCategoryPills() {
      const cats = ['ALL'];
      menuItems.forEach((m) => {
        if (m.category && cats.indexOf(m.category) === -1) cats.push(m.category);
      });
      const el = document.getElementById('catPills');
      el.innerHTML = cats
        .map(
          (c) =>
            '<button type="button" class="pill ' + (c === activeCategory ? 'active' : '') + '" data-cat="' + escHtml(c) + '">' +
            escHtml(c) + '</button>'
        )
        .join('');
    }

    document.getElementById('catPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      activeCategory = btn.getAttribute('data-cat');
      renderCategoryPills();
      renderMenuGrid();
    });

    document.getElementById('menuSearch').addEventListener('input', renderMenuGrid);
    document.getElementById('reloadMenuBtn').addEventListener('click', loadPosMenu);

    // Plug-and-Play USB / Bluetooth Barcode Scanner & SKU Instant Cart Add
    document.getElementById('barcodeQuickScanForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = document.getElementById('posBarcodeScanInput');
      const code = inp.value.trim();
      if (!code) return;
      hideMsg('posMsg');
      try {
        const d = await api('/v1/erp/verticals/barcode-lookup', {
          method: 'POST',
          body: { code },
        });
        addToCart({
          id: d.menuItem.id,
          name: d.menuItem.name,
          price_kes: d.menuItem.priceKes,
          station: d.menuItem.station,
          available: 1,
        });
        inp.value = '';
        inp.focus();
        const fefoNote = d.fefoBatch
          ? ' • Dispense FEFO Lot ' + d.fefoBatch.batchNumber + ' (Exp ' + d.fefoBatch.expiryDate + ')'
          : '';
        showMsg('posMsg', '✅ Scanned & added 1x ' + d.menuItem.name + ' (' + fmtKes(d.menuItem.priceKes) + ')' + fefoNote, 'ok');
      } catch (err) {
        inp.select();
        showMsg('posMsg', '🛑 ' + (err.message || 'Barcode not recognized or batch expired.'), 'err');
      }
    });

    function renderMenuGrid() {
      const q = document.getElementById('menuSearch').value.trim().toLowerCase();
      const filtered = menuItems.filter((m) => {
        if (activeCategory !== 'ALL' && m.category !== activeCategory) return false;
        if (!q) return true;
        return (
          String(m.name || '').toLowerCase().indexOf(q) !== -1 ||
          String(m.sku || '').toLowerCase().indexOf(q) !== -1 ||
          String(m.category || '').toLowerCase().indexOf(q) !== -1
        );
      });

      const grid = document.getElementById('menuGrid');
      if (!filtered.length) {
        grid.innerHTML = '<div class="muted">No matching menu items found.</div>';
        return;
      }
      grid.innerHTML = filtered
        .map((m) => {
          const soldOut = m.available === 0 || (m.stock_qty !== null && m.stock_qty !== undefined && Number(m.stock_qty) <= 0);
          const stockTag =
            m.stock_qty !== null && m.stock_qty !== undefined
              ? '<span class="badge ' + (Number(m.stock_qty) <= Number(m.low_stock_threshold || 3) ? 'warn' : 'ok') + '">' + Number(m.stock_qty) + ' left</span>'
              : '<span class="muted" style="font-size:0.72rem;">' + escHtml(String(m.station || '').toUpperCase()) + '</span>';
          return (
            '<button type="button" class="tile ' + (soldOut ? 'soldout' : '') + '" data-menu-id="' + escHtml(m.id) + '" ' + (soldOut ? 'disabled' : '') + '>' +
              '<div>' +
                '<div class="tile-name">' + escHtml(m.name) + '</div>' +
                '<div class="muted" style="font-size:0.74rem;">' + escHtml(m.category || '') + '</div>' +
              '</div>' +
              '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:8px;">' +
                '<span class="tile-price">' + fmtKes(m.price_kes) + '</span>' +
                (soldOut ? '<span class="badge err">86 / SOLD OUT</span>' : stockTag) +
              '</div>' +
            '</button>'
          );
        })
        .join('');
    }

    document.getElementById('menuGrid').addEventListener('click', (e) => {
      const tile = e.target.closest('[data-menu-id]');
      if (!tile) return;
      const id = tile.getAttribute('data-menu-id');
      const item = menuItems.find((m) => m.id === id);
      if (item) addToCart(item);
    });

    // Pay-First Checkout #1: M-Pesa STK Push + Live Settlement Monitor
    async function pollMonitoredOrder() {
      if (!monitoredOrderId) return;
      try {
        const d = await api('/v1/orders/' + encodeURIComponent(monitoredOrderId));
        const ord = d.order;
        const att = d.latestPaymentAttempt;
        const badge = document.getElementById('monStatusBadge');
        const detail = document.getElementById('monDetail');
        document.getElementById('monOrderRef').textContent = ord.order_ref + ' • ' + fmtKes(ord.total_kes);

        if (ord.status === 'paid' || ord.status === 'preparing' || ord.status === 'dispatched') {
          if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
          badge.textContent = '✅ PAID & DISPATCHED';
          badge.className = 'badge ok';
          detail.textContent =
            'Receipt ' + (ord.mpesa_receipt || 'VERIFIED') +
            ' confirmed! Sent to ' + ((d.tickets || []).length) + ' preparation screen(s) & stock updated.';
          document.getElementById('monQrContainer').style.display = 'none';
          lastSettledReceiptOrder = { order: ord, items: d.items || [], tickets: d.tickets || [] };
          resetCartForNextGuest();
          loadPosMenu().catch(() => {});
          return;
        }

        if (att && (att.status === 'cancelled' || att.status === 'failed' || att.status === 'underpaid')) {
          if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
          badge.textContent = String(att.status).toUpperCase();
          badge.className = 'badge err';
          detail.textContent = (att.result_desc || 'Customer prompt did not complete.') + ' Tap Resend STK Prompt to retry.';
          return;
        }

        badge.textContent = 'AWAITING M-PESA PIN';
        badge.className = 'badge warn';
        detail.textContent = 'Prompt active on customer phone. Auto-verifying Safaricom callback every 2.5s...';
      } catch {}
    }

    document.getElementById('stkCheckoutBtn').addEventListener('click', async () => {
      if (!cart.length) return showMsg('posMsg', 'Add at least one item before prompting M-Pesa.', 'warn');
      const phone = document.getElementById('posGuestPhone').value.trim();
      if (phone.replace(/\\D/g, '').length < 9) {
        document.getElementById('posGuestPhone').focus();
        return showMsg('posMsg', 'Enter the customer M-Pesa phone number (e.g. 0712 345 678).', 'err');
      }
      const btn = document.getElementById('stkCheckoutBtn');
      btn.disabled = true;
      hideMsg('posMsg');
      try {
        const tableLabel = document.getElementById('posTable').value.trim() || 'Counter';
        const guestName = document.getElementById('posGuestName').value.trim() || 'Walk-In Guest';
        const created = await api('/v1/orders', {
          method: 'POST',
          body: {
            idempotencyKey: cartIdempotencyKey,
            tableLabel,
            guestName,
            guestPhone: phone,
            items: cart.map((c) => ({ menuItemId: c.menuItemId, quantity: c.quantity })),
          },
        });
        monitoredOrderId = created.order.id;
        const stk = await api('/v1/orders/' + encodeURIComponent(monitoredOrderId) + '/mpesa-stk', {
          method: 'POST',
          body: { phone },
        });
        document.getElementById('liveOrderMonitor').style.display = 'block';
        document.getElementById('monOrderRef').textContent = created.order.order_ref + ' • ' + fmtKes(created.order.total_kes);
        document.getElementById('monStatusBadge').textContent = 'STK SENT';
        document.getElementById('monStatusBadge').className = 'badge warn';
        document.getElementById('monDetail').textContent = stk.message || 'M-Pesa prompt dispatched to customer phone.';
        if (monitorTimer) clearInterval(monitorTimer);
        monitorTimer = setInterval(pollMonitoredOrder, 2500);
      } catch (err) {
        showMsg('posMsg', err.message || 'Unable to initiate M-Pesa STK Push.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('monResendStkBtn').addEventListener('click', async () => {
      if (!monitoredOrderId) return;
      const phone = document.getElementById('posGuestPhone').value.trim();
      if (phone.replace(/\\D/g, '').length < 9) {
        return showMsg('posMsg', 'Enter a valid M-Pesa number in Customer M-Pesa Phone first.', 'err');
      }
      try {
        const stk = await api('/v1/orders/' + encodeURIComponent(monitoredOrderId) + '/mpesa-stk', {
          method: 'POST',
          body: { phone },
        });
        document.getElementById('monStatusBadge').textContent = 'STK RESENT';
        document.getElementById('monStatusBadge').className = 'badge warn';
        document.getElementById('monDetail').textContent = stk.message;
        if (monitorTimer) clearInterval(monitorTimer);
        monitorTimer = setInterval(pollMonitoredOrder, 2500);
      } catch (err) {
        showMsg('posMsg', err.message || 'Unable to resend STK prompt.', 'err');
      }
    });

    document.getElementById('monNewOrderBtn').addEventListener('click', () => {
      if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
      monitoredOrderId = '';
      document.getElementById('monQrContainer').style.display = 'none';
      document.getElementById('liveOrderMonitor').style.display = 'none';
      resetCartForNextGuest();
    });

    // Pay-First Checkout #1B: Multi-Rail Pay@Table QR & Visa / Mastercard Checkout Link
    document.getElementById('cardPayTableBtn').addEventListener('click', async () => {
      if (!cart.length) return showMsg('posMsg', 'Add at least one item before generating Pay@Table QR.', 'warn');
      const btn = document.getElementById('cardPayTableBtn');
      btn.disabled = true;
      hideMsg('posMsg');
      try {
        const tableLabel = document.getElementById('posTable').value.trim() || 'Counter';
        const guestName = document.getElementById('posGuestName').value.trim() || 'Walk-In Guest';
        const guestPhone = document.getElementById('posGuestPhone').value.trim() || undefined;
        const created = await api('/v1/orders', {
          method: 'POST',
          body: {
            idempotencyKey: cartIdempotencyKey,
            tableLabel,
            guestName,
            guestPhone,
            items: cart.map((c) => ({ menuItemId: c.menuItemId, quantity: c.quantity })),
          },
        });
        monitoredOrderId = created.order.id;
        lastSettledReceiptOrder = { order: created.order, items: created.items || [], tickets: [] };
        const cardInit = await api('/v1/orders/' + encodeURIComponent(monitoredOrderId) + '/card-checkout', {
          method: 'POST',
          body: {},
        });
        document.getElementById('liveOrderMonitor').style.display = 'block';
        document.getElementById('monOrderRef').textContent = created.order.order_ref + ' • ' + fmtKes(created.order.total_kes);
        document.getElementById('monStatusBadge').textContent = cardInit.mode === 'card_live' ? 'CARD & QR READY' : 'PAY@TABLE QR READY';
        document.getElementById('monStatusBadge').className = 'badge warn';
        document.getElementById('monDetail').textContent = cardInit.message || 'Have guest scan QR below to pay via Visa, Mastercard, Apple Pay, or M-Pesa.';
        const qrBox = document.getElementById('monQrContainer');
        qrBox.style.display = 'block';
        qrBox.innerHTML =
          '<div style="font-weight:900;font-size:0.88rem;margin-bottom:4px;">Scan to Pay ' + fmtKes(created.order.total_kes) + ' (' + escHtml(tableLabel) + ')</div>' +
          '<div style="max-width:170px;margin:6px auto;">' + (cardInit.cardQrSvg || cardInit.payAtTableQrSvg || '') + '</div>' +
          '<div style="font-size:0.75rem;color:#334155;word-break:break-all;">' + escHtml(cardInit.payAtTableUrl || '') + '</div>' +
          (cardInit.mode === 'card_live' && cardInit.checkoutUrl
            ? '<a href="' + escHtml(cardInit.checkoutUrl) + '" target="_blank" rel="noopener" class="btn btn-sm" style="margin-top:8px;background:#1D4ED8;color:#fff;">Open Direct Visa/Mastercard Link &nearr;</a>'
            : '');
        if (monitorTimer) clearInterval(monitorTimer);
        monitorTimer = setInterval(pollMonitoredOrder, 2500);
      } catch (err) {
        showMsg('posMsg', err.message || 'Unable to generate Pay@Table QR.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('monPrintReceiptBtn').addEventListener('click', async () => {
      if (monitoredOrderId) {
        try {
          const d = await api('/v1/orders/' + encodeURIComponent(monitoredOrderId));
          await printOrderFiscalReceipt(d.order, d.items || [], false);
          return;
        } catch {}
      }
      if (lastSettledReceiptOrder && lastSettledReceiptOrder.order) {
        await printOrderFiscalReceipt(lastSettledReceiptOrder.order, lastSettledReceiptOrder.items || [], false);
      } else {
        showMsg('posMsg', 'Complete or select an order first to print a receipt.', 'warn');
      }
    });

    // Pay-First Checkout #2: Counter Cash / Card PDQ / Verified Till (payments:settle only)
    function refreshDefaultCashReceipt() {
      const method = document.getElementById('immMethod').value;
      const receiptEl = document.getElementById('immReceipt');
      if (method === 'cash') {
        if (!receiptEl.value || receiptEl.value.startsWith('CASH-')) {
          const uname = (staff && staff.username ? staff.username : 'STAFF').toUpperCase();
          receiptEl.value = 'CASH-' + uname + '-' + Date.now().toString().slice(-6);
        }
      } else if (receiptEl.value.startsWith('CASH-')) {
        receiptEl.value = '';
      }
      updateCashChangeHint();
    }

    function updateCashChangeHint() {
      const hint = document.getElementById('cashChangeHint');
      if (!hint) return;
      const total = cartTotalKes();
      const paid = Number(document.getElementById('immPaidKes').value || 0);
      const method = document.getElementById('immMethod').value;
      if (method === 'cash' && total > 0 && paid >= total) {
        hint.textContent = 'Change Due to Guest: ' + fmtKes(paid - total);
      } else {
        hint.textContent = '';
      }
    }

    document.getElementById('toggleImmediateBtn').addEventListener('click', () => {
      if (!cart.length) return showMsg('posMsg', 'Add items to the ticket first.', 'warn');
      const box = document.getElementById('immediatePayBox');
      const open = box.style.display === 'none';
      box.style.display = open ? 'block' : 'none';
      if (open) {
        document.getElementById('immPaidKes').value = String(cartTotalKes());
        refreshDefaultCashReceipt();
      }
    });

    document.getElementById('immMethod').addEventListener('change', refreshDefaultCashReceipt);
    document.getElementById('immPaidKes').addEventListener('input', (e) => {
      e.target.dataset.touched = '1';
      updateCashChangeHint();
    });

    document.getElementById('confirmImmediateBtn').addEventListener('click', async () => {
      if (!cart.length) return;
      const total = cartTotalKes();
      const paymentMethod = document.getElementById('immMethod').value;
      const paidAmountKes = Math.round(Number(document.getElementById('immPaidKes').value || 0));
      const providerReceipt = document.getElementById('immReceipt').value.trim();

      if (paidAmountKes < total) {
        return showMsg('posMsg', 'Pay-First rule: Amount received (' + fmtKes(paidAmountKes) + ') cannot be less than ' + fmtKes(total) + '.', 'err');
      }
      if (providerReceipt.length < 3) {
        return showMsg('posMsg', 'Enter the PDQ approval code, M-Pesa Till SMS code, or Cash reference.', 'err');
      }

      const btn = document.getElementById('confirmImmediateBtn');
      btn.disabled = true;
      try {
        const out = await apiOrQueueOffline(
          '/v1/orders',
          {
            idempotencyKey: cartIdempotencyKey,
            tableLabel: document.getElementById('posTable').value.trim() || 'Counter',
            guestName: document.getElementById('posGuestName').value.trim() || 'Walk-In Guest',
            guestPhone: document.getElementById('posGuestPhone').value.trim() || undefined,
            items: cart.map((c) => ({ menuItemId: c.menuItemId, quantity: c.quantity })),
            immediatePayment: {
              paymentMethod,
              paidAmountKes,
              providerReceipt,
            },
          },
          'Counter Order ' + fmtKes(total)
        );
        if (out.queuedOffline) {
          showMsg(
            'posMsg',
            '⚡ Saved on this device (' + fmtKes(total) + ' • Ref ' + providerReceipt + ') — will sync automatically as soon as internet reconnects.',
            'warn'
          );
        } else {
          const res = out.data;
          lastSettledReceiptOrder = { order: res.order, items: res.items || [], tickets: res.tickets || [] };
          showMsg(
            'posMsg',
            '✅ Paid ' + res.order.order_ref + ' (' + fmtKes(res.order.total_kes) + ') — sent to preparation & stock updated!',
            'ok'
          );
          if (localStorage.getItem(AUTO_RECEIPT_KEY) === '1' || (paymentMethod === 'cash' && (usbPrinterDevice || blePrinterChar))) {
            printOrderFiscalReceipt(res.order, res.items || [], paymentMethod === 'cash').catch(() => {});
          }
          loadPosMenu().catch(() => {});
        }
        delete document.getElementById('immPaidKes').dataset.touched;
        document.getElementById('immReceipt').value = '';
        resetCartForNextGuest();
      } catch (err) {
        showMsg('posMsg', err.message || 'Settlement failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    // TAB 2: BLIND STOCK COUNT (Offline-Capable!)
    function renderBlindSheetRows(items) {
      const box = document.getElementById('blindItemsContainer');
      if (!items.length) {
        box.innerHTML = '<div class="muted">No raw stock items configured for this station yet. An Owner/Manager can tap 1-Tap Auto-Build Stock &amp; Recipes in the AI Co-Pilot tab.</div>';
        return;
      }
      box.innerHTML = items
        .map((it) => {
          const multiPack = Number(it.packSize) > 1;
          return (
            '<div class="card" style="background:var(--bg2);margin-bottom:0;" data-blind-row="' + escHtml(it.id) + '" data-pack-size="' + Number(it.packSize) + '" data-unit="' + escHtml(it.baseUnit) + '">' +
              '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                '<div><strong>' + escHtml(it.name) + '</strong> <span class="muted">(' + escHtml(it.code) + ')</span></div>' +
                '<span class="badge">' + escHtml(String(it.station).toUpperCase()) + ' &bull; 1 Pack = ' + Number(it.packSize).toLocaleString() + ' ' + escHtml(it.baseUnit) + '</span>' +
              '</div>' +
              (multiPack
                ? '<div class="grid grid-3" style="margin-top:8px;align-items:end;">' +
                    '<div><label>Sealed Full Packs / Bottles</label><input type="number" min="0" step="1" value="0" data-full-packs /></div>' +
                    '<div><label>Open Loose (' + escHtml(it.baseUnit) + ')</label><input type="number" min="0" step="1" value="0" data-loose-units /></div>' +
                    '<div style="padding-bottom:10px;font-weight:900;color:var(--gold);" data-row-total>= 0 ' + escHtml(it.baseUnit) + '</div>' +
                  '</div>'
                : '<div style="margin-top:8px;max-width:260px;">' +
                    '<label>Physical Counted Units</label><input type="number" min="0" step="1" value="0" data-direct-qty />' +
                  '</div>') +
            '</div>'
          );
        })
        .join('');
    }

    async function loadBlindSheet() {
      const station = document.getElementById('blindStation').value;
      const box = document.getElementById('blindItemsContainer');
      try {
        const d = await api('/v1/stock/blind-sheet?station=' + encodeURIComponent(station));
        blindSheetItems = d.items || [];
        try { localStorage.setItem(BLIND_CACHE_KEY + '_' + station, JSON.stringify(blindSheetItems)); } catch {}
        renderBlindSheetRows(blindSheetItems);
      } catch (err) {
        try {
          const cached = JSON.parse(localStorage.getItem(BLIND_CACHE_KEY + '_' + station) || '[]');
          if (Array.isArray(cached) && cached.length) {
            blindSheetItems = cached;
            renderBlindSheetRows(blindSheetItems);
            return;
          }
        } catch {}
        box.innerHTML = '<div class="muted">' + escHtml(err.message || 'Unable to load blind count sheet.') + '</div>';
      }
    }

    document.getElementById('blindItemsContainer').addEventListener('input', (e) => {
      const row = e.target.closest('[data-blind-row]');
      if (!row) return;
      const packSize = Number(row.getAttribute('data-pack-size') || 1);
      const unit = row.getAttribute('data-unit') || '';
      const fp = row.querySelector('[data-full-packs]');
      const lu = row.querySelector('[data-loose-units]');
      const totEl = row.querySelector('[data-row-total]');
      if (fp && lu && totEl) {
        const total = Math.max(0, Number(fp.value || 0)) * packSize + Math.max(0, Number(lu.value || 0));
        totEl.textContent = '= ' + total.toLocaleString() + ' ' + unit;
      }
    });

    document.getElementById('blindStation').addEventListener('change', loadBlindSheet);
    document.getElementById('reloadBlindBtn').addEventListener('click', loadBlindSheet);

    document.getElementById('submitBlindBtn').addEventListener('click', async () => {
      const rows = Array.from(document.querySelectorAll('[data-blind-row]'));
      if (!rows.length) {
        return showMsg('blindMsg', 'No stock items available to submit.', 'warn');
      }
      const lines = rows.map((row) => {
        const stockItemId = row.getAttribute('data-blind-row');
        const fp = row.querySelector('[data-full-packs]');
        const lu = row.querySelector('[data-loose-units]');
        const dq = row.querySelector('[data-direct-qty]');
        if (dq) {
          return { stockItemId, countedQty: Math.max(0, Math.round(Number(dq.value || 0))) };
        }
        return {
          stockItemId,
          fullPacks: Math.max(0, Math.round(Number((fp && fp.value) || 0))),
          looseUnits: Math.max(0, Math.round(Number((lu && lu.value) || 0))),
        };
      });

      const btn = document.getElementById('submitBlindBtn');
      btn.disabled = true;
      try {
        const out = await apiOrQueueOffline(
          '/v1/stock/blind-counts',
          {
            idempotencyKey: newIdem('blind'),
            station: document.getElementById('blindStation').value,
            shiftLabel: document.getElementById('blindShiftLabel').value.trim() || 'Closing Blind Shift Count',
            notes: document.getElementById('blindNotes').value.trim(),
            reconcileStock: true,
            lines,
          },
          'Blind Stock Count (' + lines.length + ' items)'
        );
        if (out.queuedOffline) {
          showMsg('blindMsg', '⚡ Blind count locked offline (' + out.pendingCount + ' queued) — will auto-transmit when connection returns!', 'warn');
        } else {
          const res = out.data;
          if (res.varianceRedacted) {
            showMsg('blindMsg', '🔒 ' + res.message, 'ok');
          } else {
            const s = res.summary || {};
            showMsg(
              'blindMsg',
              '✅ Blind count recorded (' + (s.itemsCounted || lines.length) + ' items). Shortage Cost: ' +
                fmtKes(s.totalShortageCostKes || 0) + ' • Retail Leakage: ' + fmtKes(s.totalShortageRetailKes || 0) + '.',
              (s.totalShortageCostKes || 0) > 0 ? 'warn' : 'ok'
            );
            if (hasPerm('inventory:write')) loadErpDashboard().catch(() => {});
          }
        }
      } catch (err) {
        showMsg('blindMsg', err.message || 'Failed to submit blind count.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    // TAB 3: LIVE STATION KDS & HANDS-FREE 80MM KOT AUTO-PRINTER
    let lastLoadedKdsTickets = [];
    async function loadKdsTickets() {
      const box = document.getElementById('kdsList');
      try {
        const d = await api('/v1/stations/tickets?status=active');
        const tickets = d.tickets || [];
        lastLoadedKdsTickets = tickets;
        if (!tickets.length) {
          box.innerHTML = '<div class="muted">All paid station tickets are dispatched. Queue is clear!</div>';
          return;
        }
        box.innerHTML = tickets
          .map(
            (t) =>
              '<div class="cart-line" style="flex-wrap:wrap;">' +
                '<div>' +
                  '<strong>#' + t.fifo_seq + ' &bull; ' + escHtml(String(t.station).toUpperCase()) + ' &bull; Table ' + escHtml(t.table_label) + '</strong>' +
                  '<div style="margin-top:3px;">' + escHtml(t.items_summary) + '</div>' +
                  '<div class="muted" style="font-size:0.75rem;">' + escHtml(t.order_ref) + ' &bull; Status: ' + escHtml(t.status) + '</div>' +
                '</div>' +
                '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
                  '<button type="button" class="btn btn-ghost btn-sm" data-kds-print="' + escHtml(t.id) + '">🖨 Print KOT</button>' +
                  (t.status === 'open'
                    ? '<button type="button" class="btn btn-ghost btn-sm" data-kds-prep="' + escHtml(t.id) + '">Preparing</button>'
                    : '') +
                  '<button type="button" class="btn btn-green btn-sm" data-kds-disp="' + escHtml(t.id) + '">Dispatch ✓</button>' +
                '</div>' +
              '</div>'
          )
          .join('');

        // Hands-free Auto-Chit Printing when a USB or Bluetooth thermal printer is paired
        if (localStorage.getItem(AUTO_KDS_PRINT_KEY) === '1' && (usbPrinterDevice || blePrinterChar)) {
          const printedSet = getPrintedKdsSet();
          for (const t of tickets) {
            if (t.status === 'open' && !printedSet.has(t.id)) {
              markKdsTicketPrinted(t.id);
              await printKdsTicketChit(t).catch(() => {});
            }
          }
        }
      } catch (err) {
        box.innerHTML = '<div class="muted">' + escHtml(err.message || 'Unable to load station tickets.') + '</div>';
      }
    }

    document.getElementById('reloadKdsBtn').addEventListener('click', loadKdsTickets);
    document.getElementById('kdsPairPrinterBtn').addEventListener('click', () => {
      if (hasPerm('inventory:write')) {
        switchTab('launch');
      } else {
        pairWebUsbThermalPrinter();
      }
    });
    document.getElementById('kdsList').addEventListener('click', async (e) => {
      const prn = e.target.closest('[data-kds-print]');
      if (prn) {
        const tid = prn.getAttribute('data-kds-print');
        const t = lastLoadedKdsTickets.find((x) => x.id === tid);
        if (t) {
          markKdsTicketPrinted(t.id);
          await printKdsTicketChit(t);
        }
        return;
      }
      const prep = e.target.closest('[data-kds-prep]');
      const disp = e.target.closest('[data-kds-disp]');
      const id = prep ? prep.getAttribute('data-kds-prep') : disp ? disp.getAttribute('data-kds-disp') : null;
      if (!id) return;
      const status = prep ? 'preparing' : 'dispatched';
      try {
        await api('/v1/stations/tickets/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { status },
        });
        loadKdsTickets();
      } catch (err) {
        showMsg('kdsMsg', err.message || 'Unable to update ticket.', 'err');
      }
    });

    // TAB 4: MANAGER / OWNER STOCK ERP, BOM & SHRINKAGE
    function renderBomDraft() {
      const box = document.getElementById('bomDraftList');
      if (!bomDraftLines.length) {
        box.innerHTML = '<div class="muted" style="font-size:0.8rem;">No ingredients queued yet (saving empty clears BOM for selected item).</div>';
        return;
      }
      box.innerHTML = bomDraftLines
        .map(
          (l, idx) =>
            '<div class="cart-line">' +
              '<span><strong>' + escHtml(l.stockName) + '</strong> &mdash; ' + Number(l.qtyPerSale).toLocaleString() + ' ' + escHtml(l.baseUnit) + ' / sale</span>' +
              '<button type="button" class="btn btn-ghost btn-sm" data-rm-bom="' + idx + '">Remove</button>' +
            '</div>'
        )
        .join('');
    }

    document.getElementById('bomDraftList').addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm-bom]');
      if (!rm) return;
      bomDraftLines.splice(Number(rm.getAttribute('data-rm-bom')), 1);
      renderBomDraft();
    });

    document.getElementById('bomMenuSelect').addEventListener('change', () => {
      const menuId = document.getElementById('bomMenuSelect').value;
      const found = managerRecipes.find((r) => r.menuItemId === menuId);
      bomDraftLines = found && Array.isArray(found.bomLines)
        ? found.bomLines.map((b) => ({
            stockItemId: b.stockItemId,
            stockName: b.stockName,
            baseUnit: b.baseUnit,
            qtyPerSale: b.qtyPerSale,
          }))
        : [];
      renderBomDraft();
    });

    document.getElementById('addBomDraftBtn').addEventListener('click', () => {
      const stockId = document.getElementById('bomStockSelect').value;
      const qty = Math.max(1, Math.round(Number(document.getElementById('bomQty').value || 0)));
      const st = managerStockItems.find((s) => s.id === stockId);
      if (!st) return showMsg('bomMsg', 'Create a raw stock item first.', 'warn');
      const existing = bomDraftLines.find((l) => l.stockItemId === stockId);
      if (existing) existing.qtyPerSale = qty;
      else bomDraftLines.push({ stockItemId: st.id, stockName: st.name, baseUnit: st.base_unit, qtyPerSale: qty });
      renderBomDraft();
    });

    document.getElementById('clearBomDraftBtn').addEventListener('click', () => {
      bomDraftLines = [];
      renderBomDraft();
    });

    document.getElementById('upsertStockForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/v1/stock/items', {
          method: 'POST',
          body: {
            code: document.getElementById('stCode').value.trim().toUpperCase(),
            name: document.getElementById('stName').value.trim(),
            barcode: document.getElementById('stBarcode').value.trim(),
            station: document.getElementById('stStation').value,
            baseUnit: document.getElementById('stUnit').value,
            packSize: Math.max(1, Math.round(Number(document.getElementById('stPackSize').value || 1))),
            packCostKes: Math.max(0, Math.round(Number(document.getElementById('stCostKes').value || 0))),
            retailValuePerPackKes: Math.max(0, Math.round(Number(document.getElementById('stRetailKes').value || 0))),
            initialQty: Math.max(0, Math.round(Number(document.getElementById('stInitialQty').value || 0))),
            parLevelQty: Math.max(0, Math.round(Number(document.getElementById('stParQty').value || 0))),
          },
        });
        showMsg('stockFormMsg', (res.created ? 'Created ' : 'Updated ') + res.item.name + ' (' + res.item.code + ').', 'ok');
        await loadErpDashboard();
      } catch (err) {
        showMsg('stockFormMsg', err.message || 'Unable to save stock item.', 'err');
      }
    });

    document.getElementById('bomForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const menuId = document.getElementById('bomMenuSelect').value;
      if (!menuId) return;
      try {
        const res = await api('/v1/menu/' + encodeURIComponent(menuId) + '/recipe', {
          method: 'PUT',
          body: {
            lines: bomDraftLines.map((l) => ({ stockItemId: l.stockItemId, qtyPerSale: l.qtyPerSale })),
          },
        });
        showMsg(
          'bomMsg',
          'Saved Recipe BOM for ' + res.name + ' — Unit COGS: ' + fmtKes(res.recipeUnitCogsKes) +
            ' • Gross Margin: ' + fmtKes(res.grossMarginKes) + ' (' + res.grossMarginPct + '%).',
          'ok'
        );
        await loadErpDashboard();
      } catch (err) {
        showMsg('bomMsg', err.message || 'Unable to save Recipe BOM.', 'err');
      }
    });

    async function loadErpDashboard() {
      if (!hasPerm('inventory:write')) return;
      const [stockData, recipeData, blindData, shiftPreview] = await Promise.all([
        api('/v1/stock/items'),
        api('/v1/stock/recipes'),
        api('/v1/stock/blind-counts?limit=15'),
        api('/v1/reports/z-report/preview').catch(() => null),
      ]);

      managerStockItems = stockData.items || [];
      managerRecipes = recipeData.recipes || [];
      const counts = blindData.counts || [];

      if (shiftPreview) {
        document.getElementById('erpKpis').innerHTML =
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Shift Gross Settled</div><div class="kpi-val" style="color:var(--gold);">' + fmtKes(shiftPreview.grossSettledKes) + '</div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Shift Recipe COGS</div><div class="kpi-val">' + fmtKes(shiftPreview.recipeCogsKes) + '</div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Blind Shrinkage (Cost / Retail)</div><div class="kpi-val" style="color:' + (shiftPreview.stockShortageCostKes > 0 ? 'var(--red)' : 'var(--green)') + ';">' + fmtKes(shiftPreview.stockShortageCostKes) + ' <span class="muted" style="font-size:0.78rem;">/ ' + fmtKes(shiftPreview.stockShortageRetailKes) + '</span></div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Net Gross Profit After COGS</div><div class="kpi-val" style="color:var(--green);">' + fmtKes(shiftPreview.grossProfitAfterCogsKes) + '</div></div>';
      }

      // Populate selects
      const stSel = document.getElementById('bomStockSelect');
      stSel.innerHTML = managerStockItems.length
        ? managerStockItems
            .map((s) => '<option value="' + escHtml(s.id) + '">' + escHtml(s.name) + ' (' + escHtml(s.base_unit) + ')</option>')
            .join('')
        : '<option value="">Create raw stock item first</option>';

      const curMenu = document.getElementById('bomMenuSelect').value;
      const mSel = document.getElementById('bomMenuSelect');
      mSel.innerHTML = managerRecipes
        .map((r) => '<option value="' + escHtml(r.menuItemId) + '">' + escHtml(r.name) + ' (' + fmtKes(r.priceKes) + ')</option>')
        .join('');
      if (curMenu && managerRecipes.some((r) => r.menuItemId === curMenu)) mSel.value = curMenu;
      mSel.dispatchEvent(new Event('change'));

      // Render Stock Table
      const stBody = document.getElementById('erpStockTbody');
      stBody.innerHTML = managerStockItems.length
        ? managerStockItems
            .map(
              (s) =>
                '<tr>' +
                  '<td><strong>' + escHtml(s.name) + '</strong><div class="muted" style="font-size:0.74rem;">' + escHtml(s.code) + '</div></td>' +
                  '<td><span class="badge">' + escHtml(String(s.station).toUpperCase()) + '</span></td>' +
                  '<td><strong>' + Number(s.current_qty).toLocaleString() + ' ' + escHtml(s.base_unit) + '</strong>' +
                    (s.pack_size > 1 ? '<div class="muted" style="font-size:0.74rem;">' + s.fullPacksEquivalent + ' packs + ' + s.looseUnitsEquivalent + ' ' + escHtml(s.base_unit) + '</div>' : '') +
                    (s.belowPar ? '<span class="badge warn" style="margin-top:3px;">BELOW PAR</span>' : '') +
                  '</td>' +
                  '<td>' + fmtKes(s.pack_cost_kes) + ' <span class="muted">/ ' + fmtKes(s.retail_value_per_pack_kes) + '</span></td>' +
                  '<td>' + fmtKes(s.stockCostValueKes) + '</td>' +
                  '<td><button type="button" class="btn btn-ghost btn-sm" data-restock-id="' + escHtml(s.id) + '" data-restock-name="' + escHtml(s.name) + '">+1 Pack Restock</button></td>' +
                '</tr>'
            )
            .join('')
        : '<tr><td colspan="6" class="muted">No raw stock items added yet.</td></tr>';

      // Render Recipes Table
      const recBody = document.getElementById('erpRecipesTbody');
      recBody.innerHTML = managerRecipes
        .map((r) => {
          const bomSummary = (r.bomLines || []).length
            ? r.bomLines.map((b) => b.qtyPerSale + ' ' + b.baseUnit + ' ' + b.stockName).join(' + ')
            : 'No BOM mapped';
          return (
            '<tr>' +
              '<td><strong>' + escHtml(r.name) + '</strong> <span class="muted">(' + escHtml(r.sku) + ')</span></td>' +
              '<td>' + fmtKes(r.priceKes) + '</td>' +
              '<td>' + escHtml(bomSummary) + '</td>' +
              '<td>' + fmtKes(r.recipeUnitCogsKes) + '</td>' +
              '<td>' +
                (r.grossMarginPct !== null
                  ? '<span class="badge ' + (r.grossMarginPct >= 60 ? 'ok' : 'warn') + '">' + fmtKes(r.grossMarginKes) + ' (' + r.grossMarginPct + '%)</span>'
                  : '<span class="muted">&mdash;</span>') +
              '</td>' +
            '</tr>'
          );
        })
        .join('');

      // Render Blind Count Shrinkage Forensics
      const bfBox = document.getElementById('erpBlindForensics');
      if (!counts.length) {
        bfBox.innerHTML = '<div class="muted">No blind closing stock counts submitted yet.</div>';
      } else {
        bfBox.innerHTML = counts
          .map((c) => {
            const hasLoss = Number(c.total_shortage_cost_kes || 0) > 0;
            const linesHtml = (c.lines || [])
              .map(
                (ln) =>
                  '<tr>' +
                    '<td>' + escHtml(ln.stock_name) + '</td>' +
                    '<td>' + Number(ln.expected_qty).toLocaleString() + ' ' + escHtml(ln.base_unit) + '</td>' +
                    '<td>' + Number(ln.counted_qty).toLocaleString() + ' ' + escHtml(ln.base_unit) + '</td>' +
                    '<td style="font-weight:800;color:' + (ln.variance_qty < 0 ? 'var(--red)' : ln.variance_qty > 0 ? 'var(--amber)' : 'var(--green)') + ';">' +
                      (ln.variance_qty > 0 ? '+' : '') + Number(ln.variance_qty).toLocaleString() + ' ' + escHtml(ln.base_unit) +
                    '</td>' +
                    '<td style="font-weight:800;color:' + (ln.variance_cost_kes < 0 ? 'var(--red)' : 'var(--muted)') + ';">' +
                      fmtKes(ln.variance_cost_kes) + ' / ' + fmtKes(ln.variance_retail_kes) +
                    '</td>' +
                  '</tr>'
              )
              .join('');
            return (
              '<div class="card" style="background:var(--bg2);margin-bottom:0;">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                  '<div><strong>' + escHtml(c.shift_label) + '</strong> &bull; Submitted by ' + escHtml(c.submitted_by_name) + ' (' + escHtml(c.submitted_by_role) + ')</div>' +
                  '<span class="badge ' + (hasLoss ? 'err' : 'ok') + '">' +
                    (hasLoss
                      ? 'SHORTAGE: -' + fmtKes(c.total_shortage_cost_kes) + ' Cost (-' + fmtKes(c.total_shortage_retail_kes) + ' Retail)'
                      : 'ZERO SHORTAGE') +
                  '</span>' +
                '</div>' +
                '<div style="overflow-x:auto;margin-top:8px;">' +
                  '<table><thead><tr><th>Item</th><th>System Expected</th><th>Blind Counted</th><th>Variance</th><th>Cost / Retail Impact</th></tr></thead>' +
                  '<tbody>' + linesHtml + '</tbody></table>' +
                '</div>' +
              '</div>'
            );
          })
          .join('');
      }
    }

    document.getElementById('refreshErpBtn').addEventListener('click', loadErpDashboard);
    document.getElementById('erpStockTbody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-restock-id]');
      if (!btn) return;
      const id = btn.getAttribute('data-restock-id');
      const itemName = btn.getAttribute('data-restock-name');
      btn.disabled = true;
      try {
        await api('/v1/stock/items/' + encodeURIComponent(id) + '/movements', {
          method: 'POST',
          body: {
            movementType: 'restock',
            packCount: 1,
            note: 'Quick +1 pack restock via Manager POS ERP',
          },
        });
        showMsg('stockFormMsg', 'Restocked +1 pack of ' + itemName + '.', 'ok');
        await loadErpDashboard();
      } catch (err) {
        showMsg('stockFormMsg', err.message || 'Restock failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    // TAB 5: SUPPLIER PROCUREMENT & BARCODE GRN
    function renderGrnDraft() {
      const box = document.getElementById('grnDraftList');
      if (!grnDraftLines.length) {
        box.innerHTML = '<div class="muted" style="font-size:0.8rem;">Scan a barcode or click + Add Delivery Line to build the GRN.</div>';
        return;
      }
      box.innerHTML = grnDraftLines
        .map(
          (l, idx) =>
            '<div class="cart-line">' +
              '<div><strong>' + escHtml(l.stockName) + '</strong> <span class="muted">(' + escHtml(l.stockCode) + ')</span>' +
              '<div class="muted" style="font-size:0.76rem;">' + l.receivedPacks + ' packs &times; ' + fmtKes(l.receivedPackCostKes) + ' = ' + fmtKes(l.receivedPacks * l.receivedPackCostKes) + '</div></div>' +
              '<button type="button" class="btn btn-ghost btn-sm" data-rm-grn="' + idx + '">Remove</button>' +
            '</div>'
        )
        .join('');
    }

    document.getElementById('grnDraftList').addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm-grn]');
      if (!rm) return;
      grnDraftLines.splice(Number(rm.getAttribute('data-rm-grn')), 1);
      renderGrnDraft();
    });

    async function loadReceivingDashboard() {
      if (!hasPerm('inventory:write')) return;
      const [supData, stockData, grnData] = await Promise.all([
        api('/v1/erp/suppliers'),
        api('/v1/stock/items'),
        api('/v1/erp/grns?limit=15'),
      ]);
      suppliersList = supData.suppliers || [];
      managerStockItems = stockData.items || [];
      const grns = grnData.grns || [];

      const supSel = document.getElementById('grnSupplier');
      supSel.innerHTML = suppliersList.length
        ? suppliersList.map((s) => '<option value="' + escHtml(s.id) + '">' + escHtml(s.name) + (s.kra_pin ? ' (' + escHtml(s.kra_pin) + ')' : '') + '</option>').join('')
        : '<option value="">Add a supplier on the left first</option>';

      const stSel = document.getElementById('grnStockSelect');
      stSel.innerHTML = managerStockItems.length
        ? managerStockItems.map((s) => '<option value="' + escHtml(s.id) + '" data-cost="' + Number(s.pack_cost_kes) + '">' + escHtml(s.name) + ' (' + escHtml(s.code) + ')</option>').join('')
        : '<option value="">Create raw stock items in Stock tab first</option>';

      document.getElementById('suppliersTbody').innerHTML = suppliersList.length
        ? suppliersList
            .map(
              (s) =>
                '<tr>' +
                  '<td><strong>' + escHtml(s.name) + '</strong></td>' +
                  '<td>' + (s.kra_pin ? '<code>' + escHtml(s.kra_pin) + '</code>' : '<span class="badge warn">Missing PIN</span>') + '</td>' +
                  '<td>' + Number(s.grnCount || 0) + '</td>' +
                  '<td>' + fmtKes(s.totalPurchasedKes) + '</td>' +
                  '<td style="font-weight:800;color:' + (s.outstandingPayableKes > 0 ? 'var(--amber)' : 'var(--green)') + ';">' + fmtKes(s.outstandingPayableKes) + '</td>' +
                  '<td style="color:var(--green);font-weight:800;">' + fmtKes(s.claimableInputVatKes) + '</td>' +
                '</tr>'
            )
            .join('')
        : '<tr><td colspan="6" class="muted">No suppliers registered yet.</td></tr>';

      const hist = document.getElementById('grnHistoryBox');
      hist.innerHTML = grns.length
        ? grns
            .map((g) => {
              const creep = Number(g.price_creep_total_kes || 0);
              const out = Number(g.outstandingKes || 0);
              return (
                '<div class="card" style="background:var(--bg2);margin-bottom:0;">' +
                  '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                    '<div><strong>' + escHtml(g.grn_number) + '</strong> &bull; ' + escHtml(g.supplier_name) +
                      (g.supplier_etims_cu_no ? ' &bull; CU: <code>' + escHtml(g.supplier_etims_cu_no) + '</code>' : '') +
                    '</div>' +
                    '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
                      (creep > 0 ? '<span class="badge err">PRICE CREEP +' + fmtKes(creep) + '</span>' : '') +
                      '<span class="badge ' + (out === 0 ? 'ok' : 'warn') + '">' + escHtml(String(g.payment_status).toUpperCase()) + ' &bull; Total ' + fmtKes(g.total_cost_kes) + ' (Input VAT ' + fmtKes(g.input_vat_kes) + ')</span>' +
                      (out > 0 ? '<button type="button" class="btn btn-gold btn-sm" data-pay-grn="' + escHtml(g.id) + '" data-pay-amt="' + out + '">Settle ' + fmtKes(out) + '</button>' : '') +
                    '</div>' +
                  '</div>' +
                '</div>'
              );
            })
            .join('')
        : '<div class="muted">No Goods Received Notes posted yet.</div>';

      renderGrnDraft();
    }

    document.getElementById('supplierForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/v1/erp/suppliers', {
          method: 'POST',
          body: {
            name: document.getElementById('supName').value.trim(),
            kraPin: document.getElementById('supPin').value.trim().toUpperCase(),
            phone: document.getElementById('supPhone').value.trim(),
            paymentTermsDays: Math.max(0, Math.round(Number(document.getElementById('supTerms').value || 0))),
          },
        });
        showMsg('supMsg', (res.created ? 'Registered ' : 'Updated ') + res.supplier.name + '.', 'ok');
        await loadReceivingDashboard();
      } catch (err) {
        showMsg('supMsg', err.message || 'Unable to save supplier.', 'err');
      }
    });

    document.getElementById('barcodeLookupBtn').addEventListener('click', async () => {
      const q = document.getElementById('barcodeScanInput').value.trim();
      if (!q) return;
      try {
        const d = await api('/v1/erp/stock-lookup?q=' + encodeURIComponent(q));
        const it = d.item;
        const existing = grnDraftLines.find((l) => l.stockItemId === it.id);
        if (existing) existing.receivedPacks += 1;
        else {
          grnDraftLines.push({
            stockItemId: it.id,
            stockCode: it.code,
            stockName: it.name,
            receivedPacks: 1,
            receivedPackCostKes: Number(it.pack_cost_kes || 0),
          });
        }
        document.getElementById('barcodeScanInput').value = '';
        renderGrnDraft();
      } catch (err) {
        showMsg('grnMsg', err.message || 'Barcode not matched.', 'warn');
      }
    });

    document.getElementById('addGrnLineBtn').addEventListener('click', () => {
      const stId = document.getElementById('grnStockSelect').value;
      const st = managerStockItems.find((s) => s.id === stId);
      if (!st) return showMsg('grnMsg', 'Select a raw stock item first.', 'warn');
      const packs = Math.max(1, Math.round(Number(document.getElementById('grnPacks').value || 1)));
      const cost = Math.max(0, Math.round(Number(document.getElementById('grnPackCost').value || 0)));
      const existing = grnDraftLines.find((l) => l.stockItemId === st.id);
      if (existing) {
        existing.receivedPacks += packs;
        existing.receivedPackCostKes = cost;
      } else {
        grnDraftLines.push({
          stockItemId: st.id,
          stockCode: st.code,
          stockName: st.name,
          receivedPacks: packs,
          receivedPackCostKes: cost,
        });
      }
      renderGrnDraft();
    });

    document.getElementById('grnForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const supplierId = document.getElementById('grnSupplier').value;
      if (!supplierId) return showMsg('grnMsg', 'Register and select a supplier first.', 'warn');
      if (!grnDraftLines.length) return showMsg('grnMsg', 'Add at least one received stock line.', 'warn');
      try {
        const res = await api('/v1/erp/grns', {
          method: 'POST',
          body: {
            idempotencyKey: newIdem('grn'),
            supplierId,
            supplierInvoiceRef: document.getElementById('grnInvRef').value.trim(),
            supplierEtimsCuNo: document.getElementById('grnEtimsCu').value.trim(),
            paidAmountKes: Math.max(0, Math.round(Number(document.getElementById('grnPaidKes').value || 0))),
            lines: grnDraftLines.map((l) => ({
              stockItemId: l.stockItemId,
              receivedPacks: l.receivedPacks,
              looseUnits: 0,
              receivedPackCostKes: l.receivedPackCostKes,
            })),
          },
        });
        grnDraftLines = [];
        const g = res.grn || {};
        const creep = Number(g.price_creep_total_kes || 0);
        showMsg(
          'grnMsg',
          '✅ Posted ' + g.grn_number + ' (' + fmtKes(g.total_cost_kes) + ' • Claimable Input VAT: ' + fmtKes(g.input_vat_kes) + ')' +
            (creep > 0 ? ' — ⚠ PRICE CREEP DETECTED: +' + fmtKes(creep) + ' above baseline!' : ''),
          creep > 0 ? 'warn' : 'ok'
        );
        await loadReceivingDashboard();
      } catch (err) {
        showMsg('grnMsg', err.message || 'Failed to post GRN.', 'err');
      }
    });

    document.getElementById('refreshReceivingBtn').addEventListener('click', loadReceivingDashboard);
    document.getElementById('grnHistoryBox').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-pay-grn]');
      if (!btn) return;
      const id = btn.getAttribute('data-pay-grn');
      const amt = Number(btn.getAttribute('data-pay-amt') || 0);
      btn.disabled = true;
      try {
        await api('/v1/erp/grns/' + encodeURIComponent(id) + '/payments', {
          method: 'POST',
          body: {
            amountKes: amt,
            paymentRef: 'SUPPAY-' + Date.now().toString().slice(-6),
            note: 'Settled via Manager Receiving Console',
          },
        });
        await loadReceivingDashboard();
      } catch (err) {
        showMsg('grnMsg', err.message || 'Supplier payment failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    // TAB 6: KRA eTIMS OSCU & VAT RETURN ENGINE
    async function loadEtimsDashboard() {
      if (!hasPerm('reports:read')) return;
      const [cfg, invData, ordData] = await Promise.all([
        api('/v1/erp/etims/config'),
        api('/v1/erp/etims/invoices?limit=30'),
        api('/v1/orders?limit=25').catch(() => ({ orders: [] })),
      ]);

      const s = invData.summary || {};
      document.getElementById('etimsKpis').innerHTML =
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Net Fiscal Sales</div><div class="kpi-val" style="color:var(--gold);">' + fmtKes(s.netFiscalSalesKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Output VAT (16%)</div><div class="kpi-val">' + fmtKes(s.outputVatKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Claimable Input VAT (GRNs)</div><div class="kpi-val" style="color:var(--green);">' + fmtKes(s.claimableInputVatKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Net VAT Payable to KRA</div><div class="kpi-val" style="color:var(--amber);">' + fmtKes(s.netVatPayableKes) + '</div></div>';

      if (hasPerm('integrations:manage')) {
        document.getElementById('etimsConfigCard').style.display = 'block';
        if (cfg.configured) {
          document.getElementById('cfgKraPin').value = cfg.kraPin || '';
          document.getElementById('cfgBhfId').value = cfg.bhfId || '00';
          document.getElementById('cfgEnv').value = cfg.environment || 'sandbox';
          document.getElementById('cfgSerial').value = cfg.deviceSerial || '';
          document.getElementById('cfgTaxType').value = cfg.defaultTaxType || 'B';
          document.getElementById('cfgOscuUrl').value = cfg.oscuBaseUrl || '';
        }
      }
      document.getElementById('retryOscuBtn').style.display = hasPerm('inventory:write') ? 'inline-flex' : 'none';

      const paidOrders = (ordData.orders || []).filter((o) => o.status !== 'pending_payment' && o.status !== 'void');
      const ordSel = document.getElementById('etimsOrderSelect');
      ordSel.innerHTML = paidOrders.length
        ? paidOrders
            .map(
              (o) =>
                '<option value="' + escHtml(o.id) + '">' +
                escHtml(o.order_ref) + ' &bull; ' + fmtKes(o.total_kes) + ' &bull; ' + escHtml(o.guest_name) +
                '</option>'
            )
            .join('')
        : '<option value="">No settled orders yet</option>';

      const invs = invData.invoices || [];
      document.getElementById('etimsInvoicesTbody').innerHTML = invs.length
        ? invs
            .map(
              (iv) =>
                '<tr>' +
                  '<td><strong>#' + iv.invc_no + '</strong> ' + (iv.doc_type === 'credit_note' ? '<span class="badge err">CN</span>' : '') + '</td>' +
                  '<td><code>' + escHtml(iv.cu_invoice_number) + '</code></td>' +
                  '<td>' + escHtml(iv.order_ref) + '</td>' +
                  '<td>' + escHtml(iv.buyer_name) + (iv.buyer_kra_pin ? '<div class="muted" style="font-size:0.74rem;">PIN: ' + escHtml(iv.buyer_kra_pin) + '</div>' : '') + '</td>' +
                  '<td>' + fmtKes(iv.taxable_amount_kes) + '</td>' +
                  '<td>' + fmtKes(iv.vat_amount_kes) + '</td>' +
                  '<td><strong>' + fmtKes(iv.gross_amount_kes) + '</strong></td>' +
                  '<td><span class="badge ' + (iv.oscu_status === 'transmitted_oscu' ? 'ok' : 'warn') + '">' + escHtml(iv.oscu_status) + '</span></td>' +
                '</tr>'
            )
            .join('')
        : '<tr><td colspan="8" class="muted">No KRA eTIMS fiscal documents issued yet.</td></tr>';
    }

    document.getElementById('etimsConfigForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const cmcRaw = document.getElementById('cfgCmcKey').value.trim();
      const payload = {
        kraPin: document.getElementById('cfgKraPin').value.trim().toUpperCase(),
        bhfId: document.getElementById('cfgBhfId').value.trim(),
        environment: document.getElementById('cfgEnv').value,
        deviceSerial: document.getElementById('cfgSerial').value.trim(),
        defaultTaxType: document.getElementById('cfgTaxType').value,
        oscuBaseUrl: document.getElementById('cfgOscuUrl').value.trim(),
        autoFiscalizePaidOrders: true,
      };
      if (cmcRaw) payload.cmcKey = cmcRaw;
      try {
        const saved = await api('/v1/erp/etims/config', { method: 'PUT', body: payload });
        document.getElementById('cfgCmcKey').value = '';
        showMsg(
          'etimsCfgMsg',
          '✅ KRA eTIMS configured for PIN ' + saved.kraPin + ' (CMC Vaulted: ' + (saved.hasCmcKey ? 'YES' : 'NO') + ').',
          'ok'
        );
        await loadEtimsDashboard();
      } catch (err) {
        showMsg('etimsCfgMsg', err.message || 'Unable to save eTIMS settings.', 'err');
      }
    });

    document.getElementById('issueEtimsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const ordId = document.getElementById('etimsOrderSelect').value;
      if (!ordId) return showMsg('etimsIssueMsg', 'Select a settled order first.', 'warn');
      try {
        const res = await api('/v1/orders/' + encodeURIComponent(ordId) + '/etims', {
          method: 'POST',
          body: {
            buyerKraPin: document.getElementById('etimsBuyerPin').value.trim().toUpperCase(),
            buyerName: document.getElementById('etimsBuyerName').value.trim() || undefined,
          },
        });
        const iv = res.invoice;
        showMsg('etimsIssueMsg', '✅ Fiscalized ' + iv.cu_invoice_number + ' (' + iv.oscu_status + ').', 'ok');
        const card = document.getElementById('etimsPreviewCard');
        card.style.display = 'block';
        card.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">' +
            '<div>' +
              '<div style="font-weight:900;color:var(--gold);">KRA eTIMS TAX INVOICE #' + iv.invc_no + '</div>' +
              '<div class="muted">CU No: <code>' + escHtml(iv.cu_invoice_number) + '</code> &bull; Seller PIN: <code>' + escHtml(iv.seller_kra_pin) + '</code></div>' +
              (iv.buyer_kra_pin ? '<div class="muted">Buyer: ' + escHtml(iv.buyer_name) + ' (PIN: <code>' + escHtml(iv.buyer_kra_pin) + '</code>)</div>' : '') +
              '<div style="margin-top:6px;">Taxable: <strong>' + fmtKes(iv.taxable_amount_kes) + '</strong> &bull; 16% VAT: <strong>' + fmtKes(iv.vat_amount_kes) + '</strong> &bull; Total: <strong>' + fmtKes(iv.gross_amount_kes) + '</strong></div>' +
              '<div class="muted" style="font-size:0.75rem;margin-top:4px;">Signature: <code>' + escHtml(iv.rcpt_sign) + '</code></div>' +
            '</div>' +
            (res.qrDataUri ? '<img src="' + escHtml(res.qrDataUri) + '" width="108" height="108" style="border-radius:8px;background:#fff;padding:4px;" alt="KRA eTIMS Verification QR" />' : '') +
          '</div>';
        await loadEtimsDashboard();
      } catch (err) {
        showMsg('etimsIssueMsg', err.message || 'Failed to issue KRA eTIMS invoice.', 'err');
      }
    });

    document.getElementById('retryOscuBtn').addEventListener('click', async () => {
      try {
        const r = await api('/v1/erp/etims/retry-queued', { method: 'POST', body: {} });
        showMsg('etimsIssueMsg', 'OSCU Queue Flush: ' + r.transmittedCount + ' transmitted, ' + r.stillQueuedCount + ' remaining.', 'ok');
        await loadEtimsDashboard();
      } catch (err) {
        showMsg('etimsIssueMsg', err.message || 'OSCU flush failed.', 'err');
      }
    });

    document.getElementById('downloadVatCsvBtn').addEventListener('click', async () => {
      try {
        const res = await fetch('/v1/erp/etims/export.csv', {
          headers: { Authorization: 'Bearer ' + token },
        });
        if (!res.ok) throw new Error('Unable to export VAT CSV');
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'kra-etims-vat-return.csv';
        a.click();
      } catch (err) {
        showMsg('etimsIssueMsg', err.message || 'Export failed.', 'err');
      }
    });

    // TAB 7: GEOFENCED SHIFT ATTENDANCE & KENYAN STATUTORY PAYROLL
    async function loadPayrollAndShiftTab() {
      const my = await api('/v1/erp/hr/my-status');
      const badge = document.getElementById('myShiftBadge');
      const inBtn = document.getElementById('clockInBtn');
      const outBtn = document.getElementById('clockOutBtn');

      if (my.activeShift) {
        badge.textContent = '● ON SHIFT (' + String(my.activeShift.geofence_status).toUpperCase() + ')';
        badge.className = my.activeShift.geofence_status === 'outside_geofence' ? 'badge err' : 'badge ok';
        inBtn.style.display = 'none';
        outBtn.style.display = 'inline-flex';
      } else {
        badge.textContent = 'OFF SHIFT';
        badge.className = 'badge warn';
        inBtn.style.display = 'inline-flex';
        outBtn.style.display = 'none';
      }

      document.getElementById('myRecentShifts').innerHTML = (my.recentShifts || []).slice(0, 5).map((s) =>
        '<div class="cart-line">' +
          '<div><strong>' + escHtml(s.clock_in_at.slice(0, 16).replace('T', ' ')) + ' UTC</strong>' +
          '<div class="muted" style="font-size:0.76rem;">Worked: ' + Number(s.worked_minutes || 0) + ' mins &bull; ' + escHtml(s.geofence_status) +
            (s.distance_meters != null ? ' (' + s.distance_meters + 'm)' : '') + '</div></div>' +
          '<span class="badge ' + (s.status === 'open' ? 'ok' : '') + '">' + escHtml(s.status.toUpperCase()) + '</span>' +
        '</div>'
      ).join('');

      if (hasPerm('inventory:write')) {
        document.getElementById('managerRosterBox').style.display = 'block';
        const att = await api('/v1/erp/hr/attendance?limit=25');
        const sb = document.getElementById('rosterSummaryBadge');
        sb.textContent = att.onDutyCount + ' On Duty' + (att.outsideGeofenceCount > 0 ? ' • ' + att.outsideGeofenceCount + ' Outside Geofence!' : '');
        sb.className = 'badge ' + (att.outsideGeofenceCount > 0 ? 'err' : 'ok');
        document.getElementById('rosterTbody').innerHTML = (att.shifts || []).length
          ? att.shifts.map((s) =>
              '<tr>' +
                '<td><strong>' + escHtml(s.staff_name) + '</strong></td>' +
                '<td>' + escHtml(s.staff_role) + '</td>' +
                '<td>' + escHtml(s.clock_in_at.slice(0, 16).replace('T', ' ')) + '</td>' +
                '<td>' + Number(s.worked_minutes || 0) + 'm</td>' +
                '<td><span class="badge ' + (s.geofence_status === 'verified_onsite' ? 'ok' : s.geofence_status === 'outside_geofence' ? 'err' : 'warn') + '">' +
                  escHtml(s.geofence_status) + (s.distance_meters != null ? ' (' + s.distance_meters + 'm)' : '') + '</span></td>' +
                '<td>' + escHtml(s.status) + '</td>' +
              '</tr>'
            ).join('')
          : '<tr><td colspan="6" class="muted">No shift records yet.</td></tr>';
      }

      if (hasPerm('staff:manage')) {
        document.getElementById('ownerPayrollBox').style.display = 'block';
        const [profData, runsData] = await Promise.all([
          api('/v1/erp/hr/comp-profiles'),
          api('/v1/erp/hr/payroll-runs?limit=10'),
        ]);
        const profiles = profData.profiles || [];
        document.getElementById('cpStaffSelect').innerHTML = profiles
          .map((p) => '<option value="' + escHtml(p.staff_id) + '">' + escHtml(p.full_name) + ' (' + escHtml(p.role) + ')</option>')
          .join('');
        document.getElementById('compProfilesTbody').innerHTML = profiles
          .map((p) =>
            '<tr>' +
              '<td><strong>' + escHtml(p.full_name) + '</strong></td>' +
              '<td>' + escHtml(p.employment_type === 'casual_daily' ? 'Casual/Day' : 'Salaried') + '</td>' +
              '<td>' + fmtKes(p.base_rate_kes) + '</td>' +
              '<td>' + (Number(p.commission_bps || 0) / 100).toFixed(1) + '%</td>' +
            '</tr>'
          ).join('');

        const runs = runsData.runs || [];
        document.getElementById('payrollRunsList').innerHTML = runs.length
          ? runs.map((r) =>
              '<div class="card" style="background:var(--bg2);margin-bottom:0;">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                  '<div><strong>' + escHtml(r.run_number) + ' &bull; ' + escHtml(r.period_label) + '</strong>' +
                    '<div class="muted" style="font-size:0.78rem;">' + r.staff_count + ' Staff &bull; Gross ' + fmtKes(r.total_gross_kes) +
                    ' &bull; PAYE ' + fmtKes(r.total_paye_kes) + ' &bull; SHIF ' + fmtKes(r.total_shif_kes) +
                    ' &bull; NSSF ' + fmtKes(r.total_nssf_employee_kes) + ' &bull; AHL ' + fmtKes(r.total_ahl_employee_kes) + '</div>' +
                    '<div style="margin-top:4px;font-weight:900;color:var(--green);">Net M-Pesa Payout: ' + fmtKes(r.total_net_pay_kes) + ' (Total Employer Cost: ' + fmtKes(r.total_employer_cost_kes) + ')</div>' +
                  '</div>' +
                  '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
                    '<button type="button" class="btn btn-gold btn-sm" data-dl-payroll="' + escHtml(r.id) + '" data-dl-num="' + escHtml(r.run_number) + '">⬇ M-Pesa &amp; KRA P10 CSV</button>' +
                    (r.status !== 'paid'
                      ? '<button type="button" class="btn btn-green btn-sm" data-pay-payroll="' + escHtml(r.id) + '">Mark Disbursed</button>'
                      : '<span class="badge ok">PAID (' + escHtml(r.payment_ref) + ')</span>') +
                  '</div>' +
                '</div>' +
              '</div>'
            ).join('')
          : '<div class="muted">No payroll runs generated yet.</div>';
      }
    }

    document.getElementById('clockInBtn').addEventListener('click', async () => {
      const btn = document.getElementById('clockInBtn');
      btn.disabled = true;
      hideMsg('clockMsg');
      let coords = {};
      if ('geolocation' in navigator) {
        await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              coords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
              resolve();
            },
            () => resolve(),
            { enableHighAccuracy: true, timeout: 5000 }
          );
        });
      }
      try {
        const out = await apiOrQueueOffline(
          '/v1/erp/hr/clock-in',
          {
            ...coords,
            deviceLabel: 'Staff-Tap-POS-PWA',
            notes: document.getElementById('clockNoteInput').value.trim(),
          },
          'Shift Clock-In'
        );
        if (out.queuedOffline) {
          showMsg('clockMsg', '⚡ Clock-in recorded offline (' + out.pendingCount + ' queued) — will auto-sync when online.', 'warn');
        } else {
          const res = out.data;
          showMsg(
            'clockMsg',
            '✅ Clocked in (' + res.shift.geofence_status + (res.shift.distance_meters != null ? ' • ' + res.shift.distance_meters + 'm from venue' : '') + ').',
            res.shift.geofence_status === 'outside_geofence' ? 'warn' : 'ok'
          );
          await loadPayrollAndShiftTab();
          refreshTopQuickClock().catch(() => {});
        }
      } catch (err) {
        showMsg('clockMsg', err.message || 'Clock-in failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('clockOutBtn').addEventListener('click', async () => {
      const btn = document.getElementById('clockOutBtn');
      btn.disabled = true;
      try {
        const out = await apiOrQueueOffline(
          '/v1/erp/hr/clock-out',
          { notes: document.getElementById('clockNoteInput').value.trim() },
          'Shift Clock-Out'
        );
        if (out.queuedOffline) {
          showMsg('clockMsg', '⚡ Clock-out recorded offline (' + out.pendingCount + ' queued) — will auto-sync when online.', 'warn');
        } else {
          const res = out.data;
          showMsg('clockMsg', '⏹ Shift completed (' + res.shift.worked_minutes + ' minutes logged).', 'ok');
          await loadPayrollAndShiftTab();
          refreshTopQuickClock().catch(() => {});
        }
      } catch (err) {
        showMsg('clockMsg', err.message || 'Clock-out failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('compProfileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const commPct = Math.max(0, Number(document.getElementById('cpCommPct').value || 0));
        await api('/v1/erp/hr/comp-profiles', {
          method: 'PUT',
          body: {
            staffId: document.getElementById('cpStaffSelect').value,
            employmentType: document.getElementById('cpType').value,
            baseRateKes: Math.max(0, Math.round(Number(document.getElementById('cpBaseKes').value || 0))),
            commissionBps: Math.min(5000, Math.round(commPct * 100)),
            mpesaPayoutPhone: document.getElementById('cpPhone').value.trim(),
            kraPin: document.getElementById('cpKraPin').value.trim().toUpperCase(),
          },
        });
        showMsg('cpMsg', '✅ Saved staff compensation & commission profile.', 'ok');
        await loadPayrollAndShiftTab();
      } catch (err) {
        showMsg('cpMsg', err.message || 'Failed to save profile.', 'err');
      }
    });

    document.getElementById('payrollRunForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const days = Math.max(1, Math.round(Number(document.getElementById('prDaysBack').value || 30)));
      const end = new Date();
      const start = new Date(end.getTime() - days * 86400000);
      try {
        const res = await api('/v1/erp/hr/payroll-runs', {
          method: 'POST',
          body: {
            idempotencyKey: newIdem('payrun'),
            periodLabel: document.getElementById('prLabel').value.trim(),
            periodStart: start.toISOString(),
            periodEnd: end.toISOString(),
          },
        });
        showMsg('prMsg', '✅ Generated ' + res.run.run_number + ' — Net M-Pesa Payout: ' + fmtKes(res.run.total_net_pay_kes) + '.', 'ok');
        await loadPayrollAndShiftTab();
      } catch (err) {
        showMsg('prMsg', err.message || 'Payroll generation failed.', 'err');
      }
    });

    document.getElementById('payrollRunsList').addEventListener('click', async (e) => {
      const dl = e.target.closest('[data-dl-payroll]');
      if (dl) {
        const id = dl.getAttribute('data-dl-payroll');
        const num = dl.getAttribute('data-dl-num') || 'payroll';
        const res = await fetch('/v1/erp/hr/payroll-runs/' + encodeURIComponent(id) + '/export.csv', {
          headers: { Authorization: 'Bearer ' + token },
        });
        if (res.ok) {
          const blob = await res.blob();
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = num.toLowerCase() + '-mpesa-kra.csv';
          a.click();
        }
        return;
      }
      const pay = e.target.closest('[data-pay-payroll]');
      if (pay) {
        const id = pay.getAttribute('data-pay-payroll');
        pay.disabled = true;
        try {
          await api('/v1/erp/hr/payroll-runs/' + encodeURIComponent(id) + '/mark-paid', {
            method: 'POST',
            body: { paymentRef: 'MPESA-B2C-' + Date.now().toString().slice(-6) },
          });
          await loadPayrollAndShiftTab();
        } catch (err) {
          showMsg('prMsg', err.message || 'Unable to mark paid.', 'err');
        }
      }
    });

    // TAB 8: OPERATING EXPENSES (OPEX) & REAL-TIME EXECUTIVE P&L
    async function loadPnlDashboard() {
      if (!hasPerm('inventory:write')) return;
      const [pnl, expData] = await Promise.all([
        api('/v1/erp/finance/pnl'),
        api('/v1/erp/finance/expenses?limit=25'),
      ]);

      const p = pnl.profitability || {};
      const r = pnl.revenue || {};
      const t = pnl.taxAndBalancePosition || {};

        document.getElementById('pnlKpis').innerHTML =
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Net Sales (Ex-VAT)</div><div class="kpi-val" style="color:var(--gold);">' + fmtKes(r.netRevenueExVatKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Gross Profit (' + (p.grossMarginPct || 0) + '%)</div><div class="kpi-val">' + fmtKes(p.grossProfitKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Expenses + Payroll</div><div class="kpi-val">' + fmtKes((p.opexNetExVatKes || 0) + (p.payrollEmployerCostKes || 0)) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">30-Day Net Profit (' + (p.netMarginPct || 0) + '%)</div><div class="kpi-val" style="color:' + (p.netOperatingProfitKes >= 0 ? 'var(--green)' : 'var(--red)') + ';">' + fmtKes(p.netOperatingProfitKes) + '</div></div>';

      const rows = [
        ['Total Paid Sales (M-Pesa + Cash + Card + Till)', fmtKes(r.grossSalesKes), 'var(--gold)'],
        ['Less: Output VAT (16% KRA)', '-' + fmtKes(r.fiscalOutputVatKes), 'var(--muted)'],
        ['Net Sales (Ex-VAT)', fmtKes(r.netRevenueExVatKes), 'var(--text)'],
        ['Less: Cost of Stock Sold', '-' + fmtKes(pnl.cogsAndShrinkage.recipeCogsKes), 'var(--muted)'],
        ['Less: Closing Stock Shortages (Cost)', '-' + fmtKes(pnl.cogsAndShrinkage.shrinkageCostKes), pnl.cogsAndShrinkage.shrinkageCostKes > 0 ? 'var(--red)' : 'var(--muted)'],
        ['Gross Profit After Stock Costs', fmtKes(p.grossProfitKes) + ' (' + p.grossMarginPct + '%)', 'var(--gold)'],
        ['Less: Business Expenses (Ex-VAT)', '-' + fmtKes(p.opexNetExVatKes), 'var(--muted)'],
        ['Less: Staff Payroll & Statutory Contributions', '-' + fmtKes(p.payrollEmployerCostKes), 'var(--muted)'],
        ['Net Business Profit', fmtKes(p.netOperatingProfitKes) + ' (' + p.netMarginPct + '%)', p.netOperatingProfitKes >= 0 ? 'var(--green)' : 'var(--red)'],
        ['Net KRA VAT Payable (After Supplier & Expense VAT)', fmtKes(t.netKraVatPayableKes), 'var(--amber)'],
        ['Statutory Payroll Taxes (PAYE + SHIF + NSSF + Housing)', fmtKes(pnl.payrollSummary.totalStatutoryRemittanceKes), 'var(--amber)'],
        ['Current Stock Value on Shelf (At Cost)', fmtKes(t.inventoryAssetCostValueKes), 'var(--green)'],
        ['Unpaid Supplier Bills', fmtKes(t.supplierPayablesOutstandingKes), t.supplierPayablesOutstandingKes > 0 ? 'var(--amber)' : 'var(--muted)'],
      ];

      document.getElementById('pnlStatementTbody').innerHTML = rows
        .map(
          ([label, val, col]) =>
            '<tr><td><strong>' + escHtml(label) + '</strong></td><td style="text-align:right;font-weight:900;color:' + col + ';">' + escHtml(val) + '</td></tr>'
        )
        .join('');

      const exps = expData.expenses || [];
      document.getElementById('opexTbody').innerHTML = exps.length
        ? exps.map((x) =>
            '<tr>' +
              '<td><code>' + escHtml(x.expense_ref) + '</code></td>' +
              '<td>' + escHtml(x.category) + '</td>' +
              '<td><strong>' + escHtml(x.vendor_name) + '</strong>' + (x.vendor_etims_cu_no ? '<div class="muted" style="font-size:0.74rem;">CU: ' + escHtml(x.vendor_etims_cu_no) + '</div>' : '') + '</td>' +
              '<td>' + fmtKes(x.amount_kes) + '</td>' +
              '<td style="color:var(--green);font-weight:800;">' + fmtKes(x.input_vat_kes) + '</td>' +
              '<td><span class="badge ok">' + escHtml(String(x.payment_status).toUpperCase()) + '</span></td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="6" class="muted">No operating expenses logged yet.</td></tr>';

      loadCpaAndPayoutsSection().catch(() => {});
    }

    document.getElementById('opexForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await apiOrQueueOffline(
          '/v1/erp/finance/expenses',
          {
            idempotencyKey: newIdem('opex'),
            category: document.getElementById('oxCat').value,
            amountKes: Math.max(1, Math.round(Number(document.getElementById('oxAmount').value || 0))),
            vendorName: document.getElementById('oxVendor').value.trim(),
            paymentMethod: document.getElementById('oxMethod').value,
            vendorKraPin: document.getElementById('oxPin').value.trim().toUpperCase(),
            vendorEtimsCuNo: document.getElementById('oxCu').value.trim(),
            description: document.getElementById('oxDesc').value.trim(),
          },
          'OPEX Expense'
        );
        if (out.queuedOffline) {
          showMsg('oxMsg', '⚡ Expense saved offline (' + out.pendingCount + ' queued) — will sync automatically when online!', 'warn');
        } else {
          const res = out.data;
          showMsg(
            'oxMsg',
            '✅ Logged ' + res.expense.expense_ref + ' (' + fmtKes(res.expense.amount_kes) + ' • Claimable Input VAT: ' + fmtKes(res.expense.input_vat_kes) + ').',
            'ok'
          );
          await loadPnlDashboard();
        }
        document.getElementById('oxAmount').value = '';
      } catch (err) {
        showMsg('oxMsg', err.message || 'Unable to record expense.', 'err');
      }
    });

    document.getElementById('downloadPnlCsvBtn').addEventListener('click', async () => {
      const res = await fetch('/v1/erp/finance/pnl/export.csv', {
        headers: { Authorization: 'Bearer ' + token },
      });
      if (res.ok) {
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'executive-pnl-statement.csv';
        a.click();
      }
    });

    // TAB 0: SOVEREIGN AI OWNER CO-PILOT & AUTONOMOUS COCKPIT
    async function loadGrowthScoreboard() {
      if (!hasPerm('reports:read')) return;
      try {
        const g = await api('/v1/erp/growth/scoreboard');
        const sb = g.scoreboard30d || {};
        const pace = g.dailyPace || {};
        const gv = g.googleVisibility || {};

        document.getElementById('growthHeroTotalKes').textContent = fmtKes(sb.totalExtraRevenueAndSavingsKes || 0);
        const mult = Number(sb.returnMultiple || 0);
        const multBadge = document.getElementById('growthRoiMultipleBadge');
        multBadge.textContent = mult > 0 ? (mult + 'x Plan Return') : 'Live KES Attribution';
        multBadge.className = 'badge ok';

        document.getElementById('growthHeroSub').textContent =
          'Today: ' + fmtKes(pace.todaySalesKes || 0) +
          ' (7-Day Avg: ' + fmtKes(pace.dailyAverage7dKes || 0) + '/day) • Google Rating: ' +
          (gv.totalReviews > 0 ? (gv.averageRating + '★ (' + gv.google5StarRedirects + ' sent to Google Maps)') : '5★ Funnel Active');

        const roasNote = sb.adSpendKes > 0
          ? (sb.adRoasMultiple + 'x return on ' + fmtKes(sb.adSpendKes) + ' ads')
          : (Number(sb.adsOrdersCount || 0) + ' verified ad orders');
        const repeatAndBoostKes = Number(sb.repeatLoyaltySalesKes || 0) + Number(sb.flashBoosterSalesKes || 0);
        const repeatCnt = Number(sb.repeatLoyaltyOrdersCount || 0) + Number(sb.flashBoosterOrdersCount || 0);

        document.getElementById('growthBreakdownGrid').innerHTML =
          '<div class="card" style="margin-bottom:0;background:var(--bg2);padding:12px;">' +
            '<div class="muted" style="font-size:0.76rem;">📣 Ads &rarr; M-Pesa Sales</div>' +
            '<div style="font-size:1.18rem;font-weight:900;color:var(--gold);margin-top:2px;">' + fmtKes(sb.adsToMpesaSalesKes || 0) + '</div>' +
            '<div class="muted" style="font-size:0.74rem;margin-top:2px;">' + escHtml(roasNote) + '</div>' +
          '</div>' +
          '<div class="card" style="margin-bottom:0;background:var(--bg2);padding:12px;">' +
            '<div class="muted" style="font-size:0.76rem;">🤖 24/7 AI &amp; Self-Serve Sales</div>' +
            '<div style="font-size:1.18rem;font-weight:900;color:var(--green);margin-top:2px;">' + fmtKes(sb.aiAndSelfServeSalesKes || 0) + '</div>' +
            '<div class="muted" style="font-size:0.74rem;margin-top:2px;">' + Number(sb.aiAndSelfServeOrdersCount || 0) + ' paid orders • Zero staff typing</div>' +
          '</div>' +
          '<div class="card" style="margin-bottom:0;background:var(--bg2);padding:12px;">' +
            '<div class="muted" style="font-size:0.76rem;">🔁 Repeat VIP &amp; Flash Boosts</div>' +
            '<div style="font-size:1.18rem;font-weight:900;color:var(--gold);margin-top:2px;">' + fmtKes(repeatAndBoostKes) + '</div>' +
            '<div class="muted" style="font-size:0.74rem;margin-top:2px;">' + repeatCnt + ' repeat / flash booster sales</div>' +
          '</div>' +
          '<div class="card" style="margin-bottom:0;background:var(--bg2);padding:12px;">' +
            '<div class="muted" style="font-size:0.76rem;">⭐ Google 5★ &amp; Tax Saved</div>' +
            '<div style="font-size:1.18rem;font-weight:900;color:var(--green);margin-top:2px;">' + Number(gv.google5StarRedirects || 0) + ' &times; 5★ &bull; ' + fmtKes(sb.claimedInputVatKes || 0) + '</div>' +
            '<div class="muted" style="font-size:0.74rem;margin-top:2px;">' + Number(gv.privateRecoveries || 0) + ' private recoveries • 16% VAT saved</div>' +
          '</div>';

        document.getElementById('growthReviewLinkDisplay').textContent = gv.publicReviewPageUrl || (CLIENT_ORIGIN + '/review');
        if (gv.ownerWhatsappPhone && !document.getElementById('growthOwnerPhoneInput').value) {
          document.getElementById('growthOwnerPhoneInput').value = gv.ownerWhatsappPhone;
        }
        if (gv.configuredGoogleReviewUrl && !document.getElementById('growthGoogleUrlInput').value) {
          document.getElementById('growthGoogleUrlInput').value = gv.configuredGoogleReviewUrl;
        }

        const unresolved = (g.recentReviews || []).filter((r) => r.routed_to === 'private_owner_recovery' && Number(r.owner_resolved) === 0);
        const privBox = document.getElementById('growthPrivateReviewsBox');
        if (unresolved.length > 0) {
          privBox.style.display = 'grid';
          privBox.innerHTML = unresolved
            .map(
              (r) =>
                '<div class="card" style="margin-bottom:0;background:var(--bg2);border-color:rgba(245,158,11,0.5);padding:12px;">' +
                  '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                    '<strong>🛡️ Private ' + Number(r.rating) + '★ Feedback Caught Before Google Maps (' + escHtml(r.guest_name || 'Customer') + ')</strong>' +
                    '<button type="button" class="btn btn-green btn-sm" data-resolve-rev="' + escHtml(r.id) + '">✅ Mark Resolved</button>' +
                  '</div>' +
                  '<p class="muted" style="margin-top:4px;">"' + escHtml(r.comment || 'No written note') + '" &bull; Phone: ' + escHtml(r.guest_phone || 'N/A') + ' &bull; VIP Recovery Code: <code>' + escHtml(r.recovery_voucher_code || '') + '</code></p>' +
                '</div>'
            )
            .join('');
        } else {
          privBox.style.display = 'none';
          privBox.innerHTML = '';
        }
      } catch (_e) {}
    }

    async function loadCopilotCockpit() {
      if (!hasPerm('inventory:write')) return;
      loadGrowthScoreboard().catch(() => {});
      try {
        const snap = await api('/v1/erp/ai/cockpit');
        const a = snap.autonomy || {};
        const k = snap.executiveKpis || {};
        const ex = snap.exceptions || [];

        const badge = document.getElementById('autonomyStatusBadge');
        badge.textContent = a.statusLabel || 'AUTONOMOUS MODE ACTIVE';
        badge.className = ex.some((e) => e.severity === 'critical')
          ? 'badge err'
          : ex.length > 0
            ? 'badge warn'
            : 'badge ok';

        document.getElementById('copilotKpis').innerHTML =
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Customer Self-Orders</div><div class="kpi-val" style="color:var(--green);">' + Number(a.zeroTouchRatePct ?? 100) + '% <span class="muted" style="font-size:0.76rem;">(' + Number(a.paidOrders30d || 0) + ' orders)</span></div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">30-Day Net Profit</div><div class="kpi-val" style="color:' + (Number(k.netOperatingProfit30dKes || 0) >= 0 ? 'var(--gold)' : 'var(--red)') + ';">' + fmtKes(k.netOperatingProfit30dKes) + '</div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">30-Day Stock Loss Watch</div><div class="kpi-val" style="color:' + (Number(k.shrinkageRetail30dKes || 0) > 0 ? 'var(--red)' : 'var(--green)') + ';">' + (Number(k.shrinkageRetail30dKes || 0) > 0 ? '-' + fmtKes(k.shrinkageRetail30dKes) : 'KES 0 Loss') + '</div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Approvals Needed</div><div class="kpi-val" style="color:' + (ex.length > 0 ? 'var(--amber)' : 'var(--green)') + ';">' + ex.length + (ex.length === 0 ? ' — All Clear' : ' Pending') + '</div></div>';

        const exBox = document.getElementById('copilotExceptionsBox');
        if (!ex.length) {
          exBox.innerHTML =
            '<div class="card" style="background:var(--bg2);border-color:rgba(34,197,94,0.4);margin-bottom:0;">' +
              '<strong style="color:#86EFAC;">✅ Everything Is Running Smoothly</strong>' +
              '<p class="muted" style="margin-top:4px;">Stock levels, closing counts, staff shifts, and KRA tax receipts are all up to date.</p>' +
            '</div>';
        } else {
          exBox.innerHTML = ex
            .map((e, idx) => {
              const bCls = e.severity === 'critical' ? 'err' : e.severity === 'warning' ? 'warn' : 'ok';
              const actionBtn = e.proposedAction
                ? '<button type="button" class="btn btn-gold btn-sm" style="margin-top:8px;" data-exc-idx="' + idx + '">' + escHtml(e.proposedAction.buttonLabel) + '</button>'
                : '';
              return (
                '<div class="card" style="background:var(--bg2);margin-bottom:0;">' +
                  '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                    '<strong>' + escHtml(e.title) + '</strong>' +
                    '<span class="badge ' + bCls + '">' + escHtml(e.severity.toUpperCase()) + '</span>' +
                  '</div>' +
                  '<p class="muted" style="margin-top:6px;">' + escHtml(e.detail) + '</p>' +
                  actionBtn +
                '</div>'
              );
            })
            .join('');
          exBox._exceptions = ex;
        }
      } catch (err) {
        showMsg('copilotMsg', err.message || 'Unable to load autonomous cockpit.', 'warn');
      }
    }

    async function executeAiProposal(proposal) {
      if (!proposal) return;
      hideMsg('copilotMsg');
      try {
        const res = await api('/v1/erp/ai/execute-action', {
          method: 'POST',
          body: {
            idempotencyKey: newIdem('aiact'),
            actionType: proposal.actionType,
            params: proposal.params || {},
          },
        });
        showMsg('copilotMsg', '✅ Executed: ' + (res.message || proposal.title), 'ok');
        document.getElementById('copilotProposedCard').style.display = 'none';
        stagedAiProposal = null;
        await loadCopilotCockpit();
        loadPosMenu().catch(() => {});
      } catch (err) {
        showMsg('copilotMsg', err.message || 'Action execution failed.', 'err');
      }
    }

    document.getElementById('copilotExceptionsBox').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-exc-idx]');
      if (!btn) return;
      const list = document.getElementById('copilotExceptionsBox')._exceptions || [];
      const item = list[Number(btn.getAttribute('data-exc-idx'))];
      if (item && item.proposedAction) {
        btn.disabled = true;
        executeAiProposal(item.proposedAction).finally(() => { btn.disabled = false; });
      }
    });

    document.getElementById('copilotQuickPrompts').addEventListener('click', (e) => {
      const pill = e.target.closest('[data-ai-prompt]');
      if (!pill) return;
      document.getElementById('copilotPromptInput').value = pill.getAttribute('data-ai-prompt');
      document.getElementById('copilotForm').dispatchEvent(new Event('submit'));
    });

    document.getElementById('refreshCockpitBtn').addEventListener('click', loadCopilotCockpit);

    document.getElementById('btnLaunchFlashBoost').addEventListener('click', () => {
      const box = document.getElementById('growthBoostBox');
      box.style.display = box.style.display === 'none' ? 'block' : 'none';
    });

    document.getElementById('btnToggleVisibilitySetup').addEventListener('click', () => {
      const box = document.getElementById('growthSetupBox');
      box.style.display = box.style.display === 'none' ? 'block' : 'none';
    });

    document.getElementById('growthBoostConfirmBtn').addEventListener('click', async () => {
      const btn = document.getElementById('growthBoostConfirmBtn');
      const offerHeadline = document.getElementById('growthBoostOfferInput').value.trim();
      const targetSegment = document.getElementById('growthBoostSegmentSelect').value;
      if (offerHeadline.length < 4) {
        return showMsg('growthActionMsg', 'Enter a short VIP offer headline first.', 'warn');
      }
      btn.disabled = true;
      hideMsg('growthActionMsg');
      try {
        const out = await api('/v1/erp/growth/flash-boost', {
          method: 'POST',
          body: { offerHeadline, validHours: 3, targetSegment },
        });
        document.getElementById('growthBoostBox').style.display = 'none';
        showMsg(
          'growthActionMsg',
          '🚀 Sent 3-Hour Cash Booster (' + out.boostRef + ') to ' + out.recipientsTargeted + ' opted-in customer(s)! Tracked link: ' + out.trackedOfferUrl,
          'ok'
        );
        await loadGrowthScoreboard();
      } catch (err) {
        showMsg('growthActionMsg', err.message || 'Could not launch Flash Booster.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('btnSendOwnerBrief').addEventListener('click', async () => {
      const btn = document.getElementById('btnSendOwnerBrief');
      btn.disabled = true;
      hideMsg('growthActionMsg');
      try {
        const out = await api('/v1/erp/growth/owner-brief', { method: 'POST', body: {} });
        showMsg(
          'growthActionMsg',
          '📲 Owner Money Brief ' + (out.deliveryMode === 'whatsapp_live' ? 'delivered to your WhatsApp!' : 'queued! ') +
            ' (24h Verified Cash: ' + fmtKes(out.verifiedCash24hKes || 0) + ' • 30d Extra Revenue: ' + fmtKes(out.extraRevenue30dKes || 0) + ')',
          'ok'
        );
      } catch (err) {
        showMsg('growthActionMsg', err.message || 'Could not send Owner Money Brief.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('growthSaveSettingsBtn').addEventListener('click', async () => {
      const btn = document.getElementById('growthSaveSettingsBtn');
      btn.disabled = true;
      hideMsg('growthActionMsg');
      try {
        await api('/v1/erp/growth/settings', {
          method: 'PUT',
          body: {
            ownerPhone: document.getElementById('growthOwnerPhoneInput').value.trim(),
            googleReviewUrl: document.getElementById('growthGoogleUrlInput').value.trim(),
          },
        });
        document.getElementById('growthSetupBox').style.display = 'none';
        showMsg('growthActionMsg', '✅ Saved Owner WhatsApp number & Google Maps 5-Star review link!', 'ok');
        await loadGrowthScoreboard();
      } catch (err) {
        showMsg('growthActionMsg', err.message || 'Could not save visibility settings.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('growthPrivateReviewsBox').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-resolve-rev]');
      if (!btn) return;
      const revId = btn.getAttribute('data-resolve-rev');
      btn.disabled = true;
      try {
        await api('/v1/erp/growth/reviews/' + encodeURIComponent(revId), {
          method: 'PATCH',
          body: { resolved: true },
        });
        showMsg('growthActionMsg', '✅ Customer recovery marked resolved.', 'ok');
        await Promise.all([loadGrowthScoreboard(), loadCopilotCockpit()]);
      } catch (err) {
        showMsg('growthActionMsg', err.message || 'Could not update review status.', 'err');
        btn.disabled = false;
      }
    });

    document.getElementById('copilotForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const prompt = document.getElementById('copilotPromptInput').value.trim();
      if (prompt.length < 2) return showMsg('copilotMsg', 'Type, paste, or speak a question or M-Pesa SMS first.', 'warn');
      const btn = document.getElementById('copilotAskBtn');
      btn.disabled = true;
      hideMsg('copilotMsg');
      try {
        const res = await api('/v1/erp/ai/copilot', {
          method: 'POST',
          body: { prompt },
        });
        const ansBox = document.getElementById('copilotAnswerBox');
        ansBox.style.display = 'block';
        ansBox.textContent = res.answer || '';

        const propCard = document.getElementById('copilotProposedCard');
        if (res.proposedAction) {
          stagedAiProposal = res.proposedAction;
          propCard.style.display = 'block';
          propCard.innerHTML =
            '<div style="font-weight:900;color:#86EFAC;">⚡ Staged Zero-Typing Action: ' + escHtml(res.proposedAction.title) + '</div>' +
            '<p class="muted" style="margin-top:4px;">' + escHtml(res.proposedAction.summary) + '</p>' +
            '<button id="confirmStagedAiBtn" type="button" class="btn btn-green" style="margin-top:10px;width:100%;">' +
              escHtml(res.proposedAction.buttonLabel) +
            '</button>';
          document.getElementById('confirmStagedAiBtn').addEventListener('click', () => executeAiProposal(stagedAiProposal));
        } else {
          stagedAiProposal = null;
          propCard.style.display = 'none';
        }
      } catch (err) {
        showMsg('copilotMsg', err.message || 'AI CFO query failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    // Web Speech API Voice Command Dictation for Owner AI CFO
    document.getElementById('copilotMicBtn').addEventListener('click', () => {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) {
        return showMsg('copilotMsg', 'Voice dictation is supported in Chrome, Edge, and Safari.', 'warn');
      }
      const rec = new SR();
      rec.lang = 'en-KE';
      rec.interimResults = false;
      const micBtn = document.getElementById('copilotMicBtn');
      micBtn.textContent = '🔴 Listening...';
      rec.onresult = (ev) => {
        const transcript = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : '';
        if (transcript) {
          document.getElementById('copilotPromptInput').value = transcript;
          document.getElementById('copilotForm').dispatchEvent(new Event('submit'));
        }
      };
      rec.onerror = () => { micBtn.textContent = '🎙 Voice Command'; };
      rec.onend = () => { micBtn.textContent = '🎙 Voice Command'; };
      rec.start();
    });

    // Topbar 1-Tap Quick Shift Clock
    async function refreshTopQuickClock() {
      const btn = document.getElementById('topQuickClockBtn');
      if (!btn || !token || !KENYA_PACK) return;
      btn.style.display = 'inline-flex';
      try {
        const my = await api('/v1/erp/hr/my-status');
        if (my.activeShift) {
          btn.textContent = '🟢 On Shift • Clock Out';
          btn.dataset.active = '1';
        } else {
          btn.textContent = '📍 Clock In';
          btn.dataset.active = '0';
        }
      } catch {}
    }

    document.getElementById('topQuickClockBtn').addEventListener('click', () => {
      switchTab('payroll');
      if (document.getElementById('topQuickClockBtn').dataset.active === '1') {
        document.getElementById('clockOutBtn').click();
      } else {
        document.getElementById('clockInBtn').click();
      }
    });

    // =========================================================================
    // PHASE 14: 80MM / 58MM BINARY ESC/POS THERMAL PRINTER ENGINE (WebUSB + BLE + OS Print)
    //           & 5-MINUTE COMPETITOR SWITCH, CARD VAULT & TABLE QR TENT STUDIO
    // =========================================================================
    function getPaperCols() {
      return localStorage.getItem(PRINTER_WIDTH_KEY) === '58' ? 32 : 48;
    }

    function getPrintedKdsSet() {
      try {
        const arr = JSON.parse(localStorage.getItem(PRINTED_KDS_SET_KEY) || '[]');
        return new Set(Array.isArray(arr) ? arr : []);
      } catch {
        return new Set();
      }
    }

    function markKdsTicketPrinted(ticketId) {
      try {
        const set = getPrintedKdsSet();
        set.add(ticketId);
        const trimmed = Array.from(set).slice(-250);
        localStorage.setItem(PRINTED_KDS_SET_KEY, JSON.stringify(trimmed));
      } catch {}
    }

    function refreshPrinterStatusUi() {
      const topBtn = document.getElementById('topPrinterBtn');
      const hubBadge = document.getElementById('printerConnStatus');
      const mm = localStorage.getItem(PRINTER_WIDTH_KEY) === '58' ? '58mm' : '80mm';
      if (usbPrinterDevice && usbPrinterEndpoint !== null) {
        if (topBtn) { topBtn.textContent = '🖨 USB ' + mm + ' Ready'; topBtn.className = 'btn btn-green btn-sm'; }
        if (hubBadge) { hubBadge.textContent = 'Connected: USB Receipt Printer (' + mm + ')'; hubBadge.className = 'badge ok'; }
      } else if (blePrinterChar) {
        if (topBtn) { topBtn.textContent = '🖨 Bluetooth ' + mm + ' Ready'; topBtn.className = 'btn btn-green btn-sm'; }
        if (hubBadge) { hubBadge.textContent = 'Connected: Bluetooth Receipt Printer (' + mm + ')'; hubBadge.className = 'badge ok'; }
      } else {
        if (topBtn) { topBtn.textContent = '🖨 ' + mm + ' Printer'; topBtn.className = 'btn btn-ghost btn-sm'; }
        if (hubBadge) { hubBadge.textContent = 'Printer: Standard ' + mm + ' Phone / Computer Print'; hubBadge.className = 'badge warn'; }
      }
    }

    async function pairWebUsbThermalPrinter() {
      if (!navigator.usb) {
        showMsg('printerHubMsg', 'WebUSB requires Chrome or Edge on Android, Windows, macOS, or Chromebook. Using 80mm OS print fallback.', 'warn');
        return;
      }
      try {
        const device = await navigator.usb.requestDevice({ filters: [{ classCode: 7 }] }).catch(() =>
          navigator.usb.requestDevice({ filters: [] })
        );
        await device.open();
        if (device.configuration === null) {
          await device.selectConfiguration(1);
        }
        let foundIface = null;
        let foundEndpoint = null;
        for (const iface of device.configuration.interfaces) {
          for (const alt of iface.alternates) {
            for (const ep of alt.endpoints) {
              if (ep.direction === 'out' && ep.type === 'bulk') {
                foundIface = iface.interfaceNumber;
                foundEndpoint = ep.endpointNumber;
                break;
              }
            }
            if (foundEndpoint !== null) break;
          }
          if (foundEndpoint !== null) break;
        }
        if (foundIface === null || foundEndpoint === null) {
          throw new Error('Selected USB device does not expose a bulk OUT printer endpoint.');
        }
        await device.claimInterface(foundIface);
        usbPrinterDevice = device;
        usbPrinterEndpoint = foundEndpoint;
        refreshPrinterStatusUi();
        showMsg('printerHubMsg', '✅ USB Thermal Printer paired (' + (device.productName || 'ESC/POS') + ')! Ready for silent 80mm chits.', 'ok');
      } catch (err) {
        if (err && err.name !== 'NotFoundError') {
          showMsg('printerHubMsg', err.message || 'USB printer pairing cancelled.', 'warn');
        }
      }
    }

    async function pairWebBluetoothThermalPrinter() {
      if (!navigator.bluetooth) {
        showMsg('printerHubMsg', 'Web Bluetooth requires Chrome or Edge. Using 80mm OS print fallback.', 'warn');
        return;
      }
      try {
        const services = [
          '000018f0-0000-1000-8000-00805f9b34fb',
          'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
          '49535343-fe7d-4ae5-8fa9-9fafd205e455',
        ];
        const device = await navigator.bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: services,
        });
        const server = await device.gatt.connect();
        let writeChar = null;
        for (const svcUuid of services) {
          try {
            const svc = await server.getPrimaryService(svcUuid);
            const chars = await svc.getCharacteristics();
            for (const c of chars) {
              if (c.properties.write || c.properties.writeWithoutResponse) {
                writeChar = c;
                break;
              }
            }
            if (writeChar) break;
          } catch {}
        }
        if (!writeChar) {
          throw new Error('Could not locate writable ESC/POS BLE characteristic on this printer.');
        }
        blePrinterChar = writeChar;
        refreshPrinterStatusUi();
        showMsg('printerHubMsg', '✅ Bluetooth Thermal Printer paired (' + (device.name || 'BLE Printer') + ')!', 'ok');
      } catch (err) {
        if (err && err.name !== 'NotFoundError') {
          showMsg('printerHubMsg', err.message || 'Bluetooth pairing cancelled.', 'warn');
        }
      }
    }

    function asciiSafe(str) {
      return String(str || '').replace(/[^\\x20-\\x7E]/g, ' ').replace(/\\s+/g, ' ').trim();
    }

    function padCols(left, right, width) {
      const l = asciiSafe(left);
      const r = asciiSafe(right);
      const space = Math.max(1, width - l.length - r.length);
      return l.slice(0, Math.max(1, width - r.length - 1)) + ' '.repeat(space) + r;
    }

    function buildEscPosBytes(doc) {
      const cols = getPaperCols();
      const divider = '-'.repeat(cols);
      const out = [];
      const pushBytes = (arr) => { for (let i = 0; i < arr.length; i++) out.push(arr[i]); };
      const pushLine = (txt) => {
        const clean = asciiSafe(txt);
        for (let i = 0; i < clean.length; i++) out.push(clean.charCodeAt(i));
        out.push(0x0a);
      };

      // ESC @ Initialize
      pushBytes([0x1b, 0x40]);
      // Optional RJ11 Cash Drawer Kick pulse (pin 2)
      if (doc.kickDrawer && localStorage.getItem(DRAWER_KICK_KEY) !== '0') {
        pushBytes([0x1b, 0x70, 0x00, 0x19, 0xfa]);
      }
      // Center + Bold + Double Height Header
      pushBytes([0x1b, 0x61, 0x01, 0x1b, 0x45, 0x01, 0x1d, 0x21, 0x11]);
      pushLine(doc.headerTitle || VENUE_NAME);
      pushBytes([0x1d, 0x21, 0x00]);
      if (doc.subTitle) pushLine(doc.subTitle);
      pushBytes([0x1b, 0x45, 0x00, 0x1b, 0x61, 0x00]);
      pushLine(divider);

      for (const metaLine of (doc.metaLines || [])) {
        pushLine(metaLine);
      }
      pushLine(divider);

      pushBytes([0x1b, 0x45, 0x01]);
      for (const itemLine of (doc.itemLines || [])) {
        if (typeof itemLine === 'string') {
          pushLine(itemLine);
        } else {
          pushLine(padCols(itemLine.left, itemLine.right, cols));
        }
      }
      pushBytes([0x1b, 0x45, 0x00]);
      pushLine(divider);

      for (const totLine of (doc.footerLines || [])) {
        pushLine(totLine);
      }

      // Native ESC/POS GS ( k Model 2 QR Code (for KRA eTIMS or Pay@Table Verification URL)
      if (doc.qrUrl) {
        const qrBytes = [];
        const q = asciiSafe(doc.qrUrl);
        for (let i = 0; i < q.length; i++) qrBytes.push(q.charCodeAt(i));
        const storeLen = qrBytes.length + 3;
        const pL = storeLen & 0xff;
        const pH = (storeLen >> 8) & 0xff;
        pushBytes([0x1b, 0x61, 0x01]);
        pushBytes([0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]); // Model 2
        pushBytes([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x05]);       // Module size 5
        pushBytes([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]);       // ECC M
        pushBytes([0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30]);           // Store QR data
        pushBytes(qrBytes);
        pushBytes([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]);       // Print QR
        pushBytes([0x1b, 0x61, 0x00]);
      }

      pushBytes([0x0a, 0x0a, 0x0a, 0x0a]);
      // GS V 66 0 Partial Auto-Cut
      pushBytes([0x1d, 0x56, 0x42, 0x00]);
      return new Uint8Array(out);
    }

    async function printThermalDocument(doc) {
      const bytes = buildEscPosBytes(doc);
      if (usbPrinterDevice && usbPrinterEndpoint !== null) {
        try {
          await usbPrinterDevice.transferOut(usbPrinterEndpoint, bytes);
          return 'usb';
        } catch {
          usbPrinterDevice = null;
          usbPrinterEndpoint = null;
          refreshPrinterStatusUi();
        }
      }
      if (blePrinterChar) {
        try {
          const mtu = 180;
          for (let offset = 0; offset < bytes.length; offset += mtu) {
            const slice = bytes.slice(offset, offset + mtu);
            if (blePrinterChar.properties.writeWithoutResponse && blePrinterChar.writeValueWithoutResponse) {
              await blePrinterChar.writeValueWithoutResponse(slice);
            } else {
              await blePrinterChar.writeValue(slice);
            }
          }
          return 'bluetooth';
        } catch {
          blePrinterChar = null;
          refreshPrinterStatusUi();
        }
      }

      // Universal 80mm / 58mm Monochrome Roll @media print fallback (AirPrint / Wi-Fi / Windows Spooler)
      const stage = document.getElementById('thermalPrintStage');
      const is58 = localStorage.getItem(PRINTER_WIDTH_KEY) === '58';
      document.body.classList.remove('print-mode-tents');
      document.body.classList.add('print-mode-thermal');
      document.body.classList.toggle('paper-58', is58);

      const itemsHtml = (doc.itemLines || [])
        .map((l) =>
          typeof l === 'string'
            ? '<div style="font-weight:700;margin:3px 0;">' + escHtml(l) + '</div>'
            : '<div style="display:flex;justify-content:space-between;font-weight:700;margin:3px 0;"><span>' + escHtml(l.left) + '</span><span>' + escHtml(l.right) + '</span></div>'
        )
        .join('');

      stage.innerHTML =
        '<div style="text-align:center;font-weight:900;font-size:15px;">' + escHtml(doc.headerTitle || VENUE_NAME) + '</div>' +
        (doc.subTitle ? '<div style="text-align:center;font-weight:700;margin-bottom:4px;">' + escHtml(doc.subTitle) + '</div>' : '') +
        '<hr style="border:none;border-top:1px dashed #000;margin:6px 0;" />' +
        (doc.metaLines || []).map((m) => '<div>' + escHtml(m) + '</div>').join('') +
        '<hr style="border:none;border-top:1px dashed #000;margin:6px 0;" />' +
        itemsHtml +
        '<hr style="border:none;border-top:1px dashed #000;margin:6px 0;" />' +
        (doc.footerLines || []).map((f) => '<div style="font-weight:700;">' + escHtml(f) + '</div>').join('') +
        (doc.qrUrl
          ? '<div style="text-align:center;margin-top:8px;"><img width="120" height="120" src="/v1/public/qr.svg?data=' + encodeURIComponent(doc.qrUrl) + '" alt="Verify QR" /></div>'
          : '');

      window.print();
      return 'browser_print';
    }

    async function printKdsTicketChit(ticket) {
      const eatNow = new Date().toLocaleTimeString('en-KE', { timeZone: 'Africa/Nairobi', hour12: false });
      const parts = String(ticket.items_summary || '').split(',').map((s) => s.trim()).filter(Boolean);
      return printThermalDocument({
        headerTitle: String(ticket.station || 'KDS').toUpperCase() + ' KOT #' + ticket.fifo_seq,
        subTitle: 'TABLE: ' + (ticket.table_label || 'COUNTER'),
        metaLines: [
          'Venue: ' + VENUE_NAME,
          'Order: ' + (ticket.order_ref || ''),
          'Time : ' + eatNow + ' EAT  [PAID VERIFIED]',
        ],
        itemLines: parts.length ? parts : [ticket.items_summary || '1x Order Ticket'],
        footerLines: ['*** PREPARE & DISPATCH IN FIFO ORDER ***'],
        kickDrawer: false,
      });
    }

    async function printOrderFiscalReceipt(order, items, kickDrawer) {
      const eatNow = new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', hour12: false });
      const gross = Math.round(Number(order.total_kes || 0));
      const taxable = Math.round((gross * 100) / 116);
      const vat16 = Math.max(0, gross - taxable);
      const itemLines = (items || []).map((it) => ({
        left: it.quantity + 'x ' + it.item_name,
        right: 'KES ' + Number(it.line_total_kes || it.unit_price_kes * it.quantity || 0).toLocaleString(),
      }));
      return printThermalDocument({
        headerTitle: VENUE_NAME,
        subTitle: 'OFFICIAL FISCAL RECEIPT (KES)',
        metaLines: [
          'Order Ref : ' + (order.order_ref || ''),
          'Table/Zone: ' + (order.table_label || 'Counter'),
          'Guest     : ' + (order.guest_name || 'Walk-In Guest'),
          'Date/Time : ' + eatNow + ' EAT',
        ],
        itemLines: itemLines.length ? itemLines : [{ left: 'Settled Venue Order', right: fmtKes(gross) }],
        footerLines: [
          'Taxable (Excl VAT): ' + fmtKes(taxable),
          'VAT (16% Incl.)   : ' + fmtKes(vat16),
          'TOTAL PAID        : ' + fmtKes(order.paid_kes || gross),
          'Payment Ref       : ' + (order.mpesa_receipt || 'PAY-FIRST VERIFIED'),
        ],
        qrUrl: CLIENT_ORIGIN + '/pay?order=' + encodeURIComponent(order.id),
        kickDrawer: Boolean(kickDrawer),
      });
    }

    // Launch Studio: Go-Live Readiness, Competitor Importer, Card Vault & Table QR Tent Printer
    function renderTableTentsGrid(tables) {
      activeTableTents = tables;
      const grid = document.getElementById('tableTentsGrid');
      if (!grid) return;
      grid.innerHTML = tables
        .map(
          (t) =>
            '<div class="tent-card-preview">' +
              '<div style="font-size:0.72rem;font-weight:900;letter-spacing:0.06em;text-transform:uppercase;color:#64748B;">' + escHtml(VENUE_NAME) + '</div>' +
              '<div style="font-size:1.15rem;font-weight:900;margin-top:2px;">TABLE ' + escHtml(t.tableLabel) + '</div>' +
              (t.orderQrSvg || '<img width="138" height="138" src="/v1/public/qr.svg?data=' + encodeURIComponent(t.orderUrl) + '" alt="Table QR" />') +
              '<div style="font-size:0.76rem;font-weight:800;">Scan to Order &amp; Pay (M-Pesa / Card)</div>' +
              '<div style="font-size:0.68rem;color:#475569;margin-top:2px;">Zero App Download &bull; Instant Service</div>' +
            '</div>'
        )
        .join('');
    }

    async function loadLaunchStudio() {
      if (!hasPerm('inventory:write')) return;
      try {
        const d = await api('/v1/erp/onboarding/readiness');
        const roi = d.roiBenchmark || {};
        document.getElementById('launchKpis').innerHTML =
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Go-Live Readiness Score</div><div class="kpi-val" style="color:var(--green);">' + Number(d.readinessPct || 0) + '% <span class="muted" style="font-size:0.76rem;">(' + d.readyPillars + '/' + d.totalPillars + ' ready)</span></div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">POS Hardware CapEx Saved</div><div class="kpi-val" style="color:var(--gold);">' + fmtKes(roi.legacyHardwareCapexSavedKes || 185000) + '</div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Monthly SaaS &amp; Admin Saved</div><div class="kpi-val">' + fmtKes(roi.monthlySoftwareConsolidationSavedKes || 48500) + '/mo</div></div>' +
          '<div class="card" style="margin-bottom:14px;"><div class="muted">Est. Shrinkage &amp; Fraud Blocked</div><div class="kpi-val" style="color:var(--green);">' + fmtKes(roi.estimatedMonthlyShrinkagePreventedKes || 65000) + '/mo</div></div>';

        document.getElementById('launchPillarsGrid').innerHTML = (d.pillars || [])
          .map(
            (p) =>
              '<div class="cart-line">' +
                '<div><strong>' + escHtml(p.title) + '</strong><div class="muted" style="font-size:0.78rem;">' + escHtml(p.detail) + '</div></div>' +
                '<span class="badge ' + (p.ready ? 'ok' : 'warn') + '">' + (p.ready ? 'READY' : 'ACTION') + '</span>' +
              '</div>'
          )
          .join('');

        const cg = d.cardGateway || {};
        document.getElementById('cgProvider').value = cg.activeProvider || (TENANT_MONEY.countryCode === 'KE' ? 'paystack' : 'stripe');
        document.getElementById('cgEnv').value = cg.environment || 'production';
        document.getElementById('cgStripePub').value = cg.stripePublishableKey || '';
        document.getElementById('cgPaystackPub').value = cg.paystackPublicKey || '';
        if (cg.webhooks) {
          document.getElementById('cgWebhooksHint').innerHTML =
            '<strong>Stripe Webhook:</strong> <code>' + escHtml(cg.webhooks.stripeWebhookUrl || '') + '</code><br/>' +
            '<strong>Paystack Webhook:</strong> <code>' + escHtml(cg.webhooks.paystackWebhookUrl) + '</code><br/>' +
            '<strong>Pesapal IPN URL:</strong> <code>' + escHtml(cg.webhooks.pesapalIpnUrl) + '</code>';
        }
        renderTableTentsGrid(d.tables || []);
      } catch (err) {
        showMsg('importMsg', err.message || 'Unable to load launch readiness.', 'warn');
      }
    }

    document.getElementById('reloadLaunchBtn').addEventListener('click', loadLaunchStudio);
    document.getElementById('topPrinterBtn').addEventListener('click', () => {
      if (hasPerm('inventory:write')) switchTab('launch');
      else pairWebUsbThermalPrinter();
    });

    document.getElementById('pairUsbPrinterBtn').addEventListener('click', pairWebUsbThermalPrinter);
    document.getElementById('pairBlePrinterBtn').addEventListener('click', pairWebBluetoothThermalPrinter);

    document.getElementById('printerWidthSelect').value = localStorage.getItem(PRINTER_WIDTH_KEY) || '80';
    document.getElementById('printerWidthSelect').addEventListener('change', (e) => {
      localStorage.setItem(PRINTER_WIDTH_KEY, e.target.value);
      refreshPrinterStatusUi();
    });

    document.getElementById('printerKickDrawerChk').checked = localStorage.getItem(DRAWER_KICK_KEY) !== '0';
    document.getElementById('printerKickDrawerChk').addEventListener('change', (e) => {
      localStorage.setItem(DRAWER_KICK_KEY, e.target.checked ? '1' : '0');
    });

    document.getElementById('printerAutoReceiptChk').checked = localStorage.getItem(AUTO_RECEIPT_KEY) === '1';
    document.getElementById('printerAutoReceiptChk').addEventListener('change', (e) => {
      localStorage.setItem(AUTO_RECEIPT_KEY, e.target.checked ? '1' : '0');
    });

    document.getElementById('autoPrintKdsToggle').checked = localStorage.getItem(AUTO_KDS_PRINT_KEY) === '1';
    document.getElementById('autoPrintKdsToggle').addEventListener('change', (e) => {
      localStorage.setItem(AUTO_KDS_PRINT_KEY, e.target.checked ? '1' : '0');
    });

    document.getElementById('testThermalChitBtn').addEventListener('click', async () => {
      const mode = await printThermalDocument({
        headerTitle: VENUE_NAME,
        subTitle: '80MM ESC/POS HARDWARE TEST CHIT',
        metaLines: [
          'Station : BAR & KITCHEN KDS',
          'Table   : VIP-1',
          'Status  : PAY-FIRST VERIFIED (KES)',
        ],
        itemLines: [
          { left: '1x Jameson 750ml Bottle', right: 'KES 6,500' },
          { left: '1x Mbuzi Choma Platter', right: 'KES 2,800' },
        ],
        footerLines: [
          'Taxable: KES 8,017  |  16% VAT: KES 1,283',
          'TOTAL  : KES 9,300  [KRA eTIMS READY]',
        ],
        qrUrl: CLIENT_ORIGIN + '/?table=VIP-1',
        kickDrawer: false,
      });
      showMsg('printerHubMsg', '✅ Dispatched test thermal chit via ' + mode.toUpperCase() + '!', 'ok');
    });

    document.getElementById('importCsvFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        document.getElementById('importRawTextarea').value = String(reader.result || '');
      };
      reader.readAsText(file);
    });

    document.getElementById('loadSampleCsvBtn').addEventListener('click', () => {
      document.getElementById('importRawTextarea').value = [
        'Item Name, Category, Selling Price, Buying Cost, Barcode',
        'Jameson Irish Whiskey 750ml, Whiskey, 6500, 2800, 5011007003234',
        'Hennessy VS 700ml, Cognac, 9500, 4400, 3245990001218',
        'Tanqueray London Dry Gin 750ml, Gin, 5500, 2400, 5000281015248',
        'Tusker Malt Lager, Beers, 400, 190, 6161101600124',
        'House Dawa Cocktail, Signature Cocktails, 850, 210,',
        'Mbuzi Choma Platter (1Kg), Grill & Platters, 2800, 1050,',
        'Peri-Peri Chicken Wings, Kitchen & Bitings, 950, 340,',
      ].join('\\n');
    });

    document.getElementById('importCatalogForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawText = document.getElementById('importRawTextarea').value.trim();
      if (rawText.length < 4) {
        return showMsg('importMsg', 'Drop a CSV file or paste menu rows first.', 'warn');
      }
      const btn = document.getElementById('importSubmitBtn');
      btn.disabled = true;
      hideMsg('importMsg');
      try {
        const res = await api('/v1/erp/onboarding/import-catalog', {
          method: 'POST',
          body: {
            rawText,
            sourceSystem: document.getElementById('importSourceSelect').value,
            autoBuildBom: document.getElementById('importAutoBomChk').checked,
          },
        });
        showMsg('importMsg', '✅ ' + res.message, 'ok');
        await Promise.all([loadPosMenu(), loadLaunchStudio()]);
      } catch (err) {
        showMsg('importMsg', err.message || 'Catalog import failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('cardGatewayForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('cgMsg');
      try {
        const body = {
          activeProvider: document.getElementById('cgProvider').value,
          environment: document.getElementById('cgEnv').value,
          cardEnabled: true,
          stripePublishableKey: document.getElementById('cgStripePub').value.trim(),
          stripeSecretKey: document.getElementById('cgStripeSec').value.trim() || undefined,
          stripeWebhookSecret: document.getElementById('cgStripeWhSec').value.trim() || undefined,
          paystackPublicKey: document.getElementById('cgPaystackPub').value.trim(),
          paystackSecretKey: document.getElementById('cgPaystackSec').value.trim() || undefined,
          pesapalConsumerKey: document.getElementById('cgPesapalKey').value.trim(),
          pesapalConsumerSecret: document.getElementById('cgPesapalSec').value.trim() || undefined,
          pesapalIpnId: '',
        };
        const res = await api('/v1/erp/payments/card-config', { method: 'PUT', body });
        document.getElementById('cgStripeSec').value = '';
        document.getElementById('cgStripeWhSec').value = '';
        document.getElementById('cgPaystackSec').value = '';
        document.getElementById('cgPesapalSec').value = '';
        showMsg(
          'cgMsg',
          '✅ Card Pay@Table vault updated (' + res.activeProvider.toUpperCase() + ' • ' + (res.configured ? 'LIVE READY' : 'Keys Pending') + ').',
          'ok'
        );
        await loadLaunchStudio();
      } catch (err) {
        showMsg('cgMsg', err.message || 'Unable to save card gateway configuration.', 'err');
      }
    });

    document.getElementById('addCustomTablesBtn').addEventListener('click', () => {
      const raw = document.getElementById('customTablesInput').value.trim();
      if (!raw) return;
      const added = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((label) => ({
          tableLabel: label,
          zoneName: 'Custom Floor',
          orderUrl: CLIENT_ORIGIN + '/?table=' + encodeURIComponent(label),
          orderQrSvg: '',
        }));
      renderTableTentsGrid(added.concat(activeTableTents));
      document.getElementById('customTablesInput').value = '';
    });

    document.getElementById('printAllTentsBtn').addEventListener('click', () => {
      if (!activeTableTents.length) return;
      const stage = document.getElementById('tentPrintStage');
      document.body.classList.remove('print-mode-thermal');
      document.body.classList.add('print-mode-tents');
      stage.innerHTML = activeTableTents
        .map(
          (t) =>
            '<div class="print-tent-box">' +
              '<div style="font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;">' + escHtml(VENUE_NAME) + '</div>' +
              '<div style="font-size:22px;font-weight:900;margin:4px 0;">TABLE ' + escHtml(t.tableLabel) + '</div>' +
              (t.orderQrSvg || '<img width="150" height="150" src="/v1/public/qr.svg?data=' + encodeURIComponent(t.orderUrl) + '" alt="QR" />') +
              '<div style="font-size:13px;font-weight:900;margin-top:4px;">SCAN TO ORDER &amp; PAY AT TABLE</div>' +
              '<div style="font-size:11px;margin-top:2px;">M-Pesa STK &bull; Visa &bull; Mastercard &bull; Apple Pay</div>' +
              '<div style="font-size:10px;margin-top:6px;padding-top:4px;border-top:1px dashed #666;">Camera off? Visit <strong>' + escHtml(CLIENT_ORIGIN.replace(/^https:\\/\\//, '')) + '</strong> &rarr; ' + escHtml(t.tableLabel) + '</div>' +
            '</div>'
        )
        .join('');
      window.print();
    });

    // Multi-Industry Mode Switcher & Vertical Operations Studio (Retail/Pharmacy • Salon/Clinic • Fleet/Property)
    document.getElementById('saveIndustryModeBtn').addEventListener('click', async () => {
      const industryMode = document.getElementById('industryModeSelect').value;
      const seedStarterCatalogIfEmpty = document.getElementById('seedIndustryBlueprintChk').checked;
      const btn = document.getElementById('saveIndustryModeBtn');
      btn.disabled = true;
      hideMsg('industryModeMsg');
      try {
        const res = await api('/v1/tenant/industry-mode', {
          method: 'PATCH',
          body: { industryMode, seedStarterCatalogIfEmpty },
        });
        applyIndustryUiProfile(res.industryMode);
        await loadPosMenu();
        const seedSummary = res.seeded ? ' • ' + res.seeded.message : '';
        showMsg('industryModeMsg', '✅ Switched operating mode to ' + res.profile.label + seedSummary, 'ok');
      } catch (err) {
        showMsg('industryModeMsg', err.message || 'Unable to switch operating mode.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    async function loadVerticalStudio() {
      const retailBox = document.getElementById('verticalRetailBox');
      const salonBox = document.getElementById('verticalSalonBox');
      const fleetBox = document.getElementById('verticalFleetBox');
      retailBox.style.display = currentIndustryMode === 'retail_pharmacy' ? 'block' : 'none';
      salonBox.style.display = currentIndustryMode === 'salon_clinic' ? 'block' : 'none';
      fleetBox.style.display = currentIndustryMode === 'fleet_property' ? 'block' : 'none';

      const todayIso = new Date().toISOString().slice(0, 10);

      if (currentIndustryMode === 'retail_pharmacy') {
        try {
          const [stocksRes, lotsRes] = await Promise.all([
            api('/v1/stock/items').catch(() => ({ items: [] })),
            api('/v1/erp/verticals/lot-batches'),
          ]);
          const stocks = stocksRes.items || [];
          const sel = document.getElementById('lotStockSelect');
          sel.innerHTML = stocks.length
            ? stocks.map((s) => '<option value="' + escHtml(s.id) + '">' + escHtml(s.name) + ' (' + escHtml(s.barcode || s.code) + ')</option>').join('')
            : '<option value="">Import or add stock items first</option>';

          const s = lotsRes.summary || {};
          document.getElementById('lotBatchKpis').innerHTML =
            '<div class="card" style="margin:0;"><div class="muted">Active Lots</div><div class="kpi-val">' + Number(s.activeCount || 0) + '</div></div>' +
            '<div class="card" style="margin:0;"><div class="muted">Expired (Auto-Blocked)</div><div class="kpi-val" style="color:var(--red);">' + Number(s.expiredActiveCount || 0) + '</div></div>' +
            '<div class="card" style="margin:0;"><div class="muted">Expiring &le; 30 Days</div><div class="kpi-val" style="color:var(--amber);">' + Number(s.expiring30dCount || 0) + '</div></div>' +
            '<div class="card" style="margin:0;"><div class="muted">Quarantined Lots</div><div class="kpi-val">' + Number(s.quarantinedCount || 0) + '</div></div>';

          const rows = lotsRes.batches || [];
          const tbody = document.getElementById('lotBatchTbody');
          if (!rows.length) {
            tbody.innerHTML = '<tr><td colspan="5" class="muted">No batch/lot records yet. Log your first delivery batch on the left.</td></tr>';
          } else {
            tbody.innerHTML = rows
              .map((b) => {
                const badgeCls = b.expiryState === 'expired' ? 'err' : b.expiryState === 'expiring_30d' ? 'warn' : b.expiryState === 'healthy' ? 'ok' : '';
                return (
                  '<tr>' +
                    '<td><strong>' + escHtml(b.stockName) + '</strong><div class="muted" style="font-size:0.75rem;">Lot ' + escHtml(b.batchNumber) + (b.barcode ? ' &bull; ' + escHtml(b.barcode) : '') + '</div></td>' +
                    '<td>' + escHtml(b.expiryDate) + '<div class="muted" style="font-size:0.74rem;">' + (b.daysUntilExpiry < 0 ? Math.abs(b.daysUntilExpiry) + 'd overdue' : b.daysUntilExpiry + 'd left') + '</div></td>' +
                    '<td>' + Number(b.remainingQty).toLocaleString() + ' / ' + Number(b.initialQty).toLocaleString() + ' ' + escHtml(b.baseUnit) + '</td>' +
                    '<td><span class="badge ' + badgeCls + '">' + escHtml(String(b.expiryState).toUpperCase()) + '</span></td>' +
                    '<td>' +
                      (b.status === 'active' && b.remainingQty > 0
                        ? '<button type="button" class="btn btn-ghost btn-sm" data-quarantine-lot="' + escHtml(b.id) + '">🛡️ Quarantine</button>'
                        : '<span class="muted">—</span>') +
                    '</td>' +
                  '</tr>'
                );
              })
              .join('');
          }
        } catch (err) {
          showMsg('lotBatchMsg', err.message || 'Unable to load FEFO batches.', 'err');
        }
      } else if (currentIndustryMode === 'salon_clinic') {
        if (!document.getElementById('aptDateInput').value) {
          document.getElementById('aptDateInput').value = todayIso;
        }
        if (!menuItems.length) await loadPosMenu();
        const svcSel = document.getElementById('aptServiceSelect');
        svcSel.innerHTML = menuItems.length
          ? menuItems.map((m) => '<option value="' + escHtml(m.id) + '">' + escHtml(m.name) + ' — ' + fmtKes(m.price_kes) + '</option>').join('')
          : '<option value="">Add treatment items to catalog first</option>';

        try {
          const d = await api('/v1/erp/verticals/appointments');
          const rows = d.appointments || [];
          const box = document.getElementById('appointmentsListBox');
          if (!rows.length) {
            box.innerHTML = '<div class="muted">No specialist appointments scheduled yet.</div>';
          } else {
            box.innerHTML = rows
              .map(
                (a) =>
                  '<div class="card" style="background:var(--bg2);margin:0;">' +
                    '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                      '<strong>' + escHtml(a.appointment_ref) + ' &bull; ' + escHtml(a.client_name) + ' (' + escHtml(a.client_phone) + ')</strong>' +
                      '<span class="badge ' + (a.status === 'completed' ? 'ok' : a.status === 'cancelled' ? 'err' : 'warn') + '">' + escHtml(String(a.status).toUpperCase()) + '</span>' +
                    '</div>' +
                    '<div class="muted" style="margin-top:4px;">' +
                      escHtml(a.service_name) + ' (' + fmtKes(a.price_kes) + ') &bull; <strong>' + escHtml(a.specialist_name) + '</strong> @ ' + escHtml(a.room_or_chair) +
                      ' &bull; ' + escHtml(a.appointment_date) + ' ' + escHtml(a.start_time) + ' (' + Number(a.duration_mins) + 'm)' +
                      (a.linked_order_ref ? ' &bull; Bill: <strong>' + escHtml(a.linked_order_ref) + '</strong> (' + escHtml(a.linked_order_status || 'pending_payment') + ')' : '') +
                    '</div>' +
                    '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">' +
                      (a.status === 'scheduled' ? '<button type="button" class="btn btn-ghost btn-sm" data-apt-status="in_progress" data-apt-id="' + escHtml(a.id) + '">▶ Start Session</button>' : '') +
                      (a.status !== 'completed' && a.status !== 'cancelled' ? '<button type="button" class="btn btn-green btn-sm" data-apt-status="completed" data-apt-id="' + escHtml(a.id) + '">✅ Complete</button>' : '') +
                      (a.status !== 'cancelled' && a.status !== 'completed' ? '<button type="button" class="btn btn-ghost btn-sm" data-apt-status="cancelled" data-apt-id="' + escHtml(a.id) + '">✕ Cancel</button>' : '') +
                    '</div>' +
                  '</div>'
              )
              .join('');
          }
        } catch (err) {
          showMsg('aptMsg', err.message || 'Unable to load appointments.', 'err');
        }
      } else if (currentIndustryMode === 'fleet_property') {
        if (!document.getElementById('bkgStartDate').value) {
          document.getElementById('bkgStartDate').value = todayIso;
          document.getElementById('bkgEndDate').value = todayIso;
        }
        try {
          const d = await api('/v1/erp/verticals/assets');
          const assets = d.assets || [];
          const bookings = d.bookings || [];
          const sel = document.getElementById('bkgAssetSelect');
          const bookable = assets.filter((a) => a.status !== 'inactive' && a.status !== 'maintenance');
          sel.innerHTML = bookable.length
            ? bookable.map((a) => '<option value="' + escHtml(a.id) + '">' + escHtml(a.asset_code) + ' — ' + escHtml(a.name) + ' (' + fmtKes(a.rate_kes) + ' ' + escHtml(String(a.rate_unit).replace('_', ' ')) + ')</option>').join('')
            : '<option value="">Register an available vehicle or property unit first</option>';

          const grid = document.getElementById('fleetAssetsGrid');
          grid.innerHTML = assets.length
            ? assets
                .map(
                  (a) =>
                    '<div class="card" style="background:var(--bg2);margin:0;">' +
                      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
                        '<strong>' + escHtml(a.asset_code) + '</strong>' +
                        '<span class="badge ' + (a.status === 'available' ? 'ok' : a.status === 'booked' ? 'warn' : 'err') + '">' + escHtml(String(a.status).toUpperCase()) + '</span>' +
                      '</div>' +
                      '<div style="font-weight:700;margin-top:4px;">' + escHtml(a.name) + '</div>' +
                      '<div class="muted" style="font-size:0.78rem;margin-top:2px;">' + fmtKes(a.rate_kes) + ' ' + escHtml(String(a.rate_unit).replace('_', ' ')) + (a.service_due_date ? ' &bull; Service: ' + escHtml(a.service_due_date) : '') + '</div>' +
                    '</div>'
                )
                .join('')
            : '<div class="muted">No vehicles, safari packages, or property units registered yet.</div>';

          const bBox = document.getElementById('fleetBookingsBox');
          bBox.innerHTML = bookings.length
            ? bookings
                .map(
                  (b) =>
                    '<div class="card" style="background:var(--bg2);margin:0;">' +
                      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                        '<strong>' + escHtml(b.booking_ref) + ' &bull; ' + escHtml(b.asset_code) + ' (' + escHtml(b.asset_name) + ')</strong>' +
                        '<span class="badge ' + (b.status === 'returned_closed' ? 'ok' : b.status === 'cancelled' ? 'err' : 'warn') + '">' + escHtml(String(b.status).toUpperCase()) + '</span>' +
                      '</div>' +
                      '<div class="muted" style="margin-top:4px;">' +
                        escHtml(b.client_name) + ' (' + escHtml(b.client_phone) + ') &bull; <strong>' + escHtml(b.start_date) + ' &rarr; ' + escHtml(b.end_date) + '</strong> (' + Number(b.units_count) + 'x = ' + fmtKes(b.total_kes) + ')' +
                        (b.linked_order_ref ? ' &bull; Invoice: <strong>' + escHtml(b.linked_order_ref) + '</strong> (' + escHtml(b.linked_order_status || 'pending_payment') + ')' : '') +
                      '</div>' +
                      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">' +
                        (b.status === 'reserved' ? '<button type="button" class="btn btn-gold btn-sm" data-bkg-status="active_checked_out" data-bkg-id="' + escHtml(b.id) + '">🔑 Handover / Check-Out</button>' : '') +
                        (b.status === 'reserved' || b.status === 'active_checked_out' ? '<button type="button" class="btn btn-green btn-sm" data-bkg-status="returned_closed" data-bkg-id="' + escHtml(b.id) + '">🏁 Return &amp; Release Unit</button>' : '') +
                        (b.status === 'reserved' ? '<button type="button" class="btn btn-ghost btn-sm" data-bkg-status="cancelled" data-bkg-id="' + escHtml(b.id) + '">✕ Cancel</button>' : '') +
                      '</div>' +
                    '</div>'
                )
                .join('')
            : '<div class="muted">No date-range bookings created yet.</div>';
        } catch (err) {
          showMsg('bkgFormMsg', err.message || 'Unable to load fleet/property bookings.', 'err');
        }
      }
    }

    document.getElementById('reloadVerticalRetailBtn').addEventListener('click', loadVerticalStudio);
    document.getElementById('reloadVerticalSalonBtn').addEventListener('click', loadVerticalStudio);
    document.getElementById('reloadVerticalFleetBtn').addEventListener('click', loadVerticalStudio);

    document.getElementById('lotBatchForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('lotBatchMsg');
      try {
        const res = await api('/v1/erp/verticals/lot-batches', {
          method: 'POST',
          body: {
            stockItemId: document.getElementById('lotStockSelect').value,
            batchNumber: document.getElementById('lotBatchNoInput').value.trim(),
            expiryDate: document.getElementById('lotExpiryInput').value,
            quantity: Number(document.getElementById('lotQtyInput').value || 1),
            supplierRef: document.getElementById('lotSupplierInput').value.trim(),
            addRestockMovement: document.getElementById('lotAddRestockChk').checked,
          },
        });
        document.getElementById('lotBatchNoInput').value = '';
        showMsg('lotBatchMsg', '✅ Recorded Lot ' + res.batchNumber + ' (' + res.stockName + ') expiring ' + res.expiryDate + '.', 'ok');
        await loadVerticalStudio();
      } catch (err) {
        showMsg('lotBatchMsg', err.message || 'Could not record batch.', 'err');
      }
    });

    document.getElementById('lotBatchTbody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-quarantine-lot]');
      if (!btn) return;
      const id = btn.getAttribute('data-quarantine-lot');
      btn.disabled = true;
      try {
        const res = await api('/v1/erp/verticals/lot-batches/' + encodeURIComponent(id) + '/quarantine', {
          method: 'POST',
          body: { reason: 'Quarantined from FEFO Expiry Studio' },
        });
        showMsg('lotBatchMsg', '🛡️ ' + (res.message || 'Batch quarantined and deducted from live stock.'), 'ok');
        await loadVerticalStudio();
      } catch (err) {
        showMsg('lotBatchMsg', err.message || 'Quarantine failed.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('appointmentForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('aptMsg');
      try {
        const res = await api('/v1/erp/verticals/appointments', {
          method: 'POST',
          body: {
            clientName: document.getElementById('aptClientName').value.trim(),
            clientPhone: document.getElementById('aptClientPhone').value.trim(),
            serviceMenuItemId: document.getElementById('aptServiceSelect').value || undefined,
            specialistName: document.getElementById('aptSpecialistName').value.trim(),
            roomOrChair: document.getElementById('aptRoomChair').value.trim() || 'Chair 1',
            appointmentDate: document.getElementById('aptDateInput').value,
            startTime: document.getElementById('aptTimeInput').value,
            durationMins: Number(document.getElementById('aptDurationInput').value || 45),
            notes: document.getElementById('aptNotesInput').value.trim(),
            createPayFirstOrder: true,
          },
        });
        document.getElementById('aptClientName').value = '';
        document.getElementById('aptClientPhone').value = '';
        showMsg(
          'aptMsg',
          '✅ Booked ' + res.appointmentRef + ' (' + res.specialistName + ' • ' + res.appointmentDate + ' ' + res.startTime + ')' +
            (res.linkedOrderRef ? ' — Pay-First Bill ' + res.linkedOrderRef + ' ready!' : ''),
          'ok'
        );
        await loadVerticalStudio();
      } catch (err) {
        showMsg('aptMsg', err.message || 'Could not schedule appointment.', 'err');
      }
    });

    document.getElementById('appointmentsListBox').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-apt-status]');
      if (!btn) return;
      btn.disabled = true;
      try {
        await api('/v1/erp/verticals/appointments/' + encodeURIComponent(btn.getAttribute('data-apt-id')), {
          method: 'PATCH',
          body: { status: btn.getAttribute('data-apt-status') },
        });
        await loadVerticalStudio();
      } catch (err) {
        showMsg('aptMsg', err.message || 'Unable to update appointment.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('assetUpsertForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('astFormMsg');
      try {
        const res = await api('/v1/erp/verticals/assets', {
          method: 'POST',
          body: {
            assetCode: document.getElementById('astCodeInput').value.trim(),
            name: document.getElementById('astNameInput').value.trim(),
            assetCategory: document.getElementById('astCategorySelect').value,
            rateKes: Number(document.getElementById('astRateInput').value || 1000),
            rateUnit: document.getElementById('astUnitSelect').value,
            status: document.getElementById('astStatusSelect').value,
            serviceDueDate: document.getElementById('astServiceDateInput').value || '',
            specsSummary: document.getElementById('astSpecsInput').value.trim(),
          },
        });
        document.getElementById('astCodeInput').value = '';
        document.getElementById('astNameInput').value = '';
        showMsg('astFormMsg', '✅ Saved ' + res.assetCode + ' (synced payable SKU ' + res.catalogSku + ').', 'ok');
        await loadPosMenu();
        await loadVerticalStudio();
      } catch (err) {
        showMsg('astFormMsg', err.message || 'Unable to save fleet/property unit.', 'err');
      }
    });

    document.getElementById('assetBookingForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('bkgFormMsg');
      try {
        const res = await api('/v1/erp/verticals/asset-bookings', {
          method: 'POST',
          body: {
            assetId: document.getElementById('bkgAssetSelect').value,
            clientName: document.getElementById('bkgClientName').value.trim(),
            clientPhone: document.getElementById('bkgClientPhone').value.trim(),
            clientIdNumber: document.getElementById('bkgIdNumber').value.trim(),
            startDate: document.getElementById('bkgStartDate').value,
            endDate: document.getElementById('bkgEndDate').value,
            notes: document.getElementById('bkgNotes').value.trim(),
            createPayFirstOrder: true,
          },
        });
        document.getElementById('bkgClientName').value = '';
        document.getElementById('bkgClientPhone').value = '';
        showMsg(
          'bkgFormMsg',
          '✅ Reserved ' + res.bookingRef + ' (' + res.assetCode + ' • ' + fmtKes(res.totalKes) + ')' +
            (res.linkedOrderRef ? ' — Pay-First Invoice ' + res.linkedOrderRef + ' generated!' : ''),
          'ok'
        );
        await loadVerticalStudio();
      } catch (err) {
        showMsg('bkgFormMsg', err.message || 'Unable to reserve dates.', 'err');
      }
    });

    document.getElementById('fleetBookingsBox').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-bkg-status]');
      if (!btn) return;
      btn.disabled = true;
      try {
        await api('/v1/erp/verticals/asset-bookings/' + encodeURIComponent(btn.getAttribute('data-bkg-id')), {
          method: 'PATCH',
          body: { status: btn.getAttribute('data-bkg-status') },
        });
        await loadVerticalStudio();
      } catch (err) {
        showMsg('bkgFormMsg', err.message || 'Unable to update booking status.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    // =========================================================================
    // PHASE 16: QUOTES, INVOICES & DEALS + MULTI-BRANCH & PACK SIZES + CPA PACK & PAYOUTS
    // =========================================================================
    async function loadCpaAndPayoutsSection() {
      if (!hasPerm('reports:read')) return;
      const cpa = await api('/v1/erp/accounting/cpa-pack');
      const tb = cpa.trialBalance || { accounts: [], totalDebitsKes: 0, totalCreditsKes: 0, isBalanced: true };
      const bs = cpa.balanceSheet || { totalAssetsKes: 0, totalLiabilitiesAndEquityKes: 0, isBalanced: true };
      document.getElementById('cpaBalanceBadge').innerHTML =
        '<span class="badge ' + (tb.isBalanced ? 'ok' : 'warn') + '">' +
          (tb.isBalanced ? '✅ Trial Balance Verified: ' + fmtKes(tb.totalDebitsKes) : '⚠ Check Entries') +
        '</span>' +
        '<span class="badge ' + (bs.isBalanced ? 'ok' : 'warn') + '">' +
          'Assets = Liabilities + Equity: ' + fmtKes(bs.totalAssetsKes) +
        '</span>';

      document.getElementById('cpaPackTbody').innerHTML = (tb.accounts || [])
        .map(
          (a) =>
            '<tr>' +
              '<td><code>' + escHtml(a.code) + '</code> <strong>' + escHtml(a.name) + '</strong></td>' +
              '<td>' + escHtml(a.category) + '</td>' +
              '<td style="text-align:right;">' + (a.debitKes > 0 ? fmtKes(a.debitKes) : '—') + '</td>' +
              '<td style="text-align:right;">' + (a.creditKes > 0 ? fmtKes(a.creditKes) : '—') + '</td>' +
            '</tr>'
        )
        .join('') +
        '<tr style="border-top:2px solid var(--gold);font-weight:900;">' +
          '<td colspan="2">TOTAL</td>' +
          '<td style="text-align:right;color:var(--gold);">' + fmtKes(tb.totalDebitsKes) + '</td>' +
          '<td style="text-align:right;color:var(--gold);">' + fmtKes(tb.totalCreditsKes) + '</td>' +
        '</tr>';

      const ownerCard = document.getElementById('b2cOwnerCard');
      if (hasPerm('staff:manage')) {
        ownerCard.style.display = 'block';
        const payouts = await api('/v1/erp/payouts/b2c');
        document.getElementById('b2cTbody').innerHTML = (payouts || []).length
          ? payouts
              .slice(0, 12)
              .map(
                (p) =>
                  '<tr>' +
                    '<td><code>' + escHtml(p.payout_ref) + '</code></td>' +
                    '<td><strong>' + escHtml(p.recipient_name) + '</strong><div class="muted" style="font-size:0.73rem;">' + escHtml(p.recipient_phone) + '</div></td>' +
                    '<td>' + escHtml(p.payout_type) + '</td>' +
                    '<td>' + fmtKes(p.amount_kes) + '</td>' +
                    '<td><span class="badge ok">' + escHtml(String(p.status).toUpperCase()) + '</span></td>' +
                  '</tr>'
              )
              .join('')
          : '<tr><td colspan="5" class="muted">No payouts recorded yet.</td></tr>';
      } else {
        ownerCard.style.display = 'none';
      }
    }

    document.getElementById('downloadCpaCsvBtn').addEventListener('click', async () => {
      const res = await fetch('/v1/erp/accounting/cpa-pack.csv', {
        headers: { Authorization: 'Bearer ' + token },
      });
      if (res.ok) {
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'cpa-trial-balance-sheet.csv';
        a.click();
      }
    });

    document.getElementById('reconForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('reconMsg');
      try {
        const res = await api('/v1/erp/accounting/reconcile-statement', {
          method: 'POST',
          body: {
            statementSource: document.getElementById('reconSourceSelect').value,
            rawCsvText: document.getElementById('reconCsvTextarea').value,
          },
        });
        showMsg(
          'reconMsg',
          '✅ Checked ' + res.totalLines + ' line(s): ' + res.matchedLines + ' matched (' + fmtKes(res.matchedAmountKes) + '), ' + res.unmatchedLines + ' unmatched.',
          res.unmatchedLines === 0 ? 'ok' : 'warn'
        );
        document.getElementById('reconResultBox').innerHTML = (res.lines || [])
          .slice(0, 15)
          .map(
            (l) =>
              '<div class="cart-line">' +
                '<div><code>' + escHtml(l.externalRef) + '</code> • ' + fmtKes(l.statementAmountKes) + (l.matchedSource ? ' <span class="muted">(' + escHtml(l.matchedSource) + ')</span>' : '') + '</div>' +
                '<span class="badge ' + (l.matchStatus === 'matched' ? 'ok' : 'warn') + '">' + escHtml(l.matchStatus) + '</span>' +
              '</div>'
          )
          .join('');
      } catch (err) {
        showMsg('reconMsg', err.message || 'Could not match statement rows.', 'err');
      }
    });

    document.getElementById('b2cForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('b2cMsg');
      try {
        const res = await api('/v1/erp/payouts/b2c', {
          method: 'POST',
          body: {
            idempotencyKey: newIdem('b2c'),
            payoutType: document.getElementById('b2cTypeSelect').value,
            sourceRecordId: document.getElementById('b2cSourceIdInput').value.trim(),
            recipientName: document.getElementById('b2cNameInput').value.trim(),
            recipientPhone: document.getElementById('b2cPhoneInput').value.trim(),
            amountKes: Math.max(10, Math.round(Number(document.getElementById('b2cAmountInput').value || 0))),
            notes: document.getElementById('b2cNotesInput').value.trim(),
          },
        });
        document.getElementById('b2cNameInput').value = '';
        document.getElementById('b2cPhoneInput').value = '';
        document.getElementById('b2cAmountInput').value = '';
        showMsg('b2cMsg', '✅ Payout ' + res.payout.payout_ref + ' (' + fmtKes(res.payout.amount_kes) + ') recorded!', 'ok');
        await loadPnlDashboard();
      } catch (err) {
        showMsg('b2cMsg', err.message || 'Could not execute payout.', 'err');
      }
    });

    async function loadB2bAndCrmTab() {
      if (!document.getElementById('b2bDueDate').value) {
        document.getElementById('b2bDueDate').value = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
      }
      if (!menuItems.length) {
        await loadPosMenu().catch(() => {});
      }
      const mSel = document.getElementById('b2bMenuSelect');
      mSel.innerHTML =
        '<option value="">— Custom Service / Non-Stock Line —</option>' +
        menuItems
          .map((m) => '<option value="' + escHtml(m.id) + '" data-price="' + m.price_kes + '" data-name="' + escHtml(m.name) + '">' + escHtml(m.name) + ' (' + fmtKes(m.price_kes) + ')</option>')
          .join('');

      const [b2b, crm] = await Promise.all([
        api('/v1/erp/b2b/invoices'),
        api('/v1/erp/crm/deals'),
      ]);

      const ag = b2b.agingSummary || {};
      const cs = crm.summary || {};
      document.getElementById('b2bKpis').innerHTML =
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Unpaid Client Invoices</div><div class="kpi-val" style="color:var(--gold);">' + fmtKes(ag.totalReceivableKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Overdue Client Balance</div><div class="kpi-val" style="color:' + ((ag.overdueKes || 0) > 0 ? 'var(--red)' : 'var(--green)') + ';">' + fmtKes(ag.overdueKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Open Quotes &amp; Proformas</div><div class="kpi-val">' + fmtKes(ag.totalQuotesPipelineKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Active Sales Deals</div><div class="kpi-val" style="color:var(--green);">' + fmtKes(cs.openPipelineKes) + '</div></div>';

      const docs = b2b.documents || [];
      document.getElementById('b2bDocsTbody').innerHTML = docs.length
        ? docs
            .map(
              (d) =>
                '<tr>' +
                  '<td><code>' + escHtml(d.doc_number) + '</code><div class="muted" style="font-size:0.73rem;">' + escHtml(d.doc_type) + ' • ' + escHtml(d.status) + '</div></td>' +
                  '<td><strong>' + escHtml(d.client_name) + '</strong>' + (d.lpo_reference ? '<div class="muted" style="font-size:0.73rem;">LPO: ' + escHtml(d.lpo_reference) + '</div>' : '') + '</td>' +
                  '<td>' + fmtKes(d.total_kes) + '</td>' +
                  '<td style="color:var(--green);">' + fmtKes(d.paid_kes) + '</td>' +
                  '<td style="font-weight:900;color:' + (d.balanceKes > 0 ? 'var(--amber)' : 'var(--muted)') + ';">' + fmtKes(d.balanceKes) + '</td>' +
                  '<td>' + escHtml(d.due_date) + (d.daysPastDue > 0 ? ' <span class="badge warn">' + d.daysPastDue + 'd overdue</span>' : '') + '</td>' +
                  '<td style="display:flex;gap:6px;flex-wrap:wrap;">' +
                    (d.doc_type !== 'credit_invoice' && d.status !== 'paid'
                      ? '<button type="button" class="btn btn-ghost btn-sm" data-b2b-convert="' + escHtml(d.id) + '">Convert → Invoice</button>'
                      : '') +
                    (d.status !== 'paid' && d.status !== 'cancelled'
                      ? '<button type="button" class="btn btn-green btn-sm" data-b2b-pay="' + escHtml(d.id) + '" data-b2b-bal="' + d.balanceKes + '">+ Record Payment</button>'
                      : '<span class="badge ok">PAID</span>') +
                  '</td>' +
                '</tr>'
            )
            .join('')
        : '<tr><td colspan="7" class="muted">No client quotes or invoices created yet.</td></tr>';

      const deals = crm.deals || [];
      document.getElementById('crmDealsBox').innerHTML = deals.length
        ? deals
            .slice(0, 12)
            .map(
              (dl) =>
                '<div class="cart-line" style="flex-wrap:wrap;">' +
                  '<div><strong>' + escHtml(dl.client_name) + '</strong> — ' + escHtml(dl.title) + '<div class="muted" style="font-size:0.75rem;">' + fmtKes(dl.expected_value_kes) + ' • Stage: ' + escHtml(dl.stage) + (dl.follow_up_date ? ' • Follow-up: ' + escHtml(dl.follow_up_date) : '') + '</div></div>' +
                  '<div style="display:flex;gap:6px;">' +
                    (!dl.linked_invoice_id && dl.stage !== 'won' && dl.stage !== 'lost'
                      ? '<button type="button" class="btn btn-gold btn-sm" data-crm-quote="' + escHtml(dl.id) + '">Create Quote</button>'
                      : '') +
                    (dl.stage !== 'won' && dl.stage !== 'lost'
                      ? '<button type="button" class="btn btn-ghost btn-sm" data-crm-won="' + escHtml(dl.id) + '">Mark Won</button>'
                      : '<span class="badge ok">' + escHtml(String(dl.stage).toUpperCase()) + '</span>') +
                  '</div>' +
                '</div>'
            )
            .join('')
        : '<div class="muted">No pending client deals yet.</div>';
    }

    document.getElementById('b2bMenuSelect').addEventListener('change', (e) => {
      const opt = e.target.selectedOptions && e.target.selectedOptions[0];
      if (opt && opt.value) {
        document.getElementById('b2bItemDesc').value = opt.getAttribute('data-name') || '';
        document.getElementById('b2bItemPrice').value = opt.getAttribute('data-price') || '';
      }
    });

    document.getElementById('b2bDocForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('b2bDocMsg');
      try {
        const res = await api('/v1/erp/b2b/invoices', {
          method: 'POST',
          body: {
            docType: document.getElementById('b2bDocType').value,
            dueDate: document.getElementById('b2bDueDate').value,
            clientName: document.getElementById('b2bClientName').value.trim(),
            clientPhone: document.getElementById('b2bClientPhone').value.trim(),
            clientKraPin: document.getElementById('b2bClientPin').value.trim().toUpperCase(),
            lpoReference: document.getElementById('b2bLpoRef').value.trim(),
            includeVat16: document.getElementById('b2bVatChk').checked,
            lines: [
              {
                menuItemId: document.getElementById('b2bMenuSelect').value || '',
                description: document.getElementById('b2bItemDesc').value.trim(),
                quantity: Math.max(1, Math.round(Number(document.getElementById('b2bItemQty').value || 1))),
                unitPriceKes: Math.max(50, Math.round(Number(document.getElementById('b2bItemPrice').value || 50))),
              },
            ],
          },
        });
        document.getElementById('b2bClientName').value = '';
        document.getElementById('b2bItemDesc').value = '';
        showMsg('b2bDocMsg', '✅ Created ' + res.document.doc_number + ' (' + fmtKes(res.document.total_kes) + ')!', 'ok');
        await loadB2bAndCrmTab();
      } catch (err) {
        showMsg('b2bDocMsg', err.message || 'Could not save document.', 'err');
      }
    });

    document.getElementById('remindOverdueB2bBtn').addEventListener('click', async () => {
      hideMsg('b2bDocMsg');
      try {
        const res = await api('/v1/erp/b2b/invoices/remind-overdue', { method: 'POST', body: {} });
        showMsg(
          'b2bDocMsg',
          res.remindersQueued > 0
            ? '✅ Queued WhatsApp payment reminders for ' + res.remindersQueued + ' overdue invoice(s) (' + fmtKes(res.totalOverdueChasedKes) + ').'
            : 'No overdue unpaid invoices right now.',
          'ok'
        );
      } catch (err) {
        showMsg('b2bDocMsg', err.message || 'Could not send reminders.', 'err');
      }
    });

    document.getElementById('reloadB2bBtn').addEventListener('click', () => loadB2bAndCrmTab());

    document.getElementById('b2bDocsTbody').addEventListener('click', async (e) => {
      const conv = e.target.closest('[data-b2b-convert]');
      if (conv) {
        conv.disabled = true;
        try {
          await api('/v1/erp/b2b/invoices/' + encodeURIComponent(conv.getAttribute('data-b2b-convert')) + '/convert', {
            method: 'POST',
            body: { targetDocType: 'credit_invoice' },
          });
          await loadB2bAndCrmTab();
        } catch (err) {
          showMsg('b2bDocMsg', err.message || 'Could not convert quote.', 'err');
        } finally {
          conv.disabled = false;
        }
        return;
      }
      const payBtn = e.target.closest('[data-b2b-pay]');
      if (payBtn) {
        const invId = payBtn.getAttribute('data-b2b-pay');
        const bal = Number(payBtn.getAttribute('data-b2b-bal') || 0);
        const amtStr = window.prompt('Enter deposit or full payment received in KES:', String(bal));
        if (!amtStr) return;
        const refStr = window.prompt('Enter M-Pesa Receipt or Bank Transfer Reference:', 'SJC' + Date.now().toString().slice(-7));
        if (!refStr) return;
        payBtn.disabled = true;
        try {
          await api('/v1/erp/b2b/invoices/' + encodeURIComponent(invId) + '/payments', {
            method: 'POST',
            body: {
              idempotencyKey: newIdem('b2bpay'),
              amountKes: Math.max(1, Math.round(Number(amtStr))),
              paymentMethod: 'mpesa_till',
              paymentRef: refStr.trim(),
            },
          });
          await loadB2bAndCrmTab();
        } catch (err) {
          showMsg('b2bDocMsg', err.message || 'Could not record payment.', 'err');
        } finally {
          payBtn.disabled = false;
        }
      }
    });

    document.getElementById('crmDealForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('crmDealMsg');
      try {
        const res = await api('/v1/erp/crm/deals', {
          method: 'POST',
          body: {
            clientName: document.getElementById('crmClientName').value.trim(),
            clientPhone: document.getElementById('crmClientPhone').value.trim(),
            title: document.getElementById('crmDealTitle').value.trim(),
            expectedValueKes: Math.max(50, Math.round(Number(document.getElementById('crmDealVal').value || 50))),
            followUpDate: document.getElementById('crmFollowDate').value || '',
          },
        });
        document.getElementById('crmClientName').value = '';
        document.getElementById('crmDealTitle').value = '';
        showMsg('crmDealMsg', '✅ Saved Deal ' + res.deal.deal_ref + '!', 'ok');
        await loadB2bAndCrmTab();
      } catch (err) {
        showMsg('crmDealMsg', err.message || 'Could not save deal.', 'err');
      }
    });

    document.getElementById('crmDealsBox').addEventListener('click', async (e) => {
      const qBtn = e.target.closest('[data-crm-quote]');
      if (qBtn) {
        qBtn.disabled = true;
        try {
          await api('/v1/erp/crm/deals/' + encodeURIComponent(qBtn.getAttribute('data-crm-quote')) + '/convert-quote', {
            method: 'POST',
            body: { docType: 'quote', includeVat16: true },
          });
          await loadB2bAndCrmTab();
        } catch (err) {
          showMsg('crmDealMsg', err.message || 'Could not convert deal to quote.', 'err');
        } finally {
          qBtn.disabled = false;
        }
        return;
      }
      const wBtn = e.target.closest('[data-crm-won]');
      if (wBtn) {
        wBtn.disabled = true;
        try {
          await api('/v1/erp/crm/deals/' + encodeURIComponent(wBtn.getAttribute('data-crm-won')), {
            method: 'PATCH',
            body: { stage: 'won' },
          });
          await loadB2bAndCrmTab();
        } catch (err) {
          showMsg('crmDealMsg', err.message || 'Could not update deal.', 'err');
        } finally {
          wBtn.disabled = false;
        }
      }
    });

    // TAB 12: MULTI-BRANCH ROLLUP, STOCK TRANSFERS, PACK SIZES & BATCH PREP
    document.getElementById('trfScopeSelect').addEventListener('change', (e) => {
      document.getElementById('trfTargetBranchWrap').style.display = e.target.value === 'inter_branch' ? 'block' : 'none';
    });

    async function loadBranchesAndVariantsTab() {
      const [grp, trf, vars, stocksRes] = await Promise.all([
        api('/v1/erp/branches/group'),
        api('/v1/erp/branches/transfers'),
        api('/v1/erp/variants'),
        api('/v1/stock/items'),
      ]);

      const stocks = stocksRes.items || [];
      const stockOpts = stocks
        .map((s) => '<option value="' + escHtml(s.id) + '">' + escHtml(s.name) + ' (' + s.current_qty + ' ' + escHtml(s.base_unit) + ')</option>')
        .join('');
      ['trfStockSelect', 'varStockSelect', 'batInStockSelect', 'batOutStockSelect'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = stockOpts || '<option value="">Add stock items first</option>';
      });

      const c = grp.consolidated || {};
      document.getElementById('branchGroupKpis').innerHTML =
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Branches in Group</div><div class="kpi-val">' + (c.branchCount || 1) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Combined Group Revenue</div><div class="kpi-val" style="color:var(--gold);">' + fmtKes(c.totalRevenueKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Combined Stock at Cost</div><div class="kpi-val" style="color:var(--green);">' + fmtKes(c.inventoryValueAtCostKes) + '</div></div>' +
        '<div class="card" style="margin-bottom:14px;"><div class="muted">Group Low-Stock Items</div><div class="kpi-val" style="color:' + ((c.belowParCount || 0) > 0 ? 'var(--amber)' : 'var(--muted)') + ';">' + (c.belowParCount || 0) + '</div></div>';

      if (grp.groupCode) document.getElementById('bgGroupCode').value = grp.groupCode;
      if (grp.currentBranchLabel) document.getElementById('bgBranchLabel').value = grp.currentBranchLabel;
      document.getElementById('branchGroupForm').style.display = hasPerm('staff:manage') ? 'block' : 'none';

      document.getElementById('branchesSummaryBox').innerHTML = (grp.branches || [])
        .map(
          (b) =>
            '<div class="cart-line">' +
              '<div><strong>' + escHtml(b.branchLabel) + '</strong> <span class="muted">(' + escHtml(b.slug) + ')</span>' +
              '<div class="muted" style="font-size:0.75rem;">Revenue: ' + fmtKes(b.totalRevenueKes) + ' • Stock: ' + fmtKes(b.inventoryValueAtCostKes) + '</div></div>' +
              '<span class="badge ' + (b.isCurrentBranch ? 'ok' : '') + '">' + (b.isCurrentBranch ? 'THIS BRANCH' : 'LINKED') + '</span>' +
            '</div>'
        )
        .join('');

      document.getElementById('transfersHistoryBox').innerHTML = (trf.transfers || []).length
        ? trf.transfers
            .slice(0, 8)
            .map(
              (t) =>
                '<div class="cart-line">' +
                  '<div><code>' + escHtml(t.transfer_ref) + '</code> • <strong>' + escHtml(t.stock_name) + '</strong> (' + t.transfer_qty + ' ' + escHtml(t.base_unit) + ')' +
                  '<div class="muted" style="font-size:0.74rem;">' + escHtml(t.from_location_label) + ' → ' + escHtml(t.to_location_label) + '</div></div>' +
                  '<span class="badge ok">' + fmtKes(t.cost_value_kes) + '</span>' +
                '</div>'
            )
            .join('')
        : '<div class="muted">No stock transfers recorded yet.</div>';

      document.getElementById('variantsListBox').innerHTML = (vars.variants || []).length
        ? vars.variants
            .slice(0, 10)
            .map(
              (v) =>
                '<div class="cart-line">' +
                  '<div><strong>' + escHtml(v.menu_item_name) + '</strong> <code>' + escHtml(v.sku) + '</code>' +
                  '<div class="muted" style="font-size:0.74rem;">Deducts ' + v.deplete_stock_qty + ' ' + escHtml(v.base_unit) + ' • Shared stock left: ' + v.shared_stock_qty + '</div></div>' +
                  '<span class="badge ok">' + fmtKes(v.price_kes) + '</span>' +
                '</div>'
            )
            .join('')
        : '<div class="muted">No pack sizes or variants added yet.</div>';

      document.getElementById('batchRunsListBox').innerHTML = (vars.batchRuns || []).length
        ? vars.batchRuns
            .slice(0, 8)
            .map(
              (b) =>
                '<div class="cart-line">' +
                  '<div><code>' + escHtml(b.batch_ref) + '</code> • ' + b.consumed_qty + ' ' + escHtml(b.input_unit) + ' ' + escHtml(b.input_stock_name) + ' → <strong>' + b.produced_qty + ' ' + escHtml(b.output_unit) + ' ' + escHtml(b.output_stock_name) + '</strong></div>' +
                  '<span class="badge ok">' + fmtKes(b.transferred_cost_kes) + '</span>' +
                '</div>'
            )
            .join('')
        : '<div class="muted">No batch prep runs recorded yet.</div>';
    }

    document.getElementById('branchGroupForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('branchGroupMsg');
      try {
        await api('/v1/erp/branches/group', {
          method: 'PUT',
          body: {
            groupCode: document.getElementById('bgGroupCode').value.trim().toUpperCase(),
            branchLabel: document.getElementById('bgBranchLabel').value.trim(),
            linkSiblingSlug: document.getElementById('bgSiblingSlug').value.trim().toLowerCase(),
            siblingOwnerUsername: document.getElementById('bgSiblingUser').value.trim(),
            siblingOwnerPassword: document.getElementById('bgSiblingPass').value,
          },
        });
        document.getElementById('bgSiblingPass').value = '';
        showMsg('branchGroupMsg', '✅ Branch group updated!', 'ok');
        await loadBranchesAndVariantsTab();
      } catch (err) {
        showMsg('branchGroupMsg', err.message || 'Could not update branch group.', 'err');
      }
    });

    document.getElementById('stockTransferForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('trfMsg');
      try {
        const res = await api('/v1/erp/branches/transfers', {
          method: 'POST',
          body: {
            transferScope: document.getElementById('trfScopeSelect').value,
            stockItemId: document.getElementById('trfStockSelect').value,
            transferQty: Math.max(1, Math.round(Number(document.getElementById('trfQtyInput').value || 1))),
            fromLocationLabel: document.getElementById('trfFromInput').value.trim(),
            toLocationLabel: document.getElementById('trfToInput').value.trim(),
            targetTenantSlug: document.getElementById('trfTargetSlugInput').value.trim().toLowerCase(),
          },
        });
        showMsg('trfMsg', '✅ Completed transfer ' + res.transfer.transfer_ref + ' (' + fmtKes(res.costValueKes) + ' stock value)!', 'ok');
        await loadBranchesAndVariantsTab();
      } catch (err) {
        showMsg('trfMsg', err.message || 'Could not transfer stock.', 'err');
      }
    });

    document.getElementById('variantForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('varMsg');
      try {
        const res = await api('/v1/erp/variants', {
          method: 'POST',
          body: {
            stockItemId: document.getElementById('varStockSelect').value,
            variantLabel: document.getElementById('varLabelInput').value.trim(),
            sku: document.getElementById('varSkuInput').value.trim().toUpperCase(),
            barcode: document.getElementById('varBarcodeInput').value.trim(),
            depleteStockQty: Math.max(1, Math.round(Number(document.getElementById('varDepleteInput').value || 1))),
            priceKes: Math.max(50, Math.round(Number(document.getElementById('varPriceInput').value || 50))),
          },
        });
        document.getElementById('varLabelInput').value = '';
        document.getElementById('varSkuInput').value = '';
        document.getElementById('varBarcodeInput').value = '';
        showMsg('varMsg', '✅ Added variant ' + res.variant.sku + ' to your sales menu!', 'ok');
        await loadPosMenu().catch(() => {});
        await loadBranchesAndVariantsTab();
      } catch (err) {
        showMsg('varMsg', err.message || 'Could not save variant.', 'err');
      }
    });

    document.getElementById('batchPrepForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('batMsg');
      try {
        const res = await api('/v1/erp/batch-runs', {
          method: 'POST',
          body: {
            inputStockItemId: document.getElementById('batInStockSelect').value,
            consumedQty: Math.max(1, Math.round(Number(document.getElementById('batInQtyInput').value || 1))),
            outputStockItemId: document.getElementById('batOutStockSelect').value,
            producedQty: Math.max(1, Math.round(Number(document.getElementById('batOutQtyInput').value || 1))),
          },
        });
        showMsg('batMsg', '✅ Batch prep ' + res.batchRun.batch_ref + ' completed (' + fmtKes(res.transferredCostKes) + ' cost transferred)!', 'ok');
        await loadBranchesAndVariantsTab();
      } catch (err) {
        showMsg('batMsg', err.message || 'Could not record batch prep.', 'err');
      }
    });

    // Tab Navigation, Back-Office Drawer & Password / Team Manager
    const SECONDARY_TABS = new Set(['launch', 'erp', 'receiving', 'b2b', 'branches', 'pnl', 'etims']);
    function switchTab(tab) {
      ['copilot', 'pos', 'vertical', 'blind', 'kds', 'payroll', 'erp', 'receiving', 'b2b', 'branches', 'etims', 'pnl', 'launch'].forEach((k) => {
        const panel = document.getElementById('panel' + k.charAt(0).toUpperCase() + k.slice(1));
        const btn = document.querySelector('[data-tab="' + k + '"]');
        if (panel) panel.style.display = k === tab ? 'block' : 'none';
        if (btn) btn.classList.toggle('active', k === tab);
      });
      const drawer = document.getElementById('moreTabsDrawer');
      if (drawer && SECONDARY_TABS.has(tab)) {
        drawer.classList.add('open');
      }
      if (tab === 'copilot') loadCopilotCockpit();
      if (tab === 'vertical') loadVerticalStudio();
      if (tab === 'blind') loadBlindSheet();
      if (tab === 'kds') loadKdsTickets();
      if (tab === 'payroll') loadPayrollAndShiftTab().then(refreshTopQuickClock).catch(() => {});
      if (tab === 'erp') loadErpDashboard();
      if (tab === 'receiving') loadReceivingDashboard();
      if (tab === 'b2b') loadB2bAndCrmTab();
      if (tab === 'branches') loadBranchesAndVariantsTab();
      if (tab === 'etims') loadEtimsDashboard();
      if (tab === 'pnl') loadPnlDashboard();
      if (tab === 'launch') loadLaunchStudio();
    }

    document.getElementById('toggleMoreTabsBtn').addEventListener('click', () => {
      const drawer = document.getElementById('moreTabsDrawer');
      const open = drawer.classList.toggle('open');
      document.getElementById('toggleMoreTabsBtn').textContent = open
        ? '⚙️ Hide Back-Office ▴'
        : '⚙️ Back-Office & Setup ▾';
    });

    document.querySelectorAll('[data-jump-tab]').forEach((card) => {
      card.addEventListener('click', () => switchTab(card.getAttribute('data-jump-tab')));
    });

    // Quick Role Chip Selector & Show/Hide Password Toggles
    document.getElementById('quickRolePills').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-pick-user]');
      if (!chip) return;
      document.querySelectorAll('#quickRolePills .role-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      document.getElementById('loginUser').value = chip.getAttribute('data-pick-user');
      document.getElementById('loginPass').focus();
    });

    function togglePassField(inputId, btnEl) {
      const inp = document.getElementById(inputId);
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      if (btnEl) btnEl.textContent = show ? '🙈 Hide' : '👁 Show';
    }

    document.getElementById('toggleLoginPassBtn').addEventListener('click', (e) => {
      togglePassField('loginPass', e.currentTarget);
    });
    document.getElementById('toggleResetPassBtn').addEventListener('click', (e) => {
      togglePassField('resetNewPass', e.currentTarget);
    });
    document.querySelectorAll('[data-eye-for]').forEach((btn) => {
      btn.addEventListener('click', () => togglePassField(btn.getAttribute('data-eye-for'), btn));
    });

    // Built-In Forgot Password Flow
    document.getElementById('toggleForgotBtn').addEventListener('click', () => {
      const box = document.getElementById('forgotPassBox');
      const open = box.style.display === 'none';
      box.style.display = open ? 'block' : 'none';
      if (open) {
        document.getElementById('forgotIdentifier').value = document.getElementById('loginUser').value.trim() || 'owner';
      }
    });

    document.getElementById('sendResetCodeBtn').addEventListener('click', async () => {
      const identifier = document.getElementById('forgotIdentifier').value.trim();
      if (identifier.length < 2) return showMsg('loginMsg', 'Enter your username (e.g. owner) or phone/email.', 'warn');
      try {
        const res = await api('/v1/auth/password-reset/request', {
          method: 'POST',
          body: { tenantSlug: TENANT_SLUG, identifier },
        });
        document.getElementById('forgotStep2').style.display = 'block';
        showMsg('loginMsg', res.message || 'If a recovery contact is linked, a 6-digit reset code was sent (or ask the Owner to reset in 1 tap).', 'ok');
      } catch (err) {
        showMsg('loginMsg', err.message || 'Could not request reset code.', 'err');
      }
    });

    document.getElementById('confirmResetPassBtn').addEventListener('click', async () => {
      const identifier = document.getElementById('forgotIdentifier').value.trim();
      const code = document.getElementById('resetOtpCode').value.trim();
      const newPassword = document.getElementById('resetNewPass').value;
      try {
        await api('/v1/auth/password-reset/confirm', {
          method: 'POST',
          body: { tenantSlug: TENANT_SLUG, identifier, code, newPassword },
        });
        document.getElementById('forgotPassBox').style.display = 'none';
        document.getElementById('loginUser').value = identifier;
        document.getElementById('loginPass').value = newPassword;
        showMsg('loginMsg', '✅ Password updated! Tap Sign In above to enter.', 'ok');
      } catch (err) {
        showMsg('loginMsg', err.message || 'Could not reset password.', 'err');
      }
    });

    // In-App Password & Team Access Modal
    async function loadTeamPasswordsList() {
      const box = document.getElementById('teamPassManagerBox');
      if (!hasPerm('staff:manage')) {
        box.style.display = 'none';
        return;
      }
      box.style.display = 'block';
      const listEl = document.getElementById('teamStaffList');
      try {
        const d = await api('/v1/staff');
        const rows = d.staff || [];
        listEl.innerHTML = rows
          .map(
            (s) =>
              '<div class="cart-line" style="flex-wrap:wrap;gap:8px;">' +
                '<div style="min-width:150px;">' +
                  '<strong>' + escHtml(s.username) + '</strong> <span class="badge">' + escHtml(s.role) + '</span>' +
                  '<div class="muted" style="font-size:0.75rem;">' + escHtml(s.full_name || '') + (s.locked_until ? ' • 🔒 LOCKED' : '') + '</div>' +
                '</div>' +
                '<div style="display:flex;gap:6px;flex:1;min-width:220px;">' +
                  '<input type="text" placeholder="New password (e.g. MixDrink#2026)" data-staff-newpass="' + escHtml(s.id) + '" style="padding:7px 10px;font-size:0.82rem;" />' +
                  '<button type="button" class="btn btn-gold btn-sm" data-staff-savepass="' + escHtml(s.id) + '" data-staff-uname="' + escHtml(s.username) + '">Save &amp; Unlock</button>' +
                '</div>' +
              '</div>'
          )
          .join('');
      } catch (err) {
        listEl.innerHTML = '<div class="muted">' + escHtml(err.message || 'Unable to load staff list.') + '</div>';
      }
    }

    function openPasswordModal() {
      hideMsg('changeMyPassMsg');
      hideMsg('teamPassMsg');
      document.getElementById('passwordModal').classList.add('open');
      loadTeamPasswordsList();
    }

    document.getElementById('topPasswordBtn').addEventListener('click', openPasswordModal);
    document.getElementById('heroOpenPasswordsBtn').addEventListener('click', openPasswordModal);
    document.getElementById('closePasswordModalBtn').addEventListener('click', () => {
      document.getElementById('passwordModal').classList.remove('open');
    });

    document.getElementById('changeMyPassForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('changeMyPassMsg');
      try {
        await api('/v1/auth/change-password', {
          method: 'POST',
          body: {
            currentPassword: document.getElementById('curPassInput').value,
            newPassword: document.getElementById('newPassInput').value,
          },
        });
        document.getElementById('curPassInput').value = '';
        document.getElementById('newPassInput').value = '';
        showMsg('changeMyPassMsg', '✅ Your password has been updated! Please sign in again with your new password.', 'ok');
      } catch (err) {
        showMsg('changeMyPassMsg', err.message || 'Password update failed.', 'err');
      }
    });

    document.getElementById('teamStaffList').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-staff-savepass]');
      if (!btn) return;
      const staffId = btn.getAttribute('data-staff-savepass');
      const uname = btn.getAttribute('data-staff-uname');
      const inp = document.querySelector('[data-staff-newpass="' + staffId + '"]');
      const newPassword = inp ? inp.value.trim() : '';
      const payload = { unlock: true, active: true };
      if (newPassword) payload.newPassword = newPassword;
      btn.disabled = true;
      hideMsg('teamPassMsg');
      try {
        await api('/v1/staff/' + encodeURIComponent(staffId), {
          method: 'PATCH',
          body: payload,
        });
        if (inp) inp.value = '';
        showMsg('teamPassMsg', '✅ ' + uname + ' unlocked' + (newPassword ? ' and new password saved!' : '!'), 'ok');
        await loadTeamPasswordsList();
      } catch (err) {
        showMsg('teamPassMsg', err.message || 'Could not update staff password.', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('navTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (btn) switchTab(btn.getAttribute('data-tab'));
    });

    async function bootAuthenticatedWorkspace() {
      let me = null;
      try {
        me = await api('/v1/auth/me');
        try { localStorage.setItem(STAFF_CACHE_KEY, JSON.stringify(me)); } catch {}
      } catch (err) {
        if (isLikelyNetworkOfflineError(err)) {
          try { me = JSON.parse(localStorage.getItem(STAFF_CACHE_KEY) || 'null'); } catch {}
        }
        if (!me) throw err;
      }
      staff = me.staff;
      permissions = Array.isArray(me.permissions) ? me.permissions : [];

      document.getElementById('authBadge').textContent = staff.username + ' • ' + String(staff.role).toUpperCase();
      document.getElementById('authBadge').className = 'badge ok';
      document.getElementById('topPasswordBtn').style.display = 'inline-flex';
      document.getElementById('logoutBtn').style.display = 'inline-flex';
      document.getElementById('loginSection').style.display = 'none';
      document.getElementById('workspace').style.display = 'block';

      const canCreateOrder = hasPerm('orders:create');
      const canSettle = hasPerm('payments:settle');
      const canBlind = hasPerm('stock:blind_count');
      const canKds = hasPerm('stations:read');
      const canErp = hasPerm('inventory:write');
      const canReports = hasPerm('reports:read');

      document.getElementById('tabBtnCopilot').style.display = canErp ? 'inline-flex' : 'none';
      document.getElementById('tabBtnPos').style.display = canCreateOrder ? 'inline-flex' : 'none';
      document.getElementById('toggleImmediateBtn').style.display = canSettle ? 'inline-flex' : 'none';
      document.getElementById('tabBtnBlind').style.display = canBlind ? 'inline-flex' : 'none';
      document.getElementById('tabBtnKds').style.display = canKds ? 'inline-flex' : 'none';
      document.getElementById('tabBtnPayroll').style.display = 'inline-flex';
      document.getElementById('toggleMoreTabsBtn').style.display = (canErp || canReports) ? 'inline-flex' : 'none';
      document.getElementById('tabBtnErp').style.display = canErp ? 'inline-flex' : 'none';
      document.getElementById('tabBtnReceiving').style.display = canErp ? 'inline-flex' : 'none';
      document.getElementById('tabBtnB2b').style.display = (canCreateOrder || canErp) ? 'inline-flex' : 'none';
      document.getElementById('tabBtnBranches').style.display = canErp ? 'inline-flex' : 'none';
      document.getElementById('tabBtnEtims').style.display = canReports ? 'inline-flex' : 'none';
      document.getElementById('tabBtnPnl').style.display = canErp ? 'inline-flex' : 'none';
      if (!KENYA_PACK) {
        ['tabBtnPayroll', 'tabBtnErp', 'tabBtnReceiving', 'tabBtnB2b', 'tabBtnBranches', 'tabBtnEtims', 'tabBtnPnl', 'tabBtnBlind'].forEach((tid) => {
          const el = document.getElementById(tid);
          if (el) el.style.display = 'none';
        });
      }
      document.getElementById('tabBtnLaunch').style.display = canErp ? 'inline-flex' : 'none';
      document.getElementById('topPrinterBtn').style.display = (canCreateOrder || canKds || canErp) ? 'inline-flex' : 'none';
      applyIndustryUiProfile((me.tenant && me.tenant.industry_mode) ? me.tenant.industry_mode : INITIAL_INDUSTRY_MODE);
      refreshPrinterStatusUi();

      if (staff.stationScope) {
        const sel = document.getElementById('blindStation');
        sel.value = staff.stationScope;
        sel.disabled = true;
      }

      loadCartDraft();
      renderCart();
      renderOfflineOutboxBadge();
      refreshTopQuickClock().catch(() => {});

      if (canErp) {
        loadPosMenu().catch(() => {});
        switchTab('copilot');
      } else if (canCreateOrder) {
        await loadPosMenu();
        switchTab('pos');
      } else if (canKds) {
        switchTab('kds');
      } else if (canBlind) {
        switchTab('blind');
      } else {
        switchTab('payroll');
      }
    }

    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      hideMsg('loginMsg');
      const btn = document.getElementById('loginBtn');
      const origLabel = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'Signing in...';
      try {
        const rawPass = document.getElementById('loginPass').value;
        const data = await api('/v1/auth/login', {
          method: 'POST',
          body: {
            tenantSlug: TENANT_SLUG,
            username: document.getElementById('loginUser').value.trim(),
            password: rawPass.trim() || rawPass,
            deviceLabel: 'Business-Hub-App',
          },
        });
        if ((data.mfaRequired || data.requires2fa) && data.mfaChallengeToken) {
          pendingMfaChallenge = data.mfaChallengeToken;
          document.getElementById('loginForm').style.display = 'none';
          document.getElementById('mfaForm').style.display = 'block';
          showMsg('loginMsg', 'Enter your 6-digit verification code to continue.', 'warn');
          return;
        }
        rememberDevice = document.getElementById('rememberDeviceChk').checked;
        persistAuthTokens(data.accessToken, data.refreshToken);
        await bootAuthenticatedWorkspace();
      } catch (err) {
        showMsg('loginMsg', err.message || 'Incorrect username or password.', 'err');
      } finally {
        btn.disabled = false;
        btn.innerHTML = origLabel;
      }
    });

    document.getElementById('mfaForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await api('/v1/auth/2fa/verify-login', {
          method: 'POST',
          body: {
            mfaChallengeToken: pendingMfaChallenge,
            code: document.getElementById('mfaCode').value.trim(),
          },
        });
        rememberDevice = document.getElementById('rememberDeviceChk').checked;
        persistAuthTokens(data.accessToken, data.refreshToken);
        await bootAuthenticatedWorkspace();
      } catch (err) {
        showMsg('loginMsg', err.message || '2FA verification failed.', 'err');
      }
    });

    document.getElementById('logoutBtn').addEventListener('click', async () => {
      try { await api('/v1/auth/logout', { method: 'POST' }); } catch {}
      clearAuthTokens();
      location.reload();
    });

    applyIndustryUiProfile(INITIAL_INDUSTRY_MODE);
    if (new URLSearchParams(location.search).get('forgot') === '1') {
      document.getElementById('forgotPassBox').style.display = 'block';
    }
    if (token) {
      bootAuthenticatedWorkspace().catch(() => {
        clearAuthTokens();
      });
    }
  </script>
</body>
</html>`;
}
