import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { evaluatePromptInjection } from '../lib/promptShield.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import type { RequestMeta } from './authService.ts';
import { getPublicVenueBundle, type PublicTenantRow } from './domainService.ts';

export interface PublicConciergeAction {
  label: string;
  message?: string;
  href?: string;
}

export interface PublicConciergeReply {
  reply: string;
  intent: string;
  blocked: boolean;
  quickActions: PublicConciergeAction[];
  venue: {
    slug: string;
    businessName: string;
    location: string;
    kitchenOpen: boolean;
    clientOrigin: string;
  };
  timestamp: string;
}

export interface EdgeConciergeAnswer extends PublicConciergeReply {
  canResolveOnEdge: boolean;
}

const EDGE_RESOLVABLE_INTENTS = new Set([
  'menu_search',
  'vip_reservations',
  'vip_loyalty',
  'venue_info',
  'menu_overview',
  'greeting',
]);

// Transactional requests (orders, M-Pesa STK, split bills, actual booth bookings, staff calls)
// must stay queued for full n8n execution rather than being marked resolved on Edge.
const EDGE_ACTION_REQUEST_PATTERN =
  /\b(order|buy|bring|send\s+(?:me\s+)?(?:an?\s+)?stk|pay\s+now|mpesa|m-pesa|stk|split|changa|waiter|call\s+staff|bill\s+me|receipt|check\s*in|cancel|book\s+me|reserve\s+(?:a\s+)?(?:booth|table)\s+(?:for|at|tonight|tomorrow|\d)|i\s+want\s+\d+|give\s+me\s+\d+|nipe\s+\d+|nataka\s+\d+|leta\s+)\b/i;

function formatKes(amount: number): string {
  return `KES ${Number(amount || 0).toLocaleString('en-KE')}`;
}

function normalizeQueryTokens(text: string): string[] {
  const stop = new Set([
    'a', 'an', 'the', 'is', 'are', 'do', 'you', 'have', 'any', 'how', 'much', 'for', 'of', 'to', 'in', 'on',
    'at', 'me', 'my', 'i', 'want', 'need', 'can', 'get', 'show', 'give', 'please', 'pls', 'price', 'prices',
    'cost', 'bei', 'gani', 'iko', 'na', 'ya', 'wa', 'za', 'kuna', 'nipe', 'nataka', 'what', 'which', 'some',
  ]);
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !stop.has(w));
}

