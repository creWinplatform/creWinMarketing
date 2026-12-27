import type { OutreachIysState } from './iys-types';
import type { OutreachDomainView } from './outreach-domain-types';
import type { SenderProblem } from './sender-checks-types';
// Sales assistant, part 3: reaching approved companies and following them through a simple sales pipeline. An email
// sequence (a first email and at most two follow-ups) is written from the company's own site findings, approved by a
// person and sent from the project's own verified sender; LinkedIn and WhatsApp messages are prepared for a person to
// send from their own account. Pure data shared by the server and the browser.
type Pair = [string, string];

// Sending grows slowly (warm-up) and stops by itself when too many messages bounce or are reported as spam.
export const OUTREACH_LIMITS = {
  startPerDay: 10, stepPerDay: 5, maxPerDay: 50, followUps: 4, followUpDays: [3, 7] as readonly number[],
  // Short emails get answered: aim for 75 words with one question at the end (follow-ups 50); the hard limits leave
  // a little room for the team's own edits.
  subject: 80, firstWords: 90, followWords: 60, firstTarget: 75, followTarget: 50, channelChars: 600, linkedinChars: 300, signature: 300,
  draftsPerDay: 40, repliesPerDay: 60, remindDays: 90, autoReplyDays: 7, channelRemindDays: 5,
  // Safety: the first spam report pauses everything for a person to review; rates are read over a window and only
  // with enough emails (one report among 50 emails is already 2%).
  pauseWindowDays: 14, minSendsForRate: 20, bounceRate: 0.05, bouncesWhenFew: 3, complaints: 1,
  // Capacity grows with observed results, not with the calendar: only days that really sent count, and a week with a
  // spam report or more than 2% bounces holds the limit at half.
  healthDays: 7, healthBounceRate: 0.02, healthBouncesWhenFew: 2,
  windowStart: 9, windowEnd: 18,
} as const;
// The token the email text carries for the mini analysis link; replaced by the real link when the email goes out.
export const ANALYSIS_TOKEN = '{{analiz}}';

export type PipelineStage = 'new' | 'contacted' | 'replied' | 'meeting' | 'proposal' | 'won' | 'lost';
export const PIPELINE_STAGES: PipelineStage[] = ['new', 'contacted', 'replied', 'meeting', 'proposal', 'won', 'lost'];
export const STAGE_LABELS: Record<PipelineStage, Pair> = {
  new: ['Yeni', 'New'], contacted: ['İletişime geçildi', 'Contacted'], replied: ['Yanıt geldi', 'Replied'], meeting: ['Görüşme', 'Meeting'],
  proposal: ['Teklif', 'Proposal'], won: ['Kazanıldı', 'Won'], lost: ['Kaybedildi', 'Lost'],
};

export type ReplyClass = 'interested' | 'not_now' | 'not_interested' | 'feature_gap' | 'wrong_person' | 'auto_reply';
export const REPLY_CLASSES: Record<ReplyClass, { label: Pair; effect: Pair }> = {
  interested: { label: ['İlgileniyor', 'Interested'], effect: ['Takipler durdu; görüşme için Takvim’e iş eklendi.', 'Follow-ups stopped; a meeting task was added to the Calendar.'] },
  not_now: { label: ['Şimdi değil', 'Not now'], effect: ['Takipler durdu; 3 ay sonra hatırlatılacak.', 'Follow-ups stopped; you will be reminded in 3 months.'] },
  not_interested: { label: ['İstemiyor', 'Not interested'], effect: ['Adres engellendi ve bir daha yazılmaz; Türkiye’deki firmalar için ret İYS’ye de bildirilir.', 'The address is blocked and never written to again; for companies in Turkey the opt-out also goes to İYS.'] },
  // Y Combinator: “it’s just missing this one feature” is almost a pass.
  feature_gap: { label: ['Tek bir özellik eksik', 'Just one feature missing'], effect: ['Neredeyse ret sayılır: takipler durdu, eksik özellik hunide not edildi. Gerçekten yapılacaksa haber verin, yoksa kapatın.', 'Almost a pass: follow-ups stopped and the missing feature is noted in the pipeline. Tell them if you will really build it; otherwise close it.'] },
  wrong_person: { label: ['Yanlış kişi', 'Wrong person'], effect: ['Bu adrese takip gitmez; firmaya başka bir adresten ulaşabilirsiniz.', 'No follow-up goes to this address; reach the company through another one.'] },
  auto_reply: { label: ['Otomatik yanıt', 'Automatic reply'], effect: ['Sıradaki takip bir hafta ertelendi.', 'The next follow-up was moved by a week.'] },
};

