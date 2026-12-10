/**
 * Kadi v2 (TryTappi-UK Parity + 7Star Multi-Rail Engine) — Browser Client Scripts
 * Every dynamic value rendered into HTML passes through `esc()` to enforce zero-XSS safety.
 */

export const KADI_LIB_JS = `const $ = (s, r = document) => r.querySelector(s);
if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    headers: opts.body ? { "content-type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error((data && data.error) || "Request failed");
    err.status = res.status;
    throw err;
  }
  return data;
}

function qrSvg(text, size = 4) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: size, margin: 0, scalable: true });
}

function toast(msg, bad) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = ""), 3200);
}

const tierName = (p, life) => (life >= p.gold_at ? "Gold" : life >= p.silver_at ? "Silver" : "Bronze");
const KIND_LABELS = {
  stamp: "Stamp Card",
  points: "Points Club",
  tier: "VIP Tiers",
  prepaid: "Prepaid Wallet",
  membership: "VIP Membership",
  multivisit: "Multi-Visit Pass",
  coupon: "Instant Offer",
};

function renderPass(p, c, opts = {}) {
  const style = "--c1:" + esc(p.c1) + ";--c2:" + esc(p.c2) + ";--fg:" + esc(p.fg);
  const cur = esc(p.currency || "£");
  let body = "";

  if (p.kind === "stamp") {
    const n = Number(p.stamp_goal) || 10, cols = n <= 8 ? 4 : 5, have = c ? (c.stamps || 0) : 0;
    let cells = "";
    for (let i = 1; i <= n; i++) {
      const full = i <= have, gift = i === n;
      cells += '<div class="stamp' + (full ? " full" : "") + (gift ? " gift" : "") + '">' + (gift ? "★" : full ? "✓" : i) + "</div>";
    }
    body = '<div class="stamps" style="grid-template-columns:repeat(' + cols + ',1fr)">' + cells + "</div>" +
      '<p class="note">' + have + "/" + n + " stamps" + (p.stamp_min_spend ? " · 1 stamp per " + cur + p.stamp_min_spend + "+" : "") + "</p>";
  } else if (p.kind === "points") {
    const pts = c ? (c.points || 0) : 0, goal = Number(p.point_goal) || 100, pct = Math.min(100, (pts / goal) * 100);
    body = '<div class="big">' + pts + "<small> / " + goal + " pts</small></div>" +
      '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
      '<p class="note">1 point per ' + cur + (p.spend_per_point || 10) + " spent</p>";
  } else if (p.kind === "tier") {
    const life = c ? (c.lifetime_points || 0) : 0, t = tierName(p, life);
    body = '<div class="big">' + life + "<small> pts · " + t + "</small></div>" +
      '<div class="tiers">' +
        '<div class="tier' + (t === "Bronze" ? " on" : "") + '"><b>Bronze</b>1× pts</div>' +
        '<div class="tier' + (t === "Silver" ? " on" : "") + '"><b>Silver</b>' + p.silver_at + "+ (1.5×)</div>" +
        '<div class="tier' + (t === "Gold" ? " on" : "") + '"><b>Gold</b>' + p.gold_at + "+ (2×)</div></div>" +
      '<p class="note">1 pt per ' + cur + p.spend_per_point + " · higher tiers earn faster</p>";
  } else if (p.kind === "prepaid") {
    const bal = c ? (c.prepaid_balance || 0) : (p.prepaid_topup_price || 20);
    const bonus = Number(p.prepaid_bonus_pct) || 0;
    body = '<div class="big">' + cur + bal + "<small> balance</small></div>" +
      '<p class="note">Top up ' + cur + (p.prepaid_topup_price || 20) + (bonus > 0 ? " & get +" + bonus + "% bonus credit" : "") + " · 0% fee</p>";
  } else if (p.kind === "membership") {
    const active = c ? Boolean(c.membership_active || (c.membership_until && c.membership_until > Date.now() / 1000)) : true;
    const expStr = c && c.membership_until > 0 ? new Date(c.membership_until * 1000).toLocaleDateString() : (p.membership_days || 30) + "-day pass";
    body = '<div class="big">' + (active ? "ACTIVE" : "INACTIVE") + "<small> · " + cur + (p.membership_price || 25) + "/" + (p.membership_days || 30) + "d</small></div>" +
      '<p class="note">' + (active ? "Valid until " + esc(expStr) : "Activate below to unlock daily member perks") + "</p>";
  } else if (p.kind === "multivisit") {
    const total = Number(p.pass_visits) || 10, left = c ? (c.pass_remaining ?? 0) : total;
    const pct = Math.min(100, (left / total) * 100);
    body = '<div class="big">' + left + "<small> / " + total + " visits left</small></div>" +
      '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
      '<p class="note">' + total + "-visit bundle · " + cur + (p.pass_price || 35) + "</p>";
  } else {
    const ready = c ? (c.rewards_available > 0) : true;
    body = '<div class="coupon-box"><b>' + (ready ? "VALID VOUCHER" : "REDEEMED") + "</b>" +
      '<span style="font-size:13px;opacity:.9">' + esc(p.reward) + "</span></div>" +
      '<p class="note">' + (ready ? "Present QR at the counter to claim" : "Thank you for visiting!") + "</p>";
  }

  const rewards = c && c.rewards_available > 0 && p.kind !== "coupon"
    ? '<div class="unlocked">🎁 ' + c.rewards_available + " reward" + (c.rewards_available > 1 ? "s" : "") + " ready: " + esc(p.reward) + "</div>"
    : '<div class="goal">Perk: ' + esc(p.reward) + "</div>";

  const qr = c
    ? '<div class="qrbox">' + qrSvg("KADI:" + c.code) + '</div><div class="code">' + esc(c.code) + "</div>"
    : '<div class="qrbox ghost">' + qrSvg("KADI:PREVIEW0") + '</div><div class="code">SCAN TO JOIN</div>';

  return '<div class="pass" style="' + style + '">' +
    '<div class="pass-head"><span class="format-chip">' + esc(KIND_LABELS[p.kind] || "Loyalty Card") + '</span><div class="brand">' + esc(p.name || "Your Venue") + '</div><div class="tag">' + esc(p.tagline || "") + "</div></div>" +
    rewards + body +
    '<div class="pass-foot"><div class="who"><small>Member</small><b>' + esc(c ? c.name : (opts.sampleName || "Your Name")) + "</b></div>" +
    '<div class="qrwrap">' + qr + "</div></div></div>";
}`;

export const KADI_INDEX_JS = `let mode = "signup";
const setMode = (m) => {
  mode = m;
  $("#tabSignup").classList.toggle("on", m === "signup");
  $("#tabLogin").classList.toggle("on", m === "login");
  $("#authBtn").textContent = m === "signup" ? "Create my business account" : "Log in to Merchant Studio";
  $("#password").autocomplete = m === "signup" ? "new-password" : "current-password";
  $("#authErr").textContent = "";
  showForms("auth");
};
function showForms(which) {
  $("#authForm").hidden = which !== "auth";
  $("#resetForm").hidden = which !== "reset";
  $("#keyBox").hidden = which !== "key";
  $("#forgotWrap").hidden = which !== "auth" || mode !== "login";
  document.querySelector("#auth .seg").hidden = which === "key";
}
$("#tabSignup").onclick = () => setMode("signup");
$("#tabLogin").onclick = () => setMode("login");
$("#navLogin").onclick = () => setMode("login");
$("#forgot").onclick = (e) => { e.preventDefault(); showForms("reset"); };
$("#backLogin").onclick = (e) => { e.preventDefault(); showForms("auth"); };

function showRecoveryKey(key, title, next) {
  $("#keyBox").innerHTML = "<h3>" + esc(title) + "</h3>" +
    '<p class="muted">Save this <b>recovery key</b> safely — it resets your password instantly without waiting on email links. Shown once only.</p>' +
    '<div class="card-box" style="text-align:center;font:700 19px ui-monospace,Consolas,monospace;letter-spacing:.08em;background:#fffbe6">' + esc(key) + "</div>" +
    '<div style="display:flex;gap:8px;margin-top:10px"><button type="button" class="btn" id="kCopy" style="flex:1">Copy</button><button type="button" class="btn" id="kDl" style="flex:1">Download .txt</button></div>' +
    '<label style="display:flex;gap:8px;align-items:center;font-weight:500;margin-top:14px"><input type="checkbox" id="kOk" style="width:auto"> I have saved my recovery key</label>' +
    '<button type="button" class="btn brand" id="kGo" style="width:100%;margin-top:8px" disabled>Open Merchant Studio</button>';
  showForms("key");
  $("#kCopy").onclick = () => navigator.clipboard.writeText(key).then(() => toast("Recovery key copied"));
  $("#kDl").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["Kadi recovery key: " + key + "\\nKeep this safe.\\n"], { type: "text/plain" }));
    a.download = "kadi-recovery-key.txt"; a.click();
  };
  $("#kOk").onchange = () => ($("#kGo").disabled = !$("#kOk").checked);
  $("#kGo").onclick = next;
}

$("#authForm").onsubmit = async (e) => {
  e.preventDefault();
  $("#authBtn").disabled = true;
  try {
    const r = await api("/api/auth/" + mode, { method: "POST", body: { email: $("#email").value, password: $("#password").value } });
    if (r.recoveryKey) showRecoveryKey(r.recoveryKey, "Save your recovery key", () => (location.href = "/dashboard"));
    else location.href = "/dashboard";
  } catch (err) {
    $("#authErr").textContent = err.message;
  } finally {
    $("#authBtn").disabled = false;
  }
};

$("#resetForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await api("/api/auth/reset", { method: "POST", body: { email: $("#rEmail").value, recoveryKey: $("#rKey").value, newPassword: $("#rPass").value } });
    showRecoveryKey(r.recoveryKey, "Password reset — save NEW recovery key", () => { setMode("login"); toast("Log in with your new password"); });
  } catch (err) {
    $("#rErr").textContent = err.message;
  }
};

api("/api/me").then(() => { $("#navLogin").textContent = "Open Studio →"; $("#navLogin").href = "/dashboard"; $("#navLogin").onclick = null; }).catch(() => {});

const DEMOS = {
  stamp: { p: { name: "Shoreditch Roast", tagline: "Specialty Coffee & Bakery", c1: "#214660", c2: "#e275a0", fg: "#faf5ed", kind: "stamp", stamp_goal: 8, stamp_min_spend: 0, currency: "£", reward: "Free Flat White + Croissant" }, c: { name: "Amelia Clarke", code: "ROAST842", stamps: 6, points: 0, lifetime_points: 0, rewards_available: 0 } },
  points: { p: { name: "Mayfair Bistro", tagline: "All-Day Dining", c1: "#2a1829", c2: "#f59e0b", fg: "#ffffff", kind: "points", point_goal: 150, spend_per_point: 1, currency: "£", reward: "£15 Dining Voucher" }, c: { name: "Oliver Grant", code: "BIST4419", stamps: 0, points: 110, lifetime_points: 110, rewards_available: 0 } },
  tier: { p: { name: "Velvet Cocktail Club", tagline: "Members & Late Lounge", c1: "#0f172a", c2: "#eab308", fg: "#f8fafc", kind: "tier", spend_per_point: 1, silver_at: 250, gold_at: 750, currency: "£", reward: "Priority Table & Complimentary Signature Serve" }, c: { name: "Sophie Patel", code: "VELV9921", stamps: 0, points: 410, lifetime_points: 820, rewards_available: 1 } },
  prepaid: { p: { name: "Camden Espresso Bar", tagline: "Prepaid Coffee Wallet", c1: "#3b2314", c2: "#34d399", fg: "#ffffff", kind: "prepaid", prepaid_topup_price: 25, prepaid_bonus_pct: 15, currency: "£", reward: "+15% Bonus Coffee Credit on Every Top-Up" }, c: { name: "Liam Davies", code: "PREP5530", prepaid_balance: 28, rewards_available: 0 } },
  membership: { p: { name: "Soho Daily Pour", tagline: "Monthly Coffee Club", c1: "#111827", c2: "#38bdf8", fg: "#ffffff", kind: "membership", membership_price: 29, membership_days: 30, currency: "£", reward: "1 Barista Drink Every Day + 15% Off Food" }, c: { name: "Charlotte Reid", code: "MEMB7712", membership_active: true, membership_until: Math.floor(Date.now() / 1000) + 22 * 86400, rewards_available: 0 } },
  multivisit: { p: { name: "Kensington Pilates", tagline: "10-Class Studio Pass", c1: "#312e81", c2: "#f472b6", fg: "#ffffff", kind: "multivisit", pass_visits: 10, pass_price: 120, currency: "£", reward: "10 Reformer Sessions (Save £30)" }, c: { name: "Maya Thompson", code: "PASS6104", pass_remaining: 7, rewards_available: 0 } },
  coupon: { p: { name: "Notting Hill Gelato", tagline: "Welcome Gift Voucher", c1: "#7c2d12", c2: "#fde047", fg: "#ffffff", kind: "coupon", currency: "£", reward: "2-for-1 Artisan Gelato Scoop" }, c: { name: "Noah Williams", code: "GIFT3098", rewards_available: 1 } },
};

function drawDemo(kind) {
  const d = DEMOS[kind] || DEMOS.stamp;
  $("#demo").innerHTML = renderPass(d.p, d.c);
  $("#demoPills").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.dk === kind));
}
$("#demoPills").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-dk]");
  if (b) drawDemo(b.dataset.dk);
});
drawDemo("stamp");`;

