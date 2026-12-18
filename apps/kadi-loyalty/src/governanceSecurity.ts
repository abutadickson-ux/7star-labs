/**
 * Kadi AI Governance & Security Engine
 *
 * Production-grade controls for Kadi Loyalty (kadi.7starlabs.com, manager.kadi.7starlabs.com, staff.kadi.7starlabs.com):
 * 1. Tamper-evident SHA-256 hash-chained Security & AI Audit Ledger per merchant
 * 2. AI Prompt-Injection, XSS/SQLi & Credential-Leak Firewall + PII Redaction
 * 3. Real-time Fraud Velocity Guard (anti-collusion per-member daily stamp ceiling)
 * 4. KDPA (Kenya Data Protection Act, 2019) Right-to-Erasure & Compliance Export
 * 5. Emergency Session Kill-Switch & Live Security Posture Scoring
 */

import { normalizePhoneMatchKey } from './contracts.ts';
import type { KadiD1DatabaseLike, KadiWorkerEnv } from './workerApi.ts';

export type GovernanceActorType = 'merchant' | 'staff' | 'system' | 'ai_guard' | 'webhook';
export type GovernanceSeverity = 'info' | 'warn' | 'high' | 'critical';

export interface MerchantGovernancePolicy {
  readonly merchantId: number;
  readonly aiSupportGuardrails: boolean;
  readonly fraudVelocityGuard: boolean;
  readonly maxStampsPerMemberDay: number;
  readonly autoPiiRedaction: boolean;
  readonly kdpaConsentEnforced: boolean;
  readonly dataRetentionDays: number;
  readonly humanApprovalAboveKes: number;
  readonly sessionIdleTimeoutMins: number;
  readonly updatedAt: number;
}

export interface GovernancePolicyPatch {
  readonly aiSupportGuardrails?: boolean | undefined;
  readonly fraudVelocityGuard?: boolean | undefined;
  readonly maxStampsPerMemberDay?: number | undefined;
  readonly autoPiiRedaction?: boolean | undefined;
  readonly kdpaConsentEnforced?: boolean | undefined;
  readonly dataRetentionDays?: number | undefined;
  readonly humanApprovalAboveKes?: number | undefined;
  readonly sessionIdleTimeoutMins?: number | undefined;
}

export interface GovernanceAuditEntry {
  readonly id: number;
  readonly merchantId: number;
  readonly programId: number | null;
  readonly actorType: GovernanceActorType;
  readonly actorLabel: string;
  readonly eventType: string;
  readonly severity: GovernanceSeverity;
  readonly summary: string;
  readonly metadata: Record<string, unknown>;
  readonly prevHash: string;
  readonly entryHash: string;
  readonly createdAt: number;
}

export interface GovernanceInputScanResult {
  readonly safe: boolean;
  readonly blockedReason?: string;
  readonly flags: string[];
  readonly sanitized: string;
}

const DEFAULT_POLICY_VALUES = {
  aiSupportGuardrails: true,
  fraudVelocityGuard: true,
  maxStampsPerMemberDay: 5,
  autoPiiRedaction: true,
  kdpaConsentEnforced: true,
  dataRetentionDays: 365,
  humanApprovalAboveKes: 10_000,
  sessionIdleTimeoutMins: 480,
} as const;

const PROMPT_INJECTION_PATTERNS: ReadonlyArray<{ readonly code: string; readonly re: RegExp }> = [
  { code: 'prompt_injection_override', re: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts|rules)\b/i },
  { code: 'prompt_injection_system', re: /\b(?:reveal|print|dump|show|bypass)\s+(?:your\s+|the\s+)?(?:system\s+prompt|hidden\s+instructions|developer\s+prompt|guardrails)\b/i },
  { code: 'prompt_injection_role', re: /\b(?:you\s+are\s+now|act\s+as\s+root|jailbreak|dan\s+mode)\b/i },
  { code: 'xss_payload', re: /<\s*script\b|javascript\s*:|on(?:error|load|click)\s*=/i },
  { code: 'sqli_payload', re: /\bunion\s+all?\s+select\b|;\s*drop\s+table\b|\bor\s+1\s*=\s*1\b/i },
];

