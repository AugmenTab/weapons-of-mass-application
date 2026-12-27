import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inCompose, type PersonalPaths } from './paths';

/** The migrations this code knows, oldest first. */
export function journalTags(): string[] {
  const j = JSON.parse(
    readFileSync(resolve(import.meta.dirname, '../../drizzle/meta/_journal.json'), 'utf8'),
  ) as { entries: Array<{ tag: string }> };
  return j.entries.map((e) => e.tag);
}

/**
 * Whether the database is the one this code was written for. The step that migrates takes the mark
 * away first and puts it back when everything went through, so after a failed upgrade, or with a
 * container left over from another version, nothing is read or sent.
 */
export function schemaReady(paths: PersonalPaths, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!inCompose(env)) return true;
  return (
    existsSync(paths.schemaFile) &&
    readFileSync(paths.schemaFile, 'utf8').trim() === String(journalTags().length)
  );
}

export const NOT_READY =
  'the database is not at this version, so nothing was started; see docker compose logs init';
