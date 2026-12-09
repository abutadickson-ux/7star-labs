import {
  OfflineMutationQueue,
  SevenStarApiClient,
  sanitizeSafeUrl,
  type KeyValueStorageAdapter,
} from '@7star/ui';

function createMemoryOrBrowserQueueStorage(): KeyValueStorageAdapter {
  const fallback = new Map<string, string>();
  return {
    getItem(key: string) {
      try {
        return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : (fallback.get(key) ?? null);
      } catch {
        return fallback.get(key) ?? null;
      }
    },
    setItem(key: string, value: string) {
      try {
        if (typeof localStorage !== 'undefined') {
          // NOTE: Only non-sensitive idempotent KDS/POS mutation payloads are queued here — NEVER auth tokens!
          localStorage.setItem(key, value);
          return;
        }
      } catch {}
      fallback.set(key, value);
    },
  };
}

export function mountHospitalityPwaInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const tenantId = document.body?.getAttribute('data-tenant-id') || '';
  const tenantSlug = document.body?.getAttribute('data-tenant-slug') || '';

  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const offlineQueue = new OfflineMutationQueue({
    storage: createMemoryOrBrowserQueueStorage(),
  });

  const banner = document.getElementById('pwa-status-banner');
  const offlinePill = document.getElementById('pwa-offline-pill');
  const setStatus = (msg: string) => {
    if (banner) banner.textContent = msg;
  };
  const refreshOfflineBadge = () => {
    const count = offlineQueue.listPending().length;
    if (offlinePill) {
      offlinePill.textContent = count > 0 ? `OFFLINE QUEUE: ${count}` : 'LIVE SYNC';
    }
  };

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      void offlineQueue.flushInFifoOrder(client).then((res) => {
        refreshOfflineBadge();
        if (res.syncedCount > 0) {
          setStatus(`Reconnected: synced ${res.syncedCount} queued floor actions in FIFO order.`);
        }
      });
    });
  }

  let mfaChallengeToken: string | null = null;
  const loginForm = document.getElementById('pwa-staff-login-form') as HTMLFormElement | null;
  if (loginForm) {
    loginForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(loginForm);
      const code = String(fd.get('totpCode') ?? '').trim();
      try {
        if (mfaChallengeToken && code) {
          const verified = await client.requestJson<{ accessToken: string; refreshToken: string }>({
            method: 'POST',
            path: '/v1/auth/2fa/verify-login',
            body: { mfaChallengeToken, code },
          });
          mfaChallengeToken = null;
          client.setSessionTokens(verified);
          setStatus('2FA verified. Venue floor session unlocked.');
          return;
        }

        const res = await client.requestJson<
          | { mfaRequired: true; mfaChallengeToken: string }
          | { mfaRequired: false; accessToken: string; refreshToken: string }
        >({
          method: 'POST',
          path: '/v1/auth/login',
          body: {
            tenantSlug,
            username: String(fd.get('username') ?? ''),
            password: String(fd.get('password') ?? ''),
            deviceLabel: 'Hospitality Staff PWA',
          },
        });

        if (res.mfaRequired) {
          mfaChallengeToken = res.mfaChallengeToken;
          setStatus('Enter your 6-digit Authenticator code to unlock floor controls.');
          return;
        }
        client.setSessionTokens(res);
        setStatus('Signed in (zero-LocalStorage memory JWT active).');
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    });
  }

  // Delegate KDS ticket advance clicks with automatic offline FIFO queue fallback
  document.addEventListener('click', async (ev) => {
    const target = (ev.target as HTMLElement | null)?.closest('[data-kds-advance]') as HTMLElement | null;
    if (!target || !tenantId) return;
    const ticketId = target.getAttribute('data-kds-advance') ?? '';
    const nextStatus = target.getAttribute('data-kds-next') ?? 'preparing';
    const path = `/v1/venues/${encodeURIComponent(tenantId)}/kds/tickets/${encodeURIComponent(ticketId)}`;

    try {
      await client.requestJson({
        method: 'PATCH',
        path,
        body: { nextStatus },
      });
      setStatus(`KDS ticket ${ticketId} advanced to ${nextStatus}.`);
    } catch {
      offlineQueue.enqueue({
        tenantId,
        kind: 'kds_advance_ticket',
        method: 'PATCH',
        path,
        payload: { nextStatus },
      });
      refreshOfflineBadge();
      setStatus(`Network drop detected: queued KDS transition (${nextStatus}) safely in FIFO offline queue.`);
    }
  });

  const syncBtn = document.getElementById('pwa-sync-offline-btn');
  if (syncBtn) {
    syncBtn.addEventListener('click', async () => {
      const res = await offlineQueue.flushInFifoOrder(client);
      refreshOfflineBadge();
      setStatus(`Offline sync complete: ${res.syncedCount} synced, ${res.remainingCount} remaining.`);
    });
  }

  const posForm = document.getElementById('pwa-pos-checkout-form') as HTMLFormElement | null;
  if (posForm && tenantId) {
    posForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(posForm);
      const idem = `pos_${crypto.randomUUID()}`;
      const paymentMethod = String(fd.get('paymentMethod') ?? 'mpesa_stk');
      const currency = String(fd.get('currency') ?? 'KES');

      try {
        const ordRes = await client.requestJson<{
          order: { orderId: string; orderRef: string; totalKes: number };
        }>({
          method: 'POST',
          path: `/v1/venues/${encodeURIComponent(tenantId)}/orders`,
          body: {
            idempotencyKey: idem,
            tableLabel: String(fd.get('tableLabel') ?? 'T1'),
            guestName: String(fd.get('guestName') ?? 'Walk-In Guest'),
            guestPhone: String(fd.get('customerPhone') ?? '') || undefined,
            items: [
              {
                catalogItemId: String(fd.get('catalogItemId') ?? ''),
                quantity: Number(fd.get('quantity') ?? 1),
              },
            ],
          },
        });

        if (paymentMethod === 'visa_card_pdq' || paymentMethod === 'cash') {
          await client.requestJson({
            method: 'POST',
            path: `/v1/venues/${encodeURIComponent(tenantId)}/orders/${encodeURIComponent(ordRes.order.orderId)}/settle-counter`,
            body: {
              idempotencyKey: `settle_${idem}`,
              paymentMethod,
              paidAmountKes: ordRes.order.totalKes,
              providerReceipt: String(fd.get('providerReceipt') ?? `POS-${Date.now()}`),
            },
          });
          setStatus(`Order ${ordRes.order.orderRef} settled via ${paymentMethod} and dispatched to FIFO KDS.`);
          return;
        }

        const coRes = await client.requestJson<{
          checkout: { checkoutUrl: string | null; customerMessage: string };
        }>({
          method: 'POST',
          path: `/v1/venues/${encodeURIComponent(tenantId)}/orders/${encodeURIComponent(ordRes.order.orderId)}/checkout`,
          body: {
            paymentMethod,
            currency,
            customerPhone: String(fd.get('customerPhone') ?? '') || undefined,
          },
        });

        if (coRes.checkout.checkoutUrl) {
          const safeUrl = sanitizeSafeUrl(coRes.checkout.checkoutUrl, '');
          if (safeUrl) {
            window.location.assign(safeUrl);
            return;
          }
        }
        setStatus(coRes.checkout.customerMessage);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Order checkout failed.');
      }
    });
  }
}

mountHospitalityPwaInteractive();
