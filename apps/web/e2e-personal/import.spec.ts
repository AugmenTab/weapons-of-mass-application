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
