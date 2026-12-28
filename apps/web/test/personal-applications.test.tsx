import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it } from 'vitest';
import {
  ApplicationsPage,
  type Attempt,
  type Packet,
} from '../src/personal/applications/ApplicationsPage';
import type { Grant } from '../src/personal/applications/StandingPermission';
import { server } from './server';

const packet = (id: string, over: Partial<Packet['body']> = {}): Packet => ({
  id,
  lead_id: 'l1',
  revision: 2,
  sha256: 'a'.repeat(64),
  outdated: false,
  body: {
    employer: 'Hazel Example',
    title: `Engineer ${id}`,
    destination: 'https://jobs.example.test/1',
    form: {
      action: 'https://jobs.example.test/1/apply',
      hidden: [
        { name: 'origin', value: 'board' },
        { name: 'ref', value: '' },
      ],
    },
    resume: { display_name: 'resume.pdf', sha256: 'b'.repeat(64), evidence_id: 'e1' },
    entries: [
      { field_id: 'n', question: 'Name', value: 'Robin', authority: { by: 'fact' } },
      { field_id: 'r', question: 'Resume', value: null, authority: { by: 'approved_resume' } },
    ],
    blank: ['Website'],
    blocks: [],
    ...over,
  },
  authorization: null,
});
const standing = (id: string): Grant => ({
  id,
  per_day: 1,
  expires_at: '2026-12-28T18:00:00Z',
  covers: true,
  body: {
    employers: 'verified',
    items: [{ section: 'facts', id: 'n' }],
    resume: { display_name: 'cv.pdf' },
  },
});
const attempt: Attempt = {
  grant_id: null,
  authorization_id: 'w0',
  taken_back: false,
  id: 't1',
  lead_id: 'l1',
  employer: 'Hazel Example',
  title: 'Sent before',
  state: 'unknown',
  receipt: null,
  activity_id: null,
  receipt_missing: false,
  events: [{ state: 'unknown', detail: 'sent, but no answer came', at: '2026-12-21T18:00:00Z' }],
};

beforeEach(() =>
  server.use(
    http.get('/api/sending/grant/options', () => HttpResponse.json({ resume: null, items: [] })),
  ),
);

