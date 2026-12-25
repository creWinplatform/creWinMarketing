// ─── Gemini AI Client — Anthropic arayüzüyle uyumlu wrapper ──────────────────
const { GoogleGenerativeAI } = require('@google/generative-ai');
const store = require('./modules/store');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Kullanım sayaçları: data/api-usage.json (store.js — dosya modunda aynı dosya, db modunda panelin tablosu)

// ── Model bazlı fiyatlandırma (USD / 1M token, Google liste fiyatı — 2026-12-15) ──
// Google fiyatları değişirse burayı güncelleyin. Düşünme (thinking) tokenları çıktı
// fiyatından faturalandığı için çıktı token'ına dahil edilir.
// `next`: ilan edilmiş fiyat değişikliği — `from` gününden itibaren geçerli olur.
const FLASH_RATES = { input: 0.75, output: 3.75, next: { from: '2027-01-01', input: 1.50, output: 7.50 } };
const MODEL_PRICES = {
  'gemini-3.5-flash-lite': { tier: 'flash-lite', input: 0.30, output: 2.50 },
  'gemini-3.1-flash-lite': { tier: 'flash-lite', input: 0.25, output: 1.50 },
  'gemini-3.8-flash':      { tier: 'flash', ...FLASH_RATES },
  // Görsel modelleri görsel başına faturalanır (1K görsel); istemin metni girdi fiyatından.
  'gemini-nano-banana-3':        { tier: 'image', input: 0.30, output: 0, perCall: 0.034 },
  'gemini-nano-banana-2.1':      { tier: 'image', input: 0.30, output: 0, perCall: 0.034 },
  'gemini-3.1-flash-lite-image': { tier: 'image', input: 0.25, output: 0, perCall: 0.034 },
  'gemini-3-pro-image':          { tier: 'image', input: 2.00, output: 0, perCall: 0.134 },
};

// Listede olmayan model (ör. hangi sürüme baktığı açıklanmayan 'latest' alias'ı) varsayılan
// modelin fiyatıyla tahmin edilir ve raporda işaretlenir.
function priceFor(modelName, day = _today()) {
  const known = MODEL_PRICES[modelName], price = known || MODEL_PRICES[DEFAULT_MODEL];
  const { input, output } = price.next && day >= price.next.from ? price.next : price;
  return { tier: price.tier, rates: { input, output }, unpriced: !known, ...(price.perCall ? { perCall: price.perCall } : {}) };
}

function _today() { return new Date().toISOString().slice(0, 10); }

function _emptyDay() {
  return { inputTokens: 0, outputTokens: 0, calls: 0, filtered: 0, costUsd: 0, byModel: {} };
}

// Sayaçlar store.mutate ile güncellenir: atomik yazım + kilit — web süreci ve CLI aynı anda yazsa da
// okuyucu yarım JSON görmez, sayaç kaybolmaz. Hata yutulur (kullanım kaydı yapay zekâ çağrısını bozmamalı).
async function trackUsage(modelName, promptTokens, outputTokens) {
  try {
    await store.mutate(store.stores.apiUsage, data => {
      const d = _today();
      if (!data[d]) data[d] = _emptyDay();
      const day = data[d];
      if (!day.byModel) day.byModel = {};

      const inTok  = promptTokens || 0;
      const outTok = outputTokens || 0;
      const { tier, rates, unpriced, perCall } = priceFor(modelName);
      const callCost = (inTok * rates.input + outTok * rates.output) / 1_000_000 + (perCall || 0);

      day.inputTokens  += inTok;
      day.outputTokens += outTok;
      day.calls        += 1;
      day.costUsd       = +((day.costUsd || 0) + callCost).toFixed(6);

      const m = day.byModel[modelName] || (day.byModel[modelName] = { tier, inputTokens: 0, outputTokens: 0, calls: 0, costUsd: 0 });
      m.inputTokens  += inTok;
      m.outputTokens += outTok;
      m.calls        += 1;
      m.costUsd       = +((m.costUsd || 0) + callCost).toFixed(6);
      if (unpriced) {
        // Fiyatı bilinmeyen model: flash fiyatıyla tahmin edildi — rapor ekranında işaretlenir
        m.unpriced = true;
        day.unpricedModels = Array.from(new Set([...(day.unpricedModels || []), modelName]));
      }

      // Son 30 günü tut
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      Object.keys(data).forEach(k => { if (k < cutoff) delete data[k]; });
      return data;
    });
  } catch {}
}

