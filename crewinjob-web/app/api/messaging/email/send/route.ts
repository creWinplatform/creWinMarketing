import { NextRequest, NextResponse } from 'next/server';
import { agentModule } from '@/lib/agent-bridge';
import {
  clickTrackingUrl,
  listUnsubscribeTarget,
  mailtoUnsubscribeUrl,
  openPixelTag,
  runTrackingTasks,
  safeUnsubscribeUrl,
} from '@/lib/tracking-signature';
import { publicAppUrl } from '@/lib/internal-fetch';
import { legacySuppressed, legacyUnsubscribeUrl } from '@/lib/legacy-unsubscribe';
import { companyEvidence, crewinEmailGate, type CrewinEmailGateResult } from '@/lib/crewin-iys-email';
import { iysEnabled } from '@/lib/platform/iys-types';
import { platformDatabase } from '@/lib/platform/database';
import { credentialEncryptionKey } from '@/lib/platform/credential-key';
import { crewinTag, registerCrewinTag, tagCrewinLinks } from '@/lib/platform/crewin-links';

export const dynamic = 'force-dynamic';
// Next 14 route içindeki fetch'leri (agent modülleri dahil) veri önbelleğine alabilir → bayat login token'ı; kapat.
export const fetchCache = 'force-no-store';
export const runtime = 'nodejs';

const DEFAULT_CTA_TARGET = 'https://www.crewinjob.com/account/login';
const SES_CONFIGURATION_SET = process.env.SES_CONFIGURATION_SET || '';
const EVENT_CONCURRENCY = 10; // email_sent / TrackCampaignDeliveryEvent eşzamanlı backend çağrısı üst sınırı
const UNSUBSCRIBE_RE = /\{\{UNSUBSCRIBE_URL\}\}/g;
const CTA_RE = /\{\{CTA_URL\}\}/g;

// SES bounce/complaint bildirimlerinde userId'yi geri almak için mesaj etiketi ekler.
// SES tag değerleri yalnızca [a-zA-Z0-9_-] kabul eder — userId sayısal olduğundan sorun yok.
// Configuration Set atanmamışsa (env boşsa) tag'ler SES'te izlenmez, header sessizce görmezden gelinir.
function sesHeaders(userId: number | null | undefined, campaign: string | undefined): Record<string, string> | undefined {
  if (userId == null || !SES_CONFIGURATION_SET) return undefined;
  const tags = [`userId=${userId}`];
  if (campaign) tags.push(`campaign=${campaign.replace(/[^a-zA-Z0-9_-]/g, '_')}`);
  return {
    'X-SES-CONFIGURATION-SET': SES_CONFIGURATION_SET,
    'X-SES-MESSAGE-TAGS': tags.join(', '),
  };
}

interface RecipientRef {
  email:           string;
  userId?:         number | null;
  unsubscribeUrl?: string | null; // backend'in GetSeafarersByFillBucket ile döndürdüğü opak token'lı link
  nationality?:    string | null; // İYS: TR ya da bilinmeyen uyrukta İYS onayı aranır
  country?:        string | null; // business: şirketin ülkesi; Türkiye'deki ya da bilinmeyen şirket önce İYS'ye kaydedilir
}

// İYS'nin bu gönderimdeki payı: zorunlu modda atlananlar, ölçüm modunda "zorunlu olsaydı" sayıları (lib/crewin-iys-email.ts)
const iysView = (gate: CrewinEmailGateResult) => !iysEnabled() ? undefined : ({ mode: gate.mode, skipped: gate.skipped.length, wouldSkip: gate.counts.total, reasons: gate.counts.reasons, queued: gate.counts.queued });

interface SendBody {
  mode:        'single' | 'broadcast';
  to?:         string;
  recipients?: (string | RecipientRef)[];
  subject:     string;
  html:        string; // {{UNSUBSCRIBE_URL}} ve {{CTA_URL}} placeholder'ları içerebilir
  text?:       string; // düz metin gövde — verilirse korunur (aynı placeholder'lar)
  campaign?:   string; // ör. "reactivation-zero" — açılma/tıklama event'lerinde metadata olarak taşınır
  ctaPath?:    string; // ör. "/seafarer/profile/import-document" — bucket'a özgü hedef sayfa
  // Backend unsubscribe linki olmayan alıcılar (prospect/şirket/manuel adres) için mailto ile
  // "yanıtla-çık" bağlantısı kullanılsın mı? Yalnızca kampanya yürütücüsü açar.
  allowMailtoUnsubscribe?: boolean;
  // Şirket ve prospect kitleleri (yalnız kampanya yürütücüsü): tacir muafiyeti, onay aranmaz; İYS kaydı ve ret kontrolü yapılır.
  business?: boolean;
}

