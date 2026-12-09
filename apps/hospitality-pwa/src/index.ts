import type { StaffRole, StationType } from '@7star/contracts';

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

export interface VenueShellConfig {
  readonly tenantSlug: string;
  readonly hostname: string;
  readonly role: StaffRole;
  readonly lockedStation: StationType | null;
}
