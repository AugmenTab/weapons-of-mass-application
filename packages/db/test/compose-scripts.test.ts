import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** The shell scripts around the stack, with commands that only pretend to be Docker or systemd. */
const ROOT = resolve(import.meta.dirname, '../../..');
let dir: string;
let bin: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'woma-scripts-'));
  bin = join(dir, 'bin');
  mkdirSync(bin);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const script = (file: string, body: string) => {
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
};
const pretend = (name: string, body: string) => script(join(bin, name), body);
const run = (cmd: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: join(dir, 'home'), ...env },
  });
  return { code: r.status, said: r.stdout + r.stderr };
};

describe('tests/compose/run.sh', () => {
  const GOOD = 'source ./lib.sh\ncheck one 1 1\nfinished';
  const gate = (parts: Record<string, string>) => {
    const at = join(dir, 'tests', 'compose');
    mkdirSync(at, { recursive: true });
    for (const f of ['run.sh', 'lib.sh']) copyFileSync(join(ROOT, 'tests/compose', f), join(at, f));
    for (const [n, body] of Object.entries(parts)) script(join(at, `${n}.sh`), body);
    // Nothing is there, and what is asked for works.
    pretend('docker', '[[ "$1 $2" == "image inspect" ]] && exit 1\nexit 0');
    return run(join(at, 'run.sh'), Object.keys(parts), { WOMA_CT_LOGS: join(dir, 'logs') });
  };
  it('passes when every part got to its end', () => {
    const r = gate({ basic: GOOD, crash: GOOD });
    expect([r.code, r.said]).toEqual([0, expect.stringContaining('2 passed, 0 failed, 2 parts')]);
  });
  it.each([
    ['ends early with an error', 'source ./lib.sh\ncheck one 1 1\nexit 42', 'exit 42'],
    ['ends early without one', 'source ./lib.sh\ncheck one 1 1\nexit 0', 'exit 1'],
    ['ends early and says nothing', 'exit 42', 'exit 42'],
    ['is killed', 'source ./lib.sh\ncheck one 1 1\nkill -KILL $$', 'exit 137'],
    ['is asked to end', 'source ./lib.sh\ncheck one 1 1\nkill -TERM $$', 'exit 143'],
    ['trips over a name that is not set', 'source ./lib.sh\ncheck one 1 1\necho $nope', 'exit 1'],
    ['checks nothing', 'source ./lib.sh\nfinished', 'exit 1'],
    ['is empty', '', 'exit 0'],
    ['has a check that fails', 'source ./lib.sh\ncheck one 1 1\ncheck two 1 2\nfinished', 'exit 1'],
  ])('fails when a part %s, though the others pass', (_, body, how) => {
    const r = gate({ basic: GOOD, crash: body, upgrade: GOOD });
    expect([r.code, r.said]).toEqual([1, expect.stringContaining(`NOT PASSED: crash (${how}`)]);
  });
  it('fails for a part that does not exist', () => {
    gate({ basic: GOOD });
    const r = run(join(dir, 'tests/compose/run.sh'), ['basic', 'nope'], {
      WOMA_CT_LOGS: join(dir, 'logs'),
    });
    expect([r.code, r.said]).toEqual([1, expect.stringContaining('NOT PASSED: nope (exit 127')]);
  });
  it('removes only a project that it made', () => {
    const at = join(dir, 'tests', 'compose');
    gate({ basic: GOOD });
    script(join(at, 'crash.sh'), 'source ./lib.sh\nclaim crash 1\nfinished');
    pretend(
      'docker',
      `[[ "$1 $2" == "image inspect" ]] && exit 1
echo "$*" >>'${dir}/asked'
[[ "$1 $2" == "volume ls" ]] && echo there; exit 0`,
    );
    const r = run(join(at, 'run.sh'), ['crash'], { WOMA_CT_LOGS: join(dir, 'logs') });
    expect([r.code, r.said]).toEqual([1, expect.stringContaining('is there already')]);
    expect(readFileSync(join(dir, 'asked'), 'utf8')).not.toMatch(/ down | tag |volume rm/);
  });
});