export type OutreachStep = { subject: string; body: string };
export type OutreachState = 'draft' | 'active' | 'finished' | 'replied' | 'stopped' | 'bounced' | 'failed';
export type OutreachStopReason = 'cancelled' | 'replied' | 'unsubscribed' | 'blocked' | 'bounced' | 'complained' | 'uncertain' | 'rejected' | 'stage' | 'removed' | 'handover';
export type OutreachWait = null | 'switch_off' | 'sender_not_ready' | 'sender_check' | 'sales_domain' | 'privacy' | 'credits' | 'iys' | 'iys_register' | 'paused' | 'daily_limit' | 'window' | 'no_origin';
export const WAIT_LABELS: Record<Exclude<OutreachWait, null>, Pair> = {
  switch_off: ['Satış e-postası gönderimi bu sunucuda kapalı.', 'Sales email sending is off on this server.'],
  sender_not_ready: ['Gönderen hazır değil. Nedeni Satış e-postası ayarları’nda yazar.', 'The sender is not ready. The Sales email settings say why.'],
  sender_check: ['Gönderenin kontrolleri yenileniyor; birazdan gider.', 'The sender’s checks are being renewed; it goes in a moment.'],
  sales_domain: ['Satış alan adının kontrolleri (DKIM, DMARC) henüz tamam değil.', 'The sales domain checks (DKIM, DMARC) are not complete yet.'],
  privacy: ['Kişi adresine yazmak için aydınlatma metni bağlantısı gerekli (Satış ayarları → Uyumluluk).', 'Writing to a person’s address needs the privacy notice link (Sales settings → Compliance).'],
  credits: ['Yönetimli gönderim krediniz bitti; kredi eklenince devam eder.', 'Your managed sending credits are used up; it continues when credits are added.'],
  iys: ['İYS kontrolü bekleniyor.', 'Waiting for the İYS check.'],
  iys_register: ['İYS firmanın adresini kaydetmedi; e-posta kayıt yapılınca gider, saatte bir yeniden denenir. İYS aboneliğinizin açık olduğunu ve izin sınırının dolmadığını kontrol edin.', 'İYS did not register the company’s address; the email goes once it does, and Ryzevo tries again every hour. Check that your İYS subscription is active and its consent limit is not used up.'],
  paused: ['Gönderim durduruldu (geri dönen veya şikâyet edilen e-posta ya da gönderen değişikliği); bir bağlantı yöneticisi kontrol edip devam ettirmeli.', 'Sending is paused (bounced or reported emails, or a sender change); a connection manager must review and resume.'],
  daily_limit: ['Bugünkü gönderim sınırı doldu; ilk uygun saatte gider.', 'Today’s sending limit is reached; it goes at the next opening.'],
  window: ['Firmanın bulunduğu yerde mesai saatinde (hafta içi 09–18) gönderilecek.', 'It goes during business hours where the company is (weekdays 9–18).'],
  no_origin: ['Ret bağlantısı için genel adres (PLATFORM_PUBLIC_ORIGIN) eksik.', 'The public address for the opt-out link (PLATFORM_PUBLIC_ORIGIN) is missing.'],
};
export type OutreachSend = { step: number; state: 'reserved' | 'accepted' | 'delivered' | 'bounced' | 'complained' | 'uncertain' | 'rejected'; at: string };
export type OutreachView = {
  id: string; prospectId: string; contactId: string | null; maskedEmail: string | null; language: 'tr' | 'en';
  steps: OutreachStep[]; linkedin: string; whatsapp: string; source: 'ai' | 'template' | 'human';
  state: OutreachState; approvedAt: string | null; sentSteps: number; nextDueAt: string | null; lastSentAt: string | null;
  wait: OutreachWait; stopReason: OutreachStopReason | null;
  reply: { kind: ReplyClass; summary: string; draft: string; at: string } | null; remindAt: string | null;
  sends: OutreachSend[]; revision: number; updatedAt: string;
};
// Qualifying (Y Combinator: check the problem, the budget and who signs; get to a yes or a no fast).
export type Qualification = { problem: 'yes' | 'no' | 'unknown'; budget: 'yes' | 'no' | 'unknown'; signer: string; nextStep: string; nextStepAt: string | null };
export const STALE_DAYS = 14;
export type PipelineEntry = { stage: PipelineStage; valueMinor: number | null; currency: string; lostReason: string; assignedTo: string | null; updatedAt: string;
  qualification: Qualification; featureGap: string; stageSince: string; stale: boolean };
