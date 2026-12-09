import {
  asPrincipalId,
  asTenantId,
  DomainError,
  type CreateVipBroadcastCampaignInput,
  type HumanTakeoverToggleInput,
  type PaymentCurrency,
  type SendHumanInboxReplyInput,
  type TenantId,
} from '@7star/contracts';
import {
  assertPermission,
  assertTenantScopedAccess,
  randomHex,
  recordAuditLog,
  timingSafeEqualStr,
  type AuthenticatedSession,
  type RequestAuditMeta,
} from '@7star/auth';
import {
  withHqAdminTransaction,
  withTenantTransaction,
  type DbPoolLike,
  type TransactionalDbClient,
} from '@7star/db';
import {
  unsealVaultSecret,
  type VaultKeyConfig,
  type VaultSecretKind,
} from '@7star/vault';
import {
  classifyComplianceKeyword,
  evaluatePromptInjectionShield,
  parseMetaWebhookEvents,
  runGeminiConciergeTurn,
  sendMetaWhatsAppTemplate,
  sendMetaWhatsAppText,
  verifyEdgeToCoreAttestation,
  verifyMetaHubSignature256,
  type ParsedInboundWhatsAppMessage,
  type PinnedConciergeToolExecutor,
} from '@7star/whatsapp-ai';
import type { HospitalityOpsService } from './hospitalityOpsService.ts';

const MAX_SENDER_TURNS_PER_MINUTE = 12;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1_000;

export interface WhatsAppConciergeConfig {
  readonly vault: VaultKeyConfig;
  readonly defaultMetaAppSecret?: string | undefined;
  readonly defaultMetaAccessToken?: string | undefined;
  readonly defaultMetaVerifyToken?: string | undefined;
  readonly defaultGeminiApiKey?: string | undefined;
  readonly edgeCoreSharedSecret?: string | undefined;
  readonly requireEdgeAttestation?: boolean | undefined;
  readonly enableDecisionPreScreen?: boolean | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

interface TenantWhatsAppSecrets {
  readonly tenantId: TenantId;
  readonly slug: string;
  readonly businessName: string;
  readonly whatsappPhoneNumberId: string;
  readonly whatsappVerifyToken: string;
  readonly metaAppSecret: string;
  readonly metaAccessToken: string | null;
  readonly geminiApiKey: string | null;
}

export class WhatsAppConciergeService {
  private readonly pool: DbPoolLike;
  private readonly hospitalityOps: HospitalityOpsService;
  private readonly cfg: WhatsAppConciergeConfig;

  constructor(
    pool: DbPoolLike,
    hospitalityOps: HospitalityOpsService,
    cfg: WhatsAppConciergeConfig
  ) {
    this.pool = pool;
    this.hospitalityOps = hospitalityOps;
    this.cfg = cfg;
  }

  private async resolveTenantIdByPhoneNumberId(phoneNumberId: string): Promise<{
    readonly tenantId: TenantId;
    readonly verifyToken: string;
  }> {
    return withHqAdminTransaction(
      this.pool,
      asPrincipalId('sys_whatsapp_router'),
      async (tx) => {
        const res = await tx.query<{
          id: string;
          whatsapp_verify_token: string;
          status: string;
        }>(
          `SELECT id, whatsapp_verify_token, status
           FROM hospitality.tenants
           WHERE whatsapp_phone_number_id = $1
           LIMIT 1`,
          [phoneNumberId.trim()]
        );
        const row = res.rows[0];
        if (!row) {
          throw new DomainError(
            404,
            'WHATSAPP_TENANT_NOT_FOUND',
            `No active venue is bound to Meta phone_number_id '${phoneNumberId}'.`
          );
        }
        if (row.status !== 'active') {
          throw new DomainError(403, 'TENANT_NOT_ACTIVE', 'Venue WhatsApp concierge is suspended.');
        }
        return {
          tenantId: asTenantId(row.id),
          verifyToken: row.whatsapp_verify_token,
        };
      }
    );
  }

