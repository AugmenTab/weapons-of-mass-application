import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { personalPaths, scheduleFile, stopFlagPresent, TURN_ENV } from '../src/ops';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'woma-turn-'));
  mkdirSync(join(home, 'run'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const set = (name: 'discovery' | 'applications', turn: string | null) => {
  const f = scheduleFile(personalPaths(home, {}), name);
  if (turn === null) rmSync(f, { force: true });
  else writeFileSync(f, `${turn}\n`);
};
const stopped = (turn?: string) =>
  stopFlagPresent({ WMA_HOME: home, ...(turn === undefined ? {} : { [TURN_ENV]: turn }) });

it('ends what a schedule started with its turn, also when it is on again', () => {
  set('applications', 'a');
  expect(stopped('applications:a')).toBe(false);
  set('applications', null);
  expect(stopped('applications:a')).toBe(true);
  set('applications', 'b');
  expect([stopped('applications:a'), stopped('applications:b')]).toEqual([true, false]);
});
it('says nothing about a command of the owner, or about the other schedule', () => {
  expect(stopped()).toBe(false);
  set('discovery', 'a');
  expect([stopped(), stopped('applications:a')]).toEqual([false, true]);
});
it('counts a turn that it cannot read as over', () => {
  set('applications', 'a');
  for (const t of ['', 'a', 'applications', 'applications:', 'other:a'])
    expect([t, stopped(t)]).toEqual([t, true]);
  expect(stopFlagPresent({ [TURN_ENV]: 'applications:a' })).toBe(true);
});
