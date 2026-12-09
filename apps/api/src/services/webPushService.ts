import {
  asTenantId,
  hasPermission,
  type AuthPrincipal,
  type StaffRole,
  type StationType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import {
  sendWebPushNotification,
  validatePushEndpoint,
  validatePushKeys,
  type VapidConfig,
} from '../lib/webPush.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

export interface StaffPushSubscriptionRow {
  id: string;
  tenant_id: string;
  staff_id: string;
  endpoint: string;
  endpoint_hash: string;
  p256dh: string;
  auth: string;
  device_label: string;
  user_agent: string;
  notify_kds: number;
  notify_inbox: number;
  notify_vip: number;
  station_filter: StationType | null;
  is_active: number;
  failure_count: number;
  last_success_at: string | null;
  last_error: string;
  created_at: string;
  updated_at: string;
}

interface TargetSubscriptionRow extends StaffPushSubscriptionRow {
  staff_role: StaffRole;
  staff_station_scope: StationType | null;
  staff_name: string;
}

export function getVapidConfig(env: AppEnv): VapidConfig | null {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? '').trim();
  if (!publicKey || !privateKey) return null;
  return {
    publicKey,
    privateKey,
    subject: (env.VAPID_SUBJECT ?? 'mailto:ops@7starlabs.com').trim() || 'mailto:ops@7starlabs.com',
  };
}

function getRolePushCapabilities(principal: Pick<AuthPrincipal, 'role' | 'stationScope'>) {
  const canKds = hasPermission(principal.role, 'stations:read');
  const canInbox = hasPermission(principal.role, 'inbox:read');
  const canVip = hasPermission(principal.role, 'reservations:read');
  const lockedStation = principal.stationScope ?? null;
  return { canKds, canInbox, canVip, lockedStation };
}

