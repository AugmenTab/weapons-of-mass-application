import { existsSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { OpsError, writePrivateFile } from './instance';
import { displayPath, type PersonalPaths } from './paths';
import {
  hashOwnerSecret,
  newOwnerSecret,
  provisionLocalOwner,
  rotateOwnerSecret,
  type ProvisionResult,
} from './provision';

/**
 * The one owner and the secret file, made once. A secret that was lost is not replaced here: that
 * ends every session, so it is asked for by name.
 */
export async function ensureOwner(
  paths: PersonalPaths,
  url: string,
  timezone: string,
): Promise<ProvisionResult> {
  let secret: string;
  if (existsSync(paths.ownerSecretFile)) {
    secret = readFileSync(paths.ownerSecretFile, 'utf8').trim();
  } else {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    const owners = await c
      .query('select 1 from local_installation')
      .finally(() => c.end().catch(() => undefined));
    if (owners.rowCount)
      throw new OpsError(
        `the owner secret file ${displayPath(paths.ownerSecretFile)} is missing. Issue a new one: docker compose run --rm admin new-secret`,
      );
    secret = newOwnerSecret();
    writePrivateFile(paths.ownerSecretFile, secret + '\n');
  }
  return provisionLocalOwner(url, { secretHash: hashOwnerSecret(secret), timezone });
}

/** A new secret. Every session ends. */
export async function replaceOwnerSecret(paths: PersonalPaths, url: string): Promise<void> {
  const secret = newOwnerSecret();
  await rotateOwnerSecret(url, hashOwnerSecret(secret));
  writePrivateFile(paths.ownerSecretFile, secret + '\n');
}