  private async loadTenantWhatsAppSecrets(
    tx: TransactionalDbClient,
    tenantId: TenantId
  ): Promise<TenantWhatsAppSecrets> {
    const tRes = await tx.query<{
      slug: string;
      business_name: string;
      whatsapp_phone_number_id: string | null;
      whatsapp_verify_token: string;
      status: string;
    }>(
      `SELECT slug, business_name, whatsapp_phone_number_id, whatsapp_verify_token, status
       FROM hospitality.tenants
       WHERE id = $1
       LIMIT 1`,
      [tenantId]
    );
    const t = tRes.rows[0];
    if (!t || t.status !== 'active') {
      throw new DomainError(403, 'TENANT_NOT_ACTIVE', 'Venue is not active.');
    }

    const wanted: VaultSecretKind[] = [
      'meta_app_secret',
      'meta_whatsapp_token',
      'gemini_api_key',
    ];
    const vRes = await tx.query<{ secret_kind: VaultSecretKind; sealed_envelope: string }>(
      `SELECT secret_kind, sealed_envelope
       FROM platform.credential_vault
       WHERE product_slug = 'hospitality_os'
         AND tenant_id = $1
         AND secret_kind = ANY($2::text[])`,
      [tenantId, wanted]
    );

    const unsealed: Partial<Record<VaultSecretKind, string>> = {};
    for (const row of vRes.rows) {
      unsealed[row.secret_kind] = await unsealVaultSecret(this.cfg.vault, {
        product: 'hospitality_os',
        tenantId,
        secretKind: row.secret_kind,
        sealedEnvelope: row.sealed_envelope,
      });
    }

    return {
      tenantId,
      slug: t.slug,
      businessName: t.business_name,
      whatsappPhoneNumberId: t.whatsapp_phone_number_id ?? '',
      whatsappVerifyToken: t.whatsapp_verify_token,
      metaAppSecret: unsealed.meta_app_secret ?? this.cfg.defaultMetaAppSecret ?? '',
      metaAccessToken: unsealed.meta_whatsapp_token ?? this.cfg.defaultMetaAccessToken ?? null,
      geminiApiKey: unsealed.gemini_api_key ?? this.cfg.defaultGeminiApiKey ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // 1. Meta Webhook GET Challenge Verification (Constant-Time Token Check)
  // ---------------------------------------------------------------------------
  public async verifyWebhookChallenge(params: {
    readonly mode: string;
    readonly verifyToken: string;
    readonly challenge: string;
    readonly tenantIdHint?: string | undefined;
  }): Promise<string> {
    if (params.mode !== 'subscribe' || !params.verifyToken.trim()) {
      throw new DomainError(403, 'META_VERIFY_FORBIDDEN', 'Invalid Meta webhook hub.mode or verify_token.');
    }

    if (params.tenantIdHint?.trim()) {
      const tenantId = asTenantId(params.tenantIdHint);
      const expected = await withTenantTransaction(this.pool, tenantId, async (tx) => {
        const res = await tx.query<{ whatsapp_verify_token: string }>(
          `SELECT whatsapp_verify_token FROM hospitality.tenants WHERE id = $1 LIMIT 1`,
          [tenantId]
        );
        return res.rows[0]?.whatsapp_verify_token ?? '';
      });
      if (expected && (await timingSafeEqualStr(params.verifyToken, expected))) {
        return params.challenge;
      }
      throw new DomainError(403, 'META_VERIFY_FORBIDDEN', 'Tenant WhatsApp verify_token mismatch.');
    }

    const platformToken = (this.cfg.defaultMetaVerifyToken ?? '').trim();
    if (platformToken && (await timingSafeEqualStr(params.verifyToken, platformToken))) {
      return params.challenge;
    }

    throw new DomainError(403, 'META_VERIFY_FORBIDDEN', 'Meta verify_token verification failed.');
  }

  // ---------------------------------------------------------------------------
  // 2. Zero-Trust Meta WhatsApp Webhook Ingress Pipeline
  // ---------------------------------------------------------------------------
  public async handleWebhookIngress(params: {
    readonly rawBody: string;
    readonly metaSignatureHeader: string;
    readonly edgeTimestampHeader?: string | undefined;
    readonly edgeSignatureHeader?: string | undefined;
    readonly pathname: string;
    readonly meta: RequestAuditMeta;
  }) {
    if (this.cfg.requireEdgeAttestation || params.edgeSignatureHeader?.trim()) {
      if (!this.cfg.edgeCoreSharedSecret) {
        throw new DomainError(
          503,
          'EDGE_ATTESTATION_SECRET_UNCONFIGURED',
          'EDGE_CORE_SHARED_SECRET is required to verify Edge attestation.'
        );
      }
      await verifyEdgeToCoreAttestation({
        sharedSecret: this.cfg.edgeCoreSharedSecret,
        method: 'POST',
        pathname: params.pathname,
        rawBody: params.rawBody,
        timestampHeader: params.edgeTimestampHeader ?? '',
        signatureHeader: params.edgeSignatureHeader ?? '',
      });
    }

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(params.rawBody);
    } catch {
      throw new DomainError(400, 'INVALID_META_JSON', 'Malformed JSON in Meta WhatsApp webhook body.');
    }

    const events = parseMetaWebhookEvents(parsedPayload);
    if (events.length === 0) {
      // Status echoes (delivered/read) or empty batches still require valid platform signature if configured
      if (this.cfg.defaultMetaAppSecret) {
        await verifyMetaHubSignature256({
          rawBody: params.rawBody,
          signatureHeader: params.metaSignatureHeader,
          appSecret: this.cfg.defaultMetaAppSecret,
        });
      }
      return { processedCount: 0, outcomes: [] };
    }

    // Verify X-Hub-Signature-256 against each distinct phoneNumberId's tenant/platform Meta App Secret BEFORE processing!
    const verifiedPhoneIds = new Map<string, TenantId>();
    for (const ev of events) {
      if (verifiedPhoneIds.has(ev.phoneNumberId)) continue;
      const { tenantId } = await this.resolveTenantIdByPhoneNumberId(ev.phoneNumberId);
      const appSecret = await withTenantTransaction(this.pool, tenantId, async (tx) => {
        const secrets = await this.loadTenantWhatsAppSecrets(tx, tenantId);
        return secrets.metaAppSecret;
      });
      await verifyMetaHubSignature256({
        rawBody: params.rawBody,
        signatureHeader: params.metaSignatureHeader,
        appSecret,
      });
      verifiedPhoneIds.set(ev.phoneNumberId, tenantId);
    }

    const outcomes: Array<Record<string, unknown>> = [];
    for (const ev of events) {
      const tenantId = verifiedPhoneIds.get(ev.phoneNumberId)!;
      const out = await this.processSingleVerifiedMessage(tenantId, ev, params.meta);
      outcomes.push(out);
    }

    return {
      processedCount: outcomes.length,
      outcomes,
    };
  }

  private async dispatchAndRecordOutboundText(params: {
    readonly tenantId: TenantId;
    readonly threadId: string;
    readonly recipientPhoneE164: string;
    readonly phoneNumberId: string;
    readonly metaAccessToken: string | null;
    readonly direction: 'outbound_ai' | 'outbound_human';
    readonly bodyText: string;
    readonly interactionId?: string | null | undefined;
    readonly executedTools?: unknown;
  }): Promise<string> {
    let externalId = `local_${randomHex(12)}`;
    let deliveryStatus = 'queued_local';

    if (params.metaAccessToken && params.phoneNumberId) {
      const sent = await sendMetaWhatsAppText({
        phoneNumberId: params.phoneNumberId,
        accessToken: params.metaAccessToken,
        recipientPhoneE164: params.recipientPhoneE164,
        text: params.bodyText,
        fetchImpl: this.cfg.fetchImpl,
      });
      externalId = sent.externalMessageId;
      deliveryStatus = 'sent';
    }

    await withTenantTransaction(this.pool, params.tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO hospitality.wa_messages (
           id, tenant_id, thread_id, external_message_id, direction,
           message_type, body, tool_calls_json, delivery_status
         ) VALUES ($1, $2, $3, $4, $5, 'text', $6, $7::jsonb, $8)`,
        [
          `wam_${randomHex(12)}`,
          params.tenantId,
          params.threadId,
          externalId,
          params.direction,
          params.bodyText,
          JSON.stringify(params.executedTools ?? []),
          deliveryStatus,
        ]
      );

      if (params.interactionId !== undefined) {
        await tx.query(
          `UPDATE hospitality.wa_threads
           SET last_gemini_interaction_id = COALESCE($1, last_gemini_interaction_id),
               updated_at = NOW()
           WHERE id = $2`,
          [params.interactionId, params.threadId]
        );
      }
    });

    return externalId;
  }

  private async processSingleVerifiedMessage(
    tenantId: TenantId,
    ev: ParsedInboundWhatsAppMessage,
    meta: RequestAuditMeta
  ): Promise<Record<string, unknown>> {
    const complianceIntent = classifyComplianceKeyword(ev.messageText);
    const shield = evaluatePromptInjectionShield(ev.messageText);

    // Phase A: Short DB transaction (Deduplication, Quarantine, Compliance, Takeover & Atomic Quota)
    const phaseA = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const secrets = await this.loadTenantWhatsAppSecrets(tx, tenantId);

      // 1. Idempotent duplicate webhook delivery check
      const dupRes = await tx.query<{ id: string }>(
        `SELECT id FROM hospitality.wa_messages WHERE external_message_id = $1 LIMIT 1`,
        [ev.externalMessageId]
      );
      if (dupRes.rows[0]) {
        return { action: 'duplicate_ignored' as const };
      }

      // 2. Blocked / Quarantined attacker check (zero AI spend on banned numbers!)
      const blkRes = await tx.query<{ reason_code: string }>(
        `SELECT reason_code FROM hospitality.blocked_senders
         WHERE phone_e164 = $1 AND active = TRUE
         LIMIT 1`,
        [ev.senderPhoneE164]
      );
      if (blkRes.rows[0]) {
        return {
          action: 'blocked_sender_dropped' as const,
          reasonCode: blkRes.rows[0].reason_code,
        };
      }

      // 3. Upsert VIP Guest (with Meta v26 BSUID support) & WhatsApp Thread
      const guestRes = await tx.query<{ id: string; full_name: string }>(
        `INSERT INTO hospitality.guests (id, tenant_id, phone_e164, bsuid, full_name)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET
           bsuid = COALESCE(EXCLUDED.bsuid, hospitality.guests.bsuid),
           updated_at = NOW()
         RETURNING id, full_name`,
        [
          `gst_${randomHex(10)}`,
          tenantId,
          ev.senderPhoneE164,
          ev.senderBsuid,
          ev.senderDisplayName,
        ]
      );
      const guest = guestRes.rows[0]!;

      const threadRes = await tx.query<{
        id: string;
        ai_paused_active: boolean;
        last_gemini_interaction_id: string | null;
      }>(
        `INSERT INTO hospitality.wa_threads (
           id, tenant_id, phone_e164, bsuid, guest_name, last_inbound_at, unread_count
         ) VALUES ($1, $2, $3, $4, $5, NOW(), 0)
         ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET
           bsuid = COALESCE(EXCLUDED.bsuid, hospitality.wa_threads.bsuid),
           guest_name = CASE
             WHEN hospitality.wa_threads.guest_name = '' THEN EXCLUDED.guest_name
             ELSE hospitality.wa_threads.guest_name
           END,
           last_inbound_at = NOW(),
           updated_at = NOW()
         RETURNING id,
                   (ai_paused_until IS NOT NULL AND ai_paused_until > NOW()) AS ai_paused_active,
                   last_gemini_interaction_id`,
        [
          `wat_${randomHex(10)}`,
          tenantId,
          ev.senderPhoneE164,
          ev.senderBsuid,
          guest.full_name,
        ]
      );
      const thread = threadRes.rows[0]!;

      // Record inbound WhatsApp message atomically
      const inboundMsgId = `wam_${randomHex(12)}`;
      await tx.query(
        `INSERT INTO hospitality.wa_messages (
           id, tenant_id, thread_id, external_message_id, direction,
           message_type, body, risk_score, delivery_status
         ) VALUES ($1, $2, $3, $4, 'inbound', $5, $6, $7, 'received')`,
        [
          inboundMsgId,
          tenantId,
          thread.id,
          ev.externalMessageId,
          ev.messageType,
          ev.messageText,
          shield.riskScore,
        ]
      );

      // 4. Instant Deterministic STOP / START Marketing Compliance (Pre-Quota, Pre-AI!)
      if (complianceIntent === 'opt_out') {
        await tx.query(
          `UPDATE hospitality.guests
           SET marketing_opt_out = TRUE, marketing_opt_out_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [guest.id]
        );
        await recordAuditLog(tx, {
          productSlug: 'hospitality_os',
          tenantId,
          actorPrincipalId: null,
          actorRole: 'whatsapp_guest',
          action: 'hospitality.wa_marketing_opt_out',
          resourceType: 'guest',
          resourceId: guest.id,
          meta,
          details: { phoneE164: ev.senderPhoneE164 },
        });
        return {
          action: 'send_static_reply' as const,
          kind: 'opt_out_confirmed' as const,
          secrets,
          threadId: thread.id,
          replyText: `You have been unsubscribed from promotional broadcasts at ${secrets.businessName}. You may still place orders anytime, or reply START to re-enable VIP offers.`,
        };
      }

      if (complianceIntent === 'opt_in') {
        await tx.query(
          `UPDATE hospitality.guests
           SET marketing_opt_out = FALSE, marketing_opt_out_at = NULL, updated_at = NOW()
           WHERE id = $1`,
          [guest.id]
        );
        return {
          action: 'send_static_reply' as const,
          kind: 'opt_in_confirmed' as const,
          secrets,
          threadId: thread.id,
          replyText: `Welcome back! VIP offers and event invites from ${secrets.businessName} are now active. Reply STOP anytime to opt out.`,
        };
      }

      // 5. Human Manager Takeover Suppression (AI stays silent while human manager owns thread!)
      if (thread.ai_paused_active) {
        await tx.query(
          `UPDATE hospitality.wa_threads
           SET unread_count = unread_count + 1, updated_at = NOW()
           WHERE id = $1`,
          [thread.id]
        );
        return {
          action: 'suppressed_human_takeover' as const,
          threadId: thread.id,
        };
      }

      // 6. Layer 1 Anti-Hack Shield (Prompt Injection, Fake M-Pesa SMS Spoof, SQLi/XSS, Cross-Tenant Probe)
      if (shield.blocked) {
        await recordAuditLog(tx, {
          productSlug: 'hospitality_os',
          tenantId,
          actorPrincipalId: null,
          actorRole: 'whatsapp_guest',
          action: 'hospitality.wa_prompt_attack_blocked',
          resourceType: 'wa_thread',
          resourceId: thread.id,
          meta,
          details: {
            reasonCode: shield.reasonCode,
            riskScore: shield.riskScore,
            phoneE164: ev.senderPhoneE164,
          },
        });

        if (shield.reasonCode === 'fake_mpesa_sms_spoof') {
          return {
            action: 'send_static_reply' as const,
            kind: 'fake_payment_spoof_blocked' as const,
            secrets,
            threadId: thread.id,
            replyText: `Security Notice: ${secrets.businessName} never confirms payments from pasted SMS text. Orders dispatch automatically only when Safaricom M-Pesa, Visa/Stripe, or PayPal verifies settlement directly with our server.`,
          };
        }

        // High-severity injection/exploit attempts (>= 95) immediately quarantine sender!
        if (shield.riskScore >= 95) {
          await tx.query(
            `INSERT INTO hospitality.blocked_senders (
               id, tenant_id, phone_e164, reason_code, risk_score, trigger_excerpt, active
             ) VALUES ($1, $2, $3, $4, $5, $6, TRUE)
             ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET
               reason_code = EXCLUDED.reason_code,
               risk_score = EXCLUDED.risk_score,
               trigger_excerpt = EXCLUDED.trigger_excerpt,
               active = TRUE`,
            [
              `blk_${randomHex(10)}`,
              tenantId,
              ev.senderPhoneE164,
              shield.reasonCode ?? 'prompt_attack',
              shield.riskScore,
              shield.normalizedText.slice(0, 180),
            ]
          );
        }

        return {
          action: 'attack_quarantined' as const,
          reasonCode: shield.reasonCode,
          riskScore: shield.riskScore,
        };
      }

      // 7. Atomic Per-Tenant & Per-Sender AI Quota Enforcement (Anti-DoS / Anti-Wallet-Drain)
      const qRes = await tx.query<{
        max_ai_turns_per_min: number;
        max_ai_turns_per_day: number;
        is_throttled: boolean;
      }>(
        `SELECT max_ai_turns_per_min, max_ai_turns_per_day, is_throttled
         FROM hospitality.tenant_quotas
         WHERE tenant_id = $1
         LIMIT 1`,
        [tenantId]
      );
      const quota = qRes.rows[0] ?? {
        max_ai_turns_per_min: 60,
        max_ai_turns_per_day: 10_000,
        is_throttled: false,
      };

      if (quota.is_throttled) {
        return {
          action: 'send_static_reply' as const,
          kind: 'tenant_throttled' as const,
          secrets,
          threadId: thread.id,
          replyText: `Thank you for messaging ${secrets.businessName}. Our automated concierge is temporarily paused — our floor team has received your message in the live inbox.`,
        };
      }

      const nowIso = new Date().toISOString();
      const minuteBucket = nowIso.slice(0, 16); // YYYY-MM-DDTHH:MM
      const dayBucket = nowIso.slice(0, 10); // YYYY-MM-DD

      const bumpBucket = async (kind: 'sender_minute' | 'tenant_minute' | 'tenant_day', key: string) => {
        const bRes = await tx.query<{ turn_count: number }>(
          `INSERT INTO hospitality.ai_turn_counters (tenant_id, bucket_kind, bucket_key, turn_count)
           VALUES ($1, $2, $3, 1)
           ON CONFLICT (tenant_id, bucket_kind, bucket_key) DO UPDATE SET
             turn_count = hospitality.ai_turn_counters.turn_count + 1,
             updated_at = NOW()
           RETURNING turn_count`,
          [tenantId, kind, key]
        );
        return Number(bRes.rows[0]?.turn_count ?? 1);
      };

      const senderMinCount = await bumpBucket('sender_minute', `${minuteBucket}:${ev.senderPhoneE164}`);
      const tenantMinCount = await bumpBucket('tenant_minute', minuteBucket);
      const tenantDayCount = await bumpBucket('tenant_day', dayBucket);

      if (
        senderMinCount > MAX_SENDER_TURNS_PER_MINUTE ||
        tenantMinCount > Number(quota.max_ai_turns_per_min) ||
        tenantDayCount > Number(quota.max_ai_turns_per_day)
      ) {
        return {
          action: 'rate_limited' as const,
          senderMinCount,
          tenantMinCount,
        };
      }

      return {
        action: 'run_ai_turn' as const,
        secrets,
        guestId: guest.id,
        guestName: guest.full_name,
        threadId: thread.id,
        previousInteractionId: thread.last_gemini_interaction_id,
        sanitizedInput: shield.normalizedText,
      };
    });

