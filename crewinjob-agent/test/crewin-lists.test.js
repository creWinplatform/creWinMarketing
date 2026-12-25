const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const AGENT = path.join(__dirname, '..');

// Verisi ve ayarları olmayan bir agent kopyası: CLI veriyi kendi dosyalarının yanında okuyup yazar
function agentCopy(t, data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewin-agent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['modules', 'job-bot-cli.js', 'ai-client.js']) fs.cpSync(path.join(AGENT, name), path.join(dir, name), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'));
  for (const [name, value] of Object.entries(data)) fs.writeFileSync(path.join(dir, 'data', name), JSON.stringify(value));
  return { dir, read: name => JSON.parse(fs.readFileSync(path.join(dir, 'data', name), 'utf8')) };
}

// Panelin çağırdığı biçimde: kısa girdi argümanla, uzun girdi '-' ve stdin ile
function cli(dir, action, input = {}, { stdin = false, env = {} } = {}) {
  const json = JSON.stringify(input);
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ['job-bot-cli.js', action, stdin ? '-' : json], {
      cwd: dir, timeout: 30000, maxBuffer: 8 * 1024 * 1024,
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT || '', NODE_PATH: path.join(AGENT, 'node_modules'), ...env },
    }, (error, stdout, stderr) => {
      try { resolve(JSON.parse(stdout)); } catch { reject(error || new Error(stderr || stdout)); }
    });
    if (stdin) child.stdin.end(json);
  });
}

