// ─── CrewinJob Metrics Context Loader ────────────────────────────────────────
// Tüm AI promptlarının ortak bilgi kaynağı.
// Kullanım:
//   const ctx = require('../context');           // modules/ içinden
//   const ctx = require('../../context');        // modules/legacy/ içinden
//
//   ctx.framework()   → tam metrik framework'ü (uzun — KPI raporları için)
//   ctx.playbook()    → metrik iyileştirme playbook'u (uzun — analiz için)
//   ctx.core()        → North Star + 15 ana metrik (kısa — içerik üretimi için)
//   ctx.rules()       → analiz yazım kuralları (her analiz promptuna eklenir)
//   ctx.analysisBlock({ playbook: true }) → prompt'a hazır blok

//   ctx.platformFacts(data) → fetchAllData() çıktısından gerçek sayılar
//   ctx.readable(stats)     → fetchAllData().stats, okunur sayılarla ("11.145")
//   ctx.contentRules()      → yayına çıkan metinlerin doğruluk kuralları

const fs   = require('fs');
const path = require('path');
const { site } = require('../config');

const DIR = __dirname;
const _cache = {};

function readDoc(filename) {
  if (_cache[filename] !== undefined) return _cache[filename];
  try {
    _cache[filename] = fs.readFileSync(path.join(DIR, filename), 'utf-8');
  } catch {
    _cache[filename] = '';
  }
  return _cache[filename];
}

function framework() { return readDoc('crewinjob-metrics.md'); }
function playbook()  { return readDoc('metrics-playbook.md'); }

// ─── Kısa özet — hafif promptlar için (içerik üretimi, sosyal medya) ─────────
function core() {
  return `## CrewinJob Ölçüm Çerçevesi (özet)

CrewinJob, denizcilik sektörüne özel iki taraflı bir işgücü marketplace'idir:
bir tarafta gemi insanları (seafarers), diğer tarafta şirketler (shipowner, ship manager, crewing agency).

**North Star:** Monthly Qualified Matches — bir ayda oluşan nitelikli aday–ilan eşleşmesi.
Nitelikli sayılma şartı: profil ≥%80 tamam + belgeler girilmiş + müsaitlik uygun + Fit Score eşik üstü + başvuru/shortlist gerçekleşmiş.

**Gerçek büyümeyi gösteren üçlü:**
Ready-to-Hire Seafarers + Active Hiring Companies + Monthly Qualified Matches

**Kritik bakış açısı:**
"15.000 kayıtlı denizci" bir traction göstergesidir ama tek başına anlamsızdır.
Doğru soru: kaçı aktif, profili tamam, belgeleri güncel, işe hazır?
"75 şirket" yerine: kaçı aktif ilan veriyor, shortlist yapıyor, CV açıyor, tekrar geliyor?

**Takip edilen 15 ana metrik:**
Yeni seafarer kaydı · %80 tamamlanmış profil oranı · Ready-to-Hire profil sayısı · Aylık aktif seafarer ·
Yeni şirket kaydı · Company Activation Rate · Aylık aktif şirket · Aktif ilan sayısı ·
İlan başına nitelikli aday · 7-Day Liquidity Rate · Başvuru→shortlist oranı ·
İlk nitelikli adaya kadar süre · CV unlock dönüşümü · Repeat Job Posting Rate · Confirmed Placement`;
}

// ─── Analiz yazım kuralları — her analiz promptunun sonuna eklenir ───────────
function rules() {
  return `## Analiz Yazım Kuralları (zorunlu)

1. **Her düşük metrik için kaldıraç öner.** "X düşük" demek yetmez — hangi kaldıraç, neden o kaldıraç,
   nasıl ölçülecek: üçü birlikte yazılır.
2. **En fazla 3 aksiyon öner.** Fazlası uygulanmaz. Etki sırasına göre sırala.
3. **Aksiyonu ölçülebilir hedefe bağla.** "Profil tamamlamayı artır" değil →
   "CV parse ile 4 hafta içinde %42'den %55'e".
4. **Ölçülemeyen metriği tahmin etme.** Veri yoksa "Bu veri henüz izlenmiyor — \`job_applied\` event'i
   eklenmeli" de. Uydurma rakam kullanma.
5. **Darboğaz tarafını belirt.** Her analizde "bu dönem darboğaz aday tarafında mı, şirket tarafında mı?"
   sorusuna net cevap ver.
6. **Sayı yoksa iddia yok.** Rakamla desteklenmeyen cümle rapora girmez.
7. **Eşik referansı:** hedefin %80'inin altı kırmızı, %80–100 arası sarı, üstü yeşil.`;
}

// ─── Prompt'a hazır blok ─────────────────────────────────────────────────────
// opts.full     → tam framework (varsayılan: kısa özet)
// opts.playbook → iyileştirme playbook'unu ekle
// opts.rules    → yazım kurallarını ekle (varsayılan: true)
function analysisBlock(opts = {}) {
  const { full = false, playbook: withPlaybook = false, rules: withRules = true } = opts;
  const parts = [full ? framework() : core()];
  if (withPlaybook) parts.push(playbook());
  if (withRules)    parts.push(rules());
  return parts.filter(Boolean).join('\n\n---\n\n');
}

