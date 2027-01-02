import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { personalPaths, scheduleTurn, TURN_ENV } from '@wma/db/ops';

/**
 * The clock of one service in deploy/personal/compose.yaml: `schedule.ts discovery`, `search` or
 * `applications`. Each waits, and starts nothing, until the owner turns that one on with
 * `admin schedule`. So one can be on without the other, and the one that reads has no way to send.
 * It only asks. Whether a run is due, who has it, and whether anything may be sent is decided by the
 * command and the database, so asking twice, or late, changes nothing.
 * What it starts knows for which turn it was, and asks for itself before every step and before a
 * request leaves whether that turn is still on. Ending it from here only makes it end sooner.
 */
export const SCHEDULES = {
  discovery: { mode: 'discover', run: ['src/personal/main.ts', 'due'], minutes: 15 },
  // Searches LinkedIn and Indeed through Codex, reads and assesses. It has no way out but Codex.
  // One batch a night or a week: asking often only means that a batch that was cut off goes on soon.
  search: {
    mode: 'read',
    run: ['src/personal/evaluation-main.ts', 'work', '--minutes', '80'],
    minutes: 10,
  },
  // One pass for each discovery run, so asking more often only means that it starts sooner.
  applications: { mode: 'apply', run: ['src/personal/apply-main.ts', 'auto'], minutes: 5 },
} as const;
export type Schedule = keyof typeof SCHEDULES;

/** The next full quarter of an hour, or whatever `minutes` divides the hour into. */
export const untilNext = (now: number, minutes: number): number => {
  const step = minutes * 60_000;
  return step - (now % step);
};
/** After a failure, such as a database that is not up yet when the machine starts. */
const AGAIN_MS = 60_000;
/** How soon it notices that it was turned on or off. */
const LOOK_MS = 2_000;

async function keepAsking(name: Schedule): Promise<void> {
  const { mode, run, minutes } = SCHEDULES[name];
  const turnNow = () => scheduleTurn(personalPaths(process.env.WMA_HOME!), name);
  const log = (s: string) => process.stdout.write(`${new Date().toISOString()} ${s}\n`);
  let child: ChildProcess | null = null;
  let ending = false;
  let wake = () => {};
  const end = () => {
    ending = true;
    child?.kill('SIGTERM');
    wake();
  };
  process.on('SIGTERM', end);
  process.on('SIGINT', end);
  const sleep = (ms: number) =>
    new Promise<void>((r) => {
      const t = setTimeout(r, ms);
      wake = () => (clearTimeout(t), r());
    });
  let turn: string | null | undefined;
  let before = '';
  let next = 0;
  while (!ending) {
    const now = turnNow();
    if (now !== turn) {
      turn = now;
      before = '';
      next = 0;
      log(`the schedule for ${name} is ${turn ? 'on' : 'off'}`);
    }
    if (!turn || Date.now() < next) {
      await sleep(LOOK_MS);
      continue;
    }
    let said = '';
    const status = await new Promise<number>((done) => {
      const c = spawn(process.execPath, ['--import', 'tsx', ...run], {
        cwd: resolve(import.meta.dirname, '../..'),
        env: { ...process.env, WMA_MODE: mode, [TURN_ENV]: `${name}:${turn}` },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = c;
      // Turned off while it works: it ends as it does for `stop`, before its next step.
      const look = setInterval(() => turnNow() === turn || c.kill('SIGTERM'), LOOK_MS);
      const over = (n: number) => (clearInterval(look), done(n));
      for (const s of [c.stdout, c.stderr]) s.on('data', (d) => (said += d));
      c.on('error', () => over(1));
      c.on('close', (n) => over(n ?? 1));
    });
    child = null;
    // "nothing is due", 96 times a day, would hide the lines that matter.
    if (said !== before) log(said.trim());
    before = said;
    next = Date.now() + (status === 0 ? untilNext(Date.now(), minutes) : AGAIN_MS);
  }
}

if (process.argv[1] && /personal[/\\]schedule\.ts$/.test(process.argv[1])) {
  const name = process.argv[2] ?? '';
  if (!Object.hasOwn(SCHEDULES, name)) {
    process.stderr.write(`schedule: ${Object.keys(SCHEDULES).join(', ')}\n`);
    process.exitCode = 2;
  } else await keepAsking(name as Schedule);
}
