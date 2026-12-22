/**
 * Personal instance operations: pnpm personal:<command>.
 *
 *   up             preflight, settings once, Postgres, migrate, owner, web build, API
 *   status         sanitized mode, listeners, readiness, database and storage checks
 *   down           stop this instance only (API, then Postgres); data is kept
 *   backup         encrypted snapshot of database and files (--out DIR, --verify ARCHIVE)
 *   restore        ARCHIVE --target DIR: verify, then restore into a new isolated instance
 *   rotate-secret  new owner secret; ends every session
 *   reconcile-files  check stored evidence against its hashes; lists unreferenced files (deletes nothing)
 *
 * WMA_HOME selects the storage root (default ~/.local/share/woma). Secrets are never printed;
 * paths under the home directory are shown as ~/…
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createDb } from '../client';
import { reconcileEvidence } from '../ledger/evidence';
import { runMigrations } from '../migrate';
import {
  BackupError,
  createBackup,
  defaultKeyFile,
  openArchive,
  backupRunRecords,
  recoverBackup,
  restoreBackup,
  type PendingCleanup,
  type RecoveryResult,
} from './backup';
import { QuiesceError } from './quiesce';
import { execSync } from './exec';
import {
  ensureLayout,
  ensureWebBuild,
  health,
  initConfig,
  loadInstance,
  OpsError,
  postgresBindings,
  postgresContainer,
  preflight,
  psqlOwner,
  runningApiPid,
  startApi,
  startPostgres,
  stopApi,
  stopPostgres,
  writePrivateFile,
} from './instance';
import { appUrl, defaultPersonalHome, displayPath, ownerUrl, personalPaths } from './paths';
import {
  hashOwnerSecret,
  newOwnerSecret,
  provisionLocalOwner,
  rotateOwnerSecret,
} from './provision';
import { stopFlagPresent } from './stop';

const out = (s = '') => process.stdout.write(s + '\n');

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function up(home: string): Promise<{ url: string; secretFile: string }> {
  preflight();
  const paths = personalPaths(home);
  if (stopFlagPresent({ ...process.env, WMA_HOME: paths.home })) {
    throw new OpsError(
      `the stop flag ${displayPath(paths.stopFile)} is present. Remove it deliberately to start the instance.`,
    );
  }
  const { cfg, created } = await initConfig(paths);
  ensureLayout(paths);
  out(`${created ? 'created' : 'using'} settings ${displayPath(paths.configFile)} (owner-only)`);
  await startPostgres(paths, cfg);
  out(`postgres ready on 127.0.0.1:${cfg.WMA_PG_PORT} (project ${cfg.WMA_COMPOSE_PROJECT})`);
  await runMigrations({ url: ownerUrl(cfg), appPassword: cfg.WMA_APP_DB_PASSWORD });
  out('migrations applied');
  // An interrupted backup leaves writes paused and plain text in its staging folder: undo it,
  // unless a backup is running right now (it then cleans up after itself).
  try {
    reportRecovery(await recoverBackup(paths, cfg, { lockWaitMs: 0 }));
  } catch (e) {
    if (!(e instanceof QuiesceError)) throw e;
    out('a backup is running; writes resume when it finishes');
  }
  let secretHash: string;
  if (existsSync(paths.ownerSecretFile)) {
    secretHash = hashOwnerSecret(readFileSync(paths.ownerSecretFile, 'utf8').trim());
  } else {
    const owners = Number(psqlOwner(paths, cfg, 'select count(*) from local_installation')[0]);
    if (owners > 0) {
      throw new OpsError(
        `the owner secret file ${displayPath(paths.ownerSecretFile)} is missing. Run pnpm personal:rotate-secret to issue a new one.`,
      );
    }
    const secret = newOwnerSecret();
    writePrivateFile(paths.ownerSecretFile, secret + '\n');
    secretHash = hashOwnerSecret(secret);
  }
  const owner = await provisionLocalOwner(ownerUrl(cfg), {
    secretHash,
    timezone: cfg.WMA_TIMEZONE,
  });
  out(owner.created ? 'owner provisioned' : 'owner present');
  ensureWebBuild();
  const pid = await startApi(paths, cfg);
  const url = `http://127.0.0.1:${cfg.WMA_API_PORT}`;
  out(`api ready (pid ${pid}), Record mode`);
  out('');
  out(`Open ${url}`);
  out(`Sign in with the secret in ${displayPath(paths.ownerSecretFile)} (never printed).`);
  return { url, secretFile: paths.ownerSecretFile };
}

function reportRecovery(r: RecoveryResult): void {
  if (!r.recovered) return;
  out('recovered an interrupted backup:');
  if (r.flagLowered) out('  lowered its maintenance flag; writes resume');
  for (const s of r.stagingRemoved)
    out(`  removed its unencrypted staging folder ${displayPath(s)}`);
  reportPending(r.pending);
}

function reportPending(pending: PendingCleanup[]): void {
  for (const p of pending) {
    out(`  NOT YET REMOVED: unencrypted staging folder ${displayPath(p.staging)}: ${p.reason}.`);
  }
  if (pending.length) {
    out('  Reconnect or fix that folder, then run pnpm personal:backup --recover (also retried on');
    out('  every backup and start). Its record is kept until the folder is verifiably gone.');
  }
}

function listeners(ports: string[]): string[] {
  const r = execSync('ss', ['-ltnH']);
  if (r.code !== 0) return [];
  return r.stdout
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[3])
    .filter((a): a is string => !!a && ports.some((p) => a.endsWith(`:${p}`)));
}

export async function status(home: string): Promise<{ ok: boolean; lines: string[] }> {
  const { paths, cfg } = loadInstance(home);
  const lines: string[] = [];
  let ok = true;
  const h = await health(cfg.WMA_API_PORT);
  const pid = runningApiPid(paths);
  lines.push(`instance        ${displayPath(paths.home)}`);
  lines.push(`mode            ${h?.mode ?? 'unknown (API not answering)'}`);
  lines.push(
    `api             ${h ? `ready on 127.0.0.1:${cfg.WMA_API_PORT}` : 'not running'}${pid ? ` (pid ${pid})` : ''}`,
  );
  const c = postgresContainer(paths, cfg);
  const binds = c ? postgresBindings(c) : [];
  let db = 'not running';
  if (c) {
    try {
      psqlOwner(paths, cfg, 'select 1');
      db = `ready, bound ${binds.map((b) => `${b.hostIp}:${b.hostPort}`).join(', ')}`;
    } catch {
      db = 'container up, not ready';
    }
  }
  lines.push(`database        ${db}`);
  const mode = existsSync(paths.filesDir)
    ? (statSync(paths.filesDir).mode & 0o777).toString(8)
    : null;
  lines.push(
    `storage         ${displayPath(paths.filesDir)} ${mode ? `(mode ${mode})` : '(missing)'}`,
  );
  lines.push(`stop flag       ${existsSync(paths.stopFile) ? 'present' : 'absent'}`);
  lines.push(
    `backup flag     ${existsSync(paths.maintenanceFile) ? 'present (writes paused)' : 'absent'}`,
  );
  const runs = backupRunRecords(paths);
  if (runs > 0) {
    lines.push(
      `backup runs     ${runs} in progress or awaiting cleanup: if no backup is running, run pnpm personal:backup --recover`,
    );
  }
  const ls = listeners([cfg.WMA_API_PORT, cfg.WMA_PG_PORT]);
  const nonLoop = ls.filter((a) => !a.startsWith('127.0.0.1:') && !a.startsWith('[::1]:'));
  lines.push(
    `listeners       ${ls.length ? ls.join(', ') : 'none'}${nonLoop.length ? '  WARNING: non-loopback' : ''}`,
  );
  lines.push(
    'inactive        worker, schedules, job boards, submission, email, calendar, models, client/payment actions',
  );
  if (!h || !c || nonLoop.length || binds.some((b) => b.hostIp !== '127.0.0.1')) ok = false;
  if (h && h.mode !== 'record') ok = false;
  return { ok, lines };
}

export async function down(home: string): Promise<void> {
  const { paths, cfg } = loadInstance(home);
  const stopped = await stopApi(paths);
  out(stopped ? 'api stopped' : 'api was not running');
  stopPostgres(paths, cfg);
  out('postgres stopped (data kept)');
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv.filter((a) => a !== '--');
  const home = defaultPersonalHome();
  try {
    switch (cmd) {
      case 'up':
        await up(home);
        return 0;
      case 'status': {
        const s = await status(home);
        s.lines.forEach((l) => out(l));
        return s.ok ? 0 : 1;
      }
      case 'down':
        await down(home);
        return 0;
      case 'backup': {
        const keyFile = arg(rest, '--key-file') ?? defaultKeyFile();
        const verify = arg(rest, '--verify');
        if (verify) {
          const o = await openArchive(verify, keyFile);
          o.cleanup();
          out(
            `archive verified: ${o.manifest.components.length} components, schema ${o.manifest.schema.latest_tag}`,
          );
          return 0;
        }
        const { paths, cfg } = loadInstance(home);
        if (rest.includes('--recover')) {
          const rec = await recoverBackup(paths, cfg, { lockWaitMs: 0 }).catch((e: unknown) => {
            if (e instanceof QuiesceError)
              throw new OpsError('a backup is running; nothing to recover');
            throw e;
          });
          if (rec.recovered) reportRecovery(rec);
          if (rec.pending.length) return 1;
          else out('no interrupted backup found');
          return 0;
        }
        const r = await createBackup(paths, cfg, { keyFile, outDir: arg(rest, '--out') });
        if (r.recovered) reportRecovery(r.recovered);
        if (r.keyCreated) {
          out(
            `created backup key ${displayPath(keyFile)} (owner-only). Store a copy away from this machine;`,
          );
          out('without it the archive cannot be decrypted.');
        }
        out(`backup ${displayPath(r.archive)}`);
        out(`  ${r.bytes} bytes, sha256 ${r.sha256}`);
        out(`  ${r.manifest.components.length} components, schema ${r.manifest.schema.latest_tag}`);
        const own = r.pendingCleanup.filter((p) => !r.recovered?.pending.includes(p));
        if (own.length) {
          out('the backup succeeded, but its staging folder could not be cleaned up:');
          reportPending(own);
        }
        return 0;
      }
      case 'restore': {
        const archive = rest.find(
          (a) =>
            !a.startsWith('--') && a !== arg(rest, '--target') && a !== arg(rest, '--key-file'),
        );
        const target = arg(rest, '--target');
        if (!archive || !target) {
          out('usage: pnpm personal:restore ARCHIVE --target NEW_DIR [--key-file FILE]');
          return 2;
        }
        const r = await restoreBackup(archive, target, {
          keyFile: arg(rest, '--key-file') ?? defaultKeyFile(),
          currentHome: home,
        });
        out(
          `restored into ${displayPath(r.home)} (${r.manifest.components.length} components verified)`,
        );
        out(
          `  owners ${r.counts.local_installation}, sessions ${r.counts.sessions} (live sessions are not restored)`,
        );
        out(`  a new owner secret is in ${displayPath(personalPaths(r.home).ownerSecretFile)}`);
        out(`Start it with: WMA_HOME=${displayPath(r.home)} pnpm personal:up`);
        return 0;
      }
      case 'rotate-secret': {
        const { paths, cfg } = loadInstance(home);
        await startPostgres(paths, cfg);
        const secret = newOwnerSecret();
        await rotateOwnerSecret(ownerUrl(cfg), hashOwnerSecret(secret));
        writePrivateFile(paths.ownerSecretFile, secret + '\n');
        out(
          `new owner secret written to ${displayPath(paths.ownerSecretFile)}; every session ended`,
        );
        return 0;
      }
      case 'reconcile-files': {
        const { paths, cfg } = loadInstance(home);
        await startPostgres(paths, cfg);
        const db = createDb(appUrl(cfg));
        try {
          const owner = await db.localOwner();
          if (!owner) throw new OpsError('no owner is provisioned yet; run pnpm personal:up first');
          const r = await reconcileEvidence(
            db.forTenant(owner.tenantId),
            owner.userId,
            paths.filesDir,
            {
              now: () => new Date(),
            },
          );
          out(`checked ${r.checked} stored files: ${r.available} available`);
          out(`  missing ${r.missing.length}, damaged ${r.damaged.length}`);
          out(
            `  unreferenced files ${r.unreferenced_files.length}, unreferenced blobs ${r.unreferenced_blobs.length}, staging leftovers ${r.staging_leftovers}`,
          );
          out('nothing was deleted');
          return r.missing.length || r.damaged.length ? 1 : 0;
        } finally {
          await db.close();
        }
      }
      default:
        out('usage: pnpm personal:<up|status|down|backup|restore|rotate-secret|reconcile-files>');
        return 2;
    }
  } catch (e) {
    if (e instanceof OpsError || e instanceof BackupError) {
      process.stderr.write(`personal:${cmd}: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

if (process.argv[1] && /ops[/\\]cli\.ts$/.test(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
