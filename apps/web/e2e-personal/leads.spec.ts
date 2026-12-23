import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

const TEXT = `Internal Tools Engineer
Company: Juniper Example
Fully remote in Ohio
We use VueKit every day.
We make paper.`;

test('04-A: paste a synthetic posting, read it, evaluate, decide, and compute it again', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  await page.goto('/leads/new');
  await page.getByLabel('Name for your list').fill('Synthetic tools job');
  await page
    .getByLabel('Address (optional)')
    .fill('https://juniper.example/jobs/42?token=SENTINEL');
  await page.getByLabel('Who published it').selectOption('self_hiring_employer');
  await page.getByLabel('Full text').fill(TEXT);
  await page.getByRole('button', { name: 'Save lead' }).click();
  await expect(
    page.getByRole('heading', { name: 'https://juniper.example/jobs/42' }),
  ).toBeVisible();

  // Nobody has read it yet, so it cannot be cleared.
  await page.getByRole('button', { name: 'Evaluate', exact: true }).click();
  const first = page.getByRole('region', { name: 'Evaluation 1', exact: true });
  await expect(first.getByRole('heading', { level: 3 })).toHaveText('Review: look something up');

  await page.getByRole('button', { name: 'Suggest facts' }).click();
  await expect(page.getByText('Location rule: remote, including, OH')).toBeVisible();
  await page.getByRole('button', { name: 'Add fact to line 4' }).click();
  const form = page.getByRole('form', { name: 'Fact on line 4' });
  await form.getByLabel('Fact').selectOption('technology');
  await form.getByLabel('Technology').fill('VueKit');
  await form.getByRole('button', { name: 'Keep fact' }).click();
  await page.getByRole('button', { name: /Nothing relevant in the/ }).click();
  await page.getByLabel('How much of the listing is this?').selectOption('complete');
  await page.getByLabel('I checked these facts against the text').check();
  await page.screenshot({ path: evidence('04-facts.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save facts' }).click();
  await expect(page.getByText('Facts saved.')).toBeVisible();

  await page.getByRole('button', { name: 'Evaluate', exact: true }).click();
  const second = page.getByRole('region', { name: 'Evaluation 2', exact: true });
  await expect(second.getByText('“We use VueKit every day.”').first()).toBeVisible();
  await expect(
    second.getByText(/It is not said who writes and repairs this|it is not said who/),
  ).toBeVisible();
  await page.screenshot({ path: evidence('04-evaluation.png'), fullPage: true });
  await page.getByLabel('Compare with').selectOption({ index: 1 });
  await expect(first).toBeVisible();
  await page.getByRole('button', { name: 'Compute evaluation 1 again' }).click();
  await expect(page.getByText('Evaluation 1 gives the same result')).toBeVisible();

  await second.getByLabel('Why').fill('Not this month');
  await second.getByRole('button', { name: 'Skip this lead' }).click();
  await expect(second.getByRole('heading', { level: 3 })).toHaveText('Skipped by you');
  await page.goto('/leads');
  await expect(page.getByRole('row', { name: /Synthetic tools job/ })).toContainText(
    'Skipped by you',
  );
  done();
});

test('04-F: the pilot calculator shows the worked example and saves nothing', async ({ page }) => {
  const done = guardEgress(page);
  await signIn(page);
  await page.goto('/leads/pilot');
  const base: Record<string, string> = {
    'Units sent': '20',
    'Units accepted and paid': '20',
    'Price per unit': '250',
    'Compute per attempt': '3',
    'Platform fees': '0',
    'Rework cost': '0',
    'Other costs': '0',
    'Hours of review per attempt': '0.25',
    'Hours of rework': '0',
    'Hours finding clients': '0',
    'Hours of support': '0',
    'Hours of maintenance': '2',
    'Hours to build it (first period)': '12',
  };
  for (const [label, v] of Object.entries(base)) await page.getByLabel(`${label}, Base`).fill(v);
  await page.getByRole('button', { name: 'Calculate' }).click();
  const out = page.getByRole('table', { name: 'Projection' });
  await expect(out).toContainText('4940.00 USD');
  await expect(out).toContainText('260.00 USD');
  await expect(out).toContainText('705.71 USD');
  await page.screenshot({ path: evidence('04-pilot.png'), fullPage: true });
  await page.reload();
  await expect(page.getByLabel('Units sent, Base')).toHaveValue('');
  done();
});
