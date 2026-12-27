import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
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

const approveAnswer = async (page: Page, question: string, answer: string) => {
  const S = '/api/owner-profile/sections/answers';
  const headers = { origin: new URL(page.url()).origin };
  const s = (await (await page.request.get(S)).json()) as {
    draft: { version: number; items: { id: string; sources: unknown }[] };
    approved: { id: string } | null;
  };
  const item = {
    id: 'licence-08',
    kind: 'answer',
    topic: 'other',
    question,
    answer,
    state: 'stated',
    confidence: 'documented',
    sources: s.draft.items[0]!.sources,
  };
  const saved = await page.request.put(`${S}/draft`, {
    headers,
    data: { expected_version: s.draft.version, items: [...s.draft.items, item] },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const { version } = (await saved.json()) as { version: number };
  const done = await page.request.post(`${S}/approve`, {
    headers,
    data: {
      expected_version: version,
      expected_revision_id: s.approved?.id ?? null,
      item_ids: [item.id],
      remove_ids: [],
    },
  });
  expect(done.ok(), await done.text()).toBe(true);
};

test('08-A: from the timer to one receipt, without the owner', async ({ page }) => {
  test.setTimeout(90_000);
  const done = guardEgress(page);
  await signIn(page);
  await page.goto('/applications');
  const panel = page.getByRole('region', { name: 'Standing permission' });
  await expect(panel).toContainText('Off.');
  await panel.getByText('Turn it on').click();
  const fill = async () => {
    await panel.getByLabel('Employer domains').fill('alder.example');
    for (const name of [/name: Robin/, /email: robin/, /Are you open to relocation/])
      await panel.getByLabel(name).check();
  };
  await fill();
  // In another tab, the owner approves one more answer before allowing it here.
  await approveAnswer(page, 'Do you have a driving licence?', 'Yes');
  await panel.getByRole('button', { name: 'Allow it' }).click();
  await expect(page.getByRole('alert')).toContainText('Nothing was allowed.');
  await expect(panel).toContainText('Off.');
  await expect(panel.getByLabel(/Do you have a driving licence/)).toBeVisible();
  for (const box of await panel.getByRole('checkbox').all()) await expect(box).not.toBeChecked();
  await page.screenshot({ path: evidence('08-0-changed-meanwhile.png'), fullPage: true });
  await fill();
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
    'not prepared: 1',
    'not sent: 1',
    'verified: 4',
  ]);
  expect(first.commands[0]!.said.join('\n')).toMatch(/judged: ok, 4 verified, .*\b1 rejected/);
  expect(first.commands[0]!.said.join('\n')).toMatch(/ashby:willow: failed/);

  await page.reload();
  const attempts = page.getByRole('region', { name: 'Attempts' });
  const alder = attempts.getByRole('article', { name: 'Tools Engineer, Alder Example' });
  await expect(alder).toHaveCount(1);
  await expect(alder).toContainText('Received. Under your standing permission.');
  await expect(alder).toContainText('receipt number LV-20417');
  const open = page.getByRole('region', { name: 'Prepared' }).getByRole('article');
  // The one that could not be prepared is not here: only the list below names it.
  await expect(open).toHaveCount(2);
  await expect(open.filter({ hasText: 'Compiler Engineer' })).toContainText(
    'Do you hold a clearance?',
  );
  const waiting = panel.getByRole('list', { name: 'Waiting for you' }).getByRole('listitem');
  await expect(waiting).toHaveCount(3);
  for (const [job, why] of [
    ['Compiler Engineer', 'It has a question for you. “Do you hold a clearance?'],
    ['Release Engineer', 'It could not be prepared: the form asks to prove a person is there'],
    ['Quality Engineer', 'did not allow to be given away. “Do you have a driving licence?'],
  ] as const)
    await expect(waiting.filter({ hasText: job })).toContainText(why);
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
