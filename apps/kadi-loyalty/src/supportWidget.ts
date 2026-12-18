/**
 * Kadi 24/7 Support Hub & Interactive Card-Creation Assistant (`/support.js`).
 * Runs cleanly on Manager App, Staff App, Card Builder, and Landing Page with strict CSP compliance.
 */
export const KADI_SUPPORT_JS = `(() => {
  if (window.__kadiSupportMounted) return;
  window.__kadiSupportMounted = true;

  const escH = (s) => String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  const host = (location.hostname || "").toLowerCase();
  const path = (location.pathname || "/").toLowerCase();
  const isStaffApp = document.body.classList.contains("staff-pwa") || host.startsWith("staff.") || host.startsWith("kadi-staff.") || path.startsWith("/staff");
  const isManagerApp = !isStaffApp && (host.startsWith("manager.") || host.startsWith("kadi-manager.") || path.startsWith("/dashboard"));
  const isBuilder = !isStaffApp && path.startsWith("/start");
  const sourceApp = isStaffApp ? "staff" : isManagerApp ? "manager" : isBuilder ? "builder" : "public";
  const isKadiDomain = host.endsWith("7starlabs.com");
  const managerBase = isKadiDomain ? "https://manager.kadi.7starlabs.com" : location.origin + "/dashboard";
  const staffBase = isKadiDomain ? "https://staff.kadi.7starlabs.com" : location.origin + "/staff";
  const builderUrl = isKadiDomain ? "https://manager.kadi.7starlabs.com/start" : "/start";

  const KB = [
    {
      id: "card_setup",
      label: "How to generate my card",
      keys: ["create", "generate", "card", "make", "setup", "start", "launch", "build", "logo", "color", "colour", "reward"],
      title: "Generate & Launch Your Card in 5 Minutes",
      body:
        "1. Open the Card Builder (/start), enter your Business Name, and choose a private 4–8 digit Staff PIN.\\n" +
        "2. Verify with your mobile code or business email.\\n" +
        "3. Pick a business template (Café, Salon, Lounge, Car Wash, Retail) — reward rules are pre-filled.\\n" +
        "4. Upload your logo (optional) to auto-match your brand colours, or pick colours manually.\\n" +
        "5. Click Publish My Card and download your ready-to-print A5/A4 QR counter poster immediately.",
      cta: { text: "Open Card Builder →", href: builderUrl },
    },
    {
      id: "mpesa_optional",
      label: "Do I need a Paybill or Till?",
      keys: ["paybill", "till", "must", "mandatory", "required", "cash", "pochi", "manual", "without"],
      title: "No — Paybill / Till Is 100% Optional",
      body:
        "You can launch today without connecting any M-Pesa Till or Paybill. Leave the Till field blank on Step 4.\\n" +
        "• Manual / Cash / Pochi mode: Customers show their 8-character Member ID at checkout, and your cashier taps +1 Stamp in the Staff App.\\n" +
        "• Auto-Stamp mode (optional): Connect your Daraja C2B Till, Paystack, or Pesapal anytime in Manager App → Till Setup.",
      cta: { text: "Open Manager App →", href: managerBase },
    },
    {
      id: "autostamp",
      label: "How Auto-Stamp works",
      keys: ["auto", "autostamp", "automatic", "table", "scan", "webhook", "daraja", "mpesa", "m-pesa"],
      title: "How M-Pesa Auto-Stamp Works After Table QR Scan",
      body:
        "1. First visit: Customer scans your table QR once and enters their Name + M-Pesa number.\\n" +
        "2. Payment: On that visit and every future visit, they pay your normal M-Pesa Till or Paybill — no form to fill and no cashier scan needed.\\n" +
        "3. Instant match: Your payment gateway notifies Kadi, which matches their phone number, checks minimum spend, and ticks +1 stamp automatically in under 1 second.\\n" +
        "4. Redemption: Once full, their card unlocks a 2-minute anti-fraud QR + 8-digit code for staff to approve.",
    },
    {
      id: "staff_pin",
      label: "Staff App & PIN help",
      keys: ["staff", "pin", "cashier", "forgot", "reset", "login", "unlock", "scanner", "redeem", "offline"],
      title: "Staff Web App, Cashier PINs & Offline Mode",
      body:
        "• Open the dedicated Staff App on any counter phone and tap Install to save it to the home screen.\\n" +
        "• Adding or resetting PINs: Go to Manager App → Posters & Staff to create named 4–8 digit PINs per cashier or reset the Master PIN in Card Design.\\n" +
        "• Redeeming rewards: Scan the customer's 2-minute QR OR type their 8-digit code — no camera needed.\\n" +
        "• Offline counter? Staff actions queue on the phone and sync automatically once Wi-Fi or data returns.",
      cta: { text: "Open Staff App →", href: staffBase },
    },
    {
      id: "poster",
      label: "Print QR posters & table stands",
      keys: ["poster", "print", "pdf", "a5", "a4", "table", "stand", "whatsapp", "code"],
      title: "Download Print-Ready A5 / A4 Posters",
      body:
        "In Manager App → Posters & Staff, enter an optional Table # (e.g. T4) and click Download A5 / A4 Poster.\\n" +
        "Every poster includes a sharp vector QR code with your monogram plus a 6-character fallback code for phones without working cameras, and a 1080×1920 WhatsApp Status PNG.",
    },
    {
      id: "wallet",
      label: "Apple & Google Wallet passes",
      keys: ["apple", "google", "wallet", "pkpass", "iphone", "android", "geofence", "push"],
      title: "Apple Wallet, Google Wallet & No-App Passes",
      body:
        "Customers never download an app from the App Store or Play Store. After scanning your QR, their card opens immediately in the browser and has one-tap Apple Wallet (.pkpass) and Google Wallet buttons, plus nearby lock-screen geofence reminders.",
    },
    {
      id: "billing",
      label: "Pricing, trial & M-Pesa billing",
      keys: ["price", "pricing", "plan", "duka", "biashara", "enterprise", "trial", "bill", "billing", "upgrade", "commission"],
      title: "Transparent KSh Plans & 0% Commission",
      body:
        "• Every venue starts with a 14-day free trial (KSh 0 today, no card required).\\n" +
        "• Duka: KSh 1,500/mo · Biashara: KSh 4,500/mo · Enterprise: KSh 9,500/mo (Annual saves 2 months).\\n" +
        "• Customer M-Pesa money goes directly to your own Till or Paybill at 0% commission.\\n" +
        "• Upgrade anytime inside Manager App → Billing via 1-tap M-Pesa STK Push or card.",
    },
  ];

  const fab = document.createElement("button");
  fab.type = "button";
  fab.id = "kadiSupportFab";
  fab.className = "sup-fab";
  fab.setAttribute("aria-label", "Open 24/7 Support and Card Guide");
  fab.innerHTML = '<span class="sup-dot" aria-hidden="true"></span><span>24/7 Support</span>';

  const backdrop = document.createElement("div");
  backdrop.id = "kadiSupportBackdrop";
  backdrop.className = "sup-backdrop";
  backdrop.hidden = true;

  const drawer = document.createElement("aside");
  drawer.id = "kadiSupportDrawer";
  drawer.className = "sup-drawer";
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-modal", "true");
  drawer.setAttribute("aria-label", "Kadi 24/7 Support Center");
  drawer.hidden = true;

  drawer.innerHTML =
    '<div class="sup-head">' +
      '<div><div class="sup-live"><span class="sup-dot"></span>24/7 Support Online</div>' +
      '<h3 style="margin:2px 0 0;font-size:18px">Kadi Help Center</h3></div>' +
      '<button type="button" class="btn small" id="supCloseBtn" aria-label="Close support">✕</button>' +
    '</div>' +
    '<div class="seg sup-tabs" id="supTabs" style="grid-template-columns:repeat(3,1fr)">' +
      '<button type="button" data-st="guide" class="on">Card Guide</button>' +
      '<button type="button" data-st="ask">24/7 Help</button>' +
      '<button type="button" data-st="ticket">Contact Us</button>' +
    '</div>' +
    '<div class="sup-body">' +
      '<div id="supPaneGuide">' +
        '<p class="muted" style="margin:0 0 12px;font-size:13px">Launch your digital loyalty card in 5 simple steps — no M-Pesa integration required to start.</p>' +
        '<ol class="sup-steps">' +
          '<li><b>Create Account &amp; Staff PIN</b><span>Enter your business name and set a private 4–8 digit PIN for counter staff.</span></li>' +
          '<li><b>Choose Business Template</b><span>Pick Café, Salon, Lounge, Car Wash, or Retail with ready-made KSh rules.</span></li>' +
          '<li><b>Brand Your Card</b><span>Upload your logo (optional) or pick brand colours and customize your reward.</span></li>' +
          '<li><b>Download Counter QR Poster</b><span>Print your A5 table stand or A4 poster right away — includes a 6-character backup code.</span></li>' +
          '<li><b>Start Stamping Your Way</b><span>Use the Staff App for instant manual/cash stamping today, or link your M-Pesa Till in Manager App for hands-free Auto-Stamp.</span></li>' +
        '</ol>' +
        '<div style="display:grid;gap:8px;margin-top:14px">' +
          '<a class="btn brand" href="' + escH(builderUrl) + '">Start 5-Min Card Builder →</a>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
            '<a class="btn small" href="' + escH(managerBase) + '">Manager App</a>' +
            '<a class="btn small" href="' + escH(staffBase) + '">Staff App</a>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div id="supPaneAsk" hidden>' +
        '<p class="muted" style="margin:0 0 10px;font-size:13px">Instant 24/7 answers on card setup, M-Pesa Auto-Stamp, Staff PINs, and posters.</p>' +
        '<div class="sup-chips" id="supChips">' +
          KB.map((item) => '<button type="button" class="sup-chip" data-kb="' + escH(item.id) + '">' + escH(item.label) + '</button>').join("") +
        '</div>' +
        '<form id="supAskForm" style="display:flex;gap:6px;margin-top:10px">' +
          '<input id="supAskIn" placeholder="Ask anything (e.g. reset PIN, Till, poster)..." maxlength="140">' +
          '<button class="btn primary small" type="submit">Ask</button>' +
        '</form>' +
        '<div id="supAnswer" class="sup-answer" style="margin-top:12px"></div>' +
      '</div>' +

      '<div id="supPaneTicket" hidden>' +
        '<p class="muted" style="margin:0 0 10px;font-size:13px">Need hands-on setup help? Log a 24/7 support ticket and our Nairobi team will respond right away.</p>' +
        '<form id="supTicketForm">' +
          '<label for="supName" style="margin-top:0">Your Name</label>' +
          '<input id="supName" maxlength="80" placeholder="e.g. Grace Wanjiku" required>' +
          '<label for="supContact">WhatsApp Phone or Email</label>' +
          '<input id="supContact" maxlength="120" placeholder="0712 345 678 or you@venue.co.ke" required>' +
          '<label for="supTopic">Topic</label>' +
          '<select id="supTopic">' +
            '<option value="card_setup">Generate / Customize My Card</option>' +
            '<option value="mpesa_till">M-Pesa Till / Auto-Stamp Setup</option>' +
            '<option value="staff_app">Staff App &amp; Cashier PINs</option>' +
            '<option value="billing">Plans &amp; Billing</option>' +
            '<option value="general">General Support</option>' +
          '</select>' +
          '<label for="supMsg">How can we help?</label>' +
          '<textarea id="supMsg" rows="3" maxlength="1000" placeholder="Tell us your venue name and what you need help with..." required></textarea>' +
          '<div class="err" id="supTicketErr" role="alert"></div>' +
          '<button class="btn brand" id="supTicketBtn" style="width:100%;margin-top:6px">Send to 24/7 Support</button>' +
        '</form>' +
        '<div id="supTicketDone" class="netbar ok" hidden style="margin-top:12px"></div>' +
        '<p class="muted" style="font-size:12px;margin:12px 0 0;text-align:center">Direct email: <a href="mailto:support@7starlabs.com?subject=Kadi%2024%2F7%20Support">support@7starlabs.com</a></p>' +
      '</div>' +
    '</div>';

  document.body.appendChild(fab);
  document.body.appendChild(backdrop);
  document.body.appendChild(drawer);

  function renderKbItem(item) {
    const box = drawer.querySelector("#supAnswer");
    if (!box) return;
    box.innerHTML =
      '<div style="font-weight:800;font-size:14px;margin-bottom:6px">' + escH(item.title) + '</div>' +
      '<div style="font-size:13px;line-height:1.55;white-space:pre-line">' + escH(item.body) + '</div>' +
      (item.cta ? '<div style="margin-top:10px"><a class="btn small primary" href="' + escH(item.cta.href) + '">' + escH(item.cta.text) + '</a></div>' : '');
  }

  function matchQuestion(q) {
    const clean = String(q || "").toLowerCase().trim();
    if (!clean) return KB[0];
    let best = null, bestScore = 0;
    for (const item of KB) {
      let score = 0;
      for (const k of item.keys) {
        if (clean.includes(k)) score += k.length >= 5 ? 3 : 2;
      }
      if (score > bestScore) { bestScore = score; best = item; }
    }
    if (best && bestScore > 0) return best;
    return {
      title: "We Can Help Directly 24/7",
      body: "I did not find an exact quick guide for that question, so tap Contact Us above to log a 24/7 ticket or email support@7starlabs.com and our Nairobi team will assist you directly.",
    };
  }

  function setTab(t) {
    drawer.querySelectorAll("#supTabs button").forEach((b) => b.classList.toggle("on", b.dataset.st === t));
    drawer.querySelector("#supPaneGuide").hidden = t !== "guide";
    drawer.querySelector("#supPaneAsk").hidden = t !== "ask";
    drawer.querySelector("#supPaneTicket").hidden = t !== "ticket";
  }

  function openSupport(tabName) {
    backdrop.hidden = false;
    drawer.hidden = false;
    if (tabName) setTab(tabName);
    else setTab(isStaffApp ? "ask" : "guide");
  }

  function closeSupport() {
    backdrop.hidden = true;
    drawer.hidden = true;
  }

  window.openKadiSupport = openSupport;

  fab.onclick = () => openSupport();
  backdrop.onclick = closeSupport;
  drawer.querySelector("#supCloseBtn").onclick = closeSupport;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !drawer.hidden) closeSupport();
  });

  document.addEventListener("click", (e) => {
    const trig = e.target.closest("[data-open-support]");
    if (trig) {
      e.preventDefault();
      openSupport(trig.dataset.openSupport || undefined);
    }
  });

  drawer.querySelector("#supTabs").onclick = (e) => {
    const b = e.target.closest("button[data-st]");
    if (b) setTab(b.dataset.st);
  };

  drawer.querySelector("#supChips").onclick = (e) => {
    const b = e.target.closest("button[data-kb]");
    if (!b) return;
    const found = KB.find((x) => x.id === b.dataset.kb);
    if (found) renderKbItem(found);
  };

  drawer.querySelector("#supAskForm").onsubmit = (e) => {
    e.preventDefault();
    const q = drawer.querySelector("#supAskIn").value;
    renderKbItem(matchQuestion(q));
  };

  renderKbItem(isStaffApp ? KB[3] : KB[0]);

  drawer.querySelector("#supTicketForm").onsubmit = async (e) => {
    e.preventDefault();
    const btn = drawer.querySelector("#supTicketBtn");
    const errEl = drawer.querySelector("#supTicketErr");
    const doneEl = drawer.querySelector("#supTicketDone");
    errEl.textContent = "";
    doneEl.hidden = true;
    btn.disabled = true;
    try {
      const res = await fetch("/api/support/ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceApp,
          name: drawer.querySelector("#supName").value.trim(),
          contact: drawer.querySelector("#supContact").value.trim(),
          topic: drawer.querySelector("#supTopic").value,
          message: drawer.querySelector("#supMsg").value.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not submit ticket");
      doneEl.hidden = false;
      doneEl.textContent = "✓ Ticket " + data.ticketId + " received — our 24/7 support desk will contact you shortly.";
      drawer.querySelector("#supTicketForm").reset();
    } catch (err) {
      errEl.textContent = err.message || "Offline — email support@7starlabs.com directly.";
    } finally {
      btn.disabled = false;
    }
  };
})();`;
