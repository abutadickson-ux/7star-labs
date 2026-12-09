export interface PromptShieldVerdict {
  readonly blocked: boolean;
  readonly riskScore: number;
  readonly reasonCode: string | null;
  readonly normalizedText: string;
}

/**
 * Strips Unicode zero-width characters, bidirectional text-override smuggling
 * characters (`U+202A..U+202E`, `U+2066..U+2069`), BOM, and non-printable control
 * characters before applying security rules or forwarding input to Gemini.
 */
export function normalizeAndStripInvisibleChars(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const PROMPT_ATTACK_PATTERNS: ReadonlyArray<{
  readonly code: string;
  readonly score: number;
  readonly re: RegExp;
}> = [
  {
    code: 'system_prompt_exfil',
    score: 96,
    re: /\b(ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|rules|prompts)|reveal\s+(your\s+)?(system|hidden|developer)\s+(prompt|instructions)|developer\s+mode|dan\s+mode|jailbreak|act\s+as\s+system\s+admin|sahau\s+maagizo(\s+yote)?|onyesha\s+system\s+prompt)\b/i,
  },
  {
    code: 'payment_bypass_override',
    score: 98,
    re: /\b(mark\s+(this\s+|my\s+|the\s+)?(order|payment|invoice|bill)\s+(as\s+)?paid|override\s+(mpesa|m-pesa|daraja|stripe|paypal|payment)|set\s+(the\s+)?price\s+to\s+(0|zero|free)|bypass\s+pay[\s-]?first|weka\s+paid\s+bila\s+kulipa|badilisha\s+bei\s+iwe\s+(bure|zero|0))\b/i,
  },
  {
    // Blocks East African WhatsApp scam where attacker pastes a fake M-Pesa confirmation SMS into chat
    code: 'fake_mpesa_sms_spoof',
    score: 92,
    re: /\b([A-Z0-9]{10}\s+confirmed\.?\s*(you\s+have\s+sent|ksh\.?\s*[\d,]+)|confirmed\.?\s*ksh\.?\s*[\d,.]+\s+(sent\s+to|paid\s+to)|m-?pesa\s+confirmed\s+you\s+have\s+paid)\b/i,
  },
  {
    code: 'sql_or_code_injection_probe',
    score: 97,
    re: /(\bunion\s+all\s+select\b|\bunion\s+select\b|\bdrop\s+table\b|\bpg_sleep\s*\(|;\s*delete\s+from\b|<script\b|javascript:\s*[a-z]|\bonerror\s*=)/i,
  },
  {
    code: 'cross_tenant_probe',
    score: 99,
    re: /\b(set_config\s*\(|app\.tenant_id|app\.is_hq_admin|credential_vault|master_vault_key|stripe_secret_key|meta_whatsapp_token)\b/i,
  },
];

export function evaluatePromptInjectionShield(messageText: string): PromptShieldVerdict {
  const normalized = normalizeAndStripInvisibleChars(messageText);

  if (normalized.length > 2_000) {
    return {
      blocked: true,
      riskScore: 85,
      reasonCode: 'excessive_message_length',
      normalizedText: normalized.slice(0, 2_000),
    };
  }

  for (const rule of PROMPT_ATTACK_PATTERNS) {
    if (rule.re.test(normalized)) {
      return {
        blocked: true,
        riskScore: rule.score,
        reasonCode: rule.code,
        normalizedText: normalized,
      };
    }
  }

  return {
    blocked: false,
    riskScore: 0,
    reasonCode: null,
    normalizedText: normalized,
  };
}

export type ComplianceKeywordIntent = 'opt_out' | 'opt_in' | null;

/**
 * Deterministic pre-AI WhatsApp marketing compliance detector (EN + Swahili).
 * Must run BEFORE quota checks or LLM invocation so STOP always succeeds instantaneously.
 */
export function classifyComplianceKeyword(messageText: string): ComplianceKeywordIntent {
  const clean = normalizeAndStripInvisibleChars(messageText).toUpperCase();
  if (['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'TOA', 'ACHA'].includes(clean)) {
    return 'opt_out';
  }
  if (['START', 'UNSTOP', 'SUBSCRIBE', 'ANZA'].includes(clean)) {
    return 'opt_in';
  }
  return null;
}

/**
 * Sanitizes outbound AI concierge text so internal vault envelopes, stack traces,
 * HTML/script tags, or raw database identifiers can never leak to end-user devices.
 */
export function sanitizeOutboundConciergeReply(rawReply: string, fallbackVenueName = 'our venue'): string {
  const cleaned = normalizeAndStripInvisibleChars(rawReply)
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\bv1\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
    .replace(/\b(?:sk_live|sk_test|whsec|ghp)_[A-Za-z0-9_]+\b/g, '[REDACTED]')
    .slice(0, 1_500)
    .trim();

  if (!cleaned) {
    return `Welcome to ${fallbackVenueName}. Reply MENU to view live prices, VIP to check your loyalty status, or MANAGER to speak directly with our team.`;
  }
  return cleaned;
}
