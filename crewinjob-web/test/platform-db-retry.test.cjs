const test = require('node:test'), assert = require('node:assert/strict');
const { load } = require('./platform-loader.cjs');
const { checkIdleConnectionsOnly, mssqlDb, transientConnectionError } = load('../db/client.ts');

// A stand-in for an mssql pool: connect and query failures are scripted; no server is used.
const fakeSql = { NVarChar: () => 'nvarchar', Int: 'int', BigInt: 'bigint', Float: 'float', VarBinary: () => 'varbinary', MAX: -1 };
const failure = (name, code) => Object.assign(new Error(`${name} ${code}`), { name, code });
function fakePool({ connects = [], queries = [] } = {}) {
  const pool = { connected: false, connectCalls: 0, queryCalls: 0,
    async connect() { pool.connectCalls++; const next = connects.shift(); if (next) throw next; pool.connected = true; return pool; },
    request() { return { input() {}, async query() { pool.queryCalls++; const next = queries.shift(); if (next) throw next; return { recordset: [{ ok: 1 }] }; } }; },
    async close() {} };
  return pool;
}

test('a connection that could not be opened or handed out is tried once more; query errors and bad logins are not', async () => {
  assert.equal(transientConnectionError(failure('ConnectionError', 'ETIMEOUT')), true);
  assert.equal(transientConnectionError(failure('ConnectionError', 'ELOGIN')), false, 'a wrong password does not get better');
  assert.equal(transientConnectionError(failure('RequestError', 'ETIMEOUT')), false, 'a statement that reached the server is not repeated');
  let pool = fakePool({ connects: [failure('ConnectionError', 'ETIMEOUT')] });
  assert.deepEqual({ ...await mssqlDb(pool, fakeSql, 1).get('SELECT 1 AS ok') }, { ok: 1 }); assert.equal(pool.connectCalls, 2);
  pool = fakePool({ connects: [failure('ConnectionError', 'ETIMEOUT'), failure('ConnectionError', 'ETIMEOUT')] });
  await assert.rejects(mssqlDb(pool, fakeSql, 1).get('SELECT 1 AS ok'), /ETIMEOUT/, 'only one more try'); assert.equal(pool.connectCalls, 2);
  pool = fakePool({ connects: [failure('ConnectionError', 'ELOGIN')] });
  await assert.rejects(mssqlDb(pool, fakeSql, 1).get('SELECT 1 AS ok'), /ELOGIN/); assert.equal(pool.connectCalls, 1);
  pool = fakePool({ queries: [failure('ConnectionError', 'ENOTOPEN')] });
  assert.deepEqual({ ...await mssqlDb(pool, fakeSql, 1).get('SELECT 1 AS ok') }, { ok: 1 }); assert.equal(pool.queryCalls, 2);
  pool = fakePool({ queries: [failure('RequestError', 'EREQUEST')] });
  await assert.rejects(mssqlDb(pool, fakeSql, 1).run('UPDATE t SET a=1'), /EREQUEST/); assert.equal(pool.queryCalls, 1, 'a failed statement is never sent twice');
  // A later statement after a failed connect connects again.
  pool = fakePool({ connects: [failure('ConnectionError', 'ESOCKET'), failure('ConnectionError', 'ESOCKET')] }); const db = mssqlDb(pool, fakeSql, 1);
  await assert.rejects(db.get('SELECT 1 AS ok')); assert.deepEqual({ ...await db.get('SELECT 1 AS ok') }, { ok: 1 });
});

test('a pooled connection is checked only after it sat idle, and always when it is known to be broken', async () => {
  const checks = [], pool = { _poolValidate(connection) { checks.push(connection); return Boolean(connection) && !connection.closed && !connection.hasError; } }, one = { closed: false, hasError: false };
  assert.equal(checkIdleConnectionsOnly(pool, 200), pool);
  assert.equal(await pool._poolValidate(one), true); assert.equal(checks.length, 1, 'the first use is checked');
  assert.equal(await pool._poolValidate(one), true); assert.equal(await pool._poolValidate(one), true); assert.equal(checks.length, 1, 'used moments ago: no extra round trip');
  await new Promise(resolve => setTimeout(resolve, 260)); assert.equal(await pool._poolValidate(one), true); assert.equal(checks.length, 2, 'after a pause it is checked again');
  one.closed = true; assert.equal(await pool._poolValidate(one), false); one.closed = false; one.hasError = true; assert.equal(await pool._poolValidate(one), false); assert.equal(checks.length, 4);
  assert.equal(await pool._poolValidate(undefined), false);
  const other = {}; assert.equal(checkIdleConnectionsOnly(other), other, 'a driver without the hook is left alone');
  // The hook is internal to mssql: a package update that renames it would silently bring the extra round trips back.
  const sql = require('mssql'); assert.equal(typeof new sql.ConnectionPool('Server=localhost;Database=x;User Id=x;Password=x')._poolValidate, 'function');
});

test('readiness: the database answers a trivial query in time, or the check says unavailable without throwing', async () => {
  const { databaseReady, warmDatabase } = load('database-ready.ts'), use = db => () => db;
  assert.equal(await databaseReady(100, use({ get: async () => ({ ok: 1 }) })), 'ok');
  assert.equal(await databaseReady(20, use({ get: () => new Promise(() => {}) })), 'unavailable', 'a hung pool times out');
  assert.equal(await databaseReady(100, use({ get: async () => { throw new Error('down'); } })), 'unavailable');
  assert.equal(await databaseReady(100, () => { throw new Error('no settings'); }), 'unavailable');
  let calls = 0; const lines = [];
  assert.equal(await warmDatabase(4, 1, 100, line => lines.push(line), use({ get: async () => { if (++calls < 3) throw new Error('down'); return { ok: 1 }; } })), true);
  assert.match(lines[0], /^platform_database_ready \{"attempt":3/);
  assert.equal(await warmDatabase(2, 1, 100, line => lines.push(line), use({ get: async () => { throw new Error('down'); } })), false); assert.match(lines.at(-1), /^platform_database_unavailable/);
});
