import {
  asTenantId,
  isReservedPlatformHostname,
  isValidClientHostname,
  sanitizeHostnameInput,
  type AuthPrincipal,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { verifyShiftCloseChain } from './shiftReportService.ts';

export async function provisionTenantClientSubdomain(
  env: AppEnv,
  principal: AuthPrincipal,
  targetTenantId: string,
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname, domain_status, status
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(targetTenantId)
    .first<{
      id: string;
      slug: string;
      business_name: string;
      custom_hostname: string | null;
      domain_status: string;
      status: string;
    }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue tenant not found.');
  }
  if (!tenant.custom_hostname) {
    throw new AppError(422, 'MISSING_HOSTNAME', 'Assign a client customHostname before provisioning DNS/TLS.');
  }

  const hostname = sanitizeHostnameInput(tenant.custom_hostname);
  if (isReservedPlatformHostname(hostname)) {
    throw new AppError(
      422,
      'RESERVED_HOSTNAME',
      `Hostname '${hostname}' is reserved for 7Star Labs platform infrastructure and can NEVER be provisioned for a client venue.`
    );
  }
  if (!isValidClientHostname(hostname)) {
    throw new AppError(422, 'INVALID_HOSTNAME', `Client hostname '${hostname}' is invalid.`);
  }

  const cfToken = env.CLOUDFLARE_API_TOKEN?.trim();
  const cfAcc = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfZone = env.CLOUDFLARE_ZONE_ID?.trim();
  const workerService = env.CLOUDFLARE_WORKER_SERVICE?.trim() || '7star-os-api';
  const fetchFn = options?.fetchImpl ?? fetch;

  if (!cfToken || !cfAcc || !cfZone) {
    return {
      mode: 'manual_required' as const,
      tenantId: tenant.id,
      slug: tenant.slug,
      hostname,
      domainStatus: tenant.domain_status,
      requiredSecrets: [
        ...(!cfToken ? ['CLOUDFLARE_API_TOKEN'] : []),
        ...(!cfAcc ? ['CLOUDFLARE_ACCOUNT_ID'] : []),
        ...(!cfZone ? ['CLOUDFLARE_ZONE_ID'] : []),
      ],
      instructions: `Attach '${hostname}' as a Custom Domain on Cloudflare Worker '${workerService}' (or bind CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_ZONE_ID for 1-click automated provisioning).`,
    };
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(`UPDATE tenants SET domain_status = 'provisioning', updated_at = ? WHERE id = ?`)
    .bind(nowIso, tenant.id)
    .run();

  try {
    const res = await fetchFn(`https://api.cloudflare.com/client/v4/accounts/${cfAcc}/workers/domains`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${cfToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        hostname,
        service: workerService,
        environment: 'production',
        zone_id: cfZone,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      result?: { id?: string; hostname?: string };
      errors?: Array<{ message?: string }>;
    };

    if (!res.ok || !data.success) {
      const errMsg = data.errors?.[0]?.message || `Cloudflare API returned HTTP ${res.status}`;
      await env.DB.prepare(`UPDATE tenants SET domain_status = 'failed', updated_at = ? WHERE id = ?`)
        .bind(new Date().toISOString(), tenant.id)
        .run();
      throw new AppError(502, 'CLOUDFLARE_PROVISION_FAILED', `Failed to attach '${hostname}': ${errMsg}`);
    }

    const doneIso = new Date().toISOString();
    const tid = asTenantId(tenant.id);
    await env.DB.batch([
      env.DB.prepare(`UPDATE tenants SET domain_status = 'active', updated_at = ? WHERE id = ?`).bind(doneIso, tenant.id),
      buildAuditStatement(env.DB, {
        tenantId: tid,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'tenant.subdomain_provisioned',
        resourceType: 'tenant',
        resourceId: tenant.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { hostname, workerService, cloudflareDomainId: data.result?.id ?? null },
      }),
      buildOutboxStatement(env.DB, {
        tenantId: tid,
        eventType: 'tenant.subdomain_provisioned',
        aggregateId: tenant.id,
        payload: {
          tenantId: tenant.id,
          slug: tenant.slug,
          hostname,
          portalUrl: `https://${hostname}`,
        },
      }),
    ]);

    return {
      mode: 'provisioned' as const,
      tenantId: tenant.id,
      slug: tenant.slug,
      hostname,
      portalUrl: `https://${hostname}`,
      domainStatus: 'active',
      cloudflareDomainId: data.result?.id ?? null,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    await env.DB.prepare(`UPDATE tenants SET domain_status = 'failed', updated_at = ? WHERE id = ?`)
      .bind(new Date().toISOString(), tenant.id)
      .run();
    throw new AppError(
      502,
      'CLOUDFLARE_PROVISION_ERROR',
      err instanceof Error ? err.message : 'Unexpected network error while provisioning client subdomain.'
    );
  }
}

/**
 * Lightweight real-time operational pulse for Kitchen/Bar KDS SLA alerts, low-stock Auto-86 alerts,
 * upcoming VIP reservations, and live shift counters.
 */
export async function getOpsPulse(env: AppEnv, tenantId: TenantId) {
  const nowMs = Date.now();
  const todayNairobi = new Date(nowMs + 3 * 3600 * 1000).toISOString().slice(0, 10);

  const [activeTicketsRes, lowStockRes, todayResRes, outboxPendingRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, order_ref, station, table_label, items_summary, status, fifo_seq, created_at
       FROM station_tickets
       WHERE tenant_id = ? AND status IN ('open', 'preparing')
       ORDER BY fifo_seq ASC
       LIMIT 100`
    )
      .bind(tenantId)
      .all<{
        id: string;
        order_ref: string;
        station: string;
        table_label: string;
        items_summary: string;
        status: string;
        fifo_seq: number;
        created_at: string;
      }>(),
    env.DB.prepare(
      `SELECT id, sku, name, station, stock_qty, low_stock_threshold, available
       FROM menu_items
       WHERE tenant_id = ? AND stock_qty IS NOT NULL AND stock_qty <= low_stock_threshold
       ORDER BY stock_qty ASC, name ASC
       LIMIT 30`
    )
      .bind(tenantId)
      .all<{
        id: string;
        sku: string;
        name: string;
        station: string;
        stock_qty: number;
        low_stock_threshold: number;
        available: number;
      }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS count
       FROM reservations
       WHERE tenant_id = ? AND reservation_date = ? AND status IN ('pending', 'confirmed', 'seated')`
    )
      .bind(tenantId, todayNairobi)
      .first<{ count: number }>(),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'dead_letter' THEN 1 ELSE 0 END) AS dead_letter
       FROM outbox_events
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ pending: number | null; dead_letter: number | null }>(),
  ]);

  let breachCount = 0;
  let warnCount = 0;
  const ticketsWithSla = activeTicketsRes.results.map((t) => {
    const createdMs = Date.parse(t.created_at);
    const ageSeconds = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 1000)) : 0;
    const slaState = ageSeconds >= 900 ? 'breach' : ageSeconds >= 480 ? 'warn' : 'ok';
    if (slaState === 'breach') breachCount++;
    else if (slaState === 'warn') warnCount++;
    return { ...t, ageSeconds, slaState };
  });

  return {
    serverTime: new Date(nowMs).toISOString(),
    kds: {
      activeCount: ticketsWithSla.length,
      slaWarnCount: warnCount,
      slaBreachCount: breachCount,
      tickets: ticketsWithSla,
    },
    inventoryAlerts: {
      lowStockCount: lowStockRes.results.filter((i) => i.stock_qty > 0).length,
      auto86Count: lowStockRes.results.filter((i) => i.stock_qty === 0 || i.available === 0).length,
      items: lowStockRes.results,
    },
    reservationsTodayActive: Number(todayResRes?.count ?? 0),
    outbox: {
      pending: Number(outboxPendingRes?.pending ?? 0),
      deadLetter: Number(outboxPendingRes?.dead_letter ?? 0),
    },
  };
}

