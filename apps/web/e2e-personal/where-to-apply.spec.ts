import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

// Runs after the walkthrough, on a profile of its own making. Everything here is made up.
const BOARD = 'https://boards.greenhouse.io/birch/jobs/88';
const FACTS: [string, object][] = [
  ['Internal Tools Engineer', { kind: 'title', where: 'role', seniority: 'unstated' }],
  ['Company: Birch Example', { kind: 'party', role: 'employer', name: 'Birch Example' }],
  [
    'Fully remote. Ohio residents are eligible.',
    { kind: 'location', mode: 'remote', residence: { rule: 'including', states: ['OH'] } },
  ],
  [
    'Base salary up to $180,000 per year.',
    {
      kind: 'pay',
      min: null,
      max: '180000',
      currency: 'USD',
      basis: 'base',
      period: 'year',
      top: 'maximum',
      location: null,
      scope: { applies: 'general' },
    },
  ],
];
const TEXT = FACTS.map(([line]) => line).join('\n');
const SITE = 'Birch Example careers. All jobs: https://boards.greenhouse.io/birch';
const REGISTER = 'Birch Example Ltd is a registered company. It sold its glass trade in 2019.';

test('05-A: one opening through every standing, and an address to apply to only while it is verified', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const origin = new URL(page.url()).origin;
  const call = async <T = { id: string }>(
    method: string,
    path: string,
    data?: unknown,
  ): Promise<T> => {
    const r = await page.request.fetch(`/api${path}`, { method, data, headers: { origin } });
    expect(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`).toBe(true);
    return (await r.json()) as T;
  };
  type Seen = { sources: { id: string; observations: { id: string }[] }[] };

  // One principle, approved like any other.
  const P = '/owner-profile/sections/principles';
  const { id: source_id } = await call('POST', '/owner-profile/sources', {
    kind: 'statement',
    label: 'Synthetic principle',
  });
  type Section = {
    draft: { version: number; items: { id: string }[] };
    approved: { id: string } | null;
  };
  const section = await call<Section>('GET', P);
  const { version } = await call<{ version: number }>('PUT', `${P}/draft`, {
    expected_version: section.draft.version,
    items: [
      ...section.draft.items,
      {
        id: 'glass',
        kind: 'principle',
        state: 'stated',
        confidence: 'documented',
        sources: [{ source_id }],
        label: 'Glass trade',
        category: 'glass_trade',
        rules: [{ relation: 'own_activity', stance: 'exclude' }],
      },
    ],
  });
  await call('POST', `${P}/approve`, {
    expected_version: version,
    expected_revision_id: section.approved?.id ?? null,
    item_ids: ['glass'],
    remove_ids: [],
  });

  const { id: lead } = await call('POST', '/leads', {
    request_key: 'browser-every-standing',
    label: 'Synthetic Birch job',
    context: {
      type: 'employment',
      variant: 'primary',
      engagement: 'employee',
      channel: 'direct',
    },
    source: { role: 'self_hiring_employer', url: BOARD },
    text: TEXT,
  });
  const listing = (await call<Seen>('GET', `/leads/${lead}`)).sources[0]!;
  const seen = listing.observations[0]!.id;
  await call('POST', `/leads/observations/${seen}/extractions`, {
    expected_revision: 0,
    extraction: {
      schema: 'woma.extraction/1',
      method: 'manual',
      producer: null,
      reviewed: true,
      form: 'listing',
      completeness: 'complete',
      annotations: FACTS.map(([line, fact], i) => ({
        ...fact,
        id: `a${i + 1}`,
        evidence: [{ start: TEXT.indexOf(line), end: TEXT.indexOf(line) + line.length }],
      })),
      groups: [],
      ignored: [],
    },
  });
  const V = '/verification';
  const org = (
    await call('POST', `${V}/organizations`, { name: 'Birch Example', domain: 'birch.example' })
  ).id;
  const opening = (
    await call('POST', `${V}/openings`, {
      organization_id: org,
      title: 'Internal Tools Engineer',
      requisition: 'R-88',
      division: null,
    })
  ).id;
  await call('PUT', `${V}/sources/${listing.id}/link`, {
    opening_id: opening,
    expected_opening_id: null,
    reason: 'Same requisition',
  });

  await page.goto(`/leads/${lead}`);
  await page.getByRole('button', { name: 'Evaluate', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: 'Evaluation 1', exact: true })
      .getByRole('heading', { level: 3 }),
  ).toHaveText('Eligible, pending verification');
  const panel = page.getByRole('region', { name: 'Verification' });
  let number = 0;
  const decide = async (heading: string, shot: string, goes: string) => {
    number += 1;
    await panel.getByRole('button', { name: 'Verify', exact: true }).click();
    const card = panel.getByRole('group', { name: `Decision ${number}` });
    await expect(card.getByRole('heading', { level: 3 })).toHaveText(heading);
    await expect(card.getByRole('definition').last()).toHaveText(goes);
    await expect(card.getByText('An application could go through here.')).toHaveCount(
      goes === BOARD ? 1 : 0,
    );
    await card.screenshot({ path: evidence(`05-state-${shot}.png`) });
    return card;
  };
  const NOWHERE = 'Nowhere right now';
  await decide('Review', '1-unresolved', NOWHERE);

  const support = async (url: string, text: string) => {
    const form = panel.getByRole('form', { name: 'Supporting page' });
    if (!(await form.isVisible())) await panel.getByText('Add a supporting page').click();
    await form.getByLabel('Page address').fill(url);
    await form.getByLabel('Page text').fill(text);
    await form.getByRole('button', { name: 'Save page' }).click();
    await expect(panel.getByText('Page saved.')).toBeVisible();
    const { sources } = await call<Seen & { sources: { url: string }[] }>('GET', `/leads/${lead}`);
    return sources.find((s) => (s as unknown as { url: string }).url === url)!.observations[0]!.id;
  };
  const site = await support('https://birch.example/careers', SITE);
  const register = await support('https://register.example.org/birch', REGISTER);
  const record = (observation_id: string, quote: string, check: object) =>
    call('POST', `${V}/checks`, {
      evidence: [{ observation_id, quote }],
      confidence: 'high',
      effective_from: null,
      effective_until: null,
      expires_on: '2099-01-01',
      note: null,
      ...check,
    });
  const conduct = {
    topic: 'conduct',
    organization_id: org,
    division: null,
    category: 'glass_trade',
    role_contributes: 'no',
    role_opening_id: opening,
  };
  await record(register, 'Birch Example Ltd is a registered company.', {
    topic: 'identity',
    organization_id: org,
    says: 'confirmed',
  });
  await record(site, 'All jobs: https://boards.greenhouse.io/birch', {
    topic: 'board',
    organization_id: org,
    tenant: 'greenhouse:birch',
    says: 'endorsed',
  });
  const line = 'Internal Tools Engineer';
  await record(seen, line, { topic: 'vacancy', opening_id: opening, says: 'open' });
  const route = { topic: 'route', opening_id: opening, url: BOARD };
  await record(seen, line, { ...route, says: 'available' });
  await record(seen, line, {
    topic: 'burden',
    opening_id: opening,
    items: [],
    later_stages: 'known',
  });
  await record(register, 'It sold its glass trade in 2019.', {
    ...conduct,
    relation: 'own_activity',
    period: 'historical',
  });
  const asked = await decide('Review', '2-owner-question', NOWHERE);
  await asked.getByLabel('Why you decide so').fill('Sold years ago');
  await asked.getByRole('button', { name: 'Accept' }).click();
  await expect(panel.getByText(/Answer kept for this evidence/)).toBeVisible();
  // The answer changed what the decision rests on, so it no longer stands.
  await expect(asked.getByRole('heading', { level: 3 })).toHaveText('Out of date: check again');
  await asked.screenshot({ path: evidence('05-state-3-out-of-date.png') });

  await decide('Verified for now', '4-verified', BOARD);
  await panel.screenshot({ path: evidence('05-state-5-evidence.png') });

  await record(seen, line, { ...route, says: 'temporarily_down' });
  await decide('Hold: the way to apply is down', '6-hold', NOWHERE);
  await record(seen, line, { topic: 'vacancy', opening_id: opening, says: 'closed' });
  await decide('Closed', '7-closed', NOWHERE);

  // What the first rules decided, as the code of 6516c14 computed it, in place of these decisions.
  const old = JSON.parse(
    readFileSync(
      join(import.meta.dirname, '../../../packages/db/test/fixtures/decision-verification-1.json'),
      'utf8',
    ),
  ) as { result: object };
  await page.route(`**/api/verification/leads/${lead}`, async (r) => {
    const response = await r.fetch();
    const body = (await response.json()) as { decisions: object[] };
    const decisions = [
      { ...body.decisions[0], number: 1, standing: 'recheck', result: old.result },
    ];
    await r.fulfill({ response, json: { ...body, decisions } });
  });
  await page.reload();
  const first = panel.getByRole('group', { name: 'Decision 1' });
  await expect(first).toContainText('By earlier rules, the employer used this publisher.');
  await expect(first).toContainText('Do not apply through here now.');
  await expect(first.getByRole('definition').last()).toHaveText(NOWHERE);
  await first.screenshot({ path: evidence('05-state-8-earlier-rules.png') });
  done();
});
