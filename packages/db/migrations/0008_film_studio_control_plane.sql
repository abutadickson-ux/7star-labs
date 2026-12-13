-- ============================================================================
-- 0008_film_studio_control_plane.sql
-- Phase 4: Dedicated PostgreSQL 16 Film Studio Control Plane + SKIP LOCKED Queue
-- Replaces n8n Data Table polling with ACID transactions, strict FK/CHECK
-- integrity, FORCE ROW LEVEL SECURITY, and Cloudflare R2 / Drive media keys.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS studio;
REVOKE ALL ON SCHEMA studio FROM PUBLIC;

CREATE TABLE IF NOT EXISTS studio.film_projects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  genre TEXT NOT NULL DEFAULT 'Sci-Fi / Survival Feature',
  visual_style TEXT NOT NULL DEFAULT 'Realistic Cinematic' CHECK (
    visual_style IN ('Realistic Cinematic', '3D Cartoon Animation')
  ),
  logline TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN (
      'draft', 'queued', 'writing_bible', 'failed_bible', 'outlined',
      'shots_writing', 'shots_busy', 'awaiting_approval', 'rendering',
      'awaiting_canary', 'rendered', 'needs_attention', 'assembling',
      'assembled', 'youtube_approved', 'uploading_youtube', 'published_youtube'
    )
  ),
  target_sequences INTEGER NOT NULL DEFAULT 21 CHECK (target_sequences BETWEEN 1 AND 100),
  resolution TEXT NOT NULL DEFAULT '1080p' CHECK (resolution IN ('1080p', '4k')),
  canary_approved BOOLEAN NOT NULL DEFAULT FALSE,
  max_in_flight_post_canary INTEGER NOT NULL DEFAULT 3 CHECK (max_in_flight_post_canary BETWEEN 1 AND 5),
  spend_usd NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (spend_usd >= 0),
  est_budget_usd NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (est_budget_usd >= 0),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  master_r2_key TEXT NOT NULL DEFAULT '',
  master_drive_file_id TEXT NOT NULL DEFAULT '',
  youtube_url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  bible_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  lookbook_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_principal_id TEXT REFERENCES platform.principals(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_studio_projects_tenant_status
  ON studio.film_projects (tenant_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS studio.film_shots (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES studio.film_projects(id) ON DELETE CASCADE,
  shot_no INTEGER NOT NULL CHECK (shot_no >= 1),
  seq_no INTEGER NOT NULL DEFAULT 1 CHECK (seq_no >= 1),
  seq_title TEXT NOT NULL DEFAULT '',
  video_prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'submitting', 'submitted', 'done', 'failed')
  ),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 5),
  operation_name TEXT NOT NULL DEFAULT '',
  lease_owner TEXT NOT NULL DEFAULT '',
  leased_at TIMESTAMPTZ,
  r2_object_key TEXT NOT NULL DEFAULT '',
  drive_file_id TEXT NOT NULL DEFAULT '',
  qc_verdict TEXT NOT NULL DEFAULT '',
  error_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, shot_no)
);
CREATE INDEX IF NOT EXISTS idx_studio_shots_tenant_project
  ON studio.film_shots (tenant_id, project_id, shot_no ASC);
CREATE INDEX IF NOT EXISTS idx_studio_shots_pending_lease
  ON studio.film_shots (project_id, shot_no ASC)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_studio_shots_inflight
  ON studio.film_shots (project_id, status, leased_at)
  WHERE status IN ('submitting', 'submitted');

CREATE TABLE IF NOT EXISTS studio.film_events (
  id BIGSERIAL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  project_id TEXT REFERENCES studio.film_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  actor_principal_id TEXT REFERENCES platform.principals(id) ON DELETE SET NULL,
  message TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_studio_events_tenant_created
  ON studio.film_events (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_studio_events_project_created
  ON studio.film_events (project_id, created_at DESC);

-- ============================================================================
-- Mandatory PostgreSQL Engine-Level Tenant Isolation (FORCE ROW LEVEL SECURITY)
-- ============================================================================
DO $$
DECLARE
  tbl TEXT;
  studio_tables TEXT[] := ARRAY['film_projects', 'film_shots', 'film_events'];
BEGIN
  FOREACH tbl IN ARRAY studio_tables LOOP
    EXECUTE format('ALTER TABLE studio.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE studio.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rls_studio_tenant_isolation ON studio.%I;', tbl);
    EXECUTE format(
      'CREATE POLICY rls_studio_tenant_isolation ON studio.%I
         USING ((SELECT platform.is_hq_admin()) OR tenant_id = (SELECT platform.current_tenant_id()))
         WITH CHECK ((SELECT platform.is_hq_admin()) OR tenant_id = (SELECT platform.current_tenant_id()));',
      tbl
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sevenstar_tenant_app') THEN
    GRANT USAGE ON SCHEMA studio TO sevenstar_tenant_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA studio TO sevenstar_tenant_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA studio TO sevenstar_tenant_app;
  END IF;
END $$;
