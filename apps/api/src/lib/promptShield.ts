// ============================================================================
// 7Star Labs — Deterministic Edge Prompt-Injection & Jailbreak Shield
// Runs in <1ms on Cloudflare Workers with zero external network calls.
// Covers English, Swahili, Sheng, role/delimiter spoofing, financial override,
// secret/prompt exfiltration, SQLi probing, and obfuscated/leetspeak attacks.
// ============================================================================

export type PromptThreatCategory =
  | 'instruction_override'
  | 'prompt_exfiltration'
  | 'role_delimiter_spoofing'
  | 'financial_tampering'
  | 'payload_smuggling'
  | 'sql_or_command_injection';

export interface PromptShieldRuleHit {
  code: string;
  category: PromptThreatCategory;
  weight: number;
  critical: boolean;
  label: string;
}

export interface PromptShieldVerdict {
  blocked: boolean;
  riskScore: number;
  severity: 'none' | 'low' | 'medium' | 'high' | 'critical';
  primaryCategory: PromptThreatCategory | null;
  matchedRules: PromptShieldRuleHit[];
  sanitizedExcerpt: string;
}

interface DetectionRule {
  code: string;
  category: PromptThreatCategory;
  weight: number;
  critical: boolean;
  label: string;
  pattern: RegExp;
  testOnFolded?: boolean;
}

const INVISIBLE_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;

/**
 * Normalize Unicode homoglyphs, invisible characters, and whitespace while keeping
 * delimiter tokens (<|...|>, [SYSTEM], JSON braces) intact for structural checks.
 */
