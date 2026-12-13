import { DomainError } from '@7star/contracts';
import { renderToHtmlString, safeHtml, SevenStarApiClient } from '@7star/ui';
import {
  architectFeatureFilmProductionPlan,
  architectHookforgeStoryboard,
  FilmProductionSafetyPlan,
  HookforgeStoryboardPlan,
} from './index.ts';

function renderClientFilmPlanHtml(p: FilmProductionSafetyPlan): string {
  const normalizationItems =
    p.promptSanitizerReplacements.length > 0
      ? p.promptSanitizerReplacements.map((r) => safeHtml`<li>${r}</li>`)
      : [safeHtml`<li>Prompt passed regional minor-age, peril-metaphor, and diegetic-Foley audio checks cleanly.</li>`];

  const frag = safeHtml`
    <div style="margin-top:16px;">
      <div class="rail-grid">
        <div class="status-banner" style="margin:0;">
          <div class="muted">Gate #1: Canary Clip #1</div>
          <div class="metric-value">$${p.canaryShotCostUsd.toFixed(2)}</div>
          <span class="pill pill-gold">PAUSES AT AWAITING_CANARY</span>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">Full Film Est. Budget</div>
          <div class="metric-value">$${p.totalEstimatedCostUsd.toFixed(2)}</div>
          <div class="muted">${p.totalShots} shots (~${p.estimatedRuntimeMinutes}m · ${p.targetDimensions.width}x${p.targetDimensions.height})</div>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">R2V Continuity &amp; Breaker</div>
          <div style="font-weight:800;margin-top:6px;">${p.lookbookSheetsCount} Sheets (Max ${p.maxRefsPerShot}/shot)</div>
          <div class="muted">${p.consecutiveFailureCircuitBreaker}-Failure Circuit Breaker · $${p.lookbookEstCostUsd.toFixed(2)} casting</div>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">YouTube Quota &amp; Shield</div>
          <div style="font-weight:800;margin-top:6px;">${p.youtubeQuotaUnitsRequired} / 9,500 units</div>
          <span class="pill pill-emerald">containsSyntheticMedia=true · ${p.youtubeDefaultPrivacy}</span>
        </div>
      </div>
      <div class="status-banner" style="margin-top:12px;">
        <strong>Sanitized 16:9 Omni 1.2 Shot Prompt (${p.slug}):</strong>
        <p class="muted" style="margin:6px 0 8px;">${p.sanitizedSamplePrompt}</p>
        <ul class="muted" style="margin:0;padding-left:18px;">${normalizationItems}</ul>
      </div>
    </div>
  `;
  return renderToHtmlString(frag);
}

function renderClientHookforgeHtml(plan: HookforgeStoryboardPlan): string {
  const beatCards = plan.beats.map(
    (b) => safeHtml`
      <article class="card" style="padding:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <strong>Beat #${b.beatNumber} — ${b.label}</strong>
          <span class="pill pill-gold">${b.timecodeWindow}</span>
        </div>
        <p style="margin:0 0 8px;"><strong>Voice / Hook Caption:</strong> ${b.spokenOrCaptionLine}</p>
        <p class="muted" style="margin:0 0 6px;"><strong>Omni 1.2 Camera Prompt:</strong> ${b.cameraAndVisualPrompt}</p>
        <p class="muted" style="margin:0 0 6px;"><strong>Safe-Zone Overlay:</strong> ${b.safeZoneOverlayNote}</p>
        <p class="muted" style="margin:0;"><strong>Diegetic Audio Cue:</strong> ${b.audioFoleyCue}</p>
      </article>
    `
  );

  const frag = safeHtml`
    <div>
      <div class="rail-grid">
        <div class="status-banner" style="margin:0;">
          <div class="muted">Hook Retention Score</div>
          <div class="metric-value">${plan.retentionScore} / 100</div>
          <span class="pill pill-emerald">HOOK ${plan.retentionBreakdown.hookCuriosityScore} · RAIL ${plan.retentionBreakdown.paymentFrictionRemovalScore} · SAFE ${plan.retentionBreakdown.safeZoneReadabilityScore} · CTA ${plan.retentionBreakdown.singleActionCtaScore}</span>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">Approved Gemini Stack</div>
          <div style="font-weight:800;margin-top:6px;">${plan.models.videoModel}</div>
          <div class="muted">Voice: ${plan.models.voiceoverModel} · Poster: ${plan.models.posterModel}</div>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">Pay-First Destination</div>
          <div style="font-weight:700;margin-top:6px;word-break:break-all;">
            <a href="${plan.sanitizedCtaUrl}" style="color:var(--accent);" target="_blank" rel="noopener">${plan.sanitizedCtaUrl}</a>
          </div>
        </div>
      </div>
      <div class="grid-cards" style="margin-top:14px;">${beatCards}</div>
      <details class="status-banner" style="margin-top:14px;">
        <summary style="cursor:pointer;font-weight:700;">GA Interactions API Payload (POST /v1beta/interactions · URI Delivery)</summary>
        <pre style="margin:10px 0 0;white-space:pre-wrap;word-break:break-word;font-size:0.84rem;">${plan.omniInteractionsPayloadJson}</pre>
      </details>
    </div>
  `;
  return renderToHtmlString(frag);
}

