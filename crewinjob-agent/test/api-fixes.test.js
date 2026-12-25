const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const API_PATH = path.join(__dirname, '..', 'modules', 'api.js');

// api.js env'i yükleme anında okur — her senaryo için taze modül örneği
function loadApi(env) {
  delete require.cache[require.resolve(API_PATH)];
  const keys = ['CREWINJOB_API_KEY', 'CREWINJOB_API_USERNAME', 'CREWINJOB_API_PASSWORD',
    'CREWINJOB_CREDIT_API_KEY', 'CREWINJOB_CREDIT_API_USERNAME', 'CREWINJOB_CREDIT_API_PASSWORD'];
  keys.forEach((k) => { delete process.env[k]; });
  process.env.CREWINJOB_API_URL = 'https://api.example.test';
  Object.assign(process.env, env);
  return require(API_PATH);
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

async function withFetch(handler, fn) {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options, calls.length);
  };
  try { await fn(calls); } finally { global.fetch = originalFetch; }
}

test('401 → cached token reset, re-login and a single retry', async () => {
  const api = loadApi({ CREWINJOB_API_USERNAME: 'svc', CREWINJOB_API_PASSWORD: 'pw' });
  let logins = 0;
  await withFetch((url, options) => {
    if (url.endsWith('/api/TokenAuth/Authenticate')) {
      logins++;
      return jsonResponse(200, { result: { accessToken: 'token-' + logins, expireInSeconds: 3600 } });
    }
    if (options.headers.Authorization === 'Bearer token-1') return jsonResponse(401, { error: 'expired' });
    return jsonResponse(200, { result: { ok: true } });
  }, async (calls) => {
    const result = await api.marketingCampaignGet('GetAll', { channel: 'email' });
    assert.deepEqual(result, { ok: true });
    assert.equal(logins, 2);
    const serviceCalls = calls.filter((c) => c.url.includes('/MarketingCampaign/'));
    assert.equal(serviceCalls.length, 2);
    assert.equal(serviceCalls[1].options.headers.Authorization, 'Bearer token-2');
  });
});

test('401 with static CREWINJOB_API_KEY is not retried', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch(() => jsonResponse(401, { error: 'nope' }), async (calls) => {
    await assert.rejects(api.marketingCampaignGet('GetAll', {}), (err) => err.status === 401);
    assert.equal(calls.length, 1);
  });
});

test('getToken is exported', () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  assert.equal(typeof api.getToken, 'function');
});

test('marketing endpoint path segments are validated and encoded', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch(() => jsonResponse(200, { result: 1 }), async (calls) => {
    await assert.rejects(api.marketingAutomationJobGet('../../TokenAuth/Authenticate', {}), (err) => err.status === 400);
    await assert.rejects(api.marketingAutomationJobGet('a//b', {}), (err) => err.status === 400);
    await assert.rejects(api.marketingAutomationJobGet('', {}), (err) => err.status === 400);
    assert.equal(calls.length, 0);
    await api.marketingAutomationJobGet('Get Status?x=1', {});
    assert.equal(new URL(calls[0].url).pathname, '/api/services/app/MarketingAutomation/Get%20Status%3Fx%3D1');
  });
});

test('uploadAndParseCV sends a Blob via built-in FormData without manual Content-Type', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch(() => jsonResponse(200, { result: { belgeId: 7 } }), async (calls) => {
    const result = await api.uploadAndParseCV(Buffer.from('%PDF-1.4'), 'cv.pdf', { belgeKaynakTipi: 1 });
    assert.deepEqual(result, { belgeId: 7 });
    const { options } = calls[0];
    assert.ok(options.body instanceof FormData);
    const file = options.body.get('dosya');
    assert.ok(file instanceof Blob);
    assert.equal(file.name, 'cv.pdf');
    assert.equal(file.type, 'application/pdf');
    assert.ok(options.body.get('file') instanceof Blob);
    assert.equal(options.headers['Content-Type'], undefined);
  });
});

test('fetchAllData: all calls failing → isRealData false, short apiErrors', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch(() => jsonResponse(500, { error: { message: 'secret stack trace' } }), async () => {
    const data = await api.fetchAllData();
    assert.equal(data.isRealData, false);
    assert.equal(data.partial, true);
    assert.ok(Array.isArray(data.apiErrors) && data.apiErrors.length > 0);
    data.apiErrors.forEach((e) => {
      assert.match(e, /→ HTTP 500$/);
      assert.ok(!e.includes('secret'));
    });
  });
});

test('fetchAllData: some calls succeeding → isRealData true, partial flag', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch((url) => {
    if (url.includes('GetTotalCountOfGemiAdamiGenel')) return jsonResponse(200, { result: 1234 });
    return jsonResponse(404, {});
  }, async () => {
    const data = await api.fetchAllData();
    assert.equal(data.isRealData, true);
    assert.equal(data.partial, true);
    assert.equal(data.seafarers.total, 1234);
  });
});

