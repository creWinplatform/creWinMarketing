import { parseModelJson } from './model-json';

// The title drawn on a post image. Normally the model proposes it from the post; these ready titles are for a post
// without text or an answer that could not be used. A Turkish post gets a Turkish title, any other an English one.
/** {SEAFARERS} → the live seafarer count; without data the title falls back to a neutral one. */
export const SEAFARERS_TOKEN = '{SEAFARERS}';
type Pair = [en: string, tr: string];
const pick = (pair: Pair, language: string) => pair[language === 'tr' ? 1 : 0];

const READY: Record<string, Pair> = {
  ilan_ozeti:          ['Fresh Jobs\nOn Board Now', 'Yeni İlanlar\nYayında'],
  acil_ilan:           ['Urgent Hiring\nApply Today', 'Acil İlan\nHemen Başvur'],
  yeni_ilan:           ['New Opening\nJust Posted', 'Yeni İlan\nYayında'],
  toplu_ilan:          ['Hundreds of Jobs\nWaiting for You', 'Yüzlerce İlan\nSeni Bekliyor'],
  kariyer_ipucu:       ['Level Up\nYour Career', 'Kariyerini\nİleri Taşı'],
  kariyer_yol_haritasi:['From Cadet\nto Captain', 'Stajyerlikten\nKaptanlığa'],
  cv_rehberi:          ['Build a CV\nThat Gets Hired', 'İşe Aldıran\nCV Hazırla'],
  mulakat_hazirlik:    ['Ace Your\nNext Interview', 'Mülakata\nHazır Ol'],
  sertifika_rehberi:   ['Certify Your\nSkills at Sea', 'Sertifikalarını\nTamamla'],
  maas_bilgisi:        ['Know Your\nMarket Value', 'Piyasa Değerini\nÖğren'],
  platform_tanitim:    ['Smart Hiring\nStarts Here', 'Akıllı İşe Alım\nBurada Başlar'],
  bullseye_ozellik:    ['Perfect Match\nEvery Time', 'Tam İsabet\nEşleşme'],
  akilli_eslestirme:   ['AI-Powered\nJob Matching', 'Yapay Zekâ ile\nİş Eşleştirme'],
  istatistik:          ['Maritime Stats\nYou Need to See', 'Denizcilikte\nÖne Çıkan Rakamlar'],
  kpi:                 ['Platform Growth\nThis Week', 'Platform Büyüyor\nBu Hafta'],
  basari_istatistigi:  ['Milestone\nReached', 'Yeni Bir Eşik\nAşıldı'],
  buyume_grafigi:      ['Growing Fast\nJoin the Fleet', 'Hızla Büyüyoruz\nSen de Katıl'],
  ulke_istatistigi:    ['Seafarers\nAround the Globe', 'Dünyanın Her Yerinden\nDenizciler'],
  motivasyon:          ['Your Career\nBegins Here', 'Kariyerin\nBurada Başlıyor'],
  ilham_hikayesi:      ['From Dream\nto Captain', 'Hayalden\nKaptanlığa'],
  topluluk:            ['One Community\nOne Ocean', 'Tek Topluluk\nTek Okyanus'],
  basari_hikayesi:     ['Success Found\nOn CrewinJob', 'Başarı Hikâyesi\nCrewinJob’da'],
  denizci_yasami:      ['Life at Sea\nRedefined', 'Denizci Yaşamı\nGemiden Kareler'],
  video_script:        ['Watch This\nBefore You Ship', 'Gemiye Çıkmadan\nBunu İzle'],
  blog:                ['Seafarer\nCareer Guide', 'Denizci\nKariyer Rehberi'],
  retention:           ['Complete Your\nProfile Today', 'Profilini Bugün\nTamamla'],
  registration:        ['Join {SEAFARERS}\nSeafarers', '{SEAFARERS} Denizci\nArasına Katıl'],
  seo_job:             ['Maritime Jobs\nWorldwide', 'Dünya Genelinde\nDenizci İlanları'],
  tiktok_cta:          ['Right Job\nRight Talent', 'Doğru İş\nDoğru Denizci'],
  sektor_haberi:       ['Maritime News\nThis Week', 'Bu Hafta\nDenizcilik Haberleri'],
  trend_analiz:        ['The Future of\nSeafaring', 'Denizciliğin\nGeleceği'],
  etkinlik_duyurusu:   ['Maritime Event\nDon\'t Miss It', 'Denizcilik Etkinliği\nKaçırma'],
};
const DEFAULT_TITLE: Pair = ['The Right Job\nThe Right Talent', 'Doğru İş\nDoğru Denizci'];
export const readyHeadline = (contentType: string | undefined, language: string) => pick((contentType && READY[contentType]) || DEFAULT_TITLE, language);
export const joinHeadline = (language: string) => pick(['Join the\nCrewinJob Fleet', 'CrewinJob\nFilosuna Katıl'], language);

