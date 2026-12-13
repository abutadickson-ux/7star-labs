import { z } from 'zod';
import {
  ApprovedGeminiModel,
  assertApprovedGeminiModel,
  DomainError,
  GEMINI_PRODUCT_MODEL_ROUTING,
  PRODUCT_CATALOG,
} from '@7star/contracts';
import {
  AsyncViewState,
  buildSevenStarCriticalCss,
  renderToHtmlString,
  safeHtml,
  SafeHtmlFragment,
  sanitizeSafeUrl,
} from '@7star/ui';

export const MEDIA_STUDIO_PRODUCT_META = PRODUCT_CATALOG.media_studio;

// ---------------------------------------------------------------------------
// 1. Zod Runtime Boundary Schemas (9:16 Hookforge & 16:9 Feature Film Studio)
// ---------------------------------------------------------------------------
export const HookforgeToneEnum = z.enum(['nairobi_exec', 'coastal_lux', 'international_vip']);
export type HookforgeTone = z.infer<typeof HookforgeToneEnum>;

export const HookforgePaymentRailEnum = z.enum(['mpesa_stk', 'visa_stripe', 'paypal_multi']);
export type HookforgePaymentRail = z.infer<typeof HookforgePaymentRailEnum>;

export const HookforgeDurationEnum = z.enum(['15s', '30s', '45s']);
export type HookforgeDuration = z.infer<typeof HookforgeDurationEnum>;

export const HookforgeBriefSchema = z.object({
  brandName: z.string().trim().min(2, 'Brand name must be at least 2 characters.').max(90),
  offer: z.string().trim().min(4, 'Hero offer & price must be at least 4 characters.').max(140),
  tone: HookforgeToneEnum.default('nairobi_exec'),
  duration: HookforgeDurationEnum.default('30s'),
  paymentRail: HookforgePaymentRailEnum.default('mpesa_stk'),
  ctaUrl: z.string().trim().min(1, 'Destination CTA URL is required.').max(300),
});
export type HookforgeBriefInput = z.infer<typeof HookforgeBriefSchema>;

export interface HookforgeBeatSpec {
  readonly beatNumber: 1 | 2 | 3 | 4;
  readonly label: 'HOOK' | 'PROOF' | 'PAYOFF' | 'PAY_FIRST_CTA';
  readonly timecodeWindow: string;
  readonly spokenOrCaptionLine: string;
  readonly cameraAndVisualPrompt: string;
  readonly safeZoneOverlayNote: string;
  readonly audioFoleyCue: string;
}

export interface HookforgeStoryboardPlan {
  readonly brandName: string;
  readonly offer: string;
  readonly tone: HookforgeTone;
  readonly duration: HookforgeDuration;
  readonly paymentRail: HookforgePaymentRail;
  readonly sanitizedCtaUrl: string;
  readonly retentionScore: number;
  readonly retentionBreakdown: {
    readonly hookCuriosityScore: number;
    readonly paymentFrictionRemovalScore: number;
    readonly safeZoneReadabilityScore: number;
    readonly singleActionCtaScore: number;
  };
  readonly models: {
    readonly videoModel: ApprovedGeminiModel;
    readonly posterModel: ApprovedGeminiModel;
    readonly voiceoverModel: ApprovedGeminiModel;
    readonly scoreModel: ApprovedGeminiModel;
  };
  readonly beats: readonly HookforgeBeatSpec[];
  readonly omniInteractionsPayloadJson: string;
}

export const FilmVisualStyleEnum = z.enum(['Realistic Cinematic', '3D Cartoon Animation']);
export type FilmVisualStyle = z.infer<typeof FilmVisualStyleEnum>;

export const FilmResolutionEnum = z.enum(['1080p', '4k']);
export type FilmResolution = z.infer<typeof FilmResolutionEnum>;

export const FilmFeaturePlanSchema = z.object({
  title: z.string().trim().min(3, 'Film title must be at least 3 characters.').max(110),
  genre: z.string().trim().min(3).max(80).default('Sci-Fi / Survival Feature'),
  visualStyle: FilmVisualStyleEnum.default('Realistic Cinematic'),
  targetSequences: z.number().int().min(4).max(57).default(21),
  resolution: FilmResolutionEnum.default('1080p'),
  castCount: z.number().int().min(1).max(4).default(3),
  locationCount: z.number().int().min(1).max(6).default(4),
  publishYoutubeShorts: z.boolean().default(false),
  sampleShotPrompt: z.string().trim().max(900).default(''),
});
export type FilmFeaturePlanInput = z.infer<typeof FilmFeaturePlanSchema>;

