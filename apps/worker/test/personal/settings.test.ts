import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dueSlot, readSettings, SettingsError } from '../../src/personal/settings';
import { removeUnits, units, writeUnits } from '../../src/personal/timer';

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

describe('the timer', () => {
  const o = { worker: '/srv/woma/apps/worker', node: '/usr/bin/node', home: '/home/x/woma' };
  it('starts the two personal commands, each in its own mode', () => {
    const f = units(o);
    expect(f['woma-discover.service']).toContain('Environment=WMA_MODE=discover\n');
    expect(f['woma-discover.service']).toMatch(
      /ExecStart=\S+ --import tsx src\/personal\/main\.ts due\n/,
    );
    expect(f['woma-discover.service']!.match(/^ExecStart=.*$/gm)).toEqual([
      'ExecStart=/usr/bin/node --import tsx src/personal/main.ts due',
      'ExecStart=/usr/bin/env WMA_MODE=apply /usr/bin/node --import tsx src/personal/apply-main.ts auto',
    ]);
    expect(f['woma-discover.timer']).toContain('Persistent=true');
    expect(JSON.stringify(f)).not.toContain('legacy');
    expect(() => units({ ...o, home: '/x\nExecStart=/bin/false' })).toThrow();
  });
  it('never replaces a file that is there, and removes only its own', () => {
    const d = join(dir, 'user');
    mkdirSync(d);
    writeFileSync(join(d, 'other.timer'), '');
    writeUnits(d, units(o));
    expect(() => writeUnits(d, units(o))).toThrow('already there');
    removeUnits(d);
    expect(readdirSync(d)).toEqual(['other.timer']);
  });
});