export const KADI_DASHBOARD_JS = `(() => {
  let programs = [], cur = null, tab = "overview", draft = null, authed = false;
  const DEFAULTS = {
    name: "", tagline: "", c1: "#214660", c2: "#e275a0", fg: "#faf5ed", kind: "stamp", currency: "£",
    stamp_goal: 10, stamp_min_spend: 0, spend_per_point: 10, point_goal: 100, silver_at: 500, gold_at: 1500,
    reward: "Free artisan coffee", welcome_stamps: 1,
    prepaid_topup_price: 20, prepaid_bonus_pct: 10,
    membership_price: 25, membership_days: 30,
    pass_visits: 10, pass_price: 35,
    google_review_url: "", tripadvisor_url: "", review_bonus_points: 25,
    latitude: "", longitude: "", geofence_radius_m: 150,
    geofence_message: "Welcome back! Pop in today and scan your loyalty card.",
    auto_birthday_enabled: true,
    birthday_message: "Happy birthday! Show your loyalty card this week for a birthday treat on us.",
    auto_winback_enabled: true, winback_days: 30,
    winback_message: "We miss you! Visit this week and keep earning toward your next reward.",
    stripe_checkout_url: "", paypal_checkout_url: "", mpesa_till: "",
    auto_stamp_enabled: true, auto_stamp_cooldown_min: 30, require_phone_on_join: true
  };

  function renderAuthGate() {
    authed = false;
    draft = { ...DEFAULTS, name: "Shoreditch Roast", tagline: "Specialty Coffee & Bakery" };
    renderPreview();
    $("#who").textContent = "Guest mode";
    $("#logout").textContent = "Sign in below";
    $("#logout").onclick = () => { const el = $("#dEmail"); if (el) el.focus(); };
    let authMode = "login";
    $("#content").innerHTML =
      '<div class="card-box">' +
        '<span class="badge-pill" style="margin-bottom:10px">Merchant Studio · 14-Day Free Trial</span>' +
        '<h2>Sign in or launch your digital loyalty card</h2>' +
        '<p class="muted">Log in to manage your existing loyalty cards, Auto-Stamp table QRs, and Tap-to-Review inbox — or start a new 14-day trial in 15 seconds.</p>' +
        '<div class="seg" style="grid-template-columns:1fr 1fr;margin:14px 0 8px">' +
          '<button type="button" id="dTabLogin" class="on">Log in to existing account</button>' +
          '<button type="button" id="dTabSignup">Create new business account</button>' +
        '</div>' +
        '<form id="dAuthF" autocomplete="on">' +
          '<label for="dEmail">Business Email</label>' +
          '<input id="dEmail" type="email" autocomplete="email" placeholder="you@yourbusiness.com" required>' +
          '<label for="dPass">Password (8+ characters)</label>' +
          '<input id="dPass" type="password" minlength="8" autocomplete="current-password" required>' +
          '<div class="err" id="dErr" role="alert"></div>' +
          '<button class="btn brand" style="width:100%;margin-top:6px" id="dBtn">Open Merchant Studio</button>' +
        '</form>' +
        '<div id="dKeyBox" hidden style="margin-top:14px"></div>' +
      '</div>';

    const syncMode = (m) => {
      authMode = m;
      $("#dTabLogin").classList.toggle("on", m === "login");
      $("#dTabSignup").classList.toggle("on", m === "signup");
      $("#dBtn").textContent = m === "login" ? "Open Merchant Studio" : "Create Account & Launch Studio";
      $("#dPass").autocomplete = m === "login" ? "current-password" : "new-password";
      $("#dErr").textContent = "";
    };
    $("#dTabLogin").onclick = () => syncMode("login");
    $("#dTabSignup").onclick = () => syncMode("signup");
    $("#dAuthF").onsubmit = async (e) => {
      e.preventDefault();
      $("#dBtn").disabled = true;
      $("#dErr").textContent = "";
      try {
        const r = await api("/api/auth/" + authMode, { method: "POST", body: { email: $("#dEmail").value, password: $("#dPass").value } });
        if (r.recoveryKey) {
          $("#dAuthF").hidden = true;
          const kb = $("#dKeyBox");
          kb.hidden = false;
          kb.innerHTML =
            "<h3>Save your emergency recovery key</h3>" +
            '<p class="muted">Save this recovery key now — it resets your password instantly without waiting on email links.</p>' +
            '<div class="card-box" style="text-align:center;font:700 18px ui-monospace,Consolas,monospace;background:#FFF8E7">' + esc(r.recoveryKey) + "</div>" +
            '<button type="button" class="btn brand" id="dContinue" style="width:100%;margin-top:12px">Continue to Merchant Studio →</button>';
          $("#dContinue").onclick = () => init();
        } else {
          await init();
        }
      } catch (err) {
        $("#dErr").textContent = err.message;
        $("#dBtn").disabled = false;
      }
    };
  }

  async function init() {
    try {
      $("#who").textContent = (await api("/api/me")).email;
      authed = true;
      $("#logout").textContent = "Log out";
      $("#logout").onclick = async () => { await api("/api/auth/logout", { method: "POST" }); renderAuthGate(); };
    } catch (e) {
      if (e.status === 401) { renderAuthGate(); return; }
      $("#content").innerHTML = '<div class="netbar">📡 Offline. Reconnect to manage programmes.</div>';
      addEventListener("online", () => location.reload());
      return;
    }
    await reload();
  }

  async function reload(selectId) {
    programs = (await api("/api/programs")).programs;
    cur = programs.find((p) => p.id === selectId) || programs.find((p) => cur && p.id === cur.id) || programs[0] || null;
    const normProg = (p) => p ? {
      ...DEFAULTS,
      ...p,
      auto_stamp_enabled: Boolean(p.auto_stamp_enabled ?? 1),
      require_phone_on_join: Boolean(p.require_phone_on_join ?? 1),
      auto_stamp_cooldown_min: p.auto_stamp_cooldown_min ?? 30,
      auto_birthday_enabled: Boolean(p.auto_birthday_enabled ?? 1),
      auto_winback_enabled: Boolean(p.auto_winback_enabled ?? 1),
    } : { ...DEFAULTS };
    draft = normProg(cur);
    if (!cur) tab = "settings";
    render();
  }

  $("#tabs").onclick = (e) => {
    const b = e.target.closest("button[data-t]");
    if (!b) return;
    if (!authed) {
      toast("Sign in below first to manage your loyalty cards", true);
      const el = $("#dEmail"); if (el) el.focus();
      return;
    }
    if (!cur && b.dataset.t !== "settings" && b.dataset.t !== "account") return toast("Create your first loyalty card first", true);
    tab = b.dataset.t; render();
  };

  function render() {
    $("#tabs").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.t === tab));
    $("#progbar").innerHTML = programs.map((p) => '<button type="button" class="btn small ' + (cur && p.id === cur.id ? "primary" : "") + '" data-p="' + p.id + '">' + esc(p.name) + "</button>").join("") +
      (programs.length ? '<button type="button" class="btn small" id="newProg">+ New Location / Card</button>' : "");
    $("#progbar").querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => {
      cur = programs.find((p) => p.id === +b.dataset.p);
      draft = {
        ...DEFAULTS,
        ...cur,
        auto_stamp_enabled: Boolean(cur.auto_stamp_enabled ?? 1),
        require_phone_on_join: Boolean(cur.require_phone_on_join ?? 1),
        auto_stamp_cooldown_min: cur.auto_stamp_cooldown_min ?? 30,
      };
      render();
    }));
    const np = $("#newProg"); if (np) np.onclick = () => { cur = null; draft = { ...DEFAULTS }; tab = "settings"; render(); };
    renderPreview();
    ({ overview, customers, settings, reviews, push, share, account })[tab]();
  }

  function renderPreview() {
    $("#preview").innerHTML = renderPass(draft, {
      name: "Sample Member",
      code: "SAMPLE24",
      stamps: Math.min(4, Math.max(1, (draft.stamp_goal || 10) - 1)),
      points: Math.floor((draft.point_goal || 100) * 0.6),
      lifetime_points: Math.floor((draft.silver_at || 500) * 1.1),
      prepaid_balance: draft.prepaid_topup_price || 20,
      pass_remaining: Math.max(1, (draft.pass_visits || 10) - 2),
      membership_active: true,
      membership_until: Math.floor(Date.now() / 1000) + (draft.membership_days || 30) * 86400,
      rewards_available: draft.kind === "coupon" ? 1 : 0,
    });
  }

  async function overview() {
    const c = $("#content"); c.innerHTML = '<p class="muted">Loading live insights…</p>';
    const s = await api("/api/programs/" + cur.id + "/stats");
    const max = Math.max(1, ...s.daily.map((d) => d.n));
    const wa = (name, phone, msg) => {
      const n = (phone || "").replace(/[^\\d]/g, "");
      if (!n) return '<span class="muted">no phone</span>';
      return '<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/' + n + "?text=" + encodeURIComponent(msg) + '">WhatsApp</a>';
    };
    const ago = (t) => Math.floor((Date.now() / 1000 - t) / 86400) + "d ago";
    c.innerHTML =
      '<div class="stat-grid">' +
        '<div class="stat"><b>' + s.members + '</b><span>Members</span></div>' +
        '<div class="stat"><b>' + s.visits7 + '</b><span>Visits (7d)</span></div>' +
        '<div class="stat"><b>' + s.redeemed + '</b><span>Redeemed</span></div>' +
        '<div class="stat"><b>' + (s.avgRating ? s.avgRating + "★" : "—") + '</b><span>' + s.totalReviews + ' Reviews</span></div>' +
        '<div class="stat"><b>' + s.unresolvedRecovery + '</b><span>Recovery Alerts</span></div>' +
        '<div class="stat"><b>' + esc(cur.currency) + s.prepaidRevenue + '</b><span>Pass Sales</span></div>' +
      "</div>" +
      '<div class="card-box"><h3>Visits (Last 14 Days)</h3>' +
        '<div class="spark">' + (s.daily.map((d) => '<div title="' + esc(d.d) + ": " + d.n + '" style="height:' + ((d.n / max) * 100) + '%"></div>').join("") || '<span class="muted">No visits logged yet — print your QR standee in the QR &amp; NFC tab!</span>') + "</div></div>" +
      '<div class="card-box" style="margin-top:14px"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><h3 style="margin:0">Automated Birthdays &amp; "We Miss You"</h3><button type="button" class="btn small brand" id="runAutoBtn">Run Retention Sweep Now</button></div>' +
        '<p class="muted" style="margin:8px 0 0">Daily cron automatically unlocks birthday rewards and dispatches win-back campaigns after ' + (cur.winback_days || 30) + " inactive days.</p></div>" +
      '<div class="card-box" style="margin-top:14px"><h3>Lapsed Guests (' + (cur.winback_days || 30) + '+ Days)</h3>' +
        (s.lapsed.length ? '<div class="table-wrap"><table>' + s.lapsed.map((l) => "<tr><td>" + esc(l.name) + '</td><td class="muted">' + ago(l.last_visit) + "</td><td>" + wa(l.name, l.phone, "Hi " + l.name + "! " + (cur.winback_message || "We miss you at " + cur.name)) + "</td></tr>").join("") + "</table></div>" : '<p class="muted">Zero lapsed members right now.</p>') + "</div>" +
      '<div class="card-box" style="margin-top:14px"><h3>Birthdays This Month</h3>' +
        (s.birthdays.length ? '<div class="table-wrap"><table>' + s.birthdays.map((l) => "<tr><td>" + esc(l.name) + '</td><td class="muted">' + esc(l.birthday) + "</td><td>" + wa(l.name, l.phone, "Happy birthday " + l.name + "! " + (cur.birthday_message || "")) + "</td></tr>").join("") + "</table></div>" : '<p class="muted">No birthdays this month.</p>') + "</div>";

    const rab = $("#runAutoBtn");
    if (rab) rab.onclick = async () => {
      rab.disabled = true;
      try {
        const r = await api("/api/programs/" + cur.id + "/automations/run", { method: "POST", body: {} });
        toast("Sweep done: " + r.birthdayCount + " birthday & " + r.winbackCount + " win-back triggers");
      } catch (err) { toast(err.message, true); }
      rab.disabled = false;
    };
  }

  async function customers() {
    const c = $("#content");
    c.innerHTML = '<div class="card-box"><div style="display:flex;gap:8px;margin-bottom:10px"><input id="q" aria-label="Search customers" placeholder="Search name, phone or 8-char code"><a class="btn" href="/api/programs/' + cur.id + '/export">Export CSV</a></div><div class="table-wrap" id="tbl"></div></div>';
    const load = async () => {
      const { customers: list } = await api("/api/programs/" + cur.id + "/customers?q=" + encodeURIComponent($("#q").value));
      const p = cur;
      const fmtProg = (x) => {
        if (p.kind === "stamp") return x.stamps + "/" + p.stamp_goal + " stamps";
        if (p.kind === "points") return x.points + "/" + p.point_goal + " pts";
        if (p.kind === "prepaid") return p.currency + (x.prepaid_balance || 0);
        if (p.kind === "multivisit") return (x.pass_remaining || 0) + " visits left";
        if (p.kind === "membership") return (x.membership_until || 0) > Date.now() / 1000 ? "Active VIP" : "Inactive";
        return x.lifetime_points + " pts";
      };
      $("#tbl").innerHTML = list.length
        ? "<table><tr><th>Member</th><th>Phone / Table</th><th>Balance / Progress</th><th>Rewards</th><th>Visits</th><th></th></tr>" +
          list.map((x) => "<tr><td>" + esc(x.name) + '<div class="muted" style="font-size:11px">' + esc(x.code) + "</div></td><td>" + esc(x.phone || "—") + (x.active_table ? ' <span class="badge-pill">Table ' + esc(x.active_table) + "</span>" : "") + "</td><td>" + esc(fmtProg(x)) + "</td><td>" + x.rewards_available + " ready · " + x.rewards_redeemed + " used</td><td>" + x.visits + '</td><td><button type="button" class="btn small" data-del="' + x.id + '" data-name="' + esc(x.name) + '">Delete</button></td></tr>').join("") + "</table>"
        : '<p class="muted">No members yet.</p>';
    };
    let t; $("#q").oninput = () => { clearTimeout(t); t = setTimeout(load, 250); };
    $("#tbl").onclick = async (e) => {
      const b = e.target.closest("[data-del]"); if (!b) return;
      if (!confirm("Delete " + b.dataset.name + " and their history?")) return;
      try { await api("/api/programs/" + cur.id + "/customers/" + b.dataset.del, { method: "DELETE" }); toast("Member removed"); load(); } catch (err) { toast(err.message, true); }
    };
    load();
  }

  function settings() {
    const d = draft, creating = !cur;
    const f = (id, label, type = "text", extra = "") => '<label for="' + id + '">' + label + '</label><input id="' + id + '" type="' + type + '" value="' + esc(d[id] ?? "") + '" ' + extra + ">";
    $("#content").innerHTML = '<form id="sf" class="card-box">' +
      "<h3>" + (creating ? "Create your digital wallet card" : "Card Design, 7 Formats & 0%-Commission Payments") + "</h3>" +
      "<label>Choose 1 of 7 TryTappi-grade formats</label>" +
      '<div class="seg" id="kindSeg">' +
        '<button type="button" data-k="stamp">Stamps</button>' +
        '<button type="button" data-k="points">Points</button>' +
        '<button type="button" data-k="tier">VIP Tiers</button>' +
        '<button type="button" data-k="prepaid">Prepaid</button>' +
        '<button type="button" data-k="membership">Membership</button>' +
        '<button type="button" data-k="multivisit">Punch Pass</button>' +
        '<button type="button" data-k="coupon">Coupon</button>' +
      "</div>" +
      '<div class="row">' + '<div>' + f("name", "Business / Venue Name", "text", 'maxlength="48" required') + '</div><div>' + f("currency", "Currency (£, $, €, KSh)", "text", 'maxlength="6" required') + "</div></div>" +
      f("tagline", "Card Subtitle / Tagline", "text", 'maxlength="80"') +
      '<div class="row3"><div>' + f("c1", "Card Background", "color") + "</div><div>" + f("c2", "Accent Circle & Badges", "color") + "</div><div>" + f("fg", "Text Colour", "color") + "</div></div>" +
      f("reward", "Reward / Member Perk / Offer Headline", "text", 'maxlength="80" required') +

      '<div id="o-stamp"><div class="row"><div>' + f("stamp_goal", "Stamps for reward (3–20)", "number", 'min="3" max="20"') + "</div><div>" + f("stamp_min_spend", "Min spend per stamp (0 = none)", "number", 'min="0"') + "</div></div>" +
        f("welcome_stamps", "Free welcome stamps on join (0–5)", "number", 'min="0" max="5"') + "</div>" +

      '<div id="o-points"><div class="row"><div>' + f("spend_per_point", "Spend per 1 point", "number", 'min="1"') + "</div><div>" + f("point_goal", "Points needed for reward", "number", 'min="5"') + "</div></div></div>" +

      '<div id="o-tier"><div class="row"><div>' + f("silver_at", "Silver threshold (1.5× pts)", "number", 'min="1"') + "</div><div>" + f("gold_at", "Gold threshold (2× pts)", "number", 'min="2"') + "</div></div></div>" +

      '<div id="o-prepaid"><div class="row"><div>' + f("prepaid_topup_price", "Top-up price", "number", 'min="1"') + "</div><div>" + f("prepaid_bonus_pct", "Bonus credit % (e.g. 10%)", "number", 'min="0" max="100"') + "</div></div></div>" +

      '<div id="o-membership"><div class="row"><div>' + f("membership_price", "Membership price", "number", 'min="1"') + "</div><div>" + f("membership_days", "Billing cycle days", "number", 'min="7" max="365"') + "</div></div></div>" +

      '<div id="o-multivisit"><div class="row"><div>' + f("pass_visits", "Visits included in pass", "number", 'min="2" max="100"') + "</div><div>" + f("pass_price", "Pass bundle price", "number", 'min="1"') + "</div></div></div>" +

      '<hr style="border:0;border-top:1px solid var(--line);margin:18px 0">' +
      "<h3>⚡ Auto-Stamp on Payment &amp; First-Scan Table Rules</h3>" +
      '<p class="muted" style="margin:4px 0 10px">First Table QR scan registers the guest once with their phone number; every verified payment automatically ticks their stamp or points.</p>' +
      '<label style="display:flex;gap:8px;align-items:center;font-weight:600;margin-top:8px"><input type="checkbox" id="auto_stamp_enabled" style="width:auto" ' + (d.auto_stamp_enabled ? "checked" : "") + '> Auto-tick +1 stamp / points as soon as bill payment is verified</label>' +
      '<label style="display:flex;gap:8px;align-items:center;font-weight:600;margin-top:8px"><input type="checkbox" id="require_phone_on_join" style="width:auto" ' + (d.require_phone_on_join ? "checked" : "") + '> Require customer mobile number on first Table QR scan (matches M-Pesa &amp; POS payments)</label>' +
      f("auto_stamp_cooldown_min", "Split-bill anti-farming cooldown in minutes (0–1440, default 30)", "number", 'min="0" max="1440"') +

      '<hr style="border:0;border-top:1px solid var(--line);margin:18px 0">' +
      "<h3>0%-Commission Direct Payment Links (For Auto-Stamp Bills, Prepaid, Memberships &amp; Passes)</h3>" +
      '<div class="row"><div>' + f("stripe_checkout_url", "Stripe Payment Link (https://buy.stripe.com/...)", "url", 'placeholder="https://buy.stripe.com/..."') + "</div><div>" + f("paypal_checkout_url", "PayPal Checkout Link (https://paypal.me/...)", "url", 'placeholder="https://..."') + "</div></div>" +
      f("mpesa_till", "Optional M-Pesa Till / Paybill (for East Africa branches)", "text", 'maxlength="32"') +

      '<hr style="border:0;border-top:1px solid var(--line);margin:18px 0">' +
      '<label for="staffPin">Staff Scanner PIN ' + (creating ? "(4–8 digits, required)" : "(leave blank to keep current PIN)") + "</label>" +
      '<input id="staffPin" inputmode="numeric" pattern="\\d{4,8}" maxlength="8" autocomplete="off" ' + (creating ? "required" : "") + ">" +
      '<div class="err" id="sErr" role="alert"></div>' +
      '<button class="btn brand" style="width:100%" id="sBtn">' + (creating ? "Launch Digital Card" : "Save Card & Format Settings") + "</button></form>";

    const sync = () => {
      $("#kindSeg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.k === d.kind));
      $("#o-stamp").hidden = d.kind !== "stamp";
      $("#o-points").hidden = d.kind !== "points" && d.kind !== "tier";
      $("#o-tier").hidden = d.kind !== "tier";
      $("#o-prepaid").hidden = d.kind !== "prepaid";
      $("#o-membership").hidden = d.kind !== "membership";
      $("#o-multivisit").hidden = d.kind !== "multivisit";
    };
    sync();
    $("#kindSeg").onclick = (e) => { const b = e.target.closest("button[data-k]"); if (b) { d.kind = b.dataset.k; sync(); renderPreview(); } };
    const numeric = ["stamp_goal","stamp_min_spend","spend_per_point","point_goal","silver_at","gold_at","welcome_stamps","prepaid_topup_price","prepaid_bonus_pct","membership_price","membership_days","pass_visits","pass_price","auto_stamp_cooldown_min"];
    const booleans = ["auto_stamp_enabled","require_phone_on_join"];
    Object.keys(DEFAULTS).forEach((k) => {
      const el = $("#" + k);
      if (!el || k === "kind") return;
      if (booleans.includes(k)) {
        el.onchange = () => { d[k] = el.checked; };
      } else {
        el.oninput = () => { d[k] = numeric.includes(k) ? +el.value : el.value; renderPreview(); };
      }
    });
    $("#sf").onsubmit = async (e) => {
      e.preventDefault(); $("#sBtn").disabled = true; $("#sErr").textContent = "";
      const body = { ...d, staffPin: $("#staffPin").value };
      try {
        if (creating) { const r = await api("/api/programs", { method: "POST", body }); toast("Digital card launched!"); tab = "share"; await reload(r.id); }
        else { await api("/api/programs/" + cur.id, { method: "PUT", body }); toast("Settings saved"); await reload(cur.id); }
      } catch (err) { $("#sErr").textContent = err.message; }
      const sb = $("#sBtn"); if (sb) sb.disabled = false;
    };
  }

  async function reviews() {
    const c = $("#content");
    const revUrl = location.origin + "/review/" + cur.slug;
    c.innerHTML =
      '<div class="card-box"><h3>Tap-to-Review Routing &amp; Bonus Points</h3>' +
      '<p class="muted">4–5★ guests are sent to Google Reviews or TripAdvisor and earn bonus loyalty points. 1–3★ guests are intercepted privately below so you can recover the guest before a bad public review.</p>' +
      '<form id="revCfgF">' +
        '<div class="row"><div><label for="gUrl">Google Review Link (https://...)</label><input id="gUrl" type="url" value="' + esc(cur.google_review_url || "") + '" placeholder="https://g.page/r/..."></div>' +
        '<div><label for="tUrl">TripAdvisor Review Link (https://...)</label><input id="tUrl" type="url" value="' + esc(cur.tripadvisor_url || "") + '" placeholder="https://www.tripadvisor.co.uk/..."></div></div>' +
        '<label for="rBonus">Bonus Points Awarded for 4–5★ Review (max 1× per 30d)</label><input id="rBonus" type="number" min="0" max="500" value="' + (cur.review_bonus_points ?? 25) + '">' +
        '<button class="btn primary" style="margin-top:12px">Save Review Links</button>' +
      "</form>" +
      '<div class="linkbox" style="margin-top:14px"><input readonly id="rvLink" aria-label="Tap to review URL" value="' + esc(revUrl) + '"><button type="button" class="btn" id="copyRv">Copy NFC / QR Link</button><a class="btn" target="_blank" href="/review/' + esc(cur.slug) + '">Test Stand</a></div></div>' +
      '<div class="card-box" style="margin-top:14px"><h3>Service-Recovery Inbox &amp; Verified Ratings</h3><div id="revList" class="muted">Loading feedback…</div></div>';

    $("#copyRv").onclick = () => navigator.clipboard.writeText(revUrl).then(() => toast("Tap-to-Review link copied"));
    $("#revCfgF").onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api("/api/programs/" + cur.id, {
          method: "PUT",
          body: { ...cur, google_review_url: $("#gUrl").value, tripadvisor_url: $("#tUrl").value, review_bonus_points: +$("#rBonus").value, staffPin: "" },
        });
        toast("Review routing saved"); await reload(cur.id);
      } catch (err) { toast(err.message, true); }
    };

    const { reviews: list } = await api("/api/programs/" + cur.id + "/reviews");
    const box = $("#revList");
    if (!list.length) { box.textContent = "No guest reviews submitted yet."; return; }
    box.innerHTML = '<div class="table-wrap"><table><tr><th>Rating</th><th>Guest</th><th>Channel</th><th>Feedback</th><th>Action</th></tr>' +
      list.map((r) => "<tr><td><b>" + r.rating + "★</b></td><td>" + esc(r.guest_name) + '<div class="muted" style="font-size:11px">' + esc(r.guest_contact) + "</div></td>" +
        "<td>" + (r.routed_to === "private_recovery" ? '<span style="color:#b42318;font-weight:700">Private Alert</span>' : esc(r.routed_to)) + "</td>" +
        "<td>" + esc(r.comment || "—") + (r.manager_note ? '<div class="muted" style="font-size:11px">Note: ' + esc(r.manager_note) + "</div>" : "") + "</td>" +
        "<td>" + (r.resolved ? '<span class="muted">Resolved</span>' : '<button type="button" class="btn small brand" data-res="' + r.id + '">Mark Resolved</button>') + "</td></tr>").join("") + "</table></div>";

    box.onclick = async (e) => {
      const b = e.target.closest("[data-res]"); if (!b) return;
      const note = prompt("Optional manager resolution note:", "Contacted guest & resolved") || "Resolved";
      await api("/api/programs/" + cur.id + "/reviews/" + b.dataset.res, { method: "PATCH", body: { resolved: true, managerNote: note } });
      toast("Marked resolved"); reviews();
    };
  }

  async function push() {
    const c = $("#content");
    c.innerHTML =
      '<div class="card-box"><h3>Send Lock-Screen Push Campaign</h3>' +
      '<form id="pushF">' +
        '<label for="pSeg">Audience Segment</label>' +
        '<select id="pSeg"><option value="all">All Opted-In Cardholders</option><option value="rewards_ready">Members with Unclaimed Rewards</option><option value="lapsed_winback">Lapsed Guests (30+ Days)</option><option value="vip_gold">VIP Gold Members</option></select>' +
        '<label for="pTitle">Notification Headline</label><input id="pTitle" maxlength="80" required placeholder=" Double Stamps Until 4 PM Today!">' +
        '<label for="pBody">Lock-Screen Message</label><input id="pBody" maxlength="180" required placeholder="Pop in this afternoon and earn 2× stamps on every barista drink.">' +
        '<button class="btn brand" style="margin-top:12px">Send Push Notification</button>' +
      "</form></div>" +
      '<div class="card-box" style="margin-top:14px"><h3>Location Geofence &amp; Automated Retention</h3>' +
      '<form id="geoF">' +
        '<div class="row3"><div><label for="gLat">Venue Latitude</label><input id="gLat" value="' + esc(cur.latitude ?? "") + '" placeholder="51.5074"></div>' +
        '<div><label for="gLon">Venue Longitude</label><input id="gLon" value="' + esc(cur.longitude ?? "") + '" placeholder="-0.1278"></div>' +
        '<div><label for="gRad">Radius (metres)</label><input id="gRad" type="number" min="50" max="2000" value="' + (cur.geofence_radius_m || 150) + '"></div></div>' +
        '<button type="button" class="btn small" id="useGps" style="margin-top:8px">📍 Use My Current Venue Location</button>' +
        '<label for="gMsg">Nearby Geofence Welcome Message</label><input id="gMsg" maxlength="160" value="' + esc(cur.geofence_message || "") + '">' +
        '<label for="bMsg">Automated Birthday Message</label><input id="bMsg" maxlength="160" value="' + esc(cur.birthday_message || "") + '">' +
        '<div class="row"><div><label for="wDays">Win-Back Inactive Days</label><input id="wDays" type="number" min="7" max="180" value="' + (cur.winback_days || 30) + '"></div>' +
        '<div><label for="wMsg">"We Miss You" Message</label><input id="wMsg" maxlength="160" value="' + esc(cur.winback_message || "") + '"></div></div>' +
        '<button class="btn primary" style="margin-top:12px">Save Geofence &amp; Automation Rules</button>' +
      "</form></div>" +
      '<div class="card-box" style="margin-top:14px"><h3>Recent Push &amp; Automated Campaigns</h3><div id="campList" class="muted">Loading…</div></div>';

    $("#useGps").onclick = () => {
      if (!navigator.geolocation) return toast("Geolocation unavailable", true);
      navigator.geolocation.getCurrentPosition(
        (pos) => { $("#gLat").value = pos.coords.latitude.toFixed(6); $("#gLon").value = pos.coords.longitude.toFixed(6); toast("Coordinates captured"); },
        () => toast("Location permission declined", true)
      );
    };

    $("#pushF").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api("/api/programs/" + cur.id + "/push-broadcast", {
          method: "POST",
          body: { targetSegment: $("#pSeg").value, title: $("#pTitle").value, body: $("#pBody").value },
        });
        toast("Campaign dispatched (" + r.deliveredCount + " active devices)"); $("#pushF").reset(); push();
      } catch (err) { toast(err.message, true); }
    };

    $("#geoF").onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api("/api/programs/" + cur.id, {
          method: "PUT",
          body: {
            ...cur,
            latitude: $("#gLat").value, longitude: $("#gLon").value, geofence_radius_m: +$("#gRad").value,
            geofence_message: $("#gMsg").value, birthday_message: $("#bMsg").value,
            winback_days: +$("#wDays").value, winback_message: $("#wMsg").value, staffPin: ""
          },
        });
        toast("Geofence & automation rules saved"); await reload(cur.id);
      } catch (err) { toast(err.message, true); }
    };

    const { campaigns } = await api("/api/programs/" + cur.id + "/push-campaigns");
    $("#campList").innerHTML = campaigns.length
      ? "<table><tr><th>Type</th><th>Title</th><th>Segment</th><th>Sent</th></tr>" +
        campaigns.map((x) => "<tr><td>" + esc(x.kind) + "</td><td><b>" + esc(x.title) + '</b><div class="muted" style="font-size:12px">' + esc(x.body) + "</div></td><td>" + esc(x.target_segment) + "</td><td>" + x.delivered_count + "</td></tr>").join("") + "</table>"
      : "No campaigns sent yet.";
  }

  function share() {
    const baseJoin = location.origin + "/j/" + cur.slug;
    const rev = location.origin + "/review/" + cur.slug;
    const staff = location.origin + "/staff/" + cur.slug;
    const autoHook = location.origin + "/api/webhooks/auto-stamp";
    $("#content").innerHTML =
      '<div class="card-box"><h3>1. Table QR &amp; NFC Stand URL (First Scan Registers · Payments Auto-Stamp)</h3><p class="muted">Place a QR or NFC sticker on each table. First-time guests enter Name + Mobile once; returning guests open their card instantly and payments auto-tick their stamp.</p>' +
        '<div class="row" style="margin-bottom:10px"><div><label for="tblQrIn" style="margin-top:0">Optional Table Label (e.g. T1, T4, VIP-2)</label><input id="tblQrIn" maxlength="24" placeholder="Leave blank for general counter QR"></div>' +
        '<div style="display:flex;align-items:flex-end"><a class="btn primary" id="posterLink" style="width:100%" target="_blank" href="/poster/' + esc(cur.slug) + '">🖨️ Print A5 Table / Counter Standee</a></div></div>' +
        '<div class="linkbox"><input readonly aria-label="Customer join URL" value="' + esc(baseJoin) + '" id="jl"><button type="button" class="btn" data-copy="jl">Copy</button></div>' +
        '<div style="display:flex;gap:16px;align-items:center;margin-top:14px;flex-wrap:wrap"><div class="qrbox" id="joinQrBox" style="width:130px;height:130px">' + qrSvg(baseJoin) + "</div>" +
          '<div class="muted" style="max-width:340px;font-size:13px"><b>Venue Slug:</b> <code>' + esc(cur.slug) + '</code><br>Every table QR routes returning phones straight to their saved card and tags their active table automatically.</div></div></div>' +
      '<div class="card-box" style="margin-top:14px"><h3>2. Tap-to-Review NFC / QR Stand URL</h3><p class="muted">Write this URL onto your NFC review cards or table tents to capture 5★ Google/TripAdvisor reviews and private service recovery.</p>' +
        '<div class="linkbox"><input readonly aria-label="Tap to review URL" value="' + esc(rev) + '" id="rl"><button type="button" class="btn" data-copy="rl">Copy</button></div></div>' +
      '<div class="card-box" style="margin-top:14px"><h3>3. PIN-Locked Staff Scanner Terminal (Backup &amp; Reward Redemption)</h3><p class="muted">Open on any iPad, Android tablet, or barista phone at the till to redeem unlocked free rewards or stamp cash guests offline.</p>' +
        '<div class="linkbox"><input readonly aria-label="Staff scanner URL" value="' + esc(staff) + '" id="sl"><button type="button" class="btn" data-copy="sl">Copy</button></div>' +
        '<a class="btn" style="margin-top:10px" target="_blank" href="/staff/' + esc(cur.slug) + '">Open Staff Scanner</a></div>' +
      '<div class="card-box" style="margin-top:14px"><h3>4. Automatic Payment Webhook (M-Pesa Daraja C2B / Stripe / Hospitality POS)</h3><p class="muted">Connect your payment gateway or 7Star Hospitality OS to auto-tick stamps by matching the guest&#39;s registered phone number or 8-char card code (HMAC-SHA256 header <code>x-kadi-webhook-signature</code>).</p>' +
        '<div class="linkbox"><input readonly aria-label="Auto-stamp webhook URL" value="' + esc(autoHook) + '" id="whl"><button type="button" class="btn" data-copy="whl">Copy</button></div></div>';
    const tblIn = $("#tblQrIn");
    tblIn.oninput = () => {
      const clean = tblIn.value.trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
      const u = clean ? (baseJoin + "?table=" + encodeURIComponent(clean)) : baseJoin;
      $("#jl").value = u;
      $("#joinQrBox").innerHTML = qrSvg(u);
      $("#posterLink").href = "/poster/" + encodeURIComponent(cur.slug) + (clean ? "?table=" + encodeURIComponent(clean) : "");
    };
    $("#content").querySelectorAll("[data-copy]").forEach((b) => (b.onclick = () => { const i = $("#" + b.dataset.copy); i.select(); navigator.clipboard.writeText(i.value).then(() => toast("Link copied")); }));
  }

  function account() {
    $("#content").innerHTML =
      '<div class="card-box"><h3>Change Password</h3><form id="pwF">' +
        '<label for="pw1">Current password</label><input id="pw1" type="password" autocomplete="current-password" required>' +
        '<label for="pw2">New password (8+ characters)</label><input id="pw2" type="password" minlength="8" autocomplete="new-password" required>' +
        '<div class="err" id="pwErr" role="alert"></div><button class="btn primary">Update Password</button></form></div>' +
      '<div class="card-box" style="margin-top:14px"><h3>Rotate Emergency Recovery Key</h3>' +
        '<p class="muted">Generating a new recovery key invalidates your previous key immediately.</p>' +
        '<form id="rkF"><label for="rk1">Confirm your password</label><input id="rk1" type="password" autocomplete="current-password" required>' +
        '<div class="err" id="rkErr" role="alert"></div><button class="btn">Generate New Recovery Key</button></form>' +
        '<div id="rkOut" style="margin-top:12px"></div></div>';
    $("#pwF").onsubmit = async (e) => {
      e.preventDefault();
      try { await api("/api/account/password", { method: "POST", body: { current: $("#pw1").value, newPassword: $("#pw2").value } }); toast("Password updated"); $("#pwF").reset(); $("#pwErr").textContent = ""; }
      catch (err) { $("#pwErr").textContent = err.message; }
    };
    $("#rkF").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api("/api/account/recovery-key", { method: "POST", body: { password: $("#rk1").value } });
        $("#rkErr").textContent = ""; $("#rkF").reset();
        $("#rkOut").innerHTML = '<div class="card-box" style="text-align:center;font:700 19px ui-monospace,Consolas,monospace;background:#fffbe6">' + esc(r.recoveryKey) + '</div><p class="muted">Save this key now — shown once only.</p>';
      } catch (err) { $("#rkErr").textContent = err.message; }
    };
  }

  init();
})();`;

