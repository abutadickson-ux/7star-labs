import { PLAN_TIER_QUOTAS, PRODUCT_CATALOG, type ProductSlug } from '@7star/contracts';
import { HQ_CONSOLE_MODULES } from './renderConsole.ts';

export * from './renderConsole.ts';
export { HQ_CONSOLE_MODULES };

export function getHqProductProvisioningDefaults(slug: ProductSlug) {
  return {
    product: PRODUCT_CATALOG[slug],
    defaultQuotas: PLAN_TIER_QUOTAS.growth,
  };
}
