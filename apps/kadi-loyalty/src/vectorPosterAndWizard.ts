/**
 * Kadi Sprint 2 — 5-Minute Self-Serve Card Builder (/start) &
 * Zero-RAM Client-Side Vector ISO PDF 1.4 (A5 / A4 + 3mm Bleed & Crop Marks) + 1080x1920 PNG Poster Engine
 *
 * Strictly adheres to:
 *  - CSP `script-src 'self'` (zero external CDNs, zero inline `on*=` attributes)
 *  - Zero server RAM (100% browser-rendered vector PDF paths + Level-H 30% ECC QR with center monogram badge)
 *  - Strictly Kenyan Shillings (`KSh`) & zero client brand bleed
 */

export const KADI_VECTOR_POSTER_ENGINE_JS = `window.KadiPosterEngine = (() => {
  const BS = String.fromCharCode(92);
  const NL = String.fromCharCode(10);

  function hexToRgb255(hex) {
    const clean = String(hex || "#214660").replace(/[^0-9a-fA-F]/g, "");
    const full = clean.length === 3
      ? (clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2])
      : (clean.length >= 6 ? clean.slice(0, 6) : "214660");
    return [
      parseInt(full.slice(0, 2), 16) || 0,
      parseInt(full.slice(2, 4), 16) || 0,
      parseInt(full.slice(4, 6), 16) || 0,
    ];
  }

  function srgbLuminance(rgb) {
    const lin = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  }

  function wcagContrastRatio(hexA, hexB) {
    const l1 = srgbLuminance(hexToRgb255(hexA));
    const l2 = srgbLuminance(hexToRgb255(hexB));
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
  }

  function autoContrastFg(bgHex) {
    const vsLight = wcagContrastRatio(bgHex, "#FAF6F0");
    const vsDark = wcagContrastRatio(bgHex, "#122636");
    return vsLight >= vsDark ? "#FAF6F0" : "#122636";
  }

  function rgbToHex(r, g, b) {
    const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return "#" + h(r) + h(g) + h(b);
  }

  function extractDominantHexFromImageData(data) {
    const buckets = {};
    let bestKey = "";
    let bestCount = 0;
    for (let i = 0; i + 3 < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 140) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      // Skip near-white or near-black background pixels so we capture actual brand color
      if (max > 238 && min > 225) continue;
      if (max < 24) continue;
      const qr = Math.round(r / 24) * 24;
      const qg = Math.round(g / 24) * 24;
      const qb = Math.round(b / 24) * 24;
      const key = qr + "," + qg + "," + qb;
      const score = (buckets[key] || 0) + (1 + (max - min) / 128);
      buckets[key] = score;
      if (score > bestCount) {
        bestCount = score;
        bestKey = key;
      }
    }
    if (!bestKey) return "#214660";
    const parts = bestKey.split(",").map(Number);
    return rgbToHex(parts[0], parts[1], parts[2]);
  }

  function pdfCleanAscii(text) {
    const raw = String(text || "")
      .replace(/[·•]/g, "-")
      .replace(/[—–]/g, "-")
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/★/g, "*");
    let out = "";
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i);
      const ch = raw[i];
      if (ch === BS || ch === "(" || ch === ")") {
        out += BS + ch;
      } else if (code >= 32 && code <= 126) {
        out += ch;
      }
    }
    return out;
  }

  function f2(n) {
    return Number(n).toFixed(2);
  }

  function pdfFillRgb(hex) {
    const [r, g, b] = hexToRgb255(hex);
    return f2(r / 255) + " " + f2(g / 255) + " " + f2(b / 255) + " rg";
  }

  function pdfStrokeRgb(hex) {
    const [r, g, b] = hexToRgb255(hex);
    return f2(r / 255) + " " + f2(g / 255) + " " + f2(b / 255) + " RG";
  }

  function pdfCirclePath(cx, cy, r) {
    const k = 0.55228475 * r;
    return [
      f2(cx + r) + " " + f2(cy) + " m",
      f2(cx + r) + " " + f2(cy + k) + " " + f2(cx + k) + " " + f2(cy + r) + " " + f2(cx) + " " + f2(cy + r) + " c",
      f2(cx - k) + " " + f2(cy + r) + " " + f2(cx - r) + " " + f2(cy + k) + " " + f2(cx - r) + " " + f2(cy) + " c",
      f2(cx - r) + " " + f2(cy - k) + " " + f2(cx - k) + " " + f2(cy - r) + " " + f2(cx) + " " + f2(cy - r) + " c",
      f2(cx + k) + " " + f2(cy - r) + " " + f2(cx + r) + " " + f2(cy - k) + " " + f2(cx + r) + " " + f2(cy) + " c",
    ].join(NL);
  }

  function approxTextWidth(str, fontSize, bold) {
    const avg = bold ? 0.56 : 0.51;
    return str.length * fontSize * avg;
  }

  function pdfCenteredText(str, centerX, yPdf, fontSize, bold, colorHex) {
    const safe = pdfCleanAscii(str);
    const rawSafe = String(str || "").replace(/[^ -~]/g, "-");
    const w = approxTextWidth(rawSafe, fontSize, bold);
    const x = Math.max(18, centerX - w / 2);
    return [
      pdfFillRgb(colorHex),
      "BT",
      (bold ? "/F1 " : "/F2 ") + f2(fontSize) + " Tf",
      f2(x) + " " + f2(yPdf) + " Td",
      "(" + safe + ") Tj",
      "ET",
    ].join(NL);
  }

  function wrapLines(text, maxChars) {
    const words = String(text || "").trim().split(/ +/);
    const lines = [];
    let cur = "";
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (!cur) cur = w;
      else if ((cur + " " + w).length <= maxChars) cur += " " + w;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines.slice(0, 2);
  }

  /**
   * Builds a 100% vector ISO PDF 1.4 byte array (Uint8Array) for A5 or A4 print-shop counter posters.
   * Zero server RAM, Error Correction Level H (30% recovery) QR matrix with center circular monogram badge,
   * optional 3mm (8.50pt) bleed & corner crop marks, broken-camera fallback strip, and PLG viral footer.
   */
  function buildVectorPosterPdfBytes(opts) {
    const format = opts.format === "A4" ? "A4" : "A5";
    const trimW = format === "A4" ? 595.28 : 419.53;
    const trimH = format === "A4" ? 841.89 : 595.28;
    const scale = format === "A4" ? 1.414 : 1.0;
    const bleed = opts.includeBleed ? 8.50 : 0;
    const pageW = trimW + bleed * 2;
    const pageH = trimH + bleed * 2;
    const cx = pageW / 2;

    const c1 = opts.c1 || "#214660";
    const c2 = opts.c2 || "#E275A0";
    const fg = wcagContrastRatio(c1, opts.fg || "#FAF6F0") >= 4.5 ? (opts.fg || "#FAF6F0") : autoContrastFg(c1);
    const bizName = String(opts.name || "Your Business").toUpperCase().slice(0, 36);
    const joinCode = String(opts.joinCode || opts.slug || "KADI24").toUpperCase().slice(0, 16);
    const monogram = String(opts.monogram || bizName.slice(0, 2) || "K").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "K";
    const qrUrl = String(opts.qrUrl || ("https://kadi.7starlabs.com/j/" + (opts.slug || "join")));
    const tableLabel = String(opts.tableLabel || "").trim();
    const isReview = opts.mode === "review";

    const ops = [];

    // 1. Full-bleed background + decorative accent orb (clipped to trim/bleed box)
    ops.push("q");
    ops.push("0 0 " + f2(pageW) + " " + f2(pageH) + " re W n");
    ops.push(pdfFillRgb(c1));
    ops.push("0 0 " + f2(pageW) + " " + f2(pageH) + " re f");
    ops.push(pdfFillRgb(c2));
    ops.push(pdfCirclePath(pageW - 22 * scale, pageH - 22 * scale, 118 * scale));
    ops.push("f");

    // 2. Venue Header & Optional Table Pill
    const topY = pageH - bleed - 46 * scale;
    ops.push(pdfCenteredText(bizName, cx, topY, 17 * scale, true, fg));

    if (tableLabel && !isReview) {
      const pillW = 128 * scale;
      const pillH = 22 * scale;
      ops.push(pdfFillRgb(c2));
      ops.push(f2(cx - pillW / 2) + " " + f2(topY - 30 * scale) + " " + f2(pillW) + " " + f2(pillH) + " re f");
      ops.push(pdfCenteredText("TABLE " + tableLabel.toUpperCase(), cx, topY - 24 * scale, 11.5 * scale, true, autoContrastFg(c2)));
    }

    // 3. Headline & Reward Value Proposition
    const h1Y = topY - (tableLabel && !isReview ? 68 : 48) * scale;
    const hLine1 = isReview ? "LOVED YOUR VISIT" : "SCAN QR TO JOIN";
    const hLine2 = isReview ? "RATE US IN 15 SECONDS" : "& EARN KSH REWARDS";
    ops.push(pdfCenteredText(hLine1, cx, h1Y, 26 * scale, true, fg));
    ops.push(pdfCenteredText(hLine2, cx, h1Y - 30 * scale, 24 * scale, true, fg));

    const rewardText = isReview
      ? "Share a Google review or send private feedback to our manager"
      : (String(opts.reward || "Unlock VIP loyalty rewards") + " - Zero App Download");
    const rewardLines = wrapLines(rewardText, 44);
    for (let i = 0; i < rewardLines.length; i++) {
      ops.push(pdfCenteredText(rewardLines[i], cx, h1Y - (56 + i * 16) * scale, 12.5 * scale, false, fg));
    }

    // 4. Vector Error-Correction-Level-H QR Matrix + Center Circular Monogram Badge
    const qrBoxSize = 224 * scale;
    const qrPad = 14 * scale;
    const qrBoxX = cx - qrBoxSize / 2;
    const qrBoxY = bleed + 150 * scale;

    ops.push("1.00 1.00 1.00 rg");
    ops.push(f2(qrBoxX) + " " + f2(qrBoxY) + " " + f2(qrBoxSize) + " " + f2(qrBoxSize) + " re f");

    const qr = qrcode(0, "H");
    qr.addData(qrUrl);
    qr.make();
    const count = Math.max(1, qr.getModuleCount());
    const innerSize = qrBoxSize - qrPad * 2;
    const cell = innerSize / count;
    const mid = (count - 1) / 2;
    const clearRadius = count * 0.105; // <= 18% central zone safely recovered by Level H (30%)

    ops.push("0.07 0.15 0.21 rg");
    const qrRects = [];
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        const dr = r - mid;
        const dc = c - mid;
        if (Math.sqrt(dr * dr + dc * dc) <= clearRadius) continue;
        if (qr.isDark(r, c)) {
          const mx = qrBoxX + qrPad + c * cell;
          const my = qrBoxY + qrPad + (count - 1 - r) * cell;
          qrRects.push(f2(mx) + " " + f2(my) + " " + f2(cell + 0.04) + " " + f2(cell + 0.04) + " re");
        }
      }
    }
    if (qrRects.length) {
      ops.push(qrRects.join(NL));
      ops.push("f");
    }

    // Center circular monogram badge (white halo + c1 badge + bold monogram)
    const qCx = cx;
    const qCy = qrBoxY + qrBoxSize / 2;
    const badgeR = innerSize * 0.105;
    ops.push("1.00 1.00 1.00 rg");
    ops.push(pdfCirclePath(qCx, qCy, badgeR + 3.2 * scale));
    ops.push("f");
    ops.push(pdfFillRgb(c1));
    ops.push(pdfCirclePath(qCx, qCy, badgeR));
    ops.push("f");
    ops.push(pdfCenteredText(monogram, qCx, qCy - 5.5 * scale, 15.5 * scale, true, fg));

    // 5. Call to Action below QR
    const ctaLine = isReview
      ? "Post a Public Google / TripAdvisor Review or Message the Manager Privately"
      : "First Scan Joins Once - Every M-Pesa Payment Auto-Ticks Your Stamp";
    ops.push(pdfCenteredText(ctaLine, cx, qrBoxY - 22 * scale, 11.5 * scale, true, fg));

    // 6. Bold Broken-Camera / Feature-Phone Fallback Bottom Band
    const bandX = bleed + 20 * scale;
    const bandW = trimW - 40 * scale;
    const bandH = 44 * scale;
    const bandY = bleed + 46 * scale;
    ops.push("1.00 0.99 0.97 rg");
    ops.push(f2(bandX) + " " + f2(bandY) + " " + f2(bandW) + " " + f2(bandH) + " re f");
    ops.push(
      pdfCenteredText(
        "Camera broken? Visit kadi.7starlabs.com and enter code: " + joinCode,
        cx,
        bandY + 25 * scale,
        10.8 * scale,
        true,
        "#122636"
      )
    );
    ops.push(
      pdfCenteredText(
        "Instant digital pass - No app download - Strictly Kenyan Shillings (KSh)",
        cx,
        bandY + 10 * scale,
        8.8 * scale,
        false,
        "#455B6D"
      )
    );

    // 7. PLG Viral Footer
    ops.push(
      pdfCenteredText(
        "Secured by Kadi Pay-Lock - Get yours free at kadi.7starlabs.com",
        cx,
        bleed + 20 * scale,
        8.8 * scale,
        true,
        fg
      )
    );
    ops.push("Q");

    // 8. Optional 3mm Print-Shop Corner Crop Marks
    if (opts.includeBleed) {
      const m = bleed;
      ops.push("q");
      ops.push("0.60 w");
      ops.push(pdfStrokeRgb("#FFFFFF"));
      const marks = [
        // Bottom-left
        "0 " + f2(m) + " m " + f2(m - 2) + " " + f2(m) + " l S",
        f2(m) + " 0 m " + f2(m) + " " + f2(m - 2) + " l S",
        // Bottom-right
        f2(pageW - m + 2) + " " + f2(m) + " m " + f2(pageW) + " " + f2(m) + " l S",
        f2(pageW - m) + " 0 m " + f2(pageW - m) + " " + f2(m - 2) + " l S",
        // Top-left
        "0 " + f2(pageH - m) + " m " + f2(m - 2) + " " + f2(pageH - m) + " l S",
        f2(m) + " " + f2(pageH - m + 2) + " m " + f2(m) + " " + f2(pageH) + " l S",
        // Top-right
        f2(pageW - m + 2) + " " + f2(pageH - m) + " m " + f2(pageW) + " " + f2(pageH - m) + " l S",
        f2(pageW - m) + " " + f2(pageH - m + 2) + " m " + f2(pageW - m) + " " + f2(pageH) + " l S",
      ];
      ops.push(marks.join(NL));
      ops.push("Q");
    }

    const streamBody = ops.join(NL);
    const trimBoxEntry = opts.includeBleed
      ? " /TrimBox [" + f2(bleed) + " " + f2(bleed) + " " + f2(pageW - bleed) + " " + f2(pageH - bleed) + "]"
      : "";

    const objects = [
      "1 0 obj" + NL + "<< /Type /Catalog /Pages 2 0 R >>" + NL + "endobj",
      "2 0 obj" + NL + "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" + NL + "endobj",
      "3 0 obj" + NL +
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + f2(pageW) + " " + f2(pageH) + "]" + trimBoxEntry +
        " /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>" + NL + "endobj",
      "4 0 obj" + NL + "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>" + NL + "endobj",
      "5 0 obj" + NL + "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" + NL + "endobj",
      "6 0 obj" + NL + "<< /Length " + streamBody.length + " >>" + NL + "stream" + NL + streamBody + NL + "endstream" + NL + "endobj",
    ];

    let pdf = "%PDF-1.4" + NL;
    const offsets = [0];
    for (let i = 0; i < objects.length; i++) {
      offsets.push(pdf.length);
      pdf += objects[i] + NL;
    }
    const xrefOffset = pdf.length;
    pdf += "xref" + NL + "0 " + (objects.length + 1) + NL;
    pdf += "0000000000 65535 f " + NL;
    for (let i = 1; i <= objects.length; i++) {
      pdf += String(offsets[i]).padStart(10, "0") + " 00000 n " + NL;
    }
    pdf += "trailer" + NL + "<< /Size " + (objects.length + 1) + " /Root 1 0 R >>" + NL;
    pdf += "startxref" + NL + xrefOffset + NL + "%%EOF";

    const bytes = new Uint8Array(pdf.length);
    for (let i = 0; i < pdf.length; i++) {
      bytes[i] = pdf.charCodeAt(i) & 127;
    }
    return bytes;
  }

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function downloadVectorPosterPdf(opts) {
    const bytes = buildVectorPosterPdfBytes(opts);
    const slug = String(opts.slug || "kadi-poster").toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    const fmt = opts.format === "A4" ? "a4" : "a5";
    const bleedTag = opts.includeBleed ? "-3mm-bleed" : "";
    triggerBlobDownload(new Blob([bytes], { type: "application/pdf" }), slug + "-" + fmt + "-vector-poster" + bleedTag + ".pdf");
    return bytes.length;
  }

  function downloadWhatsappStatusPng(opts) {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1920;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const c1 = opts.c1 || "#214660";
    const c2 = opts.c2 || "#E275A0";
    const fg = wcagContrastRatio(c1, opts.fg || "#FAF6F0") >= 4.5 ? (opts.fg || "#FAF6F0") : autoContrastFg(c1);
    const bizName = String(opts.name || "Your Business").toUpperCase();
    const joinCode = String(opts.joinCode || opts.slug || "KADI24").toUpperCase();
    const monogram = String(opts.monogram || bizName.slice(0, 2) || "K").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "K";
    const qrUrl = String(opts.qrUrl || ("https://kadi.7starlabs.com/j/" + (opts.slug || "join")));

    ctx.fillStyle = c1;
    ctx.fillRect(0, 0, 1080, 1920);

    ctx.fillStyle = c2;
    ctx.beginPath();
    ctx.arc(980, 120, 340, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.font = "900 44px system-ui, -apple-system, sans-serif";
    ctx.fillText(bizName.slice(0, 28), 540, 175);

    ctx.font = "900 80px system-ui, -apple-system, sans-serif";
    ctx.fillText("SCAN TO JOIN", 540, 315);
    ctx.fillText("& EARN REWARDS", 540, 405);

    ctx.font = "700 34px system-ui, -apple-system, sans-serif";
    ctx.fillText(String(opts.reward || "VIP Loyalty Perks").slice(0, 42), 540, 485);

    // White QR card
    const boxSize = 740;
    const boxX = (1080 - boxSize) / 2;
    const boxY = 560;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(boxX, boxY, boxSize, boxSize);

    const qr = qrcode(0, "H");
    qr.addData(qrUrl);
    qr.make();
    const count = Math.max(1, qr.getModuleCount());
    const pad = 48;
    const inner = boxSize - pad * 2;
    const cell = inner / count;
    const mid = (count - 1) / 2;
    const clearR = count * 0.105;

    ctx.fillStyle = "#122636";
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        const dr = r - mid, dc = c - mid;
        if (Math.sqrt(dr * dr + dc * dc) <= clearR) continue;
        if (qr.isDark(r, c)) {
          ctx.fillRect(boxX + pad + c * cell, boxY + pad + r * cell, Math.ceil(cell), Math.ceil(cell));
        }
      }
    }

    // Center monogram badge
    const qCx = 540, qCy = boxY + boxSize / 2;
    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.arc(qCx, qCy, inner * 0.115, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = c1;
    ctx.beginPath();
    ctx.arc(qCx, qCy, inner * 0.102, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.font = "900 48px system-ui, -apple-system, sans-serif";
    ctx.fillText(monogram, qCx, qCy + 17);

    ctx.fillStyle = fg;
    ctx.font = "800 34px system-ui, -apple-system, sans-serif";
    ctx.fillText("First Scan Joins · M-Pesa Auto-Ticks Stamps", 540, 1390);

    // Fallback strip
    ctx.fillStyle = "#FFFDF9";
    ctx.fillRect(70, 1470, 940, 175);
    ctx.fillStyle = "#122636";
    ctx.font = "800 30px system-ui, -apple-system, sans-serif";
    ctx.fillText("Camera broken? Visit kadi.7starlabs.com", 540, 1538);
    ctx.fillStyle = "#C83E76";
    ctx.font = "900 42px ui-monospace, Consolas, monospace";
    ctx.fillText("ENTER CODE: " + joinCode, 540, 1606);

    ctx.fillStyle = fg;
    ctx.font = "700 26px system-ui, -apple-system, sans-serif";
    ctx.fillText("Secured by Kadi Pay-Lock · Get yours free at kadi.7starlabs.com", 540, 1765);

    const slug = String(opts.slug || "kadi-status").toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    canvas.toBlob((blob) => {
      if (blob) triggerBlobDownload(blob, slug + "-whatsapp-status-1080x1920.png");
    }, "image/png");
  }

  return {
    wcagContrastRatio,
    autoContrastFg,
    extractDominantHexFromImageData,
    buildVectorPosterPdfBytes,
    downloadVectorPosterPdf,
    downloadWhatsappStatusPng,
  };
})();`;

