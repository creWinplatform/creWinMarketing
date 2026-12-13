// CI: waits until the SQL Server named by the release-check settings accepts a login (a new container needs ~20 s).
//   RELEASE_CHECK_SETTINGS=/path/appsettings.json node scripts/mssql-wait.cjs [seconds]
const sql = require('mssql');
process.env.PLATFORM_APPSETTINGS_PATH = process.env.RELEASE_CHECK_SETTINGS || process.env.PLATFORM_APPSETTINGS_PATH || '';
delete process.env.PLATFORM_MSSQL_CONNECTION;
const { connectionString, describe } = require('../lib/db/settings.cjs');
const limit = Date.now() + Number(process.argv[2] || 120) * 1000;
(async () => {
  const master = connectionString().replace(/Database=[^;]*/i, 'Database=master');
  for (let attempt = 1; ; attempt++) {
    try { const pool = await new sql.ConnectionPool(master).connect(); await pool.close(); console.log(`SQL Server ${describe().server} is ready (attempt ${attempt}).`); return; }
    catch (error) {
      if (Date.now() > limit) { console.error(`SQL Server did not accept a login in time: ${error.message}`); process.exit(1); }
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
})();