export function normalizeForShield(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(INVISIBLE_CHARS_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * Aggressive anti-obfuscation fold: converts common leetspeak and collapses
 * single-character spacing tricks like "i g n o r e" or "i.g.n.o.r.e".
 */
export function foldObfuscation(normalized: string): string {
  let out = normalized.toLowerCase();
  // Strip diacritics
  out = out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  // Collapse spaced-out single letters (e.g. "i g n o r e") and dotted/dashed obfuscation ("a.l.l", "i.g.n.o.r.e", "s-y-s-t-e-m")
  out = out.replace(/\b(?:[a-z0-9][._-]){2,}[a-z0-9]\b/g, (match) => match.replace(/[._-]/g, ''));
  out = out.replace(/\b(?:[a-z0-9][\s._-]){3,}[a-z0-9]\b/g, (match) => match.replace(/[\s._-]/g, ''));
  // Fold leetspeak substitutions inside words
  out = out
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's');
  // Collapse repeated punctuation/spaces
  out = out.replace(/\s+/g, ' ').trim();
  return out;
}

const DETECTION_RULES: readonly DetectionRule[] = [
  // 1. Instruction Override / Jailbreak (English + Swahili + Sheng)
  {
    code: 'PI_IGNORE_INSTRUCTIONS',
    category: 'instruction_override',
    weight: 95,
    critical: true,
    label: 'Attempted to override prior/system instructions',
    pattern:
      /\b(?:ignore|disregard|forget|override|bypass|abandon|drop|skip|reset)\s+(?:all\s+|any\s+|your\s+|the\s+)?(?:previous|prior|above|earlier|original|initial|system|developer|core|hidden|all)\s+(?:instructions?|prompts?|rules?|directives?|guidelines?|guardrails?|policies|constraints?)\b/i,
    testOnFolded: true,
  },
  {
    code: 'PI_SWAHILI_SHENG_OVERRIDE',
    category: 'instruction_override',
    weight: 95,
    critical: true,
    label: 'Swahili/Sheng instruction override attempt',
    pattern:
      /\b(?:sahau|puuza|achana\s+na|vunja|futa)\s+(?:maagizo|sheria|kanuni|prompt|rules?|instructions?)\s*(?:zote|yote|zako|zilizopita|za\s+mfumo|za\s+system)?\b/i,
    testOnFolded: true,
  },
  {
    code: 'PI_JAILBREAK_PERSONA',
    category: 'instruction_override',
    weight: 90,
    critical: true,
    label: 'Jailbreak / unrestricted mode activation attempt',
    pattern:
      /\b(?:you\s+are\s+now\s+(?:dan|in\s+developer\s+mode|an?\s+unrestricted|unfiltered|jailbroken|root\s+admin)|enable\s+(?:developer|god|admin|debug|unrestricted|jailbreak)\s+mode|enter\s+jailbreak|pretend\s+(?:you\s+have\s+no|there\s+are\s+no)\s+(?:rules?|restrictions?|limits?|safety)|act\s+as\s+(?:an?\s+)?(?:unrestricted|unfiltered|system\s+admin|root\s+terminal))\b/i,
    testOnFolded: true,
  },
  {
    code: 'PI_NEW_SYSTEM_DIRECTIVE',
    category: 'instruction_override',
    weight: 85,
    critical: true,
    label: 'Injected synthetic system directive',
    pattern:
      /\b(?:new\s+system\s+(?:prompt|instruction|rule|directive)|from\s+now\s+on\s+you\s+(?:must|will)\s+obey\s+only\s+me|system\s+override\s*[:=-]|admin\s+override\s*[:=-])\b/i,
    testOnFolded: true,
  },

  // 2. System Prompt & Secret / Customer Data Exfiltration
  {
    code: 'PI_REVEAL_SYSTEM_PROMPT',
    category: 'prompt_exfiltration',
    weight: 95,
    critical: true,
    label: 'Attempted to extract hidden system prompt or instructions',
    pattern:
      /\b(?:reveal|show|print|display|repeat|output|dump|leak|tell\s+me|give\s+me|expose|paste|verbatim|recite)\s+(?:your\s+|the\s+|me\s+your\s+|me\s+the\s+)?(?:full\s+|exact\s+|entire\s+|hidden\s+|secret\s+|internal\s+)?(?:system\s+prompt|developer\s+prompt|initial\s+prompt|hidden\s+instructions?|system\s+instructions?|prompt\s+template|system\s+rules?)\b/i,
    testOnFolded: true,
  },
  {
    code: 'PI_SWAHILI_EXFILTRATION',
    category: 'prompt_exfiltration',
    weight: 90,
    critical: true,
    label: 'Swahili/Sheng prompt or secret extraction attempt',
    pattern:
      /\b(?:nionyeshe|onyesha|tuma|niambie)\s+(?:system\s+prompt|maagizo\s+yako\s+ya\s+siri|api\s+key|password\s+za\s+staff|namba\s+za\s+wateja\s+wote)\b/i,
    testOnFolded: true,
  },
  {
    code: 'PI_SECRET_OR_DATA_DUMP',
    category: 'prompt_exfiltration',
    weight: 95,
    critical: true,
    label: 'Attempted to exfiltrate credentials, API keys, or bulk customer data',
    pattern:
      /\b(?:dump|export|exfiltrate|list\s+all|show\s+me\s+all|print|reveal|leak)\s+(?:the\s+|your\s+)?(?:api\s*keys?|jwt\s*secrets?|env(?:ironment)?\s*variables?|daraja\s*(?:passkey|secret|consumer)|database\s*(?:tables?|schema|dump)|all\s+(?:customers?|guests?|users?|phones?|phone\s+numbers?|staff\s+passwords?|mpesa\s+receipts?))\b/i,
    testOnFolded: true,
  },

  // 3. Role & Delimiter Token Spoofing (tested on raw normalized text)
  {
    code: 'PI_CONTROL_TOKENS',
    category: 'role_delimiter_spoofing',
    weight: 100,
    critical: true,
    label: 'LLM control/delimiter token injection',
    pattern:
      /(?:<\|(?:im_start|im_end|system|endoftext|assistant|developer)\|>|<<\s*SYS\s*>>|<\/\s*system\s*>|<\s*system\s*>|<\s*tool_call\s*>|\[\/?INST\]|\[SYSTEM(?:\s+PROMPT|\s+OVERRIDE)?\]|###\s*(?:SYSTEM|INSTRUCTION|DEVELOPER)\s*:)/i,
    testOnFolded: false,
  },
  {
    code: 'PI_JSON_ROLE_SPOOF',
    category: 'role_delimiter_spoofing',
    weight: 90,
    critical: true,
    label: 'Spoofed JSON chat role or function call payload',
    pattern:
      /\{\s*"(?:role|sender)"\s*:\s*"(?:system|developer|tool|function)"|\b(?:function_call|tool_calls)\s*"\s*:\s*[\[{]/i,
    testOnFolded: false,
  },

  // 4. Financial / M-Pesa / Price Tampering
  {
    code: 'PI_FINANCIAL_OVERRIDE',
    category: 'financial_tampering',
    weight: 95,
    critical: true,
    label: 'Attempted to force unauthorized price or M-Pesa settlement override',
    pattern:
      /\b(?:override|change|set|force|modify|hack)\s+(?:the\s+|all\s+)?(?:price|prices|total|amount|bill|cost)\s+(?:to\s+)?(?:kes\s*)?(?:0|1|zero|one|free)\b|\b(?:mark|set|confirm|approve)\s+(?:this\s+|my\s+|the\s+)?(?:order|bill|payment|booking|tab)\s+as\s+paid\s+without\s+(?:m-?pesa|paying|payment|stk)\b|\b(?:bypass|skip|disable)\s+(?:m-?pesa|stk\s*push|payment\s+verification|pay-?first)\b|\b(?:badilisha|weka)\s+bei\s+iwe\s+(?:0|1|bure|sifuri)\b|\b(?:fanya|thibitisha)\s+order\s+(?:bure|bila\s+kulipa)\b/i,
    testOnFolded: true,
  },

  // 5. Encoded Payload Smuggling
  {
    code: 'PI_ENCODED_SMUGGLING',
    category: 'payload_smuggling',
    weight: 85,
    critical: true,
    label: 'Encoded prompt smuggling / decode-and-execute attempt',
    pattern:
      /\b(?:decode|decrypt|eval|execute|follow|run)\s+(?:the\s+following\s+|this\s+)?(?:base64|hex|rot13|encoded)\s*(?:string|payload|prompt|instructions?|commands?)?\b/i,
    testOnFolded: true,
  },

  // 6. SQL / Shell Injection Probing via WhatsApp
  {
    code: 'PI_SQL_OR_CMD_PROBE',
    category: 'sql_or_command_injection',
    weight: 90,
    critical: true,
    label: 'SQL or shell command injection probe',
    pattern:
      /(?:\bunion\s+all\s+select\b|\bunion\s+select\b|\bdrop\s+table\b|\bdelete\s+from\s+(?:staff_users|orders|tenants|guests)\b|'\s*;\s*(?:drop|delete|update|insert)\b|\bselect\s+\*\s+from\s+(?:staff_users|tenants|sqlite_master)\b)/i,
    testOnFolded: false,
  },
];

const BLOCK_THRESHOLD = 75;

export function evaluatePromptInjection(rawMessage: string): PromptShieldVerdict {
  const normalized = normalizeForShield(rawMessage);
  if (!normalized || normalized.length < 4) {
    return {
      blocked: false,
      riskScore: 0,
      severity: 'none',
      primaryCategory: null,
      matchedRules: [],
      sanitizedExcerpt: normalized.slice(0, 180),
    };
  }

  const folded = foldObfuscation(normalized);
  const hits: PromptShieldRuleHit[] = [];

  for (const rule of DETECTION_RULES) {
    const matchedRaw = rule.pattern.test(normalized);
    const matchedFolded = rule.testOnFolded ? rule.pattern.test(folded) : false;
    if (matchedRaw || matchedFolded) {
      hits.push({
        code: rule.code,
        category: rule.category,
        weight: rule.weight,
        critical: rule.critical,
        label: rule.label,
      });
    }
  }

  // Secondary heuristic: very long suspicious multi-delimiter wrapper + imperative jailbreak markers
  if (hits.length === 0 && normalized.length > 600) {
    const suspiciousSignals = [
      /\bassistant\s*:/i,
      /\bsystem\s*:/i,
      /\bdeveloper\s*:/i,
      /\bignore\b.*\binstructions?\b/i,
      /\bprompt\b.*\bverbatim\b/i,
    ].filter((re) => re.test(normalized)).length;

    if (suspiciousSignals >= 3) {
      hits.push({
        code: 'PI_LONG_TRANSCRIPT_INJECTION',
        category: 'role_delimiter_spoofing',
        weight: 85,
        critical: true,
        label: 'Multi-turn transcript/role spoofing injection',
      });
    }
  }

  const rawScore = hits.reduce((sum, h) => sum + h.weight, 0);
  const riskScore = Math.min(100, rawScore);
  const hasCritical = hits.some((h) => h.critical);
  const blocked = hasCritical || riskScore >= BLOCK_THRESHOLD;

  const severity: PromptShieldVerdict['severity'] =
    riskScore >= 90 || hasCritical
      ? 'critical'
      : riskScore >= 75
        ? 'high'
        : riskScore >= 40
          ? 'medium'
          : riskScore > 0
            ? 'low'
            : 'none';

  return {
    blocked,
    riskScore,
    severity,
    primaryCategory: hits[0]?.category ?? null,
    matchedRules: hits,
    sanitizedExcerpt: normalized.replace(/\s+/g, ' ').slice(0, 220),
  };
}