it('approves the version on screen, never one with open points, and settles an unclear attempt', async () => {
  const sent: [string, unknown][] = [];
  const packets = [
    packet('good'),
    packet('stuck', { blocks: [{ code: 'consent', question: 'I agree to arbitration' }] }),
  ];
  server.use(
    http.get('/api/sending', () =>
      HttpResponse.json({ packets, attempts: [attempt], grant: null, last_pass: null }),
    ),
    http.get('/api/sending/grant/options', () => HttpResponse.json({ resume: null, items: [] })),
    http.post('/api/sending/*', async ({ request }) => {
      sent.push([new URL(request.url).pathname, await request.json()]);
      return HttpResponse.json({});
    }),
  );
  render(
    <MemoryRouter>
      <ApplicationsPage />
    </MemoryRouter>,
  );
  const stuck = await screen.findByRole('article', { name: /Engineer stuck/ });
  expect(stuck).toHaveTextContent('Only you can do that: “I agree to arbitration”');
  expect(within(stuck).queryByRole('button')).toBeNull();

  const good = screen.getByRole('article', { name: /Engineer good/ });
  expect(within(good).getByRole('link', { name: 'resume.pdf' })).toHaveAttribute(
    'href',
    '/api/ledger/evidence/e1/download',
  );
  expect(within(good).getByRole('row', { name: /origin/ })).toHaveTextContent('board');
  expect(within(good).getByRole('row', { name: /ref/ })).toHaveTextContent('empty');
  // Pressed twice, said once.
  const yes = within(good).getByRole('button', { name: /Approve/ });
  fireEvent.click(yes);
  fireEvent.click(yes);

  const open = screen.getByRole('article', { name: /Sent before/ });
  await userEvent.selectOptions(within(open).getByLabelText('They say it'), 'refused');
  // Nothing is asked for that would not be kept.
  expect(within(open).queryByLabelText('When they said so')).toBeNull();
  await userEvent.type(within(open).getByLabelText('What they said'), 'It never arrived.');
  await userEvent.click(within(open).getByRole('button', { name: 'Save' }));
  await vi_wait(() => sent.length === 2);
  expect(sent).toEqual([
    ['/api/sending/packets/good/authorize', { sha256: 'a'.repeat(64) }],
    ['/api/sending/attempts/t1/settle', { outcome: 'refused', text: 'It never arrived.' }],
  ]);
});
it('takes an approval back while it is filled in, and leaves the standing permission apart', async () => {
  const sent: string[] = [];
  let taken_back = false;
  let grant: Grant | null = standing('g1');
  const one = (id: string, over: Partial<Attempt>) => ({ ...attempt, id, title: id, ...over });
  server.use(
    http.get('/api/sending', () =>
      HttpResponse.json({
        packets: [],
        grant,
        attempts: [
          one('mine', { state: 'sending', authorization_id: 'w1', taken_back }),
          one('covered', { state: 'reserved', authorization_id: 'w2', grant_id: 'g1' }),
          one('done', {
            state: 'not_sent',
            events: [{ state: 'not_sent', detail: 'not_authorized', at: '2026-12-21T18:00:00Z' }],
          }),
        ],
      }),
    ),
    http.post('/api/sending/*', ({ request }) => {
      sent.push(new URL(request.url).pathname);
      taken_back = true;
      return HttpResponse.json({});
    }),
  );
  const look = () =>
    render(
      <MemoryRouter>
        <ApplicationsPage />
      </MemoryRouter>,
    );
  const { unmount } = look();
  const mine = await screen.findByRole('article', { name: /^mine/ });
  const covered = screen.getByRole('article', { name: /^covered/ });
  expect(within(covered).queryByRole('button')).toBeNull();
  expect(covered).toHaveTextContent('turn off the permission above');
  const done = screen.getByRole('article', { name: /^done/ });
  expect(within(done).queryByRole('button')).toBeNull();
  expect(done).toHaveTextContent('Not sent (the approval ended before it left)');
  await userEvent.click(within(mine).getByRole('button', { name: 'Take back' }));
  await vi_wait(() => !within(mine).queryByRole('button'));
  expect(sent).toEqual(['/api/sending/authorizations/w1/revoke']);
  expect(mine).toHaveTextContent('Unless the form had already left, it is not sent.');
  unmount();
  // Turned off, replaced, or given for what has changed since: the one above is not to be blamed.
  for (const now of [null, standing('g2'), { ...standing('g1'), covers: false }]) {
    grant = now;
    const page = look();
    const it = await screen.findByRole('article', { name: /^covered/ });
    expect(it).toHaveTextContent('The permission it was under does not hold any more.');
    expect(it).not.toHaveTextContent('turn off');
    page.unmount();
  }
});
it('offers to file a receipt that was left out', async () => {
  const sent: string[] = [];
  const attempts = [{ ...attempt, state: 'acknowledged', receipt_missing: true }];
  server.use(
    http.get('/api/sending', () => HttpResponse.json({ packets: [], attempts })),
    http.post('/api/sending/*', ({ request }) => {
      sent.push(new URL(request.url).pathname);
      return HttpResponse.json({});
    }),
  );
  render(
    <MemoryRouter>
      <ApplicationsPage />
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'File the receipt' }));
  await vi_wait(() => sent.length === 1);
  expect(sent).toEqual(['/api/sending/attempts/t1/receipt']);
});
it('takes an approval back while something else is still running, and shows what came last', async () => {
  const word = { id: 'w1', expires_at: '2026-12-22T18:00:00Z' };
  const b = { ...packet('b'), authorization: word as Packet['authorization'] };
  const sent: string[] = [];
  let looks = 0;
  const gate = () => {
    let open = () => {};
    return { wait: new Promise<void>((go) => (open = go)), open: () => open() };
  };
  const [filing, stale] = [gate(), gate()];
  server.use(
    http.get('/api/sending', async () => {
      // What it saw is settled when it is asked, however late it answers.
      const packets = [packet('a'), { ...b }];
      if (++looks === 2) await stale.wait;
      return HttpResponse.json({ packets, attempts: [] });
    }),
    http.post('/api/sending/packets/a/authorize', async () => {
      sent.push('approve a');
      await filing.wait;
      return HttpResponse.json({});
    }),
    http.post('/api/sending/authorizations/w1/revoke', () => {
      sent.push('revoke b');
      b.authorization = null;
      return HttpResponse.json({});
    }),
  );
  render(
    <MemoryRouter>
      <ApplicationsPage />
    </MemoryRouter>,
  );
  const [a, card] = [
    await screen.findByRole('article', { name: /Engineer a/ }),
    screen.getByRole('article', { name: /Engineer b/ }),
  ];
  fireEvent.click(within(a).getByRole('button', { name: /Approve/ }));
  await vi_wait(() => sent.length === 1);
  // The first look after approving A is slow, and still from before B was taken back.
  filing.open();
  await vi_wait(() => looks === 2);
  fireEvent.click(within(card).getByRole('button', { name: 'Take back' }));
  await within(card).findByRole('button', { name: /Approve/ });
  expect(sent).toEqual(['approve a', 'revoke b']);
  stale.open();
  await new Promise((go) => setTimeout(go, 100));
  expect(within(card).queryByRole('button', { name: 'Take back' })).toBeNull();
});
it('does not wait for a request that hangs before it takes an approval back', async () => {
  const b = {
    ...packet('b'),
    authorization: { id: 'w1', expires_at: '2026-12-22T18:00:00Z' },
  };
  const sent: string[] = [];
  const attempts = [{ ...attempt, state: 'acknowledged', receipt_missing: true }];
  server.use(
    http.get('/api/sending', () => HttpResponse.json({ packets: [b], attempts })),
    http.post('/api/sending/*', async ({ request }) => {
      const { pathname } = new URL(request.url);
      sent.push(pathname);
      if (pathname.endsWith('/receipt')) await new Promise((go) => setTimeout(go, 1500));
      return HttpResponse.json({});
    }),
  );
  render(
    <MemoryRouter>
      <ApplicationsPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'File the receipt' }));
  fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
  await vi_wait(() => sent.length === 2);
  expect(sent[1]).toBe('/api/sending/authorizations/w1/revoke');
});
it('shows a packet of an earlier version as one to prepare again, beside everything else', async () => {
  const old = packet('old');
  delete (old.body.form as Partial<Packet['body']['form']>).hidden;
  const packets = [{ ...old, outdated: true }, packet('new')];
  server.use(http.get('/api/sending', () => HttpResponse.json({ packets, attempts: [attempt] })));
  render(
    <MemoryRouter>
      <ApplicationsPage />
    </MemoryRouter>,
  );
  const card = await screen.findByRole('article', { name: /Engineer old/ });
  expect(card).toHaveTextContent(
    'Prepare it again: docker compose run --rm applications prepare l1',
  );
  expect(within(card).queryByRole('button')).toBeNull();
  const now = screen.getByRole('article', { name: /Engineer new/ });
  expect(within(now).getByRole('button', { name: /Approve/ })).toBeVisible();
  expect(screen.getByRole('article', { name: /Sent before/ })).toBeVisible();
});
const vi_wait = async (ok: () => boolean) => {
  for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};

