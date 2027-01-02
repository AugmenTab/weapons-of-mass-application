import { z } from 'zod';

/**
 * What public pages say about an employer. Nothing in here knows the owner's principles: a dossier
 * describes an organization in neutral terms, for any reader. What follows from it for one person is
 * worked out by `assess`, from rules that stay on this machine.
 */

/** What a complete picture of an organization covers. */
export const Subject = z.enum([
  /** What it makes, sells or operates. */
  'business',
  /** What kind of body it is, and what it is for. */
  'purpose',
  /** Who it does that for. */
  'customers',
  /** Who owns or controls it. */
  'ownership',
  /** What it does with information about people. */
  'personal_data',
  /** Whether and how it lends, holds or moves money. */
  'finance',
  /** What it has to do with governments, and which. */
  'government',
  /** Causes and policies it promotes or funds. */
  'advocacy',
  /** Partners, investors with a role, and research agreements. */
  'partnerships',
  /** Acts on record: rulings, settlements, investigations, documented disputes. */
  'record',
]);
export type Subject = z.infer<typeof Subject>;

/** Fields of activity, wide on purpose: most employers touch one or two. */
export const FIELDS = [
  'software_infrastructure',
  'software_application',
  'developer_tools',
  'artificial_intelligence',
  'data_and_analytics',
  'cybersecurity',
  'telecommunications',
  'hardware_and_robotics',
  'education',
  'media_and_entertainment',
  'video_games',
  'gambling',
  'adult_content',
  'sexual_products',
  'dating',
  'health_care',
  'reproductive_health',
  'pharmaceuticals',
  'retail_and_marketplaces',
  'food_production',
  'animal_slaughter',
  'animal_welfare',
  'agriculture',
  'transport_and_logistics',
  'travel_and_hospitality',
  'real_estate',
  'energy',
  'manufacturing',
  'payments',
  'deposits_and_accounts',
  'consumer_lending',
  'high_cost_lending',
  'business_lending',
  'investment',
  'insurance',
  'crypto_assets',
  /** Showing or selling advertisements for others. */
  'advertising',
  /** Promoting its own products, with cookies and advertising partners as far as that takes them. */
  'own_marketing',
  /** Selling or trading information about people who can be told apart by name or otherwise. */
  'sale_of_personal_data',
  /** The same with names removed, for whoever pays: health records, purchases, movements. */
  'sale_of_deidentified_data',
  /** Following or profiling people as what a product is for. */
  'tracking_of_people',
  /** Records of how its own product or site is used, kept to run, secure or improve it. */
  'service_telemetry',
  'identity_verification',
  'defense',
  'law_enforcement',
  'domestic_government',
  'foreign_government',
  'religious_body',
  'religious_service',
  'political_party',
  /** Policy, elections or legislation beyond its own trade. */
  'political_advocacy',
  /** The rules of its own trade: comments, lobbying and court cases about them. */
  'industry_policy',
  'social_cause',
  'charity',
  'research_institution',
  'professional_services',
  'staffing',
  'other',
] as const;
export const Field = z.enum(FIELDS);
export type Field = z.infer<typeof Field>;

/** How the organization is connected to that field: the words the principles use, and `regulation`. */
export const Connection = z.enum([
  'own_activity',
  'institutional_purpose',
  'material_support',
  'direct_services',
  'procurement',
  'ownership',
  'research_agreement',
  'partnership',
  'incidental_customer',
  /** Only as its regulator, court or lawgiver. No principle speaks of it. */
  'regulation',
  'geography',
]);

/** Who put a page up. Only what somebody else says is independent of the employer. */
export const Publisher = z.enum([
  'employer',
  'parent',
  /** An investor, partner or customer: not the employer, and not without an interest. */
  'interested',
  'government',
  'reference_work',
  'press',
  'civil_society',
]);
export type Publisher = z.infer<typeof Publisher>;
export const INDEPENDENT: readonly Publisher[] = [
  'government',
  'reference_work',
  'press',
  'civil_society',
];

