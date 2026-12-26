'use client';
import { useState, type ChangeEvent } from 'react';
import { ArrowUpRight, Download, FileUp, Link2, Loader2, Undo2 } from 'lucide-react';
import Msg from '@/components/Msg';
import { localeTag } from '@/lib/i18n/shared';
import { HOME_COUNTRY, RESULT_STAGES, RESULTS_LIMITS, type CompanyAway, type CompanyInBoth, type HandoverFile, type HandoverFileKind, type HandoverSnapshot, type ResultsSummary, type ResultStage } from '@/lib/platform/prospect-handover-types';

export type HandoverPost = <T>(key: string, body: Record<string, unknown>, message?: string) => Promise<T | null>;
const abroad = (code: string | null) => code !== null && code !== HOME_COUNTRY;
// A bare date (2026-12-20) is a day, not a moment: it reads the same in every time zone.
const dayOf = (value: string, tr: boolean) => new Date(value).toLocaleDateString(localeTag(tr ? 'tr' : 'en'), { day: 'numeric', month: 'short', year: 'numeric', ...(value.length === 10 ? { timeZone: 'UTC' } : {}) });

// Sales settings: whether this project uses PortFifty as well. Ryzevo is complete without it, so nothing about PortFifty
// shows anywhere until the team turns this on.
export function PortfiftySetting({ tr, data, busy, post }: { tr: boolean; data: HandoverSnapshot; busy: string; post: HandoverPost }) {
  const t = (a: string, b: string) => tr ? a : b;
  if (!data.offered) return null;
  return <details className="studio-band sales-setup handover" open={data.connected}>
    <summary><Link2 size={15} aria-hidden="true" /><strong>{t('PortFifty ile birlikte kullan', 'Use with PortFifty')}</strong><span className="coach-muted">{t('isteğe bağlı', 'optional')}</span>{data.connected && <span className="sales-badge is-ok">{t('Açık', 'On')}</span>}</summary>
    <div className="sales-setup-body">
      <p className="coach-muted">{t('Firma bulmak ve onlara satış yapmak için PortFifty gerekmez. PortFifty’yi de kullanıyorsanız burayı açın: onaylı firmaları oraya aktarır, oradaki sonuçları firmaların kartında görürsünüz. Bir firmaya aynı anda tek üründen yazılır.', 'You don’t need PortFifty to find companies and sell to them. If you use PortFifty as well, turn this on: you can hand approved companies over and see how they got on there on their cards. A company hears from one of the two products at a time.')}</p>
      <label className="design-toggle handover-switch"><input type="checkbox" checked={data.connected} disabled={Boolean(busy)} onChange={event => void post('connect', { action: 'connect', on: event.target.checked }, event.target.checked ? t('PortFifty bölümü açıldı: Firmalar → Onaylı listesinin üstünde.', 'The PortFifty section is on: above the Companies → Approved list.') : t('PortFifty bölümü kapatıldı.', 'The PortFifty section is off.'))} /><span>{t('Bu projede PortFifty de kullanıyoruz', 'We use PortFifty in this project as well')}</span></label>
      {data.connected && <p className="coach-muted">{t('Kapatırsanız PortFifty’deki firmalar işaretli kalır ve Ryzevo onlara yazmaz; istediğinizi kartından geri alabilirsiniz.', 'If you turn it off, the companies in PortFifty stay marked and Ryzevo doesn’t write to them; you can take any of them back on its card.')}</p>}
    </div>
  </details>;
}

