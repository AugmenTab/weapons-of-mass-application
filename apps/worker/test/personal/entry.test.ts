import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const SPY = resolve(root, '../../tests/personal/egress-spy.mjs');
const home = mkdtempSync(join(tmpdir(), 'woma-discover-entry-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** The real command, with nothing replaced except that no request can leave the machine. */
async function entry(args: string[], env: Record<string, string>, file = 'src/personal/main.ts') {
  const report = join(home, `egress-${Math.random().toString(16).slice(2)}.json`);
  const p = spawn(process.execPath, ['--import', 'tsx', '--import', SPY, file, ...args], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: home, WMA_EGRESS_REPORT: report, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (out += d));
  const status = await new Promise((r) => p.on('close', r));
  return { status, out, report: JSON.parse(readFileSync(report, 'utf8')) as unknown };
}
const QUIET = { connections: [], lookups: [], processes: [], fetches: [] };
const NO_KEYS = { ANTHROPIC_API_KEY: 'sk-ant-not-real', GOOGLE_CLIENT_ID: 'x', DATABASE_URL: 'x' };

describe('the command', () => {
  it.concurrent.each([
    ['no mode', {}, 1, 'WMA_MODE is not set'],
    ['another mode', { WMA_MODE: 'record' }, 1, 'needs WMA_MODE=discover'],
    ['legacy', { WMA_MODE: 'legacy' }, 1, ''],
    ['a misspelled mode', { WMA_MODE: 'discovery' }, 1, ''],
    ['no instance yet', { WMA_MODE: 'discover' }, 1, 'no personal instance yet'],
    ['the stop flag', { WMA_MODE: 'discover', WMA_STOP: '1' }, 0, 'nothing was read'],
  ])('with %s reaches nobody', async (_n, env, status, said) => {
    const r = await entry(['run'], { WMA_HOME: home, ...NO_KEYS, ...env } as never);
    expect([r.status, r.report]).toEqual([status, QUIET]);
    expect(r.out).toContain(said);
  });
  it('honors a stop file', async () => {
    const f = join(home, 'STOP-elsewhere');
    writeFileSync(f, '');
    const r = await entry(['due'], { WMA_HOME: home, WMA_MODE: 'discover', WMA_STOP_FILE: f });
    expect([r.status, r.report, r.out]).toEqual([
      0,
      QUIET,
      expect.stringContaining('nothing was read'),
    ]);
  });
  it('prints the timer without installing it', async () => {
    const r = await entry(['timer'], { WMA_HOME: home, WMA_MODE: 'discover' });
    expect([r.status, r.report]).toEqual([0, QUIET]);
    expect(r.out).toContain('Nothing was installed');
  });
  it('does not start the old worker in this mode', async () => {
    const r = await entry([], { WMA_HOME: home, WMA_MODE: 'discover', ...NO_KEYS }, 'src/main.ts');
    expect([r.status, r.report]).toEqual([1, QUIET]);
  });
  it('loads no mail, model, browser or queue client', async () => {
    const probe = join(home, 'probe.mjs');
    writeFileSync(
      probe,
      `import { registerHooks } from 'node:module';
       const seen = [];
       registerHooks({ load(url, ctx, next) { seen.push(url); return next(url, ctx); } });
       await import(${JSON.stringify(join(root, 'src/personal/cli.ts'))});
       process.stdout.write(JSON.stringify(seen));`,
    );
    const r = await entry([], { WMA_HOME: home, WMA_MODE: 'discover' }, probe);
    const seen = JSON.parse(r.out.trim()) as string[];
    expect(seen.some((u) => u.includes('personal/discover'))).toBe(true);
    expect(
      seen.filter((u) =>
        /packages\/(llm|google)\/|pg-boss|playwright|patchright|nodemailer|googleapis|@anthropic|linkedin|legacy-main/.test(
          u,
        ),
      ),
    ).toEqual([]);
  });
});

describe('the command that applies', () => {
  const MAIN = 'src/personal/apply-main.ts';
  it.concurrent.each([
    ['no mode', {}, 1, 'WMA_MODE is not set'],
    ['the mode that only reads', { WMA_MODE: 'discover' }, 1, 'needs WMA_MODE=apply'],
    ['legacy', { WMA_MODE: 'legacy' }, 1, ''],
    ['no instance yet', { WMA_MODE: 'apply' }, 1, 'no personal instance yet'],
    ['the stop flag', { WMA_MODE: 'apply', WMA_STOP: '1' }, 0, 'nothing was opened or sent'],
  ])('with %s reaches nobody', async (_n, env, status, said) => {
    const r = await entry(['send'], { WMA_HOME: home, ...NO_KEYS, ...env } as never, MAIN);
    expect([r.status, r.report]).toEqual([status, QUIET]);
    expect(r.out).toContain(said);
  });
  it('starts neither the old worker nor the API', async () => {
    const r = await entry([], { WMA_HOME: home, WMA_MODE: 'apply', ...NO_KEYS }, 'src/main.ts');
    expect([r.status, r.report]).toEqual([1, QUIET]);
  });
});
