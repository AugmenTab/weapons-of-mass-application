import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

const HOME = process.env.WMA_E2E_HOME!;

// Runs last. It puts the preferences back the way it found them.
const known = { state: 'stated', confidence: 'documented', sources: [] };
const PREFERENCES = [
  { ...known, id: 'home', kind: 'location', fully_remote: false, home: 'OH', portability: [] },
  { ...known, id: 'out', kind: 'exclusions', undisclosed_party: true, unrelated_labor: true },
  { ...known, id: 'hand', kind: 'hand_coding', willing: ['Haskell'], ask: [], others: 'exclude' },
  { ...known, id: 'noai', kind: 'ai_forbidden', when_forbidden: 'exclude', except: ['Haskell'] },
  { ...known, id: 'gap', kind: 'gaps', years: 'accept', skills: 'accept' },
  { ...known, id: 'who', kind: 'eligibility', can_obtain_clearance: true, veteran: false },
  { ...known, id: 'field', kind: 'focus', what: 'backend', interest: 'preferred' },
];
type Item = { id: string };
type View = {
  draft: { version: number; items: Item[] };
  approved: { id: string; items: Item[] } | null;
};
const PATH = '/owner-profile/sections/preferences';

/** One picture in a desktop window and one on a phone. */
async function both(page: Page, name: string, part?: Locator) {
  const take = (size: string) => {
    const path = evidence(`${name}-${size}.png`);
    return part ? part.screenshot({ path }) : page.screenshot({ path, fullPage: true });
  };
  await take('desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await take('mobile');
  await page.setViewportSize({ width: 1280, height: 720 });
}

test('09-B1: ranked workplaces count once approved, and not before', async ({ page }) => {
  const done = guardEgress(page);
  await signIn(page);
  const origin = new URL(page.url()).origin;
  const call = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const r = await page.request.fetch(`/api${path}`, { method, data, headers: { origin } });
    expect(r.ok(), `${method} ${path}: ${r.status()}`).toBe(true);
    return (await r.json()) as T;
  };
  const save = async (items: Item[]) => {
    const v = await call<View>('GET', PATH);
    await call('PUT', `${PATH}/draft`, { expected_version: v.draft.version, items });
  };
  const approveDraft = async () => {
    const v = await call<View>('GET', PATH);
    const ids = v.draft.items.map((i) => i.id);
    await call('POST', `${PATH}/approve`, {
      expected_version: v.draft.version,
      expected_revision_id: v.approved?.id ?? null,
      item_ids: ids,
      remove_ids: (v.approved?.items ?? []).map((i) => i.id).filter((i) => !ids.includes(i)),
    });
  };
  const before = await call<View>('GET', PATH);
  const { id: source_id } = await call<Item>('POST', '/owner-profile/sources', {
    kind: 'statement',
    label: 'Synthetic workplace statement',
  });
  await save(PREFERENCES.map((i) => ({ ...i, sources: [{ source_id }] })));
  await approveDraft();

  const lead = async (key: string, office: string, city: string, state: string, mode: string) => {
    const { id } = await call<Item>('POST', '/leads', {
      request_key: `browser-workplace-${key}`,
      label: `Synthetic job in ${city}`,
      context: {
        type: 'employment',
        variant: 'primary',
        engagement: 'employee',
        channel: 'direct',
      },
      source: { role: 'self_hiring_employer', url: null },
      text: `Backend Engineer\nCompany: Juniper Example\n${office}`,
    });
    const facts = [
      {
        quote: 'Backend Engineer',
        fact: { kind: 'title', where: 'role', seniority: 'unstated' },
      },
      {
        quote: 'Company: Juniper Example',
        fact: { kind: 'party', role: 'employer', name: 'Juniper Example' },
      },
      {
        quote: office,
        fact: {
          kind: 'location',
          mode,
          residence: { rule: 'unspecified' },
          offices: [{ city, state }],
        },
      },
    ];
    await page.goto(`/leads/${id}`);
    await page.getByText('Import a draft', { exact: true }).click();
    await page
      .getByLabel('Draft', { exact: true })
      .fill(JSON.stringify({ facts, alternatives: [] }));
    await page.getByRole('button', { name: 'Check draft' }).click();
    await page.getByRole('button', { name: 'Add 3 to the recorded facts' }).click();
    await page.getByLabel('How much of the listing is this?').selectOption('complete');
    await page.getByLabel('I checked these facts against the text').check();
    await page.getByRole('button', { name: 'Save facts' }).click();
    await expect(page.getByText('Facts saved.')).toBeVisible();
    return id;
  };
  const evaluate = async (id: string, n: number) => {
    await page.goto(`/leads/${id}`);
    await page.getByRole('button', { name: 'Evaluate', exact: true }).click();
    const panel = page.getByRole('region', { name: `Evaluation ${n}`, exact: true });
    await expect(panel).toBeVisible();
    return panel;
  };
  const far = await lead('far', 'On site in Fargo, North Dakota', 'Fargo', 'ND', 'onsite');
  const near = await lead('near', 'Hybrid in Boise, Idaho', 'Boise', 'ID', 'hybrid');
  const elsewhere = 'The office is in none of your cities';

  // The owner writes the ranking down. As a draft it changes nothing.
  await page.goto('/profile/preferences');
  await page.getByLabel('Kind').selectOption('workplace');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Acceptable ways of working, best first').fill('remote, hybrid, onsite');
  for (const [n, city, state] of [
    [1, 'Dayton', 'OH'],
    [2, 'Boise', 'ID'],
  ] as const) {
    await page.getByRole('button', { name: /^Add office city/i }).click();
    await page.getByLabel(`City ${n}`, { exact: true }).fill(city);
    await page.getByLabel(`City ${n}: state`).selectOption(state);
  }
  await page.getByLabel('Help with moving').selectOption('improves_rank');
  await page.getByLabel('State', { exact: true }).selectOption('stated');
  await both(page, '09b1-workplace-form');
  await page.getByRole('button', { name: 'Save to draft' }).click();
  await expect(page.getByText('Saved to the draft.')).toBeVisible();
  await both(
    page,
    '09b1-preferences-draft',
    page.getByRole('article', { name: 'Remote, hybrid and offices' }),
  );
  await expect((await evaluate(far, 1)).getByText(elsewhere)).toHaveCount(0);

  // Approved, it decides.
  await approveDraft();
  const rejected = await evaluate(far, 2);
  await expect(rejected.getByText(elsewhere)).toBeVisible();
  await expect(rejected.getByRole('heading', { level: 3 })).toHaveText(/reject/i);
  await both(page, '09b1-rejected', rejected);
  const accepted = await evaluate(near, 1);
  await expect(accepted.getByText('A way of working you accept')).toBeVisible();
  await both(page, '09b1-accepted', accepted);
  await page.goto('/leads');
  await expect(page.getByRole('row', { name: /Synthetic job in Boise/ })).toContainText(
    'Hybrid, Boise, ID',
  );
  // An accepted place comes before every lead that has none.
  await expect(page.getByRole('row', { name: /^Synthetic/ }).first()).toContainText('in Boise');
  await both(page, '09b1-leads');

  // What only a field of the board says can rule a job out. It ranks one, and never clears it.
  const r = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'test/personal/cycle.ts',
      dirname(HOME),
      'opening',
      'glass_trade',
      'fields',
    ],
    {
      cwd: resolve(import.meta.dirname, '../../worker'),
      encoding: 'utf8',
      env: { ...process.env, WMA_MODE: 'discover', WMA_HOME: HOME },
    },
  );
  expect(r.status, r.stderr).toBe(0);
  for (const [name, title, decision, reason] of [
    ['ranked', 'Backend Engineer (hazel)', /review/i, 'only a field on the board says it'],
    ['ruled-out', 'Platform Engineer (hazel)', /reject/i, elsewhere],
  ] as const) {
    await page.goto('/leads');
    await page.getByRole('link', { name: title }).first().click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
    const panel = page.getByRole('region', { name: 'Evaluation 1', exact: true });
    await expect(panel.getByText(reason).first()).toBeVisible();
    await expect(panel.getByRole('heading', { level: 3 }).first()).toHaveText(decision);
    await both(page, `09b3-${name}`, panel);
  }

  await save(before.approved?.items ?? []);
  if (before.approved) await approveDraft();
  await save(before.draft.items);
  done();
});
