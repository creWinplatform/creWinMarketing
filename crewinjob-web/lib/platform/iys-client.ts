import 'server-only';
import type { IysAnyChannel, IysEnvironment, IysRecipientType, IysSource, IysStatus } from './iys-types';

// A thin client for the İYS brand API. Paths, fields and error codes follow İYS's own documentation
// (apidocs.iys.org.tr, version 3.2.4 of 9 November 2026, read on 27 December 2026). It does not say what the status query
// answers for an address without a record: see status(). Secrets never appear in errors.
export const IYS_BASE: Record<IysEnvironment, string> = { production: 'https://api.iys.org.tr', sandbox: 'https://api.sandbox.iys.org.tr' };
export type IysCredentials = { username: string; password: string; iysCode: string; brandCode: string; environment: IysEnvironment };
export type IysTransport = (request: { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; body: unknown }>;
// A merchant's first record needs neither a source nor a date, since no consent was given; every other record has both.
export type IysConsent = { recipient: string; type: IysAnyChannel; status: IysStatus; source?: IysSource | string; consentDate?: string; recipientType?: IysRecipientType };
export class IysError extends Error {
  // detail: İYS's own error code (such as H175), when it gave one.
  constructor(public code: 'auth' | 'brand' | 'rejected' | 'unavailable' | 'format', message: string, public detail = '') { super(message); }
}
export const fetchTransport: IysTransport = async request => {
  const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body, signal: AbortSignal.timeout(15000), cache: 'no-store' });
  // An empty answer is null; one that is not JSON stays text, so it is not taken for an empty one.
  const text = await response.text(); let body: unknown = null; try { body = text.trim() ? JSON.parse(text) : null; } catch { body = text.slice(0, 200); }
  return { status: response.status, body };
};
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const errorCode = (body: unknown) => { const errors = record(body).errors, first = Array.isArray(errors) ? record(errors[0]) : {}; return typeof first.code === 'string' ? first.code.slice(0, 40) : ''; };
const empty = (body: unknown) => body === null || typeof body === 'object' && !Object.keys(body as object).length;
// 404 answers that are about the İYS user's rights or codes, not about a missing record.
const NOT_A_MISSING_RECORD = new Set(['H129', 'H268', 'H355']);

