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

function qrSvg(text, size = 4, ecc = "M") {
  const qr = qrcode(0, ecc || "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: size, margin: 0, scalable: true });
}

function qrSvgWithMonogram(text, monogram, c1, fg) {
  const svg = qrSvg(text, 5, "H");
  const badge = esc((monogram || "K").slice(0, 3).toUpperCase());
  return '<div style="position:relative;width:100%;height:100%">' + svg +
    '<div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:22%;height:22%;border-radius:50%;background:' + esc(c1 || "#214660") + ';color:' + esc(fg || "#FAF6F0") + ';border:3px solid #FFFFFF;display:grid;place-items:center;font:900 14px system-ui,sans-serif;box-shadow:0 3px 10px rgba(0,0,0,.22)">' + badge + "</div></div>";
}

function hexToBytesBrowser(hex) {
  const clean = String(hex || "").trim().replace(/[^0-9a-fA-F]/g, "");
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function generateTotp8Browser(seedHex, step) {
  const keyBytes = hexToBytesBrowser(seedHex);
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const stepBuf = new ArrayBuffer(8);
  const view = new DataView(stepBuf);
  const hi = Math.floor(step / 4294967296);
  const lo = step >>> 0;
  view.setUint32(0, hi, false);
  view.setUint32(4, lo, false);
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, stepBuf));
  const offset = (hmac[hmac.length - 1] || 0) & 15;
  const b0 = (hmac[offset] || 0) & 127;
  const b1 = (hmac[offset + 1] || 0) & 255;
  const b2 = (hmac[offset + 2] || 0) & 255;
  const b3 = (hmac[offset + 3] || 0) & 255;
  const binary = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
  return String(binary % 100000000).padStart(8, "0");
}

function formatNairobiEatTime(d) {
  const dt = d || new Date();
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Nairobi",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(dt) + " EAT";
  } catch {
    const eat = new Date(dt.getTime() + 3 * 3600 * 1000);
    return eat.toISOString().slice(11, 19) + " EAT";
  }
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

const fmtNum = (n) => Number(n || 0).toLocaleString("en-KE");

function contrastOn(hex) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return "#122636";
  const n = parseInt(m[1], 16);
  const srgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
  return lum > 0.32 ? "#122636" : "#FFFDF9";
}

function renderPass(p, c, opts = {}) {
  const c2fg = contrastOn(p.c2);
  const style = "--c1:" + esc(p.c1) + ";--c2:" + esc(p.c2) + ";--c2fg:" + c2fg + ";--fg:" + esc(p.fg);
  const cur = "KSh ";
  let body = "";

  if (p.kind === "stamp") {
    const n = Number(p.stamp_goal) || 10, cols = n <= 8 ? 4 : 5, have = c ? (c.stamps || 0) : 0;
    let cells = "";
    for (let i = 1; i <= n; i++) {
      const full = i <= have, gift = i === n;
      cells += '<div class="stamp' + (full ? " full" : "") + (gift ? " gift" : "") + '">' + (gift ? "★" : full ? "✓" : i) + "</div>";
    }
    body = '<div class="stamps" style="grid-template-columns:repeat(' + cols + ',1fr)">' + cells + "</div>" +
      '<p class="note">' + have + "/" + n + " stamps" + (p.stamp_min_spend ? " · 1 stamp per " + cur + fmtNum(p.stamp_min_spend) + "+" : "") + "</p>";
  } else if (p.kind === "points") {
    const pts = c ? (c.points || 0) : 0, goal = Number(p.point_goal) || 100, pct = Math.min(100, (pts / goal) * 100);
    body = '<div class="big">' + fmtNum(pts) + "<small> / " + fmtNum(goal) + " pts</small></div>" +
      '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
      '<p class="note">1 point per ' + cur + fmtNum(p.spend_per_point || 100) + " spent</p>";
  } else if (p.kind === "tier") {
    const life = c ? (c.lifetime_points || 0) : 0, t = tierName(p, life);
    body = '<div class="big">' + fmtNum(life) + "<small> pts · " + t + "</small></div>" +
      '<div class="tiers">' +
        '<div class="tier' + (t === "Bronze" ? " on" : "") + '"><b>Bronze</b>1× pts</div>' +
        '<div class="tier' + (t === "Silver" ? " on" : "") + '"><b>Silver</b>' + fmtNum(p.silver_at) + "+ (1.5×)</div>" +
        '<div class="tier' + (t === "Gold" ? " on" : "") + '"><b>Gold</b>' + fmtNum(p.gold_at) + "+ (2×)</div></div>" +
      '<p class="note">1 pt per ' + cur + fmtNum(p.spend_per_point || 100) + " · higher tiers earn faster</p>";
  } else if (p.kind === "prepaid") {
    const bal = c ? (c.prepaid_balance || 0) : (p.prepaid_topup_price || 2500);
    const bonus = Number(p.prepaid_bonus_pct) || 0;
    body = '<div class="big">' + cur + fmtNum(bal) + "<small> balance</small></div>" +
      '<p class="note">Top up ' + cur + fmtNum(p.prepaid_topup_price || 2500) + (bonus > 0 ? " & get +" + bonus + "% bonus credit" : "") + " · 0% fee</p>";
  } else if (p.kind === "membership") {
    const active = c ? Boolean(c.membership_active || (c.membership_until && c.membership_until > Date.now() / 1000)) : true;
    const expStr = c && c.membership_until > 0 ? new Date(c.membership_until * 1000).toLocaleDateString() : (p.membership_days || 30) + "-day pass";
    body = '<div class="big">' + (active ? "ACTIVE" : "INACTIVE") + "<small> · " + cur + fmtNum(p.membership_price || 3000) + "/" + (p.membership_days || 30) + "d</small></div>" +
      '<p class="note">' + (active ? "Valid until " + esc(expStr) : "Activate below to unlock daily member perks") + "</p>";
  } else if (p.kind === "multivisit") {
    const total = Number(p.pass_visits) || 10, left = c ? (c.pass_remaining ?? 0) : total;
    const pct = Math.min(100, (left / total) * 100);
    body = '<div class="big">' + left + "<small> / " + total + " visits left</small></div>" +
      '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
      '<p class="note">' + total + "-visit bundle · " + cur + fmtNum(p.pass_price || 4500) + "</p>";
  } else {
    const ready = c ? (c.rewards_available > 0) : true;
    body = '<div class="coupon-box"><b>' + (ready ? "VALID VOUCHER" : "REDEEMED") + "</b>" +
      '<span style="font-size:13px;opacity:.9">' + esc(p.reward) + "</span></div>" +
      '<p class="note">' + (ready ? "Present QR at the counter to claim" : "Thank you for visiting!") + "</p>";
  }

  const rewards = c && c.rewards_available > 0 && p.kind !== "coupon"
    ? '<div class="unlocked"><span aria-hidden="true">🎁</span><span>' + c.rewards_available + " reward" + (c.rewards_available > 1 ? "s" : "") + " ready: " + esc(p.reward) + "</span></div>"
    : '<div class="goal">Perk: ' + esc(p.reward) + "</div>";

  const hasRedeemable = Boolean(
    c && (
      c.has_redeemable_value ||
      (c.rewards_available > 0) ||
      ((c.prepaid_balance || 0) > 0) ||
      ((c.pass_remaining || 0) > 0) ||
      ((p.kind === "points" || p.kind === "tier") && (c.points || 0) > 0)
    )
  );
  const nowSec = Math.floor(Date.now() / 1000);
  const remSec = 120 - (nowSec % 120);
  const dashOffset = ((1 - remSec / 120) * 100).toFixed(2);
  const eatNow = formatNairobiEatTime();

  const isAutoStamp = Boolean(
    opts.demoAutoStamp ||
    p.auto_stamp_ready ||
    (p.auto_stamp_ready === undefined && Boolean(p.auto_stamp_enabled) && Boolean(String(p.mpesa_till || "").trim()))
  );

  let qr = "";
  if (c && hasRedeemable && c.single_use_qr) {
    qr = '<div class="totp-ring-wrap">' +
      '<svg class="totp-svg-ring" viewBox="0 0 112 112" aria-hidden="true"><rect class="ring-bg" x="3" y="3" width="106" height="106" rx="16" ry="16" pathLength="100"></rect><rect class="ring-fg" id="totpRingArc" x="3" y="3" width="106" height="106" rx="16" ry="16" pathLength="100" style="stroke-dashoffset:' + dashOffset + '"></rect></svg>' +
      '<div class="qrbox" id="liveTotpQrBox">' + qrSvg(c.single_use_qr, 4, "M") + "</div></div>" +
      '<div class="code" id="liveTotpDigits">' + esc(c.totp_display_code || c.single_use_claim_code || "") + "</div>" +
      '<div class="eat-clock"><span class="eat-dot"></span><span id="liveEatClock">' + esc(eatNow) + '</span> · <span id="liveTotpRem">' + remSec + "s</span></div>";
  } else {
    qr = '<div class="pass-status-pill">' +
      '<span class="st-top">' + (isAutoStamp ? '<span class="st-dot"></span>Auto-Stamp' : "Member ID") + "</span>" +
      (c && c.code ? '<span class="st-id">' + esc(c.code) + "</span>" : "") +
      "</div>";
  }

  const passCls = c && hasRedeemable && c.single_use_qr ? "pass live-anti-spoof" : "pass";
  return '<div class="' + passCls + '" style="' + style + '">' +
    '<div class="kadi-glare" aria-hidden="true"></div>' +
    '<div class="pass-head"><span class="format-chip">' + esc(KIND_LABELS[p.kind] || "Loyalty Card") + '</span><div class="brand">' + esc(p.name || "Your Venue") + '</div><div class="tag">' + esc(p.tagline || "") + "</div></div>" +
    rewards + body +
    '<div class="pass-foot"><div class="who"><small>Member</small><b>' + esc(c ? c.name : (opts.sampleName || "Your Name")) + "</b></div>" +
    '<div class="qrwrap">' + qr + "</div></div></div>";
}

function bindKadi3DTilt(triggerEl, targetEl, opts) {
  if (!triggerEl || !targetEl || triggerEl.dataset.k3dBound) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  triggerEl.dataset.k3dBound = "1";
  const cfg = opts || {};
  const maxTilt = Number(cfg.maxTilt) || 8;
  const restRx = cfg.restRx !== undefined ? cfg.restRx : 0;
  const restRy = cfg.restRy !== undefined ? cfg.restRy : 0;
  let rafId = 0;

  function applyPose(rx, ry, mx, my, active) {
    targetEl.style.setProperty("--rx", rx.toFixed(2) + "deg");
    targetEl.style.setProperty("--ry", ry.toFixed(2) + "deg");
    const glareHost = (cfg.glareSelector && targetEl.querySelector(cfg.glareSelector)) || targetEl;
    if (glareHost) {
      glareHost.style.setProperty("--mx", mx.toFixed(1) + "%");
      glareHost.style.setProperty("--my", my.toFixed(1) + "%");
      glareHost.style.setProperty("--glare-op", active ? "0.42" : "0.20");
    }
  }

  triggerEl.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    const rect = triggerEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const py = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const ry = (px - 0.5) * 2 * maxTilt;
    const rx = (0.5 - py) * 2 * maxTilt;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      targetEl.classList.add("is-tilting");
      applyPose(rx, ry, px * 100, py * 100, true);
    });
  }, { passive: true });

  const reset = () => {
    if (rafId) cancelAnimationFrame(rafId);
    targetEl.classList.remove("is-tilting");
    applyPose(restRx, restRy, 28, 18, false);
  };
  triggerEl.addEventListener("pointerleave", reset, { passive: true });
  triggerEl.addEventListener("pointercancel", reset, { passive: true });
}
`;

export const KADI_INDEX_JS = `const mobileBtn = $("#mobileMenuBtn");
const mobileDrawer = $("#mobileNavDrawer");
if (mobileBtn && mobileDrawer) {
  const setDrawer = (open) => {
    mobileDrawer.classList.toggle("open", open);
    mobileBtn.setAttribute("aria-expanded", open ? "true" : "false");
    mobileBtn.textContent = open ? "✕" : "☰";
  };
  mobileBtn.onclick = () => setDrawer(!mobileDrawer.classList.contains("open"));
  mobileDrawer.querySelectorAll("a").forEach((a) => {
    a.addEventListener("click", () => setDrawer(false));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && mobileDrawer.classList.contains("open")) setDrawer(false);
  });
}

let mode = "signup";
const setMode = (m) => {
  mode = m;
  $("#tabSignup").classList.toggle("on", m === "signup");
  $("#tabLogin").classList.toggle("on", m === "login");
  $("#authBtn").textContent = m === "signup" ? "Create business account" : "Sign in to Studio";
  $("#password").autocomplete = m === "signup" ? "new-password" : "current-password";
  $("#authErr").textContent = "";
  showForms("auth");
};
function showForms(which) {
  $("#authForm").hidden = which !== "auth";
  $("#resetForm").hidden = which !== "reset";
  $("#keyBox").hidden = which !== "key";
  const otpBox = $("#otpLoginBox");
  if (otpBox) otpBox.hidden = which !== "otp";
  const waWrap = $("#whatsappLoginWrap");
  if (waWrap) waWrap.hidden = which !== "auth";
  $("#forgotWrap").hidden = which !== "auth" || mode !== "login";
  document.querySelector("#auth .seg").hidden = which === "key" || which === "otp";
}
$("#tabSignup").onclick = () => setMode("signup");
$("#tabLogin").onclick = () => setMode("login");
$("#navLogin").onclick = () => setMode("login");
$("#forgot").onclick = (e) => { e.preventDefault(); showForms("reset"); };
$("#backLogin").onclick = (e) => { e.preventDefault(); showForms("auth"); };
if ($("#openWhatsappOtp")) {
  $("#openWhatsappOtp").onclick = (e) => {
    e.preventDefault();
    $("#loginOtpErr").textContent = "";
    showForms("otp");
    $("#loginPhone").focus();
  };
  $("#backEmailAuth").onclick = (e) => { e.preventDefault(); showForms("auth"); };
  $("#loginSendOtpBtn").onclick = async () => {
    const phone = ($("#loginPhone").value || "").trim();
    if (phone.replace(/[^0-9]/g, "").length < 9) {
      $("#loginOtpErr").textContent = "Enter a valid Kenyan mobile number (e.g. 0712 345 678).";
      return;
    }
    $("#loginSendOtpBtn").disabled = true;
    $("#loginOtpErr").textContent = "";
    try {
      const r = await api("/api/auth/otp/request", { method: "POST", body: { phone } });
      $("#loginOtpVerifyWrap").hidden = false;
      const notice = $("#loginOtpNotice");
      if (r.instantTrialOtp) {
        notice.textContent = "Verification code for " + r.phoneE164 + ": " + r.instantTrialOtp + " (pre-filled below)";
        $("#loginOtpCode").value = r.instantTrialOtp;
      } else {
        notice.textContent = "Sent 4-digit WhatsApp verification code to " + r.phoneE164;
        $("#loginOtpCode").value = "";
        $("#loginOtpCode").focus();
      }
    } catch (err) {
      $("#loginOtpErr").textContent = err.message;
    } finally {
      $("#loginSendOtpBtn").disabled = false;
    }
  };
  $("#loginVerifyOtpBtn").onclick = async () => {
    const otp = ($("#loginOtpCode").value || "").replace(/[^0-9]/g, "");
    if (otp.length !== 4) {
      $("#loginOtpErr").textContent = "Enter the 4-digit verification code.";
      return;
    }
    $("#loginVerifyOtpBtn").disabled = true;
    $("#loginOtpErr").textContent = "";
    try {
      const r = await api("/api/auth/otp/verify", {
        method: "POST",
        body: { phone: ($("#loginPhone").value || "").trim(), otp },
      });
      if (r.recoveryKey) {
        showRecoveryKey(r.recoveryKey, "Save your recovery key", () => (location.href = "/dashboard"));
      } else {
        location.href = "/dashboard";
      }
    } catch (err) {
      $("#loginOtpErr").textContent = err.message;
    } finally {
      $("#loginVerifyOtpBtn").disabled = false;
    }
  };
}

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

const jcf = $("#joinCodeForm");
if (jcf) {
  jcf.onsubmit = async (e) => {
    e.preventDefault();
    const raw = ($("#joinCodeIn").value || "").trim().replace(/[^A-Za-z0-9-]/g, "");
    if (!raw) return;
    $("#joinCodeBtn").disabled = true;
    $("#joinCodeErr").textContent = "";
    try {
      const r = await api("/api/public/by-code/" + encodeURIComponent(raw));
      location.href = "/j/" + encodeURIComponent(r.slug);
    } catch (err) {
      $("#joinCodeErr").textContent = err.message || "Venue code not found";
      $("#joinCodeBtn").disabled = false;
    }
  };
}

const DEMOS = {
  stamp: { p: { name: "Westlands Artisan Roast", tagline: "Specialty Kenyan Coffee & Bakery", c1: "#214660", c2: "#e275a0", fg: "#faf5ed", kind: "stamp", stamp_goal: 8, stamp_min_spend: 450, currency: "KSh ", reward: "Free Cappuccino + Almond Croissant" }, c: { name: "Wanjiku Kamau", code: "ROAST842", stamps: 6, points: 0, lifetime_points: 0, rewards_available: 0 } },
  points: { p: { name: "Kilimani Bistro & Grill", tagline: "All-Day Dining · Nairobi", c1: "#2a1829", c2: "#f59e0b", fg: "#ffffff", kind: "points", point_goal: 150, spend_per_point: 100, currency: "KSh ", reward: "KSh 1,800 Dining Voucher" }, c: { name: "Brian Ochieng", code: "BIST4419", stamps: 0, points: 110, lifetime_points: 110, rewards_available: 0 } },
  tier: { p: { name: "Karen Velvet Lounge", tagline: "Members & Sunset Terrace", c1: "#0f172a", c2: "#eab308", fg: "#f8fafc", kind: "tier", spend_per_point: 100, silver_at: 250, gold_at: 750, currency: "KSh ", reward: "Priority Booth & Complimentary Signature Platter" }, c: { name: "Amina Hassan", code: "VELV9921", stamps: 0, points: 410, lifetime_points: 820, rewards_available: 1 } },
  prepaid: { p: { name: "Lavington Espresso Bar", tagline: "Prepaid M-Pesa Coffee Wallet", c1: "#3b2314", c2: "#34d399", fg: "#ffffff", kind: "prepaid", prepaid_topup_price: 3000, prepaid_bonus_pct: 15, currency: "KSh ", reward: "+15% Bonus Credit on Every KSh 3,000 Top-Up" }, c: { name: "David Mwangi", code: "PREP5530", prepaid_balance: 3450, rewards_available: 0 } },
  membership: { p: { name: "Upper Hill Daily Pour", tagline: "30-Day Executive Coffee Club", c1: "#111827", c2: "#38bdf8", fg: "#ffffff", kind: "membership", membership_price: 3500, membership_days: 30, currency: "KSh ", reward: "1 Barista Drink Daily + 15% Off Pastry" }, c: { name: "Grace Otieno", code: "MEMB7712", membership_active: true, membership_until: Math.floor(Date.now() / 1000) + 22 * 86400, rewards_available: 0 } },
  multivisit: { p: { name: "Gigiri Reformer Studio", tagline: "10-Session Wellness Pass", c1: "#312e81", c2: "#f472b6", fg: "#ffffff", kind: "multivisit", pass_visits: 10, pass_price: 14500, currency: "KSh ", reward: "10 Pilates Sessions (Save KSh 3,500)" }, c: { name: "Faith Njeri", code: "PASS6104", pass_remaining: 7, rewards_available: 0 } },
  coupon: { p: { name: "Nyali Artisan Gelato", tagline: "Instant Welcome Voucher", c1: "#7c2d12", c2: "#fde047", fg: "#ffffff", kind: "coupon", currency: "KSh ", reward: "2-for-1 Gelato Scoop (Worth KSh 450)" }, c: { name: "Kevin Mutua", code: "GIFT3098", rewards_available: 1 } },
};

