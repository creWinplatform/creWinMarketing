import { createHash } from 'node:crypto';
import type { Db } from '../db/client';
import type { UnexpectedError } from './server-log';

// The operator's "Son hatalar" list: unexpected server errors grouped by place and cause, so the team running Ryzevo sees a
// fault without reading the server log. Messages are masked before they are stored (addresses, phone numbers and long
// numbers can sit inside a driver message), rows older than 30 days are dropped and the list never holds more than 300.
export type ErrorEventRow = { fingerprint: string; source: string; name: string; code: string | null; message: string; frames: string[]; occurrences: number; firstSeen: string; lastSeen: string };
export const ERROR_EVENT_LIMITS = { keepDays: 30, maxRows: 300, quietMs: 5000 } as const;

export function maskMessage(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[e-posta]')
    .replace(/https?:\/\/[^\s'")]+/g, match => { try { const url = new URL(match); return `${url.origin}${url.pathname}`; } catch { return '[adres]'; } })
    .replace(/\+?\d[\d\s().-]{8,}\d/g, '[numara]')
    .slice(0, 300);
}
// Same place, kind and message with the numbers taken out: one row however many ids or counts the message carried.
export function errorFingerprint(event: Pick<UnexpectedError, 'where' | 'name' | 'code' | 'message'>): string {
  return createHash('sha256').update([event.where, event.name, event.code || '', event.message.replace(/\d+/g, '#')].join('\u0000')).digest('hex');
}

// Writes are fire-and-forget and never throw. A burst of the same error is folded: within quietMs only a counter grows,
// and the next write adds it, so a failing database is not hammered by its own error reports.
export function errorEventSink(db: Db, now: () => number = Date.now) {
  const pending = new Map<string, { event: UnexpectedError; extra: number; lastWrite: number }>();
  let pruned = 0;
  return (raw: UnexpectedError) => {
    const event = { ...raw, message: maskMessage(raw.message) }, fingerprint = errorFingerprint(event), at = now();
    const entry = pending.get(fingerprint);
    if (entry && at - entry.lastWrite < ERROR_EVENT_LIMITS.quietMs) { entry.extra++; entry.event = event; return; }
    const add = 1 + (entry?.extra || 0);
    pending.set(fingerprint, { event, extra: 0, lastWrite: at });
    if (pending.size > 500) pending.clear();
    void recordErrorEvent(db, fingerprint, event, add, new Date(at).toISOString(), at - pruned > 3_600_000 ? (pruned = at, true) : false).catch(() => undefined);
  };
}

export async function recordErrorEvent(db: Db, fingerprint: string, event: UnexpectedError, add: number, at: string, prune: boolean): Promise<void> {
  const frames = JSON.stringify(event.frames.slice(0, 3).map(line => line.slice(0, 200)));
  const update = () => db.prepare('UPDATE platform_error_events SET occurrences=occurrences+?,last_seen=?,message=?,frames_json=? WHERE fingerprint=?').run(add, at, event.message, frames, fingerprint);
  if (!(await update()).changes) {
    try { await db.prepare('INSERT INTO platform_error_events(fingerprint,source,name,code,message,frames_json,occurrences,first_seen,last_seen) VALUES(?,?,?,?,?,?,?,?,?)').run(fingerprint, event.where.slice(0, 120), event.name.slice(0, 80), event.code ? event.code.slice(0, 40) : null, event.message, frames, add, at, at); }
    catch { await update(); } // another request inserted the same error first
  }
  if (prune) {
    await db.prepare('DELETE FROM platform_error_events WHERE last_seen<?').run(new Date(Date.parse(at) - ERROR_EVENT_LIMITS.keepDays * 86_400_000).toISOString());
    const overflow = await db.prepare('SELECT fingerprint FROM platform_error_events ORDER BY last_seen DESC LIMIT 1000 OFFSET ?').all<{ fingerprint: string }>(ERROR_EVENT_LIMITS.maxRows);
    for (const row of overflow) await db.prepare('DELETE FROM platform_error_events WHERE fingerprint=?').run(row.fingerprint);
  }
}

export async function readErrorEvents(db: Db, limit = 100): Promise<{ events: ErrorEventRow[]; total: number; keepDays: number }> {
  const rows = await db.prepare('SELECT fingerprint,source,name,code,message,frames_json,occurrences,first_seen,last_seen FROM platform_error_events ORDER BY last_seen DESC LIMIT ?')
    .all<{ fingerprint: string; source: string; name: string; code: string | null; message: string; frames_json: string; occurrences: number; first_seen: string; last_seen: string }>(Math.max(1, Math.min(300, limit)));
  const total = Number((await db.prepare('SELECT COUNT(*) AS n FROM platform_error_events').get<{ n: number }>())?.n || 0);
  return { total, keepDays: ERROR_EVENT_LIMITS.keepDays, events: rows.map(row => ({ fingerprint: row.fingerprint, source: row.source, name: row.name, code: row.code, message: row.message,
    frames: (() => { try { const list = JSON.parse(row.frames_json); return Array.isArray(list) ? list.map(String) : []; } catch { return []; } })(),
    occurrences: Number(row.occurrences), firstSeen: row.first_seen, lastSeen: row.last_seen })) };
}
// "Çözüldü": the row goes; if the error comes back it starts a new row.
export async function dismissErrorEvent(db: Db, fingerprint: unknown): Promise<boolean> {
  if (fingerprint === 'all') { await db.prepare('DELETE FROM platform_error_events').run(); return true; }
  if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) return false;
  await db.prepare('DELETE FROM platform_error_events WHERE fingerprint=?').run(fingerprint); return true;
}
