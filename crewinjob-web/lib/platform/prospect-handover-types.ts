// Handing approved companies over to PortFifty (docs/RYZEVO-PORTFIFTY.md). Both products are complete on their own; a team
// that uses both turns this on for its project. A company is worked on in one of the two at a time, so a company that is
// in PortFifty gets no sales email from Ryzevo until the team takes it back. Pure data shared by the server and the browser.
export const HOME_COUNTRY = 'TR';
export const HANDOVER_BATCHES = 5;
// Why an approved company stays here: its sale already started in Ryzevo, it asked never to be contacted again, or it
// has no website (PortFifty recognises a company by its web address).
export type HeldReason = 'started' | 'suppressed' | 'no_site';
export type HandoverCountry = { code: string | null; companies: { id: string; company: string }[] };
export type HandoverBatch = { id: string; at: string; companies: number; contacts: number };

// ---- PortFifty's results file: one row per company, how far its sale got there. The words are fixed on both sides. ----
export type ResultStage = 'new' | 'contacted' | 'talked' | 'meeting' | 'offer' | 'customer' | 'lost';
export const RESULT_STAGES: Record<ResultStage, [string, string]> = {
  new: ['Yeni', 'New'], contacted: ['Temas kuruldu', 'Contacted'], talked: ['Görüşüldü', 'Talked'], meeting: ['Toplantı', 'Meeting'],
  offer: ['Teklif', 'Offer'], customer: ['Müşteri', 'Customer'], lost: ['Olumsuz', 'Lost'],
};
export const RESULTS_LIMITS = { bytes: 2_000_000, rows: 20_000 } as const;
// A company that is in PortFifty. sent: handed over from here (at: when); otherwise its results file listed it (at: when
// that was uploaded). The stage and the last contact are null until a results file names the company.
export type CompanyAway = { at: string; sent: boolean; stage: ResultStage | null; lastContact: string | null; contacted: boolean; doNotContact: boolean };
// A company both products work on, left unmarked: its sale began in Ryzevo, or the team took it back by hand.
export type CompanyInBoth = { id: string; company: string; stage: ResultStage; why: 'started' | 'taken_back' };
export type ResultsSummary = {
  // companies: in the file, with a website; matched: of those, the ones on this list, by stage.
  at: string; companies: number; matched: number; stages: Record<ResultStage, number>; both: CompanyInBoth[]; doNotContact: number; noSite: number;
};
export type HandoverSnapshot = {
  // Companies that can go, by country (null: not written or not recognised), and how many stay and why.
  ready: HandoverCountry[]; held: Record<HeldReason, number>;
  // The latest handovers whose files can be downloaded (again), every company on the list that is in PortFifty, and what
  // the last results file said.
  batches: HandoverBatch[]; handedOver: Record<string, CompanyAway>; results: ResultsSummary | null;
  // offered: this teammate may turn the bridge on or off for the project (connected); the server has it switched on.
  offered: boolean; connected: boolean; canHandOver: boolean; canTakeBack: boolean;
};
export type HandoverFileKind = 'companies' | 'contacts';
// The whole file as text (with its byte order mark), ready to be saved.
export type HandoverFile = { name: string; csv: string; rows: number };
