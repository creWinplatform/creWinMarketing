const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NextRequest } = require('next/server');

// A stand-in for the crewinjob-agent folder: the backend figures come from the test, a text is never really written.
const agent = fs.mkdtempSync(path.join(os.tmpdir(), 'crewin-texts-'));
fs.mkdirSync(path.join(agent, 'modules'));
fs.writeFileSync(path.join(agent, 'modules/api.js'), 'module.exports = { fetchAllData: async () => JSON.parse(process.env.TEST_CREWIN_DATA), getJobListings: async userId => { const jobs = JSON.parse(process.env.TEST_CREWIN_JOBS)[userId]; if (!jobs) throw new Error("backend down"); return jobs; }, trackActivationEvent: async event => { if (event !== "email_sent") throw new Error("no event without a signature"); } };');
fs.writeFileSync(path.join(agent, 'modules/retention.js'), 'module.exports = { renderJobMatchEmail: jobs => ({ subject: "Jobs", html: `<p>${jobs.length} jobs</p>` }) };');
fs.writeFileSync(path.join(agent, 'modules/messaging-send.js'), 'module.exports = { broadcastPersonalizedEmail: async items => { process.env.TEST_CREWIN_SENT = JSON.stringify(items); return { sent: items.length, failed: 0, errors: [], results: items.map(item => ({ to: item.to, success: true })) }; } };');
fs.writeFileSync(path.join(agent, 'modules/blog.js'), 'module.exports = { MONTHLY_BLOG_TOPICS: [{}], generateBlogArticle: async (topic, stats, language, model) => `article with ${stats.jobs} jobs${model ? ` by ${model}` : ""}` };');
fs.writeFileSync(path.join(agent, 'generator.js'), 'module.exports = { generateWithCustomPrompt: async () => "custom post", generateSinglePlatform: async () => "ready post" };');
Object.assign(process.env, { CREWINJOB_AGENT_DIR: agent, CREWIN_WEB_DATA_DIR: agent, PLATFORM_DATABASE_PROVIDER: 'sqlite', PLATFORM_DATABASE_PATH: ':memory:', PLATFORM_ENCRYPTION_KEY: 'a'.repeat(64) });
test.after(() => fs.rmSync(agent, { recursive: true, force: true }));

const { load } = require('./platform-loader.cjs');
const generate = load('../../app/api/generate/route.ts').POST;
const click = load('../../app/api/track/click/route.ts').GET;
const ask = async (body, data) => {
  process.env.TEST_CREWIN_DATA = JSON.stringify(data);
  const response = await generate(new NextRequest('http://localhost/api/generate', { method: 'POST', body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
};
const figures = { isRealData: true, stats: { seafarers: '11145', jobs: '893', businesses: '149' } };
const outage = { isRealData: false, stats: { seafarers: '0', jobs: '0', businesses: '0' } };

test('no text with "0 active jobs" is written while the Crewin backend does not answer', async () => {
  for (const body of [{ type: 'blog', topic: 'STCW' }, { type: 'social', platform: 'linkedin' }, { type: 'registration' }, { type: 'reactivation_email' }]) {
    const { status, body: answer } = await ask(body, outage);
    assert.equal(status, 502, body.type);
    assert.match(answer.error, /güncel sayılar alınamadı/);
  }
  assert.deepEqual(await ask({ type: 'social', platform: 'linkedin', customPrompt: 'Kısa bir gönderi' }, outage), { status: 200, body: { content: 'custom post' } }, 'a free request needs no figures');
});

test('the figures are used as soon as the backend answers again', async () => {
  assert.equal((await ask({ type: 'blog', topic: 'STCW' }, outage)).status, 502);
  assert.deepEqual(await ask({ type: 'blog', topic: 'STCW' }, figures), { status: 200, body: { content: 'article with 893 jobs' } });
});

test('the text model picked in the header reaches the article', async () => {
  assert.equal((await ask({ type: 'blog', topic: 'STCW', textModel: 'gemini-3.8-flash' }, figures)).body.content, 'article with 893 jobs by gemini-3.8-flash');
});

test('a job mail goes only to people with a job in it, and to no one while the job list is down', async () => {
  const jobMatch = load('../../app/api/messaging/email/send-job-match/route.ts').POST;
  const send = async jobs => {
    Object.assign(process.env, { TEST_CREWIN_JOBS: JSON.stringify(jobs), TEST_CREWIN_SENT: '[]' });
    const recipients = ['ayse', 'mehmet', 'ali'].map((name, userId) => ({ email: `${name}@example.com`, userId, nationality: 'PH', unsubscribeUrl: `https://crewinjob.com/unsubscribe?t=${userId}` }));
    const response = await jobMatch(new NextRequest('http://localhost/api', { method: 'POST', body: JSON.stringify({ recipients }) }));
    return { status: response.status, body: await response.json(), to: JSON.parse(process.env.TEST_CREWIN_SENT).map(item => `${item.to}: ${/\d+ jobs/.exec(item.html)}`) };
  };
  const some = await send({ 0: [{ id: 1 }, { id: 2 }], 1: [] });
  assert.deepEqual([some.status, some.body.sent, some.body.withoutJobs, some.to], [200, 1, 2, ['ayse@example.com: 2 jobs']]);
  const none = await send({});
  assert.deepEqual([none.status, none.body.error, none.to], [502, 'İlan listesi alınamadı veya yayında ilan yok; e-posta gönderilmedi.', []]);
});

// Mails sent before 25 December 2026 carry a button to /account/profile, which the site does not have (404).
test('buttons of mails already sent lead to the pages that replaced theirs', async () => {
  const target = async url => new URL((await click(new NextRequest(`http://localhost/api/track/click?uid=1&url=${encodeURIComponent(url)}`))).headers.get('location'));
  const cv = await target('https://www.crewinjob.com/account/profile?onboarding=cv&utm_source=email');
  assert.equal(cv.pathname, '/seafarer/profile/import-document');
  assert.equal(cv.searchParams.get('utm_source'), 'email');
  assert.equal((await target('https://www.crewinjob.com/account/profile')).pathname, '/seafarer/profile/general-information');
  assert.equal((await target('https://www.crewinjob.com/jobs/detail/11841')).href, 'https://www.crewinjob.com/jobs/detail/11841');
  assert.equal((await target('https://example.org/account/profile')).href, 'https://crewinjob.com/account/login');
});