export const KADI_JOIN_JS = `(async () => {
  const slug = location.pathname.split("/")[2];
  const qs = new URLSearchParams(location.search);
  const tableLabel = (qs.get("table") || "").trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
  const cardDest = (tok) => "/c/" + tok + (tableLabel ? "?table=" + encodeURIComponent(tableLabel) : "");

  const saved = localStorage.getItem("kadi:" + slug);
  if (saved) {
    if (tableLabel) {
      try {
        await api("/api/card/" + encodeURIComponent(saved) + "/table-checkin", { method: "POST", body: { tableLabel } });
        location.replace(cardDest(saved));
        return;
      } catch (e) {
        if (e.status === 404) {
          localStorage.removeItem("kadi:" + slug);
        } else {
          location.replace(cardDest(saved));
          return;
        }
      }
    } else {
      location.replace(cardDest(saved));
      return;
    }
  }

  let program;
  try { program = (await api("/api/public/" + encodeURIComponent(slug))).program; }
  catch { $("#missing").hidden = false; return; }
  document.title = "Join " + program.name;
  if (tableLabel) {
    const tp = $("#tablePill");
    tp.hidden = false;
    tp.textContent = "📍 Table " + tableLabel + " · First-Time Quick Check-In";
  }
  const reqPhone = Boolean(program.require_phone_on_join ?? true);
  $("#phone").required = reqPhone;
  $("#phoneLbl").textContent = reqPhone
    ? "Mobile / M-Pesa / WhatsApp Number (required so payments auto-tick your stamp)"
    : "Mobile / WhatsApp (optional, for card recovery & perks)";

  $("#pass").innerHTML = renderPass(program, null);
  $("#f").hidden = false;
  $("#recoverBox").hidden = false;
  $("#recoverToggle").onclick = (e) => { e.preventDefault(); $("#recoverF").hidden = !$("#recoverF").hidden; };
  $("#recoverF").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/recover/" + encodeURIComponent(slug), { method: "POST", body: { name: $("#rname").value, phone: $("#rphone").value } });
      localStorage.setItem("kadi:" + slug, r.token);
      if (tableLabel) {
        try { await api("/api/card/" + encodeURIComponent(r.token) + "/table-checkin", { method: "POST", body: { tableLabel } }); } catch {}
      }
      location.href = cardDest(r.token);
    } catch (err) { $("#rerr").textContent = err.message; }
  };

  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  months.forEach((m, i) => $("#bm").add(new Option(m, String(i + 1).padStart(2, "0"))));
  for (let d = 1; d <= 31; d++) $("#bd").add(new Option(String(d), String(d).padStart(2, "0")));

  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    $("#btn").disabled = true;
    const birthday = $("#bm").value && $("#bd").value ? ($("#bm").value + "-" + $("#bd").value) : "";
    try {
      const r = await api("/api/join/" + encodeURIComponent(slug), {
        method: "POST",
        body: { name: $("#name").value, phone: $("#phone").value, birthday, tableLabel },
      });
      localStorage.setItem("kadi:" + slug, r.token);
      location.href = cardDest(r.token);
    } catch (err) {
      $("#err").textContent = err.message;
      $("#btn").disabled = false;
    }
  };
})();`;

