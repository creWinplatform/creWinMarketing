const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('./platform-loader.cjs');

// A panel started from another folder (a second release slot, a preview) must keep reading and writing the same
// data/ and agent files, so every such path goes through lib/data-dir.ts (CREWIN_WEB_DATA_DIR / CREWINJOB_AGENT_DIR).
test('runtime files are found through one data folder setting, never through the working folder directly', () => {
  const root = path.join(__dirname, '..');
  const files = [];
  const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full); } };
  walk(path.join(root, 'lib')); walk(path.join(root, 'app'));
  const offenders = files.filter(file => !file.endsWith(path.join('lib', 'data-dir.ts')))
    .flatMap(file => fs.readFileSync(file, 'utf8').split('\n').map((line, index) => ({ file: path.relative(root, file), line: index + 1, text: line })))
    // The SQLite file has its own setting (PLATFORM_DATABASE_PATH); the agent bridge keeps its own override.
    .filter(row => /process\.cwd\(\)\s*,\s*['"](data|\.\.)['"]/.test(row.text) && !/platform\.sqlite|'\.claude'/.test(row.text) && !/agent-bridge\.ts$/.test(row.file));
  assert.deepEqual(offenders.map(row => `${row.file}:${row.line}`), []);

  const saved = { data: process.env.CREWIN_WEB_DATA_DIR, agent: process.env.CREWINJOB_AGENT_DIR };
  try {
    process.env.CREWIN_WEB_DATA_DIR = path.join(root, 'shared-data'); process.env.CREWINJOB_AGENT_DIR = path.join(root, 'shared-agent');
    const { webDataDir, agentRoot } = load(path.join(root, 'lib', 'data-dir.ts'));
    assert.equal(webDataDir(), path.join(root, 'shared-data')); assert.equal(agentRoot(), path.join(root, 'shared-agent'));
  } finally { for (const [key, value] of [['CREWIN_WEB_DATA_DIR', saved.data], ['CREWINJOB_AGENT_DIR', saved.agent]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});
