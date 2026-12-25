const test = require('node:test');
const assert = require('node:assert/strict');

process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'test-key';
const ai = require('../ai-client.js');
const { generateWithCustomPrompt, generateSinglePlatform } = require('../generator.js');

const data = { jobs: { total: 1023, active: 893, newThisWeek: null }, newJobs: [], stats: { jobs: '893', seafarers: '11145' } };

// Metin modeli çağrılmaz; yalnızca ona ne gönderildiğine bakılır.
async function requests(run) {
  const seen = [], original = ai.messages.create;
  ai.messages.create = async request => { seen.push(request); return { content: [{ text: 'ok' }] }; };
  try { await run(); } finally { ai.messages.create = original; }
  return seen;
}

test('every social post gets the number of jobs listed on the site and may not use any other figure or a vague amount', async () => {
  const [custom, single] = await requests(async () => {
    await generateWithCustomPrompt('instagram', '3. zabitler için kısa bir gönderi', data, undefined, 'tr', '');
    await generateSinglePlatform('linkedin', 'ilan_ozeti', data);
  });
  assert.match(custom.messages[0].content, /893 aktif ilan/);
  assert.match(single.messages[0].content, /"totalJobs": 893/);
  for (const { system } of [custom, single]) {
    assert.match(system, /Use only figures given in this prompt or in the user's request/);
    assert.match(system, /binlerce/);
  }
});
