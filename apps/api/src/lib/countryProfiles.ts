/**
 * Country profiles for self-serve onboarding across Africa, the Middle East, Europe and North America.
 *
 * IMPORTANT HONESTY NOTES (keep in sync with the public copy):
 *  - Tax rates are DEFAULTS only. The owner must confirm them with their accountant. Rates change.
 *  - `cardRails` lists only gateways we actually have code for. An empty list means "no card gateway
 *    wired for this country yet" and the wizard says so plainly instead of pretending.
 *  - `kenyaPack` modules (statutory payroll, KRA eTIMS, M-Pesa payouts) are Kenya-only.
 *  - Stored money is always an integer in the MINOR unit of the tenant currency
 *    (exponent 0 for KES/XOF, 2 for USD/EUR/GBP...). Existing KES tenants are exponent 0 and unchanged.
 */
export type CountryRegion = 'africa' | 'middle_east' | 'europe' | 'north_america';
export type CardRail = 'stripe' | 'paystack' | 'pesapal';

export interface CountryProfile {
  readonly code: string;
  readonly name: string;
  readonly region: CountryRegion;
  readonly currency: string;
  /** Number of decimals in the currency minor unit (0 or 2 supported). */
  readonly exponent: 0 | 2;
  readonly timezone: string;
  readonly dialCode: string;
  readonly locale: string;
  readonly taxLabel: string;
  readonly taxRateBps: number;
  readonly taxInclusive: boolean;
  readonly cardRails: readonly CardRail[];
  readonly mobileMoney: readonly string[];
  readonly kenyaPack: boolean;
}

function p(x: CountryProfile): CountryProfile {
  return x;
}

