import type { InferenceReason, LlmTokenUsage, ReplyIssue } from '@wma/shared';
import type { z } from 'zod';

export type LlmUsage = LlmTokenUsage;

/** An image sent with the user message (for example a CAPTCHA challenge). */
export interface StructuredImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  /** Base64, no data-URI prefix. */
  data: string;
}

/** A page that a web search really returned or opened, as the CLI reports it and not the model. */
export interface SeenPage {
  url: string;
  title: string;
  snippet: string;
}

/** What is remembered about one operation, so it can pause and resume across restarts. */
export interface OperationRecord {
  status: 'running' | 'paused' | 'done';
  reason: InferenceReason | null;
  /** Times it was sent to the model. */
  attempts: number;
  elapsed_ms: number;
  /** A verified reset time. Null when unknown: then only an explicit resume runs it again. */
  retry_at: Date | null;
  /** Somebody asked for one more attempt. Cleared when it starts. */
  resume_requested: boolean;
  output: unknown;
  /** Null when the CLI did not report usage, which is not the same as zero. */
  usage: LlmUsage | null;
}

/** Durable state for operations, scoped to one owner. Implemented by @wma/db. */
export interface OperationStore {
  /** Runs `fn` while holding the only execution slot on this database, across all workers. */
  withSlot<T>(fn: () => Promise<T>): Promise<T>;
  read(key: string): Promise<OperationRecord | null>;
  write(key: string, prompt: string, record: OperationRecord): Promise<void>;
  /** The standing usage-limit pause of any operation, if one has not been lifted. */
  quotaPause(now: Date): Promise<{ retry_at: Date | null } | null>;
}

export interface StructuredRequest<T = unknown> {
  /** Prompt id, e.g. `profile-build/v1`; recorded with the call for tracing and fixtures. */
  prompt: string;
  system: string;
  user: string;
  /** Images placed before the user text. */
  images?: StructuredImage[];
  /** The output must conform to this schema; its JSON schema is sent as the output format. */
  schema: z.ZodType<T>;
  /**
   * Keeps the sound parts of a reply that does not fit as a whole. Null when nothing can be kept.
   * What it gives has to fit its own schema, and only that is stored. It has to say what is
   * missing, so that a hole is never taken for silence.
   */
  salvage?: {
    schema: z.ZodType;
    take: (
      reply: unknown,
      pages: readonly SeenPage[],
    ) => { output: unknown; issues?: ReplyIssue[] } | null;
  };
  /**
   * Lets the model search the public web for this one request. Nothing private may be in it, since
   * what it searches for leaves. No domains: the whole web.
   */
  search?: { domains: string[] };
  maxTokens?: number;
  /**
   * Marks the end of `system` as stable. Has no effect on the Codex CLI; kept so callers can say
   * which part of their prompt repeats.
   */
  cacheSystem?: boolean;
  /**
   * The application this call is made for, for cost attribution only (see `trackLlm`). Never sent
   * to the model.
   */
  applicationId?: string | null;
  /** Where the operation's state lives. Without it the gate refuses to run. Never sent. */
  operations?: OperationStore;
  /** Cancels a call that has not finished. Never sent. */
  signal?: AbortSignal;
}

export interface StructuredResponse {
  /** Parsed JSON from the model, not yet validated against the request schema. */
  output: unknown;
  /** Null when the backend did not report it. */
  usage: LlmUsage | null;
  stopReason?: string | null;
  /** The model id that was used; absent from test doubles. */
  model?: string;
  /** Processes started for this reply. Zero for one that was kept; absent from test doubles. */
  calls?: number;
  elapsed_ms?: number;
  /** What was wrong with parts of the reply. */
  issues?: ReplyIssue[];
}

/** The port the rest of the system codes against. Tests use FakeLlm. */
export interface StructuredLlm {
  readonly model: string;
  generateStructured<T>(request: StructuredRequest<T>): Promise<StructuredResponse>;
}