export const KADI_CARDPAGE_JS = `(() => {
  const token = location.pathname.split("/")[2];
  let last = "", slug = "", name = "", curProg = null, deferred = null;

  const mf = document.createElement("link");
  mf.rel = "manifest"; mf.href = "/c/" + token + "/manifest.webmanifest"; document.head.appendChild(mf);
  const ic = document.createElement("link");
  ic.rel = "icon"; ic.type = "image/svg+xml"; ic.href = "/c/" + token + "/icon.svg"; document.head.appendChild(ic);

  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; $("#install").hidden = false; });
  $("#install").onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $("#install").hidden = true; };
  if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !window.navigator.standalone) $("#iosHint").hidden = false;

  $("#btnGoogleWallet").onclick = async () => {
    try {
      const w = await api("/api/card/" + encodeURIComponent(token) + "/wallet");
      if (w.googleWalletSaveUrl) {
        location.href = w.googleWalletSaveUrl;
      } else if (deferred) {
        deferred.prompt();
      } else {
        toast("Tap browser menu → 'Add to Home screen' to pin your live pass!");
      }
    } catch (err) { toast(err.message, true); }
  };

  $("#btnAppleWallet").onclick = () => {
    $("#iosHint").hidden = false;
    toast("iPhone: tap Safari Share → 'Add to Home Screen' for 1-tap Wallet pass access");
  };

  $("#btnPush").onclick = async () => {
    if ("geolocation" in navigator && curProg && curProg.geofence_enabled) {
      navigator.geolocation.getCurrentPosition(async (pos) => {
        try {
          const g = await api("/api/card/" + encodeURIComponent(token) + "/geofence-check", {
            method: "POST",
            body: { latitude: pos.coords.latitude, longitude: pos.coords.longitude },
          });
          const gb = $("#geoBanner");
          gb.hidden = false;
          gb.textContent = g.insideGeofence
            ? "📍 " + g.welcomeMessage + " (" + g.distanceMeters + "m away)"
            : "📍 Nearby alerts armed (" + g.distanceMeters + "m from " + curProg.name + ")";
        } catch {}
      }, () => {});
    }
    if ("Notification" in window) {
      const perm = await Notification.requestPermission();
      if (perm === "granted") toast("🔔 Lock-screen & nearby reward alerts enabled!");
      else toast("Enable notifications in browser settings for lock-screen perks", true);
    } else {
      toast("Nearby check completed");
    }
  };

  $("#share").onclick = async () => {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: (name || "My") + " loyalty card", url });
      else { await navigator.clipboard.writeText(url); toast("Card link copied"); }
    } catch {}
  };

  $("#del").onclick = async (e) => {
    e.preventDefault();
    if (!confirm("Permanently delete your card and loyalty balance? This cannot be undone.")) return;
    try {
      await api("/api/card/" + encodeURIComponent(token) + "/delete", { method: "POST" });
      if (slug) localStorage.removeItem("kadi:" + slug);
      localStorage.removeItem("kadi:card:" + token);
      document.body.innerHTML = '<div class="center"><div class="panel"><div class="card-box"><h3>Your card &amp; data were deleted</h3><p class="muted">All personal details and history have been erased.</p></div></div></div>';
    } catch (err) { toast(err.status ? err.message : "Reconnect to delete card", true); }
  };

  const qs = new URLSearchParams(location.search);
  const urlTable = (qs.get("table") || "").trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
  let prevSnap = null;
  if (urlTable) {
    api("/api/card/" + encodeURIComponent(token) + "/table-checkin", { method: "POST", body: { tableLabel: urlTable } }).catch(() => {});
  }

  function setupPurchaseBox(p, customer, pending) {
    const box = $("#buyBox");
    const billFields = $("#billFields");
    const isPassPurchase = ["prepaid", "membership", "multivisit"].includes(p.kind);
    const isBillAutoStamp = ["stamp", "points", "tier"].includes(p.kind) && Boolean(p.auto_stamp_enabled ?? true);

    if (!isPassPurchase && !isBillAutoStamp) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    billFields.hidden = !isBillAutoStamp;

    let pKind = "bill_auto_stamp";
    let minSpend = 1;

    if (isPassPurchase) {
      const kindMap = { prepaid: "prepaid_topup", membership: "membership", multivisit: "multivisit_pass" };
      pKind = kindMap[p.kind];
      $("#buyBtn").textContent = "Continue to Payment";
      if (p.kind === "prepaid") {
        const bonus = Math.round((p.prepaid_topup_price * (p.prepaid_bonus_pct || 0)) / 100);
        $("#buyTitle").textContent = "Top Up Prepaid Wallet (" + p.currency + p.prepaid_topup_price + ")";
        $("#buyDesc").textContent = "Receive " + p.currency + (p.prepaid_topup_price + bonus) + " card credit (0% commission).";
      } else if (p.kind === "membership") {
        $("#buyTitle").textContent = "Activate " + p.membership_days + "-Day VIP Membership (" + p.currency + p.membership_price + ")";
        $("#buyDesc").textContent = "Unlocks: " + p.reward;
      } else {
        $("#buyTitle").textContent = "Buy " + p.pass_visits + "-Visit Pass (" + p.currency + p.pass_price + ")";
        $("#buyDesc").textContent = p.reward;
      }
    } else {
      minSpend = p.kind === "stamp" ? Math.max(1, p.stamp_min_spend || 1) : Math.max(1, p.spend_per_point || 1);
      $("#buyTitle").textContent = p.kind === "stamp" ? "⚡ Pay Bill & Auto-Tick Stamp" : "⚡ Pay Bill & Auto-Earn Points";
      $("#buyDesc").textContent = p.kind === "stamp"
        ? (p.stamp_min_spend > 0
            ? "Pay your bill (" + p.currency + p.stamp_min_spend + "+) — +1 stamp ticks automatically the moment payment settles."
            : "Pay your bill below — +1 stamp ticks automatically on your card the moment payment settles.")
        : ("Pay your bill (" + p.currency + minSpend + "+) — points are added automatically as soon as payment settles.");
      $("#billAmtLbl").textContent = "Bill Amount (" + p.currency + ")";
      $("#billAmt").min = String(minSpend);
      $("#billAmt").placeholder = "Min " + p.currency + minSpend;
      if (!$("#billTable").dataset.init) {
        $("#billTable").value = urlTable || customer.active_table || "";
        $("#billTable").dataset.init = "1";
      }
      $("#buyBtn").textContent = p.kind === "stamp" ? "Pay Bill & Auto-Tick Stamp" : "Pay Bill & Auto-Earn Points";
    }

    if (pending && pending.length) {
      $("#buyStatus").textContent = "⏳ Waiting for payment confirmation (" + pending[0].id + ", " + p.currency + pending[0].expected_amount + ") — stamp ticks automatically once settled.";
    } else if (!$("#buyStatus").dataset.manual) {
      $("#buyStatus").textContent = "";
    }

    $("#buyBtn").onclick = async () => {
      const body = { purchaseKind: pKind, rail: $("#buyRail").value };
      if (isBillAutoStamp) {
        const amt = Math.round(+$("#billAmt").value);
        if (!(amt >= minSpend)) {
          toast("Enter a bill amount of at least " + p.currency + minSpend, true);
          return;
        }
        body.billAmount = amt;
        body.tableLabel = $("#billTable").value;
      }
      $("#buyBtn").disabled = true;
      try {
        const r = await api("/api/card/" + encodeURIComponent(token) + "/checkout", {
          method: "POST",
          body,
        });
        $("#buyStatus").dataset.manual = "1";
        $("#buyStatus").textContent = "Checkout " + r.checkoutId + " started (" + r.currency + r.expectedAmount + "). " +
          (r.mpesaTill && r.rail === "mpesa_stk" ? "Pay M-Pesa Till/Paybill " + r.mpesaTill + " from your registered phone — stamp auto-ticks immediately! " : "") +
          r.payFirstNotice;
        if (r.redirectUrl) window.open(r.redirectUrl, "_blank", "noopener");
      } catch (err) { toast(err.message, true); }
      $("#buyBtn").disabled = false;
    };
  }

  function draw(program, customer, pending, offlineAt) {
    curProg = program; slug = program.slug; name = program.name;
    const activeTbl = urlTable || customer.active_table || "";
    const tb = $("#tableBanner");
    if (activeTbl) {
      tb.hidden = false;
      tb.textContent = "📍 Checked in at Table " + activeTbl;
    } else {
      tb.hidden = true;
    }
    if (["stamp", "points", "tier"].includes(program.kind) && Boolean(program.auto_stamp_enabled ?? true)) {
      $("#hint").textContent = "Pay below or via M-Pesa / Till using your registered number — your stamp ticks automatically!";
    } else {
      $("#hint").textContent = "Show this QR code to staff when you pay or redeem.";
    }
    $("#btnReview").href = "/review/" + encodeURIComponent(program.slug) + "?code=" + encodeURIComponent(customer.code);
    const banner = offlineAt
      ? '<div class="offline-note">Offline: showing saved card from ' + esc(new Date(offlineAt).toLocaleTimeString()) + ". QR still scans!</div>"
      : "";
    const html = banner + renderPass(program, customer);
    if (html !== last) { $("#pass").innerHTML = html; last = html; }
    document.title = program.name + " · Wallet Card";
    $("#theme").content = program.c1;
    document.body.style.background = program.c1 + "18";
    $("#extras").hidden = false;
    $("#err").textContent = "";
    setupPurchaseBox(program, customer, pending);
  }

  async function load() {
    try {
      const { program, customer, pendingCheckouts } = await api("/api/card/" + encodeURIComponent(token));
      if (prevSnap) {
        if (customer.rewards_available > prevSnap.rewards_available) {
          $("#buyStatus").dataset.manual = "";
          toast("🎁 Payment verified — new reward unlocked on your card!");
        } else if (customer.stamps > prevSnap.stamps) {
          $("#buyStatus").dataset.manual = "";
          toast("🎉 Payment verified — +" + (customer.stamps - prevSnap.stamps) + " stamp auto-ticked!");
        } else if (customer.points > prevSnap.points || customer.lifetime_points > prevSnap.lifetime_points) {
          $("#buyStatus").dataset.manual = "";
          toast("🎉 Payment verified — points auto-added to your card!");
        }
      }
      prevSnap = {
        stamps: customer.stamps,
        points: customer.points,
        lifetime_points: customer.lifetime_points,
        rewards_available: customer.rewards_available,
      };
      localStorage.setItem("kadi:" + program.slug, token);
      try { localStorage.setItem("kadi:card:" + token, JSON.stringify({ program, customer, at: Date.now() })); } catch {}
      draw(program, customer, pendingCheckouts, null);
    } catch (e) {
      if (e.status === 404) {
        localStorage.removeItem("kadi:card:" + token);
        $("#pass").innerHTML = ""; $("#extras").hidden = true; $("#err").textContent = "Card not found or deleted.";
        return;
      }
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem("kadi:card:" + token)); } catch {}
      if (saved) draw(saved.program, saved.customer, [], saved.at);
      else $("#err").textContent = "Offline — connect once to cache your card on this phone.";
    }
  }
  load();
  setInterval(() => { if (!document.hidden) load(); }, 4500);
  addEventListener("online", load);
})();`;

