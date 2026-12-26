// Sales emails from the project's own Amazon SES account go only while the sender's checks are fresh: the domain's TXT
// record, Amazon SES, the SMTP login and a signed Amazon notification. While an approved sales email is due, the first
// three are renewed by themselves (sender-checks.ts). This says why the sender is not ready and what to do. Pure data
// shared by the server and the browser.
type Pair = [string, string];
export type SenderCheck = 'domain' | 'ses' | 'smtp';
export type SenderProblem =
  // A person has to act: the settings changed, a first check is missing, or the proof cannot be renewed by a lookup.
  | 'no_sender' | 'connection_off' | 'connection_changed' | 'manager' | 'no_ses' | 'ses_changed' | 'switch_off' | 'no_origin'
  | 'domain_first' | 'ses_first' | 'smtp_first' | 'domain_expired' | 'feedback'
  // The last check failed: it is tried again an hour later, while an email waits.
  | 'domain_missing' | 'domain_unavailable' | 'ses_unavailable' | 'ses_identity' | 'ses_dkim' | 'ses_account' | 'ses_events' | 'ses_mail_from' | 'smtp_failed'
  // Nothing is wrong: the last good check is only too old.
  | 'stale' | 'limit';
export const SENDER_CHECK_LIMITS = {
  // Both daily limits are shared with the check buttons; this many are left for a person.
  keepForPeople: 5,
  // One worker renews a project's checks at a time; after a crash the next one may start this much later.
  leaseMinutes: 10, retryMinutes: 60,
} as const;
const PLACE: Pair = ['Kampanyalar → Gönderen ve pilot', 'Campaigns → Sender & pilot'];
const BY_HAND: Pair = [`${PLACE[0]} bölümünde “DNS kaydını kontrol et” ve “SES kimliğini kontrol et”, Proje ayarları → Bağlantılar’da “Erişimi test et”`, `“Check DNS record” and “Check SES identity” in ${PLACE[1]}, and “Test access” in Project settings → Connections`];
export const SENDER_PROBLEMS: Record<SenderProblem, Pair> = {
  no_sender: [`Gönderen seçilmedi. ${PLACE[0]} bölümünde e-posta hesabınızı seçin.`, `No sender is chosen. Choose your email account in ${PLACE[1]}.`],
  connection_off: [`E-posta bağlantısı kapalı. Proje ayarları → Bağlantılar’da yeniden bağlayın, sonra ${PLACE[0]} bölümünde göndereni kaydedin.`, `The email connection is off. Connect it again in Project settings → Connections, then save the sender in ${PLACE[1]}.`],
  connection_changed: [`E-posta bağlantısının ayarları değişti. ${PLACE[0]} bölümünde göndereni yeniden kaydedip kontrolleri bir kez siz yapın.`, `The settings of the email connection changed. Save the sender again in ${PLACE[1]} and run the checks once yourself.`],
  manager: [`Göndereni kuran kişinin yetkisi artık yok. Bir proje yöneticisi ${PLACE[0]} bölümünde göndereni ve SES ayarlarını yeniden kaydetmeli.`, `The person who set up the sender no longer has the right. A project administrator must save the sender and the SES settings again in ${PLACE[1]}.`],
  no_ses: [`Amazon SES hesabı bağlı değil. ${PLACE[0]} bölümünde bağlayın.`, `No Amazon SES account is connected. Connect it in ${PLACE[1]}.`],
  ses_changed: [`Gönderen değişti, Amazon SES ayarları eskisine ait. ${PLACE[0]} bölümünde SES ayarlarını yeniden kaydedip kontrol edin.`, `The sender changed and the Amazon SES settings belong to the old one. Save and check the SES settings again in ${PLACE[1]}.`],
  switch_off: ['Bu sunucuda gerçek e-posta gönderimi kapalı (PLATFORM_EMAIL_PILOT_SEND_ENABLED).', 'Real email sending is off on this server (PLATFORM_EMAIL_PILOT_SEND_ENABLED).'],
  no_origin: ['Sunucunun genel adresi (PLATFORM_PUBLIC_ORIGIN) eksik.', 'The server’s public address (PLATFORM_PUBLIC_ORIGIN) is missing.'],
  domain_first: [`Alan adı bu DNS değeriyle henüz kontrol edilmedi. TXT kaydını ekleyip ${PLACE[0]} bölümünde “DNS kaydını kontrol et”e basın.`, `The domain has not been checked with this DNS value yet. Add the TXT record and press “Check DNS record” in ${PLACE[1]}.`],
  ses_first: [`Amazon SES bu ayarlarla henüz kontrol edilmedi. ${PLACE[0]} bölümünde “SES kimliğini kontrol et”e basın.`, `Amazon SES has not been checked with these settings yet. Press “Check SES identity” in ${PLACE[1]}.`],
  smtp_first: ['E-posta bağlantısı bu ayarlarla henüz test edilmedi. Proje ayarları → Bağlantılar’da “Erişimi test et”e basın.', 'The email connection has not been tested with these settings yet. Press “Test access” in Project settings → Connections.'],
  domain_expired: [`DNS değerinin 7 günlük süresi doldu. ${PLACE[0]} bölümünde “DNS değerini yenile”ye basın, yeni TXT kaydını alan adınıza ekleyip kontrol edin.`, `The DNS value has passed its 7 days. Press “Renew DNS value” in ${PLACE[1]}, add the new TXT record to your domain and check it.`],
  feedback: ['Son 24 saatte Amazon’dan imzalı bildirim gelmedi; geri dönen e-postaları göremeyebiliriz. Amazon SNS konunuzda şu mesajı yayımlayın: {"eventType":"RyzevoFeedbackCheck"}', 'No signed notification came from Amazon in the last 24 hours, so bounced emails might be missed. Publish this message in your Amazon SNS topic: {"eventType":"RyzevoFeedbackCheck"}'],
  domain_missing: ['Alan adınızda Ryzevo’nun TXT kaydı bulunamadı. Kaydı DNS’e geri ekleyin; bekleyen e-posta varsa her saat yeniden bakılır.', 'Ryzevo’s TXT record was not found on your domain. Add it back to your DNS; while an email waits, it is looked up again every hour.'],
  domain_unavailable: ['Alan adınızın DNS sunucusu yanıt vermedi. Bekleyen e-posta varsa bir saat sonra yeniden denenir.', 'Your domain’s DNS server did not answer. While an email waits, it is tried again an hour later.'],
  ses_unavailable: ['Amazon SES kontrol edilemedi: AWS yanıt vermedi veya anahtarın okuma izni kalkmış. AWS’de anahtarı ve izinlerini kontrol edin; bekleyen e-posta varsa bir saat sonra yeniden denenir.', 'Amazon SES could not be checked: AWS did not answer or the key lost its read permission. Check the key and its permissions in AWS; while an email waits, it is tried again an hour later.'],
  ses_identity: ['Amazon SES alan adınızı doğrulanmış göstermiyor. SES konsolunda alan adını doğrulayın.', 'Amazon SES does not show your domain as verified. Verify the domain in the SES console.'],
  ses_dkim: ['Amazon SES’te DKIM imzası çalışmıyor. SES konsolundaki DKIM kayıtlarını DNS’inize ekleyin.', 'DKIM signing does not work in Amazon SES. Add the DKIM records from the SES console to your DNS.'],
  ses_account: ['Amazon SES hesabınızda gönderim kapalı veya hesap incelemede. SES konsolunda hesabın durumuna bakın.', 'Sending is off in your Amazon SES account, or the account is under review. Look at the account’s status in the SES console.'],
  ses_events: ['Amazon SES teslim, geri dönme ve şikâyet bildirimlerini göndermiyor. Configuration set’inizde SNS hedefini açın.', 'Amazon SES does not send delivery, bounce and complaint notifications. Turn on the SNS destination in your configuration set.'],
  ses_mail_from: ['Amazon SES’te özel MAIL FROM alan adı doğrulanmadı. SES konsolunda kayıtlarını tamamlayın.', 'The custom MAIL FROM domain is not verified in Amazon SES. Complete its records in the SES console.'],
  smtp_failed: ['E-posta sunucusuna girilemedi: parola yanlış olabilir veya bağlantı kesik. Proje ayarları → Bağlantılar’da bilgileri kontrol edip “Erişimi test et”e basın.', 'Signing in to the email server failed: the password may be wrong or the connection is down. Check the details in Project settings → Connections and press “Test access”.'],
  stale: [`Son kontroller iyiydi ama süreleri doldu. Onayladığınız e-postalar için gönderimden hemen önce kendiliğinden yenilenirler. Yeni bir e-posta onaylamak için siz yenileyin: ${BY_HAND[0]}.`, `The last checks were fine but have run out. For emails you already approved they renew themselves right before sending. To approve a new email, renew them yourself: ${BY_HAND[1]}.`],
  limit: [`Kontroller bugünkü otomatik yenileme sınırına ulaştı; yarın devam eder. Beklemek istemezseniz siz yenileyin: ${BY_HAND[0]}.`, `The checks reached today’s limit for automatic renewal; it continues tomorrow. If you do not want to wait, renew them yourself: ${BY_HAND[1]}.`],
};