export const PageKind = z.enum([
  'home',
  'about',
  'products',
  'customers',
  'pricing',
  'policy',
  'privacy',
  'terms',
  'newsroom',
  'investors',
  'legal_filing',
  'enforcement',
  'encyclopedia',
  'registry',
  'directory',
  'article',
  'other',
]);

export const Source = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    id: z.string().regex(/^s\d{1,3}$/),
    url: z.url().max(2000),
    final_url: z.url().max(2000),
    publisher: Publisher,
    kind: PageKind,
    retrieved_at: z.iso.datetime(),
    /** Of the stored words. */
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    characters: z.number().int().min(1),
    /** Whether all of it was read, not only searched. */
    read_in_full: z.boolean(),
    /** Whether the stored words name the employer's own domain. Worked out here, never claimed. */
    names_domain: z.boolean().default(false),
  }),
  z.strictObject({
    ok: z.literal(false),
    id: z.string().regex(/^s\d{1,3}$/),
    url: z.url().max(2000),
    final_url: z.url().max(2000),
    publisher: Publisher,
    kind: PageKind,
    retrieved_at: z.iso.datetime(),
    failure: z.string().regex(/^[a-z_]{2,40}$/),
  }),
]);
export type Source = z.infer<typeof Source>;

export const Statement = z.strictObject({
  source: z.string().regex(/^s\d{1,3}$/),
  /** Exact words, found once in the stored text of that source. */
  quote: z.string().min(12).max(1200),
  subject: Subject,
  field: Field,
  connection: Connection,
  /** Whom it is about. */
  entity: z.enum(['employer', 'parent', 'subsidiary', 'unclear']),
  /** The unit it is limited to. Null: the organization as a whole. */
  division: z.string().trim().min(1).max(200).nullable(),
  /** `does_not`: the words deny it. `unclear`: they can be read either way. */
  says: z.enum(['does', 'does_not', 'unclear']),
  /** `described`: its own account. `documented`: a record or report of it. `alleged`: not settled. */
  standing: z.enum(['described', 'documented', 'alleged']),
  period: z.enum(['current', 'historical', 'discontinued', 'unresolved']),
  /** Whether it is a substantial part of the activity, or a side matter. */
  weight: z.enum(['central', 'material', 'minor', 'unclear']),
  /** What it says, in a few neutral words. */
  summary: z.string().trim().min(3).max(300),
});
export type Statement = z.infer<typeof Statement>;

/** What a reader has to say about each subject, also when a page says nothing on it. */
export const Look = z.strictObject({
  subject: Subject,
  /** `described`: the statements answer it. `silent`: pages were read and do not say. */
  result: z.enum(['described', 'partly', 'silent', 'not_reached']),
  note: z.string().trim().max(500),
});
/** The same as it is kept, with the pages it holds for. An earlier dossier names none, and then it
 * says nothing about any page. */
export const LookAt = Look.extend({
  sources: z
    .array(z.string().regex(/^s\d{1,3}$/))
    .max(60)
    .optional(),
});

export const DOSSIER_SCHEMA = 'woma.employer-dossier/1';
export const Dossier = z.strictObject({
  schema: z.literal(DOSSIER_SCHEMA),
  employer: z.strictObject({
    name: z.string().trim().min(1).max(200),
    /** The name it is registered under, where a source gives it. */
    legal_name: z.string().trim().min(1).max(200).nullable(),
    domain: z
      .string()
      .toLowerCase()
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/),
    /** Other domains it runs itself, such as one for its engineering blog. */
    other_domains: z.array(z.string().toLowerCase().max(200)).max(10),
    /** Who controls it, where a source says so. */
    parent: z.string().trim().min(1).max(200).nullable(),
  }),
  /** Who read the pages: `employer-read/1` is a model, `assisted/1` a supervised reading. */
  reader: z.string().regex(/^[a-z][a-z-]{1,40}\/\d{1,3}$/),
  as_of: z.iso.date(),
  /** Quotes that show who the employer is: name, domain or business together. */
  identity: z
    .array(
      z.strictObject({
        source: z.string().regex(/^s\d{1,3}$/),
        quote: z.string().min(12).max(1200),
      }),
    )
    .max(10),
  sources: z.array(Source).min(1).max(60),
  statements: z.array(Statement).max(300),
  /** One for each subject and result: pages that were read apart can answer differently. */
  looks: z.array(LookAt).max(40),
});
export type Dossier = z.infer<typeof Dossier>;

