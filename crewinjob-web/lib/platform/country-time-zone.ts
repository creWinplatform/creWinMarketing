import { countryCode } from './country-code';
import { HOME_COUNTRY } from './prospect-handover-types';
// Whose clock the sales emails follow: weekdays 9–18 where the company is.
// One time zone per country, the one most of its people and companies use (Spain: Madrid, not the Canary Islands;
// Portugal: Lisbon; Chile: Santiago; New Zealand: Auckland). Territories without companies (AQ, BV, GS, HM, IO, TF, UM)
// are left out. Türkiye is left out on purpose: companies there follow the project's own time zone.
const ZONES = new Map(`
AD Europe/Andorra|AE Asia/Dubai|AF Asia/Kabul|AG America/Antigua|AI America/Anguilla|AL Europe/Tirane|AM Asia/Yerevan|AO Africa/Luanda
AR America/Argentina/Buenos_Aires|AS Pacific/Pago_Pago|AT Europe/Vienna|AW America/Aruba|AX Europe/Mariehamn|AZ Asia/Baku
BA Europe/Sarajevo|BB America/Barbados|BD Asia/Dhaka|BE Europe/Brussels|BF Africa/Ouagadougou|BG Europe/Sofia|BH Asia/Bahrain
BI Africa/Bujumbura|BJ Africa/Porto-Novo|BL America/St_Barthelemy|BM Atlantic/Bermuda|BN Asia/Brunei|BO America/La_Paz|BQ America/Kralendijk
BS America/Nassau|BT Asia/Thimphu|BW Africa/Gaborone|BY Europe/Minsk|BZ America/Belize|CC Indian/Cocos|CF Africa/Bangui|CG Africa/Brazzaville
CH Europe/Zurich|CI Africa/Abidjan|CK Pacific/Rarotonga|CL America/Santiago|CM Africa/Douala|CN Asia/Shanghai|CO America/Bogota
CR America/Costa_Rica|CU America/Havana|CV Atlantic/Cape_Verde|CW America/Curacao|CX Indian/Christmas|CY Asia/Nicosia|CZ Europe/Prague
DE Europe/Berlin|DJ Africa/Djibouti|DK Europe/Copenhagen|DM America/Dominica|DO America/Santo_Domingo|DZ Africa/Algiers
EC America/Guayaquil|EE Europe/Tallinn|EG Africa/Cairo|EH Africa/El_Aaiun|ER Africa/Asmara|ES Europe/Madrid|ET Africa/Addis_Ababa
FI Europe/Helsinki|FJ Pacific/Fiji|FK Atlantic/Stanley|FM Pacific/Pohnpei|FO Atlantic/Faroe|FR Europe/Paris|GA Africa/Libreville
GB Europe/London|GD America/Grenada|GE Asia/Tbilisi|GF America/Cayenne|GG Europe/Guernsey|GH Africa/Accra|GI Europe/Gibraltar
GL America/Nuuk|GM Africa/Banjul|GN Africa/Conakry|GP America/Guadeloupe|GQ Africa/Malabo|GR Europe/Athens|GT America/Guatemala
GU Pacific/Guam|GW Africa/Bissau|GY America/Guyana|HK Asia/Hong_Kong|HN America/Tegucigalpa|HR Europe/Zagreb|HT America/Port-au-Prince
HU Europe/Budapest|IE Europe/Dublin|IL Asia/Jerusalem|IM Europe/Isle_of_Man|IN Asia/Kolkata|IQ Asia/Baghdad|IR Asia/Tehran
IS Atlantic/Reykjavik|IT Europe/Rome|JE Europe/Jersey|JM America/Jamaica|JO Asia/Amman|JP Asia/Tokyo|KE Africa/Nairobi|KG Asia/Bishkek
KH Asia/Phnom_Penh|KI Pacific/Tarawa|KM Indian/Comoro|KN America/St_Kitts|KP Asia/Pyongyang|KR Asia/Seoul|KW Asia/Kuwait|KY America/Cayman
KZ Asia/Almaty|LA Asia/Vientiane|LB Asia/Beirut|LC America/St_Lucia|LI Europe/Vaduz|LK Asia/Colombo|LR Africa/Monrovia|LS Africa/Maseru
LT Europe/Vilnius|LU Europe/Luxembourg|LV Europe/Riga|LY Africa/Tripoli|MA Africa/Casablanca|MC Europe/Monaco|MD Europe/Chisinau
ME Europe/Podgorica|MF America/Marigot|MG Indian/Antananarivo|MH Pacific/Majuro|MK Europe/Skopje|ML Africa/Bamako|MM Asia/Yangon
MN Asia/Ulaanbaatar|MO Asia/Macau|MP Pacific/Saipan|MQ America/Martinique|MR Africa/Nouakchott|MS America/Montserrat|MT Europe/Malta
MU Indian/Mauritius|MV Indian/Maldives|MW Africa/Blantyre|MY Asia/Kuala_Lumpur|MZ Africa/Maputo|NA Africa/Windhoek|NC Pacific/Noumea
NE Africa/Niamey|NF Pacific/Norfolk|NG Africa/Lagos|NI America/Managua|NL Europe/Amsterdam|NO Europe/Oslo|NP Asia/Kathmandu|NR Pacific/Nauru
NU Pacific/Niue|NZ Pacific/Auckland|OM Asia/Muscat|PA America/Panama|PE America/Lima|PF Pacific/Tahiti|PG Pacific/Port_Moresby|PH Asia/Manila
PK Asia/Karachi|PL Europe/Warsaw|PM America/Miquelon|PN Pacific/Pitcairn|PR America/Puerto_Rico|PS Asia/Hebron|PT Europe/Lisbon|PW Pacific/Palau
PY America/Asuncion|QA Asia/Qatar|RE Indian/Reunion|RO Europe/Bucharest|RS Europe/Belgrade|RW Africa/Kigali|SA Asia/Riyadh
SB Pacific/Guadalcanal|SC Indian/Mahe|SD Africa/Khartoum|SE Europe/Stockholm|SG Asia/Singapore|SH Atlantic/St_Helena|SI Europe/Ljubljana
SJ Arctic/Longyearbyen|SK Europe/Bratislava|SL Africa/Freetown|SM Europe/San_Marino|SN Africa/Dakar|SO Africa/Mogadishu|SR America/Paramaribo
SS Africa/Juba|ST Africa/Sao_Tome|SV America/El_Salvador|SX America/Lower_Princes|SY Asia/Damascus|SZ Africa/Mbabane|TC America/Grand_Turk
TD Africa/Ndjamena|TG Africa/Lome|TH Asia/Bangkok|TJ Asia/Dushanbe|TK Pacific/Fakaofo|TL Asia/Dili|TM Asia/Ashgabat|TN Africa/Tunis
TO Pacific/Tongatapu|TT America/Port_of_Spain|TV Pacific/Funafuti|TW Asia/Taipei|TZ Africa/Dar_es_Salaam|UA Europe/Kyiv|UG Africa/Kampala
UY America/Montevideo|UZ Asia/Tashkent|VA Europe/Vatican|VC America/St_Vincent|VE America/Caracas|VG America/Tortola|VI America/St_Thomas
VN Asia/Ho_Chi_Minh|VU Pacific/Efate|WF Pacific/Wallis|WS Pacific/Apia|XK Europe/Belgrade|YE Asia/Aden|YT Indian/Mayotte
ZA Africa/Johannesburg|ZM Africa/Lusaka|ZW Africa/Harare`.trim().split(/[\n|]/).map(item => item.trim().split(' ') as [string, string]));
// Wide countries: the card does not say which city, so an email goes only while it is 9–18 at both ends of where most
// companies are, and with that everywhere in between. Places farther out can get it somewhat earlier or later.
const WIDE: Record<string, readonly string[]> = {
  US: ['America/New_York', 'America/Los_Angeles'], // 12–18 in New York; Hawaii from 6 or 7 in the morning
  CA: ['America/Toronto', 'America/Vancouver'], // 11 or 12 to 18 in Toronto; the Atlantic coast until 19 or 19:30
  MX: ['America/Mexico_City', 'America/Tijuana'], // 10 or 11 to 18 in Mexico City; Cancún until 19
  BR: ['America/Sao_Paulo', 'America/Manaus'], // 10–18 in São Paulo
  AU: ['Australia/Sydney', 'Australia/Perth'], // 11 or 12 to 18 in Sydney
  RU: ['Europe/Moscow', 'Asia/Novosibirsk'], // 9–14 in Moscow; the Pacific coast until 21, Kamchatka until 23
  ID: ['Asia/Jakarta', 'Asia/Makassar'], // 9–17 in Jakarta
  CD: ['Africa/Kinshasa', 'Africa/Lubumbashi'], // 9–17 in Kinshasa
};
// The time zones an email to this company must be in business hours in. In Türkiye, and when the country is missing or
// not recognised, the project's own.
export function sendTimeZones(country: string, project: string): readonly string[] {
  const code = countryCode(country);
  if (code === null || code === HOME_COUNTRY) return [project];
  const zone = ZONES.get(code);
  return WIDE[code] || (zone ? [zone] : [project]);
}