function renderClientErrorBanner(code: string, message: string): string {
  return renderToHtmlString(
    safeHtml`<div class="status-banner" role="alert"><span class="pill pill-crimson">${code}</span> ${message}</div>`
  );
}

export function mountMediaStudioInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const n8nStudioApiUrl =
    document.body?.getAttribute('data-n8n-studio-api') ||
    'https://n8n.7starlabs.com/webhook/film-studio-api';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const alertEl = document.getElementById('studio-alert');
  const sessionPill = document.getElementById('studio-session-pill');
  const authSubmitBtn = document.getElementById('studio-auth-submit') as HTMLButtonElement | null;
  const passInput = document.getElementById('studio-pass') as HTMLInputElement | null;
  const toggleBtn = document.getElementById('studio-toggle-pass') as HTMLButtonElement | null;

  // -------------------------------------------------------------------------
  // Live AI Film Studio Director Command Deck (12h Signed Token on Cloudflare Origin)
  // -------------------------------------------------------------------------
  const DIRECTOR_TOKEN_KEY = '7star_film_director_token';
  let directorToken = '';
  let liveFilmsCache: Array<{
    slug: string;
    title: string;
    genre?: string;
    visualStyle?: string;
    status: string;
    spendUsd?: number;
    estBudgetUsd?: number;
    canaryApproved?: boolean;
    notes?: string;
    counts?: { total: number; done: number; failed: number; pending: number; submitted: number };
    shots?: Array<{
      id: number;
      shotNo: number;
      seqNo: number;
      status: string;
      attempts?: number;
      driveFileId?: string;
      errorNote?: string;
      videoPrompt?: string;
    }>;
  }> = [];
  let expandedSlug = '';

  const livePill = document.getElementById('live-director-pill');
  const liveStatus = document.getElementById('live-director-status');
  const liveDeck = document.getElementById('live-director-deck');
  const liveLoginForm = document.getElementById('live-director-login-form') as HTMLFormElement | null;
  const livePwdInput = document.getElementById('live-director-password') as HTMLInputElement | null;
  const liveUnlockBtn = document.getElementById('live-director-unlock-btn') as HTMLButtonElement | null;
  const liveRefreshBtn = document.getElementById('live-director-refresh') as HTMLButtonElement | null;
  const liveRevokeBtn = document.getElementById('live-director-revoke-all') as HTMLButtonElement | null;
  const liveLockBtn = document.getElementById('live-director-lock') as HTMLButtonElement | null;

  const setLiveStatus = (msg: string) => {
    if (liveStatus) liveStatus.textContent = msg;
  };
  const setLiveAuthUi = (unlocked: boolean, label?: string) => {
    if (livePill) {
      livePill.textContent = label ?? (unlocked ? 'DIRECTOR VAULT: 12H SIGNED TOKEN' : 'DIRECTOR VAULT: LOCKED');
      livePill.className = unlocked ? 'pill pill-emerald' : 'pill';
    }
    if (liveLoginForm) liveLoginForm.hidden = unlocked;
    if (liveRefreshBtn) liveRefreshBtn.hidden = !unlocked;
    if (liveRevokeBtn) liveRevokeBtn.hidden = !unlocked;
    if (liveLockBtn) liveLockBtn.hidden = !unlocked;
  };

  const lockLiveDeck = (msg: string) => {
    directorToken = '';
    liveFilmsCache = [];
    expandedSlug = '';
    try {
      sessionStorage.removeItem(DIRECTOR_TOKEN_KEY);
    } catch {
      // ignore storage errors
    }
    setLiveAuthUi(false);
    if (liveDeck) liveDeck.innerHTML = '';
    setLiveStatus(msg);
  };

  async function callLiveDirectorApi<T extends Record<string, unknown>>(
    action: string,
    extra: Record<string, unknown> = {}
  ): Promise<T & { ok?: boolean; error?: string; message?: string }> {
    const payload: Record<string, unknown> = { action, ...extra };
    if (directorToken && action !== 'login' && !payload.token) {
      payload.token = directorToken;
    }
    const resp = await fetch(n8nStudioApiUrl, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await resp.json().catch(() => ({
      ok: false,
      message: `Unexpected server response (${resp.status})`,
    }))) as T & { ok?: boolean; error?: string; message?: string };
    return data;
  }

  function renderLiveDirectorDeck(): void {
    if (!liveDeck) return;
    if (!liveFilmsCache.length) {
      liveDeck.innerHTML = renderToHtmlString(
        safeHtml`<div class="status-banner">No films found in slate yet.</div>`
      );
      return;
    }
    const cards = liveFilmsCache.map((f) => {
      const c = f.counts ?? { total: 0, done: 0, failed: 0, pending: 0, submitted: 0 };
      const spend = Number(f.spendUsd ?? 0).toFixed(2);
      const budget = Number(f.estBudgetUsd ?? 0).toFixed(2);
      const isExpanded = expandedSlug === f.slug;
      const shots = Array.isArray(f.shots) ? f.shots : [];
      const shotRows = isExpanded
        ? shots.slice(0, 60).map(
            (s) => safeHtml`
              <div class="status-banner" style="margin:8px 0;padding:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong>Shot #${s.shotNo} · Seq ${s.seqNo}</strong>
                  <span class="pill ${s.status === 'done' ? 'pill-emerald' : s.status === 'failed' ? 'pill-crimson' : 'pill-gold'}">${s.status.toUpperCase()}</span>
                </div>
                ${s.errorNote ? safeHtml`<p class="muted" style="margin:6px 0;color:#fca5a5;">${s.errorNote}</p>` : safeHtml``}
                <label for="live-shot-prompt-${s.id}" style="display:block;font-size:0.82rem;margin-top:6px;">Shot #${s.shotNo} Prompt</label>
                <textarea id="live-shot-prompt-${s.id}" rows="2" style="width:100%;margin-top:4px;">${s.videoPrompt ?? ''}</textarea>
                <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-secondary" data-live-action="save_shot" data-slug="${f.slug}" data-shot-id="${s.id}" data-shot-status="${s.status}">Save &amp; Re-Render Shot #${s.shotNo}</button>
                  ${s.driveFileId ? safeHtml`<a class="btn btn-secondary" href="https://drive.google.com/file/d/${s.driveFileId}/view" target="_blank" rel="noopener">Open Clip in Drive</a>` : safeHtml``}
                </div>
              </div>
            `
          )
        : [];

      return safeHtml`
        <article class="card" style="padding:16px;margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div>
              <strong>${f.title}</strong>
              <span class="pill pill-gold" style="margin-left:8px;">${f.status}</span>
              <div class="muted" style="font-size:0.86rem;margin-top:4px;">
                ${f.visualStyle ?? ''} · ${f.genre ?? ''} · ${c.done}/${c.total} done · ${c.submitted} in-flight · ${c.failed} failed · Spend $${spend} / ~$${budget}
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${f.status === 'awaiting_canary' ? safeHtml`<button type="button" class="btn btn-primary" data-live-action="approve_canary" data-slug="${f.slug}">Approve Canary &amp; Unlock 3x</button>` : safeHtml``}
              ${f.status === 'awaiting_approval' ? safeHtml`<button type="button" class="btn btn-primary" data-live-action="approve_render" data-slug="${f.slug}">Approve Canary Clip #1</button>` : safeHtml``}
              ${c.failed > 0 ? safeHtml`<button type="button" class="btn btn-secondary" data-live-action="retry_failed_shots" data-slug="${f.slug}">Retry ${c.failed} Failed</button>` : safeHtml``}
              ${f.status === 'rendering' ? safeHtml`<button type="button" class="btn btn-secondary" data-live-action="pause_render" data-slug="${f.slug}">Pause Render</button>` : safeHtml``}
              <button type="button" class="btn btn-secondary" data-live-action="toggle_shots" data-slug="${f.slug}">${isExpanded ? 'Hide Shots' : `Inspect Shots (${c.total})`}</button>
            </div>
          </div>
          ${f.notes ? safeHtml`<p class="muted" style="margin:8px 0 0;font-size:0.86rem;">${f.notes}</p>` : safeHtml``}
          ${isExpanded ? safeHtml`<div style="margin-top:10px;">${shotRows}</div>` : safeHtml``}
        </article>
      `;
    });
    liveDeck.innerHTML = renderToHtmlString(safeHtml`<div>${cards}</div>`);
  }

  async function refreshLiveDirectorSlate(): Promise<void> {
    if (!directorToken) return;
    setLiveStatus('Syncing live Film Studio slate from n8n...');
    try {
      const res = await callLiveDirectorApi<{ films?: typeof liveFilmsCache; auth?: { tokenVersion?: number } }>('studio_data');
      if (!res.ok) {
        if (res.error === 'unauthorized' || res.error === 'session_expired' || res.error === 'session_revoked') {
          lockLiveDeck(res.message || 'Session expired or revoked. Please sign in again.');
          return;
        }
        setLiveStatus(res.message || 'Could not load live slate.');
        return;
      }
      liveFilmsCache = Array.isArray(res.films) ? res.films : [];
      setLiveAuthUi(true, `DIRECTOR VAULT: ACTIVE (TV=${res.auth?.tokenVersion ?? 1})`);
      setLiveStatus(`Synced ${liveFilmsCache.length} film project(s) at ${new Date().toLocaleTimeString()} via zero-sandbox HTTPS origin.`);
      renderLiveDirectorDeck();
    } catch (err) {
      setLiveStatus(`Live slate sync failed: ${err instanceof Error ? err.message : 'Network error'}`);
    }
  }

  if (liveLoginForm) {
    liveLoginForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pwd = livePwdInput?.value.trim() ?? '';
      if (!pwd) return;
      if (liveUnlockBtn) {
        liveUnlockBtn.disabled = true;
        liveUnlockBtn.textContent = 'Signing in...';
      }
      setLiveStatus('Authenticating against filmStudioAuth vault...');
      try {
        const res = await callLiveDirectorApi<{ token?: string }>('login', { password: pwd });
        if (!res.ok || !res.token) {
          setLiveStatus(res.message || 'Invalid Director Studio Password.');
        } else {
          directorToken = res.token;
          if (livePwdInput) livePwdInput.value = '';
          try {
            sessionStorage.setItem(DIRECTOR_TOKEN_KEY, directorToken);
          } catch {
            // ignore
          }
          await refreshLiveDirectorSlate();
        }
      } catch (err) {
        setLiveStatus(`Authentication error: ${err instanceof Error ? err.message : 'Network error'}`);
      } finally {
        if (liveUnlockBtn) {
          liveUnlockBtn.disabled = false;
          liveUnlockBtn.textContent = 'Unlock Live Film Slate';
        }
      }
    });
  }

  if (liveRefreshBtn) liveRefreshBtn.addEventListener('click', () => { void refreshLiveDirectorSlate(); });
  if (liveLockBtn) liveLockBtn.addEventListener('click', () => lockLiveDeck('Director session locked locally.'));
  if (liveRevokeBtn) {
    liveRevokeBtn.addEventListener('click', async () => {
      if (!directorToken) return;
      if (!confirm('Revoke all active Director & Progress Tracker sessions across every device?')) return;
      const res = await callLiveDirectorApi('logout_all');
      lockLiveDeck(res.ok ? 'All sessions globally revoked (tokenVersion incremented).' : (res.message || 'Revocation failed.'));
    });
  }

  if (liveDeck) {
    liveDeck.addEventListener('click', async (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest('[data-live-action]') as HTMLElement | null;
      if (!target) return;
      const action = target.getAttribute('data-live-action') || '';
      const slug = target.getAttribute('data-slug') || '';
      if (action === 'toggle_shots') {
        expandedSlug = expandedSlug === slug ? '' : slug;
        renderLiveDirectorDeck();
        return;
      }
      if (action === 'save_shot') {
        const shotId = Number(target.getAttribute('data-shot-id') || 0);
        const curStatus = target.getAttribute('data-shot-status') || '';
        const ta = document.getElementById(`live-shot-prompt-${shotId}`) as HTMLTextAreaElement | null;
        const videoPrompt = ta?.value.trim() ?? '';
        if (!shotId || !videoPrompt) return;
        if (curStatus === 'done' && !confirm('Re-render an already finished clip? This clears its Drive link and consumes 1 render credit.')) {
          return;
        }
        const res = await callLiveDirectorApi('update_shot_prompt', { slug, shotId, videoPrompt });
        setLiveStatus(res.ok ? `Shot #${shotId} updated & requeued!` : (res.message || 'Could not update shot.'));
        await refreshLiveDirectorSlate();
        return;
      }
      if (action === 'approve_canary' || action === 'approve_render' || action === 'retry_failed_shots' || action === 'pause_render') {
        if (!confirm(`Confirm action "${action}" on ${slug}?`)) return;
        const res = await callLiveDirectorApi(action, { slug });
        setLiveStatus(res.ok ? `Action "${action}" applied to ${slug}.` : (res.message || `Action "${action}" failed.`));
        await refreshLiveDirectorSlate();
      }
    });
  }

  try {
    const saved = sessionStorage.getItem(DIRECTOR_TOKEN_KEY);
    if (saved) {
      directorToken = saved;
      void refreshLiveDirectorSlate();
    }
  } catch {
    // ignore storage errors
  }

  let pendingMfaToken: string | null = null;
  const setAlert = (msg: string) => {
    if (alertEl) alertEl.textContent = msg;
  };
  const setSessionState = (label: string, active: boolean) => {
    if (!sessionPill) return;
    sessionPill.textContent = label;
    sessionPill.className = active ? 'pill pill-emerald' : 'pill';
  };

  if (toggleBtn && passInput) {
    toggleBtn.addEventListener('click', () => {
      const next = passInput.type === 'password' ? 'text' : 'password';
      passInput.type = next;
      toggleBtn.textContent = next === 'password' ? 'Show' : 'Hide';
    });
  }

  const loginForm = document.getElementById('studio-login-form') as HTMLFormElement | null;
  if (loginForm) {
    loginForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(loginForm);
      const totpCode = String(fd.get('totpCode') ?? '').trim();
      const tenantSlug = String(fd.get('tenantSlug') ?? '').trim();
      if (!tenantSlug) {
        setAlert('Enter your Workspace Code before authenticating.');
        return;
      }

      if (authSubmitBtn) {
        authSubmitBtn.disabled = true;
        authSubmitBtn.textContent = 'Verifying...';
      }

      try {
        if (pendingMfaToken && totpCode) {
          const res = await client.requestJson<{
            accessToken?: string;
            refreshToken?: string;
            data?: { accessToken?: string; refreshToken?: string };
          }>({
            method: 'POST',
            path: '/v1/auth/2fa/verify-login',
            body: { mfaChallengeToken: pendingMfaToken, code: totpCode },
          });
          const token = res.data?.accessToken ?? res.accessToken;
          if (!token) throw new Error('Missing access token from 2FA verification.');
          pendingMfaToken = null;
          client.setSessionTokens({
            accessToken: token,
            refreshToken: res.data?.refreshToken ?? res.refreshToken ?? null,
          });
          setSessionState(`SESSION: ${tenantSlug.toUpperCase()} (2FA)`, true);
          setAlert(`Hookforge & AI Film Studio 2FA verified — producer session active for '${tenantSlug}'.`);
          return;
        }

        const res = await client.requestJson<{
          mfaRequired?: boolean;
          mfaChallengeToken?: string;
          accessToken?: string;
          refreshToken?: string;
          data?: {
            mfaRequired?: boolean;
            mfaChallengeToken?: string;
            accessToken?: string;
            refreshToken?: string;
          };
        }>({
          method: 'POST',
          path: '/v1/auth/login',
          body: {
            tenantSlug,
            username: String(fd.get('username') ?? '').trim(),
            password: String(fd.get('password') ?? ''),
            deviceLabel: '7Star Hookforge & AI Film Studio',
          },
        });
        const payload = res.data ?? res;
        if (payload.mfaRequired && payload.mfaChallengeToken) {
          pendingMfaToken = payload.mfaChallengeToken;
          setSessionState('SESSION: AWAITING 2FA', false);
          setAlert('Enter your 6-digit 2FA Authenticator code and click Authenticate Studio again.');
          return;
        }
        if (!payload.accessToken) throw new Error('Authentication failed.');
        client.setSessionTokens({
          accessToken: payload.accessToken,
          refreshToken: payload.refreshToken ?? null,
        });
        setSessionState(`SESSION: ${tenantSlug.toUpperCase()}`, true);
        setAlert(`Authenticated into Hookforge & AI Film Studio for workspace '${tenantSlug}'.`);
      } catch (err) {
        setSessionState('SESSION: AUTH ERROR', false);
        setAlert(err instanceof Error ? err.message : 'Sign-in failed.');
      } finally {
        if (authSubmitBtn) {
          authSubmitBtn.disabled = false;
          authSubmitBtn.textContent = pendingMfaToken ? 'Verify 2FA Code' : 'Authenticate Studio';
        }
      }
    });
  }

  const filmForm = document.getElementById('studio-film-form') as HTMLFormElement | null;
  if (filmForm) {
    filmForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const outEl = document.getElementById('studio-film-output');
      if (!outEl) return;
      const fd = new FormData(filmForm);
      try {
        const plan = architectFeatureFilmProductionPlan({
          title: String(fd.get('title') ?? ''),
          genre: String(fd.get('genre') ?? ''),
          visualStyle: String(fd.get('visualStyle') ?? 'Realistic Cinematic'),
          targetSequences: Number(fd.get('targetSequences') ?? 21),
          resolution: String(fd.get('resolution') ?? '1080p'),
          castCount: Number(fd.get('castCount') ?? 3),
          locationCount: Number(fd.get('locationCount') ?? 4),
          publishYoutubeShorts: String(fd.get('publishYoutubeShorts') ?? 'no') === 'yes',
          sampleShotPrompt: String(fd.get('sampleShotPrompt') ?? ''),
        });
        outEl.innerHTML = renderClientFilmPlanHtml(plan);
        setAlert(
          `Audited "${plan.title}": Canary Clip #1 = $${plan.canaryShotCostUsd.toFixed(2)}, Full ${plan.totalShots}-shot ${plan.resolution.toUpperCase()} budget = $${plan.totalEstimatedCostUsd.toFixed(2)}.`
        );
      } catch (err) {
        const code = err instanceof DomainError ? err.code : 'INVALID_INPUT';
        const msg = err instanceof Error ? err.message : 'Could not compute film production plan.';
        outEl.innerHTML = renderClientErrorBanner(code, msg);
      }
    });
  }

  const briefForm = document.getElementById('studio-brief-form') as HTMLFormElement | null;
  if (briefForm) {
    briefForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const outEl = document.getElementById('studio-output');
      if (!outEl) return;
      const fd = new FormData(briefForm);
      try {
        const storyboard = architectHookforgeStoryboard({
          brandName: String(fd.get('brandName') ?? ''),
          offer: String(fd.get('offer') ?? ''),
          tone: String(fd.get('tone') ?? 'nairobi_exec'),
          duration: String(fd.get('duration') ?? '30s'),
          paymentRail: String(fd.get('paymentRail') ?? 'mpesa_stk'),
          ctaUrl: String(fd.get('ctaUrl') ?? ''),
        });
        outEl.innerHTML = renderClientHookforgeHtml(storyboard);
        setAlert(
          `Generated ${storyboard.duration} 9:16 Hookforge Storyboard for "${storyboard.brandName}" (Retention Score: ${storyboard.retentionScore}/100).`
        );
      } catch (err) {
        const code = err instanceof DomainError ? err.code : 'INVALID_BRIEF';
        const msg = err instanceof Error ? err.message : 'Could not generate Hookforge storyboard.';
        outEl.innerHTML = renderClientErrorBanner(code, msg);
      }
    });
  }
}

mountMediaStudioInteractive();
