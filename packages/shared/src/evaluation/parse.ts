import { UsState } from '../ledger';
import {
  EXTRACTION_SCHEMA,
  type Annotation,
  type Extraction,
  type Range,
  type RequirementGroup,
  type Strength,
} from './extraction';

/**
 * First guess at the facts in a pasted posting, from plain rules. It is a starting point for the
 * reader: always partial and unreviewed, so nothing can be cleared on its word. The text is only
 * ever matched against, never followed.
 */

export const PARSER = 'plain-rules/1';

type Draft = Annotation extends infer A
  ? A extends Annotation
    ? Omit<A, 'id' | 'evidence'>
    : never
  : never;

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
const NUMBER: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

/** Codes of the US states a text names. */
export function statesIn(line: string): string[] {
  const found = new Set<string>();
  const lower = line.toLowerCase();
  // The longer name first, so West Virginia is not also Virginia.
  let rest = lower;
  for (const [name, code] of Object.entries(STATE_NAMES).sort(([a], [b]) => b.length - a.length)) {
    if (new RegExp(`\\b${name}\\b`).test(rest)) {
      found.add(code);
      rest = rest.replaceAll(name, ' ');
    }
  }
  for (const m of line.matchAll(/\b[A-Z]{2}\b/g)) {
    if (UsState.safeParse(m[0]).success && !['OR', 'IN', 'ME', 'OK', 'HI'].includes(m[0]))
      found.add(m[0]);
    else if (UsState.safeParse(m[0]).success && /,\s*$/.test(line.slice(0, m.index)))
      found.add(m[0]);
  }
  return [...found].sort();
}

/** Words that turn a named place around, or point somewhere without naming it. */
export const ELSEWHERE =
  /\b(except\w*|exclud\w*|outside|other|rest|not|non|elsewhere|but|besides|beyond|apart|aside|without|minus)\b/i;
const PLACES =
  /\b(us|u\.s\.|usa|united states|states?|locations?|areas?|regions?|markets?|cities|country)\b/i;
const PAY_LABEL =
  /^(the|your|our|for|this|role|position|job|is|and|of|in|usd|us|remote|nationwide|estimated|expected|target|starting|new|hire|annual|annualized|yearly|monthly|weekly|daily|hourly|base|total|cash|ote|contract|pay|salary|wage|compensation|rate|range|band|budget|up|to|max|maximum|min|minimum|from|between|[^a-z]*)$/i;

/**
 * Where the pay on a line applies, or null when the line does not limit it. State codes when they
 * are all there is to say. Otherwise the line's own words, so "outside Ohio" never becomes Ohio.
 */
function payPlace(line: string, figure: RegExpExecArray): string | null {
  const before = line.slice(0, figure.index);
  const after = line.slice(figure.index + figure[0].length);
  const states = statesIn(line);
  const label = /^([^:]+):/.exec(before)?.[1]!.trim() ?? null;
  // One figure is read per line. With several, which place it belongs to is not certain.
  if (states.length && /[$€£]\s?\d/.test(after)) return `Not clear: ${states.join(', ')}`;
  const rest = `${before} ${after}`;
  if (ELSEWHERE.test(rest) && (states.length || PLACES.test(rest) || /elsewhere/i.test(rest))) {
    const words = label !== null && ELSEWHERE.test(label) ? label : rest;
    const plain = words
      .replace(/\s+/g, ' ')
      .replace(/^[\s:;,.–-]+|[\s:;,.–-]+$/g, '')
      .trim();
    return plain.length <= 200 ? plain : `Not clear: ${states.join(', ') || 'places'}`;
  }
  if (states.length) return states.join(', ');
  // "Tier 1" or "Canada" limits the figure too, even though it names no state.
  const foreign = label?.split(/[\s/()]+/).some((w) => !PAY_LABEL.test(w));
  return foreign ? label!.slice(0, 200) : null;
}

function seniority(title: string) {
  const t = title.toLowerCase();
  const table = [
    [/\bintern(ship)?\b/, 'intern'],
    [/\b(junior|jr|entry[- ]level|associate)\b/, 'junior'],
    [/\bprincipal\b/, 'principal'],
    [/\bstaff\b/, 'staff'],
    [/\bdirector\b/, 'director'],
    [/\bmanager\b/, 'manager'],
    [/\blead\b/, 'lead'],
    [/\b(senior|sr)\b/, 'senior'],
    [/\b(mid|intermediate)\b/, 'mid'],
  ] as const;
  return table.find(([re]) => re.test(t))?.[1] ?? 'unstated';
}

const amount = (raw: string, k: string | undefined) => {
  const n = raw.replaceAll(',', '');
  return k ? String(Number(n) * 1000) : n;
};

