import { z } from 'zod';
import { boardAddress, JOB_FIELD, onSharedBoard } from './verification/address';

export const AtsId = z.enum(['ashby', 'greenhouse', 'lever']);
export type AtsId = z.infer<typeof AtsId>;

export const CandidateSource = z.enum(['ashby', 'greenhouse', 'lever', 'hn', 'linkedin']);
export type CandidateSource = z.infer<typeof CandidateSource>;

/** A posting as an adapter reports it, before any judgment. */
export const Candidate = z.object({
  source: CandidateSource,
  title: z.string().min(1),
  companyName: z.string().min(1),
  /** Set when the company is in the global cache. */
  companyId: z.string().nullable().default(null),
  url: z.string().min(1),
  ats: AtsId.nullable().default(null),
  atsJobId: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  location: z.string().nullable().default(null),
  /** ISO 8601 timestamp. */
  postedAt: z.string().nullable().default(null),
  raw: z.unknown().optional(),
});
export type Candidate = z.infer<typeof Candidate>;

const isRealDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** Output of the `apply-decision@v1` prompt. `fit` orders the day's list and is never exposed by an API. */
export const Judgment = z.object({
  apply: z.boolean(),
  rationale: z.string().max(600),
  fit: z.number().int().min(1).max(5),
  pay_min: z.number().int().nullable(),
  pay_max: z.number().int().nullable(),
  currency: z.string().nullable(),
  location_mode: z.enum(['onsite', 'hybrid', 'remote']).nullable(),
  seniority: z.string().nullable(),
  application_deadline: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
    .refine(isRealDate, 'not a calendar date')
    .nullable(),
});
export type Judgment = z.infer<typeof Judgment>;

/** The same shape as a plain JSON Schema object, for structured output. */
export const JudgmentJsonSchema = z.toJSONSchema(Judgment) as Record<string, unknown>;

export const ApplicationStatus = z.enum(['pending', 'applied', 'interviewing', 'offer', 'closed']);
export type ApplicationStatus = z.infer<typeof ApplicationStatus>;

export const PendingReason = z.enum([
  'tailoring-check-failed',
  'unsupported-ats',
  'unmapped-field',
  'missing-profile-field',
  'unanswerable-question',
  'verification-timeout',
  'credential-rejected',
  'captcha-timeout',
  'unconfirmed',
  'browser-error',
  'form-rejected',
  // A required question can only be answered by disclosing demographics, identity or belief. The
  // application is closed at once: a retry would meet the same question.
  'self-identification-required',
]);
export type PendingReason = z.infer<typeof PendingReason>;

// ---------------------------------------------------------------------------------------------
// URL normalization and dedupe keys
// ---------------------------------------------------------------------------------------------

export type BoardRegion = '' | 'eu';

export interface AtsJobRef {
  ats: AtsId;
  boardSlug: string;
  atsJobId: string;
  /** 'eu' for jobs.eu.lever.co and boards.eu.greenhouse.io; '' otherwise. */
  region: BoardRegion;
}

/** Query parameters that identify the posting on a company-hosted page; everything else is tracking. */
const keptParam = (k: string) => JOB_FIELD.test(k) || k.toLowerCase() === 'ashby_jid';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const GREENHOUSE_HOST = /^(?:job-)?boards(?:\.eu)?\.greenhouse\.io$/;
const LEVER_HOST = /^jobs(?:\.eu)?\.lever\.co$/;
const ASHBY_HOST = /^jobs\.ashbyhq\.com$/;

function parse(url: string): URL | null {
  try {
    return new URL(url.trim());
  } catch {
    return null;
  }
}

const regionOf = (host: string): BoardRegion => (/\.eu\./.test(host) ? 'eu' : '');

/** `boards.greenhouse.io/embed/job_app?for=<slug>&token=<id>`: the embedded application form. */
function isGreenhouseEmbed(u: URL): boolean {
  return (
    GREENHOUSE_HOST.test(u.hostname.toLowerCase()) && /^\/embed\/job_app\/?$/i.test(u.pathname)
  );
}

/** The posting a hosted address names, if the whole of it names that one and no other. */
function refFromParsed(u: URL): AtsJobRef | null {
  const ref = refOfPath(u);
  const board = ref && boardAddress(u.href);
  if (!board || board.posting !== ref.atsJobId) return null;
  // The board's name as it is, however the address spelled it.
  return { ...ref, boardSlug: board.tenant.slice(board.tenant.indexOf(':') + 1) };
}
function refOfPath(u: URL): AtsJobRef | null {
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  const region = regionOf(host);
  let m: RegExpMatchArray | null;
  if (isGreenhouseEmbed(u)) {
    const slug = u.searchParams.get('for');
    const token = u.searchParams.get('token');
    if (slug && /^[a-z0-9][a-z0-9_.-]*$/i.test(slug) && token && /^\d+$/.test(token)) {
      return { ats: 'greenhouse', boardSlug: slug.toLowerCase(), atsJobId: token, region };
    }
    return null;
  }
  if (GREENHOUSE_HOST.test(host) && (m = path.match(/^\/([^/]+)\/jobs\/(\d+)(?:\/|$)/i))) {
    return { ats: 'greenhouse', boardSlug: m[1]!.toLowerCase(), atsJobId: m[2]!, region };
  }
  if (LEVER_HOST.test(host) && (m = path.match(new RegExp(`^/([^/]+)/(${UUID})(?:/|$)`, 'i')))) {
    return { ats: 'lever', boardSlug: m[1]!.toLowerCase(), atsJobId: m[2]!.toLowerCase(), region };
  }
  if (ASHBY_HOST.test(host) && (m = path.match(new RegExp(`^/([^/]+)/(${UUID})(?:/|$)`, 'i')))) {
    return { ats: 'ashby', boardSlug: m[1]!.toLowerCase(), atsJobId: m[2]!.toLowerCase(), region };
  }
  return null;
}

