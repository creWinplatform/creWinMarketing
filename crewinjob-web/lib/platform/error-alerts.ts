import type { Db } from '../db/client';
import { identityEmailConfiguration, normalizeAccountEmail } from './identity-email';
import { deliverCoachDigest, type DigestDelivery } from './coach-digest';

// Email to the people running Ryzevo when the "Son hatalar" list gets a new kind of error, or one already mailed keeps
// happening (20 more times since the last email). Off unless PLATFORM_OPERATOR_ALERT_EMAIL names an address and the
// platform's account email (SES) is configured. At most one email every 30 minutes and 12 a day; the rows are marked
// before the send and never retried. The messages are the masked ones the list shows; no customer data is added.
export const ERROR_ALERT_LIMITS = { gapMinutes: 30, perDay: 12, repeatStep: 20, recentHours: 24, listed: 10 } as const;

export function errorAlertConfiguration() {
  let to: string | null = null;
  try { to = process.env.PLATFORM_OPERATOR_ALERT_EMAIL ? normalizeAccountEmail(process.env.PLATFORM_OPERATOR_ALERT_EMAIL) : null; } catch { to = null; }
  const ses = to ? identityEmailConfiguration() : null;
  return to && ses ? { ...ses, to } : null;
}

type Row = { fingerprint: string; source: string; name: string; code: string | null; message: string; occurrences: number; notified_occurrences: number; notified_at: string | null; first_seen: string; last_seen: string };

export async function deliverErrorAlert(db: Db, deliver: DigestDelivery = deliverCoachDigest, configuration = errorAlertConfiguration(), now = Date.now()): Promise<number> {
  if (!configuration) return 0;
  const at = new Date(now).toISOString();
  const claimed = await db.transaction(async () => {
    const sent = await db.prepare('SELECT notified_at FROM platform_error_events WHERE notified_at>=? GROUP BY notified_at').all<{ notified_at: string }>(new Date(now - 86_400_000).toISOString());
    const last = sent.reduce((max, row) => (row.notified_at > max ? row.notified_at : max), '');
    if (last && now - Date.parse(last) < ERROR_ALERT_LIMITS.gapMinutes * 60000 || sent.length >= ERROR_ALERT_LIMITS.perDay) return null;
    const rows = await db.prepare('SELECT fingerprint,source,name,code,message,occurrences,notified_occurrences,notified_at,first_seen,last_seen FROM platform_error_events WHERE last_seen>=? AND (notified_at IS NULL OR occurrences>=notified_occurrences+?) ORDER BY last_seen DESC LIMIT 50')
      .all<Row>(new Date(now - ERROR_ALERT_LIMITS.recentHours * 3_600_000).toISOString(), ERROR_ALERT_LIMITS.repeatStep);
    if (!rows.length) return null;
    const mark = db.prepare('UPDATE platform_error_events SET notified_at=?,notified_occurrences=occurrences WHERE fingerprint=?');
    for (const row of rows) await mark.run(at, row.fingerprint);
    return rows;
  });
  if (!claimed) return 0;
  const fresh = claimed.filter(row => !row.notified_at), repeated = claimed.length - fresh.length;
  const lines = [
    `Ryzevo sunucusunda ${fresh.length ? `${fresh.length} yeni hata türü` : ''}${fresh.length && repeated ? ' ve ' : ''}${repeated ? `${repeated} tekrarlayan hata` : ''} var.`, '',
    ...claimed.slice(0, ERROR_ALERT_LIMITS.listed).flatMap(row => [
      `- ${row.source} · ${row.name}${row.code ? ` · ${row.code}` : ''} · ${Number(row.occurrences)} kez${row.notified_at ? ` (son e-postadan beri ${Number(row.occurrences) - Number(row.notified_occurrences)})` : ' (yeni)'}`,
      `  ${row.message}`]),
    ...(claimed.length > ERROR_ALERT_LIMITS.listed ? [`- … ve ${claimed.length - ERROR_ALERT_LIMITS.listed} tane daha`] : []),
    '', `Ayrıntılar ve “Çözüldü”: ${configuration.origin}/?tab=project&settings=operations`, '',
    'Bu e-posta PLATFORM_OPERATOR_ALERT_EMAIL ayarı yüzünden gönderildi (en fazla 30 dakikada bir). Mesajlardaki e-posta, telefon ve uzun numaralar maskelenmiştir.',
  ];
  const subject = `Ryzevo · ${fresh.length ? `${fresh.length} yeni hata` : `${repeated} tekrarlayan hata`}${fresh[0] || claimed[0] ? ` · ${(fresh[0] || claimed[0]).source}` : ''}`;
  try { await deliver({ to: configuration.to, subject: subject.slice(0, 180), text: lines.join('\n').slice(0, 20000) }, configuration); } catch { return 0; }
  return claimed.length;
}