export async function getPushConfigForStaff(env: AppEnv, principal: AuthPrincipal) {
  const vapid = getVapidConfig(env);
  const caps = getRolePushCapabilities(principal);
  const canViewAllTenantDeliveries = hasPermission(principal.role, 'staff:manage');

  const [subsRes, deliveriesRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, staff_id, endpoint, device_label, notify_kds, notify_inbox, notify_vip,
              station_filter, is_active, failure_count, last_success_at, last_error, created_at, updated_at
       FROM staff_push_subscriptions
       WHERE tenant_id = ? AND staff_id = ?
       ORDER BY updated_at DESC
       LIMIT 20`
    )
      .bind(principal.tenantId, principal.staffId)
      .all(),
    canViewAllTenantDeliveries
      ? env.DB.prepare(
          `SELECT id, subscription_id, staff_id, event_type, title, body, http_status, status, error_message, created_at
           FROM staff_push_deliveries
           WHERE tenant_id = ?
           ORDER BY created_at DESC
           LIMIT 25`
        )
          .bind(principal.tenantId)
          .all()
      : env.DB.prepare(
          `SELECT id, subscription_id, staff_id, event_type, title, body, http_status, status, error_message, created_at
           FROM staff_push_deliveries
           WHERE tenant_id = ? AND staff_id = ?
           ORDER BY created_at DESC
           LIMIT 20`
        )
          .bind(principal.tenantId, principal.staffId)
          .all(),
  ]);

  return {
    configured: Boolean(vapid),
    vapidPublicKey: vapid?.publicKey ?? null,
    subject: vapid?.subject ?? 'mailto:ops@7starlabs.com',
    capabilities: caps,
    subscriptions: subsRes.results,
    recentDeliveries: deliveriesRes.results,
  };
}

export async function upsertStaffPushSubscription(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    deviceLabel?: string;
    notifyKds?: boolean;
    notifyInbox?: boolean;
    notifyVip?: boolean;
    stationFilter?: StationType | null;
  },
  userAgent: string,
  meta: RequestMeta
) {
  const endpointUrl = validatePushEndpoint(input.endpoint);
  validatePushKeys(input.keys.p256dh, input.keys.auth);

  const caps = getRolePushCapabilities(principal);
  const notifyKds = caps.canKds && (input.notifyKds ?? true) ? 1 : 0;
  const notifyInbox = caps.canInbox && (input.notifyInbox ?? true) ? 1 : 0;
  const notifyVip = caps.canVip && (input.notifyVip ?? true) ? 1 : 0;
  const effectiveStationFilter: StationType | null = caps.lockedStation
    ? caps.lockedStation
    : (input.stationFilter ?? null);

  const cleanEndpoint = endpointUrl.toString();
  const endpointHash = await sha256Hex(cleanEndpoint);
  const nowIso = new Date().toISOString();
  const deviceLabel = (input.deviceLabel || userAgent.slice(0, 64) || 'Staff Device').trim().slice(0, 100);

  const existing = await env.DB.prepare(
    `SELECT id FROM staff_push_subscriptions WHERE tenant_id = ? AND endpoint_hash = ? LIMIT 1`
  )
    .bind(principal.tenantId, endpointHash)
    .first<{ id: string }>();

  const subId = existing?.id ?? `psub_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;

  if (existing) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE staff_push_subscriptions
         SET staff_id = ?, endpoint = ?, p256dh = ?, auth = ?, device_label = ?, user_agent = ?,
             notify_kds = ?, notify_inbox = ?, notify_vip = ?, station_filter = ?,
             is_active = 1, failure_count = 0, last_error = '', updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(
        principal.staffId,
        cleanEndpoint,
        input.keys.p256dh.trim(),
        input.keys.auth.trim(),
        deviceLabel,
        userAgent.slice(0, 200),
        notifyKds,
        notifyInbox,
        notifyVip,
        effectiveStationFilter,
        nowIso,
        subId,
        principal.tenantId
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'push.subscription_updated',
        resourceType: 'push_subscription',
        resourceId: subId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { deviceLabel, notifyKds, notifyInbox, notifyVip, stationFilter: effectiveStationFilter },
      }),
    ]);
  } else {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO staff_push_subscriptions (
           id, tenant_id, staff_id, endpoint, endpoint_hash, p256dh, auth, device_label, user_agent,
           notify_kds, notify_inbox, notify_vip, station_filter, is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).bind(
        subId,
        principal.tenantId,
        principal.staffId,
        cleanEndpoint,
        endpointHash,
        input.keys.p256dh.trim(),
        input.keys.auth.trim(),
        deviceLabel,
        userAgent.slice(0, 200),
        notifyKds,
        notifyInbox,
        notifyVip,
        effectiveStationFilter,
        nowIso,
        nowIso
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'push.subscription_created',
        resourceType: 'push_subscription',
        resourceId: subId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { deviceLabel, notifyKds, notifyInbox, notifyVip, stationFilter: effectiveStationFilter },
      }),
    ]);
  }

  return {
    id: subId,
    deviceLabel,
    notifyKds: Boolean(notifyKds),
    notifyInbox: Boolean(notifyInbox),
    notifyVip: Boolean(notifyVip),
    stationFilter: effectiveStationFilter,
    isActive: true,
    vapidConfigured: Boolean(getVapidConfig(env)),
  };
}

