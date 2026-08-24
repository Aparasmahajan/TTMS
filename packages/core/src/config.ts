import fs from 'node:fs';
import path from 'node:path';

/**
 * The workbook belongs to the deployment, not to whichever workspace package happened
 * to launch the process, so the default location is anchored to the monorepo root.
 */
function findRepoRoot(start: string): string {
  let dir = path.resolve(start);
  for (let depth = 0; depth < 8; depth++) {
    const manifest = path.join(dir, 'package.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { workspaces?: unknown };
      if (parsed.workspaces) return dir;
    } catch {
      // Not a manifest, or not readable — keep walking up.
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start);
}

export type StorageDriverKind = 'local_xlsx' | 'graph';

export interface Config {
  storageDriver: StorageDriverKind;
  workbookPath: string;
  backupDir: string;
  maxBackups: number;
  repoAdapter: 'excel' | 'sql';
  /** Required when repoAdapter is 'sql'; ignored otherwise. */
  databaseUrl: string | undefined;
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  bcryptCost: number;
  writeRateLimitPerMinute: number;
  graph: {
    siteId: string | undefined;
    driveItemId: string | undefined;
    tenantId: string | undefined;
    clientId: string | undefined;
    clientSecret: string | undefined;
  };
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const root = env.TTMS_DATA_DIR ?? path.join(findRepoRoot(process.cwd()), 'data');
  const workbookPath = env.WORKBOOK_PATH ?? path.join(root, 'ttms.xlsx');

  const secret = env.JWT_SECRET ?? '';
  if (!secret && env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be set in production');
  }

  return {
    storageDriver: (env.STORAGE_DRIVER as StorageDriverKind) ?? 'local_xlsx',
    workbookPath,
    backupDir: env.BACKUP_DIR ?? path.join(path.dirname(workbookPath), 'backups'),
    maxBackups: int(env.MAX_BACKUPS, 20),
    repoAdapter: (env.REPO_ADAPTER as 'excel' | 'sql') ?? 'excel',
    databaseUrl: env.DATABASE_URL || undefined,
    jwtSecret: secret || 'ttms-development-secret-change-me-0123456789',
    accessTokenTtlSeconds: int(env.ACCESS_TOKEN_TTL, 15 * 60),
    refreshTokenTtlSeconds: int(env.REFRESH_TOKEN_TTL, 30 * 24 * 60 * 60),
    bcryptCost: int(env.BCRYPT_COST, 12),
    writeRateLimitPerMinute: int(env.WRITE_RATE_LIMIT, 240),
    graph: {
      siteId: env.GRAPH_SITE_ID,
      driveItemId: env.GRAPH_DRIVE_ITEM_ID,
      tenantId: env.GRAPH_TENANT_ID,
      clientId: env.GRAPH_CLIENT_ID,
      clientSecret: env.GRAPH_CLIENT_SECRET,
    },
  };
}
