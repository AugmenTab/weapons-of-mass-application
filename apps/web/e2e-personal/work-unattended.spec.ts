import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

// The acceptance demonstration: the owner allows it once, before any of these jobs exist. Then the
// commands of the timer run over mixed made-up sources (apps/worker/test/personal/mixed.ts). The
// profile is the one that work-sent.spec.ts left approved.
const HOME = process.env.WMA_E2E_HOME!;
interface Tick {
  commands: { command: string; status: number; said: string[] }[];
  got: { to: string; fields: Record<string, string> }[];
  forms_opened: number;
  asked: string[];
}
const tick = (): Tick => {
  const r = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'test/personal/timer-tick.ts', dirname(HOME), 'glass_trade'],
    {
      cwd: resolve(import.meta.dirname, '../../worker'),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, WMA_HOME: HOME },
    },
  );
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as Tick;
};

test('08-A: from the timer to one receipt, without the owner', async ({ page }) => {
  test.setTimeout(90_000);
  const done = guardEgress(page);
  await signIn(page);
  await page.goto('/applications');
  const panel = page.getByRole('region', { name: 'Standing permission' });
  await expect(panel).toContainText('Off.');
  await panel.getByText('Turn it on').click();
  await panel.getByLabel('Employer domains').fill('alder.example');
  for (const name of [/name: Robin/, /email: robin/, /Are you open to relocation/])
    await panel.getByLabel(name).check();
  // Each box stands beside its own words.
  const box = (await panel.getByLabel(/name: Robin/).boundingBox())!;
  const words = (await panel.getByText('name: Robin').boundingBox())!;
  expect(Math.abs(box.y + box.height / 2 - (words.y + words.height / 2))).toBeLessThan(6);
  expect(box.x - words.x).toBeLessThan(10);
  await panel.getByLabel('At most this many a day').fill('3');
  await page.screenshot({ path: evidence('08-1-permission.png'), fullPage: true });
  await panel.getByRole('button', { name: 'Allow it' }).click();
  await expect(panel).toContainText('On, until');
  await expect(panel).toContainText('to alder.example');

  const first = tick();
  const out = evidence('08-tick-first.json');
  if (out) writeFileSync(out, JSON.stringify(first, null, 2));
  expect(first.commands.map((c) => [c.command, c.status])).toEqual([
    ['src/personal/main.ts due', 0],
    ['src/personal/apply-main.ts auto', 0],
  ]);
  // One new opening was sent, once. The repeat, the excluded one and the open question were not.
  expect(first.got.map((g) => g.to)).toEqual([
    expect.stringMatching(/^jobs\.lever\.co\/alder\/.*1\/apply$/),
  ]);
  expect(first.got[0]!.fields).toMatchObject({ name: 'Robin Placeholder', move: 'No' });
  expect(first.commands[1]!.said.sort()).toEqual([
    'acknowledged: 1',
    'needs you: 1',
    'verified: 2',
  ]);
  expect(first.commands[0]!.said.join('\n')).toMatch(/judged: ok, 2 verified, .*\b1 rejected/);
  expect(first.commands[0]!.said.join('\n')).toMatch(/ashby:willow: failed/);

  await page.reload();
  const attempts = page.getByRole('region', { name: 'Attempts' });
  const alder = attempts.getByRole('article', { name: 'Tools Engineer, Alder Example' });
  await expect(alder).toHaveCount(1);
  await expect(alder).toContainText('Received. Under your standing permission.');
  await expect(alder).toContainText('receipt number LV-20417');
  const open = page.getByRole('region', { name: 'Prepared' }).getByRole('article');
  await expect(open).toHaveCount(1);
  await expect(open).toContainText('Compiler Engineer');
  await expect(open).toContainText('Do you hold a clearance?');
  await expect(panel).toContainText('1 received');
  await page.screenshot({ path: evidence('08-2-after-the-timer.png'), fullPage: true });

  const second = tick();
  expect(second.commands.map((c) => c.said)).toEqual([
    ['nothing is due'],
    ['nothing new since the last pass'],
  ]);
  expect([second.got, second.forms_opened, second.asked]).toEqual([[], 0, []]);
  done();
});