export async function updateStaffPushSubscription(
  env: AppEnv,
  principal: AuthPrincipal,
  subscriptionId: string,
  input: {
    deviceLabel?: string;
    notifyKds?: boolean;
    notifyInbox?: boolean;
    notifyVip?: boolean;
    stationFilter?: StationType | null;
    isActive?: boolean;
  },
  meta: RequestMeta
) {
  const canManageAll = hasPermission(principal.role, 'staff:manage');
  const existing = await env.DB.prepare(
    `SELECT * FROM staff_push_subscriptions WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(subscriptionId, principal.tenantId)
    .first<StaffPushSubscriptionRow>();

  if (!existing) {
    throw new AppError(404, 'PUSH_SUBSCRIPTION_NOT_FOUND', 'Push subscription was not found.');
  }
  if (!canManageAll && existing.staff_id !== principal.staffId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only modify your own device alert preferences.');
  }

  const caps = getRolePushCapabilities(principal);
  const nextKds = input.notifyKds !== undefined ? (caps.canKds && input.notifyKds ? 1 : 0) : existing.notify_kds;
  const nextInbox = input.notifyInbox !== undefined ? (caps.canInbox && input.notifyInbox ? 1 : 0) : existing.notify_inbox;
  const nextVip = input.notifyVip !== undefined ? (caps.canVip && input.notifyVip ? 1 : 0) : existing.notify_vip;
  const nextStation =
    caps.lockedStation
      ? caps.lockedStation
      : input.stationFilter !== undefined
        ? input.stationFilter
        : existing.station_filter;
  const nextLabel = input.deviceLabel !== undefined ? input.deviceLabel.trim().slice(0, 100) : existing.device_label;
  const nextActive = input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE staff_push_subscriptions
       SET device_label = ?, notify_kds = ?, notify_inbox = ?, notify_vip = ?,
           station_filter = ?, is_active = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextLabel, nextKds, nextInbox, nextVip, nextStation, nextActive, nowIso, subscriptionId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'push.subscription_prefs_updated',
      resourceType: 'push_subscription',
      resourceId: subscriptionId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { nextKds, nextInbox, nextVip, nextStation, nextActive },
    }),
  ]);

  return {
    id: subscriptionId,
    deviceLabel: nextLabel,
    notifyKds: Boolean(nextKds),
    notifyInbox: Boolean(nextInbox),
    notifyVip: Boolean(nextVip),
    stationFilter: nextStation,
    isActive: Boolean(nextActive),
  };
}

export async function deleteStaffPushSubscription(
  env: AppEnv,
  principal: AuthPrincipal,
  selector: { id?: string; endpoint?: string },
  meta: RequestMeta
) {
  const canManageAll = hasPermission(principal.role, 'staff:manage');
  let row: StaffPushSubscriptionRow | null = null;

  if (selector.id) {
    row = await env.DB.prepare(
      `SELECT * FROM staff_push_subscriptions WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(selector.id, principal.tenantId)
      .first<StaffPushSubscriptionRow>();
  } else if (selector.endpoint) {
    const hash = await sha256Hex(selector.endpoint.trim());
    row = await env.DB.prepare(
      `SELECT * FROM staff_push_subscriptions WHERE tenant_id = ? AND endpoint_hash = ? LIMIT 1`
    )
      .bind(principal.tenantId, hash)
      .first<StaffPushSubscriptionRow>();
  }

  if (!row) {
    return { removed: false };
  }
  if (!canManageAll && row.staff_id !== principal.staffId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only remove your own push device.');
  }

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM staff_push_subscriptions WHERE id = ? AND tenant_id = ?`)
      .bind(row.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'push.subscription_removed',
      resourceType: 'push_subscription',
      resourceId: row.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { deviceLabel: row.device_label },
    }),
  ]);

  return { removed: true, id: row.id };
}

async function dispatchPushBatch(params: {
  env: AppEnv;
  tenantId: TenantId;
  subscriptions: Array<Pick<StaffPushSubscriptionRow, 'id' | 'staff_id' | 'endpoint' | 'p256dh' | 'auth' | 'failure_count'>>;
  eventType: 'kds_ticket' | 'inbox_message' | 'inbox_human_takeover' | 'vip_reservation' | 'test_alert';
  payload: {
    type: string;
    title: string;
    body: string;
    tag: string;
    url: string;
    requireInteraction?: boolean;
    vibrate?: number[];
    station?: StationType;
    phone?: string;
    orderRef?: string;
  };
  ttlSeconds?: number;
  urgency?: 'normal' | 'high';
  topic?: string;
  fetchImpl?: typeof fetch;
}) {
  const vapid = getVapidConfig(params.env);
  if (params.subscriptions.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, pruned: 0, configured: Boolean(vapid), results: [] as Array<{ subscriptionId: string; status: string; httpStatus: number | null; error: string }> };
  }

  const nowIso = new Date().toISOString();
  if (!vapid) {
    const logId = `pdl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    await params.env.DB.prepare(
      `INSERT INTO staff_push_deliveries (
         id, tenant_id, subscription_id, staff_id, event_type, title, body, http_status, status, error_message, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'skipped_unconfigured', 'VAPID keys are not bound on Worker', ?)`
    )
      .bind(
        logId,
        params.tenantId,
        params.subscriptions[0]?.id ?? null,
        params.subscriptions[0]?.staff_id ?? null,
        params.eventType,
        params.payload.title.slice(0, 120),
        params.payload.body.slice(0, 260),
        nowIso
      )
      .run();

    return {
      attempted: params.subscriptions.length,
      sent: 0,
      failed: 0,
      pruned: 0,
      configured: false,
      results: params.subscriptions.map((s) => ({
        subscriptionId: s.id,
        status: 'skipped_unconfigured',
        httpStatus: null,
        error: 'VAPID keys are not configured on API Worker.',
      })),
    };
  }

  // Cap per-event fan-out at 25 devices to stay comfortably within Worker subrequest limits
  const batch = params.subscriptions.slice(0, 25);
  const outcomes = await Promise.all(
    batch.map(async (sub) => {
      const res = await sendWebPushNotification({
        subscription: { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
        payload: params.payload,
        vapid,
        ttlSeconds: params.ttlSeconds ?? 900,
        urgency: params.urgency ?? 'high',
        topic: params.topic,
        fetchImpl: params.fetchImpl,
      });
      return { sub, res };
    })
  );

  let sent = 0;
  let failed = 0;
  let pruned = 0;
  const dbStmts: D1PreparedStatement[] = [];
  const results: Array<{ subscriptionId: string; status: string; httpStatus: number | null; error: string }> = [];

  for (const { sub, res } of outcomes) {
    const delId = `pdl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    if (res.ok) {
      sent++;
      results.push({ subscriptionId: sub.id, status: 'sent', httpStatus: res.status, error: '' });
      dbStmts.push(
        params.env.DB.prepare(
          `UPDATE staff_push_subscriptions
           SET failure_count = 0, last_success_at = ?, last_error = '', updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(nowIso, nowIso, sub.id, params.tenantId),
        params.env.DB.prepare(
          `INSERT INTO staff_push_deliveries (
             id, tenant_id, subscription_id, staff_id, event_type, title, body, http_status, status, error_message, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sent', '', ?)`
        ).bind(
          delId,
          params.tenantId,
          sub.id,
          sub.staff_id,
          params.eventType,
          params.payload.title.slice(0, 120),
          params.payload.body.slice(0, 260),
          res.status,
          nowIso
        )
      );
    } else if (res.gone) {
      pruned++;
      results.push({ subscriptionId: sub.id, status: 'pruned_gone', httpStatus: res.status, error: res.errorMessage });
      dbStmts.push(
        params.env.DB.prepare(
          `UPDATE staff_push_subscriptions
           SET is_active = 0, failure_count = failure_count + 1, last_error = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(`Expired (${res.status})`, nowIso, sub.id, params.tenantId),
        params.env.DB.prepare(
          `INSERT INTO staff_push_deliveries (
             id, tenant_id, subscription_id, staff_id, event_type, title, body, http_status, status, error_message, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pruned_gone', ?, ?)`
        ).bind(
          delId,
          params.tenantId,
          sub.id,
          sub.staff_id,
          params.eventType,
          params.payload.title.slice(0, 120),
          params.payload.body.slice(0, 260),
          res.status,
          res.errorMessage.slice(0, 240),
          nowIso
        )
      );
    } else {
      failed++;
      const nextFail = (sub.failure_count || 0) + 1;
      const deactivate = nextFail >= 8 ? 0 : 1;
      results.push({ subscriptionId: sub.id, status: 'failed', httpStatus: res.status || null, error: res.errorMessage });
      dbStmts.push(
        params.env.DB.prepare(
          `UPDATE staff_push_subscriptions
           SET failure_count = ?, is_active = ?, last_error = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(nextFail, deactivate, res.errorMessage.slice(0, 200), nowIso, sub.id, params.tenantId),
        params.env.DB.prepare(
          `INSERT INTO staff_push_deliveries (
             id, tenant_id, subscription_id, staff_id, event_type, title, body, http_status, status, error_message, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?, ?)`
        ).bind(
          delId,
          params.tenantId,
          sub.id,
          sub.staff_id,
          params.eventType,
          params.payload.title.slice(0, 120),
          params.payload.body.slice(0, 260),
          res.status || null,
          res.errorMessage.slice(0, 240),
          nowIso
        )
      );
    }
  }

  if (dbStmts.length > 0) {
    await params.env.DB.batch(dbStmts).catch((err) => {
      logEvent('warn', 'web_push.telemetry_write_failed', {
        tenantId: params.tenantId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  logEvent('info', 'web_push.dispatched', {
    tenantId: params.tenantId,
    eventType: params.eventType,
    attempted: batch.length,
    sent,
    failed,
    pruned,
  });

  return { attempted: batch.length, sent, failed, pruned, configured: true, results };
}

export async function sendTestPushToStaff(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { title?: string; body?: string; subscriptionId?: string },
  _meta: RequestMeta,
  fetchImpl?: typeof fetch
) {
  const subsRes = input.subscriptionId
    ? await env.DB.prepare(
        `SELECT id, staff_id, endpoint, p256dh, auth, failure_count
         FROM staff_push_subscriptions
         WHERE tenant_id = ? AND staff_id = ? AND id = ? AND is_active = 1
         LIMIT 1`
      )
        .bind(principal.tenantId, principal.staffId, input.subscriptionId)
        .all<StaffPushSubscriptionRow>()
    : await env.DB.prepare(
        `SELECT id, staff_id, endpoint, p256dh, auth, failure_count
         FROM staff_push_subscriptions
         WHERE tenant_id = ? AND staff_id = ? AND is_active = 1
         ORDER BY updated_at DESC
         LIMIT 10`
      )
        .bind(principal.tenantId, principal.staffId)
        .all<StaffPushSubscriptionRow>();

  if (subsRes.results.length === 0) {
    throw new AppError(
      400,
      'NO_ACTIVE_PUSH_DEVICE',
      'Enable Lockscreen Alerts on this device first before sending a test notification.'
    );
  }

  return dispatchPushBatch({
    env,
    tenantId: principal.tenantId,
    subscriptions: subsRes.results,
    eventType: 'test_alert',
    payload: {
      type: 'test_alert',
      title: input.title ?? '7Star OS • Lockscreen Alert Live',
      body:
        input.body ??
        `Verified for ${principal.fullName} (${principal.role.toUpperCase()}). Paid KDS tickets & WhatsApp alerts will wake this device.`,
      tag: '7star-test-alert',
      url: '/os/?tab=alerts',
      requireInteraction: false,
      vibrate: [200, 80, 200],
    },
    ttlSeconds: 180,
    urgency: 'high',
    fetchImpl,
  });
}

export async function notifyStaffKdsTickets(
  env: AppEnv,
  params: {
    tenantId: TenantId;
    orderRef: string;
    tableLabel: string;
    tickets: Array<{ id: string; station: StationType; itemsSummary: string }>;
  },
  fetchImpl?: typeof fetch
) {
  if (!getVapidConfig(env) || params.tickets.length === 0) return;

  const subsRes = await env.DB.prepare(
    `SELECT s.*, u.role AS staff_role, u.station_scope AS staff_station_scope, u.full_name AS staff_name
     FROM staff_push_subscriptions s
     JOIN staff_users u ON u.id = s.staff_id
     WHERE s.tenant_id = ? AND s.is_active = 1 AND s.notify_kds = 1 AND u.active = 1
     LIMIT 60`
  )
    .bind(params.tenantId)
    .all<TargetSubscriptionRow>();

  if (subsRes.results.length === 0) return;

  const prunedIds = new Set<string>();
  for (const ticket of params.tickets) {
    const matched = subsRes.results.filter((sub) => {
      if (prunedIds.has(sub.id)) return false;
      if (!hasPermission(sub.staff_role, 'stations:read')) return false;
      if (sub.staff_station_scope && sub.staff_station_scope !== ticket.station) return false;
      if (sub.station_filter && sub.station_filter !== ticket.station) return false;
      return true;
    });

    if (matched.length === 0) continue;

    const stationLabel = ticket.station.toUpperCase();
    const res = await dispatchPushBatch({
      env,
      tenantId: params.tenantId,
      subscriptions: matched,
      eventType: 'kds_ticket',
      payload: {
        type: 'kds_ticket',
        title: `PAID ${stationLabel} KDS • ${params.tableLabel} (#${params.orderRef})`,
        body: ticket.itemsSummary.slice(0, 180),
        tag: `kds-${ticket.id}`,
        url: `/os/?tab=stations&station=${encodeURIComponent(ticket.station)}`,
        requireInteraction: true,
        vibrate: [250, 100, 250, 100, 320],
        station: ticket.station,
        orderRef: params.orderRef,
      },
      ttlSeconds: 600,
      urgency: 'high',
      topic: `kds-${ticket.station}`,
      fetchImpl,
    });
    for (const r of res.results) {
      if (r.status === 'pruned_gone') prunedIds.add(r.subscriptionId);
    }
  }
}

