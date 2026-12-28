/**
 * Runtime mode contract shared by API startup, API handlers, worker dispatch and the web shell.
 *
 * A personal instance supports Record mode only: a positive allowlist of local capabilities.
 * Everything that reaches outside the machine or runs work in the background is denied. The
 * legacy multi-tenant app survives only by deliberate opt-in (`WMA_MODE=legacy`), never inside a
 * personal configuration (`WMA_HOME` set), and never while the stop flag is present. A missing,
 * misspelled or future mode fails closed. No client flag can change any of this: the web shell
 * only displays what the server reports.
 *
 * `discover` is the one personal mode that reads outside: public job sources, for
 * the `discovery` service only. `apply` is the one that opens and sends an application form, for
 * the `applications` service only. `read` is the one that has a model read public postings, for the
 * `evaluation` and `codex` services only. None starts the API or the old worker.
 */

export const LOCAL_CAPABILITIES = [
  'local_records',
  'local_auth',
  'health',
  'session_info',
  'local_evidence',
  'local_reports',
  'local_profile',
  'local_evaluation',
  'local_verification',
] as const;

export const EXTERNAL_CAPABILITIES = [
  'external_read',
  'lead_fetch',
  'model_call',
  'cli_exec',
  'job_board_write',
  'account_change',
  'outbound_email',
  'mailbox_poll',
  'calendar_write',
  'browser_action',
  'client_outreach',
  'proposal_submit',
  'terms_accept',
  'contract_execute',
  'payment_action',
  'demo_entry',
  'workflow_dispatch',
  'scheduler_dispatch',
] as const;

export type LocalCapability = (typeof LOCAL_CAPABILITIES)[number];
export type ExternalCapability = (typeof EXTERNAL_CAPABILITIES)[number];
export type Capability = LocalCapability | ExternalCapability;

export const RUNTIME_MODES = ['record', 'discover', 'apply', 'read', 'legacy'] as const;
/** What a discovery run may do outside this machine. */
export const DISCOVER_CAPABILITIES: readonly ExternalCapability[] = [
  'external_read',
  'lead_fetch',
  'scheduler_dispatch',
];
/**
 * What reading postings with a model may do. It has no way out of its own: only the service that
 * runs the Codex CLI has one, and that service has nothing of the owner's but the sign-in.
 */
export const READ_CAPABILITIES: readonly ExternalCapability[] = ['model_call', 'cli_exec'];
/** What sending an approved application may do. No mail, no account, no model, no terms. */
export const APPLY_CAPABILITIES: readonly ExternalCapability[] = [
  'external_read',
  'browser_action',
  'job_board_write',
];
export type RuntimeMode = (typeof RUNTIME_MODES)[number];

export interface RuntimeConfig {
  mode: RuntimeMode;
  /** A personal instance (Record mode) versus an explicitly opted-in legacy process. */
  instance: 'personal' | 'legacy';
  /** The stop flag is set: nothing dispatches and no external action runs. */
  stopped: boolean;
  capabilities: Record<Capability, boolean>;
}

export class RuntimeConfigError extends Error {
  readonly code = 'runtime_config' as const;
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeConfigError';
  }
}

const SAFE_MESSAGES: Record<ExternalCapability, string> = {
  external_read: 'Reading from outside services is turned off in Record mode.',
  lead_fetch: 'Fetching a lead or posting URL is turned off in Record mode.',
  model_call: 'Model calls are turned off in Record mode.',
  cli_exec: 'Running local assistant CLIs is turned off in Record mode.',
  job_board_write: 'Job board actions are turned off in Record mode.',
  account_change: 'Connecting or changing outside accounts is turned off in Record mode.',
  outbound_email: 'Sending email is turned off in Record mode.',
  mailbox_poll: 'Mailbox polling is turned off in Record mode.',
  calendar_write: 'Calendar changes are turned off in Record mode.',
  browser_action: 'Browser automation is turned off in Record mode.',
  client_outreach: 'Contacting clients is turned off in Record mode.',
  proposal_submit: 'Submitting proposals is turned off in Record mode.',
  terms_accept: 'Accepting terms is turned off in Record mode.',
  contract_execute: 'Executing contracts is turned off in Record mode.',
  payment_action: 'Payment actions are turned off in Record mode.',
  demo_entry: 'Demo entry points are turned off in Record mode.',
  workflow_dispatch: 'Background workflows are turned off in Record mode.',
  scheduler_dispatch: 'Scheduled work is turned off in Record mode.',
};

