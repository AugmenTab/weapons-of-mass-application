import { tidyIssues, type InferenceReason, type ReplyIssue } from '@wma/shared';
import { accessFrom, accountDigest, type AccessSnapshot, type ReloadStatement } from './access';
import { gatedClient } from './client';
import { fromWire, wireRequest, type WireOutcome, type WireRequest } from './codex';
import type { StructuredLlm } from './types';

/** The Codex CLI wherever it runs. It is asked for one thing at a time, and keeps no state. */
export interface CodexPort {
  /** What the signed-in account may spend. Null when nobody is signed in or it does not say. */
  account(): Promise<AccessSnapshot | null>;
  run(req: WireRequest, signal?: AbortSignal): Promise<WireOutcome>;
}
/** The owner's permission for live calls. */
export interface LivePermission {
  /** What the owner said about automatic reload, or null when no permission holds. */
  statement(): Promise<ReloadStatement | null>;
  /** Whether that was said about this account, given as a digest. */
  sameAccount?(digest: string): Promise<boolean>;
  /** Counts the call and answers null, or says why there may be none. */
  take(key: string, prompt: string, cli: string): Promise<InferenceReason | null>;
  /** After each call that was counted. */
  settle(result: {
    reason: InferenceReason | null;
    elapsed_ms: number;
    /** What was wrong with the reply: codes and field names, none of its words. */
    issues: ReplyIssue[];
  }): Promise<void>;
  /** Credits were seen. Ends the permission. */
  credits(): Promise<void>;
}

/**
 * The one client that runs a model for real: in the personal evaluation, while the owner's
 * permission holds. Everything the gate checks is checked here too, for every call. The account is
 * asked before a call and after it, so credits that appear in between are found at once.
 */
export function createLiveClient(
  port: CodexPort,
  permission: LivePermission,
  options: { model?: string; now?: () => Date } = {},
): StructuredLlm {
  const now = options.now ?? (() => new Date());
  let cli = 'unknown';
  const look = async () => {
    const statement = await permission.statement();
    // Without a permission not even the account is asked.
    if (!statement) return accessFrom(null, null, now());
    const seen = await port.account().catch(() => null);
    cli = seen?.cli ?? 'unknown';
    const digest = accountDigest(seen);
    const same =
      digest === null || !permission.sameAccount || (await permission.sameAccount(digest));
    const access = accessFrom(seen, same ? statement : null, now());
    if (access.billing === 'overflow_possible') await permission.credits();
    return access;
  };
  return gatedClient(
    { model: options.model },
    {
      access: look,
      now,
      run: async () => ({ status: 'missing' }),
      permit: (key, prompt) => permission.take(key, prompt, cli),
      execute: async (req, model) => {
        const from = Date.now();
        const res = await port
          .run(wireRequest(req, model), req.signal)
          .catch((): WireOutcome => ({ ok: false, reason: 'execution_failed' }));
        const out = fromWire(req, res);
        await permission.settle({
          reason: out.ok ? null : out.reason,
          elapsed_ms: Date.now() - from,
          issues: tidyIssues(out.issues ?? []),
        });
        await look();
        return out;
      },
    },
  );
}
