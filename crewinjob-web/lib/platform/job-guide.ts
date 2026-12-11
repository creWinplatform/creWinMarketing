import type { Db } from '../db/client';
import 'server-only';
import type Database from 'better-sqlite3';
import type { LocalizedText } from './catalog';
import type { WorkspacePermission } from './access';
import type { MarketingScope } from './marketing-store';
import { MarketingStoreError } from './errors';
import { PlatformRepository } from './repository';
import { hasMessagingDuty } from './messaging-duties';
import { emailSenderReadiness } from './email-sender';
import { socialPublishingEnabled } from './linkedin-publishing';
import type { JobGuideItem, JobGuideView, JobId, JobStep } from './job-guide-types';
import { iysEnabled } from './iys-types';
import { outreachIysState } from './iys';
import { SesProvider } from './ses-provider';
import { outreachSendEnabled } from './prospect-outreach';
import { logUnexpected } from './server-log';

const l = (tr: string, en: string): LocalizedText => ({ tr, en });
const SOCIAL = "('linkedin','facebook','instagram','twitter','telegram')";
// Who does a step this member cannot do. Named by role, never by person.
const WHO: Record<string, LocalizedText> = {
  'connections.manage': l('Bu adımı proje sahibi veya yöneticisi yapar (hesap bağlama yetkisi).', 'The project owner or an admin does this step (connection rights).'),
  'members.manage': l('Bu adımı proje sahibi veya yöneticisi yapar.', 'The project owner or an admin does this step.'),
  'content.write': l('Bu adımı içerik yazma yetkisi olan bir ekip üyesi yapar.', 'A teammate with content rights does this step.'),
  'campaign.approve': l('Bu adımı onay yetkisi olan bir ekip üyesi yapar.', 'A teammate with approval rights does this step.'),
  'campaign.dispatch': l('Bu adımı yayın/gönderim yetkisi olan bir ekip üyesi yapar.', 'A teammate with publishing rights does this step.'),
  duty: l('Bu adım için mesajlaşma görevi gerekir; proje sahibi verir.', 'This step needs a messaging duty; the project owner gives it.'),
};

