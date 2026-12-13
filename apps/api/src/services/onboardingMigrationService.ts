import {
  type AuthPrincipal,
  type CompetitorSource,
  type StationType,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getCardGatewayConfig, renderSafeVenueQrSvg } from './cardCheckoutService.ts';
import { getTenantClientOrigin, type PublicTenantRow } from './domainService.ts';
import { getEtimsConfig } from './etimsService.ts';
import { autopilotBootstrapStockAndRecipes } from './ownerAiCopilotService.ts';

interface ParsedImportRow {
  sku: string;
  name: string;
  category: string;
  priceKes: number;
  station: StationType;
  costKes: number | null;
  barcode: string;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function detectDelimiter(sampleLines: string[]): string {
  const candidates = ['\t', ',', ';', '|'];
  let best = ',';
  let bestScore = 0;
  for (const cand of candidates) {
    let score = 0;
    for (const line of sampleLines.slice(0, 8)) {
      const parts = splitDelimitedLine(line, cand);
      if (parts.length >= 2) score += parts.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

// Minor-unit exponent for the import currently being parsed. It is assigned synchronously right before the
// (fully synchronous) parse loop in importCompetitorCatalogAndBom, so concurrent imports can never see a stale value.
let activeImportExponent = 0;

function parseKesNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\b(kes|ksh|kshs|shs|usd|eur|gbp|aed|sar|cad|ngn|ghs|zar)\b/gi, '')
    .replace(/[$€£]/g, '')
    .replace(/,(?=\d{3}\b)/g, '')
    .replace(/[/\s]/g, '')
    .replace(/=-$/g, '')
    .trim();
  if (!cleaned) return null;
  const val = Number(cleaned);
  if (!Number.isFinite(val) || val < 0) return null;
  return Math.round(val * Math.pow(10, activeImportExponent));
}

function inferStationAndCategory(name: string, rawCategory: string, rawStation: string): {
  station: StationType;
  category: string;
} {
  const st = rawStation.trim().toLowerCase();
  const combined = `${rawCategory} ${name}`.toLowerCase();

  let station: StationType = 'bar';
  if (st === 'kitchen' || st === 'food' || st === 'grill' || st === 'chef' || st === 'pastry') {
    station = 'kitchen';
  } else if (st === 'dj' || st === 'music' || st === 'booth') {
    station = 'dj';
  } else if (st === 'bar' || st === 'drinks' || st === 'liquor') {
    station = 'bar';
  } else if (/\b(dj|song\s*request|shout\s*out|dedication)\b/.test(combined)) {
    station = 'dj';
  } else if (
    /\b(platter|nyama|choma|mbuzi|kuku|chicken|wings|fries|chips|burger|steak|pork|fish|tilapia|ugali|mukimo|chapati|samosa|soup|salad|pasta|pizza|breakfast|grill|kitchen|food|bitings|snacks)\b/.test(
      combined
    )
  ) {
    station = 'kitchen';
  }

  let category = rawCategory.trim();
  if (!category) {
    if (station === 'dj') category = 'DJ & VIP Requests';
    else if (station === 'kitchen') {
      category = /\b(platter|choma|mbuzi|grill|steak)\b/.test(combined) ? 'Grill & Platters' : 'Kitchen & Bitings';
    } else if (/\b(whiskey|whisky|jameson|glen|black\s*label|jack\s*daniels|chivas|singleton)\b/.test(combined)) {
      category = 'Whiskey & Single Malts';
    } else if (/\b(cognac|hennessy|martell|remy|brandy)\b/.test(combined)) {
      category = 'Cognac & Brandy';
    } else if (/\b(gin|vodka|tequila|rum|liqueur|baileys|jager)\b/.test(combined)) {
      category = 'Gin, Vodka & Spirits';
    } else if (/\b(cocktail|mojito|dawa|margarita|martini|negroni|long\s*island)\b/.test(combined)) {
      category = 'Signature Cocktails';
    } else if (/\b(wine|champagne|prosecco|moet|cellar|merlot|cabernet)\b/.test(combined)) {
      category = 'Wines & Champagne';
    } else if (/\b(beer|tusker|guinness|white\s*cap|heineken|savanna|hunters|cider|balozi|corona)\b/.test(combined)) {
      category = 'Beers & Ciders';
    } else {
      category = 'Bar & Mixers';
    }
  }

  return { station, category: category.slice(0, 80) };
}

function makeDeterministicSku(name: string, category: string, index: number, usedSkus: Set<string>): string {
  const catPrefix =
    category
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '')
      .slice(0, 3) || 'ITM';
  const slug =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 18) || `ITEM-${index}`;
  let candidate = `${catPrefix}-${slug}`;
  let suffix = 2;
  while (usedSkus.has(candidate)) {
    candidate = `${catPrefix}-${slug.slice(0, 15)}-${suffix}`;
    suffix++;
  }
  usedSkus.add(candidate);
  return candidate;
}

