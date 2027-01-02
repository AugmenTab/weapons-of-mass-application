import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Check, type Decision } from '@wma/shared/verification';
import type { Lead } from '../src/personal/leads/api';
import { found, TOPICS, type Verification } from '../src/personal/leads/verification';
import { VerificationPanel } from '../src/personal/leads/VerificationPanel';
import { server } from './server';

const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [SRC, SITE, OBS, PAGE, ORG, OPEN, CHECK] = [1, 2, 3, 4, 5, 6, 7].map(u) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const BOARD = 'https://boards.greenhouse.io/juniper/jobs/42';
const look = (id: string, text: string) => [
  {
    id,
    kind: 'capture' as const,
    observed_at: '2026-12-20T00:00:00Z',
    text,
    sha256: 'a'.repeat(64),
    outcome: null,
    extraction: null,
  },
];
const lead = {
  id: u(9),
  label: 'x',
  version: 1,
  context: { type: 'employment', variant: 'primary', engagement: 'employee', channel: 'direct' },
  sources: [
    {
      id: SRC,
      role: 'self_hiring_employer',
      purpose: 'listing',
      url: BOARD,
      observations: look(OBS, 'Tools Engineer'),
    },
    {
      id: SITE,
      role: 'unknown',
      purpose: 'evidence',
      url: 'https://juniper.example/careers',
      observations: look(PAGE, 'Jobs: https://boards.greenhouse.io/juniper'),
    },
  ],
  evaluations: [],
} as Lead;
const finding = {
  topic: 'conduct',
  code: 'no_longer_current',
  effect: 'owner_choice',
  subject: 'glass_trade',
  check_ids: [CHECK],
  profile_ids: [],
  question_key: 'a'.repeat(64),
};
const decision = {
  schema: 'woma.decision/1',
  ruleset: 'verification/9',
  as_of: '2026-12-21',
  outcome: 'review',
  review: 'owner_choice',
  source_id: SRC,
  opening_id: OPEN,
  organization_id: ORG,
  destination: null,
  duplicate: { kind: 'submitted', reference: 'history' },
  valid_until: '2026-12-23',
  permission_to_contact: false,
  sources: [
    {
      source_id: SRC,
      outcome: 'review',
      review: 'owner_choice',
      may_collect: true,
      states: { vacancy: 'stale' },
      findings: [finding],
      skipped: [],
    },
  ],
} as unknown as Decision;
let v: Verification;
let sent: { path: string; body: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => {
  sent = [];
  v = {
    organizations: [{ id: ORG, name: 'Juniper Example', domain: 'juniper.example', version: 1 }],
    openings: [
      {
        id: OPEN,
        organization_id: ORG,
        title: 'Tools Engineer',
        requisition: 'R-42',
        division: null,
      },
    ],
    relations: [],
    links: [
      { source_id: SRC, opening_id: OPEN, reason: 'x', at: '2026-12-21T00:00:00Z', rule: null },
    ],
    suggestions: [],
    checks: [],
    decisions: [],
    evidence: { kept: 2, failed_looks: 0, damaged: [], unfinished_reads: 0 },
  };
  server.use(
    http.get('/api/verification/leads/:id', () => HttpResponse.json(v)),
    http.post('/api/verification/:what', async ({ request }) => {
      sent.push({ path: new URL(request.url).pathname, body: await request.json() });
      return HttpResponse.json({ id: u(99) }, { status: 201 });
    }),
  );
});
const open = async () => {
  render(<VerificationPanel lead={lead} onChange={vi.fn(async () => undefined)} />);
  await screen.findByRole('region', { name: 'Verification' });
  return userEvent.setup();
};
const common = {
  evidence: [{ observation_id: OBS, quote: 'Tools' }],
  confidence: 'high',
  effective_from: null,
  effective_until: null,
  expires_on: '2027-01-01',
  note: null,
};

