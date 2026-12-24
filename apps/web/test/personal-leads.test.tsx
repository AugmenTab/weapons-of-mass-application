import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Annotation,
  Extraction,
  parsePosting,
  type EvaluationResult,
} from '@wma/shared/evaluation';
import { App } from '../src/App';
import { FACTS, finish, setPath } from '../src/personal/leads/facts';
import { server } from './server';

const ID = '11111111-1111-4111-8111-111111111111';
const TEXT = 'Tools Engineer\nWe use VueKit.\nWe make paper.';
const L = '/api/leads';
let sent: { path: string; body: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
let lead: Record<string, unknown>;
let meta: HTMLMetaElement;

const cite = { snapshot_id: 'obs-1', start: 15, end: 29, sha256: 'x' };
const result = {
  schema: 'woma.evaluation/1',
  ruleset: 'evaluation/1',
  action: 'review',
  review: 'owner_choice',
  source_id: 'src-1',
  priority: { level: 'none', because: [] },
  question: { code: 'who_implements_unknown', subject: 'VueKit' },
  missing_approvals: ['answers'],
  duplicate: { kind: 'submitted', reference: 'history' },
  sources: [
    {
      source_id: 'src-1',
      snapshot_id: 'obs-1',
      action: 'review',
      review: 'owner_choice',
      screening: null,
      requirements: null,
      workflow: null,
      findings: [
        {
          dimension: 'workflow',
          code: 'who_implements_unknown',
          effect: 'owner_choice',
          scope: 'role',
          subject: 'VueKit',
          evidence: [cite],
          profile_ids: [],
        },
        {
          dimension: 'evidence',
          code: 'passages_not_read',
          effect: 'investigate',
          scope: 'source',
          subject: null,
          evidence: [],
          profile_ids: [],
        },
      ],
      skipped: [{ check: 'vacancy_is_open', because: 'Not checked here.' }],
    },
  ],
} as unknown as EvaluationResult;

afterEach(() => meta.remove());
beforeEach(() => {
  meta = document.createElement('meta');
  meta.name = 'wma-mode';
  meta.content = 'record';
  document.head.appendChild(meta);
  sent = [];
  lead = {
    id: ID,
    label: 'Tools job',
    context: { type: 'employment', variant: 'primary', engagement: 'employee', channel: 'direct' },
    version: 1,
    sources: [
      {
        id: 'src-1',
        role: 'unknown',
        url: null,
        observations: [
          {
            id: 'obs-1',
            kind: 'capture',
            observed_at: '2026-12-21T00:00:00Z',
            text: TEXT,
            outcome: null,
            extraction: null,
          },
        ],
      },
    ],
    evaluations: [],
  };
  const record = async (request: Request) =>
    void sent.push({ path: new URL(request.url).pathname, body: await request.clone().json() });
  server.use(
    http.get('/api/session', () =>
      HttpResponse.json({
        user: { display_name: 'Owner' },
        mode: 'record',
        timezone: 'America/Chicago',
        capabilities: { mode: 'record', stopped: false, allowed: [], denied: [] },
      }),
    ),
    http.get(`${L}/${ID}`, () => HttpResponse.json(lead)),
    http.get(`${L}/observations/obs-1/suggestion`, () => HttpResponse.json(parsePosting(TEXT))),
    http.post(`${L}/observations/obs-1/extractions`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({ revision: 1 }, { status: 201 });
    }),
    http.post(`${L}/evaluations/ev-1/decisions`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({}, { status: 201 });
    }),
    http.post(L, async ({ request }) => {
      await record(request);
      return HttpResponse.json(
        { code: 'invalid', message: 'no', issues: [{ message: 'Paste the text.' }] },
        { status: 422 },
      );
    }),
  );
});
const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

