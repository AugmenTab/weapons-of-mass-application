import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

// Runs after import.spec (synthetic mixed history) and ledger.spec (Willow Example, Dec 15,
// with a synthetic receipt) in the same instance.

test('02-A/E/H: prepare an employment report, export it, and keep commercial data out', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'This week' })).toBeVisible();
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Employment history' })).toBeVisible();
  await page.getByLabel('From').fill('2026-12-13');
  await page.getByLabel('To (inclusive)').fill('2026-12-19');
  await page.getByRole('button', { name: 'Prepare report' }).click();
  await expect(
    page.getByRole('heading', { name: /Employment history: Sun, Dec 13, 2026/ }),
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Willow Example' }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Acorn Example' })).toBeVisible();
  await expect(page.getByText(/Reconciliation|COMMERCIAL_ONLY|Maple Example/)).toHaveCount(0);
  await page.screenshot({ path: evidence('02-report-view.png'), fullPage: true });

  // The PDF is one click. So is the CSV.
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download PDF' }).click(),
  ]);
  expect(pdf.suggestedFilename()).toBe('woma-employment-2026-12-13-to-2026-12-19-r1.pdf');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('woma-employment-2026-12-13-to-2026-12-19-r1.csv');
  const csv = readFileSync((await download.path())!, 'utf8');
  expect(csv).toContain('Willow Example');
  expect(csv).toContain('https://willow.example/jobs/7');
  expect(csv).not.toMatch(/utm_source|EMP_PRIVATE|PRIV_|Reconciliation|COMMERCIAL_ONLY/);

  // A packet with one chosen receipt.
  await page.getByText('With receipts or other files (ZIP)').click();
  await page
    .getByRole('checkbox', { name: /for Willow Example/ })
    .first()
    .check();
  const [zip] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download ZIP' }).click(),
  ]);
  expect(zip.suggestedFilename()).toMatch(/\.zip$/);
  done();
});

test('02-C: a work-search log of any dates lists what I did', async ({ page }) => {
  const done = guardEgress(page);
  await signIn(page);
  await page.goto('/reports/weekly?period=custom&start=2026-12-10&end=2026-12-17');
  await expect(page.getByText(/Thu, Dec 10, 2026 – Thu, Dec 17, 2026/)).toBeVisible();
  const willow = page
    .getByRole('checkbox', { name: /Include Application: Willow Example/ })
    .first();
  await expect(willow).toBeChecked();
  await page.getByLabel('Your name, as the log prints it').fill('Sample Person');
  await page.getByRole('button', { name: 'Prepare the log' }).click();
  await expect(page.getByRole('heading', { name: /Work-search log: / })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Willow Example' }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Acorn Example' }).first()).toBeVisible();
  await page.screenshot({ path: evidence('02-weekly-log.png'), fullPage: true });
  done();
});

test('02-H: the commercial history is separate and private', async ({ page }) => {
  const done = guardEgress(page);
  await signIn(page);
  await page.goto('/reports');
  await page.getByRole('link', { name: 'Commercial (private)' }).click();
  // The employment page has the same fields and stays until this one has loaded.
  await expect(page.getByRole('heading', { name: 'Commercial history (private)' })).toBeVisible();
  await page.getByLabel('From').fill('2026-12-13');
  await page.getByLabel('To (inclusive)').fill('2026-12-19');
  await page.getByRole('button', { name: 'Prepare report' }).click();
  await expect(
    page.getByRole('heading', { name: /Commercial history \(private\): / }),
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Maple Example' }).first()).toBeVisible();
  await expect(page.getByText(/Willow Example|Support role/)).toHaveCount(0);
  await page.getByRole('link', { name: 'Past reports' }).click();
  await expect(page.getByRole('link', { name: 'Commercial history (private)' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Employment history' }).first()).toBeVisible();
  done();
});