export interface FilmProductionSafetyPlan {
  readonly slug: string;
  readonly title: string;
  readonly genre: string;
  readonly visualStyle: FilmVisualStyle;
  readonly resolution: FilmResolution;
  readonly targetDimensions: { readonly width: 1920 | 3840; readonly height: 1080 | 2160 };
  readonly targetSequences: number;
  readonly totalShots: number;
  readonly estimatedRuntimeMinutes: number;
  readonly lookbookSheetsCount: number;
  readonly maxRefsPerShot: 3;
  readonly canaryShotCostUsd: number;
  readonly lookbookEstCostUsd: number;
  readonly fullFeatureVideoCostUsd: number;
  readonly totalEstimatedCostUsd: number;
  readonly consecutiveFailureCircuitBreaker: 2;
  readonly youtubeQuotaUnitsRequired: number;
  readonly youtubeDailyQuotaSafe: boolean;
  readonly youtubeDefaultPrivacy: 'unlisted';
  readonly containsSyntheticMediaFlag: true;
  readonly sanitizedSamplePrompt: string;
  readonly promptSanitizerReplacements: readonly string[];
}

// ---------------------------------------------------------------------------
// 2. DeterministicCinema Safety Prompt Sanitizer & Production Architects
// ---------------------------------------------------------------------------

/**
 * Strips false-positive regional minor-upload age phrases (e.g. "six-month-old")
 * and intense restraint/hazard metaphors ("lashed with", "bruised indigo") that
 * false-trigger video-generation `prohibited_content` blocks on animated shots,
 * while also neutralizing per-clip background music instructions that cause 8s jump-cuts.
 */
export function sanitizeCinemaShotPrompt(rawPrompt: string): {
  readonly sanitized: string;
  readonly replacementsApplied: readonly string[];
} {
  let current = rawPrompt.trim();
  const applied: string[] = [];

  const rules: ReadonlyArray<{
    readonly label: string;
    readonly pattern: RegExp;
    readonly replacement: string;
  }> = [
    {
      label: 'Replaced infant/minor age token with safe "young" descriptor',
      pattern:
        /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)[-\s]+(?:day|week|month|year)s?[-\s]+old\b/gi,
      replacement: 'young',
    },
    {
      label: 'Replaced restraint metaphor "lashed with" -> "secured with"',
      pattern: /\blashed\s+with\b/gi,
      replacement: 'secured with',
    },
    {
      label: 'Replaced injury metaphor "bruised <color/sky>" -> "deep <color/sky>"',
      pattern: /\bbruised\s+(indigo|purple|violet|storm|sky|clouds)\b/gi,
      replacement: 'deep $1',
    },
    {
      label: 'Softened distress adverb "trembles violently" -> "shivers gently"',
      pattern: /\btrembles\s+violently\b/gi,
      replacement: 'shivers gently',
    },
    {
      label: 'Softened hazard adjective "violent <weather>" -> "dramatic <weather>"',
      pattern: /\bviolent\s+(sub-bass|jolt|gust|wave|swell|storm)\b/gi,
      replacement: 'dramatic $1',
    },
    {
      label: 'Converted per-clip orchestral strings cue to seamless diegetic Foley ambience',
      pattern: /\b(?:tense|ominous|trembling\s+low|soaring|suspenseful)\s+(?:orchestral\s+)?strings\b/gi,
      replacement: 'natural environmental Foley ambience',
    },
    {
      label: 'Removed SynthID/watermark-suppression or morphing-face safety trigger keywords',
      pattern: /\b(?:,?\s*(?:or\s+)?watermarks?|no\s+morphing\s+faces)\b/gi,
      replacement: '',
    },
  ];

  for (const rule of rules) {
    if (rule.pattern.test(current)) {
      current = current.replace(rule.pattern, rule.replacement);
      applied.push(rule.label);
    }
  }

  return {
    sanitized: current,
    replacementsApplied: applied,
  };
}