async function trackFiltered() {
  try {
    await store.mutate(store.stores.apiUsage, data => {
      const d = _today();
      if (!data[d]) data[d] = _emptyDay();
      data[d].filtered = (data[d].filtered || 0) + 1;
      return data;
    });
  } catch {}
}

async function loadUsage() {
  try { return await store.read(store.stores.apiUsage); } catch { return {}; }
}

// Varsayılan metin modeli: fiyat/performans dengesi en iyi güncel model. Modüller model adı
// yazmaz; hepsi buradan okur, sürüm değişince tek satır güncellenir.
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

// Otomatik yedek sırası: yalnız model ulaşılamazsa sıradakine geçilir. Pahalı 3.8 Flash ve sürümü belirsiz
// alias zincirde yok — bir kesinti sessizce 3-6 kat pahalı modele kaymasın; onları yalnız kullanıcı seçer.
const MODEL_FALLBACKS = [
  DEFAULT_MODEL,
  'gemini-3.1-flash-lite',    // daha ucuz, en erken 2027-05-07'de kapanır
];

// Web'den (ModelPicker) gelebilecek + modüllerin kullandığı model ID'leri.
// Listede olmayan değer (elle düzenlenmiş localStorage, keyfi string)
// varsayılana (fallback zinciri) düşer — keyfi model adı Gemini'ye iletilmez.
const ALLOWED_MODELS = new Set([
  ...MODEL_FALLBACKS,
  'gemini-flash-lite-latest', // alias — sabit sürümler emekli olursa 404 vermez
  'gemini-3.8-flash',         // en güçlü ve en pahalı → yalnız seçilirse
]);

// Eski seçimler → güncel karşılığı (açık kalmış sekmeler eski adı göndermeye devam eder)
const RETIRED_MODELS = {
  'gemini-2.5-flash':       'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite':  'gemini-3.1-flash-lite',
  'gemini-2.5-pro':         'gemini-3.8-flash',
  'gemini-3-flash-preview': 'gemini-3.8-flash',
  'gemini-3.1-pro-preview': 'gemini-3.8-flash',
  'gemini-2.0-flash':       'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite':  'gemini-3.1-flash-lite',
};

