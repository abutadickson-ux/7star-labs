import type { StaffId, TenantId } from '../../../../packages/contracts/src/index.ts';

export interface AuditInsertParams {
  tenantId: TenantId;
  actorStaffId: StaffId | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  requestId: string;
  ipHash: string;
  metadata?: Record<string, unknown>;
}

export function buildAuditStatement(db: D1Database, p: AuditInsertParams): D1PreparedStatement {
  const id = `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  return db
    .prepare(
      `INSERT INTO audit_log (id, tenant_id, actor_staff_id, actor_role, action, resource_type, resource_id, request_id, ip_hash, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      p.tenantId,
      p.actorStaffId,
      p.actorRole,
      p.action,
      p.resourceType,
      p.resourceId,
      p.requestId,
      p.ipHash,
      JSON.stringify(p.metadata ?? {})
    );
}

export interface OutboxInsertParams {
  tenantId: TenantId;
  eventType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

export function buildOutboxStatement(db: D1Database, p: OutboxInsertParams): D1PreparedStatement {
  const id = `evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  return db
    .prepare(
      `INSERT INTO outbox_events (id, tenant_id, event_type, aggregate_id, payload_json, status, attempts)
       VALUES (?, ?, ?, ?, ?, 'pending', 0)`
    )
    .bind(id, p.tenantId, p.eventType, p.aggregateId, JSON.stringify(p.payload));
}
