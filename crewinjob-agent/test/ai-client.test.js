const test = require('node:test');
const assert = require('node:assert/strict');

process.env.GEMINI_API_KEY = 'test-key';
const ai = require('../ai-client.js');

// Gemini SDK global fetch kullanır — ağ çağrısı yapılmaz. Yanıtlarda usageMetadata
// yok, böylece testler data/api-usage.json dosyasına yazmaz.
function geminiOk(text) {
  return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }), { status: 200 });
}
function geminiError(status, message, details) {
  return new Response(JSON.stringify({ error: { code: status, message, status: 'RESOURCE_EXHAUSTED', details } }), { status });
}
function modelFromUrl(url) {
  return /models\/([^:]+):generateContent/.exec(url)[1];
}

async function withFetch(handler, fn) {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const call = { url: String(url), body: options.body ? JSON.parse(options.body) : null };
    calls.push(call);
    return handler(call, calls.length);
  };
  try { await fn(calls); } finally { global.fetch = originalFetch; }
}

test('messages.create maps system, multi-turn messages and max_tokens', async () => {
  await withFetch(() => geminiOk('hello'), async (calls) => {
    const res = await ai.messages.create({
      model: 'gemini-3.5-flash-lite',
      max_tokens: 300,
      system: 'SYS',
      messages: [
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: [{ type: 'text', text: 'u2' }] },
      ],
    });
    assert.equal(res.content[0].text, 'hello');
    assert.equal(modelFromUrl(calls[0].url), 'gemini-3.5-flash-lite');
    const body = calls[0].body;
    assert.equal(body.systemInstruction.parts[0].text, 'SYS');
    assert.deepEqual(body.contents.map(c => c.role), ['user', 'model', 'user']);
    assert.equal(body.contents[2].parts[0].text, 'u2');
    assert.ok(body.generationConfig.maxOutputTokens > 300, 'thinking gets its own room on top of the visible budget');
    assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });
  });
});

test('the strong model thinks at low: minimal is an error there', async () => {
  await withFetch(() => geminiOk('ok'), async (calls) => {
    await ai.messages.create({ model: 'gemini-3.8-flash', max_tokens: 600, messages: [{ role: 'user', content: 'x' }] });
    assert.ok(calls[0].body.generationConfig.maxOutputTokens > 600);
    assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
  });
});

