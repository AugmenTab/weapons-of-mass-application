import { expect, test } from '@playwright/test';
import { evidence, guardEgress, secret, signIn } from './support';

test('00-A: sign in from a fresh browser and reach a usable Record-mode home', async ({ page }) => {
  const done = guardEgress(page);
  await page.goto('/reports/weekly');
  await expect(page).toHaveURL(/\/signin$/);
  const field = page.getByLabel('Owner secret');
  await expect(field).toBeFocused();
  await field.fill('not-the-secret');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('did not match');
  await field.fill(secret());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Record mode', exact: true })).toBeVisible();
  await expect(page.getByText('America/Chicago')).toBeVisible();
  await expect(page.getByText('OK', { exact: true })).toHaveCount(2);
  await page.screenshot({ path: evidence('00-home.png'), fullPage: true });
  // Reload and direct navigation keep the session.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Record mode', exact: true })).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('America/Chicago')).toBeVisible();
  await expect(page.getByRole('link', { name: /google|demo|profile|runs/i })).toHaveCount(0);
  done();
});

test('00-B: sign-out ends access; a stale cookie is refused', async ({ page, context }) => {
  const done = guardEgress(page);
  await signIn(page);
  const before = (await context.cookies()).find((c) => c.name === 'wma_session');
  expect(before?.httpOnly).toBe(true);
  expect(before?.sameSite).toBe('Strict');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Owner secret')).toBeVisible();
  await context.addCookies([{ ...before!, value: before!.value }]);
  const res = await page.request.get('/api/session');
  expect(res.status()).toBe(401);
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  done();
});

test('00-D: a cross-origin write from another site is refused', async ({ page, baseURL }) => {
  await signIn(page);
  const res = await page.request.post('/auth/signout', {
    headers: { origin: 'http://evil.example' },
  });
  expect(res.status()).toBe(403);
  const still = await page.request.get('/api/session');
  expect(still.status()).toBe(200);
  expect(baseURL).toMatch(/^http:\/\/127\.0\.0\.1:/);
});
