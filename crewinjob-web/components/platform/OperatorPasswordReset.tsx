'use client';
import { useState, type FormEvent } from 'react';
import { Check, Copy, KeyRound, Loader2 } from 'lucide-react';
import Msg from '@/components/Msg';

// Operator console: a user who forgot the password and has no email recovery gets a one-time temporary password.
// It is shown only here, once; the user's open sessions end and they change it in Account settings after signing in.
export default function OperatorPasswordReset({ tr }: { tr: boolean }) {
  const t = (a: string, b: string) => tr ? a : b;
  const [identifier, setIdentifier] = useState(''), [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [result, setResult] = useState<{ username: string; temporaryPassword: string } | null>(null), [copied, setCopied] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (busy) return; setBusy(true); setError(''); setResult(null); setCopied(false);
    try {
      const response = await fetch('/api/platform/operator', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reset-password', identifier }) });
      const value = await response.json(); if (!response.ok) throw new Error(value.error);
      setResult(value); setIdentifier(''); setConfirm(false);
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('İşlem tamamlanamadı.', 'Request failed.')); } finally { setBusy(false); }
  };
  const copy = async () => { if (!result) return; try { await navigator.clipboard.writeText(result.temporaryPassword); setCopied(true); } catch { setCopied(false); } };
  return <section className="plan-section operator-password" aria-labelledby="operator-password-title">
    <div className="plan-section-heading"><h3 id="operator-password-title"><KeyRound size={16} aria-hidden="true" /> {t('Kullanıcı şifresini sıfırla', 'Reset a user’s password')}</h3>
      <p className="coach-muted">{t('Şifresini unutan ve e-postayla kurtaramayan bir kullanıcıya tek seferlik geçici şifre verir. Kullanıcının açık oturumları kapanır; girişten sonra Hesap ayarlarından kendi şifresini belirlemeli.', 'Gives a one-time temporary password to a user who forgot theirs and cannot recover by email. Their open sessions end; after signing in they should set their own password in Account settings.')}</p></div>
    {error && <p className="studio-error" role="alert"><Msg text={error} /></p>}
    <form className="prospect-form" onSubmit={event => void submit(event)}>
      <label>{t('Kullanıcı adı veya e-posta', 'Username or email')}<input required minLength={2} maxLength={254} autoComplete="off" value={identifier} onChange={event => setIdentifier(event.target.value)} /></label>
      <label className="design-toggle"><input type="checkbox" checked={confirm} onChange={event => setConfirm(event.target.checked)} />{t('Kişinin bu hesabın sahibi olduğunu doğruladım.', 'I verified this person owns the account.')}</label>
      <div className="coach-action-buttons"><button type="submit" className="studio-secondary" disabled={busy || !confirm || identifier.trim().length < 2}>{busy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}{t('Geçici şifre oluştur', 'Create a temporary password')}</button></div>
    </form>
    {result && <div className="sales-approve" role="status">
      <p>{t(`${result.username} için geçici şifre (yalnız bir kez gösterilir):`, `Temporary password for ${result.username} (shown only once):`)}</p>
      <div className="prospect-link-box"><input readOnly value={result.temporaryPassword} aria-label={t('Geçici şifre', 'Temporary password')} onFocus={event => event.target.select()} />
        <button type="button" className="studio-secondary" onClick={() => void copy()}>{copied ? <Check size={14} /> : <Copy size={14} />}{t('Kopyala', 'Copy')}</button></div>
      <p className="coach-muted">{t('Şifreyi kullanıcıya güvenli bir yoldan iletin; sayfadan ayrılınca bir daha görünmez.', 'Pass it to the user safely; it is not shown again once you leave the page.')}</p>
    </div>}
  </section>;
}