export class IysClient {
  private token = '';
  private signing: Promise<void> | null = null;
  constructor(private credentials: IysCredentials, private transport: IysTransport = fetchTransport) {}
  private url(path: string) { return IYS_BASE[this.credentials.environment] + path; }
  private brandPath(suffix: string) { return `/sps/${encodeURIComponent(this.credentials.iysCode)}/brands/${encodeURIComponent(this.credentials.brandCode)}${suffix}`; }
  private async send(method: 'GET' | 'POST', path: string, body?: unknown, auth = true) {
    let response: { status: number; body: unknown };
    try { response = await this.transport({ method, url: this.url(path), headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(auth ? { Authorization: `Bearer ${this.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch { throw new IysError('unavailable', 'İYS’ye ulaşılamadı.'); }
    return response;
  }
  async login() {
    const response = await this.send('POST', '/oauth2/token', { username: this.credentials.username, password: this.credentials.password, grant_type: 'password' }, false);
    const token = record(response.body).access_token;
    if (response.status === 401 || response.status === 400 || response.status === 403) throw new IysError('auth', 'İYS kullanıcı adı veya şifresi kabul edilmedi.');
    if (response.status !== 200 || typeof token !== 'string' || !token) throw new IysError('unavailable', 'İYS oturumu açılamadı.');
    this.token = token;
  }
  // Requests that run side by side share one sign-in: İYS allows 100 an hour.
  private signIn() { return this.signing ||= this.login().finally(() => { this.signing = null; }); }
  // One request with the current token; an expired token is renewed once.
  private async call(method: 'GET' | 'POST', path: string, body?: unknown) {
    if (!this.token) await this.signIn();
    const used = this.token; let response = await this.send(method, path, body);
    if (response.status === 401) { if (this.token === used) await this.signIn(); response = await this.send(method, path, body); }
    if (response.status >= 500 || response.status === 429) throw new IysError('unavailable', `İYS geçici olarak yanıt vermedi (${response.status}).`);
    return response;
  }
  // The brand code must be one of the account's brands.
  async verify() {
    const response = await this.call('GET', `/sps/${encodeURIComponent(this.credentials.iysCode)}/brands`);
    if (response.status === 403 || response.status === 404) throw new IysError('brand', 'İYS kodu bu kullanıcıya ait değil.');
    const list = Array.isArray(response.body) ? response.body : Array.isArray(record(response.body).list) ? record(response.body).list as unknown[] : null;
    if (response.status !== 200 || !list) throw new IysError('format', 'İYS marka listesi okunamadı.');
    if (!list.some(item => String(record(item).brandCode) === this.credentials.brandCode)) throw new IysError('brand', 'Marka kodu bu İYS hesabında bulunamadı.');
  }
  async addConsent(consent: IysConsent) {
    const response = await this.call('POST', this.brandPath('/consents'), { ...consent, recipientType: consent.recipientType || 'BIREYSEL' });
    if (response.status === 200 || response.status === 201) { const id = record(response.body).transactionId; return { transactionId: typeof id === 'string' || typeof id === 'number' ? String(id) : null }; }
    const code = errorCode(response.body);
    // H174: İYS already holds this very status for the recipient, so there is nothing left to report.
    if (code === 'H174') return { transactionId: null };
    throw new IysError('rejected', `İYS kaydı kabul etmedi (${code || response.status}).`, code);
  }
  // The current consent of one recipient for one channel; null when İYS has none. A merchant without a record is
  // registered on the strength of this null, and an ONAY sent over a rejection would replace it. So only a plain "not
  // found" or an empty answer counts as none; anything else is an error and the message waits.
  async status(recipient: string, type: IysAnyChannel, recipientType: IysRecipientType = 'BIREYSEL'): Promise<{ status: IysStatus; consentDate: string | null; source: string | null } | null> {
    const response = await this.call('POST', this.brandPath('/consents/status'), { recipient, recipientType, type });
    const body = record(response.body), status = body.status, code = errorCode(response.body);
    if (response.status === 404 && !NOT_A_MISSING_RECORD.has(code) || response.status === 204 || response.status === 200 && empty(response.body)) return null;
    if (response.status !== 200 || status !== 'ONAY' && status !== 'RET') throw new IysError('format', `İYS durumu okunamadı (${code || response.status}).`, code);
    return { status, consentDate: typeof body.consentDate === 'string' ? body.consentDate : null, source: typeof body.source === 'string' ? body.source : null };
  }
  // Consent changes on İYS's side since the last cursor (recipients who changed their mind through İYS).
  async changes(after: string | null) {
    const response = await this.call('GET', this.brandPath('/consents/changes') + (after ? `?after=${encodeURIComponent(after)}` : ''));
    if (response.status !== 200) throw new IysError('format', `İYS değişiklikleri okunamadı (${response.status}).`);
    const body = record(response.body), list = Array.isArray(body.list) ? body.list : Array.isArray(response.body) ? response.body as unknown[] : [];
    const next = typeof body.after === 'string' || typeof body.after === 'number' ? String(body.after) : after;
    return { next, list: list.map(record).filter(item => typeof item.recipient === 'string' && (item.status === 'ONAY' || item.status === 'RET') && (item.type === 'EPOSTA' || item.type === 'MESAJ'))
      .map(item => ({ recipient: item.recipient as string, type: item.type as IysAnyChannel, status: item.status as IysStatus, consentDate: typeof item.consentDate === 'string' ? item.consentDate : null, recipientType: (item.recipientType === 'TACIR' ? 'TACIR' : 'BIREYSEL') as IysRecipientType })) };
  }
}
