import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReportData, ReportRow } from '@wma/shared';
import { App } from '../src/App';
import { server } from './server';

const SESSION = {
  user: { display_name: 'Owner' },
  mode: 'record',
  timezone: 'America/Chicago',
  capabilities: { mode: 'record', stopped: false, allowed: ['local_records'], denied: [] },
};

const contact = {
  person: null,
  intermediary: null,
  street: null,
  city: null,
  state: null,
  postal_code: null,
  phone: null,
  fax: null,
  email: null,
  web_address: null,
};
const row = (over: Partial<ReportRow>): ReportRow => ({
  row_id: 'r-1',
  activity_id: 'a1',
  revision: 1,
  date: '2026-12-14',
  time: null,
  kind: 'application',
  category: 'submission',
  result: 'submitted',
  mode: 'personal',
  method: 'online',
  variant: 'primary',
  opportunity_type: 'employment',
  organization: 'Cedar Example',
  title: 'Developer',
  candidacy: null,
  address: 'https://cedar.example/jobs/1',
  contact,
  receipt: 'available',
  evidence_count: 1,
  terms: null,
  warnings: [],
  ...over,
});

function view(over: Partial<ReportData> = {}, extra: Record<string, unknown> = {}) {
  const data: ReportData = {
    type: 'employment',
    schema: 1,
    template: 'employment-history/1',
    range: { start: '2026-12-13', end: '2026-12-19', zone: 'America/Chicago', label: null },
    filters: {},
    generated_at: '2026-12-21T18:00:00Z',
    weeks: [
      {
        week_start: '2026-12-13',
        week_end: '2026-12-19',
        slice_start: '2026-12-13',
        slice_end: '2026-12-19',
        partial: false,
        row_ids: ['r-1'],
        metrics: { submitted: 1, with_receipt: 1 } as never,
      },
    ],
    rows: [row({})],
    undated: [row({ row_id: 'r-2', activity_id: 'a2', date: '', organization: 'Ginkgo Example' })],
    later: [],
    excluded: [],
    evidence: [
      {
        link_id: 'l1',
        row_id: 'r-1',
        label: 'confirmation_page',
        purpose: 'confirmation',
        media_type: 'application/pdf',
        byte_count: 100,
        sha256: 'a'.repeat(64),
        available: true,
        redacted_copy: false,
      },
      {
        link_id: 'l2',
        row_id: 'r-1',
        label: 'receipt',
        purpose: 'confirmation',
        media_type: 'text/plain',
        byte_count: 10,
        sha256: 'b'.repeat(64),
        available: false,
        redacted_copy: false,
      },
    ],
    warnings: [],
    incomplete: false,
    employment: {
      submitted: 1,
      primary: 1,
      supplemental: 0,
      personal: 1,
      assisted: 0,
      autonomous: 0,
      unknown_mode: 0,
      with_receipt: 1,
      confirmations: 0,
      interviews: 0,
      invitations: 0,
      employer_contacts: 0,
      job_fairs: 0,
      other_actions: 0,
      failed: 0,
      unconfirmed: 0,
      rejections: 0,
      offers: 0,
      withdrawals: 0,
      hired: 0,
    },
    ...over,
  } as ReportData;
  return {
    id: 's1',
    root_id: 's1',
    parent_id: null,
    revision: 1,
    type: data.type,
    request: {},
    generated_at: data.generated_at,
    template: data.template,
    data,
    data_sha256: 'c'.repeat(64),
    filing_date: null,
    hold: false,
    live_changed: false,
    files: [],
    revisions: [{ id: 's1', revision: 1, generated_at: data.generated_at }],
    retention: { suggested_review_after: null, reason: 'Keep it while it might be asked for.' },
    ...extra,
  };
}

let meta: HTMLMetaElement;
let posted: Array<{ url: string; body: Record<string, unknown> }>;
beforeEach(() => {
  meta = document.createElement('meta');
  meta.name = 'wma-mode';
  meta.content = 'record';
  document.head.appendChild(meta);
  posted = [];
  server.use(
    http.get('/api/session', () => HttpResponse.json(SESSION)),
    http.get('/api/reports/requirements', () => HttpResponse.json({ requirements: [] })),
  );
});
afterEach(() => meta.remove());

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

