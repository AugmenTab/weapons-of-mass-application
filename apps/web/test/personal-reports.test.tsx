import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  it('shows counts, undated rows and drill-down links; the PDF is one click', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/reports/s1', () => HttpResponse.json(view())),
      http.post('/api/reports/s1/download', async ({ request }) => {
        posted.push({ url: '', body: (await request.json()) as Record<string, unknown> });
        return new HttpResponse('file', {
          headers: { 'Content-Disposition': 'attachment; filename="woma-x-r1.pdf"' },
        });
      }),
    );
    const names: string[] = [];
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    renderAt('/reports/view/s1');
    expect(
      await screen.findByRole('heading', { name: /Employment history: / }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Application submitted' })).toHaveAttribute(
      'href',
      '/ledger/activities/a1',
    );
    expect(screen.getByText(/Undated \(1\)/)).toBeInTheDocument();
    // One click hands the PDF to the browser. Nothing is kept or listed.
    await user.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(names).toEqual(['woma-x-r1.pdf']));
    expect(posted[0]!.body).toEqual({
      format: 'pdf',
      evidence_link_ids: [],
      accept_incomplete: false,
    });
    expect(screen.queryByText(/Saved files/)).toBeNull();
    // A ZIP lists evidence one by one, none chosen; a missing file cannot be chosen.
    await user.click(screen.getByText('With receipts or other files (ZIP)'));
    const pdf = screen.getByRole('checkbox', { name: /Confirmation page for Cedar Example/ });
    const gone = screen.getByRole('checkbox', { name: /Receipt for Cedar Example/ });
    expect(pdf).not.toBeChecked();
    expect(gone).toBeDisabled();
    await user.click(pdf);
    await user.click(screen.getByRole('button', { name: 'Download ZIP' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]!.body).toMatchObject({ format: 'zip', evidence_link_ids: ['l1'] });
    click.mockRestore();
  });

  it('an incomplete report needs an explicit decision before the download', async () => {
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
    const save = await screen.findByRole('button', { name: 'Download PDF' });
    expect(save).toBeDisabled();
    expect(screen.getByText(/A CSV has rows only/)).toBeInTheDocument();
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

describe('work-search log (02-C)', () => {
  const candidates = [
    {
      activity_id: 'a1',
      date: '2026-12-13',
      time: null,
      kind: 'application',
      result: 'submitted',
      mode: 'personal',
      organization: 'Birch, Example',
      title: 'Developer',
      state: 'selectable',
    },
    {
      activity_id: 'a2',
      date: '2026-12-14',
      time: null,
      kind: 'application',
      result: 'submitted',
      mode: 'assisted',
      organization: 'Cedar Example',
      title: null,
      state: 'selectable',
    },
    {
      activity_id: 'a3',
      date: '2026-12-15',
      time: null,
      kind: 'application',
      result: 'submitted',
      mode: 'autonomous',
      organization: 'Dogwood Example',
      title: null,
      state: 'needs_review',
    },
    {
      activity_id: 'a4',
      date: '2026-12-16',
      time: null,
      kind: 'interview',
      result: 'completed',
      mode: 'personal',
      organization: 'Acorn Example',
      title: null,
      state: 'selectable',
    },
  ];

  it('lists what the owner did in the dates, and leaves out what they untick', async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    let files = 0;
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    server.use(
      http.get('/api/reports/log', ({ request }) => {
        asked.push(new URL(request.url).search);
        return HttpResponse.json({
          candidates,
          requirement: { status: 'value', value: 3 },
          claimant_name: 'Sample Person',
        });
      }),
      http.post(
        '/api/reports',
        record(201, view({ warnings: [{ code: 'blank_fields', message: 'A phone is blank.' }] })),
      ),
      http.post('/api/reports/s1/download', () => {
        files++;
        return new HttpResponse('file');
      }),
    );
    // Dates that are no whole week are fine.
    renderAt('/reports/weekly?period=custom&start=2026-12-10&end=2026-12-17');
    // The name of the profile stands there, and another can be typed.
    const name = await screen.findByDisplayValue('Sample Person');
    expect(asked).toEqual(['?start=2026-12-10&end=2026-12-17']);
    await user.clear(name);
    await user.type(name, 'S. Person');
    const birch = screen.getByRole('checkbox', { name: /Include Application: Birch, Example/ });
    expect(birch).toBeChecked();
    expect(screen.getByText(/In the log:/)).toHaveTextContent(
      'In the log: 3 · Number you entered: 3 per week',
    );
    // Not recorded as done by the owner: only when ticked.
    const dogwood = screen.getByRole('checkbox', { name: /Include Application: Dogwood/ });
    expect(dogwood).not.toBeChecked();
    await user.click(dogwood);
    await user.click(birch);
    await user.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]!.body).toMatchObject({
      type: 'weekly',
      start: '2026-12-10',
      end: '2026-12-17',
      claimant_name: 'S. Person',
      leave_out: ['a1'],
      reviewed: ['a3'],
    });
    // One click. What the file still lacks is said here and not in it.
    expect(await screen.findByText('A phone is blank.')).toBeInTheDocument();
    expect(files).toBe(1);
    click.mockRestore();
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
              done: 0,
              incomplete: true,
              in_progress: false,
            },
            {
              week_start: '2026-12-20',
              week_end: '2026-12-26',
              requirement: { status: 'none', value: null },
              done: 0,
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
      '/reports/weekly?period=custom&start=2026-12-13&end=2026-12-19',
    );
    await user.click(within(list).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.getByText('No open reminders.')).toBeInTheDocument());
    expect(posted[0]!.body).toEqual({ acknowledge: true });
  });
});