it('gives a standing permission only for what the owner ticked and saw', async () => {
  const sent: unknown[] = [];
  let [version, cv] = ['1'.repeat(64), 'cv.pdf'];
  const items = [
    { section: 'facts', id: 'n', asks: 'name', value: 'Robin' },
    { section: 'answers', id: 'n', asks: 'Expected salary', value: '100000' },
  ];
  server.use(
    http.get('/api/sending', () =>
      HttpResponse.json({ packets: [], attempts: [], grant: null, last_pass: null }),
    ),
    http.get('/api/sending/grant/options', () =>
      HttpResponse.json({ version, resume: { evidence_id: 'e', display_name: cv }, items }),
    ),
    http.post('/api/sending/grant', async ({ request }) => {
      const said = (await request.json()) as { version: string };
      sent.push(said);
      return said.version === version
        ? HttpResponse.json({}, { status: 201 })
        : HttpResponse.json({ code: 'options_changed', message: 'Look again.' }, { status: 409 });
    }),
  );
  render(
    <MemoryRouter>
      <ApplicationsPage />
    </MemoryRouter>,
  );
  const panel = await screen.findByRole('region', { name: 'Standing permission' });
  expect(panel).toHaveTextContent('Off. Nothing is sent unless you approve');
  await userEvent.click(within(panel).getByText('Turn it on'));
  const allow = await within(panel).findByRole('button', { name: 'Allow it' });
  for (const box of within(panel).getAllByRole('checkbox')) expect(box).not.toBeChecked();
  await userEvent.click(allow);
  expect(within(panel).getByRole('alert')).toHaveTextContent('Tick what may be given away');
  await userEvent.click(within(panel).getByLabelText('name: Robin'));
  await userEvent.type(within(panel).getByLabelText('Employer domains'), 'hazel.example');
  await userEvent.click(allow);
  await vi_wait(() => sent.length === 1);
  // The same id in the other section is another item, and was not ticked.
  const said = {
    version: '1'.repeat(64),
    employers: ['hazel.example'],
    items: [{ section: 'facts', id: 'n' }],
    per_day: 1,
    days: 7,
  };
  expect(sent).toEqual([said]);

  // Another resume was filed in the meantime.
  [version, cv] = ['2'.repeat(64), 'newer.pdf'];
  await userEvent.click(within(panel).getByLabelText('name: Robin'));
  if (!(within(panel).getByLabelText('name: Robin') as HTMLInputElement).checked)
    await userEvent.click(within(panel).getByLabelText('name: Robin'));
  await userEvent.click(within(panel).getByRole('button', { name: 'Allow it' }));
  expect(await screen.findByText('Look again.')).toBeVisible();
  expect(sent.slice(1)).toEqual([said]);
  await vi_wait(() => !!within(panel).queryByText(/newer\.pdf/));
  expect(panel).toHaveTextContent('It attaches newer.pdf');
  for (const box of within(panel).getAllByRole('checkbox')) expect(box).not.toBeChecked();
});
it('names each opening that waits, and why, without what would be answered', async () => {
  const one = (n: number, over: object) => ({
    lead_id: `l${n}`,
    title: `Engineer ${n}`,
    employer: 'Hazel Example',
    result: 'not_sent',
    why: null,
    asks: [],
    at: '2026-12-21T18:00:00Z',
    ...over,
  });
  const waiting = [
    one(1, { result: 'not_prepared', why: 'the form asks to prove a person is there' }),
    one(2, { why: 'item not covered', asks: ['Expected salary'] }),
    one(3, { result: 'needs_you', asks: ['Shoe size', 'Hat size'] }),
  ];
  const last_pass = {
    started_at: '2026-12-21T18:00:00Z',
    finished_at: '2026-12-21T18:01:00Z',
    counts: { verified: 4, acknowledged: 1, not_prepared: 1, not_sent: 1, needs_you: 1 },
  };
  server.use(
    http.get('/api/sending', () =>
      HttpResponse.json({ packets: [], attempts: [], grant: null, last_pass, waiting }),
    ),
  );
  render(
    <MemoryRouter>
      <ApplicationsPage />
    </MemoryRouter>,
  );
  const list = await screen.findByRole('list', { name: 'Waiting for you' });
  const [a, b, c] = within(list).getAllByRole('listitem');
  expect(a).toHaveTextContent(
    'Engineer 1, Hazel Example. It could not be prepared: the form asks to prove a person is there.',
  );
  expect(b).toHaveTextContent('something you did not allow to be given away. “Expected salary”');
  expect(c).toHaveTextContent('It has a question for you. “Shoe size”, “Hat size”');
  expect(within(b!).getByRole('link')).toHaveAttribute('href', '/leads/l2');
});