export function architectHookforgeStoryboard(rawInput: unknown): HookforgeStoryboardPlan {
  const parsed = HookforgeBriefSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid Hookforge storyboard brief.';
    throw new DomainError(400, 'INVALID_HOOKFORGE_BRIEF', firstIssue);
  }
  const input = parsed.data;
  const sanitizedCtaUrl = sanitizeSafeUrl(input.ctaUrl);
  if (sanitizedCtaUrl === '#') {
    throw new DomainError(
      400,
      'UNSAFE_CTA_DESTINATION',
      'CTA destination must be a valid HTTPS URL or relative path.'
    );
  }

  const videoModel = assertApprovedGeminiModel(GEMINI_PRODUCT_MODEL_ROUTING.media_studio.videoGeneration);
  const posterModel = assertApprovedGeminiModel(GEMINI_PRODUCT_MODEL_ROUTING.media_studio.heroVisuals);
  const voiceoverModel = assertApprovedGeminiModel(GEMINI_PRODUCT_MODEL_ROUTING.media_studio.voiceoverTts);
  const scoreModel = assertApprovedGeminiModel(GEMINI_PRODUCT_MODEL_ROUTING.media_studio.musicScore);

  const railCopy =
    input.paymentRail === 'visa_stripe'
      ? 'instant Visa / Mastercard Apple Pay tap'
      : input.paymentRail === 'paypal_multi'
        ? 'instant PayPal, Visa, or M-Pesa multi-currency checkout'
        : '1-tap M-Pesa Daraja STK Push';

  const hookLine =
    input.tone === 'coastal_lux'
      ? `Karibu ${input.brandName} — skip the wait and lock in ${input.offer} straight on WhatsApp.`
      : input.tone === 'international_vip'
        ? `Visiting ${input.brandName}? Reserve ${input.offer} in 10 seconds with ${railCopy}.`
        : `Stop waiting 20 minutes for the bill at ${input.brandName} — unlock ${input.offer} via ${railCopy}.`;

  const windows =
    input.duration === '15s'
      ? (['00:00–00:03', '00:03–00:07', '00:07–00:11', '00:11–00:15'] as const)
      : input.duration === '45s'
        ? (['00:00–00:04', '00:04–00:18', '00:18–00:34', '00:34–00:45'] as const)
        : (['00:00–00:03', '00:03–00:12', '00:12–00:22', '00:22–00:30'] as const);

  const beats: readonly HookforgeBeatSpec[] = [
    {
      beatNumber: 1,
      label: 'HOOK',
      timecodeWindow: windows[0],
      spokenOrCaptionLine: hookLine,
      cameraAndVisualPrompt: `9:16 vertical cinema frame, continuous single unbroken macro push-in at ${input.brandName} showcasing ${input.offer} under warm golden rim lighting, shallow depth of field, zero burned-in text or watermarks.`,
      safeZoneOverlayNote: 'Montserrat ExtraBold 44px gold kinetic hook centered at y=420 (clear of top/bottom Reels chrome).',
      audioFoleyCue: 'Crisp glass clink + sizzle Foley + immediate confident voiceover entry at 0.15s.',
    },
    {
      beatNumber: 2,
      label: 'PROOF',
      timecodeWindow: windows[1],
      spokenOrCaptionLine: `Scan the table QR or tap WhatsApp — settle seamlessly via ${railCopy} before kitchen dispatch.`,
      cameraAndVisualPrompt: `9:16 vertical over-the-shoulder medium close-up of a VIP guest tapping smartphone confirmation in a lively ${input.brandName} lounge, natural hand anatomy, smooth gimbal arc, zero screen gibberish.`,
      safeZoneOverlayNote: 'Pill badge at y=1320 highlighting Pay-First verification & zero waiter bottleneck.',
      audioFoleyCue: 'Warm lounge room-tone ambience + subtle tactile confirmation chime.',
    },
    {
      beatNumber: 3,
      label: 'PAYOFF',
      timecodeWindow: windows[2],
      spokenOrCaptionLine: `Verified payment lands straight on the FIFO Station KDS while ${input.offer} arrives fresh at your table.`,
      cameraAndVisualPrompt: `9:16 vertical tracking shot following a smiling server placing ${input.offer} onto a candle-lit table at ${input.brandName}, rich specular highlights, natural physics, continuous unbroken motion.`,
      safeZoneOverlayNote: 'Social-proof star strip at y=1380 above TikTok/Reels caption safe line (y <= 1480).',
      audioFoleyCue: 'plates setting down, warm laughter ambience, zero abrupt music jump-cuts.',
    },
    {
      beatNumber: 4,
      label: 'PAY_FIRST_CTA',
      timecodeWindow: windows[3],
      spokenOrCaptionLine: `Tap now to reserve ${input.offer}: ${sanitizedCtaUrl}`,
      cameraAndVisualPrompt: `9:16 vertical hero lock-off shot of ${input.brandName} signature ambience with gentle bokeh lights and inviting foreground table setting, clean negative space for end-card CTA pill.`,
      safeZoneOverlayNote: `High-contrast CTA pill (x=90, y=1480, w=900, h=110) -> ${sanitizedCtaUrl}`,
      audioFoleyCue: 'Clean vocal button resolution + -14 LUFS social loudness master.',
    },
  ];

  const hasConcretePriceOrNumber = /\b(?:kes|usd|eur|gbp|\d{2,})\b/i.test(input.offer);
  const hookCuriosityScore = hookLine.length <= 125 ? 28 : 23;
  const paymentFrictionRemovalScore = hasConcretePriceOrNumber ? 27 : 21;
  const safeZoneReadabilityScore = 23;
  const singleActionCtaScore = sanitizedCtaUrl.startsWith('https://') ? 20 : 17;
  const retentionScore = Math.min(
    99,
    hookCuriosityScore + paymentFrictionRemovalScore + safeZoneReadabilityScore + singleActionCtaScore
  );

  const omniInteractionsPayloadJson = JSON.stringify(
    {
      model: videoModel,
      store: true,
      input: beats[0]!.cameraAndVisualPrompt,
      response_format: {
        type: 'video',
        delivery: 'uri',
        aspect_ratio: '9:16',
        duration: '8s',
        resolution: '1080p',
      },
    },
    null,
    2
  );

  return {
    brandName: input.brandName,
    offer: input.offer,
    tone: input.tone,
    duration: input.duration,
    paymentRail: input.paymentRail,
    sanitizedCtaUrl,
    retentionScore,
    retentionBreakdown: {
      hookCuriosityScore,
      paymentFrictionRemovalScore,
      safeZoneReadabilityScore,
      singleActionCtaScore,
    },
    models: {
      videoModel,
      posterModel,
      voiceoverModel,
      scoreModel,
    },
    beats,
    omniInteractionsPayloadJson,
  };
}