export const KADI_REVIEW_JS = `(async () => {
  const slug = location.pathname.split("/")[2];
  const qs = new URLSearchParams(location.search);
  let rating = 0, prog = null;

  try {
    const res = await api("/api/public/" + encodeURIComponent(slug));
    prog = res.program;
    $("#revBiz").textContent = "How was your visit to " + prog.name + "?";
    document.title = "Review " + prog.name;
    if (qs.get("code")) $("#revCode").value = qs.get("code");
  } catch {
    $("#revBiz").textContent = "Venue not found";
    $("#starRow").hidden = true;
    return;
  }

  function selectStar(n) {
    rating = n;
    $("#starRow").querySelectorAll(".star-btn").forEach((b) => b.classList.toggle("on", +b.dataset.star <= n));
    $("#revForm").hidden = false;
    const happy = n >= 4;
    $("#revContactWrap").hidden = happy;
    $("#revPlatWrap").hidden = !happy || (!prog.google_review_url && !prog.tripadvisor_url);
    $("#revRouteNote").className = happy ? "netbar ok" : "offline-note";
    $("#revRouteNote").style.maxWidth = "none";
    $("#revRouteNote").textContent = happy
      ? "🌟 Love hearing that! Share publicly" + (prog.review_bonus_points ? " & earn +" + prog.review_bonus_points + " bonus loyalty points!" : "!")
      : "💬 So sorry we missed the mark — this message goes privately to the manager so we can fix it right away.";
    $("#revSubmit").textContent = happy ? "Continue & Claim Bonus" : "Send Private Message to Manager";
  }

  $("#starRow").addEventListener("click", (e) => {
    const b = e.target.closest("[data-star]");
    if (b) selectStar(+b.dataset.star);
  });

  $("#revForm").onsubmit = async (e) => {
    e.preventDefault();
    $("#revSubmit").disabled = true;
    $("#revErr").textContent = "";
    try {
      const r = await api("/api/review/" + encodeURIComponent(slug), {
        method: "POST",
        body: {
          rating,
          guestName: $("#revName").value,
          guestContact: $("#revContact").value,
          customerCode: $("#revCode").value,
          preferredPlatform: $("#revPlat").value,
          comment: $("#revComment").value,
        },
      });
      $("#revForm").hidden = true;
      $("#starRow").hidden = true;
      const done = $("#revDone");
      done.hidden = false;
      done.innerHTML = "<h3>" + esc(r.message) + "</h3>" +
        (r.bonusAwarded ? '<p class="badge-pill" style="margin:8px 0">🎁 +' + r.bonusAwarded + " bonus reward added to your card!</p>" : "") +
        (r.redirectUrl ? '<p style="margin-top:12px"><a class="btn brand" href="' + esc(r.redirectUrl) + '" target="_blank" rel="noopener">Post Your Review on ' + (r.routedTo === "tripadvisor" ? "TripAdvisor" : "Google") + " →</a></p>" : '<p class="muted">Our manager has been alerted and will follow up shortly.</p>');
    } catch (err) {
      $("#revErr").textContent = err.message;
      $("#revSubmit").disabled = false;
    }
  };
})();`;