    if (
      phaseA.action === 'duplicate_ignored' ||
      phaseA.action === 'blocked_sender_dropped' ||
      phaseA.action === 'suppressed_human_takeover' ||
      phaseA.action === 'attack_quarantined' ||
      phaseA.action === 'rate_limited'
    ) {
      return phaseA;
    }

    if (phaseA.action === 'send_static_reply') {
      const outboundId = await this.dispatchAndRecordOutboundText({
        tenantId,
        threadId: phaseA.threadId,
        recipientPhoneE164: ev.senderPhoneE164,
        phoneNumberId: phaseA.secrets.whatsappPhoneNumberId,
        metaAccessToken: phaseA.secrets.metaAccessToken,
        direction: 'outbound_ai',
        bodyText: phaseA.replyText,
      });
      return {
        action: phaseA.kind,
        threadId: phaseA.threadId,
        outboundExternalMessageId: outboundId,
      };
    }

    // Phase B: Capability-Pinned Gemini 4 Hydrogen Tool Loop (OUTSIDE DB transaction!)
    const pinnedExecutor = this.createPinnedToolExecutor({
      tenantId,
      guestId: phaseA.guestId,
      guestName: phaseA.guestName,
      guestPhoneE164: ev.senderPhoneE164,
      threadId: phaseA.threadId,
      meta,
    });