export const KADI_START_HTML = `<!DOCTYPE html>
<html lang="en-KE">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Create Your Loyalty Card · Kadi</title>
<meta name="description" content="Create your Apple Wallet, Google Wallet &amp; Web loyalty card and download a print-ready A5 or A4 counter QR poster in minutes. 14-day free trial.">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Kadi by 7Star Labs">
<meta property="og:url" content="https://kadi.7starlabs.com/start">
<meta property="og:title" content="Create Your Digital Loyalty Card in 5 Minutes · Kadi">
<meta property="og:description" content="Launch an M-Pesa auto-stamping loyalty card for Apple Wallet, Google Wallet &amp; Web. 14-day free trial, 0% commission.">
<meta property="og:image" content="https://kadi.7starlabs.com/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="/style.css?v=46">
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg" type="image/svg+xml"><meta name="theme-color" content="#214660">
</head>
<body>
<header class="nav-header">
  <div class="wrap nav">
    <a class="logo" href="/">Kadi<span>.</span></a>
    <div style="display:flex;gap:8px;align-items:center">
      <span class="badge-pill" id="wizTimer">Step 1 of 4</span>
      <a class="btn small" href="/dashboard">Merchant Studio</a>
    </div>
  </div>
</header>

<main class="wrap" style="padding-bottom:54px">
  <div class="wiz-steps" id="wizStepBar" aria-label="Onboarding steps">
    <div class="wiz-step-pill on" data-ws="1">1. Account</div>
    <div class="wiz-step-pill" data-ws="2">2. Business Type</div>
    <div class="wiz-step-pill" data-ws="3">3. Brand &amp; Reward</div>
    <div class="wiz-step-pill" data-ws="4">4. Print Poster</div>
  </div>

  <div class="dash">
    <div>
      <!-- STEP 1: INSTANT ACCOUNT -->
      <section class="card-box" id="wStep1">
        <span class="badge-pill" id="wTrialBadge" style="margin-bottom:8px">14-Day Free Trial · KSh 0 Today</span>
        <h2>Set up your business</h2>
        <p class="muted" style="margin-top:0">No card required — takes under a minute.</p>

        <div id="wAuthedBanner" class="netbar ok" hidden style="margin-bottom:12px"></div>

        <label for="wBizName">Business Name</label>
        <input id="wBizName" maxlength="48" placeholder="e.g. Westlands Roast &amp; Bakery" required>

        <label for="wPin">Staff PIN <span class="muted" style="font-weight:400">(choose a private 4–8 digit PIN for counter staff)</span></label>
        <input id="wPin" type="text" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" placeholder="Choose 4–8 digits (e.g. 4917)" autocomplete="off" required>

        <div id="wOtpWrap">
          <label for="wPhone">Your Mobile Number</label>
          <div class="row" style="grid-template-columns:1fr auto">
            <input id="wPhone" type="tel" inputmode="tel" placeholder="0712 345 678" autocomplete="tel">
            <button type="button" class="btn primary" id="wSendOtpBtn" style="white-space:nowrap">Send Code</button>
          </div>

          <div id="wOtpVerifyBox" hidden style="margin-top:10px">
            <div id="wOtpNotice" class="netbar ok" style="margin-bottom:8px"></div>
            <label for="wOtp">4-Digit Verification Code</label>
            <input id="wOtp" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="1234" style="font:900 20px ui-monospace,Consolas,monospace;letter-spacing:.25em;text-align:center">
            <button type="button" class="btn brand" id="wVerifyOtpBtn" style="width:100%;margin-top:10px">Continue →</button>
          </div>
          <p style="margin:12px 0 0;font-size:13px"><a href="#" id="wUseEmailLink">Sign up with email &amp; password instead</a></p>
        </div>

        <div id="wEmailWrap" hidden>
          <label for="wEmail">Business Email</label>
          <input id="wEmail" type="email" placeholder="ops@savannahsky.co.ke">
          <label for="wPass">Password</label>
          <input id="wPass" type="password" minlength="8" placeholder="8+ characters">
          <button type="button" class="btn brand" id="wEmailSignupBtn" style="width:100%;margin-top:10px">Create Account →</button>
          <p style="margin:10px 0 0;font-size:13px"><a href="#" id="wUseOtpLink">← Use mobile verification code instead</a></p>
        </div>

        <button type="button" class="btn brand" id="wContinueAuthedBtn" hidden style="width:100%;margin-top:12px">Continue →</button>
        <div class="err" id="wErr1" role="alert"></div>
      </section>

      <!-- STEP 2: INDUSTRY PRESET -->
      <section class="card-box" id="wStep2" hidden>
        <span class="badge-pill" style="margin-bottom:8px">Step 2 of 4</span>
        <h2>Choose a starting template</h2>
        <p class="muted" style="margin-top:0">Pre-filled with proven KSh reward rules. You can adjust everything next.</p>

        <div class="industry-grid" id="wIndustryGrid">
          <button type="button" class="industry-btn on" data-ind="cafe">
            <span>☕</span><b>Café / Eatery</b>
            <small>1 stamp per KSh 450 · 6 stamps = Free Drink</small>
          </button>
          <button type="button" class="industry-btn" data-ind="salon">
            <span>💇</span><b>Salon / Barber</b>
            <small>1 stamp per KSh 1,000 · 5 visits = Free Style</small>
          </button>
          <button type="button" class="industry-btn" data-ind="lounge">
            <span>🥂</span><b>Lounge / Grill</b>
            <small>1 pt per KSh 100 · 150 pts = KSh 1,500 Platter</small>
          </button>
          <button type="button" class="industry-btn" data-ind="carwash">
            <span>🚗</span><b>Car Wash</b>
            <small>1 stamp per KSh 500 · 6 washes = Free Valet</small>
          </button>
          <button type="button" class="industry-btn" data-ind="retail">
            <span>🛍️</span><b>Retail / Pharmacy</b>
            <small>1 pt per KSh 200 · 100 pts = KSh 1,000 Voucher</small>
          </button>
        </div>

        <div style="display:flex;gap:8px;margin-top:14px">
          <button type="button" class="btn" id="wBack1">← Back</button>
          <button type="button" class="btn brand" style="flex:1" id="wToStep3">Customize Card →</button>
        </div>
      </section>

      <!-- STEP 3: BRAND & REWARD -->
      <section class="card-box" id="wStep3" hidden>
        <span class="badge-pill" style="margin-bottom:8px">Step 3 of 4</span>
        <h2>Brand colours &amp; reward</h2>
        <p class="muted" style="margin-top:0">Upload your logo to match your brand colours automatically, or pick colours below.</p>

        <div class="row">
          <div>
            <label for="wLogoFile">Logo <span class="muted" style="font-weight:400">(optional)</span></label>
            <input id="wLogoFile" type="file" accept="image/*">
          </div>
          <div>
            <label for="wMonogram">QR Initials (1–3 letters)</label>
            <input id="wMonogram" maxlength="3" autocapitalize="characters" placeholder="WR" style="font:900 16px ui-monospace,Consolas,monospace;letter-spacing:.12em">
          </div>
        </div>

        <div class="row3">
          <div><label for="wC1">Card Colour</label><input id="wC1" type="color" value="#214660"></div>
          <div><label for="wC2">Accent Colour</label><input id="wC2" type="color" value="#E275A0"></div>
          <div><label for="wFg">Text Colour</label><input id="wFg" type="color" value="#FAF5ED"></div>
        </div>

        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="contrast-pill ok" id="wContrastBadge">✓ Clear &amp; easy to read</span>
          <button type="button" class="btn small" id="wFixContrastBtn" hidden>Auto-Fix Readability</button>
        </div>

        <label for="wTagline">Short Subtitle</label>
        <input id="wTagline" maxlength="80" placeholder="Specialty Coffee &amp; Bakery">

        <label for="wReward">Reward Customers Unlock</label>
        <input id="wReward" maxlength="80" required>

        <div class="row" id="wRuleStamp">
          <div><label for="wStampGoal">Stamps Needed</label><input id="wStampGoal" type="number" min="3" max="20" value="6"></div>
          <div><label for="wStampMin">Min Spend per Stamp (KSh)</label><input id="wStampMin" type="number" min="0" value="450"></div>
        </div>

        <div class="row" id="wRulePoints" hidden>
          <div><label for="wSpendPt">Spend per Point (KSh)</label><input id="wSpendPt" type="number" min="1" value="100"></div>
          <div><label for="wPtGoal">Points for Reward</label><input id="wPtGoal" type="number" min="5" value="150"></div>
        </div>

        <div style="display:flex;gap:8px;margin-top:16px">
          <button type="button" class="btn" id="wBack2">← Back</button>
          <button type="button" class="btn brand" style="flex:1" id="wToStep4">Continue to Poster →</button>
        </div>
      </section>

      <!-- STEP 4: POSTER & GO-LIVE -->
      <section class="card-box" id="wStep4" hidden>
        <span class="badge-pill" style="margin-bottom:8px">Step 4 of 4</span>
        <h2>Publish &amp; download your QR poster</h2>
        <p class="muted" style="margin-top:0">Ready to print on A5 table stands or A4 counter posters, or post to WhatsApp Status.</p>

        <div id="wPublishBox">
          <label for="wTill">M-Pesa Till or Paybill <span class="muted" style="font-weight:400">(optional — can add later)</span></label>
          <input id="wTill" maxlength="32" placeholder="e.g. Till 5123456">
          <div class="err" id="wErr4" role="alert"></div>
          <div style="display:flex;gap:8px;margin-top:12px">
            <button type="button" class="btn" id="wBack3">← Back</button>
            <button type="button" class="btn brand" style="flex:1" id="wPublishBtn">Publish My Card →</button>
          </div>
        </div>

        <div id="wLivePosterBox" hidden>
          <div class="netbar ok" style="margin-bottom:14px">
            <b>Your card is live!</b> Venue Code: <code id="wLiveJoinCode" style="font-size:17px;font-weight:900;letter-spacing:.10em"></code>
            <div style="font-size:12.5px;margin-top:4px"><a id="wLiveJoinUrl" href="#" target="_blank" rel="noopener"></a></div>
          </div>

          <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:14px">
            <div class="qrbox" id="wPosterQrPreview" style="width:140px;height:140px"></div>
            <div style="flex:1;min-width:210px">
              <label style="display:flex;align-items:center;gap:8px;margin-top:0;font-weight:500">
                <input type="checkbox" id="wBleedChk" style="width:auto" checked>
                Include print-shop crop marks
              </label>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">
                <button type="button" class="btn brand" id="wDlA5">Download A5 PDF</button>
                <button type="button" class="btn primary" id="wDlA4">Download A4 PDF</button>
              </div>
              <button type="button" class="btn" id="wDlPng" style="width:100%;margin-top:8px">Download WhatsApp Status PNG</button>
            </div>
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">
            <a class="btn" id="wOpenPosterPage" target="_blank" href="/dashboard">Print Preview</a>
            <a class="btn" id="wOpenStaffPwa" target="_blank" href="/staff">Open Staff App</a>
            <a class="btn brand" style="flex:1" href="/dashboard">Open Merchant Studio →</a>
          </div>
        </div>
      </section>
    </div>

    <aside>
      <div style="position:sticky;top:76px">
        <p class="muted" style="margin:0 0 8px;font-size:12.5px;font-weight:600;text-align:center">Live Card Preview</p>
        <div id="wPassPreview"></div>
      </div>
    </aside>
  </div>
</main>
<script defer src="/qrcode.js?v=43"></script>
<script defer src="/lib.js?v=46"></script>
<script defer src="/poster-engine.js?v=43"></script>
<script defer src="/start.js?v=43"></script>
<script defer src="/support.js?v=43"></script>
</body>
</html>`;

