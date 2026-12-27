import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** The real program, with no instance behind it: what it starts fails at once and says why. */
it('starts nothing until it is turned on, stops when turned off, and ends when asked', async () => {
  const home = mkdtempSync(join(tmpdir(), 'woma-schedule-'));
  const flag = join(home, 'run', 'schedule-discovery');
  mkdirSync(join(home, 'run'));
  // The other one is on, and that says nothing about this one.
  writeFileSync(join(home, 'run', 'schedule-applications'), '');
  const p = spawn(process.execPath, ['--import', 'tsx', 'src/personal/schedule.ts', 'discovery'], {
    cwd: join(import.meta.dirname, '../..'),
    env: { ...process.env, WMA_HOME: home, WMA_DEPLOYMENT: 'compose', WMA_MODE: 'discover' },
  });
  let said = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d: Buffer) => (said += d.toString()));
  const ended = new Promise((r) => p.on('close', r));
  const seen = (what: string) => expect.poll(() => said, { timeout: 15_000 }).toContain(what);
  try {
    await seen('the schedule for discovery is off');
    await new Promise((r) => setTimeout(r, 3_000));
    expect(said).not.toContain('no personal instance');
    writeFileSync(flag, '');
    await seen('the schedule for discovery is on');
    await seen('no personal instance');
    rmSync(flag);
    await expect.poll(() => said.match(/is off/g)?.length, { timeout: 15_000 }).toBe(2);
    p.kill('SIGTERM');
    expect(await ended).toBe(0);
  } finally {
    p.kill('SIGKILL');
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
