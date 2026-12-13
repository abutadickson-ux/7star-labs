import {
  asStaffId,
  asTenantId,
  buildDefaultClientHostname,
  isReservedPlatformHostname,
  isValidClientHostname,
  PLAN_TIER_DEFAULTS,
  ROLE_PERMISSIONS,
  type AuthPrincipal,
  type IndustryMode,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { getCountryProfile, moneyConfigFromTenant, formatMoneyMinor } from '../lib/countryProfiles.ts';
import {
  hashPassword,
  hmacSha256Hex,
  randomHex,
  sha256Hex,
  signJwt,
  timingSafeEqualStr,
} from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { assertStrongPassword } from '../lib/passwordPolicy.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { seedIndustryStarterBlueprint } from './verticalErpService.ts';

interface SignupRow {
  id: string;
  email: string;
  phone: string;
  business_name: string;
  requested_slug: string;
  country_code: string;
  industry_mode: IndustryMode;
  owner_full_name: string;
  owner_username: string;
  location: string;
  otp_hash: string;
  delivery_channel: string;
  attempts: number;
  max_attempts: number;
  status: string;
  tenant_id: string | null;
  expires_at: string;
}

function generateSixDigitOtp(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String((bytes[0]! % 900_000) + 100_000);
}

function normalizeSlugCandidate(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 36);
}

async function hashSignupOtp(secret: string, signupId: string, email: string, otp: string): Promise<string> {
  return hmacSha256Hex(secret, `signup_otp:${signupId}:${email.toLowerCase()}:${otp.trim()}`);
}

const RESERVED_SIGNUP_SLUGS = new Set([
  'api', 'app', 'www', 'hq', 'kadi', 'vip', 'marketing', 'studio', 'tribe',
  'admin', 'auth', 'start', 'signup', 'login', 'mail', 'n8n',
  'docs', 'status', 'support', 'billing', 'pay', 'pos', 'ops', 'cdn', 'static', 'assets',
  'root', 'system', '7star', '7starlabs', 'command',
]);

export async function checkSlugAvailability(env: AppEnv, rawSlug: string) {
  const slug = normalizeSlugCandidate(rawSlug);
  const baseDomain = env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com';
  const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');

  if (slug.length < 3 || !/^[a-z0-9][a-z0-9_-]{1,34}[a-z0-9]$/.test(slug)) {
    return {
      slug,
      available: false,
      reason: 'Use 3 to 36 lowercase letters, numbers, hyphens, or underscores.',
      suggestedHostname: '',
      instantPortalUrl: '',
    };
  }

  const hostname = buildDefaultClientHostname(slug, baseDomain);
  if (RESERVED_SIGNUP_SLUGS.has(slug) || isReservedPlatformHostname(hostname) || !isValidClientHostname(hostname)) {
    return {
      slug,
      available: false,
      reason: 'That address is reserved. Please pick another business handle.',
      suggestedHostname: hostname,
      instantPortalUrl: '',
    };
  }

  const existing = await env.DB.prepare(
    `SELECT id FROM tenants WHERE slug = ? OR custom_hostname = ? LIMIT 1`
  )
    .bind(slug, hostname)
    .first<{ id: string }>();

  if (existing) {
    return {
      slug,
      available: false,
      reason: 'That business handle is already taken. Try adding your city or shop name.',
      suggestedHostname: hostname,
      instantPortalUrl: '',
    };
  }

  return {
    slug,
    available: true,
    suggestedHostname: hostname,
    instantPortalUrl: `${apiOrigin}/t/${encodeURIComponent(slug)}/pos`,
  };
}

