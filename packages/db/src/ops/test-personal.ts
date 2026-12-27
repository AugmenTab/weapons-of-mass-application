/**
 * pnpm test:personal — a fresh, synthetic end-to-end run of the personal instance.
 *
 * Everything is created under a new temporary root: two instance homes (original and restore
 * target), their own compose projects (prefix woma-pt-), ports, credentials, backup key and
 * browser state. Nothing reuses an existing server, demo login or personal instance. Evidence
 * (sanitized screenshots and a JSON summary) is kept outside the repository; the instances are
 * removed at the end, and only the disposable projects this run created are deleted.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import pg from 'pg';
import { BackupError, createBackup, openArchive, restoreBackup } from './backup';
import { down, status, up } from './cli';
import { compose, stopApi, WEB_DIR } from './instance';
import { ownerUrl, personalPaths, readPersonalConfig } from './paths';
import {
  applicationSuite,
  discoverySuite,
  evaluationSuite,
  ledgerSuite,
  profileSuite,
  reportsSuite,
  verificationSuite,
  type PersonalSuite,
} from './suites';

interface Check {
  id: string;
  name: string;
  ok: boolean;
  detail?: string;
}

const checks: Check[] = [];
const check = (id: string, name: string, ok: boolean, detail?: string) => {
  checks.push({ id, name, ok, detail });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? `  (${detail})` : ''}\n`);
};

async function expectRejects(p: Promise<unknown>, kind: string): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return e instanceof BackupError && e.kind === kind;
  }
}

/** Extra suites, in phase order; each runs on the original and on the restored instance. */
export const PERSONAL_SUITES: PersonalSuite[] = [
  ledgerSuite,
  reportsSuite,
  profileSuite,
  evaluationSuite,
  verificationSuite,
  applicationSuite,
  discoverySuite,
];

async function apiSignIn(url: string, secretFile: string): Promise<string | null> {
  const r = await fetch(`${url}/auth/local/signin`, {
    method: 'POST',
    headers: { origin: url, 'content-type': 'application/json' },
    body: JSON.stringify({ secret: readFileSync(secretFile, 'utf8').trim() }),
  });
  const c = r.headers.getSetCookie().find((x) => x.startsWith('wma_session='));
  return r.ok && c ? c.split(';')[0]! : null;
}

function playwright(home: string, url: string, secretFile: string, evidence: string): boolean {
  const bin = join(WEB_DIR, 'node_modules', '.bin', 'playwright');
  const r = spawnSync(bin, ['test', '-c', 'playwright.personal.config.ts'], {
    cwd: WEB_DIR,
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      WMA_E2E_HOME: home,
      WMA_E2E_BASE_URL: url,
      WMA_E2E_SECRET_FILE: secretFile,
      WMA_E2E_EVIDENCE: evidence,
      ...(process.env.PLAYWRIGHT_BROWSERS_PATH
        ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH }
        : {}),
    },
  });
  return r.status === 0;
}