describe('verification panel', () => {
  it('has a working form for every check the contract knows', () => {
    const filler: Record<string, unknown> = {
      tenant: 'greenhouse:juniper',
      posting: 'greenhouse:juniper/42',
      url: BOARD,
      category: 'glass_trade',
    };
    for (const option of Check.options) {
      const topic = option.shape.topic.value;
      const form = TOPICS[topic];
      const body: Record<string, unknown> = { ...common, topic, ...form.blank, [form.scope]: ORG };
      for (const f of form.fields) if (f.key in filler) body[f.key] = filler[f.key];
      expect([topic, Check.safeParse(body).error?.issues]).toEqual([topic, undefined]);
      for (const f of form.fields.filter((q) => q.type === 'choice')) {
        for (const o of f.options!)
          expect([topic, o, Check.safeParse({ ...body, [f.key]: o }).success]).toEqual([
            topic,
            o,
            true,
          ]);
        const all = (option.shape as Record<string, { options?: unknown[] }>)[f.key]?.options;
        if (all?.every((x) => typeof x === 'string'))
          expect([...f.options!].sort()).toEqual([...all].sort());
      }
    }
  });

  it('records a check with its words and proposes the listing’s own board', async () => {
    const user = await open();
    const form = within(screen.getByRole('form', { name: 'Check' }));
    await user.selectOptions(form.getByLabelText('Check'), 'board');
    expect(form.getByLabelText('Board')).toHaveValue('greenhouse:juniper');
    await user.selectOptions(form.getByLabelText('Quoted from'), PAGE);
    expect(form.getByRole('button', { name: 'Record check' })).toBeDisabled();
    await user.type(
      form.getByLabelText('Exact words'),
      'Jobs: https://boards.greenhouse.io/juniper',
    );
    await user.click(form.getByRole('button', { name: 'Record check' }));
    expect(await screen.findByText(/Check recorded/)).toBeInTheDocument();
    expect(Check.parse(sent[0]!.body)).toMatchObject({
      topic: 'board',
      organization_id: ORG,
      says: 'endorsed',
      evidence: [{ observation_id: PAGE }],
    });
  });

  it('shows what stands today, the words behind it, and asks the owner once with a reason', async () => {
    v.checks = [
      {
        id: CHECK,
        recorded_at: '',
        check: Check.parse({
          ...common,
          topic: 'conduct',
          organization_id: ORG,
          division: null,
          category: 'glass_trade',
          relation: 'own_activity',
          period: 'historical',
          role_contributes: 'no',
        }),
      },
    ];
    v.decisions = [{ id: u(50), number: 1, result: decision, standing: 'recheck' }];
    const user = await open();
    const card = within(screen.getByRole('group', { name: 'Decision 1' }));
    expect(card.getByRole('heading', { name: 'Out of date: check again' })).toBeInTheDocument();
    expect(card.getByText(/You already applied to this opening/)).toBeInTheDocument();
    expect(card.getByText(/The employer uses this publisher/)).toBeInTheDocument();
    expect(card.getByText(/Do not apply through here now/)).toBeInTheDocument();
    expect(card.getByText('Nowhere right now')).toBeInTheDocument();
    expect(card.getByText('The vacancy is open: Too old')).toBeInTheDocument();
    expect(card.getByText(/This is in the past \(glass trade\)/)).toBeInTheDocument();
    expect(card.getByText('“Tools”')).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Accept' })).toBeDisabled();
    await user.type(card.getByLabelText('Why you decide so'), 'Long ago');
    await user.click(card.getByRole('button', { name: 'Accept' }));
    expect(sent[0]).toMatchObject({
      path: '/api/verification/answers',
      body: { answer: 'accept', rationale: 'Long ago', question_key: 'a'.repeat(64) },
    });
  });

  it.each([
    ['verified', 'verified', null, true],
    ['recheck', 'verified', null, false],
    ['verified', 'verified', { kind: 'submitted', reference: 'history' }, false],
    ['closed', 'closed', null, false],
    ['hold', 'hold', null, false],
    ['review', 'review', null, false],
    ['reject', 'reject', null, false],
  ] as const)('standing %s, decided %s: says where to go only when it may', async (...row) => {
    const [standing, outcome, duplicate, shown] = row;
    const source = { ...decision.sources[0]!, outcome, review: null, findings: [] };
    v.decisions = [
      {
        id: u(50),
        number: 1,
        standing,
        // Even if an address were left in a stored result, it is not offered.
        result: {
          ...decision,
          outcome,
          review: null,
          duplicate,
          destination: BOARD,
          sources: [source],
        },
      },
    ];
    await open();
    const card = within(screen.getByRole('group', { name: 'Decision 1' }));
    expect(card.queryByText(/An application could go through here/) !== null).toBe(shown);
    expect(card.queryByText('Nowhere right now') === null).toBe(shown);
  });

  it('shows a decision by the first rules as they made it, and sends nobody anywhere', async () => {
    // As the code of 6516c14 computed it.
    const old = JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          '../../../packages/db/test/fixtures/decision-verification-1.json',
        ),
        'utf8',
      ),
    ) as { result: Decision };
    const [source] = old.result.sources;
    const view = (over: object) => ({
      ...old.result,
      sources: [{ ...source!, ...over }],
    });
    v.decisions = [{ id: u(50), number: 1, result: old.result, standing: 'recheck' }];
    await open();
    const card = within(screen.getByRole('group', { name: 'Decision 1' }));
    expect(card.getByRole('heading', { name: 'Out of date: check again' })).toBeInTheDocument();
    expect(
      card.getByText(/By earlier rules, the employer used this publisher/),
    ).toBeInTheDocument();
    expect(card.getByText(/Do not apply through here now/)).toBeInTheDocument();
    expect(card.getByText('Nowhere right now')).toBeInTheDocument();
    expect(card.queryByText(old.result.destination!)).toBeNull();
    for (const [submit_here, said] of [
      [false, /By earlier rules, not shown to collect/],
      [undefined, /is not recorded/],
    ] as const) {
      cleanup();
      v.decisions[0]!.result = view({ submit_here });
      await open();
      expect(screen.getByText(said)).toBeInTheDocument();
    }
  });

  it('binds a judgment about the role to one opening', async () => {
    const user = await open();
    const form = within(screen.getByRole('form', { name: 'Check' }));
    await user.selectOptions(form.getByLabelText('Check'), 'conduct');
    expect(form.queryByLabelText('Judged for this opening')).toBeNull();
    await user.type(form.getByLabelText('Category of your principle'), 'glass_trade');
    await user.selectOptions(form.getByLabelText('Would this role contribute'), 'yes');
    expect(form.getByLabelText('Judged for this opening')).toHaveValue(OPEN);
    await user.type(form.getByLabelText('Exact words'), 'Tools Engineer');
    await user.click(form.getByRole('button', { name: 'Record check' }));
    expect(await screen.findByText(/Check recorded/)).toBeInTheDocument();
    expect(Check.parse(sent[0]!.body)).toMatchObject({ role_opening_id: OPEN });
  });

  it('says when saved text is damaged, and names every generic state in plain words', async () => {
    v.evidence = { kept: 1, failed_looks: 1, damaged: ['x'], unfinished_reads: 1 };
    await open();
    expect(screen.getByText(/1 saved texts are damaged/)).toBeInTheDocument();
    for (const t of Object.keys(TOPICS)) {
      expect(found({ topic: t, code: `${t}_stale`, subject: null })).not.toContain('_');
    }
  });
});

