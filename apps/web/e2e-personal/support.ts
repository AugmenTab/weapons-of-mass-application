import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

export const secret = () => readFileSync(process.env.WMA_E2E_SECRET_FILE!, 'utf8').trim();
export const evidence = (name: string) =>
  process.env.WMA_E2E_EVIDENCE ? `${process.env.WMA_E2E_EVIDENCE}/${name}` : undefined;

/** Fails the test on any request that leaves loopback (fonts, analytics, providers, anything). */
export function guardEgress(page: Page): () => void {
  const remote: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && u.protocol !== 'data:') {
      remote.push(u.host);
    }
  });
  return () => expect(remote, 'requests that left the machine').toEqual([]);
}

/** Selects words in the posting with the keyboard only: arrows to the start, Shift and arrows on. */
export async function selectWords(page: Page, words: string): Promise<void> {
  const box = page.getByLabel('Posting text');
  const at = (await box.inputValue()).indexOf(words);
  expect(at, words).toBeGreaterThanOrEqual(0);
  await box.focus();
  await page.keyboard.press('Control+Home');
  for (let i = 0; i < at; i++) await page.keyboard.press('ArrowRight');
  for (let i = 0; i < words.length; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByRole('group', { name: 'Selected words' })).toContainText(`“${words}”`);
}

export async function signIn(page: Page): Promise<void> {
  await page.goto('/signin');
  await page.getByLabel('Owner secret').fill(secret());
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Record mode', exact: true })).toBeVisible();
}