async function main(): Promise<number> {
  const keep = process.argv.includes('--keep');
  const root = mkdtempSync(join(tmpdir(), 'woma-test-personal-'));
  const evidence = join(root, 'evidence');
  mkdirSync(evidence, { recursive: true });
  const homeA = join(root, 'home-a');
  const homeB = join(root, 'home-b');
  const keyFile = join(root, 'backup.key');
  process.env.WMA_PROJECT_PREFIX = 'woma-pt-';
  process.env.WMA_BACKUP_KEY_FILE = keyFile;
  process.env.WMA_PG_PORT_START = '55500';
  process.env.WMA_API_PORT_START = '45170';
  process.stdout.write(`test:personal root ${root}\n`);
  const created: string[] = [];

  try {
    // 00-G / 00-A: fresh start from documented commands.
    const a = await up(homeA);
    created.push(homeA);
    const pathsA = personalPaths(homeA);
    const cfgA = readPersonalConfig(pathsA)!;
    check(
      '00-A',
      'fresh start, health and owner session',
      (await apiSignIn(a.url, a.secretFile)) !== null,
    );
    const st = await status(homeA);
    writeFileSync(join(evidence, '00-status.txt'), st.lines.join('\n') + '\n');
    check('00-G', 'status reports Record mode, loopback listeners only', st.ok);

    // Browser coverage: every spec in apps/web/e2e-personal, each with an egress monitor.
    check(
      '00-A/B/D 01-A/B/D 02-A/C/E/H 03-A 06-A 07-A 08-A',
      'browser: shell, ledger entry and import, reports and exports, profile, leads, verification, discovery, applications, no egress',
      playwright(homeA, a.url, a.secretFile, evidence),
    );

    // 00-B: sentinel record and file survive two restarts; exactly one owner; secret kept.
    const owner = new pg.Client({ connectionString: ownerUrl(cfgA) });
    await owner.connect();
    const ownerRow = await owner.query('select tenant_id, user_id from local_installation');
    const { tenant_id, user_id } = ownerRow.rows[0];
    await owner.query(
      "insert into activity_log (tenant_id, user_id, actor, action, detail) values ($1, $2, 'user', 'synthetic_sentinel', '{\"sentinel\":\"woma-sentinel-00\"}')",
      [tenant_id, user_id],
    );
    await owner.end();
    writeFileSync(join(pathsA.filesDir, 'sentinel.txt'), 'woma-sentinel-00\n');
    const secretBefore = readFileSync(a.secretFile, 'utf8');
    for (let i = 0; i < 2; i++) {
      await down(homeA);
      await up(homeA);
    }
    const o2 = new pg.Client({ connectionString: ownerUrl(cfgA) });
    await o2.connect();
    const owners = Number((await o2.query('select count(*) from users')).rows[0].count);
    const sentinel = Number(
      (await o2.query("select count(*) from activity_log where action = 'synthetic_sentinel'"))
        .rows[0].count,
    );
    await o2.end();
    check(
      '00-B',
      'two restarts keep one owner, the record and file sentinels and the secret',
      owners === 1 &&
        sentinel === 1 &&
        readFileSync(join(pathsA.filesDir, 'sentinel.txt'), 'utf8') === 'woma-sentinel-00\n' &&
        readFileSync(a.secretFile, 'utf8') === secretBefore &&
        (await apiSignIn(a.url, a.secretFile)) !== null,
    );

    for (const suite of PERSONAL_SUITES) {
      await suite({
        home: homeA,
        url: a.url,
        secretFile: a.secretFile,
        evidence,
        check,
        phase: 'original',
        restart: async () => {
          await down(homeA);
          const again = await up(homeA);
          a.url = again.url;
          return again.url;
        },
      });
    }

    // 00-F: backup, invalid archive, wrong key, in-place refusal, separate restore.
    const b = await createBackup(pathsA, cfgA, { keyFile });
    check(
      '00-F',
      'encrypted backup written with checksums and schema revision',
      b.manifest.components.length >= 2,
    );
    const wrongKey = join(root, 'wrong.key');
    writeFileSync(wrongKey, Buffer.alloc(32, 1).toString('base64'), { mode: 0o600 });
    check(
      '00-F',
      'wrong key refused',
      await expectRejects(openArchive(b.archive, wrongKey), 'wrong_key'),
    );
    const tampered = join(root, 'tampered.wbk');
    const bytes = readFileSync(b.archive);
    bytes[bytes.length - 40] = bytes[bytes.length - 40]! ^ 0xff;
    writeFileSync(tampered, bytes);
    check(
      '00-F',
      'altered archive refused',
      await expectRejects(openArchive(tampered, keyFile), 'damaged'),
    );
    writeFileSync(join(root, 'junk.wbk'), 'not an archive at all, just text');
    check(
      '00-F',
      'invalid archive refused',
      await expectRejects(openArchive(join(root, 'junk.wbk'), keyFile), 'format'),
    );
    check(
      '00-F',
      'in-place restore refused',
      await expectRejects(
        restoreBackup(b.archive, homeA, { keyFile, currentHome: homeA }),
        'refused',
      ),
    );
    const r = await restoreBackup(b.archive, homeB, { keyFile, currentHome: homeA });
    created.push(homeB);
    check(
      '00-F',
      'restore into a new isolated target, no live sessions',
      r.counts.sessions === 0 && r.counts.local_installation === 1,
    );
    const restored = await up(homeB);
    const cookie = await apiSignIn(restored.url, restored.secretFile);
    const oldSecretOnRestored = await fetch(`${restored.url}/auth/local/signin`, {
      method: 'POST',
      headers: { origin: restored.url, 'content-type': 'application/json' },
      body: JSON.stringify({ secret: secretBefore.trim() }),
    });
    check(
      '00-F',
      'restored instance signs in with its new secret only, sentinels intact, original untouched',
      cookie !== null &&
        oldSecretOnRestored.status === 401 &&
        readFileSync(join(personalPaths(homeB).filesDir, 'sentinel.txt'), 'utf8') ===
          'woma-sentinel-00\n' &&
        (await apiSignIn(a.url, a.secretFile)) !== null,
    );
    for (const suite of PERSONAL_SUITES) {
      await suite({
        home: homeB,
        url: restored.url,
        secretFile: restored.secretFile,
        evidence,
        check,
        phase: 'restored',
        restart: async () => {
          await down(homeB);
          return (await up(homeB)).url;
        },
      });
    }
    await down(homeB);
    await down(homeA);
  } catch (e) {
    check('run', 'unexpected error', false, e instanceof Error ? e.message : String(e));
  } finally {
    for (const home of created) {
      const p = personalPaths(home);
      const cfg = readPersonalConfig(p);
      // Delete only what this run created: a woma-pt- project whose home lies under our root.
      if (cfg && cfg.WMA_COMPOSE_PROJECT.startsWith('woma-pt-') && home.startsWith(root + sep)) {
        await stopApi(p);
        compose(p, cfg, ['down', '-v']);
        if (!keep) rmSync(home, { recursive: true, force: true });
      }
    }
  }
  const failed = checks.filter((c) => !c.ok);
  writeFileSync(join(evidence, 'summary.json'), JSON.stringify({ checks }, null, 2));
  process.stdout.write(`\n${checks.length - failed.length}/${checks.length} checks passed\n`);
  process.stdout.write(`evidence kept in ${evidence}\n`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && /test-personal\.ts$/.test(process.argv[1])) {
  process.exitCode = await main();
}