test('without a model the default is used; retired choices map to their current model', async () => {
  await withFetch(() => geminiOk('ok'), async (calls) => {
    await ai.messages.create({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(modelFromUrl(calls[0].url), ai.DEFAULT_MODEL);
  });
  assert.equal(ai.resolveModel('gemini-2.5-flash'), 'gemini-3.5-flash-lite');
  assert.equal(ai.resolveModel('gemini-2.5-pro'), 'gemini-3.8-flash');
  assert.equal(ai.resolveModel('constructor'), null);
});

test('a closed model (404) moves to the next one, cheapest first', async () => {
  await withFetch((call, n) => (n === 1 ? geminiError(404, 'model is not found for API version v1beta') : geminiOk('next')), async (calls) => {
    assert.equal(await ai.generateWithRetry('prompt'), 'next');
    assert.equal(modelFromUrl(calls[1].url), 'gemini-3.1-flash-lite');
  });
});

test('prices: announced change applies from its day; an unlisted model is an estimate', () => {
  assert.deepEqual(ai.priceFor('gemini-3.8-flash', '2026-12-31').rates, { input: 0.75, output: 3.75 });
  assert.deepEqual(ai.priceFor('gemini-3.8-flash', '2027-01-01').rates, { input: 1.5, output: 7.5 });
  assert.deepEqual(ai.priceFor('gemini-flash-lite-latest'), { tier: 'flash-lite', rates: { input: 0.3, output: 2.5 }, unpriced: true });
});

test('unknown textModel falls back to the default chain', async () => {
  await withFetch(() => geminiOk('ok'), async (calls) => {
    await ai.generateWithRetry('prompt', 'evil-model/../x');
    assert.equal(modelFromUrl(calls[0].url), 'gemini-3.5-flash-lite');
  });
});

test('429 is retried on the same model honoring RetryInfo retryDelay', async () => {
  await withFetch((call, n) => (n === 1
    ? geminiError(429, 'Resource has been exhausted', [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0.01s' }])
    : geminiOk('after-retry')), async (calls) => {
    const text = await ai.generateWithRetry('prompt', 'gemini-3.5-flash-lite');
    assert.equal(text, 'after-retry');
    assert.equal(calls.length, 2);
    assert.equal(modelFromUrl(calls[1].url), 'gemini-3.5-flash-lite');
  });
});

test('daily quota 429 falls back to the next model without waiting', async () => {
  await withFetch((call) => (modelFromUrl(call.url) === 'gemini-3.8-flash'
    ? geminiError(429, 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0', [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }])
    : geminiOk('fallback')), async (calls) => {
    const text = await ai.generateWithRetry('prompt', 'gemini-3.8-flash');
    assert.equal(text, 'fallback');
    assert.equal(calls.length, 2);
    assert.equal(modelFromUrl(calls[1].url), 'gemini-3.5-flash-lite');
  });
});

test('a key or request error and a timeout are not paid again on other models; only an unavailable model moves on', async () => {
  await withFetch(() => geminiError(403, 'API key not valid'), async (calls) => {
    await assert.rejects(ai.generateWithRetry('prompt'));
    assert.equal(calls.length, 1, 'a 403 would fail the same way on every model');
  });
  await withFetch(() => { const error = new Error('aborted'); error.name = 'AbortError'; throw error; }, async (calls) => {
    await assert.rejects(ai.generateWithRetry('prompt'));
    assert.equal(calls.length, 1, 'a timed-out request may already be billed');
  });
  await withFetch(() => geminiError(503, 'Service Unavailable'), async (calls) => {
    await assert.rejects(ai.generateWithRetry('prompt'));
    assert.deepEqual(calls.map(call => modelFromUrl(call.url)), ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], 'never climbs to the expensive model on its own');
  });
});

test('every call has an output cap, and json asks for JSON', async () => {
  await withFetch(() => geminiOk('{}'), async (calls) => {
    await ai.messages.create({ messages: [{ role: 'user', content: 'x' }], json: true });
    assert.ok(calls[0].body.generationConfig.maxOutputTokens > 0 && calls[0].body.generationConfig.maxOutputTokens <= 8192 + 2048);
    assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json');
  });
  assert.equal(ai.resolveModel('gemini-3.8-flash'), 'gemini-3.8-flash', 'the strong model stays available when picked');
});

// 25 Aralık 2026: Türkçe blogun son paragrafına Tamilce, bir LinkedIn metnine Çince tek kelime karıştı.
test('a stray word from another script: only its line is written again, with one small request', async () => {
  const text = 'Giriş paragrafı.\n\nBelgelerini tamamla, şirketlerin radarஇந்நிலையில் yerini al.\n\nSon.', right = 'Belgelerini tamamla, şirketlerin radarında yerini al.';
  await withFetch((call, n) => geminiOk(n === 1 ? text : right), async (calls) => {
    assert.equal(await ai.generateWithRetry('Bir yazı yaz'), `Giriş paragrafı.\n\n${right}\n\nSon.`);
    assert.equal(calls.length, 2);
    assert.ok(!JSON.stringify(calls[1].body).includes('Giriş paragrafı'), 'the whole text is not paid again');
  });
  // The repair fails, or answers with something else: the piece is removed, the rest stays.
  for (const second of [() => geminiError(500, 'internal'), () => geminiOk('şirketlerin radarஇ'), () => geminiOk('Here is the line:\nx')]) await withFetch((call, n) => (n === 1 ? geminiOk(text) : second()), async () => {
    assert.equal(await ai.generateWithRetry('Bir yazı yaz'), text.replace('இந்நிலையில்', ''));
  });
});

test('foreign words that were asked for or came with the request stay, without another request', async () => {
  const keywords = 'Anahtar kelimeler: "работа в море", "вакансии"';
  await withFetch(() => geminiOk(keywords), async (calls) => {
    assert.equal(await ai.generateWithRetry('Rusça anahtar kelimeler öner'), keywords);
    assert.equal(calls.length, 1);
  });
  await withFetch(() => geminiOk('{"company":"Совкомфлот"}'), async (calls) => {
    assert.equal((await ai.messages.create({ json: true, messages: [{ role: 'user', content: 'İlan: Совкомфлот, 3/O' }] })).content[0].text, '{"company":"Совкомфлот"}');
    assert.equal(calls.length, 1);
  });
  await withFetch(() => geminiOk('{"title":"Yeni 毕业生ilan"}'), async (calls) => {
    assert.equal((await ai.messages.create({ json: true, messages: [{ role: 'user', content: 'Başlık yaz' }] })).content[0].text, '{"title":"Yeni ilan"}');
    assert.equal(calls.length, 1, 'JSON is only cleaned');
  });
  await withFetch(() => geminiOk('Emoji ⚓️, kalın 𝗖𝗿𝗲𝘄𝗶𝗻, i̇ ve µ kalır'), async (calls) => {
    assert.equal(await ai.generateWithRetry('x'), 'Emoji ⚓️, kalın 𝗖𝗿𝗲𝘄𝗶𝗻, i̇ ve µ kalır');
    assert.equal(calls.length, 1);
  });
});
