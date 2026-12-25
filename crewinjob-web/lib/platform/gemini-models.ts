// The panel's one list of Gemini models (checked against Google's price and deprecation pages on 2026-12-15).
// Client-safe: no secrets and no server imports. The agent keeps its own list in crewinjob-agent/ai-client.js.
export const TEXT_MODEL = 'gemini-3.5-flash-lite'; // default: best price for its quality ($0.30 in / $2.50 out per 1M tokens)
export const LIGHT_TEXT_MODEL = 'gemini-3.1-flash-lite'; // short, structured jobs ($0.25 / $1.50); closes on 2027-05-07 at the earliest
export const STRONG_TEXT_MODEL = 'gemini-3.8-flash'; // $0.75 / $3.75, doubles on 2027-01-01
export const IMAGE_MODEL = 'gemini-nano-banana-3'; // $0.034 per 1K image
export const IMAGE_FALLBACKS = [IMAGE_MODEL, 'gemini-nano-banana-2.1', 'gemini-3.1-flash-lite-image'] as const; // all $0.034
export const PRO_IMAGE_MODEL = 'gemini-3-pro-image'; // $0.134 per image: only when someone picks it, never as a fallback

// Closed or replaced models and what to use instead, so a saved choice or an old server setting keeps working.
const REPLACED: Record<string, string> = {
  'gemini-2.0-flash': TEXT_MODEL, 'gemini-2.0-flash-lite': LIGHT_TEXT_MODEL,
  'gemini-2.5-flash': TEXT_MODEL, 'gemini-2.5-flash-lite': LIGHT_TEXT_MODEL, 'gemini-2.5-pro': STRONG_TEXT_MODEL,
  'gemini-3-flash-preview': STRONG_TEXT_MODEL, 'gemini-3.1-pro-preview': STRONG_TEXT_MODEL,
  'gemini-2.5-flash-image': IMAGE_MODEL, 'gemini-3.1-flash-image-preview': IMAGE_MODEL, 'gemini-3.1-flash-image': IMAGE_MODEL,
  'gemini-3-pro-image-preview': PRO_IMAGE_MODEL,
};
export const currentModel = (id: string) => Object.hasOwn(REPLACED, id) ? REPLACED[id] : id;
// The platform's text model from the server setting; undefined when it is not configured.
export const platformTextModel = (env: Record<string, string | undefined> = process.env) => env.PLATFORM_GEMINI_MODEL ? currentModel(env.PLATFORM_GEMINI_MODEL) : undefined;

// The image models to try, in order: the choice first, then the equally priced fallbacks. A choice from the browser must
// be a known model; a server setting (`trusted`) may name any model.
export function imageModels(chosen?: string, trusted = false): string[] {
  const id = chosen ? currentModel(chosen) : '', known = trusted || id === PRO_IMAGE_MODEL || (IMAGE_FALLBACKS as readonly string[]).includes(id);
  return id && known ? [id, ...IMAGE_FALLBACKS.filter(item => item !== id)] : [...IMAGE_FALLBACKS];
}

// Output budget and thinking for one text request. Thinking tokens are billed as output and count towards
// maxOutputTokens, so it runs at the lowest useful level and the answer keeps its own budget on top of it.
// `think`: the job needs some reasoning (a strategy, a score); otherwise the model only writes.
export function textConfig(model: string, options: { maxOutputTokens: number; think?: boolean; json?: boolean; temperature?: number }) {
  const reason = options.think || !model.includes('lite'); // the lowest level, MINIMAL, is an error on 3.8 Flash
  // Levels exist from Gemini 3 on; an older model or an alias keeps its own default.
  const thinkingConfig = /gemini-[3-9]/.test(model) ? { thinkingLevel: reason ? 'LOW' : 'MINIMAL' } : undefined;
  const headroom = reason ? 4096 : 1024;
  // Temperature is ignored from 3.5 Flash-Lite / 3.6 Flash on and Google plans to reject it later.
  const temperature = /gemini-(?:2|3-|3\.1)/.test(model) ? options.temperature : undefined;
  return { maxOutputTokens: options.maxOutputTokens + headroom, ...(temperature === undefined ? {} : { temperature }),
    ...(options.json ? { responseMimeType: 'application/json' } : {}), ...(thinkingConfig ? { thinkingConfig } : {}) };
}

// Flash-Lite now and then drops one word of another script into a Turkish or English sentence (seen in 2 of about 150
// real answers). It is removed here; a word that came with the request, or several of them, was meant and stays.
const OTHER_SCRIPT = /(?:(?![\p{Script=Latin}\p{Script=Greek}\p{Script=Common}\p{Script=Inherited}])[\p{L}\p{M}])+/gu;
export function withoutStrayWord(text: string, request: string): string {
  const stray = text.match(OTHER_SCRIPT);
  return stray?.length === 1 && !request.includes(stray[0]) ? text.replace(stray[0], '') : text;
}

// Image request settings. The Nano Banana models think before drawing and bill it; the lowest level is enough here.
export const imageThinking = (model: string) => /nano-banana|flash-lite-image/.test(model) ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } } : {};
