import { headingTurns, sentences } from '../evaluation/statements';

/** One sentence of a posting, with the heading it stands under. */
export interface Passage {
  words: string;
  /** The whole line, since what turns a sentence around may stand in the next one. */
  line: string;
  heading: string;
  wished: boolean;
}

const BULLET = /^\s*(?:[-*•·–—▪◦‣]|\d+[.)])\s+/;
/** A short line that ends without a full stop, and no item of a list. */
const isHeading = (line: string) =>
  !BULLET.test(line) &&
  line.length <= 80 &&
  !/^(?:at least )?\d/i.test(line) &&
  !/[.!?;,]$/.test(line) &&
  (/:$/.test(line) || (line.split(/\s+/).length <= 7 && !/:\s/.test(line)));

export function passages(text: string): Passage[] {
  const out: Passage[] = [];
  let heading = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    if (isHeading(line)) heading = line;
    const under = heading === line ? '' : heading;
    for (const s of sentences(line.replace(BULLET, ''), 0))
      out.push({
        words: s.words,
        line,
        heading: under,
        wished: headingTurns(under) === 'preferred' && !/\bideal candidate\b/i.test(under),
      });
  }
  return out;
}

/** Spaces and typographic marks aside. */
export const plain = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

export type Found = 'exact' | 'typography' | 'missing';
export const findQuote = (quote: string, text: string): Found =>
  quote.trim().length < 2
    ? 'missing'
    : text.includes(quote)
      ? 'exact'
      : plain(text).includes(plain(quote))
        ? 'typography'
        : 'missing';

/** The sentences that a quote is taken from, or that it holds. */
export function around(quote: string, all: readonly Passage[]): Passage[] {
  const parts = quote
    .split(/\r?\n/)
    .map((l) => plain(l.replace(BULLET, '')))
    .filter((l) => l.length > 1);
  return all.filter((p) => {
    const [words, line] = [plain(p.words), plain(p.line)];
    return parts.some(
      (q) =>
        words.includes(q) ||
        (q.includes(words) && line.includes(q) && words.length > 1) ||
        // A quote may begin in one sentence and end in the next.
        (line.includes(q) && overlaps(line, words, q)),
    );
  });
}
function overlaps(line: string, words: string, quote: string): boolean {
  const [a, b] = [line.indexOf(words), line.indexOf(quote)];
  return a >= 0 && a < b + quote.length && b < a + words.length;
}