// ─── Platformun gerçek sayıları ──────────────────────────────────────────────
// Yalnız gerçekten gelen sayılar yazılır: sıfır ya da boş satır modele "0 aktif ilan, 0 firma bekliyor!" yazdırıyordu.
// Aktif ilan = sitede listelenen ilan; jobs.total yayından kalkanları da sayar.
function platformFacts(data = {}, language = 'tr') {
  const people = data.seafarers || {}, jobs = data.jobs || {}, locale = language === 'en' ? 'en-US' : 'tr-TR';
  return [
    ['kayıtlı gemi insanı (tüm rütbeler)', people.total],
    ['aktif ilan (tüm rütbeler ve gemi tipleri)', jobs.active],
    ['kayıtlı firma', jobs.companies],
    ['gemi insanının profil doluluğu %80 altında (yalnız planlama için, metinlerde yazma)', people.incompleteProfiles],
    ['son 7 günde yeni gemi insanı kaydı (yalnız planlama için, metinlerde yazma)', people.newThisWeek],
  ].filter(([, n]) => Number(n) > 0).map(([label, n]) => `- ${Number(n).toLocaleString(locale)} ${label}`).join('\n')
    || '- Şu an sayı yok: metinlerde rakam verme.';
}

// Ham "11145" metne de öyle geçiyor, bir e-postada "eleven thousand one45" olmuştu.
function readable(stats = {}, language = 'tr') {
  const number = value => /^\d+$/.test(value) ? Number(value).toLocaleString(language === 'en' ? 'en-US' : 'tr-TR') : value;
  return Object.fromEntries(Object.entries(stats || {}).map(([key, value]) => [key, number(value)]));
}

// ─── Yayına çıkan metinlerin doğruluk kuralları ──────────────────────────────
// Bu metinler kopyalanıp paylaşılıyor. Kural olmadan model toplamı "her gün 1023 ilan" diye büyütüyor, başlığa eski yıl
// yazıyor, kanıtsız söz veriyor ("garantili mülakat", "%60 daha hızlı") ve sitede olmayan adresler uyduruyordu.
// Tarih her çağrıda hesaplanır: süreç haftalarca açık kalabilir. plan: reklam planı gibi tahmin içeren belgeler.
function contentRules({ plan = false, now = new Date() } = {}) {
  const today = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Istanbul' });
  const year = Number(today.slice(-4)), page = name => site.url + site.pages[name];
  return `ACCURACY RULES for every text a reader will see (posts, ads, articles, messages). They override all other instructions:
- DATE: Today is ${today}. This is background only: do not write it in the text and do not present it as a future goal or deadline. If a year is needed, use ${year} or ${year + 1}, never an older one.
- NUMBERS: Use only figures given in this prompt or in the user's request, in digits, not rounded, with the thousands separator of the text's language (dot in Turkish, comma in English). Platform totals are as of today, for all ranks and ship types together: never write them as "per day", "new" or "for your rank". No other figure or percentage, and no vague amount such as "hundreds", "thousands" or "countless" (Turkish "yüzlerce", "binlerce", "sayısız"). Without a number, write without an amount.
- CLAIMS: Promise nothing this prompt does not state: no guarantee, no saved time or percentage, no "risk-free", "leading" or "largest" (Turkish "garantili", "risksiz", "lider", "en büyük"). Do not call profiles, seafarers or companies "verified" ("onaylı", "doğrulanmış"). Do not invent platform rules, success stories or threats.
- LINKS: These pages exist: ${site.url} (home), ${page('seafarerSignup')} (seafarer sign-up), ${page('companySignup')} (company sign-up), ${page('cadetSignup')} (cadet sign-up), ${page('cvUpload')} (CV upload), ${page('editProfile')} (edit profile), ${page('jobs')} (job list), ${page('jobs')}/detail/{job number} (one job). UTM parameters may be added. Never write another page of the site, and leave no placeholder such as "[Link]".
- SPELLING: Write naturally and correctly with the full alphabet of the requested language, in Turkish always with ç, ğ, ı, İ, ö, ş, ü, with one form of address throughout ("sen" or "siz") and with Turkish terms (gemi insanı for seafarer, rütbe for rank, gemi tipi for vessel type, deniz hizmeti for sea time). No characters from other scripts.${plan ? `
- ESTIMATES: Planning figures (CPC, CPL, CTR, reach, search volume, traffic, competitor budgets) are allowed only outside the texts above. They are your estimates, not measurements: label each table or list of them as an estimate, give ranges, and end the plan with one line asking to check them in Keyword Planner or Ads Manager before spending.` : ''}`;
}

module.exports = { framework, playbook, core, rules, analysisBlock, platformFacts, readable, contentRules };