describe('what public pages say about the employer', () => {
  const source = (id: string, host: string, over = {}) => ({
    ok: true,
    id,
    url: `https://${host}/a`,
    final_url: `https://${host}/a`,
    publisher: 'press',
    kind: 'article',
    retrieved_at: '2026-12-20T10:00:00.000Z',
    sha256: 'a'.repeat(64),
    characters: 900,
    read_in_full: true,
    names_domain: true,
    ...over,
  });
  const statement = {
    source: 's2',
    quote: 'Juniper runs a betting shop.',
    subject: 'business',
    field: 'gambling',
    connection: 'own_activity',
    entity: 'employer',
    division: null,
    says: 'does',
    standing: 'alleged',
    period: 'current',
    weight: 'material',
    summary: 'Runs a betting shop',
  };
  const research = (counts: boolean) =>
    ({
      counts,
      employers: [
        {
          organization_id: ORG,
          identified: true,
          dossier: {
            schema: 'woma.employer-dossier/1',
            employer: {
              name: 'Juniper Example',
              legal_name: null,
              domain: 'juniper.example',
              other_domains: [],
              parent: 'Birch Group',
            },
            reader: 'employer-read/1',
            as_of: '2026-12-20',
            identity: [],
            sources: [
              source('s1', 'juniper.example', { publisher: 'employer' }),
              source('s2', 'news.example.org'),
              { ...source('s3', 'court.example'), ok: false, failure: 'needs_script' },
            ],
            statements: [statement],
            looks: [
              { subject: 'business', result: 'described', note: '' },
              { subject: 'advocacy', result: 'silent', note: 'Two articles were read' },
            ],
          },
          assessments: counts
            ? [
                {
                  category: 'games',
                  label: 'Betting',
                  result: 'ambiguous',
                  reasons: [{ code: 'not_settled', subject: 'business', statements: [0] }],
                  missing: [{ code: 'not_covered', subject: 'personal_data', statements: [] }],
                  noted: [],
                  until: '2027-03-20',
                },
              ]
            : [],
        },
      ],
    }) as unknown as Verification['research'];
  const show = async (counts: boolean) => {
    v.research = research(counts);
    const user = await open();
    const box = screen.getByRole('group', { name: 'Employer research' });
    await user.click(within(box).getByText('What public pages say about the employer'));
    return box;
  };
  it('is shown with its words and sources, and says that it decides nothing', async () => {
    const box = await show(false);
    expect(box).toHaveTextContent('No research standard is on, so this decides nothing');
    expect(box).toHaveTextContent('2 of 3 pages read in full. Controlled by Birch Group.');
    expect(box).toHaveTextContent('Business: 1 found');
    expect(box).toHaveTextContent('Advocacy: nothing found');
    expect(box).toHaveTextContent('Could not be read: court.example (needs script)');
    expect(within(box).queryByRole('group', { name: 'Betting' })).toBeNull();
    const link = within(box).getByRole('link', { name: 'news.example.org', hidden: true });
    expect(link).toHaveAttribute('rel', 'noreferrer noopener');
  });
  it('with a standard on, says what it came to for each principle, and why', async () => {
    const box = await show(true);
    expect(box).toHaveTextContent('Your research standard is on, so this counts in decisions');
    const one = within(box).getByRole('group', { name: 'Betting' });
    expect(one).toHaveTextContent('Something was found that only you can judge');
    expect(one).toHaveTextContent('Alleged, not settled');
    expect(one).toHaveTextContent('“Juniper runs a betting shop.”');
    expect(one).toHaveTextContent('Not covered: Personal data');
  });
  it('is left out where nobody researched the employer', async () => {
    await open();
    expect(screen.queryByRole('group', { name: 'Employer research' })).toBeNull();
  });
  it('has words for everything a decision may say about it', () => {
    for (const code of [
      'identity',
      'violation',
      'ambiguous',
      'unfinished',
      'contradictory',
      'adequate',
      'insufficient',
      'disagrees',
    ])
      expect(found({ topic: 'conduct', code: `research_${code}`, subject: null })).not.toContain(
        '_',
      );
  });
});