export async function notifyStaffInboxMessage(
  env: AppEnv,
  params: {
    tenantId: TenantId;
    phoneE164: string;
    guestName: string;
    body: string;
    isAiPaused: boolean;
  },
  fetchImpl?: typeof fetch
) {
  if (!getVapidConfig(env)) return;

  const subsRes = await env.DB.prepare(
    `SELECT s.*, u.role AS staff_role, u.station_scope AS staff_station_scope, u.full_name AS staff_name
     FROM staff_push_subscriptions s
     JOIN staff_users u ON u.id = s.staff_id
     WHERE s.tenant_id = ? AND s.is_active = 1 AND s.notify_inbox = 1 AND u.active = 1
     LIMIT 40`
  )
    .bind(params.tenantId)
    .all<TargetSubscriptionRow>();

  const matched = subsRes.results.filter((sub) => hasPermission(sub.staff_role, 'inbox:read'));
  if (matched.length === 0) return;

  const label = params.guestName.trim() || `+${params.phoneE164}`;
  const title = params.isAiPaused
    ? `HUMAN TAKEOVER • ${label}`
    : `WhatsApp Inbox • ${label}`;

  await dispatchPushBatch({
    env,
    tenantId: params.tenantId,
    subscriptions: matched,
    eventType: params.isAiPaused ? 'inbox_human_takeover' : 'inbox_message',
    payload: {
      type: params.isAiPaused ? 'inbox_human_takeover' : 'inbox_message',
      title,
      body: params.body.trim().slice(0, 170),
      tag: `inbox-${params.phoneE164}`,
      url: `/os/?tab=inbox&phone=${encodeURIComponent(params.phoneE164)}`,
      requireInteraction: params.isAiPaused,
      vibrate: params.isAiPaused ? [300, 100, 300, 100, 400] : [180, 80, 180],
      phone: params.phoneE164,
    },
    ttlSeconds: 3600,
    urgency: 'high',
    topic: `inb-${params.phoneE164.slice(-10)}`,
    fetchImpl,
  });
}

