// Node.js only (see instrumentation.ts): warms the SQL Server pool in the background; it never delays or stops start-up.
export function warmOnStart() {
  if (process.env.PLATFORM_DATABASE_PROVIDER !== 'mssql') return;
  void import('./lib/platform/database-ready').then(({ warmDatabase }) => warmDatabase()).catch(() => undefined);
}
