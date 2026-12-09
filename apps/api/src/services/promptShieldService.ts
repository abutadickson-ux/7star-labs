import {
  isValidWhatsAppSenderId,
  normalizeWhatsAppSenderId,
  type AuthPrincipal,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { evaluatePromptInjection, type PromptShieldVerdict } from '../lib/promptShield.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

const KV_BLOCK_TTL_SECONDS = 86_400; // 24h edge cache; D1 remains source of truth

function kvBlockKey(tenantId: string, phoneE164: string): string {
  return `wa_blk:${tenantId}:${phoneE164}`;
}

export interface BlockedNumberRow {
  id: string;
  tenant_id: string;
  phone_e164: string;
  reason_code: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  risk_score: number;
  trigger_excerpt: string;
  matched_rules_json: string;
  blocked_by: string;
  hit_count: number;
  active: number;
  blocked_at: string;
  last_attempt_at: string;
  unblocked_at: string | null;
  unblocked_by_staff_id: string | null;
  unblock_note: string;
  created_at: string;
  updated_at: string;
}

export interface ShieldEnforcementResult {
  allowed: boolean;
  action: 'allowed' | 'dropped_already_blocked' | 'auto_blocked_injection';
  phoneE164: string;
  verdict?: PromptShieldVerdict;
  blockReason?: string;
}

/**
 * Fast edge + D1 check for whether a WhatsApp phone number is actively blocked for a tenant.
 */
export async function isPhoneBlocked(
  env: AppEnv,
  tenantId: TenantId | string,
  rawPhone: string
): Promise<{ blocked: boolean; reasonCode?: string }> {
  const phoneE164 = normalizeWhatsAppSenderId(rawPhone);
  if (!phoneE164 || phoneE164.length < 7) return { blocked: false };

  const key = kvBlockKey(tenantId, phoneE164);
  if (env.RATE_LIMIT_KV) {
    const cached = await env.RATE_LIMIT_KV.get(key);
    if (cached === '1' || (cached && cached.startsWith('blocked:'))) {
      return {
        blocked: true,
        reasonCode: cached.startsWith('blocked:') ? cached.slice('blocked:'.length) : 'prompt_injection',
      };
    }
  }

  const row = await env.DB.prepare(
    `SELECT reason_code
     FROM whatsapp_blocked_numbers
     WHERE tenant_id = ? AND phone_e164 = ? AND active = 1
     LIMIT 1`
  )
    .bind(tenantId, phoneE164)
    .first<{ reason_code: string }>();

  if (!row) return { blocked: false };

  if (env.RATE_LIMIT_KV) {
    await env.RATE_LIMIT_KV.put(key, `blocked:${row.reason_code}`, { expirationTtl: KV_BLOCK_TTL_SECONDS });
  }
  return { blocked: true, reasonCode: row.reason_code };
}

/**
 * Edge firewall called before any WhatsApp message reaches the AI queue or downstream agent.
 * 1. If the phone is already blocked -> increment counter, log silent drop, stop responding.
 * 2. If the message matches prompt injection -> auto-block phone in D1 + KV, log forensics, stop responding.
 */
export async function inspectAndEnforcePromptShield(
  env: AppEnv,
  params: {
    tenantId: TenantId;
    phoneE164: string;
    messageText: string;
    senderName?: string;
  },
  meta: RequestMeta
): Promise<ShieldEnforcementResult> {
  const phoneE164 = normalizeWhatsAppSenderId(params.phoneE164);
  const nowIso = new Date().toISOString();

  // Step 1: Already blocked? Drop silently before any AI or Meta spend.
  const existing = await isPhoneBlocked(env, params.tenantId, phoneE164);
  if (existing.blocked) {
    const evtId = `wse_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE whatsapp_blocked_numbers
         SET hit_count = hit_count + 1, last_attempt_at = ?, updated_at = ?
         WHERE tenant_id = ? AND phone_e164 = ? AND active = 1`
      ).bind(nowIso, nowIso, params.tenantId, phoneE164),
      env.DB.prepare(
        `INSERT INTO whatsapp_security_events (
           id, tenant_id, phone_e164, event_type, severity, risk_score,
           matched_rules_json, message_excerpt, request_id, created_at
         ) VALUES (?, ?, ?, 'blocked_repeat_drop', 'medium', 100, '[]', ?, ?, ?)`
      ).bind(
        evtId,
        params.tenantId,
        phoneE164,
        params.messageText.replace(/\s+/g, ' ').slice(0, 220),
        meta.requestId,
        nowIso
      ),
    ]);

    logEvent('warn', 'whatsapp_blocked_sender_dropped', {
      tenantId: params.tenantId,
      phoneSuffix: phoneE164.slice(-4),
      reasonCode: existing.reasonCode ?? 'prompt_injection',
      requestId: meta.requestId,
    });

    return {
      allowed: false,
      action: 'dropped_already_blocked',
      phoneE164,
      blockReason: existing.reasonCode ?? 'prompt_injection',
    };
  }

  // Step 2: Evaluate inbound message for prompt injection / jailbreak / financial override
  const verdict = evaluatePromptInjection(params.messageText);
  if (!verdict.blocked) {
    return {
      allowed: true,
      action: 'allowed',
      phoneE164,
      verdict,
    };
  }

  const blockId = `wblk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const evtId = `wse_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const reasonCode = verdict.primaryCategory ? `prompt_injection:${verdict.primaryCategory}` : 'prompt_injection';
  const matchedRulesJson = JSON.stringify(verdict.matchedRules.map((r) => ({ code: r.code, label: r.label, category: r.category })));

  await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_blocked_numbers (
           id, tenant_id, phone_e164, reason_code, severity, risk_score, trigger_excerpt,
           matched_rules_json, blocked_by, hit_count, active, blocked_at, last_attempt_at,
           unblocked_at, unblocked_by_staff_id, unblock_note, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'prompt_shield', 1, 1, ?, ?, NULL, NULL, '', ?, ?)
         ON CONFLICT(tenant_id, phone_e164) DO UPDATE SET
           reason_code = excluded.reason_code,
           severity = excluded.severity,
           risk_score = excluded.risk_score,
           trigger_excerpt = excluded.trigger_excerpt,
           matched_rules_json = excluded.matched_rules_json,
           blocked_by = 'prompt_shield',
           hit_count = whatsapp_blocked_numbers.hit_count + 1,
           active = 1,
           blocked_at = excluded.blocked_at,
           last_attempt_at = excluded.last_attempt_at,
           unblocked_at = NULL,
           unblocked_by_staff_id = NULL,
           unblock_note = '',
           updated_at = excluded.updated_at`
      ).bind(
        blockId,
        params.tenantId,
        phoneE164,
        reasonCode,
        verdict.severity === 'none' ? 'high' : verdict.severity,
        verdict.riskScore,
        verdict.sanitizedExcerpt,
        matchedRulesJson,
        nowIso,
        nowIso,
        nowIso,
        nowIso
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_security_events (
           id, tenant_id, phone_e164, event_type, severity, risk_score,
           matched_rules_json, message_excerpt, request_id, created_at
         ) VALUES (?, ?, ?, 'prompt_injection_auto_blocked', ?, ?, ?, ?, ?, ?)`
      ).bind(
        evtId,
        params.tenantId,
        phoneE164,
        verdict.severity === 'none' ? 'critical' : verdict.severity,
        verdict.riskScore,
        matchedRulesJson,
        verdict.sanitizedExcerpt,
        meta.requestId,
        nowIso
      ),
      buildAuditStatement(env.DB, {
        tenantId: params.tenantId,
        actorStaffId: null,
        actorRole: 'prompt_shield',
        action: 'security.prompt_injection_blocked',
        resourceType: 'whatsapp_blocked_number',
        resourceId: phoneE164,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: {
          reasonCode,
          riskScore: verdict.riskScore,
          rules: verdict.matchedRules.map((r) => r.code),
          senderName: params.senderName ?? '',
        },
      }),
    ]),
    env.RATE_LIMIT_KV
      ? env.RATE_LIMIT_KV.put(kvBlockKey(params.tenantId, phoneE164), `blocked:${reasonCode}`, {
          expirationTtl: KV_BLOCK_TTL_SECONDS,
        })
      : Promise.resolve(),
  ]);

  logEvent('warn', 'whatsapp_prompt_injection_auto_blocked', {
    tenantId: params.tenantId,
    phoneSuffix: phoneE164.slice(-4),
    reasonCode,
    riskScore: verdict.riskScore,
    rules: verdict.matchedRules.map((r) => r.code),
    requestId: meta.requestId,
  });

  return {
    allowed: false,
    action: 'auto_blocked_injection',
    phoneE164,
    verdict,
    blockReason: reasonCode,
  };
}

