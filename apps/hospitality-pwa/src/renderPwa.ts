import type { StationType } from '@7star/contracts';
import {
  buildSevenStarCriticalCss,
  joinSafeHtml,
  renderToHtmlString,
  safeHtml,
  sanitizeSafeUrl,
  type AsyncViewState,
  type SafeHtmlFragment,
} from '@7star/ui';
import {
  getAuthorizedPwaModules,
  type HospitalityPwaModuleId,
  type VenueShellConfig,
} from './pwaPermissionsAndManifest.ts';

export interface PwaCatalogViewItem {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly category: string;
  readonly station: StationType;
  readonly priceKes: number;
  readonly stockQty: number | null;
  readonly available: boolean;
}

export interface PwaKdsTicketViewItem {
  readonly id: string;
  readonly orderId: string;
  readonly station: StationType;
  readonly tableLabel: string;
  readonly status: 'queued' | 'preparing' | 'ready' | 'dispatched';
  readonly itemsSummary: string;
}

export interface PwaInboxThreadViewItem {
  readonly id: string;
  readonly guestName: string;
  readonly phoneE164: string;
  readonly bsuid: string | null;
  readonly humanTakeoverActive: boolean;
  readonly unreadCount: number;
  readonly within24hWindow: boolean;
  readonly lastPreview: string;
}

export interface HospitalityStaffPwaProps {
  readonly apiOrigin?: string | undefined;
  readonly tenantId: string;
  readonly shell: VenueShellConfig;
  readonly activeModule?: HospitalityPwaModuleId | undefined;
  readonly offlinePendingCount?: number | undefined;
  readonly catalogState: AsyncViewState<readonly PwaCatalogViewItem[]>;
  readonly kdsState: AsyncViewState<readonly PwaKdsTicketViewItem[]>;
  readonly inboxState: AsyncViewState<readonly PwaInboxThreadViewItem[]>;
}

