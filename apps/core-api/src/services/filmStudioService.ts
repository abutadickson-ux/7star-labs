import {
  asPrincipalId,
  asTenantId,
  DomainError,
  type CompleteStudioShotInput,
  type CreateStudioFilmProjectInput,
  type LeaseNextStudioShotInput,
  type SeedStudioFilmShotsInput,
  type UpdateStudioShotPromptInput,
} from '@7star/contracts';
import { randomHex, type AuthenticatedSession, type RequestAuditMeta } from '@7star/auth';
import {
  withHqAdminTransaction,
  withTenantTransaction,
  type DbPoolLike,
  type TransactionalDbClient,
} from '@7star/db';

export interface FilmStudioMediaStorageConfig {
  /** Optional Cloudflare R2 public/presigned media origin (e.g. https://media.7starlabs.com). */
  readonly r2PublicOrigin?: string | undefined;
  /** Optional custom R2 presigner callback for zero-egress short-lived video URLs. */
  readonly presignR2Object?: ((objectKey: string, ttlSeconds: number) => Promise<string>) | undefined;
}

export interface StudioShotRecord {
  readonly id: string;
  readonly projectId: string;
  readonly shotNo: number;
  readonly seqNo: number;
  readonly seqTitle: string;
  readonly videoPrompt: string;
  readonly status: 'pending' | 'submitting' | 'submitted' | 'done' | 'failed';
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly operationName: string;
  readonly leaseOwner: string;
  readonly leasedAt: string | null;
  readonly r2ObjectKey: string;
  readonly driveFileId: string;
  readonly playbackUrl: string;
  readonly qcVerdict: string;
  readonly errorNote: string;
  readonly updatedAt: string;
}

export interface StudioProjectSummary {
  readonly id: string;
  readonly tenantId: string;
  readonly slug: string;
  readonly title: string;
  readonly genre: string;
  readonly visualStyle: 'Realistic Cinematic' | '3D Cartoon Animation';
  readonly logline: string;
  readonly status: string;
  readonly targetSequences: number;
  readonly resolution: '1080p' | '4k';
  readonly canaryApproved: boolean;
  readonly maxInFlightPostCanary: number;
  readonly spendUsd: number;
  readonly estBudgetUsd: number;
  readonly retryCount: number;
  readonly masterPlaybackUrl: string;
  readonly youtubeUrl: string;
  readonly notes: string;
  readonly counts: {
    readonly total: number;
    readonly done: number;
    readonly pending: number;
    readonly inFlight: number;
    readonly failed: number;
  };
  readonly updatedAt: string;
}

export interface StudioShotLeaseDecision {
  readonly action: 'leased' | 'paused_awaiting_canary' | 'paused_circuit_breaker' | 'noop';
  readonly reason: string;
  readonly effectiveMaxInFlight: number;
  readonly activeInFlight: number;
  readonly projectStatus: string;
  readonly nextSpendUsd?: number;
  readonly shot?: StudioShotRecord;
}

interface RawProjectRow {
  id: string;
  tenant_id: string;
  slug: string;
  title: string;
  genre: string;
  visual_style: 'Realistic Cinematic' | '3D Cartoon Animation';
  logline: string;
  status: string;
  target_sequences: number;
  resolution: '1080p' | '4k';
  canary_approved: boolean;
  max_in_flight_post_canary: number;
  spend_usd: string | number;
  est_budget_usd: string | number;
  retry_count: number;
  master_r2_key: string;
  master_drive_file_id: string;
  youtube_url: string;
  notes: string;
  updated_at: string | Date;
}

interface RawShotRow {
  id: string;
  project_id: string;
  shot_no: number;
  seq_no: number;
  seq_title: string;
  video_prompt: string;
  status: 'pending' | 'submitting' | 'submitted' | 'done' | 'failed';
  attempts: number;
  max_attempts: number;
  operation_name: string;
  lease_owner: string;
  leased_at: string | Date | null;
  r2_object_key: string;
  drive_file_id: string;
  qc_verdict: string;
  error_note: string;
  updated_at: string | Date;
}