    const aiTurn = await runGeminiConciergeTurn({
      apiKey: phaseA.secrets.geminiApiKey,
      enableDecisionPreScreen: this.cfg.enableDecisionPreScreen,
      businessName: phaseA.secrets.businessName,
      guestName: phaseA.guestName,
      guestMessage: phaseA.sanitizedInput,
      previousInteractionId: phaseA.previousInteractionId,
      executor: pinnedExecutor,
      fetchImpl: this.cfg.fetchImpl,
    });

    const outboundId = await this.dispatchAndRecordOutboundText({
      tenantId,
      threadId: phaseA.threadId,
      recipientPhoneE164: ev.senderPhoneE164,
      phoneNumberId: phaseA.secrets.whatsappPhoneNumberId,
      metaAccessToken: phaseA.secrets.metaAccessToken,
      direction: 'outbound_ai',
      bodyText: aiTurn.replyText,
      interactionId: aiTurn.interactionId,
      executedTools: aiTurn.executedTools,
    });

    return {
      action: 'ai_replied' as const,
      threadId: phaseA.threadId,
      outboundExternalMessageId: outboundId,
      executedTools: aiTurn.executedTools,
      usedFallback: aiTurn.usedFallback,
      blockedByDecisionGuardrail: aiTurn.blockedByDecisionGuardrail,
    };
  }

  /**
   * Builds a strictly capability-pinned tool executor where `tenantId`, `guestId`,
   * and `guestPhoneE164` are sealed inside a server closure and can NEVER be altered
   * by LLM tool arguments.
   */
  private createPinnedToolExecutor(ctx: {
    readonly tenantId: TenantId;
    readonly guestId: string;
    readonly guestName: string;
    readonly guestPhoneE164: string;
    readonly threadId: string;
    readonly meta: RequestAuditMeta;
  }): PinnedConciergeToolExecutor {
    return {
      browseMenu: async ({ category }) => {
        const items = await this.hospitalityOps.listCatalogItems(ctx.tenantId, {
          onlyAvailable: true,
        });
        if (!category?.trim()) return items;
        const needle = category.trim().toLowerCase();
        return items.filter((i) => i.category.toLowerCase().includes(needle));
      },

      createPayFirstCheckoutOrder: async ({
        tableLabel,
        paymentMethod,
        currency,
        items,
      }) => {
        const catalog = await this.hospitalityOps.listCatalogItems(ctx.tenantId, {
          onlyAvailable: true,
        });
        const resolvedLines = items.map((reqItem) => {
          const needle = reqItem.skuOrItemId.trim().toLowerCase();
          const found = catalog.find(
            (c) => c.id.toLowerCase() === needle || c.sku.toLowerCase() === needle
          );
          if (!found) {
            throw new DomainError(
              404,
              'CATALOG_ITEM_NOT_FOUND',
              `Menu item '${reqItem.skuOrItemId}' is not available.`
            );
          }
          return { catalogItemId: found.id, quantity: reqItem.quantity };
        });

        const order = await this.hospitalityOps.createPayFirstOrder({
          session: null,
          rawTenantId: ctx.tenantId,
          sourceChannel: 'whatsapp_ai',
          input: {
            idempotencyKey: `wa_ord_${ctx.threadId}_${randomHex(8)}`,
            tableLabel,
            guestName: ctx.guestName,
            guestPhone: ctx.guestPhoneE164,
            items: resolvedLines,
          },
          meta: ctx.meta,
        });

        const checkout = await this.hospitalityOps.initiateOrderCheckout({
          rawTenantId: ctx.tenantId,
          orderId: order.orderId,
          input: {
            paymentMethod,
            currency: currency as PaymentCurrency,
            customerPhone: ctx.guestPhoneE164,
            stripeMode: 'checkout_session',
          },
          meta: ctx.meta,
        });

        return {
          orderId: order.orderId,
          orderRef: order.orderRef,
          status: 'pending_payment',
          totalKes: order.totalKes,
          paymentMethod: checkout.paymentMethod,
          currency: checkout.currency,
          decimalAmount: checkout.decimalAmount,
          checkoutUrl: checkout.checkoutUrl,
          customerMessage: checkout.customerMessage,
          kdsDispatched: false,
        };
      },

      checkOrderPaymentStatus: async ({ orderRefOrId }) => {
        // IDOR GUARD: Explicitly filters by `guest_id = ctx.guestId` so one guest can NEVER probe another guest's order!
        return withTenantTransaction(this.pool, ctx.tenantId, async (tx) => {
          const res = await tx.query<{
            id: string;
            order_ref: string;
            table_label: string;
            total_kes: number;
            paid_kes: number;
            status: string;
          }>(
            `SELECT id, order_ref, table_label, total_kes, paid_kes, status
             FROM hospitality.orders
             WHERE guest_id = $1
               AND (id = $2 OR upper(order_ref) = upper($2))
             LIMIT 1`,
            [ctx.guestId, orderRefOrId.trim()]
          );
          const ord = res.rows[0];
          if (!ord) {
            return { found: false, message: 'No matching order found for your WhatsApp number.' };
          }
          return {
            found: true,
            orderRef: ord.order_ref,
            tableLabel: ord.table_label,
            totalKes: Number(ord.total_kes),
            paidKes: Number(ord.paid_kes),
            status: ord.status,
          };
        });
      },

      reserveVipBooth: async ({ zoneNameOrId, partySize, reservationDate, timeSlot }) => {
        const zones = await this.hospitalityOps.listVenueZones(ctx.tenantId);
        const needle = zoneNameOrId.trim().toLowerCase();
        const zone = zones.find(
          (z) => z.id.toLowerCase() === needle || z.name.toLowerCase().includes(needle)
        );
        if (!zone) {
          throw new DomainError(404, 'VENUE_ZONE_NOT_FOUND', `Zone '${zoneNameOrId}' not found.`);
        }
        return this.hospitalityOps.createReservation({
          session: null,
          rawTenantId: ctx.tenantId,
          input: {
            zoneId: zone.id,
            guestName: ctx.guestName,
            guestPhone: ctx.guestPhoneE164,
            partySize,
            reservationDate,
            timeSlot,
          },
          meta: ctx.meta,
        });
      },

      lookupGuestVipTier: async () => {
        return withTenantTransaction(this.pool, ctx.tenantId, async (tx) => {
          const res = await tx.query<{
            vip_tier: string;
            loyalty_points: number;
            lifetime_spend_kes: string;
            visit_count: number;
          }>(
            `SELECT vip_tier, loyalty_points, lifetime_spend_kes::text, visit_count
             FROM hospitality.guests
             WHERE id = $1
             LIMIT 1`,
            [ctx.guestId]
          );
          const g = res.rows[0];
          return {
            vipTier: g?.vip_tier ?? 'silver',
            loyaltyPoints: Number(g?.loyalty_points ?? 0),
            lifetimeSpendKes: Number(g?.lifetime_spend_kes ?? 0),
            visitCount: Number(g?.visit_count ?? 0),
          };
        });
      },

      escalateToHumanManager: async ({ reason }) => {
        return withTenantTransaction(this.pool, ctx.tenantId, async (tx) => {
          await tx.query(
            `UPDATE hospitality.wa_threads
             SET ai_paused_until = NOW() + INTERVAL '120 minutes',
                 escalation_reason = $1,
                 unread_count = unread_count + 1,
                 updated_at = NOW()
             WHERE id = $2`,
            [reason.slice(0, 240), ctx.threadId]
          );
          await recordAuditLog(tx, {
            productSlug: 'hospitality_os',
            tenantId: ctx.tenantId,
            actorPrincipalId: null,
            actorRole: 'ai_concierge',
            action: 'hospitality.wa_escalated_to_manager',
            resourceType: 'wa_thread',
            resourceId: ctx.threadId,
            meta: ctx.meta,
            details: { reason },
          });
          return { escalated: true, aiPausedMinutes: 120 };
        });
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Manager Human Takeover Inbox (24-Hour Meta Window Enforced)
  // ---------------------------------------------------------------------------
  public async listInboxThreads(session: AuthenticatedSession, rawTenantId: string) {
    const tenantId = asTenantId(rawTenantId);
    assertTenantScopedAccess(session, 'hospitality_os', tenantId);
    assertPermission(session, 'inbox:read');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const res = await tx.query(
        `SELECT id, phone_e164, bsuid, guest_name, last_inbound_at, ai_paused_until,
                (ai_paused_until IS NOT NULL AND ai_paused_until > NOW()) AS human_takeover_active,
                escalation_reason, unread_count, updated_at
         FROM hospitality.wa_threads
         ORDER BY updated_at DESC
         LIMIT 100`
      );
      return res.rows;
    });
  }

  public async getThreadMessages(
    session: AuthenticatedSession,
    rawTenantId: string,
    threadId: string
  ) {
    const tenantId = asTenantId(rawTenantId);
    assertTenantScopedAccess(session, 'hospitality_os', tenantId);
    assertPermission(session, 'inbox:read');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const th = await tx.query<{ id: string }>(
        `SELECT id FROM hospitality.wa_threads WHERE id = $1 LIMIT 1`,
        [threadId]
      );
      if (!th.rows[0]) {
        throw new DomainError(404, 'WA_THREAD_NOT_FOUND', `WhatsApp thread '${threadId}' was not found.`);
      }
      const msgs = await tx.query(
        `SELECT id, external_message_id, direction, message_type, body,
                tool_calls_json, risk_score, delivery_status, created_at
         FROM hospitality.wa_messages
         WHERE thread_id = $1
         ORDER BY created_at ASC`,
        [threadId]
      );
      return msgs.rows;
    });
  }

  public async toggleHumanTakeover(params: {
    readonly session: AuthenticatedSession;
    readonly rawTenantId: string;
    readonly threadId: string;
    readonly input: HumanTakeoverToggleInput;
    readonly meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
    assertPermission(params.session, 'inbox:reply');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const upd = await tx.query<{ id: string; ai_paused_until: Date | string | null }>(
        `UPDATE hospitality.wa_threads
         SET ai_paused_until = CASE
               WHEN $1::int <= 0 THEN NULL
               ELSE NOW() + make_interval(mins => $1::int)
             END,
             human_takeover_by_principal_id = CASE WHEN $1::int <= 0 THEN NULL ELSE $2 END,
             escalation_reason = CASE WHEN $1::int <= 0 THEN '' ELSE $3 END,
             updated_at = NOW()
         WHERE id = $4
         RETURNING id, ai_paused_until`,
        [
          params.input.pausedMinutes,
          params.session.principalId,
          params.input.reason,
          params.threadId,
        ]
      );
      const row = upd.rows[0];
      if (!row) {
        throw new DomainError(404, 'WA_THREAD_NOT_FOUND', `WhatsApp thread '${params.threadId}' was not found.`);
      }

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: params.session.principalId,
        actorRole: params.session.role,
        action: 'hospitality.wa_human_takeover_toggled',
        resourceType: 'wa_thread',
        resourceId: row.id,
        meta: params.meta,
        details: { pausedMinutes: params.input.pausedMinutes, reason: params.input.reason },
      });

      return {
        threadId: row.id,
        humanTakeoverActive: params.input.pausedMinutes > 0,
        aiPausedUntil: row.ai_paused_until,
      };
    });
  }

  public async sendHumanInboxReply(params: {
    readonly session: AuthenticatedSession;
    readonly rawTenantId: string;
    readonly threadId: string;
    readonly input: SendHumanInboxReplyInput;
    readonly meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
    assertPermission(params.session, 'inbox:reply');

    const preflight = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const secrets = await this.loadTenantWhatsAppSecrets(tx, tenantId);
      const thRes = await tx.query<{
        id: string;
        phone_e164: string;
        last_inbound_at: Date | string | null;
      }>(
        `SELECT id, phone_e164, last_inbound_at
         FROM hospitality.wa_threads
         WHERE id = $1
         LIMIT 1`,
        [params.threadId]
      );
      const th = thRes.rows[0];
      if (!th) {
        throw new DomainError(404, 'WA_THREAD_NOT_FOUND', `WhatsApp thread '${params.threadId}' was not found.`);
      }

      const lastInboundMs = th.last_inbound_at ? new Date(th.last_inbound_at).getTime() : 0;
      const within24h = lastInboundMs > 0 && Date.now() - lastInboundMs <= TWENTY_FOUR_HOURS_MS;

      if (!params.input.templateName && !within24h) {
        throw new DomainError(
          422,
          'WHATSAPP_24H_WINDOW_EXPIRED',
          'Meta 24-hour customer care window has expired; use an approved WhatsApp template to message this guest.'
        );
      }

      let templateBodyText = '';
      if (params.input.templateName) {
        const tplRes = await tx.query<{ body_text: string; meta_status: string }>(
          `SELECT body_text, meta_status
           FROM hospitality.wa_templates
           WHERE template_name = $1 AND language_code = $2
           LIMIT 1`,
          [params.input.templateName, params.input.languageCode]
        );
        const tpl = tplRes.rows[0];
        if (!tpl || tpl.meta_status !== 'approved') {
          throw new DomainError(
            422,
            'TEMPLATE_NOT_META_APPROVED',
            `Template '${params.input.templateName}' is not approved by Meta.`
          );
        }
        templateBodyText = tpl.body_text;
      }

      return { secrets, thread: th, templateBodyText };
    });

    // External Meta Graph API call OUTSIDE DB transaction
    let externalId = `local_hum_${randomHex(10)}`;
    let renderedBody = params.input.text ?? `[Template: ${params.input.templateName}] ${preflight.templateBodyText}`;

    if (preflight.secrets.metaAccessToken && preflight.secrets.whatsappPhoneNumberId) {
      if (params.input.templateName) {
        const sent = await sendMetaWhatsAppTemplate({
          phoneNumberId: preflight.secrets.whatsappPhoneNumberId,
          accessToken: preflight.secrets.metaAccessToken,
          recipientPhoneE164: preflight.thread.phone_e164,
          templateName: params.input.templateName,
          languageCode: params.input.languageCode,
          bodyParameters: params.input.templateBodyParams,
          fetchImpl: this.cfg.fetchImpl,
        });
        externalId = sent.externalMessageId;
      } else {
        renderedBody = params.input.text!;
        const sent = await sendMetaWhatsAppText({
          phoneNumberId: preflight.secrets.whatsappPhoneNumberId,
          accessToken: preflight.secrets.metaAccessToken,
          recipientPhoneE164: preflight.thread.phone_e164,
          text: renderedBody,
          fetchImpl: this.cfg.fetchImpl,
        });
        externalId = sent.externalMessageId;
      }
    }

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const msgId = `wam_${randomHex(12)}`;
      await tx.query(
        `INSERT INTO hospitality.wa_messages (
           id, tenant_id, thread_id, external_message_id, direction,
           message_type, body, delivery_status
         ) VALUES ($1, $2, $3, $4, 'outbound_human', $5, $6, 'sent')`,
        [
          msgId,
          tenantId,
          preflight.thread.id,
          externalId,
          params.input.templateName ? 'template' : 'text',
          renderedBody,
        ]
      );

      await tx.query(
        `UPDATE hospitality.wa_threads
         SET unread_count = 0,
             ai_paused_until = CASE
               WHEN $1::int > 0 THEN GREATEST(COALESCE(ai_paused_until, NOW()), NOW() + make_interval(mins => $1::int))
               ELSE ai_paused_until
             END,
             human_takeover_by_principal_id = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [params.input.pauseAiMinutes, params.session.principalId, preflight.thread.id]
      );

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: params.session.principalId,
        actorRole: params.session.role,
        action: 'hospitality.wa_human_reply_sent',
        resourceType: 'wa_thread',
        resourceId: preflight.thread.id,
        meta: params.meta,
        details: { messageId: msgId, usedTemplate: Boolean(params.input.templateName) },
      });

      return {
        messageId: msgId,
        externalMessageId: externalId,
        threadId: preflight.thread.id,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Opt-In Segmented VIP Broadcasts (Hard SQL Opt-Out Gate + Daily Quota Cap)
  // ---------------------------------------------------------------------------
  public async listTemplates(session: AuthenticatedSession, rawTenantId: string) {
    const tenantId = asTenantId(rawTenantId);
    assertTenantScopedAccess(session, 'hospitality_os', tenantId);
    assertPermission(session, 'inbox:read');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const res = await tx.query(
        `SELECT id, template_name, language_code, category, body_text, meta_status
         FROM hospitality.wa_templates
         ORDER BY template_name ASC`
      );
      return res.rows;
    });
  }

  public async createAndSendVipBroadcast(params: {
    readonly session: AuthenticatedSession;
    readonly rawTenantId: string;
    readonly input: CreateVipBroadcastCampaignInput;
    readonly meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
    assertPermission(params.session, 'broadcasts:send');

    const prepared = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const secrets = await this.loadTenantWhatsAppSecrets(tx, tenantId);

      const qRes = await tx.query<{ daily_broadcast_limit: number; is_throttled: boolean }>(
        `SELECT daily_broadcast_limit, is_throttled
         FROM hospitality.tenant_quotas
         WHERE tenant_id = $1
         LIMIT 1`,
        [tenantId]
      );
      const quota = qRes.rows[0] ?? { daily_broadcast_limit: 5, is_throttled: false };
      if (quota.is_throttled) {
        throw new DomainError(429, 'TENANT_THROTTLED', 'Venue messaging is currently throttled by HQ.');
      }

      if (!params.input.dryRun) {
        const usedRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM hospitality.wa_campaigns
           WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
             AND status <> 'cancelled'`
        );
        if (Number(usedRes.rows[0]?.cnt ?? 0) >= Number(quota.daily_broadcast_limit)) {
          throw new DomainError(
            429,
            'DAILY_BROADCAST_QUOTA_EXCEEDED',
            `Daily broadcast campaign limit (${quota.daily_broadcast_limit}) reached for this venue.`
          );
        }
      }

      const tplRes = await tx.query<{
        id: string;
        template_name: string;
        language_code: string;
        meta_status: string;
      }>(
        `SELECT id, template_name, language_code, meta_status
         FROM hospitality.wa_templates
         WHERE id = $1
         LIMIT 1`,
        [params.input.templateId]
      );
      const tpl = tplRes.rows[0];
      if (!tpl) {
        throw new DomainError(404, 'WA_TEMPLATE_NOT_FOUND', `Template '${params.input.templateId}' not found.`);
      }
      if (tpl.meta_status !== 'approved') {
        throw new DomainError(
          422,
          'TEMPLATE_NOT_META_APPROVED',
          `Template '${tpl.template_name}' has status '${tpl.meta_status}' and cannot be broadcast.`
        );
      }

      // HARD PRIVACY INVARIANT: marketing_opt_out = FALSE is enforced in every SQL segment query!
      let audienceSql = `SELECT id, phone_e164, full_name, vip_tier FROM hospitality.guests WHERE marketing_opt_out = FALSE`;
      const sqlParams: unknown[] = [];

      if (params.input.segment === 'gold_plus_vip') {
        audienceSql += ` AND vip_tier IN ('gold', 'platinum', 'diamond')`;
      } else if (params.input.segment === 'birthday_month') {
        const mm =
          params.input.birthdayMonthMm ??
          String(new Date().getUTCMonth() + 1).padStart(2, '0');
        sqlParams.push(`${mm}-%`);
        audienceSql += ` AND birthday_mmdd LIKE $1`;
      } else if (params.input.segment === 'winback_21d') {
        audienceSql += ` AND (last_visit_at IS NULL OR last_visit_at <= NOW() - INTERVAL '21 days')`;
      }
      audienceSql += ` ORDER BY lifetime_spend_kes DESC, id ASC LIMIT 500`;

      const audRes = await tx.query<{
        id: string;
        phone_e164: string;
        full_name: string;
        vip_tier: string;
      }>(audienceSql, sqlParams);

      if (params.input.dryRun) {
        return {
          dryRun: true as const,
          template: tpl,
          recipients: audRes.rows,
          secrets,
          campaignId: null,
        };
      }

      const campaignId = `cmp_${randomHex(12)}`;
      await tx.query(
        `INSERT INTO hospitality.wa_campaigns (
           id, tenant_id, template_id, name, segment_type,
           total_recipients, sent_count, failed_count, status
         ) VALUES ($1, $2, $3, $4, $5, $6, 0, 0, 'sending')`,
        [
          campaignId,
          tenantId,
          tpl.id,
          params.input.name,
          params.input.segment,
          audRes.rows.length,
        ]
      );

      return {
        dryRun: false as const,
        template: tpl,
        recipients: audRes.rows,
        secrets,
        campaignId,
      };
    });

    if (prepared.dryRun) {
      return {
        dryRun: true as const,
        segment: params.input.segment,
        eligibleRecipients: prepared.recipients.length,
        templateName: prepared.template.template_name,
      };
    }

    // Dispatch Meta approved template messages OUTSIDE PostgreSQL transaction!
    let sentCount = 0;
    let failedCount = 0;

    for (const guest of prepared.recipients) {
      try {
        if (prepared.secrets.metaAccessToken && prepared.secrets.whatsappPhoneNumberId) {
          await sendMetaWhatsAppTemplate({
            phoneNumberId: prepared.secrets.whatsappPhoneNumberId,
            accessToken: prepared.secrets.metaAccessToken,
            recipientPhoneE164: guest.phone_e164,
            templateName: prepared.template.template_name,
            languageCode: prepared.template.language_code,
            bodyParameters: [guest.full_name],
            fetchImpl: this.cfg.fetchImpl,
          });
        }
        sentCount += 1;
      } catch {
        failedCount += 1;
      }
    }

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      await tx.query(
        `UPDATE hospitality.wa_campaigns
         SET sent_count = $1,
             failed_count = $2,
             status = 'completed'
         WHERE id = $3`,
        [sentCount, failedCount, prepared.campaignId]
      );

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: params.session.principalId,
        actorRole: params.session.role,
        action: 'hospitality.wa_vip_broadcast_completed',
        resourceType: 'wa_campaign',
        resourceId: prepared.campaignId!,
        meta: params.meta,
        details: {
          segment: params.input.segment,
          templateName: prepared.template.template_name,
          totalRecipients: prepared.recipients.length,
          sentCount,
          failedCount,
        },
      });

      return {
        dryRun: false as const,
        campaignId: prepared.campaignId!,
        name: params.input.name,
        segment: params.input.segment,
        templateName: prepared.template.template_name,
        totalRecipients: prepared.recipients.length,
        sentCount,
        failedCount,
        status: 'completed' as const,
      };
    });
  }
}
