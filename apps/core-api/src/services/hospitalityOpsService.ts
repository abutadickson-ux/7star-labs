import {
  asTenantId,
  DomainError,
  PLAN_TIER_QUOTAS,
  type AdvanceStationTicketInput,
  type CounterPosSettleOrderInput,
  type CreatePayFirstOrderInput,
  type CreateReservationInput,
  type CreateVenueStaffInput,
  type InitiateOrderCheckoutInput,
  type PaymentCurrency,
  type PaymentMethod,
  type PaymentProvider,
  type PlanTier,
  type StationType,
  type TenantId,
  type UpdateCatalogInventoryInput,
  type UpsertCatalogItemInput,
} from '@7star/contracts';
import {
  assertPermission,
  assertStrongPassword,
  assertTenantScopedAccess,
  bytesToHex,
  hashPasswordPbkdf2,
  randomHex,
  recordAuditLog,
  sha256Hex,
  timingSafeEqualStr,
  type AuthenticatedSession,
  type RequestAuditMeta,
} from '@7star/auth';
import {
  withTenantTransaction,
  type DbPoolLike,
  type TransactionalDbClient,
} from '@7star/db';
import {
  captureAndVerifyPayPalOrder,
  createPayPalOrder,
  createStripeCardCheckout,
  extractStripeSettlementFromEvent,
  initiateDarajaStkPush,
  parseDarajaStkCallback,
  quoteMinorUnitsFromKes,
  signGoogleWalletVipPass,
  verifyStripeWebhookSignature,
  type DarajaCredentials,
  type GoogleWalletServiceAccount,
  type PayPalCredentials,
} from '@7star/payments';
import {
  unsealVaultSecret,
  type VaultKeyConfig,
  type VaultSecretKind,
} from '@7star/vault';
import type { PlatformPaymentRailsConfig } from './paymentRailsConfig.ts';

const enc = new TextEncoder();
let monotonicTicketCounter = 0;

function nextMonotonicTicketId(): string {
  monotonicTicketCounter += 1;
  const tsBase36 = Date.now().toString(36).padStart(9, '0');
  const seq = String(monotonicTicketCounter).padStart(6, '0');
  return `tkt_${tsBase36}_${seq}_${randomHex(4)}`;
}

function computeVipTierFromLifetimeSpend(
  lifetimeSpendKes: number
): 'silver' | 'gold' | 'platinum' | 'diamond' {
  if (lifetimeSpendKes >= 250_000) return 'diamond';
  if (lifetimeSpendKes >= 100_000) return 'platinum';
  if (lifetimeSpendKes >= 25_000) return 'gold';
  return 'silver';
}

