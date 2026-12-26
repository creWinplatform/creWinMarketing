import { fold } from './prospect-contacts';
import { HOME_COUNTRY } from './prospect-handover-types';
export { HOME_COUNTRY };
// The ISO 3166-1 code of a country written in free text ("Almanya", "Germany", "Deutschland", "Berlin, Germany", "DE").
// Null when it is not recognised: nothing is guessed. The list is ISO 3166-1 plus XK (Kosovo).
const CODES = new Set(`
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT
MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW`.trim().split(/\s+/));
// Names are taken from the runtime's own country names; Turkish and English win when a name means two countries.
const LANGUAGES = ['tr', 'en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ro', 'el', 'ru', 'uk', 'ar', 'cs', 'sk', 'hu', 'sv', 'da', 'nb', 'fi', 'bg', 'hr', 'sr', 'sl', 'az'];
// Everyday names that are not a country's listed name.
const ALIASES: Record<string, string[]> = {
  US: ['US', 'USA', 'U.S.', 'U.S.A.', 'ABD', 'A.B.D.', 'Amerika', 'America', 'United States of America'], AE: ['UAE', 'BAE', 'Emirates'],
  GB: ['UK', 'U.K.', 'Great Britain', 'Büyük Britanya', 'İngiltere', 'England', 'Scotland', 'İskoçya', 'Wales', 'Galler', 'Northern Ireland', 'Kuzey İrlanda'],
  TR: ['Turkey', 'Turkiye', 'Türkiye Cumhuriyeti'], NL: ['Holland', 'Hollanda'], CZ: ['Czech Republic', 'Çek Cumhuriyeti'], KR: ['Korea', 'Kore', 'Republic of Korea'],
  MK: ['Macedonia', 'Makedonya'], BA: ['Bosnia', 'Bosna'], CI: ['Ivory Coast', 'Fildişi Sahili', 'Fildişi Sahilleri'], RU: ['Russian Federation', 'Rusya Federasyonu'], BY: ['Beyaz Rusya'],
  CN: ['Çin Halk Cumhuriyeti'], ZA: ['Güney Afrika Cumhuriyeti'], HK: ['Hong Kong'], PS: ['Palestine', 'Filistin'], MM: ['Myanmar', 'Burma'],
};
// "Bosnia & Herzegovina" and "Bosnia and Herzegovina", "The Netherlands" and "Netherlands" are the same name.
const key = (value: string) => fold(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '').replace(/ and /g, ' ');
let names: Map<string, string> | null = null;
function named(value: string) {
  if (!names) {
    names = new Map();
    const add = (name: string | undefined, code: string) => { const id = key(name || ''); if (id && !names!.has(id)) names!.set(id, code); };
    for (const [code, list] of Object.entries(ALIASES)) for (const name of list) add(name, code);
    for (const language of LANGUAGES) { const display = new Intl.DisplayNames([language], { type: 'region', fallback: 'none' }); for (const code of CODES) add(display.of(code), code); }
  }
  return names.get(key(value)) || null;
}
export function countryCode(value: string): string | null {
  const text = value.trim(), code = text.toUpperCase();
  if (!text) return null;
  if (code.length === 2 && CODES.has(code)) return code;
  const whole = named(text); if (whole) return whole;
  // With a city: "Berlin, Germany" (the country is last) or "Türkiye / İstanbul". Only a written-out name counts here:
  // "Los Angeles, CA" is not Canada, and "Atlanta, Georgia" is not the country.
  const comma = text.split(','), last = comma[comma.length - 1];
  if (comma.length > 1) return key(last) === 'georgia' ? null : named(last);
  for (const part of text.split('/')) { const found = named(part); if (found) return found; }
  return null;
}
// For the rules that hold in Türkiye (İYS): a company whose country is missing or not recognised counts as being there.
export const inTurkiye = (country: string) => { const code = countryCode(country); return code === null || code === HOME_COUNTRY; };