// Steps of each job, computed from the project's records for one member.
export async function jobGuide(db: Db, scope: MarketingScope): Promise<JobGuideView> {
  const repo = new PlatformRepository(db), args = [scope.organizationId, scope.projectId] as const;
  const workspace = await repo.workspace(scope.subject, ...args);
  if (!workspace || workspace.project.productPack !== 'standard') throw new MarketingStoreError('İş rehberi için standart proje erişimi gerekli.', 403);
  const project = workspace.project, can = async (permission: WorkspacePermission) => await repo.can(scope.subject, ...args, permission);
  const tab = (href: string) => new URL(href, 'https://ryzevo.invalid').searchParams.get('tab'), enabled = (href: string) => workspace.modules.some(module => module.id === tab(href));
  const one = async <T,>(sql: string, ...values: unknown[]) => await db.prepare(sql).get(...args, ...values) as T;
  const count = async (sql: string, ...values: unknown[]) => ((await one<{ n: number }>(sql, ...values))?.n) || 0;
  // Tables a later schema adds (84): read without breaking the job before db:upgrade.
  const optional = async (sql: string, ...values: unknown[]) => { try { return await count(sql, ...values); } catch { return 0; } };
  const step = async (id: string, label: LocalizedText, detail: LocalizedText, done: boolean, href: string, permission: WorkspacePermission | 'duty:source.read' | 'duty:publish', operator: LocalizedText | null = null): Promise<JobStep> => {
    const allowed = permission.startsWith('duty:') ? await hasMessagingDuty(db, scope.subject, ...args, permission.slice(5) as 'source.read' | 'publish') : await can(permission as WorkspacePermission);
    const reason = done ? null : !enabled(href) ? l('Bu araç projenizde açık değil; proje yöneticisine danışın.', 'This tool is not enabled in your project; ask the project administrator.') : operator || (allowed ? null : WHO[permission.startsWith('duty:') ? 'duty' : permission]);
    return { id, label, detail, state: done ? 'done' : reason ? 'blocked' : 'todo', href, canAct: allowed && enabled(href) && !operator, reason };
  };
  const jobs: Omit<JobGuideItem, 'done' | 'total' | 'nextStepId' | 'complete' | 'relevance'>[] = [];
  const add = async (id: JobId, title: LocalizedText, outcome: LocalizedText, keywords: string[], build: () => Promise<{ steps: JobStep[]; badge?: JobGuideItem['badge'] }>) => {
    try { const { steps, badge = null } = await build(); jobs.push({ id, title, outcome, keywords, steps, badge }); } catch (error) { logUnexpected(`job-guide:${id}`, error); /* a job whose records cannot be read is left out, never shown half-checked */ }
  };
  const connections = async (providers: string[]) => await count(`SELECT COUNT(*) n FROM platform_connections WHERE organization_id=? AND project_id=? AND active=1 AND provider IN (${providers.map(() => '?').join(',')})`, ...providers);
  const draft = async () => await count(`SELECT COUNT(*) n FROM platform_content_history WHERE organization_id=? AND project_id=? AND json_extract(payload,'$.platform') IN ${SOCIAL} AND COALESCE(LOWER(json_extract(payload,'$.starter')),'0') NOT IN ('1','true')`) > 0
    || await count(`SELECT COUNT(*) n FROM platform_campaigns c,json_each(c.payload,'$.channels.social') ch WHERE c.organization_id=? AND c.project_id=? AND ch.value IN ${SOCIAL}`) > 0;
  const scanned = async () => await count("SELECT COUNT(*) n FROM platform_seo_scans WHERE organization_id=? AND project_id=? AND state='completed'") > 0;
  const openFinding = async (...titles: string[]) => await count(`SELECT COUNT(*) n FROM platform_seo_findings WHERE organization_id=? AND project_id=? AND state='open' AND title IN (${titles.map(() => '?').join(',')})`, ...titles);
  const operator = (on: boolean, text: LocalizedText) => on ? null : text;
  const RYZEVO = (what: string, whatEn: string) => l(`${what} bu sunucuda kapalı; Ryzevo yöneticisi açar. Önceki adımları şimdiden yapabilirsiniz.`, `${whatEn} is off on this server; the Ryzevo operator turns it on. You can do the earlier steps now.`);

  await add('social_post', l('Sosyal medyada paylaşım yap', 'Publish on social media'), l('Bir gönderinin Instagram, Facebook, LinkedIn, X veya Telegram’da gerçekten yayınlanması.', 'A post actually published on Instagram, Facebook, LinkedIn, X or Telegram.'),
    ['instagram', 'facebook', 'linkedin', 'x', 'twitter', 'telegram', 'paylaşım', 'paylas', 'gönderi', 'post', 'yayın', 'publish', 'sosyal', 'social', 'reels', 'story', 'hikaye'], async () => {
      const ready = await count("SELECT COUNT(*) n FROM platform_connections c JOIN platform_social_accounts s ON s.connection_id=c.id JOIN platform_social_publish_checks k ON k.connection_id=c.id WHERE c.organization_id=? AND c.project_id=? AND c.active=1 AND k.expires_at>?", new Date().toISOString()) > 0 || await connections(['x']) > 0;
      // A connected account whose publishing access has not been tested needs a different step than no account at all.
      const linked = await connections(['social']) > 0;
      return { steps: [
        !ready && linked
          ? await step('connect', l('Bağlı hesabın yayın iznini test edin', 'Test the connected account’s publishing access'), l('Hesap bağlı ama yayın izni henüz doğrulanmadı. Takvim → Sosyal yayınlar’da hesabı seçip “Yayın iznini kontrol et” düğmesine basın; izin eksikse hesabı yeniden bağlayıp yayın iznini seçin.', 'The account is connected but publishing access is not verified yet. Select the account in Calendar → Social publications and press “Check publishing access”; if access is missing, reconnect and choose publishing.'), false, '/?tab=calendar&planning=social', 'connections.manage')
          : await step('connect', l('Sosyal hesabınızı bağlayın', 'Connect your social account'), l('Proje ayarları → Bağlantılar’da hesabınızı bağlayın ve yayın iznini test edin. Hesap şifreniz Ryzevo’ya girilmez; sağlayıcının kendi ekranında onay verirsiniz.', 'In Project settings → Connections, connect the account and test publishing access. You never type your password into Ryzevo; you approve on the provider’s own screen.'), ready, '/?tab=project&settings=connections', 'connections.manage'),
        await step('draft', l('Gönderiyi yazın', 'Write the post'), l('İçerik kütüphanesinde kendiniz yazın veya AI ile taslak çıkarın. Kaydetmek yayınlamak değildir.', 'Write it in the content library or draft it with AI. Saving is not publishing.'), await draft(), '/?tab=library', 'content.write'),
        await step('rehearsal', l('Gönderimsiz prova yapın', 'Do a no-send rehearsal'), l('Takvim → Sosyal yayınlar’da gönderiyi seçili hesapla deneyin; her şeyin doğru gittiğini görürsünüz ama hiçbir şey yayınlanmaz.', 'In Calendar → Social publications, try the post with the chosen account; you see that it works but nothing is published.'), await count("SELECT COUNT(*) n FROM platform_social_publications WHERE organization_id=? AND project_id=? AND mode='rehearsal' AND state='rehearsed'") > 0, '/?tab=calendar&planning=social', 'campaign.approve'),
        await step('publish', l('Yayınlayın', 'Publish'), l('Provadan sonra gerçek yayını aynı ekranda onaylayın; isterseniz bir tarih ve saate zamanlayın.', 'After the rehearsal, approve the live post on the same screen, now or at a scheduled time.'), await count("SELECT COUNT(*) n FROM platform_social_publications WHERE organization_id=? AND project_id=? AND mode='publish' AND state='accepted'") > 0, '/?tab=calendar&planning=social', 'campaign.dispatch', operator(socialPublishingEnabled(), RYZEVO('Gerçek yayın', 'Live publishing'))),
      ] };
    });

  await add('inbox', l('Mesaj ve yorumlara cevap ver', 'Answer messages and comments'), l('Müşterilerin yorum ve mesajlarını tek yerden okuyup onaylı cevaplar göndermek.', 'Reading customers’ comments and messages in one place and sending approved replies.'),
    ['mesaj', 'yorum', 'dm', 'cevap', 'yanıt', 'gelen kutusu', 'inbox', 'message', 'comment', 'reply', 'whatsapp', 'müşteri'], async () => {
      const reader = await hasMessagingDuty(db, scope.subject, ...args, 'source.read'), fresh = reader ? await count("SELECT COUNT(*) n FROM platform_social_inbox WHERE organization_id=? AND project_id=? AND state='new'") : 0;
      return { badge: fresh ? { count: fresh, label: l('yeni mesaj/yorum', 'new message(s)/comment(s)') } : null, steps: [
        await step('connect', l('Gelen kutusu hesabını bağlayın', 'Connect the inbox account'), l('Facebook Sayfanızı, Instagram hesabınızı veya WhatsApp’ı bağlayıp gelen kutusunda okumayı açın.', 'Connect your Facebook Page, Instagram account or WhatsApp and turn on reading in the inbox.'), await count('SELECT COUNT(*) n FROM platform_social_inbox_accounts WHERE organization_id=? AND project_id=?') > 0 || await count("SELECT COUNT(*) n FROM platform_whatsapp_hooks WHERE organization_id=? AND project_id=?") > 0 || await count('SELECT COUNT(*) n FROM platform_social_inbox WHERE organization_id=? AND project_id=?') > 0, '/?tab=campaigns&campaignView=inbox', 'connections.manage'),
        await step('read', l('Mesajları okuyun', 'Read the messages'), l('Gelen kutusunu açın; okuma 30 dakikada bir kendiliğinden de yapılabilir.', 'Open the inbox; reading can also run on its own every 30 minutes.'), await count('SELECT COUNT(*) n FROM platform_social_inbox WHERE organization_id=? AND project_id=?') > 0, '/?tab=campaigns&campaignView=inbox', 'duty:source.read'),
        await step('reply', l('Cevabı onaylayıp gönderin', 'Approve and send a reply'), l('Cevabı yazın veya AI önerisini düzenleyin; cevap ancak onaydan sonra gider. Mesajlarda 24 saatlik pencere kuralı vardır.', 'Write the reply or edit the AI suggestion; it goes only after approval. Messages have a 24-hour window.'), await count("SELECT COUNT(*) n FROM platform_social_inbox WHERE organization_id=? AND project_id=? AND reply_state='sent'") > 0, '/?tab=campaigns&campaignView=inbox', 'duty:publish'),
      ] };
    });

  await add('google', l('Google’da bulunun', 'Be found on Google'), l('Sitenizin arama motorları için düzgün okunması ve gerçek arama verisinin izlenmesi.', 'Your site read properly by search engines, with real search data tracked.'),
    ['google', 'seo', 'arama', 'search', 'site', 'web sitesi', 'website', 'sıralama', 'ranking', 'search console', 'blog', 'organik'], async () => {
      const open = await count("SELECT COUNT(*) n FROM platform_seo_findings WHERE organization_id=? AND project_id=? AND state='open'");
      return { badge: open ? { count: open, label: l('açık SEO bulgusu', 'open SEO finding(s)') } : null, steps: [
        await step('website', l('Web sitesi adresinizi girin', 'Enter your website'), l('Proje ayarlarında sitenizin adresini yazın; tarama bu adresi okur.', 'Enter your site address in project settings; the scan reads it.'), Boolean(project.website), '/?tab=project', 'content.write'),
        await step('scan', l('Sitenizi tarayın', 'Scan your site'), l('SEO & Blog → Site taraması’nda taramayı başlatın; sorunlar önem sırasıyla listelenir.', 'Start the scan in SEO & Blog → Site scan; issues are listed by importance.'), await scanned(), '/?tab=seo', 'content.write'),
        await step('fix', l('En önemli sorunu işe dönüştürün', 'Turn the top issue into a task'), l('Bulguyu “İş planına ekle” ile takvime koyun; geliştiriciye verilecek metin hazırdır. Ryzevo sitenizi değiştirmez.', 'Use “Add to work plan” to put a finding on the calendar; the developer text is ready. Ryzevo does not change your site.'), await scanned() && (open === 0 || await count("SELECT COUNT(*) n FROM platform_seo_findings WHERE organization_id=? AND project_id=? AND state='open' AND task_id IS NOT NULL") > 0), '/?tab=seo', 'content.write'),
        await step('search-console', l('Search Console’u bağlayın', 'Connect Search Console'), l('Gerçek arama verisi (hangi sorguyla kaç kişi geldi) buradan gelir.', 'Real search data (which queries brought how many people) comes from here.'), await connections(['search_console']) > 0, '/?tab=project&settings=connections&guideProvider=search_console', 'connections.manage'),
        await step('schedule', l('Otomatik taramayı açın', 'Turn on the automatic scan'), l('Haftalık veya aylık tarama açın; yeni bir sorun çıkınca “Dikkat gerekenler”de görürsünüz.', 'Turn on a weekly or monthly scan; new issues appear in “Needs attention”.'), await count('SELECT COUNT(*) n FROM platform_seo_schedules WHERE organization_id=? AND project_id=?') > 0, '/?tab=seo', 'content.write'),
      ] };
    });

  await add('ai_answers', l('AI asistanlarında görünün', 'Appear in AI assistants'), l('ChatGPT, Gemini veya Perplexity’ye müşteriniz sorduğunda markanızın anılması ve sitenizin kaynak gösterilmesi.', 'Your brand named and your site cited when a customer asks ChatGPT, Gemini or Perplexity.'),
    ['ai', 'yapay zeka', 'chatgpt', 'gemini', 'perplexity', 'claude', 'geo', 'llms', 'asistan', 'assistant', 'görünürlük', 'visibility'], async () => {
      const questions = await count('SELECT COUNT(*) n FROM platform_ai_visibility_questions WHERE organization_id=? AND project_id=?');
      const grounded = Boolean(process.env.PLATFORM_GEMINI_API_KEY && /gemini-(?:2|[3-9])/.test(process.env.PLATFORM_GEMINI_MODEL || ''));
      return { steps: [
        await step('scan', l('Sitenizi tarayın', 'Scan your site'), l('Tarama, AI tarayıcılarının sitenizi okuyup okuyamadığını da kontrol eder.', 'The scan also checks whether AI crawlers can read your site.'), await scanned(), '/?tab=seo', 'content.write'),
        await step('access', l('AI tarayıcılarının önündeki engeli kaldırın', 'Remove what blocks AI crawlers'), l('robots.txt AI arama botlarını engelliyorsa veya sayfa JavaScript olmadan boş görünüyorsa, bulgudaki talimatı geliştiricinize verin.', 'If robots.txt blocks AI search bots or the page is empty without JavaScript, give the finding’s instructions to your developer.'), await scanned() && await openFinding('AI arama botları engelli', 'Sayfa içeriği JavaScript olmadan okunamıyor') === 0, '/?tab=seo', 'content.write'),
        await step('llms', l('llms.txt dosyasını yayınlayın', 'Publish llms.txt'), l('SEO & Blog’daki taslağı düzenleyip sitenizin köküne koyun.', 'Edit the draft in SEO & Blog and put it at your site root.'), await scanned() && await openFinding('llms.txt bulunamadı') === 0, '/?tab=seo', 'content.write'),
        await step('questions', l('Müşterinizin sorularını yazın', 'Write your customer’s questions'), l('Müşterinin markanızı bilmeden soracağı birkaç soru (ör. “Kadıköy’de sessiz kafeler hangileri?”).', 'A few questions a customer would ask without knowing your brand (e.g. “Which quiet cafés are in Kadıköy?”).'), questions > 0, '/?tab=seo&seoView=visibility', 'content.write'),
        await step('ask', l('Soruları sorun ve sonucu görün', 'Ask and see the result'), l('Cevapta markanız anıldı mı, siteniz kaynak gösterildi mi, hangi rakipler geçti; haftalık takip de açılabilir.', 'Was your brand named, was your site cited, which competitors came up; weekly tracking can be turned on too.'), await count("SELECT COUNT(*) n FROM platform_ai_visibility_checks WHERE organization_id=? AND project_id=? AND status='ok'") > 0, '/?tab=seo&seoView=visibility', 'content.write', operator(grounded, RYZEVO('Google aramalı AI modeli', 'The search-grounded AI model'))),
      ] };
    });

  await add('email', l('E-posta kampanyası gönder', 'Send an email campaign'), l('İzinli bir kitleye onaylı bir e-postanın gitmesi.', 'An approved email reaching a consented audience.'),
    ['e-posta', 'eposta', 'email', 'mail', 'bülten', 'newsletter', 'kampanya', 'campaign', 'gönder', 'send'], async () => {
      const sender = await emailSenderReadiness(db, scope);
      return { steps: [
        await step('sender', l('Gönderen e-postayı doğrulayın', 'Verify the sender email'), l('Kampanyalar → Gönderen ve pilot’ta SMTP/SES hesabını bağlayın ve alan adınızı DNS kaydıyla doğrulayın.', 'In Campaigns → Sender & pilot, connect SMTP/SES and verify your domain with a DNS record.'), sender.smtpReady && sender.ownership === 'verified', '/?tab=campaigns&campaignView=sender', 'connections.manage'),
        await step('audience', l('Kitleyi belirleyin', 'Choose the audience'), l('Kampanyalar → Kitleler’de kimlere gideceğini kurallarla tanımlayın; yalnız izni olan kişiler alıcı olur.', 'In Campaigns → Audiences, define who receives it; only people with consent become recipients.'), await count('SELECT COUNT(*) n FROM platform_segments WHERE organization_id=? AND project_id=?') > 0, '/?tab=campaigns&campaignView=segments', 'content.write'),
        await step('campaign', l('E-postayı yazın', 'Write the email'), l('Kampanya taslağında konu ve metni yazın, kitleyi bağlayın.', 'Write the subject and text in a campaign draft and attach the audience.'), await count("SELECT COUNT(*) n FROM platform_campaigns WHERE organization_id=? AND project_id=? AND LOWER(json_extract(payload,'$.channels.email')) IN ('1','true')") > 0, '/?tab=campaigns', 'content.write'),
        await step('approve', l('İnceleyip onaylayın', 'Review and approve'), l('Taslaktaki “İncele ve onayla” ile içerik ve kitle kontrol edilir; onay ayrı bir adımdır.', '“Review and approve” on the draft checks content and audience; approval is a separate step.'), await count("SELECT COUNT(*) n FROM platform_campaign_reviews WHERE organization_id=? AND project_id=? AND decision='approved'") > 0, '/?tab=campaigns', 'campaign.approve'),
        ...(iysEnabled() ? [await step('iys', l('Gönderim izinlerini (İYS) beyan edin', 'Declare sending consents (IYS)'), l('Proje ayarları → Gönderim izinleri (İYS)’de Türkiye’deki alıcılara ticari ileti gönderip göndermediğinizi beyan edin; gönderiyorsanız İYS’yi bağlayın. Beyan olmadan canlı gönderim açılmaz.', 'In Project settings → Sending consents (IYS), state whether you send commercial messages to recipients in Turkey; if you do, connect IYS. Live sending stays closed without the declaration.'), await count("SELECT COUNT(*) n FROM platform_iys_settings WHERE organization_id=? AND project_id=? AND (scope='none' OR scope='tr' AND connection_id IS NOT NULL)") > 0, '/?tab=project&settings=iys', 'connections.manage')] : []),
        await step('send', l('Önce sınırlı pilotla gönderin', 'Send a bounded pilot first'), l('Gönderen ve pilot ekranında önce gönderimsiz prova, sonra izinli test alıcılarına sınırlı gönderim.', 'On Sender & pilot, rehearse without sending first, then send to the approved test recipients.'), await count("SELECT COUNT(*) n FROM platform_email_pilots WHERE organization_id=? AND project_id=? AND outcome<>'pending'") > 0, '/?tab=campaigns&campaignView=sender', 'campaign.dispatch'),
      ] };
    });

  await add('ads', l('Reklam ver', 'Run an ad'), l('Bütçe tavanıyla planlanmış bir reklamın yayına alınması.', 'An ad with a spend cap going live.'),
    ['reklam', 'ads', 'ad', 'meta', 'facebook reklam', 'instagram reklam', 'google ads', 'linkedin ads', 'bütçe', 'budget', 'sponsorlu'], async () => {
      const stateIn = async (...states: string[]) => await count(`SELECT COUNT(*) n FROM platform_ad_plans WHERE organization_id=? AND project_id=? AND state IN (${states.map(() => '?').join(',')})`, ...states) > 0;
      return { steps: [
        await step('account', l('Reklam hesabını bağlayın', 'Connect the ad account'), l('Kampanyalar → Reklamlar’da Meta, Google Ads veya LinkedIn reklam hesabınızı bağlayın.', 'In Campaigns → Ads, connect your Meta, Google Ads or LinkedIn ad account.'), await connections(['meta_ads', 'google_ads', 'linkedin_ads']) > 0, '/?tab=campaigns&campaignView=ads', 'connections.manage'),
        await step('caps', l('Harcama tavanını koyun', 'Set the spend cap'), l('Günlük ve aylık en fazla ne harcanabileceğini belirleyin; hiçbir plan bunu aşamaz.', 'Set the most that can be spent per day and month; no plan can exceed it.'), await count('SELECT COUNT(*) n FROM platform_ad_policies WHERE organization_id=? AND project_id=?') > 0, '/?tab=campaigns&campaignView=ads', 'campaign.approve'),
        await step('plan', l('Reklam planını hazırlayın', 'Prepare the ad plan'), l('Hedef, bütçe, tarih ve ülkeleri seçin.', 'Choose the objective, budget, dates and countries.'), await stateIn('draft', 'approved', 'creating', 'created', 'starting', 'active', 'paused', 'failed'), '/?tab=campaigns&campaignView=ads', 'content.write'),
        await step('create', l('Onaylayıp duraklatılmış oluşturun', 'Approve and create it paused'), l('Plan onaylanınca kampanya reklam hesabında duraklatılmış olarak oluşturulur; para harcanmaz.', 'Once approved, the campaign is created paused in the ad account; nothing is spent.'), await stateIn('created', 'starting', 'active', 'paused'), '/?tab=campaigns&campaignView=ads', 'campaign.approve'),
        await step('start', l('Yayına alın', 'Start it'), l('Başlatmak ayrıca onay ister ve harcama tavanı içinde kalır.', 'Starting needs separate approval and stays within the spend cap.'), await stateIn('active'), '/?tab=campaigns&campaignView=ads', 'campaign.dispatch', operator(process.env.PLATFORM_ADS_ENABLED === '1', RYZEVO('Reklamı başlatma', 'Starting ads'))),
      ] };
    });

  await add('results', l('Sonuçlarınızı ölçün', 'Measure your results'), l('Hedefinize göre gerçek ölçümlerin gelmesi ve aylık raporun hazırlanması.', 'Real measurements against your goal and a monthly report.'),
    ['sonuç', 'sonuc', 'rapor', 'report', 'analitik', 'analytics', 'ga4', 'google analytics', 'ölçüm', 'measure', 'kpi', 'dönüşüm', 'conversion', 'ziyaret', 'trafik'], async () => {
      const pending = await count("SELECT COUNT(*) n FROM platform_monthly_reports WHERE organization_id=? AND project_id=? AND state='draft'");
      return { badge: pending ? { count: pending, label: l('onay bekleyen rapor', 'report(s) awaiting approval') } : null, steps: [
        await step('goal', l('Ölçülecek hedefi ekleyin', 'Add a goal to measure'), l('Proje ayarlarında bir büyüme hedefi ve aşamalarını tanımlayın (ör. ziyaret → teklif isteği).', 'Define a growth goal and its stages in project settings (e.g. visit → quote request).'), project.goals.length > 0, '/?tab=project', 'content.write'),
        await step('ga4', l('Google Analytics’i bağlayın', 'Connect Google Analytics'), l('Sitenizdeki ziyaret ve dönüşümler buradan gelir.', 'Visits and conversions on your site come from here.'), await connections(['google', 'ga4']) > 0, '/?tab=project&settings=connections&guideProvider=ga4', 'connections.manage'),
        await step('rule', l('Ölçüm kuralını seçin', 'Choose the measurement rule'), l('Analitik → Otomatik ölçümler’de hedef aşamasını GA4 olayıyla eşleyin; ölçüm her gün kendiliğinden gelir.', 'In Analytics → Automatic measurements, map the goal stage to a GA4 event; measurements then arrive every day.'), await count('SELECT COUNT(*) n FROM platform_measurement_bindings WHERE organization_id=? AND project_id=? AND enabled=1') > 0, '/?tab=analytics&analyticsView=measurements', 'connections.manage'),
        await step('measurement', l('İlk ölçümü görün', 'See the first measurement'), l('Ölçüm geldiğinde hedef kartında tarihiyle görünür; veri yoksa sıfır sayılmaz.', 'When it arrives it shows on the goal card with its date; no data is never counted as zero.'), await count('SELECT COUNT(*) n FROM platform_metric_entries WHERE organization_id=? AND project_id=?') > 0, '/?tab=analytics&analyticsView=measurements', 'read'),
        await step('attribution', l('Kayıtların hangi işten geldiğini görün', 'See which work brought your signups'), l('Ürün verisi → İmzalı webhook’taki kod parçasını sitenize ekleyin ve kayıt olayında kaynak etiketini gönderin; Analitik, hangi paylaşım veya e-postanın kayıt ve ödeme getirdiğini gösterir.', 'Add the snippet from Product data → Signed webhook to your site and send the source tag with your signup event; Analytics then shows which post or email brought signups and payments.'), await count('SELECT COUNT(*) n FROM platform_attribution_touches WHERE organization_id=? AND project_id=?') > 0, '/?tab=project&settings=data', 'connections.manage'),
        await step('report', l('Aylık raporu onaylayıp paylaşın', 'Approve and share the monthly report'), l('Ay bitince rapor hazırlanır; onaylayıp süreli bir bağlantıyla paylaşabilirsiniz.', 'When a month ends the report is prepared; approve it and share it with an expiring link.'), await count("SELECT COUNT(*) n FROM platform_monthly_reports WHERE organization_id=? AND project_id=? AND state='approved'") > 0, '/?tab=analytics', 'campaign.approve'),
      ] };
    });

  await add('team', l('Ekibinizi ekleyin', 'Add your team'), l('Ekip arkadaşlarınızın kendi rolleriyle projeye katılması.', 'Your teammates joining the project with their own roles.'),
    ['ekip', 'team', 'davet', 'invite', 'kullanıcı', 'user', 'rol', 'role', 'üye', 'member', 'arkadaş'], async () => ({ steps: [
      await step('invite', l('Davet gönderin', 'Send an invitation'), l('Proje ayarları → Ekip & erişim’de e-posta adresiyle davet edin ve rolünü seçin.', 'In Project settings → Team & access, invite by email and choose the role.'), await count('SELECT COUNT(*) n FROM platform_member_invites WHERE organization_id=? AND project_id=?') > 0 || await count('SELECT COUNT(*) n FROM platform_memberships WHERE organization_id=? AND project_id=? AND active=1') > 1, '/?tab=project&settings=team', 'members.manage'),
      await step('joined', l('Davet kabul edilsin', 'Invitation accepted'), l('Davet edilen kişi bağlantıyla katılır; projede kendi rolünün işlerini görür.', 'The invited person joins with the link and sees the work of their role.'), await count('SELECT COUNT(*) n FROM platform_memberships WHERE organization_id=? AND project_id=? AND active=1') > 1, '/?tab=project&settings=team', 'members.manage'),
    ] }));

  await add('repurpose', l('Bir paylaşımı başka kanallara uyarla', 'Adapt a post for other channels'), l('Tek bir taslaktan her kanal için ayrı, kanala uygun taslaklar.', 'From one draft, a fitting draft for each channel.'),
    ['uyarla', 'adapt', 'repurpose', 'kanal', 'channel', 'çoğalt', 'kopya', 'dönüştür'], async () => ({ steps: [
      await step('draft', l('Bir gönderi taslağı kaydedin', 'Save a post draft'), l('İçerik kütüphanesinde bir sosyal medya taslağı yazıp kaydedin.', 'Write and save a social media draft in the content library.'), await draft(), '/?tab=library', 'content.write'),
      await step('adapt', l('“Diğer kanallara uyarla”yı kullanın', 'Use “Adapt for other channels”'), l('Taslağın altındaki düğmeyle kanalları seçin; kurallarla veya AI ile her kanal için ayrı taslak oluşur.', 'Pick channels with the button under the draft; a separate draft is made for each, by rules or with AI.'), await count("SELECT COUNT(*) n FROM platform_content_history WHERE organization_id=? AND project_id=? AND json_extract(payload,'$.repurposedFrom') IS NOT NULL") > 0, '/?tab=library', 'content.write'),
    ] }));

  // Sales assistant (B2B): find companies, reach them, then meetings, proposals and won customers. The tables come with
  // schemas 82 and 83; before db:upgrade these jobs cannot be read and are left out.
  const PROSPECTS = '/?tab=campaigns&campaignView=prospects';
  await add('find_customers', l('Yeni müşteri bul (B2B)', 'Find new business customers'), l('Teklifinize uyan firmaların, kendi sitelerinden kanıt ve puanla onaylı aday listesine girmesi.', 'Companies that fit your offer on an approved list, each with evidence and a score from its own site.'),
    ['müşteri bul', 'musteri', 'firma', 'tanıdık', 'müşteri grubu', 'segment', 'hedef müşteri', 'kime satmalı', 'ideal müşteri', 'karar verici', 'kurucu', 'genel müdür', 'ağ', 'network', 'referans', 'tanıştırma', 'intro', 'şirket', 'b2b', 'satış', 'satis', 'lead', 'aday', 'potansiyel', 'prospect', 'google haritalar', 'harita', 'maps', 'işletme', 'kurumsal', 'liste', 'csv', 'hunter', 'ziyaretçi', 'benzer müşteri'], async () => {
      const searches = await count('SELECT COUNT(*) n FROM platform_prospect_searches WHERE organization_id=? AND project_id=?'), all = await count('SELECT COUNT(*) n FROM platform_prospects WHERE organization_id=? AND project_id=?');
      const scanned = await count('SELECT COUNT(*) n FROM platform_prospect_insights WHERE organization_id=? AND project_id=? AND scanned_at IS NOT NULL'), approved = await count("SELECT COUNT(*) n FROM platform_prospects WHERE organization_id=? AND project_id=? AND state='approved'");
      const candidates = await count("SELECT COUNT(*) n FROM platform_prospects WHERE organization_id=? AND project_id=? AND state='candidate'");
      const segments = await optional('SELECT COUNT(*) n FROM platform_prospect_segments WHERE organization_id=? AND project_id=?');
      return { badge: candidates && approved === 0 ? { count: candidates, label: l('onay bekleyen aday', 'candidate(s) to review') } : null, steps: [
        await step('segments', l('Kime satacağınızı seçin', 'Choose who to sell to'), l('B2B adaylar → Firma bul → “Kime satıyorsunuz?”da AI’dan müşteri grubu önerisi alın veya kendiniz ekleyin (ör. online randevusu olmayan diş klinikleri). Her grubun araması hazır gelir ve sonuçları gruba göre sayılır.', 'In B2B prospects → Find companies → “Who do you sell to?”, get customer group suggestions from AI or add your own (e.g. dental clinics without online booking). Each group comes with its search and its results are counted per group.'), segments > 0, PROSPECTS, 'content.write'),
        await step('network', l('Tanıdıklarınızı ekleyin', 'Add the people you know'), l('B2B adaylar → Tanıdıklar’a LinkedIn bağlantılarınızı (Connections.csv) yükleyin; hedef firmalarda kimi tanıdığınızı ve ağınızdaki firmaları görürsünüz. İlk müşteriler çoğu zaman buradan gelir.', 'In B2B prospects → Connections, upload your LinkedIn connections (Connections.csv); you see whom you know at target companies and which companies are in your network. First customers usually come from here.'), await count('SELECT COUNT(*) n FROM platform_network_contacts WHERE organization_id=? AND project_id=?') > 0, PROSPECTS, 'content.write'),
        await step('signals', l('Teklifinize göre fırsatları seçin', 'Choose what is an opportunity for your offer'), l('B2B adaylar → Firma bul → “Teklifime göre sinyaller”de, sattığınız şey için hangi durumun fırsat olduğunu işaretleyin (ör. online randevu yoksa). Puan buna göre hesaplanır.', 'In B2B prospects → Find companies → “Signals for my offer”, mark which situation is an opportunity for what you sell (e.g. no online booking). The score follows it.'), await count('SELECT COUNT(*) n FROM platform_prospect_settings WHERE organization_id=? AND project_id=?') > 0, PROSPECTS, 'content.write'),
        await step('search', l('Firma bulun', 'Find companies'), l('Şehir ve sektör seçip Google Haritalar’da veya OpenStreetMap’te arayın; isterseniz kendi listenizi CSV ile yükleyin ya da en iyi müşterilerinize benzeyenleri bulun. Bu adım kimseye bir şey göndermez.', 'Pick a city and a sector and search Google Maps or OpenStreetMap; or upload your own CSV list, or find companies like your best customers. Nothing is sent to anyone.'), searches > 0 || all > 0, PROSPECTS, 'content.write'),
        await step('scan', l('Sitelerini tarayın', 'Scan their sites'), l('Puanı en yüksek adaylarda “Siteyi tara”ya basın; sinyaller, yayımlanan kurumsal adresler ve mini analiz bağlantısı çıkar. “Karar vericiyi bul” firmanın sitesindeki kurucu veya müdürü ve tanıdıklarınızı gösterir.', 'Press “Scan the site” on the highest-scored candidates; you get the signals, published role addresses and a mini analysis link. “Find the decision maker” shows the founder or manager named on the company’s site and the people you know there.'), scanned > 0, PROSPECTS, 'content.write'),
        await step('approve', l('Uygun firmaları onaylayın', 'Approve the companies that fit'), l('Kanıtı ve uygunluk gerekçesini okuyup onaylayın; onaylı firmalar satış hunisine girer.', 'Read the evidence and the reason and approve; approved companies enter the sales pipeline.'), approved > 0, PROSPECTS, 'campaign.approve'),
      ] };
    });
  await add('sales_outreach', l('Firmalara satış e-postası gönder', 'Email companies about your offer'), l('Onaylı firmalara, sitelerindeki bulgulara dayanan ve tek tek onaylanan e-postaların kendi gönderen adresinizden gitmesi.', 'Approved companies getting emails built on their own site findings, approved one by one and sent from your own address.'),
    ['satış e-postası', 'soğuk e-posta', 'cold email', 'satış alan adı', 'ayrı alan adı', 'domain', 'spam', 'gelen kutusu', 'deliverability', 'ısınma', 'warm up', 'outreach', 'temas', 'firmaya yaz', 'teklif gönder', 'takip e-postası', 'follow up', 'linkedin mesajı', 'whatsapp mesajı', 'b2b', 'satış', 'lead'], async () => {
      const sender = await emailSenderReadiness(db, scope), ses = await new SesProvider(db, scope, '00'.repeat(32)).state().catch(() => null), iys = await outreachIysState(db, scope);
      const drafts = await count('SELECT COUNT(*) n FROM platform_prospect_outreach WHERE organization_id=? AND project_id=?'), sent = await count('SELECT COUNT(*) n FROM platform_prospect_outreach_sends s WHERE s.organization_id=? AND s.project_id=? AND s.submitted_at IS NOT NULL');
      const touches = await count("SELECT COUNT(*) n FROM platform_prospect_events WHERE organization_id=? AND project_id=? AND kind='touch'");
      const salesDomain = await optional("SELECT COUNT(*) n FROM platform_outreach_domains WHERE organization_id=? AND project_id=? AND state='verified'");
      return { steps: [
        await step('approved', l('Onaylı bir firmanız olsun', 'Have an approved company'), l('“Yeni müşteri bul” işindeki adımlarla en az bir firmayı onaylayın.', 'Approve at least one company with the steps of “Find new business customers”.'), await count("SELECT COUNT(*) n FROM platform_prospects WHERE organization_id=? AND project_id=? AND state='approved'") > 0, PROSPECTS, 'campaign.approve'),
        await step('sender', l('Gönderen adresinizi doğrulayın', 'Verify your sender address'), l('Kampanyalar → Gönderen ve pilot’ta Amazon SES hesabınızı bağlayın ve alan adınızı doğrulayın. Satış e-postaları sizin adresinizden gider.', 'In Campaigns → Sender & pilot, connect your Amazon SES account and verify your domain. Sales emails go from your own address.'), Boolean(ses?.ready) || sender.ownership === 'verified' && sender.smtpReady, '/?tab=campaigns&campaignView=sender', 'connections.manage'),
        await step('domain', l('Ayrı bir satış alan adı ekleyin', 'Add a separate sales domain'), l('B2B adaylar → Satış ayarları → Satış alan adı: satış için ayrı bir alan adı (ör. firma-mail.com) ekleyin. Ryzevo onu SES hesabınıza ekler, DNS kayıtlarını gösterir ve kontrol eder; ana alan adınız ve bültenleriniz spam riskinden korunur.', 'B2B prospects → Sales settings → Sales domain: add a separate domain for sales (e.g. company-mail.com). Ryzevo adds it to your SES account, shows the DNS records and checks them; your main domain and newsletters stay safe from spam risk.'), salesDomain > 0, PROSPECTS, 'connections.manage'),
        ...(iys === 'not_required' || iys === 'ready' ? [] : [await step('iys', l('İYS’de tacir istisnasını açın', 'Turn on the İYS merchant exemption'), l('Firma adreslerine ticari e-posta için Proje ayarları → Gönderim izinleri (İYS)’de beyanı yapıp tacir istisnasını açın; her e-postadan önce ret kontrolü yapılır.', 'For commercial email to company addresses, declare and turn on the merchant exemption under Project settings → Sending consents (İYS); every email is checked for a rejection first.'), false, '/?tab=project&settings=iys', 'connections.manage')]),
        await step('draft', l('E-posta taslağını hazırlayın', 'Prepare the email draft'), l('Onaylı firmanın kartında “AI ile hazırla” veya “Şablonla başla”; ilk e-posta ve en çok iki takip, firmanın mini analiz bağlantısıyla gelir. Düzenleyip kaydedin.', 'On an approved company card, use “Write with AI” or “Start from a template”: a first email and at most two follow-ups with the company’s mini analysis link. Edit and save.'), drafts > 0, PROSPECTS, 'content.write'),
        await step('send', l('Onaylayıp gönderin', 'Approve and send'), l('Metinleri okuyup “Onayla ve gönder”e basın; ilk e-posta mesai saatinde gider, takipler yanıt gelmezse. LinkedIn ve WhatsApp mesajlarını kendi hesabınızdan gönderip işaretleyebilirsiniz.', 'Read the texts and press “Approve and send”; the first email goes in business hours, follow-ups only without a reply. You can send LinkedIn and WhatsApp messages from your own account and mark them.'), sent > 0 || touches > 0, PROSPECTS, 'campaign.approve', operator(outreachSendEnabled() || touches > 0, RYZEVO('Satış e-postası gönderimi', 'Sales email sending'))),
      ] };
    });
  await add('sales_close', l('Görüşme ayarla, teklif ver, müşteriyi kazan', 'Book meetings, send proposals, win customers'), l('Yanıt veren firmalarla görüşmenin planlanması, teklifin paylaşılması ve satış hunisinde “Kazanıldı”ya gelinmesi.', 'Meetings booked with companies that answered, a proposal shared and the pipeline reaching “Won”.'),
    ['görüşme', 'randevu', 'toplantı', 'meeting', 'booking', 'calendly', 'teklif', 'proposal', 'fiyat teklifi', 'huni', 'pipeline', 'satış hunisi', 'kazan', 'won', 'yanıt', 'reply', 'crm'], async () => {
      const stage = async (...stages: string[]) => await count(`SELECT COUNT(*) n FROM platform_prospect_pipeline WHERE organization_id=? AND project_id=? AND stage IN (${stages.map(() => '?').join(',')})`, ...stages) > 0;
      const replies = await count("SELECT COUNT(*) n FROM platform_prospect_outreach WHERE organization_id=? AND project_id=? AND reply_kind='interested' AND remind_at IS NULL"), due = await count('SELECT COUNT(*) n FROM platform_prospect_outreach WHERE organization_id=? AND project_id=? AND remind_at<=?', new Date().toISOString());
      return { badge: due ? { count: due, label: l('hatırlatma zamanı gelen firma', 'company due for a reminder') } : null, steps: [
        await step('booking', l('Randevu sayfanızı açın', 'Turn on your booking page'), l('B2B adaylar → Onaylı → “Randevu sayfası”nda günleri ve saatleri seçin; bağlantı satış e-postalarına ve tekliflere kendiliğinden eklenir.', 'In B2B prospects → Approved → “Booking page”, choose days and hours; the link goes into sales emails and proposals by itself.'), await count('SELECT COUNT(*) n FROM platform_booking_settings WHERE organization_id=? AND project_id=? AND enabled=1') > 0, PROSPECTS, 'campaign.approve'),
        await step('reply', l('Gelen yanıtları işleyin', 'Record the replies'), l('Yanıtı firmanın kartına yapıştırın; AI türünü belirler (ilgileniyor, şimdi değil, istemiyor…) ve cevap taslağı yazar. Takipler kendiliğinden durur.', 'Paste the reply on the company card; AI sorts it (interested, not now, not interested…) and drafts an answer. Follow-ups stop by themselves.'), replies > 0 || await stage('replied', 'meeting', 'proposal', 'won', 'lost'), PROSPECTS, 'content.write'),
        await step('meeting', l('Görüşmeyi yapın', 'Hold the meeting'), l('Randevu sayfasından alınan görüşmeler firmayı “Görüşme” aşamasına taşır; elle de seçebilirsiniz.', 'Meetings booked on your page move the company to “Meeting”; you can also set it by hand.'), await stage('meeting', 'proposal', 'won'), PROSPECTS, 'content.write'),
        await step('proposal', l('Teklif hazırlayıp paylaşın', 'Prepare and share a proposal'), l('Firmanın kartında “Teklif”i açın; AI veya şablonla taslak hazırlayın, fiyatı kendiniz yazın ve paylaşım bağlantısı oluşturun.', 'Open “Proposal” on the company card; draft it with AI or the template, write the price yourself and create a share link.'), await count('SELECT COUNT(*) n FROM platform_prospect_proposals WHERE organization_id=? AND project_id=? AND shared_at IS NOT NULL') > 0, PROSPECTS, 'content.write'),
        await step('won', l('Kazanılan müşteriyi işaretleyin', 'Mark the customer as won'), l('Satış aşamasını “Kazanıldı” yapıp tutarı yazın; aylık rapor ve öğrenen asistan bundan beslenir.', 'Set the stage to “Won” and enter the value; the monthly report and the learning card use it.'), await stage('won'), PROSPECTS, 'content.write'),
      ] };
    });

  // The member's own path (Compass) and what waits now decide the order; finished jobs go last.
  const prefs = await db.prepare('SELECT preferences_json FROM platform_compass_preferences WHERE user_id=? AND organization_id=? AND project_id=?').get(scope.subject, ...args) as { preferences_json: string } | undefined;
  let intent: string | null = null; try { intent = prefs ? JSON.parse(prefs.preferences_json).intent || null : null; } catch { intent = null; }
  const FOR_INTENT: Record<string, JobId[]> = { leads: ['find_customers', 'sales_outreach', 'sales_close', 'social_post', 'email', 'ads', 'google'], social: ['social_post', 'inbox', 'repurpose'], retention: ['email', 'results'], seo: ['google', 'ai_answers'], mobile: ['results'] };
  const BASE: JobId[] = ['social_post', 'google', 'ai_answers', 'inbox', 'email', 'results', 'ads', 'find_customers', 'sales_outreach', 'sales_close', 'repurpose', 'team'];
  const items: JobGuideItem[] = jobs.map(job => {
    const steps = job.steps;
    const done = steps.filter(item => item.state === 'done').length, next = steps.find(item => item.state !== 'done');
    const actionable = steps.some(item => item.state !== 'done' && item.canAct);
    const relevance = (done === steps.length ? -100 : 0) + ((intent && FOR_INTENT[intent]?.includes(job.id)) ? 50 : 0) + (job.badge ? 30 : 0) + (done > 0 && done < steps.length ? 20 : 0) + (actionable ? 10 : -40) + (BASE.length - BASE.indexOf(job.id));
    return { ...job, steps, done, total: steps.length, nextStepId: next?.id || null, complete: !next, relevance };
  })
    // A job is shown when this member can move it forward, or when it is already done (as a record of progress).
    .filter(job => job.complete || job.steps.some(item => item.state !== 'done' && item.canAct))
    .sort((a, b) => b.relevance - a.relevance);
  return { jobs: items, intent };
}