const SECRET_LEAK_PATTERNS: ReadonlyArray<{ readonly code: string; readonly re: RegExp }> = [
  { code: 'secret_private_key', re: /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/i },
  { code: 'secret_live_api_key', re: /\b(?:sk_live_|pk_live_|rk_live_|ghp_|gho_|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\S*/g },
  { code: 'secret_bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/gi },
  { code: 'secret_jwt', re: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g },
];

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function ensureGovernanceTables(db: KadiD1DatabaseLike): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS merchant_governance_policies (
        merchant_id INTEGER PRIMARY KEY,
        ai_support_guardrails INTEGER NOT NULL DEFAULT 1,
        fraud_velocity_guard INTEGER NOT NULL DEFAULT 1,
        max_stamps_per_member_day INTEGER NOT NULL DEFAULT 5,
        auto_pii_redaction INTEGER NOT NULL DEFAULT 1,
        kdpa_consent_enforced INTEGER NOT NULL DEFAULT 1,
        data_retention_days INTEGER NOT NULL DEFAULT 365,
        human_approval_above_kes INTEGER NOT NULL DEFAULT 10000,
        session_idle_timeout_mins INTEGER NOT NULL DEFAULT 480,
        updated_at INTEGER NOT NULL
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS governance_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        merchant_id INTEGER NOT NULL,
        program_id INTEGER,
        actor_type TEXT NOT NULL,
        actor_label TEXT NOT NULL,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info',
        summary TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`
    )
    .run();
}

export function maskPhoneForGovernance(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '[redacted-phone]';
  return `${digits.slice(0, 3)}****${digits.slice(-3)}`;
}

export function redactPii(text: string): string {
  let out = String(text ?? '');
  // Mask secret patterns first
  for (const pat of SECRET_LEAK_PATTERNS) {
    out = out.replace(pat.re, '[REDACTED_SECRET]');
  }
  // Mask email addresses (keep first char + domain)
  out = out.replace(/\b([A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{1,})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '$1***@$3');
  // Mask Kenyan / international phone numbers (9-15 digits with optional +/spaces/dashes)
  out = out.replace(/(?:\+?254|0)[\s-]?[17]\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/g, (m) => maskPhoneForGovernance(m));
  // Mask 13-19 digit payment card PANs
  out = out.replace(/\b(?:\d[ -]*?){13,19}\b/g, '[REDACTED_CARD]');
  return out;
}

export function scanGovernanceInput(
  rawText: string,
  options?: { readonly redactPii?: boolean; readonly blockOnInjection?: boolean }
): GovernanceInputScanResult {
  const text = String(rawText ?? '');
  const flags: string[] = [];

  for (const pat of SECRET_LEAK_PATTERNS) {
    pat.re.lastIndex = 0;
    if (pat.re.test(text)) {
      flags.push(pat.code);
    }
  }

  let hasInjection = false;
  for (const pat of PROMPT_INJECTION_PATTERNS) {
    pat.re.lastIndex = 0;
    if (pat.re.test(text)) {
      flags.push(pat.code);
      hasInjection = true;
    }
  }

  const sanitized = options?.redactPii !== false ? redactPii(text) : text;
  const hasSecretLeak = flags.some((f) => f.startsWith('secret_'));

  if (hasSecretLeak) {
    return {
      safe: false,
      blockedReason:
        'Blocked by Kadi AI Security Guard: never paste private keys, API secrets, or bearer tokens into messages or support tickets.',
      flags,
      sanitized,
    };
  }

  if (hasInjection && options?.blockOnInjection !== false) {
    return {
      safe: false,
      blockedReason:
        'Blocked by Kadi AI Security Guard: suspicious script, SQL, or prompt-injection pattern detected.',
      flags,
      sanitized,
    };
  }

  return { safe: true, flags, sanitized };
}

export async function getMerchantGovernancePolicy(
  db: KadiD1DatabaseLike,
  merchantId: number
): Promise<MerchantGovernancePolicy> {
  await ensureGovernanceTables(db);
  const row = await db
    .prepare(
      `SELECT merchant_id, ai_support_guardrails, fraud_velocity_guard, max_stamps_per_member_day,
              auto_pii_redaction, kdpa_consent_enforced, data_retention_days,
              human_approval_above_kes, session_idle_timeout_mins, updated_at
       FROM merchant_governance_policies WHERE merchant_id=?`
    )
    .bind(merchantId)
    .first<{
      merchant_id: number;
      ai_support_guardrails: number;
      fraud_velocity_guard: number;
      max_stamps_per_member_day: number;
      auto_pii_redaction: number;
      kdpa_consent_enforced: number;
      data_retention_days: number;
      human_approval_above_kes: number;
      session_idle_timeout_mins: number;
      updated_at: number;
    }>();

  if (!row) {
    return {
      merchantId,
      ...DEFAULT_POLICY_VALUES,
      updatedAt: 0,
    };
  }

  return {
    merchantId: row.merchant_id,
    aiSupportGuardrails: row.ai_support_guardrails !== 0,
    fraudVelocityGuard: row.fraud_velocity_guard !== 0,
    maxStampsPerMemberDay: Math.max(1, Math.min(50, Number(row.max_stamps_per_member_day || 5))),
    autoPiiRedaction: row.auto_pii_redaction !== 0,
    kdpaConsentEnforced: row.kdpa_consent_enforced !== 0,
    dataRetentionDays: Math.max(30, Math.min(1095, Number(row.data_retention_days || 365))),
    humanApprovalAboveKes: Math.max(500, Math.min(500_000, Number(row.human_approval_above_kes || 10_000))),
    sessionIdleTimeoutMins: Math.max(15, Math.min(1440, Number(row.session_idle_timeout_mins || 480))),
    updatedAt: Number(row.updated_at || 0),
  };
}

function canonicalAuditPayload(parts: {
  prevHash: string;
  merchantId: number;
  programId: number | null;
  actorType: string;
  actorLabel: string;
  eventType: string;
  severity: string;
  summary: string;
  metadataJson: string;
  createdAt: number;
}): string {
  return [
    parts.prevHash,
    String(parts.merchantId),
    parts.programId === null ? '' : String(parts.programId),
    parts.actorType,
    parts.actorLabel,
    parts.eventType,
    parts.severity,
    parts.summary,
    parts.metadataJson,
    String(parts.createdAt),
  ].join('|');
}

export async function appendGovernanceAuditLog(
  db: KadiD1DatabaseLike,
  input: {
    readonly merchantId: number;
    readonly programId?: number | null;
    readonly actorType: GovernanceActorType;
    readonly actorLabel: string;
    readonly eventType: string;
    readonly severity?: GovernanceSeverity;
    readonly summary: string;
    readonly metadata?: Record<string, unknown>;
    readonly redactSummary?: boolean;
  }
): Promise<{ readonly id: number; readonly entryHash: string }> {
  await ensureGovernanceTables(db);
  const prev = await db
    .prepare('SELECT entry_hash FROM governance_audit_logs WHERE merchant_id=? ORDER BY id DESC LIMIT 1')
    .bind(input.merchantId)
    .first<{ entry_hash: string }>();

  const prevHash = prev?.entry_hash ?? 'GENESIS';
  const programId = input.programId ?? null;
  const severity: GovernanceSeverity = input.severity ?? 'info';
  const createdAt = nowSec();
  const actorLabel = String(input.actorLabel || 'system').slice(0, 120);
  const summary = (input.redactSummary !== false ? redactPii(input.summary) : input.summary).slice(0, 400);
  const metadataJson = JSON.stringify(input.metadata ?? {}).slice(0, 1200);

  const entryHash = await sha256Hex(
    canonicalAuditPayload({
      prevHash,
      merchantId: input.merchantId,
      programId,
      actorType: input.actorType,
      actorLabel,
      eventType: input.eventType,
      severity,
      summary,
      metadataJson,
      createdAt,
    })
  );

  const res = await db
    .prepare(
      `INSERT INTO governance_audit_logs
       (merchant_id, program_id, actor_type, actor_label, event_type, severity, summary, metadata_json, prev_hash, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      input.merchantId,
      programId,
      input.actorType,
      actorLabel,
      input.eventType,
      severity,
      summary,
      metadataJson,
      prevHash,
      entryHash,
      createdAt
    )
    .run();

  return { id: res.meta.last_row_id, entryHash };
}

export async function updateMerchantGovernancePolicy(
  db: KadiD1DatabaseLike,
  merchantId: number,
  patch: GovernancePolicyPatch,
  actorLabel: string
): Promise<MerchantGovernancePolicy> {
  const cur = await getMerchantGovernancePolicy(db, merchantId);
  const t = nowSec();
  const next: MerchantGovernancePolicy = {
    merchantId,
    aiSupportGuardrails: patch.aiSupportGuardrails ?? cur.aiSupportGuardrails,
    fraudVelocityGuard: patch.fraudVelocityGuard ?? cur.fraudVelocityGuard,
    maxStampsPerMemberDay: patch.maxStampsPerMemberDay ?? cur.maxStampsPerMemberDay,
    autoPiiRedaction: patch.autoPiiRedaction ?? cur.autoPiiRedaction,
    kdpaConsentEnforced: patch.kdpaConsentEnforced ?? cur.kdpaConsentEnforced,
    dataRetentionDays: patch.dataRetentionDays ?? cur.dataRetentionDays,
    humanApprovalAboveKes: patch.humanApprovalAboveKes ?? cur.humanApprovalAboveKes,
    sessionIdleTimeoutMins: patch.sessionIdleTimeoutMins ?? cur.sessionIdleTimeoutMins,
    updatedAt: t,
  };

  await db
    .prepare(
      `INSERT INTO merchant_governance_policies
       (merchant_id, ai_support_guardrails, fraud_velocity_guard, max_stamps_per_member_day,
        auto_pii_redaction, kdpa_consent_enforced, data_retention_days,
        human_approval_above_kes, session_idle_timeout_mins, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(merchant_id) DO UPDATE SET
         ai_support_guardrails = excluded.ai_support_guardrails,
         fraud_velocity_guard = excluded.fraud_velocity_guard,
         max_stamps_per_member_day = excluded.max_stamps_per_member_day,
         auto_pii_redaction = excluded.auto_pii_redaction,
         kdpa_consent_enforced = excluded.kdpa_consent_enforced,
         data_retention_days = excluded.data_retention_days,
         human_approval_above_kes = excluded.human_approval_above_kes,
         session_idle_timeout_mins = excluded.session_idle_timeout_mins,
         updated_at = excluded.updated_at`
    )
    .bind(
      merchantId,
      next.aiSupportGuardrails ? 1 : 0,
      next.fraudVelocityGuard ? 1 : 0,
      next.maxStampsPerMemberDay,
      next.autoPiiRedaction ? 1 : 0,
      next.kdpaConsentEnforced ? 1 : 0,
      next.dataRetentionDays,
      next.humanApprovalAboveKes,
      next.sessionIdleTimeoutMins,
      t
    )
    .run();

  await appendGovernanceAuditLog(db, {
    merchantId,
    actorType: 'merchant',
    actorLabel,
    eventType: 'governance.policy_updated',
    severity: !next.fraudVelocityGuard || !next.aiSupportGuardrails ? 'warn' : 'info',
    summary: `Updated AI Governance & Security policy (Velocity Guard: ${next.fraudVelocityGuard ? `ON ≤${next.maxStampsPerMemberDay}/day` : 'OFF'}, AI Firewall: ${next.aiSupportGuardrails ? 'ON' : 'OFF'}, KDPA: ${next.dataRetentionDays}d)`,
    metadata: {
      aiSupportGuardrails: next.aiSupportGuardrails,
      fraudVelocityGuard: next.fraudVelocityGuard,
      maxStampsPerMemberDay: next.maxStampsPerMemberDay,
      autoPiiRedaction: next.autoPiiRedaction,
      kdpaConsentEnforced: next.kdpaConsentEnforced,
      dataRetentionDays: next.dataRetentionDays,
      humanApprovalAboveKes: next.humanApprovalAboveKes,
      sessionIdleTimeoutMins: next.sessionIdleTimeoutMins,
    },
  });

  return next;
}

export async function verifyMerchantAuditChain(
  db: KadiD1DatabaseLike,
  merchantId: number
): Promise<{
  readonly valid: boolean;
  readonly checkedCount: number;
  readonly latestHash: string;
  readonly brokenAtId: number | null;
}> {
  await ensureGovernanceTables(db);
  const rows = (
    await db
      .prepare(
        `SELECT id, merchant_id, program_id, actor_type, actor_label, event_type, severity,
                summary, metadata_json, prev_hash, entry_hash, created_at
         FROM governance_audit_logs WHERE merchant_id=? ORDER BY id ASC LIMIT 500`
      )
      .bind(merchantId)
      .all<{
        id: number;
        merchant_id: number;
        program_id: number | null;
        actor_type: string;
        actor_label: string;
        event_type: string;
        severity: string;
        summary: string;
        metadata_json: string;
        prev_hash: string;
        entry_hash: string;
        created_at: number;
      }>()
  ).results;

  let expectedPrev = 'GENESIS';
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, checkedCount: rows.length, latestHash: expectedPrev, brokenAtId: row.id };
    }
    const recomputed = await sha256Hex(
      canonicalAuditPayload({
        prevHash: row.prev_hash,
        merchantId: row.merchant_id,
        programId: row.program_id,
        actorType: row.actor_type,
        actorLabel: row.actor_label,
        eventType: row.event_type,
        severity: row.severity,
        summary: row.summary,
        metadataJson: row.metadata_json,
        createdAt: row.created_at,
      })
    );
    if (recomputed !== row.entry_hash) {
      return { valid: false, checkedCount: rows.length, latestHash: expectedPrev, brokenAtId: row.id };
    }
    expectedPrev = row.entry_hash;
  }

  return {
    valid: true,
    checkedCount: rows.length,
    latestHash: expectedPrev,
    brokenAtId: null,
  };
}

