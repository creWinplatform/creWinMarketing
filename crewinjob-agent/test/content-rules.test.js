const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'test-key';
const ai = require('../ai-client.js');
const ctx = require('../context');
const { site } = require('../config');
const ads = require('../modules/ads.js'), messaging = require('../modules/messaging.js'), retention = require('../modules/retention.js');
const growth = require('../modules/seafarer-growth.js'), blog = require('../modules/blog.js'), seo = require('../modules/seo.js');
const { generateWithCustomPrompt, generateSinglePlatform } = require('../generator.js');

// api.fetchAllData() çıktısının biçimi: ayrıntılı alanlar ve yanında düz metinli stats özeti.
const data = {
  seafarers: { total: 11145, incompleteProfiles: 11089, newThisWeek: 12 },
  jobs: { total: 1023, active: 893, companies: 149, newThisWeek: null },
  stats: { seafarers: '11145', jobs: '893', businesses: '149' }, newJobs: [],
};
const segment = { missingField: 'certificates', count: 40 };

// Metin modeli çağrılmaz; yalnızca ona gönderilen istem toplanır.
async function promptOf(run) {
  let prompt = '';
  const { create } = ai.messages, retry = ai.generateWithRetry;
  ai.messages.create = async request => { prompt += [request.system, ...request.messages.map(m => m.content)].join('\n'); return { content: [{ text: '[]' }] }; };
  ai.generateWithRetry = async text => { prompt += text; return 'ok'; };
  try { await run(); } finally { ai.messages.create = create; ai.generateWithRetry = retry; }
  return prompt;
}

const texts = {
  'sosyal, serbest istem': d => generateWithCustomPrompt('linkedin', 'Kısa bir gönderi', d, undefined, 'tr', ''),
  'sosyal, hazır tür': d => generateSinglePlatform('linkedin', 'ilan_ozeti', d),
  blog: d => blog.generateBlogArticle({ topic: 'STCW', keyword: 'stcw' }, d.stats, 'tr'),
  kayıt: d => growth.generateRegistrationContent('instagram', d.stats, 'tr'),
  tiktok: d => growth.generateRegistrationTikTok('stats_shock', d.stats, 'tr'),
  'elde tutma': d => retention.generateRetentionContent(segment, d.stats, 'tr'),
  'geri kazanma e-postası': d => retention.generateReactivationEmail('zero', { count: 9000 }, d.stats, 'tr'),
  'facebook reklamı': d => ads.generateFacebookCampaign({ language: 'tr' }, d),
  'google reklamı': d => ads.generateGoogleCampaign({ language: 'tr' }, d),
  'instagram reklamı': d => ads.generateInstagramCampaign({ language: 'tr' }, d),
  'linkedin reklamı': d => ads.generateLinkedInCampaign({ language: 'tr' }, d),
  'anahtar kelime': d => ads.generateKeywordResearch({ language: 'tr' }, d),
  'rakip analizi': d => ads.generateCompetitorAnalysis({ language: 'tr' }, d),
  whatsapp: d => messaging.generateClickToWhatsApp({ language: 'tr' }, d),
  'telegram kanalı': d => messaging.generateTelegramChannel({ language: 'tr', contentType: 'daily_post' }, d),
  'telegram botu': d => messaging.generateTelegramBot({ language: 'tr' }, d),
};

test('every public text gets the jobs listed on the site, never a zero or the total with closed jobs', async () => {
  for (const [name, run] of Object.entries(texts)) {
    const prompt = await promptOf(() => run(data));
    assert.match(prompt, /\b893\b/, `${name}: sitedeki ilan sayısı istemde yok`);
    assert.doesNotMatch(prompt, /\b11145\b/, `${name}: ham sayı metne de öyle geçer`);
    assert.doesNotMatch(prompt, /1[.,]?023/, `${name}: yayından kalkan ilanları da sayan toplam istemde`);
    assert.doesNotMatch(prompt, /(^|[^\d.,:])0 (aktif|kayıtlı|ilan|firma|gemi adamı|üye)/m, `${name}: istemde sıfır var`);
    assert.doesNotMatch(prompt, /undefined|\[object Object\]|NaN/, name);
  }
});

