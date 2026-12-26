'use client';
import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Locale } from '@/lib/platform/catalog';
import { projectRequest } from '@/lib/platform/client';
import { localeTag } from '@/lib/i18n/shared';
import type { SeoAiSearchView } from '@/lib/platform/seo-operations-types';
import Msg from '@/components/Msg';
import SeoPageLink from './SeoPageLink';

// Google's own count of how often its AI answers showed the site (Search Console). It costs no AI credit, unlike the
// questions below it, and says nothing about the question that was asked.
export default function GoogleAiSearch({ lang }: { lang: Locale }) {
  const tr = lang === 'tr', locale = localeTag(lang);
  const [data, setData] = useState<SeoAiSearchView | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(() => projectRequest<SeoAiSearchView>('/api/platform/seo?view=ai_search').then(setData).catch(reason => setError(reason.message)), []);
  useEffect(() => { void load(); }, [load]);
  // The same refresh as "Search opportunities": one read brings the searches, their pages and these figures.
  const refresh = async () => { setBusy(true); setError(''); try { await projectRequest('/api/platform/coach/seo', { method: 'POST', body: JSON.stringify({ action: 'refresh' }), signal: AbortSignal.timeout(45000) }); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : tr ? 'İstek tamamlanamadı.' : 'Request failed.'); } finally { setBusy(false); } };
  if (!data) return error ? <p className="studio-error" role="alert"><Msg text={error} /></p> : null;
  const n = (value: number | null) => (value || 0).toLocaleString(locale, { maximumFractionDigits: 0 });
  const day = (key: string | null) => key ? new Date(`${key}T12:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
  const message = { not_connected: tr ? 'Search Console bağlanınca, sitenizin Google’ın AI cevaplarında kaç kez göründüğü burada yazar. Proje ayarları → Bağlantılar’dan bağlayın.' : 'Once Search Console is connected, this shows how often your site appeared in Google’s AI answers. Connect it in Project settings → Connections.',
    restricted: tr ? 'Bu sayıları yalnız bağlantıları yöneten ekip üyeleri görebilir.' : 'Only teammates who manage connections can see these figures.',
    not_fetched: tr ? 'Henüz alınmadı. “Veriyi yenile” ile alın; AI hakkı kullanmaz.' : 'Not fetched yet. Use “Refresh the data”; it uses no AI credit.',
    no_data: tr ? 'Search Console bu dönem için AI araması verisi bildirmedi. Veri yok, sıfır demek değildir.' : 'Search Console reported no AI search data for this period. No data is not zero.',
    unavailable: tr ? 'Bu sayılar son yenilemede alınamadı; biraz sonra yeniden deneyin.' : 'These figures could not be fetched in the last refresh; try again in a while.', ready: '' }[data.state];
  return <section className="google-ai" aria-labelledby="google-ai-title">
    <div className="google-ai-head"><h2 id="google-ai-title">{tr ? 'Google’ın AI cevaplarında siteniz' : 'Your site in Google’s AI answers'}</h2>
      {data.canRefresh && <button type="button" className="studio-secondary" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} />{tr ? 'Veriyi yenile' : 'Refresh the data'}</button>}</div>
    {error && <p className="studio-error" role="alert"><Msg text={error} /></p>}
    {message && <p className="coach-muted">{message}</p>}
    {data.state === 'ready' && <>
      <dl className="google-ai-totals"><div><dt>{tr ? 'Gösterim' : 'Impressions'}</dt><dd>{n(data.impressions)}</dd></div><div><dt>{tr ? 'Tıklama' : 'Clicks'}</dt><dd>{n(data.clicks)}</dd></div></dl>
      {data.pages.length > 0 && <details><summary>{tr ? 'En çok görünen sayfalar' : 'Pages shown most'}</summary>
        <table className="coach-keywords google-ai-pages"><thead><tr><th>{tr ? 'Sayfa' : 'Page'}</th><th>{tr ? 'Gösterim' : 'Impressions'}</th><th>{tr ? 'Tıklama' : 'Clicks'}</th></tr></thead>
          <tbody>{data.pages.map(page => <tr key={page.url}><td><SeoPageLink url={page.url} lang={lang} /></td><td data-label={tr ? 'Gösterim' : 'Impressions'}>{n(page.impressions)}</td><td data-label={tr ? 'Tıklama' : 'Clicks'}>{n(page.clicks)}</td></tr>)}</tbody></table></details>}
      <p className="coach-muted">{tr ? `${day(data.from)} – ${day(data.to)} · Search Console. Google, AI Özetleri ile AI Modu’nu birlikte sayar ve hangi soruda göründüğünüzü bildirmez.` : `${day(data.from)} – ${day(data.to)} · Search Console. Google counts AI Overviews and AI Mode together and does not report which question you appeared for.`}</p>
    </>}
  </section>;
}
