import type { AppEnv } from '../env.ts';
import { sha256HexBytes, timingSafeEqualStr } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';

export const ALLOWED_DR_ARTIFACTS = ['mpesa', 'n8n_config', 'n8n'] as const;
export type DrArtifactName = (typeof ALLOWED_DR_ARTIFACTS)[number];

const MAX_DR_SNAPSHOT_BYTES = 20 * 1024 * 1024; // 20 MiB (safe margin under Cloudflare KV 25 MiB limit)
const DR_RETENTION_TTL_SECONDS = 30 * 24 * 3600; // 30 days
const CLUSTER_HEARTBEAT_TTL_SECONDS = 3600; // 1 hour
const DR_MANIFEST_KEY = 'dr:manifest:latest';
const CLUSTER_HEARTBEAT_KEY = 'cluster:heartbeat:latest';

export interface DrArtifactMetadata {
  artifact: DrArtifactName;
  stamp: string;
  sha256: string;
  cipher: string;
  sizeBytes: number;
  uploadedAt: string;
}

export interface DrManifestSnapshot {
  lastUploadedAt: string;
  artifacts: Partial<Record<DrArtifactName, DrArtifactMetadata>>;
}

export interface ClusterContainerHealth {
  name: string;
  status: string;
  healthy: boolean;
}

export interface StoredClusterHeartbeat {
  host: string;
  timestamp: string;
  receivedAt: string;
  diskUsedPct: number;
  memUsedPct: number;
  loadAvg1m: number;
  pgActiveConnections: number;
  pgMaxConnections: number;
  pgDbSizeMb: number;
  redisQueueWait: number;
  redisMemoryMb: number;
  containers: ClusterContainerHealth[];
  latestBackupStamp?: string;
  latestBackupAgeHours?: number;
}

export interface ClusterAndDrTelemetry {
  dr: {
    configured: boolean;
    lastUploadedAt: string | null;
    backupAgeHours: number | null;
    stale: boolean;
    artifacts: Partial<Record<DrArtifactName, DrArtifactMetadata>>;
  };
  cluster: {
    reported: boolean;
    host: string | null;
    timestamp: string | null;
    receivedAt: string | null;
    heartbeatAgeMinutes: number | null;
    stale: boolean;
    diskUsedPct: number | null;
    memUsedPct: number | null;
    loadAvg1m: number | null;
    pgActiveConnections: number | null;
    pgMaxConnections: number | null;
    pgConnPct: number | null;
    pgDbSizeMb: number | null;
    redisQueueWait: number | null;
    redisMemoryMb: number | null;
    containers: ClusterContainerHealth[];
    unhealthyContainers: string[];
    latestBackupStamp: string | null;
    latestBackupAgeHours: number | null;
    healthy: boolean;
  };
}

export function isAllowedDrArtifact(value: string): value is DrArtifactName {
  return (ALLOWED_DR_ARTIFACTS as readonly string[]).includes(value);
}

export async function assertOpsTelemetryAuth(env: AppEnv, providedToken: string | undefined): Promise<void> {
  const expected = (env.OPS_TELEMETRY_TOKEN ?? '').trim();
  if (!expected) {
    throw new AppError(
      503,
      'OPS_TELEMETRY_UNCONFIGURED',
      'Ops telemetry token is not configured on this environment.'
    );
  }
  const token = (providedToken ?? '').trim();
  if (!token || !(await timingSafeEqualStr(token, expected))) {
    throw new AppError(401, 'UNAUTHORIZED_OPS_TOKEN', 'Valid X-7Star-Ops-Token header is required.');
  }
}