// 25 Aralık 2026: rapordaki hazır LinkedIn gönderisi "1.000'in üzerinde aktif ilan" diyordu, sitede 893 ilan vardı.
test('the LinkedIn post of the KPI report may only use the published figures', async () => {
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kpi-'));
  try {
    const prompt = await promptOf(() => require('../modules/kpi.js').generateWeeklyReport(data, folder));
    const post = prompt.slice(prompt.indexOf('### 7. LinkedIn'));
    assert.match(post, /- 893 aktif ilan/);
    assert.match(post, /- 11\.145 kayıtlı gemi insanı/);
    assert.doesNotMatch(post, /1[.,]?023/);
    assert.match(prompt, /"totalIncludingClosed": 1023/, 'the total is named for what it is');
    assert.match(post, /ACCURACY RULES/);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the text model chosen in the panel is used for every text', async () => {
  const { create } = ai.messages, used = [];
  ai.messages.create = async request => { used.push(request.model); return { content: [{ text: '{"metaTitle":"x"}' }] }; };
  try {
    await blog.generateBlogArticle({ topic: 'STCW', keyword: 'stcw' }, data.stats, 'tr', 'strong');
    await growth.generateRegistrationContent('instagram', data.stats, 'tr', 'strong');
    await growth.generateRegistrationTikTok('stats_shock', data.stats, 'tr', 'strong');
    await retention.generateRetentionContent(segment, data.stats, 'tr', 'strong');
    await retention.generateReactivationEmail('zero', { count: 9 }, data.stats, 'tr', 'strong');
    await seo.generateJobSEO({ title: 'Cook' }, 'tr', undefined, 'strong');
  } finally { ai.messages.create = create; }
  assert.deepEqual(used, Array(6).fill('strong'));
});

test('a channel text in several languages gets the figures in each spelling', async () => {
  const prompt = await promptOf(() => messaging.generateTelegramChannel({ language: 'tr', contentType: 'weekly_plan', channelLang: 'multi' }, data));
  assert.match(prompt, /- 11\.145 kayıtlı/);
  assert.match(prompt, /EN ve Tagalog satırlarda şöyle yazılır:\n- 11,145 kayıtlı/);
  assert.match(prompt, /her gönderi metnini üç dilde ver/);
  assert.doesNotMatch(prompt, /Üretim dili/, 'with it the plan sometimes came in Turkish only');
});

test('the fixed heading of the article is always spelled correctly', async () => {
  const { create } = ai.messages;
  ai.messages.create = async () => ({ content: [{ text: '# STCW\n\n## crewinjob.com Nasıl Yardımcı Oruş\n\nMetin.' }] });
  try { assert.equal(await blog.generateBlogArticle({ topic: 'STCW', keyword: 'stcw' }, data.stats, 'tr'), '# STCW\n\n## crewinjob.com Nasıl Yardımcı Olur\n\nMetin.'); } finally { ai.messages.create = create; }
});

test('a job without a salary does not get an invented one', async () => {
  const prompt = await promptOf(() => seo.generateJobSEO({ title: 'Chief Officer', vesselType: 'Bulk Carrier' }, 'tr').catch(() => {}));
  assert.match(prompt, /Maaş: Belirtilmemiş/);
  assert.match(prompt, /hiçbir alana yazma ve tahmin etme/);
});

test('without platform figures the ad and messaging prompts say so instead of printing zeros', async () => {
  const empty = { seafarers: { total: 0 }, jobs: { total: 0, active: null, companies: 0 }, stats: { seafarers: '0', jobs: '0', businesses: '0' } };
  for (const name of ['facebook reklamı', 'whatsapp', 'telegram kanalı', 'telegram botu']) {
    const prompt = await promptOf(() => texts[name](empty));
    assert.match(prompt, /Şu an sayı yok: metinlerde rakam verme/, name);
  }
});

test('the accuracy rules carry the current date and are part of every public text prompt', async () => {
  const rules = ctx.contentRules({ now: new Date('2026-12-31T22:30:00Z') });
  assert.match(rules, /Today is 1 January 2027/, 'gün İstanbul saatine göredir');
  assert.match(rules, /use 2027 or 2028, never an older one/);
  assert.doesNotMatch(rules, /ESTIMATES/);
  for (const [name, run] of Object.entries(texts)) {
    const prompt = await promptOf(() => run(data));
    assert.match(prompt, /ACCURACY RULES for every text a reader will see/, name);
    assert.equal(/- ESTIMATES:/.test(prompt), /reklam|anahtar|rakip|whatsapp|telegram/.test(name), `${name}: tahmin kuralı yalnız plan belgelerinde`);
  }
  const ctr = await promptOf(() => seo.generateCtrFixSuggestions([{ page: '/jobs', query: 'gemi işi', position: 4, impressions: 900, clicks: 3, ctr: 0.003, expectedCtr: 0.07 }], 'tr'));
  assert.match(ctr, /ACCURACY RULES/);
});

test('the retention text has one language and no threat to remove the reader', async () => {
  const prompt = await promptOf(() => texts['elde tutma'](data));
  assert.doesNotMatch(prompt, /CAPTION \((TR|EN)\)|eşleşmelerden çıkarmak/);
});

// Sitede olmayan adresler (404) metinlere, bota ve e-posta düğmelerine yazılıyordu: /register, /kayit, /ilanlar, /account/profile…
test('the agent only writes crewinjob.com pages that exist', async () => {
  const root = path.join(__dirname, '..'), allowed = new Set(['', ...Object.values(site.pages), '/account/login']);
  const files = ['telegram-bot.js', 'generator.js', 'context/index.js', ...fs.readdirSync(path.join(root, 'modules')).filter(f => f.endsWith('.js')).map(f => `modules/${f}`)];
  for (const file of files) for (const [, raw] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/crewinjob\.com((?:\/[A-Za-z0-9_{}[\]$.-]+)+)/g)) {
    const page = raw.replace(/[.]+$/, '');
    if (/^\/jobs\/detail\b/.test(page) || page.startsWith('/$') || page.startsWith('/images/')) continue;
    assert.ok(allowed.has(page), `${file}: crewinjob.com${page} sitede yok`);
  }
  for (const bucket of ['zero', 'low', 'mid']) await promptOf(async () => {
    const mail = await retention.generateReactivationEmail(bucket, { count: 1 }, data.stats, 'tr');
    assert.ok(allowed.has(mail.ctaPath), `${bucket}: ${mail.ctaPath}`);
  });
});

// Backend ilanları kişiye göre seçmiyor, herkese aynı en yeni ilanlar gidiyor; e-posta ise 11 dilde "profilinize uygun" diyordu.
test('the job mail says in every language that it lists the newest jobs and claims no match with the profile', () => {
  const languages = ['tr', 'en', 'tl', 'uk', 'ru', 'ka', 'az', 'id', 'hi', 'ro', 'pl'];
  const mails = languages.map(lang => retention.renderJobMatchEmail([{ title: 'Chief Officer', applyUrl: 'https://www.crewinjob.com/jobs/detail/1' }], { lang }));
  assert.equal(new Set(mails.map(mail => mail.subject)).size, languages.length, 'her dilin kendi metni var');
  for (const [i, { subject, html }] of mails.entries()) {
    assert.match(subject, /crewinjob\.com/, languages[i]);
    assert.doesNotMatch(subject + html, /profil|проф[иі]л|პროფილ|प्रोफ/i, languages[i]);
  }
});
