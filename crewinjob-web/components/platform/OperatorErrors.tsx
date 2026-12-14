'use client';
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, TriangleAlert } from 'lucide-react';
import type { Locale } from '@/lib/platform/catalog';
import type { ErrorEventRow } from '@/lib/platform/error-events';
import { localeTag } from '@/lib/i18n/shared';

type Snapshot = { events: ErrorEventRow[]; total: number; keepDays: number; alertEmail?: boolean };

// Operator console: unexpected server errors, newest first. Each row is one place and cause with how often it happened;
// "Çözüldü" removes it, and it comes back as a new row if the error happens again.
export default function OperatorErrors({ lang }: { lang: Locale }) {
  const tr = lang === 'tr';
  const [data, setData] = useState<Snapshot | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true); setError('');
    try { const response = await fetch('/api/platform/operator?view=errors', { cache: 'no-store' }); if (!response.ok) throw new Error(); setData(await response.json()); }
    catch { setError(tr ? 'Hata listesi alınamadı. Veritabanı güncellemesi (şema 88) yapılmamış olabilir.' : 'Could not load the error list. The database upgrade (schema 88) may be missing.'); }
    finally { setBusy(false); }
  }, [tr]);
  useEffect(() => { void load(); }, [load]);
  const dismiss = async (id: string) => {
    setBusy(true); setError('');
    try { const response = await fetch('/api/platform/operator', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'error-dismiss', id }) }); if (!response.ok) throw new Error(); setData(await response.json()); }
    catch { setError(tr ? 'Kayıt kaldırılamadı.' : 'Could not remove the entry.'); }
    finally { setBusy(false); }
  };
  const when = (value: string) => new Date(value).toLocaleString(localeTag(lang), { dateStyle: 'medium', timeStyle: 'short' });
  return <div className="studio-band operator-errors" aria-busy={busy}>
    <div className="plan-section-heading"><h3>{tr ? 'Son hatalar' : 'Recent errors'}</h3>
      <button type="button" className="icon-button" onClick={() => void load()} disabled={busy} aria-label={tr ? 'Hata listesini yenile' : 'Refresh the error list'} title={tr ? 'Yenile' : 'Refresh'}><RefreshCw size={16} /></button></div>
    <p className="coach-muted">{tr ? `Sunucuda beklenmeyen hatalar, yer ve nedene göre gruplanır. Mesajdaki e-posta, telefon ve uzun numaralar maskelenir; kayıtlar ${data?.keepDays || 30} gün tutulur. Kullanıcıya gösterilen doğrulama ve izin uyarıları burada yer almaz.` : `Unexpected server errors, grouped by place and cause. Email addresses, phone numbers and long numbers in the message are masked; entries are kept for ${data?.keepDays || 30} days. Validation and permission messages shown to users are not listed.`}</p>
    {data && <p className="coach-muted">{data.alertEmail
      ? (tr ? 'E-posta uyarısı açık: yeni bir hata türü görülünce ya da bir hata 20 kez daha tekrarlanınca yöneticiye e-posta gider (en fazla 30 dakikada bir).' : 'Email alerts are on: a new kind of error, or one that happens 20 more times, is emailed to the operator (at most every 30 minutes).')
      : (tr ? 'E-posta uyarısı kapalı. Açmak için sunucuya PLATFORM_OPERATOR_ALERT_EMAIL (alıcı adresi) eklenmeli; hesap e-postası (SES) ayarları da tanımlı olmalı.' : 'Email alerts are off. To turn them on, set PLATFORM_OPERATOR_ALERT_EMAIL (the recipient) on the server; the account email (SES) settings must be set too.')}</p>}
    {error && <p role="alert" className="studio-error">{error}</p>}
    {data && (data.events.length === 0
      ? <p className="operator-summary"><span className="operator-state ready"><CheckCircle2 size={14} aria-hidden="true" /> {tr ? 'Kayıtlı hata yok' : 'No errors recorded'}</span></p>
      : <>
        <p className="operator-summary"><span className="operator-state warning"><TriangleAlert size={14} aria-hidden="true" /> {tr ? `${data.total} farklı hata` : `${data.total} distinct errors`}</span>
          <button type="button" className="studio-text-button" disabled={busy} onClick={() => void dismiss('all')}>{tr ? 'Tümünü çözüldü say' : 'Mark all solved'}</button></p>
        <ul className="operator-error-list">{data.events.map(item => <li key={item.fingerprint} className="operator-item warning">
          <TriangleAlert size={18} aria-hidden="true" />
          <div>
            <p><strong><code>{item.source}</code></strong> <span className="operator-state warning">{tr ? `${item.occurrences} kez` : `${item.occurrences}×`}</span></p>
            <p>{item.name}{item.code ? ` · ${item.code}` : ''}: {item.message}</p>
            <p className="coach-muted">{tr ? `İlk: ${when(item.firstSeen)} · Son: ${when(item.lastSeen)}` : `First: ${when(item.firstSeen)} · Last: ${when(item.lastSeen)}`}</p>
            {item.frames.length > 0 && <details><summary>{tr ? 'Kod satırları' : 'Code frames'}</summary><pre className="operator-frames">{item.frames.join('\n')}</pre></details>}
            <p><button type="button" className="studio-text-button" disabled={busy} onClick={() => void dismiss(item.fingerprint)}>{tr ? 'Çözüldü' : 'Solved'}</button></p>
          </div></li>)}</ul>
      </>)}
  </div>;
}