let activeDemoKind = "stamp";
let simClickCount = 0;
let simCustomerState = null;

function cloneDemoCust(kind) {
  const base = (DEMOS[kind] || DEMOS.stamp).c;
  return JSON.parse(JSON.stringify(base));
}

function drawDemo(kind, keepSim) {
  activeDemoKind = DEMOS[kind] ? kind : "stamp";
  const d = DEMOS[activeDemoKind];
  if (!keepSim || !simCustomerState) {
    simClickCount = 0;
    simCustomerState = cloneDemoCust(activeDemoKind);
    const feed = $("#simEventFeed");
    if (feed) {
      feed.className = "sim-feed";
      feed.textContent = "Tap above to test live M-Pesa auto-stamping, 2-min anti-fraud QR, and policy-safe guest feedback.";
    }
  }
  $("#demo").innerHTML = renderPass(d.p, simCustomerState, { demoAutoStamp: true });
  $("#demoPills").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.dk === activeDemoKind));
}
$("#demoPills").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-dk]");
  if (b) drawDemo(b.dataset.dk, false);
});
drawDemo("stamp", false);

if ($("#simMpesaBtn")) {
  $("#simMpesaBtn").onclick = () => {
    const d = DEMOS[activeDemoKind] || DEMOS.stamp;
    if (!simCustomerState) simCustomerState = cloneDemoCust(activeDemoKind);
    simClickCount += 1;
    const c = simCustomerState;
    const p = d.p;
    let unlockedNow = false;

    if (p.kind === "stamp") {
      const goal = Number(p.stamp_goal) || 8;
      if ((c.stamps || 0) < goal) {
        c.stamps = (c.stamps || 0) + 1;
      }
      if (c.stamps >= goal) {
        c.rewards_available = Math.max(1, c.rewards_available || 0);
        unlockedNow = true;
      }
    } else if (p.kind === "points") {
      const goal = Number(p.point_goal) || 150;
      c.points = (c.points || 0) + 40;
      c.lifetime_points = (c.lifetime_points || 0) + 40;
      if (c.points >= goal) {
        c.rewards_available = Math.max(1, c.rewards_available || 0);
        unlockedNow = true;
      }
    } else if (p.kind === "tier") {
      c.points = (c.points || 0) + 80;
      c.lifetime_points = (c.lifetime_points || 0) + 80;
      c.rewards_available = Math.max(1, c.rewards_available || 1);
      unlockedNow = true;
    } else if (p.kind === "prepaid") {
      c.prepaid_balance = (c.prepaid_balance || 0) + 575;
      unlockedNow = simClickCount >= 2;
    } else if (p.kind === "multivisit") {
      c.pass_remaining = Math.max(1, (c.pass_remaining || 7) - 1);
      unlockedNow = simClickCount >= 2;
    } else {
      c.rewards_available = 1;
      unlockedNow = true;
    }

    if (unlockedNow || simClickCount >= 2) {
      const rand8 = String(10000000 + ((Date.now() + simClickCount * 7919) % 89999999));
      c.has_redeemable_value = true;
      c.single_use_qr = "KADI1:" + (c.code || "ROAST842") + ":" + rand8;
      c.totp_display_code = rand8.slice(0, 4) + "-" + rand8.slice(4);
    }

    drawDemo(activeDemoKind, true);
    const passEl = $("#demo .pass");
    if (passEl) {
      passEl.classList.remove("sim-flash");
      void passEl.offsetWidth;
      passEl.classList.add("sim-flash");
    }
    const mpesaChip = $("#heroMpesaChip");
    if (mpesaChip) {
      mpesaChip.classList.remove("sim-burst");
      void mpesaChip.offsetWidth;
      mpesaChip.classList.add("sim-burst");
      setTimeout(() => mpesaChip.classList.remove("sim-burst"), 720);
    }

    const feed = $("#simEventFeed");
    if (feed) {
      if (unlockedNow || simClickCount >= 2) {
        feed.className = "sim-feed rev";
        feed.textContent = "🎁 Reward Unlocked + 2-Min Anti-Fraud QR Active · ★ Policy-Safe Google Review & Manager Feedback Ready";
      } else {
        feed.className = "sim-feed";
        feed.textContent = "✓ M-Pesa Till Confirmed · KSh 500 from 0722 ••• 842 · Pass auto-updated in < 1s";
      }
    }
  };
  $("#simResetBtn").onclick = () => drawDemo(activeDemoKind, false);
}

setInterval(() => {
  const arc = $("#totpRingArc");
  if (!arc) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const remSec = 120 - (nowSec % 120);
  const clk = $("#liveEatClock");
  if (clk) clk.textContent = formatNairobiEatTime();
  const rem = $("#liveTotpRem");
  if (rem) rem.textContent = remSec + "s";
  arc.style.strokeDashoffset = ((1 - remSec / 120) * 100).toFixed(2);
}, 1000);

const INDUSTRY_BENCHMARKS = {
  cafe: {
    label: "Café & Eatery Preset",
    short: "Café",
    biz: "WESTLANDS ROAST",
    mono: "WR",
    code: "ROAS42",
    daily: 75,
    spend: 650,
    rewardCost: 0.08,
    standLine: "6 Stamps = Free Barista Drink",
    ruleDesc: "Recommended rule: 1 stamp per KSh 450 · 6 stamps = Free Barista Drink (~8% reward cost).",
    guest: "Wanjiku Kamau",
    staffPerk: "Unlocked: Free Barista Cappuccino",
    stampsToday: 42,
    prog: { name: "Westlands Roast", tagline: "Specialty Kenyan Coffee & Bakery", c1: "#214660", c2: "#E275A0", fg: "#FAF5ED", kind: "stamp", stamp_goal: 6, stamp_min_spend: 450, reward: "Free Barista Cappuccino" },
    cust: { name: "Wanjiku Kamau", code: "ROAS42", stamps: 5, rewards_available: 0 }
  },
  salon: {
    label: "Salon & Barber Preset",
    short: "Salon",
    biz: "KILIMANI GROOM & GLOW",
    mono: "KG",
    code: "GLOW19",
    daily: 24,
    spend: 1800,
    rewardCost: 0.09,
    standLine: "5 Visits = Free Wash & Style",
    ruleDesc: "Recommended rule: 1 stamp per KSh 1,000 · 5 visits = Free Wash & Blow-Dry (~9% reward cost).",
    guest: "Mercy Njeri",
    staffPerk: "Unlocked: Free Wash, Treatment & Style",
    stampsToday: 19,
    prog: { name: "Kilimani Groom & Glow", tagline: "Hair, Nails & Executive Barber", c1: "#2D1930", c2: "#F28FB2", fg: "#FFFDF9", kind: "stamp", stamp_goal: 5, stamp_min_spend: 1000, reward: "Free Wash & Blow-Dry" },
    cust: { name: "Mercy Njeri", code: "GLOW19", stamps: 4, rewards_available: 0 }
  },
  lounge: {
    label: "Lounge & Grill Preset",
    short: "Lounge",
    biz: "KAREN VELVET TERRACE",
    mono: "KV",
    code: "VELV88",
    daily: 90,
    spend: 2400,
    rewardCost: 0.07,
    standLine: "150 Pts = KSh 1,500 Platter",
    ruleDesc: "Recommended rule: 1 pt per KSh 100 · 150 pts = KSh 1,500 Signature Platter (~7% reward cost).",
    guest: "Brian Ochieng",
    staffPerk: "Unlocked: KSh 1,500 Signature Platter",
    stampsToday: 68,
    prog: { name: "Karen Velvet Terrace", tagline: "Cocktails, Grill & VIP Terrace", c1: "#0F1E2E", c2: "#E5A93C", fg: "#FAF6F0", kind: "points", point_goal: 150, spend_per_point: 100, reward: "KSh 1,500 Signature Platter" },
    cust: { name: "Brian Ochieng", code: "VELV88", points: 135, rewards_available: 0 }
  },
  carwash: {
    label: "Car Wash & Detailing Preset",
    short: "Car Wash",
    biz: "KIAMBU RD EXEC WASH",
    mono: "KW",
    code: "WASH64",
    daily: 45,
    spend: 700,
    rewardCost: 0.08,
    standLine: "6 Washes = Free Full Valet",
    ruleDesc: "Recommended rule: 1 stamp per KSh 500 · 6 washes = Free Full Interior & Exterior Valet (~8% reward cost).",
    guest: "David Mwangi",
    staffPerk: "Unlocked: Free Full Valet Wash",
    stampsToday: 37,
    prog: { name: "Kiambu Rd Exec Wash", tagline: "Express Wash & Detailing", c1: "#12354A", c2: "#38BDF8", fg: "#F8FAFC", kind: "stamp", stamp_goal: 6, stamp_min_spend: 500, reward: "Free Full Valet Wash" },
    cust: { name: "David Mwangi", code: "WASH64", stamps: 5, rewards_available: 0 }
  },
  retail: {
    label: "Retail & Pharmacy Preset",
    short: "Retail",
    biz: "LAVINGTON WELLNESS",
    mono: "LW",
    code: "MART51",
    daily: 65,
    spend: 1100,
    rewardCost: 0.06,
    standLine: "100 Pts = KSh 1,000 Voucher",
    ruleDesc: "Recommended rule: 1 pt per KSh 200 · 100 pts = KSh 1,000 Instant Voucher (~6% reward cost).",
    guest: "Amina Hassan",
    staffPerk: "Unlocked: KSh 1,000 Shopping Voucher",
    stampsToday: 54,
    prog: { name: "Lavington Wellness", tagline: "Everyday Essentials & Pharmacy", c1: "#16382C", c2: "#34D399", fg: "#F7FDF9", kind: "points", point_goal: 100, spend_per_point: 200, reward: "KSh 1,000 Shopping Voucher" },
    cust: { name: "Amina Hassan", code: "MART51", points: 85, rewards_available: 0 }
  }
};

let activeIndKey = "cafe";

function recalcRoi() {
  const preset = INDUSTRY_BENCHMARKS[activeIndKey] || INDUSTRY_BENCHMARKS.cafe;
  const custEl = $("#roiCust");
  const spendEl = $("#roiSpend");
  if (!custEl || !spendEl) return;
  const daily = Math.max(10, Number(custEl.value) || preset.daily);
  const spend = Math.max(100, Number(spendEl.value) || preset.spend);
  $("#roiCustVal").textContent = fmtNum(daily) + " guests / day";
  $("#roiSpendVal").textContent = "KSh " + fmtNum(spend);

  // Conservative Kenyan regular cohort model: ~40% unique monthly footfall, 22% enroll in Kadi, +1 extra repeat visit/month
  const extraVisits = Math.max(4, Math.round(daily * 30 * 0.40 * 0.22));
  const netLiftKes = Math.round(extraVisits * spend * (1 - preset.rewardCost));
  const planCost = 4500;
  const multiple = Math.max(1, Math.round((netLiftKes / planCost) * 10) / 10);
  const paybackDays = Math.max(1, Math.ceil((planCost / Math.max(1, netLiftKes)) * 30));

  $("#roiMonthlyKes").textContent = "+KSh " + fmtNum(netLiftKes) + " / mo";
  $("#roiSubLine").textContent = "From ~" + fmtNum(extraVisits) + " extra repeat regular visits per month (net of ~" + Math.round(preset.rewardCost * 100) + "% reward cost).";
  $("#roiMultiple").textContent = (multiple >= 10 ? Math.round(multiple) : multiple) + "× ROI";
  $("#roiPayback").textContent = paybackDays <= 2 ? "< 2 days" : paybackDays + " days";
}

function selectIndustryBenchmark(key) {
  activeIndKey = INDUSTRY_BENCHMARKS[key] ? key : "cafe";
  const p = INDUSTRY_BENCHMARKS[activeIndKey];
  if ($("#indTabs")) {
    $("#indTabs").querySelectorAll("[data-ind-tab]").forEach((b) => b.classList.toggle("on", b.dataset.indTab === activeIndKey));
  }
  if ($("#trioStandee")) {
    $("#trioStandee").style.background = p.prog.c1;
    $("#trioBizName").textContent = p.biz;
    $("#trioRewardLine").textContent = p.standLine;
    $("#trioJoinCode").textContent = "CODE: " + p.code;
    $("#trioQrBox").innerHTML = qrSvgWithMonogram("https://kadi.7starlabs.com/j/" + p.code.toLowerCase(), p.mono, p.prog.c1, p.prog.fg);
    $("#trioPassBox").innerHTML = renderPass(p.prog, p.cust);
    $("#trioStaffGuest").textContent = p.guest;
    $("#trioStaffPerk").textContent = p.staffPerk;
    $("#trioStaffCount").textContent = String(p.stampsToday);
  }
  if ($("#roiCust") && $("#roiSpend")) {
    $("#roiBadge").textContent = p.label;
    $("#roiRuleDesc").textContent = p.ruleDesc;
    $("#roiCust").value = String(p.daily);
    $("#roiSpend").value = String(p.spend);
    const cta = $("#roiStartCta");
    if (cta) {
      cta.href = "/start?industry=" + encodeURIComponent(activeIndKey) + "&plan=biashara";
      cta.textContent = "Build This " + p.short + " Card in 5 Min →";
    }
    recalcRoi();
  }
}

if ($("#indTabs")) {
  $("#indTabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-ind-tab]");
    if (b) selectIndustryBenchmark(b.dataset.indTab);
  });
  if ($("#roiCust")) $("#roiCust").addEventListener("input", recalcRoi);
  if ($("#roiSpend")) $("#roiSpend").addEventListener("input", recalcRoi);
  selectIndustryBenchmark("cafe");
}

const KADI_PLANS = {
  monthly: {
    duka: { price: "KSh 1,500 <small>/ month</small>", sub: "14-day free trial · Pay via M-Pesa" },
    biashara: { price: "KSh 4,500 <small>/ month</small>", sub: "All 7 card formats + M-Pesa Auto-Stamp" },
    enterprise: { price: "KSh 9,500 <small>/ month</small>", sub: "Multi-branch (+KSh 1,200/branch)" }
  },
  annual: {
    duka: { price: "KSh 15,000 <small>/ year</small>", sub: "2 months free · Save KSh 3,000" },
    biashara: { price: "KSh 45,000 <small>/ year</small>", sub: "2 months free · Save KSh 9,000" },
    enterprise: { price: "KSh 95,000 <small>/ year</small>", sub: "2 months free · Save KSh 19,000" }
  }
};
let activePricingCycle = "monthly";
function syncPlanLinks() {
  document.querySelectorAll("[data-plan-key]").forEach((a) => {
    const k = a.dataset.planKey || "biashara";
    a.href = "/start?plan=" + encodeURIComponent(k) + (activePricingCycle === "annual" ? "&cycle=annual" : "");
  });
}
const bt = $("#kadiBillToggle");
if (bt) {
  bt.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-kb]");
    if (!b) return;
    const cycle = b.dataset.kb;
    activePricingCycle = cycle === "annual" ? "annual" : "monthly";
    bt.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    const map = KADI_PLANS[cycle] || KADI_PLANS.monthly;
    Object.keys(map).forEach((tier) => {
      const pEl = document.querySelector('[data-kp="' + tier + '"]');
      const sEl = document.querySelector('[data-ks="' + tier + '"]');
      if (pEl) pEl.innerHTML = map[tier].price;
      if (sEl) sEl.textContent = map[tier].sub;
    });
    syncPlanLinks();
  });
}
syncPlanLinks();

