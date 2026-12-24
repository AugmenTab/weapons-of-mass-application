import { expect, test } from '@playwright/test';
import { parsePosting, type Extraction } from '@wma/shared/evaluation';
import { evidence, guardEgress, signIn } from './support';

// Runs last: it approves synthetic profile items that the profile walk does not expect.
const known = { state: 'stated', confidence: 'documented', sources: [] };
const cert = (name: string) => ({
  ...known,
  id: `cert-${name.toLowerCase()}`,
  kind: 'credential',
  name,
  type: 'certification',
  expires_on: null,
});
const PREFERENCES = [
  { ...known, id: 'home', kind: 'location', fully_remote: true, home: 'OH', portability: [] },
  { ...known, id: 'out', kind: 'exclusions', undisclosed_party: true, unrelated_labor: true },
  {
    ...known,
    id: 'min',
    kind: 'compensation',
    channel: 'any',
    arrangement: 'any',
    employer: null,
    minimum: { amount: '150000', currency: 'USD' },
    basis: 'base',
    period: 'year',
  },
];
const TEXT = `Internal Tools Engineer
Company: Juniper Example
Fully remote in Ohio
License X and license Y are required.
Ohio: max $100,000
Outside Ohio: max $200,000`;

test('04-A: one of two licenses is waived, and pay outside the home state stays outside', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const origin = new URL(page.url()).origin;
  const call = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const r = await page.request.fetch(`/api${path}`, { method, data, headers: { origin } });
    expect(r.ok(), `${method} ${path}: ${r.status()}`).toBe(true);
    return (await r.json()) as T;
  };
  const approve = async (section: string, items: { id: string }[]) => {
    const P = `/owner-profile/sections/${section}`;
    type View = {
      draft: { version: number; items: { id: string }[] };
      approved: { id: string } | null;
    };
    const v = await call<View>('GET', P);
    const ids = items.map((i) => i.id);
    const { version } = await call<{ version: number }>('PUT', `${P}/draft`, {
      expected_version: v.draft.version,
      items: [...v.draft.items.filter((i) => !ids.includes(i.id)), ...items],
    });
    await call('POST', `${P}/approve`, {
      expected_version: version,
      expected_revision_id: v.approved?.id ?? null,
      item_ids: ids,
      remove_ids: [],
    });
  };
  const { id: source_id } = await call<{ id: string }>('POST', '/owner-profile/sources', {
    kind: 'statement',
    label: 'Synthetic statement',
  });
  const sourced = <T>(items: T[]) => items.map((i) => ({ ...i, sources: [{ source_id }] }));
  await approve('facts', sourced([cert('X'), cert('Y')]));
  await approve('preferences', sourced(PREFERENCES));

  const lead = await call<{ id: string }>('POST', '/leads', {
    request_key: 'browser-two-licenses',
    label: 'Synthetic licensed job',
    context: {
      type: 'employment',
      variant: 'primary',
      engagement: 'employee',
      channel: 'direct',
    },
    source: { role: 'self_hiring_employer', url: null },
    text: TEXT,
  });
  await page.goto(`/leads/${lead.id}`);
  await page.getByRole('button', { name: 'Suggest facts' }).click();
  await expect(page.getByText(/^Pay: .*maximum, OH$/)).toBeVisible();
  await expect(page.getByText(/^Pay: .*maximum, Outside Ohio$/)).toBeVisible();
  await page.screenshot({ path: evidence('04-pay-location.png'), fullPage: true });

  // The rules read one license from that line, so both are recorded by hand.
  const view = await call<{ sources: { observations: { id: string }[] }[] }>(
    'GET',
    `/leads/${lead.id}`,
  );
  const suggested = parsePosting(TEXT);
  const start = TEXT.indexOf('License X');
  const at = { start, end: TEXT.indexOf('\n', start) };
  const extraction: Extraction = {
    ...suggested,
    method: 'manual',
    producer: null,
    reviewed: true,
    completeness: 'complete',
    annotations: [
      // The low figure at home would reject the lead, which is not what this walk is about.
      ...suggested.annotations.filter(
        (a) => a.kind !== 'requirement' && !(a.kind === 'pay' && a.location === 'OH'),
      ),
      ...['X', 'Y'].map(
        (name) =>
          ({
            id: `need-${name}`,
            kind: 'requirement',
            strength: 'required',
            needs: { test: 'credential', name, type: 'license' },
            evidence: [at],
          }) as const,
      ),
    ] as Extraction['annotations'],
    ignored: [{ start: TEXT.indexOf('Ohio: max'), end: TEXT.indexOf('\nOutside') }],
  };
  await call('POST', `/leads/observations/${view.sources[0]!.observations[0]!.id}/extractions`, {
    expected_revision: 0,
    extraction,
  });
  await page.reload();
  await page.getByRole('button', { name: 'Evaluate', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Evaluation 1', exact: true });
  const title = panel.getByRole('heading', { level: 3 });
  await expect(title).toHaveText('Review: your choice');
  await expect(panel.getByText(/it is not clear which pay applies where you live/i)).toBeVisible();
  const row = (name: string) =>
    panel.getByRole('listitem').filter({ hasText: `${name}: you hold something` });
  await row('X').getByRole('checkbox').check();
  await expect(row('Y').getByRole('checkbox')).not.toBeChecked();
  await panel.getByLabel('Why').fill('X only');
  await expect(panel.getByRole('button', { name: 'Waive 1' })).toBeEnabled();
  await panel.screenshot({ path: evidence('04-one-license-selected.png') });

  await panel.getByRole('button', { name: 'Waive 1' }).click();
  await expect(row('X').getByText('Waived', { exact: true })).toBeVisible();
  await expect(row('Y').getByText('Your choice', { exact: true })).toBeVisible();
  await expect(title).toHaveText('Review: your choice');
  await panel.screenshot({ path: evidence('04-one-license-waived.png') });
  done();
});
