import type { Check, Topic } from '../../src/verification';
import type { EvidenceDoc, RecordedCheck, VerifyInput } from '../../src/verification/engine';

/** A fictional employer, its board, one opening and everything needed to verify it. */
export const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const ORG = u(1);
export const OTHER = u(2);
export const OPEN = u(3);
export const SITE = 'https://juniper.example/careers';
export const BOARD = 'https://boards.greenhouse.io/juniper/jobs/42';

export const DOCS: Record<string, EvidenceDoc> = Object.fromEntries(
  (
    [
      ['site', SITE],
      ['listing', BOARD],
      ['repost', 'https://jobs.example.net/ad/9'],
      ['register', 'https://register.example.org/juniper'],
      ['forged', 'https://boards.greenhouse.io/juniper-jobs/about'],
      ['press', 'https://news.example.org/a'],
    ] as const
  ).map(([k, url], i) => [
    k,
    {
      observation_id: u(100 + i),
      source_id: u(200 + i),
      url,
      purpose: k === 'listing' || k === 'repost' ? 'listing' : 'evidence',
      damaged: false,
      observed_at: '2026-12-20T12:00:00.000Z',
      sha256: String(i).repeat(64),
    },
  ]),
);
export const LISTING = DOCS.listing!.source_id;
export const REPOST = DOCS.repost!.source_id;

type Body<T extends Topic> = Omit<
  Extract<Check, { topic: T }>,
  'topic' | 'evidence' | 'confidence' | 'effective_from' | 'effective_until' | 'expires_on' | 'note'
>;
let n = 1000;
export function rec<T extends Topic>(
  topic: T,
  from: string,
  body: Body<T>,
  over: { quote?: string } & Partial<
    Pick<Check, 'confidence' | 'effective_from' | 'effective_until' | 'expires_on'>
  > = {},
): RecordedCheck {
  const { quote = 'Exact words.', ...rest } = over;
  n += 1;
  return {
    id: u(n),
    recorded_at: `2026-12-21T00:00:00.${n}Z`,
    order: n,
    check: {
      topic,
      evidence: [{ observation_id: DOCS[from]!.observation_id, quote }],
      confidence: 'high',
      effective_from: null,
      effective_until: null,
      expires_on: '2027-06-01',
      note: null,
      ...body,
      ...rest,
    } as unknown as Check,
  };
}
export const identity = () =>
  rec('identity', 'register', { organization_id: ORG, says: 'confirmed' });
export const board = (over = {}) =>
  rec(
    'board',
    'site',
    { organization_id: ORG, tenant: 'greenhouse:juniper', says: 'endorsed' },
    { quote: 'Apply at https://boards.greenhouse.io/juniper.', ...over },
  );
export const vacancy = (says: 'open' | 'closed' = 'open', from = 'listing') =>
  rec('vacancy', from, { opening_id: OPEN, says });
export const route = (
  says: 'available' | 'temporarily_down' | 'disabled' = 'available',
  url = BOARD,
) => rec('route', 'listing', { opening_id: OPEN, url, says });
export const burden = (items: Extract<Check, { topic: 'burden' }>['items'] = []) =>
  rec('burden', 'listing', { opening_id: OPEN, items, later_stages: 'known' });
export const FULL = () => [identity(), board(), vacancy(), route(), burden()];

export const listing = (
  over: Partial<VerifyInput['sources'][number]> = {},
): VerifyInput['sources'][number] => ({
  source_id: LISTING,
  role: 'self_hiring_employer',
  url: BOARD,
  opening_id: OPEN,
  failed: null,
  damaged: false,
  ...over,
});
export const repost = (over = {}) =>
  listing({ source_id: REPOST, role: 'recruiting_firm', url: DOCS.repost!.url, ...over });

export function world(checks: RecordedCheck[], over: Partial<VerifyInput> = {}): VerifyInput {
  const sources = over.sources ?? [listing()];
  return {
    as_of: '2026-12-21',
    evaluation: {
      source_id: sources[0]!.source_id,
      duplicate: null,
      strategy: 'primary',
      lead: { action: 'continue', review: null },
      next_change: null,
      basis: 'b'.repeat(64),
      sources: sources.map((s) => ({ source_id: s.source_id, action: 'continue', review: null })),
    },
    sources,
    openings: [{ id: OPEN, organization_id: ORG, division: null }],
    organizations: [
      { id: ORG, domain: 'juniper.example' },
      { id: OTHER, domain: null },
    ],
    relations: [],
    checks,
    evidence: Object.values(DOCS),
    principles: [],
    answers: [],
    ...over,
  };
}
