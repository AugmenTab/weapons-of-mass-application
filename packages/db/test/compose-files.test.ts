import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What must stay true of deploy/personal, read from the files themselves. tests/compose runs them.
 */
const ROOT = resolve(import.meta.dirname, '../../..');
const at = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const compose = at('deploy/personal/compose.yaml');
/** One service or anchor, from its own line to the next one at the same depth. */
const part = (name: string) => {
  const m = new RegExp(`^( *)${name}:.*\\n(?:\\1 +.*\\n| *\\n)*`, 'm').exec(compose);
  if (!m) throw new Error(`no ${name}`);
  return m[0];
};
/** Without comments. */
const bare = (s: string) => s.replace(/^\s*#.*$/gm, '');

describe('deploy/personal', () => {
  it('brings the browser of the Playwright version that is installed', () => {
    const [, image] = /playwright:v([\d.]+)-/.exec(at('deploy/personal/Dockerfile'))!;
    const locked = [...at('pnpm-lock.yaml').matchAll(/^ {2}playwright@([\d.]+):/gm)].map(
      (m) => m[1],
    );
    expect([...new Set(locked)]).toEqual([image]);
  });
  it('fixes every outside image by its digest', () => {
    const from = [...at('deploy/personal/Dockerfile').matchAll(/^ARG \w+=(.*:.*)$/gm)].map(
      (m) => m[1],
    );
    const images = [...bare(compose).matchAll(/^\s+image: (.*)$/gm)]
      .map((m) => m[1])
      .filter((i) => i !== '${COMPOSE_PROJECT_NAME}');
    expect([from.length, images.length]).toEqual([2, 1]);
    expect(at('deploy/personal/Dockerfile')).toMatch(
      /^ARG CODEX=\d+\.\d+\.\d+\nARG CODEX_SHA512=\S{88}$/m,
    );
    for (const i of [...from, ...images]) expect(i).toMatch(/@sha256:[0-9a-f]{64}$/);
  });
  it('opens one port, on 127.0.0.1, and that is the app', () => {
    expect(bare(compose).match(/ports:.*/g)).toEqual([
      "ports: ['127.0.0.1:${WOMA_PORT:-4317}:${WOMA_PORT:-4317}']",
    ]);
    expect(part('app')).toContain('ports:');
  });
  it('keeps the password of the database owner, the key and the secret from every worker', () => {
    for (const name of ['app', 'x-discovery', 'x-applications'])
      expect(part(name)).not.toMatch(/db-owner|key:|access:|backups:|docker\.sock/);
    expect(part('x-discovery')).not.toContain('files:');
    expect(bare(compose)).not.toMatch(/docker\.sock|privileged: true|env_file/);
  });
  it('starts with the app its database, the three clocks and the idle reader, and no more', () => {
    const names = [...compose.slice(compose.indexOf('\nservices:')).matchAll(/^ {2}([\w-]+):$/gm)]
      .map((m) => m[1]!)
      .slice(0, 13);
    const always = names.filter((n) => !part(n).includes('profiles: [by-name]'));
    expect(always).toEqual([
      'setup',
      'postgres',
      'init',
      'app',
      'discovery-schedule',
      'search-schedule',
      'applications-schedule',
      'codex',
      'codex-gate',
    ]);
    // The clocks wait for the owner: see schedule.ts and tests/compose/basic.sh.
    expect(names).toHaveLength(13);
  });
  it('keeps the sign-in of Codex apart from everything else of the owner', () => {
    const service = (name: string) =>
      new RegExp(`^ {2}${name}:\\n(?: {4}.*\\n| *\\n)*`, 'm').exec(compose)![0];
    const mounts = (name: string) =>
      service(name)
        .match(/^ {6}- [\w-]+:\/.*$/gm)!
        .map((m) => m.trim());
    expect(mounts('codex')).toEqual(['- codex:/codex', '- run:/woma/run:ro']);
    expect(bare(compose).match(/- codex:\/codex/g)).toHaveLength(1);
    expect(service('codex')).toContain('networks: [reading, gate]');
    for (const name of ['evaluation', 'search-schedule'])
      expect(service(name)).toContain('<<: *evaluation');
    expect(part('x-evaluation')).toContain('networks: [db, reading]');
    expect(part('x-evaluation')).not.toMatch(/codex:\/|files:|db-owner|key:|access:/);
    expect(service('codex-gate')).toContain('networks: [gate, outside]');
    expect(service('codex-gate')).not.toMatch(/volumes:|environment:/);
    expect(compose).toMatch(/^ {2}reading: \{ internal: true \}\n {2}gate: \{ internal: true \}$/m);
    // Those that may run a model, and no other.
    expect(bare(compose).match(/WMA_MODE: read\b/g)).toHaveLength(2);
  });
  it('builds once, and lets nothing into the build that it does not name', () => {
    expect(bare(compose).match(/^\s+build:/gm)).toHaveLength(1);
    const lines = bare(at('deploy/personal/Dockerfile.dockerignore')).split('\n').filter(Boolean);
    expect(lines[0]).toBe('*');
    expect(lines.filter((l) => l.startsWith('!'))).toEqual([
      '!package.json',
      '!pnpm-lock.yaml',
      '!pnpm-workspace.yaml',
      '!tsconfig.base.json',
      '!apps',
      '!packages',
    ]);
    expect(at('.dockerignore').split('\n')).toContain('.local');
  });
  it('gives the mail folder to the copier only, and its copy to discovery only', () => {
    const alerts = at('deploy/personal/compose.alerts.yaml');
    expect(alerts).toMatch(/read_only: true/);
    expect(alerts).toMatch(/create_host_path: false/);
    const services = alerts.slice(alerts.indexOf('\nservices:'), alerts.indexOf('\nvolumes:'));
    expect(services.match(/^ {2}[\w-]+/gm)).toEqual([
      '  alerts-copy',
      '  discovery',
      '  discovery-schedule',
    ]);
    // The mail is mounted once, in the one that has no network.
    expect(bare(alerts).match(/WOMA_ALERTS:/g)).toHaveLength(1);
    // It sees stop, and of the files beside it nothing.
    expect(bare(services).match(/- run:.*/g)).toEqual(['- run:/run-state:ro']);
    expect(services).toContain('/run-state/STOP');
    expect(at('deploy/personal/Dockerfile')).toMatch(/-m 710 \/woma\/run/);
    expect(services).toMatch(/alerts-copy:\n(?: {4}.*\n)*? {4}network_mode: none\n/);
    expect(alerts).toMatch(/x-alerts: &alerts\n {2}volumes: \['alerts:\/alerts:ro'\]/);
  });
  it('lets admin run without the database, and start nothing', () => {
    expect(bare(part('admin'))).not.toContain('depends_on');
    expect(bare(part('x-admin'))).not.toContain('depends_on');
  });
  it('names in the runbook only commands that exist', () => {
    const admin = at('packages/db/src/ops/admin.ts');
    const known = [...admin.matchAll(/case '([\w-]+)':/g)].map((m) => m[1]);
    const docs = readdirSync(join(ROOT, 'docs/personal')).map((f) => at('docs/personal', f));
    const said = docs.flatMap((d) => [...d.matchAll(/(?:--rm(?: -T)? |`)admin ([a-z-]+)/g)]);
    expect(said.length).toBeGreaterThan(15);
    for (const [, c] of said) expect(known).toContain(c);
  });
});