export class FilmStudioControlPlaneService {
  private readonly pool: DbPoolLike;
  private readonly storage: FilmStudioMediaStorageConfig;

  constructor(pool: DbPoolLike, storage?: FilmStudioMediaStorageConfig) {
    this.pool = pool;
    this.storage = storage ?? {};
  }

  private assertStudioAccess(session: AuthenticatedSession, rawTenantId: string): {
    tenantId: string;
    isHqAdmin: boolean;
  } {
    const cleanTenant = rawTenantId.trim();
    if (!cleanTenant) {
      throw new DomainError(400, 'MISSING_TENANT_ID', 'Studio tenant ID is required.');
    }
    const isHqAdmin = session.role === 'founder_super_admin' || session.role === 'company_ops';
    if (!isHqAdmin && session.tenantId !== cleanTenant) {
      throw new DomainError(403, 'TENANT_SCOPE_FORBIDDEN', 'Cross-tenant studio access denied.');
    }
    return { tenantId: cleanTenant, isHqAdmin };
  }

  private async runScoped<T>(
    session: AuthenticatedSession,
    rawTenantId: string,
    fn: (tx: TransactionalDbClient, tenantId: string) => Promise<T>
  ): Promise<T> {
    const { tenantId, isHqAdmin } = this.assertStudioAccess(session, rawTenantId);
    if (isHqAdmin) {
      return withHqAdminTransaction(this.pool, asPrincipalId(session.principalId), (tx) =>
        fn(tx, tenantId)
      );
    }
    return withTenantTransaction(this.pool, asTenantId(tenantId), (tx) => fn(tx, tenantId));
  }

  private async resolvePlaybackUrl(r2ObjectKey: string, driveFileId: string): Promise<string> {
    const key = r2ObjectKey.trim().replace(/^\/+/, '');
    if (key) {
      if (this.storage.presignR2Object) {
        return this.storage.presignR2Object(key, 3600);
      }
      if (this.storage.r2PublicOrigin) {
        const origin = this.storage.r2PublicOrigin.replace(/\/+$/, '');
        return `${origin}/${key}`;
      }
      return `r2://${key}`;
    }
    const drive = driveFileId.trim();
    if (drive) {
      return `https://drive.google.com/file/d/${encodeURIComponent(drive)}/view`;
    }
    return '';
  }

