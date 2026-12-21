import { PgBoss } from 'pg-boss';
import { assertExternalCapability } from '@wma/shared';

/** Creates the queue client. Handlers are registered by later changes. */
export function createBoss(connectionString: string): PgBoss {
  assertExternalCapability('workflow_dispatch');
  return new PgBoss(connectionString);
}
