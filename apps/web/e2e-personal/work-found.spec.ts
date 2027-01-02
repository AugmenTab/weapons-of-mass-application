import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

// Two daily runs and one more look over made-up sources (apps/worker/test/personal/world.ts), seen in the app.
const HOME = process.env.WMA_E2E_HOME!;
const WORKER = resolve(import.meta.dirname, '../../worker');

test('06-A: what two daily runs found, without a lead entered by hand', async ({ page }) => {
  const done = guardEgress(page);
  const folder = mkdtempSync(join(dirname(HOME), 'alerts-'));
  const cycle = (n: 1 | 2 | 3) => {
    const r = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'test/personal/cycle.ts', folder, String(n)],
      {
        cwd: WORKER,
        encoding: 'utf8',
        env: { ...process.env, WMA_MODE: 'discover', WMA_HOME: HOME },
      },
    );
    expect(r.status, r.stderr).toBe(0);
  };
  await signIn(page);
  await page.goto('/leads');
  const found = page.getByRole('region', { name: 'Found automatically' });
  await expect(found).toContainText('No run yet');
  await found.screenshot({ path: evidence('06-found-0-none.png') });

  cycle(1);
  await page.reload();
  await expect(found).toContainText('Finished.');
  await expect(found.getByRole('row', { name: /juniper \(Greenhouse\)/ })).toContainText('3 new');
  await page.screenshot({ path: evidence('06-found-1-first-run.png'), fullPage: true });

  cycle(2);
  await page.reload();
  await expect(found).toContainText('not every source could be read in full');
  await expect(found.getByRole('row', { name: /willow \(Ashby\)/ })).toContainText(
    'Could not be read',
  );
  await expect(found.getByRole('row', { name: /juniper \(Greenhouse\)/ })).toContainText(
    '1 changed, 1 no longer listed, 1 unchanged',
  );
  await page.screenshot({ path: evidence('06-found-2-second-run.png'), fullPage: true });

  // One source being down costs nothing but itself: this lead is ready to be judged.
  await found.getByRole('link', { name: 'Tools Engineer (juniper)' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Tools Engineer (juniper)');
  await expect(page.getByText('Now with on-call.').first()).toBeVisible();
  await page.screenshot({ path: evidence('06-found-3-lead.png'), fullPage: true });

  // A board that is read only in part, and a link that names two jobs.
  cycle(3);
  await page.goto('/leads');
  await expect(found.getByRole('row', { name: /juniper \(Greenhouse\)/ })).toContainText(
    '1 not compared, read only in part, 1 unchanged',
  );
  await expect(found.getByRole('row', { name: /hiring thread/ })).toContainText(
    '1 link that names no job clearly',
  );
  await expect(found.getByRole('row', { name: /juniper \(Greenhouse\)/ })).toContainText(
    'Read in part (1 listing could not be read)',
  );
  await expect(found.getByRole('row', { name: /willow \(Ashby\)/ })).toContainText(
    '1 of 1 board failed',
  );
  await expect(found.getByRole('row', { name: /job stories/ })).toContainText('1 other title');
  await expect(found).not.toContainText(/\b1 (listings|links|boards|other titles)/);
  await page.screenshot({ path: evidence('06-found-4-in-part.png'), fullPage: true });
  await found.screenshot({ path: evidence('06-found-5-in-part-panel.png') });
  done();
});

