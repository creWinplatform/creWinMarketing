// Şirket kitlesinin adres kutusu: her satırda bir adres, istenirse noktalı virgülden sonra ülkesi
// ("ops@shipco.com; Yunanistan"). Ülke, İYS'de Türkiye'deki şirketi yurt dışındakinden ayırır (lib/crewin-iys-email.ts).
export type CompanyRow = { email: string; country?: string | null };

export function parseCompanyLines(value: string): CompanyRow[] {
  return value.split(/[\n,]/).map(line => {
    const [email, ...rest] = line.split(/[;\t]/).map(part => part.trim());
    return { email, country: rest.find(Boolean) || null };
  }).filter(row => row.email);
}

/** Kampanyaya yazılan liste: adresler bir kez, ülkeler küçük harfli adresle. İlk yazılan ülke geçerlidir. */
export function companyAudience(rows: CompanyRow[]): { emails: string[]; countries: Record<string, string> | undefined } {
  const emails = new Map<string, string>(), countries: Record<string, string> = {};
  for (const row of rows) {
    const key = row.email.trim().toLowerCase(), country = (row.country || '').trim().slice(0, 80);
    if (!key) continue;
    if (!emails.has(key)) emails.set(key, row.email.trim());
    if (country && !countries[key]) countries[key] = country;
  }
  return { emails: [...emails.values()], countries: Object.keys(countries).length ? countries : undefined };
}

/** Kayıtlı bir listeyi kutuya geri yazar. */
export const companyLines = (emails: string[], countries?: Record<string, string>) =>
  emails.map(email => { const country = countries?.[email.trim().toLowerCase()]; return country ? `${email}; ${country}` : email; }).join('\n');
