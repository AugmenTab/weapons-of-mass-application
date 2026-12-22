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

export async function signIn(page: Page): Promise<void> {
  await page.goto('/signin');
  await page.getByLabel('Owner secret').fill(secret());
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Record mode', exact: true })).toBeVisible();
}