/** Every fact one line states. Several facts may share a line. */
function read(line: string, strength: Strength): Draft[] {
  const out: Draft[] = [];
  const l = line.toLowerCase();
  const own: Strength = /\b(preferred|nice to have|a plus|bonus|ideally)\b/.test(l)
    ? 'preferred'
    : /\b(must|required|requires|mandatory|minimum|at least)\b/.test(l)
      ? 'required'
      : strength;

  const years =
    /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s*\+?\s*(?:or more )?years?\b(?:['’])?(.*)/i.exec(
      line,
    );
  if (years) {
    const n = NUMBER[years[1]!.toLowerCase()] ?? Number(years[1]);
    const what =
      /\b(?:in|with|of|using|writing)\s+(?:(?:professional|production|hands-on|paid)\s+)?([A-Z][\w+#.]*)/.exec(
        years[2]!,
      );
    out.push({
      kind: 'requirement',
      strength: own,
      needs: {
        test: 'experience',
        competency: what ? what[1]!.replace(/\.$/, '') : null,
        months: n * 12,
        wording: /\b(typically|usually|generally|around|about)\b/.test(l) ? 'typical' : 'at_least',
      },
    });
  }
  const degree = (
    [
      ['doctorate', /\b(ph\.?d|doctorate)\b/],
      ['master', /\b(master['’]?s|m\.?s\.? degree|graduate degree)\b/],
      [
        'bachelor',
        /\b(bachelor['’]?s?|b\.?s\.?c?\.? (?:degree|in)|undergraduate degree|college degree)\b/,
      ],
    ] as const
  ).find(([, re]) => re.test(l));
  if (degree) {
    const field =
      /\b(?:degree|master['’]?s|bachelor['’]?s?|ph\.?d\.?|doctorate|science|arts)\s+in\s+([a-z][a-z ]*?)(?=\s+(?:or|and|with|from|is|required|preferred|plus)\b|[^a-z ]|$)/i.exec(
        line,
      );
    out.push({
      kind: 'requirement',
      strength: own,
      needs: { test: 'education', level: degree[0], field: field?.[1]!.slice(0, 200) ?? null },
    });
  }
  if (/\b(licen[cs]ed?|licensure)\b/.test(l) && !/software licen/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: own,
      needs: { test: 'credential', name: line.trim().slice(0, 200), type: 'license' },
    });
  }
  if (/\bsecurity clearance\b/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: own,
      needs: { test: 'credential', name: 'Security clearance', type: 'clearance' },
    });
  }
  if (/\b(no|not|without|unable to)\b.*\bsponsor/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: 'required',
      needs: { test: 'authorization', what: 'no_sponsorship' },
    });
  } else if (/\bauthorized to work\b/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: 'required',
      needs: { test: 'authorization', what: 'work_authorization' },
    });
  }

  const pay =
    /([$€£])\s?(\d[\d,]*(?:\.\d+)?)\s?(k)?(?:\s*(?:-|–|—|to)\s*[$€£]?\s?(\d[\d,]*(?:\.\d+)?)\s?(k)?)?/i.exec(
      line,
    );
  if (pay) {
    const currency = { $: 'USD', '€': 'EUR', '£': 'GBP' }[pay[1]!]!;
    const low = amount(pay[2]!, pay[3] ?? (pay[4] ? pay[5] : undefined));
    const high = pay[4] ? amount(pay[4], pay[5]) : null;
    const upTo = /\b(up to|maximum|max)\b/.test(l);
    const period = /\b(hour|hr|hourly)\b|\/h/.test(l)
      ? 'hour'
      : /\bday\b/.test(l)
        ? 'day'
        : /\bmonth/.test(l)
          ? 'month'
          : /\bweek/.test(l)
            ? 'week'
            : 'year';
    out.push({
      kind: 'pay',
      min: upTo && !high ? null : low,
      max: high ?? (upTo ? low : null),
      currency,
      basis: /\b(total|ote)\b/.test(l) ? 'total' : /\bcontract\b/.test(l) ? 'contract' : 'base',
      period,
      top: upTo ? 'maximum' : 'target',
      location: payPlace(line, pay),
    });
  }

  const mode = /\bhybrid\b/.test(l)
    ? 'hybrid'
    : /\b(on-?site|in[- ]office|in the office)\b/.test(l)
      ? 'onsite'
      : /\bremote(ly)?\b/.test(l)
        ? 'remote'
        : null;
  if (mode) {
    const states = statesIn(line);
    const residence = !states.length
      ? /\b(anywhere in the (us|u\.s\.|united states)|us-?wide|nationwide)\b/.test(l)
        ? { rule: 'anywhere_us' as const }
        : { rule: 'unspecified' as const }
      : /\b(except|excluding|not available in|not in|other than|outside)\b/.test(l)
        ? { rule: 'except' as const, states }
        : ELSEWHERE.test(l)
          ? { rule: 'unspecified' as const }
          : /\bonly\b/.test(l)
            ? { rule: 'only' as const, states }
            : { rule: 'including' as const, states };
    out.push({ kind: 'location', mode, residence });
  }

  if (
    /\b(confidential client|undisclosed (client|employer)|client name (is )?(withheld|confidential)|name (will be )?(shared|disclosed) (after|upon))\b/.test(
      l,
    )
  ) {
    out.push({ kind: 'party_withheld', role: 'end_client' });
  }
  if (/\b(our client|on behalf of (a|our) client)\b/.test(l))
    out.push({ kind: 'hiring_for', value: 'client' });
  if (/\bon-?call\b/.test(l)) {
    out.push({
      kind: 'workload',
      what: 'on_call',
      value: null,
      obligation: /\b(required|must|rotation)\b/.test(l) ? 'required' : 'unclear',
    });
  }
  if (/\bweekends?\b/.test(l)) {
    out.push({
      kind: 'workload',
      what: 'weekend_work',
      value: null,
      obligation: /\b(required|must)\b/.test(l) ? 'required' : 'unclear',
    });
  }
  const hours = /\b(\d{2,3})\s*\+?\s*(?:hours|hrs)\s*(?:a|per|\/)\s*week\b/i.exec(line);
  if (hours)
    out.push({
      kind: 'workload',
      what: 'typical_hours',
      value: Number(hours[1]),
      obligation: 'required',
    });
  return out;
}

