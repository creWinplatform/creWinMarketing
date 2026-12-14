// Next.js runs register() once when the server starts. On SQL Server the connection pool is opened here, so the
// first requests after a deploy or restart do not each wait for it (instrumentation-node.ts). The runtime check must
// stay in this exact form so the edge build leaves the Node-only import out.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { warmOnStart } = await import('./instrumentation-node');
    warmOnStart();
  }
}