export async function startSelfServeSignup(
  env: AppEnv,
  input: {
    email: string;
    phone: string;
    businessName: string;
    requestedSlug: string;
    countryCode: string;
    industryMode: IndustryMode;
    ownerFullName: string;
    ownerUsername: string;
    location: string;
  },
  meta: RequestMeta,
  fetchImpl?: typeof fetch
) {
  const ipLimit = await checkRateLimit(env.RATE_LIMIT_KV, `signup_start_ip:${meta.ipHash}`, 8, 3600);
  if (!ipLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many signup attempts from this network. Please wait and try again.');
  }

  const cleanEmail = input.email.trim().toLowerCase();
  const emailLimit = await checkRateLimit(env.RATE_LIMIT_KV, `signup_start_email:${cleanEmail}`, 4, 3600);
  if (!emailLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'A verification code was recently sent to this email. Please check your inbox or wait a few minutes.');
  }

  const country = getCountryProfile(input.countryCode);
  if (!country) {
    throw new AppError(422, 'COUNTRY_NOT_SUPPORTED', `Country '${input.countryCode}' is not available for self-serve setup yet.`);
  }

  const slugCheck = await checkSlugAvailability(env, input.requestedSlug);
  if (!slugCheck.available) {
    throw new AppError(409, 'SLUG_UNAVAILABLE', slugCheck.reason || 'That business handle is not available.');
  }

  const signupId = `sgn_${randomHex(10)}`;
  const otpCode = generateSixDigitOtp();
  const otpHash = await hashSignupOtp(env.JWT_SIGNING_SECRET, signupId, cleanEmail, otpCode);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
  const fetchFn = fetchImpl ?? fetch;

  let deliveryChannel: 'resend_email' | 'outbox_webhook' | 'pending_transport' = 'pending_transport';
  const resendKey = (env.RESEND_API_KEY ?? '').trim();
  const emailFrom = (env.EMAIL_FROM ?? '7Star Labs <onboarding@7starlabs.com>').trim();

  if (resendKey) {
    const emailRes = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: emailFrom,
        to: [cleanEmail],
        subject: `Your 7Star verification code: ${otpCode}`,
        text: `Hi ${input.ownerFullName},\n\nYour 6-digit 7Star verification code for ${input.businessName} is: ${otpCode}\n\nThis code expires in 15 minutes.`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (emailRes.ok) {
      deliveryChannel = 'resend_email';
    }
  }

  if (deliveryChannel === 'pending_transport' && (env.OUTBOX_WEBHOOK_URL ?? '').trim()) {
    try {
      const payloadStr = JSON.stringify({
        eventType: 'signup.verification_otp',
        signupId,
        email: cleanEmail,
        phone: input.phone.trim(),
        businessName: input.businessName.trim(),
        ownerFullName: input.ownerFullName.trim(),
        countryCode: country.code,
        otpCode,
        expiresAt,
      });
      const sigHex = env.INTERNAL_WEBHOOK_SECRET
        ? await hmacSha256Hex(env.INTERNAL_WEBHOOK_SECRET, payloadStr)
        : '';
      const whRes = await fetchFn(env.OUTBOX_WEBHOOK_URL!.trim(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sigHex ? { 'X-7Star-Signature': sigHex } : {}),
        },
        body: payloadStr,
        signal: AbortSignal.timeout(8_000),
      });
      if (whRes.ok) {
        deliveryChannel = 'outbox_webhook';
      }
    } catch {
      // Keep honest deliveryChannel = 'pending_transport' if webhook is unreachable
    }
  }

  await env.DB.prepare(
    `INSERT INTO self_serve_signups (
       id, email, phone, business_name, requested_slug, country_code, industry_mode,
       owner_full_name, owner_username, location, otp_hash, delivery_channel,
       attempts, max_attempts, status, ip_hash, expires_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 5, 'pending', ?, ?, ?)`
  )
    .bind(
      signupId,
      cleanEmail,
      input.phone.trim(),
      input.businessName.trim(),
      slugCheck.slug,
      country.code,
      input.industryMode,
      input.ownerFullName.trim(),
      input.ownerUsername.trim().toLowerCase(),
      input.location.trim() || country.name,
      otpHash,
      deliveryChannel,
      meta.ipHash,
      expiresAt,
      nowIso
    )
    .run();

  return {
    signupId,
    email: cleanEmail,
    requestedSlug: slugCheck.slug,
    suggestedHostname: slugCheck.suggestedHostname,
    instantPortalUrl: slugCheck.instantPortalUrl,
    country: {
      code: country.code,
      name: country.name,
      region: country.region,
      currency: country.currency,
      cardRails: country.cardRails,
      recommendedCardProvider: country.cardRails[0] ?? null,
      taxLabel: country.taxLabel,
      taxRateBps: country.taxRateBps,
    },
    deliveryChannel,
    emailTransportConfigured: deliveryChannel === 'resend_email',
    expiresInMinutes: 15,
    message:
      deliveryChannel === 'resend_email'
        ? `We sent a 6-digit verification code to ${cleanEmail}. Enter it below with your password to launch your workspace.`
        : deliveryChannel === 'outbox_webhook'
          ? `We queued your 6-digit verification code for ${cleanEmail} via our delivery relay. Check your email or WhatsApp, then enter the code below.`
          : `Verification email delivery is not connected on this server yet (RESEND_API_KEY not set). Ask support or connect an email sender before launching self-serve email verification.`,
  };
}