export async function uploadEncryptedDrSnapshot(
  env: AppEnv,
  input: {
    artifact: string;
    stamp: string;
    sha256Header: string;
    cipher?: string;
    bytes: ArrayBuffer;
  }
): Promise<DrArtifactMetadata> {
  if (!env.DR_BACKUP_KV) {
    throw new AppError(503, 'DR_STORAGE_UNCONFIGURED', 'DR_BACKUP_KV namespace is not bound.');
  }

  const artifact = input.artifact.trim().toLowerCase();
  if (!isAllowedDrArtifact(artifact)) {
    throw new AppError(
      400,
      'INVALID_DR_ARTIFACT',
      `Artifact must be one of: ${ALLOWED_DR_ARTIFACTS.join(', ')}.`
    );
  }

  const stamp = input.stamp.trim();
  if (!/^[0-9]{8}-[0-9]{6}Z?$/.test(stamp)) {
    throw new AppError(
      400,
      'INVALID_DR_STAMP',
      'X-DR-Stamp must use UTC compact timestamp format YYYYMMDD-HHMMSSZ.'
    );
  }

  const expectedSha = input.sha256Header.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
    throw new AppError(400, 'INVALID_DR_SHA256', 'X-DR-Sha256 must be a valid 64-character lowercase SHA-256 hex.');
  }

  const sizeBytes = input.bytes.byteLength;
  if (sizeBytes <= 0) {
    throw new AppError(400, 'EMPTY_DR_SNAPSHOT', 'Encrypted DR snapshot payload cannot be empty.');
  }
  if (sizeBytes > MAX_DR_SNAPSHOT_BYTES) {
    throw new AppError(
      413,
      'DR_SNAPSHOT_TOO_LARGE',
      `Encrypted DR snapshot exceeds ${Math.floor(MAX_DR_SNAPSHOT_BYTES / (1024 * 1024))} MiB KV ceiling.`
    );
  }

  const actualSha = await sha256HexBytes(input.bytes);
  if (actualSha !== expectedSha) {
    throw new AppError(
      422,
      'DR_CHECKSUM_MISMATCH',
      'Uploaded ciphertext SHA-256 does not match X-DR-Sha256 header.'
    );
  }

  const uploadedAt = new Date().toISOString();
  const cipher = (input.cipher || 'aes-256-cbc-pbkdf2-600k').trim().slice(0, 64);
  const metadata: DrArtifactMetadata = {
    artifact,
    stamp,
    sha256: actualSha,
    cipher,
    sizeBytes,
    uploadedAt,
  };

  let manifest: DrManifestSnapshot = {
    lastUploadedAt: uploadedAt,
    artifacts: {},
  };
  try {
    const prevRaw =
      (await env.DR_BACKUP_KV.get(DR_MANIFEST_KEY)) ??
      (await env.RATE_LIMIT_KV.get(DR_MANIFEST_KEY));
    if (prevRaw) {
      const parsed = JSON.parse(prevRaw) as Partial<DrManifestSnapshot>;
      if (parsed && typeof parsed === 'object' && parsed.artifacts && typeof parsed.artifacts === 'object') {
        manifest = {
          lastUploadedAt: uploadedAt,
          artifacts: { ...parsed.artifacts },
        };
      }
    }
  } catch {
    // Re-initialize manifest cleanly if corrupted
  }
  manifest.artifacts[artifact] = metadata;
  manifest.lastUploadedAt = uploadedAt;
  const manifestJson = JSON.stringify(manifest);

  await Promise.all([
    env.DR_BACKUP_KV.put(`dr:artifact:${artifact}:${stamp}`, input.bytes, {
      expirationTtl: DR_RETENTION_TTL_SECONDS,
      metadata,
    }),
    env.DR_BACKUP_KV.put(`dr:latest:${artifact}`, input.bytes, {
      expirationTtl: DR_RETENTION_TTL_SECONDS,
      metadata,
    }),
    env.DR_BACKUP_KV.put(DR_MANIFEST_KEY, manifestJson, {
      expirationTtl: DR_RETENTION_TTL_SECONDS,
    }),
    env.RATE_LIMIT_KV.put(DR_MANIFEST_KEY, manifestJson, {
      expirationTtl: DR_RETENTION_TTL_SECONDS,
    }).catch(() => {}),
  ]);

  logEvent('info', 'dr_snapshot_uploaded', {
    artifact,
    stamp,
    sizeBytes,
    sha256Prefix: actualSha.slice(0, 12),
    cipher,
  });

  return metadata;
}

