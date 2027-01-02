import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dueSlot, readSettings, SettingsError } from '../../src/personal/settings';
import { SCHEDULES, untilNext } from '../../src/personal/schedule';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'woma-settings-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const slot = (iso: string, at = '08:00', zone = 'America/Chicago') =>
  dueSlot(new Date(iso), at, zone);

describe('which daily run is due', () => {
  it.each([
    ['before the hour, yesterday', '2026-12-26T13:59:00Z', '2026-12-25 08:00 America/Chicago'],
    ['at the hour, today', '2026-12-26T14:00:00Z', '2026-12-26 08:00 America/Chicago'],
    [
      'after days switched off, only the newest',
      '2026-12-29T20:00:00Z',
      '2026-12-29 08:00 America/Chicago',
    ],
  ])('%s', (_n, now, due) => expect(slot(now)).toBe(due));
  it('runs once on the days the clocks change', () => {
    // 02:30 does not exist on March 8, so it runs at 03:30, which is 08:30 UTC.
    expect(slot('2026-03-08T08:29:00Z', '02:30')).toMatch(/^2026-03-07/);
    expect(slot('2026-03-08T08:31:00Z', '02:30')).toMatch(/^2026-03-08/);
    // 01:30 comes twice on November 1. The first is 06:30 UTC, and the second is the same run.
    expect(slot('2026-11-01T06:31:00Z', '01:30')).toMatch(/^2026-11-01/);
    expect(slot('2026-11-01T07:31:00Z', '01:30')).toMatch(/^2026-11-01/);
  });
});

describe('settings', () => {
  const read = (v: unknown) => {
    writeFileSync(join(dir, 'discovery.json'), typeof v === 'string' ? v : JSON.stringify(v));
    return readSettings(dir);
  };
  it('needs no file and no list of employers', () => {
    expect(readSettings(dir)).toMatchObject({ boards: [], hacker_news: true, alerts_folder: null });
  });
  it('reads boards by their public address', () => {
    expect(read({ boards: ['https://jobs.eu.lever.co/Cedar'] }).boards).toEqual([
      { ats: 'lever', slug: 'cedar', region: 'eu' },
    ]);
  });
  it.each([
    ['{', 'valid JSON'],
    [{ boards: ['https://careers.example/'] }, 'boards.0'],
    [{ at: '25:00' }, 'at'],
    [{ timezone: 'Mars/Base' }, 'timezone'],
    [{ alerts_folder: 'mail' }, 'alerts_folder'],
    [{ submit: true }, 'submit'],
  ])('refuses %j', (v, said) => {
    expect(() => read(v)).toThrow(SettingsError);
    expect(() => read(v)).toThrow(said);
  });
});

describe('the schedules', () => {
  it('ask the personal commands, each in its own mode', () => {
    expect(SCHEDULES).toEqual({
      discovery: { mode: 'discover', run: ['src/personal/main.ts', 'due'], minutes: 15 },
      search: {
        mode: 'read',
        run: ['src/personal/evaluation-main.ts', 'work', '--minutes', '80'],
        minutes: 10,
      },
      applications: { mode: 'apply', run: ['src/personal/apply-main.ts', 'auto'], minutes: 5 },
    });
  });
  it('ask on the clock, not some time after the last answer', () => {
    const at = (iso: string) => untilNext(new Date(iso).getTime(), 15) / 1000;
    expect(at('2026-12-26T14:01:00Z')).toBe(14 * 60);
    expect(at('2026-12-26T14:14:59Z')).toBe(1);
    // Never zero, or it would ask without a pause.
    expect(at('2026-12-26T14:15:00Z')).toBe(15 * 60);
  });
  it.each([[[]], [['both']], [['constructor']]])('start for no other name: %j', (args) => {
    const cwd = join(import.meta.dirname, '../..');
    const run = ['--import', 'tsx', 'src/personal/schedule.ts', ...args];
    const r = spawnSync(process.execPath, run, { cwd, encoding: 'utf8', timeout: 20_000 });
    expect([r.status, r.stdout, r.stderr]).toEqual([
      2,
      '',
      'schedule: discovery, search, applications\n',
    ]);
  });
});