export async function listBlockedNumbers(env: AppEnv, tenantId: TenantId, limit = 100) {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const [numbersRes, eventsRes, statsRow] = await Promise.all([
    env.DB.prepare(
      `SELECT id, tenant_id, phone_e164, reason_code, severity, risk_score, trigger_excerpt,
              matched_rules_json, blocked_by, hit_count, active, blocked_at, last_attempt_at,
              unblocked_at, unblocked_by_staff_id, unblock_note, created_at, updated_at
       FROM whatsapp_blocked_numbers
       WHERE tenant_id = ?
       ORDER BY active DESC, last_attempt_at DESC
       LIMIT ?`
    )
      .bind(tenantId, safeLimit)
      .all<BlockedNumberRow>(),
    env.DB.prepare(
      `SELECT id, phone_e164, event_type, severity, risk_score, matched_rules_json,
              message_excerpt, actor_staff_id, request_id, created_at
       FROM whatsapp_security_events
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 60`
    )
      .bind(tenantId)
      .all<{
        id: string;
        phone_e164: string;
        event_type: string;
        severity: string;
        risk_score: number;
        matched_rules_json: string;
        message_excerpt: string;
        actor_staff_id: string | null;
        request_id: string;
        created_at: string;
      }>(),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active_blocked,
         COUNT(*) AS total_records,
         COALESCE(SUM(hit_count), 0) AS total_blocked_attempts
       FROM whatsapp_blocked_numbers
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{
        active_blocked: number | null;
        total_records: number | null;
        total_blocked_attempts: number | null;
      }>(),
  ]);

  return {
    stats: {
      activeBlocked: Number(statsRow?.active_blocked ?? 0),
      totalRecords: Number(statsRow?.total_records ?? 0),
      totalBlockedAttempts: Number(statsRow?.total_blocked_attempts ?? 0),
    },
    blockedNumbers: numbersRes.results.map((r) => ({
      ...r,
      active: r.active === 1,
      matchedRules: (() => {
        try {
          return JSON.parse(r.matched_rules_json) as Array<{ code: string; label: string; category: string }>;
        } catch {
          return [];
        }
      })(),
    })),
    recentEvents: eventsRes.results.map((e) => ({
      ...e,
      matchedRules: (() => {
        try {
          return JSON.parse(e.matched_rules_json) as Array<{ code: string; label: string; category: string }>;
        } catch {
          return [];
        }
      })(),
    })),
  };
}

