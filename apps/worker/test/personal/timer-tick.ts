import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { personalPaths } from '@wma/db/ops';
import { units } from '../../src/personal/timer';
import { MOVE, openEndpoint, parts } from './endpoint';
import { LICENCE, MIXED_SETTINGS, NEW_QUESTION, NOT_ALLOWED, PERSON_ONLY } from './mixed';

/**
 * What the timer does once, against a throwaway instance: the commands of the unit file as it would
 * be installed, one after the other. Only the network under them is made up. systemd is not used.
 * WMA_HOME=<instance> tsx test/personal/timer-tick.ts <folder> <category>
 */
const [folder, category] = process.argv.slice(2);
const home = process.env.WMA_HOME!;
const worker = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(folder!, 'tick-'));
const end = await openEndpoint(dir);
const asking = (question: string, name: string) =>
  MOVE.replace('Are you open to relocation?', question).replaceAll('"move"', `"${name}"`);
end.page = (path) => ({
  fields: path.endsWith(NEW_QUESTION)
    ? MOVE + asking('Do you hold a clearance?', 'clearance')
    : path.endsWith(NOT_ALLOWED)
      ? MOVE + asking(LICENCE, 'licence')
      : path.endsWith(PERSON_ONLY)
        ? `${MOVE}<div class="captcha"></div>`
        : MOVE,
  script: '',
  after: '',
});
const settings = join(personalPaths(home).configDir, 'discovery.json');
if (!existsSync(settings))
  writeFileSync(settings, JSON.stringify(MIXED_SETTINGS(category!)), { mode: 0o600 });

const unit = units({ worker, node: process.execPath, home })['woma-discover.service']!;
const env = Object.fromEntries(
  [...unit.matchAll(/^Environment=(\w+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]),
);
const asked = join(dir, 'asked.txt');
writeFileSync(asked, '');
const commands: { command: string; status: number; said: string[] }[] = [];
for (const [, line] of unit.matchAll(/^ExecStart=(.*)$/gm)) {
  const [file, ...args] = line!.split(' ');
  const p = spawn(file!, args, {
    cwd: worker,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...env,
      NODE_OPTIONS: `--import tsx --import ${join(import.meta.dirname, 'synthetic-net.ts')}`,
      TICK_PORT: String(end.port),
      TICK_KEY: end.way.key,
      TICK_ASKED: asked,
    },
  });
  let out = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (out += d));
  const status = await new Promise<number>((r) => p.on('close', (c) => r(c ?? 1)));
  commands.push({
    command: args.slice(args.indexOf('tsx') + 1).join(' '),
    status,
    // Node's own notice about how the TypeScript loader is loaded is not what a command says.
    said: out
      .trim()
      .split('\n')
      .filter((l) => !/DeprecationWarning|--trace-deprecation/.test(l)),
  });
  if (status !== 0) break;
}
const got = await Promise.all(
  end.posts().map(async (g) => ({
    to: g.host + g.path,
    fields: Object.fromEntries(
      [...(await parts(g))].map(([k, v]) => [
        k,
        typeof v === 'string' ? v : `${v.name}, ${v.size}`,
      ]),
    ),
  })),
);
end.close();
process.stdout.write(
  JSON.stringify({
    commands,
    got,
    forms_opened: end.got.filter((g) => g.method === 'GET' && g.path.endsWith('/apply')).length,
    asked: readFileSync(asked, 'utf8').trim().split('\n').filter(Boolean),
  }),
);