export async function generateEdgeConciergeAnswer(
  env: AppEnv,
  tenant: PublicTenantRow,
  input: {
    message: string;
    tableLabel?: string;
    guestName?: string;
    channel?: 'web' | 'whatsapp';
  },
  meta?: RequestMeta
): Promise<EdgeConciergeAnswer> {
  const nowIso = new Date().toISOString();
  const channel = input.channel ?? 'web';
  const bundle = await getPublicVenueBundle(env, tenant);
  const { venue, menu, zones } = bundle;
  const whatsappUrl = tenant.slug === 'the_tribe_lounge' ? 'https://wa.me/254732609644' : '';

  const defaultActions: PublicConciergeAction[] = [
    { label: 'Full Menu & Prices', message: 'Show me the menu and prices' },
    { label: 'Bottles & Drinks', message: 'Show me bottles and drinks' },
    { label: 'VIP Booths', message: 'Show VIP booths and how to reserve' },
    { label: 'Reserve Booth', href: '/reserve' },
    { label: 'Claim VIP Pass', href: '/join' },
  ];

  const venuePayload = {
    slug: venue.slug,
    businessName: venue.businessName,
    location: venue.location,
    kitchenOpen: venue.kitchenOpen,
    clientOrigin: venue.clientOrigin,
  };

  // Deterministic Edge Prompt-Injection & Jailbreak Shield
  const verdict = evaluatePromptInjection(input.message);
  if (verdict.blocked) {
    logEvent('warn', 'public_web_agent_prompt_shield_blocked', {
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      channel,
      ipHash: meta?.ipHash ?? 'edge',
      requestId: meta?.requestId ?? 'edge',
      riskScore: verdict.riskScore,
      category: verdict.primaryCategory,
      rules: verdict.matchedRules.map((r) => r.code),
    });

    return {
      reply:
        `For security, I cannot process that request. I am ${venue.businessName}'s official AI Concierge — ` +
        `ask me for live server-verified menu prices, bottle packages, VIP booth bookings, or M-Pesa Pay-First table ordering.`,
      intent: 'security_blocked',
      blocked: true,
      canResolveOnEdge: false,
      quickActions: defaultActions.slice(0, 4),
      venue: venuePayload,
      timestamp: nowIso,
    };
  }

  const text = input.message.trim();
  const lower = text.toLowerCase();
  const tableNote = input.tableLabel ? ` (Table ${input.tableLabel})` : '';
  const firstName = input.guestName ? input.guestName.trim().split(/\s+/)[0] : '';
  const hasActionIntent = EDGE_ACTION_REQUEST_PATTERN.test(text);

  const finalize = (intent: string, reply: string, quickActions: PublicConciergeAction[]): EdgeConciergeAnswer => ({
    reply,
    intent,
    blocked: false,
    canResolveOnEdge: !hasActionIntent && EDGE_RESOLVABLE_INTENTS.has(intent),
    quickActions,
    venue: venuePayload,
    timestamp: nowIso,
  });

  // Direct Item / Category / Price Lookup grounded strictly in live D1 menu
  const tokens = normalizeQueryTokens(text);
  const scoredItems = menu
    .map((item) => {
      const hay = `${item.name} ${item.category} ${item.sku} ${item.station}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (item.name.toLowerCase().includes(tok)) score += 4;
        else if (item.category.toLowerCase().includes(tok)) score += 3;
        else if (hay.includes(tok)) score += 2;
      }
      // Friendly hospitality synonyms
      if (/\b(bottle|bottles|spirit|spirits|whisky|whiskey|vodka|gin|cognac|champagne|liquor|drink|drinks)\b/i.test(lower) && item.station === 'bar') {
        score += 1;
      }
      if (/\b(food|eat|hungry|grill|platter|nyama|chicken|wings|chips|fries|kitchen|meal|biting|bitings)\b/i.test(lower) && item.station === 'kitchen') {
        score += 2;
      }
      return { item, score };
    })
    .filter((entry) => entry.score >= 2)
    .sort((a, b) => b.score - a.score || a.item.price_kes - b.item.price_kes);

  // VIP Booths & Reservations Intent
  if (/\b(vip|booth|booths|reserve|reservation|book|booking|section|seating|birthday|party|table\s+for)\b/i.test(lower)) {
    const zoneLines = zones.length
      ? zones
          .map((z) => {
            const tables = String(z.tables_csv || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            return `• ${z.name} — up to ${z.capacity} guests${tables.length ? ` (${tables.slice(0, 5).join(', ')})` : ''}`;
          })
          .join('\n')
      : '• Main Lounge & VIP Booths available tonight.';

    const reserveCta =
      channel === 'whatsapp'
        ? `Book directly here: ${venue.clientOrigin}/reserve (instant cryptographic VIP Door Pass upon confirmation).`
        : `Once our host desk confirms your booking, you receive an instant cryptographic single-use VIP Door Pass for fast-track entry.`;

    return finalize(
      'vip_reservations',
      `VIP Sections at ${venue.businessName}${tableNote}:\n\n${zoneLines}\n\n${reserveCta}`,
      [
        { label: 'Book VIP Booth Now', href: '/reserve' },
        { label: 'See Bottle Prices', message: 'Show bottle prices' },
        { label: 'Claim VIP Card', href: '/join' },
        ...(whatsappUrl ? [{ label: 'Chat on WhatsApp', href: whatsappUrl }] : []),
      ]
    );
  }

  // VIP Club / Digital Card / Google Wallet Intent
  if (/\b(card|loyalty|points|stamp|stamps|wallet|pass|member|membership|join\s+vip)\b/i.test(lower)) {
    const joinLine =
      channel === 'whatsapp'
        ? `\n\nClaim your free VIP Pass here: ${venue.clientOrigin}/join`
        : '';

    return finalize(
      'vip_loyalty',
      `${venue.businessName} Digital VIP Club:\n` +
        `• Instant VIP Member Card with 120-second anti-fraud rotating QR\n` +
        `• Earn loyalty points & VIP tier upgrades (Bronze -> Silver -> Gold -> Diamond) automatically on settled orders\n` +
        `• Save directly to Google Wallet for instant lockscreen VIP alerts & birthday perks.${joinLine}`,
      [
        { label: 'Join VIP Club Free', href: '/join' },
        { label: 'Reserve a Booth', href: '/reserve' },
        { label: 'View Live Menu', message: 'Show full menu' },
      ]
    );
  }

  // Payment / M-Pesa / How to Order Intent
  if (/\b(pay|mpesa|m-pesa|stk|till|paybill|checkout|how\s+to\s+order|order\s+now|bill)\b/i.test(lower)) {
    const tillInfo = venue.mpesaShortcode ? ` (Paybill/Till ${venue.mpesaShortcode})` : '';
    const orderStep =
      channel === 'whatsapp'
        ? `1. Open our live menu at ${venue.clientOrigin} or reply with your items & table label.`
        : `1. Pick your items directly on this page — all prices are server-verified in KES.`;

    return finalize(
      'payment_ordering',
      `Pay-First Table Ordering at ${venue.businessName}${tableNote}:\n` +
        `${orderStep}\n` +
        `2. Tap "Create Pay-First Order" and enter your M-Pesa number for an instant STK Push${tillInfo}.\n` +
        `3. The second M-Pesa confirms payment, your order dispatches automatically to our live Bar & Kitchen queues!`,
      [
        { label: 'Order to Table', href: '/#order-section' },
        { label: 'Open Pay Checkout', href: '/pay' },
        { label: 'Browse Menu Prices', message: 'Show full menu' },
      ]
    );
  }

  // Location / Hours / WhatsApp / Contact Intent
  if (/\b(where|location|directions|address|map|hours|open|close|whatsapp|contact|phone|call)\b/i.test(lower)) {
    const statusLine = venue.kitchenOpen
      ? 'Kitchen & Bar are currently OPEN and accepting live orders.'
      : 'Bar is OPEN. Kitchen is currently paused for the night.';
    return finalize(
      'venue_info',
      `${venue.businessName} — ${venue.motto}\n` +
        `• Location: ${venue.location}\n` +
        `• Live Status: ${statusLine}\n` +
        `• Official Portal: ${venue.clientOrigin}` +
        (whatsappUrl ? `\n• Official WhatsApp Concierge: +254 732 609 644` : ''),
      [
        ...(whatsappUrl ? [{ label: 'Open WhatsApp Concierge', href: whatsappUrl }] : []),
        { label: 'Reserve VIP Booth', href: '/reserve' },
        { label: 'Browse Live Menu', message: 'Show full menu' },
      ]
    );
  }

  // Specific Menu Search Results
  if (scoredItems.length > 0 && !/^(hi|hello|hey|sasa|niaje|mambo|menu|full\s+menu)$/i.test(lower)) {
    const top = scoredItems.slice(0, 8);
    const lines = top.map(({ item }) => {
      const lowNote =
        item.stock_qty !== null && item.stock_qty !== undefined && item.stock_qty <= item.low_stock_threshold
          ? ` (Only ${item.stock_qty} left)`
          : '';
      return `• ${item.name} — ${formatKes(item.price_kes)} [${item.category}]${lowNote}`;
    });
    const extra =
      scoredItems.length > 8
        ? channel === 'whatsapp'
          ? `\n+ ${scoredItems.length - 8} more matching item(s) on our live menu: ${venue.clientOrigin}`
          : `\n+ ${scoredItems.length - 8} more matching item(s) on the live menu below.`
        : '';
    const orderCta =
      channel === 'whatsapp'
        ? `Ready to order? Reply with the item(s) + your table number, or order instantly via M-Pesa here: ${venue.clientOrigin}`
        : `Ready to order? Add any item right below for instant M-Pesa STK checkout.`;

    return finalize(
      'menu_search',
      `Live server-verified prices at ${venue.businessName}${tableNote}:\n\n${lines.join('\n')}${extra}\n\n${orderCta}`,
      [
        { label: 'Order to Table Now', href: '/#order-section' },
        { label: 'All Menu Categories', message: 'Show full menu' },
        { label: 'Reserve VIP Booth', href: '/reserve' },
      ]
    );
  }

  // Full Menu Overview / Greeting / Default
  const byCategory = new Map<string, { count: number; minPrice: number; sample: string }>();
  for (const item of menu) {
    const cur = byCategory.get(item.category);
    if (!cur) {
      byCategory.set(item.category, { count: 1, minPrice: item.price_kes, sample: item.name });
    } else {
      cur.count++;
      if (item.price_kes < cur.minPrice) {
        cur.minPrice = item.price_kes;
        cur.sample = item.name;
      }
    }
  }

  const catLines = [...byCategory.entries()]
    .slice(0, 8)
    .map(([cat, info]) => `• ${cat} (${info.count} items, from ${formatKes(info.minPrice)} — e.g. ${info.sample})`);

  const isGreeting = /\b(hi|hello|hey|sasa|niaje|mambo|habari|good\s+(?:morning|afternoon|evening)|welcome|start)\b/i.test(lower);
  const namePrefix = channel === 'whatsapp' && firstName ? ` ${firstName}` : '';
  const headline = isGreeting
    ? `Karibu${namePrefix} to ${venue.businessName}${tableNote}! ${venue.motto}.`
    : `${venue.businessName} Live Menu & Concierge${tableNote}:`;
  const footerLine =
    channel === 'whatsapp'
      ? `Ask me for any drink, bottle, or dish price (e.g. "Hennessy", "platter", "cocktails"), or browse & order live: ${venue.clientOrigin}`
      : `Ask me for any drink, bottle, or dish price (e.g. "Hennessy", "platter", "cocktails"), book a VIP booth, or claim your digital VIP pass.`;

  return finalize(
    isGreeting ? 'greeting' : 'menu_overview',
    `${headline}\n` +
      `Status: ${venue.kitchenOpen ? 'Kitchen & Bar OPEN' : 'Bar OPEN (Kitchen Closed)'} • ${venue.location}.\n\n` +
      (catLines.length ? `${catLines.join('\n')}\n\n` : '') +
      footerLine,
    [
      ...defaultActions.slice(0, 4),
      ...(whatsappUrl ? [{ label: 'WhatsApp Concierge', href: whatsappUrl }] : []),
    ]
  );
}

export async function handlePublicWebAgentChat(
  env: AppEnv,
  tenant: PublicTenantRow,
  input: {
    message: string;
    tableLabel?: string;
    sessionId?: string;
  },
  meta: RequestMeta
): Promise<PublicConciergeReply> {
  // 1. Distributed per-IP rate limit (30 messages/minute per venue)
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `pub_agent:${tenant.id}:${meta.ipHash}`, 30, 60);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many concierge messages. Please wait a moment and try again.');
  }

  const answer = await generateEdgeConciergeAnswer(
    env,
    tenant,
    {
      message: input.message,
      tableLabel: input.tableLabel,
      channel: 'web',
    },
    meta
  );

  const { canResolveOnEdge: _ignore, ...publicReply } = answer;
  return publicReply;
}