export async function notifyStaffVipReservation(
  env: AppEnv,
  params: {
    tenantId: TenantId;
    guestName: string;
    zoneName: string;
    reservationDate: string;
    timeSlot: string;
    partySize: number;
  },
  fetchImpl?: typeof fetch
) {
  if (!getVapidConfig(env)) return;

  const subsRes = await env.DB.prepare(
    `SELECT s.*, u.role AS staff_role, u.station_scope AS staff_station_scope, u.full_name AS staff_name
     FROM staff_push_subscriptions s
     JOIN staff_users u ON u.id = s.staff_id
     WHERE s.tenant_id = ? AND s.is_active = 1 AND s.notify_vip = 1 AND u.active = 1
     LIMIT 40`
  )
    .bind(params.tenantId)
    .all<TargetSubscriptionRow>();

  const matched = subsRes.results.filter((sub) => hasPermission(sub.staff_role, 'reservations:read'));
  if (matched.length === 0) return;

  await dispatchPushBatch({
    env,
    tenantId: params.tenantId,
    subscriptions: matched,
    eventType: 'vip_reservation',
    payload: {
      type: 'vip_reservation',
      title: `VIP Booking • ${params.zoneName} (${params.partySize} guests)`,
      body: `${params.guestName} booked ${params.reservationDate} at ${params.timeSlot}`,
      tag: `vip-${params.reservationDate}-${params.zoneName}`,
      url: '/os/?tab=reservations',
      requireInteraction: false,
      vibrate: [200, 80, 200],
    },
    ttlSeconds: 3600,
    urgency: 'normal',
    fetchImpl,
  });
}