export async function downloadEncryptedDrSnapshot(
  env: AppEnv,
  rawArtifact: string
): Promise<{ bytes: ArrayBuffer; metadata: DrArtifactMetadata }> {
  if (!env.DR_BACKUP_KV) {
    throw new AppError(503, 'DR_STORAGE_UNCONFIGURED', 'DR_BACKUP_KV namespace is not bound.');
  }
  const artifact = rawArtifact.trim().toLowerCase();
  if (!isAllowedDrArtifact(artifact)) {
    throw new AppError(
      400,
      'INVALID_DR_ARTIFACT',
      `Artifact must be one of: ${ALLOWED_DR_ARTIFACTS.join(', ')}.`
    );
  }

  const result = await env.DR_BACKUP_KV.getWithMetadata<DrArtifactMetadata>(
    `dr:latest:${artifact}`,
    'arrayBuffer'
  );
  if (!result.value) {
    throw new AppError(404, 'DR_SNAPSHOT_NOT_FOUND', `No encrypted DR snapshot found for '${artifact}'.`);
  }

  let metadata = result.metadata;
  if (!metadata) {
    const manifestRaw = await env.DR_BACKUP_KV.get(DR_MANIFEST_KEY).catch(() => null);
    if (manifestRaw) {
      const parsed = JSON.parse(manifestRaw) as Partial<DrManifestSnapshot>;
      metadata = parsed.artifacts?.[artifact] ?? null;
    }
  }

  const actualSha = metadata?.sha256 || (await sha256HexBytes(result.value));
  const resolvedMeta: DrArtifactMetadata = metadata ?? {
    artifact,
    stamp: 'unknown',
    sha256: actualSha,
    cipher: 'aes-256-cbc-pbkdf2-600k',
    sizeBytes: result.value.byteLength,
    uploadedAt: new Date().toISOString(),
  };

  return {
    bytes: result.value,
    metadata: resolvedMeta,
  };
}

export async function recordClusterHeartbeat(
  env: AppEnv,
  payload: Omit<StoredClusterHeartbeat, 'receivedAt'>
) {
  const receivedAt = new Date().toISOString();
  const stored: StoredClusterHeartbeat = {
    ...payload,
    receivedAt,
  };

  await env.RATE_LIMIT_KV.put(CLUSTER_HEARTBEAT_KEY, JSON.stringify(stored), {
    expirationTtl: CLUSTER_HEARTBEAT_TTL_SECONDS,
  });

  const pgConnPct = Math.round((payload.pgActiveConnections / Math.max(1, payload.pgMaxConnections)) * 1000) / 10;
  const unhealthyContainers = payload.containers.filter((c) => !c.healthy).map((c) => c.name);
  const degraded = payload.diskUsedPct > 85 || pgConnPct > 80 || unhealthyContainers.length > 0;

  logEvent(degraded ? 'warn' : 'info', 'cluster_heartbeat_received', {
    host: payload.host,
    diskUsedPct: payload.diskUsedPct,
    memUsedPct: payload.memUsedPct,
    loadAvg1m: payload.loadAvg1m,
    pgActiveConnections: payload.pgActiveConnections,
    pgMaxConnections: payload.pgMaxConnections,
    pgConnPct,
    redisQueueWait: payload.redisQueueWait,
    unhealthyContainers,
    latestBackupAgeHours: payload.latestBackupAgeHours ?? null,
  });

  return {
    receivedAt,
    host: payload.host,
    diskUsedPct: payload.diskUsedPct,
    memUsedPct: payload.memUsedPct,
    pgConnPct,
    unhealthyContainers,
    healthy: !degraded,
  };
}