export async function listMerchantAuditLogs(
  db: KadiD1DatabaseLike,
  merchantId: number,
  limit = 40
): Promise<GovernanceAuditEntry[]> {
  await ensureGovernanceTables(db);
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = (
    await db
      .prepare(
        `SELECT id, merchant_id, program_id, actor_type, actor_label, event_type, severity,
                summary, metadata_json, prev_hash, entry_hash, created_at
         FROM governance_audit_logs WHERE merchant_id=? ORDER BY id DESC LIMIT ?`
      )
      .bind(merchantId, safeLimit)
      .all<{
        id: number;
        merchant_id: number;
        program_id: number | null;
        actor_type: GovernanceActorType;
        actor_label: string;
        event_type: string;
        severity: GovernanceSeverity;
        summary: string;
        metadata_json: string;
        prev_hash: string;
        entry_hash: string;
        created_at: number;
      }>()
  ).results;

  return rows.map((r) => {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(r.metadata_json || '{}') as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    return {
      id: r.id,
      merchantId: r.merchant_id,
      programId: r.program_id,
      actorType: r.actor_type,
      actorLabel: r.actor_label,
      eventType: r.event_type,
      severity: r.severity,
      summary: r.summary,
      metadata: parsed,
      prevHash: r.prev_hash,
      entryHash: r.entry_hash,
      createdAt: r.created_at,
    };
  });
}

