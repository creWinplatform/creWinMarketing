'use client';
import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { Locale } from '@/lib/platform/catalog';
import { projectRequest } from '@/lib/platform/client';
import { localeTag } from '@/lib/i18n/shared';
import type { SeoOpportunitiesSnapshot,SeoOpportunity } from '@/lib/platform/seo-operations-types';
import Msg from '@/components/Msg';
import SeoPageLink from './SeoPageLink';

// Search Console opportunities from the stored query snapshot. Fixed rules, real numbers only, no forecasts.
export default function SeoOpportunities({lang}:{lang:Locale}){
  const tr=lang==='tr',locale=localeTag(lang);
  const [data,setData]=useState<SeoOpportunitiesSnapshot|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const load=useCallback(()=>{projectRequest<SeoOpportunitiesSnapshot>('/api/platform/seo?view=opportunities').then(setData).catch(reason=>setError(reason.message));},[]);
  useEffect(()=>{load();},[load]);
  // Refreshing reuses the growth coach's Search Console snapshot (connection managers only).
  const refresh=async()=>{setBusy(true);setError('');try{await projectRequest('/api/platform/coach/seo',{method:'POST',body:JSON.stringify({action:'refresh'}),signal:AbortSignal.timeout(45000)});load();}catch(reason){setError(reason instanceof Error?reason.message:(tr?'İstek tamamlanamadı.':'Request failed.'));}finally{setBusy(false);}};
  const n=(value:number,digits=0)=>value.toLocaleString(locale,{maximumFractionDigits:digits,minimumFractionDigits:digits});
  const day=(key:string)=>new Date(`${key}T12:00:00Z`).toLocaleDateString(locale,{day:'numeric',month:'short',timeZone:'UTC'});
  if(!data)return error?<p className="studio-error" role="alert"><Msg text={error}/></p>:<div className="studio-skeleton" role="status">{tr?'Fırsatlar yükleniyor…':'Loading opportunities…'}</div>;
  const message={not_connected:tr?'Search Console bağlı değil. Proje ayarları → Bağlantılar’dan sitenizin mülkünü bağlayın.':'Search Console is not connected. Connect your site property in Project settings → Connections.',
    restricted:tr?'Search Console sorgu verisini yalnız bağlantıları yöneten ekip üyeleri görebilir.':'Only teammates who manage connections can see Search Console query data.',
    not_fetched:tr?'Henüz sorgu verisi alınmadı.':'No query data has been fetched yet.',no_data:tr?'Bu dönem için Search Console sorgu verisi yok. Veri yok, sıfır demek değildir.':'Search Console has no query data for this period. No data is not zero.',
    unavailable:tr?'Search Console verisi şu anda alınamadı; bağlantıyı kontrol edip yeniden deneyin.':'Search Console data could not be fetched right now; check the connection and try again.',ready:''}[data.state];
  const kinds:Record<SeoOpportunity['kind'],[string,string]>={
    home_page:tr?['Ana sayfanız çıkıyor','Bu aramaya özel bir sayfa yazın ve ana sayfadan ona bağlantı verin.']:['Your home page shows up','Write a page for this search and link to it from the home page.'],
    pages_compete:tr?['Sayfalarınız yarışıyor','Birini öne çıkarın: içeriklerini birleştirin veya diğerinden ona bağlantı verin.']:['Your pages compete','Put one of them forward: merge their content, or link to it from the other.'],
    near_first_page:tr?['İlk sayfaya yakın','Sayfaya eksik bilgiyi ekleyin ve diğer sayfalarınızdan ona bağlantı verin.']:['Close to page one','Add what is missing to the page and link to it from your other pages.'],
    low_ctr:tr?['Üst sırada ama az tıklanıyor','Sayfanın başlığını ve açıklamasını bu aramaya göre yazın.']:['Ranks high, few clicks','Write the page title and description for this search.']};
  return <section className="seo-ops">
    <header className="studio-page-heading"><div><p className="studio-eyebrow">SEARCH CONSOLE</p><h1>{tr?'Arama fırsatları':'Search opportunities'}</h1>
      <p className="studio-subtitle">{tr?'Gerçek Search Console sorgularından, sabit kurallarla seçilmiş fırsatlar.':'Opportunities picked from real Search Console queries with fixed rules.'}</p></div>
      {data.canRefresh&&<div className="overview-header-actions"><button type="button" className="studio-secondary" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={15} className={busy?'animate-spin':''}/>{tr?'Veriyi yenile':'Refresh the data'}</button></div>}
    </header>
    {error&&<p className="studio-error" role="alert"><Msg text={error}/></p>}
    {message&&<div className="studio-empty"><p>{message}</p></div>}
    {data.watch.state==='ready'&&<div className={`studio-data-notice mt-4 seo-watch${data.watch.drop?' seo-watch-drop':''}`} role="status"><span className="status-dot"/>
      {tr?`Haftalık kontrol · ${day(data.watch.currentFrom!)} – ${day(data.watch.currentTo!)}: ${n(data.watch.clicks||0)} tıklama, ${n(data.watch.impressions||0)} gösterim · önceki hafta ${n(data.watch.previousClicks||0)} tıklama.`:`Weekly check · ${day(data.watch.currentFrom!)} – ${day(data.watch.currentTo!)}: ${n(data.watch.clicks||0)} clicks, ${n(data.watch.impressions||0)} impressions · week before ${n(data.watch.previousClicks||0)} clicks.`}
      {data.watch.drop&&<strong> {tr?'Tıklamalar belirgin düştü; aşağıdaki sorgulara ve son değişikliklerinize bakın.':'Clicks dropped noticeably; check the queries below and your recent changes.'}</strong>}</div>}
    {data.watch.state==='not_scheduled'&&data.state!=='not_connected'&&<p className="coach-muted">{tr?'Site taramasında “Otomatik tarama”yı açarsanız Search Console tıklamaları her hafta önceki haftayla karşılaştırılır ve belirgin bir düşüşte haber verilir.':'Turn on “Automatic scan” in Site scan and Search Console clicks are compared with the previous week every week; a noticeable drop is flagged.'}</p>}
    {(data.watch.state==='no_data'||data.watch.state==='unavailable')&&<p className="coach-muted">{data.watch.state==='no_data'?(tr?'Haftalık kontrol: Search Console bu iki hafta için veri bildirmedi.':'Weekly check: Search Console reported no data for these two weeks.'):(tr?'Haftalık kontrol: Search Console verisi alınamadı; bağlantıyı kontrol edin.':'Weekly check: Search Console data could not be fetched; check the connection.')}</p>}
    {data.state==='ready'&&<>
      <div className="studio-data-notice mt-4"><span className="status-dot"/>{tr?`${day(data.from!)} – ${day(data.to!)} · ${n(data.queries)} sorgu · Search Console`:`${day(data.from!)} – ${day(data.to!)} · ${n(data.queries)} queries · Search Console`}</div>
      {data.items.length?<div className="studio-table-scroll"><table className="coach-keywords seo-ops-table"><caption className="sr-only">{tr?'Arama fırsatları':'Search opportunities'}</caption>
        <thead><tr><th>{tr?'Sorgu':'Query'}</th><th>{tr?'Fırsat':'Opportunity'}</th><th>{tr?'Gösterim':'Impressions'}</th><th>{tr?'Tıklama':'Clicks'}</th><th>{tr?'Tıklama oranı':'CTR'}</th><th>{tr?'Ort. sıra':'Avg. position'}</th></tr></thead>
        <tbody>{data.items.map(item=><tr key={item.query}><td>{item.query}{item.pages.length>0&&<ul className="seo-ops-pages" aria-label={tr?'Google’da çıkan sayfalar':'Pages shown on Google'}>{item.pages.map(page=><li key={page.url}><SeoPageLink url={page.url} lang={lang}/>{item.pages.length>1&&<span> · {tr?`${n(page.impressions)} gösterim`:`${n(page.impressions)} impressions`}</span>}</li>)}</ul>}</td>
          <td data-label={tr?'Fırsat':'Opportunity'}><strong>{kinds[item.kind][0]}</strong><small>{kinds[item.kind][1]}</small></td>
          <td data-label={tr?'Gösterim':'Impressions'}>{n(item.impressions)}</td><td data-label={tr?'Tıklama':'Clicks'}>{n(item.clicks)}</td><td data-label={tr?'Tıklama oranı':'CTR'}>{n(item.ctr*100,1)}%</td><td data-label={tr?'Ort. sıra':'Avg. position'}>{n(item.position,1)}</td></tr>)}</tbody></table></div>
        :<div className="studio-empty"><p>{tr?'Kurallara uyan sorgu yok.':'No query matches the rules.'}</p></div>}
      {data.pages!=='ready'&&<p className="coach-muted">{data.pages==='unavailable'?(tr?'Sorguların hangi sayfanızı gösterdiği son yenilemede alınamadı; sayfa önerileri bu yüzden yok.':'Which of your pages the queries showed could not be fetched in the last refresh, so there are no page suggestions.'):(tr?'“Veriyi yenile” ile sorguların hangi sayfanızı gösterdiği de alınır.':'“Refresh the data” also brings which of your pages the queries showed.')}</p>}
      <details className="seo-ops-rules"><summary>{tr?'Fırsatlar nasıl seçiliyor?':'How are opportunities picked?'}</summary><ul>
        <li>{tr?'Ana sayfanız çıkıyor: en az 20 gösterimli aramada en çok ana sayfanız görünüyor ve ortalama sırası 5’ten geride.':'Your home page shows up: at least 20 impressions, your home page is the one shown most, and the average position is worse than 5.'}</li>
        <li>{tr?'Sayfalarınız yarışıyor: aynı dildeki en az iki sayfanız aynı aramada görünüyor; her biri gösterimlerin en az dörtte birini alıyor ve hiçbiri ilk 3’te değil.':'Your pages compete: at least two of your pages in the same language appear for one search, each with a quarter of the impressions or more, and none is in the top 3.'}</li>
        <li>{tr?'İlk sayfaya yakın: ortalama sırası 8–20 ve en az 20 gösterim.':'Close to page one: average position of 8–20 and at least 20 impressions.'}</li>
        <li>{tr?'Üst sırada ama az tıklanıyor: ilk 5 sırada, en az 50 gösterim ve tıklama oranı %2’nin altında.':'Ranks high, few clicks: in the top 5, at least 50 impressions and a CTR under 2%.'}</li>
        <li>{tr?'Markanızın adıyla yapılan aramalarda sayfa önerisi verilmez; orada ana sayfanızın çıkması doğrudur.':'Searches for your brand name get no page suggestion; your home page is the right result there.'}</li>
      </ul><p>{tr?'Bunlar sabit editoryal kurallardır; trafik, sıralama veya dönüşüm tahmini değildir.':'These are fixed editorial rules, not traffic, ranking or conversion forecasts.'}</p></details>
    </>}
    <p className="compass-safety"><ShieldCheck size={15}/>{tr?'Yalnız Search Console’un bildirdiği sayılar gösterilir; tahmin yapılmaz.':'Only the numbers Search Console reported are shown; nothing is estimated.'}</p>
  </section>;
}
