import type { Db } from '../db/client';
import { platformDatabase } from './database';

// Whether the platform database answers a trivial query within the time limit. Used by the readiness check and by the
// start-up warm-up, so the first visitors after a restart do not each wait for the connection pool to open.
export async function databaseReady(timeoutMs = 5000, open: () => Pick<Db, 'get'> = platformDatabase): Promise<'ok' | 'unavailable'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = open().get('SELECT 1 AS ok').then(row => (row as { ok?: unknown } | undefined)?.ok !== undefined);
    const late = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); });
    return await Promise.race([query, late]) ? 'ok' : 'unavailable';
  } catch { return 'unavailable'; }
  finally { if (timer) clearTimeout(timer); }
}

// Opens the pool right after start, trying a few times; it never stops the server from starting.
export async function warmDatabase(attempts = 4, pauseMs = 3000, timeoutMs = 20000, log: (line: string) => void = line => console.log(line), open: () => Pick<Db, 'get'> = platformDatabase) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now(), state = await databaseReady(timeoutMs, open);
    if (state === 'ok') { log(`platform_database_ready ${JSON.stringify({ attempt, ms: Date.now() - started })}`); return true; }
    if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, pauseMs));
  }
  log(`platform_database_unavailable ${JSON.stringify({ attempts })}`);
  return false;
}
