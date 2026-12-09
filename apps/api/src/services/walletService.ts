import { asTenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { getTenantClientOrigin, type PublicTenantRow } from './domainService.ts';
import { signStaticDoorToken } from './doorService.ts';

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(obj: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  return base64UrlEncodeBytes(bytes);
}

function pemToDerBytes(pem: string): ArrayBuffer {
  const normalized = pem.replace(/\\n/g, '\n');
  const b64 = normalized
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Cryptographically signs a Google Wallet Save-to-Wallet JWT using RS256 (WebCrypto RSASSA-PKCS1-v1_5 + SHA-256).
 * Compatible with Cloudflare Workers Edge Runtime & Node 20+ WebCrypto with zero npm dependencies.
 */
export async function signGoogleWalletJwt(params: {
  clientEmail: string;
  privateKeyPem: string;
  origins: string[];
  loyaltyObjects: Record<string, unknown>[];
  nowSeconds?: number;
}): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const iat = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const payload = {
    iss: params.clientEmail,
    aud: 'google',
    typ: 'savetowallet',
    iat,
    origins: params.origins,
    payload: {
      loyaltyObjects: params.loyaltyObjects,
    },
  };

  const signingInput = `${base64UrlEncodeJson(header)}.${base64UrlEncodeJson(payload)}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDerBytes(params.privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput)
  );
  const sigB64Url = base64UrlEncodeBytes(new Uint8Array(signatureBuffer));
  return `${signingInput}.${sigB64Url}`;
}

export async function generateGuestGoogleWalletPass(
  env: AppEnv,
  tenant: PublicTenantRow,
  cardCode: string
) {
  const cleanCode = cardCode.trim().toUpperCase();
  const tenantId = asTenantId(tenant.id);
  const guest = await env.DB.prepare(
    `SELECT id, full_name, card_code, birth_date, vip_tier, loyalty_points, loyalty_stamps, visits_count, total_spend_kes, active_table_label
     FROM guests
     WHERE tenant_id = ? AND card_code = ?
     LIMIT 1`
  )
    .bind(tenantId, cleanCode)
    .first<{
      id: string;
      full_name: string;
      card_code: string;
      birth_date: string;
      vip_tier: string;
      loyalty_points: number;
      loyalty_stamps: number;
      visits_count: number;
      total_spend_kes: number;
      active_table_label: string;
    }>();

  if (!guest) {
    throw new AppError(404, 'VIP_CARD_NOT_FOUND', `VIP card '${cleanCode}' was not found for ${tenant.business_name}.`);
  }

  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const walletSig = await signStaticDoorToken(tenant.door_qr_secret, guest.card_code, 'wallet');
  const signedBarcodeUrl = `${clientOrigin}/door?code=${encodeURIComponent(guest.card_code)}&mode=wallet&sig=${walletSig}`;

  const issuerId = (tenant.wallet_issuer_id || env.GOOGLE_WALLET_ISSUER_ID || '').trim();
  const safeSlug = tenant.slug.replace(/[^a-z0-9_]/gi, '_');
  const safeCardId = guest.card_code.replace(/[^a-z0-9_.-]/gi, '_');
  const effectiveIssuer = issuerId || '3388000000000000000';
  const classId = tenant.wallet_class_id?.trim() || `${effectiveIssuer}.${safeSlug}_vip_loyalty`;
  const objectId = `${effectiveIssuer}.${safeSlug}_${safeCardId}`;

  const loyaltyObject: Record<string, unknown> = {
    id: objectId,
    classId,
    state: 'ACTIVE',
    accountId: guest.card_code,
    accountName: guest.full_name,
    loyaltyPoints: {
      label: 'VIP Points',
      balance: { int: guest.loyalty_points },
    },
    secondaryLoyaltyPoints: {
      label: 'VIP Tier',
      balance: { string: guest.vip_tier.toUpperCase() },
    },
    barcode: {
      type: 'QR_CODE',
      value: signedBarcodeUrl,
      alternateText: guest.card_code,
    },
    // Geofence coordinates trigger native Google Wallet lockscreen pop-up notifications near the venue
    locations: [
      {
        latitude: tenant.latitude,
        longitude: tenant.longitude,
      },
    ],
    textModulesData: [
      {
        id: 'venue_motto',
        header: tenant.business_name,
        body: `${tenant.location} — ${tenant.motto}`,
      },
      {
        id: 'vip_status',
        header: 'Membership Status',
        body: `${guest.vip_tier.toUpperCase()} • ${guest.visits_count} Visits • ${guest.loyalty_points} pts`,
      },
      ...(guest.birth_date
        ? [
            {
              id: 'birthday_perk',
              header: 'Birthday VIP Perk',
              body: `Registered (${guest.birth_date.slice(5)}) — Lockscreen birthday perks enabled`,
            },
          ]
        : []),
    ],
    linksModuleData: {
      uris: [
        {
          id: 'order_menu',
          uri: `${clientOrigin}/`,
          description: `Order to Table at ${tenant.business_name}`,
        },
        {
          id: 'reserve_vip',
          uri: `${clientOrigin}/reserve`,
          description: 'Reserve VIP Booth / Table',
        },
        {
          id: 'live_card',
          uri: `${clientOrigin}/card/${encodeURIComponent(guest.card_code)}`,
          description: 'Open Live Rotating Door Pass',
        },
      ],
    },
  };

  const missingSecrets: string[] = [];
  if (!issuerId) missingSecrets.push('GOOGLE_WALLET_ISSUER_ID');
  if (!env.GOOGLE_WALLET_CLIENT_EMAIL) missingSecrets.push('GOOGLE_WALLET_CLIENT_EMAIL');
  if (!env.GOOGLE_WALLET_PRIVATE_KEY) missingSecrets.push('GOOGLE_WALLET_PRIVATE_KEY');

  if (missingSecrets.length === 0 && env.GOOGLE_WALLET_CLIENT_EMAIL && env.GOOGLE_WALLET_PRIVATE_KEY) {
    const jwt = await signGoogleWalletJwt({
      clientEmail: env.GOOGLE_WALLET_CLIENT_EMAIL,
      privateKeyPem: env.GOOGLE_WALLET_PRIVATE_KEY,
      origins: [clientOrigin, 'https://app.7starlabs.com'],
      loyaltyObjects: [loyaltyObject],
    });
    return {
      mode: 'live_signed' as const,
      saveUrl: `https://pay.google.com/gp/v/save/${jwt}`,
      cardUrl: `${clientOrigin}/card/${encodeURIComponent(guest.card_code)}`,
      signedDoorBarcodeUrl: signedBarcodeUrl,
      geofenceEnabled: true,
      geofence: {
        latitude: tenant.latitude,
        longitude: tenant.longitude,
        radiusMeters: tenant.geofence_radius_m,
      },
      loyaltyObject,
    };
  }

  return {
    mode: 'preview_unsigned' as const,
    saveUrl: null,
    cardUrl: `${clientOrigin}/card/${encodeURIComponent(guest.card_code)}`,
    signedDoorBarcodeUrl: signedBarcodeUrl,
    geofenceEnabled: true,
    geofence: {
      latitude: tenant.latitude,
      longitude: tenant.longitude,
      radiusMeters: tenant.geofence_radius_m,
    },
    missingSecrets,
    setupHint:
      'Bind GOOGLE_WALLET_ISSUER_ID, GOOGLE_WALLET_CLIENT_EMAIL, and GOOGLE_WALLET_PRIVATE_KEY as Cloudflare Worker secrets to activate direct RS256 Google Wallet Save URLs.',
    loyaltyObject,
  };
}