// The panel's own one-click link needs a real public address; never a localhost default in production.
function unsubscribeBase(): string {
  if (!process.env.NEXT_PUBLIC_APP_URL) return '';
  const base = publicAppUrl();
  return /^https:\/\//.test(base) || process.env.NODE_ENV !== 'production' ? base : '';
}

function normalizeRecipient(r: string | RecipientRef): RecipientRef {
  return typeof r === 'string' ? { email: r, userId: null, unsubscribeUrl: null } : r;
}

// Placeholder'ları gerçek değerlerle değiştirir + sona görünmez, imzalı açılma piksel'i ekler.
function personalize(html: string, r: RecipientRef, campaign: string | undefined, ctaTarget: string, unsubscribeUrl: string | null): string {
  const withLinks = html
    .replace(UNSUBSCRIBE_RE, unsubscribeUrl || '')
    .replace(CTA_RE, clickTrackingUrl(r.userId, campaign, ctaTarget));
  return withLinks + openPixelTag(r.userId, campaign);
}

// Düz metin gövde: aynı placeholder'lar + unsubscribe linki metinde yoksa sona eklenir.
function personalizeText(text: string | undefined, r: RecipientRef, campaign: string | undefined, ctaTarget: string, unsubscribeUrl: string | null): string | undefined {
  if (!text) return undefined;
  let out = text
    .replace(UNSUBSCRIBE_RE, unsubscribeUrl || '')
    .replace(CTA_RE, clickTrackingUrl(r.userId, campaign, ctaTarget));
  if (unsubscribeUrl && !out.includes(unsubscribeUrl)) out += `\n\n--\nAbonelikten çık / Unsubscribe: ${unsubscribeUrl}`;
  return out;
}

