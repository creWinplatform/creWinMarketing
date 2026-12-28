'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Building2, CalendarPlus, Check, Globe, Pencil, Plus, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import type { Locale } from '@/lib/platform/catalog';
import { isTimeout, projectRequest } from '@/lib/platform/client';
import { localeTag } from '@/lib/i18n/shared';
import { isNoSite, type ProspectState, type ProspectsSnapshot, type ProspectView } from '@/lib/platform/prospect-types';
import Msg from '@/components/Msg';
import type { FinderSnapshot } from '@/lib/platform/prospect-finder-types';
import { ProspectFinderPanel, ProspectInsightBlock, type FinderPreset } from './ProspectFinder';
import type { SegmentsSnapshot } from '@/lib/platform/prospect-segments-types';
import { SegmentChip, SegmentsPanel } from './ProspectSegments';
import type { SalesSnapshot } from '@/lib/platform/prospect-outreach-types';
import { ProspectSalesBlock, SalesPipeline, SalesSetupPanel } from './ProspectOutreach';
import type { SourcesSnapshot } from '@/lib/platform/prospect-sources-types';
import { ProspectPeopleTools, ProspectSourcesPanel } from './ProspectSources';
import { BookingPanel } from './ProspectWorkflow';
import type { HandoverSnapshot } from '@/lib/platform/prospect-handover-types';
import { HandoverNote, HandoverPanel, PortfiftySetting } from './ProspectHandover';
import ProspectNetworkPanel from './ProspectNetwork';
import ManagedSendingPanel from './ManagedSending';
import { onTabKeys } from './tab-keys';

const STATES:Record<ProspectState,[string,string]>={candidate:['Aday','Candidate'],approved:['Onaylı','Approved'],rejected:['Reddedildi','Rejected']};
type Edit={id:string;revision:number;reason:string;contactRole:string;sector:string;country:string};

