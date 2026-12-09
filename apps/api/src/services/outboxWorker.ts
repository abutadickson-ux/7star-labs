import { type AuthPrincipal, type TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { hmacSha256Hex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

const MAX_OUTBOX_ATTEMPTS = 5;
const BACKOFF_SECONDS = [30, 120, 600, 1800, 7200] as const;
const OUTBOX_LEASE_MS = 120_000;

interface OutboxPendingRow {
  id: string;
  tenant_id: string;
  event_type: string;
  aggregate_id: string;
  payload_json: string;
  attempts: number;
  next_attempt_at: string;
  created_at: string;
  tenant_slug: string;
  business_name: string;
  custom_hostname: string | null;
  outbox_webhook_url: string;
  whatsapp_webhook_secret: string;
}

export interface OutboxBatchSummary {
  processed: number;
  delivered: number;
  retried: number;
  deadLettered: number;
  skippedUnconfigured: number;
  skippedClaimed: number;
}

export async function processDueOutboxEvents(
  env: AppEnv,
  options?: {
    tenantId?: TenantId;
    limit?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<OutboxBatchSummary> {
  const limit = Math.min(Math.max(options?.limit ?? 25, 1), 100);
  const nowIso = new Date().toISOString();
  const fetchFn = options?.fetchImpl ?? fetch;

  const query = options?.tenantId
    ? env.DB.prepare(
        `SELECT o.id, o.tenant_id, o.event_type, o.aggregate_id, o.payload_json, o.attempts, o.next_attempt_at, o.created_at,
                t.slug AS tenant_slug, t.business_name, t.custom_hostname, t.outbox_webhook_url, t.whatsapp_webhook_secret
         FROM outbox_events o
         JOIN tenants t ON t.id = o.tenant_id
         WHERE o.tenant_id = ? AND o.status = 'pending' AND o.next_attempt_at <= ?
         ORDER BY o.created_at ASC
         LIMIT ?`
      ).bind(options.tenantId, nowIso, limit)
    : env.DB.prepare(
        `SELECT o.id, o.tenant_id, o.event_type, o.aggregate_id, o.payload_json, o.attempts, o.next_attempt_at, o.created_at,
                t.slug AS tenant_slug, t.business_name, t.custom_hostname, t.outbox_webhook_url, t.whatsapp_webhook_secret
         FROM outbox_events o
         JOIN tenants t ON t.id = o.tenant_id
         WHERE o.status = 'pending' AND o.next_attempt_at <= ? AND (t.status = 'active' OR o.event_type IN ('tenant.status_updated', 'tenant.quota_updated'))
         ORDER BY o.created_at ASC
         LIMIT ?`
      ).bind(nowIso, limit);

  const due = await query.all<OutboxPendingRow>();
  const summary: OutboxBatchSummary = {
    processed: 0,
    delivered: 0,
    retried: 0,
    deadLettered: 0,
    skippedUnconfigured: 0,
    skippedClaimed: 0,
  };

  const signingSecret = env.INTERNAL_WEBHOOK_SECRET || env.JWT_SIGNING_SECRET;

  for (const row of due.results) {
    // Atomic CAS lease bump on next_attempt_at so overlapping crons cannot double-deliver an outbox event
    const leaseUntilIso = new Date(Date.now() + OUTBOX_LEASE_MS).toISOString();
    const claim = await env.DB.prepare(
      `UPDATE outbox_events
       SET next_attempt_at = ?
       WHERE id = ? AND tenant_id = ? AND status = 'pending' AND next_attempt_at = ?`
    )
      .bind(leaseUntilIso, row.id, row.tenant_id, row.next_attempt_at)
      .run();

    if ((claim.meta?.changes ?? 0) !== 1) {
      summary.skippedClaimed++;
      continue;
    }

    summary.processed++;
    const nextAttempt = row.attempts + 1;
    const targetUrl = (row.outbox_webhook_url || env.OUTBOX_WEBHOOK_URL || '').trim();
    const deliveryLogId = `odl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    const attemptNow = new Date().toISOString();

    if (!targetUrl) {
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE outbox_events
           SET status = 'delivered', attempts = ?, last_error = 'Delivered internally (no external webhook configured)', delivered_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(nextAttempt, attemptNow, row.id, row.tenant_id),
        env.DB.prepare(
          `INSERT INTO outbox_delivery_log (id, outbox_event_id, tenant_id, attempt_number, connector, target_url, http_status, latency_ms, outcome, error_message, created_at)
           VALUES (?, ?, ?, ?, 'internal_noop', '', NULL, 0, 'skipped_unconfigured', '', ?)`
        ).bind(deliveryLogId, row.id, row.tenant_id, nextAttempt, attemptNow),
      ]);
      summary.skippedUnconfigured++;
      continue;
    }

    const envelope = JSON.stringify({
      eventId: row.id,
      eventType: row.event_type,
      aggregateId: row.aggregate_id,
      tenantId: row.tenant_id,
      tenantSlug: row.tenant_slug,
      clientHostname: row.custom_hostname,
      createdAt: row.created_at,
      payload: JSON.parse(row.payload_json),
    });

    const signature = await hmacSha256Hex(signingSecret, envelope);
    const webhookToken = (row.whatsapp_webhook_secret ?? '').trim();
    const platformSyncToken = (env.PLATFORM_SYNC_TOKEN ?? '').trim();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-7Star-Event-Id': row.id,
      'X-7Star-Event-Type': row.event_type,
      'X-7Star-Tenant': row.tenant_slug,
      'X-7Star-Signature': `sha256=${signature}`,
    };
    if (webhookToken) {
      headers['X-Webhook-Token'] = webhookToken;
    }
    if (platformSyncToken) {
      headers['X-7Star-Platform-Token'] = platformSyncToken;
    }

    const started = Date.now();
    let httpStatus: number | null = null;
    let errMsg = '';
    let succeeded = false;

    try {
      const res = await fetchFn(targetUrl, {
        method: 'POST',
        headers,
        body: envelope,
        signal: AbortSignal.timeout(8000),
      });
      httpStatus = res.status;
      if (res.ok) {
        succeeded = true;
      } else {
        const snippet = (await res.text().catch(() => '')).slice(0, 200);
        errMsg = `HTTP ${res.status}: ${snippet || 'Non-2xx webhook response'}`;
      }
    } catch (err) {
      errMsg = err instanceof Error ? err.message.slice(0, 220) : 'Network dispatch failure';
    }

    const latencyMs = Math.max(0, Date.now() - started);

    if (succeeded) {
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE outbox_events
           SET status = 'delivered', attempts = ?, last_error = '', delivered_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(nextAttempt, attemptNow, row.id, row.tenant_id),
        env.DB.prepare(
          `INSERT INTO outbox_delivery_log (id, outbox_event_id, tenant_id, attempt_number, connector, target_url, http_status, latency_ms, outcome, error_message, created_at)
           VALUES (?, ?, ?, ?, 'signed_webhook', ?, ?, ?, 'delivered', '', ?)`
        ).bind(deliveryLogId, row.id, row.tenant_id, nextAttempt, targetUrl, httpStatus, latencyMs, attemptNow),
      ]);
      summary.delivered++;
    } else if (nextAttempt >= MAX_OUTBOX_ATTEMPTS) {
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE outbox_events
           SET status = 'dead_letter', attempts = ?, last_error = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(nextAttempt, errMsg, row.id, row.tenant_id),
        env.DB.prepare(
          `INSERT INTO outbox_delivery_log (id, outbox_event_id, tenant_id, attempt_number, connector, target_url, http_status, latency_ms, outcome, error_message, created_at)
           VALUES (?, ?, ?, ?, 'signed_webhook', ?, ?, ?, 'dead_letter', ?, ?)`
        ).bind(deliveryLogId, row.id, row.tenant_id, nextAttempt, targetUrl, httpStatus, latencyMs, errMsg, attemptNow),
      ]);
      summary.deadLettered++;
    } else {
      const delaySec = BACKOFF_SECONDS[Math.min(nextAttempt - 1, BACKOFF_SECONDS.length - 1)] ?? 300;
      const nextRetryAt = new Date(Date.now() + delaySec * 1000).toISOString();
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE outbox_events
           SET status = 'pending', attempts = ?, next_attempt_at = ?, last_error = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(nextAttempt, nextRetryAt, errMsg, row.id, row.tenant_id),
        env.DB.prepare(
          `INSERT INTO outbox_delivery_log (id, outbox_event_id, tenant_id, attempt_number, connector, target_url, http_status, latency_ms, outcome, error_message, created_at)
           VALUES (?, ?, ?, ?, 'signed_webhook', ?, ?, ?, 'retry_scheduled', ?, ?)`
        ).bind(deliveryLogId, row.id, row.tenant_id, nextAttempt, targetUrl, httpStatus, latencyMs, errMsg, attemptNow),
      ]);
      summary.retried++;
    }
  }

  logEvent('info', 'outbox_batch_processed', { ...summary, tenantId: options?.tenantId ?? 'all' });
  return summary;
}

export async function retryOutboxEvent(
  env: AppEnv,
  principal: AuthPrincipal,
  eventId: string,
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, status, event_type FROM outbox_events WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(eventId, principal.tenantId)
    .first<{ id: string; status: string; event_type: string }>();

  if (!existing) {
    throw new AppError(404, 'OUTBOX_EVENT_NOT_FOUND', 'Outbox event was not found for this venue.');
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE outbox_events
       SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = '', delivered_at = NULL
       WHERE id = ? AND tenant_id = ?`
    ).bind(nowIso, eventId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'outbox.event_requeued',
      resourceType: 'outbox_event',
      resourceId: eventId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { previousStatus: existing.status, eventType: existing.event_type },
    }),
  ]);

  return { id: eventId, status: 'pending' as const, requeuedAt: nowIso };
}

export async function listOutboxDeliveries(env: AppEnv, tenantId: TenantId, limit = 60) {
  const res = await env.DB.prepare(
    `SELECT * FROM outbox_delivery_log WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`
  )
    .bind(tenantId, Math.min(Math.max(limit, 1), 150))
    .all();
  return res.results;
}