export function denialMessage(cap: ExternalCapability): string {
  return SAFE_MESSAGES[cap];
}

export class CapabilityDeniedError extends Error {
  readonly code = 'capability_denied' as const;
  readonly capability: Capability;
  /** Safe to show a user: names the category, never the configuration. */
  readonly safeMessage: string;
  constructor(capability: Capability) {
    const msg =
      (SAFE_MESSAGES as Record<string, string>)[capability] ?? 'This action is not available.';
    super(`capability denied: ${capability}`);
    this.name = 'CapabilityDeniedError';
    this.capability = capability;
    this.safeMessage = msg;
  }
}

type Env = Record<string, string | undefined>;

function capabilityMap(external: readonly ExternalCapability[]): Record<Capability, boolean> {
  const out = {} as Record<Capability, boolean>;
  for (const c of LOCAL_CAPABILITIES) out[c] = true;
  for (const c of EXTERNAL_CAPABILITIES) out[c] = external.includes(c);
  return out;
}

/**
 * Resolves the process runtime. Throws RuntimeConfigError for a missing or unknown mode and for
 * a legacy mode inside a personal configuration. `stopFlagPresent` lets a Node entrypoint pass
 * the stop file's existence without this module touching the filesystem.
 */
export function resolveRuntime(env: Env, opts: { stopFlagPresent?: boolean } = {}): RuntimeConfig {
  const raw = env.WMA_MODE;
  const stopped = env.WMA_STOP === '1' || opts.stopFlagPresent === true;
  if (raw === undefined || raw === '') {
    throw new RuntimeConfigError(
      'WMA_MODE is not set; a personal instance runs with WMA_MODE=record',
    );
  }
  if (raw === 'record') {
    return { mode: 'record', instance: 'personal', stopped, capabilities: capabilityMap([]) };
  }
  if (raw === 'discover' || raw === 'apply' || raw === 'read') {
    if (!env.WMA_HOME) throw new RuntimeConfigError(`WMA_MODE=${raw} needs a personal WMA_HOME`);
    const allowed = {
      apply: APPLY_CAPABILITIES,
      discover: DISCOVER_CAPABILITIES,
      read: READ_CAPABILITIES,
    }[raw];
    return {
      mode: raw,
      instance: 'personal',
      stopped,
      capabilities: capabilityMap(stopped ? [] : allowed),
    };
  }
  if (raw === 'legacy') {
    if (env.WMA_HOME) {
      throw new RuntimeConfigError('WMA_MODE=legacy cannot run inside a personal configuration');
    }
    return {
      mode: 'legacy',
      instance: 'legacy',
      stopped,
      capabilities: capabilityMap(stopped ? [] : EXTERNAL_CAPABILITIES),
    };
  }
  throw new RuntimeConfigError('WMA_MODE has an unknown value; only record is supported here');
}

let stopProbe: (() => boolean) | null = null;

/** Node entrypoints register a probe (the stop file) so a flag created at runtime wins at once. */
export function setStopProbe(probe: (() => boolean) | null): void {
  stopProbe = probe;
}

/**
 * The service-boundary check every external client constructor and dispatcher calls. Fails
 * closed: anything but an explicitly opted-in, unstopped legacy process is denied.
 */
export function assertExternalCapability(cap: ExternalCapability, env: Env = processEnv()): void {
  let rt: RuntimeConfig;
  try {
    rt = resolveRuntime(env, { stopFlagPresent: stopProbe?.() === true });
  } catch {
    throw new CapabilityDeniedError(cap);
  }
  if (!rt.capabilities[cap]) throw new CapabilityDeniedError(cap);
}

function processEnv(): Env {
  // `process` is absent in the browser bundle; the web never calls this.
  const p = (globalThis as { process?: { env?: Env } }).process;
  return p?.env ?? {};
}

/** The sanitized capability view the server hands the web shell. */
export interface CapabilityView {
  mode: RuntimeMode;
  stopped: boolean;
  allowed: LocalCapability[];
  denied: ExternalCapability[];
}

export function capabilityView(rt: RuntimeConfig): CapabilityView {
  return {
    mode: rt.mode,
    stopped: rt.stopped,
    allowed: LOCAL_CAPABILITIES.filter((c) => rt.capabilities[c]),
    denied: EXTERNAL_CAPABILITIES.filter((c) => !rt.capabilities[c]),
  };
}
