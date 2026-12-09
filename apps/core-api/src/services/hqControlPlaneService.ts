import {
  asTenantId,
  assertValidClientHostname,
  buildClientSubdomain,
  DomainError,
  PLAN_TIER_QUOTAS,
  PRODUCT_CATALOG,
  type CreateLeadDealInput,
  type InitiateHqInvoiceCheckoutInput,
  type IssueHqInvoiceInput,
  type PaymentCurrency,
  type PlanTier,
  type ProductSlug,
  type ProvisionProductTenantInput,
  type SealTenantCredentialInput,
  type SettleHqInvoiceInput,
  type UpdateTenantQuotaGovernanceInput,
  type UpdateTenantStatusInput,
} from '@7star/contracts';
import {
  assertHqFounderAccess,
  assertStrongPassword,
  hashPasswordPbkdf2,
  randomHex,
  recordAuditLog,
  sha256Hex,
  type AuthenticatedSession,
  type RequestAuditMeta,
} from '@7star/auth';
import { withHqAdminTransaction, type DbPoolLike } from '@7star/db';
import {
  captureAndVerifyPayPalOrder,
  createPayPalOrder,
  createStripeCardCheckout,
  extractStripeSettlementFromEvent,
  initiateDarajaStkPush,
  quoteMinorUnitsFromKes,
  verifyStripeWebhookSignature,
} from '@7star/payments';
import { sealVaultSecret, type VaultKeyConfig } from '@7star/vault';
import type { PlatformPaymentRailsConfig } from './paymentRailsConfig.ts';

export interface HqControlPlaneConfig {
  readonly platformBaseDomain?: string | undefined;
  readonly vault: VaultKeyConfig;
  readonly paymentRails?: PlatformPaymentRailsConfig | undefined;
}

function mapHqPaymentMethodToProvider(
  method: SettleHqInvoiceInput['paymentMethod']
): 'daraja' | 'stripe' | 'paypal' | 'manual_pos' | 'bank' {
  switch (method) {
    case 'mpesa_stk':
    case 'mpesa_c2b':
      return 'daraja';
    case 'stripe_card':
      return 'stripe';
    case 'paypal_order':
      return 'paypal';
    case 'bank_transfer':
      return 'bank';
    default:
      return 'manual_pos';
  }
}

export class HqControlPlaneService {
  private readonly pool: DbPoolLike;
  private readonly cfg: HqControlPlaneConfig;

  constructor(pool: DbPoolLike, cfg: HqControlPlaneConfig) {
    this.pool = pool;
    this.cfg = cfg;
  }

  private get baseDomain(): string {
    return this.cfg.platformBaseDomain ?? '7starlabs.com';
  }