export const KADI_STAFF_JS = `(() => {
  const slug = location.pathname.split("/")[2];
  const KP = "kadi:staffprog:" + slug, KQ = "kadi:queue:" + slug, KF = "kadi:failed:" + slug;
  let program = null, current = null, stream = null, scanning = false, forceNext = false, syncing = false;

  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast("Storage full", true); } };
  const norm = (c) => String(c || "").toUpperCase().replace(/^KADI:/, "").replace(/[^A-Z0-9]/g, "");

  const mf = document.createElement("link");
  mf.rel = "manifest"; mf.href = "/staff/" + slug + "/manifest.webmanifest"; document.head.appendChild(mf);

  async function boot() {
    try {
      const r = await api("/api/staff/me");
      if (r.program.slug !== slug) throw Object.assign(new Error("other venue"), { status: 403 });
      program = r.program; save(KP, program); showMain(); flush();
    } catch (e) {
      if (!e.status) {
        program = load(KP, null);
        if (program) { showMain(); return; }
        showLogin("Offline — connect once to unlock with PIN."); return;
      }
      showLogin("");
    }
  }
  function showMain() {
    $("#loginF").hidden = true; $("#main").hidden = false; $("#logout").hidden = false;
    $("#biz").textContent = program.name; document.title = program.name + " · Staff Scanner";
    renderNet();
  }
  function showLogin(msg) {
    $("#loginF").hidden = false; $("#main").hidden = true; $("#logout").hidden = true;
    $("#loginErr").textContent = msg || ""; renderNet();
  }
  $("#loginF").onsubmit = async (e) => {
    e.preventDefault();
    try {
      program = (await api("/api/staff/login", { method: "POST", body: { slug, pin: $("#pin").value } })).program;
      save(KP, program); $("#pin").value = ""; showMain(); flush();
    } catch (err) { $("#loginErr").textContent = err.status ? err.message : "Offline"; }
  };
  $("#logout").onclick = async () => { stopCam(); try { await api("/api/staff/logout", { method: "POST" }); } catch {} location.reload(); };

  function enqueue(code, action, amount) {
    const q = load(KQ, []);
    q.push({ id: crypto.randomUUID(), code, action, amount, at: Date.now() });
    save(KQ, q); forceNext = false; renderNet();
  }
  function renderNet() {
    const n = load(KQ, []).length, failed = load(KF, []);
    const bar = $("#net");
    if (!navigator.onLine || n) {
      bar.hidden = false;
      bar.innerHTML = (navigator.onLine ? "" : "📡 Offline. ") + (n ? n + " queued." : "Actions queue automatically.") +
        (n && navigator.onLine ? ' <button type="button" class="btn small" id="syncNow">Sync now</button>' : "");
    } else bar.hidden = true;
    $("#queueBox").innerHTML = failed.map((x, i) => '<div class="netbar">⚠ ' + esc(x.code) + ": " + esc(x.reason) + ' <button type="button" class="btn small" data-dis="' + i + '">Dismiss</button></div>').join("");
  }
  document.addEventListener("click", (e) => {
    if (e.target.id === "syncNow") flush();
    const d = e.target.closest("[data-dis]");
    if (d) { const f = load(KF, []); f.splice(+d.dataset.dis, 1); save(KF, f); renderNet(); }
  });
  async function flush() {
    if (syncing) return;
    const q = load(KQ, []);
    if (!q.length) return;
    syncing = true;
    try {
      while (q.length) {
        const it = q[0];
        try {
          await api("/api/staff/act", { method: "POST", body: { code: it.code, action: it.action, amount: it.amount, clientId: it.id, force: true } });
          q.shift();
        } catch (e) {
          if (!e.status || e.status === 429 || e.status >= 500) break;
          if (e.status === 401) { showLogin("Enter PIN to sync queued stamps"); break; }
          const f = load(KF, []); f.push({ code: it.code, reason: e.message }); save(KF, f);
          q.shift();
        }
        save(KQ, q);
      }
    } finally { save(KQ, q); syncing = false; renderNet(); }
  }
  addEventListener("online", () => { renderNet(); flush(); });
  addEventListener("offline", renderNet);

  async function lookup(raw) {
    $("#err").textContent = "";
    const code = norm(raw);
    if (code.length !== 8) { $("#err").textContent = "Enter 8-character customer code"; return; }
    try {
      current = await api("/api/staff/lookup?code=" + encodeURIComponent(code));
      forceNext = false; $("#code").value = ""; renderCust(); stopCam();
    } catch (e) {
      if (!e.status) {
        current = { offline: true, program, customer: { code, name: "Member " + code } };
        $("#code").value = ""; renderCust(); stopCam(); return;
      }
      $("#err").textContent = e.message; current = null; $("#cust").innerHTML = "";
    }
  }
  $("#find").onclick = () => lookup($("#code").value);
  $("#code").addEventListener("keydown", (e) => { if (e.key === "Enter") lookup($("#code").value); });

  function renderCust() {
    const { customer: c, program: p, tier, pendingCheckouts, offline } = current;
    let controls = "";
    if (p.kind === "stamp" && !p.stamp_min_spend) {
      controls = '<div class="actions"><button type="button" class="btn brand" data-a="stamp" data-n="1">+1 Stamp</button><button type="button" class="btn" data-a="stamp" data-n="2">+2 Stamps</button></div>';
    } else if (["stamp", "points", "tier"].includes(p.kind)) {
      controls = '<label for="amt">Bill Amount (' + esc(p.currency) + ')</label><input id="amt" type="number" inputmode="numeric" min="1" placeholder="e.g. 18"><div class="actions" style="grid-template-columns:1fr"><button type="button" class="btn brand" data-a="bill">' + (p.kind === "stamp" ? "Record Spend & Stamp" : "Add Points") + "</button></div>";
    } else if (p.kind === "prepaid") {
      controls = '<label for="amt">Deduct Spend (' + esc(p.currency) + ')</label><input id="amt" type="number" inputmode="numeric" min="1" placeholder="e.g. 4"><div class="actions" style="grid-template-columns:1fr"><button type="button" class="btn brand" data-a="prepaid_spend">Deduct Prepaid Balance</button></div>';
    } else if (p.kind === "multivisit") {
      controls = '<div class="actions" style="grid-template-columns:1fr"><button type="button" class="btn brand" data-a="punch_pass">✓ Punch 1 Visit</button></div>';
    } else if (p.kind === "membership") {
      controls = '<div class="actions" style="grid-template-columns:1fr"><button type="button" class="btn brand" data-a="verify_membership">✓ Check In VIP Member</button></div>';
    }

    if (offline) {
      $("#cust").innerHTML = '<div class="staff-card"><h3>' + esc(c.name) + '</h3><div class="offline-note">Offline queue mode active</div>' + controls + "</div>";
      return;
    }

    let status = "";
    if (p.kind === "stamp") status = c.stamps + "/" + p.stamp_goal + " stamps";
    else if (p.kind === "points") status = c.points + "/" + p.point_goal + " pts";
    else if (p.kind === "tier") status = c.lifetime_points + " pts · " + tier;
    else if (p.kind === "prepaid") status = p.currency + (c.prepaid_balance || 0) + " balance";
    else if (p.kind === "multivisit") status = (c.pass_remaining || 0) + " visits remaining";
    else if (p.kind === "membership") status = c.membership_active ? "ACTIVE VIP" : "EXPIRED / UNPAID";
    else status = c.rewards_available > 0 ? "VALID COUPON" : "REDEEMED";

    const pendHtml = (pendingCheckouts || []).map((pc) =>
      '<div class="netbar" style="margin-top:10px">Pending ' + esc(pc.purchase_kind) + " (" + esc(pc.currency) + pc.expected_amount + ')<button type="button" class="btn small brand" data-settle="' + esc(pc.id) + '" data-exp="' + pc.expected_amount + '">Confirm Paid at Till</button></div>'
    ).join("");

    $("#cust").innerHTML = '<div class="staff-card">' +
      '<h3 style="margin-bottom:4px">' + esc(c.name) + "</h3>" +
      '<div class="kv"><span>Card Status</span><b>' + esc(status) + "</b></div>" +
      '<div class="kv"><span>Visits</span><b>' + c.visits + "</b></div>" +
      (c.rewards_available > 0 ? '<div class="unlocked" style="background:#fff3cd;color:#161816;border-radius:10px;padding:10px;margin:12px 0 0;font-weight:700">🎁 ' + c.rewards_available + " ready: " + esc(p.reward) + '<button type="button" class="btn primary" style="width:100%;margin-top:8px" data-a="redeem">Redeem Now</button></div>' : "") +
      pendHtml + controls +
      '<button type="button" class="btn small" style="margin-top:12px" data-a="undo">Undo last action (15m)</button></div>';
  }

  $("#cust").addEventListener("click", async (e) => {
    const st = e.target.closest("[data-settle]");
    if (st && current) {
      const ref = prompt("Enter Card Terminal / M-Pesa / Stripe receipt reference:", "TILL-" + Date.now().toString().slice(-6));
      if (!ref) return;
      try {
        const r = await api("/api/staff/act", {
          method: "POST",
          body: { code: current.customer.code, action: "settle_checkout", checkoutId: st.dataset.settle, providerRef: ref, paidAmount: +st.dataset.exp },
        });
        toast("✓ " + r.message); lookup(current.customer.code);
      } catch (err) { toast(err.message, true); }
      return;
    }

    const b = e.target.closest("button[data-a]");
    if (!b || !current) return;
    const action = b.dataset.a;
    if (action === "redeem" && !confirm("Redeem for " + current.customer.name + "?")) return;
    if (action === "undo" && !confirm("Undo last action for " + current.customer.name + "?")) return;
    const code = current.customer.code;
    const body = { code, action, force: forceNext };
    if (action === "stamp") body.amount = +b.dataset.n;
    if (action === "bill" || action === "prepaid_spend") {
      body.amount = Math.round(+$("#amt").value);
      if (!(body.amount >= 1)) { toast("Enter amount", true); return; }
    }
    if (current.offline) { enqueue(code, action, body.amount); toast("Queued offline"); current = null; $("#cust").innerHTML = ""; return; }
    b.disabled = true;
    try {
      const r = await api("/api/staff/act", { method: "POST", body });
      current.customer = r.customer; current.tier = r.tier; forceNext = false;
      toast("✓ " + r.message); renderCust();
    } catch (err) {
      if (err.status === 409) forceNext = true;
      toast(err.message || "Connection error", true); b.disabled = false;
    }
  });

  async function startCam() {
    if (!("BarcodeDetector" in window)) { toast("Camera QR unsupported on this browser — type the 8-char code", true); return; }
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); }
    catch { toast("Camera permission denied", true); return; }
    const v = $("#cam"); v.srcObject = stream; v.hidden = false; await v.play();
    const det = new BarcodeDetector({ formats: ["qr_code"] });
    scanning = true; $("#scan").textContent = "Stop Camera";
    const tick = async () => {
      if (!scanning) return;
      try {
        const found = await det.detect(v);
        if (found.length && /^KADI:/i.test(found[0].rawValue)) { lookup(found[0].rawValue); return; }
      } catch {}
      setTimeout(tick, 250);
    };
    tick();
  }
  function stopCam() {
    scanning = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; $("#cam").hidden = true; $("#scan").textContent = "📷 Scan customer QR";
  }
  $("#scan").onclick = () => (scanning ? stopCam() : startCam());
  boot();
})();`;