function resolveModel(name) {
  if (!name) return null;
  if (ALLOWED_MODELS.has(name)) return name;
  if (Object.hasOwn(RETIRED_MODELS, name)) return RETIRED_MODELS[name];
  console.warn(`[ai-client] İzin verilmeyen model "${String(name).slice(0, 60)}" — varsayılan kullanılıyor`);
  return null;
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// Başka modelde denemeye değen hatalar: model yok/kapalı ya da ağ hatası. Zaman aşımı burada değil: istek
// Google'a ulaşmış olabilir ve faturalanır; aynı cevap başka modelde yeniden üretilip ikinci kez ödenmez.
// HTTP durum kodu olan hatalar (400 istek, 403 anahtar) diğer modelde de aynı sonucu verir.
function shouldRetry(err) {
  const msg = (err?.message || '').toLowerCase();
  if (err?.name === 'GoogleGenerativeAIAbortError' || msg.includes('zaman aşımı')) return false;
  if (Number.isInteger(err?.status) && ![404, 500, 502, 503, 504].includes(err.status)) return false;
  return (
    msg.includes('503') ||
    msg.includes('service unavailable') ||
    msg.includes('no longer available') ||
    msg.includes('not found for api version') ||
    msg.includes('404') ||
    msg.includes('error fetching from') ||   // Gemini SDK ağ hatası
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('enotfound') ||
    msg.includes('fetch failed')
  );
}

// ── 429 / kota hataları ───────────────────────────────────────────────────────
const RATE_LIMIT_RETRIES   = 2;      // aynı modelde en fazla 2 ek deneme
const RATE_LIMIT_BASE_MS   = 2_000;  // 2s, 4s (+ jitter)
const RATE_LIMIT_MAX_WAIT  = 20_000; // daha uzun bekleme isteniyorsa bekleme, sonraki modele geç

function isRateLimit(err) {
  const msg = (err?.message || '').toLowerCase();
  return (
    err?.status === 429 ||
    msg.includes('429') ||
    msg.includes('too many requests') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource has been exhausted') ||
    msg.includes('quota')
  );
}

// Günlük kota dolduysa aynı modelde beklemek anlamsız → doğrudan sonraki modele geç
function isDailyQuota(err) {
  const msg = (err?.message || '').toLowerCase();
  if (msg.includes('perday') || msg.includes('per day')) return true;
  const details = Array.isArray(err?.errorDetails) ? err.errorDetails : [];
  return details.some(d => Array.isArray(d?.violations) &&
    d.violations.some(v => /perday/i.test(String(v?.quotaId || ''))));
}

// Retry-After: SDK HTTP header'larını dışarı vermiyor; Google'ın RetryInfo detayını
// (errorDetails[].retryDelay, ör. "33s") veya mesajdaki "retry in 33.5s" ifadesini kullan.
function retryAfterMs(err) {
  const details = Array.isArray(err?.errorDetails) ? err.errorDetails : [];
  for (const d of details) {
    if (d && typeof d.retryDelay === 'string') {
      const secs = parseFloat(d.retryDelay);
      if (Number.isFinite(secs)) return Math.ceil(secs * 1000);
    }
  }
  const m = /retry(?:[- ]after|\s+in)\s*:?\s*([\d.]+)\s*s/i.exec(err?.message || '');
  if (m) {
    const secs = parseFloat(m[1]);
    if (Number.isFinite(secs)) return Math.ceil(secs * 1000);
  }
  return null;
}

// null → bu modelde bekleme (sonraki modele geç)
function rateLimitWaitMs(err, attempt) {
  const hinted = retryAfterMs(err);
  if (hinted !== null) return hinted <= RATE_LIMIT_MAX_WAIT ? hinted : null;
  return Math.min(RATE_LIMIT_BASE_MS * 2 ** attempt + Math.floor(Math.random() * 500), RATE_LIMIT_MAX_WAIT);
}

const REQUEST_TIMEOUT_MS = 25_000, LONG_REQUEST_TIMEOUT_MS = 60_000;
// Çağıran bir üst sınır vermezse görünür çıktı bu kadarla sınırlanır: bozuk bir tekrar döngüsü 65 bin token yazıp
// tek çağrıda dolarlar harcamasın. Sınır vermeyen en uzun işler (reklam paketi, mesaj seti) bunun altında kalır.
const DEFAULT_MAX_OUTPUT = 8192;

// @google/generative-ai SDK'sının generateContent'i kendi timeout'unu desteklemiyor —
// ağ bağlantısı takılırsa (VPN/proxy/DNS kesintisi vb.) hiç hata fırlatmadan sonsuza kadar
// bekliyor. Bu da fallback zincirinin hiç devreye girmemesine ve isteğin kalıcı olarak
// asılı kalmasına yol açıyordu. Promise.race ile zorla zaman aşımı ekliyoruz.
// Zamanlayıcı iş bitince temizlenir — aksi halde CLI süreci 25 sn boyunca kapanmıyordu.
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Gemini isteği zaman aşımı (${ms}ms)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Gemini 3 modellerinde düşünme tamamen kapatılamıyor; en düşük seviye seçilir çünkü düşünme
// tokenları çıktı fiyatından faturalanır. 'minimal' 3.8-flash'ta hata verir → orada 'low'.
// Düşünme tokenları maxOutputTokens'a dahildir: çağıranın max_tokens'ı GÖRÜNÜR çıktı bütçesi
// olarak korunur, düşünme için ek pay bırakılır (yalnızca tavan — kullanılmayan pay ücretlenmez).
function thinkingFor(modelName) {
  if (modelName === 'gemini-flash-lite-latest') return { config: null, headroom: 2048 }; // sürümü belirsiz → modelin varsayılanı
  return modelName.includes('lite')
    ? { config: { thinkingLevel: 'MINIMAL' }, headroom: 2048 }
    : { config: { thinkingLevel: 'LOW' }, headroom: 8192 };
}

function buildModelParams(modelName, options) {
  const params = { model: modelName }, thinking = thinkingFor(modelName);
  if (options.systemInstruction) params.systemInstruction = options.systemInstruction;
  params.generationConfig = {
    maxOutputTokens: (options.maxOutputTokens || DEFAULT_MAX_OUTPUT) + thinking.headroom,
    ...(options.json ? { responseMimeType: 'application/json' } : {}),
    ...(thinking.config ? { thinkingConfig: thinking.config } : {}),
  };
  return params;
}

// Uzun işler (blog, rapor) 25 sn'de bitmeyebilir; bitmeyen istek gerçekten iptal edilir (SDK timeout'u), yoksa
// arka planda üretilmeye ve faturalanmaya devam ederdi.
const timeoutFor = options => options.timeoutMs || ((options.maxOutputTokens || 0) > 2000 ? LONG_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS);

// Tek istek: süre dolunca gerçekten iptal edilir (kendi sinyalimiz: SDK'nın timeout sayacı temizlenmiyor ve CLI sürecini
// açık tutuyordu); Promise.race yalnız yedek.
async function askModel(modelName, prompt, options) {
  const timeout = timeoutFor(options), controller = new AbortController(), abort = setTimeout(() => controller.abort(), timeout);
  const model = genAI.getGenerativeModel(buildModelParams(modelName, options));
  const result = await withTimeout(model.generateContent(prompt, { signal: controller.signal }), timeout + 2_000).finally(() => clearTimeout(abort));
  const usage = result.response.usageMetadata;
  if (usage) await trackUsage(modelName, usage.promptTokenCount, (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0));
  return result.response.text();
}

// Flash-Lite arada cümlenin ortasına başka alfabeden tek bir kelime karıştırıyor ("radarஇந்நிலையில் yerini al"). Metnin tamamı
// yeniden üretilmez: yalnız o satır küçük bir istekle düzeltilir, düzelmezse yabancı harfler çıkarılır. Birden çok yabancı
// kelime bilerek yazılmıştır (ör. Rusça anahtar kelimeler), istekte geçen kelime de (ör. ilandaki şirket adı) kalır.
const OTHER_SCRIPT = /(?:(?![\p{Script=Latin}\p{Script=Greek}\p{Script=Common}\p{Script=Inherited}])[\p{L}\p{M}])+/gu;
async function fixStrayWord(text, modelName, prompt, options) {
  const stray = text.match(OTHER_SCRIPT);
  if (stray?.length !== 1 || JSON.stringify([prompt, options.systemInstruction]).includes(stray[0])) return text;
  const line = text.split('\n').find(item => item.includes(stray[0]));
  let fixed = '';
  if (!options.json) try {
    fixed = (await askModel(modelName, `The line below contains "${stray[0]}", a stray piece from another script. Write the line again in its own language with the correct word or ending in that place and change nothing else. Return only the line.\n\n${line}`, { maxOutputTokens: 2000 })).trim();
  } catch (err) { console.warn('[ai-client] yabancı kelime düzeltilemedi:', err.message?.slice(0, 80)); }
  const usable = fixed && !fixed.includes('\n') && !fixed.match(OTHER_SCRIPT) && Math.abs(fixed.length - line.length) < 40;
  return text.replace(line, () => usable ? fixed : line.replace(OTHER_SCRIPT, ''));
}

/**
 * @param {string|{contents:Array}} prompt  — düz metin ya da hazır Gemini contents isteği
 * @param {string} [preferredModel]         — allowlist dışındaysa yok sayılır
 * @param {{systemInstruction?:string, maxOutputTokens?:number, json?:boolean, timeoutMs?:number}} [options]
 */
async function generateWithRetry(prompt, preferredModel, options = {}) {
  // Tercih edilen model önce, sonra fallback'ler
  const preferred = resolveModel(preferredModel);
  const models = preferred
    ? [preferred, ...MODEL_FALLBACKS.filter(m => m !== preferred)]
    : MODEL_FALLBACKS;
  let lastError;
  for (let i = 0; i < models.length; i++) {
    const modelName = models[i];
    const isLast = i === models.length - 1;

    for (let attempt = 0; ; attempt++) {
      try {
        return await fixStrayWord(await askModel(modelName, prompt, options), modelName, prompt, options);
      } catch (err) {
        lastError = err;
        // 429 / kota: aynı modelde üstel geri çekilme ile tekrar dene (retry-after'a uy)
        if (isRateLimit(err) && attempt < RATE_LIMIT_RETRIES && !isDailyQuota(err)) {
          const wait = rateLimitWaitMs(err, attempt);
          if (wait !== null) {
            console.warn(`[ai-client] ${modelName} 429/kota — ${Math.round(wait / 100) / 10}s sonra tekrar (${attempt + 1}/${RATE_LIMIT_RETRIES})`);
            await sleep(wait);
            continue;
          }
        }
        break;
      }
    }

    const retry = shouldRetry(lastError) || isRateLimit(lastError);
    if (retry && !isLast) {
      console.warn(`[ai-client] ${modelName} hata (${lastError.message?.slice(0, 60)}) — ${models[i + 1]} deneniyor...`);
      await sleep(500); // 1500ms → 500ms: daha hızlı fallback
      continue;
    }
    break;
  }
  throw lastError;
}

// Anthropic tarzı içerik → düz metin ("string" ya da [{type:'text', text}] dizisi)
function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(p => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '')))
      .filter(Boolean)
      .join('\n');
  }
  return content == null ? '' : String(content);
}

