// Sales emails from the project's own Amazon SES account go only while the sender's checks are fresh: the domain's TXT
// record, Amazon SES, the SMTP login and a signed Amazon notification. While an approved sales email is due, they are
// renewed by themselves (sender-checks.ts), so a new one can be approved although they ran out. This says why the sender
// is not ready and what to do. Pure data shared by the server and the browser.
type Pair = [string, string];
export type SenderCheck = 'domain' | 'ses' | 'smtp' | 'feedback';
export type SenderProblem =
  // A person has to act: the settings changed, a first check is missing, or the DNS value was not found for 7 days.
  | 'no_sender' | 'connection_off' | 'connection_changed' | 'manager' | 'no_ses' | 'ses_changed' | 'switch_off' | 'no_origin'
  | 'domain_first' | 'ses_first' | 'smtp_first' | 'feedback_first' | 'domain_expired'
  // The last check failed: it is tried again an hour later, while an email waits.
  | 'domain_missing' | 'domain_unavailable' | 'ses_unavailable' | 'ses_identity' | 'ses_dkim' | 'ses_account' | 'ses_events' | 'ses_mail_from' | 'smtp_failed'
  | 'feedback_denied' | 'feedback_unavailable' | 'feedback_lost'
  // Nothing is wrong: the last good check, or the last notification, is only too old, the new one is on its way,
  // or the day's limit for automatic checks is reached.
  | 'stale' | 'feedback' | 'feedback_waiting' | 'limit';