// What the last results file said about the companies on this list.
function Results({ tr, data }: { tr: boolean; data: ResultsSummary }) {
  const t = (a: string, b: string) => tr ? a : b, idx = tr ? 0 : 1, rest = data.companies - data.matched;
  const names = (why: CompanyInBoth['why']) => data.both.filter(item => item.why === why).map(item => `${item.company} (${RESULT_STAGES[item.stage][idx]})`).join(', '), started = names('started'), takenBack = names('taken_back');
  return <div className="handover-results">
    <p><strong>{t(`Son dosya (${dayOf(data.at, tr)}):`, `Last file (${dayOf(data.at, tr)}):`)}</strong> {t(`${data.companies} firma var, ${data.matched} tanesi listenizde.`, `${data.companies} companies, ${data.matched} of them on your list.`)}</p>
    {data.matched > 0 && <ul className="handover-stages" aria-label={t('Listenizdeki firmaların PortFifty’deki aşaması', 'Stage in PortFifty of the companies on your list')}>{(Object.keys(RESULT_STAGES) as ResultStage[]).filter(stage => data.stages[stage]).map(stage => <li key={stage}>{RESULT_STAGES[stage][idx]} <strong>{data.stages[stage]}</strong></li>)}</ul>}
    {data.both.length > 0 && <div className="handover-both"><p><strong>{t(`İki üründe de var (${data.both.length})`, `In both products (${data.both.length})`)}</strong></p>
      {started && <p>{t('Ryzevo’da satışı başladığı için işaretlenmedi: ', 'Not marked, because the sale began in Ryzevo: ')}{started}.</p>}
      {takenBack && <p>{t('Ryzevo’ya geri aldınız, PortFifty’de hâlâ kayıtlı: ', 'You took these back to Ryzevo; PortFifty still has them: ')}{takenBack}.</p>}
      <p>{t('Bu firmalara iki yerden yazılabilir. Hangi üründen yazılacağına karar verin, öbüründeki kaydı kapatın.', 'These companies could hear from you twice. Decide which product writes to them and close the record in the other one.')}</p></div>}
    {data.doNotContact > 0 && <p className="coach-muted">{t(`${data.doNotContact} firmaya bir daha yazılmaması istendi; Ryzevo da onlara yazmaz.`, `${data.doNotContact} asked not to be contacted again; Ryzevo doesn’t write to them either.`)}</p>}
    {rest > 0 && <p className="coach-muted">{t(`Listenizde olmayan ${rest} firma da hatırlanır: bir arama veya yüklediğiniz bir liste onları getirirse “PortFifty’de” görünürler.`, `Companies not on your list are remembered too (${rest}): if a search or a list you upload brings one in, it shows as “In PortFifty”.`)}</p>}
    {data.noSite > 0 && <p className="coach-muted">{t(`${data.noSite} satırda firmanın sitesi yok; bunlar eşleştirilemedi.`, `${data.noSite} without a company website could not be matched.`)}</p>}
  </div>;
}