export async function completeSelfServeSignup(
  env: AppEnv,
  input: {
    signupId: string;
    otpCode: string;
    ownerPassword: string;
    seedStarterCatalog: boolean;
  },
  meta: RequestMeta
) {
  const ipLimit = await checkRateLimit(env.RATE_LIMIT_KV, `signup_complete_ip:${meta.ipHash}`, 15, 900);
  if (!ipLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many verification attempts. Please wait a few minutes.');
  }

  const signup = await env.DB.prepare(`SELECT * FROM self_serve_signups WHERE id = ? LIMIT 1`)
    .bind(input.signupId.trim())
    .first<SignupRow>();

  if (!signup || signup.status !== 'pending') {
    throw new AppError(404, 'SIGNUP_NOT_FOUND', 'This signup session is invalid or has already been completed.');
  }

  const now = new Date();
  const nowIso = now.toISOString();
  if (new Date(signup.expires_at).getTime() < now.getTime()) {
    await env.DB.prepare(`UPDATE self_serve_signups SET status = 'expired' WHERE id = ?`).bind(signup.id).run();
    throw new AppError(410, 'SIGNUP_CODE_EXPIRED', 'Your verification code expired. Please request a fresh code.');
  }

  if (signup.attempts >= signup.max_attempts) {
    await env.DB.prepare(`UPDATE self_serve_signups SET status = 'expired' WHERE id = ?`).bind(signup.id).run();
    throw new AppError(429, 'SIGNUP_CODE_LOCKED', 'Too many incorrect codes. Please start signup again.');
  }

  const candidateHash = await hashSignupOtp(env.JWT_SIGNING_SECRET, signup.id, signup.email, input.otpCode);
  const otpValid = await timingSafeEqualStr(candidateHash, signup.otp_hash);
  if (!otpValid) {
    const nextAttempts = signup.attempts + 1;
    await env.DB.prepare(
      `UPDATE self_serve_signups SET attempts = ?, status = CASE WHEN ? >= max_attempts THEN 'expired' ELSE status END WHERE id = ?`
    )
      .bind(nextAttempts, nextAttempts, signup.id)
      .run();
    throw new AppError(400, 'INVALID_VERIFICATION_CODE', 'Invalid 6-digit verification code.');
  }

  const slugCheck = await checkSlugAvailability(env, signup.requested_slug);
  if (!slugCheck.available) {
    throw new AppError(409, 'SLUG_UNAVAILABLE', slugCheck.reason || 'That business handle was just taken. Please pick another.');
  }

  assertStrongPassword(input.ownerPassword, {
    role: 'venue_owner',
    username: signup.owner_username,
    tenantSlug: slugCheck.slug,
  });

  const country = getCountryProfile(signup.country_code);
  if (!country) {
    throw new AppError(422, 'COUNTRY_NOT_SUPPORTED', `Country '${signup.country_code}' is not supported.`);
  }

  const newTenantId = asTenantId(`tenant_${slugCheck.slug}_${randomHex(3)}`);
  const ownerId = asStaffId(`stf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`);
  const doorQrSecret = randomHex(32);
  const mpesaWebhookSecret = randomHex(24);
  const whatsappWebhookSecret = randomHex(24);
  const whatsappVerifyToken = `7star_${randomHex(14)}`;
  const ownerPasswordHash = await hashPassword(input.ownerPassword);
  const planDefaults = PLAN_TIER_DEFAULTS.growth;
  const sessionId = `ses_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const refreshToken = `rt_${randomHex(32)}`;
  const refreshHash = await sha256Hex(refreshToken);
  const accessTtl = Number.parseInt(env.ACCESS_TOKEN_TTL_SECONDS || '900', 10) || 900;
  const refreshTtl = Number.parseInt(env.REFRESH_TOKEN_TTL_SECONDS || '604800', 10) || 604800;
  const refreshExpiresAt = new Date(now.getTime() + refreshTtl * 1000).toISOString();

  const cardProviderDefault = country.cardRails[0] ?? 'stripe';
  const webhookToken = randomHex(18);
  const defaultZones =
    signup.industry_mode === 'retail_pharmacy'
      ? [{ name: 'Main Counter', capacity: 20, tables: 'Counter-1,Counter-2,Online', sort: 1 }]
      : signup.industry_mode === 'salon_clinic'
        ? [{ name: 'Service Chairs & Rooms', capacity: 12, tables: 'Chair-1,Chair-2,Room-1', sort: 1 }]
        : signup.industry_mode === 'fleet_property'
          ? [{ name: 'Booking Desk', capacity: 10, tables: 'Desk-1,Online-Booking', sort: 1 }]
          : [
              { name: 'Main Floor', capacity: 40, tables: 'T1,T2,T3,T4,T5,T6', sort: 1 },
              { name: 'VIP & Private', capacity: 20, tables: 'VIP-1,VIP-2', sort: 2 },
            ];

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO tenants (
        id, slug, business_name, location, motto, brand_accent, latitude, longitude,
        geofence_radius_m, timezone, currency, wallet_class_id, door_qr_secret,
        custom_hostname, mpesa_shortcode, mpesa_webhook_secret, whatsapp_webhook_secret,
        whatsapp_verify_token, whatsapp_phone_number_id, whatsapp_upstream_url, outbox_webhook_url,
        plan_tier, max_ai_turns_per_min, max_ai_turns_per_day, daily_broadcast_limit,
        industry_mode, kitchen_open, status,
        country_code, region, money_exponent, locale, tax_label, tax_rate_bps, tax_inclusive
      ) VALUES (?, ?, ?, ?, ?, '#C9A227', 0, 0, 250, ?, ?, '', ?, ?, '', ?, ?, ?, '', ?, ?, 'growth', ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      newTenantId,
      slugCheck.slug,
      signup.business_name,
      signup.location,
      `${signup.business_name} — Powered by 7Star`,
      country.timezone,
      country.currency,
      doorQrSecret,
      slugCheck.suggestedHostname,
      mpesaWebhookSecret,
      whatsappWebhookSecret,
      whatsappVerifyToken,
      (env.WHATSAPP_UPSTREAM_URL ?? '').trim(),
      (env.OUTBOX_WEBHOOK_URL ?? '').trim(),
      planDefaults.maxAiTurnsPerMin,
      planDefaults.maxAiTurnsPerDay,
      planDefaults.dailyBroadcastLimit,
      signup.industry_mode,
      country.code,
      country.region,
      country.exponent,
      country.locale,
      country.taxLabel,
      country.taxRateBps,
      country.taxInclusive ? 1 : 0
    ),
    env.DB.prepare(
      `INSERT INTO staff_users (
         id, tenant_id, username, full_name, role, station_scope, password_hash,
         recovery_phone, recovery_email, active
       ) VALUES (?, ?, ?, ?, 'venue_owner', NULL, ?, ?, ?, 1)`
    ).bind(
      ownerId,
      newTenantId,
      signup.owner_username,
      signup.owner_full_name,
      ownerPasswordHash,
      signup.phone || null,
      signup.email
    ),
    env.DB.prepare(
      `INSERT INTO tenant_card_gateways (
         tenant_id, active_provider, environment, card_enabled, webhook_token, updated_by_staff_id, updated_at
       ) VALUES (?, ?, 'production', 1, ?, ?, ?)`
    ).bind(newTenantId, cardProviderDefault, webhookToken, ownerId, nowIso),
    env.DB.prepare(
      `INSERT INTO auth_sessions (id, staff_id, tenant_id, refresh_token_hash, device_label, ip_hash, expires_at)
       VALUES (?, ?, ?, ?, 'self_serve_onboarding', ?, ?)`
    ).bind(sessionId, ownerId, newTenantId, refreshHash, meta.ipHash, refreshExpiresAt),
    env.DB.prepare(
      `UPDATE self_serve_signups SET status = 'completed', tenant_id = ?, completed_at = ? WHERE id = ?`
    ).bind(newTenantId, nowIso, signup.id),
    buildAuditStatement(env.DB, {
      tenantId: newTenantId,
      actorStaffId: ownerId,
      actorRole: 'venue_owner',
      action: 'tenant.self_serve_registered',
      resourceType: 'tenant',
      resourceId: newTenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        slug: slugCheck.slug,
        countryCode: country.code,
        currency: country.currency,
        industryMode: signup.industry_mode,
        deliveryChannel: signup.delivery_channel,
      },
    }),
    buildOutboxStatement(env.DB, {
      tenantId: newTenantId,
      eventType: 'tenant.self_serve_registered',
      aggregateId: newTenantId,
      payload: {
        tenantId: newTenantId,
        slug: slugCheck.slug,
        businessName: signup.business_name,
        ownerEmail: signup.email,
        countryCode: country.code,
        currency: country.currency,
        industryMode: signup.industry_mode,
      },
    }),
  ];

  for (const z of defaultZones) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(`zn_${randomHex(8)}`, newTenantId, z.name, z.capacity, z.tables, z.sort)
    );
  }

  await env.DB.batch(stmts);

  const ownerPrincipal: AuthPrincipal = {
    staffId: ownerId,
    tenantId: newTenantId,
    tenantSlug: slugCheck.slug,
    username: signup.owner_username,
    fullName: signup.owner_full_name,
    role: 'venue_owner',
    stationScope: null,
    sessionId,
  };

  let starterSeeded: { catalogSeeded: number; stockSeeded: number; assetsSeeded: number } | null = null;
  if (input.seedStarterCatalog) {
    try {
      const seeded = await seedIndustryStarterBlueprint(env, ownerPrincipal, signup.industry_mode, meta);
      starterSeeded = {
        catalogSeeded: seeded.catalogSeeded,
        stockSeeded: seeded.stockSeeded,
        assetsSeeded: seeded.assetsSeeded,
      };
    } catch {
      starterSeeded = null;
    }
  }

  const accessToken = await signJwt(
    {
      sub: ownerId,
      tid: newTenantId,
      tslug: slugCheck.slug,
      usr: signup.owner_username,
      name: signup.owner_full_name,
      role: 'venue_owner',
      stn: null,
      sid: sessionId,
    },
    env.JWT_SIGNING_SECRET,
    accessTtl
  );

  const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
  return {
    tenant: {
      id: newTenantId,
      slug: slugCheck.slug,
      businessName: signup.business_name,
      countryCode: country.code,
      region: country.region,
      currency: country.currency,
      moneyExponent: country.exponent,
      locale: country.locale,
      taxLabel: country.taxLabel,
      taxRateBps: country.taxRateBps,
      industryMode: signup.industry_mode,
      recommendedCardProvider: cardProviderDefault,
      suggestedHostname: slugCheck.suggestedHostname,
      instantPosUrl: `${apiOrigin}/t/${encodeURIComponent(slugCheck.slug)}/pos`,
      instantStorefrontUrl: `${apiOrigin}/t/${encodeURIComponent(slugCheck.slug)}`,
    },
    starterSeeded,
    auth: {
      accessToken,
      refreshToken,
      tokenType: 'Bearer' as const,
      expiresInSeconds: accessTtl,
      staff: {
        id: ownerId,
        username: signup.owner_username,
        fullName: signup.owner_full_name,
        role: 'venue_owner' as const,
      },
      permissions: ROLE_PERMISSIONS.venue_owner,
    },
  };
}

function buildDeterministicProductCopy(
  item: { name: string; category: string; price_kes: number },
  businessName: string,
  formattedPrice: string,
  tone: 'clear_and_direct' | 'warm_hospitality' | 'luxury_boutique'
): { seoTitle: string; description: string } {
  const cleanName = item.name.trim();
  const cleanCat = item.category.trim() || 'Featured';
  const seoTitle = `${cleanName} — ${cleanCat} | ${businessName}`.slice(0, 70);
  if (tone === 'luxury_boutique') {
    return {
      seoTitle,
      description: `${cleanName} from our ${cleanCat} collection at ${businessName}. Crafted for quality and available now at ${formattedPrice}.`,
    };
  }
  if (tone === 'warm_hospitality') {
    return {
      seoTitle,
      description: `Freshly prepared ${cleanName} (${cleanCat}) served at ${businessName} for ${formattedPrice}. Order directly from your phone with instant confirmation.`,
    };
  }
  return {
    seoTitle,
    description: `${cleanName} in ${cleanCat} at ${businessName}. Price: ${formattedPrice}. In stock and ready for instant ordering.`,
  };
}

export async function draftAiCatalogDescriptions(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    menuItemIds?: string[];
    onlyMissing: boolean;
    tone: 'clear_and_direct' | 'warm_hospitality' | 'luxury_boutique';
    limit: number;
  },
  meta: RequestMeta
) {
  const tenant = await env.DB.prepare(
    `SELECT id, business_name, currency, money_exponent, locale, industry_mode
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{
      id: string;
      business_name: string;
      currency: string;
      money_exponent: number;
      locale: string;
      industry_mode: string;
    }>();
  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Business record not found.');
  }

  const allItemsRes = await env.DB.prepare(
    `SELECT id, name, category, price_kes, COALESCE(description, '') AS description
     FROM menu_items
     WHERE tenant_id = ? AND available = 1
     ORDER BY created_at DESC
     LIMIT 120`
  )
    .bind(principal.tenantId)
    .all<{ id: string; name: string; category: string; price_kes: number; description: string }>();

  const idFilter = input.menuItemIds && input.menuItemIds.length > 0 ? new Set(input.menuItemIds) : null;
  const targets = allItemsRes.results
    .filter((item) => {
      if (idFilter && !idFilter.has(item.id)) return false;
      if (input.onlyMissing && item.description.trim().length > 0) return false;
      return true;
    })
    .slice(0, input.limit);

  if (targets.length === 0) {
    return {
      draftedCount: 0,
      modelUsed: 'none',
      drafts: [],
      message: 'All active catalog items already have descriptions. Turn off "only missing" to draft refreshed copy for review.',
    };
  }

  const money = moneyConfigFromTenant(tenant);
  const nowIso = new Date().toISOString();
  const draftedRows: Array<{
    id: string;
    menuItemId: string;
    itemName: string;
    category: string;
    originalDescription: string;
    draftDescription: string;
    draftSeoTitle: string;
    modelUsed: string;
    status: 'pending_approval';
  }> = [];

  let aiBatchMap = new Map<string, { seoTitle?: string; description?: string }>();
  let modelUsed = 'deterministic_template';

  if (env.AI) {
    try {
      const promptItems = targets.map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        price: formatMoneyMinor(t.price_kes, money),
      }));
      const aiRes = (await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
        messages: [
          {
            role: 'system',
            content:
              'You write concise, honest product descriptions and SEO titles for local businesses. Never invent ingredients, certifications, or claims not supported by the item name. Return strict JSON array: [{"id":"...","seoTitle":"<=65 chars","description":"1-2 clear sentences"}].',
          },
          {
            role: 'user',
            content: `Business: ${tenant.business_name} (${tenant.industry_mode}). Tone: ${input.tone}. Items: ${JSON.stringify(promptItems)}`,
          },
        ],
        max_tokens: 900,
        temperature: 0.3,
      })) as { response?: string };
      const text = String(aiRes?.response ?? '').trim();
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as Array<{ id?: string; seoTitle?: string; description?: string }>;
        for (const entry of parsed) {
          if (entry.id && entry.description && entry.description.trim().length >= 8) {
            aiBatchMap.set(entry.id, {
              seoTitle: entry.seoTitle?.trim().slice(0, 80),
              description: entry.description.trim().slice(0, 480),
            });
          }
        }
        if (aiBatchMap.size > 0) {
          modelUsed = 'workers_ai_llama_3_3_70b';
        }
      }
    } catch {
      // Fall back cleanly to deterministic template drafts
    }
  }

  const stmts: D1PreparedStatement[] = [];
  for (const item of targets) {
    const formattedPrice = formatMoneyMinor(item.price_kes, money);
    const fallback = buildDeterministicProductCopy(item, tenant.business_name, formattedPrice, input.tone);
    const aiPick = aiBatchMap.get(item.id);
    const draftDescription = aiPick?.description || fallback.description;
    const draftSeoTitle = aiPick?.seoTitle || fallback.seoTitle;
    const itemModel = aiPick ? modelUsed : 'deterministic_template';
    const draftId = `aid_${randomHex(10)}`;

    stmts.push(
      env.DB.prepare(
        `UPDATE ai_catalog_description_drafts
         SET status = 'rejected', decided_at = ?
         WHERE tenant_id = ? AND menu_item_id = ? AND status = 'pending_approval'`
      ).bind(nowIso, principal.tenantId, item.id),
      env.DB.prepare(
        `INSERT INTO ai_catalog_description_drafts (
           id, tenant_id, menu_item_id, original_description, draft_description,
           draft_seo_title, model_used, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`
      ).bind(
        draftId,
        principal.tenantId,
        item.id,
        item.description,
        draftDescription,
        draftSeoTitle,
        itemModel,
        nowIso
      )
    );

    draftedRows.push({
      id: draftId,
      menuItemId: item.id,
      itemName: item.name,
      category: item.category,
      originalDescription: item.description,
      draftDescription,
      draftSeoTitle,
      modelUsed: itemModel,
      status: 'pending_approval',
    });
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'onboarding.ai_descriptions_drafted',
      resourceType: 'menu_item',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { draftedCount: draftedRows.length, modelUsed },
    })
  );

  await env.DB.batch(stmts);
  return {
    draftedCount: draftedRows.length,
    modelUsed,
    drafts: draftedRows,
    message: `Drafted ${draftedRows.length} product descriptions. Review and approve each one before it appears on your live menu.`,
  };
}

