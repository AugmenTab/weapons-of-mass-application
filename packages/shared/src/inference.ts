import type { ReplyIssue } from './reply';
/**
 * The inference policy. The only model execution WoMA may ever use is the local Codex CLI signed
 * in with the owner's ChatGPT plan, inside that plan's included usage. There is no other provider,
 * no API key path and no fallback: a problem here stops the call, it never picks something else.
 *
 * Pure: reads an environment object, starts nothing. The gate in @wma/llm applies it before a
 * client is built and again just before anything runs.
 */

export const INFERENCE_BACKEND = 'codex';

export const INFERENCE_REASONS = [
  /** A selector is not a word this program knows. */
  'selector_invalid',
  /** A selector names a real provider that is not allowed (an API, another CLI, a local model). */
  'provider_not_permitted',
  /** LLM_CLI_CONCURRENCY is anything but 1. */
  'concurrency_not_one',
  /** An environment variable points a model client at another address. */
  'endpoint_override',
  /** The runtime mode does not permit model calls, or the stop flag is set. */
  'not_authorized',
  /** The caller did not supply durable operation state, so nothing could be paused or resumed. */
  'no_operation_store',
  'login_unverified',
  'login_not_subscription',
  /** Nothing proves that usage stays inside the plan. */
  'billing_unverified',
  /** Usage could continue on credits or another paid route. */
  'paid_overflow',
  'config_untrusted',
  'executable_missing',
  'quota_exhausted',
  'timeout',
  'cancelled',
  'invalid_result',
  'execution_failed',
  /** The owner's permission allows no more calls today, in this run, or at all. */
  'limit_reached',
  /** A worker stopped partway through this operation. */
  'interrupted',
] as const;
export type InferenceReason = (typeof INFERENCE_REASONS)[number];

type Env = Record<string, string | undefined>;

const OTHER_PROVIDERS = new Set([
  'anthropic',
  'api',
  'openai',
  'claude',
  'claude-code',
  'grok',
  'xai',
  'gemini',
  'google',
  'openrouter',
  'azure',
  'bedrock',
  'vertex',
  'ollama',
  'lmstudio',
  'oss',
  'local',
]);

const ENDPOINT_VARIABLES = [
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'CODEX_BASE_URL',
  'CODEX_OSS_BASE_URL',
  'CODEX_OSS_PORT',
  'ANTHROPIC_BASE_URL',
  'LLM_BASE_URL',
  'LLM_ENDPOINT',
];

/** Why a backend name is refused, or null when it is the permitted one (or not given). */
export function selectorProblem(value: string | undefined): InferenceReason | null {
  if (value === undefined || value.trim() === '' || value === INFERENCE_BACKEND) return null;
  return OTHER_PROVIDERS.has(value.trim().toLowerCase())
    ? 'provider_not_permitted'
    : 'selector_invalid';
}

/** Why this configuration may not run a model, or null. Unset selectors mean Codex. */
export function inferenceConfigProblem(env: Env): InferenceReason | null {
  const set = (name: string) => (env[name] ?? '').trim() !== '';
  return (
    selectorProblem(env.LLM_BACKEND) ??
    selectorProblem(env.JUDGE_LLM_BACKEND) ??
    (set('LLM_CLI_CONCURRENCY') && env.LLM_CLI_CONCURRENCY !== '1'
      ? 'concurrency_not_one'
      : null) ??
    (ENDPOINT_VARIABLES.some(set) ? 'endpoint_override' : null)
  );
}

/** What a denied or finished operation may say about itself: codes and counts only. */
export interface InferenceReport {
  reason: InferenceReason | null;
  /** Processes started for this operation by this request. */
  calls: number;
  /** Times this operation has been run, ever. */
  attempts: number;
  elapsed_ms: number;
  /** When it may run again by itself. Null: only after somebody resumes it. */
  next_retry_at: string | null;
  /** What was wrong with the reply, when there was one. */
  issues?: ReplyIssue[];
}

export class InferenceDeniedError extends Error {
  readonly code = 'inference_denied' as const;
  readonly report: InferenceReport;
  constructor(
    readonly reason: InferenceReason,
    report: Partial<Omit<InferenceReport, 'reason'>> = {},
  ) {
    super(`inference stopped: ${reason}`);
    this.name = 'InferenceDeniedError';
    this.report = { calls: 0, attempts: 0, elapsed_ms: 0, next_retry_at: null, ...report, reason };
  }
}