export type ChannelTouch = { channel: 'linkedin' | 'whatsapp' | 'phone' | 'network'; at: string };
export type OutreachSettings = { fromName: string; signature: string; calendarUrl: string; followUpDays: number[]; updatedAt: string | null;
  privacyUrl: string; retentionMonths: number; weeklyGoal: number; orgWide: boolean; assignMode: 'manual' | 'round_robin' | 'by_sector'; assignRules: { sector: string; userId: string }[]; bookingUrl: string | null };
export type OutreachReadiness = {
  switchOn: boolean; senderReady: boolean; domain: string | null; publicOrigin: boolean;
  // The project's own sender: why it is not ready (null: it is), and whether it renews itself for a due email. Null when managed.
  sender: { problem: SenderProblem | null; renews: boolean } | null;
  dmarc: { state: 'ok' | 'missing' | 'unknown'; checkedAt: string | null };
  iys: OutreachIysState;
  paused: { reason: 'bounces' | 'complaints' | 'sender_changed'; at: string } | null;
  dailyLimit: number; sentToday: number;
  // What the limit rests on: days that really sent, and the last weeks' results with their sample size.
  capacity: { stage: 'starting' | 'growing' | 'held' | 'max'; activeDays: number };
  health: { days: number; sends: number; bounces: number; complaints: number };
  // The separate sales domain, when one is set: sales emails go only from it, with its own warm-up.
  salesDomain: { domain: string; ready: boolean } | null;
  // The managed sales service, for a pilot project (it then sends only through it).
  managed: { waiting: null | 'not_pilot' | 'suspended' | 'switch_off' | 'no_provider' | 'no_domain' | 'not_verified' | 'not_approved' | 'no_credits'; balance: number } | null;
};
// What the team's own history says: replies by sector, by the site signal the email was built on, and by who wrote it.
export type LearningRow = { key: string; sends: number; replies: number; interested: number };
// channels: first touches by way in (email, warm introduction, LinkedIn, WhatsApp, phone) and how many moved on.
export type SalesLearning = { sends: number; replies: number; interested: number; won: number; sectors: LearningRow[]; signals: LearningRow[]; sources: LearningRow[]; channels: LearningRow[] };
export const LEARNING_MIN_SENDS = 5;
// The week in numbers (Y Combinator: it is a numbers game; 2–3 replies per 100 emails is a fine place to start).
export type SalesWeek = { weekStart: string; goal: number; touches: number; replies: number; meetings: number; firstHundred: number; emails: number; emailReplies: number; active: boolean };
export const FIRST_HUNDRED = 100;
export type SalesSnapshot = {
  outreach: Record<string, OutreachView>; pipeline: Record<string, PipelineEntry>; touches: Record<string, ChannelTouch[]>;
  // Approved companies: the country on the card as a code (null: missing or not recognised), whether the rules of Türkiye
  // (İYS) hold for it, and the language a new draft starts in.
  recipients: Record<string, { country: string | null; home: boolean; language: 'tr' | 'en' }>;
  settings: OutreachSettings; readiness: OutreachReadiness; stages: Record<PipelineStage, number>; learning: SalesLearning; week: SalesWeek;
  members: { id: string; username: string }[];
  // The separate sales sending domain (null before schema 84).
  domain: OutreachDomainView | null;
  // Replies that came back to the sequences' reply addresses (managed service), newest first, for writers only.
  inbound: Record<string, { id: string; from: string; subject: string; text: string; kind: string | null; matched: 'address' | 'domain' | 'other'; receivedAt: string }[]>;
  // Who the team already knows at each company (first name and initial, how many people).
  network: Record<string, { count: number; first: string; position: string }>;
  aiConfigured: boolean; canWrite: boolean; canApprove: boolean; canManage: boolean;
};
