import { PLAN_TIER_QUOTAS, PRODUCT_CATALOG, type ProductSlug } from '@7star/contracts';

export const HQ_CONSOLE_MODULES = [
  'founder_overview_mrr',
  'crm_leads_and_pilots',
  'client_subscriptions_and_retainers',
  'multi_product_tenant_provisioning',
  'credential_vault_and_quotas',
  'dr_and_cluster_telemetry',
] as const;

export function getHqProductProvisioningDefaults(slug: ProductSlug) {
  return {
    product: PRODUCT_CATALOG[slug],
    defaultQuotas: PLAN_TIER_QUOTAS.growth,
  };
}
