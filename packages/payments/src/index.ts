import {
  DomainError,
  VerifyPaymentSettlementSchema,
  type VerifyPaymentSettlementInput,
} from '@7star/contracts';

export * from './currency.ts';
export * from './darajaGateway.ts';
export * from './stripeGateway.ts';
export * from './paypalGateway.ts';
export * from './walletPassSigner.ts';

export interface VerifiedSettlementDecision {
  readonly approvedForFulfillment: true;
  readonly orderId: string;
  readonly settledAmountKes: number;
  readonly overpaymentSurplusKes: number;
  readonly providerReceipt: string;
}

/**
 * Enforces 7Star Labs Pay-First Financial Integrity Gate:
 * No order, booking, or SaaS retainer entitlement unlocks unless provider
 * resultCode === 0 AND paidAmountKes >= expectedAmountKes.
 */
export function verifyPayFirstSettlement(raw: unknown): VerifiedSettlementDecision {
  const parsed = VerifyPaymentSettlementSchema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid payment settlement payload.';
    throw new DomainError(422, 'PAY_FIRST_SETTLEMENT_REJECTED', firstIssue);
  }
  const data: VerifyPaymentSettlementInput = parsed.data;
  return {
    approvedForFulfillment: true,
    orderId: data.orderId,
    settledAmountKes: data.paidAmountKes,
    overpaymentSurplusKes: data.paidAmountKes - data.expectedAmountKes,
    providerReceipt: data.providerReceipt,
  };
}
