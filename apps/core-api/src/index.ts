import { Hono } from 'hono';
import {
  CreateLeadDealSchema,
  DomainError,
  PLAN_TIER_QUOTAS,
  PRODUCT_CATALOG,
} from '@7star/contracts';
import { verifyPayFirstSettlement } from '@7star/payments';

export function createCoreApiApp() {
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json(
        {
          ok: false,
          error: {
            code: err.code,
            message: err.message,
          },
        },
        err.statusCode as 400 | 401 | 403 | 404 | 409 | 422 | 500 | 503
      );
    }
    return c.json(
      {
        ok: false,
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected internal error occurred.',
        },
      },
      500
    );
  });

  app.get('/v1/health', (c) => {
    return c.json({
      ok: true,
      company: '7Star Labs',
      service: '7star-core-api',
      version: '2.0.0-day1',
      architecture: 'single-postgres-rls-typescript',
    });
  });

  app.get('/v1/hq/products', (c) => {
    return c.json({
      ok: true,
      company: '7Star Labs',
      products: Object.values(PRODUCT_CATALOG),
      planQuotas: PLAN_TIER_QUOTAS,
    });
  });

  app.post('/v1/hq/leads/validate', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    const parsed = CreateLeadDealSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid lead payload.');
    }
    return c.json({ ok: true, lead: parsed.data }, 201);
  });

  app.post('/v1/payments/verify-settlement', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    const decision = verifyPayFirstSettlement(raw);
    return c.json({ ok: true, decision });
  });

  return app;
}

export const coreApiApp = createCoreApiApp();
