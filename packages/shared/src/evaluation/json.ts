/** The same text for the same value, whatever order its fields were written in. */
export const compactKey = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(compactKey).join()}]`
    : v !== null && typeof v === 'object'
      ? `{${Object.entries(v)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => `${JSON.stringify(k)}:${compactKey(x)}`)
          .join()}}`
      : JSON.stringify(v);

/** Whether valid JSON gives one object the same key twice. `JSON.parse` would keep the last. */
export function repeatedKey(json: string): boolean {
  const open: (Set<string> | null)[] = [];
  const tokens = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\]]/g;
  for (let m = tokens.exec(json); m; m = tokens.exec(json)) {
    const t = m[0];
    if (t === '{') open.push(new Set());
    else if (t === '[') open.push(null);
    else if (t === '}' || t === ']') open.pop();
    else {
      const next = /\S/.exec(json.slice(tokens.lastIndex, tokens.lastIndex + 100))?.[0];
      const keys = open.at(-1);
      if (next !== ':' || !keys) continue;
      const key = JSON.parse(t) as string;
      if (keys.has(key)) return true;
      keys.add(key);
    }
  }
  return false;
}