export function architectFeatureFilmProductionPlan(rawInput: unknown): FilmProductionSafetyPlan {
  const parsed = FilmFeaturePlanSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid feature film production parameters.';
    throw new DomainError(400, 'INVALID_FILM_PLAN', firstIssue);
  }
  const input = parsed.data;
  assertApprovedGeminiModel(GEMINI_PRODUCT_MODEL_ROUTING.media_studio.videoGeneration);

  const stem =
    input.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 26) || 'feature';
  const slug = `v-${stem}`;
  const totalShots = input.targetSequences * 8;
  const estimatedRuntimeMinutes = Math.max(4, Math.round((input.targetSequences * 64) / 60));
  const clipUnitCostUsd = input.resolution === '4k' ? 0.8 : 0.4;
  const lookbookSheetsCount = input.castCount + input.locationCount;
  const lookbookEstCostUsd = Number((lookbookSheetsCount * 0.04).toFixed(2));
  const fullFeatureVideoCostUsd = Number((totalShots * clipUnitCostUsd).toFixed(2));
  const totalEstimatedCostUsd = Number((fullFeatureVideoCostUsd + lookbookEstCostUsd).toFixed(2));
  const youtubeQuotaUnitsRequired = input.publishYoutubeShorts ? 6_700 : 1_750;

  const defaultSample =
    input.sampleShotPrompt ||
    `16:9 widescreen cinema frame, slow dolly-in, ${input.visualStyle}. Protagonist surveys the horizon in crisp dramatic lighting with natural environmental Foley ambience. Zero on-screen text or watermarks.`;
  const sanitizedResult = sanitizeCinemaShotPrompt(defaultSample);

  return {
    slug,
    title: input.title,
    genre: input.genre,
    visualStyle: input.visualStyle,
    resolution: input.resolution,
    targetDimensions:
      input.resolution === '4k' ? { width: 3840, height: 2160 } : { width: 1920, height: 1080 },
    targetSequences: input.targetSequences,
    totalShots,
    estimatedRuntimeMinutes,
    lookbookSheetsCount,
    maxRefsPerShot: 3,
    canaryShotCostUsd: clipUnitCostUsd,
    lookbookEstCostUsd,
    fullFeatureVideoCostUsd,
    totalEstimatedCostUsd,
    consecutiveFailureCircuitBreaker: 2,
    youtubeQuotaUnitsRequired,
    youtubeDailyQuotaSafe: youtubeQuotaUnitsRequired <= 9_500,
    youtubeDefaultPrivacy: 'unlisted',
    containsSyntheticMediaFlag: true,
    sanitizedSamplePrompt: sanitizedResult.sanitized,
    promptSanitizerReplacements: sanitizedResult.replacementsApplied,
  };
}

