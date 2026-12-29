import { createHash } from 'node:crypto';
import {
  assertExternalCapability,
  CapabilityDeniedError,
  inferenceConfigProblem,
  InferenceDeniedError,
  selectorProblem,
  type InferenceReason,
  type ReplyIssue,
} from '@wma/shared';
import { executeCodex, spawnCodex, type CodexOutcome, type CodexRunner } from './codex';
import { outputContract } from './schema';
import type {
  OperationRecord,
  OperationStore,
  StructuredLlm,
  StructuredRequest,
  StructuredResponse,
} from './types';

/** What is known about the signed-in CLI before any content is sent to it. */
export interface CodexAccess {
  login: 'chatgpt' | 'api_key' | 'unknown';
  /**
   * `included_only` needs proof that usage cannot continue on credits or any paid route. Nothing
   * can prove that for a personal plan. `no_credits` says that there was nothing to spend right
   * before the call, which the owner accepted instead on December 27, 2026.
   */
  billing: 'included_only' | 'no_credits' | 'overflow_possible' | 'unknown';
  /** A stored provider, profile or override could still change where requests go. */
  config: 'trusted' | 'overridden' | 'unknown';
}

/**
 * The answer everywhere but in the personal evaluation, which has its own (`live.ts`). Codex moves
 * on to ChatGPT credits by itself once the plan's usage is spent, and offers no switch to refuse
 * that. So nothing else may run a model. This starts no process, not even a sign-in check.
 */
export const unverifiedAccess = async (): Promise<CodexAccess> => ({
  login: 'unknown',
  billing: 'unknown',
  config: 'unknown',
});

export interface LlmClientOptions {
  model?: string;
  /** Accepted so that asking for anything but `codex` is refused instead of ignored. */
  backend?: string;
  timeoutMs?: number;
}

/** What decides and performs a run. Only the gate's own tests supply anything but `PRODUCTION`. */
export interface GateHost {
  access: () => Promise<CodexAccess>;
  run: CodexRunner;
  now: () => Date;
  /** Runs one request somewhere else than here, instead of `run`. */
  execute?: (req: StructuredRequest, model: string | undefined) => Promise<CodexOutcome>;
  /** Asked last, holding the slot. A reason, or null and the call has been counted. */
  permit?: (key: string, prompt: string) => Promise<InferenceReason | null>;
}
const PRODUCTION: GateHost = {
  access: unverifiedAccess,
  run: spawnCodex,
  now: () => new Date(),
};

function accessProblem(a: CodexAccess): InferenceReason | null {
  if (a.billing === 'unknown') return 'billing_unverified';
  if (a.billing === 'overflow_possible') return 'paid_overflow';
  if (a.login === 'unknown') return 'login_unverified';
  if (a.login !== 'chatgpt') return 'login_not_subscription';
  return a.config === 'trusted' ? null : 'config_untrusted';
}

/**
 * Identifies the operation by everything that is sent and the shape asked for, so a repeat resumes
 * instead of rerunning and another output contract is another operation.
 */