describe('tests/compose/guard.sh', () => {
  /** Volumes as files: the name, and in it the labels. Creating one that is there changes nothing. */
  const guard = (there: string[], hidden = false) => {
    const vols = join(dir, 'vols');
    mkdirSync(vols);
    for (const v of there) writeFileSync(join(vols, v), 'before');
    pretend(
      'docker',
      `cd '${vols}'; echo "$*" >>'${dir}/asked'
case "$1 $2" in
  'volume ls') f=\${*: -1}; ${hidden ? ':' : '[[ $f == name=* ]] && ls | grep -E "${f#name=}"'}; exit 0;;
  'volume create') f=\${*: -1}; [[ -e $f ]] || echo "$*" >"$f"; echo "$f";;
  'volume inspect') f=\${*: -1}; [[ -e $f ]] || exit 1; sed -nE 's/.*woma.guard=([0-9a-f]+).*/\\1/p' "$f";;
  'volume rm') rm "$3";;
esac`,
    );
    const r = run(join(ROOT, 'tests/compose/guard.sh'), [], {
      WOMA_CT_RUN: 'fixed',
      WOMA_CT_BASE: '0',
      WOMA_CT_IMAGE: 'none',
      WOMA_CT_LOGS: dir,
      WOMA_CT_INNER: '1',
    });
    return { ...r, asked: readFileSync(join(dir, 'asked'), 'utf8'), vols };
  };
  const OURS = 'woma-ct-fixed-g1-basic_files';
  it.each([
    ['that it sees', false],
    ['that appears between its look and its own', true],
  ])('neither writes to nor removes a volume %s', (_, hidden) => {
    const r = guard([OURS], hidden);
    expect([r.code, r.said]).toEqual([1, expect.stringContaining(`${OURS} is there already`)]);
    expect(r.asked).not.toMatch(/^run |volume rm/m);
    expect(readFileSync(join(r.vols, OURS), 'utf8')).toBe('before');
  });
  it('removes the ones it made', () => {
    const r = guard([]);
    expect(r.asked).toContain(`volume rm ${OURS}`);
    expect(readdirSync(r.vols)).toEqual([]);
  });
});

describe('deploy/personal/save.sh', () => {
  const save = (...a: string[]) => {
    const r = spawnSync('sh', ['-c', 'umask 022; exec "$0" "$@"', SAVE, ...a], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    return { code: r.status, said: r.stdout + r.stderr };
  };
  const SAVE = join(ROOT, 'deploy/personal/save.sh');
  const file = () => join(dir, 'out', 'woma.key');
  beforeEach(() => mkdirSync(join(dir, 'out')));
  it('makes a file that is private from its first byte', () => {
    // What Docker would see while it writes.
    pretend('docker', `stat -c %a '${dir}'/out/.woma.key.* >'${dir}/mode'; echo "$*"`);
    expect(save(file(), 'key').code).toBe(0);
    expect(readFileSync(join(dir, 'mode'), 'utf8').trim()).toBe('600');
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readFileSync(file(), 'utf8')).toBe('compose run --rm -T admin key\n');
  });
  it.each([
    ['fails half way', 'echo half; exit 1'],
    ['says nothing', 'exit 0'],
  ])('keeps the file from before when Docker %s', (_, body) => {
    writeFileSync(file(), 'good');
    pretend('docker', body);
    expect(save(file(), 'key').code).toBe(1);
    expect([readFileSync(file(), 'utf8'), readdirSync(join(dir, 'out'))]).toEqual([
      'good',
      ['woma.key'],
    ]);
  });
  it('refuses a folder, one that is not there, the repository, and other commands', () => {
    pretend('docker', 'echo x');
    symlinkSync(ROOT, join(dir, 'out', 'link'));
    for (const a of [
      [join(dir, 'out'), 'key'],
      [join(dir, 'nope', 'f'), 'key'],
      [join(ROOT, 'deploy', 'f'), 'key'],
      [join(dir, 'out', 'link', 'f'), 'key'],
      [file(), 'secret'],
      [],
    ])
      expect([a, save(...a).code]).toEqual([a, 1]);
    expect(readdirSync(join(dir, 'out'))).toEqual(['link']);
  });
});