/** "Bachelor's degree or 5 years of experience": both halves came from one line joined by "or". */
const joinsByOr = (line: string) => /\bor\b(?! more\b)/i.test(line);

export function parsePosting(text: string): Extraction {
  const annotations: Annotation[] = [];
  const groups: RequirementGroup[] = [];
  let strength: Strength = 'unclear';
  let titled = false;
  let start = 0;
  text.split('\n').forEach((raw, i) => {
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    const at: Range = { start: start + lead, end: start + lead + body.length };
    start += raw.length + 1;
    if (!body) return;
    const add = (d: Draft) => {
      const id = `p${i + 1}-${annotations.length + 1}`;
      annotations.push({ ...d, id, evidence: [at] } as Annotation);
      return id;
    };
    const heading = body
      .replace(/^[#*\s]+/, '')
      .replace(/[:*\s]+$/, '')
      .toLowerCase();
    if (
      /^(minimum |basic |required )?(requirements|qualifications)$|^(what you('ll)? (need|bring)|must have)$/.test(
        heading,
      )
    ) {
      strength = 'required';
      return;
    }
    if (/^(preferred( qualifications| skills)?|nice to have|bonus( points)?)$/.test(heading)) {
      strength = 'preferred';
      return;
    }
    if (
      /^(responsibilities|about( the role| us)?|benefits|what you('ll)? do|duties|compensation|location)$/.test(
        heading,
      )
    ) {
      strength = 'unclear';
      return;
    }
    if (!titled && body.length <= 120 && !/[.!?]$/.test(body)) {
      titled = true;
      add({ kind: 'title', where: 'advertised', seniority: seniority(body) });
      return;
    }
    const link = /https?:\/\/[^\s<>"')]+/.exec(raw);
    const named = /^(company|employer|hiring organization|client|end client)\s*:\s*(.+)$/i.exec(
      body,
    );
    if (named && !/confidential|undisclosed|withheld/i.test(named[2]!)) {
      add({
        kind: 'party',
        role: /client/i.test(named[1]!) ? 'end_client' : 'employer',
        name: named[2]!.trim().slice(0, 200),
      });
      return;
    }
    if (link && /\b(original|apply (at|on)|full posting)\b/i.test(body)) {
      const s = at.start - lead + link.index;
      const id = `p${i + 1}-${annotations.length + 1}`;
      annotations.push({
        kind: 'original_link',
        id,
        evidence: [{ start: s, end: s + link[0].length }],
      });
      return;
    }
    const ids = read(body, strength).map((d) => ({ d, id: add(d) }));
    const tests = ids.filter(({ d }) => d.kind === 'requirement');
    if (tests.length > 1 && joinsByOr(body)) {
      groups.push({
        id: `g${i + 1}`,
        op: 'any',
        strength: (tests[0]!.d as Extract<Draft, { kind: 'requirement' }>).strength,
        members: tests.map((t) => t.id),
      });
    }
  });
  return {
    schema: EXTRACTION_SCHEMA,
    method: 'parser',
    producer: PARSER,
    reviewed: false,
    form: 'listing',
    completeness: 'partial',
    annotations,
    groups,
    ignored: [],
  };
}
