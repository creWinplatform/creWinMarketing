// Handing approved companies over to PortFifty (docs/RYZEVO-PORTFIFTY.md). Ryzevo finds and approves companies and sells
// in Türkiye; PortFifty sells to companies abroad. A company is worked on in one of the two at a time, so a handed-over
// company gets no sales email from Ryzevo until the team takes it back. Pure data shared by the server and the browser.
export const HOME_COUNTRY = 'TR';
export const HANDOVER_BATCHES = 5;
// Why an approved company stays here: its sale already started in Ryzevo, it asked never to be contacted again, or it
// has no website (PortFifty recognises a company by its web address).
export type HeldReason = 'started' | 'suppressed' | 'no_site';
export type HandoverCountry = { code: string | null; companies: { id: string; company: string }[] };
export type HandoverBatch = { id: string; at: string; companies: number; contacts: number };
export type HandoverSnapshot = {
  // Companies that can go, by country (null: not written or not recognised), and how many stay and why.
  ready: HandoverCountry[]; held: Record<HeldReason, number>;
  // The latest handovers whose files can be downloaded (again), and every handed-over company on the list with its date.
  batches: HandoverBatch[]; handedOver: Record<string, string>; canHandOver: boolean; canTakeBack: boolean;
};
export type HandoverFileKind = 'companies' | 'contacts';
// The whole file as text (with its byte order mark), ready to be saved.
export type HandoverFile = { name: string; csv: string; rows: number };
