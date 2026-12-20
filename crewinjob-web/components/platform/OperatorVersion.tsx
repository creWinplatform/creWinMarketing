'use client';
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, TriangleAlert } from 'lucide-react';
import type { Locale } from '@/lib/platform/catalog';
import type { VersionSnapshot } from '@/lib/platform/build-info';
import { localeTag } from '@/lib/i18n/shared';

// Operator console: which build is running, since when, and whether the database schema matches the code. After a
// deploy this answers "is it live?" without a server or database login.
export default function OperatorVersion({ lang }: { lang: Locale }) {
  const tr = lang === 'tr';
  const [data, setData] = useState<VersionSnapshot | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true); setError('');
    try { const response = await fetch('/api/platform/operator?view=version', { cache: 'no-store' }); if (!response.ok) throw new Error(); setData(await response.json()); }
    catch { setError(tr ? 'Sürüm bilgisi alınamadı.' : 'Could not load the version.'); }
    finally { setBusy(false); }
  }, [tr]);
  useEffect(() => { void load(); }, [load]);
  const when = (value: string | null) => value ? new Date(value).toLocaleString(localeTag(lang), { dateStyle: 'medium', timeStyle: 'short' }) : (tr ? 'bilinmiyor' : 'unknown');
  const match = data && data.schema.database === data.schema.code;
  // Runs every 5 minutes; 15 minutes without a finished round means it is paused or failing.
  const workerAge = data?.worker?.lastSuccessAt ? Date.now() - Date.parse(data.worker.lastSuccessAt) : null;
  const workerOk = workerAge !== null && workerAge <= 15 * 60_000 && !data?.worker?.failures;
  const minutes = workerAge === null ? 0 : Math.max(0, Math.round(workerAge / 60_000));
  return <div className="studio-band operator-version" aria-busy={busy}>
    <div className="plan-section-heading"><h3>{tr ? 'Sürüm' : 'Version'}</h3>
      <button type="button" className="icon-button" onClick={() => void load()} disabled={busy} aria-label={tr ? 'Sürüm bilgisini yenile' : 'Refresh the version'} title={tr ? 'Yenile' : 'Refresh'}><RefreshCw size={16} /></button></div>
    {error && <p role="alert" className="studio-error">{error}</p>}
    {data && <dl className="operator-version-list">
      <div><dt>{tr ? 'Çalışan commit' : 'Running commit'}</dt><dd><code>{data.commit || (tr ? 'bilinmiyor' : 'unknown')}</code></dd></div>
      <div><dt>{tr ? 'Derleme' : 'Built'}</dt><dd>{when(data.builtAt)}</dd></div>
      <div><dt>{tr ? 'Sunucu açılışı' : 'Server started'}</dt><dd>{when(data.startedAt)}</dd></div>
      <div><dt>{tr ? 'Veritabanı şeması' : 'Database schema'}</dt><dd><span className={`operator-state ${match ? 'ready' : 'warning'}`}>{match ? <CheckCircle2 size={14} aria-hidden="true" /> : <TriangleAlert size={14} aria-hidden="true" />} {data.schema.database ?? '?'} / {data.schema.code}</span>
        {!match && <span className="coach-muted"> {data.schema.database !== null && data.schema.database < data.schema.code ? (tr ? '· yedek alıp db:upgrade çalıştırılmalı' : '· take a backup and run db:upgrade') : (tr ? '· veritabanı okunamadı veya koddan yeni' : '· the database could not be read or is newer than the code')}</span>}</dd></div>
      <div><dt>{tr ? 'Worker son çalışma' : 'Worker last run'}</dt><dd><span className={`operator-state ${workerOk ? 'ready' : 'warning'}`}>{workerOk ? <CheckCircle2 size={14} aria-hidden="true" /> : <TriangleAlert size={14} aria-hidden="true" />} {workerAge === null ? (tr ? 'hiç çalışmadı' : 'never ran') : minutes < 1 ? (tr ? 'az önce' : 'just now') : (tr ? `${minutes} dk önce` : `${minutes} min ago`)}</span>
        {!workerOk && <span className="coach-muted"> {data.worker?.failures ? (tr ? `· son ${data.worker.failures} çalışma tamamlanamadı` : `· the last ${data.worker.failures} run(s) did not finish`) : (tr ? '· Worker görevi etkin mi?' : '· is the Worker task enabled?')}</span>}</dd></div>
      <div><dt>Node</dt><dd>{data.node}</dd></div>
    </dl>}
  </div>;
}
