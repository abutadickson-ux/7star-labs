export interface WorkersAiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface ServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface AppEnv {
  DB: D1Database;
  RATE_LIMIT_KV: KVNamespace;
  DR_BACKUP_KV?: KVNamespace;
  AI?: WorkersAiBinding;
  STUDIO_MAILER?: ServiceFetcher;
  ENVIRONMENT: string;
  ALLOWED_ORIGINS: string;
  ACCESS_TOKEN_TTL_SECONDS: string;
  REFRESH_TOKEN_TTL_SECONDS: string;
  JWT_SIGNING_SECRET: string;
  INTERNAL_WEBHOOK_SECRET?: string;
  PLATFORM_SYNC_TOKEN?: string;
  OPS_TELEMETRY_TOKEN?: string;
  TENANT_VAULT_KEY?: string;
  OUTBOX_WEBHOOK_URL?: string;
  WHATSAPP_UPSTREAM_URL?: string;
  WHATSAPP_TENANT_RPM?: string;
  PLATFORM_API_ORIGIN?: string;
  PLATFORM_BASE_DOMAIN?: string;
  DARAJA_ENV?: 'production';
  DARAJA_CONSUMER_KEY?: string;
  DARAJA_CONSUMER_SECRET?: string;
  DARAJA_PASSKEY?: string;
  // Phase 4: Native Google Wallet RS256 Pass Signing
  GOOGLE_WALLET_ISSUER_ID?: string;
  GOOGLE_WALLET_CLIENT_EMAIL?: string;
  GOOGLE_WALLET_PRIVATE_KEY?: string;
  // Phase 4: Automated Cloudflare Client-Subdomain Provisioning
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_ZONE_ID?: string;
  CLOUDFLARE_WORKER_SERVICE?: string;
  // Phase 5: Direct Meta WhatsApp Cloud API (Zero-Markup Human Reply & VIP Broadcasts)
  META_WHATSAPP_TOKEN?: string;
  META_APP_SECRET?: string;
  META_GRAPH_VERSION?: string;
  // Phase 6: Native VAPID Web Push Lockscreen Alerts (RFC 8291 + RFC 8292)
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  // Phase 7: Sovereign Agency Revenue Funnel (7starlabs.com & /pilot/ on Cloudflare Edge)
  AGENCY_EXECUTIVE_PIN?: string;
  AGENCY_MPESA_SHORTCODE?: string;
  AGENCY_MPESA_PARTY_B?: string;
  AGENCY_MPESA_TRANSACTION_TYPE?: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline';
  AGENCY_MPESA_WEBHOOK_SECRET?: string;
  AGENCY_NOTIFY_WEBHOOK_URL?: string;
  // Phase 14: Multi-Rail Visa / Mastercard / Apple Pay Checkout Fallbacks (Paystack KES & Pesapal v3)
  PAYSTACK_PUBLIC_KEY?: string;
  PAYSTACK_SECRET_KEY?: string;
  PESAPAL_ENV?: 'sandbox' | 'production';
  PESAPAL_CONSUMER_KEY?: string;
  PESAPAL_CONSUMER_SECRET?: string;
  PESAPAL_IPN_ID?: string;
  // Phase 16: Owner-Approved 1-Tap M-Pesa B2C Payouts (Salaries & Suppliers)
  DARAJA_B2C_SHORTCODE?: string;
  DARAJA_B2C_INITIATOR_NAME?: string;
  DARAJA_B2C_SECURITY_CREDENTIAL?: string;
  DARAJA_B2C_RESULT_URL?: string;
  // Phase 19 (A3): Transactional Email OTP Transport (Resend)
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  // Phase 24: Off-Host Empire Dead-Man's Switch Alert Rails
  WATCHDOG_WHATSAPP_PHONE_ID?: string;
  STUDIO_MAILER_URL?: string;
  STUDIO_MAILER_TOKEN?: string;
  FOUNDER_ALERT_EMAIL?: string;
}
