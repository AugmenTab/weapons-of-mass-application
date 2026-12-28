import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Annotation,
  EMPTY_READING,
  Extraction,
  parseDraft,
  resolveDraft,
  type EvaluationResult,
} from '@wma/shared/evaluation';
import { App } from '../src/App';
import { describe as say, FACTS, finish, setPath, startOf } from '../src/personal/leads/facts';
import { shownText, trimmed } from '../src/personal/leads/PostingText';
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
            sha256: 'a'.repeat(64),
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
    http.get('/api/discovery', () => HttpResponse.json({ runs: [] })),
    http.post(`${L}/observations/obs-1/draft`, async ({ request }) => {
      await record(request);
      const p = parseDraft(sent.at(-1)!.body.draft);
      const d = p.ok
        ? resolveDraft(observation().text, p.draft, {
            method: 'manual',
            producer: 'owner-draft/1',
            prefix: 'd0123456789-',
          })
        : p;
      return d.ok
        ? HttpResponse.json({ extraction: d.extraction, revision: 0 })
        : HttpResponse.json({ code: 'invalid', message: 'no', issues: d.issues }, { status: 422 });
    }),
    http.post(`${L}/observations/:obs/extractions`, async ({ request, params }) => {
      await record(request);
      const { expected_revision, extraction } = sent.at(-1)!.body;
      const o = observation(params.obs as string);
      if (expected_revision !== (o.extraction?.revision ?? 0)) {
        return HttpResponse.json(
          { code: 'stale_revision', message: 'These facts changed.' },
          { status: 409 },
        );
      }
      o.extraction = { revision: expected_revision + 1, body: extraction };
      return HttpResponse.json({ revision: expected_revision + 1 }, { status: 201 });
    }),
    http.post(`${L}/${ID}/evaluate`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(
        { code: 'internal', message: 'Evaluating failed.' },
        { status: 500 },
      );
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

const observation = (id = 'obs-1') =>
  (lead as any).sources[0].observations.find((o: any) => o.id === id); // eslint-disable-line @typescript-eslint/no-explicit-any
/** Selects words in the posting the way a mouse or Shift with the arrow keys does. */
const select = async (words: string, from = 0) => {
  const box = (await screen.findByLabelText('Posting text')) as HTMLTextAreaElement;
  const start = box.value.indexOf(words, from);
  expect(start).toBeGreaterThanOrEqual(0);
  box.setSelectionRange(start, start + words.length);
  fireEvent.select(box);
};
const facts = () => within(screen.getByRole('region', { name: 'Recorded facts' }));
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
          // These two need a state beside the rule.
          const states = /^(residence|scope)\./.exec(f.key)?.[1];
          const chosen = setPath(v, f.key, o);
          const one = Annotation.safeParse({
            ...finish(states ? setPath(chosen, `${states}.states`, ['oh ']) : chosen),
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
    await user.click(screen.getByRole('button', { name: 'Go through what is left' }));
    await user.click(screen.getByRole('button', { name: 'Set 2 passages aside as not relevant' }));
    expect(screen.queryByText('Not read')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Every passage is read' })).toBeInTheDocument();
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

  it('shows words of a lost claim as unread, until the owner deals with them', async () => {
    const user = userEvent.setup();
    const all = { start: 0, end: TEXT.length };
    const at = { start: TEXT.indexOf('We use VueKit.'), end: TEXT.indexOf('We use VueKit.') + 14 };
    observation().extraction = {
      revision: 1,
      body: Extraction.parse({
        schema: 'woma.extraction/1',
        method: 'model',
        producer: 'posting-model/2',
        reviewed: false,
        form: 'listing',
        completeness: 'partial',
        annotations: [],
        groups: [],
        ignored: [all],
        unread: [at],
      }),
    };
    open(`/leads/${ID}`);
    const line = await screen.findByRole('listitem', { name: 'Line 2' });
    expect(within(line).getByText('Partly read')).toBeInTheDocument();
    await user.click(within(line).getByRole('button', { name: 'Nothing relevant' }));
    expect(within(line).queryByText('Partly read')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(within(line).getByText('Partly read')).toBeInTheDocument();
    await user.click(within(line).getByRole('button', { name: 'Nothing relevant' }));
    await user.click(screen.getByRole('button', { name: 'Save facts' }));
    await screen.findByText(/Saved as a draft/);
    expect(sent.at(-1)!.body.extraction).not.toHaveProperty('unread');
  });

  it('records two facts from one line by selection, and undoes one step at a time', async () => {
    const user = userEvent.setup();
    observation().text = 'Rust 🦀 needed.\r\nUse VueKit by hand. Use VueKit by hand.\r\nBye.';
    open(`/leads/${ID}`);
    await select('VueKit', 30);
    const box = screen.getByLabelText('Posting text') as HTMLTextAreaElement;
    const second = box.value.lastIndexOf('VueKit');
    box.setSelectionRange(second - 1, second + 7);
    fireEvent.select(box);
    expect(screen.getByText('Selected: “VueKit”')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Record a fact' }));
    const form = within(screen.getByRole('form', { name: 'Fact in the selected words' }));
    await user.selectOptions(form.getByLabelText('Fact'), 'technology');
    // The name comes from the selected words, not from a guess about the posting.
    expect(form.getByLabelText('Technology')).toHaveValue('VueKit');
    await user.click(form.getByRole('button', { name: 'Keep fact' }));
    await select('Use VueKit by hand.');
    await user.click(screen.getByRole('button', { name: 'Record a fact' }));
    const next = within(screen.getByRole('form', { name: 'Fact in the selected words' }));
    await user.click(next.getByRole('button', { name: 'Keep fact' }));
    await select('Bye.');
    await user.click(screen.getByRole('button', { name: 'Nothing relevant here' }));
    expect(facts().getAllByRole('listitem')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(facts().getAllByRole('listitem')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Save facts' }));
    await screen.findByText(/Saved as a draft/);
    const { extraction } = sent[0]!.body;
    const at = extraction.annotations[0].evidence[0];
    const text: string = observation().text;
    expect([text.slice(at.start, at.end), at.start]).toEqual([
      'VueKit',
      text.lastIndexOf('VueKit'),
    ]);
    expect(extraction.ignored).toEqual([]);
  });

  it('maps what is shown to the stored text for every line ending and character', () => {
    const stored = 'a\r\n\r\nb🦀\rc\n[removed]\r\nd';
    const { shown, toStored, toShown } = shownText(stored);
    for (let i = 0; i <= shown.length; i++) {
      expect(toShown(toStored(i))).toBe(i);
      const stands = stored[toStored(i)];
      if (i < shown.length) expect(stands === '\r' ? '\n' : stands).toBe(shown[i]);
    }
    expect(trimmed('  a b ', { start: 0, end: 6 })).toEqual({ start: 2, end: 5 });
    expect(trimmed('a   b', { start: 1, end: 4 })).toBeNull();
  });

  it('a draft is looked at claim by claim, and a failed one changes nothing', async () => {
    const user = userEvent.setup();
    open(`/leads/${ID}`);
    await select('We use VueKit.');
    await user.click(screen.getByRole('button', { name: 'Record a fact' }));
    const form = within(screen.getByRole('form', { name: 'Fact in the selected words' }));
    await user.selectOptions(form.getByLabelText('Fact'), 'technology');
    await user.clear(form.getByLabelText('Technology'));
    await user.type(form.getByLabelText('Technology'), 'VueKit');
    await user.click(form.getByRole('button', { name: 'Keep fact' }));

    const paste = async (draft: unknown) => {
      fireEvent.change(screen.getByLabelText('Draft'), {
        target: { value: JSON.stringify(draft) },
      });
      await user.click(screen.getByRole('button', { name: 'Check draft' }));
    };
    const title = { kind: 'title', where: 'role', seniority: 'unstated' };
    await paste({ facts: [{ quote: 'Not in there', fact: title }], alternatives: [] });
    expect(await screen.findByText(/Nothing was imported/)).toBeInTheDocument();
    expect(facts().getAllByRole('listitem')).toHaveLength(1);

    const hand = {
      kind: 'technology',
      name: 'VueKit',
      demand: 'hand_coding',
      strength: 'required',
    };
    await paste({
      facts: [
        { quote: 'Tools Engineer', fact: title },
        { quote: 'We use VueKit.', fact: hand },
      ],
      alternatives: [],
    });
    const claims = within(await screen.findByRole('region', { name: 'Claims in the draft' }));
    expect(claims.getByText('We use VueKit.', { selector: 'mark' })).toBeInTheDocument();
    expect(claims.getByText(/“We make paper.”/)).toBeInTheDocument();
    expect(sent.at(-1)!.body).toMatchObject({ expected_revision: 0, sha256: 'a'.repeat(64) });
    // The recorded fact and the draft disagree: the owner's stays, and nothing is chosen for them.
    expect(claims.getByText(/^You recorded:/)).toBeInTheDocument();
    await user.click(claims.getByRole('button', { name: 'Add 1 to the recorded facts' }));
    expect(facts().getAllByRole('listitem')).toHaveLength(2);
    expect(facts().getByText('From a draft')).toBeInTheDocument();
    expect(screen.getByLabelText('I checked these facts against the text')).not.toBeChecked();
  });

  describe('requirements and their alternatives', () => {
    const LINES = ['Six years of Python.', 'Four years of Haskell.', 'We make paper.'];
    const years = (competency: string, months: number, strength = 'required') => ({
      kind: 'requirement',
      strength,
      needs: { test: 'experience', competency, months, wording: 'at_least' },
    });
    const claims = (strength = 'required') => [
      { quote: LINES[0]!, fact: years('Python', 72, strength) },
      { quote: LINES[1]!, fact: years('Haskell', 48, strength) },
    ];
    const either = { facts: claims(), alternatives: [{ strength: 'required', facts: [0, 1] }] };
    /** Opens the page with these claims already recorded. */
    const recorded = (facts: unknown[], alternatives: unknown[] = []) => {
      const text = LINES.join('\n');
      const d = resolveDraft(
        text,
        { facts, alternatives },
        { method: 'manual', producer: null, prefix: 'mine' },
      );
      if (!d.ok) throw new Error(JSON.stringify(d.issues));
      observation().text = text;
      observation().extraction = { revision: 1, body: { ...d.extraction, reviewed: true } };
      open(`/leads/${ID}`);
    };
    const type = (draft: unknown) =>
      fireEvent.change(screen.getByLabelText('Draft'), {
        target: { value: JSON.stringify(draft) },
      });
    const preview = () => screen.queryByRole('region', { name: 'Claims in the draft' });
    const saved = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: 'Save facts' }));
      await screen.findByText(/Saved as a draft/);
      return sent.at(-1)!.body.extraction as Extraction;
    };

    it('joining preferred ones stays preferred, and mixed ones ask', async () => {
      const user = userEvent.setup();
      recorded([claims('preferred')[0], claims('preferred')[1]]);
      const alternatives = within(await screen.findByRole('group', { name: 'Alternatives' }));
      for (const box of alternatives.getAllByRole('checkbox')) await user.click(box);
      expect(alternatives.getByLabelText('How firmly is one of them asked?')).toHaveValue(
        'preferred',
      );
      await user.click(alternatives.getByRole('button', { name: 'Any one of these is enough' }));
      expect(alternatives.getByText(/^Any one is enough \(preferred\): /)).toBeInTheDocument();
      expect((await saved(user)).groups).toMatchObject([{ op: 'any', strength: 'preferred' }]);
      // It can be changed afterwards, and undone.
      const firm = () => screen.getByLabelText('Group 1: how firmly it is asked');
      await user.selectOptions(firm(), 'required');
      expect(screen.getByText(/^Any one is enough \(required\): /)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Undo' }));
      expect(firm()).toHaveValue('preferred');
    });

    it('mixed strengths need an answer before they are joined', async () => {
      const user = userEvent.setup();
      recorded([claims()[0], claims('preferred')[1]]);
      const alternatives = within(await screen.findByRole('group', { name: 'Alternatives' }));
      for (const box of alternatives.getAllByRole('checkbox')) await user.click(box);
      const join = alternatives.getByRole('button', { name: 'Any one of these is enough' });
      expect(join).toBeDisabled();
      await user.selectOptions(
        alternatives.getByLabelText('How firmly is one of them asked?'),
        'required',
      );
      await user.click(join);
      expect((await saved(user)).groups).toMatchObject([{ strength: 'required' }]);
    });

    it('an import never regroups recorded requirements unless that is ticked', async () => {
      const user = userEvent.setup();
      recorded(claims());
      await screen.findByLabelText('Draft');
      type(either);
      await user.click(screen.getByRole('button', { name: 'Check draft' }));
      const list = within(await screen.findByRole('region', { name: 'Claims in the draft' }));
      const box = list.getByRole('checkbox', { name: /Any one of these 2 is enough, required/ });
      expect(box).not.toBeChecked();
      expect(list.getByRole('button', { name: 'Add 0 to the recorded facts' })).toBeDisabled();
      expect(list.getAllByText(/^By itself: .*Python|^By itself: .*Haskell/)).toHaveLength(2);
      expect(
        list.getByText(/^Any one is enough \(required\): .*Python.* \/ .*Haskell/),
      ).toBeInTheDocument();
      await user.click(box);
      await user.click(list.getByRole('button', { name: 'Regroup the recorded facts' }));
      const x = await saved(user);
      expect(x.annotations.map((a) => a.id)).toEqual(['mine0', 'mine1']);
      expect(x.groups).toMatchObject([{ op: 'any', members: ['mine0', 'mine1'] }]);
      expect(x.reviewed).toBe(false);
    });

    it('editing the pasted draft drops its preview, choices and problems', async () => {
      const user = userEvent.setup();
      recorded([]);
      await screen.findByLabelText('Draft');
      type(either);
      await user.click(screen.getByRole('button', { name: 'Check draft' }));
      await screen.findByRole('region', { name: 'Claims in the draft' });
      type({ facts: [{ quote: 'Not there', fact: claims()[0]!.fact }], alternatives: [] });
      expect(preview()).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('The draft changed. Check it again.');
      await user.click(screen.getByRole('button', { name: 'Check draft' }));
      await screen.findByText(/Nothing was imported/);
      type({ facts: claims().slice(0, 1), alternatives: [] });
      expect(screen.queryByText(/Nothing was imported/)).toBeNull();
      expect(facts().queryAllByRole('listitem')).toHaveLength(0);
      await user.click(screen.getByRole('button', { name: 'Check draft' }));
      await user.click(await screen.findByRole('button', { name: 'Add 1 to the recorded facts' }));
      expect(facts().getAllByRole('listitem')).toHaveLength(1);
    });

    it('an answer for an older draft is ignored, whichever comes first', async () => {
      for (const order of [
        [0, 1],
        [1, 0],
      ]) {
        const answer: ((r: Response) => void)[] = [];
        server.use(
          http.post(
            `${L}/observations/obs-1/draft`,
            () => new Promise<Response>((done) => answer.push(done)) as never,
          ),
        );
        const user = userEvent.setup();
        recorded([]);
        await screen.findByLabelText('Draft');
        const bodies = [claims()[0], claims()[1]].map((c) => {
          const d = resolveDraft(
            observation().text,
            { facts: [c], alternatives: [] },
            { method: 'manual', producer: 'owner-draft/1', prefix: 'd' },
          );
          return d.ok ? { extraction: d.extraction, revision: 1 } : null;
        });
        for (const [i, c] of [claims()[0], claims()[1]].entries()) {
          type({ facts: [c], alternatives: [] });
          await user.click(screen.getByRole('button', { name: 'Check draft' }));
          await waitFor(() => expect(answer).toHaveLength(i + 1));
        }
        for (const i of order) {
          answer[i]!(HttpResponse.json(bodies[i]));
          await new Promise((r) => setTimeout(r, 20));
          if (i === 0 && order[0] === 0) expect(preview()).toBeNull();
        }
        const list = within(await screen.findByRole('region', { name: 'Claims in the draft' }));
        expect(list.getByRole('checkbox', { name: /Haskell/ })).toBeChecked();
        expect(list.queryByRole('checkbox', { name: /Python/ })).toBeNull();
        cleanup();
      }
    });

    it('changing the recorded facts asks for the draft to be checked again', async () => {
      const user = userEvent.setup();
      recorded(claims());
      await screen.findByLabelText('Draft');
      type(either);
      await user.click(screen.getByRole('button', { name: 'Check draft' }));
      await screen.findByRole('region', { name: 'Claims in the draft' });
      await user.click(facts().getAllByRole('button', { name: 'Remove' })[0]!);
      expect(preview()).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('Your recorded facts changed.');
      await user.click(screen.getByRole('button', { name: 'Check draft' }));
      await screen.findByRole('region', { name: 'Claims in the draft' });
    });
  });

  it('any change takes the check mark away', async () => {
    const user = userEvent.setup();
    observation().extraction = {
      revision: 1,
      body: {
        ...EMPTY_READING,
        reviewed: true,
        annotations: [
          {
            id: 'a',
            kind: 'title',
            where: 'role',
            seniority: 'unstated',
            evidence: [{ start: 0, end: 14 }],
          },
        ],
      },
    };
    open(`/leads/${ID}`);
    const checked = await screen.findByLabelText('I checked these facts against the text');
    expect(checked).toBeChecked();
    await user.click(facts().getByRole('button', { name: 'Remove' }));
    expect(checked).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Save and evaluate' })).toBeDisabled();
  });

  it('keeps unsaved work when a save is refused, and saved facts when evaluating fails', async () => {
    const user = userEvent.setup();
    open(`/leads/${ID}`);
    await select('We make paper.');
    await user.click(screen.getByRole('button', { name: 'Nothing relevant here' }));
    // Another window saved first.
    observation().extraction = { revision: 1, body: EMPTY_READING };
    await user.click(screen.getByRole('button', { name: 'Save facts' }));
    expect(await screen.findByText('These facts changed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    expect(observation().extraction.body.ignored).toEqual([]);

    observation().extraction = null;
    await user.click(screen.getByLabelText('I checked these facts against the text'));
    await user.click(screen.getByRole('button', { name: 'Save and evaluate' }));
    expect(await screen.findByText('Evaluating failed.')).toBeInTheDocument();
    expect(observation().extraction.body.ignored).toHaveLength(1);
    // The next save builds on the one that worked.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled());
    await user.click(screen.getByRole('button', { name: 'Save facts' }));
    await waitFor(() => expect(sent.at(-1)!.body.expected_revision).toBe(1));
    expect(await screen.findByText(/Facts saved\. Evaluate again/)).toBeInTheDocument();
  });

  it('shows how an older pay fact is read, and keeps its words', () => {
    const pay = (location: string | null) =>
      Annotation.parse({
        ...FACTS.pay!.blank,
        scope: undefined,
        max: '100000',
        location,
        id: 'p',
        evidence: [{ start: 0, end: 1 }],
      });
    expect(startOf(pay('OH')).values.scope).toEqual({ applies: 'included', states: ['OH'] });
    expect(say(pay('OH'))).toMatch(/only in OH$/);
    expect(say(pay(null))).toMatch(/everywhere$/);
    expect(say(pay('Outside Ohio'))).toMatch(/place unclear \(“Outside Ohio”\)$/);
  });

  describe('a reason that rests on an earlier text', () => {
    const LATER = 'Tools Engineer\nWe make paper.';
    const veto = Annotation.parse({
      id: 'hand',
      kind: 'technology',
      name: 'VueKit',
      demand: 'hand_coding',
      strength: 'required',
      evidence: [{ start: 15, end: 29 }],
    });
    beforeEach(() => {
      const old = observation();
      const body = { ...EMPTY_READING, reviewed: true, annotations: [veto] };
      old.extraction = { revision: 3, body };
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      (lead as any).sources[0].observations.push({
        ...old,
        id: 'obs-2',
        text: LATER,
        extraction: { revision: 1, body: { ...EMPTY_READING, reviewed: true } },
      });
      const finding = {
        ...result.sources[0]!.findings[0]!,
        dimension: 'daily_work',
        code: 'vetoed_hand_coding',
        effect: 'reject',
      };
      lead.evaluations = [
        {
          id: 'ev-1',
          number: 1,
          created_at: '2026-12-21T00:00:00Z',
          as_of: '2026-12-21',
          result: {
            ...result,
            sources: [{ ...result.sources[0]!, snapshot_id: 'obs-2', findings: [finding] }],
          },
          decisions: [],
          effective: { action: 'reject', review: null, waived: [] },
        },
      ];
    });
    const shown = () => screen.getByRole('group', { name: /^Facts from look/ });

    it('is opened from the evaluation, corrected and saved to that text and revision', async () => {
      const user = userEvent.setup();
      open(`/leads/${ID}`);
      expect(await screen.findByText(/From an earlier text \(look 1,/)).toBeInTheDocument();
      expect(shown()).toHaveAccessibleName(/look 2/);
      await user.click(screen.getByRole('button', { name: 'Open its facts' }));
      expect(shown()).toHaveAccessibleName(/look 1/);
      expect(shown()).toHaveFocus();
      expect(within(shown()).getByLabelText('Posting text')).toHaveValue(TEXT);
      await user.click(within(shown()).getByRole('button', { name: 'Remove' }));
      await user.click(within(shown()).getByLabelText('I checked these facts against the text'));
      await user.click(within(shown()).getByRole('button', { name: 'Save and evaluate' }));
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]).toMatchObject({
        path: `${L}/observations/obs-1/extractions`,
        body: { expected_revision: 3, extraction: { annotations: [], reviewed: true } },
      });
      expect(sent[1]!.path).toBe(`${L}/${ID}/evaluate`);
      expect(observation('obs-2').extraction.revision).toBe(1);
    });

    it('moving between texts keeps the unsaved work of each, and says where it is', async () => {
      const user = userEvent.setup();
      open(`/leads/${ID}`);
      await screen.findByText(/From an earlier text/);
      const aside = async (words: string) => {
        const box = within(shown()).getByLabelText('Posting text') as HTMLTextAreaElement;
        const start = box.value.indexOf(words);
        box.setSelectionRange(start, start + words.length);
        fireEvent.select(box);
        await user.click(within(shown()).getByRole('button', { name: 'Nothing relevant here' }));
      };
      const pick = screen.getByLabelText('Text to read');
      await aside('We make paper.');
      expect(within(pick).getByRole('option', { name: /look 2.*unsaved changes/ })).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Open its facts' }));
      expect(within(shown()).getByRole('button', { name: 'Undo' })).toBeDisabled();
      await aside('Tools Engineer');
      await user.selectOptions(pick, 'obs-2');
      expect(within(shown()).getByRole('button', { name: 'Undo' })).toBeEnabled();
      await user.click(within(shown()).getByRole('button', { name: 'Save facts' }));
      await waitFor(() => expect(sent).toHaveLength(1));
      // Each save carries its own text's facts, and saving one leaves the other as it was.
      expect(sent[0]).toMatchObject({
        path: `${L}/observations/obs-2/extractions`,
        body: { expected_revision: 1, extraction: { ignored: [{ start: 15, end: 29 }] } },
      });
      await waitFor(() =>
        expect(within(pick).queryByRole('option', { name: /look 2.*unsaved/ })).toBeNull(),
      );
      expect(within(pick).getByRole('option', { name: /look 1.*unsaved changes/ })).toBeTruthy();
      await user.selectOptions(pick, 'obs-1');
      expect(within(shown()).getByRole('button', { name: 'Undo' })).toBeEnabled();
    });

    it('recording a newer text keeps unsaved work on the one before', async () => {
      const user = userEvent.setup();
      server.use(
        http.post(`${L}/sources/src-1/observations`, () => {
          const next = { ...observation('obs-2'), id: 'obs-3', extraction: null };
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (lead as any).sources[0].observations.push(next);
          return HttpResponse.json({ id: 'obs-3' }, { status: 201 });
        }),
      );
      open(`/leads/${ID}`);
      await user.click(await screen.findByRole('button', { name: 'Open its facts' }));
      await user.click(within(shown()).getByRole('button', { name: 'Remove' }));
      await user.type(screen.getByLabelText('Newer text'), 'Newer');
      await user.click(screen.getByRole('button', { name: 'Save newer text' }));
      await waitFor(() => expect(shown()).toHaveAccessibleName(/look 3/));
      await user.selectOptions(screen.getByLabelText('Text to read'), 'obs-1');
      expect(within(shown()).getByRole('button', { name: 'Undo' })).toBeEnabled();
      expect(sent).toEqual([]);
    });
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

describe('what was found automatically', () => {
  const open = async (runs: unknown[], leads: unknown[] = []) => {
    server.use(
      http.get(L, () => HttpResponse.json({ leads })),
      http.get('/api/discovery', () => HttpResponse.json({ runs })),
    );
    render(
      <MemoryRouter initialEntries={['/leads']}>
        <App />
      </MemoryRouter>,
    );
    return within(await screen.findByRole('region', { name: 'Found automatically' }));
  };
  it('counts one of a thing as one', async () => {
    const counts = (n: number) => ({
      unresolved: n,
      held: n,
      passed_over: n,
      links_without_a_job: n,
    });
    const source = (name: string, n: number) => ({
      source: name,
      status: 'ok',
      detail: null,
      counts: counts(n),
      items: [],
    });
    const p = await open([
      {
        id: 'r1',
        status: 'finished',
        started_at: '2026-12-22T14:30:00Z',
        sources: [source('lever:one', 1), source('lever:two', 2)],
      },
    ]);
    const says = (name: RegExp) => p.getByRole('row', { name }).lastElementChild!.textContent;
    expect(says(/one/)).toBe(
      '1 without its text, 1 not compared, read only in part, 1 other title, 1 link that names no job clearly',
    );
    expect(says(/two/)).toBe(
      '2 without their text, 2 not compared, read only in part, 2 other titles, 2 links that name no job clearly',
    );
  });
  it('says so when there was no run', async () => {
    expect((await open([])).getByText(/No run yet/)).toBeTruthy();
  });
  it('lists each lead once, and a source that failed beside those that did not', async () => {
    const item = { lead_id: ID, what: 'missing', label: 'Data Engineer' };
    const source = { status: 'ok', detail: null, counts: { missing: 1 }, items: [item] };
    const p = await open([
      {
        id: 'r1',
        status: 'partial',
        started_at: '2026-12-22T14:30:00Z',
        sources: [
          { ...source, source: 'lever-eu:cedar' },
          { ...source, source: 'hn-jobs' },
          {
            source: 'alerts',
            status: 'stale',
            detail: 'no message since 2026-12-01',
            counts: {},
            items: [],
          },
        ],
      },
    ]);
    expect(p.getAllByRole('link', { name: 'Data Engineer' })).toHaveLength(1);
    expect(p.getByText(/does not prove they are closed/)).toBeTruthy();
    expect(p.getByRole('row', { name: /cedar \(Lever EU\) Read 1 no longer listed/ })).toBeTruthy();
    expect(
      p.getByRole('row', { name: /Job alerts Nothing arrives.*2026-12-01.* None/ }),
    ).toBeTruthy();
  });
  it.each([
    ['verified', 'continue', 'Verified for now', ''],
    ['recheck', 'continue', 'Out of date: check again', ' (now: Out of date: check again)'],
    [null, 'continue', 'Eligible, pending verification', ' (now: Eligible, pending verification)'],
    ['verified', 'reject', 'Reject', ' (now: Reject)'],
  ])(
    'says the same in the list and beside what a run verified: %s, %s',
    async (standing, action, row, note) => {
      const p = await open(
        [
          {
            id: 'r1',
            status: 'finished',
            started_at: '2026-12-22T14:30:00Z',
            sources: [
              {
                source: 'judged',
                status: 'ok',
                detail: null,
                counts: { verified: 1 },
                items: [{ lead_id: ID, what: 'verified', label: 'Tools Engineer' }],
              },
            ],
          },
        ],
        [
          {
            id: ID,
            label: 'Tools Engineer',
            context: { type: 'employment' },
            created_at: '2026-12-22T14:30:00Z',
            latest: {
              id: ID,
              effective: { action, review: null },
              duplicate: null,
              priority: { level: 'normal' },
            },
            verification: standing,
          },
        ],
      );
      const line = await screen.findByRole('row', { name: /^Tools Engineer/ });
      expect(within(line).getAllByRole('cell')[2]!.textContent).toBe(row);
      expect(p.getByRole('listitem').textContent).toBe(`Tools Engineer${note}`);
    },
  );
  it('says what rules verified, what waits for the owner and why', async () => {
    const p = await open([
      {
        id: 'r1',
        status: 'finished',
        started_at: '2026-12-22T14:30:00Z',
        sources: [
          {
            source: 'judged',
            status: 'ok',
            detail: null,
            counts: {
              verified: 1,
              eligible: 1,
              open: 3,
              new: 0,
              'needs.employer_not_set_up': 1,
              'needs.passages_not_read': 3,
              'needs.identity_unverified': 1,
            },
            items: [
              { lead_id: ID, what: 'verified', label: 'Tools Engineer' },
              {
                lead_id: '22222222-2222-4222-8222-222222222222',
                what: 'yours',
                label: 'Relay Engineer',
              },
            ],
          },
        ],
      },
    ]);
    const judged = within(p.getByRole('group', { name: 'Judged by fixed rules' }));
    expect(
      judged.getByText(/1 verified, 1 suitable, not verified, 3 with open points/),
    ).toBeTruthy();
    expect(judged.getAllByRole('listitem').map((l) => l.textContent)).toEqual([
      'Some passages were not read: 3',
      'The employer is not in your settings: 1',
      expect.stringMatching(/: 1$/),
    ]);
    expect(p.getByRole('heading', { name: 'Verified by fixed rules' })).toBeTruthy();
    expect(p.getByRole('link', { name: 'Relay Engineer' })).toBeTruthy();
    expect(p.queryByRole('row', { name: /judged/ })).toBeNull();
  });
});
