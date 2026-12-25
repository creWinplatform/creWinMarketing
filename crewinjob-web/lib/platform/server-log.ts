import { MarketingStoreError } from './errors';
// Routes answer an unexpected failure with a general message; this keeps the cause in the server log, so a fault that
// only shows on one database (Dec 2026: SQL Server read a JSON true as 'true') is seen in a day, not months. Expected
// errors (MarketingStoreError: validation, permissions, conflicts) are the user's answer and are not logged, unless they
// carry a `cause` (a failed AI step). Only the error's kind, a short message and the first code frames are written: no
// request body, no user data.
// The same record also goes to the operator's "Son hatalar" list when the application's database registered a sink
// (lib/platform/error-events.ts); tests and scripts that open their own database have none.
export type UnexpectedError = { where: string; name: string; code: string | null; message: string; frames: string[] };
type Sink = (event: UnexpectedError) => void;
const holder = globalThis as typeof globalThis & { __ryzevoErrorSink?: Sink };
export function setErrorSink(sink: Sink | undefined): void { holder.__ryzevoErrorSink = sink; }

export function logUnexpected(where: string, error: unknown): void {
  if (error instanceof MarketingStoreError) { if (!error.cause) return; error = error.cause; }
  try {
    // Read by shape, not instanceof: drivers and sandboxes may throw errors from another realm.
    const value = (error && typeof error === 'object' ? error : {}) as { name?: unknown; message?: unknown; stack?: unknown; code?: unknown; number?: unknown };
    const message = typeof value.message === 'string' ? value.message : String(error), code = value.code ?? value.number;
    const frames = (typeof value.stack === 'string' ? value.stack : '').split('\n').slice(1).map(line => line.trim()).filter(line => line.startsWith('at ')).slice(0, 3);
    const event: UnexpectedError = { where, name: typeof value.name === 'string' ? value.name : typeof error, code: code === undefined || code === null ? null : String(code), message: message.slice(0, 300), frames };
    console.error('platform_unexpected_error', JSON.stringify(event));
    holder.__ryzevoErrorSink?.(event);
  } catch { /* logging never breaks the response */ }
}
