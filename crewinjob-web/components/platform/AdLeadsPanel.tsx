'use client';
import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import { projectRequest } from '@/lib/platform/client';
import type { AdLeadState, AdLeadsView } from '@/lib/platform/ad-leads';

const STATES: Record<AdLeadState, [string, string]> = { new: ['Yeni', 'New'], contacted: ['Arandı', 'Contacted'], won: ['Müşteri oldu', 'Became a customer'], lost: ['Olmadı', 'Not a fit'] };
const FIELDS: Record<string, [string, string]> = { full_name: ['Ad soyad', 'Full name'], phone_number: ['Telefon', 'Phone'], email: ['E-posta', 'Email'], city: ['Şehir', 'City'] };
const csvCell = (value: string) => /[",;\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

// The entries of a Meta lead ad's instant form. Shown only to people who manage the project's ad connections; the
// team calls or writes to the person itself. Entries are fetched every half hour and on "Şimdi çek".
export default function AdLeadsPanel({ planId, tr }: { planId: string; tr: boolean }) {
  const t = (a: string, b: string) => tr ? a : b, idx = tr ? 0 : 1, locale = tr ? 'tr-TR' : 'en-GB';
  const [data, setData] = useState<AdLeadsView | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [confirm, setConfirm] = useState('');
  const call = useCallback(async (work: () => Promise<AdLeadsView & { added?: number }>, done?: (value: AdLeadsView & { added?: number }) => string) => {
    setBusy(true); setError(''); setNotice('');
    try { const value = await work(); setData(value); if (done) setNotice(done(value)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('Form kayıtları alınamadı.', 'Could not load the form entries.')); }
    finally { setBusy(false); }
  }, [tr]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void call(() => projectRequest<AdLeadsView>(`/api/platform/ad-leads?planId=${encodeURIComponent(planId)}`)); }, [call, planId]);
  const post = (body: Record<string, unknown>) => projectRequest<AdLeadsView & { added?: number }>('/api/platform/ad-leads', { method: 'POST', body: JSON.stringify(body) });
  // A spreadsheet of the entries, built in the browser (nothing is sent anywhere).
  const exportCsv = () => {
    if (!data?.leads.length) return;
    const names = [...new Set(data.leads.flatMap(lead => lead.answers.map(answer => answer.name)))];
    const rows = [[t('Tarih', 'Date'), t('Durum', 'State'), ...names.map(name => FIELDS[name]?.[idx] || name)], ...data.leads.map(lead => [new Date(lead.leadAt).toLocaleString(locale), STATES[lead.state][idx], ...names.map(name => lead.answers.find(answer => answer.name === name)?.value || '')])];
    const url = URL.createObjectURL(new Blob(['﻿' + rows.map(row => row.map(csvCell).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `form-kayitlari-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <section className="ads-leads" aria-busy={busy} aria-label={t('Form kayıtları', 'Form entries')}>
    <div className="plan-section-heading"><h4>{t('Form kayıtları', 'Form entries')}</h4>
      <div className="coach-action-buttons">
        <button type="button" className="studio-secondary" disabled={busy} onClick={() => void call(() => post({ action: 'sync', planId }), value => value.added ? t(`${value.added} yeni kayıt geldi.`, `${value.added} new entries.`) : t('Yeni kayıt yok.', 'No new entries.'))}><RefreshCw size={14} aria-hidden="true" />{t('Şimdi çek', 'Fetch now')}</button>
        {Boolean(data?.leads.length) && <button type="button" className="studio-text-button" onClick={exportCsv}><Download size={14} aria-hidden="true" />{t('CSV indir', 'Download CSV')}</button>}
      </div></div>
    <p className="coach-muted">{data?.syncedAt ? t(`Son çekim: ${new Date(data.syncedAt).toLocaleString(locale)}. `, `Last fetched: ${new Date(data.syncedAt).toLocaleString(locale)}. `) : ''}{t(`Kayıtlar şifreli saklanır ve ${data?.keepDays || 180} gün sonra silinir. Kişiyle siz iletişime geçersiniz; Ryzevo kimseye mesaj göndermez.`, `Entries are kept encrypted and deleted after ${data?.keepDays || 180} days. You contact the person; Ryzevo sends no messages.`)}</p>
    {error && <p role="alert" className="studio-error">{error}</p>}
    {notice && <p role="status" className="coach-muted">{notice}</p>}
    {data && (data.leads.length === 0 ? <p className="coach-muted">{t('Henüz form dolduran yok.', 'No one has filled the form yet.')}</p>
      : <ul className="ads-lead-list">{data.leads.map(lead => <li key={lead.id}>
        <div className="ads-lead-answers">{lead.answers.map(answer => <span key={answer.name}><small>{FIELDS[answer.name]?.[idx] || answer.name}</small> {answer.value}</span>)}</div>
        <div className="ads-lead-meta">
          <small className="coach-muted">{new Date(lead.leadAt).toLocaleString(locale)}</small>
          <label className="sr-only" htmlFor={`lead-state-${lead.id}`}>{t('Durum', 'State')}</label>
          <select id={`lead-state-${lead.id}`} value={lead.state} disabled={busy} onChange={event => void call(() => post({ action: 'state', id: lead.id, state: event.target.value }))}>
            {(Object.keys(STATES) as AdLeadState[]).map(state => <option key={state} value={state}>{STATES[state][idx]}</option>)}</select>
          {confirm === lead.id
            ? <><button type="button" className="studio-secondary" disabled={busy} onClick={() => { setConfirm(''); void call(() => post({ action: 'delete', id: lead.id }), () => t('Kayıt silindi.', 'Entry deleted.')); }}>{t('Evet, sil', 'Yes, delete')}</button><button type="button" className="studio-text-button" onClick={() => setConfirm('')}>{t('Vazgeç', 'Cancel')}</button></>
            : <button type="button" className="icon-button" disabled={busy} aria-label={t('Kaydı sil', 'Delete entry')} title={t('Kaydı sil (kişi silinmesini isterse)', 'Delete entry (if the person asks)')} onClick={() => setConfirm(lead.id)}><Trash2 size={14} /></button>}
        </div></li>)}</ul>)}
  </section>;
}
