import { PRODUCT_CATALOG, type ProductDefinition } from '@7star/contracts';

export * from './roiCalculator.ts';
export * from './renderPage.ts';

export interface HqPublicLandingModel {
  readonly companyName: '7Star Labs';
  readonly primaryDomain: '7starlabs.com';
  readonly products: readonly ProductDefinition[];
}

export function getHqPublicLandingModel(): HqPublicLandingModel {
  return {
    companyName: '7Star Labs',
    primaryDomain: '7starlabs.com',
    products: Object.values(PRODUCT_CATALOG),
  };
}