export function operationKey(req: StructuredRequest, model: string | undefined): string {
  const parts = [
    req.prompt,
    model ?? '',
    req.system,
    req.user,
    outputContract(req.schema),
    ...(req.salvage ? [outputContract(req.salvage.schema)] : []),
    ...(req.images ?? []).map((i) => i.data),
    ...(req.search ? [`search ${req.search.domains.join(' ')}`] : []),
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

const FRESH: OperationRecord = {
  status: 'paused',
  reason: null,
  attempts: 0,
  elapsed_ms: 0,
  retry_at: null,
  resume_requested: false,
  output: null,
  usage: null,
};

/**
 * The only way to a model. Construction refuses a mode or configuration that may not use one;
 * every call checks again, once before waiting for the execution slot and once while holding it.
 * A failure pauses the operation durably. It is never retried here and never sent elsewhere.
 */
export const createLlmClient = (options: LlmClientOptions = {}): StructuredLlm =>
  gatedClient(options, PRODUCTION);

/** Not exported from the package: a caller must not be able to supply its own access verdict. */
export function gatedClient(options: LlmClientOptions, host: GateHost): StructuredLlm {
  const model = options.model ?? (process.env.LLM_MODEL?.trim() || undefined);
  const { access, run, now } = host;

  const configured = () => {
    assertExternalCapability('model_call');
    const problem = selectorProblem(options.backend) ?? inferenceConfigProblem(process.env);
    if (problem) throw new InferenceDeniedError(problem);
  };
  configured();

  /** The same checks, reported as a pause when something changed after the client was built. */
  const stillAllowed = (req: StructuredRequest): InferenceReason | null => {
    if (req.signal?.aborted) return 'cancelled';
    try {
      configured();
      return null;
    } catch (e) {
      if (e instanceof InferenceDeniedError) return e.reason;
      if (e instanceof CapabilityDeniedError) return 'not_authorized';
      throw e;
    }
  };

  async function runOnce(
    req: StructuredRequest,
    store: OperationStore,
  ): Promise<StructuredResponse> {
    const key = operationKey(req, model);
    const prior = (await store.read(key)) ?? FRESH;

    /** Leaves the operation paused, keeping what is known about earlier attempts. */
    const pause = async (
      reason: InferenceReason,
      over: Partial<OperationRecord> = {},
      calls = 0,
      issues?: ReplyIssue[],
    ): Promise<never> => {
      const next: OperationRecord = { ...prior, ...over, status: 'paused', reason };
      // Asking again about one that waits already says nothing new, and must not make it look recent.
      const waits =
        prior.status === 'paused' && prior.reason === reason && !Object.keys(over).length;
      if (!waits) await store.write(key, req.prompt, next);
      throw new InferenceDeniedError(reason, {
        calls,
        attempts: next.attempts,
        elapsed_ms: next.elapsed_ms,
        next_retry_at: next.retry_at?.toISOString() ?? null,
        ...(issues?.length ? { issues } : {}),
      });
    };

    if (prior.status === 'done') {
      if ((req.salvage?.schema ?? req.schema).safeParse(prior.output).success) {
        return {
          output: prior.output,
          usage: prior.usage,
          model: 'codex',
          calls: 0,
          elapsed_ms: 0,
        };
      }
      // Checks written in code are not part of the key, so an old reply can stop fitting.
      return pause('invalid_result', { output: null });
    }
    // Holding the slot, a "running" record can only belong to a worker that died.
    if (prior.status === 'running') return pause('interrupted');
    const due = prior.retry_at !== null && prior.retry_at <= now();
    if (prior.attempts > 0 && !prior.resume_requested && !due) return pause(prior.reason!);
    const held = prior.resume_requested ? null : await store.quotaPause(now());
    if (held) return pause('quota_exhausted', { retry_at: held.retry_at });
    const problem =
      accessProblem(await access()) ??
      stillAllowed(req) ??
      (await host.permit?.(key, req.prompt)) ??
      null;
    if (problem) return pause(problem);

    const attempts = prior.attempts + 1;
    const started = now().getTime();
    const running = { ...prior, attempts, resume_requested: false, retry_at: null };
    await store.write(key, req.prompt, { ...running, status: 'running', reason: null });
    const result = host.execute
      ? await host.execute(req, model)
      : await executeCodex(req, {
          run,
          model,
          timeoutMs: options.timeoutMs ?? (Number(process.env.LLM_CLI_TIMEOUT_MS) || 300_000),
          env: process.env,
        });
    const elapsed_ms = prior.elapsed_ms + Math.max(0, now().getTime() - started);
    if (!result.ok) return pause(result.reason, { ...running, elapsed_ms }, 1, result.issues);
    const { output, usage, issues } = result;
    await store.write(key, req.prompt, {
      ...running,
      status: 'done',
      reason: null,
      elapsed_ms,
      output,
      usage,
    });
    const took = elapsed_ms - prior.elapsed_ms;
    const by = model ?? 'codex';
    return {
      output,
      usage,
      stopReason: 'end_turn',
      model: by,
      calls: 1,
      elapsed_ms: took,
      ...(issues ? { issues } : {}),
    };
  }

  return {
    model: model ?? 'codex',
    async generateStructured<T>(request: StructuredRequest<T>): Promise<StructuredResponse> {
      const req = request as StructuredRequest;
      const early = stillAllowed(req);
      if (early) throw new InferenceDeniedError(early);
      const store = req.operations;
      if (!store) throw new InferenceDeniedError('no_operation_store');
      return store.withSlot(async () => {
        const late = stillAllowed(req);
        if (late) throw new InferenceDeniedError(late);
        return runOnce(req, store);
      });
    },
  };
}
