import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { runMigrations } from '../migrate';
import { LOOPBACK_HOSTS, TEST_DB_NAME_RE } from './test-target';

export interface ScratchDatabase {
  name: string;
  ownerUrl: string;
  appUrl: string;
  drop(): Promise<void>;
}

/**
 * A freshly migrated, uniquely named database next to the integration-test database, for tests
 * that need an empty installation (singleton owner, restore targets). Refuses anything but an
 * approved loopback test target; only ever drops the database it created.
 */
export async function createScratchDatabase(
  testOwnerUrl: string,
  opts: { migrate?: boolean; appPassword?: string } = {},
): Promise<ScratchDatabase> {
  const base = new URL(testOwnerUrl);
  const baseDb = decodeURIComponent(base.pathname.slice(1));
  if (!TEST_DB_NAME_RE.test(baseDb) || !LOOPBACK_HOSTS.has(base.hostname)) {
    throw new Error('scratch databases are created only beside an approved loopback test database');
  }
  const name = `wma_test_s${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: testOwnerUrl });
  await admin.connect();
  try {
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }
  const owner = new URL(testOwnerUrl);
  owner.pathname = `/${name}`;
  const app = new URL(owner.toString());
  app.username = 'wma_app';
  app.password = opts.appPassword ?? 'wma_app';
  if (opts.migrate !== false) {
    await runMigrations({ url: owner.toString(), appPassword: opts.appPassword ?? 'wma_app' });
  }
  return {
    name,
    ownerUrl: owner.toString(),
    appUrl: app.toString(),
    async drop() {
      const c = new pg.Client({ connectionString: testOwnerUrl });
      await c.connect();
      try {
        await c.query(`drop database if exists "${name}" with (force)`);
      } finally {
        await c.end();
      }
    },
  };
}