// B2B prospects: companies the team picks, each backed by its own public page (address and check date shown).
// Separate from the product's users. Research, approval and outreach are separate steps; nothing is sent.
export default function ProjectProspects({lang}:{lang:Locale}){
  const tr=lang==='tr',idx=tr?0:1,locale=localeTag(lang);
  const [data,setData]=useState<ProspectsSnapshot|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(''),[filter,setFilter]=useState<ProspectState|'pipeline'>('candidate');
  // Three parts instead of one long page: the companies, finding new ones, and the sales settings.
  const [section,setSection]=useState<'list'|'find'|'network'|'settings'|null>(null);
  const [form,setForm]=useState({company:'',website:'',sector:'',country:'',contactRole:'',reason:''}),[adding,setAdding]=useState(false),[edit,setEdit]=useState<Edit|null>(null);
  // Sales assistant (search, scan, score, contacts, mini analysis); absent until the database has its tables.
  const [finder,setFinder]=useState<FinderSnapshot|null>(null);
  // Reaching out and the pipeline; absent until the database has its tables (schema 83).
  const [sales,setSales]=useState<SalesSnapshot|null>(null),[sources,setSources]=useState<SourcesSnapshot|null>(null);
  // Customer groups (schema 84), the group a search is made for, and the person picked as a company's recipient.
  const [segments,setSegments]=useState<SegmentsSnapshot|null>(null),[preset,setPreset]=useState<FinderPreset|null>(null),[picked,setPicked]=useState<Record<string,string>>({});
  // A refresh that fails keeps what is on the screen. partial: a part got no usable answer (too slow, no connection),
  // so something may be missing; an answer that refuses a part (a role, a missing table) leaves it out on purpose.
  const [partial,setPartial]=useState(false);
  const failed=useCallback((reason:unknown)=>{if(isTimeout(reason)||reason instanceof TypeError||reason instanceof SyntaxError)setPartial(true);},[]);
  // Companies in PortFifty, for a team that uses it as well.
  const [handover,setHandover]=useState<HandoverSnapshot|null>(null);
  const loadHandover=useCallback(()=>{projectRequest<HandoverSnapshot>('/api/platform/prospects/handover').then(setHandover).catch(failed);},[failed]);
  const loadSegments=useCallback(()=>{projectRequest<SegmentsSnapshot>('/api/platform/prospects/segments').then(setSegments).catch(failed);},[failed]);
  const load=useCallback(()=>{setPartial(false);projectRequest<ProspectsSnapshot>('/api/platform/prospects').then(setData).catch(reason=>setError(reason.message));projectRequest<FinderSnapshot>('/api/platform/prospects/finder').then(setFinder).catch(failed);projectRequest<SalesSnapshot>('/api/platform/prospects/outreach').then(setSales).catch(failed);projectRequest<SourcesSnapshot>('/api/platform/prospects/sources').then(setSources).catch(failed);loadSegments();loadHandover();},[loadSegments,loadHandover,failed]);
  useEffect(()=>{load();},[load]);
  // An alert or the job guide opens the booking card directly (BOOKING_CARD); the address then goes back to the screen's own.
  const [bookingOpen,setBookingOpen]=useState(false);
  useEffect(()=>{const url=new URL(window.location.href);if(url.searchParams.get('section')!=='booking')return;setSection('settings');setBookingOpen(true);url.searchParams.delete('section');window.history.replaceState({},'',url);},[]);
  const finderPost=async<T,>(key:string,body:Record<string,unknown>,message?:string):Promise<T|null>=>{if(busy)return null;setBusy(key);setError('');setNotice('');
    try{const value=await projectRequest<Record<string,unknown>>('/api/platform/prospects/finder',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(65000)});const snapshot=('snapshot' in value?value.snapshot:value) as FinderSnapshot;setFinder(snapshot);
      if(body.action==='discover'){const found=Number(value.found),added=Number(value.added),noSite=Number(value.addedNoSite||0),without=Number(value.withoutWebsite);setNotice(tr?`${found} işletme bulundu; ${added} yeni firma aday listesine eklendi${noSite?` (${noSite} tanesi web sitesi olmayan)`:without?`, ${without} işletmenin web sitesi yok (eklemek için “Web sitesi olmayanları da ekle”yi işaretleyin)`:''}.`:`${found} businesses found; ${added} new companies added as candidates${noSite?` (${noSite} without a website)`:without?`, ${without} have no website (tick “Also add businesses without a website” to add them)`:''}.`);setFilter('candidate');setSection('list');}
      else if(message)setNotice(message);
      if(['discover','scan','remove-contact'].includes(String(body.action)))projectRequest<ProspectsSnapshot>('/api/platform/prospects').then(setData).catch(()=>undefined);
      if(body.action==='discover'){loadSegments();setPreset(null);}
      if(['discover','scan','remove-contact'].includes(String(body.action)))loadHandover();
      return value as T;}
    catch(reason){setError(reason instanceof Error?reason.message:(tr?'İstek tamamlanamadı.':'Request failed.'));return null;}finally{setBusy('');}};
  const salesPost=async<T,>(key:string,body:Record<string,unknown>,message?:string|((value:SalesSnapshot)=>string)):Promise<T|null>=>{if(busy)return null;setBusy(key);setError('');setNotice('');
    try{const value=await projectRequest<SalesSnapshot>('/api/platform/prospects/outreach',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(65000)});setSales(value);loadHandover();if(message)setNotice(typeof message==='function'?message(value):message);
      if(body.action==='approve')projectRequest<FinderSnapshot>('/api/platform/prospects/finder').then(setFinder).catch(()=>undefined);return value as T;}
    catch(reason){setError(reason instanceof Error?reason.message:(tr?'İstek tamamlanamadı.':'Request failed.'));projectRequest<SalesSnapshot>('/api/platform/prospects/outreach').then(setSales).catch(()=>undefined);return null;}finally{setBusy('');}};
  const sourcesPost=async<T,>(key:string,body:Record<string,unknown>,message?:string):Promise<T|null>=>{if(busy)return null;setBusy(key);setError('');setNotice('');
    try{const value=await projectRequest<Record<string,unknown>>('/api/platform/prospects/sources',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(65000)});const snapshot='snapshot' in value?value.snapshot:'terms' in value?value:null;if(snapshot)setSources(snapshot as SourcesSnapshot);
      if(body.action==='import')setNotice(tr?`${Number(value.added)} firma eklendi, ${Number(value.skipped)} satır atlandı (sitesiz, tekrar eden veya bir daha yazılmaması istenen).${value.more?' İlk 200 satır alındı.':''}`:`${Number(value.added)} companies added, ${Number(value.skipped)} rows skipped (no site, duplicates or asked not to be contacted).${value.more?' The first 200 rows were taken.':''}`);
      else if(body.action==='hunter')setNotice(tr?`${Number(value.found)} yeni adres bulundu.`:`${Number(value.found)} new address(es) found.`);else if(message)setNotice(message);
      if(['import','hunter','guess','add-visitor','remove-contact','pick-person'].includes(String(body.action))){loadHandover();projectRequest<ProspectsSnapshot>('/api/platform/prospects').then(setData).catch(()=>undefined);projectRequest<FinderSnapshot>('/api/platform/prospects/finder').then(setFinder).catch(()=>undefined);}
      return value as T;}
    catch(reason){setError(reason instanceof Error?reason.message:(tr?'İstek tamamlanamadı.':'Request failed.'));return null;}finally{setBusy('');}};
  const segmentsPost=async<T,>(key:string,body:Record<string,unknown>,message?:string):Promise<T|null>=>{if(busy)return null;setBusy(key);setError('');setNotice('');
    try{const value=await projectRequest<SegmentsSnapshot>('/api/platform/prospects/segments',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(65000)});setSegments(value);if(message)setNotice(message);return value as T;}
    catch(reason){setError(reason instanceof Error?reason.message:(tr?'İstek tamamlanamadı.':'Request failed.'));return null;}finally{setBusy('');}};
  const handoverPost=async<T,>(key:string,body:Record<string,unknown>,message?:string):Promise<T|null>=>{if(busy)return null;setBusy(key);setError('');setNotice('');
    try{const value=await projectRequest<Record<string,unknown>>('/api/platform/prospects/handover',{method:'POST',body:JSON.stringify(body)});if('handedOver' in value)setHandover(value as unknown as HandoverSnapshot);if(message)setNotice(message);
      if(body.action==='results')projectRequest<SalesSnapshot>('/api/platform/prospects/outreach').then(setSales).catch(()=>undefined);return value as T;}
    catch(reason){setError(reason instanceof Error?reason.message:(tr?'İstek tamamlanamadı.':'Request failed.'));loadHandover();return null;}finally{setBusy('');}};
  // A picked decision maker becomes the recipient: of the draft if there is one, else of the next draft.
  const pickRecipient=(id:string,contactId:string)=>{setPicked(current=>({...current,[id]:contactId}));const draft=sales?.outreach[id];
    if(draft?.state==='draft'&&draft.contactId&&draft.contactId!==contactId)void projectRequest<SalesSnapshot>('/api/platform/prospects/outreach',{method:'POST',body:JSON.stringify({action:'recipient',id,contactId})}).then(setSales).catch(reason=>setError(reason instanceof Error?reason.message:''));};
  const open=(id:string)=>{setSection('list');setFilter('approved');setTimeout(()=>document.getElementById(`prospect-${id}`)?.scrollIntoView({behavior:'smooth',block:'start'}),60);};
  const post=async(key:string,body:object,message?:string)=>{if(busy)return false;setBusy(key);setError('');setNotice('');
    try{const value=await projectRequest<Record<string,unknown>>('/api/platform/prospects',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(45000)});setData(('snapshot' in value?value.snapshot:value) as ProspectsSnapshot);loadHandover();if(message)setNotice(message);
      // An approval or another country changes the language and the İYS state of the company's sales emails.
      if(['update','decide'].includes(String((body as {action?:string}).action)))projectRequest<SalesSnapshot>('/api/platform/prospects/outreach').then(setSales).catch(()=>undefined);return true;}
    catch(reason){setError(reason instanceof Error?reason.message:(tr?'İstek tamamlanamadı.':'Request failed.'));load();return false;}finally{setBusy('');}};
  if(!data)return error?<p className="studio-error" role="alert"><Msg text={error}/></p>:<div className="studio-skeleton" role="status">{tr?'Adaylar yükleniyor…':'Loading prospects…'}</div>;
  const date=(value:string)=>new Date(value).toLocaleDateString(locale,{day:'numeric',month:'short',year:'numeric'});
  const add=async(event:FormEvent)=>{event.preventDefault();if(await post('add',{action:'add',...form},tr?'Aday eklendi. Şimdi web sitesini kontrol edin.':'Prospect added. Now check its website.')){setForm({company:'',website:'',sector:'',country:'',contactRole:'',reason:''});setAdding(false);}};
  const save=async(event:FormEvent)=>{event.preventDefault();if(edit&&await post(edit.id,{action:'update',...edit,expectedRevision:edit.revision},tr?'Kaydedildi.':'Saved.'))setEdit(null);};
  const scoreOf=(id:string)=>finder?.insights[id]?.score.total??-1;
  const shown=data.prospects.filter(item=>item.state===filter).sort((a,b)=>filter==='candidate'||filter==='approved'?scoreOf(b.id)-scoreOf(a.id):0);
  const card=(item:ProspectView)=><li key={item.id} id={`prospect-${item.id}`} className="studio-draft-row">
    <div className="studio-draft-top"><div>
      <span className={`coach-state ${item.state==='approved'?'done':''}`}>{STATES[item.state][idx]}</span>{handover?.handedOver[item.id]&&<> <span className="coach-state">{tr?'PortFifty’de':'In PortFifty'}</span></>}{item.sector&&<span className="coach-muted"> · {item.sector}</span>}{item.country&&<span className="coach-muted"> · {item.country}</span>}
      <h2 className="mt-2">{item.company}</h2>{segments&&segments.segments.length>0&&<SegmentChip tr={tr} prospectId={item.id} segments={segments.segments} current={segments.members[item.id]||null} canWrite={segments.canWrite} busy={busy} post={segmentsPost}/>}{sales?.network?.[item.id]&&<button type="button" className="network-badge" onClick={()=>setSection('network')}>{tr?`Tanıdığın var: ${sales.network[item.id].first}${sales.network[item.id].position?` (${sales.network[item.id].position})`:''}${sales.network[item.id].count>1?` +${sales.network[item.id].count-1}`:''}`:`You know someone: ${sales.network[item.id].first}${sales.network[item.id].count>1?` +${sales.network[item.id].count-1}`:''}`}</button>}{isNoSite(item.website)?<p className="prospect-link"><Globe size={13}/>{tr?'Web sitesi yok':'No website'}{item.check.sourceUrl&&<> · <a href={item.check.sourceUrl} target="_blank" rel="noreferrer">{tr?'Google Haritalar’da aç':'Open on Google Maps'}</a></>}</p>:<a className="prospect-link" href={item.website} target="_blank" rel="noreferrer"><Globe size={13}/>{item.website.replace(/^https?:\/\//,'')}</a>}
    </div>
    {data.canWrite&&<div className="coach-action-buttons">
      {item.state!=='rejected'&&!isNoSite(item.website)&&(finder?<button type="button" className="studio-text-button" disabled={Boolean(busy)||data.checksLeft<1} onClick={()=>void finderPost(`scan-${item.id}`,{action:'scan',id:item.id},tr?'Site tarandı: sinyaller ve yayımlanan iletişim adresleri güncellendi.':'Site scanned: signals and published contact addresses updated.')}><Globe size={14}/>{item.check.status==='not_checked'?(tr?'Siteyi tara':'Scan the site'):(tr?'Yeniden tara':'Scan again')}</button>
        :<button type="button" className="studio-text-button" disabled={Boolean(busy)||data.checksLeft<1} onClick={()=>void post(item.id,{action:'check',id:item.id},tr?'Web sitesi kontrol edildi.':'Website checked.')}><Globe size={14}/>{item.check.status==='not_checked'?(tr?'Web sitesini kontrol et':'Check the website'):(tr?'Yeniden kontrol et':'Check again')}</button>)}
      {item.state==='candidate'&&data.aiConfigured&&item.check.status==='ok'&&!isNoSite(item.website)&&<button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={()=>void post(item.id,{action:'suggest',id:item.id},tr?'AI gerekçesi sayfadaki bir alıntıyla eklendi. Okuyup gerekirse düzeltin.':'An AI reason was added with a quote from the page. Read it and fix it if needed.')}><Sparkles size={14}/>{tr?'AI ile gerekçe öner':'Suggest a reason with AI'}</button>}
      <button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={()=>setEdit({id:item.id,revision:item.revision,reason:item.reason,contactRole:item.contactRole,sector:item.sector,country:item.country})}><Pencil size={14}/>{tr?'Düzenle':'Edit'}</button>
    </div>}</div>
    {item.check.status==='ok'?<div className="prospect-evidence"><p><strong>{tr?'Kanıt: ':'Evidence: '}</strong>“{item.check.evidence||item.check.pageTitle||'—'}”</p><p className="coach-muted">{tr?'Kaynak':'Source'}: <a href={item.check.sourceUrl!} target="_blank" rel="noreferrer">{item.check.sourceUrl}</a> · {tr?'kontrol':'checked'} {date(item.check.checkedAt!)}</p></div>
      :item.check.status==='unreachable'?<p className="coach-muted">{tr?`Web sitesi okunamadı (${date(item.check.checkedAt!)}). Kanıt olmadan onaylanamaz.`:`The website couldn’t be read (${date(item.check.checkedAt!)}). It can’t be approved without evidence.`}</p>:<p className="coach-muted">{tr?'Henüz kontrol edilmedi.':'Not checked yet.'}</p>}
    {finder?.insights[item.id]&&<ProspectInsightBlock tr={tr} id={item.id} insight={finder.insights[item.id]} canWrite={data.canWrite} busy={busy} post={finderPost} noSite={isNoSite(item.website)}/>}
    {sources&&item.state!=='rejected'&&!isNoSite(item.website)&&<ProspectPeopleTools tr={tr} id={item.id} data={sources} busy={busy} post={sourcesPost} onPicked={contactId=>pickRecipient(item.id,contactId)}/>}
    {handover?.handedOver[item.id]?<HandoverNote tr={tr} id={item.id} away={handover.handedOver[item.id]} canTakeBack={handover.canTakeBack} busy={busy} post={handoverPost}/>:sales&&item.state==='approved'&&<ProspectSalesBlock tr={tr} prospect={{id:item.id,company:item.company,contactRole:item.contactRole}} contacts={finder?.insights[item.id]?.contacts||[]} sales={sales} busy={busy} post={salesPost} preferredContactId={picked[item.id]}/>}
    {edit?.id===item.id?<form className="prospect-form" onSubmit={event=>void save(event)}>
      <label>{tr?'Uygunluk gerekçesi':'Why they fit'}<textarea rows={3} maxLength={600} value={edit.reason} onChange={event=>setEdit({...edit,reason:event.target.value})}/></label>
      <label>{tr?'Önerilen temas rolü (kişi adı değil)':'Suggested contact role (not a name)'}<input maxLength={80} value={edit.contactRole} onChange={event=>setEdit({...edit,contactRole:event.target.value})}/></label>
      <div className="prospect-form-row"><label>{tr?'Sektör':'Sector'}<input maxLength={80} value={edit.sector} onChange={event=>setEdit({...edit,sector:event.target.value})}/></label><label>{tr?'Ülke':'Country'}<input maxLength={60} value={edit.country} onChange={event=>setEdit({...edit,country:event.target.value})}/></label></div>
      <div className="coach-action-buttons"><button type="submit" className="studio-secondary" disabled={Boolean(busy)}>{tr?'Kaydet':'Save'}</button><button type="button" className="studio-text-button" onClick={()=>setEdit(null)}>{tr?'Vazgeç':'Cancel'}</button></div>
    </form>:<>
      <p><strong>{tr?'Neden uygun: ':'Why they fit: '}</strong>{item.reason||(tr?'Henüz yazılmadı.':'Not written yet.')}{item.reasonSource==='ai'&&<span className="coach-muted"> {tr?'(AI önerisi)':'(AI suggestion)'}</span>}</p>
      {item.contactRole&&<p className="coach-muted">{tr?'Önerilen temas rolü: ':'Suggested contact role: '}{item.contactRole}</p>}
    </>}
    <div className="coach-action-buttons prospect-decisions">
      {item.state==='candidate'&&data.canApprove&&<button type="button" className="studio-secondary" disabled={Boolean(busy)||item.check.status!=='ok'||!item.reason.trim()} onClick={()=>void post(item.id,{action:'decide',id:item.id,decision:'approve',expectedRevision:item.revision},tr?'Aday onaylandı. Temas planlamak ayrı bir adımdır.':'Prospect approved. Planning outreach is a separate step.')}><Check size={14}/>{tr?'Onayla':'Approve'}</button>}
      {item.state==='candidate'&&data.canWrite&&<button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={()=>void post(item.id,{action:'decide',id:item.id,decision:'reject',expectedRevision:item.revision})}><X size={14}/>{tr?'Reddet':'Reject'}</button>}
      {item.state!=='candidate'&&data.canWrite&&<button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={()=>void post(item.id,{action:'decide',id:item.id,decision:'reopen',expectedRevision:item.revision})}><Undo2 size={14}/>{tr?'Adaya geri al':'Back to candidate'}</button>}
      {item.state==='approved'&&data.canWrite&&!handover?.handedOver[item.id]&&(item.task&&!['completed','cancelled'].includes(item.task.status)?<a className="studio-text-button" href="/?tab=calendar"><CalendarPlus size={14}/>{tr?'Takvimde':'In Calendar'}</a>
        :<button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={()=>void post(item.id,{action:'plan',id:item.id},tr?'Temas, Takvim’e iş olarak eklendi. Ryzevo bu firmaya hiçbir şey göndermez.':'Outreach was added to the Calendar as a task. Ryzevo sends nothing to this company.')}><CalendarPlus size={14}/>{tr?'Temas planla':'Plan outreach'}</button>)}
      {data.canWrite&&<button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={()=>{if(window.confirm(tr?'Bu aday silinsin mi?':'Delete this prospect?'))void post(item.id,{action:'remove',id:item.id});}}><Trash2 size={14}/>{tr?'Sil':'Delete'}</button>}
    </div>
  </li>;
  const current=section||(data.prospects.length||!finder?'list':'find');
  return <section className="prospect-center">
    <header className="studio-page-heading"><div><p className="studio-eyebrow">B2B</p><h1>{tr?'B2B adaylar':'B2B prospects'}</h1>
      <p className="studio-subtitle">{tr?'Google Haritalar’dan bulunan ya da ekibin eklediği firmalar; her biri kendi web sitesinden alınan kanıt, sinyaller ve puanla. Ürününüzün kullanıcılarından ayrı bir listedir.':'Companies found on Google Maps or added by the team, each with evidence, signals and a score from its own website. A separate list from your product’s users.'}</p></div>
      {data.canWrite&&!adding&&<div className="overview-header-actions"><button type="button" className="studio-primary" title={tr?'Firma ekle':'Add a company'} onClick={()=>{setSection('list');setAdding(true);}}><Plus size={15}/>{tr?'Firma ekle':'Add a company'}</button></div>}
    </header>
    <nav className="studio-settings-tabs grouped-tabs-items prospect-sections" aria-label={tr?'Satış asistanı bölümleri':'Sales assistant sections'}>
      {([['list',tr?`Firmalar (${data.prospects.length})`:`Companies (${data.prospects.length})`],...(finder?[['find',tr?'Firma bul':'Find companies']]:[]),...(sales?[['network',tr?'Tanıdıklar':'Connections']]:[]),...(sales?[['settings',tr?'Satış ayarları':'Sales settings']]:[])] as [typeof current,string][]).map(([id,label])=><button key={id} type="button" aria-current={current===id?'page':undefined} onClick={()=>setSection(id)}>{label}</button>)}
    </nav>
    {/* Stays in view: the button that was pressed can be far down a long list. */}
    {(error||notice)&&<div className="prospect-message">{error?<p className="studio-error" role="alert"><Msg text={error}/></p>:<p className="coach-note" role="status">{notice}</p>}
      <button type="button" className="icon-button" aria-label={tr?'Mesajı kapat':'Close the message'} onClick={()=>{setError('');setNotice('');}}><X size={15}/></button></div>}
    {partial&&<p className="coach-note prospect-partial" role="status">{tr?'Bu sayfanın bir bölümü yanıt alamadı; eksik veya eski bilgi görebilirsiniz.':'A part of this page got no answer; some information may be missing or old.'} <button type="button" className="studio-text-button" onClick={load}>{tr?'Yeniden yükle':'Load again'}</button></p>}
    {current==='find'&&segments&&<SegmentsPanel tr={tr} data={segments} busy={busy} post={segmentsPost} onSearch={segment=>setPreset({segmentId:segment.id,name:segment.name,sector:segment.keyword,nonce:Date.now()})}/>}
    {current==='find'&&finder&&<ProspectFinderPanel tr={tr} data={finder} busy={busy} post={finderPost} preset={preset} onClearPreset={()=>setPreset(null)}/>}
    {current==='find'&&finder&&sources&&<ProspectSourcesPanel tr={tr} data={sources} busy={busy} post={sourcesPost} finderPost={finderPost} mapsReady={finder.mapsConfigured&&Boolean(finder.termsAccepted)&&!finder.maps.blocked}/>}
    {current==='network'&&sales&&<ProspectNetworkPanel tr={tr} onChanged={load}/>}
    {current==='settings'&&sales&&<ManagedSendingPanel tr={tr}/>}
    {current==='settings'&&sales&&<SalesSetupPanel tr={tr} data={sales} busy={busy} post={salesPost} open/>}
    {current==='settings'&&sales&&<BookingPanel tr={tr} open={bookingOpen}/>}
    {current==='settings'&&handover&&<PortfiftySetting tr={tr} data={handover} busy={busy} post={handoverPost}/>}
    {current==='list'&&<>
    {adding&&<form className="studio-band prospect-form" onSubmit={event=>void add(event)}>
      <div className="prospect-form-row"><label>{tr?'Firma adı':'Company name'}<input required maxLength={120} value={form.company} onChange={event=>setForm({...form,company:event.target.value})}/></label>
        <label>{tr?'Web sitesi':'Website'}<input required maxLength={300} placeholder="firma.com" value={form.website} onChange={event=>setForm({...form,website:event.target.value})}/></label></div>
      <div className="prospect-form-row"><label>{tr?'Sektör (isteğe bağlı)':'Sector (optional)'}<input maxLength={80} value={form.sector} onChange={event=>setForm({...form,sector:event.target.value})}/></label>
        <label>{tr?'Önerilen temas rolü (kişi adı değil)':'Suggested contact role (not a name)'}<input maxLength={80} value={form.contactRole} onChange={event=>setForm({...form,contactRole:event.target.value})}/></label></div>
      <label>{tr?'Neden uygun (isteğe bağlı)':'Why they fit (optional)'}<textarea rows={2} maxLength={600} value={form.reason} onChange={event=>setForm({...form,reason:event.target.value})}/></label>
      <p className="coach-muted">{tr?'Kişi adı, e-posta, telefon veya kullanıcı adı yazmayın; liste yalnız firmaları ve rolleri tutar.':'Don’t enter names, emails, phone numbers or handles; the list keeps companies and roles only.'}</p>
      <div className="coach-action-buttons"><button type="submit" className="studio-primary" disabled={Boolean(busy)}><Building2 size={15}/>{tr?'Ekle':'Add'}</button><button type="button" className="studio-text-button" onClick={()=>setAdding(false)}>{tr?'Vazgeç':'Cancel'}</button></div>
    </form>}
    <div className="publication-view-tabs" role="tablist" onKeyDown={onTabKeys} aria-label={tr?'Aday durumu':'Prospect state'}>{(['candidate','approved','rejected'] as const).map(state=><button key={state} role="tab" aria-selected={filter===state} tabIndex={filter===state?0:-1} onClick={()=>setFilter(state)}>{STATES[state][idx]} ({data.counts[state]})</button>)}
      {sales&&<button role="tab" aria-selected={filter==='pipeline'} tabIndex={filter==='pipeline'?0:-1} onClick={()=>setFilter('pipeline')}>{tr?'Satış hunisi':'Pipeline'}</button>}</div>
    {filter==='approved'&&handover&&<HandoverPanel tr={tr} data={handover} busy={busy} error={error} post={handoverPost}/>}
    {filter==='pipeline'&&sales?<SalesPipeline tr={tr} items={data.prospects.filter(item=>item.state==='approved'&&!handover?.handedOver[item.id]).map(item=>({id:item.id,company:item.company}))} sales={sales} score={scoreOf} onOpen={open}/>
    :shown.length?<ul className="prospect-list">{shown.map(card)}</ul>:<div className="studio-empty">{filter==='candidate'&&finder&&<button type="button" className="studio-secondary" onClick={()=>setSection('find')}>{tr?'Firma bul':'Find companies'}</button>}<p>{filter==='candidate'?(tr?'Aday yok. Hedef müşteri profilinize uyan bir firmayı ve web sitesini ekleyin.':'No candidates. Add a company that fits your target customer, with its website.'):(tr?'Bu durumda aday yok.':'No prospects in this state.')}</p></div>}
    </>}
    <p className="compass-safety"><Building2 size={15}/>{tr?`Yalnız firmanın herkese açık sayfası okunur (bugün ${data.checksLeft} kontrol hakkı kaldı). AI kişi veya iletişim bilgisi üretmez; gerekçesi sayfada birebir geçen bir alıntıya dayanmak zorundadır. Yalnız firmanın kendi sitesinde yayımladığı kurumsal adresler (info@ gibi) saklanır. ${sales?'Bu listeden yalnız bir ekip üyesinin metnini tek tek onayladığı satış e-postaları gider; LinkedIn ve WhatsApp mesajlarını kendiniz gönderirsiniz.':'Bu listeden kimseye ileti gönderilmez.'}`:`Only the company’s public page is read (${data.checksLeft} checks left today). AI never produces people or contact details; its reason must rest on a quote that appears word for word on the page. Only role addresses a company publishes on its own site are kept. ${sales?'Only sales emails whose texts a teammate approved one by one go out from this list; you send LinkedIn and WhatsApp messages yourself.':'Nothing is sent to anyone from this list.'}`}</p>
  </section>;
}