// Approved companies go on to PortFifty: the team picks the countries, hands the companies over and downloads the two
// files PortFifty imports. From then on Ryzevo writes to none of them. PortFifty's results file comes back here.
export function HandoverPanel({ tr, data, busy, error, post }: { tr: boolean; data: HandoverSnapshot; busy: string; error: string; post: HandoverPost }) {
  const t = (a: string, b: string) => tr ? a : b, names = new Intl.DisplayNames([tr ? 'tr' : 'en'], { type: 'region' });
  const waiting = data.ready.filter(group => abroad(group.code)).reduce((sum, group) => sum + group.companies.length, 0);
  // Countries abroad come ticked; Türkiye and companies without a country go only when the team ticks them. Open while
  // companies wait, and for an hour after a handover: its files are still to be downloaded.
  const [changed, setChanged] = useState<Record<string, boolean>>({}), [open, setOpen] = useState(waiting > 0 || !data.results && !data.ready.length || data.batches.some(batch => Date.now() - Date.parse(batch.at) < 3_600_000));
  const ticked = (code: string | null) => changed[code || ''] ?? abroad(code);
  const ids = data.ready.filter(group => ticked(group.code)).flatMap(group => group.companies.map(item => item.id));
  const held = [
    data.held.started && t(`${data.held.started} firmayla temas Ryzevo’da başladı veya planlandı`, `${data.held.started} already contacted or planned in Ryzevo`),
    data.held.suppressed && t(`${data.held.suppressed} firma bir daha yazılmamasını istedi`, `${data.held.suppressed} asked not to be contacted again`),
    data.held.no_site && t(`${data.held.no_site} firmanın web sitesi yok`, `${data.held.no_site} without a website`),
  ].filter(Boolean);
  // refused: why a file was not taken in is also said next to its button; the page says it at the top, out of sight from here.
  const [tooBig, setTooBig] = useState(false), [refused, setRefused] = useState(false);
  if (!data.canHandOver) return null;
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
    setRefused(false); setTooBig(file.size > RESULTS_LIMITS.bytes); if (file.size > RESULTS_LIMITS.bytes) return;
    const taken = await post('results', { action: 'results', csv: await file.text() }, t('PortFifty sonuçları yüklendi. Özeti aşağıda.', 'PortFifty’s results are in. The summary is below.'));
    setRefused(!taken);
  };
  const download = async (batch: string, kind: HandoverFileKind) => {
    const file = await post<HandoverFile>(`file-${batch}-${kind}`, { action: 'file', batch, kind, lang: tr ? 'tr' : 'en' }); if (!file) return;
    const url = URL.createObjectURL(new Blob([file.csv], { type: 'text/csv;charset=utf-8' })), link = document.createElement('a');
    link.href = url; link.download = file.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  // Once nothing abroad is waiting, the files are the next step and come first.
  const files = data.batches.length > 0 && <section><h3>{t('Dosyalar', 'Files')}</h3>
    <p className="coach-muted">{t('PortFifty’de “İçe aktar” sayfasını açın: önce şirketler, sonra kişiler dosyasını yükleyin. Aynı dosyayı ikinci kez yüklemeyin; yalnız telefonu olan kişiler çift kaydedilir.', 'Open “Import” in PortFifty: upload the companies file first, then the contacts file. Don’t upload the same file twice; contacts with only a phone number would be added again.')}</p>
    <p className="coach-muted">{t('Dosyalarda e-posta izni yoktur. PortFifty’de o ülkeye kural eklenmeden bu kişilere e-posta gönderilemez: Ayarlar → Erişim → Ülke kuralları.', 'The files carry no email consent. Until the country has a rule in PortFifty, these contacts can’t be emailed: Settings → Outreach → Country rules.')}</p>
    <ul className="handover-files">{data.batches.map(batch => <li key={batch.id}><span>{dayOf(batch.at, tr)}</span>
      <button type="button" className="studio-secondary" disabled={Boolean(busy)} onClick={() => void download(batch.id, 'companies')}><Download size={14} aria-hidden="true" />{t(`1. Şirketler (${batch.companies})`, `1. Companies (${batch.companies})`)}</button>
      {batch.contacts ? <button type="button" className="studio-secondary" disabled={Boolean(busy)} onClick={() => void download(batch.id, 'contacts')}><Download size={14} aria-hidden="true" />{t(`2. Kişiler (${batch.contacts})`, `2. Contacts (${batch.contacts})`)}</button>
        : <span className="coach-muted">{t('Bu firmalarda kurumsal adres veya telefon bulunamadı.', 'No role address or phone number was found for these companies.')}</span>}</li>)}</ul>
  </section>;
  return <details className="studio-band sales-setup handover" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ArrowUpRight size={15} aria-hidden="true" /><strong>{t('PortFifty’ye aktar', 'Hand over to PortFifty')}</strong><span className="coach-muted">{t('ve sonuçlarını yükle', 'and upload its results')}</span>
      {waiting > 0 && <span className="sales-badge is-ok">{t(`${waiting} firma hazır`, `${waiting} ready`)}</span>}</summary>
    <div className="sales-setup-body">
      <p className="coach-muted">{t('PortFifty ayrı bir satış ürünüdür; orada hesabınız olmalı. Aktardığınız firmalar için PortFifty’nin okuyacağı iki dosya hazırlanır; Ryzevo o firmalara artık yazmaz.', 'PortFifty is a separate sales product; you need an account there. Two files that PortFifty can read are prepared for the companies you hand over; Ryzevo no longer writes to them.')}</p>
      {waiting === 0 && files}
      {data.ready.length > 0 && <><fieldset className="handover-countries" disabled={Boolean(busy)}><legend>{t('Hangi firmalar gitsin?', 'Which companies should go?')}</legend>
        {data.ready.map(group => <label key={group.code || 'none'} className="design-toggle"><input type="checkbox" checked={ticked(group.code)} onChange={event => setChanged(current => ({ ...current, [group.code || '']: event.target.checked }))} />
          <span><strong>{group.code ? names.of(group.code) : t('Ülkesi yazılmamış veya tanınmamış', 'No country, or not recognised')} ({group.companies.length})</strong> <span className="coach-muted">{group.companies.map(item => item.company).join(', ')}</span>
            {group.code === HOME_COUNTRY && <small className="coach-muted">{t('Türkiye işaretli gelmez: Ryzevo bu firmalara İYS ret kontrolüyle yazar.', 'Türkiye is not ticked: Ryzevo checks İYS rejections before it writes to these companies.')}</small>}
            {!group.code && <small className="coach-muted">{t('PortFifty e-postanın dilini ülkeye göre seçer. Ülkeyi firmanın kartında “Düzenle” ile yazın.', 'PortFifty picks the email’s language by country. Write the country with “Edit” on the company’s card.')}</small>}</span></label>)}
      </fieldset>
      <div className="coach-action-buttons"><button type="button" className="studio-primary" disabled={Boolean(busy) || !ids.length} onClick={() => void post('hand-over', { action: 'hand-over', ids }, t(`${ids.length} firma aktarıldı. Şimdi iki dosyayı indirip PortFifty’ye yükleyin.`, `Handed over: ${ids.length}. Now download the two files and upload them to PortFifty.`))}><ArrowUpRight size={15} aria-hidden="true" />{t(`Seçilenleri aktar (${ids.length})`, `Hand over the selected (${ids.length})`)}</button></div></>}
      {held.length > 0 && <p className="coach-muted">{t('Burada kalanlar: ', 'These stay here: ')}{held.join(' · ')}.</p>}
      {waiting > 0 && files}
      <section><h3>{t('PortFifty sonuçları', 'PortFifty’s results')}</h3>
        <p className="coach-muted">{t('PortFifty’den indirdiğiniz sonuç dosyasını yükleyin: firmaların oradaki aşaması kartlarında görünür ve Ryzevo, PortFifty’de kayıtlı firmalara yazmaz. Yeni dosya eskisinin yerine geçer; hep en son indirdiğinizi yükleyin.', 'Upload the results file you downloaded from PortFifty: each company’s stage there shows on its card, and Ryzevo doesn’t write to companies PortFifty has. A new file replaces the last one; always upload the latest.')}</p>
        <div className="network-import"><label className="studio-secondary network-file" aria-disabled={Boolean(busy)}>{busy === 'results' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <FileUp size={14} aria-hidden="true" />}{busy === 'results' ? t('Yükleniyor…', 'Uploading…') : t('PortFifty sonuçlarını yükle', 'Upload PortFifty’s results')}<input type="file" accept=".csv,text/csv" disabled={Boolean(busy)} onChange={event => void upload(event)} /></label></div>
        {tooBig && <p className="studio-error" role="alert">{t('Dosya çok büyük (en çok 2 MB).', 'The file is too big (2 MB at most).')}</p>}
        {refused && error && <p className="studio-error"><Msg text={error} /></p>}
        {data.results && <Results tr={tr} data={data.results} />}
      </section>
    </div>
  </details>;
}

