import { cleanup, render, screen } from '@testing-library/react';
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

  it('says that a batch is done', async () => {
    show([step('batch', 'ok', START), step('postings', 'ok')]);
    expect(await screen.findByText('done')).toBeInTheDocument();
  });
});