// Anthropic messages → Gemini contents: user→user, assistant→model.
// Ardışık aynı roldeki mesajlar tek turda birleştirilir (Gemini rol sırasını bekler).
function toGeminiContents(msgs) {
  const contents = [];
  for (const m of msgs || []) {
    if (!m) continue;
    const role = m.role === 'assistant' || m.role === 'model' ? 'model' : 'user';
    const text = contentToText(m.content);
    if (!text) continue;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) prev.parts.push({ text });
    else contents.push({ role, parts: [{ text }] });
  }
  return contents;
}

const messages = {
  async create({ system, messages: msgs, model: preferredModel, max_tokens, json }) {
    const contents = toGeminiContents(msgs);
    if (!contents.length) throw new Error('ai-client: boş mesaj listesi');
    const text = await generateWithRetry({ contents }, preferredModel, {
      systemInstruction: system ? contentToText(system) : undefined,
      maxOutputTokens:   Number.isFinite(max_tokens) && max_tokens > 0 ? Math.floor(max_tokens) : undefined,
      json:              json === true,
    });
    return { content: [{ text }] };
  }
};

// Modelin yazdığı JSON: bazen ``` içinde, bazen etrafında cümleyle, bazen metnin içinde gerçek satır sonuyla ya da anahtarın
// ilk tırnağı eksik gelir. Kullanılamıyorsa undefined döner; yarım kalmış yanıt kısmen okunmaz. Panelde aynı okuyucu:
// crewinjob-web/lib/model-json.ts.
function readJson(text) {
  const body = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const from = body.search(/[[{]/), to = Math.max(body.lastIndexOf(']'), body.lastIndexOf('}'));
  if (from < 0 || to < from) return undefined;
  const json = body.slice(from, to + 1);
  const lines = value => value.replace(/"(?:[^"\\]|\\[\s\S])*"/g, item => item.replace(/[ \t]*\r?\n[ \t]*/g, '\\n').replace(/\t/g, ' '));
  const keys = () => json.replace(/([{,]\s*\n\s*)([A-Za-z_]\w*)"?(\s*:)/g, '$1"$2"$3');
  for (const attempt of [() => json, () => lines(json), () => lines(keys())]) {
    try { return JSON.parse(attempt()); } catch { /* sıradaki onarımı dene */ }
  }
  return undefined;
}

module.exports = { messages, readJson, generateWithRetry, trackUsage, trackFiltered, loadUsage, resolveModel, priceFor, ALLOWED_MODELS, DEFAULT_MODEL };