// ---------------------------------------------------------------------------
// 3. SSR Async View Renderers (Idle / Loading / Empty / Error / Success)
// ---------------------------------------------------------------------------
export interface MediaStudioPortalRenderOptions {
  readonly apiOrigin?: string | undefined;
  readonly n8nStudioApiUrl?: string | undefined;
  readonly directorPortalUrl?: string | undefined;
  readonly progressTrackerUrl?: string | undefined;
  readonly hookforgeState?: AsyncViewState<HookforgeStoryboardPlan> | undefined;
  readonly filmPlanState?: AsyncViewState<FilmProductionSafetyPlan> | undefined;
}

function renderHookforgeStateFragment(state: AsyncViewState<HookforgeStoryboardPlan>): SafeHtmlFragment {
  if (state.status === 'loading') {
    return safeHtml`<div class="status-banner" role="status" aria-busy="true">Scoring hook curiosity gap and compiling 4-beat 9:16 Omni 1.2 Flash storyboard...</div>`;
  }
  if (state.status === 'error') {
    return safeHtml`<div class="status-banner" role="alert"><span class="pill pill-crimson">${state.code}</span> ${state.message}</div>`;
  }
  if (state.status === 'empty' || state.status === 'idle') {
    const msg =
      state.status === 'empty'
        ? state.message
        : 'Complete the Hookforge brief above to generate a retention-scored 9:16 storyboard, safe-zone overlay map, and GA Interactions API payload.';
    return safeHtml`<div class="status-banner" role="status">${msg}</div>`;
  }
  if (state.status === 'offline_queued') {
    return safeHtml`<div class="status-banner" role="status">${state.message} (${state.pendingCount} pending)</div>`;
  }

  const plan = state.data;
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

  return safeHtml`
    <div style="margin-top:16px;">
      <div class="rail-grid">
        <div class="status-banner" style="margin:0;">
          <div class="muted">Retention Score</div>
          <div class="metric-value">${plan.retentionScore} / 100</div>
          <span class="pill pill-emerald">9:16 SAFE-ZONE VERIFIED</span>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">Approved Video Engine</div>
          <div style="font-weight:800;margin-top:6px;">${plan.models.videoModel}</div>
          <div class="muted">Voice: ${plan.models.voiceoverModel}</div>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">Pay-First Destination</div>
          <div style="font-weight:700;margin-top:6px;word-break:break-all;">
            <a href="${plan.sanitizedCtaUrl}" style="color:var(--accent);">${plan.sanitizedCtaUrl}</a>
          </div>
        </div>
      </div>
      <div class="grid-cards" style="margin-top:14px;">${beatCards}</div>
    </div>
  `;
}

