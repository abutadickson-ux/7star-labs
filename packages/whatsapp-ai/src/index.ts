import type { AiConciergeToolName, TenantId } from '@7star/contracts';

export * from './securityShield.ts';
export * from './edgeAttestation.ts';
export * from './metaGraphClient.ts';
export * from './geminiConciergeEngine.ts';

export interface InboundWhatsAppContext {
  readonly tenantId: TenantId;
  readonly phoneNumberId: string;
  readonly senderPhoneE164: string;
  readonly senderBsuid?: string | undefined;
  readonly externalMessageId: string;
  readonly messageText: string;
  readonly receivedAtIso: string;
}

export interface RegisteredConciergeTool {
  readonly name: AiConciergeToolName;
  readonly requiresPayFirstGate: boolean;
}

export const DEFAULT_HOSPITALITY_CONCIERGE_TOOLS: readonly RegisteredConciergeTool[] = [
  { name: 'browse_menu', requiresPayFirstGate: false },
  { name: 'create_pay_first_stk_order', requiresPayFirstGate: true },
  { name: 'check_order_payment_status', requiresPayFirstGate: false },
  { name: 'reserve_vip_booth', requiresPayFirstGate: false },
  { name: 'lookup_guest_vip_tier', requiresPayFirstGate: false },
  { name: 'escalate_to_human_manager', requiresPayFirstGate: false },
] as const;