/** Whether a number is one this provider gives to postings. */
export const isAtsJobId = (ats: AtsId, id: string): boolean =>
  (ats === 'greenhouse' ? /^[1-9]\d{0,19}$/ : new RegExp(`^${UUID}$`, 'i')).test(id);

/** Recognizes the three hosted ATS URL shapes; null for anything else, or if it names two jobs. */
export function parseAtsJobUrl(url: string): AtsJobRef | null {
  const u = parse(url);
  return u ? refFromParsed(u) : null;
}
/** A link to a hosted board: its posting, `unresolved` when it is not clear which, else null. */
export function readAtsLink(url: string): AtsJobRef | 'unresolved' | null {
  const u = parse(url);
  if (!u || !onSharedBoard(u.href)) return null;
  const board = boardAddress(u.href);
  if (u.pathname === '/' || (board && board.posting === null)) return null;
  return refFromParsed(u) ?? 'unresolved';
}

/**
 * Whether the address a board gives for a posting fits it. On a shared host it has to name exactly
 * this one. An employer's own address may be anything, but no other Greenhouse number.
 */
export function fitsPosting(url: string, ref: AtsJobRef): boolean {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol)) return false;
  if (onSharedBoard(u.href)) {
    const named = refFromParsed(u);
    return named !== null && atsJobKey(named) === atsJobKey(ref);
  }
  return (
    ref.ats !== 'greenhouse' ||
    [...u.searchParams].every(([k, v]) => k.toLowerCase() !== 'gh_jid' || v === ref.atsJobId)
  );
}

/** Provider, region, board and number. Two postings are never one because of their number alone. */
export const atsJobKey = (r: AtsJobRef): string =>
  `${r.ats}${r.region ? `-${r.region}` : ''}:${r.boardSlug.toLowerCase()}/${r.atsJobId.toLowerCase()}`;

/**
 * A posting on a site that numbers its own: LinkedIn, Indeed or Hacker News. The address is rebuilt
 * from the number. `unresolved` when it looks like a job there and names none, or more than one.
 */
export function siteJob(url: string): { key: string; url: string } | 'unresolved' | null {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  const all = (...names: string[]) =>
    new Set(names.flatMap((n) => u.searchParams.getAll(n)).map((v) => v.toLowerCase()));
  const one = (ids: Set<string>, shape: RegExp) => {
    const [id] = ids;
    return ids.size === 1 && shape.test(id!) ? id! : null;
  };
  if (host === 'news.ycombinator.com') {
    if (u.pathname !== '/item') return null;
    const id = one(all('id'), /^[1-9]\d{0,19}$/);
    return id
      ? { key: `hn:${id}`, url: `https://news.ycombinator.com/item?id=${id}` }
      : 'unresolved';
  }
  const site = /^(?:[a-z0-9-]+\.)*(linkedin|indeed)\.com$/.exec(host)?.[1];
  if (site === 'linkedin') {
    const ids = all('currentJobId');
    if (/^\/(?:comm\/)?jobs\/view\//.test(u.pathname)) {
      const named = /^\/(?:comm\/)?jobs\/view\/(?:[^/]*-)?(\d{1,20})\/?$/.exec(u.pathname)?.[1];
      if (!named) return 'unresolved';
      ids.add(named);
    } else if (!/^\/(?:comm\/)?jobs\/(?:search|collections)/.test(u.pathname) || !ids.size) {
      return null;
    }
    const id = one(ids, /^\d{1,20}$/);
    return id
      ? { key: `linkedin:${id}`, url: `https://www.linkedin.com/jobs/view/${id}` }
      : 'unresolved';
  }
  if (site === 'indeed') {
    const ids = all('jk', 'vjk');
    const id = one(ids, /^[a-f0-9]{16}$/);
    if (id) return { key: `indeed:${id}`, url: `https://www.indeed.com/viewjob?jk=${id}` };
    return ids.size || /^\/(?:viewjob|rc\/clk|pagead\/clk)/.test(u.pathname) ? 'unresolved' : null;
  }
  return null;
}