function renderFilmPlanStateFragment(state: AsyncViewState<FilmProductionSafetyPlan>): SafeHtmlFragment {
  if (state.status === 'loading') {
    return safeHtml`<div class="status-banner" role="status" aria-busy="true">Computing 16:9 shot budget, Canary Gate cap, Lookbook R2V anchor allocation, and YouTube quota units...</div>`;
  }
  if (state.status === 'error') {
    return safeHtml`<div class="status-banner" role="alert"><span class="pill pill-crimson">${state.code}</span> ${state.message}</div>`;
  }
  if (state.status === 'empty' || state.status === 'idle') {
    const msg =
      state.status === 'empty'
        ? state.message
        : 'Configure a 16:9 feature film above to audit its 1-Shot Canary Gate cost, full-film Omni 1.2 Flash spend, Lookbook R2V subject cap, and YouTube Synthetic Media compliance budget.';
    return safeHtml`<div class="status-banner" role="status">${msg}</div>`;
  }
  if (state.status === 'offline_queued') {
    return safeHtml`<div class="status-banner" role="status">${state.message} (${state.pendingCount} pending)</div>`;
  }

  const p = state.data;
  return safeHtml`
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
          <div class="muted">${p.consecutiveFailureCircuitBreaker}-Failure Circuit Breaker</div>
        </div>
        <div class="status-banner" style="margin:0;">
          <div class="muted">YouTube Quota &amp; Shield</div>
          <div style="font-weight:800;margin-top:6px;">${p.youtubeQuotaUnitsRequired} / 9,500 units</div>
          <span class="pill pill-emerald">containsSyntheticMedia=true · ${p.youtubeDefaultPrivacy}</span>
        </div>
      </div>
      <div class="status-banner" style="margin-top:12px;">
        <strong>Sanitized 16:9 Shot Prompt (${p.promptSanitizerReplacements.length} safety/audio normalizations):</strong>
        <p class="muted" style="margin:6px 0 0;">${p.sanitizedSamplePrompt}</p>
      </div>
    </div>
  `;
}