test('06-B: an opening is read, linked, checked and verified by fixed rules alone', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const origin = new URL(page.url()).origin;
  const call = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const r = await page.request.fetch(`/api${path}`, { method, data, headers: { origin } });
    expect(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`).toBe(true);
    return (await r.json()) as T;
  };
  const listingOf = async (url: string) => {
    type Lead = { sources: { id: string; purpose: string }[] };
    const lead = await call<Lead>('GET', `/leads/${url.split('/').at(-1)!}`);
    return lead.sources.find((s) => s.purpose === 'listing')!.id;
  };
  // Only the owner’s profile is prepared. Nothing about the opening is.
  type Section = {
    draft: { version: number; items: { id: string }[] };
    approved: { id: string } | null;
  };
  const { id: source_id } = await call<{ id: string }>('POST', '/owner-profile/sources', {
    kind: 'statement',
    label: 'Synthetic work history',
  });
  const F = '/owner-profile/sections/facts';
  const facts = await call<Section>('GET', F);
  const { version } = await call<{ version: number }>('PUT', `${F}/draft`, {
    expected_version: facts.draft.version,
    items: [
      ...facts.draft.items,
      {
        id: 'haskell-06b',
        kind: 'experience',
        state: 'stated',
        confidence: 'documented',
        sources: [{ source_id }],
        competency: 'Haskell',
        basis: 'paid_production',
        authorship: 'independent',
        periods: [{ start: '2018-01-01', end: '2022-01-01' }],
      },
    ],
  });
  await call('POST', `${F}/approve`, {
    expected_version: version,
    expected_revision_id: facts.approved?.id ?? null,
    item_ids: ['haskell-06b'],
    remove_ids: [],
  });
  const r = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'test/personal/cycle.ts', dirname(HOME), 'opening', 'glass_trade'],
    {
      cwd: WORKER,
      encoding: 'utf8',
      env: { ...process.env, WMA_MODE: 'discover', WMA_HOME: HOME },
    },
  );
  expect(r.status, r.stderr).toBe(0);
  await page.goto('/leads');
  const found = page.getByRole('region', { name: 'Found automatically' });
  await expect(found.getByRole('group', { name: 'Judged by fixed rules' }), r.stdout).toContainText(
    '1 verified',
  );
  // The list says the same as the panel above it and as the lead itself.
  const row = page.getByRole('row', { name: /^Tools Engineer \(hazel\)/ });
  await expect(row).toContainText('Verified for now');
  await expect(row).not.toContainText('Eligible, pending');
  await found.getByText('What the rules could not settle').click();
  await page.screenshot({ path: evidence('06b-1-judged.png'), fullPage: true });

  await found.getByRole('link', { name: 'Tools Engineer (hazel)' }).first().click();
  const panel = page.getByRole('region', { name: 'Verification' });
  await expect(panel.getByRole('heading', { level: 3 }).first()).toHaveText('Verified for now');
  await panel.getByText(/recorded checks$/).click();
  await expect(panel.getByRole('row', { name: /Rule board-link\/6/ }).first()).toBeVisible();
  await expect(panel.getByRole('cell', { name: '1 item', exact: true })).toBeVisible();
  await expect(page.getByText(/Read by fixed rules, not checked by you/)).toBeVisible();
  await page.screenshot({ path: evidence('06b-2-verified.png'), fullPage: true });

  // The owner saves another text. What the run verified is out of date, and both places say so.
  await call('POST', `/leads/sources/${await listingOf(page.url())}/observations`, {
    request_key: 'e2e-06b-other-text',
    method: 'manual',
    text: 'Tools Engineer\nCompany: Hazel Example\nSome travel is expected.',
  });
  await page.goto('/leads');
  await expect(row).not.toContainText('Verified for now');
  await expect(found.getByRole('listitem').filter({ hasText: 'now: ' })).toContainText(
    'Tools Engineer (hazel)',
  );
  await page.screenshot({ path: evidence('06b-3-recheck.png'), fullPage: true });
  done();
});

test('09-B4: a link on the employer’s own site to one job vouches for that job alone', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const r = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'test/personal/cycle.ts',
      dirname(HOME),
      'opening',
      'glass_trade',
      'job-link',
    ],
    {
      cwd: WORKER,
      encoding: 'utf8',
      env: { ...process.env, WMA_MODE: 'discover', WMA_HOME: HOME },
    },
  );
  expect(r.status, r.stderr).toBe(0);
  await page.goto('/leads');
  const found = page.getByRole('region', { name: 'Found automatically' });
  await expect(found.getByRole('group', { name: 'Judged by fixed rules' }), r.stdout).toContainText(
    '1 verified, 1 suitable, not verified',
  );
  await found.getByText('What the rules could not settle').click();
  await expect(found).toContainText('It uses this job board: not verified: 1');
  await expect(page.getByText('Loading…')).toHaveCount(0);
  await page.screenshot({ path: evidence('09b4-judged-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: evidence('09b4-judged-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });

  await found.getByRole('link', { name: 'Tools Engineer (rowan)' }).first().click();
  const panel = page.getByRole('region', { name: 'Verification' });
  await expect(panel.getByRole('heading', { level: 3 }).first()).toHaveText('Verified for now');
  await panel.getByText(/recorded checks$/).click();
  const check = panel.getByRole('row', { name: /Rule job-link\/1/ });
  await expect(check).toContainText('Its own site lists this job');
  await panel
    .getByRole('combobox', { name: 'Check', exact: true })
    .selectOption({ label: 'Its own site lists this job' });
  await expect(panel.getByLabel('Posting')).toHaveValue(/^lever:rowan\//);
  await page.screenshot({ path: evidence('09b4-verified-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: evidence('09b4-verified-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  done();
});