if (typeof bindKadi3DTilt === "function") {
  bindKadi3DTilt($("#hero3dStage"), $("#hero3dDeck"), { maxTilt: 9, restRx: 3, restRy: -4.5, glareSelector: ".pass" });
  bindKadi3DTilt($("#trioStandee"), $("#trioStandee"), { maxTilt: 8, restRx: 4, restRy: -4 });
  bindKadi3DTilt(document.querySelector(".staff-mock"), document.querySelector(".staff-mock"), { maxTilt: 7, restRx: 3, restRy: 4 });
  bindKadi3DTilt(document.querySelector(".roi-out-card"), document.querySelector(".roi-out-card"), { maxTilt: 5, restRx: 0, restRy: 0 });
  const bindTrioPass3d = () => {
    const tp = $("#trioPassBox .pass");
    if (tp) {
      tp.classList.add("is-3d");
      bindKadi3DTilt(tp, tp, { maxTilt: 7, restRx: 0, restRy: 0 });
    }
  };
  bindTrioPass3d();
  if ($("#indTabs")) $("#indTabs").addEventListener("click", () => setTimeout(bindTrioPass3d, 0));
}
document.querySelectorAll("[data-pick-plan]").forEach((a) => {
  a.addEventListener("click", () => {
    const rawLabel = String(a.dataset.planKey || a.dataset.pickPlan || "").toLowerCase();
    const tierKey = rawLabel.includes("duka") ? "duka" : (rawLabel.includes("enterprise") ? "enterprise" : "biashara");
    try { localStorage.setItem("kadi:picked_plan", JSON.stringify({ tier: tierKey, cycle: activePricingCycle })); } catch {}
  });
});`;

export const KADI_DASHBOARD_JS = `(() => {
  let programs = [], cur = null, tab = "overview", draft = null, authed = false, meInfo = null, deferredMgrInstall = null;
  const isKadiLiveHost = (location.hostname || "").toLowerCase().endsWith("7starlabs.com");
  const publicOrigin = isKadiLiveHost ? "https://kadi.7starlabs.com" : location.origin;
  const staffAppUrl = (s) => isKadiLiveHost ? ("https://staff.kadi.7starlabs.com/" + s) : (location.origin + "/staff/" + s);

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredMgrInstall = e;
  });
  const mgrInstBtn = $("#installMgrBtn");
  if (mgrInstBtn) {
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) mgrInstBtn.hidden = true;
    mgrInstBtn.onclick = async () => {
      if (deferredMgrInstall) {
        deferredMgrInstall.prompt();
        await deferredMgrInstall.userChoice;
        deferredMgrInstall = null;
      } else {
        const h = $("#mgrIosHint");
        if (h) h.hidden = !h.hidden;
      }
    };
  }
  const DEFAULTS = {
    name: "", tagline: "", c1: "#214660", c2: "#e275a0", fg: "#faf5ed", kind: "stamp", currency: "KSh ",
    stamp_goal: 10, stamp_min_spend: 500, spend_per_point: 100, point_goal: 100, point_ttl_days: 365, ksh_per_point: 1, silver_at: 500, gold_at: 1500,
    reward: "Free artisan coffee", welcome_stamps: 1,
    prepaid_topup_price: 2500, prepaid_bonus_pct: 10,
    membership_price: 3000, membership_days: 30,
    pass_visits: 10, pass_price: 4500,
    google_review_url: "", tripadvisor_url: "", review_bonus_points: 0,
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
    draft = { ...DEFAULTS, name: "Westlands Artisan Roast", tagline: "Specialty Kenyan Coffee & Bakery" };
    renderPreview();
    $("#who").textContent = "Not signed in";
    $("#logout").textContent = "Sign in";
    $("#logout").onclick = () => { const el = $("#dEmail"); if (el) el.focus(); };
    let authMode = "login";
    $("#content").innerHTML =
      '<div class="card-box">' +
        '<span class="badge-pill" style="margin-bottom:10px">14-Day Free Trial</span>' +
        '<h2>Sign in to Merchant Studio</h2>' +
        '<p class="muted" style="margin-top:0">Manage your loyalty cards, customer visits, and counter posters.</p>' +
        '<div class="seg" style="grid-template-columns:1fr 1fr;margin:14px 0 8px">' +
          '<button type="button" id="dTabLogin" class="on">Sign in</button>' +
          '<button type="button" id="dTabSignup">Create account</button>' +
        '</div>' +
        '<form id="dAuthF" autocomplete="on">' +
          '<label for="dEmail">Business Email</label>' +
          '<input id="dEmail" type="email" autocomplete="email" placeholder="you@business.co.ke" required>' +
          '<label for="dPass">Password</label>' +
          '<input id="dPass" type="password" minlength="8" autocomplete="current-password" placeholder="8+ characters" required>' +
          '<div class="err" id="dErr" role="alert"></div>' +
          '<button class="btn brand" style="width:100%;margin-top:6px" id="dBtn">Open Studio</button>' +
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
      meInfo = await api("/api/me");
      $("#who").textContent = meInfo.phone || meInfo.email;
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
    const bootQs = new URLSearchParams(location.search);
    if (bootQs.get("tab") === "account" || bootQs.get("card_invoice")) tab = "account";
    if (bootQs.get("tab") === "security") tab = "security";
    if (!cur && tab !== "account" && tab !== "security") tab = "settings";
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
    if (!cur && b.dataset.t !== "settings" && b.dataset.t !== "account" && b.dataset.t !== "security") return toast("Create your first loyalty card first", true);
    tab = b.dataset.t; render();
  };

  function render() {
    $("#tabs").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.t === tab));
    const trialChip = meInfo
      ? '<span class="badge-pill">' +
          (meInfo.planTier === "trial_paylock"
            ? ("Free Trial · " + (meInfo.trialDaysLeft ?? 14) + "d left")
            : (esc(String(meInfo.planTier).toUpperCase()) + (meInfo.ratibaActive ? " · Auto-Renew" : ""))) +
          "</span>"
      : "";
    const upgradeBtnHtml = meInfo && meInfo.planTier === "trial_paylock"
      ? '<button type="button" class="btn small brand" id="quickUpgradeBtn">Upgrade Plan</button>'
      : "";
    const leftProgs = programs.map((p) => '<button type="button" class="btn small ' + (cur && p.id === cur.id ? "primary" : "") + '" data-p="' + p.id + '">' + esc(p.name) + "</button>").join("") +
      (programs.length ? '<button type="button" class="btn small" id="newProg">+ New Card</button>' : "");
    $("#progbar").innerHTML =
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' + leftProgs + "</div>" +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' + trialChip + upgradeBtnHtml + "</div>";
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
    const qu = $("#quickUpgradeBtn"); if (qu) qu.onclick = () => { tab = "account"; render(); };
    renderPreview();
    ({ overview, customers, settings, till, reviews, push, share, security, account })[tab]();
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
    const c = $("#content"); c.innerHTML = '<p class="muted">Loading overview…</p>';
    const s = await api("/api/programs/" + cur.id + "/stats");
    const max = Math.max(1, ...s.daily.map((d) => d.n));
    const wa = (name, phone, msg) => {
      const n = (phone || "").replace(/[^0-9]/g, "");
      if (!n) return '<span class="muted">—</span>';
      return '<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/' + n + "?text=" + encodeURIComponent(msg) + '">Message</a>';
    };
    const ago = (t) => Math.floor((Date.now() / 1000 - t) / 86400) + "d ago";
    const needsSetup = !cur.mpesa_till || (meInfo && meInfo.planTier === "trial_paylock");
    const selfServeStrip = needsSetup
      ? '<div class="card-box" style="margin-bottom:14px;padding:15px 18px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">' +
          '<div><strong style="font-size:14.5px">Quick Launch</strong>' +
          '<div class="muted" style="font-size:13px">Print your QR poster to start today. M-Pesa Till linking is optional.</div></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<a class="btn small primary" target="_blank" href="/poster/' + esc(cur.slug) + '">Print Poster</a>' +
            '<button type="button" class="btn small" id="ovLinkTillBtn">Till Setup (Optional)</button>' +
            (meInfo && meInfo.planTier === "trial_paylock"
              ? '<button type="button" class="btn small brand" id="ovUpgradePlanBtn">Upgrade</button>'
              : "") +
          "</div></div>"
      : "";
    c.innerHTML =
      selfServeStrip +
      '<div class="stat-grid">' +
        '<div class="stat"><b>' + s.members + '</b><span>Members</span></div>' +
        '<div class="stat"><b>' + s.visits7 + '</b><span>Visits (7d)</span></div>' +
        '<div class="stat"><b>' + s.redeemed + '</b><span>Redeemed</span></div>' +
        '<div class="stat"><b>' + (s.avgRating ? s.avgRating + "★" : "—") + '</b><span>' + s.totalReviews + ' Reviews</span></div>' +
        (s.unresolvedRecovery > 0 ? '<div class="stat"><b>' + s.unresolvedRecovery + '</b><span>Private Alerts</span></div>' : "") +
        (s.prepaidRevenue > 0 ? '<div class="stat"><b>KSh ' + fmtNum(s.prepaidRevenue) + '</b><span>Pass Sales</span></div>' : "") +
      "</div>" +
      '<div class="card-box"><h3 style="font-size:16px">Visits (Last 14 Days)</h3>' +
        '<div class="spark">' + (s.daily.map((d) => '<div title="' + esc(d.d) + ": " + d.n + '" style="height:' + ((d.n / max) * 100) + '%"></div>').join("") || '<span class="muted">No visits yet — print your QR poster in Poster &amp; Staff.</span>') + "</div></div>" +

      '<details class="adv-details">' +
        '<summary>Birthdays &amp; Quiet Guests (' + (s.birthdays.length + s.lapsed.length) + ')</summary>' +
        '<div class="adv-body">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px">' +
            '<span class="muted" style="font-size:13px">Automatic birthday treats &amp; ' + (cur.winback_days || 30) + '-day win-back alerts run daily.</span>' +
            '<button type="button" class="btn small" id="runAutoBtn">Run Check Now</button>' +
          '</div>' +
          '<h3 style="font-size:14.5px">Birthdays This Month</h3>' +
          (s.birthdays.length ? '<div class="table-wrap" style="margin-bottom:14px"><table>' + s.birthdays.map((l) => "<tr><td>" + esc(l.name) + '</td><td class="muted">' + esc(l.birthday) + "</td><td>" + wa(l.name, l.phone, "Happy birthday " + l.name + "! " + (cur.birthday_message || "")) + "</td></tr>").join("") + "</table></div>" : '<p class="muted" style="margin:0 0 14px">No birthdays this month.</p>') +
          '<h3 style="font-size:14.5px">Quiet Guests (' + (cur.winback_days || 30) + '+ Days)</h3>' +
          (s.lapsed.length ? '<div class="table-wrap"><table>' + s.lapsed.map((l) => "<tr><td>" + esc(l.name) + '</td><td class="muted">' + ago(l.last_visit) + "</td><td>" + wa(l.name, l.phone, "Hi " + l.name + "! " + (cur.winback_message || "We miss you at " + cur.name)) + "</td></tr>").join("") + "</table></div>" : '<p class="muted" style="margin:0">No lapsed members right now.</p>') +
        '</div>' +
      '</details>' +

      '<details class="adv-details">' +
        '<summary>Points Liability &amp; Expiry Summary</summary>' +
        '<div class="adv-body">' +
          '<div class="stat-grid">' +
            '<div class="stat"><b>' + fmtNum(s.activePointsLiability || 0) + ' pts</b><span>Active (KSh ' + fmtNum(s.activeKshLiability || 0) + ')</span></div>' +
            '<div class="stat"><b>' + fmtNum(s.expiring30dPoints || 0) + ' pts</b><span>Expiring in 30d</span></div>' +
            '<div class="stat"><b>' + fmtNum(s.breakageExpiredPoints || 0) + ' pts</b><span>Expired (KSh ' + fmtNum(s.breakageKshRetired || 0) + ')</span></div>' +
            '<div class="stat"><b>' + fmtNum(s.expiryAlertsSent || 0) + '</b><span>Reminders Sent</span></div>' +
          '</div>' +
          '<button type="button" class="btn small" id="runExpiryBtn">Run Expiry Check</button>' +
        '</div>' +
      '</details>';

    const ovTill = $("#ovLinkTillBtn");
    if (ovTill) ovTill.onclick = () => { tab = "till"; render(); };
    const ovUpg = $("#ovUpgradePlanBtn");
    if (ovUpg) ovUpg.onclick = () => { tab = "account"; render(); };
    const rab = $("#runAutoBtn");
    if (rab) rab.onclick = async () => {
      rab.disabled = true;
      try {
        const r = await api("/api/programs/" + cur.id + "/automations/run", { method: "POST", body: {} });
        toast("Updated: " + r.birthdayCount + " birthday & " + r.winbackCount + " win-back rewards");
      } catch (err) { toast(err.message, true); }
      rab.disabled = false;
    };
    const reb = $("#runExpiryBtn");
    if (reb) reb.onclick = async () => {
      reb.disabled = true;
      try {
        const r = await api("/api/programs/" + cur.id + "/expiry-sweep/run", { method: "POST", body: {} });
        toast("Expiry check complete (" + r.expiredPointsTotal + " pts retired)");
        overview();
      } catch (err) { toast(err.message, true); reb.disabled = false; }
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
        if (p.kind === "prepaid") return "KSh " + fmtNum(x.prepaid_balance || 0);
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
    try {
    const instant = JSON.parse(localStorage.getItem("kadi:card:" + token) || "null");
    if (instant && instant.program && instant.customer) {
      draw(instant.program, instant.customer, [], navigator.onLine ? null : instant.at);
    }
  } catch {}
  load();
  }

  function settings() {
    const d = draft, creating = !cur;
    const f = (id, label, type = "text", extra = "") => '<label for="' + id + '">' + label + '</label><input id="' + id + '" type="' + type + '" value="' + esc(d[id] ?? "") + '" ' + extra + ">";
    $("#content").innerHTML = '<form id="sf" class="card-box">' +
      "<h3>" + (creating ? "Create Loyalty Card" : "Card Design & Rules") + "</h3>" +
      "<label>Card Format</label>" +
      '<div class="seg" id="kindSeg">' +
        '<button type="button" data-k="stamp">Stamps</button>' +
        '<button type="button" data-k="points">Points</button>' +
        '<button type="button" data-k="tier">VIP Tiers</button>' +
        '<button type="button" data-k="prepaid">Prepaid</button>' +
        '<button type="button" data-k="membership">Membership</button>' +
        '<button type="button" data-k="multivisit">Punch Pass</button>' +
        '<button type="button" data-k="coupon">Voucher</button>' +
      "</div>" +
      f("name", "Business Name", "text", 'maxlength="48" required') +
      '<input id="currency" type="hidden" value="KSh ">' +
      f("tagline", "Short Subtitle", "text", 'maxlength="80" placeholder="e.g. Specialty Coffee & Bakery"') +
      '<div class="row3"><div>' + f("c1", "Card Colour", "color") + "</div><div>" + f("c2", "Accent Colour", "color") + "</div><div>" + f("fg", "Text Colour", "color") + "</div></div>" +
      f("reward", "Reward / Member Perk", "text", 'maxlength="80" required') +

      '<div id="o-stamp"><div class="row"><div>' + f("stamp_goal", "Stamps Needed (3–20)", "number", 'min="3" max="20"') + "</div><div>" + f("stamp_min_spend", "Min Spend per Stamp (KSh)", "number", 'min="0"') + "</div></div>" +
        f("welcome_stamps", "Welcome Stamps on Join (0–5)", "number", 'min="0" max="5"') + "</div>" +

      '<div id="o-points"><div class="row"><div>' + f("spend_per_point", "Spend per Point (KSh)", "number", 'min="1"') + "</div><div>" + f("point_goal", "Points for Reward", "number", 'min="5"') + "</div></div></div>" +

      '<div id="o-tier"><div class="row"><div>' + f("silver_at", "Silver Tier (1.5× pts)", "number", 'min="1"') + "</div><div>" + f("gold_at", "Gold Tier (2× pts)", "number", 'min="2"') + "</div></div></div>" +

      '<div id="o-prepaid"><div class="row"><div>' + f("prepaid_topup_price", "Top-Up Amount (KSh)", "number", 'min="1"') + "</div><div>" + f("prepaid_bonus_pct", "Bonus Credit %", "number", 'min="0" max="100"') + "</div></div></div>" +

      '<div id="o-membership"><div class="row"><div>' + f("membership_price", "Membership Price (KSh)", "number", 'min="1"') + "</div><div>" + f("membership_days", "Cycle Days", "number", 'min="7" max="365"') + "</div></div></div>" +

      '<div id="o-multivisit"><div class="row"><div>' + f("pass_visits", "Visits Included", "number", 'min="2" max="100"') + "</div><div>" + f("pass_price", "Bundle Price (KSh)", "number", 'min="1"') + "</div></div></div>" +

      f("mpesa_till", "M-Pesa Till or Paybill Number", "text", 'maxlength="32" placeholder="e.g. Till 5123456"') +

      '<label for="staffPin">Master Staff PIN ' + (creating ? "(4–8 digits)" : "(leave blank to keep current)") + "</label>" +
      '<input id="staffPin" type="text" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" title="Enter 4 to 8 digits (0-9)" placeholder="' + (creating ? "e.g. 4829" : "••••") + '" autocomplete="off" ' + (creating ? "required" : "") + ">" +

      '<details class="adv-details" style="margin-bottom:8px">' +
        '<summary>Advanced Rules &amp; Card Payment Links</summary>' +
        '<div class="adv-body">' +
          '<label style="display:flex;gap:8px;align-items:center;font-weight:500;margin-top:0"><input type="checkbox" id="auto_stamp_enabled" style="width:auto" ' + (d.auto_stamp_enabled ? "checked" : "") + '> Auto-add stamps/points when M-Pesa payment settles</label>' +
          '<label style="display:flex;gap:8px;align-items:center;font-weight:500;margin-top:8px"><input type="checkbox" id="require_phone_on_join" style="width:auto" ' + (d.require_phone_on_join ? "checked" : "") + '> Require customer mobile number on sign-up</label>' +
          '<div class="row">' +
            '<div>' + f("auto_stamp_cooldown_min", "Split-Bill Cooldown (mins)", "number", 'min="0" max="1440"') + '</div>' +
            '<div>' + f("point_ttl_days", "Point Validity (days)", "number", 'min="30" max="1095"') + '</div>' +
          '</div>' +
          f("ksh_per_point", "Point Value (KSh)", "number", 'min="1" max="10000"') +
          '<div class="row"><div>' + f("paypal_checkout_url", "Paystack / Pesapal Checkout Link", "url", 'placeholder="https://..."') + "</div><div>" + f("stripe_checkout_url", "Card Checkout Link", "url", 'placeholder="https://..."') + "</div></div>" +
        '</div>' +
      '</details>' +

      '<div class="err" id="sErr" role="alert"></div>' +
      '<button class="btn brand" style="width:100%" id="sBtn">' + (creating ? "Publish Card" : "Save Changes") + "</button></form>";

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
    const numeric = ["stamp_goal","stamp_min_spend","spend_per_point","point_goal","point_ttl_days","ksh_per_point","silver_at","gold_at","welcome_stamps","prepaid_topup_price","prepaid_bonus_pct","membership_price","membership_days","pass_visits","pass_price","auto_stamp_cooldown_min"];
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
    const pinField = $("#staffPin");
    if (pinField) {
      pinField.addEventListener("input", () => {
        const cleaned = pinField.value.replace(/[^0-9]/g, "").slice(0, 8);
        if (pinField.value !== cleaned) pinField.value = cleaned;
        pinField.setCustomValidity("");
      });
    }
    $("#sf").onsubmit = async (e) => {
      e.preventDefault();
      const cleanPin = ($("#staffPin").value || "").replace(/[^0-9]/g, "");
      $("#staffPin").value = cleanPin;
      if ((creating || cleanPin.length > 0) && (cleanPin.length < 4 || cleanPin.length > 8)) {
        $("#sErr").textContent = "Staff PIN must be 4 to 8 numbers (0–9).";
        return;
      }
      $("#sBtn").disabled = true; $("#sErr").textContent = "";
      const body = { ...d, staffPin: cleanPin };
      try {
        if (creating) { const r = await api("/api/programs", { method: "POST", body }); toast("Digital card launched!"); tab = "share"; await reload(r.id); }
        else { await api("/api/programs/" + cur.id, { method: "PUT", body }); toast("Settings saved"); await reload(cur.id); }
      } catch (err) { $("#sErr").textContent = err.message; }
      const sb = $("#sBtn"); if (sb) sb.disabled = false;
    };
  }

  async function till() {
    const c = $("#content");
    c.innerHTML = '<div class="card-box"><p class="muted" style="margin:0">Loading Till setup…</p></div>';
    const w = await api("/api/programs/" + cur.id + "/till-wizard");
    let activeProv = w.tillProvider || "daraja_c2b";
    const minSpend = w.kind === "stamp" ? Math.max(1, w.stampMinSpendKes || 450) : Math.max(1, w.spendPerPointKes || 100);

    const statusBadge = w.tillVerified
      ? '<span class="badge-pill" style="background:#EAF7F0;border-color:#A3CFBB;color:#0F6B41">✓ Connected</span>'
      : '<span class="badge-pill">Not tested yet</span>';

    c.innerHTML =
      '<div class="card-box">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">' +
          '<h3 style="margin:0">Connect M-Pesa Till or Payment Gateway</h3>' +
          statusBadge +
        "</div>" +
        '<p class="muted" style="margin:0 0 16px">Customers paying KSh ' + fmtNum(minSpend) + '+ from their registered mobile number receive stamps automatically.</p>' +

        '<div style="padding:16px;border-radius:14px;border:1px solid var(--line);background:var(--bg);margin-bottom:12px">' +
          '<strong style="font-size:13.5px">1. Choose Provider &amp; Shortcode</strong>' +
          '<div class="seg" id="tillProvSeg" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin:10px 0">' +
            '<button type="button" data-prov="daraja_c2b">M-Pesa Daraja</button>' +
            '<button type="button" data-prov="paystack_webhook">Paystack Kenya</button>' +
            '<button type="button" data-prov="pesapal_ipn">Pesapal</button>' +
          "</div>" +
          '<div class="row" style="grid-template-columns:1fr auto;align-items:end">' +
            '<div><label for="twTill" style="margin-top:2px">Customer-Facing Till or Paybill Number</label>' +
              '<input id="twTill" maxlength="32" value="' + esc(w.mpesaTill || "") + '" placeholder="e.g. 6956726"></div>' +
            '<button type="button" class="btn primary" id="twSaveBtn">Save</button>' +
          "</div>" +
        "</div>" +

        '<div style="padding:16px;border-radius:14px;border:1px solid var(--line);background:#FFFFFF;margin-bottom:12px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
            '<strong style="font-size:13.5px">2. Connect Webhook URL</strong>' +
            '<button type="button" class="btn small" id="twRotBtn">Rotate Key</button>' +
          "</div>" +
          '<div class="linkbox"><input readonly id="twUrl" aria-label="Venue webhook URL" value="' + esc(w.webhookUrlWithKey) + '"><button type="button" class="btn brand" id="twCopyBtn">Copy</button></div>' +
          '<div id="twGuideBox" class="muted" style="margin-top:10px;font-size:13px;line-height:1.55"></div>' +
          '<details id="darajaOneClick" class="adv-details" style="margin-top:12px;padding:12px 14px">' +
            '<summary style="font-size:13.5px;font-weight:700;color:var(--ink)">1-Click Register on Safaricom Daraja (No Postman Needed)</summary>' +
            '<form id="darajaRegF" class="adv-body" style="margin-top:10px">' +
              '<p class="muted" style="margin:0 0 10px;font-size:12.5px">Registers clean, query-free Confirmation &amp; Validation URLs with Safaricom Daraja C2B v2 (supports plain, SHA-256 hashed, and masked <code>2547 ***** 123</code> + FirstName matching). Your Daraja app must have <b>C2B</b> approved. For Buy Goods Tills, enter your <b>Store / Head Office Shortcode</b> below (your customer Till in Step 1 is preserved). Credentials are used once and <b>never stored</b>.</p>' +
              '<div class="row" style="grid-template-columns:1fr 1fr">' +
                '<div><label for="drShort" style="margin-top:0">Store / Head Office / Paybill Shortcode</label><input id="drShort" inputmode="numeric" maxlength="12" value="' + esc(w.mpesaTill || "") + '" placeholder="e.g. 8376817" required></div>' +
                '<div><label for="drEnv" style="margin-top:0">Daraja Environment</label><select id="drEnv"><option value="production">Production (Live)</option><option value="sandbox">Sandbox (Test)</option></select></div>' +
              "</div>" +
              '<div class="row" style="grid-template-columns:1fr 1fr">' +
                '<div><label for="drKey">Daraja Consumer Key</label><input id="drKey" type="password" autocomplete="off" placeholder="Paste Consumer Key" required></div>' +
                '<div><label for="drSec">Daraja Consumer Secret</label><input id="drSec" type="password" autocomplete="off" placeholder="Paste Consumer Secret" required></div>' +
              "</div>" +
              '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px">' +
                '<button type="submit" class="btn primary" id="drBtn">Register URLs with Safaricom</button>' +
              "</div>" +
              '<div id="drOut" class="netbar ok" hidden style="margin-top:10px;margin-bottom:0"></div>' +
            "</form>" +
          "</details>" +
          '<details id="tillSmsGuide" class="adv-details" style="margin-top:10px;padding:12px 14px">' +
            '<summary style="font-size:13.5px;font-weight:700;color:var(--ink)">Option B: Instant Till Phone SMS Forwarder (Works Today — No Daraja Wait)</summary>' +
            '<div class="adv-body" style="margin-top:10px;font-size:12.5px;line-height:1.55;color:var(--muted)">' +
              '<p style="margin:0 0 8px">If Safaricom Daraja C2B is still pending or locked on your Buy Goods Till, install any Android SMS Forwarder (e.g. <b>SMS Forwarder</b> or <b>MacroDroid</b>) on the phone that receives your Till M-Pesa SMS and add one webhook rule:</p>' +
              '<ol style="margin:0 0 8px;padding-left:18px">' +
                '<li>Filter Sender: <b><code>MPESA</code></b> (keeps personal SMS private on your phone).</li>' +
                '<li>Webhook URL (POST): paste your exact Venue Webhook URL copied above.</li>' +
                '<li>Body: JSON <code>{"sms":"%body%"}</code>, form-encoded <code>sms=%body%</code>, or raw <code>text/plain</code>.</li>' +
              '</ol>' +
              '<p style="margin:0"><b>100% Pay-First &amp; Double-Stamp Safe:</b> Kadi strictly credits incoming <i>received</i> payments only (ignores sent/paid/reversed SMS) and deduplicates by the 10-character M-Pesa receipt code — safe to run alongside Daraja C2B.</p>' +
            '</div>' +
          '</details>' +
        "</div>" +

        '<div style="padding:16px;border-radius:14px;border:1.5px solid rgba(200,62,118,.35);background:var(--rose-soft)">' +
          '<strong style="font-size:13.5px">3. Verify Connection</strong>' +
          '<div class="row" style="grid-template-columns:1fr auto;align-items:end;margin-top:6px">' +
            '<div><label for="twSamplePhone" style="margin-top:0">Test Member Phone (optional)</label>' +
              '<input id="twSamplePhone" type="tel" inputmode="tel" value="' + esc((meInfo && (meInfo.billingPhone || meInfo.phone)) || "") + '" placeholder="0722 000 000"></div>' +
            '<button type="button" class="btn brand" id="twPingBtn">Send Test Ping</button>' +
          "</div>" +
          '<div id="twPingOut" class="netbar ok" hidden style="margin-top:10px;margin-bottom:0"></div>' +
        "</div>" +
      "</div>" +

      (w.recentPings && w.recentPings.length
        ? '<details class="adv-details" open><summary>Recent Live Webhooks &amp; Pings (' + w.recentPings.length + ')</summary><div class="adv-body"><div class="table-wrap"><table><tr><th>Reference</th><th>Amount</th><th>Phone</th><th>Result</th></tr>' +
          w.recentPings.map((p) =>
            "<tr><td><code>" + esc(p.ping_ref) + "</code></td><td>KSh " + fmtNum(p.amount_kes || 0) + "</td><td>" + esc(p.phone_e164) +
            "</td><td>" + (p.matched_customer_code ? (String(p.matched_customer_code).startsWith("UNMATCHED:") || String(p.matched_customer_code).startsWith("BELOW_MIN:") ? ('⚠ ' + esc(p.matched_customer_code)) : ('✓ ' + esc(p.matched_customer_code))) : "Verified") + "</td></tr>"
          ).join("") + "</table></div></div></details>"
        : "");

    function syncProvGuide() {
      $("#tillProvSeg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.prov === activeProv));
      const tillVal = ($("#twTill").value || w.mpesaTill || "your shortcode").trim();
      const g = $("#twGuideBox");
      if (activeProv === "paystack_webhook") {
        g.innerHTML = 'In <b>Paystack → Settings → API Keys &amp; Webhooks</b>, paste the URL above into <b>Live Webhook URL</b> and save.';
        $("#darajaOneClick").hidden = true;
        if ($("#tillSmsGuide")) $("#tillSmsGuide").hidden = true;
      } else if (activeProv === "pesapal_ipn") {
        g.innerHTML = 'In <b>Pesapal → IPN Settings</b>, register the URL above as a <code>POST</code> notification endpoint.';
        $("#darajaOneClick").hidden = true;
        if ($("#tillSmsGuide")) $("#tillSmsGuide").hidden = true;
      } else {
        g.innerHTML = 'For <b>Safaricom Daraja C2B v2</b> (<b>' + esc(tillVal) + '</b>): use the 1-click button below to register automatically, or register the URL above as your <code>ConfirmationURL</code> and <code>' + esc(w.validationUrlWithKey || "") + '</code> as your <code>ValidationURL</code> (zero query parameters). Supports plain, SHA-256, and masked MSISDN + Name.';
        $("#darajaOneClick").hidden = false;
        if ($("#tillSmsGuide")) $("#tillSmsGuide").hidden = false;
      }
    }
    syncProvGuide();

    $("#tillProvSeg").onclick = (e) => {
      const b = e.target.closest("button[data-prov]");
      if (!b) return;
      activeProv = b.dataset.prov;
      syncProvGuide();
    };
    $("#twTill").oninput = () => {
      syncProvGuide();
      const drS = $("#drShort");
      if (drS && !drS.dataset.touched) drS.value = $("#twTill").value.trim();
    };
    $("#drShort").oninput = () => { $("#drShort").dataset.touched = "1"; };
    $("#darajaRegF").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("#drBtn");
      const out = $("#drOut");
      btn.disabled = true;
      out.hidden = true;
      try {
        const r = await api("/api/programs/" + cur.id + "/till-wizard/daraja-register", {
          method: "POST",
          body: {
            shortCode: $("#drShort").value.trim(),
            environment: $("#drEnv").value,
            consumerKey: $("#drKey").value.trim(),
            consumerSecret: $("#drSec").value.trim(),
          },
        });
        $("#drKey").value = "";
        $("#drSec").value = "";
        if (!$("#twTill").value.trim()) {
          $("#twTill").value = r.shortCode;
          cur.mpesa_till = r.shortCode;
        }
        out.style.borderColor = "";
        out.style.background = "";
        out.style.color = "";
        out.textContent = r.message || "✓ Registered with Safaricom Daraja C2B v2!";
        out.hidden = false;
        toast("✓ Safaricom Daraja C2B v2 URLs registered!");
        setTimeout(() => { if (tab === "till") till(); }, 1800);
      } catch (err) {
        const msg = (err && err.message) ? err.message : "Safaricom registration failed";
        out.style.borderColor = "#fca5a5";
        out.style.background = "#fef2f2";
        out.style.color = "#991b1b";
        out.textContent = "⚠ " + msg;
        out.hidden = false;
        toast(msg, true);
      }
      btn.disabled = false;
    };
    $("#twCopyBtn").onclick = () => {
      $("#twUrl").select();
      navigator.clipboard.writeText($("#twUrl").value).then(() => toast("✓ Venue Till Webhook URL copied!"));
    };

    $("#twSaveBtn").onclick = async () => {
      $("#twSaveBtn").disabled = true;
      try {
        await api("/api/programs/" + cur.id + "/till-wizard/save", {
          method: "POST",
          body: { provider: activeProv, mpesaTill: $("#twTill").value.trim() },
        });
        cur.mpesa_till = $("#twTill").value.trim();
        toast("✓ Till & payment provider saved!");
        syncProvGuide();
      } catch (err) { toast(err.message, true); }
      $("#twSaveBtn").disabled = false;
    };

    $("#twRotBtn").onclick = async () => {
      if (!confirm("Rotate this venue's Till webhook key? Update your Daraja / Paystack / Pesapal dashboard with the new URL afterwards.")) return;
      $("#twRotBtn").disabled = true;
      try {
        const r = await api("/api/programs/" + cur.id + "/till-wizard/rotate-token", { method: "POST", body: {} });
        $("#twUrl").value = r.webhookUrlWithKey;
        toast("✓ Webhook key rotated — copy your new URL");
      } catch (err) { toast(err.message, true); }
      $("#twRotBtn").disabled = false;
    };

    $("#twPingBtn").onclick = async () => {
      $("#twPingBtn").disabled = true;
      try {
        const r = await api("/api/programs/" + cur.id + "/till-wizard/test-ping", {
          method: "POST",
          body: {
            provider: activeProv,
            mpesaTill: $("#twTill").value.trim(),
            samplePhone: $("#twSamplePhone").value.trim(),
          },
        });
        const out = $("#twPingOut");
        out.hidden = false;
        out.textContent = r.message;
        toast("🎉 Test KSh 1 Auto-Stamp Ping Verified!");
        setTimeout(() => { if (tab === "till") till(); }, 1800);
      } catch (err) {
        toast(err.message, true);
        $("#twPingBtn").disabled = false;
      }
    };
  }

  async function reviews() {
    const c = $("#content");
    const revUrl = publicOrigin + "/review/" + cur.slug;
    c.innerHTML =
      '<div class="card-box"><h3>Guest Feedback &amp; Policy-Safe Review Links</h3>' +
      '<p class="muted">Every guest (1–5★) gets direct access to your Google or TripAdvisor review page plus a private note inbox for your manager — zero review gating and 100% Google-policy compliant.</p>' +
      '<form id="revCfgF">' +
        '<div class="row"><div><label for="gUrl">Google Review Link (https://...)</label><input id="gUrl" type="url" value="' + esc(cur.google_review_url || "") + '" placeholder="https://g.page/r/..."></div>' +
        '<div><label for="tUrl">TripAdvisor Review Link (https://...)</label><input id="tUrl" type="url" value="' + esc(cur.tripadvisor_url || "") + '" placeholder="https://www.tripadvisor.com/..."></div></div>' +
        '<label for="rBonus">Optional Feedback Thank-You Points (equal for any 1–5★ feedback · 0 recommended for Google compliance)</label><input id="rBonus" type="number" min="0" max="500" value="' + (cur.review_bonus_points ?? 0) + '">' +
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
        '<div class="row3"><div><label for="gLat">Venue Latitude</label><input id="gLat" value="' + esc(cur.latitude ?? "") + '" placeholder="-1.2648"></div>' +
        '<div><label for="gLon">Venue Longitude</label><input id="gLon" value="' + esc(cur.longitude ?? "") + '" placeholder="36.8021"></div>' +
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
    const baseJoin = publicOrigin + "/j/" + cur.slug;
    const rev = publicOrigin + "/review/" + cur.slug;
    const staff = staffAppUrl(cur.slug);
    const autoHook = publicOrigin + "/api/webhooks/auto-stamp";
    const joinCode = cur.join_code || "";
    $("#content").innerHTML =
      '<div class="card-box"><h3>Counter QR Poster &amp; Venue Code</h3>' +
        (joinCode ? '<div class="netbar ok" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px"><span>Counter Code: <code style="font-size:17px;font-weight:900;letter-spacing:.12em">' + esc(joinCode) + '</code></span><button type="button" class="btn small" id="copyJoinCodeBtn">Copy Code</button></div>' : "") +
        '<div class="row" style="margin-bottom:10px"><div><label for="tblQrIn" style="margin-top:0">Table Number (optional)</label><input id="tblQrIn" maxlength="24" placeholder="e.g. T4"></div>' +
        '<div style="display:flex;align-items:flex-end"><a class="btn brand" id="posterLink" style="width:100%" target="_blank" href="/poster/' + esc(cur.slug) + '">Download A5 / A4 Poster</a></div></div>' +
        '<div class="linkbox"><input readonly aria-label="Customer join URL" value="' + esc(baseJoin) + '" id="jl"><button type="button" class="btn" data-copy="jl">Copy Link</button></div>' +
        '<div style="display:flex;gap:16px;align-items:center;margin-top:14px;flex-wrap:wrap"><div class="qrbox" id="joinQrBox" style="width:118px;height:118px">' + qrSvgWithMonogram(baseJoin, cur.logo_monogram || cur.name, cur.c1, cur.fg) + "</div>" +
          '<div class="muted" style="max-width:320px;font-size:13px">Venue ID: <code>' + esc(cur.slug) + '</code><br>Place on tables or at the till — customers scan once to join.</div></div></div>' +

      '<div class="card-box" style="margin-top:14px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px"><h3 style="margin:0">Staff App &amp; Cashier PINs</h3><span class="badge-pill" id="staffCapPill">Loading…</span></div>' +
        '<div class="linkbox" style="margin-bottom:10px"><input readonly aria-label="Staff App URL" value="' + esc(staff) + '" id="sl"><button type="button" class="btn" data-copy="sl">Copy</button><a class="btn primary" target="_blank" href="/staff/' + esc(cur.slug) + '">Open Staff App</a></div>' +
        '<form id="addStaffF" style="margin:12px 0">' +
          '<div class="row3">' +
            '<div><label for="stfName" style="margin-top:2px">Staff Name</label><input id="stfName" maxlength="48" placeholder="e.g. Brian Ochieng" required></div>' +
            '<div><label for="stfRole" style="margin-top:2px">Role</label><select id="stfRole"><option value="cashier">Cashier</option><option value="waiter">Waiter</option><option value="barista">Barista</option><option value="supervisor">Supervisor</option><option value="manager">Manager</option></select></div>' +
            '<div><label for="stfPin" style="margin-top:2px">4–8 Digit PIN</label><input id="stfPin" type="text" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" placeholder="e.g. 4820" autocomplete="off" required></div>' +
          '</div>' +
          '<div class="err" id="stfErr" role="alert"></div>' +
          '<button class="btn brand small" id="stfAddBtn">+ Add Staff PIN</button>' +
        '</form>' +
        '<div id="staffAuditBox" class="muted">Loading staff…</div></div>' +

      '<details class="adv-details">' +
        '<summary>Review Stand Link &amp; POS Webhook</summary>' +
        '<div class="adv-body">' +
          '<label style="margin-top:0">Review Stand URL</label>' +
          '<div class="linkbox" style="margin-bottom:12px"><input readonly aria-label="Tap to review URL" value="' + esc(rev) + '" id="rl"><button type="button" class="btn" data-copy="rl">Copy</button></div>' +
          '<label>Payment Integration</label>' +
          '<button type="button" class="btn small primary" id="goTillWizBtn" style="margin-bottom:8px">Open Till Connection Setup →</button>' +
          '<div class="linkbox"><input readonly aria-label="Auto-stamp webhook URL" value="' + esc(autoHook) + '" id="whl"><button type="button" class="btn" data-copy="whl">Copy</button></div>' +
        '</div>' +
      '</details>';
    const gwBtn = $("#goTillWizBtn");
    if (gwBtn) gwBtn.onclick = () => { tab = "till"; render(); };
    const tblIn = $("#tblQrIn");
    tblIn.oninput = () => {
      const clean = tblIn.value.trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
      const u = clean ? (baseJoin + "?table=" + encodeURIComponent(clean)) : baseJoin;
      $("#jl").value = u;
      $("#joinQrBox").innerHTML = qrSvgWithMonogram(u, cur.logo_monogram || cur.name, cur.c1, cur.fg);
      $("#posterLink").href = "/poster/" + encodeURIComponent(cur.slug) + (clean ? "?table=" + encodeURIComponent(clean) : "");
    };
    const cjBtn = $("#copyJoinCodeBtn");
    if (cjBtn && joinCode) cjBtn.onclick = () => navigator.clipboard.writeText(joinCode).then(() => toast("6-char venue code copied: " + joinCode));
    $("#content").querySelectorAll("[data-copy]").forEach((b) => (b.onclick = () => { const i = $("#" + b.dataset.copy); i.select(); navigator.clipboard.writeText(i.value).then(() => toast("Link copied")); }));

    const stfPinEl = $("#stfPin");
    if (stfPinEl) {
      stfPinEl.addEventListener("input", () => {
        const cleaned = stfPinEl.value.replace(/[^0-9]/g, "").slice(0, 8);
        if (stfPinEl.value !== cleaned) stfPinEl.value = cleaned;
      });
    }

    async function loadStaffTable() {
      const box = $("#staffAuditBox");
      if (!box) return;
      try {
        const r = await api("/api/programs/" + cur.id + "/staff");
        const activeCnt = r.staff.filter((s) => s.active).length;
        const capEl = $("#staffCapPill");
        if (capEl) {
          capEl.textContent = r.maxNamedStaff > 900
            ? (activeCnt + " Active Named Staff (Unlimited)")
            : (activeCnt + " / " + r.maxNamedStaff + " Active Named Staff (" + String(r.planTier).toUpperCase() + ")");
        }
        const masterRow =
          '<tr style="background:rgba(33,70,96,.04)"><td><b>Owner / Master PIN</b><div class="muted" style="font-size:11px">Manager Fallback PIN</div></td>' +
          '<td><span class="badge-pill">Master</span></td>' +
          "<td>" + r.masterPinActivity.stamps_and_bills + "</td>" +
          "<td>" + r.masterPinActivity.redemptions + "</td>" +
          "<td>" + r.masterPinActivity.undos + "</td>" +
          '<td class="muted" style="font-size:12px">Edit in Card Settings</td></tr>';

        const staffRows = r.staff.map((s) => {
          const lastStr = s.last_login_at ? new Date(s.last_login_at * 1000).toLocaleDateString("en-KE", { day: "2-digit", month: "short" }) : "Never";
          const undoStyle = s.undos > 0 ? ' style="color:#BE123C;font-weight:800"' : "";
          return "<tr><td><b>" + esc(s.name) + '</b><div class="muted" style="font-size:11px">' + esc(s.role.toUpperCase()) + " · Last login: " + esc(lastStr) + "</div></td>" +
            "<td>" + (s.active ? '<span style="color:#1E8E5A;font-weight:700">● Active</span>' : '<span class="muted">Suspended</span>') + "</td>" +
            "<td>" + s.stamps_and_bills + "</td>" +
            "<td><b>" + s.redemptions + "</b></td>" +
            "<td" + undoStyle + ">" + s.undos + "</td>" +
            '<td><div style="display:flex;gap:6px;flex-wrap:wrap">' +
              '<button type="button" class="btn small" data-stf-toggle="' + s.id + '" data-stf-act="' + (s.active ? "0" : "1") + '">' + (s.active ? "Suspend" : "Reactivate") + "</button>" +
              '<button type="button" class="btn small" data-stf-pin="' + s.id + '" data-stf-name="' + esc(s.name) + '">Reset PIN</button>' +
            "</div></td></tr>";
        }).join("");

        box.innerHTML =
          '<div class="table-wrap"><table><tr><th>Staff Member</th><th>Status</th><th>Stamps/Bills</th><th>Redeemed</th><th>Undos</th><th>Actions</th></tr>' +
          masterRow + staffRows + "</table></div>";
      } catch (err) {
        box.textContent = err.message || "Could not load staff PINs";
      }
    }

    $("#addStaffF").onsubmit = async (e) => {
      e.preventDefault();
      const pinVal = ($("#stfPin").value || "").replace(/[^0-9]/g, "");
      if (pinVal.length < 4 || pinVal.length > 8) {
        $("#stfErr").textContent = "Staff PIN must be 4 to 8 numbers (0–9).";
        return;
      }
      $("#stfAddBtn").disabled = true;
      $("#stfErr").textContent = "";
      try {
        await api("/api/programs/" + cur.id + "/staff", {
          method: "POST",
          body: { name: $("#stfName").value.trim(), role: $("#stfRole").value, pin: pinVal },
        });
        $("#addStaffF").reset();
        toast("✓ Individual staff PIN assigned!");
        loadStaffTable();
      } catch (err) {
        $("#stfErr").textContent = err.message;
      } finally {
        $("#stfAddBtn").disabled = false;
      }
    };

    $("#staffAuditBox").addEventListener("click", async (e) => {
      const tog = e.target.closest("[data-stf-toggle]");
      if (tog) {
        const nextAct = tog.dataset.stfAct === "1";
        try {
          await api("/api/programs/" + cur.id + "/staff/" + tog.dataset.stfToggle, {
            method: "PATCH",
            body: { active: nextAct },
          });
          toast(nextAct ? "Staff PIN reactivated" : "Staff PIN suspended & live sessions locked");
          loadStaffTable();
        } catch (err) { toast(err.message, true); }
        return;
      }
      const rst = e.target.closest("[data-stf-pin]");
      if (rst) {
        const rawNew = prompt("Enter a new unique 4–8 digit PIN for " + rst.dataset.stfName + ":", "");
        if (!rawNew) return;
        const cleanNew = rawNew.replace(/[^0-9]/g, "");
        if (cleanNew.length < 4 || cleanNew.length > 8) {
          toast("PIN must be 4 to 8 numbers (0–9)", true);
          return;
        }
        try {
          await api("/api/programs/" + cur.id + "/staff/" + rst.dataset.stfPin, {
            method: "PATCH",
            body: { newPin: cleanNew },
          });
          toast("✓ New PIN saved for " + rst.dataset.stfName);
          loadStaffTable();
        } catch (err) { toast(err.message, true); }
      }
    });

    loadStaffTable();
  }

  async function security() {
    $("#content").innerHTML = '<div class="card-box"><p class="muted" style="margin:0">Loading AI Governance &amp; Security controls…</p></div>';
    let gov;
    try {
      gov = await api("/api/governance/overview");
    } catch (err) {
      $("#content").innerHTML = '<div class="card-box"><p class="err" style="margin:0">' + esc(err.message) + "</p></div>";
      return;
    }
    const p = gov.policy || {};
    const m = gov.metrics || {};
    const ch = gov.chain || { valid: true, checkedCount: 0, latestHash: "GENESIS" };
    const scoreTone = gov.score >= 90 ? "#166534" : gov.score >= 70 ? "#92400e" : "#991b1b";
    const scoreBg = gov.score >= 90 ? "#dcfce7" : gov.score >= 70 ? "#fef3c7" : "#fee2e2";

    const checksHtml = (gov.checks || []).map((c) =>
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)">' +
        '<div><div style="font-weight:700;font-size:13.5px">' + (c.ok ? "✓ " : "⚠ ") + esc(c.label) + '</div>' +
        '<div class="muted" style="font-size:12.5px;margin-top:2px">' + esc(c.detail) + "</div></div>" +
        '<span class="badge-pill" style="flex-shrink:0;background:' + (c.ok ? "#dcfce7;color:#166534" : "#fef3c7;color:#92400e") + '">' + (c.ok ? "+" + c.points : "0/" + c.points) + "</span>" +
      "</div>"
    ).join("");

    const sevStyle = (s) => {
      if (s === "high" || s === "critical") return "background:#fee2e2;color:#991b1b";
      if (s === "warn") return "background:#fef3c7;color:#92400e";
      return "background:#e0f2fe;color:#075985";
    };

    const logsHtml = (gov.logs && gov.logs.length)
      ? gov.logs.map((row) =>
          "<tr>" +
            '<td style="white-space:nowrap;font-size:12px">' + esc(new Date(row.createdAt * 1000).toLocaleString("en-KE", { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" })) + "</td>" +
            '<td><span class="badge-pill" style="font-size:11px;' + sevStyle(row.severity) + '">' + esc(String(row.severity).toUpperCase()) + "</span></td>" +
            '<td style="font-size:12.5px"><b>' + esc(row.eventType) + '</b><br><span class="muted">' + esc(row.summary) + "</span></td>" +
            '<td style="font-size:12px;font-family:ui-monospace,Consolas,monospace">' + esc(String(row.entryHash || "").slice(0, 10)) + "…</td>" +
          "</tr>"
        ).join("")
      : '<tr><td colspan="4" class="muted" style="text-align:center;padding:14px">No governance events recorded yet. Actions like logins, policy updates, and velocity blocks appear here automatically.</td></tr>';

    $("#content").innerHTML =
      '<div class="card-box">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">' +
          '<div><h3 style="margin:0">AI Governance &amp; Security</h3><p class="muted" style="margin:4px 0 0;font-size:13px">Real-time AI guardrails, anti-collusion fraud protection, KDPA 2019 privacy compliance, and tamper-evident SHA-256 audit ledger.</p></div>' +
          '<div style="padding:10px 16px;border-radius:14px;background:' + scoreBg + ';color:' + scoreTone + ';font-weight:800;text-align:center"><div style="font-size:22px;line-height:1">' + esc(String(gov.score)) + '/100</div><div style="font-size:11.5px;margin-top:2px">Grade ' + esc(gov.grade) + "</div></div>" +
        "</div>" +
        '<div class="stats" style="margin-top:14px">' +
          '<div class="stat"><div class="k">Audit Chain</div><div class="v" style="font-size:18px;color:' + (ch.valid ? "#166534" : "#991b1b") + '">' + (ch.valid ? "✓ Verified" : "⚠ Alert") + '</div><div class="muted" style="font-size:11.5px">' + esc(String(ch.checkedCount)) + " entries</div></div>" +
          '<div class="stat"><div class="k">Active Sessions</div><div class="v" style="font-size:18px">' + esc(String((m.activeManagerSessions || 0) + (m.activeStaffSessions || 0))) + '</div><div class="muted" style="font-size:11.5px">' + esc(String(m.activeManagerSessions || 0)) + " mgr · " + esc(String(m.activeStaffSessions || 0)) + " staff</div></div>" +
          '<div class="stat"><div class="k">7-Day Alerts</div><div class="v" style="font-size:18px">' + esc(String(m.highAlerts7d || 0)) + '</div><div class="muted" style="font-size:11.5px">High/Critical blocks</div></div>' +
          '<div class="stat"><div class="k">Named Staff</div><div class="v" style="font-size:18px">' + esc(String(m.activeNamedStaff || 0)) + '</div><div class="muted" style="font-size:11.5px">Individual PINs</div></div>' +
        "</div>" +
        '<div style="margin-top:12px">' + checksHtml + "</div>" +
      "</div>" +

      '<form class="card-box" id="govPolicyF" style="margin-top:14px">' +
        '<h3 style="margin-top:0">Enforced AI &amp; Security Guardrails</h3>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600"><input type="checkbox" id="gAiGuard" style="width:auto"' + (p.aiSupportGuardrails ? " checked" : "") + '> AI Support &amp; Broadcast Firewall (blocks prompt injection, XSS, SQLi &amp; secret leaks)</label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;margin-top:10px"><input type="checkbox" id="gVelGuard" style="width:auto"' + (p.fraudVelocityGuard ? " checked" : "") + '> Anti-Collusion Stamp Velocity Guard (blocks rapid-fire manual stamp farming)</label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;margin-top:10px"><input type="checkbox" id="gPii" style="width:auto"' + (p.autoPiiRedaction ? " checked" : "") + '> Automatic PII Redaction in Support Tickets &amp; Audit Logs</label>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;margin-top:10px"><input type="checkbox" id="gKdpa" style="width:auto"' + (p.kdpaConsentEnforced ? " checked" : "") + '> KDPA 2019 Marketing Consent Enforcement (honours STOP/TOKA opt-outs on all broadcasts)</label>' +
        '<div class="row" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-top:12px">' +
          '<div><label for="gMaxStamps">Max stamps / member / 24h</label><input id="gMaxStamps" type="number" min="1" max="50" value="' + esc(String(p.maxStampsPerMemberDay || 5)) + '"></div>' +
          '<div><label for="gRetention">KDPA retention (days)</label><input id="gRetention" type="number" min="30" max="1095" value="' + esc(String(p.dataRetentionDays || 365)) + '"></div>' +
          '<div><label for="gHumanKes">Flag manual bill ≥ (KSh)</label><input id="gHumanKes" type="number" min="500" max="500000" value="' + esc(String(p.humanApprovalAboveKes || 10000)) + '"></div>' +
        "</div>" +
        '<button type="submit" class="btn brand" style="margin-top:14px">Save Governance Policy</button>' +
      "</form>" +

      '<div class="card-box" style="margin-top:14px">' +
        '<h3 style="margin-top:0">Emergency Controls &amp; KDPA Rights</h3>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">' +
          '<button type="button" class="btn small primary" id="gVerifyChain">Verify Audit Chain</button>' +
          '<a class="btn small" href="/api/governance/export">Download Compliance JSON</a>' +
          '<button type="button" class="btn small" id="gRevokeAll" style="color:#991b1b;border-color:#fecaca">Revoke All Staff &amp; Other Sessions</button>' +
        "</div>" +
        '<form id="gEraseF" style="padding-top:12px;border-top:1px solid var(--line)">' +
          '<div style="font-weight:700;font-size:13.5px;margin-bottom:4px">KDPA Member Right-to-Erasure</div>' +
          '<p class="muted" style="margin:0 0 8px;font-size:12.5px">Anonymizes a member&rsquo;s personal data (name, phone, birthday, push token) across all your programmes while keeping anonymized ledger totals intact.</p>' +
          '<div class="row" style="grid-template-columns:1fr 1fr auto;align-items:end">' +
            '<div><label for="gErasePhone" style="margin-top:0">Member phone</label><input id="gErasePhone" type="tel" placeholder="0712 345 678" required></div>' +
            '<div><label for="gEraseReason" style="margin-top:0">Reason</label><input id="gEraseReason" maxlength="180" value="Member KDPA erasure request"></div>' +
            '<button type="submit" class="btn small" style="color:#991b1b;border-color:#fecaca;height:42px">Anonymize</button>' +
          "</div>" +
        "</form>" +
      "</div>" +

      '<div class="card-box" style="margin-top:14px">' +
        '<h3 style="margin-top:0">Immutable Security &amp; AI Audit Log</h3>' +
        '<div style="overflow:auto"><table style="width:100%;border-collapse:collapse">' +
          '<thead><tr><th style="text-align:left">Time</th><th style="text-align:left">Level</th><th style="text-align:left">Event</th><th style="text-align:left">SHA-256</th></tr></thead>' +
          "<tbody>" + logsHtml + "</tbody>" +
        "</table></div>" +
      "</div>";

    $("#govPolicyF").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api("/api/governance/policy", {
          method: "PATCH",
          body: {
            aiSupportGuardrails: $("#gAiGuard").checked,
            fraudVelocityGuard: $("#gVelGuard").checked,
            autoPiiRedaction: $("#gPii").checked,
            kdpaConsentEnforced: $("#gKdpa").checked,
            maxStampsPerMemberDay: Math.max(1, Math.min(50, +$("#gMaxStamps").value || 5)),
            dataRetentionDays: Math.max(30, Math.min(1095, +$("#gRetention").value || 365)),
            humanApprovalAboveKes: Math.max(500, Math.min(500000, +$("#gHumanKes").value || 10000)),
          },
        });
        toast("✓ Governance policy saved (Score: " + res.score + "/100)");
        security();
      } catch (err) { toast(err.message, true); }
    };

    $("#gVerifyChain").onclick = async () => {
      try {
        const r = await api("/api/governance/verify-chain", { method: "POST" });
        if (r.valid) toast("✓ Audit chain verified: " + r.checkedCount + " entries intact");
        else toast("⚠ Chain tampering detected at entry #" + r.brokenAtId, true);
      } catch (err) { toast(err.message, true); }
    };

    $("#gRevokeAll").onclick = async () => {
      if (!confirm("Sign out all active staff counters and every other manager session immediately?")) return;
      try {
        const r = await api("/api/governance/revoke-sessions", { method: "POST" });
        toast("✓ Revoked " + r.revokedStaffSessions + " staff & " + r.revokedMerchantSessions + " other manager session(s)");
        security();
      } catch (err) { toast(err.message, true); }
    };

    $("#gEraseF").onsubmit = async (e) => {
      e.preventDefault();
      const ph = $("#gErasePhone").value.trim();
      if (!ph) return;
      if (!confirm("Permanently anonymize member PII for " + ph + " under KDPA?")) return;
      try {
        const r = await api("/api/governance/kdpa-erase", {
          method: "POST",
          body: { phone: ph, reason: $("#gEraseReason").value.trim() || "Member KDPA erasure request" },
        });
        toast("✓ Anonymized " + r.erasedMembers + " card(s) & removed " + r.removedPushSubs + " push sub(s)");
        security();
      } catch (err) { toast(err.message, true); }
    };
  }

  async function account() {
    meInfo = await api("/api/me").catch(() => meInfo);
    const tierNow = (meInfo && meInfo.planTier) || "trial_paylock";
    const expDateStr = meInfo && meInfo.planExpiresAt > 0
      ? new Date(meInfo.planExpiresAt * 1000).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" })
      : (meInfo && meInfo.trialEndsAt > 0 ? new Date(meInfo.trialEndsAt * 1000).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" }) : "—");
    let selectedPlan = tierNow === "duka" || tierNow === "enterprise" ? tierNow : "biashara";
    let selectedCycle = (meInfo && meInfo.billingCycle === "annual") ? "annual" : "monthly";
    if (tierNow === "trial_paylock") {
      try {
        const picked = JSON.parse(localStorage.getItem("kadi:picked_plan") || "null");
        if (picked && (picked.tier === "duka" || picked.tier === "biashara" || picked.tier === "enterprise")) {
          selectedPlan = picked.tier;
        }
        if (picked && (picked.cycle === "monthly" || picked.cycle === "annual")) {
          selectedCycle = picked.cycle;
        }
      } catch {}
    }

    const PLAN_META = {
      duka: { label: "Duka", monthly: 1500, annual: 15000, desc: "3 Staff PINs · Stamps & Points" },
      biashara: { label: "Biashara", monthly: 4500, annual: 45000, desc: "10 Staff PINs · All 7 Formats + Auto-Stamp" },
      enterprise: { label: "Enterprise", monthly: 9500, annual: 95000, desc: "Unlimited Staff · Multi-Branch & Webhooks" },
    };

    $("#content").innerHTML =
      '<div class="card-box">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
          '<h3 style="margin:0">Plan &amp; Billing</h3>' +
          '<span class="badge-pill">' + esc(tierNow === "trial_paylock" ? "Free Trial" : tierNow.toUpperCase()) + (meInfo && meInfo.ratibaActive ? " · Auto-Renew" : "") + "</span>" +
        "</div>" +
        '<div class="stat-grid">' +
          '<div class="stat"><b>' + esc(tierNow === "trial_paylock" ? "14d Trial" : tierNow.toUpperCase()) + '</b><span>Until ' + esc(expDateStr) + '</span></div>' +
          '<div class="stat"><b>' + ((meInfo && meInfo.msgQuotaUsed) || 0) + " / " + ((meInfo && meInfo.msgQuotaLimit) || 50) + '</b><span>Monthly Reminders</span></div>' +
          '<div class="stat"><b>' + ((meInfo && meInfo.maxNamedStaff > 900) ? "Unlimited" : ((meInfo && meInfo.maxNamedStaff) || 3)) + '</b><span>Staff PINs</span></div>' +
        "</div>" +

        '<form id="saasBillF" style="margin-top:12px;padding-top:14px;border-top:1px solid var(--line)">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
            '<strong style="font-size:14px">Choose Plan</strong>' +
            '<div class="bill-toggle" id="acctCycleToggle" style="margin:0">' +
              '<button type="button" data-cyc="monthly" class="' + (selectedCycle === "monthly" ? "on" : "") + '">Monthly</button>' +
              '<button type="button" data-cyc="annual" class="' + (selectedCycle === "annual" ? "on" : "") + '">Annual (2 Mo Free)</button>' +
            "</div>" +
          "</div>" +
          '<div class="stat-grid" id="acctPlanCards" style="grid-template-columns:repeat(auto-fit,minmax(175px,1fr))"></div>' +

          '<div class="row" style="margin-top:10px">' +
            '<div><label for="billRail" style="margin-top:0">Payment Method</label>' +
              '<select id="billRail">' +
                '<option value="mpesa_stk">M-Pesa STK Push</option>' +
                '<option value="paystack_card">Visa &amp; Mastercard (KSh)</option>' +
                '<option value="mpesa_ratiba">M-Pesa Ratiba Auto-Renew</option>' +
                '<option value="mpesa_paybill">M-Pesa Till / Paybill</option>' +
              "</select></div>" +
            '<div><label for="billPhone" id="billPhoneLbl" style="margin-top:0">M-Pesa Number</label>' +
              '<input id="billPhone" type="tel" inputmode="tel" placeholder="0722 000 000" value="' + esc((meInfo && (meInfo.billingPhone || meInfo.phone)) || "") + '"></div>' +
          "</div>" +
          '<div class="err" id="billErr" role="alert"></div>' +
          '<button class="btn brand" id="billSubmitBtn" style="width:100%;margin-top:6px">Pay &amp; Activate Plan</button>' +
        "</form>" +
        '<div id="billLiveNotice" class="netbar ok" hidden style="margin-top:12px"></div>' +
      "</div>" +

      '<div class="card-box" style="margin-top:14px"><h3 style="font-size:16px">Billing History</h3><div id="billInvBox" class="muted">Loading…</div></div>' +

      '<details class="adv-details">' +
        '<summary>Password &amp; Emergency Recovery Key</summary>' +
        '<div class="adv-body">' +
          '<h3 style="font-size:15px">Change Password</h3><form id="pwF" style="margin-bottom:16px">' +
            '<div class="row"><div><label for="pw1" style="margin-top:0">Current password</label><input id="pw1" type="password" autocomplete="current-password" required></div>' +
            '<div><label for="pw2" style="margin-top:0">New password</label><input id="pw2" type="password" minlength="8" autocomplete="new-password" placeholder="8+ characters" required></div></div>' +
            '<div class="err" id="pwErr" role="alert"></div><button class="btn primary small">Update Password</button></form>' +
          '<h3 style="font-size:15px">Rotate Recovery Key</h3>' +
            '<form id="rkF"><div class="row" style="grid-template-columns:1fr auto;align-items:end"><div><label for="rk1" style="margin-top:0">Confirm password</label><input id="rk1" type="password" autocomplete="current-password" required></div>' +
            '<button class="btn small">New Recovery Key</button></div><div class="err" id="rkErr" role="alert"></div></form>' +
            '<div id="rkOut" style="margin-top:10px"></div>' +
        '</div>' +
      '</details>';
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

    function renderPlanCards() {
      const wrap = $("#acctPlanCards");
      if (!wrap) return;
      wrap.innerHTML = ["duka", "biashara", "enterprise"].map((k) => {
        const m = PLAN_META[k];
        const amt = selectedCycle === "annual" ? m.annual : m.monthly;
        const isSel = selectedPlan === k;
        return '<button type="button" data-pick-tier="' + k + '" class="stat" style="text-align:left;cursor:pointer;border:' +
          (isSel ? "2px solid var(--rose);background:var(--rose-soft)" : "1px solid var(--line)") + '">' +
          '<div style="font-size:12px;font-weight:800;color:var(--rose)">' + esc(m.label) + (isSel ? " ✓" : "") + "</div>" +
          "<b>KSh " + fmtNum(amt) + '<small style="font-size:12px">/' + (selectedCycle === "annual" ? "yr" : "mo") + "</small></b>" +
          "<span>" + esc(m.desc) + "</span></button>";
      }).join("");
      const btn = $("#billSubmitBtn");
      if (btn) {
        const amt = selectedCycle === "annual" ? PLAN_META[selectedPlan].annual : PLAN_META[selectedPlan].monthly;
        btn.textContent = "Pay KSh " + fmtNum(amt) + " · Activate " + PLAN_META[selectedPlan].label;
      }
    }

    $("#acctPlanCards").addEventListener("click", (e) => {
      const b = e.target.closest("[data-pick-tier]");
      if (!b) return;
      selectedPlan = b.dataset.pickTier;
      renderPlanCards();
    });
    $("#acctCycleToggle").addEventListener("click", (e) => {
      const b = e.target.closest("[data-cyc]");
      if (!b) return;
      selectedCycle = b.dataset.cyc;
      $("#acctCycleToggle").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      renderPlanCards();
    });
    renderPlanCards();

    $("#billRail").addEventListener("change", () => {
      const isCard = $("#billRail").value === "paystack_card" || $("#billRail").value === "pesapal_card";
      const lbl = $("#billPhoneLbl");
      if (lbl) lbl.textContent = isCard ? "Contact Mobile (optional)" : "M-Pesa Number";
    });

    async function verifyCardInvoiceById(invId, showPendingToast) {
      try {
        const res = await api("/api/billing/verify-card", { method: "POST", body: { invoiceId: invId } });
        if (res && (res.upgraded || res.status === "paid")) {
          meInfo = await api("/api/me").catch(() => meInfo);
          toast("🎉 Card payment verified! Upgraded to " + String(res.planTier || "PAID").toUpperCase());
          render();
          return true;
        }
        if (showPendingToast) {
          toast("Card payment is still pending confirmation (" + (res.reason || res.status || "pending") + ").");
        }
      } catch (err) {
        if (showPendingToast) toast(err.message, true);
      }
      return false;
    }

    async function loadInvoices() {
      const box = $("#billInvBox");
      if (!box) return null;
      try {
        const { invoices } = await api("/api/billing/invoices");
        if (!invoices.length) {
          box.textContent = "No subscription invoices yet — your 14-day free trial is active.";
          return invoices;
        }
        box.innerHTML =
          '<div class="table-wrap"><table><tr><th>Account Ref</th><th>Plan</th><th>Amount</th><th>Payment Receipt</th><th>Status</th></tr>' +
          invoices.map((inv) => {
            const stStyle = inv.status === "paid" ? "color:#1E8E5A;font-weight:800" : (inv.status === "underpaid" || inv.status === "failed" ? "color:#BE123C;font-weight:700" : "color:#7A5200;font-weight:700");
            const isCardPending = inv.status === "pending" && (inv.rail === "paystack_card" || inv.rail === "pesapal_card");
            const verifyBtn = isCardPending
              ? ' <button type="button" class="btn small" data-ver-card="' + esc(inv.id) + '" style="padding:3px 8px;font-size:11px;margin-left:6px">Verify Card</button>'
              : "";
            return "<tr><td><code>" + esc(inv.account_ref) + "</code></td>" +
              "<td><b>" + esc(inv.target_plan.toUpperCase()) + '</b> <span class="muted">(' + esc(inv.billing_cycle) + ")</span></td>" +
              "<td>KSh " + fmtNum(inv.expected_amount_kes) + "</td>" +
              "<td>" + esc(inv.provider_receipt || "—") + "</td>" +
              '<td style="' + stStyle + '">' + esc(inv.status.toUpperCase()) + verifyBtn + "</td></tr>";
          }).join("") + "</table></div>";
        return invoices;
      } catch {
        box.textContent = "Could not load invoices.";
        return null;
      }
    }

    $("#billInvBox").addEventListener("click", (e) => {
      const b = e.target.closest("[data-ver-card]");
      if (b) verifyCardInvoiceById(b.dataset.verCard, true);
    });

    $("#saasBillF").onsubmit = async (e) => {
      e.preventDefault();
      $("#billSubmitBtn").disabled = true;
      $("#billErr").textContent = "";
      try {
        const chosenRail = $("#billRail").value;
        const isCard = chosenRail === "paystack_card" || chosenRail === "pesapal_card";
        const r = await api("/api/billing/checkout", {
          method: "POST",
          body: {
            planTier: selectedPlan,
            billingCycle: selectedCycle,
            rail: chosenRail,
            phone: $("#billPhone").value.trim(),
          },
        });
        const notice = $("#billLiveNotice");
        notice.hidden = false;
        notice.textContent = r.instructions + (r.redirectUrl ? " (Waiting for Pay-First card verification…)" : " (Waiting for Pay-First M-Pesa confirmation…)");
        if (r.redirectUrl) window.open(r.redirectUrl, "_blank", "noopener");
        await loadInvoices();

        let polls = 0;
        const pollTimer = setInterval(async () => {
          polls++;
          if (polls > 30 || tab !== "account") { clearInterval(pollTimer); return; }
          if (isCard && r.redirectUrl) {
            const done = await verifyCardInvoiceById(r.invoiceId, false);
            if (done) { clearInterval(pollTimer); return; }
          }
          const list = await loadInvoices();
          const hit = (list || []).find((x) => x.id === r.invoiceId);
          if (hit && hit.status === "paid") {
            clearInterval(pollTimer);
            meInfo = await api("/api/me").catch(() => meInfo);
            toast("🎉 Payment verified! Upgraded to " + hit.target_plan.toUpperCase());
            render();
          }
        }, 4000);
      } catch (err) {
        $("#billErr").textContent = err.message;
      } finally {
        const b = $("#billSubmitBtn");
        if (b) b.disabled = false;
      }
    };

    const retQs = new URLSearchParams(location.search);
    const retCardInv = retQs.get("card_invoice");
    if (retCardInv) {
      try { history.replaceState(null, "", "/dashboard"); } catch {}
      verifyCardInvoiceById(retCardInv, true).then((upgraded) => { if (!upgraded) loadInvoices(); });
    } else {
      loadInvoices();
    }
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
        fetch("/api/card/" + encodeURIComponent(saved) + "/table-checkin", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tableLabel }),
          credentials: "same-origin",
          keepalive: true,
        }).catch(() => {});
      } catch {}
    }
    location.replace(cardDest(saved));
    return;
  }

  let program = null;
  try {
    const preEl = document.getElementById("kadi-preload");
    if (preEl && preEl.textContent) {
      const pre = JSON.parse(preEl.textContent);
      if (pre && pre.program && pre.program.slug === slug) program = pre.program;
    }
  } catch {}
  if (!program) {
    try {
      program = (await api("/api/public/" + encodeURIComponent(slug))).program;
      try { localStorage.setItem("kadi:pub:" + slug, JSON.stringify({ program, at: Date.now() })); } catch {}
    } catch {
      try {
        const cached = JSON.parse(localStorage.getItem("kadi:pub:" + slug) || "null");
        if (cached && cached.program && cached.program.slug === slug) program = cached.program;
      } catch {}
      if (!program) { $("#missing").hidden = false; return; }
    }
  } else {
    try { localStorage.setItem("kadi:pub:" + slug, JSON.stringify({ program, at: Date.now() })); } catch {}
  }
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
  let last = "", slug = "", name = "", curProg = null, activeCustomer = null, activeTotpStep = -1, deferred = null, vapidKey = "";

  function b64UrlToUint8(b64) {
    const clean = String(b64 || "").replace(/-/g, "+").replace(/_/g, "/");
    const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
    const raw = atob(clean + pad);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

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

  $("#btnAppleWallet").onclick = async () => {
    try {
      const w = await api("/api/card/" + encodeURIComponent(token) + "/wallet");
      if (w.applePkpassSignedReady && w.applePassDescriptorUrl) {
        location.href = w.applePassDescriptorUrl;
        return;
      }
    } catch {}
    $("#iosHint").hidden = false;
    toast("iPhone: tap Safari Share → Add to Home Screen for 1-tap Wallet pass access");
  };

  $("#btnPush").onclick = async () => {
    const pushBtn = $("#btnPush");
    pushBtn.disabled = true;
    try {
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
      if (!("Notification" in window)) {
        toast("Nearby check completed");
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        toast("Enable notifications in browser settings for lock-screen perks", true);
        return;
      }
      if ("serviceWorker" in navigator && "PushManager" in window) {
        if (!vapidKey && slug) {
          try {
            const pub = await api("/api/public/" + encodeURIComponent(slug));
            if (pub && pub.vapidPublicKey) vapidKey = pub.vapidPublicKey;
          } catch {}
        }
        const reg = await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (!sub && vapidKey) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: b64UrlToUint8(vapidKey),
          });
        }
        if (sub) {
          const subJson = sub.toJSON();
          if (subJson && subJson.endpoint && subJson.keys && subJson.keys.p256dh && subJson.keys.auth) {
            await api("/api/card/" + encodeURIComponent(token) + "/push-subscribe", {
              method: "POST",
              body: {
                endpoint: subJson.endpoint,
                p256dh: subJson.keys.p256dh,
                auth: subJson.keys.auth,
              },
            });
            pushBtn.textContent = "Perks Active";
          }
        }
      }
      toast("🔔 Lock-screen & nearby reward alerts enabled!");
    } catch (err) {
      toast((err && err.message) || "Could not finish enabling push alerts", true);
    } finally {
      pushBtn.disabled = false;
    }
  };

  $("#share").onclick = async () => {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: (name || "My") + " loyalty card", url });
      else { await navigator.clipboard.writeText(url); toast("Card link copied"); }
    } catch {}
  };

  const muteBtn = $("#btnMuteAlerts");
  if (muteBtn) {
    muteBtn.onclick = async () => {
      const nextMute = !(activeCustomer && activeCustomer.marketing_opt_out);
      muteBtn.disabled = true;
      try {
        const r = await api("/api/card/" + encodeURIComponent(token) + "/alerts-pref", {
          method: "POST",
          body: { muteAlerts: nextMute },
        });
        if (activeCustomer) activeCustomer.marketing_opt_out = r.marketingOptOut;
        muteBtn.textContent = r.marketingOptOut ? "🔔 Resume Expiry Alerts" : "🔕 Mute Expiry Alerts";
        toast(r.marketingOptOut ? "🔕 Expiry alerts muted under KDPA" : "🔔 Expiry alerts re-enabled");
      } catch (err) {
        toast(err.message || "Could not update alert preference", true);
      } finally {
        muteBtn.disabled = false;
      }
    };
  }

  const rotBtn = $("#btnRotateKey");
  if (rotBtn) {
    rotBtn.onclick = async () => {
      if (!confirm("Reset your pass security key? Any old screenshots or open sessions on other devices will stop working immediately.")) return;
      rotBtn.disabled = true;
      try {
        const r = await api("/api/card/" + encodeURIComponent(token) + "/rotate-key", { method: "POST", body: {} });
        if (r.customer && curProg) {
          activeCustomer = r.customer;
          activeTotpStep = -1;
          last = "";
          try { localStorage.setItem("kadi:card:" + token, JSON.stringify({ program: curProg, customer: r.customer, at: Date.now() })); } catch {}
          draw(curProg, r.customer, [], null);
          await refreshOfflineTotpIfNeeded(true);
        }
        toast("✓ Security key rotated (v" + r.qrSecretVersion + ") — old screenshots invalidated");
      } catch (err) {
        toast(err.message || "Reconnect to rotate security key", true);
      } finally {
        rotBtn.disabled = false;
      }
    };
  }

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
    const summaryEl = $("#buySummary");
    const billFields = $("#billFields");
    const isPassPurchase = ["prepaid", "membership", "multivisit"].includes(p.kind);
    const hasConfiguredBillRail = Boolean(p.auto_stamp_ready || p.stripe_enabled || p.pesapal_enabled);
    const isBillAutoStamp = ["stamp", "points", "tier"].includes(p.kind) && Boolean(p.auto_stamp_enabled ?? true) && hasConfiguredBillRail;

    if (!isPassPurchase && !isBillAutoStamp) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    billFields.hidden = !isBillAutoStamp;

    let pKind = "bill_auto_stamp";
    let minSpend = 1;

    if (isPassPurchase) {
      box.open = true;
      const kindMap = { prepaid: "prepaid_topup", membership: "membership", multivisit: "multivisit_pass" };
      pKind = kindMap[p.kind];
      $("#buyBtn").textContent = "Continue to Payment";
      if (p.kind === "prepaid") {
        const bonus = Math.round((p.prepaid_topup_price * (p.prepaid_bonus_pct || 0)) / 100);
        if (summaryEl) summaryEl.textContent = "Top Up Prepaid Wallet (" + p.currency + p.prepaid_topup_price + ")";
        $("#buyTitle").textContent = "Top Up Prepaid Wallet (" + p.currency + p.prepaid_topup_price + ")";
        $("#buyDesc").textContent = "Receive " + p.currency + (p.prepaid_topup_price + bonus) + " card credit (0% commission).";
      } else if (p.kind === "membership") {
        if (summaryEl) summaryEl.textContent = "Activate " + p.membership_days + "-Day VIP Membership";
        $("#buyTitle").textContent = "Activate " + p.membership_days + "-Day VIP Membership (" + p.currency + p.membership_price + ")";
        $("#buyDesc").textContent = "Unlocks: " + p.reward;
      } else {
        if (summaryEl) summaryEl.textContent = "Buy " + p.pass_visits + "-Visit Pass";
        $("#buyTitle").textContent = "Buy " + p.pass_visits + "-Visit Pass (" + p.currency + p.pass_price + ")";
        $("#buyDesc").textContent = p.reward;
      }
    } else {
      if (!box.dataset.userToggled) {
        box.open = Boolean(pending && pending.length);
        box.dataset.userToggled = "1";
      }
      minSpend = p.kind === "stamp" ? Math.max(1, p.stamp_min_spend || 1) : Math.max(1, p.spend_per_point || 1);
      if (summaryEl) summaryEl.textContent = "Optional: Pay Bill from This Card (Not Required for Auto-Stamp)";
      $("#buyTitle").textContent = p.kind === "stamp" ? "Optional: Pay Bill from Your Phone" : "Optional: Pay Bill & Earn Points";
      const tillHint = p.mpesa_till
        ? "Already paying via M-Pesa Till/Paybill " + p.mpesa_till + "? Skip this form — your stamp ticks automatically when you pay from your registered number."
        : "Already paying normally at the counter? Skip this form — your stamp ticks automatically once your payment settles.";
      $("#buyDesc").textContent = tillHint;
      $("#billAmtLbl").textContent = "Bill Amount (" + p.currency + ")";
      $("#billAmt").min = String(minSpend);
      $("#billAmt").placeholder = "Min " + p.currency + minSpend;
      if (!$("#billTable").dataset.init) {
        $("#billTable").value = urlTable || customer.active_table || "";
        $("#billTable").dataset.init = "1";
      }
      $("#buyBtn").textContent = "Send Payment Prompt";
    }

    if (pending && pending.length) {
      $("#buyStatus").textContent = "⏳ Waiting for payment confirmation (" + pending[0].id + ", " + p.currency + pending[0].expected_amount + ") — stamp ticks automatically once settled.";
    } else if (!$("#buyStatus").dataset.manual) {
      $("#buyStatus").textContent = "";
    }

    const buyPhoneEl = $("#buyPhone");
    const buyPhoneWrap = $("#buyPhoneWrap");
    const buyConfirmBox = $("#buyConfirmBox");
    if (buyPhoneEl && !buyPhoneEl.dataset.init) {
      buyPhoneEl.value = customer.phone || "";
      buyPhoneEl.dataset.init = "1";
    }
    const syncPhoneWrap = () => {
      if (!buyPhoneWrap) return;
      const rVal = $("#buyRail").value;
      buyPhoneWrap.hidden = !["mpesa_stk", "mpesa_paybill", "airtel_money"].includes(rVal);
      if (buyConfirmBox) buyConfirmBox.hidden = true;
      $("#buyBtn").hidden = false;
    };
    $("#buyRail").onchange = syncPhoneWrap;
    syncPhoneWrap();

    if ($("#buyEditPhoneBtn")) {
      $("#buyEditPhoneBtn").onclick = () => {
        if (buyConfirmBox) buyConfirmBox.hidden = true;
        $("#buyBtn").hidden = false;
        if (buyPhoneEl) { buyPhoneEl.focus(); buyPhoneEl.select(); }
      };
    }

    const executeConfirmedCheckout = async (body) => {
      const triggerBtn = $("#buyConfirmBtn") || $("#buyBtn");
      triggerBtn.disabled = true;
      $("#buyBtn").disabled = true;
      try {
        const r = await api("/api/card/" + encodeURIComponent(token) + "/checkout", {
          method: "POST",
          body,
        });
        if (buyConfirmBox) buyConfirmBox.hidden = true;
        $("#buyBtn").hidden = false;
        $("#buyStatus").dataset.manual = "1";
        $("#buyStatus").textContent = "Checkout " + r.checkoutId + " started (" + r.currency + r.expectedAmount + "). " +
          (r.mpesaTill && r.rail === "mpesa_stk" ? "Pay M-Pesa Till/Paybill " + r.mpesaTill + " from " + (body.payerPhone || "your confirmed number") + " — stamp auto-ticks immediately! " : "") +
          r.payFirstNotice;
        if (r.redirectUrl) window.open(r.redirectUrl, "_blank", "noopener");
      } catch (err) { toast(err.message, true); }
      triggerBtn.disabled = false;
      $("#buyBtn").disabled = false;
    };

    $("#buyBtn").onclick = async () => {
      const railVal = $("#buyRail").value;
      const needsPhoneConfirm = ["mpesa_stk", "mpesa_paybill", "airtel_money"].includes(railVal);
      const body = { purchaseKind: pKind, rail: railVal };
      let previewAmt = p.kind === "prepaid" ? p.prepaid_topup_price : p.kind === "membership" ? p.membership_price : p.pass_price;
      if (isBillAutoStamp) {
        const amt = Math.round(+$("#billAmt").value);
        if (!(amt >= minSpend)) {
          toast("Enter a bill amount of at least " + p.currency + minSpend, true);
          return;
        }
        body.billAmount = amt;
        body.tableLabel = $("#billTable").value;
        previewAmt = amt;
      }
      if (needsPhoneConfirm && buyPhoneEl && buyConfirmBox) {
        const chosenPhone = (buyPhoneEl.value || "").trim();
        if (chosenPhone.replace(/[^0-9]/g, "").length < 9) {
          toast("Enter the M-Pesa number to pay with (e.g. 0712 345 678)", true);
          buyPhoneEl.focus();
          return;
        }
        body.payerPhone = chosenPhone;
        $("#buyConfirmText").textContent = "Confirm payment of " + p.currency + previewAmt + " using number " + chosenPhone + "?";
        $("#buyBtn").hidden = true;
        buyConfirmBox.hidden = false;
        $("#buyConfirmBtn").onclick = () => executeConfirmedCheckout(body);
        return;
      }
      await executeConfirmedCheckout(body);
    };
  }

  async function refreshOfflineTotpIfNeeded(force) {
    if (!activeCustomer || !curProg) return;
    const hasRedeemable = Boolean(
      activeCustomer.has_redeemable_value ||
      (activeCustomer.rewards_available > 0) ||
      ((activeCustomer.prepaid_balance || 0) > 0) ||
      ((activeCustomer.pass_remaining || 0) > 0) ||
      ((curProg.kind === "points" || curProg.kind === "tier") && (activeCustomer.points || 0) > 0)
    );
    if (!hasRedeemable || !activeCustomer.totp_seed_hex) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const step = Math.floor(nowSec / 120);
    if (!force && step === activeTotpStep && activeCustomer.single_use_qr) return;
    try {
      const totp8 = await generateTotp8Browser(activeCustomer.totp_seed_hex, step);
      activeTotpStep = step;
      const fmt = totp8.slice(0, 4) + "-" + totp8.slice(4);
      const qrVal = "KADI1:" + String(activeCustomer.code || "").toUpperCase() + ":" + totp8;
      activeCustomer.single_use_qr = qrVal;
      activeCustomer.totp_display_code = fmt;
      activeCustomer.has_redeemable_value = true;
      const qrEl = $("#liveTotpQrBox");
      const digEl = $("#liveTotpDigits");
      if (qrEl && digEl) {
        qrEl.innerHTML = qrSvg(qrVal, 4, "M");
        digEl.textContent = fmt;
      } else {
        last = "";
        $("#pass").innerHTML = renderPass(curProg, activeCustomer);
      }
    } catch {}
  }

  function tickLiveAntiSpoofClock() {
    const clockEl = $("#liveEatClock");
    if (clockEl) clockEl.textContent = formatNairobiEatTime();
    const nowSec = Math.floor(Date.now() / 1000);
    const remSec = 120 - (nowSec % 120);
    const remEl = $("#liveTotpRem");
    if (remEl) remEl.textContent = remSec + "s";
    const arcEl = $("#totpRingArc");
    if (arcEl) arcEl.style.strokeDashoffset = ((1 - remSec / 120) * 100).toFixed(2);
    const step = Math.floor(nowSec / 120);
    if (step !== activeTotpStep) {
      refreshOfflineTotpIfNeeded(false);
    }
  }

  function draw(program, customer, pending, offlineAt) {
    curProg = program; activeCustomer = customer; slug = program.slug; name = program.name;
    const activeTbl = urlTable || customer.active_table || "";
    const tb = $("#tableBanner");
    if (activeTbl) {
      tb.hidden = false;
      tb.textContent = "📍 Checked in at Table " + activeTbl;
    } else {
      tb.hidden = true;
    }
    const hasRedeemable = Boolean(
      customer.has_redeemable_value ||
      (customer.rewards_available > 0) ||
      ((customer.prepaid_balance || 0) > 0) ||
      ((customer.pass_remaining || 0) > 0)
    );
    if (hasRedeemable && (customer.totp_display_code || customer.totp_seed_hex)) {
      $("#hint").textContent = "Show this live pass code to staff to claim your reward.";
    } else if (["stamp", "points", "tier"].includes(program.kind) && Boolean(program.auto_stamp_ready)) {
      $("#hint").textContent = program.mpesa_till
        ? "No form needed — just pay M-Pesa Till " + program.mpesa_till + " with your registered number and stamps tick automatically."
        : "No form needed — stamps tick automatically when you pay with your registered M-Pesa number.";
    } else if (["stamp", "points", "tier"].includes(program.kind)) {
      $("#hint").textContent = "Show your Member ID (" + customer.code + ") to staff at checkout to earn stamps.";
    } else {
      $("#hint").textContent = "Your redemption QR appears automatically once a reward is ready.";
    }
    $("#btnReview").href = "/review/" + encodeURIComponent(program.slug) + "?code=" + encodeURIComponent(customer.code);
    const mb = $("#btnMuteAlerts");
    if (mb) mb.textContent = customer.marketing_opt_out ? "Resume Expiry Alerts" : "Mute Expiry Alerts";
    const banner = offlineAt
      ? '<div class="offline-note">Offline: showing saved card from ' + esc(new Date(offlineAt).toLocaleTimeString()) + ". 2-minute rotating pass continues working offline!</div>"
      : "";
    const html = banner + renderPass(program, customer);
    if (html !== last) {
      $("#pass").innerHTML = html;
      last = html;
      const cardEl = $("#pass .pass");
      if (cardEl && typeof bindKadi3DTilt === "function") {
        cardEl.classList.add("is-3d");
        bindKadi3DTilt(cardEl, cardEl, { maxTilt: 6, restRx: 0, restRy: 0 });
      }
    }
    document.title = program.name + " · Wallet Card";
    $("#theme").content = program.c1;
    document.body.style.background = program.c1 + "18";
    $("#extras").hidden = false;
    $("#err").textContent = "";
    setupPurchaseBox(program, customer, pending);
    refreshOfflineTotpIfNeeded(false);
  }

  async function load() {
    try {
      const { program, customer, pendingCheckouts, vapidPublicKey } = await api("/api/card/" + encodeURIComponent(token));
      if (vapidPublicKey) vapidKey = vapidPublicKey;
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
        if (slug) localStorage.removeItem("kadi:" + slug);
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
  try {
    const instant = JSON.parse(localStorage.getItem("kadi:card:" + token) || "null");
    if (instant && instant.program && instant.customer) {
      draw(instant.program, instant.customer, [], navigator.onLine ? null : instant.at);
    }
  } catch {}
  load();
  setInterval(tickLiveAntiSpoofClock, 1000);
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
    const hasGoogle = Boolean(prog.google_review_url);
    const hasTrip = Boolean(prog.tripadvisor_url);
    $("#revPlatWrap").hidden = !(hasGoogle && hasTrip);

    const direct = $("#revPublicDirect");
    if (direct) {
      const links = [];
      if (hasGoogle) links.push('<a class="btn small" href="' + esc(prog.google_review_url) + '" target="_blank" rel="noopener">Post Public Review on Google →</a>');
      if (hasTrip) links.push('<a class="btn small" href="' + esc(prog.tripadvisor_url) + '" target="_blank" rel="noopener">Post Public Review on TripAdvisor →</a>');
      if (links.length) {
        direct.hidden = false;
        direct.innerHTML = '<div style="display:flex;gap:8px;flex-wrap:wrap">' + links.join("") + "</div>";
      } else {
        direct.hidden = true;
        direct.innerHTML = "";
      }
    }

    $("#revRouteNote").className = happy ? "netbar ok" : "offline-note";
    $("#revRouteNote").style.maxWidth = "none";
    $("#revRouteNote").textContent = happy
      ? "🌟 Thanks for rating your visit! Share a quick note below or post a public review directly above."
      : "💬 Sorry we missed the mark — send a private note below so our manager can follow up, or post publicly anytime using the link above.";
    $("#revSubmit").textContent = happy ? "Submit Feedback" : "Send Note to Manager";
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
      const pubUrl = r.publicReviewUrl || r.redirectUrl;
      const pubName = (r.publicPlatform || r.routedTo) === "tripadvisor" ? "TripAdvisor" : "Google";
      done.innerHTML = "<h3>" + esc(r.message) + "</h3>" +
        (r.bonusAwarded ? '<p class="badge-pill" style="margin:8px 0">🎁 +' + r.bonusAwarded + " thank-you points added to your card!</p>" : "") +
        (r.mode === "private_recovery" ? '<p class="muted">Our manager has been alerted and will follow up shortly.</p>' : "") +
        (pubUrl ? '<p style="margin-top:12px"><a class="btn brand" href="' + esc(pubUrl) + '" target="_blank" rel="noopener">Post Your Review on ' + pubName + " →</a></p>" : "");
    } catch (err) {
      $("#revErr").textContent = err.message;
      $("#revSubmit").disabled = false;
    }
  };
})();`;

export const KADI_STAFF_JS = `(() => {
  const staffHostMode = (location.hostname || "").toLowerCase().startsWith("staff.") || (location.hostname || "").toLowerCase().startsWith("kadi-staff.");
  const pathParts = location.pathname.split("/").filter(Boolean);
  const urlSlug = (staffHostMode ? (pathParts[0] === "staff" ? pathParts[1] : pathParts[0]) : pathParts[1] || "").trim().toLowerCase();
  let slug = urlSlug || (localStorage.getItem("kadi:last_staff_slug") || "").trim().toLowerCase();
  const keyProg = () => "kadi:staffprog:" + (slug || "default");
  const keyWho = () => "kadi:staffwho:" + (slug || "default");
  const keyQueue = () => "kadi:queue:" + (slug || "default");
  const keyFailed = () => "kadi:failed:" + (slug || "default");
  let program = null, staffWho = null, current = null, stream = null, scanning = false, forceNext = false, syncing = false, deferredInstall = null;

  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast("Storage full", true); } };
  const norm = (c) => String(c || "").toUpperCase().replace(/^KADI:/, "").replace(/[^A-Z0-9]/g, "");

  function syncManifestLink(s) {
    const mf = $("#staffManifest");
    if (mf && s) mf.href = "/staff/" + encodeURIComponent(s) + "/manifest.webmanifest";
  }
  if (urlSlug) {
    $("#slugWrap").hidden = true;
    $("#venueSlug").value = urlSlug;
    $("#venueSlug").required = false;
    syncManifestLink(urlSlug);
  } else if (slug) {
    $("#venueSlug").value = slug;
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e;
  });
  $("#installStaffBtn").onclick = async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      await deferredInstall.userChoice;
      deferredInstall = null;
    } else {
      const h = $("#staffIosHint");
      h.hidden = !h.hidden;
    }
  };
  if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) {
    $("#installStaffBtn").hidden = true;
  }
  if ("NDEFReader" in window) {
    $("#nfcBtn").hidden = false;
  }

  async function boot() {
    try {
      const r = await api("/api/staff/me");
      if (urlSlug && r.program.slug !== urlSlug) {
        throw Object.assign(new Error("Locked to another venue"), { status: 403 });
      }
      slug = r.program.slug;
      localStorage.setItem("kadi:last_staff_slug", slug);
      syncManifestLink(slug);
      program = r.program;
      staffWho = r.staff || { name: "Staff" };
      save(keyProg(), program);
      save(keyWho(), staffWho);
      showMain();
      flush();
      loadRedemptions();
    } catch (e) {
      if (!e.status && slug) {
        program = load(keyProg(), null);
        staffWho = load(keyWho(), { name: "Staff" });
        if (program) { showMain(); return; }
        showLogin("Offline — connect once to unlock with Staff PIN.");
        return;
      }
      showLogin("");
    }
  }

  function showMain() {
    $("#loginF").hidden = true;
    $("#main").hidden = false;
    $("#logout").hidden = false;
    $("#biz").textContent = program.name + " · " + ((staffWho && staffWho.name) || "Staff");
    $("#rewardSummary").textContent = "Perk: " + program.reward;
    document.title = program.name + " · Kadi Staff PWA";
    renderNet();
  }

  function showLogin(msg) {
    $("#loginF").hidden = false;
    $("#main").hidden = true;
    $("#logout").hidden = true;
    $("#loginErr").textContent = msg || "";
    renderNet();
  }

  $("#pin").addEventListener("input", () => {
    const cleaned = $("#pin").value.replace(/[^0-9]/g, "").slice(0, 8);
    if ($("#pin").value !== cleaned) $("#pin").value = cleaned;
    $("#pin").setCustomValidity("");
  });

  $("#loginF").onsubmit = async (e) => {
    e.preventDefault();
    const targetSlug = (urlSlug || $("#venueSlug").value || "").trim().toLowerCase();
    if (!targetSlug) { $("#loginErr").textContent = "Enter your venue code / slug"; return; }
    const cleanPin = ($("#pin").value || "").replace(/[^0-9]/g, "");
    $("#pin").value = cleanPin;
    if (cleanPin.length < 4 || cleanPin.length > 8) {
      $("#loginErr").textContent = "Enter your 4 to 8 digit Staff PIN (numbers 0–9).";
      return;
    }
    try {
      const res = await api("/api/staff/login", { method: "POST", body: { slug: targetSlug, pin: cleanPin } });
      slug = res.program.slug;
      localStorage.setItem("kadi:last_staff_slug", slug);
      syncManifestLink(slug);
      program = res.program;
      staffWho = res.staff || { name: "Staff" };
      save(keyProg(), program);
      save(keyWho(), staffWho);
      $("#pin").value = "";
      showMain();
      flush();
      loadRedemptions();
    } catch (err) {
      $("#loginErr").textContent = err.status ? err.message : "Offline";
    }
  };

  $("#logout").onclick = async () => {
    stopCam();
    try { await api("/api/staff/logout", { method: "POST" }); } catch {}
    location.reload();
  };

  function showVerdict(ok, headline, detail, customer) {
    const box = $("#verdictBox");
    box.innerHTML =
      '<div class="verdict-card' + (ok ? "" : " bad") + '">' +
        '<div style="font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:' + (ok ? "#34D399" : "#FDA4AF") + '">' +
          (ok ? "✓ Single-Scan Verified · Token Burned" : "⛔ Single-Use Security Block") +
        "</div>" +
        '<h3 style="margin:6px 0 4px;font-size:19px">' + esc(headline) + "</h3>" +
        '<p style="margin:0;font-size:14px;opacity:.92">' + esc(detail) + "</p>" +
        (customer
          ? '<div class="kv" style="margin-top:10px"><span>Member</span><b>' + esc(customer.name) + "</b></div>" +
            '<div class="kv"><span>Remaining Unlocked Rewards</span><b>' + customer.rewards_available + "</b></div>" +
            '<div class="kv"><span>Total Redeemed</span><b>' + customer.rewards_redeemed + "</b></div>"
          : "") +
        '<button type="button" class="btn small" id="clearVerdictBtn" style="margin-top:12px;width:100%">Ready for Next Guest</button>' +
      "</div>";
    const cb = $("#clearVerdictBtn");
    if (cb) cb.onclick = () => { box.innerHTML = ""; $("#claimIn").focus(); };
  }

  async function redeemOnce(rawTokenOrCode) {
    stopCam();
    const cleaned = String(rawTokenOrCode || "").trim();
    if (!cleaned) {
      $("#err").textContent = "Enter the 6-character 1-Time Code or use the In-App 1-Scan Reader";
      return;
    }
    $("#err").textContent = "";
    $("#redeemOnceBtn").disabled = true;
    try {
      const r = await api("/api/staff/redeem-once", {
        method: "POST",
        body: { tokenOrCode: cleaned, clientId: "rwd_" + crypto.randomUUID().slice(0, 18) },
      });
      if (navigator.vibrate) navigator.vibrate(120);
      $("#claimIn").value = "";
      showVerdict(true, "Reward Approved: " + r.rewardTitle, r.message, r.customer);
      toast("✓ Single-use reward redeemed!");
      loadRedemptions();
    } catch (err) {
      if (navigator.vibrate) navigator.vibrate([80, 60, 120]);
      showVerdict(false, err.status === 409 ? "Already Scanned or No Reward Ready" : "Verification Rejected", err.message || "Could not verify token", null);
    } finally {
      $("#redeemOnceBtn").disabled = false;
    }
  }

  $("#redeemOnceBtn").onclick = () => redeemOnce($("#claimIn").value);
  $("#claimIn").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); redeemOnce($("#claimIn").value); }
  });

  $("#nfcBtn").onclick = async () => {
    if (!("NDEFReader" in window)) return toast("Web NFC unavailable on this device", true);
    try {
      const ndef = new window.NDEFReader();
      await ndef.scan();
      toast("📡 Hold guest phone/NFC tag near back of staff device…");
      ndef.onreading = (ev) => {
        for (const rec of ev.message.records) {
          try {
            const txt = new TextDecoder().decode(rec.data);
            if (txt) { redeemOnce(txt); break; }
          } catch {}
        }
      };
    } catch {
      toast("NFC permission declined or unsupported", true);
    }
  };

  async function loadRedemptions() {
    if (!program) return;
    try {
      const r = await api("/api/staff/redemptions");
      const box = $("#redemptionsBox");
      if (!r.redemptions || !r.redemptions.length) {
        box.textContent = "No rewards redeemed yet this shift.";
        return;
      }
      box.innerHTML =
        '<div class="table-wrap"><table><tr><th>Guest</th><th>By Staff</th><th>Time</th><th>Status</th><th></th></tr>' +
        r.redemptions.map((x) => {
          const tStr = new Date(x.created_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          const canUndo = !x.undone && (Date.now() / 1000 - x.created_at <= 900);
          const statusBadge = x.undone
            ? '<span class="muted">Undone</span>'
            : (x.type === "redeem_points"
                ? '<span style="color:#34D399;font-weight:700">✓ ' + x.amount + ' pts FIFO</span>'
                : '<span style="color:#34D399;font-weight:700">✓ 1-Scan Burned</span>');
          return "<tr><td><b>" + esc(x.name) + '</b><div class="muted" style="font-size:11px">' + esc(x.code) + "</div></td>" +
            '<td style="font-size:12px">' + esc(x.staff_name || "Master PIN") + "</td>" +
            "<td>" + esc(tStr) + "</td>" +
            "<td>" + statusBadge + "</td>" +
            "<td>" + (canUndo ? '<button type="button" class="btn small" data-undo-code="' + esc(x.code) + '" data-undo-name="' + esc(x.name) + '">Undo</button>' : "") + "</td></tr>";
        }).join("") +
        "</table></div>";
    } catch {}
  }

  $("#refreshRedBtn").onclick = () => loadRedemptions();
  $("#redemptionsBox").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-undo-code]");
    if (!b) return;
    if (!confirm("Undo reward redemption for " + b.dataset.undoName + "?")) return;
    try {
      await api("/api/staff/act", { method: "POST", body: { code: b.dataset.undoCode, action: "undo" } });
      toast("Redemption undone");
      loadRedemptions();
    } catch (err) { toast(err.message, true); }
  });

  function enqueue(code, action, amount) {
    const q = load(keyQueue(), []);
    q.push({ id: crypto.randomUUID(), code, action, amount, at: Date.now() });
    save(keyQueue(), q); forceNext = false; renderNet();
  }
  function renderNet() {
    const n = load(keyQueue(), []).length, failed = load(keyFailed(), []);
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
    if (d) { const f = load(keyFailed(), []); f.splice(+d.dataset.dis, 1); save(keyFailed(), f); renderNet(); }
  });
  async function flush() {
    if (syncing) return;
    const q = load(keyQueue(), []);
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
          if (e.status === 401) { showLogin("Enter PIN to sync queued actions"); break; }
          const f = load(keyFailed(), []); f.push({ code: it.code, reason: e.message }); save(keyFailed(), f);
          q.shift();
        }
        save(keyQueue(), q);
      }
    } finally { save(keyQueue(), q); syncing = false; renderNet(); }
  }
  addEventListener("online", () => { renderNet(); flush(); loadRedemptions(); });
  addEventListener("offline", renderNet);

  async function lookup(raw) {
    $("#err").textContent = "";
    const code = norm(raw);
    if (code.length !== 8) { $("#err").textContent = "Enter 8-character Member ID"; return; }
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
      controls = '<div class="actions"><button type="button" class="btn brand" data-a="stamp" data-n="1">+1 Cash Stamp</button><button type="button" class="btn" data-a="stamp" data-n="2">+2 Stamps</button></div>';
    } else if (["stamp", "points", "tier"].includes(p.kind)) {
      controls = '<label for="amt">Cash Bill Amount (' + esc(p.currency) + ')</label><input id="amt" type="number" inputmode="numeric" min="1" placeholder="e.g. 500"><div class="actions" style="grid-template-columns:1fr"><button type="button" class="btn brand" data-a="bill">' + (p.kind === "stamp" ? "Record Cash Spend & Stamp" : "Add Points") + "</button></div>";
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
      '<div class="netbar" style="margin-top:10px;background:#162D42;color:#FAF6F0;border-color:#F4B860">Pending ' + esc(pc.purchase_kind) + " (" + esc(pc.currency) + pc.expected_amount + ') <button type="button" class="btn small primary" data-settle="' + esc(pc.id) + '" data-exp="' + pc.expected_amount + '">Confirm Paid at Till</button></div>'
    ).join("");

    const canBurnPointsFifo = (p.kind === "points" || p.kind === "tier") && (c.points || 0) > 0;
    const needsTotpField = p.kind === "prepaid" || p.kind === "multivisit" || (c.rewards_available > 0) || canBurnPointsFifo;
    const totpInputHtml = needsTotpField
      ? '<label for="actTotp">🔒 Guest&#39;s Live 8-Digit 2-Min Pass Code (required to deduct or redeem)</label>' +
        '<input id="actTotp" inputmode="numeric" maxlength="24" autocomplete="off" placeholder="e.g. 4829-1037" style="font:800 16px ui-monospace,Consolas,monospace;letter-spacing:.12em">'
      : "";
    const fifoBurnHtml = canBurnPointsFifo
      ? '<div style="margin-top:10px;padding:10px;border-radius:10px;border:1px solid #24435E;background:#091826">' +
          '<label for="burnPtsAmt" style="margin-top:0">🔥 Burn Points (FIFO Oldest-First · 1 pt = KSh ' + (p.ksh_per_point || 1) + ')</label>' +
          '<div class="row" style="grid-template-columns:1fr auto">' +
            '<input id="burnPtsAmt" type="number" inputmode="numeric" min="1" max="' + (c.points || 1) + '" placeholder="Max ' + (c.points || 0) + ' pts">' +
            '<button type="button" class="btn primary" data-a="redeem_points">Burn FIFO</button>' +
          '</div></div>'
      : "";

    $("#cust").innerHTML = '<div class="staff-card" style="margin-top:12px">' +
      '<h3 style="margin-bottom:4px">' + esc(c.name) + "</h3>" +
      '<div class="kv"><span>Card Status</span><b>' + esc(status) + "</b></div>" +
      '<div class="kv"><span>Visits</span><b>' + c.visits + "</b></div>" +
      totpInputHtml +
      (c.rewards_available > 0 ? '<div class="unlocked" style="background:rgba(42,182,115,.18);color:#FAF6F0;border:1px solid #2AB673;border-radius:10px;padding:10px;margin:12px 0 0;font-weight:700">🎁 ' + c.rewards_available + " ready: " + esc(p.reward) + '<button type="button" class="btn primary" style="width:100%;margin-top:8px" data-a="redeem">Redeem Once Now</button></div>' : "") +
      fifoBurnHtml +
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
    if (action === "redeem" && !confirm("Redeem reward once for " + current.customer.name + "?")) return;
    if (action === "undo" && !confirm("Undo last action for " + current.customer.name + "?")) return;
    const code = current.customer.code;
    const body = { code, action, force: forceNext };
    if (action === "stamp") body.amount = +b.dataset.n;
    if (action === "bill" || action === "prepaid_spend") {
      body.amount = Math.round(+$("#amt").value);
      if (!(body.amount >= 1)) { toast("Enter amount", true); return; }
    }
    if (action === "redeem_points") {
      body.amount = Math.round(+$("#burnPtsAmt").value);
      if (!(body.amount >= 1)) { toast("Enter points to burn", true); return; }
    }
    if (action === "prepaid_spend" || action === "punch_pass" || action === "redeem" || action === "redeem_points") {
      const tIn = $("#actTotp");
      const totpVal = tIn ? tIn.value.trim() : "";
      if (!totpVal) {
        toast("Enter the guest's live 8-digit 2-minute rotating pass code first", true);
        if (tIn) tIn.focus();
        return;
      }
      body.totpCode = totpVal;
    }
    if (current.offline) { enqueue(code, action, body.amount); toast("Queued offline"); current = null; $("#cust").innerHTML = ""; return; }
    b.disabled = true;
    try {
      const r = await api("/api/staff/act", { method: "POST", body });
      current.customer = r.customer; current.tier = r.tier; forceNext = false;
      toast("✓ " + r.message); renderCust(); loadRedemptions();
    } catch (err) {
      if (err.status === 409) forceNext = true;
      toast(err.message || "Connection error", true); b.disabled = false;
    }
  });

  async function startOneScanReader() {
    if (!("BarcodeDetector" in window)) {
      toast("Zero-camera mode active: type the 6-character 1-Time Code shown on the guest card!", false);
      $("#claimIn").focus();
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    } catch {
      toast("Use the 6-character 1-Time Code above — no camera permission required!", false);
      $("#claimIn").focus();
      return;
    }
    const v = $("#cam");
    v.srcObject = stream;
    v.hidden = false;
    await v.play();
    const det = new BarcodeDetector({ formats: ["qr_code"] });
    scanning = true;
    $("#scanOnceBtn").textContent = "Stop Scanner";
    const tick = async () => {
      if (!scanning) return;
      try {
        const found = await det.detect(v);
        if (found.length && found[0].rawValue) {
          const val = String(found[0].rawValue).trim();
          // Immediately halt reader after 1st frame so it NEVER double-scans!
          stopCam();
          if (/^KADI1:/i.test(val) || /^KADI-RWD1:/i.test(val)) {
            await redeemOnce(val);
          } else {
            showVerdict(false, "Not a Live Kadi Redemption Pass", "Only live 2-minute rotating Kadi passes (KADI1) or Staff-Only tokens are accepted here.", null);
          }
          return;
        }
      } catch {}
      if (scanning) setTimeout(tick, 220);
    };
    tick();
  }

  function stopCam() {
    scanning = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    const v = $("#cam");
    if (v) v.hidden = true;
    const sb = $("#scanOnceBtn");
    if (sb) sb.textContent = "Scan QR Code";
  }

  $("#scanOnceBtn").onclick = () => (scanning ? stopCam() : startOneScanReader());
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

  function currentQrUrl() {
    const pubOrigin = (location.hostname || "").toLowerCase().endsWith("7starlabs.com") ? "https://kadi.7starlabs.com" : location.origin;
    if (!prog) return pubOrigin;
    const tbl = $("#tableIn").value.trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
    return pubOrigin + (mode === "join"
      ? ("/j/" + prog.slug + (tbl ? "?table=" + encodeURIComponent(tbl) : ""))
      : ("/review/" + prog.slug));
  }

  function buildPosterOpts(format) {
    const p = prog;
    const tbl = $("#tableIn").value.trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
    return {
      format,
      includeBleed: Boolean($("#bleedToggle") && $("#bleedToggle").checked),
      mode,
      slug: p.slug,
      joinCode: p.join_code || p.slug.toUpperCase().slice(0, 6),
      name: p.name,
      monogram: p.logo_monogram || p.name.slice(0, 2).toUpperCase(),
      reward: p.reward,
      reviewBonus: p.review_bonus_points || 0,
      tableLabel: tbl,
      c1: p.c1,
      c2: p.c2,
      fg: p.fg,
      qrUrl: currentQrUrl(),
    };
  }

  const bA5 = $("#dlA5Pdf");
  if (bA5) bA5.onclick = () => {
    if (!prog || !window.KadiPosterEngine) return;
    window.KadiPosterEngine.downloadVectorPosterPdf(buildPosterOpts("A5"));
    toast("📄 Downloaded Vector A5 PDF");
  };
  const bA4 = $("#dlA4Pdf");
  if (bA4) bA4.onclick = () => {
    if (!prog || !window.KadiPosterEngine) return;
    window.KadiPosterEngine.downloadVectorPosterPdf(buildPosterOpts("A4"));
    toast("📄 Downloaded Vector A4 PDF");
  };
  const bPng = $("#dlWaPng");
  if (bPng) bPng.onclick = () => {
    if (!prog || !window.KadiPosterEngine) return;
    window.KadiPosterEngine.downloadWhatsappStatusPng(buildPosterOpts("A5"));
    toast("📱 Downloaded 1080×1920 WhatsApp Status PNG");
  };

  function draw() {
    if (!prog) return;
    const p = prog;
    const tbl = $("#tableIn").value.trim().replace(/[^a-zA-Z0-9 _#-]/g, "").slice(0, 24);
    const url = currentQrUrl();
    const joinCode = p.join_code || p.slug.toUpperCase().slice(0, 6);
    const headline = mode === "join" ? "Scan QR to Join<br>&amp; Earn KSh Rewards" : "Loved your<br>visit today?";
    const cta = mode === "join" ? "First Scan Joins · M-Pesa Auto-Stamps" : "Scan or Tap · Rate in 15s";
    const sub = mode === "join"
      ? (esc(p.reward) + " · zero app download")
      : "Share a Google review or send private feedback to our manager";
    const tblChip = mode === "join" && tbl
      ? '<div style="display:inline-block;margin-top:3mm;padding:1.5mm 4.5mm;border-radius:99mm;background:rgba(255,255,255,.22);font-weight:900;font-size:4.2mm;letter-spacing:.08em">TABLE ' + esc(tbl.toUpperCase()) + "</div>"
      : "";
    $("#poster").innerHTML = '<div class="poster" style="--c1:' + esc(p.c1) + ";--c2:" + esc(p.c2) + ";--fg:" + esc(p.fg) + '">' +
      '<div style="font-size:5.5mm;font-weight:800;text-transform:uppercase;letter-spacing:.04em">' + esc(p.name) + "</div>" +
      tblChip +
      '<h1 style="margin-top:' + (tblChip ? "10mm" : "15mm") + ';font-size:11.5mm">' + headline + "</h1>" +
      '<div class="qrbig" style="width:76mm;height:76mm;margin:6mm auto 5mm">' + qrSvgWithMonogram(url, p.logo_monogram || p.name, p.c1, p.fg) + "</div>" +
      '<div class="cta" style="font-size:6.2mm">' + cta + "</div>" +
      '<div class="sub" style="font-size:4.1mm">' + sub + "</div>" +
      '<div style="margin-top:6mm;padding:3mm 4mm;border-radius:3mm;background:#FFFDF9;color:#122636;font-size:3.4mm;font-weight:800">' +
        'Camera broken? Visit <b>kadi.7starlabs.com</b> and enter code: <span style="color:#C83E76;letter-spacing:.08em">' + esc(joinCode) + "</span>" +
      "</div>" +
      '<div style="margin-top:3.5mm;font-size:3mm;font-weight:700;opacity:.88">Secured by Kadi Pay-Lock · Get yours free at kadi.7starlabs.com</div></div>';
    document.title = p.name + (tbl && mode === "join" ? " · Table " + tbl : "") + " · " + (mode === "join" ? "Loyalty" : "Review") + " Poster";
  }

  try {
    prog = (await api("/api/public/" + encodeURIComponent(slug))).program;
    draw();
  } catch { $("#poster").textContent = "Programme not found"; }
})();`;
