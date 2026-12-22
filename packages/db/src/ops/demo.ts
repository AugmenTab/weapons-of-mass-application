/**
 * pnpm personal:demo — the walkthrough, automated.
 *
 * Starts a disposable instance (its own compose project, prefix woma-demo-, ports and owner
 * secret) under a new temporary root, drives the walkthrough in a browser with synthetic data
 * only, and writes a page of captioned screenshots plus the exported files. Nothing reuses your
 * personal instance, and the egress guard fails the run on any request that leaves the machine.
 *
 *   pnpm personal:demo                  run, write the walkthrough, remove the instance
 *   pnpm personal:demo --keep           leave the instance running to look around in yourself
 *   pnpm personal:demo --clean <root>   stop and delete an instance left by --keep
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { up } from './cli';
import { compose, stopApi, WEB_DIR } from './instance';
import { personalPaths, readPersonalConfig } from './paths';

const PREFIX = 'woma-demo-';
const MARKER = '.woma-demo';

interface Step {
  n: number;
  title: string;
  caption: string;
  shot: string;
  files: string[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(steps: Step[], ok: boolean): string {
  const items = steps
    .map(
      (s) => `<section id="s${s.n}">
  <h2>${s.n}. ${esc(s.title)}</h2>
  <p>${esc(s.caption)}</p>
  ${s.files.length ? `<p class="files">Saved: ${s.files.map((f) => `<a href="${esc(f)}">${esc(f.replace(/^files\//, ''))}</a>`).join(' · ')}</p>` : ''}
  <a href="${esc(s.shot)}"><img src="${esc(s.shot)}" alt="${esc(s.title)}" loading="lazy"></a>
</section>`,
    )
    .join('\n');
  const toc = steps.map((s) => `<li><a href="#s${s.n}">${esc(s.title)}</a></li>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>WoMA walkthrough</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#1d1d1f;background:#fafaf8}
h1{margin-bottom:.25rem}.status{font-weight:600;color:${ok ? '#1a6b35' : '#a3261b'}}
section{margin:3rem 0;padding-top:1rem;border-top:1px solid #ddd}img{max-width:100%;border:1px solid #ccc;border-radius:6px}
.files a{font-family:ui-monospace,monospace;font-size:.9em}ol{columns:2}
</style></head><body>
<h1>WoMA walkthrough</h1>
<p class="status">${ok ? `All ${steps.length} steps completed` : `Stopped after step ${steps.length}: see the run output`}, with synthetic data on a disposable local instance, and no request left the machine.</p>
<ol>${toc}</ol>
${items}
</body></html>
`;
}

function removeInstance(home: string): void {
  const p = personalPaths(home);
  const cfg = readPersonalConfig(p);
  if (!cfg || !cfg.WMA_COMPOSE_PROJECT.startsWith(PREFIX)) return;
  compose(p, cfg, ['down', '-v']);
}

async function clean(root: string): Promise<number> {
  const home = join(root, 'instance');
  if (!existsSync(join(root, MARKER))) {
    process.stderr.write(`${root} is not a walkthrough instance; nothing removed\n`);
    return 1;
  }
  await stopApi(personalPaths(home));
  removeInstance(home);
  rmSync(home, { recursive: true, force: true });
  rmSync(join(root, MARKER), { force: true });
  process.stdout.write(`removed the walkthrough instance; the walkthrough in ${root} is kept\n`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const args = argv.filter((a) => a !== '--');
  if (args[0] === '--clean') {
    if (!args[1]) throw new Error('usage: pnpm personal:demo --clean <root>');
    return clean(resolve(args[1]));
  }
  const keep = args.includes('--keep');
  const root = mkdtempSync(join(tmpdir(), 'woma-demo-'));
  const home = join(root, 'instance');
  const out = join(root, 'walkthrough');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(root, MARKER), '');
  process.env.WMA_PROJECT_PREFIX = PREFIX;
  process.env.WMA_PG_PORT_START = '55600';
  process.env.WMA_API_PORT_START = '45270';

  let ok = false;
  let url = '';
  try {
    const a = await up(home);
    url = a.url;
    const r = spawnSync(
      join(WEB_DIR, 'node_modules', '.bin', 'playwright'),
      ['test', '-c', 'playwright.demo.config.ts'],
      {
        cwd: WEB_DIR,
        stdio: 'inherit',
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          WMA_E2E_BASE_URL: a.url,
          WMA_E2E_SECRET_FILE: a.secretFile,
          WMA_DEMO_OUT: out,
          ...(process.env.PLAYWRIGHT_BROWSERS_PATH
            ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH }
            : {}),
        },
      },
    );
    ok = r.status === 0 && existsSync(join(out, 'steps.done.json'));
  } finally {
    const stepsFile = join(out, 'steps.json');
    const steps: Step[] = existsSync(stepsFile) ? JSON.parse(readFileSync(stepsFile, 'utf8')) : [];
    writeFileSync(join(out, 'index.html'), page(steps, ok));
    rmSync(join(out, 'steps.done.json'), { force: true });
    if (keep && url) {
      process.stdout.write(
        `\nThe instance is still running at ${url}\n` +
          `Sign in with the owner secret in ${personalPaths(home).ownerSecretFile}\n` +
          `Remove it when done: pnpm personal:demo --clean ${root}\n`,
      );
    } else {
      await stopApi(personalPaths(home)).catch(() => false);
      removeInstance(home);
      rmSync(home, { recursive: true, force: true });
      rmSync(join(root, MARKER), { force: true });
    }
  }
  process.stdout.write(
    `\n${ok ? 'Walkthrough complete' : 'Walkthrough FAILED'}: open ${join(out, 'index.html')}\n`,
  );
  return ok ? 0 : 1;
}

if (process.argv[1] && /demo\.ts$/.test(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