describe('lead screens', () => {
  it('has a working form for every kind of fact the contract knows', () => {
    const filler: Record<string, unknown> = {
      on: '2026-12-31',
      name: 'X',
      'needs.name': 'X',
      'needs.competency': 'X',
      'needs.summary': 'X',
    };
    const kinds = new Set<string>();
    for (const [name, form] of Object.entries(FACTS)) {
      let v = form.blank;
      for (const f of form.fields) if (f.key in filler) v = setPath(v, f.key, filler[f.key]);
      const r = Annotation.safeParse({ ...finish(v), id: 'a', evidence: [{ start: 0, end: 1 }] });
      expect([name, r.success ? null : r.error.issues]).toEqual([name, null]);
      kinds.add(String(form.blank.kind));
      for (const f of form.fields.filter((q) => q.type === 'choice')) {
        for (const o of f.options!) {
          if (f.key === 'residence.rule') continue;
          const one = Annotation.safeParse({
            ...finish(setPath(v, f.key, o)),
            id: 'a',
            evidence: [{ start: 0, end: 1 }],
          });
          expect([name, f.key, o, one.success]).toEqual([name, f.key, o, true]);
        }
      }
    }
    const known = Annotation.options.map(
      (o) => (o.shape.kind as unknown as { value: string }).value,
    );
    expect([...kinds].sort()).toEqual([...known].sort());
  });

  it('records a cited fact, sets the rest aside and saves a checked reading', async () => {
    const user = userEvent.setup();
    open(`/leads/${ID}`);
    const line = await screen.findByRole('listitem', { name: 'Line 2' });
    expect(within(line).getByText('Not read')).toBeInTheDocument();
    await user.click(within(line).getByRole('button', { name: 'Add fact to line 2' }));
    const form = screen.getByRole('form', { name: 'Fact on line 2' });
    await user.selectOptions(within(form).getByLabelText('Fact'), 'technology');
    await user.type(within(form).getByLabelText('Technology'), 'VueKit');
    await user.click(within(form).getByRole('button', { name: 'Keep fact' }));
    await user.click(screen.getByRole('button', { name: /Nothing relevant in the 2 other lines/ }));
    expect(screen.queryByText('Not read')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('How much of the listing is this?'), 'complete');
    await user.click(screen.getByLabelText('I checked these facts against the text'));
    await user.click(screen.getByRole('button', { name: 'Save facts' }));
    expect(await screen.findByText(/Facts saved/)).toBeInTheDocument();
    const { expected_revision, extraction } = sent[0]!.body;
    expect(expected_revision).toBe(0);
    expect(Extraction.parse(extraction)).toMatchObject({
      method: 'manual',
      reviewed: true,
      completeness: 'complete',
    });
    const at = extraction.annotations[0].evidence[0];
    expect(TEXT.slice(at.start, at.end)).toBe('We use VueKit.');
  });

  it('a suggestion arrives unchecked, and any change takes the check mark away', async () => {
    const user = userEvent.setup();
    open(`/leads/${ID}`);
    await user.click(await screen.findByRole('button', { name: 'Suggest facts' }));
    const checked = screen.getByLabelText('I checked these facts against the text');
    expect(await screen.findByText(/^Title: /)).toBeInTheDocument();
    expect(checked).not.toBeChecked();
    await user.click(checked);
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[0]!);
    expect(checked).not.toBeChecked();
  });

  it('explains a result with its words, and waives only an open choice', async () => {
    lead.evaluations = [
      {
        id: 'ev-1',
        number: 1,
        created_at: '',
        as_of: '2026-12-21',
        result,
        decisions: [],
        effective: { action: 'review', review: 'owner_choice', waived: [] },
      },
    ];
    const user = userEvent.setup();
    open(`/leads/${ID}`);
    const panel = await screen.findByRole('region', { name: 'Evaluation 1' });
    const p = within(panel);
    expect(p.getByRole('heading', { name: 'Review: your choice' })).toBeInTheDocument();
    expect(p.getByText('“We use VueKit.”')).toBeInTheDocument();
    expect(p.getByText(/You already applied/)).toBeInTheDocument();
    expect(p.getByText(/Who writes and repairs the VueKit code/)).toBeInTheDocument();
    expect(p.getAllByLabelText('Waive this')).toHaveLength(1);
    await user.click(p.getByLabelText('Waive this'));
    expect(p.getByRole('button', { name: 'Waive 1' })).toBeDisabled();
    await user.type(p.getByLabelText('Why'), 'Asked them');
    await user.click(p.getByRole('button', { name: 'Waive 1' }));
    expect(sent[0]!.body).toEqual({
      decision: 'waive',
      points: ['who_implements_unknown:VueKit'],
      rationale: 'Asked them',
      expires_on: null,
    });
  });

  it('two licenses are two choices, and only the ticked one is sent', async () => {
    const base = result.sources[0]!;
    const license = (name: string) => ({
      dimension: 'eligibility' as const,
      code: 'credential_type_unconfirmed',
      effect: 'owner_choice' as const,
      scope: 'role' as const,
      subject: name,
      ref: `src-1/need-${name}`,
      evidence: [cite],
      profile_ids: [],
    });
    const two = { ...base, findings: [license('X'), license('Y')] };
    lead.evaluations = [
      {
        id: 'ev-1',
        number: 1,
        created_at: '',
        as_of: '2026-12-21',
        result: { ...result, sources: [two] },
        decisions: [],
        effective: { action: 'review', review: 'owner_choice', waived: [] },
      },
    ];
    const user = userEvent.setup();
    open(`/leads/${ID}`);
    const p = within(await screen.findByRole('region', { name: 'Evaluation 1' }));
    const [x, y] = ['X', 'Y'].map((n) =>
      within(p.getByText(new RegExp(`^${n}: you hold`)).closest('li')!).getByRole('checkbox'),
    );
    await user.click(x!);
    expect(x).toBeChecked();
    expect(y).not.toBeChecked();
    await user.type(p.getByLabelText('Why'), 'X only');
    await user.click(p.getByRole('button', { name: 'Waive 1' }));
    expect(sent[0]!.body.points).toEqual(['credential_type_unconfirmed@src-1/need-X']);
  });

  it('keeps the form and says what is missing when a lead is refused', async () => {
    const user = userEvent.setup();
    open('/leads/new');
    await user.type(await screen.findByLabelText('Name for your list'), 'Mine');
    await user.click(screen.getByRole('button', { name: 'Save lead' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Paste the text.');
    expect(screen.getByLabelText('Name for your list')).toHaveValue('Mine');
  });
});
