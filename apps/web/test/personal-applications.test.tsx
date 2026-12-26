import { render, screen, within } from '@testing-library/react';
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
    form: { action: 'https://jobs.example.test/1/apply' },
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
  await userEvent.click(within(good).getByRole('button', { name: /Approve/ }));

  const open = screen.getByRole('article', { name: /Sent before/ });
  await userEvent.selectOptions(within(open).getByLabelText('They say it'), 'refused');
  await userEvent.type(within(open).getByLabelText('When they said so'), '2026-12-22T10:00');
  await userEvent.type(within(open).getByLabelText('What they said'), 'It never arrived.');
  await userEvent.click(within(open).getByRole('button', { name: 'Save' }));
  await vi_wait(() => sent.length === 2);
  expect(sent).toEqual([
    ['/api/sending/packets/good/authorize', { sha256: 'a'.repeat(64) }],
    ['/api/sending/attempts/t1/settle', { outcome: 'refused', text: 'It never arrived.' }],
  ]);
});
const vi_wait = async (ok: () => boolean) => {
  for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};