export async function POST(request: NextRequest) {
  try {
    const body: SendBody = await request.json();
    const { mode, to, recipients, subject, campaign, ctaPath } = body;
    // ctaPath yalnızca "/" ile başlayan yol olabilir ("@evil.com" gibi host enjeksiyonunu engeller)
    const rawCtaTarget = typeof ctaPath === 'string' && /^\/(?!\/)/.test(ctaPath) ? `https://www.crewinjob.com${ctaPath}` : DEFAULT_CTA_TARGET;

    if (!subject || !body.html) {
      return NextResponse.json({ error: '"subject" ve "html" zorunludur.' }, { status: 400 });
    }
    // crewinjob.com linkleri (CTA dahil) rz_ etiketini taşır: kampanya kimliği varsa kampanyanın, yoksa bu e-postanın
    // (konu satırından). Kampanya yürütücüsünün zaten etiketlediği linklere dokunulmaz.
    const tag = crewinTag(campaign ? 'campaign' : 'email', campaign || subject);
    const cta = tagCrewinLinks(rawCtaTarget, tag, 'email', 'email'), tagHtml = tagCrewinLinks(body.html, tag, 'email', 'email', true), tagText = tagCrewinLinks(body.text || '', tag, 'email', 'email');
    const ctaTarget = cta.text, html = tagHtml.text, text = body.text ? tagText.text : body.text;
    const remember = () => { if (cta.tagged + tagHtml.tagged + tagText.tagged) { void registerCrewinTag(tag, campaign ? 'campaign' : 'email', subject).catch(err => console.warn('[link-tags] kayıt yazılamadı:', err)); } };

    const send = agentModule('modules/messaging-send.js');
    const api  = agentModule('modules/api.js');
    const needsUnsubscribe = /\{\{UNSUBSCRIBE_URL\}\}/.test(`${html}${text || ''}`);
    const fallbackUnsubscribe = body.allowMailtoUnsubscribe === true ? mailtoUnsubscribeUrl() : null;
    // Backend link first; prospects, companies and manual addresses get the panel's own one-click link.
    const base = unsubscribeBase();
    const unsubscribeFor = (r: RecipientRef) => safeUnsubscribeUrl(r.unsubscribeUrl) || (base ? legacyUnsubscribeUrl(r.email, base) : null) || fallbackUnsubscribe;

    if (mode === 'single') {
      if (!to) {
        return NextResponse.json({ error: '"to" zorunludur.' }, { status: 400 });
      }
      const ref: RecipientRef = { email: to };
      if ((await legacySuppressed([to])).size) {
        return NextResponse.json({ error: 'Bu adres abonelikten çıktı; pazarlama e-postası gönderilmez.' }, { status: 409 });
      }
      const gate = await crewinEmailGate(platformDatabase(), credentialEncryptionKey(), [{ email: to, business: body.business === true }]);
      if (gate.block) return NextResponse.json({ error: gate.block }, { status: 409 });
      if (gate.skipped.length) return NextResponse.json({ error: 'İYS bu adrese ticari e-posta gönderimine izin vermiyor; gönderilmedi.', iys: iysView(gate) }, { status: 409 });
      const unsubscribeUrl = unsubscribeFor(ref);
      if (needsUnsubscribe && !unsubscribeUrl) {
        return NextResponse.json({ error: 'Unsubscribe bağlantısı olmayan alıcılar için marketing e-postası gönderilemez.' }, { status: 400 });
      }
      const result = await send.sendEmail(
        to, subject,
        personalize(html, ref, campaign, ctaTarget, unsubscribeUrl),
        personalizeText(text, ref, campaign, ctaTarget, unsubscribeUrl),
        undefined,
        listUnsubscribeTarget(unsubscribeUrl),
      );
      remember();
      return NextResponse.json({ ...result, iys: iysView(gate) });
    }

    if (mode === 'broadcast') {
      if (!recipients || recipients.length === 0) {
        return NextResponse.json({ error: '"recipients" zorunludur.' }, { status: 400 });
      }
      if (recipients.length > 500) {
        return NextResponse.json({ error: 'İstek başına en fazla 500 alıcı.' }, { status: 400 });
      }

      const all = recipients.map(normalizeRecipient);
      // Addresses that unsubscribed through the panel's own link are skipped, whatever the list says.
      const suppressed = await legacySuppressed(all.map(r => r.email));
      const unsuppressed = all.filter(r => !suppressed.has(r.email.trim().toLowerCase()));
      // İYS: zorunlu modda onaysız alıcı atlanır; ölçüm modunda herkese gider ve "zorunlu olsaydı" sayısı döner.
      // Şirketler iki modda da aynı: Türkiye'dekiler ilk e-postadan önce kaydedilir, ret verene gitmez. Kayıt yapıldığı için en son denetlenir.
      if (needsUnsubscribe && unsuppressed.some(recipient => !unsubscribeFor(recipient))) {
        return NextResponse.json({ error: 'Unsubscribe bağlantısı olmayan alıcılar için marketing e-postası gönderilemez.' }, { status: 400 });
      }
      const gate = await crewinEmailGate(platformDatabase(), credentialEncryptionKey(), unsuppressed.map(r => ({ email: r.email, nationality: r.nationality, country: r.country, business: body.business === true })),
        undefined, { evidence: companyEvidence(campaign) });
      if (gate.block) return NextResponse.json({ error: gate.block }, { status: 409 });
      const refs = unsuppressed.filter(r => gate.allowed.has(r.email.trim().toLowerCase()));
      if (!refs.length) return NextResponse.json({ sent: 0, failed: 0, errors: [], results: [], suppressed: suppressed.size, iys: iysView(gate) });
      const items = refs.map(r => {
        const unsubscribeUrl = unsubscribeFor(r);
        return {
          to:             r.email,
          html:           personalize(html, r, campaign, ctaTarget, unsubscribeUrl),
          text:           personalizeText(text, r, campaign, ctaTarget, unsubscribeUrl),
          headers:        sesHeaders(r.userId, campaign),
          unsubscribeUrl: listUnsubscribeTarget(unsubscribeUrl),
        };
      });

      const result = await send.broadcastPersonalizedEmail(items, subject);
      remember();

      // email_sent event'i — best-effort, gönderim sonucunu bloklamaz; en fazla EVENT_CONCURRENCY eşzamanlı çağrı
      const withUserId = refs.filter(r => r.userId != null);
      if (withUserId.length > 0) {
        const sendResults = Array.isArray(result.results) ? result.results as Array<{ to?: string; success?: boolean; messageId?: string }> : [];
        const resultByEmail = new Map(sendResults.map(item => [String(item.to || '').toLowerCase(), item]));
        const tasks = withUserId.flatMap(r => {
          const sendResult = resultByEmail.get(r.email.toLowerCase());
          if (sendResult && !sendResult.success) return [];
          const calls: Array<() => Promise<unknown>> = [
            () => api.trackActivationEvent('email_sent', r.userId, { subject, campaign }, 'marketing-panel'),
          ];
          if (campaign) calls.push(() => api.growthAnalyticsPost('TrackCampaignDeliveryEvent', {
            userId: r.userId,
            campaignId: campaign,
            channel: 'email',
            eventType: 'sent',
            providerMessageId: sendResult?.messageId,
            recipientAddress: r.email,
            occurredAt: new Date().toISOString(),
          }));
          return calls;
        });
        void runTrackingTasks(tasks, EVENT_CONCURRENCY);
      }

      return NextResponse.json({ ...result, suppressed: suppressed.size, iys: iysView(gate) });
    }

    return NextResponse.json({ error: `Geçersiz mod: ${mode}` }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Bilinmeyen hata';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