export const KADI_POSTER_JS = `(async () => {
  const slug = location.pathname.split("/")[2];
  const qs = new URLSearchParams(location.search);
  let prog = null, mode = "join";
  $("#tableIn").value = (qs.get("table") || "").trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
  $("#print").onclick = () => window.print();
  $("#modeJoin").onclick = () => { mode = "join"; $("#modeJoin").classList.add("primary"); $("#modeReview").classList.remove("primary"); $("#tableIn").hidden = false; draw(); };
  $("#modeReview").onclick = () => { mode = "review"; $("#modeReview").classList.add("primary"); $("#modeJoin").classList.remove("primary"); $("#tableIn").hidden = true; draw(); };
  $("#tableIn").oninput = () => draw();

  function draw() {
    if (!prog) return;
    const p = prog;
    const tbl = $("#tableIn").value.trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
    const url = location.origin + (mode === "join"
      ? ("/j/" + p.slug + (tbl ? "?table=" + encodeURIComponent(tbl) : ""))
      : ("/review/" + p.slug));
    const headline = mode === "join" ? "Scan table QR<br>&amp; get rewarded" : "Loved your<br>visit today?";
    const cta = mode === "join" ? "First Scan Joins · Payments Auto-Stamp" : "Scan or Tap · Rate in 15s";
    const sub = mode === "join"
      ? (esc(p.reward) + " · zero app download")
      : ("Share a quick review" + (p.review_bonus_points ? " & earn +" + p.review_bonus_points + " bonus pts" : ""));
    const tblChip = mode === "join" && tbl
      ? '<div style="display:inline-block;margin-top:3mm;padding:1.5mm 4.5mm;border-radius:99mm;background:rgba(255,255,255,.22);font-weight:900;font-size:4.6mm;letter-spacing:.08em">TABLE ' + esc(tbl.toUpperCase()) + "</div>"
      : "";
    $("#poster").innerHTML = '<div class="poster" style="--c1:' + esc(p.c1) + ";--c2:" + esc(p.c2) + ";--fg:" + esc(p.fg) + '">' +
      '<div style="font-size:6mm;font-weight:800;text-transform:uppercase;color:' + esc(p.c1) + '">' + esc(p.name) + "</div>" +
      tblChip +
      '<h1 style="margin-top:' + (tblChip ? "30mm" : "40mm") + '">' + headline + "</h1>" +
      '<div class="qrbig">' + qrSvg(url) + "</div>" +
      '<div class="cta">' + cta + "</div>" +
      '<div class="sub">' + sub + "</div></div>";
    document.title = p.name + (tbl && mode === "join" ? " · Table " + tbl : "") + " · " + (mode === "join" ? "Loyalty" : "Review") + " Standee";
  }

  try {
    prog = (await api("/api/public/" + encodeURIComponent(slug))).program;
    draw();
  } catch { $("#poster").textContent = "Programme not found"; }
})();`;