async function signDoorReservationQrHmac(
  hmacSecret: string,
  payload: string
): Promise<string> {
  const secretBytes = enc.encode(hmacSecret);
  const keyBuf = new ArrayBuffer(secretBytes.byteLength);
  new Uint8Array(keyBuf).set(secretBytes);
  const key = await crypto.subtle.importKey(
    'raw',
    keyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const msgBytes = enc.encode(payload);
  const msgBuf = new ArrayBuffer(msgBytes.byteLength);
  new Uint8Array(msgBuf).set(msgBytes);
  const mac = await crypto.subtle.sign('HMAC', key, msgBuf);
  return bytesToHex(new Uint8Array(mac)).slice(0, 32);
}

export interface HospitalityOpsConfig {
  readonly platformBaseDomain?: string | undefined;
  readonly vault: VaultKeyConfig;
  readonly defaultRails?: PlatformPaymentRailsConfig | undefined;
}

interface TenantRuntimeContext {
  readonly tenantId: TenantId;
  readonly slug: string;
  readonly businessName: string;
  readonly customHostname: string;
  readonly mpesaShortcode: string;
  readonly mpesaWebhookSecretSha256: string;
  readonly doorQrHmacSecret: string;
  readonly kitchenOpen: boolean;
  readonly status: string;
  readonly secrets: Readonly<Partial<Record<VaultSecretKind, string>>>;
}

export class HospitalityOpsService {
  private readonly pool: DbPoolLike;
  private readonly cfg: HospitalityOpsConfig;

  constructor(pool: DbPoolLike, cfg: HospitalityOpsConfig) {
    this.pool = pool;
    this.cfg = cfg;
  }

  private get baseDomain(): string {
    return this.cfg.platformBaseDomain ?? '7starlabs.com';
  }

  private async loadActiveTenantContext(
    tx: TransactionalDbClient,
    tenantId: TenantId,
    requiredSecrets: readonly VaultSecretKind[] = []
  ): Promise<TenantRuntimeContext> {
    const tRes = await tx.query<{
      id: string;
      slug: string;
      business_name: string;
      custom_hostname: string;
      mpesa_shortcode: string;
      mpesa_webhook_secret_sha256: string;
      door_qr_hmac_secret: string;
      kitchen_open: boolean;
      status: string;
    }>(
      `SELECT id, slug, business_name, custom_hostname, mpesa_shortcode,
              mpesa_webhook_secret_sha256, door_qr_hmac_secret, kitchen_open, status
       FROM hospitality.tenants
       WHERE id = $1
       LIMIT 1`,
      [tenantId]
    );
    const t = tRes.rows[0];
    if (!t) {
      throw new DomainError(404, 'TENANT_NOT_FOUND', `Hospitality venue '${tenantId}' was not found.`);
    }
    if (t.status !== 'active') {
      throw new DomainError(
        403,
        'TENANT_NOT_ACTIVE',
        `Hospitality venue '${t.business_name}' is currently '${t.status}'.`
      );
    }

    const secrets: Partial<Record<VaultSecretKind, string>> = {};
    if (requiredSecrets.length > 0) {
      const vRes = await tx.query<{ secret_kind: VaultSecretKind; sealed_envelope: string }>(
        `SELECT secret_kind, sealed_envelope
         FROM platform.credential_vault
         WHERE product_slug = 'hospitality_os'
           AND tenant_id = $1
           AND secret_kind = ANY($2::text[])`,
        [tenantId, [...requiredSecrets]]
      );
      for (const row of vRes.rows) {
        secrets[row.secret_kind] = await unsealVaultSecret(this.cfg.vault, {
          product: 'hospitality_os',
          tenantId,
          secretKind: row.secret_kind,
          sealedEnvelope: row.sealed_envelope,
        });
      }
    }

    return {
      tenantId,
      slug: t.slug,
      businessName: t.business_name,
      customHostname: t.custom_hostname,
      mpesaShortcode: t.mpesa_shortcode,
      mpesaWebhookSecretSha256: t.mpesa_webhook_secret_sha256,
      doorQrHmacSecret: t.door_qr_hmac_secret,
      kitchenOpen: Boolean(t.kitchen_open),
      status: t.status,
      secrets,
    };
  }

  private resolveDarajaCredentials(ctx: TenantRuntimeContext): DarajaCredentials {
    const fallback = this.cfg.defaultRails?.daraja;
    const consumerKey = ctx.secrets.daraja_consumer_key ?? fallback?.consumerKey ?? '';
    const consumerSecret = ctx.secrets.daraja_consumer_secret ?? fallback?.consumerSecret ?? '';
    const passkey = ctx.secrets.daraja_passkey ?? fallback?.passkey ?? '';
    const shortcode = ctx.mpesaShortcode || fallback?.shortcode || '';

    if (!consumerKey || !consumerSecret || !passkey || !shortcode) {
      throw new DomainError(
        503,
        'DARAJA_CREDENTIALS_MISSING',
        `M-Pesa Daraja credentials are not configured for venue '${ctx.slug}'.`
      );
    }

    const apiBase = (this.cfg.defaultRails?.publicApiBaseUrl ?? `https://api.${this.baseDomain}`).replace(
      /\/+$/,
      ''
    );

    return {
      environment: fallback?.environment ?? 'sandbox',
      consumerKey,
      consumerSecret,
      shortcode,
      passkey,
      transactionType: fallback?.transactionType ?? 'CustomerPayBillOnline',
      callbackUrl: `${apiBase}/v1/webhooks/daraja/${encodeURIComponent(ctx.tenantId)}`,
    };
  }

  private resolveStripeSecretKey(ctx: TenantRuntimeContext): string {
    const key = ctx.secrets.stripe_secret_key ?? this.cfg.defaultRails?.stripe?.secretKey ?? '';
    if (!key) {
      throw new DomainError(
        503,
        'STRIPE_CREDENTIALS_MISSING',
        `Stripe Visa/Card credentials are not configured for venue '${ctx.slug}'.`
      );
    }
    return key;
  }

  private resolveStripeWebhookSecret(ctx: TenantRuntimeContext): string {
    const secret = ctx.secrets.stripe_webhook_secret ?? this.cfg.defaultRails?.stripe?.webhookSecret ?? '';
    if (!secret) {
      throw new DomainError(
        503,
        'STRIPE_WEBHOOK_SECRET_MISSING',
        `Stripe webhook signing secret is not configured for venue '${ctx.slug}'.`
      );
    }
    return secret;
  }

  private resolvePayPalCredentials(ctx: TenantRuntimeContext): PayPalCredentials {
    const fallback = this.cfg.defaultRails?.paypal;
    const clientId = ctx.secrets.paypal_client_id ?? fallback?.clientId ?? '';
    const clientSecret = ctx.secrets.paypal_client_secret ?? fallback?.clientSecret ?? '';
    if (!clientId || !clientSecret) {
      throw new DomainError(
        503,
        'PAYPAL_CREDENTIALS_MISSING',
        `PayPal Orders v2 credentials are not configured for venue '${ctx.slug}'.`
      );
    }
    return {
      environment: fallback?.environment ?? 'sandbox',
      clientId,
      clientSecret,
    };
  }

  // ---------------------------------------------------------------------------
  // 1. Venue Staff Onboarding & Station-Scoped RBAC
  // ---------------------------------------------------------------------------
  public async createStaffMember(
    session: AuthenticatedSession,
    rawTenantId: string,
    input: CreateVenueStaffInput,
    meta: RequestAuditMeta
  ) {
    const tenantId = asTenantId(rawTenantId);
    assertTenantScopedAccess(session, 'hospitality_os', tenantId);
    assertPermission(session, 'staff:manage');

    const defaultStationByRole: Partial<Record<CreateVenueStaffInput['role'], StationType>> = {
      bartender: 'bar',
      kitchen: 'kitchen',
      dj: 'dj',
    };
    const resolvedStation: StationType | null =
      input.stationScope !== undefined
        ? input.stationScope
        : (defaultStationByRole[input.role] ?? null);

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId);

      assertStrongPassword(input.password, {
        role: input.role,
        username: input.username,
        tenantSlug: ctx.slug,
      });

      const quotaRes = await tx.query<{ plan_tier: PlanTier }>(
        `SELECT plan_tier FROM hospitality.tenant_quotas WHERE tenant_id = $1 LIMIT 1`,
        [tenantId]
      );
      const tier: PlanTier = quotaRes.rows[0]?.plan_tier ?? 'growth';
      const maxStaff = PLAN_TIER_QUOTAS[tier].maxActiveStaff;

      const countRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM hospitality.staff_memberships WHERE active = TRUE`
      );
      if (Number(countRes.rows[0]?.cnt ?? 0) >= maxStaff) {
        throw new DomainError(
          409,
          'PLAN_STAFF_QUOTA_REACHED',
          `Plan tier '${tier}' allows up to ${maxStaff} active staff members.`
        );
      }

      const dupRes = await tx.query<{ id: string }>(
        `SELECT id FROM hospitality.staff_memberships WHERE lower(username) = lower($1) LIMIT 1`,
        [input.username]
      );
      if (dupRes.rows[0]) {
        throw new DomainError(
          409,
          'STAFF_USERNAME_EXISTS',
          `Staff username '${input.username}' already exists at this venue.`
        );
      }

      const passwordHash = await hashPasswordPbkdf2(input.password);
      const principalId = `prc_${randomHex(12)}`;
      const membershipId = `stm_${randomHex(10)}`;

      await tx.query(
        `INSERT INTO platform.principals (
           id, phone_e164, full_name, password_hash, is_founder_admin, active
         ) VALUES ($1, $2, $3, $4, FALSE, TRUE)`,
        [principalId, input.phone, input.fullName, passwordHash]
      );

      await tx.query(
        `INSERT INTO hospitality.staff_memberships (
           id, tenant_id, principal_id, username, role, station_scope, active
         ) VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
        [membershipId, tenantId, principalId, input.username, input.role, resolvedStation]
      );

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hospitality.staff_created',
        resourceType: 'staff_membership',
        resourceId: membershipId,
        meta,
        details: { username: input.username, role: input.role, stationScope: resolvedStation },
      });

      return {
        membershipId,
        principalId,
        tenantId,
        username: input.username,
        fullName: input.fullName,
        role: input.role,
        stationScope: resolvedStation,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Catalog & Real-Time Auto-86 Inventory Management
  // ---------------------------------------------------------------------------
  public async upsertCatalogItem(
    session: AuthenticatedSession,
    rawTenantId: string,
    input: UpsertCatalogItemInput,
    meta: RequestAuditMeta
  ) {
    const tenantId = asTenantId(rawTenantId);
    assertTenantScopedAccess(session, 'hospitality_os', tenantId);
    assertPermission(session, 'catalog:manage');

    const effectiveStock = input.stockQty === undefined ? null : input.stockQty;
    const effectiveAvailable =
      effectiveStock !== null && effectiveStock <= 0 ? false : input.available;

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      await this.loadActiveTenantContext(tx, tenantId);
      const itemId = `cat_${randomHex(10)}`;

      const res = await tx.query<{
        id: string;
        sku: string;
        name: string;
        category: string;
        station: StationType;
        price_kes: number;
        stock_qty: number | null;
        available: boolean;
      }>(
        `INSERT INTO hospitality.catalog_items (
           id, tenant_id, sku, name, category, station, price_kes, stock_qty, available
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (tenant_id, sku) DO UPDATE SET
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           station = EXCLUDED.station,
           price_kes = EXCLUDED.price_kes,
           stock_qty = EXCLUDED.stock_qty,
           available = EXCLUDED.available,
           updated_at = NOW()
         RETURNING id, sku, name, category, station, price_kes, stock_qty, available`,
        [
          itemId,
          tenantId,
          input.sku,
          input.name,
          input.category,
          input.station,
          input.priceKes,
          effectiveStock,
          effectiveAvailable,
        ]
      );
      const row = res.rows[0]!;

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hospitality.catalog_item_upserted',
        resourceType: 'catalog_item',
        resourceId: row.id,
        meta,
        details: {
          sku: row.sku,
          priceKes: row.price_kes,
          stockQty: row.stock_qty,
          available: row.available,
        },
      });

      return {
        id: row.id,
        sku: row.sku,
        name: row.name,
        category: row.category,
        station: row.station,
        priceKes: Number(row.price_kes),
        stockQty: row.stock_qty === null ? null : Number(row.stock_qty),
        available: Boolean(row.available),
      };
    });
  }

  public async listCatalogItems(rawTenantId: string, options?: { onlyAvailable?: boolean }) {
    const tenantId = asTenantId(rawTenantId);
    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      await this.loadActiveTenantContext(tx, tenantId);
      const onlyAvail = options?.onlyAvailable ?? false;
      const res = await tx.query<{
        id: string;
        sku: string;
        name: string;
        category: string;
        station: StationType;
        price_kes: number;
        stock_qty: number | null;
        available: boolean;
      }>(
        `SELECT id, sku, name, category, station, price_kes, stock_qty, available
         FROM hospitality.catalog_items
         WHERE ($1::boolean = FALSE OR available = TRUE)
         ORDER BY category ASC, name ASC`,
        [onlyAvail]
      );

      return res.rows.map((r) => ({
        id: r.id,
        sku: r.sku,
        name: r.name,
        category: r.category,
        station: r.station,
        priceKes: Number(r.price_kes),
        stockQty: r.stock_qty === null ? null : Number(r.stock_qty),
        available: Boolean(r.available),
      }));
    });
  }

  public async updateCatalogInventory(
    session: AuthenticatedSession,
    rawTenantId: string,
    itemId: string,
    input: UpdateCatalogInventoryInput,
    meta: RequestAuditMeta
  ) {
    const tenantId = asTenantId(rawTenantId);
    assertTenantScopedAccess(session, 'hospitality_os', tenantId);
    assertPermission(session, 'catalog:manage');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const curRes = await tx.query<{
        id: string;
        sku: string;
        stock_qty: number | null;
        available: boolean;
      }>(
        `SELECT id, sku, stock_qty, available
         FROM hospitality.catalog_items
         WHERE id = $1
         FOR UPDATE`,
        [itemId]
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new DomainError(404, 'CATALOG_ITEM_NOT_FOUND', `Catalog item '${itemId}' was not found.`);
      }

      const nextStock =
        input.stockQty !== undefined
          ? input.stockQty
          : cur.stock_qty === null
            ? null
            : Number(cur.stock_qty);

      let nextAvailable = input.available !== undefined ? input.available : Boolean(cur.available);
      if (nextStock !== null && nextStock <= 0) {
        nextAvailable = false;
      }

      const upd = await tx.query<{
        id: string;
        sku: string;
        name: string;
        station: StationType;
        price_kes: number;
        stock_qty: number | null;
        available: boolean;
      }>(
        `UPDATE hospitality.catalog_items
         SET stock_qty = $1,
             available = $2,
             updated_at = NOW()
         WHERE id = $3
         RETURNING id, sku, name, station, price_kes, stock_qty, available`,
        [nextStock, nextAvailable, itemId]
      );
      const row = upd.rows[0]!;

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'hospitality.catalog_inventory_updated',
        resourceType: 'catalog_item',
        resourceId: row.id,
        meta,
        details: { sku: row.sku, stockQty: row.stock_qty, available: row.available },
      });

      return {
        id: row.id,
        sku: row.sku,
        name: row.name,
        station: row.station,
        priceKes: Number(row.price_kes),
        stockQty: row.stock_qty === null ? null : Number(row.stock_qty),
        available: Boolean(row.available),
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Idempotent Pay-First Order Creation (Server-Authoritative Pricing, Zero Unpaid KDS)
  // ---------------------------------------------------------------------------
  public async createPayFirstOrder(params: {
    session: AuthenticatedSession | null;
    rawTenantId: string;
    input: CreatePayFirstOrderInput;
    sourceChannel?: 'pos' | 'qr_web' | 'whatsapp_ai';
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    const channel = params.sourceChannel ?? (params.session ? 'pos' : 'qr_web');

    if (params.session) {
      assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
      assertPermission(params.session, 'orders:write');
    }

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId);

      // Idempotent duplicate check per (tenant_id, idempotency_key)
      const existingRes = await tx.query<{
        id: string;
        order_ref: string;
        table_label: string;
        guest_id: string | null;
        guest_name: string;
        total_kes: number;
        paid_kes: number;
        status: string;
      }>(
        `SELECT id, order_ref, table_label, guest_id, guest_name, total_kes, paid_kes, status
         FROM hospitality.orders
         WHERE idempotency_key = $1
         LIMIT 1`,
        [params.input.idempotencyKey]
      );
      if (existingRes.rows[0]) {
        const ex = existingRes.rows[0];
        return {
          orderId: ex.id,
          orderRef: ex.order_ref,
          tenantId,
          tableLabel: ex.table_label,
          guestId: ex.guest_id,
          guestName: ex.guest_name,
          totalKes: Number(ex.total_kes),
          paidKes: Number(ex.paid_kes),
          status: ex.status,
          kdsTicketsQueued: 0,
          idempotentReplay: true,
        };
      }

      // Consolidate duplicate catalogItemId lines so split lines cannot bypass stock limits
      const qtyByItem = new Map<string, number>();
      for (const line of params.input.items) {
        qtyByItem.set(line.catalogItemId, (qtyByItem.get(line.catalogItemId) ?? 0) + line.quantity);
      }
      const requestedIds = [...qtyByItem.keys()].sort((a, b) => a.localeCompare(b));

      const catRes = await tx.query<{
        id: string;
        sku: string;
        name: string;
        station: StationType;
        price_kes: number;
        stock_qty: number | null;
        available: boolean;
      }>(
        `SELECT id, sku, name, station, price_kes, stock_qty, available
         FROM hospitality.catalog_items
         WHERE id = ANY($1::text[])
         ORDER BY id ASC`,
        [requestedIds]
      );
      const catalogMap = new Map(catRes.rows.map((r) => [r.id, r]));

      let totalKes = 0;
      const validatedLines: Array<{
        catalogItemId: string;
        name: string;
        station: StationType;
        unitPriceKes: number;
        quantity: number;
        lineTotalKes: number;
      }> = [];

      for (const itemId of requestedIds) {
        const item = catalogMap.get(itemId);
        if (!item) {
          throw new DomainError(404, 'CATALOG_ITEM_NOT_FOUND', `Menu item '${itemId}' does not exist.`);
        }
        if (!item.available) {
          throw new DomainError(409, 'ITEM_SOLD_OUT_86D', `Menu item '${item.name}' is currently sold out (86'd).`);
        }
        if (item.station === 'kitchen' && !ctx.kitchenOpen) {
          throw new DomainError(409, 'KITCHEN_CLOSED', `Kitchen is currently closed; cannot order '${item.name}'.`);
        }
        const qty = qtyByItem.get(itemId)!;
        if (item.stock_qty !== null && Number(item.stock_qty) < qty) {
          throw new DomainError(
            409,
            'INSUFFICIENT_ITEM_STOCK',
            `Only ${item.stock_qty} remaining for '${item.name}' (requested ${qty}).`
          );
        }
        const unitPriceKes = Number(item.price_kes);
        const lineTotalKes = unitPriceKes * qty;
        totalKes += lineTotalKes;
        validatedLines.push({
          catalogItemId: item.id,
          name: item.name,
          station: item.station,
          unitPriceKes,
          quantity: qty,
          lineTotalKes,
        });
      }

      let guestId: string | null = null;
      if (params.input.guestPhone) {
        const gRes = await tx.query<{ id: string }>(
          `INSERT INTO hospitality.guests (id, tenant_id, phone_e164, full_name)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET
             full_name = CASE
               WHEN hospitality.guests.full_name = 'Walk-In Guest' THEN EXCLUDED.full_name
               ELSE hospitality.guests.full_name
             END,
             updated_at = NOW()
           RETURNING id`,
          [`gst_${randomHex(10)}`, tenantId, params.input.guestPhone, params.input.guestName]
        );
        guestId = gRes.rows[0]?.id ?? null;
      }

      const orderId = `ord_${randomHex(12)}`;
      const orderRef = `${ctx.slug.slice(0, 4).toUpperCase()}-${randomHex(3).toUpperCase()}`;

      await tx.query(
        `INSERT INTO hospitality.orders (
           id, tenant_id, order_ref, idempotency_key, table_label, guest_id, guest_name,
           total_kes, paid_kes, status, source_channel, created_by_principal_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 'pending_payment', $9, $10)`,
        [
          orderId,
          tenantId,
          orderRef,
          params.input.idempotencyKey,
          params.input.tableLabel,
          guestId,
          params.input.guestName,
          totalKes,
          channel,
          params.session?.principalId ?? null,
        ]
      );

      for (const line of validatedLines) {
        await tx.query(
          `INSERT INTO hospitality.order_items (
             id, tenant_id, order_id, catalog_item_id, item_name_snapshot,
             station, unit_price_kes, quantity, line_total_kes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            `oli_${randomHex(10)}`,
            tenantId,
            orderId,
            line.catalogItemId,
            line.name,
            line.station,
            line.unitPriceKes,
            line.quantity,
            line.lineTotalKes,
          ]
        );
      }

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: params.session?.principalId ?? null,
        actorRole: params.session?.role ?? 'guest_checkout',
        action: 'hospitality.order_created_pending_payment',
        resourceType: 'order',
        resourceId: orderId,
        meta: params.meta,
        details: { orderRef, tableLabel: params.input.tableLabel, totalKes, itemCount: validatedLines.length },
      });

      return {
        orderId,
        orderRef,
        tenantId,
        tableLabel: params.input.tableLabel,
        guestId,
        guestName: params.input.guestName,
        totalKes,
        paidKes: 0,
        status: 'pending_payment' as const,
        lines: validatedLines,
        // Pay-First Invariant: zero KDS tickets exist until verified settlement!
        kdsTicketsQueued: 0,
        idempotentReplay: false,
      };
    });
  }

  public async getOrderDetails(rawTenantId: string, orderId: string) {
    const tenantId = asTenantId(rawTenantId);
    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ordRes = await tx.query<{
        id: string;
        order_ref: string;
        table_label: string;
        guest_id: string | null;
        guest_name: string;
        total_kes: number;
        paid_kes: number;
        status: string;
        source_channel: string;
        settled_at: Date | string | null;
      }>(
        `SELECT id, order_ref, table_label, guest_id, guest_name, total_kes, paid_kes,
                status, source_channel, settled_at
         FROM hospitality.orders
         WHERE id = $1
         LIMIT 1`,
        [orderId]
      );
      const ord = ordRes.rows[0];
      if (!ord) {
        throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${orderId}' was not found.`);
      }

      const tktRes = await tx.query<{
        id: string;
        station: StationType;
        status: string;
        items_json: unknown;
      }>(
        `SELECT id, station, status, items_json
         FROM hospitality.station_tickets
         WHERE order_id = $1
         ORDER BY station ASC`,
        [orderId]
      );

      return {
        orderId: ord.id,
        orderRef: ord.order_ref,
        tableLabel: ord.table_label,
        guestId: ord.guest_id,
        guestName: ord.guest_name,
        totalKes: Number(ord.total_kes),
        paidKes: Number(ord.paid_kes),
        status: ord.status,
        sourceChannel: ord.source_channel,
        settledAt: ord.settled_at,
        stationTickets: tktRes.rows,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 4. 3-Phase Short-Transaction Multi-Rail Checkout (Daraja STK, Stripe/Visa, PayPal)
  // ---------------------------------------------------------------------------
  public async initiateOrderCheckout(params: {
    rawTenantId: string;
    orderId: string;
    input: InitiateOrderCheckoutInput;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    const neededSecrets: VaultSecretKind[] =
      params.input.paymentMethod === 'mpesa_stk'
        ? ['daraja_consumer_key', 'daraja_consumer_secret', 'daraja_passkey']
        : params.input.paymentMethod === 'stripe_card'
          ? ['stripe_secret_key']
          : ['paypal_client_id', 'paypal_client_secret'];

    // Phase A: Short DB transaction (no external HTTP inside DB lock!)
    const phaseA = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId, neededSecrets);
      const ordRes = await tx.query<{
        id: string;
        order_ref: string;
        table_label: string;
        total_kes: number;
        status: string;
        guest_phone: string | null;
      }>(
        `SELECT o.id, o.order_ref, o.table_label, o.total_kes, o.status, g.phone_e164 AS guest_phone
         FROM hospitality.orders o
         LEFT JOIN hospitality.guests g ON g.id = o.guest_id
         WHERE o.id = $1
         LIMIT 1`,
        [params.orderId]
      );
      const ord = ordRes.rows[0];
      if (!ord) {
        throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${params.orderId}' was not found.`);
      }
      if (ord.status !== 'pending_payment') {
        throw new DomainError(
          409,
          'ORDER_NOT_PAYABLE',
          `Order '${ord.order_ref}' cannot initiate checkout in status '${ord.status}'.`
        );
      }
      return { ctx, ord };
    });

    const quote = quoteMinorUnitsFromKes(Number(phaseA.ord.total_kes), params.input.currency, {
      forPayPal: params.input.paymentMethod === 'paypal_order',
      ...(this.cfg.defaultRails?.fxRates ? { fxRates: this.cfg.defaultRails.fxRates } : {}),
    });

    const attemptId = `pay_${randomHex(12)}`;
    const fetchImpl = this.cfg.defaultRails?.fetchImpl;
    const portalBase = `https://${phaseA.ctx.customHostname}`;

    let provider: PaymentProvider;
    let providerCheckoutId: string;
    let checkoutUrl: string | null = null;
    let clientSecret: string | null = null;
    let customerMessage = 'Complete payment to dispatch your order to the venue stations.';
    const phoneE164 = params.input.customerPhone ?? phaseA.ord.guest_phone ?? null;

    // Phase B: External Payment Gateway HTTP Call OUTSIDE PostgreSQL Transaction
    if (params.input.paymentMethod === 'mpesa_stk') {
      if (params.input.currency !== 'KES') {
        throw new DomainError(422, 'MPESA_REQUIRES_KES', 'M-Pesa Daraja STK Push settles strictly in KES.');
      }
      if (!phoneE164) {
        throw new DomainError(
          400,
          'CUSTOMER_PHONE_REQUIRED',
          'customerPhone is required for M-Pesa Daraja STK Push.'
        );
      }
      provider = 'daraja';
      const darajaCreds = this.resolveDarajaCredentials(phaseA.ctx);
      const stk = await initiateDarajaStkPush({
        credentials: darajaCreds,
        phoneE164,
        amountKes: Number(phaseA.ord.total_kes),
        accountReference: phaseA.ord.order_ref,
        transactionDesc: `${phaseA.ctx.slug} ${phaseA.ord.table_label}`,
        fetchImpl,
      });
      providerCheckoutId = stk.checkoutRequestId;
      customerMessage = stk.customerMessage;
    } else if (params.input.paymentMethod === 'stripe_card') {
      provider = 'stripe';
      const stripeKey = this.resolveStripeSecretKey(phaseA.ctx);
      const created = await createStripeCardCheckout({
        secretKey: stripeKey,
        idempotencyKey: attemptId,
        mode: params.input.stripeMode,
        orderId: phaseA.ord.id,
        tenantId,
        productLabel: `${phaseA.ctx.businessName} — Order ${phaseA.ord.order_ref} (${phaseA.ord.table_label})`,
        currency: quote.currency,
        expectedMinorUnits: quote.expectedMinorUnits,
        customerEmail: params.input.customerEmail,
        successUrl:
          params.input.successReturnUrl ?? `${portalBase}/orders/${phaseA.ord.id}/success`,
        cancelUrl:
          params.input.cancelReturnUrl ?? `${portalBase}/orders/${phaseA.ord.id}/cancel`,
        fetchImpl,
      });
      providerCheckoutId = created.providerCheckoutId;
      checkoutUrl = created.checkoutUrl;
      clientSecret = created.clientSecret;
      customerMessage =
        params.input.stripeMode === 'payment_intent'
          ? 'Confirm Visa/Mastercard PaymentIntent using clientSecret.'
          : 'Redirect guest to Stripe Visa/Card Checkout URL.';
    } else {
      provider = 'paypal';
      const paypalCreds = this.resolvePayPalCredentials(phaseA.ctx);
      const created = await createPayPalOrder({
        credentials: paypalCreds,
        idempotencyKey: attemptId,
        orderId: phaseA.ord.id,
        tenantId,
        description: `${phaseA.ctx.businessName} Order ${phaseA.ord.order_ref}`,
        currency: quote.currency,
        expectedMinorUnits: quote.expectedMinorUnits,
        returnUrl:
          params.input.successReturnUrl ?? `${portalBase}/orders/${phaseA.ord.id}/paypal-return`,
        cancelUrl:
          params.input.cancelReturnUrl ?? `${portalBase}/orders/${phaseA.ord.id}/paypal-cancel`,
        fetchImpl,
      });
      providerCheckoutId = created.paypalOrderId;
      checkoutUrl = created.approveUrl;
      customerMessage = 'Redirect guest to PayPal approval URL, then capture server-to-server.';
    }

    // Phase C: Short DB transaction to persist initiated attempt
    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO hospitality.payment_attempts (
           id, tenant_id, order_id, provider, payment_method, currency,
           phone_e164, expected_amount_kes, expected_minor_units,
           provider_checkout_id, checkout_url, client_secret, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'initiated')`,
        [
          attemptId,
          tenantId,
          phaseA.ord.id,
          provider,
          params.input.paymentMethod,
          quote.currency,
          phoneE164,
          Number(phaseA.ord.total_kes),
          quote.expectedMinorUnits,
          providerCheckoutId,
          checkoutUrl,
          clientSecret,
        ]
      );

      return {
        attemptId,
        orderId: phaseA.ord.id,
        orderRef: phaseA.ord.order_ref,
        provider,
        paymentMethod: params.input.paymentMethod,
        currency: quote.currency,
        expectedAmountKes: Number(phaseA.ord.total_kes),
        expectedMinorUnits: quote.expectedMinorUnits,
        decimalAmount: quote.decimalValue,
        providerCheckoutId,
        checkoutUrl,
        clientSecret,
        customerMessage,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 5. Multi-Rail Settlement Channels (Daraja, Stripe Visa, PayPal, Visa PDQ/Cash)
  // ---------------------------------------------------------------------------
  public async handleDarajaCallback(params: {
    rawTenantId: string;
    webhookToken: string;
    rawPayload: unknown;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    if (!params.webhookToken.trim()) {
      throw new DomainError(401, 'MISSING_DARAJA_WEBHOOK_TOKEN', 'Missing Daraja webhook authentication token.');
    }

    const tokenSha = await sha256Hex(params.webhookToken.trim());
    const parsed = parseDarajaStkCallback(params.rawPayload);

    const attemptLookup = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId);
      const validSecret = await timingSafeEqualStr(tokenSha, ctx.mpesaWebhookSecretSha256);
      if (!validSecret) {
        throw new DomainError(401, 'INVALID_DARAJA_WEBHOOK_TOKEN', 'Invalid Daraja webhook authentication token.');
      }

      const attRes = await tx.query<{
        id: string;
        order_id: string;
        expected_amount_kes: number;
        expected_minor_units: string;
      }>(
        `SELECT id, order_id, expected_amount_kes, expected_minor_units::text
         FROM hospitality.payment_attempts
         WHERE provider = 'daraja' AND provider_checkout_id = $1
         LIMIT 1
         FOR UPDATE`,
        [parsed.checkoutRequestId]
      );
      const att = attRes.rows[0];
      if (!att) {
        throw new DomainError(
          404,
          'PAYMENT_ATTEMPT_NOT_FOUND',
          `Daraja CheckoutRequestID '${parsed.checkoutRequestId}' was not found.`
        );
      }

      if (!parsed.succeeded) {
        await tx.query(
          `UPDATE hospitality.payment_attempts
           SET status = 'failed', result_code = $1, updated_at = NOW()
           WHERE id = $2`,
          [parsed.resultCode, att.id]
        );
        return { failed: true as const, attemptId: att.id, orderId: att.order_id };
      }

      return {
        failed: false as const,
        attemptId: att.id,
        orderId: att.order_id,
        expectedMinorUnits: Number(att.expected_minor_units) || Number(att.expected_amount_kes) * 100,
      };
    });

    if (attemptLookup.failed || !parsed.succeeded) {
      return {
        settled: false as const,
        status: 'failed' as const,
        resultCode: parsed.resultCode,
      };
    }

    return this.settleVerifiedOrderPayment({
      tenantId,
      orderId: attemptLookup.orderId,
      attemptId: attemptLookup.attemptId,
      provider: 'daraja',
      paymentMethod: 'mpesa_stk',
      currency: 'KES',
      expectedCurrency: 'KES',
      expectedMinorUnits: attemptLookup.expectedMinorUnits,
      paidMinorUnits: parsed.paidAmountKes * 100,
      providerReceipt: parsed.mpesaReceipt,
      providerEventId: `daraja_${parsed.checkoutRequestId}_${parsed.mpesaReceipt}`,
      eventType: 'daraja.stk.completed',
      payerPhoneE164: parsed.phoneE164 || null,
      cardBrand: null,
      cardLast4: null,
      actorPrincipalId: null,
      actorRole: 'daraja_webhook',
      idempotencyKey: `daraja_stk_${parsed.checkoutRequestId}`,
      meta: params.meta,
    });
  }

  public async handleStripeWebhook(params: {
    rawTenantId: string;
    rawBody: string;
    stripeSignatureHeader: string;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);

    const webhookSecret = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId, ['stripe_webhook_secret']);
      return this.resolveStripeWebhookSecret(ctx);
    });

    await verifyStripeWebhookSignature({
      rawBody: params.rawBody,
      stripeSignatureHeader: params.stripeSignatureHeader,
      webhookSecret,
    });

    const extracted = extractStripeSettlementFromEvent(params.rawBody);
    if (!extracted.actionable) {
      return { settled: false as const, ignored: true as const, reason: extracted.reason };
    }

    if (extracted.tenantId && extracted.tenantId !== tenantId) {
      throw new DomainError(
        403,
        'STRIPE_WEBHOOK_TENANT_MISMATCH',
        'Stripe event tenant metadata does not match webhook target tenant.'
      );
    }

    const attempt = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const seen = await tx.query<{ event_id: string }>(
        `SELECT event_id FROM platform.processed_webhook_events WHERE provider = 'stripe' AND event_id = $1 LIMIT 1`,
        [extracted.eventId]
      );
      if (seen.rows[0]) {
        return { alreadyProcessed: true as const };
      }

      const attRes = await tx.query<{
        id: string;
        order_id: string;
        currency: PaymentCurrency;
        expected_minor_units: string;
      }>(
        `SELECT id, order_id, currency, expected_minor_units::text
         FROM hospitality.payment_attempts
         WHERE provider = 'stripe'
           AND (provider_checkout_id = $1 OR ($2::text IS NOT NULL AND order_id = $2))
         ORDER BY created_at DESC
         LIMIT 1`,
        [extracted.providerCheckoutId, extracted.orderId]
      );
      const row = attRes.rows[0];
      if (!row) {
        throw new DomainError(
          404,
          'STRIPE_ATTEMPT_NOT_FOUND',
          `Stripe checkout '${extracted.providerCheckoutId}' was not found for this venue.`
        );
      }
      return {
        alreadyProcessed: false as const,
        attemptId: row.id,
        orderId: row.order_id,
        expectedCurrency: row.currency,
        expectedMinorUnits: Number(row.expected_minor_units),
      };
    });

    if (attempt.alreadyProcessed) {
      return { settled: true as const, idempotentReplay: true as const };
    }

    return this.settleVerifiedOrderPayment({
      tenantId,
      orderId: attempt.orderId,
      attemptId: attempt.attemptId,
      provider: 'stripe',
      paymentMethod: 'stripe_card',
      currency: extracted.currency,
      expectedCurrency: attempt.expectedCurrency,
      expectedMinorUnits: attempt.expectedMinorUnits,
      paidMinorUnits: extracted.paidMinorUnits,
      providerReceipt: extracted.providerReceipt,
      providerEventId: extracted.eventId,
      eventType: extracted.eventType,
      payerPhoneE164: null,
      cardBrand: extracted.cardBrand ?? 'visa',
      cardLast4: extracted.cardLast4,
      actorPrincipalId: null,
      actorRole: 'stripe_webhook',
      idempotencyKey: `stripe_evt_${extracted.eventId}`,
      meta: params.meta,
    });
  }

  public async capturePayPalCheckout(params: {
    rawTenantId: string;
    paypalOrderId: string;
    idempotencyKey: string;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);

    // Phase A: Resolve PayPal credentials and pending attempt inside short DB transaction
    const precheck = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId, [
        'paypal_client_id',
        'paypal_client_secret',
      ]);
      const attRes = await tx.query<{
        id: string;
        order_id: string;
        currency: PaymentCurrency;
        expected_minor_units: string;
        status: string;
        mpesa_receipt: string | null;
      }>(
        `SELECT id, order_id, currency, expected_minor_units::text, status, mpesa_receipt
         FROM hospitality.payment_attempts
         WHERE provider = 'paypal' AND provider_checkout_id = $1
         LIMIT 1`,
        [params.paypalOrderId]
      );
      const att = attRes.rows[0];
      if (!att) {
        throw new DomainError(
          404,
          'PAYPAL_ATTEMPT_NOT_FOUND',
          `PayPal order '${params.paypalOrderId}' was not found for this venue.`
        );
      }
      if (att.status === 'settled') {
        return {
          alreadySettled: true as const,
          orderId: att.order_id,
          receipt: att.mpesa_receipt,
        };
      }
      return {
        alreadySettled: false as const,
        paypalCreds: this.resolvePayPalCredentials(ctx),
        attemptId: att.id,
        orderId: att.order_id,
        expectedCurrency: att.currency,
        expectedMinorUnits: Number(att.expected_minor_units),
      };
    });

    if (precheck.alreadySettled) {
      return {
        settled: true as const,
        orderId: precheck.orderId,
        providerReceipt: precheck.receipt,
        idempotentReplay: true as const,
      };
    }

    // Phase B: Server-to-server PayPal Orders v2 capture OUTSIDE DB transaction
    const captured = await captureAndVerifyPayPalOrder({
      credentials: precheck.paypalCreds,
      paypalOrderId: params.paypalOrderId,
      idempotencyKey: params.idempotencyKey,
      fetchImpl: this.cfg.defaultRails?.fetchImpl,
    });

    if (captured.tenantId && captured.tenantId !== tenantId) {
      throw new DomainError(403, 'PAYPAL_TENANT_MISMATCH', 'PayPal custom_id does not match venue tenant.');
    }

    // Phase C: Atomic Pay-First settlement
    return this.settleVerifiedOrderPayment({
      tenantId,
      orderId: precheck.orderId,
      attemptId: precheck.attemptId,
      provider: 'paypal',
      paymentMethod: 'paypal_order',
      currency: captured.currency,
      expectedCurrency: precheck.expectedCurrency,
      expectedMinorUnits: precheck.expectedMinorUnits,
      paidMinorUnits: captured.paidMinorUnits,
      providerReceipt: captured.captureId,
      providerEventId: `paypal_cap_${captured.captureId}`,
      eventType: 'paypal.order.captured',
      payerPhoneE164: null,
      cardBrand: captured.cardBrand,
      cardLast4: captured.cardLast4,
      actorPrincipalId: null,
      actorRole: 'paypal_capture',
      idempotencyKey: `paypal_cap_${captured.captureId}`,
      meta: params.meta,
    });
  }

  public async settleCounterPosOrder(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    orderId: string;
    input: CounterPosSettleOrderInput;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
    assertPermission(params.session, 'payments:settle');

    const orderTotalKes = await withTenantTransaction(this.pool, tenantId, async (tx) => {
      await this.loadActiveTenantContext(tx, tenantId);
      const res = await tx.query<{ total_kes: number }>(
        `SELECT total_kes FROM hospitality.orders WHERE id = $1 LIMIT 1`,
        [params.orderId]
      );
      if (!res.rows[0]) {
        throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${params.orderId}' was not found.`);
      }
      return Number(res.rows[0].total_kes);
    });

    const provider: PaymentProvider =
      params.input.paymentMethod === 'mpesa_c2b' ? 'daraja' : 'manual_pos';

    return this.settleVerifiedOrderPayment({
      tenantId,
      orderId: params.orderId,
      attemptId: null,
      provider,
      paymentMethod: params.input.paymentMethod,
      currency: 'KES',
      expectedCurrency: 'KES',
      expectedMinorUnits: orderTotalKes * 100,
      paidMinorUnits: params.input.paidAmountKes * 100,
      providerReceipt: params.input.providerReceipt,
      providerEventId: null,
      eventType: `pos.${params.input.paymentMethod}`,
      payerPhoneE164: null,
      cardBrand:
        params.input.cardBrand ??
        (params.input.paymentMethod === 'visa_card_pdq' ? 'visa' : null),
      cardLast4: params.input.cardLast4 ?? null,
      actorPrincipalId: params.session.principalId,
      actorRole: params.session.role,
      idempotencyKey: params.input.idempotencyKey,
      meta: params.meta,
    });
  }

  /**
   * Authoritative Atomic Pay-First Settlement Engine:
   * 1. Locks `hospitality.orders FOR UPDATE`.
   * 2. Rejects underpayment or currency mismatch (persisting `underpaid_rejected` status
   *    before throwing 422 so zero KDS tickets or inventory unlocks occur).
   * 3. Locks `hospitality.catalog_items` in `ORDER BY id ASC FOR UPDATE` (deadlock-free),
   *    decrements stock, and Auto-86s (`available = FALSE`) items reaching 0!
   * 4. Records immutable `hospitality.payment_ledger` credit.
   * 5. Splits `order_items` by station (`kitchen`, `bar`, `dj`) into FIFO `station_tickets`.
   * 6. Awards VIP loyalty points and promotes guest VIP tier (`silver` -> `gold` -> `platinum` -> `diamond`).
   */
  private async settleVerifiedOrderPayment(params: {
    tenantId: TenantId;
    orderId: string;
    attemptId: string | null;
    provider: PaymentProvider;
    paymentMethod: PaymentMethod;
    currency: PaymentCurrency;
    expectedCurrency: PaymentCurrency;
    expectedMinorUnits: number;
    paidMinorUnits: number;
    providerReceipt: string;
    providerEventId: string | null;
    eventType: string;
    payerPhoneE164: string | null;
    cardBrand: string | null;
    cardLast4: string | null;
    actorPrincipalId: string | null;
    actorRole: string;
    idempotencyKey: string;
    meta: RequestAuditMeta;
  }) {
    const txOutcome = await withTenantTransaction(this.pool, params.tenantId, async (tx) => {
      if (params.providerEventId && params.provider !== 'manual_pos') {
        const seen = await tx.query<{ event_id: string }>(
          `SELECT event_id FROM platform.processed_webhook_events
           WHERE provider = $1 AND event_id = $2
           LIMIT 1`,
          [params.provider, params.providerEventId]
        );
        if (seen.rows[0]) {
          return { kind: 'replay' as const, orderId: params.orderId };
        }
      }

      const ordRes = await tx.query<{
        id: string;
        order_ref: string;
        table_label: string;
        guest_id: string | null;
        guest_name: string;
        total_kes: number;
        paid_kes: number;
        status: string;
      }>(
        `SELECT id, order_ref, table_label, guest_id, guest_name, total_kes, paid_kes, status
         FROM hospitality.orders
         WHERE id = $1
         FOR UPDATE`,
        [params.orderId]
      );
      const ord = ordRes.rows[0];
      if (!ord) {
        throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${params.orderId}' was not found.`);
      }

      // Idempotent duplicate settlement handling
      if (['paid', 'preparing', 'ready', 'dispatched'].includes(ord.status)) {
        const ledRes = await tx.query<{ provider_receipt: string }>(
          `SELECT provider_receipt FROM hospitality.payment_ledger
           WHERE order_id = $1 AND direction = 'credit'
           LIMIT 1`,
          [ord.id]
        );
        const existingReceipt = ledRes.rows[0]?.provider_receipt;
        if (existingReceipt === params.providerReceipt || params.idempotencyKey) {
          if (existingReceipt && existingReceipt !== params.providerReceipt && params.provider === 'manual_pos') {
            throw new DomainError(
              409,
              'ORDER_ALREADY_SETTLED',
              `Order '${ord.order_ref}' is already settled with receipt '${existingReceipt}'.`
            );
          }
          return {
            kind: 'replay' as const,
            orderId: ord.id,
            orderRef: ord.order_ref,
            providerReceipt: existingReceipt ?? params.providerReceipt,
          };
        }
      }

      if (ord.status !== 'pending_payment') {
        throw new DomainError(
          409,
          'ORDER_INVALID_STATE_FOR_SETTLEMENT',
          `Order '${ord.order_ref}' cannot be settled from status '${ord.status}'.`
        );
      }

      // Hard Pay-First Financial Gate: currency match + paidMinorUnits >= expectedMinorUnits
      if (
        params.currency !== params.expectedCurrency ||
        params.paidMinorUnits < params.expectedMinorUnits
      ) {
        if (params.attemptId) {
          const underpaidKes =
            params.currency === 'KES' ? Math.floor(params.paidMinorUnits / 100) : null;
          await tx.query(
            `UPDATE hospitality.payment_attempts
             SET status = 'underpaid_rejected',
                 paid_minor_units = $1,
                 paid_amount_kes = $2,
                 provider_event_id = $3,
                 updated_at = NOW()
             WHERE id = $4`,
            [params.paidMinorUnits, underpaidKes, params.providerEventId, params.attemptId]
          );
        }
        await recordAuditLog(tx, {
          productSlug: 'hospitality_os',
          tenantId: params.tenantId,
          actorPrincipalId: params.actorPrincipalId,
          actorRole: params.actorRole,
          action: 'hospitality.payment_underpaid_rejected',
          resourceType: 'order',
          resourceId: ord.id,
          meta: params.meta,
          details: {
            expectedCurrency: params.expectedCurrency,
            actualCurrency: params.currency,
            expectedMinorUnits: params.expectedMinorUnits,
            paidMinorUnits: params.paidMinorUnits,
            providerReceipt: params.providerReceipt,
          },
        });
        return {
          kind: 'underpaid' as const,
          orderRef: ord.order_ref,
        };
      }

      // Fetch order lines and lock catalog items in strict ascending ID order (deadlock-free!)
      const itemsRes = await tx.query<{
        catalog_item_id: string;
        item_name_snapshot: string;
        station: StationType;
        unit_price_kes: number;
        quantity: number;
        line_total_kes: number;
      }>(
        `SELECT catalog_item_id, item_name_snapshot, station, unit_price_kes, quantity, line_total_kes
         FROM hospitality.order_items
         WHERE order_id = $1
         ORDER BY catalog_item_id ASC`,
        [ord.id]
      );
      const uniqueCatalogIds = [...new Set(itemsRes.rows.map((r) => r.catalog_item_id))].sort((a, b) =>
        a.localeCompare(b)
      );

      const lockedCatRes = await tx.query<{
        id: string;
        name: string;
        stock_qty: number | null;
      }>(
        `SELECT id, name, stock_qty
         FROM hospitality.catalog_items
         WHERE id = ANY($1::text[])
         ORDER BY id ASC
         FOR UPDATE`,
        [uniqueCatalogIds]
      );
      const stockMap = new Map(lockedCatRes.rows.map((r) => [r.id, r]));

      const auto86dItems: string[] = [];
      for (const line of itemsRes.rows) {
        const cat = stockMap.get(line.catalog_item_id);
        if (cat && cat.stock_qty !== null) {
          const remaining = Math.max(0, Number(cat.stock_qty) - Number(line.quantity));
          const nowSoldOut = remaining <= 0;
          await tx.query(
            `UPDATE hospitality.catalog_items
             SET stock_qty = $1,
                 available = CASE WHEN $2::boolean THEN FALSE ELSE available END,
                 updated_at = NOW()
             WHERE id = $3`,
            [remaining, nowSoldOut, cat.id]
          );
          if (nowSoldOut) {
            auto86dItems.push(cat.id);
          }
        }
      }

      if (params.providerEventId && params.provider !== 'manual_pos') {
        await tx.query(
          `INSERT INTO platform.processed_webhook_events (provider, event_id, tenant_id, object_id, event_type)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (provider, event_id) DO NOTHING`,
          [params.provider, params.providerEventId, params.tenantId, ord.id, params.eventType]
        );
      }

      if (params.attemptId) {
        await tx.query(
          `UPDATE hospitality.payment_attempts
           SET status = 'settled',
               result_code = 0,
               paid_amount_kes = $1,
               paid_minor_units = $2,
               mpesa_receipt = $3,
               provider_event_id = $4,
               card_brand = $5,
               card_last4 = $6,
               updated_at = NOW()
           WHERE id = $7`,
          [
            Number(ord.total_kes),
            params.paidMinorUnits,
            params.providerReceipt,
            params.providerEventId,
            params.cardBrand,
            params.cardLast4,
            params.attemptId,
          ]
        );
      }

      const ledgerId = `plg_${randomHex(12)}`;
      await tx.query(
        `INSERT INTO hospitality.payment_ledger (
           id, tenant_id, order_id, idempotency_key, direction, provider, payment_method,
           currency, amount_kes, paid_minor_units, provider_receipt, card_brand, card_last4
         ) VALUES ($1, $2, $3, $4, 'credit', $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          ledgerId,
          params.tenantId,
          ord.id,
          params.idempotencyKey,
          params.provider,
          params.paymentMethod,
          params.currency,
          Number(ord.total_kes),
          params.paidMinorUnits,
          params.providerReceipt,
          params.cardBrand,
          params.cardLast4,
        ]
      );

      await tx.query(
        `UPDATE hospitality.orders
         SET status = 'paid',
             paid_kes = total_kes,
             settled_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [ord.id]
      );

      // Atomic Multi-Station KDS Ticket Splitting (Kitchen / Bar / DJ)
      const stationOrder: readonly StationType[] = ['kitchen', 'bar', 'dj'];
      const createdTickets: Array<{
        ticketId: string;
        station: StationType;
        status: 'queued';
        itemCount: number;
      }> = [];

      for (const station of stationOrder) {
        const stationLines = itemsRes.rows.filter((l) => l.station === station);
        if (stationLines.length === 0) continue;

        const ticketId = nextMonotonicTicketId();
        const itemsJson = stationLines.map((l) => ({
          catalogItemId: l.catalog_item_id,
          name: l.item_name_snapshot,
          quantity: Number(l.quantity),
        }));

        await tx.query(
          `INSERT INTO hospitality.station_tickets (
             id, tenant_id, order_id, station, table_label, items_json, status
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'queued')`,
          [ticketId, params.tenantId, ord.id, station, ord.table_label, JSON.stringify(itemsJson)]
        );
        createdTickets.push({
          ticketId,
          station,
          status: 'queued',
          itemCount: stationLines.length,
        });
      }

      // Award VIP Loyalty Points & Promote Tier
      let resolvedGuestId = ord.guest_id;
      if (!resolvedGuestId && params.payerPhoneE164) {
        const gUpsert = await tx.query<{ id: string }>(
          `INSERT INTO hospitality.guests (id, tenant_id, phone_e164, full_name)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET updated_at = NOW()
           RETURNING id`,
          [`gst_${randomHex(10)}`, params.tenantId, params.payerPhoneE164, ord.guest_name]
        );
        resolvedGuestId = gUpsert.rows[0]?.id ?? null;
        if (resolvedGuestId) {
          await tx.query(`UPDATE hospitality.orders SET guest_id = $1 WHERE id = $2`, [
            resolvedGuestId,
            ord.id,
          ]);
        }
      }

      let loyaltyAwarded = 0;
      let vipTier: 'silver' | 'gold' | 'platinum' | 'diamond' | null = null;
      if (resolvedGuestId) {
        loyaltyAwarded = Math.floor(Number(ord.total_kes) / 100);
        const gCur = await tx.query<{ lifetime_spend_kes: string; loyalty_points: number }>(
          `SELECT lifetime_spend_kes::text, loyalty_points
           FROM hospitality.guests
           WHERE id = $1
           FOR UPDATE`,
          [resolvedGuestId]
        );
        if (gCur.rows[0]) {
          const nextLifetime = Number(gCur.rows[0].lifetime_spend_kes) + Number(ord.total_kes);
          vipTier = computeVipTierFromLifetimeSpend(nextLifetime);
          await tx.query(
            `UPDATE hospitality.guests
             SET loyalty_points = loyalty_points + $1,
                 lifetime_spend_kes = $2,
                 visit_count = visit_count + 1,
                 vip_tier = $3,
                 last_visit_at = NOW(),
                 updated_at = NOW()
             WHERE id = $4`,
            [loyaltyAwarded, nextLifetime, vipTier, resolvedGuestId]
          );
        }
      }

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId: params.tenantId,
        actorPrincipalId: params.actorPrincipalId,
        actorRole: params.actorRole,
        action: 'hospitality.order_settled_pay_first',
        resourceType: 'order',
        resourceId: ord.id,
        meta: params.meta,
        details: {
          orderRef: ord.order_ref,
          provider: params.provider,
          paymentMethod: params.paymentMethod,
          currency: params.currency,
          settledKes: Number(ord.total_kes),
          paidMinorUnits: params.paidMinorUnits,
          providerReceipt: params.providerReceipt,
          cardBrand: params.cardBrand,
          cardLast4: params.cardLast4,
          stationTickets: createdTickets.map((t) => ({ id: t.ticketId, station: t.station })),
          auto86dItems,
        },
      });

      return {
        kind: 'settled' as const,
        orderId: ord.id,
        orderRef: ord.order_ref,
        status: 'paid' as const,
        provider: params.provider,
        paymentMethod: params.paymentMethod,
        currency: params.currency,
        settledAmountKes: Number(ord.total_kes),
        paidMinorUnits: params.paidMinorUnits,
        providerReceipt: params.providerReceipt,
        cardBrand: params.cardBrand,
        cardLast4: params.cardLast4,
        stationTickets: createdTickets,
        auto86dCatalogItemIds: auto86dItems,
        guestId: resolvedGuestId,
        loyaltyPointsAwarded: loyaltyAwarded,
        vipTier,
      };
    });

    if (txOutcome.kind === 'underpaid') {
      throw new DomainError(
        422,
        'PAY_FIRST_UNDERPAID_REJECTED',
        `Order '${txOutcome.orderRef}' payment (${params.currency} ${params.paidMinorUnits}) is less than expected (${params.expectedCurrency} ${params.expectedMinorUnits}). Order remains locked.`
      );
    }

    if (txOutcome.kind === 'replay') {
      return {
        settled: true as const,
        idempotentReplay: true as const,
        orderId: txOutcome.orderId,
      };
    }

    return {
      settled: true as const,
      idempotentReplay: false as const,
      ...txOutcome,
    };
  }

  // ---------------------------------------------------------------------------
  // 6. Strict FIFO Station KDS (Kitchen, Bar, DJ) with Station-Scope Lock & Manager Override
  // ---------------------------------------------------------------------------
  public async listStationTickets(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    stationFilter?: StationType | undefined;
    includeDispatched?: boolean | undefined;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
    assertPermission(params.session, 'kds:operate');

    if (
      params.session.stationScope &&
      params.stationFilter &&
      params.stationFilter !== params.session.stationScope
    ) {
      throw new DomainError(
        403,
        'STATION_SCOPE_FORBIDDEN',
        `Staff scoped to '${params.session.stationScope}' cannot access '${params.stationFilter}' KDS queue.`
      );
    }

    const effectiveStation = params.session.stationScope ?? params.stationFilter ?? null;
    const showDispatched = params.includeDispatched ?? false;

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const res = await tx.query<{
        id: string;
        order_id: string;
        station: StationType;
        table_label: string;
        items_json: unknown;
        status: string;
        created_at: Date | string;
      }>(
        `SELECT id, order_id, station, table_label, items_json, status, created_at
         FROM hospitality.station_tickets
         WHERE ($1::text IS NULL OR station = $1)
           AND ($2::boolean = TRUE OR status <> 'dispatched')
         ORDER BY created_at ASC, id ASC`,
        [effectiveStation, showDispatched]
      );
      return res.rows;
    });
  }

  public async advanceStationTicket(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    ticketId: string;
    input: AdvanceStationTicketInput;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
    assertPermission(params.session, 'kds:operate');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const tktRes = await tx.query<{
        id: string;
        order_id: string;
        station: StationType;
        table_label: string;
        status: 'queued' | 'preparing' | 'ready' | 'dispatched';
        created_at: Date | string;
      }>(
        `SELECT id, order_id, station, table_label, status, created_at
         FROM hospitality.station_tickets
         WHERE id = $1
         FOR UPDATE`,
        [params.ticketId]
      );
      const tkt = tktRes.rows[0];
      if (!tkt) {
        throw new DomainError(404, 'STATION_TICKET_NOT_FOUND', `KDS ticket '${params.ticketId}' was not found.`);
      }

      if (params.session.stationScope && params.session.stationScope !== tkt.station) {
        throw new DomainError(
          403,
          'STATION_SCOPE_FORBIDDEN',
          `Staff scoped to '${params.session.stationScope}' cannot operate '${tkt.station}' tickets.`
        );
      }

      const allowedNext: Record<string, string> = {
        queued: 'preparing',
        preparing: 'ready',
        ready: 'dispatched',
      };
      if (allowedNext[tkt.status] !== params.input.nextStatus) {
        throw new DomainError(
          409,
          'INVALID_TICKET_TRANSITION',
          `Cannot transition KDS ticket from '${tkt.status}' to '${params.input.nextStatus}'.`
        );
      }

      // Strict FIFO Queue Enforcement when starting preparation ('queued' -> 'preparing')
      let fifoOverridden = false;
      if (tkt.status === 'queued' && params.input.nextStatus === 'preparing') {
        const olderRes = await tx.query<{ id: string; table_label: string }>(
          `SELECT id, table_label
           FROM hospitality.station_tickets
           WHERE station = $1
             AND status = 'queued'
             AND id < $2
           ORDER BY id ASC
           LIMIT 1`,
          [tkt.station, tkt.id]
        );
        const older = olderRes.rows[0];
        if (older) {
          const canOverride =
            params.input.managerOverrideFifo &&
            ['founder_super_admin', 'venue_owner', 'manager'].includes(params.session.role);
          if (!canOverride) {
            throw new DomainError(
              409,
              'FIFO_QUEUE_VIOLATION',
              `Strict FIFO enforced on '${tkt.station}': older ticket '${older.id}' (${older.table_label}) must be started first.`
            );
          }
          fifoOverridden = true;
        }
      }

      await tx.query(
        `UPDATE hospitality.station_tickets
         SET status = $1, updated_at = NOW()
         WHERE id = $2`,
        [params.input.nextStatus, tkt.id]
      );

      // Roll up parent order status across all station tickets
      const siblings = await tx.query<{ status: string }>(
        `SELECT status FROM hospitality.station_tickets WHERE order_id = $1`,
        [tkt.order_id]
      );
      const statuses = siblings.rows.map((s) => s.status);
      let parentOrderStatus: 'paid' | 'preparing' | 'ready' | 'dispatched' = 'preparing';
      if (statuses.every((s) => s === 'dispatched')) {
        parentOrderStatus = 'dispatched';
      } else if (statuses.every((s) => s === 'ready' || s === 'dispatched')) {
        parentOrderStatus = 'ready';
      }

      await tx.query(
        `UPDATE hospitality.orders SET status = $1, updated_at = NOW() WHERE id = $2`,
        [parentOrderStatus, tkt.order_id]
      );

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: params.session.principalId,
        actorRole: params.session.role,
        action: fifoOverridden ? 'hospitality.kds_fifo_manager_override' : 'hospitality.kds_ticket_advanced',
        resourceType: 'station_ticket',
        resourceId: tkt.id,
        meta: params.meta,
        details: {
          station: tkt.station,
          fromStatus: tkt.status,
          toStatus: params.input.nextStatus,
          parentOrderStatus,
          fifoOverridden,
        },
      });

      return {
        ticketId: tkt.id,
        orderId: tkt.order_id,
        station: tkt.station,
        status: params.input.nextStatus,
        parentOrderStatus,
        fifoOverridden,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 7. VIP Booth Reservations (Capacity-Guarded + HMAC Door Check-In QR)
  // ---------------------------------------------------------------------------
  public async listVenueZones(rawTenantId: string) {
    const tenantId = asTenantId(rawTenantId);
    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      await this.loadActiveTenantContext(tx, tenantId);
      const res = await tx.query<{
        id: string;
        name: string;
        capacity: number;
        tables_csv: string;
        min_spend_kes: number;
      }>(
        `SELECT id, name, capacity, tables_csv, min_spend_kes
         FROM hospitality.venue_zones
         ORDER BY sort_order ASC, name ASC`
      );
      return res.rows.map((z) => ({
        id: z.id,
        name: z.name,
        capacity: Number(z.capacity),
        tablesCsv: z.tables_csv,
        minSpendKes: Number(z.min_spend_kes),
      }));
    });
  }

  public async createReservation(params: {
    session: AuthenticatedSession | null;
    rawTenantId: string;
    input: CreateReservationInput;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    if (params.session) {
      assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
      assertPermission(params.session, 'reservations:manage');
    }

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId);

      const znRes = await tx.query<{
        id: string;
        name: string;
        capacity: number;
        min_spend_kes: number;
      }>(
        `SELECT id, name, capacity, min_spend_kes
         FROM hospitality.venue_zones
         WHERE id = $1
         FOR UPDATE`,
        [params.input.zoneId]
      );
      const zone = znRes.rows[0];
      if (!zone) {
        throw new DomainError(404, 'VENUE_ZONE_NOT_FOUND', `Venue zone '${params.input.zoneId}' was not found.`);
      }

      const cntRes = await tx.query<{ booked: string }>(
        `SELECT COUNT(*)::text AS booked
         FROM hospitality.reservations
         WHERE zone_id = $1
           AND reservation_date = $2::date
           AND time_slot = $3
           AND status IN ('pending_deposit', 'confirmed', 'seated')`,
        [zone.id, params.input.reservationDate, params.input.timeSlot]
      );
      if (Number(cntRes.rows[0]?.booked ?? 0) >= Number(zone.capacity)) {
        throw new DomainError(
          409,
          'ZONE_SLOT_AT_CAPACITY',
          `Zone '${zone.name}' is fully booked for ${params.input.reservationDate} at ${params.input.timeSlot}.`
        );
      }

      await tx.query(
        `INSERT INTO hospitality.guests (id, tenant_id, phone_e164, full_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, phone_e164) DO NOTHING`,
        [`gst_${randomHex(10)}`, tenantId, params.input.guestPhone, params.input.guestName]
      );

      const reservationId = `rsv_${randomHex(12)}`;
      const reservationCode = `VIP-${randomHex(3).toUpperCase()}`;

      await tx.query(
        `INSERT INTO hospitality.reservations (
           id, tenant_id, reservation_code, zone_id, guest_name, guest_phone,
           party_size, reservation_date, time_slot, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, 'confirmed')`,
        [
          reservationId,
          tenantId,
          reservationCode,
          zone.id,
          params.input.guestName,
          params.input.guestPhone,
          params.input.partySize,
          params.input.reservationDate,
          params.input.timeSlot,
        ]
      );

      const qrPayload = `${tenantId}:${reservationId}:${reservationCode}:${params.input.reservationDate}`;
      const qrHmac = await signDoorReservationQrHmac(ctx.doorQrHmacSecret, qrPayload);
      const doorQrToken = `${reservationCode}.${qrHmac}`;

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: params.session?.principalId ?? null,
        actorRole: params.session?.role ?? 'guest_booking',
        action: 'hospitality.reservation_created',
        resourceType: 'reservation',
        resourceId: reservationId,
        meta: params.meta,
        details: {
          reservationCode,
          zoneName: zone.name,
          partySize: params.input.partySize,
          reservationDate: params.input.reservationDate,
          timeSlot: params.input.timeSlot,
        },
      });

      return {
        reservationId,
        reservationCode,
        zoneId: zone.id,
        zoneName: zone.name,
        minSpendKes: Number(zone.min_spend_kes),
        guestName: params.input.guestName,
        guestPhone: params.input.guestPhone,
        partySize: params.input.partySize,
        reservationDate: params.input.reservationDate,
        timeSlot: params.input.timeSlot,
        status: 'confirmed' as const,
        doorQrToken,
      };
    });
  }

  public async listReservations(session: AuthenticatedSession, rawTenantId: string) {
    const tenantId = asTenantId(rawTenantId);
    assertTenantScopedAccess(session, 'hospitality_os', tenantId);
    assertPermission(session, 'reservations:manage');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const res = await tx.query(
        `SELECT r.id, r.reservation_code, r.zone_id, z.name AS zone_name,
                r.guest_name, r.guest_phone, r.party_size,
                r.reservation_date::text AS reservation_date, r.time_slot, r.status, r.created_at
         FROM hospitality.reservations r
         JOIN hospitality.venue_zones z ON z.id = r.zone_id
         ORDER BY r.reservation_date DESC, r.time_slot ASC`
      );
      return res.rows;
    });
  }

  // ---------------------------------------------------------------------------
  // 8. RS256 Google Wallet VIP Loyalty Pass Issuance
  // ---------------------------------------------------------------------------
  public async issueGuestWalletPass(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    guestId: string;
    meta: RequestAuditMeta;
  }) {
    const tenantId = asTenantId(params.rawTenantId);
    assertTenantScopedAccess(params.session, 'hospitality_os', tenantId);
    assertPermission(params.session, 'reservations:manage');

    return withTenantTransaction(this.pool, tenantId, async (tx) => {
      const ctx = await this.loadActiveTenantContext(tx, tenantId, [
        'google_wallet_service_account_json',
      ]);

      const gRes = await tx.query<{
        id: string;
        full_name: string;
        phone_e164: string;
        vip_tier: 'silver' | 'gold' | 'platinum' | 'diamond';
        loyalty_points: number;
      }>(
        `SELECT id, full_name, phone_e164, vip_tier, loyalty_points
         FROM hospitality.guests
         WHERE id = $1
         LIMIT 1`,
        [params.guestId]
      );
      const guest = gRes.rows[0];
      if (!guest) {
        throw new DomainError(404, 'GUEST_NOT_FOUND', `VIP guest '${params.guestId}' was not found.`);
      }

      let serviceAccount: GoogleWalletServiceAccount | null =
        this.cfg.defaultRails?.googleWalletServiceAccount ?? null;
      if (ctx.secrets.google_wallet_service_account_json) {
        try {
          serviceAccount = JSON.parse(
            ctx.secrets.google_wallet_service_account_json
          ) as GoogleWalletServiceAccount;
        } catch {
          throw new DomainError(
            500,
            'WALLET_SA_JSON_MALFORMED',
            'Vault google_wallet_service_account_json is malformed JSON.'
          );
        }
      }

      const signed = await signGoogleWalletVipPass(
        {
          tenantSlug: ctx.slug,
          businessName: ctx.businessName,
          guestId: guest.id,
          guestName: guest.full_name,
          vipTier: guest.vip_tier,
          loyaltyPoints: Number(guest.loyalty_points),
        },
        serviceAccount
      );

      await recordAuditLog(tx, {
        productSlug: 'hospitality_os',
        tenantId,
        actorPrincipalId: params.session.principalId,
        actorRole: params.session.role,
        action: 'hospitality.wallet_pass_issued',
        resourceType: 'guest',
        resourceId: guest.id,
        meta: params.meta,
        details: { mode: signed.mode, objectId: signed.objectId, vipTier: guest.vip_tier },
      });

      return {
        guestId: guest.id,
        guestName: guest.full_name,
        vipTier: guest.vip_tier,
        loyaltyPoints: Number(guest.loyalty_points),
        ...signed,
      };
    });
  }
}
