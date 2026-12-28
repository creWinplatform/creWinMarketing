'use client';
import { useEffect, useState } from 'react';
import { CalendarClock, Check, Loader2, X } from 'lucide-react';
import type { WelcomeBooking } from '@/lib/platform/operator-types';
import Msg from '@/components/Msg';

// Operator console: which booking page the “Book a meeting” button on Ryzevo's public pages opens.
export default function OperatorWelcomeBooking({ tr }: { tr: boolean }) {
  const t = (a: string, b: string) => tr ? a : b;
  const [data, setData] = useState<WelcomeBooking | null>(null), [link, setLink] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { fetch('/api/platform/operator?view=welcome-booking', { cache: 'no-store' }).then(response => response.ok ? response.json() : null).then(setData).catch(() => setData(null)); }, []);
  const save = async (value: string) => {
    if (busy) return; setBusy(true); setError('');
    try {
      const response = await fetch('/api/platform/operator', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'welcome-booking', link: value }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      setData(result); setLink('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('İşlem tamamlanamadı.', 'Request failed.')); } finally { setBusy(false); }
  };
  if (!data) return null;
  const booking = data.booking;
  return <section className="plan-section operator-welcome-booking" aria-labelledby="operator-welcome-title">
    <div className="plan-section-heading"><h3 id="operator-welcome-title"><CalendarClock size={16} aria-hidden="true" /> {t('Tanıtım sayfasındaki görüşme düğmesi', 'The meeting button on the public page')}</h3>
      <p className="coach-muted">{t('Daveti olmayan ziyaretçiler size “Görüşme ayarla” düğmesiyle ulaşır. Kendi projenizde B2B adaylar → Satış ayarları → “Randevu sayfası”nı açın, bağlantısını kopyalayıp buraya yapıştırın. Alınan randevular o projenin takvimine düşer; randevu sayfası kapanınca düğme de kaybolur.', 'Visitors without an invitation reach you with the “Book a meeting” button. In your own project, turn on B2B prospects → Sales settings → “Booking page”, copy its link and paste it here. Bookings appear on that project’s calendar; when the booking page is off, the button goes too.')}</p></div>
    <p role="status" className="operator-summary"><span className={`operator-state ${booking?.open ? 'ready' : booking ? 'warning' : 'off'}`}>{booking?.open ? t('Düğme görünüyor', 'Button shown') : t('Düğme görünmüyor', 'Button hidden')}</span>
      {booking && <span>{booking.open ? t(`“${booking.project}” projesinin randevu sayfasına gidiyor.`, `It opens the booking page of the project “${booking.project}”.`) : t(`“${booking.project}” projesinin randevu sayfası kapalı. Sayfa açılınca düğme yeniden görünür.`, `The booking page of the project “${booking.project}” is off. The button comes back when it is on.`)}</span>}</p>
    {error && <p className="studio-error" role="alert"><Msg text={error} /></p>}
    <form className="prospect-form" onSubmit={event => { event.preventDefault(); void save(link); }}>
      <label>{t('Randevu sayfası bağlantısı', 'Booking page link')}<input required maxLength={300} autoComplete="off" spellCheck={false} placeholder="https://ryzevo.com/randevu#k=…" value={link} onChange={event => setLink(event.target.value)} /></label>
      <div className="coach-action-buttons"><button type="submit" className="studio-secondary" disabled={busy || !link.trim()}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}{t('Kaydet', 'Save')}</button>
        {booking && <button type="button" className="studio-text-button" disabled={busy} onClick={() => void save('')}><X size={14} />{t('Düğmeyi kaldır', 'Remove the button')}</button>}</div>
    </form>
  </section>;
}