describe('deploy/personal/find-older.sh', () => {
  const find = (env: Record<string, string> = {}) =>
    run(join(ROOT, 'deploy/personal/find-older.sh'), [], env);
  /** Answers like systemctl --user show. */
  const systemd = (active: string, file: string, units = '') =>
    pretend(
      'systemctl',
      `case "$*" in *list-units*) printf '%s' '${units}';; *) printf 'LoadState=loaded\\nActiveState=${active}\\nUnitFileState=${file}\\n';; esac`,
    );
  const timer = (config: string, enabled: boolean) => {
    const units = join(config, 'systemd', 'user');
    mkdirSync(join(units, 'timers.target.wants'), { recursive: true });
    writeFileSync(join(units, 'woma-discover.timer'), '');
    if (enabled)
      symlinkSync('../woma-discover.timer', join(units, 'timers.target.wants/woma-discover.timer'));
  };
  beforeEach(() => {
    mkdirSync(join(dir, 'home'));
    pretend('docker', 'exit 0');
    pretend('ss', 'exit 0');
    systemd('inactive', 'disabled');
  });
  it('finds nothing on a machine that has nothing', () => {
    const r = find();
    expect([r.code, r.said.trim()]).toEqual([0, 'nothing from before was found']);
  });
  it.each(['XDG', 'HOME'])('finds the timer, the key and the data under %s', (where) => {
    const xdg = where === 'XDG';
    const config = xdg ? join(dir, 'my config') : join(dir, 'home', '.config');
    const data = xdg ? join(dir, 'data') : join(dir, 'home', '.local', 'share');
    timer(config, true);
    mkdirSync(join(config, 'woma'));
    writeFileSync(join(config, 'woma', 'backup.key'), '');
    mkdirSync(join(data, 'woma'), { recursive: true });
    systemd('active', 'enabled');
    const r = find(xdg ? { XDG_CONFIG_HOME: config, XDG_DATA_HOME: data } : {});
    expect(r.code).toBe(0);
    expect(r.said).toContain(`woma-discover.timer (RUNNING NOW, starts by itself)`);
    expect(r.said).toContain(join(config, 'woma', 'backup.key'));
    expect(r.said).toContain(join(data, 'woma'));
  });
  it.each([
    ['active', 'disabled', 'RUNNING NOW, does not start by itself'],
    ['inactive', 'enabled', 'not running now, starts by itself'],
    ['inactive', 'disabled', 'not running now, does not start by itself'],
  ])('tells %s from %s', (active, file, said) => {
    timer(join(dir, 'home', '.config'), false);
    systemd(active, file);
    expect(find().said).toContain(`(${said})`);
  });
  it('finds a timer that runs though its file is gone', () => {
    systemd('active', '', 'woma-discover.timer loaded active waiting WoMA');
    expect(find().said).toMatch(/systemd unit: +woma-discover\.timer \(RUNNING NOW/);
  });
  it('does not guess when systemd says nothing', () => {
    timer(join(dir, 'home', '.config'), true);
    pretend('systemctl', 'exit 1');
    const r = find();
    expect(r.code).toBe(2);
    expect(r.said).toMatch(/UNKNOWN, systemd did not answer[^]*a link says[^]*INCOMPLETE/);
  });
  it.each(['docker', 'systemctl', 'ss'])('never says nothing was found without %s', (gone) => {
    pretend(gone, 'exit 1');
    const r = find();
    expect(r.code).toBe(2);
    expect(r.said).toMatch(/NOT CHECKED[^]*INCOMPLETE/);
    expect(r.said).not.toContain('nothing from before was found');
  });
});

it('has only scripts that the shell can read', () => {
  for (const d of ['tests/compose', 'deploy/personal'])
    for (const f of readdirSync(join(ROOT, d)).filter((n) => n.endsWith('.sh')))
      execFileSync('bash', ['-n', join(ROOT, d, f)]);
});
