import {
  asTenantId,
  normalizePhoneE164,
  type AuthPrincipal,
  type StationType,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getTenantClientOrigin } from './domainService.ts';
import { resolveTenantWhatsAppToken } from './tenantTokenService.ts';

interface TenantProfileRow {
  id: string;
  slug: string;
  business_name: string;
  location: string;
  motto: string;
  custom_hostname: string | null;
  whatsapp_phone_number_id: string;
  whatsapp_waba_id: string;
  whatsapp_display_phone: string;
  meta_catalog_id: string;
  whatsapp_token_enc?: string;
}

function decodeBase64Bytes(rawBase64: string): Uint8Array {
  const stripped = rawBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '');
  let binary: string;
  try {
    binary = atob(stripped);
  } catch {
    throw new AppError(400, 'INVALID_AVATAR_BASE64', 'Avatar image must be valid base64.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function detectImageMimeType(bytes: Uint8Array): 'image/jpeg' | 'image/png' | null {
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  return null;
}

function escapeVcardValue(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .trim();
}

function foldVcardLine(line: string): string {
  if (line.length <= 75) return line;
  const parts: string[] = [line.slice(0, 75)];
  for (let i = 75; i < line.length; i += 74) {
    parts.push(` ${line.slice(i, i + 74)}`);
  }
  return parts.join('\r\n');
}

function escapeCsvCell(val: string): string {
  const clean = String(val || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (/[",]/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

function mapToD1Station(rawStation: string): StationType {
  const s = String(rawStation || 'bar').trim().toLowerCase();
  if (s === 'kitchen' || s === 'food' || s === 'grill') return 'kitchen';
  if (s === 'dj' || s === 'booth_dj') return 'dj';
  return 'bar';
}

async function discoverMetaAppId(
  graphVer: string,
  wabaId: string,
  metaToken: string,
  fetchFn: typeof fetch
): Promise<string> {
  if (wabaId) {
    const res = await fetchFn(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      }
    );
    const json = (await res.json().catch(() => null)) as {
      data?: Array<{ whatsapp_business_api_data?: { id?: string } }>;
    } | null;
    const appId = String(json?.data?.[0]?.whatsapp_business_api_data?.id || '').trim();
    if (appId) return appId;
  }

  const dbgRes = await fetchFn(
    `https://graph.facebook.com/${graphVer}/debug_token?input_token=${encodeURIComponent(metaToken)}`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    }
  );
  const dbgJson = (await dbgRes.json().catch(() => null)) as { data?: { app_id?: string } } | null;
  const fallbackAppId = String(dbgJson?.data?.app_id || '').trim();
  if (!fallbackAppId) {
    throw new AppError(
      502,
      'META_APP_ID_DISCOVERY_FAILED',
      'Could not discover Meta App ID for Resumable Profile Picture Upload.'
    );
  }
  return fallbackAppId;
}

export const BOLD_MODERN_7STAR_WHATSAPP_NAME = '𝟳𝘀𝘁𝗮𝗿𝗹𝗮𝗯𝘀.𝗰𝗼𝗺';

export interface SyncWhatsAppProfileInput {
  avatarBase64?: string;
  avatarMimeType?: 'image/jpeg' | 'image/png';
  about?: string;
  description?: string;
  address?: string;
  email?: string;
  websites?: string[];
  vertical?: 'RESTAURANT' | 'HOTEL' | 'ENTERTAIN' | 'RETAIL' | 'EVENT_PLAN' | 'OTHER';
  displayPhone?: string;
  whatsappSavedName?: string;
  onlyUpdateSavedName?: boolean;
  syncConversationalAutomation?: boolean;
}

export async function syncTenantWhatsAppBusinessProfile(
  env: AppEnv,
  principal: AuthPrincipal,
  input: SyncWhatsAppProfileInput,
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, location, motto, custom_hostname,
            whatsapp_phone_number_id, whatsapp_waba_id, whatsapp_display_phone,
            meta_catalog_id, whatsapp_token_enc
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<TenantProfileRow>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Tenant was not found.');
  }

  const phoneNumberId = (tenant.whatsapp_phone_number_id || '').trim();
  const wabaId = (tenant.whatsapp_waba_id || '').trim();
  if (!phoneNumberId) {
    throw new AppError(422, 'META_PHONE_ID_MISSING', 'Tenant whatsapp_phone_number_id is not configured.');
  }

  const resolvedToken = await resolveTenantWhatsAppToken(env, tenant.id, tenant.whatsapp_token_enc);
  const metaToken = resolvedToken.token.trim();
  if (!metaToken) {
    throw new AppError(503, 'META_TOKEN_MISSING', 'Meta WhatsApp Cloud API token is not configured.');
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const graphVer = (env.META_GRAPH_VERSION || 'v22.0').trim();
  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const nowIso = new Date().toISOString();

  // Optional surgical update: change ONLY the name saved/displayed in WhatsApp (without touching avatar, about, description, or websites)
  let whatsappSavedNameApplied: string | null = null;
  const metaDisplayNameSync = {
    attempted: false,
    ok: false,
    requestedName: null as string | null,
    verifiedName: null as string | null,
    newDisplayName: null as string | null,
    nameStatus: null as string | null,
    newNameStatus: null as string | null,
    error: null as string | null,
  };

  if (input.whatsappSavedName && input.whatsappSavedName.trim()) {
    whatsappSavedNameApplied = input.whatsappSavedName.trim();
    await env.RATE_LIMIT_KV.put(
      `wa:saved_name:${tenant.slug}`,
      JSON.stringify({
        savedName: whatsappSavedNameApplied,
        updatedAt: nowIso,
      })
    );

    metaDisplayNameSync.attempted = true;
    const candidates = Array.from(
      new Set([whatsappSavedNameApplied, '7starlabs.com', '7StarLabs.com', '7Star Labs'])
    );
    for (const candidate of candidates) {
      try {
        const dnRes = await fetchFn(
          `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}?new_display_name=${encodeURIComponent(candidate)}`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(10_000),
          }
        );
        const dnJson = (await dnRes.json().catch(() => null)) as {
          success?: boolean;
          error?: { message?: string };
        } | null;
        if (dnRes.ok && !dnJson?.error) {
          metaDisplayNameSync.ok = true;
          metaDisplayNameSync.requestedName = candidate;
          metaDisplayNameSync.error = null;
          break;
        }
        metaDisplayNameSync.error = dnJson?.error?.message || `HTTP ${dnRes.status}`;
      } catch (err) {
        metaDisplayNameSync.error = err instanceof Error ? err.message.slice(0, 160) : 'Display name update failed';
      }
    }

    try {
      const phoneMetaRes = await fetchFn(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}?fields=verified_name,name_status,new_display_name,new_name_status`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(8_000),
        }
      );
      const phoneMetaJson = (await phoneMetaRes.json().catch(() => null)) as {
        verified_name?: string;
        name_status?: string;
        new_display_name?: string;
        new_name_status?: string;
      } | null;
      metaDisplayNameSync.verifiedName = phoneMetaJson?.verified_name ?? null;
      metaDisplayNameSync.nameStatus = phoneMetaJson?.name_status ?? null;
      metaDisplayNameSync.newDisplayName = phoneMetaJson?.new_display_name ?? null;
      metaDisplayNameSync.newNameStatus = phoneMetaJson?.new_name_status ?? null;
    } catch {
      // Non-fatal readback
    }
  }

  if (input.onlyUpdateSavedName) {
    await env.DB.batch([
      buildAuditStatement(env.DB, {
        tenantId: asTenantId(tenant.id),
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'tenant.whatsapp_saved_name_updated',
        resourceType: 'tenant',
        resourceId: tenant.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: {
          whatsappSavedName: whatsappSavedNameApplied,
          metaDisplayNameOk: metaDisplayNameSync.ok,
          metaRequestedName: metaDisplayNameSync.requestedName,
        },
      }),
    ]);

    return {
      syncedAt: nowIso,
      tenantSlug: tenant.slug,
      phoneNumberId,
      onlyUpdateSavedName: true,
      whatsappSavedName: whatsappSavedNameApplied,
      metaDisplayNameSync,
      vcardUrl: `${(env.PLATFORM_API_ORIGIN || 'https://api.7starlabs.com').replace(/\/$/, '')}/v1/public/vcard/${tenant.slug}.vcf`,
    };
  }

  let profilePictureHandle = '';
  let uploadedMimeType: 'image/jpeg' | 'image/png' | null = null;
  let uploadedByteLength = 0;
  let uploadAppId: string | null = null;

  if (input.avatarBase64 && input.avatarBase64.trim()) {
    const avatarBytes = decodeBase64Bytes(input.avatarBase64);
    if (avatarBytes.byteLength < 512 || avatarBytes.byteLength > 5 * 1024 * 1024) {
      throw new AppError(400, 'AVATAR_SIZE_INVALID', 'Avatar image must be between 512 bytes and 5 MB.');
    }
    const detectedMime = detectImageMimeType(avatarBytes);
    if (!detectedMime) {
      throw new AppError(400, 'AVATAR_FORMAT_INVALID', 'Avatar image must be a valid JPEG or PNG binary.');
    }
    uploadedMimeType = detectedMime;
    uploadedByteLength = avatarBytes.byteLength;

    // Step 1: Discover Meta App ID & Create Resumable Upload Session
    uploadAppId = await discoverMetaAppId(graphVer, wabaId, metaToken, fetchFn);
    const ext = detectedMime === 'image/png' ? 'png' : 'jpg';
    const sessionUrl =
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(uploadAppId)}/uploads` +
      `?file_length=${avatarBytes.byteLength}` +
      `&file_type=${encodeURIComponent(detectedMime)}` +
      `&file_name=${encodeURIComponent(`${tenant.slug}_crest.${ext}`)}`;

    const sessionRes = await fetchFn(sessionUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${metaToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
    const sessionJson = (await sessionRes.json().catch(() => null)) as {
      id?: string;
      error?: { message?: string; code?: number };
    } | null;

    if (!sessionRes.ok || !sessionJson?.id) {
      throw new AppError(
        502,
        'META_UPLOAD_SESSION_FAILED',
        sessionJson?.error?.message || `Meta Resumable Upload session failed (HTTP ${sessionRes.status}).`
      );
    }

    // Step 2: Upload Raw Avatar Binary to Session -> Receive profile_picture_handle ("4::...")
    const bodyBuf = new ArrayBuffer(avatarBytes.byteLength);
    new Uint8Array(bodyBuf).set(avatarBytes);
    const uploadRes = await fetchFn(`https://graph.facebook.com/${graphVer}/${sessionJson.id}`, {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${metaToken}`,
        file_offset: '0',
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
      },
      body: bodyBuf,
      signal: AbortSignal.timeout(25_000),
    });
    const uploadJson = (await uploadRes.json().catch(() => null)) as {
      h?: string;
      error?: { message?: string; code?: number };
    } | null;

    if (!uploadRes.ok || !uploadJson?.h) {
      throw new AppError(
        502,
        'META_AVATAR_UPLOAD_FAILED',
        uploadJson?.error?.message || `Meta Resumable Avatar binary upload failed (HTTP ${uploadRes.status}).`
      );
    }
    profilePictureHandle = uploadJson.h.trim();

    // Cache official avatar in KV so public photo-embedded .vcf downloads serve the exact same crest
    await env.RATE_LIMIT_KV.put(
      `wa:avatar:${tenant.slug}`,
      JSON.stringify({
        mimeType: detectedMime,
        base64: encodeBase64Bytes(avatarBytes),
        updatedAt: nowIso,
      })
    );
  }

  // Step 3: Apply WhatsApp Business Profile (Avatar + Official Subdomain + Brand Details)
  const aboutText = (input.about?.trim() || `${tenant.motto} • ${tenant.location}`).slice(0, 139);
  const descriptionText = (
    input.description?.trim() ||
    `${tenant.business_name} (${tenant.location}) — Official 24/7 VIP WhatsApp Concierge. Browse live menus, order with 1-tap M-Pesa, Split Bill with friends, book VIP booths & earn automatic loyalty rewards.`
  ).slice(0, 512);
  const addressText = (input.address?.trim() || tenant.location).slice(0, 256);
  const websites = input.websites && input.websites.length > 0 ? input.websites.slice(0, 2) : [clientOrigin];

  const profilePayload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    about: aboutText,
    address: addressText,
    description: descriptionText,
    vertical: input.vertical ?? 'RESTAURANT',
    websites,
  };
  if (input.email && input.email.trim()) {
    profilePayload.email = input.email.trim();
  }
  if (profilePictureHandle) {
    profilePayload.profile_picture_handle = profilePictureHandle;
  }

  const profileRes = await fetchFn(
    `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}/whatsapp_business_profile`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${metaToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(profilePayload),
      signal: AbortSignal.timeout(15_000),
    }
  );
  const profileJson = (await profileRes.json().catch(() => null)) as {
    success?: boolean;
    error?: { message?: string; code?: number };
  } | null;

  if (!profileRes.ok || profileJson?.error) {
    throw new AppError(
      502,
      'META_PROFILE_UPDATE_FAILED',
      profileJson?.error?.message || `Meta WhatsApp Business Profile update failed (HTTP ${profileRes.status}).`
    );
  }

  // Step 4: Configure Conversational Automation (Welcome Event, 4 Zero-Typing Icebreakers & 10 Slash Commands)
  let conversationalAutomation = { attempted: false, ok: false, error: null as string | null };
  if (input.syncConversationalAutomation !== false) {
    conversationalAutomation.attempted = true;
    try {
      const autoRes = await fetchFn(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}/conversational_automation`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${metaToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            enable_welcome_message: true,
            prompts: [
              'Open Main Menu',
              'Browse VIP Bottles',
              'Book a VIP Booth',
              'View My VIP Card',
            ],
            commands: [
              { command_name: 'menu', command_description: 'Open live menu, tab & VIP services' },
              { command_name: 'bottles', command_description: 'Browse VIP Bottle Cellar by spirit' },
              { command_name: 'food', command_description: 'Order grill platters, wings & mains' },
              { command_name: 'vip', command_description: 'Book VIP Booth, Corteges or Floor Map' },
              { command_name: 'tab', command_description: 'View or pay your multi-item table tab' },
              { command_name: 'split', command_description: 'Split bill (Changa) with friends' },
              { command_name: 'card', command_description: 'View your Retina VIP Card & Night Stamps' },
              { command_name: 'driver', command_description: 'Request a vetted Safe Ride driver home' },
              { command_name: 'waiter', command_description: 'Call floor waiter or host to your table' },
              { command_name: 'save', command_description: 'Get our official contact card (.vcf)' },
            ],
          }),
          signal: AbortSignal.timeout(12_000),
        }
      );
      const autoJson = (await autoRes.json().catch(() => null)) as {
        success?: boolean;
        error?: { message?: string };
      } | null;
      conversationalAutomation.ok = autoRes.ok && !autoJson?.error;
      if (!conversationalAutomation.ok) {
        conversationalAutomation.error = autoJson?.error?.message || `HTTP ${autoRes.status}`;
      }
    } catch (err) {
      conversationalAutomation.error = err instanceof Error ? err.message.slice(0, 160) : 'Automation sync failed';
    }
  }

  // Step 5: Verify Live Meta Business Profile (proving profile_picture_url is live on Meta CDN)
  const verifyRes = await fetchFn(
    `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    }
  );
  const verifyJson = (await verifyRes.json().catch(() => null)) as {
    data?: Array<{
      about?: string;
      address?: string;
      description?: string;
      email?: string;
      profile_picture_url?: string;
      websites?: string[];
      vertical?: string;
    }>;
  } | null;
  const liveProfile = verifyJson?.data?.[0] ?? null;

  const cleanDisplayPhone = input.displayPhone ? normalizePhoneE164(input.displayPhone) : tenant.whatsapp_display_phone;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE tenants
       SET whatsapp_display_phone = CASE WHEN ? != '' THEN ? ELSE whatsapp_display_phone END,
           avatar_updated_at = CASE WHEN ? != '' THEN ? ELSE avatar_updated_at END,
           updated_at = ?
       WHERE id = ?`
    ).bind(
      cleanDisplayPhone,
      cleanDisplayPhone,
      profilePictureHandle ? nowIso : '',
      nowIso,
      nowIso,
      tenant.id
    ),
    buildAuditStatement(env.DB, {
      tenantId: asTenantId(tenant.id),
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'tenant.whatsapp_profile_synced',
      resourceType: 'tenant',
      resourceId: tenant.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        avatarUploaded: Boolean(profilePictureHandle),
        uploadedMimeType,
        uploadedByteLength,
        websites,
        profilePictureUrlPresent: Boolean(liveProfile?.profile_picture_url),
      },
    }),
  ]);

  return {
    syncedAt: nowIso,
    tenantSlug: tenant.slug,
    phoneNumberId,
    uploadAppId,
    avatarUploaded: Boolean(profilePictureHandle),
    uploadedMimeType,
    uploadedByteLength,
    conversationalAutomation,
    whatsappSavedName: whatsappSavedNameApplied,
    metaDisplayNameSync,
    liveProfile: {
      about: liveProfile?.about ?? aboutText,
      address: liveProfile?.address ?? addressText,
      description: liveProfile?.description ?? descriptionText,
      websites: liveProfile?.websites ?? websites,
      vertical: liveProfile?.vertical ?? (input.vertical ?? 'RESTAURANT'),
      profilePictureUrl: liveProfile?.profile_picture_url ?? null,
    },
    vcardUrl: `${(env.PLATFORM_API_ORIGIN || 'https://api.7starlabs.com').replace(/\/$/, '')}/v1/public/vcard/${tenant.slug}.vcf`,
  };
}