export async function getClusterAndDrTelemetry(env: AppEnv, nowMs = Date.now()): Promise<ClusterAndDrTelemetry> {
  const [manifestRaw, heartbeatRaw] = await Promise.all([
    env.RATE_LIMIT_KV.get(DR_MANIFEST_KEY)
      .then((v) => v ?? env.DR_BACKUP_KV?.get(DR_MANIFEST_KEY) ?? null)
      .catch(() => null),
    env.RATE_LIMIT_KV.get(CLUSTER_HEARTBEAT_KEY).catch(() => null),
  ]);

  let manifest: DrManifestSnapshot | null = null;
  if (manifestRaw) {
    try {
      manifest = JSON.parse(manifestRaw) as DrManifestSnapshot;
    } catch {
      manifest = null;
    }
  }

  let heartbeat: StoredClusterHeartbeat | null = null;
  if (heartbeatRaw) {
    try {
      heartbeat = JSON.parse(heartbeatRaw) as StoredClusterHeartbeat;
    } catch {
      heartbeat = null;
    }
  }

  const lastUploadedAt = manifest?.lastUploadedAt ?? null;
  const uploadedMs = lastUploadedAt ? Date.parse(lastUploadedAt) : NaN;
  const backupAgeHours = Number.isFinite(uploadedMs)
    ? Math.max(0, Math.round(((nowMs - uploadedMs) / 3_600_000) * 10) / 10)
    : null;
  const drStale = backupAgeHours !== null ? backupAgeHours > 26 : false;

  const hbRefIso = heartbeat?.receivedAt ?? heartbeat?.timestamp ?? null;
  const hbMs = hbRefIso ? Date.parse(hbRefIso) : NaN;
  const heartbeatAgeMinutes = Number.isFinite(hbMs)
    ? Math.max(0, Math.round(((nowMs - hbMs) / 60_000) * 10) / 10)
    : null;
  const hbStale = heartbeatAgeMinutes !== null ? heartbeatAgeMinutes > 20 : false;
  const pgConnPct =
    heartbeat && heartbeat.pgMaxConnections > 0
      ? Math.round((heartbeat.pgActiveConnections / heartbeat.pgMaxConnections) * 1000) / 10
      : null;
  const unhealthyContainers = heartbeat
    ? heartbeat.containers.filter((c) => !c.healthy).map((c) => c.name)
    : [];
  const clusterHealthy = heartbeat
    ? !hbStale && heartbeat.diskUsedPct <= 85 && (pgConnPct ?? 0) <= 80 && unhealthyContainers.length === 0
    : true;

  return {
    dr: {
      configured: Boolean(env.DR_BACKUP_KV),
      lastUploadedAt,
      backupAgeHours,
      stale: drStale,
      artifacts: manifest?.artifacts ?? {},
    },
    cluster: {
      reported: Boolean(heartbeat),
      host: heartbeat?.host ?? null,
      timestamp: heartbeat?.timestamp ?? null,
      receivedAt: heartbeat?.receivedAt ?? null,
      heartbeatAgeMinutes,
      stale: hbStale,
      diskUsedPct: heartbeat?.diskUsedPct ?? null,
      memUsedPct: heartbeat?.memUsedPct ?? null,
      loadAvg1m: heartbeat?.loadAvg1m ?? null,
      pgActiveConnections: heartbeat?.pgActiveConnections ?? null,
      pgMaxConnections: heartbeat?.pgMaxConnections ?? null,
      pgConnPct,
      pgDbSizeMb: heartbeat?.pgDbSizeMb ?? null,
      redisQueueWait: heartbeat?.redisQueueWait ?? null,
      redisMemoryMb: heartbeat?.redisMemoryMb ?? null,
      containers: heartbeat?.containers ?? [],
      unhealthyContainers,
      latestBackupStamp: heartbeat?.latestBackupStamp ?? null,
      latestBackupAgeHours: heartbeat?.latestBackupAgeHours ?? null,
      healthy: clusterHealthy,
    },
  };
}
