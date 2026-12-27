import { expect, test, type Page } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

const BOARD = 'https://boards.greenhouse.io/larch/jobs/77';
const LISTING = `Internal Tools Engineer
Company: Larch Example
Fully remote in Ohio
Apply on this page.`;

async function check(
  page: Page,
  topic: string,
  from: string,
  quote: string,
  fill: Record<string, string> = {},
) {
  const form = page.getByRole('form', { name: 'Check' });
  await form.getByLabel('Check', { exact: true }).selectOption(topic);
  for (const [label, value] of Object.entries(fill)) await form.getByLabel(label).fill(value);
  await form.getByLabel('Quoted from').selectOption({ label: from });
  await form.getByLabel('Exact words').fill(quote);
  await form.getByRole('button', { name: 'Record check' }).click();
}

test('05-A: link a synthetic opening, verify it from saved text only, and see why', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  await page.goto('/leads/new');
  await page.getByLabel('Name for your list').fill('Larch opening');
  await page.getByLabel('Address (optional)').fill(BOARD);
  await page.getByLabel('Who published it').selectOption('self_hiring_employer');
  await page.getByLabel('Full text').fill(LISTING);
  await page.getByRole('button', { name: 'Save lead' }).click();
  await page.getByRole('button', { name: 'Evaluate', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Verification' });
  await panel.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(panel.getByText('Say which opening this listing is about')).toBeVisible();

  const org = panel.getByRole('form', { name: 'New organization' });
  await org.getByLabel('Organization name').fill('Larch Example');
  await org.getByLabel('Its own domain').fill('larch.example');
  await org.getByRole('button', { name: 'Add organization' }).click();
  const opening = panel.getByRole('form', { name: 'New opening' });
  await opening.getByLabel('Opening title').fill('Internal Tools Engineer');
  await opening.getByLabel('Requisition number').fill('R-77');
  await opening.getByRole('button', { name: 'Add opening' }).click();
  await panel
    .getByLabel(`${BOARD} is about`)
    .selectOption({ label: 'Larch Example: Internal Tools Engineer (R-77)' });
  await expect(panel.getByText('Linked.', { exact: true })).toBeVisible();

  await panel.getByText('Add a supporting page').click();
  const support = panel.getByRole('form', { name: 'Supporting page' });
  await support.getByLabel('Page address').fill('https://larch.example/careers');
  await support
    .getByLabel('Page text')
    .fill('Larch Example. All jobs: https://boards.greenhouse.io/larch');
  await support.getByRole('button', { name: 'Save page' }).click();
  await expect(panel.getByText('Page saved.')).toBeVisible();

  const site = 'https://larch.example/careers';
  const saved = panel.getByText('Check recorded.');
  await check(page, 'board', site, 'Words nobody wrote');
  await expect(panel.getByRole('alert')).toContainText('not in the text');
  await check(page, 'board', site, 'All jobs: https://boards.greenhouse.io/larch');
  await expect(saved).toBeVisible();
  for (const [topic, from, quote, fill] of [
    ['identity', site, 'Larch Example.', {}],
    ['vacancy', BOARD, 'Apply on this page.', {}],
    ['route', BOARD, 'Fully remote in Ohio', { 'Application address': BOARD }],
    ['burden', BOARD, 'Internal Tools Engineer', {}],
  ] as const) {
    await check(page, topic, from, quote, fill);
    await expect(panel.getByLabel('Exact words')).toHaveValue('');
    await expect(saved).toBeVisible();
  }
  await panel.getByRole('button', { name: 'Verify', exact: true }).click();
  const card = panel.getByRole('group', { name: 'Decision 2' });
  // Every check stands. The listing itself has not been read, so it stays in review.
  await expect(card.getByText('It uses this job board: Verified')).toBeVisible();
  await expect(card.getByText('The vacancy is open: Verified')).toBeVisible();
  await expect(card.getByText('Do not apply through here now.')).toBeVisible();
  await expect(card.getByText('An application could go through here.')).toHaveCount(0);
  await expect(card.getByText('The evaluation still has open points')).toBeVisible();
  await expect(card.getByRole('heading', { level: 3 })).toHaveText('Review');
  await expect(card.getByRole('definition').last()).toHaveText('Nowhere right now');
  await page.screenshot({ path: evidence('05-verification.png'), fullPage: true });
  done();
});