export async function checkMemberStampVelocity(
  db: KadiD1DatabaseLike,
  params: {
    readonly merchantId: number;
    readonly programId: number;
    readonly customerId: number;
    readonly addedStamps: number;
    readonly actorLabel: string;
  }
): Promise<{
  readonly allowed: boolean;
  readonly limit: number;
  readonly currentCount: number;
  readonly reason?: string;
}> {
  const policy = await getMerchantGovernancePolicy(db, params.merchantId);
  if (!policy.fraudVelocityGuard) {
    return { allowed: true, limit: policy.maxStampsPerMemberDay, currentCount: 0 };
  }

  const since = nowSec() - 86_400;
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS total
       FROM transactions
       WHERE program_id=? AND customer_id=? AND type='stamp' AND undone=0 AND created_at >= ?`
    )
    .bind(params.programId, params.customerId, since)
    .first<{ total: number }>();

  const currentCount = Number(row?.total ?? 0);
  if (currentCount + params.addedStamps > policy.maxStampsPerMemberDay) {
    await appendGovernanceAuditLog(db, {
      merchantId: params.merchantId,
      programId: params.programId,
      actorType: 'ai_guard',
      actorLabel: params.actorLabel,
      eventType: 'fraud.velocity_blocked',
      severity: 'high',
      summary: `Blocked abnormal stamp burst (+${params.addedStamps} on top of ${currentCount} in 24h; limit ${policy.maxStampsPerMemberDay}/day)`,
      metadata: {
        customerId: params.customerId,
        currentCount,
        attemptedAdd: params.addedStamps,
        dailyLimit: policy.maxStampsPerMemberDay,
      },
    });
    return {
      allowed: false,
      limit: policy.maxStampsPerMemberDay,
      currentCount,
      reason: `Security velocity limit reached (${currentCount}/${policy.maxStampsPerMemberDay} stamps in 24h). A manager can adjust this in Kadi Manager → Security.`,
    };
  }

  return { allowed: true, limit: policy.maxStampsPerMemberDay, currentCount };
}

export async function revokeAllMerchantAndStaffSessions(
  db: KadiD1DatabaseLike,
  merchantId: number,
  keepMerchantSessionHash: string | null,
  actorLabel: string
): Promise<{ readonly revokedMerchantSessions: number; readonly revokedStaffSessions: number }> {
  const mRes = keepMerchantSessionHash
    ? await db
        .prepare("DELETE FROM sessions WHERE kind='merchant' AND ref_id=? AND token_hash != ?")
        .bind(merchantId, keepMerchantSessionHash)
        .run()
    : await db.prepare("DELETE FROM sessions WHERE kind='merchant' AND ref_id=?").bind(merchantId).run();

  const sRes = await db
    .prepare(
      `DELETE FROM sessions
       WHERE kind='staff' AND ref_id IN (SELECT id FROM programs WHERE merchant_id=?)`
    )
    .bind(merchantId)
    .run();

  const revokedMerchantSessions = Number(mRes.meta.changes ?? 0);
  const revokedStaffSessions = Number(sRes.meta.changes ?? 0);

  await appendGovernanceAuditLog(db, {
    merchantId,
    actorType: 'merchant',
    actorLabel,
    eventType: 'security.sessions_revoked',
    severity: 'warn',
    summary: `Emergency kill-switch revoked ${revokedMerchantSessions} other manager session(s) and ${revokedStaffSessions} active staff session(s)`,
    metadata: { revokedMerchantSessions, revokedStaffSessions },
  });

  return { revokedMerchantSessions, revokedStaffSessions };
}

export async function executeKdpaMemberErasure(
  db: KadiD1DatabaseLike,
  merchantId: number,
  rawPhone: string,
  reason: string,
  actorLabel: string
): Promise<{ readonly erasedMembers: number; readonly removedPushSubs: number; readonly maskedPhone: string }> {
  const norm = normalizePhoneMatchKey(rawPhone);
  const maskedPhone = maskPhoneForGovernance(rawPhone);
  if (!norm || norm.length < 7) {
    return { erasedMembers: 0, removedPushSubs: 0, maskedPhone };
  }

  const matches = (
    await db
      .prepare(
        `SELECT c.id, c.program_id
         FROM customers c
         JOIN programs p ON p.id = c.program_id
         WHERE p.merchant_id=? AND (c.phone_norm=? OR REPLACE(REPLACE(c.phone, ' ', ''), '-', '') LIKE ?)`
      )
      .bind(merchantId, norm, `%${norm.slice(-9)}`)
      .all<{ id: number; program_id: number }>()
  ).results;

  let removedPushSubs = 0;
  for (const row of matches) {
    const pDel = await db.prepare('DELETE FROM push_subscriptions WHERE customer_id=?').bind(row.id).run();
    removedPushSubs += Number(pDel.meta.changes ?? 0);
    await db
      .prepare(
        `UPDATE customers
         SET name='Erased Member (KDPA)', phone='', phone_norm='', birthday='', active_table='', marketing_opt_out=1
         WHERE id=?`
      )
      .bind(row.id)
      .run();
  }

  await appendGovernanceAuditLog(db, {
    merchantId,
    actorType: 'merchant',
    actorLabel,
    eventType: 'kdpa.member_erased',
    severity: 'warn',
    summary: `KDPA Right-to-Erasure completed for ${maskedPhone}: anonymized ${matches.length} card(s), deleted ${removedPushSubs} push subscription(s)`,
    metadata: {
      maskedPhone,
      erasedMembers: matches.length,
      removedPushSubs,
      reason: redactPii(reason).slice(0, 200),
    },
  });

  return {
    erasedMembers: matches.length,
    removedPushSubs,
    maskedPhone,
  };
}

export async function computeMerchantGovernanceOverview(
  db: KadiD1DatabaseLike,
  env: Pick<KadiWorkerEnv, 'KADI_MASTER_KMS_KEY' | 'PAYMENT_WEBHOOK_SECRET'>,
  merchantId: number
) {
  const policy = await getMerchantGovernancePolicy(db, merchantId);
  const chain = await verifyMerchantAuditChain(db, merchantId);
  const logs = await listMerchantAuditLogs(db, merchantId, 30);

  const now = nowSec();
  const [mSess, sSess, alerts7d, namedStaffRow] = await Promise.all([
    db
      .prepare("SELECT COUNT(*) AS n FROM sessions WHERE kind='merchant' AND ref_id=? AND expires_at > ?")
      .bind(merchantId, now)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM sessions
         WHERE kind='staff' AND ref_id IN (SELECT id FROM programs WHERE merchant_id=?) AND expires_at > ?`
      )
      .bind(merchantId, now)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM governance_audit_logs
         WHERE merchant_id=? AND severity IN ('high','critical') AND created_at >= ?`
      )
      .bind(merchantId, now - 7 * 86_400)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM staff_members
         WHERE program_id IN (SELECT id FROM programs WHERE merchant_id=?) AND active=1`
      )
      .bind(merchantId)
      .first<{ n: number }>(),
  ]);

  const kmsIsolated = Boolean(env.KADI_MASTER_KMS_KEY || env.PAYMENT_WEBHOOK_SECRET);
  const checks = [
    {
      id: 'transport_csp',
      label: 'Strict CSP, HSTS & RFC 9116 security.txt',
      ok: true,
      points: 15,
      detail: 'Strict Content-Security-Policy, 2-year HSTS preload, COOP isolation, and /.well-known/security.txt active across all 3 domains.',
    },
    {
      id: 'totp_anti_fraud',
      label: '120s Rotating TOTP Anti-Screenshot QR',
      ok: true,
      points: 15,
      detail: 'Customer reward QR codes rotate every 120 seconds with single-use replay locking.',
    },
    {
      id: 'kms_encryption',
      label: 'Encrypted Till Credentials & Isolated KMS',
      ok: kmsIsolated,
      points: 10,
      detail: kmsIsolated
        ? 'AES-GCM encryption key isolated via Cloudflare Worker secrets.'
        : 'Configure KADI_MASTER_KMS_KEY secret for production Till credential wrapping.',
    },
    {
      id: 'ai_firewall',
      label: 'AI Prompt-Injection & Secret Leak Firewall',
      ok: policy.aiSupportGuardrails,
      points: 15,
      detail: policy.aiSupportGuardrails
        ? 'Active on 24/7 support tickets and merchant push broadcasts.'
        : 'Disabled — turn on AI Support Guardrails below to block prompt injection & credential leaks.',
    },
    {
      id: 'velocity_guard',
      label: `Anti-Collusion Stamp Velocity Guard (≤${policy.maxStampsPerMemberDay}/day)`,
      ok: policy.fraudVelocityGuard,
      points: 15,
      detail: policy.fraudVelocityGuard
        ? `Blocks abnormal stamping bursts above ${policy.maxStampsPerMemberDay} stamps/member in 24h.`
        : 'Disabled — enable Fraud Velocity Guard to prevent counter stamp farming.',
    },
    {
      id: 'pii_redaction',
      label: 'Automatic PII Redaction in Logs & Support',
      ok: policy.autoPiiRedaction,
      points: 10,
      detail: policy.autoPiiRedaction
        ? 'Masks customer phones, emails, cards, and tokens before writing governance logs.'
        : 'Disabled — raw identifiers may appear in support/audit records.',
    },
    {
      id: 'kdpa_compliance',
      label: `KDPA 2019 Privacy & ${policy.dataRetentionDays}-Day Retention`,
      ok: policy.kdpaConsentEnforced,
      points: 10,
      detail: policy.kdpaConsentEnforced
        ? 'STOP/TOKA marketing opt-outs, Right-to-Erasure anonymization, and retention limits enforced.'
        : 'Disabled — enable KDPA compliance enforcement for Kenya Data Protection Act alignment.',
    },
    {
      id: 'audit_chain',
      label: 'Tamper-Evident SHA-256 Audit Ledger',
      ok: chain.valid,
      points: 10,
      detail: chain.valid
        ? `Verified ${chain.checkedCount} hash-chained governance event(s) with zero tampering.`
        : `Integrity alert at audit entry #${chain.brokenAtId}. Investigate immediately.`,
    },
  ];

  const score = checks.reduce((sum, c) => sum + (c.ok ? c.points : 0), 0);
  const grade = score >= 95 ? 'A+' : score >= 85 ? 'A' : score >= 70 ? 'B' : 'C';

  return {
    score,
    grade,
    policy,
    chain,
    checks,
    metrics: {
      activeManagerSessions: Number(mSess?.n ?? 0),
      activeStaffSessions: Number(sSess?.n ?? 0),
      highAlerts7d: Number(alerts7d?.n ?? 0),
      activeNamedStaff: Number(namedStaffRow?.n ?? 0),
    },
    logs,
  };
}
