import { MarketingStoreError } from './errors';
// Routes answer an unexpected failure with a general message; this keeps the cause in the server log, so a fault that
// only shows on one database (Dec 2026: SQL Server read a JSON true as 'true') is seen in a day, not months. Expected
// errors (MarketingStoreError: validation, permissions, conflicts) are the user's answer and are not logged. Only the
// error's kind, a short message and the first code frames are written: no request body, no user data.
export function logUnexpected(where: string, error: unknown): void {
  if (error instanceof MarketingStoreError) return;
  try {
    // Read by shape, not instanceof: drivers and sandboxes may throw errors from another realm.
    const value = (error && typeof error === 'object' ? error : {}) as { name?: unknown; message?: unknown; stack?: unknown; code?: unknown; number?: unknown };
    const message = typeof value.message === 'string' ? value.message : String(error), code = value.code ?? value.number;
    const frames = (typeof value.stack === 'string' ? value.stack : '').split('\n').slice(1).map(line => line.trim()).filter(line => line.startsWith('at ')).slice(0, 3);
    console.error('platform_unexpected_error', JSON.stringify({ where, name: typeof value.name === 'string' ? value.name : typeof error, code: code === undefined || code === null ? null : String(code), message: message.slice(0, 300), frames }));
  } catch { /* logging never breaks the response */ }
}
