import type { PublicTenantRow } from '../services/domainService.ts';
import { getTenantClientOrigin } from '../services/domainService.ts';
import { moneyConfigFromTenant } from '../lib/countryProfiles.ts';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeAccent(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#DC2626';
}

function baseShell(
  tenant: PublicTenantRow,
  title: string,
  bodyHtml: string,
  extraScript = '',
  activeNav: 'hub' | 'join' | 'reserve' | 'card' | 'pay' | 'ops' | 'review' = 'hub',
  seoHeadHtml = ''
): string {
  const accent = safeAccent(tenant.brand_accent);
  const origin = getTenantClientOrigin(tenant);
  const name = esc(tenant.business_name);
  const location = esc(tenant.location);
  const motto = esc(tenant.motto);
  const navCls = (k: string) => (k === activeNav ? 'nav-btn active' : 'nav-btn');
  const mode = tenant.industry_mode ?? 'hospitality';
  const navLabels =
    mode === 'retail_pharmacy'
      ? { hub: 'Shop &amp; Catalog', join: 'Rewards Club', reserve: 'Order Inquiry', pay: 'Pay Order', ops: 'Staff Sign In' }
      : mode === 'salon_clinic'
        ? { hub: 'Services &amp; Hub', join: 'Loyalty Club', reserve: 'Book Appointment', pay: 'Pay Bill', ops: 'Staff Sign In' }
        : mode === 'fleet_property'
          ? { hub: 'Fleet &amp; Stays', join: 'Client Club', reserve: 'Reserve Dates', pay: 'Pay Booking', ops: 'Staff Sign In' }
          : { hub: 'Menu &amp; Hub', join: 'VIP Club', reserve: 'Reserve VIP', pay: 'Pay Order', ops: 'Staff Sign In' };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="#08090D" />
  <title>${esc(title)} — ${name}</title>
  ${seoHeadHtml}
  <style>
    :root {
      --bg: #07080C;
      --bg2: #10131C;
      --card: #141824;
      --card2: #1B2132;
      --accent: ${accent};
      --gold: #E5C07B;
      --green: #22C55E;
      --amber: #F59E0B;
      --red: #EF4444;
      --text: #F8FAFC;
      --muted: #94A3B8;
      --border: rgba(255,255,255,0.10);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif;
      background: radial-gradient(circle at top right, rgba(229,192,123,0.10), transparent 45%),
                  radial-gradient(circle at bottom left, rgba(220,38,38,0.10), transparent 45%), var(--bg);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.5;
    }
    a { color: inherit; text-decoration: none; }
    .wrap { max-width: 960px; margin: 0 auto; padding: 18px 16px 56px; }
    .topbar {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 14px 18px; border: 1px solid var(--border); border-radius: 16px;
      background: rgba(16,19,28,0.88); backdrop-filter: blur(12px); margin-bottom: 20px; flex-wrap: wrap;
    }
    .brand h1 { font-size: 1.15rem; font-weight: 800; letter-spacing: 0.02em; }
    .brand p { font-size: 0.78rem; color: var(--muted); }
    .badge {
      display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
      font-size: 0.75rem; font-weight: 700; border: 1px solid var(--border); background: var(--card2);
    }
    .badge.ok { border-color: rgba(34,197,94,0.45); color: #86EFAC; background: rgba(34,197,94,0.12); }
    .badge.warn { border-color: rgba(245,158,11,0.45); color: #FDE68A; background: rgba(245,158,11,0.12); }
    .badge.err { border-color: rgba(239,68,68,0.45); color: #FCA5A5; background: rgba(239,68,68,0.12); }
    .nav { display: flex; gap: 8px; flex-wrap: wrap; }
    .nav-btn {
      padding: 8px 13px; border-radius: 10px; font-size: 0.84rem; font-weight: 600;
      border: 1px solid var(--border); background: var(--card); color: var(--muted); transition: .15s;
    }
    .nav-btn:hover, .nav-btn.active { background: var(--accent); color: #fff; border-color: transparent; }
    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: 18px;
      padding: 20px; margin-bottom: 16px;
    }
    .grid { display: grid; gap: 14px; }
    .grid-2 { grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
    .grid-3 { grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); }
    h2 { font-size: 1.2rem; margin-bottom: 6px; }
    h3 { font-size: 1rem; margin-bottom: 6px; }
    .muted { color: var(--muted); font-size: 0.88rem; }
    label { display: block; font-size: 0.82rem; color: var(--muted); margin: 10px 0 4px; font-weight: 600; }
    input, select, textarea {
      width: 100%; padding: 11px 13px; border-radius: 11px; border: 1px solid var(--border);
      background: var(--bg2); color: var(--text); font-size: 0.94rem; outline: none;
    }
    input:focus, select:focus { border-color: var(--gold); }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      padding: 11px 16px; border-radius: 12px; border: none; cursor: pointer;
      font-weight: 700; font-size: 0.92rem; background: var(--accent); color: #fff; transition: .15s;
    }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-gold { background: linear-gradient(135deg, #E5C07B, #C69847); color: #0B0D12; }
    .btn-ghost { background: var(--card2); color: var(--text); border: 1px solid var(--border); }
    .menu-row {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px; border-radius: 12px; background: var(--bg2); border: 1px solid var(--border);
    }
    .qty-box { display: flex; align-items: center; gap: 8px; }
    .qty-btn {
      width: 30px; height: 30px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--card2); color: var(--text); font-weight: 800; cursor: pointer;
    }
    .msg { padding: 12px 14px; border-radius: 12px; font-size: 0.88rem; margin-top: 12px; display: none; }
    .msg.show { display: block; }
    .msg.ok { background: rgba(34,197,94,0.14); border: 1px solid rgba(34,197,94,0.45); color: #BBF7D0; }
    .msg.err { background: rgba(239,68,68,0.14); border: 1px solid rgba(239,68,68,0.45); color: #FECACA; }
    .vip-pass {
      background: linear-gradient(145deg, #171B29 0%, #0D1018 60%, #1F171A 100%);
      border: 1px solid rgba(229,192,123,0.45); border-radius: 22px; padding: 22px;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    .progress-track { height: 6px; border-radius: 999px; background: rgba(255,255,255,0.12); overflow: hidden; margin-top: 10px; }
    .progress-bar { height: 100%; background: linear-gradient(90deg, var(--green), var(--gold)); transition: width 1s linear; }
    .qr-frame {
      background: #fff; padding: 14px; border-radius: 16px; display: inline-flex;
      flex-direction: column; align-items: center; justify-content: center; margin: 14px 0;
    }
    .footer { text-align: center; font-size: 0.78rem; color: var(--muted); margin-top: 32px; opacity: 0.85; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85em; }
    /* Public AI Concierge Floating Drawer */
    .concierge-fab {
      position: fixed; right: 18px; bottom: 18px; z-index: 60;
      display: inline-flex; align-items: center; gap: 8px;
      padding: 12px 18px; border-radius: 999px; border: 1px solid rgba(229,192,123,0.55);
      background: linear-gradient(135deg, #171C2B, #0D1018); color: #F8FAFC;
      font-weight: 800; font-size: 0.88rem; cursor: pointer;
      box-shadow: 0 12px 32px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.06);
      transition: transform .15s, border-color .15s;
    }
    .concierge-fab:hover { transform: translateY(-2px); border-color: var(--gold); }
    @keyframes pulseOnline {
      0%, 100% { box-shadow: 0 0 0 3px rgba(34,197,94,0.28); opacity: 1; }
      50% { box-shadow: 0 0 0 7px rgba(34,197,94,0.08); opacity: 0.85; }
    }
    @keyframes pulseMic {
      0%, 100% { box-shadow: 0 0 0 3px rgba(239,68,68,0.38); }
      50% { box-shadow: 0 0 0 8px rgba(239,68,68,0.10); }
    }
    @keyframes typingBounce {
      0%, 80%, 100% { transform: translateY(0); opacity: 0.45; }
      40% { transform: translateY(-4px); opacity: 1; }
    }
    .concierge-dot {
      width: 9px; height: 9px; border-radius: 50%; background: var(--green);
      box-shadow: 0 0 0 4px rgba(34,197,94,0.22);
      animation: pulseOnline 2s infinite ease-in-out;
      flex-shrink: 0;
    }
    .concierge-online-pill {
      display: inline-flex; align-items: center; gap: 6px; margin-top: 4px;
      padding: 2px 9px; border-radius: 999px; font-size: 0.71rem; font-weight: 800;
      color: #86EFAC; background: rgba(34,197,94,0.13); border: 1px solid rgba(34,197,94,0.38);
    }
    .concierge-head-actions { display: flex; align-items: center; gap: 6px; }
    .concierge-icon-btn {
      min-width: 36px; height: 36px; padding: 0 10px; border-radius: 10px;
      border: 1px solid var(--border); background: var(--card2); color: var(--text);
      font-size: 0.88rem; font-weight: 700; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; gap: 4px;
      transition: border-color .15s, background .15s;
    }
    .concierge-icon-btn:hover { border-color: var(--gold); }
    .concierge-icon-btn.active { border-color: rgba(229,192,123,0.65); background: rgba(229,192,123,0.16); color: #FDE68A; }
    .concierge-icon-btn.listening {
      border-color: #EF4444; background: rgba(239,68,68,0.20); color: #FECACA;
      animation: pulseMic 1.2s infinite ease-in-out;
    }
    .c-typing { display: inline-flex; align-items: center; gap: 4px; vertical-align: middle; margin-right: 6px; }
    .c-typing span {
      width: 6px; height: 6px; border-radius: 50%; background: var(--gold); display: inline-block;
      animation: typingBounce 1.2s infinite ease-in-out;
    }
    .c-typing span:nth-child(2) { animation-delay: 0.16s; }
    .c-typing span:nth-child(3) { animation-delay: 0.32s; }
    .concierge-drawer {
      position: fixed; right: 18px; bottom: 76px; z-index: 65;
      width: min(390px, calc(100vw - 28px)); max-height: min(560px, calc(100vh - 110px));
      display: none; flex-direction: column; overflow: hidden;
      background: #111522; border: 1px solid rgba(229,192,123,0.38); border-radius: 20px;
      box-shadow: 0 24px 60px rgba(0,0,0,0.68);
    }
    .concierge-drawer.open { display: flex; }
    .concierge-head {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 14px 16px; border-bottom: 1px solid var(--border);
      background: linear-gradient(135deg, rgba(229,192,123,0.14), rgba(17,21,34,0.96));
    }
    .concierge-head h4 { font-size: 0.95rem; font-weight: 800; }
    .concierge-head p { font-size: 0.75rem; color: var(--muted); }
    .concierge-close {
      width: 30px; height: 30px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--card2); color: var(--text); font-weight: 800; cursor: pointer;
    }
    .concierge-log {
      flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px;
      min-height: 220px;
    }
    .c-bubble {
      max-width: 88%; padding: 10px 13px; border-radius: 14px;
      font-size: 0.86rem; line-height: 1.48; white-space: pre-wrap; word-break: break-word;
    }
    .c-bubble.bot { align-self: flex-start; background: var(--card2); border: 1px solid var(--border); color: var(--text); }
    .c-bubble.user { align-self: flex-end; background: var(--accent); color: #fff; }
    .c-bubble.blocked { border-color: rgba(239,68,68,0.55); background: rgba(239,68,68,0.12); }
    .c-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 14px 10px; }
    .c-chip {
      padding: 6px 10px; border-radius: 999px; font-size: 0.76rem; font-weight: 700;
      border: 1px solid rgba(229,192,123,0.35); background: rgba(229,192,123,0.09);
      color: #FDE68A; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center;
    }
    .c-chip:hover { background: rgba(229,192,123,0.22); }
    .concierge-form {
      display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--border); background: var(--bg2);
    }
    .concierge-form input { padding: 10px 12px; font-size: 0.88rem; }
    .concierge-form button { padding: 10px 14px; font-size: 0.85rem; white-space: nowrap; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <h1>${name}</h1>
        <p>${location} &bull; ${motto}</p>
      </div>
      <nav class="nav">
        <a class="${navCls('hub')}" href="/">${navLabels.hub}</a>
        <a class="${navCls('join')}" href="/join">${navLabels.join}</a>
        <a class="${navCls('reserve')}" href="/reserve">${navLabels.reserve}</a>
        <a class="${navCls('pay')}" href="/pay">${navLabels.pay}</a>
        <a class="${navCls('ops')}" href="/ops">${navLabels.ops}</a>
      </nav>
    </header>
    ${bodyHtml}
    <footer class="footer">
      <div>${name} Official Client Portal &bull; <span>${esc(origin.replace(/^https:\/\//, ''))}</span></div>
    </footer>
  </div>
  ${
    activeNav !== 'ops'
      ? `
  <button id="conciergeFab" class="concierge-fab" type="button" aria-label="Open Live AI Concierge">
    <span class="concierge-dot"></span>
    <span>Ask AI Concierge &bull; Online</span>
  </button>
  <aside id="conciergeDrawer" class="concierge-drawer" aria-label="Live Venue AI Concierge">
    <div class="concierge-head">
      <div>
        <h4>${name} AI Concierge</h4>
        <div class="concierge-online-pill"><span class="concierge-dot"></span><span id="conciergePresenceText">Online &bull; Replies Instantly</span></div>
      </div>
      <div class="concierge-head-actions">
        <button id="conciergeTtsBtn" class="concierge-icon-btn" type="button" aria-label="Toggle Spoken Voice Replies" title="Toggle spoken voice replies">🔇</button>
        <button id="conciergeClose" class="concierge-close" type="button" aria-label="Close Concierge">&times;</button>
      </div>
    </div>
    <div id="conciergeLog" class="concierge-log"></div>
    <div id="conciergeChips" class="c-chips"></div>
    <form id="conciergeForm" class="concierge-form">
      <button id="conciergeMic" class="concierge-icon-btn" type="button" aria-label="Tap to Speak Voice Message" title="Tap to speak (Voice Chat)">🎙️</button>
      <input id="conciergeInput" type="text" maxlength="600" placeholder="Type or tap 🎙️ to speak..." autocomplete="off" required />
      <button id="conciergeSend" class="btn btn-gold" type="submit">Send</button>
    </form>
  </aside>
  <script>
    (function() {
      const fab = document.getElementById('conciergeFab');
      const drawer = document.getElementById('conciergeDrawer');
      const closeBtn = document.getElementById('conciergeClose');
      const ttsBtn = document.getElementById('conciergeTtsBtn');
      const micBtn = document.getElementById('conciergeMic');
      const presenceText = document.getElementById('conciergePresenceText');
      const log = document.getElementById('conciergeLog');
      const chips = document.getElementById('conciergeChips');
      const form = document.getElementById('conciergeForm');
      const input = document.getElementById('conciergeInput');
      const sendBtn = document.getElementById('conciergeSend');
      if (!fab || !drawer) return;

      const qsTable = new URLSearchParams(location.search).get('table') || '';
      try {
        const _adQs = new URLSearchParams(location.search);
        const _adVal = (_adQs.get('ad') || _adQs.get('utm_campaign') || '').trim().toUpperCase().slice(0, 64);
        if (_adVal) sessionStorage.setItem('7star_ad_ref', _adVal);
      } catch (_e) {}
      let initialized = false;
      let busy = false;
      let voiceRepliesEnabled = false;
      let userExplicitlyMuted = false;
      let recognition = null;
      let isListening = false;

      function setPresence(label) {
        if (presenceText) presenceText.textContent = label;
      }

      function updateTtsUi() {
        if (!ttsBtn) return;
        ttsBtn.textContent = voiceRepliesEnabled ? '🔊' : '🔇';
        ttsBtn.classList.toggle('active', voiceRepliesEnabled);
        ttsBtn.title = voiceRepliesEnabled ? 'Voice replies ON (tap to mute)' : 'Voice replies OFF (tap to enable)';
      }

      function speakReply(rawText) {
        if (!voiceRepliesEnabled || typeof window.speechSynthesis === 'undefined') return;
        try {
          window.speechSynthesis.cancel();
          const cleanSpeech = String(rawText || '')
            .replace(/https?:\\/\\/\\S+/g, '')
            .replace(/[*_~\\x60#>•]/g, ' ')
            .replace(/\\s+/g, ' ')
            .trim()
            .slice(0, 420);
          if (!cleanSpeech) return;
          const utter = new SpeechSynthesisUtterance(cleanSpeech);
          utter.lang = 'en-KE';
          utter.rate = 1.03;
          window.speechSynthesis.speak(utter);
        } catch (_e) {}
      }

      function appendBubble(text, role, blocked) {
        const div = document.createElement('div');
        div.className = 'c-bubble ' + role + (blocked ? ' blocked' : '');
        div.textContent = text;
        log.appendChild(div);
        log.scrollTop = log.scrollHeight;
        return div;
      }

      function appendTypingBubble() {
        const div = document.createElement('div');
        div.className = 'c-bubble bot';
        const dots = document.createElement('span');
        dots.className = 'c-typing';
        dots.innerHTML = '<span></span><span></span><span></span>';
        const txt = document.createElement('span');
        txt.textContent = 'Concierge is typing...';
        div.appendChild(dots);
        div.appendChild(txt);
        log.appendChild(div);
        log.scrollTop = log.scrollHeight;
        return div;
      }

      function renderChips(actions) {
        chips.textContent = '';
        (actions || []).slice(0, 5).forEach(function(act) {
          if (act.href) {
            const a = document.createElement('a');
            a.className = 'c-chip';
            a.textContent = act.label;
            a.href = act.href;
            if (/^https?:\\/\\//i.test(act.href)) {
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
            }
            chips.appendChild(a);
          } else if (act.message) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'c-chip';
            b.textContent = act.label;
            b.addEventListener('click', function() { sendPrompt(act.message, false, false); });
            chips.appendChild(b);
          }
        });
      }

      async function sendPrompt(messageText, silentUser, fromVoice) {
        const clean = String(messageText || '').trim();
        if (!clean || busy) return;
        busy = true;
        sendBtn.disabled = true;
        setPresence('Online • Typing...');
        if (!silentUser) appendBubble((fromVoice ? '🎙️ ' : '') + clean, 'user', false);
        const pending = appendTypingBubble();
        try {
          const res = await fetch('/v1/public/agent/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: clean,
              tableLabel: qsTable || undefined,
            }),
          });
          const json = await res.json().catch(function() { return { ok: false }; });
          if (!res.ok || !json.ok) {
            throw new Error((json.error && json.error.message) || 'Concierge temporarily unavailable.');
          }
          pending.textContent = json.data.reply;
          if (json.data.blocked) pending.classList.add('blocked');
          renderChips(json.data.quickActions || []);
          if (!silentUser && !json.data.blocked) {
            speakReply(json.data.reply);
          }
        } catch (err) {
          pending.textContent = (err && err.message) || 'Unable to reach concierge right now. Please try again.';
        } finally {
          busy = false;
          sendBtn.disabled = false;
          setPresence('Online • Replies Instantly');
          log.scrollTop = log.scrollHeight;
        }
      }

      if (ttsBtn) {
        ttsBtn.addEventListener('click', function() {
          voiceRepliesEnabled = !voiceRepliesEnabled;
          userExplicitlyMuted = !voiceRepliesEnabled;
          if (!voiceRepliesEnabled && typeof window.speechSynthesis !== 'undefined') {
            try { window.speechSynthesis.cancel(); } catch (_e) {}
          }
          updateTtsUi();
        });
      }

      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (micBtn) {
        if (!SpeechRec) {
          micBtn.addEventListener('click', function() {
            appendBubble('🎙️ Browser voice microphone is supported on Chrome, Edge, and Safari. You can also send voice notes directly on WhatsApp!', 'bot', false);
          });
        } else {
          recognition = new SpeechRec();
          recognition.lang = 'en-KE';
          recognition.interimResults = true;
          recognition.continuous = false;
          let finalTranscript = '';

          recognition.onstart = function() {
            isListening = true;
            finalTranscript = '';
            micBtn.classList.add('listening');
            input.placeholder = 'Listening... speak your order or question';
            setPresence('Online • Listening to voice...');
          };

          recognition.onresult = function(ev) {
            let interim = '';
            finalTranscript = '';
            for (let i = 0; i < ev.results.length; i++) {
              const seg = ev.results[i][0].transcript;
              if (ev.results[i].isFinal) finalTranscript += seg + ' ';
              else interim += seg;
            }
            input.value = (finalTranscript + interim).trim();
          };

          recognition.onerror = function(ev) {
            isListening = false;
            micBtn.classList.remove('listening');
            input.placeholder = 'Type or tap 🎙️ to speak...';
            setPresence('Online • Replies Instantly');
            if (ev && ev.error === 'not-allowed') {
              appendBubble('🎙️ Microphone permission is blocked in your browser settings. Allow microphone access or type your message below.', 'bot', false);
            }
          };

          recognition.onend = function() {
            isListening = false;
            micBtn.classList.remove('listening');
            input.placeholder = 'Type or tap 🎙️ to speak...';
            setPresence('Online • Replies Instantly');
            const spoken = input.value.trim();
            if (spoken && !busy) {
              if (!userExplicitlyMuted) {
                voiceRepliesEnabled = true;
                updateTtsUi();
              }
              input.value = '';
              sendPrompt(spoken, false, true);
            }
          };

          micBtn.addEventListener('click', function() {
            if (busy) return;
            if (isListening) {
              try { recognition.stop(); } catch (_e) {}
              return;
            }
            try {
              recognition.start();
            } catch (_e) {}
          });
        }
      }

      function toggleDrawer(forceOpen) {
        const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : !drawer.classList.contains('open');
        drawer.classList.toggle('open', shouldOpen);
        if (shouldOpen) {
          if (!initialized) {
            initialized = true;
            sendPrompt('Hi', true, false);
          }
          input.focus();
        } else if (isListening && recognition) {
          try { recognition.stop(); } catch (_e) {}
        }
      }

      fab.addEventListener('click', function() { toggleDrawer(); });
      closeBtn.addEventListener('click', function() { toggleDrawer(false); });
      form.addEventListener('submit', function(e) {
        e.preventDefault();
        const val = input.value.trim();
        if (!val) return;
        input.value = '';
        sendPrompt(val, false, false);
      });
    })();
  </script>`
      : ''
  }
  <script>
    const MONEY = ${JSON.stringify(moneyConfigFromTenant(tenant))};
    function fmtMoney(n) {
      const v = Number(n || 0);
      if (MONEY.currency === 'KES' && MONEY.exponent === 0) return 'KES ' + Math.round(v).toLocaleString();
      const major = v / Math.pow(10, MONEY.exponent);
      try {
        return new Intl.NumberFormat(MONEY.locale, { style: 'currency', currency: MONEY.currency, minimumFractionDigits: MONEY.exponent, maximumFractionDigits: MONEY.exponent }).format(major);
      } catch (_e) {
        return MONEY.currency + ' ' + major.toFixed(MONEY.exponent);
      }
    }
  </script>
  ${extraScript}
</body>
</html>`;
}

export function renderClientHubHtml(tenant: PublicTenantRow, seoHeadHtml = ''): string {
  const mode = tenant.industry_mode ?? 'hospitality';
  const statusBadge =
    mode === 'retail_pharmacy'
      ? `<span class="badge ok">Store &amp; Express Dispatch Open</span>`
      : mode === 'salon_clinic'
        ? `<span class="badge ok">Bookings &amp; Reception Open</span>`
        : mode === 'fleet_property'
          ? `<span class="badge ok">Instant Online Reservations Open</span>`
          : tenant.kitchen_open === 1
            ? `<span class="badge ok">Kitchen &amp; Bar Open</span>`
            : `<span class="badge warn">Bar Open &bull; Kitchen Closed</span>`;

  const copy =
    mode === 'retail_pharmacy'
      ? {
          heroSub: 'Browse products &amp; prescriptions below, pay securely via M-Pesa or Visa/Mastercard, and choose counter pickup or express rider delivery.',
          ctaPrimary: '🛒 Shop &amp; Order Online',
          orderTitle: 'Order Online for Pickup or Express Delivery',
          orderSub: 'Select pickup counter or delivery option, tap <strong>+</strong> on items, and confirm payment for instant packing.',
          locLabel: '1. Pickup Counter / Delivery Channel',
          defaultLoc: 'Click & Collect',
          searchPlaceholder: 'Search medicines, groceries, SKUs...',
        }
      : mode === 'salon_clinic'
        ? {
            heroSub: 'Browse treatments &amp; consultations below, pay via M-Pesa or Visa/Mastercard, and check in smoothly with zero reception queue.',
            ctaPrimary: '💈 Select Treatment / Service',
            orderTitle: 'Book &amp; Pre-Pay Treatments or Consultations',
            orderSub: 'Choose your preferred chair or consult room, tap <strong>+</strong> on your service, and confirm payment.',
            locLabel: '1. Preferred Chair / Consult Room',
            defaultLoc: 'Chair 1',
            searchPlaceholder: 'Search braiding, grooming, dental, consultations...',
          }
        : mode === 'fleet_property'
          ? {
              heroSub: 'Explore available 4x4 vehicles, safari packages &amp; executive stays below and lock your reservation via M-Pesa or Visa/Mastercard.',
              ctaPrimary: '🚗 Browse Fleet &amp; Units',
              orderTitle: 'Reserve Vehicles, Safari Packages &amp; Stays',
              orderSub: 'Select pickup point or unit check-in, choose quantity (days/nights), and confirm payment.',
              locLabel: '1. Pickup Point / Property Check-In',
              defaultLoc: 'Front Desk',
              searchPlaceholder: 'Search Prado, safari cruiser, furnished suites...',
            }
          : {
              heroSub: 'Tap your drinks &amp; dishes below, pay on your phone via M-Pesa or Visa/Mastercard, and relax while we bring everything to your table.',
              ctaPrimary: '🍹 Order to Table',
              orderTitle: 'Order Straight to Your Table',
              orderSub: 'Choose your table, tap <strong>+</strong> on what you want, and confirm payment. Kitchen &amp; Bar start preparing immediately.',
              locLabel: '1. Your Table',
              defaultLoc: 'VIP-1',
              searchPlaceholder: 'Search drinks, bottles, platters...',
            };

  const body = `
    <section class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <div>
          <h2>Welcome to ${esc(tenant.business_name)}</h2>
          <p class="muted">${copy.heroSub}</p>
        </div>
        ${statusBadge}
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;">
        <a class="btn btn-gold" href="#order-section">${copy.ctaPrimary}</a>
        <a class="btn btn-ghost" href="/join">⭐ Get Free VIP Card</a>
        <form id="lookupForm" style="display:flex;gap:8px;flex:1;min-width:220px;max-width:340px;">
          <input id="lookupCode" placeholder="Open VIP Card (e.g. VIP-84F2A1)" style="padding:9px 12px;" />
          <button class="btn btn-ghost" type="submit">Open</button>
        </form>
      </div>
    </section>

    <section class="card" id="order-section">
      <h2>${copy.orderTitle}</h2>
      <p class="muted">${copy.orderSub}</p>
      <div class="grid grid-3" style="margin-top:14px;">
        <div>
          <label for="tableSelect">${copy.locLabel}</label>
          <select id="tableSelect"><option value="${esc(copy.defaultLoc)}">${esc(copy.defaultLoc)}</option></select>
        </div>
        <div>
          <label for="guestName">2. Your First Name</label>
          <input id="guestName" placeholder="e.g. Alex" />
        </div>
        <div>
          <label for="guestPhone">3. Phone Number (M-Pesa / Updates)</label>
          <input id="guestPhone" placeholder="0712 345 678" inputmode="tel" />
        </div>
      </div>

      <input id="guestMenuSearch" placeholder="${esc(copy.searchPlaceholder)}" style="margin-top:14px;" />
      <div id="guestCatPills" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;"></div>

      <div id="menuList" class="grid grid-2" style="margin-top:14px;">
        <p class="muted">Loading menu...</p>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-top:18px;padding-top:14px;border-top:1px solid var(--border);">
        <div>
          <div class="muted">Your Order Total</div>
          <div id="cartTotal" style="font-size:1.4rem;font-weight:900;color:var(--gold);">KES 0</div>
        </div>
        <button id="placeOrderBtn" class="btn btn-gold" type="button" style="padding:13px 22px;font-size:0.98rem;">Continue to Payment &rarr;</button>
      </div>
      <div id="hubMsg" class="msg"></div>
    </section>
  `;

  const script = `<script>
    const SLUG = ${JSON.stringify(tenant.slug)};
    const cart = new Map();
    let menuItems = [];
    let guestActiveCat = 'ALL';
    let guestSearchQ = '';

    const qs = new URLSearchParams(location.search);
    const urlTable = qs.get('table');
    let activeAdCampaignRef = (qs.get('ad') || qs.get('utm_campaign') || '').trim().toUpperCase().slice(0, 64);
    try {
      if (activeAdCampaignRef) {
        sessionStorage.setItem('7star_ad_ref', activeAdCampaignRef);
      } else {
        activeAdCampaignRef = (sessionStorage.getItem('7star_ad_ref') || '').trim().toUpperCase().slice(0, 64);
      }
    } catch (_e) {}

    document.getElementById('lookupForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('lookupCode').value.trim().toUpperCase();
      if (code) location.href = '/card/' + encodeURIComponent(code);
    });

    function showMsg(text, ok) {
      const el = document.getElementById('hubMsg');
      el.textContent = text;
      el.className = 'msg show ' + (ok ? 'ok' : 'err');
    }

    function updateCartTotal() {
      let total = 0;
      for (const item of menuItems) {
        total += (cart.get(item.id) || 0) * item.price_kes;
      }
      document.getElementById('cartTotal').textContent = fmtMoney(total);
    }

    function renderGuestCategoryPills() {
      const box = document.getElementById('guestCatPills');
      if (!box) return;
      const cats = ['ALL'].concat(Array.from(new Set(menuItems.map(i => i.category))));
      box.innerHTML = cats.map(c =>
        '<button type="button" class="nav-btn' + (c === guestActiveCat ? ' active' : '') + '" data-gcat="' + c.replace(/"/g, '&quot;') + '" style="padding:6px 12px;border-radius:999px;cursor:pointer;">' +
        (c === 'ALL' ? 'All Items' : c.replace(/</g, '&lt;')) + '</button>'
      ).join('');
      box.querySelectorAll('[data-gcat]').forEach(b => {
        b.addEventListener('click', () => {
          guestActiveCat = b.getAttribute('data-gcat');
          renderGuestCategoryPills();
          renderMenu();
        });
      });
    }

    const searchInp = document.getElementById('guestMenuSearch');
    if (searchInp) {
      searchInp.addEventListener('input', (e) => {
        guestSearchQ = e.target.value.trim().toLowerCase();
        renderMenu();
      });
    }

    function renderMenu() {
      const container = document.getElementById('menuList');
      if (!menuItems.length) {
        container.innerHTML = '<p class="muted">No menu items currently available.</p>';
        return;
      }
      const filtered = menuItems.filter(item => {
        if (guestActiveCat !== 'ALL' && item.category !== guestActiveCat) return false;
        if (guestSearchQ && (item.name + ' ' + item.category).toLowerCase().indexOf(guestSearchQ) === -1) return false;
        return true;
      });
      container.innerHTML = '';
      if (!filtered.length) {
        container.innerHTML = '<p class="muted">No items match your search.</p>';
        return;
      }
      for (const item of filtered) {
        const qty = cart.get(item.id) || 0;
        const maxQty = item.stock_qty !== null && item.stock_qty !== undefined ? Math.min(20, Number(item.stock_qty)) : 20;
        const lowBadge = item.stock_qty !== null && item.stock_qty !== undefined && item.stock_qty <= (item.low_stock_threshold ?? 3)
          ? ' &bull; <span style="color:#FDE68A;font-weight:700;">Only ' + item.stock_qty + ' left</span>'
          : '';
        const row = document.createElement('div');
        row.className = 'menu-row';
        row.innerHTML =
          '<div>' +
            '<div style="font-weight:700;">' + item.name.replace(/</g, '&lt;') + '</div>' +
            '<div class="muted">' + item.category.replace(/</g, '&lt;') + ' &bull; ' + item.station.toUpperCase() + ' &bull; <strong style="color:#E5C07B;">' + fmtMoney(item.price_kes) + '</strong>' + lowBadge + '</div>' +
          '</div>' +
          '<div class="qty-box">' +
            '<button type="button" class="qty-btn" data-act="dec" data-id="' + item.id + '">-</button>' +
            '<span style="min-width:22px;text-align:center;font-weight:700;">' + qty + '</span>' +
            '<button type="button" class="qty-btn" data-act="inc" data-max="' + maxQty + '" data-id="' + item.id + '">+</button>' +
          '</div>';
        container.appendChild(row);
      }
      container.querySelectorAll('.qty-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-id');
          const act = btn.getAttribute('data-act');
          const maxCap = Number(btn.getAttribute('data-max') || 20);
          const cur = cart.get(id) || 0;
          const next = act === 'inc' ? Math.min(maxCap, cur + 1) : Math.max(0, cur - 1);
          if (next === 0) cart.delete(id); else cart.set(id, next);
          renderMenu();
          updateCartTotal();
        });
      });
    }

    async function loadVenue() {
      try {
        const res = await fetch('/v1/public/venue');
        const json = await res.json();
        if (!json.ok) throw new Error(json.error?.message || 'Unable to load venue');
        menuItems = json.data.menu || [];
        const sel = document.getElementById('tableSelect');
        const tables = [];
        for (const z of (json.data.zones || [])) {
          String(z.tables_csv || '').split(',').map(s => s.trim()).filter(Boolean).forEach(t => tables.push(t + ' (' + z.name + ')'));
        }
        if (tables.length) {
          sel.innerHTML = tables.map((t) => {
            const val = t.split(' ')[0];
            return '<option value="' + val + '">' + t.replace(/</g, '&lt;') + '</option>';
          }).join('');
        }
        if (urlTable) {
          const opt = Array.from(sel.options).find(o => o.value.toUpperCase() === urlTable.toUpperCase());
          if (opt) sel.value = opt.value;
          else {
            const custom = document.createElement('option');
            custom.value = urlTable; custom.textContent = urlTable; custom.selected = true;
            sel.prepend(custom);
          }
        }
        renderGuestCategoryPills();
        renderMenu();
        updateCartTotal();
      } catch (err) {
        showMsg(err.message || 'Failed to load menu', false);
      }
    }

    document.getElementById('placeOrderBtn').addEventListener('click', async () => {
      const items = Array.from(cart.entries()).map(([menuItemId, quantity]) => ({ menuItemId, quantity }));
      const guestName = document.getElementById('guestName').value.trim();
      const guestPhone = document.getElementById('guestPhone').value.trim();
      const tableLabel = document.getElementById('tableSelect').value;
      if (!items.length) return showMsg('Add at least one drink or dish before placing an order.', false);
      if (guestName.length < 2) return showMsg('Enter your name so servers can deliver to your table.', false);
      if (guestPhone.length < 9) return showMsg('Enter your M-Pesa phone number (e.g. 0712 345 678).', false);

      const btn = document.getElementById('placeOrderBtn');
      btn.disabled = true;
      try {
        const orderPayload = {
          tenantSlug: SLUG,
          idempotencyKey: 'pub_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10),
          tableLabel,
          guestName,
          guestPhone,
          items
        };
        if (activeAdCampaignRef) {
          orderPayload.adCampaignRef = activeAdCampaignRef;
        }
        const res = await fetch('/v1/public/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(orderPayload)
        });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'Could not create order');
        location.href = '/pay?order=' + encodeURIComponent(json.data.order.id) + '&phone=' + encodeURIComponent(guestPhone);
      } catch (err) {
        showMsg(err.message || 'Order failed', false);
        btn.disabled = false;
      }
    });

    loadVenue();
  </script>`;

  return baseShell(tenant, 'VIP Club & Table Menu', body, script, 'hub', seoHeadHtml);
}

export function renderClientJoinHtml(tenant: PublicTenantRow): string {
  const body = `
    <section class="card">
      <div id="tableBanner" style="margin-bottom:10px;display:none;">
        <span class="badge ok" id="tableBadge">Table QR Detected</span>
      </div>
      <h2>Join ${esc(tenant.business_name)} VIP Club</h2>
      <p class="muted">Register in 15 seconds to earn loyalty points on every visit, enjoy birthday perks, and get your digital VIP pass.</p>
      <form id="joinForm" style="margin-top:14px;">
        <label for="fullName">Full Name</label>
        <input id="fullName" required placeholder="e.g. Alex Kamau" />

        <label for="phone">Mobile Number (WhatsApp / M-Pesa)</label>
        <input id="phone" required inputmode="tel" placeholder="0712 345 678" />

        <label for="birthDate">Birthdate (unlocks Birthday VIP perks)</label>
        <input id="birthDate" type="date" />

        <label for="tableLabel">Current Table (optional)</label>
        <input id="tableLabel" placeholder="e.g. VIP-1" />

        <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;">
          <button id="joinBtn" class="btn btn-gold" type="submit">Activate My VIP Pass &amp; Wallet Card</button>
          <a class="btn btn-ghost" href="/">Browse Menu</a>
        </div>
      </form>
      <div id="joinMsg" class="msg"></div>
      <div id="joinResult" style="margin-top:16px;display:none;" class="vip-pass">
        <div class="badge ok">VIP Membership Active</div>
        <h3 id="resName" style="margin-top:10px;font-size:1.25rem;"></h3>
        <p class="muted" id="resMeta"></p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;">
          <a id="openCardLink" class="btn btn-gold" href="#">Open My VIP Pass</a>
          <a class="btn btn-ghost" href="/">Order to Table</a>
        </div>
      </div>
    </section>
  `;

  const script = `<script>
    const SLUG = ${JSON.stringify(tenant.slug)};
    const qs = new URLSearchParams(location.search);
    const tbl = qs.get('table') || '';
    const ref = qs.get('ref') || '';
    if (tbl) {
      document.getElementById('tableLabel').value = tbl;
      document.getElementById('tableBanner').style.display = 'block';
      document.getElementById('tableBadge').textContent = 'Table QR: ' + tbl;
    }

    document.getElementById('joinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('joinBtn');
      const msg = document.getElementById('joinMsg');
      msg.className = 'msg';
      btn.disabled = true;
      try {
        const body = {
          tenantSlug: SLUG,
          fullName: document.getElementById('fullName').value.trim(),
          phone: document.getElementById('phone').value.trim(),
        };
        const bd = document.getElementById('birthDate').value;
        if (bd) body.birthDate = bd;
        const tl = document.getElementById('tableLabel').value.trim();
        if (tl) body.tableLabel = tl;
        if (ref) body.referredBy = ref;

        const res = await fetch('/v1/public/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'Registration failed');
        const d = json.data;
        document.getElementById('resName').textContent = d.fullName + ' (' + d.cardCode + ')';
        document.getElementById('resMeta').textContent =
          (d.isNewMember ? 'Welcome! +50 VIP points credited.' : 'Welcome back! Profile synced.') +
          ' Tier: ' + String(d.vipTier || 'bronze').toUpperCase() + ' • Points: ' + d.loyaltyPoints;
        document.getElementById('openCardLink').href = '/card/' + encodeURIComponent(d.cardCode);
        document.getElementById('joinResult').style.display = 'block';
        msg.textContent = 'Welcome! Tap below to open your live VIP pass.';
        msg.className = 'msg show ok';
      } catch (err) {
        msg.textContent = err.message || 'Unable to register right now.';
        msg.className = 'msg show err';
      } finally {
        btn.disabled = false;
      }
    });
  </script>`;

  return baseShell(tenant, 'VIP Registration', body, script, 'join');
}

export function renderClientCardHtml(tenant: PublicTenantRow, cardCode: string): string {
  const cleanCode = esc(cardCode.trim().toUpperCase());
  const body = `
    <section class="vip-pass">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
        <div>
          <span class="badge ok" id="tierBadge">Loading VIP Pass...</span>
          <h2 id="guestTitle" style="margin-top:10px;font-size:1.45rem;">${cleanCode}</h2>
          <p class="muted" id="guestSub">${esc(tenant.business_name)} &bull; ${esc(tenant.location)}</p>
        </div>
        <div style="text-align:right;">
          <div class="muted">Loyalty Points</div>
          <div id="pointsVal" style="font-size:1.7rem;font-weight:900;color:var(--gold);">—</div>
        </div>
      </div>

      <div style="text-align:center;margin-top:14px;">
        <div class="qr-frame">
          <img id="qrImg" alt="Live Rotating VIP QR" width="210" height="210" style="display:block;border-radius:8px;" />
          <div id="qrCodeLabel" style="color:#0B0D12;font-weight:800;font-size:0.85rem;margin-top:6px;">${cleanCode}</div>
        </div>
        <div style="font-size:0.8rem;font-weight:800;color:#86EFAC;margin-bottom:4px;" id="eatClock">Live Pass &bull; Checking time...</div>
        <div class="muted" id="timerText">Live Member Pass &bull; Refreshes automatically every 2 minutes</div>
        <div class="progress-track"><div id="timerBar" class="progress-bar" style="width:100%;"></div></div>
      </div>

      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:18px;">
        <button id="walletBtn" type="button" class="btn btn-gold">Save to Google Wallet</button>
        <a class="btn btn-ghost" href="/">Order to Table</a>
      </div>
      <div id="cardMsg" class="msg"></div>
    </section>
  `;

  const script = `<script>
    const CARD_CODE = ${JSON.stringify(cardCode.trim().toUpperCase())};
    let remaining = 120;
    let tickTimer = null;

    async function loadCard() {
      const msg = document.getElementById('cardMsg');
      try {
        const res = await fetch('/v1/public/card/' + encodeURIComponent(CARD_CODE));
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'VIP card not found');
        const d = json.data;
        document.getElementById('tierBadge').textContent = String(d.guest.vipTier).toUpperCase() + ' VIP MEMBER';
        document.getElementById('guestTitle').textContent = d.guest.fullName;
        document.getElementById('pointsVal').textContent = Number(d.guest.loyaltyPoints).toLocaleString();
        document.getElementById('qrCodeLabel').textContent = d.guest.cardCode;
        document.getElementById('qrImg').src = d.rotatingQr.qrDataUri;
        const updateEatClock = () => {
          const clockEl = document.getElementById('eatClock');
          if (!clockEl) return;
          const eatNow = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Africa/Nairobi',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          }).format(new Date());
          clockEl.textContent = '● Live Pass • ' + eatNow + ' EAT';
        };
        updateEatClock();
        remaining = Math.max(5, Number(d.rotatingQr.expiresInSeconds || 120));
        if (tickTimer) clearInterval(tickTimer);
        tickTimer = setInterval(() => {
          remaining = Math.max(0, remaining - 1);
          updateEatClock();
          document.getElementById('timerText').textContent =
            'Live Member Pass • refreshes in ' + remaining + 's';
          document.getElementById('timerBar').style.width = Math.round((remaining / 120) * 100) + '%';
          if (remaining <= 0) {
            clearInterval(tickTimer);
            loadCard();
          }
        }, 1000);
      } catch (err) {
        msg.textContent = err.message || 'Unable to load VIP card.';
        msg.className = 'msg show err';
      }
    }

    document.getElementById('walletBtn').addEventListener('click', async () => {
      const btn = document.getElementById('walletBtn');
      const msg = document.getElementById('cardMsg');
      btn.disabled = true;
      try {
        const res = await fetch('/v1/public/card/' + encodeURIComponent(CARD_CODE) + '/wallet-link');
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'Unable to prepare Google Wallet pass');
        const w = json.data;
        if (w.mode === 'live_signed' && w.saveUrl) {
          msg.textContent = 'Opening Google Wallet pass...';
          msg.className = 'msg show ok';
          window.open(w.saveUrl, '_blank', 'noopener');
        } else {
          msg.textContent = 'Your VIP pass is active! Bookmark or add this page to your phone Home Screen for quick check-in.';
          msg.className = 'msg show ok';
        }
      } catch (err) {
        msg.textContent = err.message || 'Unable to load Google Wallet pass right now.';
        msg.className = 'msg show err';
      } finally {
        btn.disabled = false;
      }
    });

    loadCard();
  </script>`;

  return baseShell(tenant, `VIP Pass ${cleanCode}`, body, script, 'card');
}

export function renderClientPayHtml(tenant: PublicTenantRow): string {
  const hasMpesa = (tenant.country_code ?? 'KE') === 'KE';
  const body = `
    <section class="card">
      <h2>${hasMpesa ? 'Complete Your Payment — M-Pesa or Card' : 'Complete Your Payment'}</h2>
      <p class="muted">Your order goes straight to our team as soon as your payment is confirmed.</p>

      <div id="orderBox" style="margin-top:14px;">
        <p class="muted">Enter an Order ID or place an order from the <a href="/" style="color:var(--gold);text-decoration:underline;">Table Menu</a>.</p>
      </div>

      <form id="stkForm" style="margin-top:14px;display:none;">
        <div class="grid grid-2">
          <div class="card" style="background:var(--bg2);margin-bottom:0;${hasMpesa ? '' : 'display:none;'}">
            <h3>📲 Option 1: M-Pesa STK Push</h3>
            <label for="mpesaPhone">M-Pesa Number to Prompt</label>
            <input id="mpesaPhone" inputmode="tel" placeholder="0712 345 678" />
            <div id="stkStep1" style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;">
              <button id="reviewPayBtn" class="btn btn-gold" type="button">Pay via M-Pesa STK</button>
              <button id="refreshBtn" class="btn btn-ghost" type="button">Check Status</button>
            </div>
            <div id="stkConfirmBox" class="card" style="margin-top:12px;display:none;background:var(--card);border-color:rgba(229,192,123,0.45);margin-bottom:0;">
              <div style="font-weight:800;margin-bottom:6px;">Confirm M-Pesa Payment</div>
              <div id="stkConfirmSummary" class="muted" style="margin-bottom:12px;"></div>
              <div style="display:flex;gap:10px;flex-wrap:wrap;">
                <button id="stkBtn" class="btn btn-gold" type="submit">Confirm &amp; Prompt This Number</button>
                <button id="changePhoneBtn" class="btn btn-ghost" type="button">Type Different Number</button>
              </div>
            </div>
          </div>

          <div class="card" style="background:var(--bg2);margin-bottom:0;">
            <h3>💳 ${hasMpesa ? 'Option 2: ' : ''}Visa / Mastercard / Apple Pay</h3>
            <p class="muted">Visiting from abroad or paying on corporate card? Settle securely in ${esc(moneyConfigFromTenant(tenant).currency)} with instant table dispatch.</p>
            <label for="cardEmail">Receipt Email (Optional)</label>
            <input id="cardEmail" type="email" placeholder="guest@example.com" />
            <div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;">
              <button id="cardCheckoutBtn" class="btn" type="button" style="width:100%;">💳 Pay by Visa / Mastercard / Apple Pay</button>
            </div>
          </div>
        </div>
      </form>

      <div id="ticketsBox" style="margin-top:16px;display:none;" class="card">
        <h3>Live Station Dispatch Status</h3>
        <div id="ticketsList" class="grid" style="margin-top:8px;"></div>
      </div>

      <div id="payMsg" class="msg"></div>
    </section>
  `;

  const script = `<script>
    const qs = new URLSearchParams(location.search);
    const orderId = qs.get('order') || '';
    const presetPhone = qs.get('phone') || '';
    const callbackCardRef = qs.get('session_id') || qs.get('card_ref') || qs.get('reference') || qs.get('trxref') || '';
    const callbackTrackingId = qs.get('OrderTrackingId') || '';
    const autoCard = qs.get('autocard') === '1';
    if (presetPhone) document.getElementById('mpesaPhone').value = presetPhone;
    let pollHandle = null;
    let autoCardTriggered = false;

    function showPayMsg(text, ok) {
      const el = document.getElementById('payMsg');
      el.textContent = text;
      el.className = 'msg show ' + (ok ? 'ok' : 'err');
    }

    let currentRemainingKes = 0;

    async function refreshOrder() {
      if (!orderId) return;
      try {
        const res = await fetch('/v1/public/orders/' + encodeURIComponent(orderId));
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'Order not found');
        const { order, items, tickets } = json.data;
        const badgeCls = order.status === 'paid' || order.status === 'dispatched' ? 'ok' : 'warn';
        const totalKes = Math.max(0, Number(order.total_kes || 0));
        const paidKes = Math.max(0, Number(order.paid_kes || 0));
        const remainingKes = Math.max(0, totalKes - paidKes);
        currentRemainingKes = remainingKes;
        const lines = (items || []).map(i =>
          '<div class="menu-row"><span>' + i.quantity + 'x ' + i.item_name.replace(/</g, '&lt;') + '</span><strong>' + fmtMoney(Number(i.line_total_kes)) + '</strong></div>'
        ).join('');
        const amountSummary = remainingKes > 0 && paidKes > 0
          ? 'Remaining to Pay: ' + fmtMoney(remainingKes) + ' <span class="muted">(Paid ' + fmtMoney(paidKes) + ' of ' + fmtMoney(totalKes) + ')</span>'
          : remainingKes > 0
            ? 'Remaining to Pay: ' + fmtMoney(remainingKes)
            : 'Settled in Full: ' + fmtMoney(totalKes);
        document.getElementById('orderBox').innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">' +
            '<div><strong>' + order.order_ref + '</strong> &bull; Table ' + order.table_label.replace(/</g, '&lt;') + ' &bull; ' + order.guest_name.replace(/</g, '&lt;') + '</div>' +
            '<span class="badge ' + badgeCls + '">' + String(order.status).toUpperCase() + '</span>' +
          '</div>' +
          '<div class="grid">' + lines + '</div>' +
          '<div style="margin-top:12px;font-size:1.25rem;font-weight:900;color:var(--gold);">' + amountSummary +
          (order.mpesa_receipt ? ' &bull; Receipt: ' + order.mpesa_receipt : '') + '</div>';

        const showPayForm = order.status === 'pending_payment' && remainingKes > 0;
        document.getElementById('stkForm').style.display = showPayForm ? 'block' : 'none';
        if (!showPayForm) {
          document.getElementById('stkConfirmBox').style.display = 'none';
          document.getElementById('stkStep1').style.display = 'flex';
        }

        if (tickets && tickets.length) {
          document.getElementById('ticketsBox').style.display = 'block';
          document.getElementById('ticketsList').innerHTML = tickets.map(t =>
            '<div class="menu-row"><div><strong>' + String(t.station).toUpperCase() + '</strong><div class="muted">' + t.items_summary.replace(/</g, '&lt;') + '</div></div><span class="badge ok">' + String(t.status).toUpperCase() + '</span></div>'
          ).join('');
          if (pollHandle) { clearInterval(pollHandle); pollHandle = null; }
          showPayMsg('Payment confirmed! Your order is now being prepared.', true);
        }
      } catch (err) {
        showPayMsg(err.message || 'Unable to load order', false);
      }
    }

    document.getElementById('reviewPayBtn').addEventListener('click', () => {
      const phoneInput = document.getElementById('mpesaPhone');
      const phoneVal = phoneInput.value.trim();
      if (phoneVal.replace(/\\D/g, '').length < 9) {
        phoneInput.focus();
        return showPayMsg('Enter the M-Pesa number to prompt (e.g. 0712 345 678).', false);
      }
      document.getElementById('stkConfirmSummary').innerHTML =
        'Send M-Pesa STK prompt for <strong>' + fmtMoney(Number(currentRemainingKes)) + '</strong> (remaining balance) to <strong>' + phoneVal.replace(/</g, '&lt;') + '</strong>?';
      document.getElementById('stkStep1').style.display = 'none';
      document.getElementById('stkConfirmBox').style.display = 'block';
    });

    document.getElementById('changePhoneBtn').addEventListener('click', () => {
      document.getElementById('stkConfirmBox').style.display = 'none';
      document.getElementById('stkStep1').style.display = 'flex';
      const phoneInput = document.getElementById('mpesaPhone');
      phoneInput.focus();
      phoneInput.select();
    });

    document.getElementById('mpesaPhone').addEventListener('input', () => {
      if (document.getElementById('stkConfirmBox').style.display === 'block') {
        document.getElementById('stkConfirmBox').style.display = 'none';
        document.getElementById('stkStep1').style.display = 'flex';
      }
    });

    document.getElementById('stkForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (document.getElementById('stkConfirmBox').style.display !== 'block') {
        document.getElementById('reviewPayBtn').click();
        return;
      }
      const btn = document.getElementById('stkBtn');
      btn.disabled = true;
      try {
        const res = await fetch('/v1/public/orders/' + encodeURIComponent(orderId) + '/mpesa-stk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: document.getElementById('mpesaPhone').value.trim() })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'STK initiation failed');
        showPayMsg(json.data.message + ' (CheckoutRef: ' + json.data.checkoutRequestId + ')', true);
        if (!pollHandle) pollHandle = setInterval(refreshOrder, 3500);
      } catch (err) {
        showPayMsg(err.message || 'STK failed', false);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('cardCheckoutBtn').addEventListener('click', async () => {
      if (!orderId) return showPayMsg('Place an order from the Table Menu first.', false);
      const btn = document.getElementById('cardCheckoutBtn');
      btn.disabled = true;
      try {
        const emailVal = document.getElementById('cardEmail').value.trim();
        const res = await fetch('/v1/public/orders/' + encodeURIComponent(orderId) + '/card-checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerEmail: emailVal || undefined }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'Card checkout unavailable');
        if (json.data.mode === 'card_live' && json.data.checkoutUrl) {
          showPayMsg('Redirecting securely to Visa / Mastercard gateway...', true);
          location.href = json.data.checkoutUrl;
          return;
        }
        showPayMsg(json.data.message || 'Use M-Pesa STK on the left while card gateway credentials are being activated.', false);
      } catch (err) {
        showPayMsg(err.message || 'Unable to start card checkout', false);
      } finally {
        btn.disabled = false;
      }
    });

    async function verifyReturnedCardIfPresent() {
      if (!orderId || (!callbackCardRef && !callbackTrackingId)) return;
      try {
        showPayMsg('Verifying your Visa / Mastercard payment with venue ledger...', true);
        const res = await fetch('/v1/public/orders/' + encodeURIComponent(orderId) + '/card-verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reference: callbackCardRef || callbackTrackingId,
            orderTrackingId: callbackTrackingId || undefined,
          }),
        });
        const json = await res.json();
        if (res.ok && json.ok && json.data.settled) {
          showPayMsg('Card payment verified (' + json.data.providerReceipt + ')! Firing Kitchen & Bar tickets...', true);
        }
      } catch {}
    }

    document.getElementById('refreshBtn').addEventListener('click', refreshOrder);
    verifyReturnedCardIfPresent().finally(() => {
      refreshOrder().then(() => {
        if (autoCard && !autoCardTriggered && currentRemainingKes > 0) {
          autoCardTriggered = true;
          document.getElementById('cardEmail').focus();
        }
      });
    });
  </script>`;

  return baseShell(tenant, 'Order Payment', body, script, 'pay');
}

export function renderClientOpsHtml(tenant: PublicTenantRow): string {
  const origin = getTenantClientOrigin(tenant);
  const body = `
    <section class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
        <div>
          <h2>${esc(tenant.business_name)} — Staff Sign In</h2>
          <p class="muted">Sign in below for quick floor check-ins, or open the full Business Hub for orders, stock, team &amp; reports.</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <a href="/pos" class="btn btn-gold" style="padding:9px 14px;font-size:0.86rem;">🚀 Open Full Business Hub (/pos)</a>
          <span class="badge warn" id="opsAuthBadge">Not Signed In</span>
        </div>
      </div>

      <div id="opsRoleChips" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:12px;">
        <button type="button" class="btn btn-ghost" style="padding:6px 11px;font-size:0.8rem;" data-ops-role="owner">👑 Owner</button>
        <button type="button" class="btn btn-ghost" style="padding:6px 11px;font-size:0.8rem;" data-ops-role="manager">👔 Manager</button>
        <button type="button" class="btn btn-ghost" style="padding:6px 11px;font-size:0.8rem;" data-ops-role="cashier">💵 Cashier</button>
        <button type="button" class="btn btn-ghost" style="padding:6px 11px;font-size:0.8rem;" data-ops-role="bar">🍸 Bar</button>
        <button type="button" class="btn btn-ghost" style="padding:6px 11px;font-size:0.8rem;" data-ops-role="kitchen">🍳 Kitchen</button>
        <button type="button" class="btn btn-ghost" style="padding:6px 11px;font-size:0.8rem;" data-ops-role="gate">🛡 Gate</button>
      </div>

      <form id="opsLoginForm" action="javascript:void(0)" class="grid grid-3" style="margin-top:10px;">
        <div>
          <label for="opsUser">Username</label>
          <input id="opsUser" value="owner" autocomplete="username" placeholder="owner / cashier / kitchen / gate" required />
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <label for="opsPass">Password</label>
            <a href="/pos?forgot=1" style="font-size:12px;color:var(--gold);text-decoration:none;font-weight:700;">Forgot password?</a>
          </div>
          <div style="display:flex;gap:6px;">
            <input id="opsPass" type="password" autocomplete="current-password" placeholder="Enter your password" required />
            <button id="opsTogglePass" class="btn btn-ghost" type="button" style="padding:0 12px;font-size:0.8rem;">👁 Show</button>
          </div>
        </div>
        <div style="display:flex;align-items:flex-end;gap:8px;">
          <button id="opsSignInBtn" class="btn btn-gold" type="submit" style="width:100%;">Sign In &rarr;</button>
        </div>
      </form>

      <form id="opsMfaForm" action="javascript:void(0)" style="display:none;margin-top:12px;max-width:360px;">
        <label for="opsMfaCode">6-Digit Verification Code</label>
        <div style="display:flex;gap:8px;">
          <input id="opsMfaCode" inputmode="numeric" placeholder="123456" required />
          <button class="btn btn-gold" type="submit">Verify</button>
        </div>
      </form>

      <div id="opsMsg" class="msg"></div>
    </section>

    <section id="opsWorkspace" style="display:none;">
      <div class="grid grid-3" id="opsKpis" style="margin-bottom:14px;"></div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <h3>Customer Ordering &amp; Membership QR Codes</h3>
          <div style="display:flex;gap:8px;">
            <a href="/pos" class="btn btn-gold">Open Full Business Hub &rarr;</a>
            <button id="opsLogoutBtn" class="btn btn-ghost" type="button">Log Out</button>
          </div>
        </div>
        <p class="muted" style="margin-bottom:12px;">Print or share these QR codes for your guests at <strong>${esc(origin)}</strong>.</p>
        <div class="grid grid-2" id="qrStudioGrid"></div>
      </div>

      <div class="grid grid-2">
        <div class="card">
          <h3>Active Paid Orders</h3>
          <div id="opsTickets" class="grid" style="margin-top:10px;"><p class="muted">Loading...</p></div>
        </div>
        <div class="card">
          <h3>VIP Door Pass Check-In</h3>
          <label for="doorScanInput">Scan or Paste Guest VIP Pass Link / Code</label>
          <input id="doorScanInput" placeholder="https://${esc(origin.replace(/^https:\/\//, ''))}/door?code=..." />
          <button id="doorVerifyBtn" class="btn" type="button" style="margin-top:10px;">Check Pass &amp; Admit</button>
          <div id="doorResult" class="msg"></div>
        </div>
      </div>
    </section>
  `;

  const script = `<script>
    const TENANT_SLUG = ${JSON.stringify(tenant.slug)};
    const CLIENT_ORIGIN = ${JSON.stringify(origin)};
    const TOKEN_KEY = '7star_ops_token_' + TENANT_SLUG;
    const REFRESH_KEY = '7star_ops_refresh_' + TENANT_SLUG;
    let token = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
    let pendingMfa = '';

    function saveOpsTokens(acc, ref) {
      token = acc || '';
      try {
        if (token) {
          localStorage.setItem(TOKEN_KEY, token);
          sessionStorage.setItem(TOKEN_KEY, token);
        }
        if (ref) {
          localStorage.setItem(REFRESH_KEY, ref);
          sessionStorage.setItem(REFRESH_KEY, ref);
        }
      } catch {}
    }

    function clearOpsTokens() {
      token = '';
      try {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(REFRESH_KEY);
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(REFRESH_KEY);
      } catch {}
    }

    function showOpsMsg(text, ok) {
      const el = document.getElementById('opsMsg');
      el.textContent = text;
      el.className = 'msg show ' + (ok ? 'ok' : 'err');
    }

    async function api(path, opts = {}) {
      const headers = { ...(opts.headers || {}) };
      if (token) headers.Authorization = 'Bearer ' + token;
      if (opts.body) headers['Content-Type'] = 'application/json';
      const res = await fetch(path, { ...opts, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
      const json = await res.json().catch(() => ({ ok: false }));
      if (!res.ok || !json.ok) throw new Error(json.error?.message || ('HTTP ' + res.status));
      return json.data;
    }

    document.getElementById('opsRoleChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ops-role]');
      if (!btn) return;
      document.getElementById('opsUser').value = btn.getAttribute('data-ops-role');
      document.getElementById('opsPass').focus();
    });

    document.getElementById('opsTogglePass').addEventListener('click', (e) => {
      const inp = document.getElementById('opsPass');
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      e.currentTarget.textContent = show ? '🙈 Hide' : '👁 Show';
    });

    function renderQrStudio() {
      const links = [
        { label: 'VIP Club Signup QR', url: CLIENT_ORIGIN + '/join' },
        { label: 'Table VIP + Menu QR (VIP-1)', url: CLIENT_ORIGIN + '/join?table=VIP-1' },
        { label: 'Customer Menu & Ordering QR', url: CLIENT_ORIGIN + '/?table=VIP-1' },
        { label: 'Direct Payment Page QR', url: CLIENT_ORIGIN + '/pay' },
      ];
      document.getElementById('qrStudioGrid').innerHTML = links.map(l =>
        '<div class="menu-row" style="align-items:center;">' +
          '<div><strong>' + l.label + '</strong><div class="muted" style="word-break:break-all;font-size:0.78rem;">' + l.url + '</div></div>' +
          '<img width="74" height="74" style="background:#fff;padding:4px;border-radius:8px;" src="/v1/public/qr.svg?data=' + encodeURIComponent(l.url) + '" alt="' + l.label + '" />' +
        '</div>'
      ).join('');
    }

    async function loadWorkspace() {
      try {
        const me = await api('/v1/auth/me');
        const badge = document.getElementById('opsAuthBadge');
        badge.textContent = me.staff.username + ' • Signed In';
        badge.className = 'badge ok';
        document.getElementById('opsLoginForm').style.display = 'none';
        document.getElementById('opsMfaForm').style.display = 'none';
        document.getElementById('opsRoleChips').style.display = 'none';
        document.getElementById('opsWorkspace').style.display = 'block';
        renderQrStudio();

        try {
          const dash = await api('/v1/dashboard');
          document.getElementById('opsKpis').innerHTML =
            '<div class="card"><h4>Paid Sales</h4><div style="font-size:1.4rem;font-weight:900;color:var(--gold);">' + fmtMoney(Number(dash.revenue?.settled_revenue_kes || 0)) + '</div></div>' +
            '<div class="card"><h4>Active Orders</h4><div style="font-size:1.4rem;font-weight:900;">' + (dash.tickets?.open_tickets || 0) + '</div></div>' +
            '<div class="card"><h4>24h Guest Check-Ins</h4><div style="font-size:1.4rem;font-weight:900;color:var(--green);">' + (dash.door?.admissions_24h || 0) + '</div></div>';
        } catch {}

        try {
          const tData = await api('/v1/stations/tickets?status=active');
          const list = tData.tickets || [];
          document.getElementById('opsTickets').innerHTML = list.length
            ? list.map(t =>
                '<div class="menu-row"><div><strong>' + String(t.station).toUpperCase() + ' (' + t.table_label + ')</strong><div class="muted">' + t.items_summary.replace(/</g, '&lt;') + '</div></div>' +
                '<button class="btn btn-ghost" data-tid="' + t.id + '">Mark Ready</button></div>'
              ).join('')
            : '<p class="muted">All orders are served — 0 active orders waiting.</p>';
          document.querySelectorAll('[data-tid]').forEach(b => {
            b.addEventListener('click', async () => {
              await api('/v1/stations/tickets/' + b.getAttribute('data-tid'), { method: 'PATCH', body: { status: 'dispatched' } });
              loadWorkspace();
            });
          });
        } catch {
          document.getElementById('opsTickets').innerHTML = '<p class="muted">Open the full Business Hub above for your role tools.</p>';
        }
      } catch (err) {
        clearOpsTokens();
        document.getElementById('opsLoginForm').style.display = 'grid';
        document.getElementById('opsRoleChips').style.display = 'flex';
        document.getElementById('opsWorkspace').style.display = 'none';
      }
    }

    document.getElementById('opsLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('opsSignInBtn');
      btn.disabled = true;
      try {
        const rawPass = document.getElementById('opsPass').value;
        const data = await api('/v1/auth/login', {
          method: 'POST',
          body: {
            tenantSlug: TENANT_SLUG,
            username: document.getElementById('opsUser').value.trim(),
            password: rawPass.trim() || rawPass,
            deviceLabel: 'Staff-Portal'
          }
        });
        if ((data.mfaRequired || data.requires2fa) && data.mfaChallengeToken) {
          pendingMfa = data.mfaChallengeToken;
          document.getElementById('opsLoginForm').style.display = 'none';
          document.getElementById('opsMfaForm').style.display = 'block';
          showOpsMsg('Enter your 6-digit verification code to finish signing in.', true);
          return;
        }
        saveOpsTokens(data.accessToken, data.refreshToken);
        showOpsMsg('Signed in! Loading your workspace...', true);
        loadWorkspace();
      } catch (err) {
        showOpsMsg(err.message || 'Incorrect username or password.', false);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('opsMfaForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await api('/v1/auth/2fa/verify-login', {
          method: 'POST',
          body: {
            mfaChallengeToken: pendingMfa,
            code: document.getElementById('opsMfaCode').value.trim(),
          }
        });
        saveOpsTokens(data.accessToken, data.refreshToken);
        loadWorkspace();
      } catch (err) {
        showOpsMsg(err.message || 'Invalid verification code.', false);
      }
    });

    document.getElementById('opsLogoutBtn').addEventListener('click', async () => {
      try { await api('/v1/auth/logout', { method: 'POST' }); } catch {}
      clearOpsTokens();
      location.reload();
    });

    document.getElementById('doorVerifyBtn').addEventListener('click', async () => {
      const box = document.getElementById('doorResult');
      try {
        const res = await api('/v1/door/verify', {
          method: 'POST',
          body: { raw: document.getElementById('doorScanInput').value.trim() }
        });
        box.textContent = (res.admitted ? 'APPROVED: ' : 'DECLINED: ') + res.verificationStatus + (res.guestName ? ' — ' + res.guestName : '');
        box.className = 'msg show ' + (res.admitted ? 'ok' : 'err');
      } catch (err) {
        box.textContent = err.message;
        box.className = 'msg show err';
      }
    });

    if (token) loadWorkspace();
  </script>`;

  return baseShell(tenant, 'Staff Sign In', body, script, 'ops');
}

export function renderClientReserveHtml(tenant: PublicTenantRow): string {
  const todayIso = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
  const body = `
    <section class="card">
      <h2>Reserve a VIP Booth or Table</h2>
      <p class="muted">Book your table or section at ${esc(tenant.business_name)}. Once confirmed by our host team, your VIP entry pass is sent to you automatically.</p>

      <form id="reserveForm" style="margin-top:14px;">
        <div class="grid grid-2">
          <div>
            <label for="rName">Full Name *</label>
            <input id="rName" required placeholder="e.g. Alex Kamau" />
          </div>
          <div>
            <label for="rPhone">Mobile Number (WhatsApp / M-Pesa) *</label>
            <input id="rPhone" required inputmode="tel" placeholder="0712 345 678" />
          </div>
          <div>
            <label for="rZone">VIP Section / Zone *</label>
            <select id="rZone"><option value="VIP Lounge">VIP Lounge</option></select>
          </div>
          <div>
            <label for="rTable">Preferred Table / Booth (Optional)</label>
            <select id="rTable"><option value="">Any Best Available Table</option></select>
          </div>
          <div>
            <label for="rDate">Date *</label>
            <input id="rDate" type="date" required value="${todayIso}" />
          </div>
          <div>
            <label for="rTime">Arrival Time *</label>
            <select id="rTime">
              <option value="18:00">6:00 PM</option>
              <option value="19:30">7:30 PM</option>
              <option value="20:30" selected>8:30 PM</option>
              <option value="21:30">9:30 PM</option>
              <option value="22:30">10:30 PM</option>
              <option value="23:30">11:30 PM</option>
            </select>
          </div>
          <div>
            <label for="rParty">Party Size *</label>
            <input id="rParty" type="number" min="1" max="40" value="4" required />
          </div>
          <div>
            <label for="rBottle">Bottle Package / Pre-Order Note (Optional)</label>
            <input id="rBottle" placeholder="e.g. Hennessy VSOP + Chasers" />
          </div>
        </div>
        <label for="rNotes">Special Requests (Birthday / Celebration / Seating)</label>
        <input id="rNotes" placeholder="e.g. Birthday table setup" />
        <div style="margin-top:16px;">
          <button id="reserveBtn" class="btn btn-gold" type="submit">Request VIP Booth Reservation</button>
        </div>
      </form>
      <div id="reserveMsg" class="msg"></div>
      <div id="reserveResult" class="card" style="display:none;margin-top:14px;background:var(--bg2);">
        <span class="badge ok">RESERVATION LOGGED</span>
        <h3 id="resCodeTitle" style="margin-top:8px;"></h3>
        <p id="resSummary" class="muted" style="margin:6px 0 12px;"></p>
        <a class="btn btn-ghost" href="/join">Claim Digital VIP Card While You Wait &rarr;</a>
      </div>
    </section>
  `;

  const script = `<script>
    let venueZones = [];
    async function loadZones() {
      try {
        const res = await fetch('/v1/public/venue');
        const json = await res.json();
        if (!res.ok || !json.ok) return;
        venueZones = json.data.zones || [];
        const zoneSel = document.getElementById('rZone');
        if (venueZones.length) {
          zoneSel.innerHTML = venueZones.map(z =>
            '<option value="' + z.name.replace(/"/g, '&quot;') + '">' + z.name.replace(/</g, '&lt;') + ' (up to ' + z.capacity + ' guests)</option>'
          ).join('');
          syncTables();
        }
      } catch {}
    }

    function syncTables() {
      const zoneName = document.getElementById('rZone').value;
      const z = venueZones.find(v => v.name === zoneName);
      const tSel = document.getElementById('rTable');
      const tables = z ? String(z.tables_csv || '').split(',').map(s => s.trim()).filter(Boolean) : [];
      tSel.innerHTML = '<option value="">Any Best Available Table</option>' +
        tables.map(t => '<option value="' + t.replace(/"/g, '&quot;') + '">' + t.replace(/</g, '&lt;') + '</option>').join('');
    }

    document.getElementById('rZone').addEventListener('change', syncTables);

    document.getElementById('reserveForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('reserveBtn');
      const msg = document.getElementById('reserveMsg');
      btn.disabled = true;
      try {
        const res = await fetch('/v1/public/reservations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guestName: document.getElementById('rName').value.trim(),
            guestPhone: document.getElementById('rPhone').value.trim(),
            zoneName: document.getElementById('rZone').value,
            tableLabel: document.getElementById('rTable').value,
            reservationDate: document.getElementById('rDate').value,
            timeSlot: document.getElementById('rTime').value,
            partySize: Number(document.getElementById('rParty').value) || 2,
            bottlePackage: document.getElementById('rBottle').value.trim(),
            specialRequests: document.getElementById('rNotes').value.trim(),
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error?.message || 'Reservation request failed');
        const r = json.data.reservation;
        document.getElementById('resCodeTitle').textContent = 'Booking Ref: ' + r.reservation_code;
        document.getElementById('resSummary').textContent =
          r.zone_name + (r.table_label ? ' (' + r.table_label + ')' : '') + ' • ' +
          r.reservation_date + ' at ' + r.time_slot + ' • Party of ' + r.party_size + ' • Status: ' + String(r.status).toUpperCase();
        document.getElementById('reserveResult').style.display = 'block';
        msg.textContent = 'VIP booth request received! Our host desk will confirm and send your door pass.';
        msg.className = 'msg show ok';
      } catch (err) {
        msg.textContent = err.message || 'Unable to submit booking right now.';
        msg.className = 'msg show err';
      } finally {
        btn.disabled = false;
      }
    });

    loadZones();
  </script>`;

  return baseShell(tenant, 'Reserve VIP Booth', body, script, 'reserve');
}

export function renderClientReviewHtml(tenant: PublicTenantRow): string {
  const bName = esc(tenant.business_name);
  const body = `
    <section class="card" style="max-width:620px;margin:0 auto;">
      <div id="revOrderBanner" style="margin-bottom:10px;display:none;">
        <span class="badge ok" id="revOrderBadge">Verified Customer Visit</span>
      </div>
      <h2>How Was Your Experience at ${bName}?</h2>
      <p class="muted">Tap a star below in 5 seconds. Your feedback helps us serve you even better.</p>

      <div style="margin:18px 0 8px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;" id="revStarsRow">
        <button type="button" class="btn btn-ghost rev-star-btn" data-stars="1" style="font-size:1.5rem;padding:10px 14px;">&#9733;</button>
        <button type="button" class="btn btn-ghost rev-star-btn" data-stars="2" style="font-size:1.5rem;padding:10px 14px;">&#9733;</button>
        <button type="button" class="btn btn-ghost rev-star-btn" data-stars="3" style="font-size:1.5rem;padding:10px 14px;">&#9733;</button>
        <button type="button" class="btn btn-ghost rev-star-btn" data-stars="4" style="font-size:1.5rem;padding:10px 14px;">&#9733;</button>
        <button type="button" class="btn btn-ghost rev-star-btn" data-stars="5" style="font-size:1.5rem;padding:10px 14px;">&#9733;</button>
      </div>
      <div id="revRatingLabel" style="text-align:center;font-weight:800;color:var(--gold);margin-bottom:14px;">
        5 Stars &mdash; Loved It!
      </div>

      <form id="revForm">
        <label for="revName">Your Name</label>
        <input id="revName" maxlength="80" placeholder="e.g. Faith Wanjiku" />

        <label for="revPhone">WhatsApp / Mobile Number (optional — for VIP thank-you perks)</label>
        <input id="revPhone" maxlength="24" inputmode="tel" placeholder="0712 345 678" />

        <label for="revComment">What stood out today? (optional)</label>
        <textarea id="revComment" rows="3" maxlength="800" placeholder="Tell us what you loved or how we can make your next visit 10/10..."></textarea>

        <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;">
          <button id="revSubmitBtn" class="btn btn-gold" type="submit" style="flex:1;">Submit My Rating &rarr;</button>
          <a class="btn btn-ghost" href="/">Back to Menu</a>
        </div>
      </form>

      <div id="revMsg" class="msg"></div>

      <div id="revOutcomeCard" class="vip-pass" style="margin-top:16px;display:none;">
        <span id="revOutcomeBadge" class="badge ok">Thank You!</span>
        <h3 id="revOutcomeTitle" style="margin-top:10px;font-size:1.2rem;"></h3>
        <p id="revOutcomeText" class="muted" style="margin-top:6px;"></p>

        <div id="revVoucherBox" style="display:none;margin-top:14px;padding:14px;border-radius:14px;background:rgba(229,192,123,0.12);border:1px solid rgba(229,192,123,0.45);">
          <div style="font-size:0.78rem;color:var(--muted);text-transform:uppercase;font-weight:700;">Your Personal VIP Recovery Code</div>
          <div id="revVoucherCode" style="font-size:1.35rem;font-weight:900;color:var(--gold);letter-spacing:0.06em;margin-top:4px;"></div>
          <div class="muted" style="font-size:0.8rem;margin-top:4px;">Show this code on your next visit &mdash; our Owner has been notified personally.</div>
        </div>

        <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;">
          <a id="revGoogleLink" class="btn btn-gold" href="#" target="_blank" rel="noopener" style="display:none;">&#11088; Post My 5-Star Review on Google Maps &rarr;</a>
          <a class="btn btn-ghost" href="/">Order Again</a>
        </div>
      </div>
    </section>
  `;

  const script = `<script>
    (function() {
      const qs = new URLSearchParams(location.search);
      const orderRef = (qs.get('order') || '').trim().toUpperCase();
      const preName = (qs.get('name') || '').trim();
      const prePhone = (qs.get('phone') || '').trim();
      if (orderRef) {
        document.getElementById('revOrderBanner').style.display = 'block';
        document.getElementById('revOrderBadge').textContent = 'Order ' + orderRef;
      }
      if (preName) document.getElementById('revName').value = preName;
      if (prePhone) document.getElementById('revPhone').value = prePhone;

      let selectedStars = 5;
      const labels = {
        1: '1 Star — We Let You Down (Direct to Owner)',
        2: '2 Stars — Needs Improvement (Direct to Owner)',
        3: '3 Stars — Could Be Better (Direct to Owner)',
        4: '4 Stars — Great Experience!',
        5: '5 Stars — Loved It!'
      };

      function paintStars() {
        document.querySelectorAll('.rev-star-btn').forEach(function(btn) {
          const val = Number(btn.getAttribute('data-stars') || 5);
          if (val <= selectedStars) {
            btn.style.background = 'linear-gradient(135deg, #E5C07B, #C69847)';
            btn.style.color = '#0B0D12';
            btn.style.borderColor = 'transparent';
          } else {
            btn.style.background = 'var(--card2)';
            btn.style.color = 'var(--muted)';
            btn.style.borderColor = 'var(--border)';
          }
        });
        document.getElementById('revRatingLabel').textContent = labels[selectedStars] || labels[5];
      }

      document.querySelectorAll('.rev-star-btn').forEach(function(btn) {
        btn.addEventListener('click', function() {
          selectedStars = Number(btn.getAttribute('data-stars') || 5);
          paintStars();
        });
      });
      paintStars();

      document.getElementById('revForm').addEventListener('submit', async function(e) {
        e.preventDefault();
        const btn = document.getElementById('revSubmitBtn');
        const msg = document.getElementById('revMsg');
        msg.className = 'msg';
        btn.disabled = true;
        try {
          const guestName = document.getElementById('revName').value.trim() || 'Valued Customer';
          const guestPhone = document.getElementById('revPhone').value.trim();
          const comment = document.getElementById('revComment').value.trim();
          const res = await fetch('/v1/public/reviews', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              orderRef: orderRef,
              guestName: guestName,
              guestPhone: guestPhone,
              rating: selectedStars,
              comment: comment
            })
          });
          const json = await res.json();
          if (!res.ok || !json.ok) {
            throw new Error((json.error && json.error.message) || 'Could not save your rating right now.');
          }
          const d = json.data;
          document.getElementById('revForm').style.display = 'none';
          document.getElementById('revOutcomeCard').style.display = 'block';
          if (d.routedTo === 'google_maps_5star' && d.googleMapsRedirectUrl) {
            document.getElementById('revOutcomeBadge').textContent = selectedStars + '-Star Rating Received';
            document.getElementById('revOutcomeTitle').textContent = 'Thank You! Help Others Discover Us on Google';
            document.getElementById('revOutcomeText').textContent = d.thankYouMessage;
            const gLink = document.getElementById('revGoogleLink');
            gLink.href = d.googleMapsRedirectUrl;
            gLink.style.display = 'inline-flex';
          } else {
            document.getElementById('revOutcomeBadge').textContent = 'Sent Privately to Owner';
            document.getElementById('revOutcomeTitle').textContent = 'Thank You for Telling Us Directly';
            document.getElementById('revOutcomeText').textContent = d.thankYouMessage;
            if (d.recoveryVoucherCode) {
              document.getElementById('revVoucherCode').textContent = d.recoveryVoucherCode;
              document.getElementById('revVoucherBox').style.display = 'block';
            }
          }
        } catch (err) {
          msg.textContent = err.message || 'Unable to submit rating right now.';
          msg.className = 'msg show err';
          btn.disabled = false;
        }
      });
    })();
  </script>`;

  return baseShell(tenant, 'Rate Your Experience', body, script, 'review');
}