// 25 Aralık 2026: toplam ilan ucu 1023 (yayından kalkanlar dahil), sitenin kendi listesi 893 dönüyordu; metinler 1023 yazıyordu.
test('fetchAllData: active jobs are the ones listed on the site, not the total with closed jobs', async () => {
  const answers = { 'Ilan/GetTotalCountOfIlan': 1023, 'Ilan/GetAll': { totalCount: 893, items: [{}] }, 'GemiAdamiGenel/GetTotalCountOfGemiAdamiGenel': 11145 };
  const run = async (known) => {
    const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
    let data;
    await withFetch((url) => {
      const name = new URL(url).pathname.replace('/api/services/app/', '');
      return name in known ? jsonResponse(200, { result: known[name] }) : jsonResponse(404, {});
    }, async () => { data = await api.fetchAllData(); });
    return data;
  };
  const data = await run(answers);
  assert.equal(data.jobs.total, 1023);
  assert.equal(data.jobs.active, 893);
  assert.equal(data.stats.jobs, '893');

  const { 'Ilan/GetAll': _, ...withoutList } = answers;
  const partial = await run(withoutList);
  assert.equal(partial.jobs.active, null, 'okunamayan sayı toplamla doldurulmaz');
  assert.equal(partial.stats.jobs, '0');
  assert.ok(partial.apiErrors.some((e) => e.startsWith('Ilan/GetAll')));
});

test('postOnboardingAction requires a target userId and sends it', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch(() => jsonResponse(200, { result: null }), async (calls) => {
    await assert.rejects(api.postOnboardingAction('SkipOnboarding'), (err) => err.status === 400);
    await assert.rejects(api.postOnboardingAction('DeleteEverything', 5), (err) => err.status === 400);
    assert.equal(calls.length, 0);
    await api.postOnboardingAction('CompleteOnboarding', 42);
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, '/api/services/app/GemiAdamiGenel/CompleteOnboarding');
    assert.equal(url.searchParams.get('userId'), '42');
    assert.deepEqual(JSON.parse(calls[0].options.body), { userId: 42 });
  });
});

test('firma kredi permission check fails closed when configuration endpoint errors', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch((url) => {
    if (url.includes('/AbpUserConfiguration/GetAll')) return jsonResponse(500, {});
    return jsonResponse(200, { result: [] });
  }, async (calls) => {
    await assert.rejects(api.firmaKrediGet('GetAll', {}), (err) => err.status === 503);
    assert.equal(calls.filter((c) => c.url.includes('FirmaKrediYonetimi')).length, 0);
  });
});

test('getJobListings does not filter on noticeType (the backend stores 0 for every posting)', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch(() => jsonResponse(200, { result: { items: [{ ilan: { id: 11841, positionName: 'Chief Officer', firmName: 'HSS', ship: 'Bulk Carrier', noticeType: 0 } }] } }), async (calls) => {
    const jobs = await api.getJobListings(5, 6);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Chief Officer');
    assert.equal(jobs[0].applyUrl, 'https://www.crewinjob.com/jobs/detail/11841');
    const url = new URL(calls[0].url);
    assert.equal(url.searchParams.has('noticeType'), false);
    assert.equal(url.searchParams.get('userId'), '5');
  });
});

test('last registered companies: a server error falls back to the newest companies of the full list', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  const items = [9, 8, 7].map((id) => ({ firmaGenel: { id, companyName: 'Firma ' + id, countryName: 'Turkey', companyType: 4 } }));
  await withFetch((url) => url.includes('GetLastRegisteredCompanies') ? jsonResponse(500, { error: { message: 'internal' } }) : jsonResponse(200, { result: { items } }), async (calls) => {
    const { companies } = await api.getLastCompanies(2);
    assert.deepEqual(companies.map((c) => [c.id, c.name, c.country]), [[9, 'Firma 9', 'Turkey'], [8, 'Firma 8', 'Turkey']]);
    // Ekran type.toLowerCase() ile arar: sayı kodu metin alanına geçmemeli
    assert.equal(companies[0].type, '');
    assert.equal(new URL(calls[1].url).searchParams.get('sorting'), 'id desc');
  });
});

test('last registered companies: a permission error is not hidden behind the fallback', async () => {
  const api = loadApi({ CREWINJOB_API_KEY: 'static-key' });
  await withFetch(() => jsonResponse(403, { error: { message: 'no' } }), async (calls) => {
    await assert.rejects(api.getLastCompanies(3), (err) => err.status === 403);
    assert.equal(calls.length, 1);
  });
});
