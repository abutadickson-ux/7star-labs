import type {
  GoogleWalletServiceAccount,
  PayPalCredentials,
  ServerFxRateTable,
} from '@7star/payments';

export interface DefaultDarajaRailConfig {
  readonly environment: 'sandbox' | 'production';
  readonly consumerKey: string;
  readonly consumerSecret: string;
  readonly shortcode: string;
  readonly passkey: string;
  readonly transactionType?: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline' | undefined;
}

export interface DefaultStripeRailConfig {
  readonly secretKey: string;
  readonly webhookSecret: string;
}

export interface PlatformPaymentRailsConfig {
  readonly publicApiBaseUrl?: string | undefined;
  readonly publicAppBaseUrl?: string | undefined;
  readonly daraja?: DefaultDarajaRailConfig | undefined;
  readonly stripe?: DefaultStripeRailConfig | undefined;
  readonly paypal?: PayPalCredentials | undefined;
  readonly googleWalletServiceAccount?: GoogleWalletServiceAccount | undefined;
  readonly fxRates?: ServerFxRateTable | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}
