'use client';
import { useState } from 'react';
import { ArrowUpRight, Download, Undo2 } from 'lucide-react';
import { localeTag } from '@/lib/i18n/shared';
import { HOME_COUNTRY, type HandoverFile, type HandoverFileKind, type HandoverSnapshot } from '@/lib/platform/prospect-handover-types';

export type HandoverPost = <T>(key: string, body: Record<string, unknown>, message?: string) => Promise<T | null>;
const abroad = (code: string | null) => code !== null && code !== HOME_COUNTRY;
const dayOf = (value: string, tr: boolean) => new Date(value).toLocaleDateString(localeTag(tr ? 'tr' : 'en'), { day: 'numeric', month: 'short', year: 'numeric' });

// Approved companies abroad go on to PortFifty: the team picks the countries, hands the companies over and downloads the
// two files PortFifty imports. From then on Ryzevo writes to none of them.
export function HandoverPanel({ tr, data, busy, post }: { tr: boolean; data: HandoverSnapshot; busy: string; post: HandoverPost }) {
  const t = (a: string, b: string) => tr ? a : b, names = new Intl.DisplayNames([tr ? 'tr' : 'en'], { type: 'region' });
  const waiting = data.ready.filter(group => abroad(group.code)).reduce((sum, group) => sum + group.companies.length, 0);
  // Countries abroad come ticked; Türkiye and companies without a country go only when the team ticks them. Open while
  // companies wait, and for an hour after a handover: its files are still to be downloaded.
  const [changed, setChanged] = useState<Record<string, boolean>>({}), [open, setOpen] = useState(waiting > 0 || data.batches.some(batch => Date.now() - Date.parse(batch.at) < 3_600_000));
  const ticked = (code: string | null) => changed[code || ''] ?? abroad(code);
  const ids = data.ready.filter(group => ticked(group.code)).flatMap(group => group.companies.map(item => item.id));
  const held = [
    data.held.started && t(`${data.held.started} firmayla temas Ryzevo’da başladı veya planlandı`, `${data.held.started} already contacted or planned in Ryzevo`),
    data.held.suppressed && t(`${data.held.suppressed} firma bir daha yazılmamasını istedi`, `${data.held.suppressed} asked not to be contacted again`),
    data.held.no_site && t(`${data.held.no_site} firmanın web sitesi yok`, `${data.held.no_site} without a website`),
  ].filter(Boolean);
  if (!data.canHandOver || !data.ready.length && !data.batches.length && !held.length) return null;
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
    <summary><ArrowUpRight size={15} aria-hidden="true" /><strong>{t('PortFifty’ye aktar', 'Hand over to PortFifty')}</strong><span className="coach-muted">{t('yurt dışı satış', 'sales abroad')}</span>
      {waiting > 0 && <span className="sales-badge is-ok">{t(`${waiting} firma hazır`, `${waiting} ready`)}</span>}</summary>
    <div className="sales-setup-body">
      <p className="coach-muted">{t('PortFifty, yurt dışındaki firmalara satış için ayrı bir üründür; orada hesabınız olmalı. Aktardığınız firmalar için PortFifty’nin okuyacağı iki dosya hazırlanır; Ryzevo o firmalara artık yazmaz.', 'PortFifty is a separate product for selling to companies abroad; you need an account there. Two files that PortFifty can read are prepared for the companies you hand over; Ryzevo no longer writes to them.')}</p>
      {waiting === 0 && files}
      {data.ready.length > 0 && <><fieldset className="handover-countries" disabled={Boolean(busy)}><legend>{t('Hangi firmalar gitsin?', 'Which companies should go?')}</legend>
        {data.ready.map(group => <label key={group.code || 'none'} className="design-toggle"><input type="checkbox" checked={ticked(group.code)} onChange={event => setChanged(current => ({ ...current, [group.code || '']: event.target.checked }))} />
          <span><strong>{group.code ? names.of(group.code) : t('Ülkesi yazılmamış veya tanınmamış', 'No country, or not recognised')} ({group.companies.length})</strong> <span className="coach-muted">{group.companies.map(item => item.company).join(', ')}</span>
            {group.code === HOME_COUNTRY && <small className="coach-muted">{t('Türkiye işaretli gelmez: İYS ret kontrolü yalnız Ryzevo’da var.', 'Türkiye is not ticked: only Ryzevo checks İYS rejections.')}</small>}
            {!group.code && <small className="coach-muted">{t('PortFifty e-postanın dilini ülkeye göre seçer. Ülkeyi firmanın kartında “Düzenle” ile yazın.', 'PortFifty picks the email’s language by country. Write the country with “Edit” on the company’s card.')}</small>}</span></label>)}
      </fieldset>
      <div className="coach-action-buttons"><button type="button" className="studio-primary" disabled={Boolean(busy) || !ids.length} onClick={() => void post('hand-over', { action: 'hand-over', ids }, t(`${ids.length} firma aktarıldı. Şimdi iki dosyayı indirip PortFifty’ye yükleyin.`, `Handed over: ${ids.length}. Now download the two files and upload them to PortFifty.`))}><ArrowUpRight size={15} aria-hidden="true" />{t(`Seçilenleri aktar (${ids.length})`, `Hand over the selected (${ids.length})`)}</button></div></>}
      {held.length > 0 && <p className="coach-muted">{t('Burada kalanlar: ', 'These stay here: ')}{held.join(' · ')}.</p>}
      {waiting > 0 && files}
    </div>
  </details>;
}

// On the card of a handed-over company, in place of the sales emails.
export function HandoverNote({ tr, id, at, canTakeBack, busy, post }: { tr: boolean; id: string; at: string; canTakeBack: boolean; busy: string; post: HandoverPost }) {
  const t = (a: string, b: string) => tr ? a : b;
  return <div className="sales-block"><p>{t(`PortFifty’ye aktarıldı (${dayOf(at, tr)}). Satış orada yürür; Ryzevo bu firmaya yazmaz.`, `Handed over to PortFifty (${dayOf(at, tr)}). The sale goes on there; Ryzevo doesn’t write to this company.`)}</p>
    {canTakeBack && <div className="coach-action-buttons"><button type="button" className="studio-text-button" disabled={Boolean(busy)} onClick={() => {
      if (window.confirm(t('PortFifty’de bu firmayla yazışma başladıysa geri almayın; aynı firmaya iki yerden yazılır. Ryzevo’ya geri alınsın mı?', 'If PortFifty has already written to this company, don’t take it back; it would hear from you twice. Take it back to Ryzevo?')))
        void post(`take-back-${id}`, { action: 'take-back', id }, t('Firma Ryzevo’ya geri alındı. PortFifty’deki kaydını da orada arşivleyin.', 'The company is back in Ryzevo. Archive its record in PortFifty as well.'));
    }}><Undo2 size={14} aria-hidden="true" />{t('Ryzevo’ya geri al', 'Take back to Ryzevo')}</button></div>}
  </div>;
}
