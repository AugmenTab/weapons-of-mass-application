/**
 * Guarded reset of the integration-test database (pnpm db:test-reset).
 *
 *   pnpm db:test-up       starts the disposable woma-test Postgres (deploy/test/compose.yaml)
 *   pnpm db:test-reset    drops, recreates and migrates wma_test inside it
 *
 * Every check in assessResetTarget runs before a destructive connection is opened. A container
 * without the disposable test labels, a personal instance, a non-loopback URL or a URL that does
 * not resolve to the container's published port is refused with exit code 2.
 */
import { resolve } from 'node:path';
import { runMigrations } from '../migrate';
import { execSync } from './exec';
import { defaultPersonalHome, personalPaths, readPersonalConfig } from './paths';
import { assessResetTarget, containerFactsFromInspect, type PersonalFacts } from './test-target';

const REPO = resolve(import.meta.dirname, '../../../..');
const COMPOSE_FILE = resolve(REPO, 'deploy/test/compose.yaml');

function usage(): string {
  return `Usage: pnpm db:test-reset [options]
  --db NAME          Test database (default wma_test; must match wma_test or wma_test_<suffix>)
  --project NAME     Compose project of the disposable test Postgres (default woma-test)
  --container NAME   Use this container instead of the project's postgres service
  --keep             Do not drop an existing database, only create if missing, then migrate
  --no-migrate       Skip applying migrations
The URL comes from TEST_DATABASE_URL (default postgres://wma:wma@127.0.0.1:55432/<db>).`;
}

function personalFacts(): PersonalFacts | null {
  try {
    const cfg = readPersonalConfig(personalPaths(defaultPersonalHome()));
    if (!cfg) return null;
    return { pgPort: Number(cfg.WMA_PG_PORT), ownerUser: cfg.WMA_PG_USER, database: cfg.WMA_PG_DB };
  } catch {
    // An unreadable personal config is ambiguous: treat the default personal identity as present.
    return { ownerUser: 'woma_owner', database: 'woma' };
  }
}

async function main(argv: string[]): Promise<number> {
  let db = 'wma_test';
  let project = 'woma-test';
  let container: string | null = null;
  let keep = false;
  let migrate = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') db = argv[++i] ?? '';
    else if (a === '--project') project = argv[++i] ?? '';
    else if (a === '--container') container = argv[++i] ?? '';
    else if (a === '--keep') keep = true;
    else if (a === '--no-migrate') migrate = false;
    else if (a === '-h' || a === '--help') {
      console.log(usage());
      return 0;
    } else if (a === '--') continue;
    else {
      console.error(`unknown option: ${a}\n${usage()}`);
      return 2;
    }
  }
  const url = process.env.TEST_DATABASE_URL ?? `postgres://wma:wma@127.0.0.1:55432/${db}`;

  if (!container) {
    const ps = execSync('docker', [
      'compose',
      '-f',
      COMPOSE_FILE,
      '-p',
      project,
      'ps',
      '-q',
      'postgres',
    ]);
    container = ps.code === 0 ? ps.stdout.trim().split('\n')[0] || null : null;
  }
  let facts = null;
  if (container) {
    const inspect = execSync('docker', ['inspect', container]);
    if (inspect.code === 0) facts = containerFactsFromInspect(JSON.parse(inspect.stdout)[0]);
  }
  const verdict = assessResetTarget({ db, url, container: facts, personal: personalFacts() });
  if (!verdict.ok) {
    console.error('refusing to reset the test database:');
    for (const r of verdict.reasons) console.error(`  - ${r}`);
    if (!facts) console.error('start the disposable test database first: pnpm db:test-up');
    return 2;
  }

  const user = decodeURIComponent(new URL(url).username) || 'wma';
  if (!/^[a-z_][a-z0-9_]*$/.test(user)) {
    console.error(
      'refusing to reset the test database: the URL role name is not a plain identifier',
    );
    return 2;
  }
  const psql = (sql: string) =>
    execSync('docker', [
      'exec',
      '-i',
      container!,
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      user,
      '-d',
      'postgres',
      '-tA',
      '-c',
      sql,
    ]);
  const exists = psql(`select 1 from pg_database where datname = '${db}'`);
  if (exists.code !== 0) {
    console.error(`could not query the test container: ${exists.stderr.trim()}`);
    return 1;
  }
  let present = exists.stdout.trim() === '1';
  if (present && !keep) {
    const drop = psql(`drop database "${db}" with (force)`);
    if (drop.code !== 0) {
      console.error(drop.stderr.trim());
      return 1;
    }
    present = false;
  }
  if (!present) {
    const create = psql(`create database "${db}" owner "${user}"`);
    if (create.code !== 0) {
      console.error(create.stderr.trim());
      return 1;
    }
    console.log(`created database ${db}`);
  }
  if (migrate) {
    await runMigrations({ url, appPassword: process.env.APP_DB_PASSWORD || 'wma_app' });
  }
  console.log(`${db} ready`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
