import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

const MIXED = join(import.meta.dirname, '../../../packages/db/test/fixtures/ledger/mixed.csv');

test('01-D and 01-H: preview a mixed history, import only the valid rows, then nothing twice', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  await page.getByRole('link', { name: 'History', exact: true }).click();
  await page.getByRole('link', { name: 'Import', exact: true }).click();
  await page.getByLabel('CSV file').setInputFiles(MIXED);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByText('12 ready · 3 will not import · 0 already imported')).toBeVisible();
  for (const bad of ['X01', 'X02', 'X03']) {
    await expect(page.getByRole('checkbox', { name: `Import ${bad}` })).toHaveCount(0);
  }
  await expect(page.getByText(/belongs to opportunity M, not Z/)).toBeVisible();
  await page.screenshot({ path: evidence('01-import-preview.png'), fullPage: true });
  await page.getByRole('button', { name: 'Import 12 selected rows' }).click();
  await expect(page.getByRole('status')).toContainText('Imported 12 rows.');
  await expect(page.getByText('0 ready · 3 will not import · 12 already imported')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Import 0 selected/ })).toBeDisabled();

  // Commercial rows stay out of the employment history.
  await page.goto('/ledger');
  await expect(page.getByRole('link', { name: 'Support role' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Reconciliation/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Commercial' }).click();
  await expect(page.getByRole('link', { name: /Reconciliation/ })).toHaveCount(6);
  done();
});

test('a duplicate that appears after the preview is never imported without a fresh decision', async ({
  page,
}) => {
  const done = guardEgress(page);
  const header =
    'external_id,application_key,employer,role,url,kind,occurred,zone,mode,result,method,evidence,notes';
  const row = (id: string, key: string, query: string) =>
    `${id},${key},Larch Example,Release Engineer,https://larch.example/jobs/77${query},application,2026-12-14,America/Chicago,personal,submitted,online,self_recorded,`;
  const file = (name: string, ...rows: string[]) => ({
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from([header, ...rows].join('\n') + '\n'),
  });
  await signIn(page);
  await page.goto('/ledger/import');
  await page
    .getByLabel('CSV file')
    .setInputFiles(file('larch.csv', row('L01', 'L', '?utm_source=a')));
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByText('1 ready · 0 will not import · 0 already imported')).toBeVisible();

  // Meanwhile, the same posting is imported from another source (another tab).
  const other = await page.evaluate(
    async (csv) => {
      const res = await fetch('/api/ledger/import/commit', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv, namespace: 'other-tab', batch_key: `batch-${Date.now()}x` }),
      });
      return res.status;
    },
    [header, row('M01', 'M', '?ref=mail')].join('\n') + '\n',
  );
  expect(other).toBe(201);

  // The stale selection is refused, the preview refreshed and the row unselected.
  await page.getByRole('button', { name: 'Import 1 selected row' }).click();
  await expect(page.getByRole('alert')).toContainText('Nothing was imported');
  await expect(
    page.getByText('0 ready · 0 will not import · 0 already imported · 1 to check'),
  ).toBeVisible();
  const box = page.getByRole('checkbox', { name: 'Import L01' });
  await expect(box).not.toBeChecked();
  await expect(box).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Import 0 selected/ })).toBeDisabled();

  // Only an explicit decision imports it.
  await page.getByRole('checkbox', { name: /L01 is a different application/ }).check();
  await expect(box).toBeChecked();
  await page.getByRole('button', { name: 'Import 1 selected row' }).click();
  await expect(page.getByRole('status')).toContainText('Imported 1 row.');
  done();
});