export async function listAiCatalogDescriptionDrafts(
  env: AppEnv,
  principal: AuthPrincipal,
  status?: string
) {
  const cleanStatus = status && ['pending_approval', 'approved', 'rejected'].includes(status) ? status : '';
  const sql = cleanStatus
    ? `SELECT d.id, d.menu_item_id, m.name AS item_name, m.category, m.price_kes,
              d.original_description, d.draft_description, d.draft_seo_title,
              d.model_used, d.status, d.created_at, d.decided_at
       FROM ai_catalog_description_drafts d
       JOIN menu_items m ON m.id = d.menu_item_id AND m.tenant_id = d.tenant_id
       WHERE d.tenant_id = ? AND d.status = ?
       ORDER BY d.created_at DESC
       LIMIT 60`
    : `SELECT d.id, d.menu_item_id, m.name AS item_name, m.category, m.price_kes,
              d.original_description, d.draft_description, d.draft_seo_title,
              d.model_used, d.status, d.created_at, d.decided_at
       FROM ai_catalog_description_drafts d
       JOIN menu_items m ON m.id = d.menu_item_id AND m.tenant_id = d.tenant_id
       WHERE d.tenant_id = ?
       ORDER BY d.created_at DESC
       LIMIT 60`;

  const res = cleanStatus
    ? await env.DB.prepare(sql).bind(principal.tenantId, cleanStatus).all()
    : await env.DB.prepare(sql).bind(principal.tenantId).all();
  return { drafts: res.results };
}