const BY_KEYWORD: [RegExp, ...Pair][] = [
  [/seafarer.*day|world seafarers|denizciler günü/i, 'Day of the\nSeafarer', 'Denizciler Günü\nKutlu Olsun'],
  [/world maritime|dünya denizcilik günü/i, 'World Maritime\nDay', 'Dünya\nDenizcilik Günü'],
  [/new year|mutlu yıllar/i, 'Happy New Year\nFrom CrewinJob', 'Mutlu Yıllar\nCrewinJob'],
  [/ramadan|ramazan/i, 'Ramadan Mubarak\nFrom CrewinJob', 'Hayırlı Ramazanlar\nCrewinJob'],
  [/\beid\b|bayram/i, 'Eid Mubarak\nFrom CrewinJob', 'İyi Bayramlar\nCrewinJob'],
  [/congratulat|tebrik/i, 'Congratulations\nFrom the Fleet', 'Tebrikler\nNice Seferlere'],
  [/hiring|we.re hiring|işe alım/i, 'Now Hiring\nApply Today', 'İşe Alım Başladı\nHemen Başvur'],
  [/job.*open|ilan/i, 'Fresh Jobs\nJust Posted', 'Yeni İlanlar\nYayında'],
  [/career tip|kariyer ipucu/i, 'Level Up\nYour Career', 'Kariyerini\nİleri Taşı'],
  [/salary|maaş/i, 'Know Your\nMarket Value', 'Piyasa Değerini\nÖğren'],
  [/certif|sertifika/i, 'Certify Your\nSkills at Sea', 'Sertifikalarını\nTamamla'],
  [/interview|mülakat/i, 'Ace Your\nInterview', 'Mülakata\nHazır Ol'],
  [/community|topluluk/i, 'One Community\nOne Ocean', 'Tek Topluluk\nTek Okyanus'],
  [/success|başarı/i, 'Success Found\nAt Sea', 'Denizde\nBaşarı Hikâyesi'],
  [/\btips?\b|advice|ipucu/i, 'Pro Tips\nFor Seafarers', 'Denizcilere\nKısa İpuçları'],
  [/news|haber(?!dar)/i, 'Maritime News\nThis Week', 'Bu Hafta\nDenizcilik Haberleri'],
  [/event|etkinlik/i, 'Maritime Event\nDon\'t Miss It', 'Denizcilik Etkinliği\nKaçırma'],
  [/partner|ortaklık/i, 'Stronger Together\nAt Sea', 'Denizde\nBirlikte Güçlüyüz'],
  [/join|katıl/i, `Join ${SEAFARERS_TOKEN}\nSeafarers`, `${SEAFARERS_TOKEN} Denizci\nArasına Katıl`],
  [/platform|\bapp\b/i, 'Smart Hiring\nStarts Here', 'Akıllı İşe Alım\nBurada Başlar'],
];

/** A title from the post's own words, without a model call. */
export function localHeadline(textContent: string, language: string): string {
  const clean = textContent.slice(0, 400).replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim();
  for (const [pattern, en, tr] of BY_KEYWORD) if (pattern.test(clean)) return pick([en, tr], language);
  const firstSentence = clean.split(/[.!?]/)[0].trim(), words = firstSentence.split(' ').filter(word => word.length > 2);
  if (words.length >= 4) return [words.slice(0, 3).join(' '), words.slice(3, 6).join(' ')].filter(Boolean).join('\n');
  return firstSentence.slice(0, 35) || pick(DEFAULT_TITLE, language);
}

/** The titles in the model's answer: a JSON list, or plain lines when it ignored the format. Empty when unusable. */
export function headlineOptions(answer: string): string[] {
  const value = parseModelJson(answer);
  const list = Array.isArray(value) ? value : value === undefined && !/[[{]/.test(answer) ? answer.split('\n') : [];
  return list.filter((item): item is string => typeof item === 'string').map(item => item.replace(/\\n/g, '\n').trim()).filter(Boolean);
}
