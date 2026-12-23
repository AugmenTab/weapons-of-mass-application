import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

const CV = `Robin Placeholder

Experience
Engineer, Example Mill (Jan 2020 – Mar 2022)

Skills
Haskell, SQL
`;

test('03-A: import a fictional résumé twice, settle a contradiction, approve, and see what is public', async ({
  page,
  context,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const importText = async (text: string) => {
    await page.goto('/profile/import');
    await page.getByLabel('Résumé text').fill(text);
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByRole('heading', { name: 'Found' })).toBeVisible();
  };
  await importText(CV);
  await expect(page.getByText('Line 1: Robin Placeholder')).toBeVisible();
  await page.getByRole('button', { name: 'Add to draft' }).click();
  await expect(page.getByText('Added 3 to the draft.')).toBeVisible();

  // The same text again offers nothing.
  await importText(CV);
  await expect(page.getByText('Already there')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Add to draft' })).toBeDisabled();

  // Another copy disagrees about the end date: both stay, marked disputed.
  await importText(CV.replace('Mar 2022', 'Jun 2022'));
  await page.getByLabel(/What to do with line 4/).selectOption('dispute');
  await page.screenshot({ path: evidence('03-import-conflict.png'), fullPage: true });
  await page.getByRole('button', { name: 'Add to draft' }).click();
  await page.getByRole('link', { name: 'Review the facts' }).click();
  const jobs = page.getByRole('article', { name: 'Engineer, Example Mill' });
  await expect(jobs).toHaveCount(2);
  await expect(jobs.first().getByText('Disputed', { exact: true }).first()).toBeVisible();
  await jobs.first().getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Approve 1' }).click();
  await expect(page.getByRole('alert')).toContainText('Settle the disagreement');

  // Keep the later date.
  await jobs.first().getByRole('button', { name: 'Remove from draft' }).click();
  await expect(jobs).toHaveCount(1);
  await jobs.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('State').selectOption('stated');
  await page.getByLabel('Arrangement').selectOption('salaried');
  await page.getByLabel('Software engineering work').selectOption('yes');
  await page.getByLabel('Wording allowed in drafts').fill('Engineer at Example Mill.');
  await page.getByLabel('Who may see it').selectOption('public');
  await page.getByLabel('Private note').fill('SENTINEL-PRIVATE');
  await page.getByRole('button', { name: 'Save to draft' }).click();
  await expect(page.getByText('Saved to the draft.')).toBeVisible();
  await jobs.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Approve 1' }).click();
  await expect(page.getByText('Approved as a new version.')).toBeVisible();

  // A second tab saves first; the first tab may not overwrite it.
  const tab = await context.newPage();
  const doneTab = guardEgress(tab);
  await tab.goto('/profile/facts');
  await tab
    .getByRole('article', { name: 'SQL' })
    .getByRole('button', { name: 'Remove from draft' })
    .click();
  await expect(tab.getByText('Removed from the draft.')).toBeVisible();
  await jobs.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Wording allowed in drafts').fill('Stale words.');
  await page.getByRole('button', { name: 'Save to draft' }).click();
  await expect(page.getByRole('alert')).toContainText('changed somewhere else');
  await tab.close();
  await page.reload();
  await expect(page.getByText('In use')).toBeVisible();
  await page.screenshot({ path: evidence('03-facts.png'), fullPage: true });

  await page.goto('/profile');
  await expect(page.getByRole('row', { name: /Career facts/ })).toContainText('Version 1, 1 item');
  const open = page.getByRole('region', { name: 'What a draft could use' });
  await expect(open.getByRole('listitem')).toHaveText(['Engineer at Example Mill.']);
  await expect(page.locator('body')).not.toContainText('SENTINEL');
  // No active dates are recorded, so nothing is proven.
  await expect(page.getByRole('row', { name: /Engineering for pay/ })).toContainText('0 proven');
  await page.screenshot({ path: evidence('03-overview.png'), fullPage: true });
  done();
  doneTab();
});