export async function decideAiCatalogDescriptionDraft(
  env: AppEnv,
  principal: AuthPrincipal,
  draftId: string,
  input: { decision: 'approve' | 'reject'; editedDescription?: string },
  meta: RequestMeta
) {
  const draft = await env.DB.prepare(
    `SELECT id, menu_item_id, draft_description, status
     FROM ai_catalog_description_drafts
     WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(draftId, principal.tenantId)
    .first<{ id: string; menu_item_id: string; draft_description: string; status: string }>();

  if (!draft) {
    throw new AppError(404, 'DRAFT_NOT_FOUND', 'Product description draft not found.');
  }
  if (draft.status !== 'pending_approval') {
    throw new AppError(409, 'DRAFT_ALREADY_DECIDED', `This draft was already marked '${draft.status}'.`);
  }

  const nowIso = new Date().toISOString();
  const finalDescription = (input.editedDescription?.trim() || draft.draft_description).slice(0, 500);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE ai_catalog_description_drafts
       SET status = ?, draft_description = ?, approved_by_staff_id = ?, decided_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      input.decision === 'approve' ? 'approved' : 'rejected',
      finalDescription,
      principal.staffId,
      nowIso,
      draft.id,
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: input.decision === 'approve' ? 'onboarding.ai_description_approved' : 'onboarding.ai_description_rejected',
      resourceType: 'menu_item',
      resourceId: draft.menu_item_id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { draftId: draft.id },
    }),
  ];

  if (input.decision === 'approve') {
    stmts.push(
      env.DB.prepare(
        `UPDATE menu_items
         SET description = ?, updated_by = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(finalDescription, principal.staffId, nowIso, draft.menu_item_id, principal.tenantId)
    );
  }

  await env.DB.batch(stmts);
  return {
    id: draft.id,
    menuItemId: draft.menu_item_id,
    status: input.decision === 'approve' ? ('approved' as const) : ('rejected' as const),
    publishedDescription: input.decision === 'approve' ? finalDescription : null,
  };
}
