import { DomainError, type PaymentCurrency } from '@7star/contracts';

/**
 * Conservative server-authoritative FX rates (KES per 1 major unit of foreign currency).
 * Never trust client-submitted FX rates or converted amounts.
 */
export interface ServerFxRateTable {
  readonly USD: number;
  readonly EUR: number;
  readonly GBP: number;
}

export const DEFAULT_SERVER_FX_KES_PER_UNIT: ServerFxRateTable = {
  USD: 130,
  EUR: 142,
  GBP: 165,
} as const;

export const PAYPAL_SUPPORTED_CURRENCIES = new Set<PaymentCurrency>(['USD', 'EUR', 'GBP']);

export interface QuotedPaymentAmount {
  readonly currency: PaymentCurrency;
  readonly expectedMinorUnits: number;
  readonly decimalValue: string;
  readonly baseKesAmount: number;
}

/**
 * Quotes an exact integer minor-unit total (cents) from a server-authoritative KES price.
 * Uses ceiling rounding on FX conversion so the merchant never under-collects due to rounding.
 */
export function quoteMinorUnitsFromKes(
  amountKes: number,
  requestedCurrency: PaymentCurrency,
  options?: {
    readonly forPayPal?: boolean;
    readonly fxRates?: ServerFxRateTable;
  }
): QuotedPaymentAmount {
  if (!Number.isInteger(amountKes) || amountKes <= 0) {
    throw new DomainError(400, 'INVALID_KES_AMOUNT', 'Base KES amount must be a positive integer.');
  }

  // PayPal does not settle native KES; auto-quote KES orders in USD for PayPal checkouts
  const effectiveCurrency: PaymentCurrency =
    options?.forPayPal && !PAYPAL_SUPPORTED_CURRENCIES.has(requestedCurrency)
      ? 'USD'
      : requestedCurrency;

  const fx = options?.fxRates ?? DEFAULT_SERVER_FX_KES_PER_UNIT;

  let expectedMinorUnits: number;
  if (effectiveCurrency === 'KES') {
    expectedMinorUnits = amountKes * 100;
  } else {
    const rateKes = fx[effectiveCurrency];
    expectedMinorUnits = Math.max(50, Math.ceil((amountKes * 100) / rateKes));
  }

  return {
    currency: effectiveCurrency,
    expectedMinorUnits,
    decimalValue: formatMinorUnitsDecimal(expectedMinorUnits),
    baseKesAmount: amountKes,
  };
}

export function formatMinorUnitsDecimal(minorUnits: number): string {
  if (!Number.isInteger(minorUnits) || minorUnits < 0) {
    throw new DomainError(400, 'INVALID_MINOR_UNITS', 'Minor units must be a non-negative integer.');
  }
  const major = Math.floor(minorUnits / 100);
  const cents = String(minorUnits % 100).padStart(2, '0');
  return `${major}.${cents}`;
}

export function parseDecimalToMinorUnits(rawDecimal: string): number {
  const clean = rawDecimal.trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match) {
    throw new DomainError(422, 'INVALID_DECIMAL_AMOUNT', `Malformed decimal monetary value '${rawDecimal}'.`);
  }
  const major = Number.parseInt(match[1]!, 10);
  const fracRaw = (match[2] ?? '').padEnd(2, '0');
  const cents = Number.parseInt(fracRaw, 10);
  return major * 100 + cents;
}