  public async getCompanyOverview(session: AuthenticatedSession) {
    assertHqFounderAccess(session);

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const mrrRes = await tx.query<{ active_subs: string; active_mrr_kes: string }>(
        `SELECT COUNT(*)::text AS active_subs,
                COALESCE(SUM(monthly_retainer_kes), 0)::text AS active_mrr_kes
         FROM hq.subscriptions
         WHERE billing_status IN ('active', 'trialing')`
      );
      const revRes = await tx.query<{ collected_kes: string }>(
        `SELECT COALESCE(SUM(amount_kes), 0)::text AS collected_kes FROM hq.payment_ledger`
      );
      const pendingInvRes = await tx.query<{ pending_count: string; pending_kes: string }>(
        `SELECT COUNT(*)::text AS pending_count,
                COALESCE(SUM(total_amount_kes), 0)::text AS pending_kes
         FROM hq.invoices
         WHERE status = 'pending'`
      );
      const fleetRes = await tx.query<{
        product_slug: ProductSlug;
        total: string;
        active: string;
        suspended: string;
        throttled: string;
      }>(
        `SELECT product_slug,
                COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE status = 'active')::text AS active,
                COUNT(*) FILTER (WHERE status = 'suspended')::text AS suspended,
                COUNT(*) FILTER (WHERE is_throttled = TRUE)::text AS throttled
         FROM hq.product_tenants
         GROUP BY product_slug
         ORDER BY product_slug`
      );
      const leadRes = await tx.query<{ open_leads: string; converted_leads: string }>(
        `SELECT COUNT(*) FILTER (WHERE stage IN ('new', 'qualified', 'pilot_checkout'))::text AS open_leads,
                COUNT(*) FILTER (WHERE stage = 'converted')::text AS converted_leads
         FROM hq.leads`
      );
      const drRes = await tx.query<{
        stamp: string;
        offhost_ok: boolean;
        restore_verified: boolean;
        created_at: Date | string;
      }>(
        `SELECT stamp, offhost_ok, restore_verified, created_at
         FROM hq.dr_backup_runs
         ORDER BY created_at DESC
         LIMIT 1`
      );

      return {
        company: '7Star Labs',
        financials: {
          activeSubscriptions: Number(mrrRes.rows[0]?.active_subs ?? 0),
          monthlyRecurringRevenueKes: Number(mrrRes.rows[0]?.active_mrr_kes ?? 0),
          totalCollectedRevenueKes: Number(revRes.rows[0]?.collected_kes ?? 0),
          pendingInvoicesCount: Number(pendingInvRes.rows[0]?.pending_count ?? 0),
          pendingInvoicesKes: Number(pendingInvRes.rows[0]?.pending_kes ?? 0),
        },
        products: fleetRes.rows.map((r) => ({
          productSlug: r.product_slug,
          totalTenants: Number(r.total),
          activeTenants: Number(r.active),
          suspendedTenants: Number(r.suspended),
          throttledTenants: Number(r.throttled),
        })),
        pipeline: {
          openLeads: Number(leadRes.rows[0]?.open_leads ?? 0),
          convertedLeads: Number(leadRes.rows[0]?.converted_leads ?? 0),
        },
        latestDrRun: drRes.rows[0] ?? null,
      };
    });
  }

  public async createLeadDeal(
    session: AuthenticatedSession,
    input: CreateLeadDealInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const leadId = `lead_${randomHex(12)}`;
      await tx.query(
        `INSERT INTO hq.leads (
           id, company_name, contact_name, contact_phone, contact_email,
           interested_product, target_tier, estimated_monthly_kes, stage, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'new', $9)`,
        [
          leadId,
          input.companyName,
          input.contactName,
          input.contactPhone,
          input.contactEmail ?? null,
          input.interestedProduct,
          input.targetTier,
          input.estimatedMonthlyValueKes,
          input.notes,
        ]
      );

      await recordAuditLog(tx, {
        productSlug: input.interestedProduct,
        tenantId: null,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.lead_created',
        resourceType: 'lead',
        resourceId: leadId,
        meta,
        details: { companyName: input.companyName, product: input.interestedProduct },
      });

      return { id: leadId, stage: 'new' as const, ...input };
    });
  }

  public async listLeads(session: AuthenticatedSession) {
    assertHqFounderAccess(session);
    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const res = await tx.query(
        `SELECT id, company_name, contact_name, contact_phone, contact_email,
                interested_product, target_tier, estimated_monthly_kes, stage, created_at
         FROM hq.leads
         ORDER BY created_at DESC
         LIMIT 100`
      );
      return res.rows;
    });
  }

  /**
   * 1-Click Atomic Multi-Product Tenant Provisioning:
   * Creates client, owner principal, subscription, setup invoice, cross-product
   * tenant record, and product-specific tables (for hospitality_os) inside ONE
   * PostgreSQL transaction — zero webhook outbox lag or split-brain drift.
   */
  public async provisionProductTenant(
    session: AuthenticatedSession,
    input: ProvisionProductTenantInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);

    const resolvedHostname = input.customHostname?.trim()
      ? assertValidClientHostname(input.customHostname)
      : assertValidClientHostname(buildClientSubdomain(input.tenantSlug, this.baseDomain));

    assertStrongPassword(input.ownerPassword, {
      role: 'venue_owner',
      username: input.ownerUsername,
      tenantSlug: input.tenantSlug,
    });

    const ownerPasswordHash = await hashPasswordPbkdf2(input.ownerPassword);
    const productDef = PRODUCT_CATALOG[input.productSlug];
    const quotas = PLAN_TIER_QUOTAS[input.planTier];
    const monthlyRetainerKes = productDef.monthlyRetainerByTierKes[input.planTier];

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const slugClash = await tx.query<{ id: string }>(
        `SELECT id FROM hq.product_tenants WHERE product_slug = $1 AND lower(slug) = lower($2) LIMIT 1`,
        [input.productSlug, input.tenantSlug]
      );
      if (slugClash.rows[0]) {
        throw new DomainError(
          409,
          'TENANT_SLUG_EXISTS',
          `Slug '${input.tenantSlug}' already exists for product '${input.productSlug}'.`
        );
      }

      const hostClash = await tx.query<{ id: string }>(
        `SELECT id FROM hq.product_tenants WHERE lower(custom_hostname) = lower($1) LIMIT 1`,
        [resolvedHostname]
      );
      if (hostClash.rows[0]) {
        throw new DomainError(
          409,
          'HOSTNAME_ALREADY_ASSIGNED',
          `Hostname '${resolvedHostname}' is already assigned to another tenant.`
        );
      }

      if (input.productSlug === 'hospitality_os' && input.whatsappPhoneNumberId) {
        const waClash = await tx.query<{ id: string }>(
          `SELECT id FROM hospitality.tenants WHERE whatsapp_phone_number_id = $1 LIMIT 1`,
          [input.whatsappPhoneNumberId]
        );
        if (waClash.rows[0]) {
          throw new DomainError(
            409,
            'WHATSAPP_NUMBER_IN_USE',
            `WhatsApp Phone Number ID '${input.whatsappPhoneNumberId}' is already assigned.`
          );
        }
      }

      const clientId = `cli_${randomHex(10)}`;
      const principalId = `prc_${randomHex(12)}`;
      const tenantId = `tnt_${input.tenantSlug}_${randomHex(4)}`;
      const subscriptionId = `sub_${randomHex(12)}`;
      const setupInvoiceId = `inv_${randomHex(12)}`;
      const setupInvoiceNumber = `7SL-${new Date().getUTCFullYear()}-${randomHex(3).toUpperCase()}`;

      await tx.query(
        `INSERT INTO hq.clients (
           id, legal_name, display_name, primary_contact_name, primary_contact_phone, status
         ) VALUES ($1, $2, $3, $4, $5, 'active')`,
        [clientId, input.clientLegalName, input.businessDisplayName, input.ownerFullName, input.ownerPhone]
      );

      await tx.query(
        `INSERT INTO platform.principals (
           id, phone_e164, full_name, password_hash, is_founder_admin, active
         ) VALUES ($1, $2, $3, $4, FALSE, TRUE)`,
        [principalId, input.ownerPhone, input.ownerFullName, ownerPasswordHash]
      );

      await tx.query(
        `INSERT INTO hq.product_tenants (
           id, client_id, product_slug, slug, business_name, location, custom_hostname,
           plan_tier, max_ai_turns_per_min, max_ai_turns_per_day, daily_broadcast_limit,
           is_throttled, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, FALSE, 'active')`,
        [
          tenantId,
          clientId,
          input.productSlug,
          input.tenantSlug,
          input.businessDisplayName,
          input.location,
          resolvedHostname,
          input.planTier,
          quotas.maxAiTurnsPerMin,
          quotas.maxAiTurnsPerDay,
          quotas.dailyBroadcastLimit,
        ]
      );

      await tx.query(
        `INSERT INTO hq.subscriptions (
           id, client_id, product_slug, tenant_id, plan_tier, monthly_retainer_kes, billing_status
         ) VALUES ($1, $2, $3, $4, $5, $6, 'trialing')`,
        [subscriptionId, clientId, input.productSlug, tenantId, input.planTier, monthlyRetainerKes]
      );

      await tx.query(
        `INSERT INTO hq.invoices (
           id, client_id, subscription_id, invoice_number, invoice_kind,
           total_amount_kes, paid_amount_kes, status, due_at
         ) VALUES ($1, $2, $3, $4, 'setup_pilot', $5, 0, 'pending', NOW() + INTERVAL '7 days')`,
        [setupInvoiceId, clientId, subscriptionId, setupInvoiceNumber, productDef.defaultSetupFeeKes]
      );

      let mpesaWebhookTokenOnce: string | null = null;
      let whatsappVerifyTokenOnce: string | null = null;

      if (input.productSlug === 'hospitality_os') {
        mpesaWebhookTokenOnce = `mpw_${randomHex(24)}`;
        const mpesaSecretSha = await sha256Hex(mpesaWebhookTokenOnce);
        whatsappVerifyTokenOnce = `7star_wa_${randomHex(16)}`;
        const doorQrSecret = randomHex(32);

        await tx.query(
          `INSERT INTO hospitality.tenants (
             id, client_id, slug, business_name, location, custom_hostname, domain_status,
             mpesa_shortcode, mpesa_webhook_secret_sha256, whatsapp_phone_number_id,
             whatsapp_verify_token, door_qr_hmac_secret, status
           ) VALUES ($1, $2, $3, $4, $5, $6, 'pending_dns', $7, $8, $9, $10, $11, 'active')`,
          [
            tenantId,
            clientId,
            input.tenantSlug,
            input.businessDisplayName,
            input.location,
            resolvedHostname,
            input.mpesaShortcode ?? '',
            mpesaSecretSha,
            input.whatsappPhoneNumberId ?? null,
            whatsappVerifyTokenOnce,
            doorQrSecret,
          ]
        );

        await tx.query(
          `INSERT INTO hospitality.tenant_quotas (
             tenant_id, plan_tier, max_ai_turns_per_min, max_ai_turns_per_day, daily_broadcast_limit
           ) VALUES ($1, $2, $3, $4, $5)`,
          [
            tenantId,
            input.planTier,
            quotas.maxAiTurnsPerMin,
            quotas.maxAiTurnsPerDay,
            quotas.dailyBroadcastLimit,
          ]
        );

        await tx.query(
          `INSERT INTO hospitality.staff_memberships (
             id, tenant_id, principal_id, username, role, station_scope, active
           ) VALUES ($1, $2, $3, $4, 'venue_owner', NULL, TRUE)`,
          [`stm_${randomHex(10)}`, tenantId, principalId, input.ownerUsername]
        );

        await tx.query(
          `INSERT INTO hospitality.venue_zones (id, tenant_id, name, capacity, tables_csv, min_spend_kes, sort_order)
           VALUES
             ($1, $3, 'VIP Lounge', 6, 'VIP-1,VIP-2,VIP-3,VIP-4', 15000, 1),
             ($2, $3, 'Main Floor', 4, 'T1,T2,T3,T4,T5,T6', 0, 2)`,
          [`zn_${randomHex(10)}`, `zn_${randomHex(10)}`, tenantId]
        );

        await tx.query(
          `INSERT INTO hospitality.wa_templates (id, tenant_id, template_name, language_code, category, body_text, meta_status)
           VALUES
             ($1, $3, 'vip_birthday_offer', 'en', 'MARKETING', $4, 'approved'),
             ($2, $3, 'vip_winback_invite', 'en', 'MARKETING', $5, 'approved')`,
          [
            `tpl_${randomHex(10)}`,
            `tpl_${randomHex(10)}`,
            tenantId,
            `Hi {{1}}, celebrate your birthday week at ${input.businessDisplayName} with priority VIP hosting. Reply BOOK to reserve.`,
            `Hi {{1}}, your VIP perks at ${input.businessDisplayName} are ready this weekend. Reply MENU or BOOK anytime.`,
          ]
        );
      }

      await recordAuditLog(tx, {
        productSlug: input.productSlug,
        tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.tenant_provisioned',
        resourceType: 'tenant',
        resourceId: tenantId,
        meta,
        details: {
          clientId,
          productSlug: input.productSlug,
          slug: input.tenantSlug,
          hostname: resolvedHostname,
          planTier: input.planTier,
          monthlyRetainerKes,
        },
      });

      return {
        clientId,
        tenantId,
        subscriptionId,
        setupInvoice: {
          id: setupInvoiceId,
          invoiceNumber: setupInvoiceNumber,
          totalAmountKes: productDef.defaultSetupFeeKes,
          status: 'pending' as const,
        },
        productSlug: input.productSlug,
        tenantSlug: input.tenantSlug,
        customHostname: resolvedHostname,
        portalUrl: `https://${resolvedHostname}`,
        planTier: input.planTier,
        monthlyRetainerKes,
        owner: {
          principalId,
          username: input.ownerUsername,
          role: 'venue_owner' as const,
        },
        oneTimeSecrets: mpesaWebhookTokenOnce
          ? {
              mpesaWebhookTokenOnce,
              whatsappVerifyTokenOnce,
            }
          : null,
      };
    });
  }

  public async issueInvoice(
    session: AuthenticatedSession,
    input: IssueHqInvoiceInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const cRes = await tx.query<{ id: string }>(`SELECT id FROM hq.clients WHERE id = $1 LIMIT 1`, [
        input.clientId,
      ]);
      if (!cRes.rows[0]) {
        throw new DomainError(404, 'CLIENT_NOT_FOUND', `HQ client '${input.clientId}' was not found.`);
      }

      const invoiceId = `inv_${randomHex(12)}`;
      const invoiceNumber = `7SL-${new Date().getUTCFullYear()}-${randomHex(3).toUpperCase()}`;

      await tx.query(
        `INSERT INTO hq.invoices (
           id, client_id, subscription_id, invoice_number, invoice_kind,
           total_amount_kes, paid_amount_kes, status, due_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'pending', NOW() + ($7::text || ' days')::interval)`,
        [
          invoiceId,
          input.clientId,
          input.subscriptionId ?? null,
          invoiceNumber,
          input.invoiceKind,
          input.totalAmountKes,
          String(input.dueInDays),
        ]
      );

      await recordAuditLog(tx, {
        productSlug: null,
        tenantId: null,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.invoice_issued',
        resourceType: 'invoice',
        resourceId: invoiceId,
        meta,
        details: { invoiceNumber, totalAmountKes: input.totalAmountKes, kind: input.invoiceKind },
      });

      return {
        id: invoiceId,
        invoiceNumber,
        clientId: input.clientId,
        subscriptionId: input.subscriptionId ?? null,
        invoiceKind: input.invoiceKind,
        totalAmountKes: input.totalAmountKes,
        status: 'pending' as const,
      };
    });
  }

  /**
   * Pay-First HQ Invoice Settlement:
   * Enforces `providerResultCode === 0` AND `paidAmountKes >= invoice.total_amount_kes`
   * with idempotent duplicate callback protection before recording revenue or activating subscriptions.
   */
  public async settleInvoice(
    session: AuthenticatedSession,
    invoiceId: string,
    input: SettleHqInvoiceInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const invRes = await tx.query<{
        id: string;
        client_id: string;
        subscription_id: string | null;
        invoice_number: string;
        invoice_kind: string;
        total_amount_kes: number;
        paid_amount_kes: number;
        status: string;
        provider_receipt: string | null;
      }>(
        `SELECT id, client_id, subscription_id, invoice_number, invoice_kind,
                total_amount_kes, paid_amount_kes, status, provider_receipt
         FROM hq.invoices
         WHERE id = $1
         FOR UPDATE`,
        [invoiceId]
      );
      const inv = invRes.rows[0];
      if (!inv) {
        throw new DomainError(404, 'INVOICE_NOT_FOUND', `Invoice '${invoiceId}' was not found.`);
      }

      // Idempotent duplicate settlement replay check
      if (inv.status === 'paid') {
        if (inv.provider_receipt === input.providerReceipt) {
          return {
            invoiceId: inv.id,
            invoiceNumber: inv.invoice_number,
            status: 'paid' as const,
            paidAmountKes: Number(inv.paid_amount_kes),
            providerReceipt: inv.provider_receipt,
            idempotentReplay: true,
          };
        }
        throw new DomainError(409, 'INVOICE_ALREADY_PAID', 'Invoice is already settled with a different receipt.');
      }

      if (inv.status === 'void') {
        throw new DomainError(409, 'INVOICE_VOIDED', 'Voided invoice cannot be settled.');
      }

      // Hard Pay-First Verification Gate
      if (input.paidAmountKes < Number(inv.total_amount_kes)) {
        throw new DomainError(
          422,
          'PAY_FIRST_INVOICE_UNDERPAID',
          `Paid amount KES ${input.paidAmountKes} is less than required invoice total KES ${inv.total_amount_kes}.`
        );
      }

      const ledgerId = `hql_${randomHex(12)}`;
      const provider = mapHqPaymentMethodToProvider(input.paymentMethod);
      const currency: PaymentCurrency = input.currency ?? 'KES';
      const paidMinorUnits = input.paidMinorUnits ?? input.paidAmountKes * 100;

      await tx.query(
        `INSERT INTO hq.payment_ledger (
           id, client_id, invoice_id, idempotency_key, provider, payment_method,
           currency, amount_kes, paid_minor_units, provider_receipt, card_brand, card_last4
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          ledgerId,
          inv.client_id,
          inv.id,
          input.idempotencyKey,
          provider,
          input.paymentMethod,
          currency,
          input.paidAmountKes,
          paidMinorUnits,
          input.providerReceipt,
          input.cardBrand ?? null,
          input.cardLast4 ?? null,
        ]
      );

      await tx.query(
        `UPDATE hq.invoices
         SET status = 'paid',
             paid_amount_kes = $1,
             provider_receipt = $2,
             paid_at = NOW()
         WHERE id = $3`,
        [input.paidAmountKes, input.providerReceipt, inv.id]
      );

      await tx.query(
        `UPDATE hq.clients
         SET status = 'active', updated_at = NOW()
         WHERE id = $1 AND status IN ('onboarding', 'past_due')`,
        [inv.client_id]
      );

      if (inv.subscription_id) {
        await tx.query(
          `UPDATE hq.subscriptions
           SET billing_status = 'active',
               current_period_start = CASE WHEN $2 = 'monthly_retainer' THEN NOW() ELSE current_period_start END,
               current_period_end = CASE WHEN $2 = 'monthly_retainer' THEN NOW() + INTERVAL '30 days' ELSE current_period_end END,
               updated_at = NOW()
           WHERE id = $1`,
          [inv.subscription_id, inv.invoice_kind]
        );
      }

      await recordAuditLog(tx, {
        productSlug: null,
        tenantId: null,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.invoice_settled_pay_first',
        resourceType: 'invoice',
        resourceId: inv.id,
        meta,
        details: {
          invoiceNumber: inv.invoice_number,
          paidAmountKes: input.paidAmountKes,
          providerReceipt: input.providerReceipt,
          ledgerId,
        },
      });

      return {
        invoiceId: inv.id,
        invoiceNumber: inv.invoice_number,
        status: 'paid' as const,
        provider,
        paymentMethod: input.paymentMethod,
        currency,
        paidAmountKes: input.paidAmountKes,
        paidMinorUnits,
        providerReceipt: input.providerReceipt,
        cardBrand: input.cardBrand ?? null,
        cardLast4: input.cardLast4 ?? null,
        idempotentReplay: false,
      };
    });
  }

  /**
   * 3-Phase Short-Transaction Multi-Rail HQ Invoice Checkout:
   * Supports Safaricom M-Pesa Daraja STK, Stripe Visa/Mastercard (Checkout Session
   * or embedded PaymentIntent), and PayPal Orders v2 without holding DB locks over HTTP.
   */
  public async initiateInvoiceCheckout(
    session: AuthenticatedSession,
    invoiceId: string,
    input: InitiateHqInvoiceCheckoutInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);
    const rails = this.cfg.paymentRails;
    const apiBase = (rails?.publicApiBaseUrl ?? `https://api.${this.baseDomain}`).replace(/\/+$/, '');
    const appBase = (rails?.publicAppBaseUrl ?? `https://hq.${this.baseDomain}`).replace(/\/+$/, '');

    // Phase A: Short DB transaction to validate pending invoice and compute server FX quote
    const phaseA = await withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const invRes = await tx.query<{
        id: string;
        client_id: string;
        invoice_number: string;
        invoice_kind: string;
        total_amount_kes: number;
        status: string;
        primary_contact_phone: string;
        primary_contact_email: string | null;
      }>(
        `SELECT i.id, i.client_id, i.invoice_number, i.invoice_kind, i.total_amount_kes, i.status,
                c.primary_contact_phone, c.primary_contact_email
         FROM hq.invoices i
         JOIN hq.clients c ON c.id = i.client_id
         WHERE i.id = $1
         LIMIT 1`,
        [invoiceId]
      );
      const inv = invRes.rows[0];
      if (!inv) {
        throw new DomainError(404, 'INVOICE_NOT_FOUND', `HQ invoice '${invoiceId}' was not found.`);
      }
      if (inv.status !== 'pending') {
        throw new DomainError(409, 'INVOICE_NOT_PAYABLE', `HQ invoice '${inv.invoice_number}' has status '${inv.status}'.`);
      }
      return inv;
    });

    const quote = quoteMinorUnitsFromKes(Number(phaseA.total_amount_kes), input.currency, {
      forPayPal: input.paymentMethod === 'paypal_order',
      ...(rails?.fxRates ? { fxRates: rails.fxRates } : {}),
    });

    const attemptId = `hqpay_${randomHex(12)}`;
    let provider: 'daraja' | 'stripe' | 'paypal';
    let providerCheckoutId: string;
    let checkoutUrl: string | null = null;
    let clientSecret: string | null = null;
    const customerPhone = input.customerPhone ?? phaseA.primary_contact_phone;
    const customerEmail = input.customerEmail ?? phaseA.primary_contact_email ?? undefined;

    // Phase B: External Payment Gateway HTTP call OUTSIDE PostgreSQL transaction
    if (input.paymentMethod === 'mpesa_stk') {
      if (input.currency !== 'KES') {
        throw new DomainError(422, 'MPESA_REQUIRES_KES', 'M-Pesa Daraja STK Push settles strictly in KES.');
      }
      if (!rails?.daraja) {
        throw new DomainError(503, 'HQ_DARAJA_UNCONFIGURED', '7Star Labs HQ Daraja credentials are not configured.');
      }
      provider = 'daraja';
      const stk = await initiateDarajaStkPush({
        credentials: {
          ...rails.daraja,
          callbackUrl: `${apiBase}/v1/webhooks/daraja/hq`,
        },
        phoneE164: customerPhone,
        amountKes: Number(phaseA.total_amount_kes),
        accountReference: phaseA.invoice_number,
        transactionDesc: `7Star ${phaseA.invoice_kind}`,
        fetchImpl: rails.fetchImpl,
      });
      providerCheckoutId = stk.checkoutRequestId;
    } else if (input.paymentMethod === 'stripe_card') {
      if (!rails?.stripe?.secretKey) {
        throw new DomainError(503, 'HQ_STRIPE_UNCONFIGURED', '7Star Labs HQ Stripe secret key is not configured.');
      }
      provider = 'stripe';
      const created = await createStripeCardCheckout({
        secretKey: rails.stripe.secretKey,
        idempotencyKey: attemptId,
        mode: input.stripeMode,
        orderId: phaseA.id,
        tenantId: 'hq_7star_labs',
        productLabel: `7Star Labs Invoice ${phaseA.invoice_number}`,
        currency: quote.currency,
        expectedMinorUnits: quote.expectedMinorUnits,
        customerEmail,
        successUrl: input.successReturnUrl ?? `${appBase}/billing/success?invoice=${phaseA.id}`,
        cancelUrl: input.cancelReturnUrl ?? `${appBase}/billing/cancel?invoice=${phaseA.id}`,
        fetchImpl: rails.fetchImpl,
      });
      providerCheckoutId = created.providerCheckoutId;
      checkoutUrl = created.checkoutUrl;
      clientSecret = created.clientSecret;
    } else {
      if (!rails?.paypal) {
        throw new DomainError(503, 'HQ_PAYPAL_UNCONFIGURED', '7Star Labs HQ PayPal credentials are not configured.');
      }
      provider = 'paypal';
      const created = await createPayPalOrder({
        credentials: rails.paypal,
        idempotencyKey: attemptId,
        orderId: phaseA.id,
        tenantId: 'hq_7star_labs',
        description: `7Star Labs Invoice ${phaseA.invoice_number}`,
        currency: quote.currency,
        expectedMinorUnits: quote.expectedMinorUnits,
        returnUrl: input.successReturnUrl ?? `${appBase}/billing/paypal/return?invoice=${phaseA.id}`,
        cancelUrl: input.cancelReturnUrl ?? `${appBase}/billing/paypal/cancel?invoice=${phaseA.id}`,
        fetchImpl: rails.fetchImpl,
      });
      providerCheckoutId = created.paypalOrderId;
      checkoutUrl = created.approveUrl;
    }

    // Phase C: Short DB transaction to record initiated HQ payment attempt
    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      await tx.query(
        `INSERT INTO hq.payment_attempts (
           id, client_id, invoice_id, provider, payment_method, currency,
           expected_amount_kes, expected_minor_units, phone_e164,
           provider_checkout_id, checkout_url, client_secret, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'initiated')`,
        [
          attemptId,
          phaseA.client_id,
          phaseA.id,
          provider,
          input.paymentMethod,
          quote.currency,
          Number(phaseA.total_amount_kes),
          quote.expectedMinorUnits,
          customerPhone ?? null,
          providerCheckoutId,
          checkoutUrl,
          clientSecret,
        ]
      );

      await recordAuditLog(tx, {
        productSlug: null,
        tenantId: null,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.invoice_checkout_initiated',
        resourceType: 'invoice',
        resourceId: phaseA.id,
        meta,
        details: {
          attemptId,
          provider,
          paymentMethod: input.paymentMethod,
          currency: quote.currency,
          expectedMinorUnits: quote.expectedMinorUnits,
          providerCheckoutId,
        },
      });

      return {
        attemptId,
        invoiceId: phaseA.id,
        invoiceNumber: phaseA.invoice_number,
        provider,
        paymentMethod: input.paymentMethod,
        currency: quote.currency,
        expectedAmountKes: Number(phaseA.total_amount_kes),
        expectedMinorUnits: quote.expectedMinorUnits,
        decimalAmount: quote.decimalValue,
        providerCheckoutId,
        checkoutUrl,
        clientSecret,
      };
    });
  }

  public async handleHqStripeWebhook(
    rawBody: string,
    stripeSignatureHeader: string,
    meta: RequestAuditMeta
  ) {
    const webhookSecret = this.cfg.paymentRails?.stripe?.webhookSecret;
    if (!webhookSecret) {
      throw new DomainError(503, 'HQ_STRIPE_WEBHOOK_UNCONFIGURED', 'HQ Stripe webhook secret is not configured.');
    }

    await verifyStripeWebhookSignature({
      rawBody,
      stripeSignatureHeader,
      webhookSecret,
    });

    const extracted = extractStripeSettlementFromEvent(rawBody);
    if (!extracted.actionable) {
      return { processed: false as const, reason: extracted.reason };
    }

    return this.finalizeHqGatewayAttempt({
      provider: 'stripe',
      paymentMethod: 'stripe_card',
      eventId: extracted.eventId,
      eventType: extracted.eventType,
      providerCheckoutId: extracted.providerCheckoutId,
      fallbackInvoiceId: extracted.orderId,
      providerReceipt: extracted.providerReceipt,
      currency: extracted.currency,
      paidMinorUnits: extracted.paidMinorUnits,
      cardBrand: extracted.cardBrand,
      cardLast4: extracted.cardLast4,
      meta,
    });
  }

  public async captureHqPayPalInvoice(
    session: AuthenticatedSession,
    paypalOrderId: string,
    idempotencyKey: string,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);
    const paypalCreds = this.cfg.paymentRails?.paypal;
    if (!paypalCreds) {
      throw new DomainError(503, 'HQ_PAYPAL_UNCONFIGURED', '7Star Labs HQ PayPal credentials are not configured.');
    }

    const captured = await captureAndVerifyPayPalOrder({
      credentials: paypalCreds,
      paypalOrderId,
      idempotencyKey,
      fetchImpl: this.cfg.paymentRails?.fetchImpl,
    });

    return this.finalizeHqGatewayAttempt({
      provider: 'paypal',
      paymentMethod: 'paypal_order',
      eventId: captured.captureId,
      eventType: 'paypal.order.captured',
      providerCheckoutId: captured.paypalOrderId,
      fallbackInvoiceId: captured.orderId,
      providerReceipt: captured.captureId,
      currency: captured.currency,
      paidMinorUnits: captured.paidMinorUnits,
      cardBrand: captured.cardBrand,
      cardLast4: captured.cardLast4,
      meta,
    });
  }

  private async finalizeHqGatewayAttempt(params: {
    provider: 'stripe' | 'paypal';
    paymentMethod: 'stripe_card' | 'paypal_order';
    eventId: string;
    eventType: string;
    providerCheckoutId: string;
    fallbackInvoiceId: string | null;
    providerReceipt: string;
    currency: PaymentCurrency;
    paidMinorUnits: number;
    cardBrand: string | null;
    cardLast4: string | null;
    meta: RequestAuditMeta;
  }) {
    const systemActor = ('hq_gateway_' + params.provider) as AuthenticatedSession['principalId'];

    const outcome = await withHqAdminTransaction(this.pool, systemActor, async (tx) => {
      const seenEvt = await tx.query<{ event_id: string }>(
        `SELECT event_id FROM platform.processed_webhook_events WHERE provider = $1 AND event_id = $2 LIMIT 1`,
        [params.provider, params.eventId]
      );
      if (seenEvt.rows[0]) {
        return { kind: 'replay' as const };
      }

      const attRes = await tx.query<{
        id: string;
        client_id: string;
        invoice_id: string;
        currency: PaymentCurrency;
        expected_amount_kes: number;
        expected_minor_units: string;
        status: string;
      }>(
        `SELECT id, client_id, invoice_id, currency, expected_amount_kes, expected_minor_units::text, status
         FROM hq.payment_attempts
         WHERE provider_checkout_id = $1
            OR ($2::text IS NOT NULL AND invoice_id = $2 AND provider = $3)
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE`,
        [params.providerCheckoutId, params.fallbackInvoiceId, params.provider]
      );
      const attempt = attRes.rows[0];
      if (!attempt) {
        throw new DomainError(404, 'HQ_PAYMENT_ATTEMPT_NOT_FOUND', 'Matching HQ payment attempt was not found.');
      }

      const expectedMinor = Number(attempt.expected_minor_units);
      if (params.currency !== attempt.currency || params.paidMinorUnits < expectedMinor) {
        await tx.query(
          `UPDATE hq.payment_attempts
           SET status = 'underpaid_rejected',
               paid_minor_units = $1,
               provider_event_id = $2,
               updated_at = NOW()
           WHERE id = $3`,
          [params.paidMinorUnits, params.eventId, attempt.id]
        );
        return {
          kind: 'underpaid' as const,
          expectedCurrency: attempt.currency,
          expectedMinor,
        };
      }

      const invRes = await tx.query<{
        id: string;
        client_id: string;
        subscription_id: string | null;
        invoice_number: string;
        invoice_kind: string;
        total_amount_kes: number;
        status: string;
      }>(
        `SELECT id, client_id, subscription_id, invoice_number, invoice_kind, total_amount_kes, status
         FROM hq.invoices
         WHERE id = $1
         FOR UPDATE`,
        [attempt.invoice_id]
      );
      const inv = invRes.rows[0]!;

      await tx.query(
        `INSERT INTO platform.processed_webhook_events (provider, event_id, tenant_id, object_id, event_type)
         VALUES ($1, $2, NULL, $3, $4)
         ON CONFLICT (provider, event_id) DO NOTHING`,
        [params.provider, params.eventId, params.providerCheckoutId, params.eventType]
      );

      if (inv.status === 'paid') {
        return {
          kind: 'already_paid' as const,
          invoiceId: inv.id,
          invoiceNumber: inv.invoice_number,
        };
      }

      await tx.query(
        `UPDATE hq.payment_attempts
         SET status = 'settled',
             paid_minor_units = $1,
             provider_receipt = $2,
             provider_event_id = $3,
             card_brand = $4,
             card_last4 = $5,
             updated_at = NOW()
         WHERE id = $6`,
        [params.paidMinorUnits, params.providerReceipt, params.eventId, params.cardBrand, params.cardLast4, attempt.id]
      );

      const ledgerId = `hql_${randomHex(12)}`;
      await tx.query(
        `INSERT INTO hq.payment_ledger (
           id, client_id, invoice_id, idempotency_key, provider, payment_method,
           currency, amount_kes, paid_minor_units, provider_receipt, card_brand, card_last4
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          ledgerId,
          inv.client_id,
          inv.id,
          `hq_evt_${params.provider}_${params.eventId}`,
          params.provider,
          params.paymentMethod,
          params.currency,
          Number(inv.total_amount_kes),
          params.paidMinorUnits,
          params.providerReceipt,
          params.cardBrand,
          params.cardLast4,
        ]
      );

      await tx.query(
        `UPDATE hq.invoices
         SET status = 'paid',
             paid_amount_kes = total_amount_kes,
             provider_receipt = $1,
             paid_at = NOW()
         WHERE id = $2`,
        [params.providerReceipt, inv.id]
      );

      await tx.query(
        `UPDATE hq.clients
         SET status = 'active', updated_at = NOW()
         WHERE id = $1 AND status IN ('onboarding', 'past_due')`,
        [inv.client_id]
      );

      if (inv.subscription_id) {
        await tx.query(
          `UPDATE hq.subscriptions
           SET billing_status = 'active',
               current_period_start = CASE WHEN $2 = 'monthly_retainer' THEN NOW() ELSE current_period_start END,
               current_period_end = CASE WHEN $2 = 'monthly_retainer' THEN NOW() + INTERVAL '30 days' ELSE current_period_end END,
               updated_at = NOW()
           WHERE id = $1`,
          [inv.subscription_id, inv.invoice_kind]
        );
      }

      await recordAuditLog(tx, {
        productSlug: null,
        tenantId: null,
        actorPrincipalId: null,
        actorRole: 'founder_super_admin',
        action: 'hq.invoice_settled_gateway_pay_first',
        resourceType: 'invoice',
        resourceId: inv.id,
        meta: params.meta,
        details: {
          provider: params.provider,
          paymentMethod: params.paymentMethod,
          currency: params.currency,
          paidMinorUnits: params.paidMinorUnits,
          providerReceipt: params.providerReceipt,
          cardBrand: params.cardBrand,
          cardLast4: params.cardLast4,
        },
      });

      return {
        kind: 'settled' as const,
        invoiceId: inv.id,
        invoiceNumber: inv.invoice_number,
        paidAmountKes: Number(inv.total_amount_kes),
        paidMinorUnits: params.paidMinorUnits,
        currency: params.currency,
        providerReceipt: params.providerReceipt,
      };
    });

    if (outcome.kind === 'underpaid') {
      throw new DomainError(
        422,
        'PAY_FIRST_HQ_INVOICE_UNDERPAID',
        `Gateway payment (${params.currency} ${params.paidMinorUnits}) is less than required ${outcome.expectedCurrency} ${outcome.expectedMinor}.`
      );
    }
    if (outcome.kind === 'replay' || outcome.kind === 'already_paid') {
      return { processed: true as const, idempotentReplay: true as const };
    }
    return { processed: true as const, idempotentReplay: false as const, ...outcome };
  }

  public async updateTenantQuotaGovernance(
    session: AuthenticatedSession,
    tenantId: string,
    input: UpdateTenantQuotaGovernanceInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const curRes = await tx.query<{
        id: string;
        product_slug: ProductSlug;
        plan_tier: PlanTier;
        max_ai_turns_per_min: number;
        max_ai_turns_per_day: number;
        daily_broadcast_limit: number;
        is_throttled: boolean;
        throttle_reason: string;
      }>(
        `SELECT id, product_slug, plan_tier, max_ai_turns_per_min, max_ai_turns_per_day,
                daily_broadcast_limit, is_throttled, throttle_reason
         FROM hq.product_tenants
         WHERE id = $1
         FOR UPDATE`,
        [tenantId]
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new DomainError(404, 'TENANT_NOT_FOUND', `Tenant '${tenantId}' was not found.`);
      }

      const nextTier: PlanTier = input.planTier ?? cur.plan_tier;
      const tierChanged = Boolean(input.planTier && input.planTier !== cur.plan_tier);
      const tierDefaults = PLAN_TIER_QUOTAS[nextTier];

      const nextRpm =
        input.maxAiTurnsPerMin ?? (tierChanged ? tierDefaults.maxAiTurnsPerMin : Number(cur.max_ai_turns_per_min));
      const nextDaily =
        input.maxAiTurnsPerDay ?? (tierChanged ? tierDefaults.maxAiTurnsPerDay : Number(cur.max_ai_turns_per_day));
      const nextBcast =
        input.dailyBroadcastLimit ??
        (tierChanged ? tierDefaults.dailyBroadcastLimit : Number(cur.daily_broadcast_limit));
      const nextThrottled = input.isThrottled ?? Boolean(cur.is_throttled);
      const nextReason =
        input.throttleReason !== undefined
          ? input.throttleReason
          : nextThrottled
            ? cur.throttle_reason
            : '';

      await tx.query(
        `UPDATE hq.product_tenants
         SET plan_tier = $1,
             max_ai_turns_per_min = $2,
             max_ai_turns_per_day = $3,
             daily_broadcast_limit = $4,
             is_throttled = $5,
             throttle_reason = $6,
             updated_at = NOW()
         WHERE id = $7`,
        [nextTier, nextRpm, nextDaily, nextBcast, nextThrottled, nextReason, tenantId]
      );

      if (tierChanged) {
        const nextRetainer = PRODUCT_CATALOG[cur.product_slug].monthlyRetainerByTierKes[nextTier];
        await tx.query(
          `UPDATE hq.subscriptions
           SET plan_tier = $1, monthly_retainer_kes = $2, updated_at = NOW()
           WHERE product_slug = $3 AND tenant_id = $4`,
          [nextTier, nextRetainer, cur.product_slug, tenantId]
        );
      }

      if (cur.product_slug === 'hospitality_os') {
        await tx.query(
          `UPDATE hospitality.tenant_quotas
           SET plan_tier = $1,
               max_ai_turns_per_min = $2,
               max_ai_turns_per_day = $3,
               daily_broadcast_limit = $4,
               is_throttled = $5,
               throttle_reason = $6,
               updated_at = NOW()
           WHERE tenant_id = $7`,
          [nextTier, nextRpm, nextDaily, nextBcast, nextThrottled, nextReason, tenantId]
        );
      }

      await recordAuditLog(tx, {
        productSlug: cur.product_slug,
        tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.tenant_quota_updated',
        resourceType: 'tenant',
        resourceId: tenantId,
        meta,
        details: {
          planTier: nextTier,
          maxAiTurnsPerMin: nextRpm,
          maxAiTurnsPerDay: nextDaily,
          dailyBroadcastLimit: nextBcast,
          isThrottled: nextThrottled,
          throttleReason: nextReason,
        },
      });

      return {
        tenantId,
        productSlug: cur.product_slug,
        planTier: nextTier,
        maxAiTurnsPerMin: nextRpm,
        maxAiTurnsPerDay: nextDaily,
        dailyBroadcastLimit: nextBcast,
        isThrottled: nextThrottled,
        throttleReason: nextReason,
      };
    });
  }

  public async updateTenantStatus(
    session: AuthenticatedSession,
    tenantId: string,
    input: UpdateTenantStatusInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const tRes = await tx.query<{ id: string; product_slug: ProductSlug; slug: string }>(
        `UPDATE hq.product_tenants
         SET status = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING id, product_slug, slug`,
        [input.status, tenantId]
      );
      const tRow = tRes.rows[0];
      if (!tRow) {
        throw new DomainError(404, 'TENANT_NOT_FOUND', `Tenant '${tenantId}' was not found.`);
      }

      if (tRow.product_slug === 'hospitality_os') {
        await tx.query(
          `UPDATE hospitality.tenants SET status = $1, updated_at = NOW() WHERE id = $2`,
          [input.status, tenantId]
        );
      }

      let revokedSessions = 0;
      if (input.status !== 'active') {
        const rev = await tx.query(
          `UPDATE platform.sessions
           SET revoked_at = NOW()
           WHERE tenant_id = $1 AND revoked_at IS NULL`,
          [tenantId]
        );
        revokedSessions = rev.rowCount ?? 0;
      }

      await recordAuditLog(tx, {
        productSlug: tRow.product_slug,
        tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.tenant_status_updated',
        resourceType: 'tenant',
        resourceId: tenantId,
        meta,
        details: { status: input.status, reason: input.reason, revokedSessions },
      });

      return {
        tenantId,
        productSlug: tRow.product_slug,
        slug: tRow.slug,
        status: input.status,
        revokedSessions,
      };
    });
  }

  public async sealTenantCredential(
    session: AuthenticatedSession,
    tenantId: string,
    input: SealTenantCredentialInput,
    meta: RequestAuditMeta
  ) {
    assertHqFounderAccess(session);

    const sealedEnvelope = await sealVaultSecret(this.cfg.vault, {
      product: input.productSlug,
      tenantId: asTenantId(tenantId),
      secretKind: input.secretKind,
      plaintext: input.plaintextSecret,
    });

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const tRes = await tx.query<{ id: string }>(
        `SELECT id FROM hq.product_tenants WHERE id = $1 AND product_slug = $2 LIMIT 1`,
        [tenantId, input.productSlug]
      );
      if (!tRes.rows[0]) {
        throw new DomainError(
          404,
          'TENANT_NOT_FOUND',
          `Tenant '${tenantId}' for product '${input.productSlug}' was not found.`
        );
      }

      const vaultRowId = `vlt_${randomHex(12)}`;
      const upserted = await tx.query<{ key_version: number; updated_at: Date | string }>(
        `INSERT INTO platform.credential_vault (
           id, product_slug, tenant_id, secret_kind, sealed_envelope, key_version, rotated_by_principal_id
         ) VALUES ($1, $2, $3, $4, $5, 1, $6)
         ON CONFLICT (product_slug, tenant_id, secret_kind) DO UPDATE SET
           sealed_envelope = EXCLUDED.sealed_envelope,
           key_version = platform.credential_vault.key_version + 1,
           rotated_by_principal_id = EXCLUDED.rotated_by_principal_id,
           updated_at = NOW()
         RETURNING key_version, updated_at`,
        [vaultRowId, input.productSlug, tenantId, input.secretKind, sealedEnvelope, session.principalId]
      );

      await recordAuditLog(tx, {
        productSlug: input.productSlug,
        tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hq.tenant_vault_secret_sealed',
        resourceType: 'credential_vault',
        resourceId: `${input.productSlug}:${tenantId}:${input.secretKind}`,
        meta,
        details: {
          secretKind: input.secretKind,
          keyVersion: upserted.rows[0]?.key_version ?? 1,
        },
      });

      return {
        tenantId,
        productSlug: input.productSlug,
        secretKind: input.secretKind,
        keyVersion: Number(upserted.rows[0]?.key_version ?? 1),
        sealed: true as const,
      };
    });
  }
}