export async function manualBlockPhone(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { phone: string; reason?: string },
  meta: RequestMeta
) {
  const phoneE164 = normalizeWhatsAppSenderId(input.phone);
  if (!isValidWhatsAppSenderId(phoneE164)) {
    throw new AppError(400, 'INVALID_PHONE', 'Enter a valid E.164 WhatsApp phone number or Meta BSUID.');
  }

  const nowIso = new Date().toISOString();
  const blockId = `wblk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const evtId = `wse_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const note = (input.reason ?? 'Blocked manually by administrator').trim().slice(0, 220);

  await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_blocked_numbers (
           id, tenant_id, phone_e164, reason_code, severity, risk_score, trigger_excerpt,
           matched_rules_json, blocked_by, hit_count, active, blocked_at, last_attempt_at,
           unblocked_at, unblocked_by_staff_id, unblock_note, created_at, updated_at
         ) VALUES (?, ?, ?, 'manual_admin_block', 'high', 100, ?, '[]', ?, 1, 1, ?, ?, NULL, NULL, '', ?, ?)
         ON CONFLICT(tenant_id, phone_e164) DO UPDATE SET
           reason_code = 'manual_admin_block',
           severity = 'high',
           trigger_excerpt = excluded.trigger_excerpt,
           blocked_by = excluded.blocked_by,
           active = 1,
           blocked_at = excluded.blocked_at,
           last_attempt_at = excluded.last_attempt_at,
           unblocked_at = NULL,
           unblocked_by_staff_id = NULL,
           unblock_note = '',
           updated_at = excluded.updated_at`
      ).bind(
        blockId,
        principal.tenantId,
        phoneE164,
        note,
        `staff:${principal.username}`,
        nowIso,
        nowIso,
        nowIso,
        nowIso
      ),
      env.DB.prepare(
        `INSERT INTO whatsapp_security_events (
           id, tenant_id, phone_e164, event_type, severity, risk_score,
           matched_rules_json, message_excerpt, actor_staff_id, request_id, created_at
         ) VALUES (?, ?, ?, 'manual_block', 'high', 100, '[]', ?, ?, ?, ?)`
      ).bind(evtId, principal.tenantId, phoneE164, note, principal.staffId, meta.requestId, nowIso),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'security.phone_manual_blocked',
        resourceType: 'whatsapp_blocked_number',
        resourceId: phoneE164,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { reason: note },
      }),
    ]),
    env.RATE_LIMIT_KV
      ? env.RATE_LIMIT_KV.put(kvBlockKey(principal.tenantId, phoneE164), 'blocked:manual_admin_block', {
          expirationTtl: KV_BLOCK_TTL_SECONDS,
        })
      : Promise.resolve(),
  ]);

  return { phoneE164, active: true, reason: note };
}

export async function unblockPhone(
  env: AppEnv,
  principal: AuthPrincipal,
  rawPhone: string,
  note: string,
  meta: RequestMeta
) {
  const phoneE164 = normalizeWhatsAppSenderId(rawPhone);
  if (!isValidWhatsAppSenderId(phoneE164)) {
    throw new AppError(400, 'INVALID_PHONE', 'Invalid phone number or Meta BSUID.');
  }

  const existing = await env.DB.prepare(
    `SELECT id, active FROM whatsapp_blocked_numbers WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
  )
    .bind(principal.tenantId, phoneE164)
    .first<{ id: string; active: number }>();

  if (!existing) {
    throw new AppError(404, 'BLOCKED_NUMBER_NOT_FOUND', 'That phone number is not in this venue blocklist.');
  }

  const nowIso = new Date().toISOString();
  const evtId = `wse_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const cleanNote = note.trim().slice(0, 220) || 'Unblocked by administrator';

  await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `UPDATE whatsapp_blocked_numbers
         SET active = 0, unblocked_at = ?, unblocked_by_staff_id = ?, unblock_note = ?, updated_at = ?
         WHERE tenant_id = ? AND phone_e164 = ?`
      ).bind(nowIso, principal.staffId, cleanNote, nowIso, principal.tenantId, phoneE164),
      env.DB.prepare(
        `INSERT INTO whatsapp_security_events (
           id, tenant_id, phone_e164, event_type, severity, risk_score,
           matched_rules_json, message_excerpt, actor_staff_id, request_id, created_at
         ) VALUES (?, ?, ?, 'manual_unblock', 'info', 0, '[]', ?, ?, ?, ?)`
      ).bind(evtId, principal.tenantId, phoneE164, cleanNote, principal.staffId, meta.requestId, nowIso),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'security.phone_unblocked',
        resourceType: 'whatsapp_blocked_number',
        resourceId: phoneE164,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { note: cleanNote },
      }),
    ]),
    env.RATE_LIMIT_KV ? env.RATE_LIMIT_KV.delete(kvBlockKey(principal.tenantId, phoneE164)) : Promise.resolve(),
  ]);

  return { phoneE164, active: false, unblockedAt: nowIso, note: cleanNote };
}