export async function renderTenantPhotoVcard(env: AppEnv, rawSlug: string): Promise<{ filename: string; vcf: string }> {
  const cleanSlug = rawSlug.replace(/\.vcf$/i, '').trim().toLowerCase();
  const normalizedSlug = cleanSlug === 'the-tribe' || cleanSlug === 'tribe' ? 'the_tribe_lounge' : cleanSlug;

  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, location, motto, custom_hostname, whatsapp_display_phone
     FROM tenants WHERE LOWER(slug) = ? AND status = 'active' LIMIT 1`
  )
    .bind(normalizedSlug)
    .first<{
      id: string;
      slug: string;
      business_name: string;
      location: string;
      motto: string;
      custom_hostname: string | null;
      whatsapp_display_phone: string;
    }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', `Venue '${cleanSlug}' was not found.`);
  }

  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const phoneDigits = normalizePhoneE164(tenant.whatsapp_display_phone || '');
  const cachedAvatar = (await env.RATE_LIMIT_KV.get(`wa:avatar:${tenant.slug}`, 'json').catch(() => null)) as {
    mimeType?: string;
    base64?: string;
  } | null;
  const cachedSavedName = (await env.RATE_LIMIT_KV.get(`wa:saved_name:${tenant.slug}`, 'json').catch(() => null)) as {
    savedName?: string;
  } | null;
  const effectiveSavedName =
    cachedSavedName?.savedName?.trim() ||
    (tenant.slug === 'the_tribe_lounge' ? BOLD_MODERN_7STAR_WHATSAPP_NAME : tenant.business_name);

  const lines: string[] = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${escapeVcardValue(effectiveSavedName)}`,
    `N:;${escapeVcardValue(effectiveSavedName)};;;`,
    `ORG:${escapeVcardValue(tenant.business_name)};VIP Concierge`,
    `TITLE:${escapeVcardValue(tenant.motto)}`,
  ];

  if (phoneDigits) {
    lines.push(`TEL;TYPE=CELL,VOICE,PREF;waid=${phoneDigits}:+${phoneDigits}`);
  }
  lines.push(`ADR;TYPE=WORK:;;${escapeVcardValue(tenant.location)};;;;Kenya`);
  lines.push(`URL:${clientOrigin}`);
  lines.push(
    foldVcardLine(
      `NOTE:${escapeVcardValue(`${tenant.business_name} Official WhatsApp VIP Concierge — Menu, 1-Tap M-Pesa, Split Bill & Loyalty Pass.`)}`
    )
  );

  if (cachedAvatar?.base64) {
    const photoType = cachedAvatar.mimeType === 'image/png' ? 'PNG' : 'JPEG';
    lines.push(foldVcardLine(`PHOTO;ENCODING=b;TYPE=${photoType}:${cachedAvatar.base64.replace(/\s+/g, '')}`));
  }

  lines.push('END:VCARD');

  return {
    filename: `${tenant.slug}.vcf`,
    vcf: `${lines.join('\r\n')}\r\n`,
  };
}