const PROFILES: readonly CountryProfile[] = [
  // ---- Africa ----
  p({ code: 'KE', name: 'Kenya', region: 'africa', currency: 'KES', exponent: 0, timezone: 'Africa/Nairobi', dialCode: '254', locale: 'en-KE', taxLabel: 'VAT', taxRateBps: 1600, taxInclusive: true, cardRails: ['paystack', 'pesapal'], mobileMoney: ['mpesa'], kenyaPack: true }),
  p({ code: 'NG', name: 'Nigeria', region: 'africa', currency: 'NGN', exponent: 2, timezone: 'Africa/Lagos', dialCode: '234', locale: 'en-NG', taxLabel: 'VAT', taxRateBps: 750, taxInclusive: true, cardRails: ['paystack'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'GH', name: 'Ghana', region: 'africa', currency: 'GHS', exponent: 2, timezone: 'Africa/Accra', dialCode: '233', locale: 'en-GH', taxLabel: 'VAT', taxRateBps: 1500, taxInclusive: true, cardRails: ['paystack'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'ZA', name: 'South Africa', region: 'africa', currency: 'ZAR', exponent: 2, timezone: 'Africa/Johannesburg', dialCode: '27', locale: 'en-ZA', taxLabel: 'VAT', taxRateBps: 1500, taxInclusive: true, cardRails: ['paystack'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'TZ', name: 'Tanzania', region: 'africa', currency: 'TZS', exponent: 0, timezone: 'Africa/Dar_es_Salaam', dialCode: '255', locale: 'en-TZ', taxLabel: 'VAT', taxRateBps: 1800, taxInclusive: true, cardRails: ['pesapal'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'UG', name: 'Uganda', region: 'africa', currency: 'UGX', exponent: 0, timezone: 'Africa/Kampala', dialCode: '256', locale: 'en-UG', taxLabel: 'VAT', taxRateBps: 1800, taxInclusive: true, cardRails: ['pesapal'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'RW', name: 'Rwanda', region: 'africa', currency: 'RWF', exponent: 0, timezone: 'Africa/Kigali', dialCode: '250', locale: 'en-RW', taxLabel: 'VAT', taxRateBps: 1800, taxInclusive: true, cardRails: ['pesapal'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'EG', name: 'Egypt', region: 'africa', currency: 'EGP', exponent: 2, timezone: 'Africa/Cairo', dialCode: '20', locale: 'en-EG', taxLabel: 'VAT', taxRateBps: 1400, taxInclusive: true, cardRails: [], mobileMoney: [], kenyaPack: false }),
  p({ code: 'MA', name: 'Morocco', region: 'africa', currency: 'MAD', exponent: 2, timezone: 'Africa/Casablanca', dialCode: '212', locale: 'fr-MA', taxLabel: 'TVA', taxRateBps: 2000, taxInclusive: true, cardRails: [], mobileMoney: [], kenyaPack: false }),
  // ---- Middle East ----
  p({ code: 'AE', name: 'United Arab Emirates', region: 'middle_east', currency: 'AED', exponent: 2, timezone: 'Asia/Dubai', dialCode: '971', locale: 'en-AE', taxLabel: 'VAT', taxRateBps: 500, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'SA', name: 'Saudi Arabia', region: 'middle_east', currency: 'SAR', exponent: 2, timezone: 'Asia/Riyadh', dialCode: '966', locale: 'en-SA', taxLabel: 'VAT', taxRateBps: 1500, taxInclusive: true, cardRails: [], mobileMoney: [], kenyaPack: false }),
  p({ code: 'QA', name: 'Qatar', region: 'middle_east', currency: 'QAR', exponent: 2, timezone: 'Asia/Qatar', dialCode: '974', locale: 'en-QA', taxLabel: 'Tax', taxRateBps: 0, taxInclusive: true, cardRails: [], mobileMoney: [], kenyaPack: false }),
  p({ code: 'TR', name: 'Türkiye', region: 'middle_east', currency: 'TRY', exponent: 2, timezone: 'Europe/Istanbul', dialCode: '90', locale: 'en-TR', taxLabel: 'KDV', taxRateBps: 2000, taxInclusive: true, cardRails: [], mobileMoney: [], kenyaPack: false }),
  // ---- Europe ----
  p({ code: 'GB', name: 'United Kingdom', region: 'europe', currency: 'GBP', exponent: 2, timezone: 'Europe/London', dialCode: '44', locale: 'en-GB', taxLabel: 'VAT', taxRateBps: 2000, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'IE', name: 'Ireland', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Dublin', dialCode: '353', locale: 'en-IE', taxLabel: 'VAT', taxRateBps: 2300, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'DE', name: 'Germany', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Berlin', dialCode: '49', locale: 'de-DE', taxLabel: 'MwSt', taxRateBps: 1900, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'FR', name: 'France', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Paris', dialCode: '33', locale: 'fr-FR', taxLabel: 'TVA', taxRateBps: 2000, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'ES', name: 'Spain', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Madrid', dialCode: '34', locale: 'es-ES', taxLabel: 'IVA', taxRateBps: 2100, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'IT', name: 'Italy', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Rome', dialCode: '39', locale: 'it-IT', taxLabel: 'IVA', taxRateBps: 2200, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'NL', name: 'Netherlands', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Amsterdam', dialCode: '31', locale: 'nl-NL', taxLabel: 'BTW', taxRateBps: 2100, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'PT', name: 'Portugal', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Lisbon', dialCode: '351', locale: 'pt-PT', taxLabel: 'IVA', taxRateBps: 2300, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'BE', name: 'Belgium', region: 'europe', currency: 'EUR', exponent: 2, timezone: 'Europe/Brussels', dialCode: '32', locale: 'nl-BE', taxLabel: 'VAT', taxRateBps: 2100, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'SE', name: 'Sweden', region: 'europe', currency: 'SEK', exponent: 2, timezone: 'Europe/Stockholm', dialCode: '46', locale: 'sv-SE', taxLabel: 'Moms', taxRateBps: 2500, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'PL', name: 'Poland', region: 'europe', currency: 'PLN', exponent: 2, timezone: 'Europe/Warsaw', dialCode: '48', locale: 'pl-PL', taxLabel: 'VAT', taxRateBps: 2300, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  // ---- North America ----
  p({ code: 'US', name: 'United States', region: 'north_america', currency: 'USD', exponent: 2, timezone: 'America/New_York', dialCode: '1', locale: 'en-US', taxLabel: 'Sales tax', taxRateBps: 0, taxInclusive: false, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'CA', name: 'Canada', region: 'north_america', currency: 'CAD', exponent: 2, timezone: 'America/Toronto', dialCode: '1', locale: 'en-CA', taxLabel: 'GST/HST', taxRateBps: 500, taxInclusive: false, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
  p({ code: 'MX', name: 'Mexico', region: 'north_america', currency: 'MXN', exponent: 2, timezone: 'America/Mexico_City', dialCode: '52', locale: 'es-MX', taxLabel: 'IVA', taxRateBps: 1600, taxInclusive: true, cardRails: ['stripe'], mobileMoney: [], kenyaPack: false }),
];

const BY_CODE = new Map<string, CountryProfile>(PROFILES.map((c) => [c.code, c]));

export function listCountryProfiles(): readonly CountryProfile[] {
  return PROFILES;
}

export function getCountryProfile(code: string | null | undefined): CountryProfile | null {
  if (!code) return null;
  return BY_CODE.get(code.trim().toUpperCase()) ?? null;
}

/** Money settings stored on / read from a tenant row. */
export interface TenantMoneyConfig {
  readonly currency: string;
  readonly exponent: number;
  readonly locale: string;
}

export const LEGACY_KENYA_MONEY: TenantMoneyConfig = { currency: 'KES', exponent: 0, locale: 'en-KE' };

export function moneyConfigFromTenant(t: {
  currency?: string | null;
  money_exponent?: number | null;
  locale?: string | null;
}): TenantMoneyConfig {
  const currency = (t.currency ?? 'KES').toUpperCase();
  const exponent = typeof t.money_exponent === 'number' && t.money_exponent >= 0 && t.money_exponent <= 3 ? t.money_exponent : 0;
  return { currency, exponent, locale: t.locale || 'en-KE' };
}

/** Format an integer amount (minor units) for customer-facing text. Kenyan tenants keep the legacy "KES 1,234" look. */
export function formatMoneyMinor(amountMinor: number, cfg: TenantMoneyConfig): string {
  const major = amountMinor / Math.pow(10, cfg.exponent);
  if (cfg.currency === 'KES' && cfg.exponent === 0) {
    return `KES ${Math.round(amountMinor).toLocaleString('en-KE')}`;
  }
  try {
    return new Intl.NumberFormat(cfg.locale, {
      style: 'currency',
      currency: cfg.currency,
      minimumFractionDigits: cfg.exponent,
      maximumFractionDigits: cfg.exponent,
    }).format(major);
  } catch {
    return `${cfg.currency} ${major.toFixed(cfg.exponent)}`;
  }
}

/** Convert a decimal string/number typed by a person (e.g. "4.99") to integer minor units. */
export function parseMajorToMinor(input: string | number, exponent: number): number {
  const n = typeof input === 'number' ? input : Number(String(input).replace(/[^0-9.\-]/g, ''));
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * Math.pow(10, exponent));
}

/** Server-priced order totals. Tax-inclusive: total = subtotal. Tax-exclusive: total = subtotal + tax. */
export function computeOrderTotals(
  subtotalMinor: number,
  tax: { rateBps: number; inclusive: boolean }
): { subtotalMinor: number; taxMinor: number; totalMinor: number } {
  if (tax.rateBps <= 0) return { subtotalMinor, taxMinor: 0, totalMinor: subtotalMinor };
  if (tax.inclusive) {
    const taxMinor = subtotalMinor - Math.round((subtotalMinor * 10_000) / (10_000 + tax.rateBps));
    return { subtotalMinor, taxMinor, totalMinor: subtotalMinor };
  }
  const taxMinor = Math.round((subtotalMinor * tax.rateBps) / 10_000);
  return { subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor };
}