/**
 * Executive Owner Analytics: 24h channel mix, station SLA performance, door fraud ratio,
 * VIP growth, inventory risks, and tamper-evident Z-Report hash chain verification.
 */
export async function getExecutiveAnalytics(env: AppEnv, tenantId: TenantId) {
  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [pulse, chain, channelMix, topItems, doorStats, slaStats, reservationCounts] = await Promise.all([
    getOpsPulse(env, tenantId),
    verifyShiftCloseChain(env, tenantId),
    env.DB.prepare(
      `SELECT entry_type, COUNT(*) AS tx_count, COALESCE(SUM(amount_kes), 0) AS total_kes
       FROM payment_ledger
       WHERE tenant_id = ? AND direction = 'credit' AND created_at >= ?
       GROUP BY entry_type
       ORDER BY total_kes DESC`
    )
      .bind(tenantId, since24h)
      .all<{ entry_type: string; tx_count: number; total_kes: number }>(),
    env.DB.prepare(
      `SELECT oi.item_name, oi.station, SUM(oi.quantity) AS units, SUM(oi.line_total_kes) AS revenue_kes
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE oi.tenant_id = ? AND o.status IN ('paid', 'preparing', 'dispatched') AND o.created_at >= ?
       GROUP BY oi.item_name, oi.station
       ORDER BY revenue_kes DESC
       LIMIT 10`
    )
      .bind(tenantId, since24h)
      .all<{ item_name: string; station: string; units: number; revenue_kes: number }>(),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN admitted = 1 THEN 1 ELSE 0 END) AS admitted,
         SUM(CASE WHEN admitted = 0 THEN 1 ELSE 0 END) AS rejected
       FROM door_scans
       WHERE tenant_id = ? AND scanned_at >= ?`
    )
      .bind(tenantId, since24h)
      .first<{ admitted: number | null; rejected: number | null }>(),
    env.DB.prepare(
      `SELECT station,
              COUNT(*) AS dispatched_count,
              ROUND(AVG((julianday(dispatched_at) - julianday(created_at)) * 86400.0)) AS avg_seconds
       FROM station_tickets
       WHERE tenant_id = ? AND status = 'dispatched' AND dispatched_at IS NOT NULL AND created_at >= ?
       GROUP BY station`
    )
      .bind(tenantId, since24h)
      .all<{ station: string; dispatched_count: number; avg_seconds: number }>(),
    env.DB.prepare(
      `SELECT status, COUNT(*) AS count
       FROM reservations
       WHERE tenant_id = ?
       GROUP BY status`
    )
      .bind(tenantId)
      .all<{ status: string; count: number }>(),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    window: 'last_24h',
    revenueByChannel: channelMix.results,
    topSellingItems: topItems.results,
    doorSecurity24h: {
      admitted: Number(doorStats?.admitted ?? 0),
      rejectedFraudOrInvalid: Number(doorStats?.rejected ?? 0),
    },
    stationSla24h: slaStats.results,
    reservationPipeline: reservationCounts.results,
    zReportIntegrityChain: chain,
    livePulse: pulse,
  };
}
