// Before a release: the SQL audit and the smoke flows against the local SQL Server test database. The unit tests run on
// SQLite only, so a statement that breaks only on SQL Server (Dec 2026: JSON booleans read as 'true') is caught here.
//   npm run db:release-check        (needs the local test container and appsettings.Test.json)
// Always uses appsettings.Test.json and refuses any server that is not local: the smoke test resets its database.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const settings = process.env.RELEASE_CHECK_SETTINGS || path.join(__dirname, '..', 'appsettings.Test.json'); // CI writes its own
if (!fs.existsSync(settings)) { console.error('appsettings.Test.json is missing: point it at the local SQL Server test container.'); process.exit(2); }
const env = { ...process.env, PLATFORM_APPSETTINGS_PATH: settings };
delete env.PLATFORM_MSSQL_CONNECTION; // an exported live connection string would win over the test settings
process.env.PLATFORM_APPSETTINGS_PATH = settings; delete process.env.PLATFORM_MSSQL_CONNECTION;
const { describe } = require('../lib/db/settings.cjs');
const target = describe();
if (!/^(127\.0\.0\.1|localhost)(,\d+)?$/i.test(target.server)) { console.error(`Refusing ${target.server || 'an empty server'}: the release check runs only against a local test server.`); process.exit(2); }

let failed = false;
// Smoke first: it recreates the database from the generated schema, which the audit then compiles against (a fresh CI server has none).
for (const [label, script] of [['smoke flows', 'mssql-smoke.cjs'], ['SQL audit', 'mssql-sql-audit.cjs']]) {
  console.log(`\n== ${label} (${target.server}/${target.database})`);
  const run = spawnSync(process.execPath, [path.join(__dirname, script)], { env, stdio: 'inherit' });
  if (run.status !== 0) { failed = true; console.error(`${label} failed (exit ${run.status}).`); }
}
console.log(failed ? '\nRelease check FAILED: fix the items above before deploying.' : '\nRelease check passed.');
process.exit(failed ? 1 : 0);
