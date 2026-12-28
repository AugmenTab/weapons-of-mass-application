import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SECTION_ITEM, SECTIONS } from '@wma/shared/owner-profile';
import { App } from '../src/App';
import { KINDS } from '../src/personal/profile/fields';
import { blankItem } from '../src/personal/profile/ItemForm';
import { server } from './server';

const SOURCE = '11111111-1111-4111-8111-111111111111';
const skill = (over = {}) => ({
  id: 'skill-1',
  kind: 'experience',
  state: 'stated',
  confidence: 'documented',
  sources: [{ source_id: SOURCE, start: null, end: null }],
  last_reviewed: null,
  private_note: null,
  approved_wording: null,
  disclosure: 'private',
  competency: 'Haskell',
  basis: 'paid_production',
  authorship: 'independent',
  periods: [{ start: '2020-01', end: null }],
  ...over,
});
const P = '/api/owner-profile';
let sent: { method: string; path: string; body: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
let section: Record<string, unknown>;

let meta: HTMLMetaElement;
afterEach(() => meta.remove());
beforeEach(() => {
  meta = document.createElement('meta');
  meta.name = 'wma-mode';
  meta.content = 'record';
  document.head.appendChild(meta);
  sent = [];
  section = {
    section: 'facts',
    draft: { version: 3, items: [skill()], updated_at: null },
    approved: null,
    revisions: [],
  };
  const record = async (request: Request) =>
    void sent.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body: await request.clone().json(),
    });
  server.use(
    http.get('/api/session', () =>
      HttpResponse.json({
        user: { display_name: 'Owner' },
        mode: 'record',
        timezone: 'America/Chicago',
        capabilities: { mode: 'record', stopped: false, allowed: [], denied: [] },
      }),
    ),
    http.get(`${P}/sources`, () =>
      HttpResponse.json({ sources: [{ id: SOURCE, kind: 'document', label: 'Letter' }] }),
    ),
    http.get(`${P}/sections/facts`, () => HttpResponse.json(section)),
    http.put(`${P}/sections/facts/draft`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({ version: 4 });
    }),
    http.post(`${P}/sections/facts/approve`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({ id: 'r1' }, { status: 201 });
    }),
  );
});

const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