export const KADI_START_JS = `(() => {
  const PRESETS = {
    cafe: {
      industry: "cafe", kind: "stamp", c1: "#214660", c2: "#E275A0", fg: "#FAF5ED",
      tagline: "Specialty Kenyan Coffee & Bakery",
      reward: "Free Barista Cappuccino or Latte",
      stamp_goal: 6, stamp_min_spend: 450, spend_per_point: 100, point_goal: 120,
    },
    salon: {
      industry: "salon", kind: "stamp", c1: "#2D1930", c2: "#F28FB2", fg: "#FFFDF9",
      tagline: "Hair, Nails & Grooming Studio",
      reward: "Free Wash, Treatment & Blow-Dry",
      stamp_goal: 5, stamp_min_spend: 1000, spend_per_point: 100, point_goal: 150,
    },
    lounge: {
      industry: "lounge", kind: "points", c1: "#0F1E2E", c2: "#E5A93C", fg: "#FAF6F0",
      tagline: "Cocktails, Grill & VIP Terrace",
      reward: "KSh 1,500 Signature Grill Platter",
      stamp_goal: 6, stamp_min_spend: 1000, spend_per_point: 100, point_goal: 150,
    },
    carwash: {
      industry: "carwash", kind: "stamp", c1: "#12354A", c2: "#38BDF8", fg: "#F8FAFC",
      tagline: "Express Wash & Executive Detailing",
      reward: "Free Full Interior & Exterior Valet Wash",
      stamp_goal: 6, stamp_min_spend: 500, spend_per_point: 100, point_goal: 120,
    },
    retail: {
      industry: "retail", kind: "points", c1: "#16382C", c2: "#34D399", fg: "#F7FDF9",
      tagline: "Everyday Essentials & Wellness",
      reward: "KSh 1,000 Instant Shopping Voucher",
      stamp_goal: 8, stamp_min_spend: 500, spend_per_point: 200, point_goal: 100,
    },
  };

  let step = 1;
  let authed = false;
  let publishedProg = null;
  const state = {
    name: "Westlands Roast & Bakery",
    staffPin: "",
    logo_monogram: "WR",
    mpesa_till: "",
    ...PRESETS.cafe,
  };

  function deriveMonogram(bizName) {
    const words = String(bizName || "").trim().split(/ +/).filter(Boolean);
    const letters = words.map((w) => w.replace(/[^A-Za-z0-9]/g, "")[0] || "").join("").toUpperCase();
    return (letters || "K").slice(0, 2);
  }

  function setStep(n) {
    step = n;
    for (let i = 1; i <= 4; i++) {
      const sec = $("#wStep" + i);
      if (sec) sec.hidden = i !== n;
    }
    const wt = $("#wizTimer");
    if (wt) wt.textContent = "Step " + n + " of 4";
    $("#wizStepBar").querySelectorAll("[data-ws]").forEach((pill) => {
      const idx = +pill.dataset.ws;
      pill.classList.toggle("on", idx === n);
      pill.classList.toggle("done", idx < n);
    });
    syncPreview();
  }

  function updateContrastUi() {
    if (!window.KadiPosterEngine) return;
    const ratio = window.KadiPosterEngine.wcagContrastRatio(state.c1, state.fg);
    const badge = $("#wContrastBadge");
    const fixBtn = $("#wFixContrastBtn");
    if (!badge) return;
    if (ratio >= 4.5) {
      badge.className = "contrast-pill ok";
      badge.textContent = "✓ Clear & easy to read";
      if (fixBtn) fixBtn.hidden = true;
    } else {
      badge.className = "contrast-pill warn";
      badge.textContent = "Low text contrast";
      if (fixBtn) fixBtn.hidden = false;
    }
  }

  function syncFormFromState() {
    $("#wC1").value = state.c1;
    $("#wC2").value = state.c2;
    $("#wFg").value = state.fg;
    $("#wMonogram").value = state.logo_monogram;
    $("#wTagline").value = state.tagline;
    $("#wReward").value = state.reward;
    $("#wStampGoal").value = state.stamp_goal;
    $("#wStampMin").value = state.stamp_min_spend;
    $("#wSpendPt").value = state.spend_per_point;
    $("#wPtGoal").value = state.point_goal;
    $("#wRuleStamp").hidden = state.kind !== "stamp";
    $("#wRulePoints").hidden = state.kind !== "points";
    updateContrastUi();
  }

  function syncPreview() {
    const sample = {
      name: "Alex Kamau",
      code: "SAMPLE24",
      stamps: Math.max(1, Math.min(4, (state.stamp_goal || 6) - 2)),
      points: Math.floor((state.point_goal || 150) * 0.65),
      lifetime_points: 120,
      rewards_available: 0,
    };
    $("#wPassPreview").innerHTML = renderPass({ ...state, currency: "KSh " }, sample);
    updateContrastUi();
  }

  // Check if merchant already has an active session
  api("/api/me").then((me) => {
    authed = true;
    const b = $("#wAuthedBanner");
    b.hidden = false;
    b.textContent = "✓ Signed in as " + (me.phone || me.email) + " (" + (me.planTier === "trial_paylock" ? "14-Day Free Trial" : me.planTier) + ")";
    $("#wOtpWrap").hidden = true;
    $("#wEmailWrap").hidden = true;
    $("#wContinueAuthedBtn").hidden = false;
  }).catch(() => {});

  $("#wBizName").addEventListener("input", () => {
    const v = $("#wBizName").value.trim();
    if (v) {
      state.name = v;
      state.logo_monogram = deriveMonogram(v);
      $("#wMonogram").value = state.logo_monogram;
      syncPreview();
    }
  });

  $("#wPin").addEventListener("input", () => {
    const clean = $("#wPin").value.replace(/[^0-9]/g, "").slice(0, 8);
    if ($("#wPin").value !== clean) $("#wPin").value = clean;
    state.staffPin = clean;
  });

  function validateStep1Basics() {
    const biz = $("#wBizName").value.trim();
    if (biz.length < 2) {
      $("#wErr1").textContent = "Enter your Business / Venue Name first.";
      $("#wBizName").focus();
      return false;
    }
    const pin = ($("#wPin").value || "").replace(/[^0-9]/g, "");
    if (pin.length < 4 || pin.length > 8) {
      $("#wErr1").textContent = "Choose a private Counter Staff PIN of 4 to 8 numbers (0–9).";
      $("#wPin").focus();
      return false;
    }
    const WEAK_PINS = new Set(["0000", "1111", "1234", "2222", "2580", "4321", "5555", "9999", "000000", "123456"]);
    if (WEAK_PINS.has(pin)) {
      $("#wErr1").textContent = "Please choose a private Staff PIN — avoid common defaults like 1234 or 2580.";
      $("#wPin").focus();
      return false;
    }
    state.name = biz;
    state.staffPin = pin;
    state.logo_monogram = deriveMonogram(biz);
    $("#wErr1").textContent = "";
    return true;
  }

  $("#wContinueAuthedBtn").onclick = () => {
    if (!validateStep1Basics()) return;
    syncFormFromState();
    setStep(2);
  };

  $("#wUseEmailLink").onclick = (e) => {
    e.preventDefault();
    $("#wOtpWrap").hidden = true;
    $("#wEmailWrap").hidden = false;
    $("#wErr1").textContent = "";
  };
  $("#wUseOtpLink").onclick = (e) => {
    e.preventDefault();
    $("#wEmailWrap").hidden = true;
    $("#wOtpWrap").hidden = false;
    $("#wErr1").textContent = "";
  };

  $("#wSendOtpBtn").onclick = async () => {
    if (!validateStep1Basics()) return;
    const phone = $("#wPhone").value.trim();
    if (phone.replace(/[^0-9]/g, "").length < 9) {
      $("#wErr1").textContent = "Enter a valid Kenyan mobile number (e.g. 0712 345 678).";
      return;
    }
    $("#wSendOtpBtn").disabled = true;
    $("#wErr1").textContent = "";
    try {
      const r = await api("/api/auth/otp/request", {
        method: "POST",
        body: { phone, businessName: state.name },
      });
      $("#wOtpVerifyBox").hidden = false;
      const notice = $("#wOtpNotice");
      if (r.instantTrialOtp) {
        notice.textContent = "⚡ Instant Trial Verification Code for " + r.phoneE164 + ": " + r.instantTrialOtp + " (pre-filled below)";
        $("#wOtp").value = r.instantTrialOtp;
      } else {
        notice.textContent = "📱 Sent 4-digit WhatsApp verification code to " + r.phoneE164;
        $("#wOtp").focus();
      }
    } catch (err) {
      $("#wErr1").textContent = err.message;
    } finally {
      $("#wSendOtpBtn").disabled = false;
    }
  };

  $("#wVerifyOtpBtn").onclick = async () => {
    if (!validateStep1Basics()) return;
    const otp = ($("#wOtp").value || "").replace(/[^0-9]/g, "");
    if (otp.length !== 4) {
      $("#wErr1").textContent = "Enter the 4-digit verification code.";
      return;
    }
    $("#wVerifyOtpBtn").disabled = true;
    $("#wErr1").textContent = "";
    try {
      await api("/api/auth/otp/verify", {
        method: "POST",
        body: { phone: $("#wPhone").value.trim(), otp, businessName: state.name },
      });
      authed = true;
      toast("✓ Workspace verified — 14-day free trial active!");
      syncFormFromState();
      setStep(2);
    } catch (err) {
      $("#wErr1").textContent = err.message;
    } finally {
      $("#wVerifyOtpBtn").disabled = false;
    }
  };

  $("#wEmailSignupBtn").onclick = async () => {
    if (!validateStep1Basics()) return;
    const email = $("#wEmail").value.trim();
    const password = $("#wPass").value;
    if (!email || password.length < 8) {
      $("#wErr1").textContent = "Enter a valid business email and an 8+ character password.";
      return;
    }
    $("#wEmailSignupBtn").disabled = true;
    $("#wErr1").textContent = "";
    try {
      await api("/api/auth/signup", { method: "POST", body: { email, password } });
      authed = true;
      toast("✓ Account created — 14-day free trial active!");
      syncFormFromState();
      setStep(2);
    } catch (err) {
      $("#wErr1").textContent = err.message;
    } finally {
      $("#wEmailSignupBtn").disabled = false;
    }
  };

  // STEP 2: Industry Preset Picker
  $("#wIndustryGrid").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ind]");
    if (!btn) return;
    const key = btn.dataset.ind;
    const preset = PRESETS[key];
    if (!preset) return;
    Object.assign(state, preset);
    $("#wIndustryGrid").querySelectorAll(".industry-btn").forEach((b) => b.classList.toggle("on", b === btn));
    syncFormFromState();
    syncPreview();
  });

  $("#wBack1").onclick = () => setStep(1);
  $("#wToStep3").onclick = () => { syncFormFromState(); setStep(3); };

  // STEP 3: Brand Studio & Logo Dominant Hex Extraction
  $("#wLogoFile").addEventListener("change", () => {
    const file = $("#wLogoFile").files && $("#wLogoFile").files[0];
    if (!file || !window.KadiPosterEngine) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const cv = document.createElement("canvas");
        cv.width = 48;
        cv.height = 48;
        const cx = cv.getContext("2d");
        if (!cx) return;
        cx.drawImage(img, 0, 0, 48, 48);
        const dominant = window.KadiPosterEngine.extractDominantHexFromImageData(cx.getImageData(0, 0, 48, 48).data);
        state.c1 = dominant;
        state.fg = window.KadiPosterEngine.autoContrastFg(dominant);
        syncFormFromState();
        syncPreview();
        toast("🎨 Extracted dominant brand colour " + dominant);
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });

  $("#wFixContrastBtn").onclick = () => {
    if (!window.KadiPosterEngine) return;
    state.fg = window.KadiPosterEngine.autoContrastFg(state.c1);
    $("#wFg").value = state.fg;
    syncPreview();
  };

  ["wC1", "wC2", "wFg"].forEach((id) => {
    $("#" + id).addEventListener("input", () => {
      state.c1 = $("#wC1").value;
      state.c2 = $("#wC2").value;
      state.fg = $("#wFg").value;
      syncPreview();
    });
  });

  $("#wMonogram").addEventListener("input", () => {
    const clean = $("#wMonogram").value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3);
    $("#wMonogram").value = clean;
    state.logo_monogram = clean || "K";
  });
  $("#wTagline").addEventListener("input", () => { state.tagline = $("#wTagline").value; syncPreview(); });
  $("#wReward").addEventListener("input", () => { state.reward = $("#wReward").value; syncPreview(); });
  $("#wStampGoal").addEventListener("input", () => { state.stamp_goal = Math.max(3, Math.min(20, +$("#wStampGoal").value || 6)); syncPreview(); });
  $("#wStampMin").addEventListener("input", () => { state.stamp_min_spend = Math.max(0, +$("#wStampMin").value || 0); syncPreview(); });
  $("#wSpendPt").addEventListener("input", () => { state.spend_per_point = Math.max(1, +$("#wSpendPt").value || 100); syncPreview(); });
  $("#wPtGoal").addEventListener("input", () => { state.point_goal = Math.max(5, +$("#wPtGoal").value || 100); syncPreview(); });

  $("#wBack2").onclick = () => setStep(2);
  $("#wToStep4").onclick = () => setStep(4);
  $("#wBack3").onclick = () => setStep(3);

  // STEP 4: Publish Live Card & Vector Poster Downloads
  function buildPosterPayload(format) {
    const slug = publishedProg ? publishedProg.slug : "preview";
    const joinCode = publishedProg ? publishedProg.join_code : "ROAS42";
    return {
      format,
      includeBleed: Boolean($("#wBleedChk") && $("#wBleedChk").checked),
      mode: "join",
      slug,
      joinCode,
      name: state.name,
      monogram: state.logo_monogram || deriveMonogram(state.name),
      reward: state.reward,
      c1: state.c1,
      c2: state.c2,
      fg: state.fg,
      qrUrl: ((location.hostname || "").toLowerCase().endsWith("7starlabs.com") ? "https://kadi.7starlabs.com" : location.origin) + "/j/" + slug,
    };
  }

  $("#wPublishBtn").onclick = async () => {
    if (!authed) {
      toast("Complete Step 1 verification first", true);
      setStep(1);
      return;
    }
    $("#wPublishBtn").disabled = true;
    $("#wErr4").textContent = "";
    try {
      state.mpesa_till = $("#wTill").value.trim();
      const created = await api("/api/programs", {
        method: "POST",
        body: {
          name: state.name,
          tagline: state.tagline,
          industry: state.industry,
          logo_monogram: state.logo_monogram || deriveMonogram(state.name),
          c1: state.c1,
          c2: state.c2,
          fg: state.fg,
          kind: state.kind,
          currency: "KSh ",
          reward: state.reward,
          stamp_goal: state.stamp_goal,
          stamp_min_spend: state.stamp_min_spend,
          welcome_stamps: 1,
          spend_per_point: state.spend_per_point,
          point_goal: state.point_goal,
          point_ttl_days: 365,
          mpesa_till: state.mpesa_till,
          auto_stamp_enabled: true,
          require_phone_on_join: true,
          staffPin: state.staffPin,
        },
      });
      const pub = (await api("/api/public/" + encodeURIComponent(created.slug))).program;
      publishedProg = pub;
      const pubOrigin = location.hostname.endsWith("7starlabs.com") ? "https://kadi.7starlabs.com" : location.origin;
      const staffOrigin = location.hostname.endsWith("7starlabs.com") ? "https://staff.kadi.7starlabs.com/" : (location.origin + "/staff/");
      const joinUrl = pubOrigin + "/j/" + pub.slug;
      $("#wPublishBox").hidden = true;
      $("#wLivePosterBox").hidden = false;
      $("#wLiveJoinCode").textContent = pub.join_code || created.joinCode || "";
      $("#wLiveJoinUrl").textContent = joinUrl;
      $("#wLiveJoinUrl").href = joinUrl;
      $("#wPosterQrPreview").innerHTML = qrSvgWithMonogram(joinUrl, pub.logo_monogram || state.logo_monogram, pub.c1, pub.fg);
      $("#wOpenPosterPage").href = "/poster/" + encodeURIComponent(pub.slug);
      $("#wOpenStaffPwa").href = staffOrigin + encodeURIComponent(pub.slug);
      toast("🎉 Card live! Download your print-ready vector A5/A4 PDF below.");
    } catch (err) {
      $("#wErr4").textContent = err.message;
      $("#wPublishBtn").disabled = false;
    }
  };

  $("#wDlA5").onclick = () => {
    if (!window.KadiPosterEngine) return;
    window.KadiPosterEngine.downloadVectorPosterPdf(buildPosterPayload("A5"));
    toast("📄 Downloaded Vector A5 Counter Standee PDF");
  };
  $("#wDlA4").onclick = () => {
    if (!window.KadiPosterEngine) return;
    window.KadiPosterEngine.downloadVectorPosterPdf(buildPosterPayload("A4"));
    toast("📄 Downloaded Vector A4 Wall Poster PDF");
  };
  $("#wDlPng").onclick = () => {
    if (!window.KadiPosterEngine) return;
    window.KadiPosterEngine.downloadWhatsappStatusPng(buildPosterPayload("A5"));
    toast("📱 Downloaded 1080×1920 WhatsApp Status PNG");
  };

  syncFormFromState();
  try {
    const qp = new URLSearchParams(location.search);
    const qPlan = (qp.get("plan") || "").toLowerCase();
    const qCycle = qp.get("cycle") === "annual" ? "annual" : "monthly";
    if (qPlan === "duka" || qPlan === "biashara" || qPlan === "enterprise") {
      try { localStorage.setItem("kadi:picked_plan", JSON.stringify({ tier: qPlan, cycle: qCycle })); } catch {}
      const PLAN_TITLES = { duka: "Duka (KSh 1,500/mo)", biashara: "Biashara (KSh 4,500/mo)", enterprise: "Enterprise (KSh 9,500/mo)" };
      const tb = $("#wTrialBadge");
      if (tb) tb.textContent = "14-Day Free Trial · " + PLAN_TITLES[qPlan] + " · KSh 0 Today";
    }
    const qInd = (qp.get("industry") || "").toLowerCase();
    if (PRESETS[qInd]) {
      Object.assign(state, PRESETS[qInd]);
      const SAMPLE_NAMES = {
        cafe: "Westlands Roast & Bakery",
        salon: "Kilimani Groom & Glow",
        lounge: "Karen Velvet Terrace",
        carwash: "Kiambu Rd Executive Wash",
        retail: "Lavington Wellness Mart",
      };
      state.name = SAMPLE_NAMES[qInd] || state.name;
      state.logo_monogram = deriveMonogram(state.name);
      $("#wIndustryGrid").querySelectorAll(".industry-btn").forEach((b) => b.classList.toggle("on", b.dataset.ind === qInd));
      syncFormFromState();
    }
  } catch {}
  syncPreview();
})();`;
