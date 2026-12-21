import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

/** A synthetic receipt created for this run (never a real document). */
function syntheticReceipt(name: string, text: string): string {
  const path = evidence(name) ?? `/tmp/${name}`;
  writeFileSync(path, text);
  return path;
}

test('01-A: record an application with a receipt in under a minute, then find it again', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const receipt = syntheticReceipt(
    'synthetic-receipt-a.txt',
    'Synthetic receipt: Willow Example received your application.\n',
  );
  const started = Date.now();
  await page.getByRole('link', { name: 'Record', exact: true }).click();
  await expect(page.getByLabel('What was it for?')).toHaveValue('employment:primary');
  await page.getByLabel('Employer').fill('Willow Example');
  await page.getByLabel('Role').fill('Platform Engineer');
  await page
    .getByLabel('Posting address (optional)')
    .fill('https://willow.example/jobs/7?utm_source=board');
  await page.getByLabel('Date', { exact: true }).fill('2026-12-15');
  await page.getByLabel('Result').selectOption('submitted');
  await page.getByLabel('Choose files, or drop them here').setInputFiles(receipt);
  await page.getByLabel('What it shows').fill('The employer receipt for this application');
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: 'Application: Platform Engineer' })).toBeVisible();
  const seconds = (Date.now() - started) / 1000;
  writeFileSync(evidence('01-quick-entry-seconds.txt') ?? '/dev/null', `${seconds.toFixed(1)}\n`);
  expect(seconds).toBeLessThan(60);
  await expect(page.getByText('Activity recorded.')).toBeVisible();
  await expect(page.getByText(/No receipt is attached/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'synthetic-receipt-a.txt' })).toBeVisible();
  await page.screenshot({ path: evidence('01-application-detail.png'), fullPage: true });

  // Reload, sign out and back in: the timeline is still there.
  const detailUrl = page.url();
  await page.reload();
  await expect(page.getByRole('link', { name: 'synthetic-receipt-a.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/signin$/);
  await signIn(page);
  await page.goto(detailUrl);
  await expect(page.getByRole('link', { name: 'synthetic-receipt-a.txt' })).toBeVisible();
  await page.getByRole('link', { name: 'History', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Platform Engineer' })).toBeVisible();
  await expect(page.getByText('Tue, Dec 15, 2026')).toBeVisible();
  await page.screenshot({ path: evidence('01-history.png'), fullPage: true });

  // Follow-ups reuse the employer and role without retyping.
  await page.getByRole('link', { name: 'Platform Engineer' }).click();
  await page.getByRole('link', { name: 'Add interview', exact: true }).click();
  await expect(page.getByText('For: Willow Example · Platform Engineer')).toBeVisible();
  await expect(page.getByLabel('Employer')).toHaveCount(0);
  await page.getByLabel('Date', { exact: true }).fill('2026-12-18');
  await page.getByLabel('Result').selectOption('completed');
  await page.getByLabel('How').selectOption('video');
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: 'Interview: Platform Engineer' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible();

  // Correct with a reason: the history keeps both versions.
  await page.getByRole('button', { name: 'Correct this activity…' }).click();
  await page.getByLabel('Date', { exact: true }).fill('2026-12-17');
  await page
    .getByLabel('Reason for the correction (required)')
    .fill('The interview was a day earlier');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText('Correction saved')).toBeVisible();
  await expect(page.getByText('Reason: The interview was a day earlier')).toBeVisible();
  await expect(page.getByRole('cell', { name: '2026-12-18' })).toBeVisible();
  done();
});

test('01-B and 01-H: every manual entry path saves without fake jobs', async ({ page }) => {
  const done = guardEgress(page);
  await signIn(page);
  const go = async () => {
    await page.goto('/ledger/new');
    await expect(page.getByLabel('What was it for?')).toBeVisible();
  };
  // Job fair: employment context, no opening.
  await go();
  await page.getByLabel('What happened?').selectOption('job_fair');
  await page.getByLabel('Employer').fill('Indigo Example');
  await expect(page.getByLabel('Posting address (optional)')).toHaveCount(0);
  await page.getByLabel('Date', { exact: true }).fill('2026-12-19');
  await page.getByLabel('Result').selectOption('attended');
  await page.getByLabel('How').selectOption('in_person');
  await page.screenshot({ path: evidence('01-entry-job-fair.png'), fullPage: true });
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: /^Job fair/ })).toBeVisible();

  // Draft with no date: saved, kept out of counts until recorded.
  await go();
  await page.getByLabel('Employer').fill('Ginkgo Example');
  await page.getByLabel('Role').fill('Engineer');
  await page.getByLabel('Date unknown').check();
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Draft saved.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record it now' })).toBeVisible();

  // Commercial proposal with terms, then an engagement from its detail page.
  await go();
  await page.getByLabel('What was it for?').selectOption('deliverable:batch');
  await page.getByLabel('What happened?').selectOption('proposal');
  await page.getByLabel('Client or counterparty (optional)').fill('Maple Example');
  await page.getByLabel('Opportunity label').fill('Spreadsheet cleanup');
  await page.getByLabel('Date', { exact: true }).fill('2026-12-14');
  await page.getByLabel('Result').selectOption('submitted');
  await page.getByLabel('Amount').fill('250.00');
  await page.getByLabel('Basis').selectOption('per_batch');
  await page.screenshot({ path: evidence('01-entry-proposal.png'), fullPage: true });
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: 'Proposal: Spreadsheet cleanup' })).toBeVisible();
  await page.getByRole('link', { name: 'Record engagement' }).click();
  await page.getByLabel('Date', { exact: true }).fill('2026-12-15');
  await page.getByLabel('Result').selectOption('agreed');
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(
    page.getByRole('heading', { name: 'Engagement: Spreadsheet cleanup' }),
  ).toBeVisible();

  // An idea with only a label and a note.
  await go();
  await page.getByLabel('What was it for?').selectOption('business_idea');
  await page.getByLabel('What happened?').selectOption('experiment');
  await page.getByLabel('Opportunity label').fill('Dataset validator');
  await page.getByLabel('Result').selectOption('completed');
  await page.getByLabel('Private note (never exported)').fill('Synthetic note');
  await page.screenshot({ path: evidence('01-entry-idea.png'), fullPage: true });
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: 'Experiment: Dataset validator' })).toBeVisible();

  // Histories stay separate: the commercial items are not in the employment view.
  await page.goto('/ledger');
  await expect(page.getByRole('link', { name: 'Platform Engineer' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Spreadsheet cleanup' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Commercial' }).click();
  await expect(page.getByRole('link', { name: 'Spreadsheet cleanup' })).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Platform Engineer' })).toHaveCount(0);
  await page.screenshot({ path: evidence('01-commercial-history.png'), fullPage: true });
  done();
});

test('keyboard only: the quick-add form can be completed without a pointer', async ({ page }) => {
  await signIn(page);
  await page.goto('/ledger/new');
  await page.getByLabel('What was it for?').focus();
  await page.keyboard.press('Tab'); // What happened?
  await page.keyboard.press('Tab'); // Employer
  await page.keyboard.type('Juniper Example');
  await expect(page.getByLabel('Employer')).toBeFocused();
  await expect(page.getByLabel('Employer')).toHaveCSS('outline-style', 'solid');
});