  private async mapShotRow(row: RawShotRow): Promise<StudioShotRecord> {
    const playbackUrl = await this.resolvePlaybackUrl(row.r2_object_key, row.drive_file_id);
    return {
      id: row.id,
      projectId: row.project_id,
      shotNo: Number(row.shot_no),
      seqNo: Number(row.seq_no),
      seqTitle: row.seq_title,
      videoPrompt: row.video_prompt,
      status: row.status,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
      operationName: row.operation_name,
      leaseOwner: row.lease_owner,
      leasedAt: row.leased_at ? new Date(row.leased_at).toISOString() : null,
      r2ObjectKey: row.r2_object_key,
      driveFileId: row.drive_file_id,
      playbackUrl,
      qcVerdict: row.qc_verdict,
      errorNote: row.error_note,
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  private async mapProjectRow(
    tx: TransactionalDbClient,
    row: RawProjectRow
  ): Promise<StudioProjectSummary> {
    const agg = await tx.query<{
      total: string;
      done: string;
      pending: string;
      in_flight: string;
      failed: string;
    }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE status = 'done')::text AS done,
         COUNT(*) FILTER (WHERE status = 'pending')::text AS pending,
         COUNT(*) FILTER (WHERE status IN ('submitting', 'submitted'))::text AS in_flight,
         COUNT(*) FILTER (WHERE status = 'failed')::text AS failed
       FROM studio.film_shots
       WHERE project_id = $1`,
      [row.id]
    );
    const c = agg.rows[0] ?? { total: '0', done: '0', pending: '0', in_flight: '0', failed: '0' };
    const masterPlaybackUrl = await this.resolvePlaybackUrl(
      row.master_r2_key,
      row.master_drive_file_id
    );
    return {
      id: row.id,
      tenantId: row.tenant_id,
      slug: row.slug,
      title: row.title,
      genre: row.genre,
      visualStyle: row.visual_style,
      logline: row.logline,
      status: row.status,
      targetSequences: Number(row.target_sequences),
      resolution: row.resolution,
      canaryApproved: Boolean(row.canary_approved),
      maxInFlightPostCanary: Number(row.max_in_flight_post_canary),
      spendUsd: Number(row.spend_usd),
      estBudgetUsd: Number(row.est_budget_usd),
      retryCount: Number(row.retry_count),
      masterPlaybackUrl,
      youtubeUrl: row.youtube_url,
      notes: row.notes,
      counts: {
        total: Number(c.total),
        done: Number(c.done),
        pending: Number(c.pending),
        inFlight: Number(c.in_flight),
        failed: Number(c.failed),
      },
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  private async logEvent(
    tx: TransactionalDbClient,
    tenantId: string,
    projectId: string | null,
    kind: string,
    actorPrincipalId: string | null,
    message: string,
    metadata: Record<string, unknown> = {}
  ): Promise<void> {
    await tx.query(
      `INSERT INTO studio.film_events (tenant_id, project_id, kind, actor_principal_id, message, metadata_json)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [tenantId, projectId, kind, actorPrincipalId, message, JSON.stringify(metadata)]
    );
  }

