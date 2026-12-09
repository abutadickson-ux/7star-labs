/**
 * Zero-XSS Branded HTML Fragment Architecture:
 * Every interpolated value inside `safeHtml\`...\`` is automatically HTML-escaped
 * unless it is an explicit `SafeHtmlFragment` constructed through `safeHtml` or `joinSafeHtml`.
 * Raw untrusted strings (guest WhatsApp names, messages, SKUs, URLs) can NEVER inject `<script>` or `onerror=`.
 */
const SAFE_HTML_BRAND = Symbol.for('7star.ui.SafeHtmlFragment');

export interface SafeHtmlFragment {
  readonly [SAFE_HTML_BRAND]: true;
  readonly __html: string;
}

export function isSafeHtmlFragment(val: unknown): val is SafeHtmlFragment {
  return Boolean(
    val &&
      typeof val === 'object' &&
      (val as Record<symbol, unknown>)[SAFE_HTML_BRAND] === true &&
      typeof (val as { __html?: unknown }).__html === 'string'
  );
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

export function escapeHtml(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export function escapeAttr(raw: unknown): string {
  return escapeHtml(raw).replace(/[\r\n\t]/g, ' ');
}

/**
 * Strictly whitelists `https://` URLs and same-origin relative paths (`/...` excluding `//...`).
 * Blocks `javascript:`, `data:`, `vbscript:`, and protocol-relative open redirects.
 */
export function sanitizeSafeUrl(rawUrl: string | null | undefined, fallback = '#'): string {
  if (!rawUrl) return fallback;
  const trimmed = rawUrl.trim();
  if (!trimmed) return fallback;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !/[\x00-\x1F\\]/.test(trimmed)) {
    return escapeAttr(trimmed);
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return escapeAttr(parsed.toString());
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function wrapTrustedHtml(trusted: string): SafeHtmlFragment {
  return {
    [SAFE_HTML_BRAND]: true,
    __html: trusted,
  };
}

export type SafeTemplateValue =
  | SafeHtmlFragment
  | ReadonlyArray<SafeHtmlFragment>
  | string
  | number
  | boolean
  | null
  | undefined;

export function safeHtml(
  strings: TemplateStringsArray,
  ...values: readonly SafeTemplateValue[]
): SafeHtmlFragment {
  let out = '';
  for (let i = 0; i < strings.length; i++) {
    out += strings[i]!;
    if (i < values.length) {
      const v = values[i];
      if (isSafeHtmlFragment(v)) {
        out += v.__html;
      } else if (Array.isArray(v)) {
        for (const item of v) {
          out += isSafeHtmlFragment(item) ? item.__html : escapeHtml(item);
        }
      } else if (v === null || v === undefined || v === false) {
        out += '';
      } else {
        out += escapeHtml(v);
      }
    }
  }
  return wrapTrustedHtml(out);
}

export function joinSafeHtml(
  fragments: readonly SafeHtmlFragment[],
  separator = ''
): SafeHtmlFragment {
  return wrapTrustedHtml(fragments.map((f) => f.__html).join(separator));
}

export function renderToHtmlString(fragment: SafeHtmlFragment): string {
  if (!isSafeHtmlFragment(fragment)) {
    throw new Error('SECURITY_VIOLATION: Attempted to render an unbranded raw string as HTML.');
  }
  return fragment.__html;
}
