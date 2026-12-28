// Sales assistant, after the first answer: the team's own booking page, a proposal draft with a shareable link, how
// companies are shared out in the team, and the data-keeping rules. Pure data shared by the server and the browser.
type Pair = [string, string];
// newDays: how long a booking counts as new in the team's alerts and in the booking list.
export const BOOKING_LIMITS = { durations: [15, 30, 45, 60] as const, perDay: 20, slots: 200, note: 500, newDays: 3 } as const;
export type BookingSettings = { enabled: boolean; title: string; durationMin: number; weekdays: number[]; startHour: number; endHour: number; noticeHours: number; horizonDays: number };
export const DEFAULT_BOOKING: BookingSettings = { enabled: false, title: '', durationMin: 30, weekdays: [1, 2, 3, 4, 5], startHour: 10, endHour: 17, noticeHours: 12, horizonDays: 14 };
export type BookingView = { id: string; startsAt: string; endsAt: string; name: string; email: string; company: string; note: string; prospectId: string | null; state: 'booked' | 'cancelled'; isNew: boolean };
export type BookingSnapshot = { settings: BookingSettings; link: string | null; upcoming: BookingView[]; canManage: boolean; canWrite: boolean };
// A booking page's address on this server, opened in the visitor's language, and the key inside a pasted booking link.
export const bookingPath = (key: string, language: 'tr' | 'en') => `/randevu#k=${key}&lang=${language}`;
export const bookingKeyIn = (text: string) => /(?:^|[#&]k=)(rzb_[A-Za-z0-9_-]{24})(?=$|&)/.exec(text.trim())?.[1] || null;
// The team's booking card (B2B prospects → Sales settings), opened from an alert or the job guide.
export const BOOKING_CARD = '/?tab=campaigns&campaignView=prospects&section=booking';
// The public booking page (no session).
// consumer: the business sells to people (a clinic, salon or shop), so the page speaks of an appointment, not a meeting.
export type PublicBooking = { title: string; project: string; website: string; durationMin: number; timezone: string; slots: string[]; language: 'tr' | 'en'; primary: string; accent: string; logo: string | null; consumer: boolean };
export const BOOKING_NOTICE: Pair = [
  'Adınız, e-posta adresiniz, firmanız ve notunuz yalnız bu görüşmeyi planlamak ve sizinle iletişim kurmak için, randevu verdiğiniz işletmeye iletilir. Ayrıntılar için işletmenin aydınlatma metnine bakın.',
  'Your name, email address, company and note are passed only to the business you are booking with, to plan this meeting and contact you. See the business’s privacy notice for details.',
];
// The same notice for a consumer booking (clinic, salon, shop): no company field, an appointment rather than a meeting.
export const BOOKING_NOTICE_CONSUMER: Pair = [
  'Adınız, e-posta adresiniz ve notunuz yalnız bu randevuyu planlamak ve sizinle iletişim kurmak için, randevu aldığınız işletmeye iletilir. Ayrıntılar için işletmenin aydınlatma metnine bakın.',
  'Your name, email address and note are passed only to the business you are booking with, to plan this appointment and contact you. See the business’s privacy notice for details.',
];

// successMetrics: agreed with the customer before a trial or start (Y Combinator: agree the success metrics first).
// language: the customer's; the page with its headings opens in it.
export type ProposalContent = { language: 'tr' | 'en'; title: string; summary: string; needs: string[]; solution: string; scope: string[]; successMetrics: string[]; timeline: string; price: string; nextStep: string };
export const PROPOSAL_LIMITS = { title: 120, text: 1200, item: 240, items: 8, price: 200, days: 60, perDay: 30 } as const;
export type ProposalView = { content: ProposalContent; source: 'ai' | 'template' | 'human'; shared: { active: boolean; views: number; lastViewedAt: string | null; expiresAt: string } | null; revision: number; updatedAt: string };
export type PublicProposal = { language: 'tr' | 'en'; company: string; content: ProposalContent; createdAt: string; sender: { name: string; website: string; primary: string; accent: string; logo: string | null }; booking: string | null };

export type AssignMode = 'manual' | 'round_robin' | 'by_sector';
export type AssignRule = { sector: string; userId: string };
export type SalesMember = { id: string; username: string };
export const RETENTION_MONTHS = [0, 3, 6, 12] as const;
// A privacy notice the team can publish for B2B outreach; the project fills in its own details.
export const PRIVACY_TEMPLATE: Pair = [
  '{name} ({website}), iş birliği fırsatları için işletmelerle iletişime geçerken firmaların kendi sitelerinde, haritalarda veya iş rehberlerinde yayımladığı kurumsal iletişim bilgilerini ve bu firmaların çalışanlarının iş iletişim bilgilerini işler. Bu veriler 6698 sayılı KVKK’nın 5/2-f maddesi (meşru menfaat) kapsamında, yalnız iş teklifi sunmak ve yanıtlarınızı takip etmek amacıyla, {months} süreyle saklanır. Her e-postadaki bağlantıyla veya yanıt vererek iletişimi istediğiniz an durdurabilir; KVKK 11. maddedeki haklarınız için {website} üzerinden bize ulaşabilirsiniz.',
  '{name} ({website}) processes the business contact details companies publish on their own sites, on maps or in business directories, and the work contact details of their employees, when contacting businesses about cooperation. This data is kept for {months} on the basis of legitimate interest, only to offer our services and follow up your answers. You can stop the contact at any time with the link in every email or by replying; for your other rights, contact us through {website}.',
];