describe('profile editor', () => {
  it('has a form for every kind the contract knows, with only fields it accepts', () => {
    for (const s of SECTIONS) {
      const schema = SECTION_ITEM[s] as unknown as {
        options?: { shape: Record<string, unknown> }[];
        shape?: Record<string, unknown>;
      };
      const shapes = schema.options?.map((o) => o.shape) ?? [schema.shape!];
      const kinds = shapes.map((x) => (x.kind as { value: string }).value);
      expect(Object.keys(KINDS[s]).sort()).toEqual([...kinds].sort());
      for (const shape of shapes) {
        const kind = (shape.kind as { value: string }).value;
        expect(Object.keys(blankItem(s, kind)).sort()).toEqual(Object.keys(shape).sort());
        const fields = KINDS[s][kind]!.fields.map((f) => f.key);
        const common = [
          'id',
          'kind',
          'state',
          'confidence',
          'sources',
          'last_reviewed',
          'private_note',
        ];
        expect([...fields, ...common].sort()).toEqual(Object.keys(shape).sort());
      }
    }
  });

  it('edits an item and saves the draft against the version that was read', async () => {
    const user = userEvent.setup();
    open('/profile/facts');
    const card = await screen.findByRole('article', { name: 'Haskell' });
    expect(within(card).getByText('Letter')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    await user.selectOptions(screen.getByLabelText('Who did the work'), 'agent_assisted');
    await user.type(screen.getByLabelText('Wording allowed in drafts'), 'Wrote Haskell.');
    await user.click(screen.getByRole('button', { name: 'Save to draft' }));
    await screen.findByText(/not approved yet/);
    expect(sent[0]!.body).toMatchObject({
      expected_version: 3,
      items: [{ id: 'skill-1', authorship: 'agent_assisted', approved_wording: 'Wrote Haskell.' }],
    });
  });

  it('shows what changed since approval and approves only what was ticked', async () => {
    section = {
      ...section,
      draft: {
        version: 3,
        items: [skill({ basis: 'training' }), skill({ id: 's2', competency: 'SQL' })],
        updated_at: null,
      },
      approved: {
        id: 'rev-1',
        section: 'facts',
        number: 1,
        items: [skill(), skill({ id: 'gone', competency: 'Perl' })],
        approved_at: '2026-12-01T00:00:00Z',
        revoked_at: null,
        revoke_reason: null,
      },
      revisions: [
        {
          id: 'rev-1',
          section: 'facts',
          number: 1,
          approved_at: '2026-12-01T00:00:00Z',
          revoked_at: null,
          revoke_reason: null,
          item_count: 2,
        },
      ],
    };
    const user = userEvent.setup();
    open('/profile/facts');
    const card = await screen.findByRole('article', { name: 'Haskell' });
    expect(within(card).getByText('Changed')).toBeInTheDocument();
    expect(within(card).getByText('(approved: Paid production)')).toBeInTheDocument();
    await user.click(within(card).getByRole('checkbox'));
    await user.click(within(screen.getByRole('article', { name: 'Perl' })).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Approve 2' }));
    await screen.findByText('Approved as a new version.');
    expect(sent[0]!.body).toEqual({
      expected_version: 3,
      expected_revision_id: 'rev-1',
      item_ids: ['skill-1'],
      remove_ids: ['gone'],
    });
  });

  it('keeps the form open when another tab saved first', async () => {
    server.use(
      http.put(`${P}/sections/facts/draft`, () =>
        HttpResponse.json(
          { code: 'stale_revision', message: 'This section was changed somewhere else.' },
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    open('/profile/facts');
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save to draft' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed somewhere else');
    expect(screen.getByLabelText('Skill')).toHaveValue('Haskell');
  });
});

it('import asks about each disagreement and never picks for the owner', async () => {
  server.use(
    http.post(`${P}/import/preview`, () =>
      HttpResponse.json({
        draft_version: 3,
        suggestions: [
          {
            item: skill({ id: 'import-1-1', competency: 'SQL' }),
            line: 1,
            says: [],
            status: 'new',
            existing_id: null,
            fields: [],
            changes: [],
          },
          {
            item: skill({ id: 'import-2-1' }),
            line: 2,
            says: ['authorship'],
            status: 'conflict',
            existing_id: 'skill-1',
            fields: ['authorship'],
            changes: [
              {
                field: 'authorship',
                outcome: 'conflict',
                current: 'independent',
                found: 'agent_assisted',
              },
            ],
          },
        ],
        untouched: [skill({ id: 'kept', competency: 'Fortran' })],
        unmapped: [{ line: 3, text: 'Something else' }],
      }),
    ),
    http.post(`${P}/import`, async ({ request }) => {
      sent.push({ method: 'POST', path: '', body: await request.json() });
      return HttpResponse.json({ version: 4, added: 2, duplicates: 0 });
    }),
  );
  const user = userEvent.setup();
  open('/profile/import');
  await user.type(await screen.findByLabelText('Résumé text'), 'x');
  await user.click(screen.getByRole('button', { name: 'Preview' }));
  expect(await screen.findByText(/Something else/)).toBeInTheDocument();
  expect(screen.getByText(/Independent → Agent assisted/)).toBeInTheDocument();
  expect(screen.getByText('Fortran')).toBeInTheDocument();
  const conflict = screen.getByLabelText(/line 2/);
  expect(conflict).toHaveValue('skip');
  await user.selectOptions(conflict, 'dispute');
  await user.click(screen.getByRole('button', { name: 'Add to draft' }));
  await screen.findByText(/Added 2 to the draft/);
  expect(sent[0]!.body.choices).toEqual([
    { id: 'import-1-1', action: 'add' },
    { id: 'import-2-1', action: 'dispute' },
  ]);
});
