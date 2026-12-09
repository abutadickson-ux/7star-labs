import { PRODUCT_CATALOG, type PlanTier, type ProductSlug } from '@7star/contracts';

export interface RoiProjectionInput {
  readonly productSlug: ProductSlug;
  readonly planTier: PlanTier;
  readonly monthlyGrossVolumeKes: number;
  readonly currentLeakagePercent: number;
  readonly monthlyWhatsAppInquiries: number;
}

export interface RoiProjectionOutput {
  readonly monthlyRetainerKes: number;
  readonly setupFeeKes: number;
  readonly recoveredLeakageKes: number;
  readonly automatedConversionLiftKes: number;
  readonly netMonthlyGainKes: number;
  readonly paybackDays: number;
}

/**
 * Pure deterministic Pay-First ROI & Leakage Recovery calculator for `7starlabs.com`.
 */
export function computeEnterpriseRoiProjection(input: RoiProjectionInput): RoiProjectionOutput {
  const product = PRODUCT_CATALOG[input.productSlug];
  const monthlyRetainerKes = product.monthlyRetainerByTierKes[input.planTier];
  const setupFeeKes = product.defaultSetupFeeKes;

  const clampedVolume = Math.max(0, Math.min(500_000_000, Math.round(input.monthlyGrossVolumeKes)));
  const clampedLeakagePct = Math.max(0, Math.min(35, input.currentLeakagePercent));
  const clampedInquiries = Math.max(0, Math.min(500_000, Math.round(input.monthlyWhatsAppInquiries)));

  // Pay-First eliminates 92% of unpaid tab walkouts, under-ringing, and fake SMS payment spoofs
  const recoveredLeakageKes = Math.round(clampedVolume * (clampedLeakagePct / 100) * 0.92);
  // 24/7 Gemini 4 sub-second WhatsApp & multi-rail checkout captures incremental bookings
  const automatedConversionLiftKes = Math.round(clampedInquiries * 185);
  const grossBenefitKes = recoveredLeakageKes + automatedConversionLiftKes;
  const netMonthlyGainKes = grossBenefitKes - monthlyRetainerKes;

  const dailyBenefit = Math.max(1, grossBenefitKes / 30);
  const paybackDays = Math.max(1, Math.ceil((setupFeeKes + monthlyRetainerKes) / dailyBenefit));

  return {
    monthlyRetainerKes,
    setupFeeKes,
    recoveredLeakageKes,
    automatedConversionLiftKes,
    netMonthlyGainKes,
    paybackDays,
  };
}