  public async createFilmProject(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    input: CreateStudioFilmProjectInput;
    meta: RequestAuditMeta;
  }): Promise<StudioProjectSummary> {
    return this.runScoped(params.session, params.rawTenantId, async (tx, tenantId) => {
      const id = `flm_${randomHex(8)}`;
      const unitUsd = params.input.resolution === '4k' ? 0.8 : 0.4;
      const estBudgetUsd = Number((params.input.targetSequences * 8 * unitUsd).toFixed(2));

      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM studio.film_projects WHERE tenant_id = $1 AND slug = $2`,
        [tenantId, params.input.slug]
      );
      if (existing.rows.length > 0) {
        throw new DomainError(
          409,
          'DUPLICATE_FILM_SLUG',
          `A film project with slug '${params.input.slug}' already exists in this workspace.`
        );
      }

      const ins = await tx.query<RawProjectRow>(
        `INSERT INTO studio.film_projects (
           id, tenant_id, slug, title, genre, visual_style, logline, status,
           target_sequences, resolution, canary_approved, max_in_flight_post_canary,
           spend_usd, est_budget_usd, created_by_principal_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, 'awaiting_approval',
           $8, $9, FALSE, $10, 0.00, $11, $12
         )
         RETURNING *`,
        [
          id,
          tenantId,
          params.input.slug,
          params.input.title,
          params.input.genre,
          params.input.visualStyle,
          params.input.logline,
          params.input.targetSequences,
          params.input.resolution,
          params.input.maxInFlightPostCanary,
          estBudgetUsd,
          params.session.principalId,
        ]
      );
      await this.logEvent(
        tx,
        tenantId,
        id,
        'project_created',
        params.session.principalId,
        `Created film project '${params.input.title}' (${params.input.slug}, ${params.input.resolution}, est. $${estBudgetUsd.toFixed(2)}).`,
        { requestId: params.meta.requestId }
      );
      return this.mapProjectRow(tx, ins.rows[0]!);
    });
  }

  public async seedFilmShots(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    projectId: string;
    input: SeedStudioFilmShotsInput;
  }): Promise<{ insertedCount: number; totalShots: number }> {
    return this.runScoped(params.session, params.rawTenantId, async (tx, tenantId) => {
      const proj = await tx.query<{ id: string }>(
        `SELECT id FROM studio.film_projects WHERE id = $1 AND tenant_id = $2`,
        [params.projectId, tenantId]
      );
      if (proj.rows.length === 0) {
        throw new DomainError(404, 'FILM_PROJECT_NOT_FOUND', 'Film project not found.');
      }

      let insertedCount = 0;
      for (const s of params.input.shots) {
        const res = await tx.query(
          `INSERT INTO studio.film_shots (
             id, tenant_id, project_id, shot_no, seq_no, seq_title, video_prompt, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
           ON CONFLICT (project_id, shot_no) DO NOTHING`,
          [`sht_${randomHex(8)}`, tenantId, params.projectId, s.shotNo, s.seqNo, s.seqTitle, s.videoPrompt]
        );
        insertedCount += res.rowCount ?? 0;
      }

      const countRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM studio.film_shots WHERE project_id = $1`,
        [params.projectId]
      );
      return { insertedCount, totalShots: Number(countRes.rows[0]?.cnt ?? 0) };
    });
  }

  public async listFilmProjects(
    session: AuthenticatedSession,
    rawTenantId: string
  ): Promise<StudioProjectSummary[]> {
    return this.runScoped(session, rawTenantId, async (tx, tenantId) => {
      const res = await tx.query<RawProjectRow>(
        `SELECT * FROM studio.film_projects
         WHERE tenant_id = $1
         ORDER BY updated_at DESC`,
        [tenantId]
      );
      const out: StudioProjectSummary[] = [];
      for (const row of res.rows) {
        out.push(await this.mapProjectRow(tx, row));
      }
      return out;
    });
  }

  public async getFilmProjectDetail(
    session: AuthenticatedSession,
    rawTenantId: string,
    projectId: string
  ): Promise<{
    project: StudioProjectSummary;
    shots: StudioShotRecord[];
    events: Array<{ id: number; kind: string; message: string; createdAt: string }>;
  }> {
    return this.runScoped(session, rawTenantId, async (tx, tenantId) => {
      const projRes = await tx.query<RawProjectRow>(
        `SELECT * FROM studio.film_projects WHERE id = $1 AND tenant_id = $2`,
        [projectId, tenantId]
      );
      if (projRes.rows.length === 0) {
        throw new DomainError(404, 'FILM_PROJECT_NOT_FOUND', 'Film project not found.');
      }
      const project = await this.mapProjectRow(tx, projRes.rows[0]!);
      const shotRes = await tx.query<RawShotRow>(
        `SELECT * FROM studio.film_shots WHERE project_id = $1 ORDER BY shot_no ASC`,
        [projectId]
      );
      const shots: StudioShotRecord[] = [];
      for (const sr of shotRes.rows) {
        shots.push(await this.mapShotRow(sr));
      }
      const evRes = await tx.query<{
        id: string | number;
        kind: string;
        message: string;
        created_at: string | Date;
      }>(
        `SELECT id, kind, message, created_at
         FROM studio.film_events
         WHERE project_id = $1
         ORDER BY created_at DESC
         LIMIT 40`,
        [projectId]
      );
      return {
        project,
        shots,
        events: evRes.rows.map((e) => ({
          id: Number(e.id),
          kind: e.kind,
          message: e.message,
          createdAt: new Date(e.created_at).toISOString(),
        })),
      };
    });
  }

  public async transitionProjectGate(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    projectId: string;
    gate: 'approve_render' | 'approve_canary' | 'pause_render' | 'retry_failed';
    meta: RequestAuditMeta;
  }): Promise<StudioProjectSummary> {
    return this.runScoped(params.session, params.rawTenantId, async (tx, tenantId) => {
      const projRes = await tx.query<RawProjectRow>(
        `SELECT * FROM studio.film_projects WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [params.projectId, tenantId]
      );
      if (projRes.rows.length === 0) {
        throw new DomainError(404, 'FILM_PROJECT_NOT_FOUND', 'Film project not found.');
      }
      const proj = projRes.rows[0]!;

      if (params.gate === 'approve_render') {
        const upd = await tx.query<RawProjectRow>(
          `UPDATE studio.film_projects
           SET status = 'rendering', canary_approved = FALSE, notes = 'Canary Clip #1 approved for rendering.', updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [proj.id]
        );
        await this.logEvent(tx, tenantId, proj.id, 'gate_approved', params.session.principalId,
          `Canary render approved for '${proj.title}' (strict 1-shot safety gate armed).`, { requestId: params.meta.requestId });
        return this.mapProjectRow(tx, upd.rows[0]!);
      }

      if (params.gate === 'approve_canary') {
        const upd = await tx.query<RawProjectRow>(
          `UPDATE studio.film_projects
           SET status = 'rendering', canary_approved = TRUE, notes = 'Canary visually approved — 3x parallel rendering unlocked.', updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [proj.id]
        );
        await this.logEvent(tx, tenantId, proj.id, 'canary_approved', params.session.principalId,
          `Canary Clip #1 signed off for '${proj.title}' — ${proj.max_in_flight_post_canary}x parallelism unlocked.`, { requestId: params.meta.requestId });
        return this.mapProjectRow(tx, upd.rows[0]!);
      }

      if (params.gate === 'pause_render') {
        const upd = await tx.query<RawProjectRow>(
          `UPDATE studio.film_projects
           SET status = 'needs_attention', notes = 'Paused by Director emergency brake.', updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [proj.id]
        );
        await this.logEvent(tx, tenantId, proj.id, 'paused', params.session.principalId,
          `Director paused '${proj.title}' via emergency render brake.`, { requestId: params.meta.requestId });
        return this.mapProjectRow(tx, upd.rows[0]!);
      }

      // retry_failed
      const resetRes = await tx.query(
        `UPDATE studio.film_shots
         SET status = 'pending', attempts = 0, operation_name = '', lease_owner = '', leased_at = NULL, error_note = '', updated_at = NOW()
         WHERE project_id = $1 AND status = 'failed'`,
        [proj.id]
      );
      const upd = await tx.query<RawProjectRow>(
        `UPDATE studio.film_projects
         SET status = 'rendering', notes = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [proj.id, `Requeued ${resetRes.rowCount ?? 0} failed shot(s) for rendering.`]
      );
      await this.logEvent(tx, tenantId, proj.id, 'retry_failed', params.session.principalId,
        `Reset ${resetRes.rowCount ?? 0} failed shot(s) to pending on '${proj.title}'.`, { requestId: params.meta.requestId });
      return this.mapProjectRow(tx, upd.rows[0]!);
    });
  }

  public async updateShotPromptAndRequeue(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    projectId: string;
    shotId: string;
    input: UpdateStudioShotPromptInput;
    meta: RequestAuditMeta;
  }): Promise<StudioShotRecord> {
    return this.runScoped(params.session, params.rawTenantId, async (tx, tenantId) => {
      const upd = await tx.query<RawShotRow>(
        `UPDATE studio.film_shots
         SET video_prompt = $1,
             status = CASE WHEN $2::boolean THEN 'pending' ELSE status END,
             attempts = CASE WHEN $2::boolean THEN 0 ELSE attempts END,
             operation_name = CASE WHEN $2::boolean THEN '' ELSE operation_name END,
             lease_owner = CASE WHEN $2::boolean THEN '' ELSE lease_owner END,
             leased_at = CASE WHEN $2::boolean THEN NULL ELSE leased_at END,
             r2_object_key = CASE WHEN $2::boolean THEN '' ELSE r2_object_key END,
             drive_file_id = CASE WHEN $2::boolean THEN '' ELSE drive_file_id END,
             qc_verdict = CASE WHEN $2::boolean THEN '' ELSE qc_verdict END,
             error_note = CASE WHEN $2::boolean THEN '' ELSE error_note END,
             updated_at = NOW()
         WHERE id = $3 AND project_id = $4 AND tenant_id = $5
         RETURNING *`,
        [params.input.videoPrompt, params.input.requeue, params.shotId, params.projectId, tenantId]
      );
      if (upd.rows.length === 0) {
        throw new DomainError(404, 'STUDIO_SHOT_NOT_FOUND', 'Shot not found in project.');
      }
      const shot = upd.rows[0]!;
      await this.logEvent(
        tx,
        tenantId,
        params.projectId,
        'shot_requeued',
        params.session.principalId,
        `Updated prompt for Shot #${shot.shot_no}${params.input.requeue ? ' and requeued for fresh render' : ''}.`,
        { shotId: shot.id, requestId: params.meta.requestId }
      );
      return this.mapShotRow(shot);
    });
  }

  /**
   * Race-free PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED` shot lease engine.
   * Enforces:
   *  1. Stale `submitting` lease fail-closed reaper (> staleLeaseMinutes -> failed)
   *  2. Strict 1-Shot Canary Gate (`!canary_approved` -> pauses at `awaiting_canary` after Shot #1)
   *  3. 2-Consecutive-Failure Circuit Breaker (`needs_attention`)
   *  4. Controlled post-canary concurrency (`max_in_flight_post_canary`, default 3)
   *  5. Atomic monotonic `spend_usd` accounting inside the same ACID transaction.
   */
  public async leaseNextRenderShot(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    projectId: string;
    input: LeaseNextStudioShotInput;
  }): Promise<StudioShotLeaseDecision> {
    return this.runScoped(params.session, params.rawTenantId, async (tx, tenantId) => {
      const projRes = await tx.query<RawProjectRow>(
        `SELECT * FROM studio.film_projects WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [params.projectId, tenantId]
      );
      if (projRes.rows.length === 0) {
        throw new DomainError(404, 'FILM_PROJECT_NOT_FOUND', 'Film project not found.');
      }
      const proj = projRes.rows[0]!;
      const effectiveMaxInFlight = proj.canary_approved
        ? Math.max(1, Math.min(5, Number(proj.max_in_flight_post_canary) || 3))
        : 1;

      if (proj.status !== 'rendering') {
        return {
          action: 'noop',
          reason: `project_status_is_${proj.status}`,
          effectiveMaxInFlight,
          activeInFlight: 0,
          projectStatus: proj.status,
        };
      }

      // 1. Fail-closed stale submitting leases
      await tx.query(
        `UPDATE studio.film_shots
         SET status = 'failed',
             error_note = 'Worker lease timed out in submitting state; marked failed to prevent duplicate billing.',
             lease_owner = '',
             leased_at = NULL,
             updated_at = NOW()
         WHERE project_id = $1
           AND status = 'submitting'
           AND leased_at IS NOT NULL
           AND leased_at < NOW() - ($2::integer * INTERVAL '1 minute')`,
        [proj.id, params.input.staleLeaseMinutes]
      );

      // 2. Inspect shot counts & terminal ordering
      const countsRes = await tx.query<{
        done_cnt: string;
        failed_cnt: string;
        in_flight_cnt: string;
        billed_cnt: string;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'done')::text AS done_cnt,
           COUNT(*) FILTER (WHERE status = 'failed')::text AS failed_cnt,
           COUNT(*) FILTER (WHERE status IN ('submitting', 'submitted'))::text AS in_flight_cnt,
           COUNT(*) FILTER (WHERE status IN ('done', 'submitted') OR (status = 'failed' AND btrim(operation_name) <> ''))::text AS billed_cnt
         FROM studio.film_shots
         WHERE project_id = $1`,
        [proj.id]
      );
      const doneCnt = Number(countsRes.rows[0]?.done_cnt ?? 0);
      const failedCnt = Number(countsRes.rows[0]?.failed_cnt ?? 0);
      const activeInFlight = Number(countsRes.rows[0]?.in_flight_cnt ?? 0);
      const billedCnt = Number(countsRes.rows[0]?.billed_cnt ?? 0);

      // 3. Enforce 1-Shot Canary Gate
      if (!proj.canary_approved && doneCnt >= 1) {
        await tx.query(
          `UPDATE studio.film_projects
           SET status = 'awaiting_canary',
               notes = 'Canary Clip #1 passed Vision QC — awaiting visual sign-off before unlocking 3x full-film rendering.',
               updated_at = NOW()
           WHERE id = $1`,
          [proj.id]
        );
        await this.logEvent(tx, tenantId, proj.id, 'milestone', params.session.principalId,
          `${proj.title}: Canary Clip #1 done — paused at awaiting_canary ($0 further spend until approval).`);
        return {
          action: 'paused_awaiting_canary',
          reason: 'canary_ready_for_review',
          effectiveMaxInFlight,
          activeInFlight,
          projectStatus: 'awaiting_canary',
        };
      }

      if (!proj.canary_approved && failedCnt >= 1) {
        await tx.query(
          `UPDATE studio.film_projects
           SET status = 'needs_attention',
               notes = 'Canary Shot failed before visual sign-off — paused to protect API budget.',
               updated_at = NOW()
           WHERE id = $1`,
          [proj.id]
        );
        return {
          action: 'paused_circuit_breaker',
          reason: 'canary_shot_failed',
          effectiveMaxInFlight,
          activeInFlight,
          projectStatus: 'needs_attention',
        };
      }

      // 4. Enforce 2-Consecutive-Failure Circuit Breaker
      const lastTwo = await tx.query<{ status: string; shot_no: number }>(
        `SELECT status, shot_no
         FROM studio.film_shots
         WHERE project_id = $1 AND status IN ('done', 'failed')
         ORDER BY updated_at DESC, shot_no DESC
         LIMIT 2`,
        [proj.id]
      );
      if (lastTwo.rows.length === 2 && lastTwo.rows[0]!.status === 'failed' && lastTwo.rows[1]!.status === 'failed') {
        await tx.query(
          `UPDATE studio.film_projects
           SET status = 'needs_attention',
               notes = $2,
               updated_at = NOW()
           WHERE id = $1`,
          [
            proj.id,
            `Circuit breaker tripped after 2 consecutive shot failures (#${lastTwo.rows[1]!.shot_no}, #${lastTwo.rows[0]!.shot_no}).`,
          ]
        );
        await this.logEvent(tx, tenantId, proj.id, 'failure', params.session.principalId,
          `${proj.title}: circuit breaker paused rendering after 2 consecutive shot failures.`);
        return {
          action: 'paused_circuit_breaker',
          reason: 'two_consecutive_failures',
          effectiveMaxInFlight,
          activeInFlight,
          projectStatus: 'needs_attention',
        };
      }

      // 5. Enforce In-Flight Cap
      if (activeInFlight >= effectiveMaxInFlight) {
        return {
          action: 'noop',
          reason: 'max_in_flight_reached',
          effectiveMaxInFlight,
          activeInFlight,
          projectStatus: proj.status,
        };
      }

      // 6. Atomic `FOR UPDATE SKIP LOCKED` lease of lowest pending shot
      const candidateRes = await tx.query<RawShotRow>(
        `SELECT *
         FROM studio.film_shots
         WHERE project_id = $1
           AND status = 'pending'
           AND attempts < max_attempts
         ORDER BY shot_no ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        [proj.id]
      );
      if (candidateRes.rows.length === 0) {
        return {
          action: 'noop',
          reason: 'no_pending_shots',
          effectiveMaxInFlight,
          activeInFlight,
          projectStatus: proj.status,
        };
      }

      const candidate = candidateRes.rows[0]!;
      const leasedRes = await tx.query<RawShotRow>(
        `UPDATE studio.film_shots
         SET status = 'submitting',
             attempts = attempts + 1,
             lease_owner = $2,
             leased_at = NOW(),
             error_note = '',
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [candidate.id, params.input.workerId]
      );

      // 7. Monotonic spend increment
      const unitUsd = proj.resolution === '4k' ? 0.8 : 0.4;
      const nextSpendUsd = Number(
        Math.max(Number(proj.spend_usd) + unitUsd, (billedCnt + 1) * unitUsd).toFixed(2)
      );
      await tx.query(
        `UPDATE studio.film_projects
         SET spend_usd = $2, updated_at = NOW()
         WHERE id = $1`,
        [proj.id, nextSpendUsd]
      );

      const shot = await this.mapShotRow(leasedRes.rows[0]!);
      return {
        action: 'leased',
        reason: 'ok',
        effectiveMaxInFlight,
        activeInFlight: activeInFlight + 1,
        projectStatus: proj.status,
        nextSpendUsd,
        shot,
      };
    });
  }

  public async completeLeasedShot(params: {
    session: AuthenticatedSession;
    rawTenantId: string;
    projectId: string;
    shotId: string;
    input: CompleteStudioShotInput;
  }): Promise<{ shot: StudioShotRecord; projectStatus: string }> {
    return this.runScoped(params.session, params.rawTenantId, async (tx, tenantId) => {
      const existing = await tx.query<RawShotRow>(
        `SELECT * FROM studio.film_shots WHERE id = $1 AND project_id = $2 AND tenant_id = $3 FOR UPDATE`,
        [params.shotId, params.projectId, tenantId]
      );
      if (existing.rows.length === 0) {
        throw new DomainError(404, 'STUDIO_SHOT_NOT_FOUND', 'Shot not found.');
      }
      const cur = existing.rows[0]!;
      const nextStatus =
        params.input.outcome === 'done'
          ? 'done'
          : params.input.outcome === 'qc_retry' && Number(cur.attempts) < Number(cur.max_attempts)
            ? 'pending'
            : 'failed';

      const upd = await tx.query<RawShotRow>(
        `UPDATE studio.film_shots
         SET status = $2,
             operation_name = COALESCE($3, operation_name),
             r2_object_key = COALESCE($4, r2_object_key),
             drive_file_id = COALESCE($5, drive_file_id),
             qc_verdict = COALESCE($6, qc_verdict),
             error_note = COALESCE($7, error_note),
             lease_owner = '',
             leased_at = NULL,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          cur.id,
          nextStatus,
          params.input.operationName ?? null,
          params.input.r2ObjectKey ?? null,
          params.input.driveFileId ?? null,
          params.input.qcVerdict ?? null,
          params.input.errorNote ?? null,
        ]
      );

      // Check if every shot in the project is now `done` -> auto-mark `rendered`
      const rem = await tx.query<{ remaining: string; total: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE status <> 'done')::text AS remaining,
           COUNT(*)::text AS total
         FROM studio.film_shots
         WHERE project_id = $1`,
        [params.projectId]
      );
      let projectStatus = 'rendering';
      if (Number(rem.rows[0]?.total ?? 0) > 0 && Number(rem.rows[0]?.remaining ?? 1) === 0) {
        await tx.query(
          `UPDATE studio.film_projects SET status = 'rendered', updated_at = NOW() WHERE id = $1`,
          [params.projectId]
        );
        projectStatus = 'rendered';
      } else {
        const pRes = await tx.query<{ status: string }>(
          `SELECT status FROM studio.film_projects WHERE id = $1`,
          [params.projectId]
        );
        projectStatus = pRes.rows[0]?.status ?? 'rendering';
      }

      return { shot: await this.mapShotRow(upd.rows[0]!), projectStatus };
    });
  }
}
