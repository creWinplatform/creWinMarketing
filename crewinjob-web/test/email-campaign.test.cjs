const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./platform-loader.cjs');
const { sendInGroups, withoutDone } = load('../email-campaign.ts');
const plain = value => JSON.parse(JSON.stringify(value));
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => { if (typeof body === 'string') throw new SyntaxError('not JSON'); return body; } });
const people = count => Array.from({ length: count }, (_, i) => ({ email: `person${i}@example.com`, include: true }));

test('a campaign without a failure adds up its groups', async () => {
  const progress = [], sizes = [];
  const { done, ...result } = await sendInGroups(people(250), 100, async group => { sizes.push(group.length); return answer({ sent: group.length - 1, failed: 1, withoutJobs: 2, iys: { mode: 'measure', skipped: 0, wouldSkip: 3, queued: 1 } }); }, count => progress.push(count));
  assert.deepEqual(sizes, [100, 100, 50]);
  assert.deepEqual(progress, [100, 200, 250]);
  assert.equal(done.length, 250);
  assert.deepEqual(plain(result), { sent: 247, failed: 3, withoutJobs: 6, left: 0, iys: { mode: 'measure', skipped: 0, wouldSkip: 9, queued: 3 } });
});

// 25 December 2026: the screen forgot the groups before the failed one, and sending again mailed them a second time.
test('a send that stops part-way keeps its numbers, and sending again mails no one twice', async () => {
  const mailed = []; let list = people(250), down = true;
  const send = async group => {
    if (down && mailed.length) return answer({ error: 'İlan listesi alınamadı.' }, 502);
    mailed.push(...group.map(item => item.email)); return answer({ sent: group.length, failed: 0 });
  };
  const first = await sendInGroups(list.filter(item => item.include), 100, send);
  assert.deepEqual([first.sent, first.left, first.done.length, first.error], [100, 150, 100, 'İlan listesi alınamadı.']);
  list = withoutDone(first.done)(list); down = false;
  assert.equal(list.length, 250, 'the finished recipients stay in the list, unticked');
  const second = await sendInGroups(list.filter(item => item.include), 100, send);
  assert.deepEqual([second.sent, second.left, second.error], [150, 0, undefined]);
  assert.equal(mailed.length, 250);
  assert.equal(new Set(mailed).size, 250);
});

test('no group is asked after a failure; an answer that is not JSON and a lost connection are failures too', async () => {
  for (const [reply, message] of [[async () => answer('<html>', 502), 'HTTP 502'], [async () => answer('<html>'), 'HTTP 200'], [async () => { throw new TypeError('Failed to fetch'); }, 'Failed to fetch']]) {
    let calls = 0;
    const result = await sendInGroups(people(3), 1, async () => { calls++; return reply(); });
    assert.deepEqual([calls, result.sent, result.left, result.done.length, result.error], [1, 0, 3, 0, message]);
  }
});
