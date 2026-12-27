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
