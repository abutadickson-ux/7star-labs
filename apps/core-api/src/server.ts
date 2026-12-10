import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { z } from 'zod';
import { applyPendingMigrations, type DbPoolLike } from '@7star/db';
import { createCoreApiApp } from './index.ts';

const MAX_HTTP_BODY_BYTES = 256 * 1_024; // 256 KiB hard ceiling against memory exhaustion

export const CoreServerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('production'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  PLATFORM_BASE_DOMAIN: z.string().trim().min(3).default('7starlabs.com'),
  DATABASE_URL: z.string().trim().min(12).startsWith('postgres'),
  JWT_SIGNING_SECRET: z.string().trim().min(32),
  MASTER_VAULT_KEY: z.string().trim().min(32),
  OPS_TELEMETRY_TOKEN: z.string().trim().min(32),
  EDGE_CORE_SHARED_SECRET: z.string().trim().min(32),
  REQUIRE_EDGE_ATTESTATION: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  AUTO_MIGRATE_ON_BOOT: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  STRIPE_SECRET_KEY: z.string().trim().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().trim().optional(),
  PAYPAL_ENVIRONMENT: z.enum(['sandbox', 'live']).default('live'),
  PAYPAL_CLIENT_ID: z.string().trim().optional(),
  PAYPAL_CLIENT_SECRET: z.string().trim().optional(),
  DARAJA_ENVIRONMENT: z.enum(['sandbox', 'production']).default('production'),
  DARAJA_CONSUMER_KEY: z.string().trim().optional(),
  DARAJA_CONSUMER_SECRET: z.string().trim().optional(),
  DARAJA_SHORTCODE: z.string().trim().optional(),
  DARAJA_PASSKEY: z.string().trim().optional(),
  META_APP_SECRET: z.string().trim().optional(),
  META_WHATSAPP_TOKEN: z.string().trim().optional(),
  META_VERIFY_TOKEN: z.string().trim().optional(),
  GEMINI_API_KEY: z.string().trim().optional(),
});

export type ValidatedCoreServerEnv = z.infer<typeof CoreServerEnvSchema>;

export function validateCoreServerEnv(rawEnv: Record<string, string | undefined>): ValidatedCoreServerEnv {
  const parsed = CoreServerEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`CORE_SERVER_ENV_INVALID: ${issues}`);
  }
  return parsed.data;
}

async function readNodeIncomingBodyBounded(
  req: IncomingMessage,
  maxBytes: number
): Promise<Uint8Array | null> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return null;

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function startCoreApiHttpServer(rawEnv = process.env) {
  const env = validateCoreServerEnv(rawEnv);

  const pgPool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 25,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 12_000,
  });

  const poolAdapter: DbPoolLike = {
    async connect() {
      const client = await pgPool.connect();
      return {
        async query(sql, params) {
          const res = await client.query(sql, params ? [...params] : []);
          return { rows: res.rows, rowCount: res.rowCount };
        },
        release() {
          client.release();
        },
      };
    },
  };

  if (env.AUTO_MIGRATE_ON_BOOT) {
    await applyPendingMigrations(poolAdapter);
  }

  const vault = {
    masterKey: env.MASTER_VAULT_KEY,
    environment: env.NODE_ENV,
  } as const;

  const app = createCoreApiApp({
    pool: poolAdapter,
    authConfig: {
      jwtSigningSecret: env.JWT_SIGNING_SECRET,
      vault,
    },
    hqConfig: {
      platformBaseDomain: env.PLATFORM_BASE_DOMAIN,
      vault,
      paymentRails: {
        ...(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET
          ? {
              stripe: {
                secretKey: env.STRIPE_SECRET_KEY,
                webhookSecret: env.STRIPE_WEBHOOK_SECRET,
              },
            }
          : {}),
        ...(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET
          ? {
              paypal: {
                environment: env.PAYPAL_ENVIRONMENT,
                clientId: env.PAYPAL_CLIENT_ID,
                clientSecret: env.PAYPAL_CLIENT_SECRET,
              },
            }
          : {}),
        ...(env.DARAJA_CONSUMER_KEY &&
        env.DARAJA_CONSUMER_SECRET &&
        env.DARAJA_SHORTCODE &&
        env.DARAJA_PASSKEY
          ? {
              daraja: {
                environment: env.DARAJA_ENVIRONMENT,
                consumerKey: env.DARAJA_CONSUMER_KEY,
                consumerSecret: env.DARAJA_CONSUMER_SECRET,
                shortcode: env.DARAJA_SHORTCODE,
                passkey: env.DARAJA_PASSKEY,
              },
            }
          : {}),
      },
    },
    whatsappConfig: {
      vault,
      defaultMetaAppSecret: env.META_APP_SECRET,
      defaultMetaAccessToken: env.META_WHATSAPP_TOKEN,
      defaultMetaVerifyToken: env.META_VERIFY_TOKEN,
      defaultGeminiApiKey: env.GEMINI_API_KEY,
      edgeCoreSharedSecret: env.EDGE_CORE_SHARED_SECRET,
      requireEdgeAttestation: env.REQUIRE_EDGE_ATTESTATION,
    },
    opsConfig: {
      opsTelemetryToken: env.OPS_TELEMETRY_TOKEN,
      vault,
    },
  });

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const bodyBytes = await readNodeIncomingBodyBounded(req, MAX_HTTP_BODY_BYTES);
      const host = req.headers.host ?? `${env.HOST}:${env.PORT}`;
      const url = `http://${host}${req.url ?? '/'}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          headers.set(k, v.join(', '));
        } else if (typeof v === 'string') {
          headers.set(k, v);
        }
      }

      const webReq = new Request(url, {
        method: req.method ?? 'GET',
        headers,
        ...(bodyBytes
          ? {
              body: bodyBytes.buffer.slice(
                bodyBytes.byteOffset,
                bodyBytes.byteOffset + bodyBytes.byteLength
              ) as ArrayBuffer,
            }
          : {}),
      });

      const webRes = await app.fetch(webReq);
      res.statusCode = webRes.status;
      webRes.headers.forEach((val, key) => {
        res.setHeader(key, val);
      });
      const outBuf = Buffer.from(await webRes.arrayBuffer());
      res.end(outBuf);
    } catch (err) {
      const isTooLarge = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE';
      res.statusCode = isTooLarge ? 413 : 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: isTooLarge ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL_SERVER_ERROR',
            message: isTooLarge
              ? 'Request body exceeds 256 KiB security ceiling.'
              : 'An unexpected internal error occurred.',
          },
        })
      );
    }
  });

  // Slowloris & socket-exhaustion DoS guards
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;

  await new Promise<void>((resolve) => {
    server.listen(env.PORT, env.HOST, () => resolve());
  });

  console.log(
    JSON.stringify({
      event: '7star_core_api_listening',
      host: env.HOST,
      port: env.PORT,
      environment: env.NODE_ENV,
    })
  );

  const shutdown = async () => {
    server.close();
    await pgPool.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  return { server, pgPool };
}

const isDirectEntrypoint =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]!).href;

if (isDirectEntrypoint) {
  startCoreApiHttpServer().catch((err) => {
    console.error(
      JSON.stringify({
        event: '7star_core_api_boot_fatal',
        error: err instanceof Error ? err.message : String(err),
      })
    );
    process.exit(1);
  });
}
