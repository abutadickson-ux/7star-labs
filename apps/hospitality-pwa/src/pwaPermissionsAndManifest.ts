import {
  assertValidClientHostname,
  type StaffRole,
  type StationType,
} from '@7star/contracts';
import { SEVENSTAR_THEME_TOKENS } from '@7star/ui';

export const HOSPITALITY_PWA_MODULES = [
  'dashboard',
  'live_whatsapp_inbox',
  'vip_broadcasts',
  'pay_first_pos',
  'fifo_station_kds',
  'vip_reservations',
  'catalog_and_inventory',
  'staff_and_2fa_security',
  'subdomain_qr_studio',
  'lockscreen_vapid_alerts',
] as const;

export type HospitalityPwaModuleId = (typeof HOSPITALITY_PWA_MODULES)[number];

export interface VenueShellConfig {
  readonly tenantSlug: string;
  readonly businessName?: string | undefined;
  readonly hostname: string;
  readonly role: StaffRole;
  readonly lockedStation: StationType | null;
  readonly brandAccentHex?: string | undefined;
}

const MODULES_BY_ROLE: Readonly<Record<StaffRole, readonly HospitalityPwaModuleId[]>> = {
  founder_super_admin: HOSPITALITY_PWA_MODULES,
  company_ops: ['dashboard', 'live_whatsapp_inbox'],
  venue_owner: HOSPITALITY_PWA_MODULES,
  manager: HOSPITALITY_PWA_MODULES,
  cashier: ['dashboard', 'pay_first_pos', 'vip_reservations', 'staff_and_2fa_security'],
  bartender: ['fifo_station_kds', 'staff_and_2fa_security', 'lockscreen_vapid_alerts'],
  kitchen: ['fifo_station_kds', 'staff_and_2fa_security', 'lockscreen_vapid_alerts'],
  dj: ['fifo_station_kds', 'staff_and_2fa_security', 'lockscreen_vapid_alerts'],
  host: ['vip_reservations', 'live_whatsapp_inbox', 'staff_and_2fa_security'],
};

export function getAuthorizedPwaModules(role: StaffRole): readonly HospitalityPwaModuleId[] {
  return MODULES_BY_ROLE[role] ?? ['staff_and_2fa_security'];
}

/**
 * Generates an installable W3C Web App Manifest (`manifest.webmanifest`) dynamically
 * branded to the active venue without leaking any client branding into platform defaults.
 */
export function buildHospitalityWebManifestJson(venue?: {
  readonly businessName?: string | undefined;
  readonly shortName?: string | undefined;
  readonly themeColorHex?: string | undefined;
}): string {
  const name = (venue?.businessName?.trim() || '7Star Hospitality & Concierge OS').slice(0, 60);
  const shortName = (venue?.shortName?.trim() || name.slice(0, 12)).trim();
  const themeColor =
    venue?.themeColorHex && /^#[0-9a-fA-F]{6}$/.test(venue.themeColorHex)
      ? venue.themeColorHex
      : SEVENSTAR_THEME_TOKENS.bgCanvas;

  const svgIconDataUri =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#090D16"/><polygon points="256,72 309,188 436,204 342,292 366,418 256,356 146,418 170,292 76,204 203,188" fill="#F59E0B"/></svg>`
    );

  return JSON.stringify(
    {
      name,
      short_name: shortName,
      description: 'Pay-First Multi-Rail POS, Strict FIFO Station KDS, and Gemini 4 WhatsApp VIP Concierge.',
      start_url: '/?source=pwa',
      scope: '/',
      display: 'standalone',
      orientation: 'any',
      background_color: SEVENSTAR_THEME_TOKENS.bgCanvas,
      theme_color: themeColor,
      icons: [
        { src: svgIconDataUri, sizes: '192x192', type: 'image/svg+xml', purpose: 'any maskable' },
        { src: svgIconDataUri, sizes: '512x512', type: 'image/svg+xml', purpose: 'any maskable' },
      ],
    },
    null,
    2
  );
}

/**
 * Generates printable table & VIP booth QR ordering links strictly bound to the
 * client's own subdomain (`assertValidClientHostname` blocks reserved 7Star HQ domains!).
 */
export function buildPrintableTableQrLinks(params: {
  readonly clientHostname: string;
  readonly tableLabels: readonly string[];
}): ReadonlyArray<{ readonly tableLabel: string; readonly qrTargetUrl: string }> {
  const verifiedHost = assertValidClientHostname(params.clientHostname);
  return params.tableLabels.map((rawLabel) => {
    const clean = rawLabel.trim();
    return {
      tableLabel: clean,
      qrTargetUrl: `https://${verifiedHost}/order?table=${encodeURIComponent(clean)}`,
    };
  });
}
