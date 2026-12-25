// Job bot form: turns the agent's AI answer into form fields. A pasted text comes back as {isJob, jobs:[…]}, a job
// written from scratch as one job.
type Option = { id: number; name: string; tr?: string };
export type AiJob = Record<string, unknown>;

export function jobsFromAi(data: unknown): AiJob[] {
  const value = data as { isJob?: unknown; jobs?: unknown } | null;
  if (!value || typeof value !== 'object' || value.isJob === false) return [];
  const list: unknown[] = Array.isArray(value.jobs) ? value.jobs : [value];
  return list.filter((job): job is AiJob => Boolean(job && typeof job === 'object' && ((job as AiJob).positionName || (job as AiJob).explanation)));
}

const text = (value: unknown) => String(value ?? '').trim(), same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
// The agent has already looked the number up in the backend's list. Only an exact name is matched here: a near name would
// publish the wrong rank or country. An unknown name stays visible without a choice, so that a person makes it.
function choice(name: string, id: unknown, options: Option[]) {
  if (!name) return null;
  const known = options.find(item => item.id === Number(id)) || options.find(item => same(item.name, name) || same(item.tr, name));
  return known ? { id: known.id, text: known.name } : { id: Number(id) > 0 ? Number(id) : null, text: name };
}

/** Only what the job says; everything else in the form stays as it is (applyAiJob). */
export function aiFormFields(job: AiJob, lists: { positions: Option[]; shipTypes: Option[]; countries: Option[]; contractTypes: Option[]; currencies: Option[] }) {
  const position = choice(text(job.positionName), job.positionId, lists.positions), ship = choice(text(job.shipType), job.shipTypeId, lists.shipTypes);
  const country = choice(text(job.country), job.countryId, lists.countries), contract = choice(text(job.contractType), job.contractTypeId, lists.contractTypes);
  const currency = choice(text(job.currency), job.currencyId, lists.currencies);
  return {
    ...(position && { positionId: position.id, positionText: position.text }), ...(ship && { shipTypeId: ship.id, shipTypeText: ship.text }),
    ...(country && { countryId: country.id, countryText: country.text }), ...(contract && { contractTypeId: contract.id, contractTypeText: contract.text }),
    ...(currency && { currencyId: currency.id, currencyText: currency.text }),
    ...Object.fromEntries((['minPrice', 'maxPrice', 'email', 'explanation', 'startDate', 'expirationDate'] as const).filter(key => text(job[key])).map(key => [key, text(job[key])])) as Partial<Record<'minPrice' | 'maxPrice' | 'email' | 'explanation' | 'startDate' | 'expirationDate', string>>,
  };
}

/** What an AI job wrote into the form, and what stood there before it. */
export type AiFill<F> = { before: Partial<F>; written: Partial<F> };
// "positionId" and "positionText" are one entry of the person.
const entry = (key: PropertyKey) => String(key).replace(/(?:Id|Text)$/, '');

/** Puts an AI job into the form. What the previous AI job wrote goes back to what stood there before, so that two jobs of
 *  one text never mix; whatever a person entered or corrected meanwhile stays unless the new job says otherwise. */
export function applyAiJob<F extends object>(form: F, fields: Partial<F>, last: AiFill<F> | null): { form: F; fill: AiFill<F> } {
  const written = Object.keys(last?.written ?? {}) as (keyof F)[], corrected = new Set(written.filter(key => form[key] !== last!.written[key]).map(entry));
  const start = { ...form, ...Object.fromEntries(written.filter(key => !corrected.has(entry(key))).map(key => [key, last!.before[key]])) };
  return { form: { ...start, ...fields }, fill: { written: fields, before: Object.fromEntries(Object.keys(fields).map(key => [key, start[key as keyof F]])) as Partial<F> } };
}