const record =
  (status = 204, json?: unknown) =>
  async ({ request }: { request: Request }) => {
    posted.push({
      url: new URL(request.url).pathname,
      body: (await request.json()) as Record<string, unknown>,
    });
    return json === undefined
      ? new HttpResponse(null, { status })
      : HttpResponse.json(json, { status });
  };

describe('report view and export (02-A, 02-E)', () => {
  it('shows counts, undated rows and drill-down links; the export default is minimal', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/reports/s1', () => HttpResponse.json(view())),
      http.post(
        '/api/reports/s1/exports',
        record(201, { export_id: 'e1', files: [], replayed: false }),
      ),
    );
    renderAt('/reports/view/s1');
    expect(
      await screen.findByRole('heading', { name: /Employment history: / }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Application submitted' })).toHaveAttribute(
      'href',
      '/ledger/activities/a1',
    );
    expect(screen.getByText(/Undated \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Will save: PDF\./)).toBeInTheDocument();
    // A ZIP lists evidence one by one, none chosen; a missing file cannot be chosen.
    await user.click(screen.getByRole('checkbox', { name: 'Bundle in a ZIP' }));
    const pdf = screen.getByRole('checkbox', { name: /Confirmation page for Cedar Example/ });
    const gone = screen.getByRole('checkbox', { name: /Receipt for Cedar Example/ });
    expect(pdf).not.toBeChecked();
    expect(gone).toBeDisabled();
    await user.click(pdf);
    expect(screen.getByText(/in one ZIP with 1 evidence file\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save export' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]!.body).toMatchObject({
      formats: ['pdf'],
      zip: true,
      evidence_link_ids: ['l1'],
      accept_incomplete: false,
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Saved 0 files.');
  });

  it('an incomplete report needs an explicit decision before export', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/reports/s1', () =>
        HttpResponse.json(
          view({
            incomplete: true,
            warnings: [{ code: 'partial_week', message: 'This covers only part of a week.' }],
          }),
        ),
      ),
    );
    renderAt('/reports/view/s1');
    const save = await screen.findByRole('button', { name: 'Save export' });
    expect(save).toBeDisabled();
    expect(screen.queryByText(/The CSV has rows only/)).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: /CSV/ }));
    expect(screen.getByText(/The CSV has rows only/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /This report is incomplete/ }));
    expect(save).toBeEnabled();
  });

  it('a changed history keeps the frozen report and offers a new revision', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/reports/s1', () => HttpResponse.json(view({}, { live_changed: true }))),
      http.get('/api/reports/s2', () =>
        HttpResponse.json(
          view(
            {},
            {
              id: 's2',
              revision: 2,
              revisions: [
                { id: 's1', revision: 1, generated_at: '' },
                { id: 's2', revision: 2, generated_at: '' },
              ],
            },
          ),
        ),
      ),
      http.post('/api/reports/s1/regenerate', record(201, { id: 's2' })),
    );
    renderAt('/reports/view/s1');
    expect(
      await screen.findByText(/Records changed after this report was frozen/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Prepare revision 2' }));
    expect(await screen.findByText(/Revision 2 of 2/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Revision 1' })).toHaveAttribute(
      'href',
      '/reports/view/s1',
    );
  });
});

