import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import {
  ApplicationsPage,
  type Attempt,
  type Packet,
} from '../src/personal/applications/ApplicationsPage';
import { server } from './server';

const packet = (id: string, over: Partial<Packet['body']> = {}): Packet => ({
  id,
  lead_id: 'l1',
  revision: 2,
  sha256: 'a'.repeat(64),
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
const attempt: Attempt = {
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

it('approves the version on screen, never one with open points, and settles an unclear attempt', async () => {
  const sent: [string, unknown][] = [];
  const packets = [
    packet('good'),
    packet('stuck', { blocks: [{ code: 'consent', question: 'I agree to arbitration' }] }),
  ];
  server.use(
    http.get('/api/sending', () => HttpResponse.json({ packets, attempts: [attempt] })),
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
const vi_wait = async (ok: () => boolean) => {
  for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};