export interface Fault {
  where: string;
  code:
    | 'unknown_source'
    | 'no_text'
    | 'text_differs'
    | 'quote_not_found'
    | 'quote_not_unique'
    | 'duplicate_source'
    | 'publisher_is_employer'
    | 'publisher_is_not_employer';
}

/** How the last paragraph of a stored page starts: the hosts its links lead to, which it does not say. */
export const LINKS = '[Links to: ';
/** Words a page has to add to those before it. A heading and a menu are fewer. */
const OWN_WORDS = 60;
/**
 * Pages that say next to nothing of their own: a frame around words that never came, or a copy of an
 * earlier page. Having read one of these is not having read what it was meant to hold.
 */
export function hollow(
  d: Pick<Dossier, 'sources'>,
  texts: ReadonlyMap<string, string>,
): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const s of d.sources) {
    if (!s.ok) continue;
    let own = 0;
    for (const p of (texts.get(s.id) ?? '').split('\n\n')) {
      if (seen.has(p) || p.startsWith(LINKS)) continue;
      seen.add(p);
      own += p.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
    }
    if (own < OWN_WORDS) out.add(s.id);
  }
  return out;
}

/** What a page says itself, without the list of links that was put below it. */
export const spoken = (text: string): string => {
  const at = text.lastIndexOf(`\n\n${LINKS}`);
  return at < 0 ? text : text.slice(0, at);
};

const host = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, '');
const under = (h: string, domain: string) => h === domain || h.endsWith(`.${domain}`);

/** Whether an address is on a domain that the employer runs. */
export const ownedBy = (e: Pick<Dossier['employer'], 'domain' | 'other_domains'>, url: string) =>
  [e.domain, ...e.other_domains].some((o) => under(host(url), o));

/**
 * Whether a dossier is what its sources say: every source has its stored words, every quotation
 * stands in them exactly once, and nobody on the employer's own domain counts as somebody else.
 */
export function faultsOf(
  d: Dossier,
  texts: ReadonlyMap<string, string>,
  digest: (text: string) => string,
): Fault[] {
  const out: Fault[] = [];
  const ids = new Set<string>();
  for (const s of d.sources) {
    if (ids.has(s.id)) out.push({ where: s.id, code: 'duplicate_source' });
    ids.add(s.id);
    // Where a page ended up decides too: one that leads away is somebody else's.
    const mine = (u: string) => ownedBy(d.employer, u);
    const own = s.ok ? mine(s.url) || mine(s.final_url) : mine(s.url);
    if (own && s.publisher !== 'employer') out.push({ where: s.id, code: 'publisher_is_employer' });
    if (s.publisher === 'employer' && !(mine(s.url) && (!s.ok || mine(s.final_url))))
      out.push({ where: s.id, code: 'publisher_is_not_employer' });
    if (!s.ok) continue;
    const text = texts.get(s.id);
    if (text === undefined) out.push({ where: s.id, code: 'no_text' });
    else if (digest(text) !== s.sha256 || text.length !== s.characters)
      out.push({ where: s.id, code: 'text_differs' });
  }
  const quoted = [
    ...d.identity.map((q, i) => [`identity.${i}`, q] as const),
    ...d.statements.map((q, i) => [`statements.${i}`, q] as const),
  ];
  for (const [where, q] of quoted) {
    if (!d.sources.some((s) => s.ok && s.id === q.source)) {
      out.push({ where, code: 'unknown_source' });
      continue;
    }
    const text = spoken(texts.get(q.source) ?? '');
    const at = text.indexOf(q.quote);
    if (at < 0) out.push({ where, code: 'quote_not_found' });
    else if (text.indexOf(q.quote, at + 1) >= 0) out.push({ where, code: 'quote_not_unique' });
  }
  return out;
}