describe('weekly selection (02-C)', () => {
  const candidates = [
    {
      activity_id: 'a1',
      revision: 1,
      date: '2026-12-13',
      time: null,
      kind: 'application',
      result: 'submitted',
      mode: 'personal',
      organization: 'Birch, Example',
      title: 'Developer',
      state: 'selectable',
      selected: false,
      stale: false,
      reviewed_assisted: false,
    },
    {
      activity_id: 'a2',
      revision: 1,
      date: '2026-12-14',
      time: null,
      kind: 'application',
      result: 'submitted',
      mode: 'assisted',
      organization: 'Cedar Example',
      title: null,
      state: 'needs_review',
      selected: false,
      stale: false,
      reviewed_assisted: false,
    },
    {
      activity_id: 'a3',
      revision: 1,
      date: '2026-12-15',
      time: null,
      kind: 'application',
      result: 'submitted',
      mode: 'autonomous',
      organization: 'Dogwood Example',
      title: null,
      state: 'not_creditable',
      selected: false,
      stale: false,
      reviewed_assisted: false,
    },
    {
      activity_id: 'a4',
      revision: 2,
      date: '2026-12-16',
      time: null,
      kind: 'interview',
      result: 'completed',
      mode: 'personal',
      organization: 'Acorn Example',
      title: null,
      state: 'selectable',
      selected: true,
      stale: true,
      reviewed_assisted: false,
    },
  ];

  it('selects nothing by default, asks for review of assisted actions and reconfirms changes', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/reports/weeks/2026-12-13', () =>
        HttpResponse.json({
          week_start: '2026-12-13',
          week_end: '2026-12-19',
          candidates,
          requirement: { status: 'value', value: 3 },
          claimant_name: 'Sample Person',
        }),
      ),
      http.post('/api/reports/selections', record()),
    );
    renderAt('/reports/weekly?week=2026-12-13');
    // The name of the profile stands there, and another can be typed or none.
    const name = await screen.findByDisplayValue('Sample Person');
    await user.clear(name);
    expect(name).toHaveValue('');
    await user.type(name, 'S. Person');
    expect(name).toHaveValue('S. Person');
    const birch = await screen.findByRole('checkbox', {
      name: /Include Application: Birch, Example/,
    });
    expect(birch).not.toBeChecked();
    expect(screen.getByText(/Selected:/).parentElement).toHaveTextContent(
      'Selected: 0 · Number you entered: 3 · 3 more to reach it',
    );
    // Autonomous: no checkbox at all.
    expect(screen.queryByRole('checkbox', { name: /Dogwood/ })).not.toBeInTheDocument();
    const cedar = screen.getByRole('checkbox', { name: /Include Application: Cedar Example/ });
    expect(cedar).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'I reviewed this entry' }));
    expect(cedar).toBeEnabled();
    await user.click(cedar);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]!.body).toEqual({
      week_start: '2026-12-13',
      activity_id: 'a2',
      revision: 1,
      reviewed_assisted: true,
    });
    // A selection whose record changed is not counted and must be reconfirmed at its new revision.
    const stale = screen.getByText('Changed since selected').closest('td')!;
    await user.click(within(stale).getByRole('button', { name: 'Reconfirm' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]!.body).toMatchObject({ activity_id: 'a4', revision: 2 });
    expect(screen.getByText(/never says whether a week meets any requirement/)).toBeInTheDocument();
  });
});

describe('home reminders (02-C)', () => {
  it('lists reminder states and acknowledges one', async () => {
    const user = userEvent.setup();
    let done = false;
    server.use(
      http.get('/api/local-status', () =>
        HttpResponse.json({ database: 'ok', storage: 'ok', inactive_services: [] }),
      ),
      http.get('/api/reports/dashboard', () =>
        HttpResponse.json({
          today: '2026-12-21',
          reminders: [
            {
              id: 'm1',
              kind: 'filing',
              title: 'File the weekly claim',
              due_date: '2026-12-20',
              note: null,
              snoozed_until: null,
              state: done ? 'done' : 'overdue',
            },
          ],
          weeks: [
            {
              week_start: '2026-12-13',
              week_end: '2026-12-19',
              requirement: { status: 'none', value: null },
              selected: 0,
              incomplete: true,
              in_progress: false,
            },
            {
              week_start: '2026-12-20',
              week_end: '2026-12-26',
              requirement: { status: 'none', value: null },
              selected: 0,
              incomplete: true,
              in_progress: true,
            },
          ],
        }),
      ),
      http.post('/api/reports/reminders/m1', async (info) => {
        done = true;
        return record()(info);
      }),
    );
    renderAt('/');
    const list = await screen.findByRole('list', { name: 'Reminders' });
    expect(list).toHaveTextContent('Overdue · Filing: File the weekly claim');
    expect(screen.getByRole('link', { name: /Last week/ })).toHaveAttribute(
      'href',
      '/reports/weekly?week=2026-12-13',
    );
    await user.click(within(list).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.getByText('No open reminders.')).toBeInTheDocument());
    expect(posted[0]!.body).toEqual({ acknowledge: true });
  });
});
