import 'server-only';
import fs from 'fs';
import path from 'path';
import type { Db } from '../db/client';
import { readJson, writeJsonAtomic } from '../json-store';
import { platformDatabase } from './database';
import { MarketingStoreError } from './errors';
import type { WelcomeBooking } from './operator-types';
import { bookingTenant } from './prospect-workflow';
import { bookingKeyIn } from './prospect-workflow-types';
import { logUnexpected } from './server-log';

// The “Book a meeting” button of Ryzevo's own public pages. The administrator picks the booking page once, in the operator
// console, by pasting its link. It is never found from a project's website: any customer could type our address there.
// The button shows only while that booking page is on, so a visitor is never sent to a closed one. Kept in a small file
// next to the database, like the go-live checklist (no migration): { key, project, by, at }.
export const welcomeBookingFile = () => path.join(path.dirname(process.env.PLATFORM_DATABASE_PATH || path.join(process.cwd(), 'data', 'platform.sqlite')), 'welcome-booking.json');
function chosen(file: string) {
  const value = readJson<Record<string, unknown> | null>(file, null), key = typeof value?.key === 'string' ? bookingKeyIn(value.key) : null;
  return key ? { key, project: String(value!.project || ''), at: String(value!.at || '') } : null;
}
export async function readWelcomeBooking(db: Db, file = welcomeBookingFile()): Promise<WelcomeBooking> {
  const saved = chosen(file), page = saved && await bookingTenant(db, saved.key);
  return { booking: saved && { project: page ? page.name : saved.project, open: Boolean(page), at: saved.at } };
}
// An empty link takes the button away.
export async function saveWelcomeBooking(db: Db, link: unknown, by: string, file = welcomeBookingFile(), now = new Date()): Promise<WelcomeBooking> {
  if (link === '') { fs.rmSync(file, { force: true }); return { booking: null }; }
  const key = typeof link === 'string' ? bookingKeyIn(link) : null; if (!key) throw new MarketingStoreError('Bu bir randevu sayfası bağlantısı değil. Projedeki “Randevu sayfası” kartından bağlantıyı kopyalayıp olduğu gibi yapıştırın.');
  const page = await bookingTenant(db, key); if (!page) throw new MarketingStoreError('Bu randevu sayfası kapalı veya bulunamadı. Önce projede randevu sayfasını açın.', 409);
  writeJsonAtomic(file, { key, project: page.name, by: by.slice(0, 80), at: now.toISOString() });
  return await readWelcomeBooking(db, file);
}
// For the public pages: the key while the page is on, otherwise null. They must open even when the database does not
// answer, so the question gets a short time limit, and without a chosen page the database is not asked at all.
const openKey = async () => { const saved = chosen(welcomeBookingFile()); return saved && await bookingTenant(platformDatabase(), saved.key) ? saved.key : null; };
export async function welcomeBookingKey(ask: () => Promise<string | null> = openKey, wait = 1500): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([ask(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), wait); })]); }
  catch (error) { logUnexpected('welcome/booking', error); return null; }
  finally { clearTimeout(timer); }
}
