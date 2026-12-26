import 'server-only';
import { MarketingStoreError } from './errors';
import { siteHost } from './prospect-contacts';
import { siteOrigin } from './prospect-finder';
import { RESULT_STAGES, RESULTS_LIMITS, type ResultStage } from './prospect-handover-types';

// Reads the results file PortFifty exports (docs/RYZEVO-PORTFIFTY.md): one row per company, no people. Everything is
// checked before anything is saved, so a file that cannot be read in full changes nothing.
export type ResultRow = { host: string; stage: ResultStage; last: string | null; contacted: boolean; doNotContact: boolean };
const COLUMNS = { website: ['Web sitesi', 'Website'], stage: ['Aşama', 'Stage'], first: ['İlk temas', 'First contact'], last: ['Son temas', 'Last contact'], stop: ['Yeniden yazılmasın', 'Do not contact'] } as const;
type Column = keyof typeof COLUMNS;
const same = (value: string) => value.toLocaleLowerCase('tr');
const STAGE_OF = new Map((Object.entries(RESULT_STAGES) as [ResultStage, [string, string]][]).flatMap(([stage, names]) => names.map(name => [same(name), stage] as const)));
const YES_NO = new Map([['evet', true], ['yes', true], ['hayır', false], ['no', false]]);

// Rows as a spreadsheet numbers them (the header is row 1). A cell that looks like a formula comes with an apostrophe.
function csvRows(text: string) {
  const source = text.replace(/^\ufeff/, ''), head = source.split(/\r?\n/, 1)[0], count = (mark: string) => head.split(mark).length;
  const separator = [';', ',', '\t'].sort((a, b) => count(b) - count(a))[0], rows: string[][] = [[]]; let value = '', quoted = false;
  const end = () => { rows[rows.length - 1].push(value.replace(/^'(?=[=+\-@\t\r])/, '').trim()); value = ''; };
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) { if (char !== '"') value += char; else if (source[index + 1] === '"') { value += '"'; index++; } else quoted = false; }
    else if (char === '"' && !value) quoted = true;
    else if (char === separator) end();
    else if (char === '\n' || char === '\r') { if (char === '\r' && source[index + 1] === '\n') index++; end(); rows.push([]); }
    else value += char;
  }
  if (quoted) throw new MarketingStoreError('PortFifty dosyası eksik görünüyor: kapanmamış bir tırnak var. Dosyayı PortFifty’den yeniden indirip yükleyin.');
  end();
  return rows;
}
function day(value: string, row: number) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value)) return value;
  throw new MarketingStoreError(`PortFifty dosyasının ${row}. satırındaki tarih okunamadı: “${value.slice(0, 40)}”. Tarihler 2026-12-25 biçiminde olmalı; dosyayı değiştirmeden yükleyin.`);
}

export function readResults(csv: unknown): { companies: ResultRow[]; noSite: number } {
  if (typeof csv !== 'string' || !csv.trim()) throw new MarketingStoreError('PortFifty’den indirdiğiniz sonuç dosyasını seçin.');
  const [header, ...rows] = csvRows(csv), names = header.map(same);
  const at = Object.fromEntries((Object.keys(COLUMNS) as Column[]).map(key => [key, names.findIndex(name => COLUMNS[key].some(title => same(title) === name))])) as Record<Column, number>;
  const lang = names.some(name => name === same(COLUMNS.website[1]) || name === same(COLUMNS.stage[1])) ? 1 : 0, missing = (Object.keys(COLUMNS) as Column[]).filter(key => at[key] < 0).map(key => COLUMNS[key][lang]).join(', ');
  if (missing) throw new MarketingStoreError(`PortFifty dosyasında şu sütunlar yok: ${missing}. PortFifty’den indirdiğiniz sonuç dosyasını değiştirmeden yükleyin.`);
  const found = new Map<string, ResultRow>(); let filled = 0, noSite = 0;
  rows.forEach((cells, index) => {
    if (!cells.some(Boolean)) return;
    if (++filled > RESULTS_LIMITS.rows) throw new MarketingStoreError(`PortFifty dosyasında en çok ${RESULTS_LIMITS.rows} firma olabilir.`);
    const row = index + 2, get = (key: Column) => cells[at[key]] || '', stage = STAGE_OF.get(same(get('stage'))), stop = YES_NO.get(same(get('stop')));
    if (!stage) throw new MarketingStoreError(`PortFifty dosyasının ${row}. satırındaki aşama tanınmadı: “${get('stage').slice(0, 40)}”. Dosyayı değiştirmeden yükleyin.`);
    if (stop === undefined) throw new MarketingStoreError(`PortFifty dosyasının ${row}. satırında “Yeniden yazılmasın” değeri tanınmadı: “${get('stop').slice(0, 40)}”. Dosyayı değiştirmeden yükleyin.`);
    const first = day(get('first'), row), last = day(get('last'), row) || first, host = siteHost(siteOrigin(get('website')) || '');
    if (!host) { noSite++; return; }
    // Two records of one site: the one contacted last speaks for it (then the one past "new"); "do not contact" on either counts.
    const other = found.get(host), next = { host, stage, last, contacted: stage !== 'new' || Boolean(last), doNotContact: stop };
    const order = (item: ResultRow) => `${item.last || ''} ${item.stage === 'new' ? 0 : 1}`, kept = other && order(other) > order(next) ? other : next;
    found.set(host, { ...kept, contacted: next.contacted || Boolean(other?.contacted), doNotContact: stop || Boolean(other?.doNotContact) });
  });
  if (!found.size) throw new MarketingStoreError('PortFifty dosyasında web sitesi yazılı bir firma yok.');
  return { companies: [...found.values()], noSite };
}