// These settle themselves for an approved email that is due (the limit the next day), so they do not stop an approval.
export const SENDER_RENEWS: ReadonlySet<SenderProblem> = new Set<SenderProblem>(['stale', 'feedback', 'feedback_waiting', 'limit']);
// The message whose signed notification shows that Amazon's feedback reaches Ryzevo. Ryzevo or a person publishes it.
export const FEEDBACK_CHECK_MESSAGE = '{"eventType":"RyzevoFeedbackCheck"}';
export const SENDER_CHECK_LIMITS = {
  // Both daily limits are shared with the check buttons; this many are left for a person.
  keepForPeople: 5,
  // One worker renews a project's checks at a time; after a crash the next one may start this much later.
  leaseMinutes: 10, retryMinutes: 60,
  // How long the signed notification of a published check message is awaited before the panel says it did not come back.
  feedbackMinutes: 10,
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
  feedback_first: [`Amazon’dan bu ayarlarla henüz imzalı bildirim gelmedi; geri dönen e-postaları göremeyebiliriz. İlk kontrol mesajını Amazon SNS konunuzda siz yayımlayın: ${FEEDBACK_CHECK_MESSAGE}`, `No signed notification has come from Amazon with these settings yet, so bounced emails might be missed. Publish the first check message in your Amazon SNS topic yourself: ${FEEDBACK_CHECK_MESSAGE}`],
  domain_expired: [`DNS değeri 7 gün boyunca alan adınızda bulunamadı ve süresi doldu. ${PLACE[0]} bölümünde “DNS değerini yenile”ye basın, yeni TXT kaydını alan adınıza ekleyip kontrol edin.`, `The DNS value was not found on your domain for 7 days and has expired. Press “Renew DNS value” in ${PLACE[1]}, add the new TXT record to your domain and check it.`],
  domain_missing: ['Alan adınızda Ryzevo’nun TXT kaydı bulunamadı. Kaydı DNS’e geri ekleyin; bekleyen e-posta varsa her saat yeniden bakılır.', 'Ryzevo’s TXT record was not found on your domain. Add it back to your DNS; while an email waits, it is looked up again every hour.'],
  domain_unavailable: ['Alan adınızın DNS sunucusu yanıt vermedi. Bekleyen e-posta varsa bir saat sonra yeniden denenir.', 'Your domain’s DNS server did not answer. While an email waits, it is tried again an hour later.'],
  ses_unavailable: ['Amazon SES kontrol edilemedi: AWS yanıt vermedi veya anahtarın okuma izni kalkmış. AWS’de anahtarı ve izinlerini kontrol edin; bekleyen e-posta varsa bir saat sonra yeniden denenir.', 'Amazon SES could not be checked: AWS did not answer or the key lost its read permission. Check the key and its permissions in AWS; while an email waits, it is tried again an hour later.'],
  ses_identity: ['Amazon SES alan adınızı doğrulanmış göstermiyor. SES konsolunda alan adını doğrulayın.', 'Amazon SES does not show your domain as verified. Verify the domain in the SES console.'],
  ses_dkim: ['Amazon SES’te DKIM imzası çalışmıyor. SES konsolundaki DKIM kayıtlarını DNS’inize ekleyin.', 'DKIM signing does not work in Amazon SES. Add the DKIM records from the SES console to your DNS.'],
  ses_account: ['Amazon SES hesabınızda gönderim kapalı veya hesap incelemede. SES konsolunda hesabın durumuna bakın.', 'Sending is off in your Amazon SES account, or the account is under review. Look at the account’s status in the SES console.'],
  ses_events: ['Amazon SES teslim, geri dönme ve şikâyet bildirimlerini göndermiyor. Configuration set’inizde SNS hedefini açın.', 'Amazon SES does not send delivery, bounce and complaint notifications. Turn on the SNS destination in your configuration set.'],
  ses_mail_from: ['Amazon SES’te özel MAIL FROM alan adı doğrulanmadı. SES konsolunda kayıtlarını tamamlayın.', 'The custom MAIL FROM domain is not verified in Amazon SES. Complete its records in the SES console.'],
  smtp_failed: ['E-posta sunucusuna girilemedi: parola yanlış olabilir veya bağlantı kesik. Proje ayarları → Bağlantılar’da bilgileri kontrol edip “Erişimi test et”e basın.', 'Signing in to the email server failed: the password may be wrong or the connection is down. Check the details in Project settings → Connections and press “Test access”.'],
  feedback_denied: [`Amazon anahtarınızın SNS konunuza mesaj yayımlama izni yok. AWS IAM’de bu anahtarın kullanıcısına, yalnız bu konu için sns:Publish iznini ekleyin; bekleyen e-posta varsa her saat yeniden denenir. İsterseniz mesajı konunuzda elle de yayımlayabilirsiniz: ${FEEDBACK_CHECK_MESSAGE}`, `Your Amazon key may not publish to your SNS topic. In AWS IAM, give this key’s user the sns:Publish permission for this topic only; while an email waits, it is tried again every hour. You can also publish the message in your topic by hand: ${FEEDBACK_CHECK_MESSAGE}`],
  feedback_unavailable: [`Kontrol mesajı Amazon SNS’e gönderilemedi: AWS yanıt vermedi ya da anahtarı veya konuyu kabul etmedi. AWS’de anahtarı ve SNS konunuzu kontrol edin; bekleyen e-posta varsa bir saat sonra yeniden denenir. İsterseniz mesajı konunuzda elle de yayımlayabilirsiniz: ${FEEDBACK_CHECK_MESSAGE}`, `The check message could not be sent to Amazon SNS: AWS did not answer, or did not accept the key or the topic. Check the key and your SNS topic in AWS; while an email waits, it is tried again an hour later. You can also publish the message in your topic by hand: ${FEEDBACK_CHECK_MESSAGE}`],
  feedback_lost: [`Kontrol mesajı Amazon SNS’e gitti ama imzalı bildirimi Ryzevo’ya dönmedi. Amazon SNS’te konunuzun HTTPS aboneliği onaylı mı ve adresi ${PLACE[0]} bölümündeki SNS adresiyle aynı mı, kontrol edin; bekleyen e-posta varsa her saat yeniden denenir.`, `The check message reached Amazon SNS, but its signed notification did not come back to Ryzevo. In Amazon SNS, check that your topic’s HTTPS subscription is confirmed and that its address is the SNS endpoint shown in ${PLACE[1]}; while an email waits, it is tried again every hour.`],
  feedback: [`Son 24 saatte Amazon’dan bildirim gelmedi; hafta sonundan sonra bu olağandır. Onayladığınız bir e-posta gideceği zaman Ryzevo kontrol mesajını SNS konunuzda kendisi yayımlar; e-posta, Amazon’un imzalı bildirimi gelince gider. Bunun için Amazon anahtarınızın o konuda sns:Publish izni olmalı.`, `No notification came from Amazon in the last 24 hours; after a weekend this is normal. When an email you approved is about to go, Ryzevo publishes the check message in your SNS topic itself, and the email goes once Amazon’s signed notification arrives. Your Amazon key needs the sns:Publish permission on that topic for this.`],
  feedback_waiting: ['Kontrol mesajı Amazon SNS’e gitti, imzalı bildirimin dönmesi bekleniyor. Bekleyen e-posta, bildirim gelince gider.', 'The check message went to Amazon SNS and its signed notification is awaited. The waiting email goes once it arrives.'],
  stale: [`Son kontroller iyiydi ama süreleri doldu. Onayladığınız bir e-posta gitmeden hemen önce Ryzevo bunları kendisi yeniler; sizin bir şey yapmanız gerekmez.`, `The last checks were fine but have run out. Ryzevo renews them itself right before an email you approved goes out; there is nothing for you to do.`],
  limit: [`Kontroller bugünkü otomatik yenileme sınırına ulaştı. Yarın kendiliğinden devam eder; onayladığınız e-postalar ondan sonra gider. Beklemek istemezseniz siz yenileyin: ${BY_HAND[0]}.`, `The checks reached today’s limit for automatic renewal. It continues by itself tomorrow, and the emails you approved go after that. If you do not want to wait, renew them yourself: ${BY_HAND[1]}.`],
};
