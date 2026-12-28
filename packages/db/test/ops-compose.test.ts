import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appConnection,
  drainWriters,
  journalTags,
  personalPaths,
  schemaReady,
  scheduleFile,
  WriteGate,
} from '../src/ops';
import { ensureRunDir } from '../src/ops/instance';

const COMPOSE = { WMA_DEPLOYMENT: 'compose' };
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'woma-compose-'));
  mkdirSync(join(dir, 'run'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('inside Compose', () => {
  it('has the owner secret, stop and the schedules where only the right services see them', () => {
    const p = personalPaths('/woma', COMPOSE);
    expect([p.ownerSecretFile, p.stopFile, scheduleFile(p, 'discovery')]).toEqual([
      '/woma/access/owner-secret',
      '/woma/run/STOP',
      '/woma/run/schedule-discovery',
    ]);
    const host = personalPaths('/woma', {});
    expect([host.ownerSecretFile, host.stopFile]).toEqual([
      '/woma/config/owner-secret',
      '/woma/STOP',
    ]);
  });
  it('lets the group look up a name in the run folder, and only there', () => {
    const mode = () => statSync(join(dir, 'run')).mode & 0o777;
    ensureRunDir(join(dir, 'run'));
    expect(mode()).toBe(0o700);
    vi.stubEnv('WMA_DEPLOYMENT', 'compose');
    ensureRunDir(join(dir, 'run'));
    expect(mode()).toBe(0o710);
  });
  it('has no connection before the first start', () => {
    expect(appConnection(personalPaths(dir, COMPOSE), COMPOSE)).toBeNull();
  });
  it('is ready only for exactly the migrations that this version knows', () => {
    const p = personalPaths(dir, COMPOSE);
    const n = journalTags().length;
    expect(schemaReady(p, COMPOSE)).toBe(false);
    for (const [mark, ready] of [
      [`${n}\n`, true],
      [`${n - 1}\n`, false],
      [`${n + 1}\n`, false],
      ['', false],
    ] as const) {
      writeFileSync(p.schemaFile, mark);
      expect([mark, schemaReady(p, COMPOSE)]).toEqual([mark, ready]);
    }
  });
});

describe('a change in progress in another container', () => {
  const file = () => join(dir, 'run', 'inflight');
  const drained = () =>
    drainWriters(file(), { timeoutMs: 60, pollMs: 10 }).then(
      () => 'drained',
      () => 'waited',
    );
  // This process id exists here, or not, and in both cases says nothing about the other one.
  it.each([process.pid, 2 ** 22 + 1])(
    'is waited for while it gives signs of life (%i)',
    async (pid) => {
      const at = (ago: number) =>
        writeFileSync(
          file(),
          JSON.stringify({ pid, inflight: 1, host: 'another', at: Date.now() - ago }),
        );
      at(1_000);
      expect(await drained()).toBe('waited');
      at(31_000);
      expect(await drained()).toBe('drained');
    },
  );
  it('is waited for when an earlier version on the host writes it', async () => {
    vi.stubEnv('WMA_DEPLOYMENT', 'compose');
    writeFileSync(file(), JSON.stringify({ pid: 2 ** 22 + 1, inflight: 1 }));
    expect(await drained()).toBe('waited');
    const old = Date.now() / 1000 - 31;
    utimesSync(file(), old, old);
    expect(await drained()).toBe('drained');
  });
  it('gives them for as long as it lasts, and none after', () => {
    vi.useFakeTimers();
    const gate = new WriteGate(join(dir, 'run', 'maintenance'), file());
    const read = () => JSON.parse(readFileSync(file(), 'utf8')) as { inflight: number; at: number };
    expect(gate.enter()).toBe(true);
    const first = read().at;
    vi.advanceTimersByTime(20_000);
    expect(read()).toMatchObject({ inflight: 1, at: first + 20_000 });
    gate.leave();
    const last = read();
    vi.advanceTimersByTime(20_000);
    expect(read()).toEqual(last);
    expect(last.inflight).toBe(0);
  });
});
