import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { OpeningsPage } from '../src/personal/OpeningsPage';
import { server } from './server';

const START = '2026-12-30T06:00:00.000Z';
const opening = (id: string, assessed_at: string) => ({
  lead_id: id,
  label: `Job ${id}`,
  url: null,
  also: [],
  source: 'linkedin',
  employer: null,
  first_seen_at: null,
  read_through_search: true,
  gone: false,
  state: 'ranked',
  recommendation: 'pursue',
  score: 300,
  assessed_at,
  body: null,
});
const show = (steps: unknown[]) => {
  server.use(
    http.get('/api/work', () =>
      HttpResponse.json({
        openings: [
          opening('old', '2026-12-29T20:00:00.000Z'),
          opening('new', '2026-12-30T07:00:00.000Z'),
          {
            ...opening('both', '2026-12-29T20:00:00.000Z'),
            url: 'https://jobs.ashbyhq.com/a/1',
            also: ['https://www.linkedin.com/jobs/view/1'],
          },
          {
            ...opening('board', '2026-12-29T20:00:00.000Z'),
            source: 'ashby',
            maybe_same: [
              { label: 'Job twin', applied: false },
              { label: 'Job sent before', applied: true },
            ],
          },
          {
            ...opening('moved', '2026-12-29T20:00:00.000Z'),
            state: 'waiting',
            changed: true,
            recommendation: null,
            score: null,
            assessed_at: null,
          },
          { ...opening('stale', '2026-12-30T07:00:00.000Z'), open: 'unknown' },
          {
            ...opening('sent', '2026-12-29T20:00:00.000Z'),
            source: 'greenhouse',
            state: 'applied',
          },
        ],
        passes: [
          {
            id: 'p',
            started_at: START,
            finished_at: null,
            status: 'running',
            scheduled: true,
            steps,
          },
        ],
        sites: {},
        runs: [],
        employers: [],
        researched: 0,
        attempts: {},
        next: { search: START, applications: null, discovery: null },
      }),
    ),
  );
  render(
    <MemoryRouter>
      <OpeningsPage />
    </MemoryRouter>,
  );
};
const step = (name: string, status: string, detail: string | null = null) => ({
  step: name,
  status,
  detail,
  counts: {},
});
afterEach(cleanup);