export interface BatchCatalogItemInput {
  sku: string;
  category: string;
  name: string;
  description?: string;
  priceKes: number;
  station?: string;
  available?: boolean;
  imageUrl?: string;
}

export async function batchUpsertTenantCatalog(
  env: AppEnv,
  principal: AuthPrincipal,
  items: BatchCatalogItemInput[],
  meta: RequestMeta
) {
  const nowIso = new Date().toISOString();
  const tenantId = principal.tenantId;
  const chunkSize = 50;
  let upserted = 0;

  for (let i = 0; i < items.length; i += chunkSize) {
    const slice = items.slice(i, i + chunkSize);
    const stmts: D1PreparedStatement[] = slice.map((item) => {
      const cleanSku = item.sku.trim().toUpperCase();
      const deterministicId = `mnu_${tenantId.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}_${cleanSku
        .replace(/[^A-Z0-9]/g, '')
        .toLowerCase()
        .slice(0, 24)}`;
      const safePrice = Math.max(50, Math.round(Number(item.priceKes) || 50));
      const safeStation = mapToD1Station(item.station || 'bar');
      const availInt = item.available === false ? 0 : 1;

      return env.DB.prepare(
        `INSERT INTO menu_items (
           id, tenant_id, sku, category, name, description, image_url, price_kes, station, available, updated_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, sku) DO UPDATE SET
           category = excluded.category,
           name = excluded.name,
           description = CASE WHEN excluded.description != '' THEN excluded.description ELSE menu_items.description END,
           image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE menu_items.image_url END,
           price_kes = excluded.price_kes,
           station = excluded.station,
           available = excluded.available,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).bind(
        deterministicId,
        tenantId,
        cleanSku,
        item.category.trim(),
        item.name.trim(),
        (item.description || '').trim(),
        (item.imageUrl || '').trim(),
        safePrice,
        safeStation,
        availInt,
        principal.staffId,
        nowIso,
        nowIso
      );
    });

    await env.DB.batch(stmts);
    upserted += slice.length;
  }

  await env.DB.batch([
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'menu.batch_synced',
      resourceType: 'menu',
      resourceId: tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { itemsUpserted: upserted },
    }),
  ]);

  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN available = 1 THEN 1 ELSE 0 END) AS active
     FROM menu_items WHERE tenant_id = ?`
  )
    .bind(tenantId)
    .first<{ total: number; active: number }>();

  return {
    upserted,
    totalItemsInD1: Number(countRow?.total ?? upserted),
    activeItemsInD1: Number(countRow?.active ?? upserted),
    syncedAt: nowIso,
  };
}

export async function renderMetaCatalogCsvFeed(
  env: AppEnv,
  rawSlug: string
): Promise<{ filename: string; csv: string; count: number }> {
  const cleanSlug = rawSlug.replace(/\.csv$/i, '').trim().toLowerCase();
  const normalizedSlug = cleanSlug === 'the-tribe' || cleanSlug === 'tribe' ? 'the_tribe_lounge' : cleanSlug;

  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname
     FROM tenants WHERE LOWER(slug) = ? AND status = 'active' LIMIT 1`
  )
    .bind(normalizedSlug)
    .first<{ id: string; slug: string; business_name: string; custom_hostname: string | null }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', `Venue '${cleanSlug}' was not found.`);
  }

  const itemsRes = await env.DB.prepare(
    `SELECT sku, category, name, description, image_url, price_kes, station, available
     FROM menu_items
     WHERE tenant_id = ?
     ORDER BY category ASC, name ASC`
  )
    .bind(tenant.id)
    .all<{
      sku: string;
      category: string;
      name: string;
      description: string;
      image_url: string;
      price_kes: number;
      station: string;
      available: number;
    }>();

  const apiOrigin = (env.PLATFORM_API_ORIGIN || 'https://api.7starlabs.com').replace(/\/$/, '');
  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');

  const header = 'id,title,description,availability,condition,price,link,image_link,brand,google_product_category';
  const rows = itemsRes.results.map((it) => {
    const desc =
      it.description?.trim() ||
      `${it.name} (${it.category}) at ${tenant.business_name} — Order via 1-tap M-Pesa or Split Bill on WhatsApp.`;
    const availability = it.available === 1 ? 'in stock' : 'out of stock';
    const price = `${Math.max(50, Math.round(it.price_kes))}.00 KES`;
    const link = `${clientOrigin}/pay?sku=${encodeURIComponent(it.sku)}`;
    const imageLink =
      it.image_url && /^https:\/\//i.test(it.image_url)
        ? it.image_url.trim()
        : `${apiOrigin}/v1/visuals/product/${tenant.slug}/${encodeURIComponent(it.sku)}.png`;

    return [
      escapeCsvCell(it.sku),
      escapeCsvCell(it.name.slice(0, 150)),
      escapeCsvCell(desc.slice(0, 999)),
      availability,
      'new',
      price,
      escapeCsvCell(link),
      escapeCsvCell(imageLink),
      escapeCsvCell(tenant.business_name),
      escapeCsvCell('Food, Beverages & Tobacco'),
    ].join(',');
  });

  return {
    filename: `${tenant.slug}_meta_catalog.csv`,
    csv: `${[header, ...rows].join('\n')}\n`,
    count: rows.length,
  };
}

export async function syncMetaCommerceSettings(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    catalogId?: string;
    enableCart?: boolean;
    enableCatalogVisible?: boolean;
    pushItemsToMetaCatalog?: boolean;
  },
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname, whatsapp_phone_number_id,
            whatsapp_waba_id, meta_catalog_id, whatsapp_token_enc
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<TenantProfileRow>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Tenant was not found.');
  }

  const phoneNumberId = (tenant.whatsapp_phone_number_id || '').trim();
  const wabaId = (tenant.whatsapp_waba_id || '').trim();
  if (!phoneNumberId) {
    throw new AppError(422, 'META_PHONE_ID_MISSING', 'Tenant whatsapp_phone_number_id is not configured.');
  }

  const resolvedToken = await resolveTenantWhatsAppToken(env, tenant.id, tenant.whatsapp_token_enc);
  const metaToken = resolvedToken.token.trim();
  if (!metaToken) {
    throw new AppError(503, 'META_TOKEN_MISSING', 'Meta WhatsApp Cloud API token is not configured.');
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const graphVer = (env.META_GRAPH_VERSION || 'v22.0').trim();
  const apiOrigin = (env.PLATFORM_API_ORIGIN || 'https://api.7starlabs.com').replace(/\/$/, '');
  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const feedUrl = `${apiOrigin}/v1/public/catalog-feed/${tenant.slug}.csv`;

  const enableCart = input.enableCart !== false;
  const enableCatalogVisible = input.enableCatalogVisible !== false;

  // 1. Update Phone-Level WhatsApp Commerce Settings (Cart + Catalog Button)
  const commerceSettings = {
    attempted: true,
    ok: false,
    isCartEnabled: false,
    isCatalogVisible: false,
    error: null as string | null,
  };

  try {
    const csUrl =
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}/whatsapp_commerce_settings` +
      `?is_cart_enabled=${enableCart}&is_catalog_visible=${enableCatalogVisible}`;
    const csRes = await fetchFn(csUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    const csJson = (await csRes.json().catch(() => null)) as {
      success?: boolean;
      error?: { message?: string };
    } | null;
    commerceSettings.ok = csRes.ok && !csJson?.error;
    if (!commerceSettings.ok) {
      commerceSettings.error = csJson?.error?.message || `HTTP ${csRes.status}`;
    }

    const readCsRes = await fetchFn(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}/whatsapp_commerce_settings`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      }
    );
    const readCsJson = (await readCsRes.json().catch(() => null)) as {
      data?: Array<{ is_cart_enabled?: boolean; is_catalog_visible?: boolean }>;
    } | null;
    if (readCsJson?.data?.[0]) {
      commerceSettings.isCartEnabled = Boolean(readCsJson.data[0].is_cart_enabled);
      commerceSettings.isCatalogVisible = Boolean(readCsJson.data[0].is_catalog_visible);
    }
  } catch (err) {
    commerceSettings.error = err instanceof Error ? err.message.slice(0, 180) : 'Commerce settings update failed';
  }

  // 2. Discover or Use Linked Meta Product Catalog ID
  let resolvedCatalogId = (input.catalogId || tenant.meta_catalog_id || '').trim();
  let discoveredCatalogs: Array<{ id: string; name: string }> = [];
  let catalogDiscoveryError: string | null = null;

  if (!resolvedCatalogId && wabaId) {
    try {
      const catRes = await fetchFn(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/product_catalogs`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${metaToken}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        }
      );
      const catJson = (await catRes.json().catch(() => null)) as {
        data?: Array<{ id?: string; name?: string }>;
        error?: { message?: string };
      } | null;
      if (catRes.ok && Array.isArray(catJson?.data)) {
        discoveredCatalogs = catJson.data
          .filter((c) => Boolean(c.id))
          .map((c) => ({ id: String(c.id), name: String(c.name || 'Meta Catalog') }));
        if (discoveredCatalogs[0]?.id) {
          resolvedCatalogId = discoveredCatalogs[0].id;
        }
      } else if (catJson?.error?.message) {
        catalogDiscoveryError = catJson.error.message;
      }
    } catch (err) {
      catalogDiscoveryError = err instanceof Error ? err.message.slice(0, 160) : 'Catalog discovery failed';
    }
  }

  // 3. Push Items Batch to Meta Catalog if a Catalog ID is linked & authorized
  const batchPush = {
    attempted: false,
    ok: false,
    catalogId: resolvedCatalogId || null,
    itemsSubmitted: 0,
    handles: [] as string[],
    error: catalogDiscoveryError,
  };

  if (resolvedCatalogId && input.pushItemsToMetaCatalog !== false) {
    batchPush.attempted = true;
    const menuRes = await env.DB.prepare(
      `SELECT sku, category, name, description, image_url, price_kes, available
       FROM menu_items WHERE tenant_id = ? ORDER BY category ASC, name ASC LIMIT 500`
    )
      .bind(tenant.id)
      .all<{
        sku: string;
        category: string;
        name: string;
        description: string;
        image_url: string;
        price_kes: number;
        available: number;
      }>();

    const requests = menuRes.results.map((it) => ({
      method: 'UPDATE',
      retailer_id: it.sku,
      data: {
        name: it.name.slice(0, 150),
        description: (
          it.description?.trim() ||
          `${it.name} (${it.category}) — Instant M-Pesa & Split Bill at ${tenant.business_name}.`
        ).slice(0, 999),
        availability: it.available === 1 ? 'in stock' : 'out of stock',
        condition: 'new',
        price: Math.max(50, Math.round(it.price_kes)) * 100,
        currency: 'KES',
        url: `${clientOrigin}/pay?sku=${encodeURIComponent(it.sku)}`,
        image_url:
          it.image_url && /^https:\/\//i.test(it.image_url)
            ? it.image_url.trim()
            : `${apiOrigin}/v1/visuals/product/${tenant.slug}/${encodeURIComponent(it.sku)}.png`,
        brand: tenant.business_name,
      },
    }));

    if (requests.length > 0) {
      try {
        const pushRes = await fetchFn(
          `https://graph.facebook.com/${graphVer}/${encodeURIComponent(resolvedCatalogId)}/items_batch`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${metaToken}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              item_type: 'PRODUCT_ITEM',
              allow_upsert: true,
              requests,
            }),
            signal: AbortSignal.timeout(25_000),
          }
        );
        const pushJson = (await pushRes.json().catch(() => null)) as {
          handles?: string[];
          error?: { message?: string };
        } | null;
        batchPush.ok = pushRes.ok && !pushJson?.error;
        batchPush.itemsSubmitted = requests.length;
        batchPush.handles = Array.isArray(pushJson?.handles) ? pushJson.handles : [];
        if (!batchPush.ok) {
          batchPush.error = pushJson?.error?.message || `Meta items_batch HTTP ${pushRes.status}`;
        }
      } catch (err) {
        batchPush.error = err instanceof Error ? err.message.slice(0, 180) : 'Meta items_batch network error';
      }
    }
  }

  const nowIso = new Date().toISOString();
  if (resolvedCatalogId && resolvedCatalogId !== tenant.meta_catalog_id) {
    await env.DB.prepare(`UPDATE tenants SET meta_catalog_id = ?, updated_at = ? WHERE id = ?`)
      .bind(resolvedCatalogId, nowIso, tenant.id)
      .run();
  }

  await env.DB.batch([
    buildAuditStatement(env.DB, {
      tenantId: asTenantId(tenant.id),
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'tenant.meta_catalog_synced',
      resourceType: 'tenant',
      resourceId: tenant.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        commerceSettingsOk: commerceSettings.ok,
        catalogId: resolvedCatalogId || null,
        itemsSubmitted: batchPush.itemsSubmitted,
        batchPushOk: batchPush.ok,
      },
    }),
  ]);

  return {
    syncedAt: nowIso,
    tenantSlug: tenant.slug,
    feedUrl,
    discoveredCatalogs,
    commerceSettings,
    batchPush,
  };
}
