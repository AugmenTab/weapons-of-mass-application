import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { server } from './server';

const SESSION = {
  user: { display_name: 'Owner' },
  mode: 'record',
  timezone: 'America/Chicago',
  capabilities: { mode: 'record', stopped: false, allowed: ['local_records'], denied: [] },
};

let meta: HTMLMetaElement;
let posted: Array<Record<string, unknown>>;
beforeEach(() => {
  meta = document.createElement('meta');
  meta.name = 'wma-mode';
  meta.content = 'record';
  document.head.appendChild(meta);
  posted = [];
  server.use(
    http.get('/api/session', () => HttpResponse.json(SESSION)),
    http.get('/api/ledger/organizations', () => HttpResponse.json({ organizations: [] })),
  );
});
afterEach(() => meta.remove());

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

describe('quick add (01.3)', () => {
  it('defaults to a job application and sends only visible fields', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/api/ledger/activities', async ({ request }) => {
        posted.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(
          {
            code: 'ledger_invalid',
            message: 'x',
            issues: [
              { field: 'occurred', code: 'nonexistent_time', message: 'That time does not exist.' },
            ],
          },
          { status: 422 },
        );
      }),
    );
    renderAt('/ledger/new');
    const type = await screen.findByLabelText('What was it for?');
    expect((type as HTMLSelectElement).value).toBe('employment:primary');
    expect((screen.getByLabelText('What happened?') as HTMLSelectElement).value).toBe(
      'application',
    );
    expect(screen.queryByText('Terms (optional)')).toBeNull();
    // Commercial selection reveals label and terms; switching back hides and drops them.
    await user.selectOptions(type, 'deliverable:batch');
    await user.type(screen.getByLabelText('Amount'), '250.00');
    expect(screen.getByLabelText('Opportunity label')).toBeInTheDocument();
    expect(screen.queryByLabelText('Role')).toBeNull();
    await user.selectOptions(type, 'employment:primary');
    expect(screen.queryByLabelText('Amount')).toBeNull();
    await user.type(screen.getByLabelText('Employer'), 'Acorn Example');
    await user.type(screen.getByLabelText('Role'), 'Backend Engineer');
    await user.selectOptions(screen.getByLabelText('Result'), 'submitted');
    await user.click(screen.getByRole('button', { name: 'Record activity' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    const body = posted[0] as {
      classification: unknown;
      kind: string;
      facts: { terms: unknown; acceptance_description: unknown };
      new_opportunity: unknown;
      status: string;
    };
    expect(body.classification).toEqual({ type: 'employment', variant: 'primary' });
    expect(body.kind).toBe('application');
    expect(body.status).toBe('recorded');
    expect(body.facts.terms).toBeNull();
    expect(body.facts.acceptance_description).toBeNull();
    expect(body.new_opportunity).toEqual({ role_title: 'Backend Engineer', url: null });
    // The server's issue appears near the date and the input is kept.
    expect(await screen.findByText('That time does not exist.')).toBeInTheDocument();
    expect((screen.getByLabelText('Role') as HTMLInputElement).value).toBe('Backend Engineer');
  });

  it('asks before recording a possible duplicate and can record it separately', async () => {
    const user = userEvent.setup();
    let n = 0;
    server.use(
      http.post('/api/ledger/activities', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        posted.push(body);
        n++;
        if (n === 1) {
          return HttpResponse.json(
            {
              code: 'possible_duplicate',
              message: 'dup',
              detail: {
                candidates: [
                  {
                    subject_id: 's1',
                    label: 'Backend Engineer',
                    organization: 'Acorn Example',
                    reason: 'same_posting',
                  },
                ],
              },
            },
            { status: 409 },
          );
        }
        return HttpResponse.json(
          {
            activity_id: 'a2',
            event_id: 'e',
            revision: 1,
            opportunity_id: 'o',
            subject_id: 's2',
            organization_id: 'g',
            warnings: [],
            replayed: false,
          },
          { status: 201 },
        );
      }),
      http.get('/api/ledger/activities/a2', () =>
        HttpResponse.json({ code: 'not_found', message: 'Not found' }, { status: 404 }),
      ),
    );
    renderAt('/ledger/new');
    await user.type(await screen.findByLabelText('Employer'), 'Acorn Example');
    await user.selectOptions(screen.getByLabelText('Result'), 'submitted');
    await user.click(screen.getByRole('button', { name: 'Record activity' }));
    const alert = await screen.findByText(/looks like something you already recorded/);
    expect(within(alert.parentElement!).getByText(/same posting/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /different role/ }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]!.duplicate_decision).toEqual({ confirm_new: true });
    expect(posted[1]!.idempotency_key).not.toBe(posted[0]!.idempotency_key);
  });

  it('an evening entry has the day of the owner, and how an interview was held is not assumed', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T02:00:00Z') });
    try {
      renderAt('/ledger/new?kind=interview&type=employment:primary&subject_id=s1');
      expect(await screen.findByLabelText('Date')).toHaveValue('2026-12-30');
      expect(screen.getByLabelText('How')).toHaveValue('unknown');
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unknown date is a choice, not today', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/api/ledger/activities', async ({ request }) => {
        posted.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ code: 'x', message: 'x' }, { status: 500 });
      }),
    );
    renderAt('/ledger/new');
    await user.click(await screen.findByLabelText('Date unknown'));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect((posted[0]!.facts as { occurred: unknown }).occurred).toEqual({
      precision: 'unknown',
      zone: 'America/Chicago',
    });
    expect(posted[0]!.status).toBe('draft');
  });
});

describe('history (01.3)', () => {
  it('shows employment first with readable dates, evidence and missing details', async () => {
    let query = '';
    server.use(
      http.get('/api/ledger/activities', ({ request }) => {
        query = new URL(request.url).search;
        return HttpResponse.json({
          items: [
            {
              activity_id: 'a1',
              kind: 'application',
              domain: 'employment',
              opportunity_type: 'employment',
              opportunity_variant: 'primary',
              organization_name: 'Birch, Example',
              title: 'Developer',
              local_date: '2026-12-13',
              time_precision: 'date',
              occurred_at: null,
              zone: 'America/Chicago',
              result: 'submitted',
              mode: 'personal',
              status: 'recorded',
              voided: false,
              revision: 1,
              evidence_count: 0,
              confirmation_count: 0,
              subject_id: 's',
              missing: ['receipt'],
            },
            {
              activity_id: 'a2',
              kind: 'application',
              domain: 'employment',
              opportunity_type: 'employment',
              opportunity_variant: 'primary',
              organization_name: 'Ginkgo Example',
              title: 'Engineer',
              local_date: null,
              time_precision: 'unknown',
              occurred_at: null,
              zone: 'America/Chicago',
              result: 'submitted',
              mode: 'personal',
              status: 'recorded',
              voided: false,
              revision: 1,
              evidence_count: 1,
              confirmation_count: 1,
              subject_id: 's2',
              missing: ['date'],
            },
          ],
          next_cursor: null,
        });
      }),
    );
    renderAt('/ledger');
    expect(await screen.findByText('Sun, Dec 13, 2026')).toBeInTheDocument();
    expect(query).toContain('domain=employment');
    expect(screen.getByText('Date unknown')).toBeInTheDocument();
    expect(screen.getByText('No receipt')).toBeInTheDocument();
    expect(screen.getByText('1 file')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Developer' })).toHaveAttribute(
      'href',
      '/ledger/activities/a1',
    );
  });
});