async function fakeApi(t, answer) {
  const server = http.createServer(async (req, res) => {
    let sent = ''; for await (const chunk of req) sent += chunk;
    const url = new URL(req.url, 'http://localhost');
    const { status = 200, body } = url.pathname.endsWith('/Authenticate') ? { body: { result: { accessToken: 'test', expireInSeconds: 3600 } } } : answer(url, sent && JSON.parse(sent));
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { CREWINJOB_API_URL: `http://127.0.0.1:${server.address().port}`, CREWINJOB_API_USERNAME: 'test', CREWINJOB_API_PASSWORD: 'test' };
}

const waiting = count => Array.from({ length: count }, (_, i) => ({
  id: `item-${String(i).padStart(4, '0')}`, score: 70, status: 'pending', sourceText: 'x', jobData: {},
  queuedAt: new Date(Date.UTC(2026, 6, 1) + i * 60000).toISOString(),
}));

test('review_queue returns one page, newest first, with the total and every id', async t => {
  const { dir } = agentCopy(t, { 'review-queue.json': [...waiting(60), { id: 'done', status: 'approved', queuedAt: '2026-12-01T00:00:00Z' }] });
  const first = await cli(dir, 'review_queue');
  assert.deepEqual([first.ok, first.total, first.page, first.pages, first.queue.length, first.ids.length], [true, 60, 0, 3, 25, 60]);
  assert.equal(first.queue[0].id, 'item-0059');
  assert.ok(!first.ids.includes('done'));
  const last = await cli(dir, 'review_queue', { page: 2 });
  assert.deepEqual(last.queue.map(i => i.id), waiting(10).map(i => i.id).reverse());
  // Son sayfa silinince panel artık olmayan bir sayfa isteyebilir
  assert.equal((await cli(dir, 'review_queue', { page: 99 })).page, 2);
});

test('a selection too long for a command line reaches the agent over stdin', async t => {
  const { dir, read } = agentCopy(t, { 'review-queue.json': waiting(3000) });
  const ids = waiting(2999).map(i => i.id);
  assert.ok(JSON.stringify({ ids }).length > 32767, 'longer than a Windows command line');
  assert.deepEqual(await cli(dir, 'bulk_reject', { ids }, { stdin: true }), { ok: true, count: 2999 });
  assert.deepEqual(read('review-queue.json').filter(i => i.status === 'pending').map(i => i.id), ['item-2999']);
});

const posted = () => [
  { ilanId: 1, applicationCount: 4, postedAt: new Date(Date.now() - 86400000).toISOString() },
  { ilanId: 2, applicationCount: 0, postedAt: new Date().toISOString() },
];

test('application counts: when the server refuses every posting the answer is an error and stored counts stay', async t => {
  const env = await fakeApi(t, () => ({ status: 403, body: { success: false, error: { message: 'Bu ilana ait basvurular icin yetkiniz bulunmuyor.' } } }));
  const { dir, read } = agentCopy(t, { 'posted-jobs.json': posted() });
  for (const action of ['job_stats', 'track_applications']) {
    const result = await cli(dir, action, {}, { env });
    assert.equal(result.ok, false, action);
    assert.match(result.error, /^Başvuru sayıları okunamadı: .*yetkisi yok/, action);
  }
  assert.deepEqual(read('posted-jobs.json').map(p => p.applicationCount), [4, 0]);
});

test('application counts: readable postings are saved, the others are counted as failed', async t => {
  const env = await fakeApi(t, url => url.searchParams.get('noticeId') === '2' ? { body: { result: { total: 7 } } } : { status: 403, body: { success: false } });
  const { dir, read } = agentCopy(t, { 'posted-jobs.json': posted() });
  const result = await cli(dir, 'job_stats', {}, { env });
  assert.deepEqual([result.ok, result.checked, result.updated, result.failed, result.error], [true, 2, 1, 1, null]);
  assert.deepEqual(read('posted-jobs.json').map(p => p.applicationCount), [4, 7]);
});

// Eski 600 harf sınırı 2.198 ilanda metnin sonunu (işveren, iletişim) kesmişti; Telegram'ın kendi sınırı 4096 harftir.
test('the review queue keeps the whole Telegram message', async t => {
  const { dir, read } = agentCopy(t, {}), text = `${'Chief Mate wanted. '.repeat(200)}Contact: crew@example.com`;
  const script = `require('./modules/auto-poster').addToReviewQueue({ chatId: 1, chatTitle: 'Group', messageId: 2, text: process.argv[1] }, { positionName: 'Chief Mate' }, 40)`;
  await new Promise((resolve, reject) => execFile(process.execPath, ['-e', script, text], { cwd: dir, timeout: 30000, env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT || '', NODE_PATH: path.join(AGENT, 'node_modules') } }, error => error ? reject(error) : resolve()));
  assert.ok(text.length > 3800 && text.length < 4096);
  assert.equal(read('review-queue.json')[0].sourceText, text);
});

// 19 Ekim 2026: pozisyon listesi alınamadığı için 1075 ilan, adı doğru ama numarası eksik olarak kuyruğa girdi.
const lookups = { 'Pozisyon/GetAll': [{ pozisyon: { id: 5, name: 'Chief Mate', trName: '1. Zabit' } }], 'Ulke/GetAll': [{ ulke: { id: 9, name: 'Greece' } }] };
const unnumbered = () => ['Chief Mate', 'Deniz Kuşu'].map((positionName, i) => ({
  id: `eksik-${i}`, score: 0, status: 'pending', needsPositionReview: true, reason: `Pozisyon tanımlanamadı: "${positionName}"`, sourceText: 'x', queuedAt: new Date(Date.UTC(2026, 9, 19) - i * 1000).toISOString(),
  jobData: { positionName, positionId: null, country: 'Greece', countryId: null, currency: 'USD', minPrice: 6000, maxPrice: 7000, explanation: 'Wanted: chief mate for a bulk carrier, joining in November.' },
}));

test('a job queued without a position number gets it back from its name, in the list and on approval', async t => {
  const created = [];
  const env = await fakeApi(t, (url, body) => {
    const list = lookups[url.pathname.split('/app/')[1]]; if (list) return { body: { result: { items: list } } };
    created.push(body); return { body: { result: 4321 } };
  });
  const { dir, read } = agentCopy(t, { 'review-queue.json': unnumbered() });
  const [known, unknown] = (await cli(dir, 'review_queue', {}, { env })).queue;
  assert.deepEqual([known.jobData.positionId, known.jobData.countryId, known.needsPositionReview, known.reason, known.score], [5, 9, undefined, undefined, 70]);
  assert.deepEqual([unknown.jobData.positionId, unknown.needsPositionReview], [null, true], 'a name the backend does not know is still chosen by a person');
  assert.equal(read('review-queue.json')[0].jobData.positionId, null, 'reading the list changes nothing');
  assert.equal((await cli(dir, 'approve_review', { id: 'eksik-1' }, { env })).ok, false);
  assert.equal(created.length, 0);
  assert.equal((await cli(dir, 'approve_review', { id: 'eksik-0' }, { env })).ok, true);
  assert.equal(JSON.stringify(created[0]).includes('"positionId":5'), true);
});

// Backend "Third Mate" (21) pozisyonunu listeden kaldırdı, aynı görev "3rd Officer" (97) adıyla kaldı; "Mate" (91) başka bir görev.
test('a position that left the backend list is found under its other name and never shortened to "Mate"', async t => {
  const names = { 5: 'Chief Mate', 97: '3rd Officer', 91: 'Mate' }, created = [];
  const env = await fakeApi(t, (url, body) => {
    const name = url.pathname.split('/app/')[1];
    if (name === 'Pozisyon/GetAll') return { body: { result: { items: Object.entries(names).map(([id, name]) => ({ pozisyon: { id: Number(id), name } })) } } };
    if (lookups[name]) return { body: { result: { items: lookups[name] } } };
    created.push(body); return { body: { result: 4321 } };
  });
  const item = (id, positionName, positionId) => ({ ...unnumbered()[0], id, needsPositionReview: undefined, reason: 'Skor düşük', jobData: { ...unnumbered()[0].jobData, positionName, positionId, _positionName: positionName } });
  const { dir } = agentCopy(t, { 'review-queue.json': [item('a', 'Third Mate', 21), item('b', 'Mate', null), item('c', 'Chief Mate', 5), item('d', 'Extra Mate', null), item('e', '3rd Officer', null)] });
  const { queue } = await cli(dir, 'review_queue', {}, { env }), byId = Object.fromEntries(queue.map(entry => [entry.id, entry]));
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(id => byId[id].jobData.positionId), [97, 91, 5, null, 97]);
  assert.deepEqual([byId.a.jobData._positionName, byId.a.reason], ['3rd Officer', 'Skor düşük'], 'the reason to look at the job stays');
  assert.equal((await cli(dir, 'approve_review', { id: 'a' }, { env })).ok, true);
  assert.equal(JSON.stringify(created[0]).includes('"positionId":97'), true);
});