/**
 * Lowercase host, no fragment, no trailing slash, query stripped except posting-id parameters.
 * A recognized ATS URL is cut back to board and job id (so `/apply` and tracking suffixes agree).
 * Input that is not a URL is returned trimmed.
 */
export function normalizeJobUrl(url: string): string {
  const u = parse(url);
  if (!u) return url.trim();
  const ref = refFromParsed(u);
  const origin = `${u.protocol}//${u.host.toLowerCase()}`;
  if (ref && isGreenhouseEmbed(u)) {
    return `${origin}/embed/job_app?for=${encodeURIComponent(ref.boardSlug)}&token=${ref.atsJobId}`;
  }
  if (ref) {
    const segments = u.pathname.split('/').filter(Boolean);
    const keep = ref.ats === 'greenhouse' ? segments.slice(0, 3) : segments.slice(0, 2);
    const plain = keep.map((p) => encodeURIComponent(decodeURIComponent(p)));
    return `${origin}/${plain.join('/')}`.replace(/\/+$/, '');
  }
  const kept = [...u.searchParams.entries()]
    .filter(([k]) => keptParam(k))
    .sort(([a], [b]) => a.localeCompare(b));
  const query = kept.length
    ? `?${kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`
    : '';
  const path = u.pathname.replace(/\/+$/, '');
  return `${origin}${path}${query}`;
}

export interface DedupeInput {
  ats?: AtsId | null;
  atsJobId?: string | null;
  url: string;
}

/**
 * The identity of a posting, one for discovery, leads and the application history: `atsJobKey` for a
 * hosted board, the site's own number for LinkedIn, Indeed and Hacker News, else the normalized URL.
 * When only provider and number are known, the board is not: `greenhouse:42`. Compare with
 * `sameJobKey`.
 */
export function dedupeKey(candidate: DedupeInput): string {
  const ref = parseAtsJobUrl(candidate.url);
  if (candidate.ats && candidate.atsJobId) {
    const id = candidate.atsJobId.toLowerCase();
    return ref && ref.ats === candidate.ats && ref.atsJobId === id
      ? atsJobKey(ref)
      : `${candidate.ats}:${id}`;
  }
  if (ref) return atsJobKey(ref);
  const site = siteJob(candidate.url);
  // An address that names no job, or two, is only the same as itself.
  if (site === 'unresolved') return parse(candidate.url)!.href.replace(/#.*$/, '');
  return site?.key ?? normalizeJobUrl(candidate.url);
}

const withoutBoard = (key: string): string | null => {
  const m = /^(ashby|greenhouse|lever)(?:-eu)?:[^/]+\/([^/]+)$/.exec(key);
  return m && `${m[1]}:${m[2]}`;
};
const CAREERS = /^(?:www|careers?|jobs?|join|work|hiring|apply)\.(?=[^.]+\.)/;
/**
 * An employer's own page for a Greenhouse posting, such as `acme.com/jobs?gh_jid=42`: the site, the
 * name it goes by, and the number. Null when the address gives more than one number, or stands on a
 * part of a site that somebody else may have been given, as in `acme.sites.example`.
 */
function ownPage(key: string): { site: string; name: string; id: string } | null {
  const u = parse(key);
  if (!u || !/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return null;
  if (onSharedBoard(u.href)) return null;
  const ids = new Set<string>();
  for (const [k, v] of u.searchParams) if (v && keptParam(k)) ids.add(v);
  for (const p of u.pathname.split('/')) if (/^\d+$/.test(p)) ids.add(p);
  const [id] = ids;
  const given = [...u.searchParams.keys()].some((k) => k.toLowerCase() === 'gh_jid');
  if (!given || ids.size !== 1 || !isAtsJobId('greenhouse', id!)) return null;
  const site = u.hostname.toLowerCase().replace(/\.$/, '').replace(CAREERS, '');
  const name = /^([a-z0-9-]+)\.(?:(?:com?|org|net)\.[a-z]{2}|[a-z]{2,})$/.exec(site)?.[1];
  return name ? { site, name, id: id! } : null;
}
/**
 * One posting under the employer's own address and under its board. The number has to be the same,
 * and the site has to go by the name of the board. A number alone is never enough, and a board of
 * the European region is not matched, since the employer's address does not say the region.
 */
function sameOwnPage(a: string, b: string): boolean {
  const own = ownPage(a);
  if (!own) return false;
  const other = ownPage(b);
  return other
    ? other.site === own.site && other.id === own.id
    : b === `greenhouse:${own.name}/${own.id}` || b === `greenhouse:${own.id}`;
}
/** Whether two keys are one posting. A key without a board fits its number on any board. */
export const sameJobKey = (a: string, b: string): boolean =>
  a === b ||
  withoutBoard(a) === b ||
  withoutBoard(b) === a ||
  sameOwnPage(a, b) ||
  sameOwnPage(b, a);
export const hasJobKey = (keys: Iterable<string>, key: string): boolean => {
  for (const k of keys) if (sameJobKey(k, key)) return true;
  return false;
};
