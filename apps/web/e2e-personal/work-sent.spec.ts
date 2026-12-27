import { spawn, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { evidence, guardEgress, signIn } from './support';

// Continues with the opening that work-found.spec.ts left verified by rules. The board is an
// endpoint on this machine (apps/worker/test/personal/endpoint.ts).
const HOME = process.env.WMA_E2E_HOME!;
const WORKER = resolve(import.meta.dirname, '../../worker');
const command = (args: string[]) =>
  [
    process.execPath,
    ['--import', 'tsx', 'test/personal/apply-cycle.ts', dirname(HOME), ...args],
    { cwd: WORKER, env: { ...process.env, WMA_MODE: 'apply', WMA_HOME: HOME } },
  ] as const;
const read = (status: number | null, out: string, err: string) => {
  expect(status, err).toBe(0);
  return JSON.parse(out) as {
    said: string[];
    got: { to: string; fields: Record<string, string> }[];
  };
};
const run = (...args: string[]) => {
  const [bin, argv, options] = command(args);
  const r = spawnSync(bin, argv, { ...options, encoding: 'utf8' });
  return read(r.status, r.stdout, r.stderr);
};
/** The same, while the test goes on. */
const start = async (...args: string[]) => {
  const p = spawn(...command(args));
  let [out, err] = ['', ''];
  p.stdout.on('data', (x: Buffer) => (out += x.toString()));
  p.stderr.on('data', (x: Buffer) => (err += x.toString()));
  const status = await new Promise<number | null>((done) => p.on('close', done));
  return read(status, out, err);
};

test('07-A: one application, from the approved packet to its receipt in the history', async ({
  page,
}) => {
  // It starts the real commands many times, which takes 28 seconds with nothing else running.
  test.setTimeout(90_000);
  const done = guardEgress(page);
  await signIn(page);
  const origin = new URL(page.url()).origin;
  const call = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const r = await page.request.fetch(`/api${path}`, { method, data, headers: { origin } });
    expect(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`).toBe(true);
    return (await r.json()) as T;
  };
  type Section = {
    draft: { version: number; items: { id: string }[] };
    approved: { id: string } | null;
  };
  const { id: source_id } = await call<{ id: string }>('POST', '/owner-profile/sources', {
    kind: 'statement',
    label: 'Synthetic contact details',
  });
  const add = async (section: string, items: ({ id: string } & Record<string, unknown>)[]) => {
    const S = `/owner-profile/sections/${section}`;
    const s = await call<Section>('GET', S);
    const more = items.map((i) => ({
      state: 'stated',
      confidence: 'documented',
      sources: [{ source_id }],
      ...i,
    }));
    const { version } = await call<{ version: number }>('PUT', `${S}/draft`, {
      expected_version: s.draft.version,
      items: [...s.draft.items, ...more],
    });
    await call('POST', `${S}/approve`, {
      expected_version: version,
      expected_revision_id: s.approved?.id ?? null,
      item_ids: items.map((i) => i.id),
      remove_ids: [],
    });
  };
  await add('facts', [
    { id: 'name-07', kind: 'identity', field: 'name', value: 'Robin Placeholder' },
    { id: 'mail-07', kind: 'identity', field: 'email', value: 'robin@example.test' },
  ]);
  const q = new URLSearchParams({
    idempotency_key: 'resume-07-a-1',
    domain: 'employment',
    label: 'resume',
    name: 'resume.pdf',
  });
  const up = await page.request.fetch(`/api/ledger/evidence?${q}`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/pdf' },
    data: Buffer.from('%PDF-1.4\n% made up resume\n%%EOF\n'),
  });
  expect(up.status()).toBe(201);
  const { leads } = await call<{ leads: { id: string; label: string }[] }>('GET', '/leads');
  const lead = leads.find((l) => l.label === 'Tools Engineer (hazel)')!.id;

  // The walk before this one left the owner's own text there, which no rule replaces. Since then the
  // board has published the opening with one more line, and that is the newest text.
  // A changed profile has the opening judged again by the same rules.
  const judge = () => {
    const r = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'test/personal/cycle.ts',
        dirname(HOME),
        'opening',
        'glass_trade',
        'updated',
      ],
      {
        cwd: WORKER,
        encoding: 'utf8',
        env: { ...process.env, WMA_MODE: 'discover', WMA_HOME: HOME },
      },
    );
    expect(r.status, r.stderr).toBe(0);
  };
  judge();
  expect(run('prepare', lead, 'chosen').said[0]).toContain('Nothing was sent');
  await page.goto('/applications');
  const card = page.getByRole('region', { name: 'Prepared' }).getByRole('article');
  await expect(card.getByRole('group', { name: 'Open points' })).toContainText(
    'You have no approved answer to this question: “Are you open to relocation?',
  );
  await expect(card.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  const points = card.getByRole('group', { name: 'Open points' });
  await expect(points).toContainText('“Interests: A weekly letter about every open job');
  await expect(points).toContainText('“Found through: https://jobs.example.test/campaign-');
  await expect(card.getByText('Left empty: LinkedIn URL.')).toBeVisible();
  // A long value stays inside the card.
  const [inner, outer] = [await points.boundingBox(), await card.boundingBox()];
  expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width);
  expect(await points.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.screenshot({ path: evidence('07-1-open-points.png'), fullPage: true });

  await add('answers', [
    {
      id: 'move-07',
      kind: 'answer',
      topic: 'other',
      question: 'Are you open to relocation?',
      answer: 'No',
    },
  ]);
  judge();
  expect(run('prepare', lead)).toMatchObject({ got: [] });
  await page.reload();
  await expect(card).toContainText('Version 2');
  await expect(card.getByRole('row', { name: /relocation/ })).toContainText('No');
  await expect(card.getByRole('row', { name: /origin/ })).toContainText('job-board');
  await page.screenshot({ path: evidence('07-2-packet.png'), fullPage: true });
  expect(run('send')).toEqual({ said: ['nothing is approved'], got: [] });
  await card.getByRole('button', { name: 'Approve sending this version once' }).click();
  await expect(card).toContainText('You approved this version once');

  const sent = run('send', 'unfiled');
  expect(sent.said).toEqual(['acknowledged: its receipt could not be filed yet']);
  expect(sent.got).toEqual([
    {
      to: expect.stringMatching(/^jobs\.lever\.co\/hazel\/.*\/apply$/) as unknown as string,
      fields: {
        resume: 'resume.pdf, 32',
        name: 'Robin Placeholder',
        email: 'robin@example.test',
        'urls[LinkedIn]': '',
        'eeo[gender]': 'Decline to self-identify',
        move: 'No',
        origin: 'job-board',
      },
    },
  ]);
  await page.reload();
  const attempt = page.getByRole('region', { name: 'Attempts' }).getByRole('article');
  await expect(attempt).toContainText('receipt number LV-20417');
  await attempt.getByText('What happened').click();
  await page.screenshot({ path: evidence('07-3-receipt-missing.png'), fullPage: true });
  await attempt.getByRole('button', { name: 'File the receipt' }).click();
  await expect(attempt.getByRole('button', { name: 'File the receipt' })).toHaveCount(0);
  expect(run('send')).toEqual({ said: ['nothing is approved'], got: [] });
  await attempt.getByRole('link', { name: 'Entry in history' }).click();
  await expect(page.getByText('application-receipt.txt')).toBeVisible();
  await expect(page.getByText('WoMA, with your approval')).toBeVisible();
  await expect(page.getByText('Imported from')).toHaveCount(0);
  await expect(page.getByText('what the receiving site answered')).toBeVisible();
  await page.screenshot({ path: evidence('07-4-history.png'), fullPage: true });

  // A second one, for which the endpoint confirms another role. It stays open until the owner has
  // a confirmation, and the entry then says that it came from the owner.
  const all = await call<{ leads: { id: string; label: string }[] }>('GET', '/leads');
  const second = all.leads.find((l) => l.label === 'Platform Engineer (hazel)')!.id;
  expect(run('prepare', second).said[0]).toContain('Nothing was sent');
  await page.goto('/applications');
  await card.getByRole('button', { name: 'Approve sending this version once' }).click();
  await expect(card).toContainText('You approved this version once');

  // The owner thinks better of it while the form is filled in, on a page opened only then.
  type Entries = { items: { id: string }[] };
  const entries = async () => (await call<Entries>('GET', '/ledger/activities')).items.length;
  const before = await entries();
  const go = join(dirname(HOME), 'go');
  const newest = async () => {
    const { attempts } = await call<{ attempts: { state: string }[] }>('GET', '/sending');
    return attempts[0]!.state;
  };
  const held = start('send', 'held');
  await expect.poll(newest).toBe('sending');
  await page.reload();
  await expect(card).toHaveCount(0);
  const under = attempt.filter({ hasText: 'Platform Engineer' }).first();
  await expect(under).toContainText('You can still stop it until the form leaves.');
  await page.screenshot({ path: evidence('07-5a-take-back.png'), fullPage: true });
  await under.getByRole('button', { name: 'Take back' }).click();
  await expect(under).toContainText('You took your approval back.');
  await page.screenshot({ path: evidence('07-5b-taken-back.png'), fullPage: true });
  writeFileSync(go, '');
  expect(await held).toEqual({ said: ['not sent: not authorized'], got: [] });
  expect(await entries()).toBe(before);
  await page.reload();
  await expect(under).toContainText('Not sent.');
  await expect(under.getByRole('button')).toHaveCount(0);
  await under.getByText('What happened').click();
  await expect(under).toContainText('the approval ended before it left');
  await page.screenshot({ path: evidence('07-5c-not-sent.png'), fullPage: true });

  // The same under a standing permission, which is turned off and then replaced meanwhile.
  rmSync(go);
  type Options = { version: string; items: { section: string; id: string }[] };
  const allow = async () => {
    const { version, items } = await call<Options>('GET', '/sending/grant/options');
    await call('POST', '/sending/grant', {
      version,
      employers: ['hazel.example'],
      items: items.map(({ section, id }) => ({ section, id })),
      per_day: 5,
      days: 1,
    });
  };
  await allow();
  const covered = start('auto', 'held');
  await expect.poll(newest).toBe('sending');
  await page.reload();
  const panel = page.getByRole('region', { name: 'Standing permission' });
  await expect(under).toContainText('turn off the permission above');
  await page.screenshot({ path: evidence('07-5d-under-permission.png'), fullPage: true });
  await panel.getByRole('button', { name: 'Turn off' }).click();
  await expect(panel).toContainText('Off.');
  const ended = 'The permission it was under does not hold any more.';
  await expect(under).toContainText(ended);
  await page.reload();
  await expect(under).toContainText(ended);
  await expect(under).not.toContainText('turn off');
  await page.screenshot({ path: evidence('07-5e-turned-off.png'), fullPage: true });
  await allow();
  await page.reload();
  await expect(panel).toContainText('On, until');
  await expect(under).toContainText(ended);
  await expect(under).not.toContainText('turn off');
  await page.screenshot({ path: evidence('07-5f-replaced.png'), fullPage: true });
  writeFileSync(go, '');
  const pass = await covered;
  expect(pass.got).toEqual([]);
  expect(pass.said).toContain('not sent: 1');
  expect(await entries()).toBe(before);
  await page.reload();
  await expect(under).toContainText('Not sent.');
  await panel.getByRole('button', { name: 'Turn off' }).click();
  await expect(panel).toContainText('Off.');

  // It can be approved again, which is a new decision.
  await card.getByRole('button', { name: 'Approve sending this version once' }).click();
  await expect(card).toContainText('You approved this version once');
  const unclear = run('send');
  expect(unclear.said).toEqual(['unknown: sent, but the answer does not prove receipt']);
  expect(unclear.got).toHaveLength(1);
  await page.reload();
  // The newest one. The one that was taken back is below it.
  const open = attempt.filter({ hasText: 'Platform Engineer' }).first();
  const form = open.getByRole('form', { name: 'What you found out' });
  await form.getByLabel('They say it').selectOption('refused');
  await expect(form.getByLabel('When they said so')).toHaveCount(0);
  await page.screenshot({ path: evidence('07-5-settle-refused.png'), fullPage: true });
  await form.getByLabel('They say it').selectOption('received');
  const soon = new Date(Date.now() + 60_000);
  const local = new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000);
  await form.getByLabel('When they said so').fill(local.toISOString().slice(0, 16));
  await form.getByLabel('Receipt number, if any').fill('PE-7');
  await form.getByLabel('What they said').fill('We have your application.');
  await page.screenshot({ path: evidence('07-6-settle-received.png'), fullPage: true });
  // From the future: refused, and nothing is recorded.
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('not from the future')).toBeVisible();
  const heard = {
    outcome: 'received',
    at: new Date().toISOString(),
    receipt_id: 'PE-7',
    text: 'We have your application.',
  };
  const { attempts } = await call<{ attempts: { id: string; state: string }[] }>('GET', '/sending');
  const id = attempts.find((a) => a.state === 'unknown')!.id;
  await call('POST', `/sending/attempts/${id}/settle`, heard);
  await page.reload();
  await expect(open).toContainText('receipt number PE-7');
  await open.getByRole('link', { name: 'Entry in history' }).click();
  await expect(page.getByText('You entered this message about the attempt')).toBeVisible();
  await page.screenshot({ path: evidence('07-7-history-by-owner.png'), fullPage: true });
  done();
});
