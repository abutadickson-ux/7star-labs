import type { AuthPrincipal, TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
}

function escHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function assertSafePublicAssetUrl(rawUrl: string, label: string, expectedExt?: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(400, 'INVALID_ASSET_URL', `${label} must be a valid HTTPS URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new AppError(400, 'HTTPS_REQUIRED', `${label} must use https://.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new AppError(400, 'UNSAFE_ASSET_HOST', `${label} must point to a public HTTPS media host.`);
  }
  if (expectedExt && !parsed.pathname.toLowerCase().endsWith(expectedExt.toLowerCase())) {
    throw new AppError(400, 'INVALID_ASSET_EXTENSION', `${label} must end with ${expectedExt}.`);
  }
  return parsed.toString();
}

async function assertMenuItemBelongsToTenant(env: AppEnv, tenantId: TenantId, menuItemId: string) {
  const item = await env.DB.prepare(
    `SELECT id, sku, name FROM menu_items WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(menuItemId, tenantId)
    .first<{ id: string; sku: string; name: string }>();
  if (!item) {
    throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Catalog product was not found in this business.');
  }
  return item;
}

export async function upsertTurntable360Asset(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { menuItemId: string; frameUrls: string[]; posterUrl: string },
  meta: RequestMeta
) {
  const item = await assertMenuItemBelongsToTenant(env, principal.tenantId, input.menuItemId);
  const safeFrames = input.frameUrls.map((u, i) => assertSafePublicAssetUrl(u, `Frame #${i + 1}`));
  const safePoster = input.posterUrl.trim() ? assertSafePublicAssetUrl(input.posterUrl, 'Poster image') : safeFrames[0]!;

  const existing = await env.DB.prepare(
    `SELECT id FROM product_visual_assets
     WHERE tenant_id = ? AND menu_item_id = ? AND asset_type = 'turntable_360'
     LIMIT 1`
  )
    .bind(principal.tenantId, item.id)
    .first<{ id: string }>();

  const id = existing?.id ?? genId('vis');
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];

  if (existing) {
    stmts.push(
      env.DB.prepare(
        `UPDATE product_visual_assets
         SET status = 'approved', frames_json = ?, poster_url = ?, reviewed_by_staff_id = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(JSON.stringify(safeFrames), safePoster, principal.staffId, nowIso, id, principal.tenantId)
    );
  } else {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO product_visual_assets (
          id, tenant_id, menu_item_id, asset_type, status, is_beta, frames_json, poster_url,
          created_by_staff_id, reviewed_by_staff_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'turntable_360', 'approved', 0, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        principal.tenantId,
        item.id,
        JSON.stringify(safeFrames),
        safePoster,
        principal.staffId,
        principal.staffId,
        nowIso,
        nowIso
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'visuals.turntable_360_saved',
      resourceType: 'product_visual',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { menuItemId: item.id, sku: item.sku, frameCount: safeFrames.length },
    })
  );

  await env.DB.batch(stmts);
  return {
    id,
    menuItemId: item.id,
    assetType: 'turntable_360',
    status: 'approved',
    frameCount: safeFrames.length,
    posterUrl: safePoster,
  };
}

export async function upsertModel3dAsset(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { menuItemId: string; glbUrl: string; usdzUrl: string; posterUrl: string },
  meta: RequestMeta
) {
  const item = await assertMenuItemBelongsToTenant(env, principal.tenantId, input.menuItemId);
  const safeGlb = assertSafePublicAssetUrl(input.glbUrl, '3D model (.glb)', '.glb');
  const safeUsdz = input.usdzUrl.trim() ? assertSafePublicAssetUrl(input.usdzUrl, 'iOS AR model (.usdz)', '.usdz') : '';
  const safePoster = input.posterUrl.trim() ? assertSafePublicAssetUrl(input.posterUrl, 'Poster image') : '';

  const existing = await env.DB.prepare(
    `SELECT id FROM product_visual_assets
     WHERE tenant_id = ? AND menu_item_id = ? AND asset_type = 'model_3d'
     LIMIT 1`
  )
    .bind(principal.tenantId, item.id)
    .first<{ id: string }>();

  const id = existing?.id ?? genId('vis');
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];

  if (existing) {
    stmts.push(
      env.DB.prepare(
        `UPDATE product_visual_assets
         SET status = 'approved', glb_url = ?, usdz_url = ?, poster_url = ?, reviewed_by_staff_id = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(safeGlb, safeUsdz, safePoster, principal.staffId, nowIso, id, principal.tenantId)
    );
  } else {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO product_visual_assets (
          id, tenant_id, menu_item_id, asset_type, status, is_beta, glb_url, usdz_url, poster_url,
          created_by_staff_id, reviewed_by_staff_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'model_3d', 'approved', 0, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        principal.tenantId,
        item.id,
        safeGlb,
        safeUsdz,
        safePoster,
        principal.staffId,
        principal.staffId,
        nowIso,
        nowIso
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'visuals.model_3d_saved',
      resourceType: 'product_visual',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { menuItemId: item.id, sku: item.sku, hasUsdz: Boolean(safeUsdz) },
    })
  );

  await env.DB.batch(stmts);
  return {
    id,
    menuItemId: item.id,
    assetType: 'model_3d',
    status: 'approved',
    glbUrl: safeGlb,
    usdzUrl: safeUsdz,
    posterUrl: safePoster,
  };
}

