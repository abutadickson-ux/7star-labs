import { bytesToHex, hexToBytes } from '@7star/auth';
import { DomainError, normalizePhoneE164 } from '@7star/contracts';

const enc = new TextEncoder();
const META_GRAPH_ORIGIN = 'https://graph.facebook.com';
const META_GRAPH_API_VERSION = 'v26.0';

/**
 * Verifies Meta's `X-Hub-Signature-256: sha256=<64-hex>` webhook header against
 * the exact unparsed raw request body using WebCrypto constant-time `crypto.subtle.verify`.
 */
export async function verifyMetaHubSignature256(params: {
  readonly rawBody: string;
  readonly signatureHeader: string;
  readonly appSecret: string;
}): Promise<void> {
  const cleanSecret = params.appSecret.trim();
  if (!cleanSecret) {
    throw new DomainError(503, 'META_APP_SECRET_UNCONFIGURED', 'Meta App Secret is not configured.');
  }

  const match = /^sha256=([0-9a-f]{64})$/i.exec(params.signatureHeader.trim());
  if (!match?.[1]) {
    throw new DomainError(
      401,
      'INVALID_META_SIGNATURE_FORMAT',
      'Missing or malformed X-Hub-Signature-256 header.'
    );
  }

  const secretRaw = enc.encode(cleanSecret);
  const secretBuf = new ArrayBuffer(secretRaw.byteLength);
  new Uint8Array(secretBuf).set(secretRaw);
  const key = await crypto.subtle.importKey(
    'raw',
    secretBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const bodyRaw = enc.encode(params.rawBody);
  const bodyBuf = new ArrayBuffer(bodyRaw.byteLength);
  new Uint8Array(bodyBuf).set(bodyRaw);

  const sigBytes = hexToBytes(match[1]);
  const valid = await crypto.subtle.verify('HMAC', key, sigBytes.buffer, bodyBuf);
  if (!valid) {
    throw new DomainError(
      401,
      'INVALID_META_SIGNATURE',
      'Meta X-Hub-Signature-256 HMAC verification failed.'
    );
  }
}

export async function signMetaHubSignature256ForTest(
  rawBody: string,
  appSecret: string
): Promise<string> {
  const secretRaw = enc.encode(appSecret);
  const secretBuf = new ArrayBuffer(secretRaw.byteLength);
  new Uint8Array(secretBuf).set(secretRaw);
  const key = await crypto.subtle.importKey(
    'raw',
    secretBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const bodyRaw = enc.encode(rawBody);
  const bodyBuf = new ArrayBuffer(bodyRaw.byteLength);
  new Uint8Array(bodyBuf).set(bodyRaw);
  const mac = await crypto.subtle.sign('HMAC', key, bodyBuf);
  return `sha256=${bytesToHex(new Uint8Array(mac))}`;
}

export interface ParsedInboundWhatsAppMessage {
  readonly phoneNumberId: string;
  readonly externalMessageId: string;
  readonly senderPhoneE164: string;
  readonly senderBsuid: string | null;
  readonly senderDisplayName: string;
  readonly messageType: 'text' | 'interactive' | 'audio';
  readonly messageText: string;
  readonly audioMediaId: string | null;
  readonly timestampIso: string;
}

/**
 * Strictly bounded parser for official Meta WhatsApp Cloud API v26.0 webhook payloads.
 * Ignores outbound delivery/read `statuses` echoes so status callbacks never trigger loops.
 */
export function parseMetaWebhookEvents(rawPayload: unknown): ParsedInboundWhatsAppMessage[] {
  if (!rawPayload || typeof rawPayload !== 'object') {
    throw new DomainError(400, 'INVALID_META_PAYLOAD', 'Meta webhook payload must be a JSON object.');
  }
  const obj = rawPayload as { object?: unknown; entry?: unknown };
  if (obj.object !== 'whatsapp_business_account' || !Array.isArray(obj.entry)) {
    return [];
  }

  const extracted: ParsedInboundWhatsAppMessage[] = [];
  // Bound array iterations to prevent malicious JSON bomb CPU exhaustion
  for (const entry of obj.entry.slice(0, 10)) {
    const changes = (entry as { changes?: unknown } | null)?.changes;
    if (!Array.isArray(changes)) continue;

    for (const change of changes.slice(0, 10)) {
      const val = (change as { value?: Record<string, unknown> } | null)?.value;
      if (!val) continue;

      const metaObj = val.metadata as { phone_number_id?: unknown } | undefined;
      const phoneNumberId = String(metaObj?.phone_number_id ?? '').trim();
      if (!/^[0-9]{8,24}$/.test(phoneNumberId)) continue;

      const contacts = Array.isArray(val.contacts) ? val.contacts : [];
      const contactByWaId = new Map<string, { name: string; bsuid: string | null }>();
      for (const c of contacts.slice(0, 25)) {
        const cRec = c as {
          wa_id?: unknown;
          user_id?: unknown;
          bsuid?: unknown;
          profile?: { name?: unknown };
        };
        const waId = String(cRec.wa_id ?? '').trim();
        const name = String(cRec.profile?.name ?? '').trim();
        const bsuidRaw = String(cRec.bsuid ?? cRec.user_id ?? '').trim();
        if (waId) {
          contactByWaId.set(waId, {
            name: name || 'VIP Guest',
            bsuid: bsuidRaw || null,
          });
        }
      }

      const messages = Array.isArray(val.messages) ? val.messages : [];
      for (const m of messages.slice(0, 25)) {
        const msg = m as Record<string, unknown>;
        const externalMessageId = String(msg.id ?? '').trim();
        const rawFrom = String(msg.from ?? '').trim();
        if (!externalMessageId || !rawFrom) continue;

        let senderPhoneE164: string;
        try {
          senderPhoneE164 = normalizePhoneE164(rawFrom);
        } catch {
          continue;
        }

        const contactInfo = contactByWaId.get(rawFrom) ?? contactByWaId.get(senderPhoneE164);
        const msgBsuid = String(msg.user_id ?? msg.bsuid ?? '').trim();
        const senderBsuid = msgBsuid || contactInfo?.bsuid || null;
        const senderDisplayName = (contactInfo?.name ?? 'VIP Guest').slice(0, 100);

        const tsSec = Number.parseInt(String(msg.timestamp ?? ''), 10);
        const timestampIso = Number.isFinite(tsSec)
          ? new Date(tsSec * 1_000).toISOString()
          : new Date().toISOString();

        const type = String(msg.type ?? '');
        if (type === 'text') {
          const body = String((msg.text as { body?: unknown } | undefined)?.body ?? '').trim();
          if (!body) continue;
          extracted.push({
            phoneNumberId,
            externalMessageId,
            senderPhoneE164,
            senderBsuid,
            senderDisplayName,
            messageType: 'text',
            messageText: body.slice(0, 2_500),
            audioMediaId: null,
            timestampIso,
          });
        } else if (type === 'interactive') {
          const inter = msg.interactive as
            | {
                button_reply?: { id?: unknown; title?: unknown };
                list_reply?: { id?: unknown; title?: unknown };
              }
            | undefined;
          const replyTitle = String(
            inter?.button_reply?.title ??
              inter?.list_reply?.title ??
              inter?.button_reply?.id ??
              inter?.list_reply?.id ??
              ''
          ).trim();
          if (!replyTitle) continue;
          extracted.push({
            phoneNumberId,
            externalMessageId,
            senderPhoneE164,
            senderBsuid,
            senderDisplayName,
            messageType: 'interactive',
            messageText: replyTitle.slice(0, 500),
            audioMediaId: null,
            timestampIso,
          });
        } else if (type === 'button') {
          const btnText = String((msg.button as { text?: unknown } | undefined)?.text ?? '').trim();
          if (!btnText) continue;
          extracted.push({
            phoneNumberId,
            externalMessageId,
            senderPhoneE164,
            senderBsuid,
            senderDisplayName,
            messageType: 'interactive',
            messageText: btnText.slice(0, 500),
            audioMediaId: null,
            timestampIso,
          });
        } else if (type === 'audio') {
          const mediaId = String((msg.audio as { id?: unknown } | undefined)?.id ?? '').trim();
          if (!mediaId) continue;
          extracted.push({
            phoneNumberId,
            externalMessageId,
            senderPhoneE164,
            senderBsuid,
            senderDisplayName,
            messageType: 'audio',
            messageText: '[Voice Note]',
            audioMediaId: mediaId,
            timestampIso,
          });
        }
      }
    }
  }

  return extracted;
}

function assertSafePhoneNumberId(phoneNumberId: string): string {
  const clean = phoneNumberId.trim();
  if (!/^[0-9]{8,24}$/.test(clean)) {
    throw new DomainError(400, 'INVALID_META_PHONE_NUMBER_ID', 'Meta phoneNumberId must be 8-24 digits.');
  }
  return clean;
}

export async function sendMetaWhatsAppText(params: {
  readonly phoneNumberId: string;
  readonly accessToken: string;
  readonly recipientPhoneE164: string;
  readonly text: string;
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<{ readonly externalMessageId: string }> {
  const safePhoneId = assertSafePhoneNumberId(params.phoneNumberId);
  const fetchImpl = params.fetchImpl ?? fetch;

  const url = `${META_GRAPH_ORIGIN}/${META_GRAPH_API_VERSION}/${encodeURIComponent(safePhoneId)}/messages`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.recipientPhoneE164,
      type: 'text',
      text: { preview_url: false, body: params.text.slice(0, 1_500) },
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    throw new DomainError(
      502,
      'META_GRAPH_SEND_FAILED',
      `Meta Graph API v26.0 message send failed with HTTP ${res.status}.`
    );
  }

  const json = (await res.json()) as { messages?: Array<{ id?: string }> };
  const msgId = json.messages?.[0]?.id?.trim() || `wamid.out_${crypto.randomUUID()}`;
  return { externalMessageId: msgId };
}

export async function sendMetaWhatsAppTemplate(params: {
  readonly phoneNumberId: string;
  readonly accessToken: string;
  readonly recipientPhoneE164: string;
  readonly templateName: string;
  readonly languageCode: string;
  readonly bodyParameters?: readonly string[] | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<{ readonly externalMessageId: string }> {
  const safePhoneId = assertSafePhoneNumberId(params.phoneNumberId);
  if (!/^[a-z0-9_]{2,64}$/.test(params.templateName)) {
    throw new DomainError(400, 'INVALID_META_TEMPLATE_NAME', 'Invalid Meta WhatsApp template name.');
  }
  const fetchImpl = params.fetchImpl ?? fetch;
  const bodyParams = (params.bodyParameters ?? []).map((t) => ({
    type: 'text',
    text: t.slice(0, 160),
  }));

  const url = `${META_GRAPH_ORIGIN}/${META_GRAPH_API_VERSION}/${encodeURIComponent(safePhoneId)}/messages`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: params.recipientPhoneE164,
      type: 'template',
      template: {
        name: params.templateName,
        language: { code: params.languageCode },
        ...(bodyParams.length > 0
          ? { components: [{ type: 'body', parameters: bodyParams }] }
          : {}),
      },
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    throw new DomainError(
      502,
      'META_GRAPH_TEMPLATE_SEND_FAILED',
      `Meta Graph API v26.0 template send failed with HTTP ${res.status}.`
    );
  }

  const json = (await res.json()) as { messages?: Array<{ id?: string }> };
  const msgId = json.messages?.[0]?.id?.trim() || `wamid.tpl_${crypto.randomUUID()}`;
  return { externalMessageId: msgId };
}
