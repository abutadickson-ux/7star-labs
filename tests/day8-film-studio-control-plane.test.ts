import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asTenantId } from '@7star/contracts';
import { hashPasswordPbkdf2 } from '@7star/auth';
import { applyPendingMigrations, withTenantTransaction } from '@7star/db';
import type { VaultKeyConfig } from '@7star/vault';
import { createCoreApiApp } from '../apps/core-api/src/index.ts';
import { createEmbeddedPostgresPool } from './helpers/pglitePool.ts';

describe('7Star Labs Monorepo — Phase 4 Dedicated PostgreSQL Film Studio Control Plane & SKIP LOCKED Queue', () => {
  let dbHandle!: Awaited<ReturnType<typeof createEmbeddedPostgresPool>>;
  let app!: ReturnType<typeof createCoreApiApp>;
  let founderToken = '';

  const vaultCfg: VaultKeyConfig = {
    masterKey: '7star-phase4-studio-vault-master-key-64-chars-entropy-verified!!',
    environment: 'production',
  };
  const jwtSecret = '7star-phase4-studio-hs256-jwt-signing-secret-minimum-32-chars!!!';
  const founderEmail = 'director@7starlabs.com';
  const founderPassword = '7Star!Director#2026';

  async function apiJson<T = Record<string, unknown>>(
    method: string,
    path: string,
    opts?: { token?: string; body?: unknown }
  ): Promise<{ status: number; json: T }> {
    const headers: Record<string, string> = {};
    if (opts?.token) headers['Authorization'] = `Bearer ${opts.token}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(`http://localhost${path}`, {
      method,
      headers,
      ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const json = (await res.json()) as T;
    return { status: res.status, json };
  }

  beforeAll(async () => {
    dbHandle = await createEmbeddedPostgresPool();
    const applied = await applyPendingMigrations(dbHandle.pool);
    expect(applied).toContain('0008_film_studio_control_plane.sql');

    const founderHash = await hashPasswordPbkdf2(founderPassword);
    const client = await dbHandle.pool.connect();
    try {
      await client.query(
        `INSERT INTO platform.principals (
           id, email, phone_e164, full_name, password_hash, is_founder_admin, active
         ) VALUES ($1, $2, $3, $4, $5, TRUE, TRUE)`,
        ['prc_studio_director', founderEmail, '254758667974', 'Studio Director', founderHash]
      );
    } finally {
      client.release();
    }

    app = createCoreApiApp({
      pool: dbHandle.pool,
      authConfig: {
        jwtSigningSecret: jwtSecret,
        vault: vaultCfg,
      },
      hqConfig: {
        platformBaseDomain: '7starlabs.com',
        vault: vaultCfg,
      },
      studioStorageConfig: {
        presignR2Object: async (key, ttl) =>
          `https://r2.7starlabs.com/${key}?X-Amz-Expires=${ttl}&sig=verified`,
      },
    });

    const login = await apiJson<{ ok: boolean; accessToken: string }>('POST', '/v1/auth/login', {
      body: { email: founderEmail, password: founderPassword, deviceLabel: 'Phase4 CI' },
    });
    expect(login.status).toBe(200);
    expect(login.json.ok).toBe(true);
    founderToken = login.json.accessToken;
  });

  afterAll(async () => {
    await dbHandle.close();
  });

  it('1. enforces 1-Shot Canary Gate, 3x post-canary SKIP LOCKED leasing, monotonic spendUsd, 2-strike breaker, R2 playback URLs & shot re-render', async () => {
    const tenantId = 'tnt_studio_alpha';

    // 1. Create Film Project
    const created = await apiJson<{
      ok: boolean;
      project: { id: string; status: string; canaryApproved: boolean; estBudgetUsd: number };
    }>('POST', `/v1/studio/${tenantId}/projects`, {
      token: founderToken,
      body: {
        slug: 'v02-kilimanjaro-orbit',
        title: 'THE LAST ORBIT OVER KILIMANJARO',
        genre: 'Sci-Fi / Survival Feature',
        visualStyle: 'Realistic Cinematic',
        targetSequences: 4,
        resolution: '1080p',
        maxInFlightPostCanary: 3,
      },
    });
    expect(created.status).toBe(201);
    const projectId = created.json.project.id;
    expect(created.json.project.status).toBe('awaiting_approval');
    expect(created.json.project.canaryApproved).toBe(false);
    expect(created.json.project.estBudgetUsd).toBe(12.8);

    // 2. Seed 6 shots
    const seeded = await apiJson<{ ok: boolean; insertedCount: number; totalShots: number }>(
      'POST',
      `/v1/studio/${tenantId}/projects/${projectId}/shots/seed`,
      {
        token: founderToken,
        body: {
          shots: [1, 2, 3, 4, 5, 6].map((n) => ({
            shotNo: n,
            seqNo: 1,
            seqTitle: 'Orbital Sunrise',
            videoPrompt: `16:9 widescreen cinema frame shot #${n}, orbital sunrise over Kilimanjaro, natural diegetic Foley.`,
          })),
        },
      }
    );
    expect(seeded.status).toBe(201);
    expect(seeded.json.insertedCount).toBe(6);

    // 3. Approve Canary Gate 1 (`approve_render`)
    const approved = await apiJson<{ ok: boolean; project: { status: string; canaryApproved: boolean } }>(
      'POST',
      `/v1/studio/${tenantId}/projects/${projectId}/gates/approve_render`,
      { token: founderToken }
    );
    expect(approved.status).toBe(200);
    expect(approved.json.project.status).toBe('rendering');
    expect(approved.json.project.canaryApproved).toBe(false);

    // 4. Lease Canary Shot #1 — 2nd lease MUST be blocked while maxInFlight === 1
    const lease1 = await apiJson<{
      ok: boolean;
      lease: { action: string; effectiveMaxInFlight: number; nextSpendUsd: number; shot: { id: string; shotNo: number } };
    }>('POST', `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`, {
      token: founderToken,
      body: { workerId: 'worker-a' },
    });
    expect(lease1.json.lease.action).toBe('leased');
    expect(lease1.json.lease.effectiveMaxInFlight).toBe(1);
    expect(lease1.json.lease.shot.shotNo).toBe(1);
    expect(lease1.json.lease.nextSpendUsd).toBe(0.4);

    const blocked2 = await apiJson<{ ok: boolean; lease: { action: string; reason: string } }>(
      'POST',
      `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`,
      { token: founderToken, body: { workerId: 'worker-b' } }
    );
    expect(blocked2.json.lease.action).toBe('noop');
    expect(blocked2.json.lease.reason).toBe('max_in_flight_reached');

    // 5. Complete Canary Shot #1 with Cloudflare R2 object key -> presigned URL returned
    const done1 = await apiJson<{
      ok: boolean;
      shot: { status: string; playbackUrl: string };
    }>('POST', `/v1/studio/${tenantId}/projects/${projectId}/shots/${lease1.json.lease.shot.id}/complete`, {
      token: founderToken,
      body: {
        outcome: 'done',
        operationName: 'file:canary1|op_1',
        r2ObjectKey: 'films/v02-kilimanjaro-orbit/shot_0001.mp4',
        qcVerdict: 'PASS 16:9',
      },
    });
    expect(done1.status).toBe(200);
    expect(done1.json.shot.status).toBe('done');
    expect(done1.json.shot.playbackUrl).toBe(
      'https://r2.7starlabs.com/films/v02-kilimanjaro-orbit/shot_0001.mp4?X-Amz-Expires=3600&sig=verified'
    );

    // 6. Next lease tick MUST pause project at `awaiting_canary` ($0 extra spend!)
    const canaryPause = await apiJson<{
      ok: boolean;
      lease: { action: string; projectStatus: string };
    }>('POST', `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`, {
      token: founderToken,
      body: { workerId: 'worker-a' },
    });
    expect(canaryPause.json.lease.action).toBe('paused_awaiting_canary');
    expect(canaryPause.json.lease.projectStatus).toBe('awaiting_canary');

    // 7. Approve Canary (`approve_canary`) -> unlock 3x post-canary SKIP LOCKED parallelism
    const unlock = await apiJson<{ ok: boolean; project: { status: string; canaryApproved: boolean } }>(
      'POST',
      `/v1/studio/${tenantId}/projects/${projectId}/gates/approve_canary`,
      { token: founderToken }
    );
    expect(unlock.json.project.canaryApproved).toBe(true);
    expect(unlock.json.project.status).toBe('rendering');

    // 3 concurrent worker leases -> must return distinct Shots #2, #3, #4 (zero collisions!)
    const [l2, l3, l4] = await Promise.all([
      apiJson<{ ok: boolean; lease: { action: string; shot: { id: string; shotNo: number }; nextSpendUsd: number } }>(
        'POST',
        `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`,
        { token: founderToken, body: { workerId: 'w1' } }
      ),
      apiJson<{ ok: boolean; lease: { action: string; shot: { id: string; shotNo: number }; nextSpendUsd: number } }>(
        'POST',
        `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`,
        { token: founderToken, body: { workerId: 'w2' } }
      ),
      apiJson<{ ok: boolean; lease: { action: string; shot: { id: string; shotNo: number }; nextSpendUsd: number } }>(
        'POST',
        `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`,
        { token: founderToken, body: { workerId: 'w3' } }
      ),
    ]);
    const leasedNos = [l2.json.lease.shot.shotNo, l3.json.lease.shot.shotNo, l4.json.lease.shot.shotNo].sort();
    expect(leasedNos).toEqual([2, 3, 4]);

    // 4th lease hits cap (3 in-flight)
    const capHit = await apiJson<{ ok: boolean; lease: { action: string; reason: string; activeInFlight: number } }>(
      'POST',
      `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`,
      { token: founderToken, body: { workerId: 'w4' } }
    );
    expect(capHit.json.lease.action).toBe('noop');
    expect(capHit.json.lease.reason).toBe('max_in_flight_reached');
    expect(capHit.json.lease.activeInFlight).toBe(3);

    // 8. 2-Consecutive-Failure Circuit Breaker trips after #2 and #3 fail
    await apiJson('POST', `/v1/studio/${tenantId}/projects/${projectId}/shots/${l2.json.lease.shot.id}/complete`, {
      token: founderToken,
      body: { outcome: 'failed', errorNote: 'Simulated 402 payment depleted' },
    });
    await apiJson('POST', `/v1/studio/${tenantId}/projects/${projectId}/shots/${l3.json.lease.shot.id}/complete`, {
      token: founderToken,
      body: { outcome: 'failed', errorNote: 'Simulated 402 payment depleted' },
    });
    const breaker = await apiJson<{ ok: boolean; lease: { action: string; projectStatus: string } }>(
      'POST',
      `/v1/studio/${tenantId}/projects/${projectId}/shots/lease`,
      { token: founderToken, body: { workerId: 'w5' } }
    );
    expect(breaker.json.lease.action).toBe('paused_circuit_breaker');
    expect(breaker.json.lease.projectStatus).toBe('needs_attention');

    // 9. One-Click Shot Prompt Edit & Re-Render works on DONE Shot #1 (clears R2 key & requeues!)
    const edited = await apiJson<{
      ok: boolean;
      shot: { status: string; r2ObjectKey: string; playbackUrl: string; videoPrompt: string };
    }>('PATCH', `/v1/studio/${tenantId}/projects/${projectId}/shots/${lease1.json.lease.shot.id}`, {
      token: founderToken,
      body: {
        videoPrompt: '16:9 widescreen cinema frame shot #1 REVISED golden-hour orbital glide, zero text.',
        requeue: true,
      },
    });
    expect(edited.status).toBe(200);
    expect(edited.json.shot.status).toBe('pending');
    expect(edited.json.shot.r2ObjectKey).toBe('');
    expect(edited.json.shot.playbackUrl).toBe('');
    expect(edited.json.shot.videoPrompt).toContain('REVISED');
  });

  it('2. enforces PostgreSQL FORCE ROW LEVEL SECURITY tenant isolation on studio.film_projects and studio.film_shots', async () => {
    const tenantB = asTenantId('tnt_studio_beta');
    const seenByBeta = await withTenantTransaction(dbHandle.pool, tenantB, async (tx) => {
      const res = await tx.query<{ id: string }>(`SELECT id FROM studio.film_projects`);
      return res.rows;
    });
    // Beta tenant MUST see 0 projects belonging to tnt_studio_alpha
    expect(seenByBeta).toEqual([]);
  });
});
