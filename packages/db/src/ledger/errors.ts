import type { LedgerIssue } from '@wma/shared';

/** Input that breaks the ledger contract; nothing was written. */
export class LedgerValidationError extends Error {
  readonly code = 'ledger_invalid' as const;
  constructor(readonly issues: LedgerIssue[]) {
    super(issues.map((i) => i.message).join(' '));
    this.name = 'LedgerValidationError';
  }
}

export type LedgerConflictCode =
  | 'stale_revision'
  | 'idempotency_mismatch'
  | 'possible_duplicate'
  /** This machine is applying to the posting, or may have. */
  | 'attempt_open'
  | 'not_voided'
  | 'already_voided'
  | 'already_recorded'
  | 'needs_review';

/** The write cannot apply to the current state; nothing was written. */
export class LedgerConflictError extends Error {
  constructor(
    readonly code: LedgerConflictCode,
    message: string,
    /** Safe details for the owner (current revision, candidates). */
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'LedgerConflictError';
  }
}

/** Not found for this owner (another owner's id looks exactly the same). */
export class LedgerNotFoundError extends Error {
  constructor(readonly what: string) {
    super(`${what} not found`);
    this.name = 'LedgerNotFoundError';
  }
}