describe('the openings of a night', () => {
  it('says when the list is ready, and shows only what is new', async () => {
    show([step('batch', 'waiting', START), step('postings', 'ok')]);
    expect(await screen.findByText(/every posting is read and assessed/)).toBeInTheDocument();
    // A batch that is still going is no failure.
    expect(screen.queryByText(/did not go through/)).toBeNull();
    expect(screen.getByText('Job old')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/Only new in the last batch \(1\)/));
    expect(screen.queryByText('Job old')).toBeNull();
    expect(screen.getByText('Job new')).toBeInTheDocument();
  });

  it('shows every source in one list, and what may have expired apart from it', async () => {
    show([]);
    expect(await screen.findByRole('link', { name: 'Job both' })).toHaveAttribute(
      'href',
      'https://www.linkedin.com/jobs/view/1',
    );
    expect(screen.getByRole('link', { name: 'also on the employer’s board' })).toHaveAttribute(
      'href',
      'https://jobs.ashbyhq.com/a/1',
    );
    expect(screen.getByRole('button', { name: 'Pursue (4)' })).toBeInTheDocument();
    expect(screen.getByText('Job board')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Applied (1)' })).toBeInTheDocument();
    expect(screen.getByText(/Possible duplicate/)).toHaveTextContent(
      'the same title is also on “Job twin”, “Job sent before” (you applied).',
    );
    expect(screen.queryByText('Job stale')).toBeNull();
    expect(screen.queryByText('Job moved')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Not assessed yet (1)' }));
    expect(screen.getByText(/has changed since it was assessed/)).toBeInTheDocument();
    expect(screen.queryByText(/rank/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'May have expired (1)' }));
    expect(screen.getByText('Job stale')).toBeInTheDocument();
  });

  it('records in one click that the owner applied, by the address that the posting is known by', async () => {
    show([]);
    const board = 'https://jobs.ashbyhq.com/a/11111111-2222-4333-8444-555555555555';
    const job = {
      ...opening('x', '2026-12-29T20:00:00.000Z'),
      key: 'ashby:a/11111111-2222-4333-8444-555555555555',
      label: 'Backend Engineer (Hazel)',
      url: board,
      also: ['https://www.linkedin.com/jobs/view/4505000001'],
    };
    let sent: { idempotency_key: string }[] = [];
    let state = 'ranked';
    server.use(
      http.get('/api/work', () =>
        HttpResponse.json({
          openings: [{ ...job, state }],
          passes: [],
          sites: {},
          runs: [],
          employers: [],
          researched: 0,
          attempts: {},
          next: { search: null, applications: null, discovery: null },
        }),
      ),
      http.get('/api/ledger/organizations', () => HttpResponse.json({ organizations: [] })),
      http.post('/api/ledger/activities', async ({ request }) => {
        sent = [...sent, (await request.json()) as (typeof sent)[number]];
        if (sent.length === 1)
          return HttpResponse.json(
            {
              code: 'possible_duplicate',
              message: 'x',
              detail: { candidates: [{ label: 'Tools Engineer' }] },
            },
            { status: 409 },
          );
        state = 'applied';
        return HttpResponse.json({ activity_id: 'a', warnings: [] }, { status: 201 });
      }),
    );
    cleanup();
    render(
      <MemoryRouter>
        <OpeningsPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'I applied' }));
    expect(await screen.findByText(/Not recorded yet.*Tools Engineer/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /different job/ }));
    expect(await screen.findByRole('button', { name: 'Applied (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pursue (0)' })).toBeInTheDocument();
    expect(sent[1]).toMatchObject({
      kind: 'application',
      new_organization: { display_name: 'Hazel' },
      new_opportunity: { role_title: 'Backend Engineer', url: board },
      duplicate_decision: { confirm_new: true },
      facts: { result: 'submitted', mode: 'personal', posting_url: board },
    });
    expect(sent[1]!.idempotency_key).not.toBe(sent[0]!.idempotency_key);
  });

  it('rejects an opening for a reason in their own words, and takes it back', async () => {
    let rejected: { reason: string; at: string } | null = null;
    const sent: unknown[] = [];
    let fail = true;
    show([]);
    cleanup();
    server.use(
      http.get('/api/work', () =>
        HttpResponse.json({
          openings: [
            {
              ...opening('x', '2026-12-29T20:00:00.000Z'),
              state: rejected ? 'rejected' : 'ranked',
              rejected,
            },
          ],
          passes: [],
          sites: {},
          runs: [],
          employers: [],
          researched: 0,
          attempts: {},
          next: { search: null, applications: null, discovery: null },
        }),
      ),
      http.put('/api/work/openings/x/rejection', async ({ request }) => {
        const { reason } = (await request.json()) as { reason: string | null };
        if (fail) {
          fail = false;
          return HttpResponse.json({ code: 'x', message: 'Try again.' }, { status: 500 });
        }
        sent.push(reason);
        rejected = reason ? { reason, at: START } : null;
        return HttpResponse.json({ reason });
      }),
    );
    render(
      <MemoryRouter>
        <OpeningsPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const box = within(screen.getByRole('dialog', { name: 'Reject this opening?' }));
    const go = box.getByRole('button', { name: 'Reject opening' });
    expect(go).toBeDisabled(); // not without a reason
    await userEvent.type(box.getByLabelText('Reason'), '  ');
    expect(go).toBeDisabled();
    await userEvent.type(box.getByLabelText('Reason'), 'Pays less outside the city.');
    await userEvent.click(go);
    expect(await box.findByRole('alert')).toHaveTextContent('Not rejected.');
    await userEvent.click(go);
    await userEvent.click(await screen.findByRole('button', { name: 'Rejected (1)' }));
    expect(screen.getByText('Pays less outside the city.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'I applied' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Undo rejection' }));
    expect(await screen.findByRole('button', { name: 'Pursue (1)' })).toBeInTheDocument();
    expect(sent).toEqual(['Pays less outside the city.', null]);
  });

  it('says that a batch is done', async () => {
    show([step('batch', 'ok', START), step('postings', 'ok')]);
    expect(await screen.findByText('done')).toBeInTheDocument();
  });
});