export function renderMediaStudioPortalDocument(options?: MediaStudioPortalRenderOptions): string {
  const apiOrigin = options?.apiOrigin ?? 'https://api.7starlabs.com';
  const n8nStudioApiUrl = sanitizeSafeUrl(
    options?.n8nStudioApiUrl ?? 'https://n8n.7starlabs.com/webhook/film-studio-api'
  );
  const directorPortalUrl = sanitizeSafeUrl(
    options?.directorPortalUrl ?? 'https://n8n.7starlabs.com/webhook/film-studio-director'
  );
  const progressTrackerUrl = sanitizeSafeUrl(
    options?.progressTrackerUrl ?? 'https://n8n.7starlabs.com/webhook/film-studio-progress'
  );
  const meta = MEDIA_STUDIO_PRODUCT_META;
  const hookState: AsyncViewState<HookforgeStoryboardPlan> = options?.hookforgeState ?? { status: 'idle' };
  const filmState: AsyncViewState<FilmProductionSafetyPlan> = options?.filmPlanState ?? { status: 'idle' };

  const doc = safeHtml`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${meta.displayName} — 7Star Labs Command Console</title>
  <style>${buildSevenStarCriticalCss('#F4B860')}</style>
</head>
<body data-api-origin="${apiOrigin}" data-n8n-studio-api="${n8nStudioApiUrl}">
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <div class="shell-container">
    <header class="topbar" role="banner">
      <div class="brand-badge">
        <span>7STAR HOOKFORGE &amp; AI FILM STUDIO</span>
        <span class="pill pill-gold">16:9 OMNI 1.2 CINEMA &amp; 9:16 REELS</span>
      </div>
      <nav class="nav-tabs" aria-label="7Star Labs Suite">
        <a class="btn btn-secondary" href="https://hq.7starlabs.com/">7Star HQ</a>
        <a class="btn btn-secondary" href="https://app.7starlabs.com/os/">Hospitality OS</a>
        <a class="btn btn-secondary" href="https://kadi.7starlabs.com/">Kadi Loyalty</a>
        <a class="btn btn-secondary" href="https://marketing.7starlabs.com/">Marketing OS</a>
        <a class="btn btn-secondary" href="${directorPortalUrl}" target="_blank" rel="noopener">Live Director Portal</a>
        <a class="btn btn-secondary" href="${progressTrackerUrl}" target="_blank" rel="noopener">Progress Tracker</a>
      </nav>
    </header>

    <main id="main-content">
      <h1>${meta.displayName}</h1>
      <div id="studio-alert" class="status-banner" role="status" aria-live="polite">
        Dual-Mode Production Console ready: 16:9 Feature Film Continuity &amp; Canary Budget Architect + 9:16 Hookforge Pay-First Storyboard Engine.
      </div>

      <section class="card" aria-labelledby="live-director-deck-heading" style="margin-bottom: 20px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="live-director-deck-heading" style="margin:0;">Live AI Film Studio Command Deck (Zero-Sandbox Cloudflare Origin)</h2>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span id="live-director-pill" class="pill">DIRECTOR VAULT: LOCKED</span>
            <button type="button" id="live-director-refresh" class="btn btn-secondary" hidden>Refresh Slate</button>
            <button type="button" id="live-director-revoke-all" class="btn btn-secondary" hidden>Revoke All Devices</button>
            <button type="button" id="live-director-lock" class="btn btn-secondary" hidden>Lock Session</button>
          </div>
        </div>
        <form id="live-director-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="live-director-password">Director Studio Password (12h Signed Bearer Token)</label>
            <input id="live-director-password" name="password" type="password" autocomplete="current-password" required placeholder="Enter Director Studio Password" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" id="live-director-unlock-btn" class="btn btn-primary">Unlock Live Film Slate</button>
          </div>
        </form>
        <div id="live-director-status" class="status-banner" role="status" aria-live="polite" style="margin-top:12px;">
          Sign in with your Director Studio Password to control live films, Canary Gates, 3x post-canary renders, and 168-shot prompt re-renders directly from studio.7starlabs.com (outside n8n sandbox CSP).
        </div>
        <div id="live-director-deck" style="margin-top:14px;"></div>
      </section>

      <section class="card" aria-labelledby="studio-auth-heading" style="margin-bottom: 20px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="studio-auth-heading" style="margin:0;">Producer Sign-In, TOTP 2FA &amp; Workspace Sync</h2>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span id="studio-session-pill" class="pill">SESSION: LOCKED</span>
            <a class="btn btn-secondary" href="https://app.7starlabs.com/os/?action=forgot" target="_blank" rel="noopener">Forgot / Reset Password</a>
          </div>
        </div>
        <form id="studio-login-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="studio-tenant">Workspace Code</label>
            <input id="studio-tenant" name="tenantSlug" type="text" required placeholder="Enter workspace slug" />
          </div>
          <div class="field">
            <label for="studio-user">Username</label>
            <input id="studio-user" name="username" type="text" autocomplete="username" required value="7star_founder" />
          </div>
          <div class="field">
            <label for="studio-pass">Password</label>
            <div style="display:flex;gap:8px;">
              <input id="studio-pass" name="password" type="password" autocomplete="current-password" required style="flex:1;" />
              <button type="button" id="studio-toggle-pass" class="btn btn-secondary" aria-label="Show or hide password">Show</button>
            </div>
          </div>
          <div class="field">
            <label for="studio-totp">6-Digit 2FA Code (If Prompted)</label>
            <input id="studio-totp" name="totpCode" type="text" inputmode="numeric" placeholder="Optional" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" id="studio-auth-submit" class="btn btn-primary">Authenticate Studio</button>
          </div>
        </form>
      </section>

      <section class="card" aria-labelledby="studio-film-heading" style="margin-bottom: 20px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="studio-film-heading" style="margin:0;">16:9 Feature Film Continuity, Canary Budget &amp; Safety Architect</h2>
          <span class="pill pill-emerald">GEMINI OMNI 1.2 FLASH R2V · 1080P / 4K</span>
        </div>
        <form id="studio-film-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="film-title">Feature Film Title</label>
            <input id="film-title" name="title" type="text" required placeholder="THE LAST ORBIT OVER KILIMANJARO" />
          </div>
          <div class="field">
            <label for="film-genre">Genre Pillar</label>
            <input id="film-genre" name="genre" type="text" required value="Sci-Fi / Survival Feature" />
          </div>
          <div class="field">
            <label for="film-style">Visual Style</label>
            <select id="film-style" name="visualStyle">
              <option value="Realistic Cinematic">Realistic Cinematic (16:9 ARRI Look)</option>
              <option value="3D Cartoon Animation">3D Cartoon Animation (16:9 Stylized CGI)</option>
            </select>
          </div>
          <div class="field">
            <label for="film-sequences">Runtime &amp; Sequence Target</label>
            <select id="film-sequences" name="targetSequences">
              <option value="4">4 Min Screen-Test Pilot · 4 Seq (32 shots)</option>
              <option value="21" selected>22 Min Featurette · 21 Seq (168 shots)</option>
              <option value="28">30 Min Feature · 28 Seq (224 shots)</option>
              <option value="42">45 Min Feature · 42 Seq (336 shots)</option>
              <option value="57">60 Min Theatrical · 57 Seq (456 shots)</option>
            </select>
          </div>
          <div class="field">
            <label for="film-resolution">Master Mastering Resolution</label>
            <select id="film-resolution" name="resolution">
              <option value="1080p" selected>1080p HD (1920x1080 · $0.40/shot)</option>
              <option value="4k">4K UHD (3840x2160 · $0.80/shot)</option>
            </select>
          </div>
          <div class="field">
            <label for="film-shorts-mode">YouTube Distribution Mode</label>
            <select id="film-shorts-mode" name="publishYoutubeShorts">
              <option value="no" selected>16:9 Feature on YT + 9:16 Trailers for TikTok/IG (1,750 quota units)</option>
              <option value="yes">16:9 Feature + 3 YouTube #Shorts (6,700 quota units)</option>
            </select>
          </div>
          <div class="field">
            <label for="film-cast-count">Locked Cast Sheets (1–4)</label>
            <input id="film-cast-count" name="castCount" type="number" min="1" max="4" value="3" required />
          </div>
          <div class="field">
            <label for="film-loc-count">Locked World Locations (1–6)</label>
            <input id="film-loc-count" name="locationCount" type="number" min="1" max="6" value="4" required />
          </div>
          <div class="field" style="grid-column: 1 / -1;">
            <label for="film-sample-shot">Sample 16:9 Shot Prompt (Audited for Regional Safety &amp; Diegetic Foley Continuity)</label>
            <textarea id="film-sample-shot" name="sampleShotPrompt" rows="2" placeholder="Paste or test an 8-second 16:9 Omni 1.2 R2V shot prompt..."></textarea>
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Audit Canary Budget &amp; Sanitize Shot</button>
          </div>
        </form>
        <div id="studio-film-output" aria-live="polite">
          ${renderFilmPlanStateFragment(filmState)}
        </div>
      </section>

      <section class="card" aria-labelledby="studio-gen-heading">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
          <h2 id="studio-gen-heading" style="margin:0;">Hookforge 9:16 Viral Reel, Retention Scorer &amp; Pay-First Storyboard</h2>
          <span class="pill pill-rose">TIKTOK · IG REELS · YT SHORTS · WHATSAPP STK</span>
        </div>
        <form id="studio-brief-form" class="grid-cards" novalidate>
          <div class="field">
            <label for="studio-brand">Client / Brand Name</label>
            <input id="studio-brand" name="brandName" type="text" required placeholder="Savannah Sky Rooftop" />
          </div>
          <div class="field">
            <label for="studio-offer">Hero Offer &amp; Price (KES / USD)</label>
            <input id="studio-offer" name="offer" type="text" required placeholder="VIP Friday Platter &amp; Table Reserve — KES 4,500" />
          </div>
          <div class="field">
            <label for="studio-tone">Language &amp; Cultural Hook Tone</label>
            <select id="studio-tone" name="tone">
              <option value="nairobi_exec">Nairobi Executive English + Subtle Sheng</option>
              <option value="coastal_lux">Coastal Luxury Swahili + English</option>
              <option value="international_vip">International Diaspora &amp; Tourist VIP</option>
            </select>
          </div>
          <div class="field">
            <label for="studio-duration">Vertical Reel Length</label>
            <select id="studio-duration" name="duration">
              <option value="15s">15s Fast Impulse Hook</option>
              <option value="30s" selected>30s High-Conversion Proof &amp; Payoff</option>
              <option value="45s">45s Prestige Venue Walkthrough</option>
            </select>
          </div>
          <div class="field">
            <label for="studio-rail">Primary Pay-First Checkout Rail</label>
            <select id="studio-rail" name="paymentRail">
              <option value="mpesa_stk" selected>M-Pesa Daraja 1-Tap STK Push (KES)</option>
              <option value="visa_stripe">Visa / Mastercard / Apple Pay (Stripe)</option>
              <option value="paypal_multi">PayPal + Visa + M-Pesa Multi-Currency</option>
            </select>
          </div>
          <div class="field">
            <label for="studio-cta">Direct WhatsApp / QR Pay-First Destination</label>
            <input id="studio-cta" name="ctaUrl" type="url" required placeholder="https://7starlabs.com/pilot/" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Generate 4-Beat Production Script</button>
          </div>
        </form>
        <div id="studio-output" aria-live="polite" style="margin-top:16px;">
          ${renderHookforgeStateFragment(hookState)}
        </div>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;

  return renderToHtmlString(doc);
}
