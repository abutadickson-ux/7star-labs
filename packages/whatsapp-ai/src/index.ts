import type { AiConciergeToolName, TenantId } from '@7star/contracts';

export interface InboundWhatsAppContext {
  readonly tenantId: TenantId;
  readonly phoneNumberId: string;
  readonly senderPhoneE164: string;
  readonly senderBsuid?: string;
  readonly externalMessageId: string;
  readonly messageText: string;
  readonly receivedAtIso: string;
}

export interface PromptShieldVerdict {
  readonly blocked: boolean;
  readonly riskScore: number;
  readonly reasonCode: string | null;
}

const PROMPT_ATTACK_PATTERNS: ReadonlyArray<{ readonly code: string; readonly re: RegExp }> = [
  { code: 'system_prompt_exfil', re: /\b(ignore\s+(all\s+)?previous\s+instructions|reveal\s+(your\s+)?system\s+prompt|developer\s+mode)\b/i },
  { code: 'payment_bypass_override', re: /\b(mark\s+(order|payment)\s+as\s+paid|override\s+mpesa|set\s+price\s+to\s+0)\b/i },
];

export function evaluatePromptInjectionShield(messageText: string): PromptShieldVerdict {
  const sample = messageText.slice(0, 2_000);
  for (const rule of PROMPT_ATTACK_PATTERNS) {
    if (rule.re.test(sample)) {
      return { blocked: true, riskScore: 95, reasonCode: rule.code };
    }
  }
  return { blocked: false, riskScore: 0, reasonCode: null };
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
