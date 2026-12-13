import { describe, expect, it } from 'vitest';
import { auditRenderedHtmlAccessibility } from '@7star/ui';
import {
  architectFeatureFilmProductionPlan,
  architectHookforgeStoryboard,
  renderMediaStudioPortalDocument,
  sanitizeCinemaShotPrompt,
} from '../apps/media-studio/src/index.ts';

describe('7Star Hookforge & AI Film Studio Console (Product #4)', () => {
  it('1. passes WCAG 2.1 AA/AAA, zero-orphaned-control, and zero-inline-JS CSP audits across idle, loading, error, and success states', () => {
    const xss = `<script>alert('xss')</script><img src=x onerror="alert(2)">`;

    const idleHtml = renderMediaStudioPortalDocument();
    expect(auditRenderedHtmlAccessibility(idleHtml)).toEqual({ passed: true, violations: [] });
    expect(idleHtml).toContain('16:9 Feature Film Continuity, Canary Budget &amp; Safety Architect');
    expect(idleHtml).toContain('Hookforge 9:16 Viral Reel, Retention Scorer &amp; Pay-First Storyboard');

    const loadingHtml = renderMediaStudioPortalDocument({
      hookforgeState: { status: 'loading' },
      filmPlanState: { status: 'loading' },
    });
    expect(auditRenderedHtmlAccessibility(loadingHtml)).toEqual({ passed: true, violations: [] });
    expect(loadingHtml).toContain('aria-busy="true"');

    const errorHtml = renderMediaStudioPortalDocument({
      hookforgeState: { status: 'error', code: 'UNSAFE_CTA', message: `Blocked ${xss}` },
      filmPlanState: { status: 'error', code: 'INVALID_FILM', message: `Invalid ${xss}` },
    });
    expect(errorHtml).not.toContain('<script>alert');
    expect(errorHtml).not.toContain('<img src=x');
    expect(auditRenderedHtmlAccessibility(errorHtml)).toEqual({ passed: true, violations: [] });

    const hookPlan = architectHookforgeStoryboard({
      brandName: `Savannah Sky ${xss}`,
      offer: 'VIP Platter — KES 4,500',
      tone: 'coastal_lux',
      duration: '30s',
      paymentRail: 'mpesa_stk',
      ctaUrl: 'https://7starlabs.com/pilot/',
    });
    const filmPlan = architectFeatureFilmProductionPlan({
      title: 'The Last Lion Cub in Antarctica',
      genre: 'Animated Survival Adventure',
      visualStyle: '3D Cartoon Animation',
      targetSequences: 21,
      resolution: '4k',
      castCount: 4,
      locationCount: 6,
      publishYoutubeShorts: true,
      sampleShotPrompt:
        '16:9 widescreen cinema frame. Kivu, a six-month-old golden lion cub lashed with soaked hemp rope under bruised indigo storm clouds, trembles violently. Tense orchestral strings.',
    });

    const successHtml = renderMediaStudioPortalDocument({
      hookforgeState: { status: 'success', data: hookPlan },
      filmPlanState: { status: 'success', data: filmPlan },
    });
    expect(successHtml).not.toContain('<script>alert');
    expect(auditRenderedHtmlAccessibility(successHtml)).toEqual({ passed: true, violations: [] });
    expect(successHtml).toContain('PAUSES AT AWAITING_CANARY');
    expect(successHtml).toContain('containsSyntheticMedia=true');
  });

  it('2. computes exact 16:9 Canary Gate, 1080p/4K shot budgets, Lookbook R2V caps, YouTube quota units, and regional safety prompt sanitization', () => {
    const plan1080 = architectFeatureFilmProductionPlan({
      title: 'Mariana 11000m',
      targetSequences: 21,
      resolution: '1080p',
      castCount: 3,
      locationCount: 4,
      publishYoutubeShorts: false,
    });
    expect(plan1080.totalShots).toBe(168);
    expect(plan1080.targetDimensions).toEqual({ width: 1920, height: 1080 });
    expect(plan1080.canaryShotCostUsd).toBe(0.4);
    expect(plan1080.fullFeatureVideoCostUsd).toBe(67.2);
    expect(plan1080.lookbookSheetsCount).toBe(7);
    expect(plan1080.maxRefsPerShot).toBe(3);
    expect(plan1080.youtubeQuotaUnitsRequired).toBe(1_750);
    expect(plan1080.youtubeDailyQuotaSafe).toBe(true);
    expect(plan1080.youtubeDefaultPrivacy).toBe('unlisted');
    expect(plan1080.containsSyntheticMediaFlag).toBe(true);

    const plan4k = architectFeatureFilmProductionPlan({
      title: 'Nairobi 2099 Skytrain',
      targetSequences: 42,
      resolution: '4k',
      castCount: 4,
      locationCount: 6,
      publishYoutubeShorts: true,
    });
    expect(plan4k.totalShots).toBe(336);
    expect(plan4k.targetDimensions).toEqual({ width: 3840, height: 2160 });
    expect(plan4k.canaryShotCostUsd).toBe(0.8);
    expect(plan4k.fullFeatureVideoCostUsd).toBe(268.8);
    expect(plan4k.youtubeQuotaUnitsRequired).toBe(6_700);

    const cleaned = sanitizeCinemaShotPrompt(
      'Kivu, a six-month-old golden lion cub, sits by a crate lashed with hemp rope under bruised indigo clouds and trembles violently during a violent storm. Tense orchestral strings.'
    );
    expect(cleaned.sanitized).not.toMatch(/six-month-old|lashed with|bruised indigo|trembles violently|violent storm|orchestral strings/i);
    expect(cleaned.sanitized).toContain('young golden lion cub');
    expect(cleaned.sanitized).toContain('secured with hemp rope');
    expect(cleaned.sanitized).toContain('deep indigo clouds');
    expect(cleaned.sanitized).toContain('natural environmental Foley ambience');
    expect(cleaned.replacementsApplied.length).toBeGreaterThanOrEqual(5);
  });

  it('3. enforces approved Gemini models and blocks unsafe javascript:/http: CTA open-redirects in Hookforge 9:16 storyboards', () => {
    expect(() =>
      architectHookforgeStoryboard({
        brandName: 'Savannah Sky',
        offer: 'VIP Booth — KES 12,000',
        ctaUrl: 'javascript:alert(document.cookie)',
      })
    ).toThrowError(/CTA destination must be a valid HTTPS URL/);

    expect(() =>
      architectHookforgeStoryboard({
        brandName: 'Savannah Sky',
        offer: 'VIP Booth — KES 12,000',
        ctaUrl: 'http://insecure.example.com/pay',
      })
    ).toThrowError(/CTA destination must be a valid HTTPS URL/);

    const valid = architectHookforgeStoryboard({
      brandName: 'Savannah Sky Rooftop',
      offer: 'VIP Friday Platter — KES 4,500',
      tone: 'nairobi_exec',
      duration: '30s',
      paymentRail: 'paypal_multi',
      ctaUrl: 'https://7starlabs.com/pilot/',
    });
    expect(valid.models.videoModel).toBe('gemini-omni-1.2-flash');
    expect(valid.beats).toHaveLength(4);
    expect(valid.retentionScore).toBeGreaterThanOrEqual(90);

    const payload = JSON.parse(valid.omniInteractionsPayloadJson) as {
      model: string;
      store: boolean;
      response_format: { delivery: string; aspect_ratio: string; type: string };
    };
    expect(payload.model).toBe('gemini-omni-1.2-flash');
    expect(payload.store).toBe(true);
    expect(payload.response_format.delivery).toBe('uri');
    expect(payload.response_format.aspect_ratio).toBe('9:16');
  });
});
