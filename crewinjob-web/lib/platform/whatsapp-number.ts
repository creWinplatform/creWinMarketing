import { HOME_COUNTRY } from './prospect-handover-types';
// The number behind a company's WhatsApp link: wa.me wants it in international form, digits only, without "+" or "00".
// A wrong guess opens a chat with a stranger, so abroad a number is only completed when the country's own way of writing
// numbers leaves one reading; otherwise the answer is null and the number is shown without a link.

// Countries where a number at home starts with one 0 that is left out from abroad: the calling code, and how many digits
// can follow the 0.
const LEADING_ZERO: Record<string, readonly [code: string, min: number, max: number]> = {
  DE: ['49', 6, 11], AT: ['43', 6, 12], CH: ['41', 9, 9], NL: ['31', 9, 9], BE: ['32', 8, 9], FR: ['33', 9, 9], GB: ['44', 9, 10], IE: ['353', 7, 9],
  SE: ['46', 7, 9], FI: ['358', 5, 11], RO: ['40', 9, 9], BG: ['359', 7, 9], RS: ['381', 8, 9], HR: ['385', 8, 9], BA: ['387', 8, 9], AL: ['355', 8, 9],
  SK: ['421', 9, 9], UA: ['380', 9, 9], AU: ['61', 9, 9], NZ: ['64', 8, 10], ZA: ['27', 9, 9], EG: ['20', 8, 10], MA: ['212', 9, 9], DZ: ['213', 8, 9],
  NG: ['234', 8, 10], GH: ['233', 9, 9], KE: ['254', 8, 9], IL: ['972', 8, 9], JO: ['962', 8, 9], AE: ['971', 8, 9], SA: ['966', 9, 9], IQ: ['964', 8, 10],
  IR: ['98', 10, 10], PK: ['92', 9, 10], IN: ['91', 10, 10], BD: ['880', 8, 10], LK: ['94', 9, 9], JP: ['81', 9, 10], KR: ['82', 8, 10], TW: ['886', 8, 9],
  TH: ['66', 8, 9], VN: ['84', 9, 10], ID: ['62', 8, 12], MY: ['60', 8, 10], PH: ['63', 8, 10], AZ: ['994', 9, 9], GE: ['995', 9, 9], KG: ['996', 9, 9],
};
// Countries with another rule: the whole number as it is written at home → what follows the calling code. Argentina,
// Brazil and Mexico are left out: their mobile numbers change when they are written from abroad.
const northAmerica = [/^1?([2-9]\d\d[2-9]\d{6})$/, '1'] as const;
const OTHER: Record<string, readonly [RegExp, string]> = {
  US: northAmerica, CA: northAmerica,
  IT: [/^(0[1-9]\d{8,9}|3\d{9})$/, '39'], // the 0 of a landline stays
  GR: [/^(2\d{9}|69\d{8})$/, '30'],
  RU: [/^8([3489]\d{9})$/, '7'], KZ: [/^8(7\d{9})$/, '7'], // 8 is dialled at home only
};
// In Türkiye, and without a known country: 90 goes in front of a local number.
function home(value: string, digits: string) {
  if (value.startsWith('+')) return digits;
  return digits.length === 11 && digits.startsWith('0') ? `90${digits.slice(1)}` : digits.length === 10 && digits.startsWith('5') ? `90${digits}` : digits;
}
// country: the code of the company's country, null when it is missing or not recognised.
export function whatsappNumber(value: string, country: string | null): string | null {
  const digits = value.replace(/\D/g, '');
  if (country === null || country === HOME_COUNTRY) return home(value, digits);
  // Already international, whatever the country.
  if (value.trim().startsWith('+') || digits.startsWith('00')) { const full = digits.replace(/^00/, ''); return /^[1-9]\d{7,14}$/.test(full) ? full : null; }
  const zero = LEADING_ZERO[country];
  if (zero) { const rest = /^0([1-9]\d+)$/.exec(digits)?.[1]; return rest && rest.length >= zero[1] && rest.length <= zero[2] ? zero[0] + rest : null; }
  const rule = OTHER[country], rest = rule && rule[0].exec(digits)?.[1];
  return rest ? rule[1] + rest : null;
}
