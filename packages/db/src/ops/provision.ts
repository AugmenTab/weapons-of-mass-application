import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

/** A high-entropy owner secret (256 bits, base64url). */
export const newOwnerSecret = (): string => randomBytes(32).toString('base64url');
export const hashOwnerSecret = (secret: string): string =>
  createHash('sha256').update(secret, 'utf8').digest('hex');

export const PERSONAL_TIMEZONE = 'America/Chicago';

export interface ProvisionResult {
  tenantId: string;
  userId: string;
  created: boolean;
}

/**
 * Creates the one local owner of a personal instance, idempotently and safely under concurrent
 * first launches (transaction-scoped advisory lock plus the singleton primary key). Runs with the
 * owner role at installation time; the application never provisions. An existing installation is
 * returned unchanged: a later secret never replaces the stored one here (see rotateOwnerSecret).
 */
export async function provisionLocalOwner(
  ownerUrl: string,
  opts: { secretHash: string; timezone?: string },
): Promise<ProvisionResult> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtextextended('wma_local_owner', 0))");
    const found = await client.query<{ tenant_id: string; user_id: string }>(
      'select tenant_id, user_id from local_installation',
    );
    if (found.rows[0]) {
      await client.query('commit');
      return { tenantId: found.rows[0].tenant_id, userId: found.rows[0].user_id, created: false };
    }
    const tenantId = randomUUID();
    const opaque = randomUUID();
    await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    await client.query('insert into tenants (id) values ($1)', [tenantId]);
    const u = await client.query<{ id: string }>(
      `insert into users (tenant_id, email, google_sub, display_name, timezone, identity_kind)
       values ($1, $2, $3, 'Owner', $4, 'local') returning id`,
      [
        tenantId,
        `${opaque}@owner.local.invalid`,
        `local:${opaque}`,
        opts.timezone ?? PERSONAL_TIMEZONE,
      ],
    );
    const userId = u.rows[0]!.id;
    await client.query(
      'insert into local_installation (tenant_id, user_id, secret_hash) values ($1, $2, $3)',
      [tenantId, userId, opts.secretHash],
    );
    await client.query('commit');
    return { tenantId, userId, created: true };
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

/**
 * Offline rotation and recovery: replaces the stored secret hash and ends every session of the
 * owner. Requires the owner database role, i.e. local access to the instance configuration.
 */
export async function rotateOwnerSecret(ownerUrl: string, secretHash: string): Promise<void> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('begin');
    const r = await client.query<{ tenant_id: string; user_id: string }>(
      'update local_installation set secret_hash = $1, secret_rotated_at = now() returning tenant_id, user_id',
      [secretHash],
    );
    const row = r.rows[0];
    if (!row) throw new Error('no local owner is provisioned yet');
    await client.query("select set_config('app.tenant_id', $1, true)", [row.tenant_id]);
    await client.query('delete from sessions where tenant_id = $1 and user_id = $2', [
      row.tenant_id,
      row.user_id,
    ]);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

/** Ends every session (used after a restore: live sessions are never carried over). */
export async function endAllSessions(ownerUrl: string): Promise<number> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const r = await client.query('delete from sessions');
    return r.rowCount ?? 0;
  } finally {
    await client.end();
  }
}