export async function requestAi3dBetaAsset(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { menuItemId: string; sourcePhotoUrls: string[]; notes: string },
  meta: RequestMeta
) {
  const item = await assertMenuItemBelongsToTenant(env, principal.tenantId, input.menuItemId);
  const safePhotos = input.sourcePhotoUrls.map((u, i) => assertSafePublicAssetUrl(u, `Source photo #${i + 1}`));
  const id = genId('vis3d');
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO product_visual_assets (
        id, tenant_id, menu_item_id, asset_type, status, is_beta,
        poster_url, source_photos_json, provider_name, review_note,
        created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, 'ai_3d_beta', 'pending_review', 1, ?, ?, 'owner_review_queue', ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      item.id,
      safePhotos[0]!,
      JSON.stringify(safePhotos),
      input.notes,
      principal.staffId,
      nowIso,
      nowIso
    ),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'visuals.ai_3d_beta_requested',
      aggregateId: id,
      payload: {
        visualAssetId: id,
        menuItemId: item.id,
        sku: item.sku,
        itemName: item.name,
        sourcePhotoUrls: safePhotos,
        notes: input.notes,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'visuals.ai_3d_beta_requested',
      resourceType: 'product_visual',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { menuItemId: item.id, photoCount: safePhotos.length },
    }),
  ]);

  return {
    id,
    menuItemId: item.id,
    assetType: 'ai_3d_beta',
    status: 'pending_review',
    isBeta: true,
    requiresOwnerApproval: true,
    providerConfigured: false,
    betaNotice:
      'Beta feature: AI photo-to-3D jobs stay hidden from customers until a .glb mesh is attached and explicitly approved by the business owner. For instant production-ready all-angle visuals today, upload 4-36 phone photos to the 360° Turntable.',
  };
}

