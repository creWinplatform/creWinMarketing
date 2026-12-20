import type { Db } from '../db/client';

// The schema this code expects: the last migration in database.ts (a test keeps the two equal). db:upgrade brings a
// SQL Server database up to it; the Operations page shows both numbers so a deploy can be checked without the database.
export const PLATFORM_SCHEMA_VERSION = 89;

// Commit and build time are fixed at build (next.config.mjs); the start time is this server process's.
const startedAt = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
export type VersionSnapshot = { commit: string | null; builtAt: string | null; startedAt: string; node: string; schema: { database: number | null; code: number }; worker: { lastSuccessAt: string | null; failures: number } | null };

export async function versionSnapshot(db: Db): Promise<VersionSnapshot> {
  let database: number | null = null;
  try { const row = await db.prepare('SELECT MAX(version) AS v FROM platform_migrations').get<{ v: number | null }>(); database = row?.v == null ? null : Number(row.v); } catch { database = null; }
  // The scheduled-jobs worker: after a release (which pauses it) this shows that it runs again.
  let worker: VersionSnapshot['worker'] = null;
  try { const row = await db.prepare("SELECT last_success_at, consecutive_failures FROM platform_worker_observations WHERE component='platform-worker'").get<{ last_success_at: string | null; consecutive_failures: number }>(); worker = row ? { lastSuccessAt: row.last_success_at || null, failures: Number(row.consecutive_failures) || 0 } : null; } catch { worker = null; }
  const commit = process.env.RYZEVO_BUILD_COMMIT || '', builtAt = process.env.RYZEVO_BUILD_TIME || '';
  return { commit: /^[a-f0-9]{7,40}$/.test(commit) ? commit : null, builtAt: builtAt && Number.isFinite(Date.parse(builtAt)) ? builtAt : null, startedAt, node: process.version, schema: { database, code: PLATFORM_SCHEMA_VERSION }, worker };
}
