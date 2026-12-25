// JSON written by a model: sometimes fenced, sometimes with text around it, sometimes with a real line break inside a
// string or a key without its first quote (JSON.parse refuses both). Returns undefined when there is nothing usable, so
// callers can say so; a cut-off answer is never read in part.
export function parseModelJson(text: string): unknown {
  const body = text.replace(/```(?:json)?/gi, '').trim(), from = body.search(/[[{]/), to = Math.max(body.lastIndexOf(']'), body.lastIndexOf('}'));
  if (from < 0 || to < from) return undefined;
  const json = body.slice(from, to + 1);
  const lines = (value: string) => value.replace(/"(?:[^"\\]|\\[\s\S])*"/g, item => item.replace(/[ \t]*\r?\n[ \t]*/g, '\\n').replace(/\t/g, ' '));
  const keys = () => json.replace(/([{,]\s*\n\s*)([A-Za-z_]\w*)"?(\s*:)/g, '$1"$2"$3');
  for (const attempt of [() => json, () => lines(json), () => lines(keys())]) try { return JSON.parse(attempt()); } catch { /* try the next repair */ }
  return undefined;
}

// The object a prompt asked for. When the answer is mainly one list (`list` names its key), models often send the bare
// list instead of {"items":[…]}; they also put a single object into a list.
export function modelObject(text: string, list?: string): Record<string, unknown> | undefined {
  const value = parseModelJson(text), isObject = (item: unknown): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item);
  if (!Array.isArray(value)) return isObject(value) ? value : undefined;
  if (value.length === 1 && isObject(value[0]) && (!list || list in value[0])) return value[0];
  return list ? { [list]: value } : undefined;
}