/**
 * Notify all active platform super_admin devices via VAPID Web Push whenever
 * a 7starlabs.com blueprint lead, paid pilot, verified M-Pesa payment, or
 * 48-hour onboarding kit arrives on Cloudflare Edge.
 */
export async function notifySuperAdminsAgencyEvent(
  env: AppEnv,
  params: {
    title: string;
    body: string;
    tag: string;
    url?: string;
    urgency?: 'normal' | 'high';
  },
  fetchImpl?: typeof fetch
): Promise<{ sent: number; failed: number }> {
  const vapid = getVapidConfig(env);
  if (!vapid) return { sent: 0, failed: 0 };

  const subsRes = await env.DB.prepare(
    `SELECT s.*
     FROM staff_push_subscriptions s
     JOIN staff_users u ON u.id = s.staff_id
     WHERE s.is_active = 1 AND u.active = 1 AND u.role = 'super_admin'
     LIMIT 20`
  ).all<StaffPushSubscriptionRow>();

  if (subsRes.results.length === 0) return { sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;
  const nowIso = new Date().toISOString();

  await Promise.all(
    subsRes.results.map(async (sub) => {
      try {
        const res = await sendWebPushNotification({
          subscription: { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
          payload: {
            type: 'agency_event',
            title: params.title.slice(0, 90),
            body: params.body.slice(0, 200),
            tag: params.tag,
            url: params.url ?? 'https://7starlabs.com/pilot/?tab=crm',
            requireInteraction: params.urgency === 'high',
            vibrate: params.urgency === 'high' ? [250, 80, 250, 80, 350] : [180, 80, 180],
          },
          vapid,
          ttlSeconds: 3600,
          urgency: params.urgency ?? 'high',
          fetchImpl,
        });
        if (res.ok) {
          sent++;
          await env.DB.prepare(
            `UPDATE staff_push_subscriptions SET failure_count = 0, last_success_at = ?, last_error = '', updated_at = ? WHERE id = ?`
          )
            .bind(nowIso, nowIso, sub.id)
            .run();
        } else {
          failed++;
          if (res.gone) {
            await env.DB.prepare(
              `UPDATE staff_push_subscriptions SET is_active = 0, last_error = ?, updated_at = ? WHERE id = ?`
            )
              .bind(`Pruned HTTP ${res.status}`, nowIso, sub.id)
              .run();
          }
        }
      } catch (err) {
        failed++;
        logEvent('warn', 'agency_push_notify_failed', {
          subscriptionId: sub.id,
          error: err instanceof Error ? err.message : 'push_error',
        });
      }
    })
  );

  return { sent, failed };
}

/**
 * High-priority VAPID lockscreen alert sent to venue owners, managers, and super_admins
 * whenever the Edge Prompt-Injection Shield auto-blocks a WhatsApp sender.
 */
export async function notifyStaffSecurityAlert(
  env: AppEnv,
  params: {
    tenantId: TenantId;
    phoneE164: string;
    reasonCode: string;
    excerpt: string;
    riskScore: number;
  },
  fetchImpl?: typeof fetch
) {
  if (!getVapidConfig(env)) return;

  const subsRes = await env.DB.prepare(
    `SELECT s.*, u.role AS staff_role, u.station_scope AS staff_station_scope, u.full_name AS staff_name
     FROM staff_push_subscriptions s
     JOIN staff_users u ON u.id = s.staff_id
     WHERE s.tenant_id = ? AND s.is_active = 1 AND u.active = 1
       AND u.role IN ('super_admin', 'venue_owner', 'manager')
     LIMIT 30`
  )
    .bind(params.tenantId)
    .all<TargetSubscriptionRow>();

  if (subsRes.results.length === 0) return;

  await dispatchPushBatch({
    env,
    tenantId: params.tenantId,
    subscriptions: subsRes.results,
    eventType: 'inbox_human_takeover',
    payload: {
      type: 'security_prompt_shield',
      title: `SHIELD BLOCKED • +${params.phoneE164}`,
      body: `Prompt attack blocked (${params.reasonCode}, risk ${params.riskScore}/100): "${params.excerpt.slice(0, 110)}"`,
      tag: `shield-${params.phoneE164}`,
      url: '/os/?tab=security',
      requireInteraction: true,
      vibrate: [300, 100, 300, 100, 450],
      phone: params.phoneE164,
    },
    ttlSeconds: 3600,
    urgency: 'high',
    topic: `shd-${params.phoneE164.slice(-10)}`,
    fetchImpl,
  });
}

export { asTenantId };