function renderAsyncList<T>(
  state: AsyncViewState<readonly T[]>,
  emptyFallback: string,
  renderItem: (item: T, index: number) => SafeHtmlFragment
): SafeHtmlFragment {
  if (state.status === 'idle' || state.status === 'loading') {
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Syncing live venue state...</div>`;
  }
  if (state.status === 'error') {
    return safeHtml`<div class="status-banner" role="alert"><strong>${state.code}:</strong> ${state.message}</div>`;
  }
  if (state.status === 'offline_queued') {
    return safeHtml`<div class="status-banner" role="status" aria-live="polite">Offline Queue Active (${state.pendingCount} pending): ${state.message}</div>`;
  }
  if (state.status === 'empty' || state.data.length === 0) {
    return safeHtml`<div class="status-banner" role="status">${state.status === 'empty' ? state.message : emptyFallback}</div>`;
  }
  return safeHtml`<div class="grid-cards">${joinSafeHtml(state.data.map((it, idx) => renderItem(it, idx)))}</div>`;
}

/**
 * Renders the modular Staff & Venue Owner PWA (`app.7starlabs.com` / `<venue>.7starlabs.com/os`).
 * Strictly escapes all guest WhatsApp names, messages, table labels, and SKUs via `safeHtml`.
 */
export function renderHospitalityStaffPwaDocument(props: HospitalityStaffPwaProps): string {
  const allowedModules = getAuthorizedPwaModules(props.shell.role);
  const currentMod =
    props.activeModule && allowedModules.includes(props.activeModule)
      ? props.activeModule
      : (allowedModules[0] ?? 'staff_and_2fa_security');
  const displayVenue = props.shell.businessName?.trim() || props.shell.tenantSlug.toUpperCase();
  const offlineCount = props.offlinePendingCount ?? 0;

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <title>${displayVenue} — 7Star Hospitality Operations PWA</title>
  <style>${buildSevenStarCriticalCss(props.shell.brandAccentHex)}</style>
</head>
<body data-api-origin="${props.apiOrigin ?? 'https://api.7starlabs.com'}" data-tenant-id="${props.tenantId}" data-tenant-slug="${props.shell.tenantSlug}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>${displayVenue}</span>
        <span class="pill pill-gold">${props.shell.role.replace(/_/g, ' ').toUpperCase()}</span>
        ${props.shell.lockedStation ? safeHtml`<span class="pill pill-emerald">STATION: ${props.shell.lockedStation.toUpperCase()}</span>` : safeHtml``}
        <span class="pill ${offlineCount > 0 ? 'pill-crimson' : 'pill-emerald'}" id="pwa-offline-pill">
          ${offlineCount > 0 ? `OFFLINE QUEUE: ${offlineCount}` : 'LIVE SYNC'}
        </span>
      </div>
      <nav aria-label="Venue Operations Modules" class="nav-tabs">
        ${joinSafeHtml(
          allowedModules.map(
            (m) => safeHtml`
              <button type="button" class="btn ${currentMod === m ? 'btn-primary' : 'btn-secondary'}" data-pwa-nav="${m}">
                ${m.replace(/_/g, ' ').toUpperCase()}
              </button>
            `
          )
        )}
      </nav>
    </header>

    <main id="main-content">
      <h1>${displayVenue} Live Floor &amp; Concierge Command</h1>
      <div id="pwa-status-banner" class="status-banner" role="status" aria-live="polite">
        Pay-First Financial Integrity &amp; Strict FIFO Station KDS active.
      </div>

      ${
        allowedModules.includes('pay_first_pos')
          ? safeHtml`
      <section class="card" aria-labelledby="pos-heading" data-pwa-panel="pay_first_pos" style="margin-bottom: 22px;">
        <h2 id="pos-heading">Pay-First Multi-Rail POS (M-Pesa, Visa/Stripe, PayPal, Visa PDQ)</h2>
        ${renderAsyncList(
          props.catalogState,
          'No catalog items configured yet.',
          (item) => safeHtml`
            <article class="status-banner" data-catalog-id="${item.id}">
              <strong>${item.name}</strong> <span class="pill">${item.sku}</span>
              <p class="muted">KES ${item.priceKes.toLocaleString('en-US')} • ${item.station.toUpperCase()} • ${
                item.available
                  ? item.stockQty !== null
                    ? `${item.stockQty} in stock`
                    : 'Available'
                  : '86d / SOLD OUT'
              }</p>
            </article>
          `
        )}
        <form id="pwa-pos-checkout-form" class="grid-cards" style="margin-top: 16px;" novalidate>
          <div class="field">
            <label for="pos-table">Table / VIP Booth Label</label>
            <input id="pos-table" name="tableLabel" type="text" required placeholder="VIP-1" />
          </div>
          <div class="field">
            <label for="pos-guest-name">Guest Name</label>
            <input id="pos-guest-name" name="guestName" type="text" placeholder="Alex Kamau" />
          </div>
          <div class="field">
            <label for="pos-guest-phone">Guest Phone (Required for M-Pesa STK &amp; VIP Points)</label>
            <input id="pos-guest-phone" name="customerPhone" type="tel" placeholder="0712 345 678" />
          </div>
          <div class="field">
            <label for="pos-item-id">Menu Item</label>
            <select id="pos-item-id" name="catalogItemId">
              ${
                props.catalogState.status === 'success'
                  ? joinSafeHtml(
                      props.catalogState.data
                        .filter((i) => i.available)
                        .map(
                          (i) =>
                            safeHtml`<option value="${i.id}">${i.name} — KES ${i.priceKes.toLocaleString('en-US')}</option>`
                        )
                    )
                  : safeHtml`<option value="">Load menu first</option>`
              }
            </select>
          </div>
          <div class="field">
            <label for="pos-qty">Quantity</label>
            <input id="pos-qty" name="quantity" type="number" min="1" max="50" value="1" />
          </div>
          <div class="field">
            <label for="pos-rail">Payment Rail</label>
            <select id="pos-rail" name="paymentMethod">
              <option value="mpesa_stk">Safaricom M-Pesa Daraja STK Push</option>
              <option value="stripe_card">Visa / Mastercard (Stripe Checkout)</option>
              <option value="paypal_order">PayPal Orders v2 (Auto USD FX)</option>
              <option value="visa_card_pdq">In-Venue Physical Visa Card PDQ</option>
              <option value="cash">Verified Register Cash</option>
            </select>
          </div>
          <div class="field">
            <label for="pos-currency">Checkout Currency</label>
            <select id="pos-currency" name="currency">
              <option value="KES">KES</option>
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
              <option value="GBP">GBP</option>
            </select>
          </div>
          <div class="field">
            <label for="pos-pdq-receipt">Visa PDQ / Cash Receipt Ref (Counter Settlement Only)</label>
            <input id="pos-pdq-receipt" name="providerReceipt" type="text" placeholder="VISA-AUTH-88412" />
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Create Pay-First Order &amp; Charge</button>
          </div>
        </form>
      </section>`
          : safeHtml``
      }

      ${
        allowedModules.includes('fifo_station_kds')
          ? safeHtml`
      <section class="card" aria-labelledby="kds-heading" data-pwa-panel="fifo_station_kds" style="margin-bottom: 22px;">
        <h2 id="kds-heading">Strict FIFO Station KDS (${props.shell.lockedStation ? props.shell.lockedStation.toUpperCase() : 'ALL STATIONS'})</h2>
        ${renderAsyncList(
          props.kdsState,
          'Queue clear — zero paid tickets waiting.',
          (tkt, index) => safeHtml`
            <article class="status-banner" data-ticket-id="${tkt.id}">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>#${index + 1} • ${tkt.tableLabel}</strong>
                <span class="pill pill-gold">${tkt.station.toUpperCase()} • ${tkt.status.toUpperCase()}</span>
              </div>
              <p>${tkt.itemsSummary}</p>
              <button
                type="button"
                class="btn btn-primary"
                data-kds-advance="${tkt.id}"
                data-kds-next="${tkt.status === 'queued' ? 'preparing' : tkt.status === 'preparing' ? 'ready' : 'dispatched'}"
              >
                Advance to ${tkt.status === 'queued' ? 'Preparing' : tkt.status === 'preparing' ? 'Ready' : 'Dispatched'}
              </button>
            </article>
          `
        )}
      </section>`
          : safeHtml``
      }

      ${
        allowedModules.includes('live_whatsapp_inbox')
          ? safeHtml`
      <section class="card" aria-labelledby="inbox-heading" data-pwa-panel="live_whatsapp_inbox" style="margin-bottom: 22px;">
        <h2 id="inbox-heading">Live WhatsApp Concierge &amp; Human Manager Takeover Inbox</h2>
        ${renderAsyncList(
          props.inboxState,
          'No WhatsApp guest threads yet.',
          (th) => safeHtml`
            <article class="status-banner" data-thread-id="${th.id}">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>${th.guestName}</strong>
                <span class="pill ${th.humanTakeoverActive ? 'pill-crimson' : 'pill-emerald'}">
                  ${th.humanTakeoverActive ? 'HUMAN TAKEOVER' : 'GEMINI 4 AI ACTIVE'}
                </span>
              </div>
              <p class="muted">${th.phoneE164}${th.bsuid ? ` • BSUID ${th.bsuid}` : ''} • Unread: ${th.unreadCount}</p>
              <p>${th.lastPreview}</p>
              <span class="pill ${th.within24hWindow ? 'pill-emerald' : 'pill-gold'}">
                ${th.within24hWindow ? '24h Free-Form Window Open' : '24h Expired — Approved Template Required'}
              </span>
            </article>
          `
        )}
        <form id="pwa-inbox-reply-form" class="grid-cards" style="margin-top: 14px;" novalidate>
          <div class="field">
            <label for="inb-thread-id">Target Thread ID</label>
            <input id="inb-thread-id" name="threadId" type="text" required placeholder="wat_..." />
          </div>
          <div class="field">
            <label for="inb-text">Human Manager Reply (Within 24h Window)</label>
            <input id="inb-text" name="text" type="text" maxlength="1500" placeholder="Your VIP booth is ready..." />
          </div>
          <div class="field">
            <label for="inb-tpl">Or Meta-Approved Template (After 24h Window)</label>
            <input id="inb-tpl" name="templateName" type="text" placeholder="vip_winback_invite" />
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Send Verified WhatsApp Reply</button>
          </div>
        </form>
      </section>`
          : safeHtml``
      }

      <section class="card" aria-labelledby="sec-heading" data-pwa-panel="staff_and_2fa_security">
        <h2 id="sec-heading">Staff Sign-In, RFC 6238 Authenticator 2FA &amp; Lockscreen VAPID Alerts</h2>
        <form id="pwa-staff-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="stf-username">Staff Username</label>
            <input id="stf-username" name="username" type="text" autocomplete="username" required placeholder="owner" />
          </div>
          <div class="field">
            <label for="stf-password">Password</label>
            <input id="stf-password" name="password" type="password" autocomplete="current-password" required />
          </div>
          <div class="field">
            <label for="stf-totp">2FA Code (If Enabled)</label>
            <input id="stf-totp" name="totpCode" type="text" inputmode="numeric" placeholder="123456" />
          </div>
          <div class="field" style="justify-content: flex-end;">
            <button type="submit" class="btn btn-primary">Sign In to Venue Floor</button>
          </div>
        </form>
        <div style="margin-top: 12px; display: flex; flex-wrap: wrap; gap: 10px;">
          <button type="button" class="btn btn-secondary" id="pwa-sync-offline-btn">Flush Offline Floor Queue</button>
          <button type="button" class="btn btn-secondary" id="pwa-enable-vapid-btn">Enable Lockscreen VAPID Alerts</button>
        </div>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}

/**
 * Renders the mobile-first Guest QR Table Ordering & Multi-Rail Checkout View
 * (`https://<venue>.7starlabs.com/order?table=VIP-1`).
 */
export function renderGuestQrOrderingDocument(params: {
  readonly apiOrigin?: string | undefined;
  readonly tenantId: string;
  readonly businessName: string;
  readonly tableLabel: string;
  readonly brandAccentHex?: string | undefined;
  readonly items: readonly PwaCatalogViewItem[];
  readonly activeCheckoutUrl?: string | null | undefined;
}): string {
  const availableItems = params.items.filter((i) => i.available);
  const safeCheckoutHref = params.activeCheckoutUrl
    ? sanitizeSafeUrl(params.activeCheckoutUrl, '')
    : '';

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${params.businessName} — Table ${params.tableLabel} Instant Order</title>
  <style>${buildSevenStarCriticalCss(params.brandAccentHex)}</style>
</head>
<body data-api-origin="${params.apiOrigin ?? 'https://api.7starlabs.com'}" data-tenant-id="${params.tenantId}" data-guest-table="${params.tableLabel}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>${params.businessName}</span>
        <span class="pill pill-gold">TABLE ${params.tableLabel}</span>
      </div>
      <span class="pill pill-emerald">PAY-FIRST INSTANT SERVICE</span>
    </header>

    <main id="main-content">
      <h1>Order Directly to Table ${params.tableLabel}</h1>
      <p class="muted">Pay securely via M-Pesa STK Push, Visa / Mastercard (Stripe), or PayPal. Your order dispatches immediately to the bar &amp; kitchen once verified.</p>

      ${
        safeCheckoutHref
          ? safeHtml`<div class="status-banner"><a class="btn btn-primary" href="${safeCheckoutHref}" rel="noopener noreferrer">Continue to Verified Card / PayPal Checkout</a></div>`
          : safeHtml``
      }

      <section class="card" aria-labelledby="guest-menu-heading">
        <h2 id="guest-menu-heading">Live Menu</h2>
        ${
          availableItems.length === 0
            ? safeHtml`<p class="muted">Menu is refreshing — please ask your host or message our WhatsApp Concierge.</p>`
            : safeHtml`
          <form id="guest-qr-order-form" novalidate>
            <div class="grid-cards">
              <div class="field">
                <label for="guest-item-select">Select Item</label>
                <select id="guest-item-select" name="catalogItemId">
                  ${joinSafeHtml(
                    availableItems.map(
                      (i) =>
                        safeHtml`<option value="${i.id}">${i.name} — KES ${i.priceKes.toLocaleString('en-US')}</option>`
                    )
                  )}
                </select>
              </div>
              <div class="field">
                <label for="guest-qty-input">Quantity</label>
                <input id="guest-qty-input" name="quantity" type="number" min="1" max="20" value="1" />
              </div>
              <div class="field">
                <label for="guest-name-input">Your Name</label>
                <input id="guest-name-input" name="guestName" type="text" required placeholder="Alex Kamau" />
              </div>
              <div class="field">
                <label for="guest-phone-input">Phone Number (M-Pesa &amp; VIP Loyalty Points)</label>
                <input id="guest-phone-input" name="customerPhone" type="tel" placeholder="0712 345 678" />
              </div>
              <div class="field">
                <label for="guest-rail-select">Payment Method</label>
                <select id="guest-rail-select" name="paymentMethod">
                  <option value="mpesa_stk">M-Pesa Instant Prompt (KES)</option>
                  <option value="stripe_card">Visa / Mastercard (Stripe)</option>
                  <option value="paypal_order">PayPal Express</option>
                </select>
              </div>
              <div class="field">
                <label for="guest-currency-select">Currency</label>
                <select id="guest-currency-select" name="currency">
                  <option value="KES">KES</option>
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                </select>
              </div>
            </div>
            <button type="submit" class="btn btn-primary">Pay &amp; Dispatch to Table ${params.tableLabel}</button>
          </form>`
        }
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