export async function decideProductVisualAsset(
  env: AppEnv,
  principal: AuthPrincipal,
  assetId: string,
  input: { decision: 'approve' | 'reject'; glbUrl?: string; usdzUrl?: string; posterUrl?: string; reviewNote: string },
  meta: RequestMeta
) {
  const row = await env.DB.prepare(
    `SELECT * FROM product_visual_assets WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(assetId, principal.tenantId)
    .first<{
      id: string;
      menu_item_id: string;
      asset_type: 'turntable_360' | 'model_3d' | 'ai_3d_beta';
      status: string;
      frames_json: string;
      glb_url: string;
      usdz_url: string;
      poster_url: string;
    }>();

  if (!row) {
    throw new AppError(404, 'VISUAL_ASSET_NOT_FOUND', 'Product visual asset was not found.');
  }

  const nextGlb = input.glbUrl?.trim()
    ? assertSafePublicAssetUrl(input.glbUrl, '3D model (.glb)', '.glb')
    : row.glb_url;
  const nextUsdz = input.usdzUrl?.trim()
    ? assertSafePublicAssetUrl(input.usdzUrl, 'iOS AR model (.usdz)', '.usdz')
    : row.usdz_url;
  const nextPoster = input.posterUrl?.trim()
    ? assertSafePublicAssetUrl(input.posterUrl, 'Poster image')
    : row.poster_url;

  if (input.decision === 'approve' && (row.asset_type === 'ai_3d_beta' || row.asset_type === 'model_3d')) {
    if (!nextGlb) {
      throw new AppError(400, 'GLB_URL_REQUIRED', 'Attach a valid HTTPS .glb model URL before approving a 3D asset.');
    }
  }

  const nextStatus = input.decision === 'approve' ? 'approved' : 'rejected';
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE product_visual_assets
       SET status = ?, glb_url = ?, usdz_url = ?, poster_url = ?, review_note = ?,
           reviewed_by_staff_id = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextStatus, nextGlb, nextUsdz, nextPoster, input.reviewNote, principal.staffId, nowIso, assetId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `visuals.asset_${nextStatus}`,
      resourceType: 'product_visual',
      resourceId: assetId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { menuItemId: row.menu_item_id, assetType: row.asset_type },
    }),
  ]);

  return {
    id: assetId,
    menuItemId: row.menu_item_id,
    assetType: row.asset_type,
    status: nextStatus,
    glbUrl: nextGlb,
    usdzUrl: nextUsdz,
    posterUrl: nextPoster,
  };
}

export async function listProductVisualAssets(env: AppEnv, tenantId: TenantId, menuItemId?: string) {
  const res = menuItemId
    ? await env.DB.prepare(
        `SELECT v.*, m.sku, m.name AS item_name
         FROM product_visual_assets v
         JOIN menu_items m ON m.id = v.menu_item_id
         WHERE v.tenant_id = ? AND v.menu_item_id = ?
         ORDER BY v.updated_at DESC LIMIT 100`
      )
        .bind(tenantId, menuItemId)
        .all<Record<string, unknown>>()
    : await env.DB.prepare(
        `SELECT v.*, m.sku, m.name AS item_name
         FROM product_visual_assets v
         JOIN menu_items m ON m.id = v.menu_item_id
         WHERE v.tenant_id = ?
         ORDER BY CASE v.status WHEN 'pending_review' THEN 0 ELSE 1 END, v.updated_at DESC LIMIT 100`
      )
        .bind(tenantId)
        .all<Record<string, unknown>>();
  return res.results;
}

/**
 * Renders an interactive 360° Turntable and/or 3D/AR (<model-viewer>) block for a product page.
 * Strictly renders ONLY owner-approved assets — pending Beta jobs are NEVER exposed to customers.
 */
export async function buildApprovedProductVisualViewerHtml(
  env: AppEnv,
  tenantId: string,
  menuItemId: string,
  itemName: string,
  fallbackImageUrl: string
): Promise<string | null> {
  const res = await env.DB.prepare(
    `SELECT asset_type, is_beta, frames_json, glb_url, usdz_url, poster_url
     FROM product_visual_assets
     WHERE tenant_id = ? AND menu_item_id = ? AND status = 'approved'
     ORDER BY CASE asset_type WHEN 'turntable_360' THEN 0 WHEN 'model_3d' THEN 1 ELSE 2 END, updated_at DESC`
  )
    .bind(tenantId, menuItemId)
    .all<{
      asset_type: 'turntable_360' | 'model_3d' | 'ai_3d_beta';
      is_beta: number;
      frames_json: string;
      glb_url: string;
      usdz_url: string;
      poster_url: string;
    }>();

  if (!res.results.length) return null;

  const turntable = res.results.find((r) => r.asset_type === 'turntable_360');
  const model3d = res.results.find((r) => (r.asset_type === 'model_3d' || r.asset_type === 'ai_3d_beta') && r.glb_url);

  let frames: string[] = [];
  if (turntable) {
    try {
      const parsed = JSON.parse(turntable.frames_json) as unknown;
      if (Array.isArray(parsed)) {
        frames = parsed.filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u));
      }
    } catch {
      frames = [];
    }
  }

  if (frames.length < 4 && !model3d) return null;

  const hasSpin = frames.length >= 4;
  const has3d = Boolean(model3d && model3d.glb_url);
  const parts: string[] = [];

  if (hasSpin && has3d) {
    parts.push(
      `<div style="display:flex;gap:8px;margin-bottom:12px;">
        <button type="button" id="vTabSpin" onclick="showVisTab('spin')" style="flex:1;padding:8px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#E5C07B;color:#0B0D12;font-weight:700;cursor:pointer;">360&deg; Spin (${frames.length} angles)</button>
        <button type="button" id="vTab3d" onclick="showVisTab('3d')" style="flex:1;padding:8px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#1B2132;color:#F8FAFC;font-weight:700;cursor:pointer;">3D &amp; Phone AR${model3d?.is_beta ? ' (Beta)' : ''}</button>
      </div>`
    );
  }

  if (hasSpin) {
    const safeFramesJson = JSON.stringify(frames).replace(/</g, '\\u003c');
    parts.push(
      `<div id="vPaneSpin">
        <div id="spinStage" class="media-box" style="position:relative;user-select:none;touch-action:pan-y;cursor:grab;">
          <img id="spinImg" src="${escHtml(frames[0]!)}" alt="${escHtml(itemName)} 360 degree view" draggable="false" />
          <div style="position:absolute;bottom:10px;left:10px;background:rgba(7,8,12,.78);color:#E5C07B;padding:4px 10px;border-radius:999px;font-size:.75rem;font-weight:700;">Drag to Rotate 360&deg; &bull; <span id="spinIdx">1</span>/${frames.length}</div>
        </div>
        <input id="spinSlider" type="range" min="0" max="${frames.length - 1}" value="0" aria-label="Rotate product 360 degrees" style="width:100%;margin-top:10px;accent-color:#E5C07B;" />
        <script>
          (function(){
            var frames = ${safeFramesJson};
            var idx = 0;
            var img = document.getElementById('spinImg');
            var lbl = document.getElementById('spinIdx');
            var slider = document.getElementById('spinSlider');
            var stage = document.getElementById('spinStage');
            if (!img || !slider || !stage) return;
            function show(n){
              idx = ((n % frames.length) + frames.length) % frames.length;
              img.src = frames[idx];
              if (lbl) lbl.textContent = String(idx + 1);
              slider.value = String(idx);
            }
            slider.addEventListener('input', function(){ show(Number(slider.value) || 0); });
            var dragging = false, startX = 0, startIdx = 0;
            stage.addEventListener('pointerdown', function(e){ dragging = true; startX = e.clientX; startIdx = idx; stage.style.cursor = 'grabbing'; });
            window.addEventListener('pointerup', function(){ dragging = false; stage.style.cursor = 'grab'; });
            stage.addEventListener('pointermove', function(e){
              if (!dragging) return;
              var step = Math.round((e.clientX - startX) / 14);
              if (step !== 0) show(startIdx + step);
            });
          })();
        </script>
      </div>`
    );
  }

  if (has3d && model3d) {
    const poster = model3d.poster_url || fallbackImageUrl;
    const iosAttr = model3d.usdz_url ? ` ios-src="${escHtml(model3d.usdz_url)}"` : '';
    const hiddenStyle = hasSpin ? 'display:none;' : '';
    parts.push(
      `<div id="vPane3d" style="${hiddenStyle}">
        <script type="module" src="https://ajax.googleapis.com/ajax/libs/model-viewer/3.5.0/model-viewer.min.js"></script>
        <div class="media-box" style="height:360px;">
          <model-viewer src="${escHtml(model3d.glb_url)}"${iosAttr} poster="${escHtml(poster)}" alt="${escHtml(itemName)} 3D model" ar ar-modes="webxr scene-viewer quick-look" camera-controls auto-rotate shadow-intensity="1" style="width:100%;height:360px;background:#0F1320;"></model-viewer>
        </div>
        <div style="margin-top:8px;font-size:.78rem;color:#94A3B8;">Pinch to zoom, drag to inspect all angles${model3d.is_beta ? ' &bull; AI 3D Preview (Beta, Owner Approved)' : ' &bull; View in AR on supported phones'}.</div>
      </div>`
    );
  }

  if (hasSpin && has3d) {
    parts.push(
      `<script>
        function showVisTab(tab){
          var ps = document.getElementById('vPaneSpin');
          var p3 = document.getElementById('vPane3d');
          var bs = document.getElementById('vTabSpin');
          var b3 = document.getElementById('vTab3d');
          if (!ps || !p3) return;
          var isSpin = tab === 'spin';
          ps.style.display = isSpin ? 'block' : 'none';
          p3.style.display = isSpin ? 'none' : 'block';
          if (bs) { bs.style.background = isSpin ? '#E5C07B' : '#1B2132'; bs.style.color = isSpin ? '#0B0D12' : '#F8FAFC'; }
          if (b3) { b3.style.background = isSpin ? '#1B2132' : '#E5C07B'; b3.style.color = isSpin ? '#F8FAFC' : '#0B0D12'; }
        }
      </script>`
    );
  }

  return parts.join('\n');
}
