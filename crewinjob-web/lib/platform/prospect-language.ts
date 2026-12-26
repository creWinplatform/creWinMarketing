import type { Db } from '../db/client';
import { HOME_COUNTRY, countryCode } from './country-code';
import { MarketingStoreError } from './errors';

// The language a company is written to: the email sequence with its footer, the mini analysis, reply suggestions, the
// proposal and the booking page opened from them. The country on the company's card decides the default and the team can
// pick another for each draft. Texts for the team itself (tasks, notes, summaries) stay in the project's language.
export type SalesLanguage = 'tr' | 'en';
export const projectLanguage = (value: unknown): SalesLanguage => value === 'en' ? 'en' : 'tr';
// Turkish in Türkiye, English abroad; without a known country, the project's own language.
export function countryLanguage(country: string, project: unknown): SalesLanguage {
  const code = countryCode(country);
  return code === null ? projectLanguage(project) : code === HOME_COUNTRY ? 'tr' : 'en';
}
// What the team picked, or null when it left the choice to the country.
export function pickedLanguage(value: unknown): SalesLanguage | null {
  if (value === undefined || value === null || value === '') return null;
  if (value !== 'tr' && value !== 'en') throw new MarketingStoreError('Dil olarak Türkçe veya İngilizce seçin.');
  return value;
}
// For a page or a proposal of this company: the language of its email sequence when there is one (the conversation goes
// on in it), else the country's. Asked outside a transaction: the outreach table comes with schema 83.
export async function companyLanguage(db: Db, prospect: { id: string; country: string }, project: unknown): Promise<SalesLanguage> {
  let row: { language: string } | undefined;
  try { row = await db.prepare('SELECT language FROM platform_prospect_outreach WHERE prospect_id=?').get(prospect.id) as { language: string } | undefined; } catch { row = undefined; }
  return row ? projectLanguage(row.language) : countryLanguage(prospect.country, project);
}