test('approving looks up only the position: a country list that is down at that moment does not empty the country', async t => {
  const created = [];
  const env = await fakeApi(t, (url, body) => {
    const name = url.pathname.split('/app/')[1];
    if (name === 'Ulke/GetAll') return { status: 500, body: { success: false } };
    if (lookups[name]) return { body: { result: { items: lookups[name] } } };
    created.push(body); return { body: { result: 4321 } };
  });
  const [item] = unnumbered(); Object.assign(item.jobData, { countryId: 9, _countryName: 'Greece' });
  const { dir } = agentCopy(t, { 'review-queue.json': [item] });
  const [shown] = (await cli(dir, 'review_queue', {}, { env })).queue;
  assert.deepEqual([shown.jobData.positionId, shown.jobData.countryId, shown.jobData._countryName], [5, 9, 'Greece']);
  assert.equal((await cli(dir, 'approve_review', { id: item.id }, { env })).ok, true);
  for (const part of ['"positionId":5', '"countryId":9']) assert.ok(JSON.stringify(created[0]).includes(part), `${part} ${JSON.stringify(created[0])}`);
});

test('a position that left the backend list and has no other name there is chosen by a person', async t => {
  const created = [];
  const env = await fakeApi(t, (url, body) => {
    const list = lookups[url.pathname.split('/app/')[1]]; if (list) return { body: { result: { items: list } } };
    created.push(body); return { body: { result: 4321 } };
  });
  const [item] = unnumbered(); delete item.needsPositionReview; item.reason = 'Skor düşük'; Object.assign(item.jobData, { positionName: 'Motorman', positionId: 44, _positionName: 'Motorman' });
  const { dir } = agentCopy(t, { 'review-queue.json': [item, { ...item, id: 'adsiz', jobData: { ...item.jobData, positionName: undefined } }] });
  for (const shown of (await cli(dir, 'review_queue', {}, { env })).queue) assert.deepEqual([shown.needsPositionReview, shown.jobData.positionId, shown.jobData._positionName, shown.reason], [true, null, 'Motorman', 'Skor düşük'], shown.id);
  assert.match((await cli(dir, 'approve_review', { id: item.id }, { env })).error, /pozisyon seçilmeli/);
  assert.equal(created.length, 0);
  assert.equal((await cli(dir, 'approve_review', { id: item.id, positionId: 5 }, { env })).ok, true);
  assert.ok(JSON.stringify(created[0]).includes('"positionId":5'));
});

test('the review queue still opens when the position list cannot be read', async t => {
  const env = await fakeApi(t, () => ({ status: 500, body: { success: false } }));
  const { dir } = agentCopy(t, { 'review-queue.json': unnumbered() });
  const { ok, queue } = await cli(dir, 'review_queue', {}, { env });
  assert.deepEqual([ok, queue.length, queue[0].needsPositionReview], [true, 2, true]);
});

test('jobs are read from every shape the model answers in', async t => {
  const env = { ...await fakeApi(t, url => ({ body: { result: { items: lookups[url.pathname.split('/app/')[1]] } } })), GEMINI_API_KEY: 'test' };
  const { dir } = agentCopy(t, {});
  fs.writeFileSync(path.join(dir, 'ai-client.js'), `module.exports = { ...require(${JSON.stringify(path.join(AGENT, 'ai-client.js'))}), messages: { create: async () => ({ content: [{ text: process.env.AI_ANSWER }] }) } };`);
  const job = '{"positionName":"Chief Mate","country":"Greece"}', parse = async answer => cli(dir, 'parse_ai', { text: 'x' }, { env: { ...env, AI_ANSWER: answer } });
  for (const [answer, count] of [[`{"isJob":true,"jobs":[${job},${job}]}`, 2], [`[${job},${job}]`, 2], [`[${job}]`, 1], [`[{"isJob":true,"jobs":[${job}]}]`, 1],
    [`[{"isJob":true,${job.slice(1)},{"isJob":true,${job.slice(1)}]`, 2], [`[{"isJob":false},{"isJob":true,"jobs":[${job}]}]`, 1], [`[{"isJob":true,"jobs":[${job}]},{"isJob":true,"jobs":[${job}]}]`, 2], [`{\n  isJob": true,\n  jobs": [${job}]\n}`, 1]]) {
    const { data } = await parse(answer);
    assert.deepEqual([data.isJob, data.jobs.map(item => item.positionId)], [true, Array(count).fill(5)], answer);
  }
  for (const answer of ['{"isJob":false}', '[{"isJob":false}]', '[]']) assert.equal((await parse(answer)).data.isJob, false, answer);
  for (const answer of ['{"isJob":true,"jobs":[{"positionName":"Chief', '["Chief Mate","Cook"]', '"Chief Mate"']) assert.match((await parse(answer)).error, /JSON değil/, answer);
});
