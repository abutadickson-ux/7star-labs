import { Hono } from 'hono';
import {
  isReservedPlatformHostname,
  normalizeHostname,
} from '@7star/contracts';
import { evaluatePromptInjectionShield } from '@7star/whatsapp-ai';

export interface EdgeGatewayEnv {
  readonly ENVIRONMENT?: string;
  readonly CORE_API_ORIGIN?: string;
}

export type HostRoutingSurface =
  | { readonly kind: 'hq_flagship'; readonly hostname: string }
  | { readonly kind: 'hq_console'; readonly hostname: string }
  | { readonly kind: 'platform_api'; readonly hostname: string }
  | { readonly kind: 'product_portal'; readonly hostname: string }
  | { readonly kind: 'client_tenant_domain'; readonly hostname: string };

export function classifyIncomingHost(rawHostHeader: string): HostRoutingSurface {
  const hostname = normalizeHostname(rawHostHeader || 'api.7starlabs.com');
  if (hostname === '7starlabs.com' || hostname === 'www.7starlabs.com') {
    return { kind: 'hq_flagship', hostname };
  }
  if (hostname === 'hq.7starlabs.com') {
    return { kind: 'hq_console', hostname };
  }
  if (hostname === 'api.7starlabs.com') {
    return { kind: 'platform_api', hostname };
  }
  if (hostname === 'app.7starlabs.com' || isReservedPlatformHostname(hostname)) {
    return { kind: 'product_portal', hostname };
  }
  return { kind: 'client_tenant_domain', hostname };
}

export function createEdgeGatewayApp() {
  const app = new Hono<{ Bindings: EdgeGatewayEnv }>();

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  });

  app.get('/v1/edge/health', (c) => {
    const surface = classifyIncomingHost(c.req.header('host') ?? 'api.7starlabs.com');
    return c.json({
      ok: true,
      service: '7star-edge-gateway',
      version: '2.0.0-day1',
      surface: surface.kind,
      hostname: surface.hostname,
      promptShieldActive: !evaluatePromptInjectionShield('hello').blocked,
    });
  });

  return app;
}

const edgeApp = createEdgeGatewayApp();
export default edgeApp;