// On the card of a company that is in PortFifty, in place of the sales emails.
export function HandoverNote({ tr, id, away, canTakeBack, busy, post }: { tr: boolean; id: string; away: CompanyAway; canTakeBack: boolean; busy: string; post: HandoverPost }) {
  const t = (a: string, b: string) => tr ? a : b, stage = away.stage && RESULT_STAGES[away.stage][tr ? 0 : 1], last = away.lastContact && dayOf(away.lastContact, tr);
  const reached = [stage, last && t(`son temas ${last}`, `last contact ${last}`)].filter(Boolean).join(', ');
  const question = [away.contacted ? t(`PortFifty’de bu firmayla yazışma başladı (${reached}). Geri alırsanız aynı firmaya iki yerden yazılabilir.`, `PortFifty has already been in touch with this company (${reached}). If you take it back, it could hear from you twice.`)
    : t('PortFifty’de bu firmayla yazışma başladıysa geri almayın; aynı firmaya iki yerden yazılır.', 'If PortFifty has already written to this company, don’t take it back; it would hear from you twice.'),
    away.doNotContact && t('Firma bir daha yazılmamasını istedi; geri alsanız da Ryzevo ona e-posta göndermez.', 'The company asked not to be contacted again; Ryzevo won’t email it even if you take it back.'), t('Ryzevo’ya geri alınsın mı?', 'Take it back to Ryzevo?')].filter(Boolean).join(' ');
  return <div className="sales-block"><p>{away.sent ? t(`PortFifty’ye aktarıldı (${dayOf(away.at, tr)}). Satış orada yürür; Ryzevo bu firmaya yazmaz.`, `Handed over to PortFifty (${dayOf(away.at, tr)}). The sale goes on there; Ryzevo doesn’t write to this company.`)
      : t(`PortFifty’de kayıtlı (${dayOf(away.at, tr)} tarihinde yüklenen sonuç dosyası). Satış orada yürür; Ryzevo bu firmaya yazmaz.`, `PortFifty has this company (results file uploaded on ${dayOf(away.at, tr)}). The sale goes on there; Ryzevo doesn’t write to it.`)}</p>
    {stage && <p>{t('PortFifty’deki aşaması: ', 'Stage in PortFifty: ')}<strong>{stage}</strong>{last ? ` · ${t('son temas', 'last contact')} ${last}` : !away.contacted && ` · ${t('henüz temas kurulmadı', 'not contacted yet')}`}</p>}
    {away.doNotContact && <p>{t('Bu firma bir daha yazılmamasını istedi.', 'This company asked not to be contacted again.')}</p>}
    {canTakeBack && <div className="coach-action-buttons"><button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={() => {
      if (window.confirm(question))
        void post(`take-back-${id}`, { action: 'take-back', id }, t('Firma Ryzevo’ya geri alındı. PortFifty’deki kaydını da orada arşivleyin.', 'The company is back in Ryzevo. Archive its record in PortFifty as well.'));
    }}><Undo2 size={14} aria-hidden="true" />{t('Ryzevo’ya geri al', 'Take back to Ryzevo')}</button></div>}
  </div>;
}