/**
 * 1-Click Competitor POS Migration Engine (SimbaPOS / Uzapoint / Loyverse / Micros / Excel CSV).
 * Imports up to 400 menu SKUs in a single paste/drop and automatically wires raw stock & Recipe BOMs.
 */
export async function importCompetitorCatalogAndBom(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    rawText: string;
    sourceSystem: CompetitorSource;
    autoBuildBom: boolean;
    defaultOpeningPacks: number;
    defaultParPacks: number;
  },
  meta: RequestMeta
) {
  const lines = input.rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length === 0) {
    throw new AppError(400, 'EMPTY_IMPORT_PAYLOAD', 'No menu rows found in the pasted text or CSV.');
  }

  const delimiter = detectDelimiter(lines);
  const firstCols = splitDelimitedLine(lines[0]!, delimiter).map((c) => c.toLowerCase().replace(/[^a-z0-9_ ]/g, '').trim());

  const headerKeywords = ['name', 'item', 'product', 'description', 'price', 'selling', 'retail', 'category', 'group', 'sku', 'code'];
  const hasHeader = firstCols.some((col) => headerKeywords.some((kw) => col === kw || col.includes(kw)));

  const colIdx = {
    sku: -1,
    name: -1,
    category: -1,
    price: -1,
    cost: -1,
    station: -1,
    barcode: -1,
  };

  if (hasHeader) {
    firstCols.forEach((col, idx) => {
      if (colIdx.sku === -1 && /\b(sku|variant\s*sku|item\s*code|product\s*code|plu|code)\b/.test(col) && !col.includes('barcode')) {
        colIdx.sku = idx;
      } else if (colIdx.barcode === -1 && /\b(barcode|variant\s*barcode|ean|upc|gtin)\b/.test(col)) {
        colIdx.barcode = idx;
      } else if (colIdx.name === -1 && /\b(item\s*name|product\s*name|menu\s*item|title|name|item|product|description)\b/.test(col) && !col.includes('body')) {
        colIdx.name = idx;
      } else if (colIdx.category === -1 && /\b(product\s*category|categories|category|type|cat|group|department|dept|section|family)\b/.test(col)) {
        colIdx.category = idx;
      } else if (colIdx.price === -1 && /\b(variant\s*price|regular\s*price|sale\s*price|selling\s*price|unit\s*price|retail\s*price|price\s*kes|price|selling|retail|amount|rate)\b/.test(col)) {
        colIdx.price = idx;
      } else if (colIdx.cost === -1 && /\b(cost\s*per\s*item|buying\s*price|cost\s*price|unit\s*cost|wholesale|cost|buying)\b/.test(col)) {
        colIdx.cost = idx;
      } else if (colIdx.station === -1 && /\b(station|printer|kot|prep|location)\b/.test(col)) {
        colIdx.station = idx;
      }
    });
  }

  const dataLines = hasHeader ? lines.slice(1) : lines;
  if (dataLines.length > 500) {
    throw new AppError(422, 'IMPORT_LIMIT_EXCEEDED', 'Import up to 500 menu items per batch.');
  }

  const existingMenusRes = await env.DB.prepare(`SELECT id, sku, name FROM menu_items WHERE tenant_id = ?`)
    .bind(principal.tenantId)
    .all<{ id: string; sku: string; name: string }>();

  const existingBySku = new Map<string, string>();
  const existingByName = new Map<string, { id: string; sku: string }>();
  const usedSkus = new Set<string>();
  for (const m of existingMenusRes.results) {
    existingBySku.set(m.sku.toUpperCase(), m.id);
    existingByName.set(m.name.trim().toLowerCase(), { id: m.id, sku: m.sku.toUpperCase() });
    usedSkus.add(m.sku.toUpperCase());
  }

  const parsedRows: ParsedImportRow[] = [];
  const skippedRows: Array<{ line: number; reason: string }> = [];

  const importTenant = await env.DB.prepare(`SELECT money_exponent FROM tenants WHERE id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<{ money_exponent: number }>();
  activeImportExponent = Math.max(0, Math.min(3, Number(importTenant?.money_exponent ?? 0)));

  for (let i = 0; i < dataLines.length; i++) {
    const lineNo = hasHeader ? i + 2 : i + 1;
    const rawLine = dataLines[i]!;
    const cols = splitDelimitedLine(rawLine, delimiter);

    let name = '';
    let rawCategory = '';
    let priceKes: number | null = null;
    let costKes: number | null = null;
    let rawSku = '';
    let rawStation = '';
    let barcode = '';

    if (hasHeader && colIdx.name !== -1 && colIdx.price !== -1) {
      name = (cols[colIdx.name] ?? '').trim();
      priceKes = parseKesNumber(cols[colIdx.price]);
      rawCategory = colIdx.category !== -1 ? (cols[colIdx.category] ?? '').trim() : '';
      costKes = colIdx.cost !== -1 ? parseKesNumber(cols[colIdx.cost]) : null;
      rawSku = colIdx.sku !== -1 ? (cols[colIdx.sku] ?? '').trim() : '';
      rawStation = colIdx.station !== -1 ? (cols[colIdx.station] ?? '').trim() : '';
      barcode = colIdx.barcode !== -1 ? (cols[colIdx.barcode] ?? '').trim() : '';
    } else if (cols.length >= 3) {
      // Flexible positional fallback:
      // Either [Name, Category, Price, Cost?] or [SKU, Name, Category, Price]
      const c2Num = parseKesNumber(cols[2]);
      const c3Num = parseKesNumber(cols[3]);
      if (c2Num !== null && c2Num >= 50) {
        name = (cols[0] ?? '').trim();
        rawCategory = (cols[1] ?? '').trim();
        priceKes = c2Num;
        costKes = c3Num;
      } else if (cols.length >= 4 && c3Num !== null && c3Num >= 50) {
        rawSku = (cols[0] ?? '').trim();
        name = (cols[1] ?? '').trim();
        rawCategory = (cols[2] ?? '').trim();
        priceKes = c3Num;
        costKes = parseKesNumber(cols[4]);
      } else {
        const c1Num = parseKesNumber(cols[1]);
        if (c1Num !== null && c1Num >= 50) {
          name = (cols[0] ?? '').trim();
          priceKes = c1Num;
          rawCategory = (cols[2] ?? '').trim();
        }
      }
    } else if (cols.length === 2) {
      name = (cols[0] ?? '').trim();
      priceKes = parseKesNumber(cols[1]);
    } else {
      // Free-text line like "Jameson 750ml - KES 6,500"
      const m = rawLine.match(/^(.+?)\s*[-–:]\s*(?:KES|KSh)?\s*([\d,]+(?:\.\d+)?)$/i);
      if (m) {
        name = (m[1] ?? '').trim();
        priceKes = parseKesNumber(m[2]);
      }
    }

    if (!name || name.length < 2) {
      skippedRows.push({ line: lineNo, reason: 'Missing item name' });
      continue;
    }
    if (priceKes === null || priceKes < 50) {
      skippedRows.push({ line: lineNo, reason: `Invalid or < KES 50 price for '${name.slice(0, 32)}'` });
      continue;
    }

    const { station, category } = inferStationAndCategory(name, rawCategory, rawStation);
    const cleanedRawSku = rawSku
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);

    const existingMatch = existingByName.get(name.toLowerCase());
    let sku = cleanedRawSku || existingMatch?.sku || '';
    if (!sku) {
      sku = makeDeterministicSku(name, category, i + 1, usedSkus);
    } else {
      usedSkus.add(sku);
    }

    parsedRows.push({
      sku,
      name: name.slice(0, 120),
      category,
      priceKes,
      station,
      costKes: costKes !== null && costKes > 0 ? costKes : null,
      barcode: barcode.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48),
    });
  }

  if (parsedRows.length === 0) {
    throw new AppError(
      422,
      'NO_VALID_ITEMS_PARSED',
      'Could not parse any valid menu items (minimum price KES 50). Ensure rows include Item Name and KES Price.',
      { skippedRows: skippedRows.slice(0, 15) }
    );
  }

  const nowIso = new Date().toISOString();
  let createdCount = 0;
  let updatedCount = 0;
  const stmts: D1PreparedStatement[] = [];

  // Deduplicate within the same upload by SKU (last row wins)
  const dedupedBySku = new Map<string, ParsedImportRow>();
  for (const r of parsedRows) {
    dedupedBySku.set(r.sku, r);
  }

  for (const row of dedupedBySku.values()) {
    const existingId = existingBySku.get(row.sku) ?? existingByName.get(row.name.toLowerCase())?.id;
    if (existingId) {
      updatedCount++;
      stmts.push(
        env.DB.prepare(
          `UPDATE menu_items
           SET category = ?, name = ?, price_kes = ?, station = ?, available = 1, updated_by = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(row.category, row.name, row.priceKes, row.station, principal.staffId, nowIso, existingId, principal.tenantId)
      );
    } else {
      createdCount++;
      const newId = `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      existingBySku.set(row.sku, newId);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
        ).bind(
          newId,
          principal.tenantId,
          row.sku,
          row.category,
          row.name,
          row.priceKes,
          row.station,
          principal.staffId,
          nowIso,
          nowIso
        )
      );
    }
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'erp.onboarding.competitor_catalog_imported',
      resourceType: 'menu_items',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        sourceSystem: input.sourceSystem,
        createdCount,
        updatedCount,
        skippedCount: skippedRows.length,
        autoBuildBom: input.autoBuildBom,
      },
    })
  );

  // Execute in chunks of 45 statements to stay well inside Cloudflare D1 batch limits
  for (let offset = 0; offset < stmts.length; offset += 45) {
    await env.DB.batch(stmts.slice(offset, offset + 45));
  }

  let bomResult = {
    alreadyBootstrapped: false,
    stockItemsCreated: 0,
    recipesMapped: 0,
    message: 'Auto-BOM skipped by request.',
  };

  if (input.autoBuildBom) {
    bomResult = await autopilotBootstrapStockAndRecipes(
      env,
      principal,
      {
        defaultOpeningPacks: input.defaultOpeningPacks,
        defaultParPacks: input.defaultParPacks,
      },
      meta
    );

    // Overlay real competitor wholesale cost & EAN barcode where provided in the import CSV
    const rowsWithCostOrBarcode = Array.from(dedupedBySku.values()).filter((r) => r.costKes !== null || r.barcode !== '');
    if (rowsWithCostOrBarcode.length > 0) {
      const overlayStmts: D1PreparedStatement[] = [];
      for (const r of rowsWithCostOrBarcode) {
        const menuId = existingBySku.get(r.sku);
        if (!menuId) continue;
        if (r.costKes !== null && r.barcode) {
          overlayStmts.push(
            env.DB.prepare(
              `UPDATE stock_items
               SET pack_cost_kes = ?, barcode = ?, updated_at = ?
               WHERE tenant_id = ? AND id IN (SELECT stock_item_id FROM recipe_bom_items WHERE tenant_id = ? AND menu_item_id = ?)`
            ).bind(r.costKes, r.barcode, nowIso, principal.tenantId, principal.tenantId, menuId)
          );
        } else if (r.costKes !== null) {
          overlayStmts.push(
            env.DB.prepare(
              `UPDATE stock_items
               SET pack_cost_kes = ?, updated_at = ?
               WHERE tenant_id = ? AND id IN (SELECT stock_item_id FROM recipe_bom_items WHERE tenant_id = ? AND menu_item_id = ?)`
            ).bind(r.costKes, nowIso, principal.tenantId, principal.tenantId, menuId)
          );
        } else if (r.barcode) {
          overlayStmts.push(
            env.DB.prepare(
              `UPDATE stock_items
               SET barcode = ?, updated_at = ?
               WHERE tenant_id = ? AND id IN (SELECT stock_item_id FROM recipe_bom_items WHERE tenant_id = ? AND menu_item_id = ?)`
            ).bind(r.barcode, nowIso, principal.tenantId, principal.tenantId, menuId)
          );
        }
      }
      for (let offset = 0; offset < overlayStmts.length; offset += 45) {
        await env.DB.batch(overlayStmts.slice(offset, offset + 45));
      }
    }
  }

  return {
    sourceSystem: input.sourceSystem,
    totalParsed: dedupedBySku.size,
    createdCount,
    updatedCount,
    skippedCount: skippedRows.length,
    skippedPreview: skippedRows.slice(0, 10),
    bomAutopilot: bomResult,
    message: `Imported ${dedupedBySku.size} items (${createdCount} new, ${updatedCount} updated)${
      input.autoBuildBom ? ` and mapped ${bomResult.recipesMapped} Recipe BOMs.` : '.'
    }`,
  };
}

export async function getVenueGoLiveReadinessAndRoi(env: AppEnv, principal: AuthPrincipal) {
  const [tenantRow, menuAgg, bomAgg, staffAgg, zonesRes, cardCfg, etimsCfg] = await Promise.all([
    env.DB.prepare(
      `SELECT id, slug, business_name, location, motto, brand_accent, custom_hostname, kitchen_open,
              mpesa_shortcode, whatsapp_display_phone, whatsapp_phone_number_id
       FROM tenants WHERE id = ? LIMIT 1`
    )
      .bind(principal.tenantId)
      .first<
        PublicTenantRow & {
          mpesa_shortcode: string;
          whatsapp_display_phone?: string;
          whatsapp_phone_number_id?: string;
        }
      >(),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM menu_items WHERE tenant_id = ? AND available = 1`)
      .bind(principal.tenantId)
      .first<{ cnt: number }>(),
    env.DB.prepare(`SELECT COUNT(DISTINCT menu_item_id) AS mapped_cnt FROM recipe_bom_items WHERE tenant_id = ?`)
      .bind(principal.tenantId)
      .first<{ mapped_cnt: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM staff_users WHERE tenant_id = ? AND active = 1`)
      .bind(principal.tenantId)
      .first<{ cnt: number }>(),
    env.DB.prepare(`SELECT name, capacity, tables_csv FROM venue_zones WHERE tenant_id = ? ORDER BY sort_order ASC`)
      .bind(principal.tenantId)
      .all<{ name: string; capacity: number; tables_csv: string }>(),
    getCardGatewayConfig(env, principal.tenantId, principal.tenantSlug),
    getEtimsConfig(env, principal.tenantId),
  ]);

  if (!tenantRow) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found.');
  }

  const menuCount = Number(menuAgg?.cnt ?? 0);
  const mappedBomCount = Number(bomAgg?.mapped_cnt ?? 0);
  const staffCount = Number(staffAgg?.cnt ?? 0);
  const darajaReady = Boolean(tenantRow.mpesa_shortcode && tenantRow.mpesa_shortcode.trim());
  const whatsappReady = Boolean(tenantRow.whatsapp_phone_number_id || tenantRow.whatsapp_display_phone);

  const pillars = [
    {
      id: 'menu_catalog',
      title: '1. Live Menu Catalog',
      ready: menuCount > 0,
      detail: menuCount > 0 ? `${menuCount} active drinks & dishes live` : 'Import CSV from SimbaPOS / Uzapoint / Excel',
    },
    {
      id: 'recipe_bom',
      title: '2. Bottle (ml) & Cut (g) Recipe BOMs',
      ready: menuCount > 0 && mappedBomCount >= menuCount,
      detail: `${mappedBomCount} of ${menuCount} menu items protected by automatic stock depletion`,
    },
    {
      id: 'mpesa_paylock',
      title: '3. M-Pesa Daraja Pay-First Lock',
      ready: darajaReady,
      detail: darajaReady ? `Shortcode ${tenantRow.mpesa_shortcode} active` : 'Shortcode pending in Ops Console',
    },
    {
      id: 'card_pay_at_table',
      title: '4. Multi-Rail Card Pay@Table (Visa / Mastercard / Apple Pay)',
      ready: cardCfg.configured,
      detail: cardCfg.configured
        ? `${cardCfg.activeProvider.toUpperCase()} (${cardCfg.environment}) live`
        : 'Pay@Table QR active for M-Pesa; link Paystack/Pesapal below for cards',
    },
    {
      id: 'kra_etims',
      title: '5. KRA eTIMS OSCU Auto-Fiscalization',
      ready: etimsCfg.configured,
      detail: etimsCfg.configured ? `KRA PIN ${etimsCfg.kraPin} (${etimsCfg.environment})` : 'Configure KRA OSCU in eTIMS tab',
    },
    {
      id: 'staff_geofence',
      title: '6. Staff Roles & Geofenced Shift Attendance',
      ready: staffCount >= 2,
      detail: `${staffCount} active staff accounts provisioned`,
    },
    {
      id: 'table_qr_whatsapp',
      title: '7. Print-Ready Table QRs & WhatsApp AI Concierge',
      ready: zonesRes.results.length > 0 || whatsappReady,
      detail: `${zonesRes.results.length} floor zones ready for instant A6/A5 Table Tent printing`,
    },
  ];

  const readyPillars = pillars.filter((p) => p.ready).length;
  const readinessPct = Math.round((readyPillars / pillars.length) * 100);

  // Build default table list from venue_zones (or smart defaults so print studio is never empty)
  const origin = getTenantClientOrigin(tenantRow);
  const waPhoneDigits = String(tenantRow.whatsapp_display_phone ?? '').replace(/\D/g, '');
  const tableEntries: Array<{ tableLabel: string; zoneName: string; orderUrl: string; orderQrSvg: string; vipJoinUrl: string; whatsappUrl: string | null }> = [];

  for (const z of zonesRes.results) {
    const tables = String(z.tables_csv || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const t of tables.slice(0, 24)) {
      if (tableEntries.length >= 24) break;
      const orderUrl = `${origin}/?table=${encodeURIComponent(t)}`;
      const vipJoinUrl = `${origin}/join?table=${encodeURIComponent(t)}`;
      const whatsappUrl = waPhoneDigits
        ? `https://wa.me/${waPhoneDigits}?text=${encodeURIComponent(`Hi ${tenantRow.business_name}, I am at table ${t}`)}`
        : null;
      tableEntries.push({
        tableLabel: t,
        zoneName: z.name,
        orderUrl,
        orderQrSvg: renderSafeVenueQrSvg(tenantRow, orderUrl),
        vipJoinUrl,
        whatsappUrl,
      });
    }
  }

  if (tableEntries.length === 0) {
    for (const fallback of ['VIP-1', 'VIP-2', 'T-1', 'T-2', 'T-3', 'Bar-1']) {
      const orderUrl = `${origin}/?table=${encodeURIComponent(fallback)}`;
      tableEntries.push({
        tableLabel: fallback,
        zoneName: fallback.startsWith('VIP') ? 'VIP Lounge' : 'Main Floor',
        orderUrl,
        orderQrSvg: renderSafeVenueQrSvg(tenantRow, orderUrl),
        vipJoinUrl: `${origin}/join?table=${encodeURIComponent(fallback)}`,
        whatsappUrl: null,
      });
    }
  }

  // Transparent Monthly KES Cost-Displacement Benchmark vs. Legacy 5-Vendor Nairobi Lounge Stack
  const roiBenchmark = {
    legacyHardwareCapexSavedKes: 185_000, // 2 POS touchscreens + local server + PDQ deposit avoided
    monthlySoftwareConsolidationSavedKes: 48_500, // POS + Inventory ERP + Loyalty + Payroll + Bookkeeper hours
    estimatedMonthlyShrinkagePreventedKes: 65_000, // 4AM blind count + bottle-to-tot BOM + zero fake M-Pesa SMS
    estimatedMonthlyTotalBenefitKes: 113_500,
  };

  return {
    venueName: tenantRow.business_name,
    clientOrigin: origin,
    readinessPct,
    readyPillars,
    totalPillars: pillars.length,
    pillars,
    cardGateway: cardCfg,
    tables: tableEntries,
    roiBenchmark,
  };
}
