import { UsState } from '../ledger';

/**
 * How `evaluation/1` read a place written in words beside a pay figure. Kept only so that saved
 * evaluations can be computed again exactly. New evaluations never read words: they use the pay
 * fact's `scope`. Do not extend this.
 */

const STATE_NAMES: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
};

/** Codes of the US states a text names, as rules 1 read them. */
function statesIn(line: string): string[] {
  const found = new Set<string>();
  let text = line.replaceAll('§', ' ');
  // The longer name first, so West Virginia is not also Virginia.
  for (const [name, code] of Object.entries(STATE_NAMES).sort(([a], [b]) => b.length - a.length)) {
    text = text.replace(new RegExp(`\\b${name}\\b`, 'gi'), () => {
      found.add(code);
      return '§';
    });
  }
  text.replace(/\b[A-Z]{2}\b/g, (code, at: number, all: string) => {
    if (!UsState.safeParse(code).success) return code;
    // These are also words, so they only count after a comma, as in "Portland, OR".
    if (WORD_CODES.includes(code) && !/,\s*$/.test(all.slice(0, at))) return code;
    found.add(code);
    return '§';
  });
  return [...found].sort();
}
const WORD_CODES = ['OR', 'IN', 'ME', 'OK', 'HI'];

const ELSEWHERE =
  /\b(except\w*|exclud\w*|outside|other|rest|not|non|elsewhere|but|besides|beyond|apart|aside|without|minus)\b/i;

export type PayArea = 'general' | 'home' | 'elsewhere' | 'unknown';

export function legacyPayArea(location: string | null, home: string | null): PayArea {
  if (location === null) return 'general';
  const words = location
    .toLowerCase()
    .replaceAll('.', '')
    .replace(/[^a-z]+/g, ' ')
    .trim();
  if (ELSEWHERE.test(words)) return 'unknown';
  if (/^((remote|us|usa|united states|nationwide|the|in|within|anywhere) ?)+$/.test(words)) {
    return 'general';
  }
  const states = location.trim() === home ? [home] : statesIn(location);
  if (home === null || !states.length) return 'unknown';
  return states.includes(home) ? 'home' : 'elsewhere';
}
