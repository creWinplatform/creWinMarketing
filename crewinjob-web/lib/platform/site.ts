// A project without a website keeps a placeholder address (the project record needs one). These helpers tell the
// placeholder from a real site, so screens say "no website" instead of showing example.com. Safe on client and server.
export const NO_WEBSITE = 'https://example.com/';
// Only the stored placeholder (and its www form); any other address, example.org included, is treated as a real site.
const PLACEHOLDER = /^(www\.)?example\.com$/i;
export function realWebsite(value: string | null | undefined): string {
  if (!value) return '';
  try { const url = new URL(value); return PLACEHOLDER.test(url.hostname) ? '' : url.href; } catch { return ''; }
}
export const hasWebsite = (value: string | null | undefined) => Boolean(realWebsite(value));
