import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertExternalCapability,
  issuesOf,
  tidyIssues,
  type InferenceReason,
  type ReplyIssue,
} from '@wma/shared';
import { outputFormatFor } from './schema';
import type { LlmUsage, SeenPage, StructuredRequest } from './types';

/**
 * Runs one structured request through the local `codex` executable, isolated from the owner's
 * configuration, workspace, tools and environment. Whether it may run at all is the gate's
 * decision (client.ts); nothing here checks billing.
 *
 * Switches checked against codex-cli 0.157.0. Never add `forced_login_method`: when the active
 * sign-in does not match, Codex signs the owner out.
 */

export interface CodexRunInput {
  args: string[];
  stdin: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
}
export type CodexRunResult =
  | { status: 'exited'; code: number | null; stdout: string }
  | { status: 'missing' | 'timeout' | 'cancelled' };
/** Runs the process once. Replaced in tests. */
export type CodexRunner = (input: CodexRunInput) => Promise<CodexRunResult>;

const MAX_OUTPUT_CHARS = 8_000_000;

export const spawnCodex: CodexRunner = (input) =>
  new Promise((resolve) => {
    assertExternalCapability('cli_exec');
    if (input.signal?.aborted) return resolve({ status: 'cancelled' });
    const child = spawn('codex', input.args, {
      cwd: input.cwd,
      env: input.env,
      stdio: ['pipe', 'pipe', 'ignore'],
      shell: false,
      // Its own process group, so stopping it also stops anything it started.
      detached: true,
    });
    let stdout = '';
    let settled = false;
    const settle = (r: CodexRunResult, kill = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      if (kill && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
      resolve(r);
    };
    const onAbort = () => settle({ status: 'cancelled' }, true);
    const timer = setTimeout(() => settle({ status: 'timeout' }, true), input.timeoutMs);
    input.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += d;
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return settle({ status: 'missing' });
      settle({ status: 'exited', code: null, stdout: '' });
    });
    child.on('close', (code) => settle({ status: 'exited', code, stdout }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input.stdin);
  });

/** Features that reach outside the prompt: tools, browsers, apps, plugins and hooks. */
const DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'apps',
  'plugins',
  'hooks',
  'remote_plugin',
  'browser_use',
  'in_app_browser',
  'computer_use',
  'image_generation',
  'multi_agent',
  'view_image',
  'skill_search',
  'unbounded_connection_retries',
];

/** Only what the executable needs to start and to find the owner's own sign-in. */
export function childEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR']) {
    if (env[name]) out[name] = env[name];
  }
  return out;
}

export function codexArgs(
  dir: string,
  model: string | undefined,
  images: string[],
  search?: { domains: string[] },
): string[] {
  return [
    'exec',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    '--ephemeral',
    '--sandbox',
    'read-only',
    '--config',
    `web_search="${search ? 'live' : 'disabled'}"`,
    ...(search?.domains.length
      ? ['--config', `tools.web_search.allowed_domains=${JSON.stringify(search.domains)}`]
      : []),
    ...DISABLED_FEATURES.flatMap((f) => ['--disable', f]),
    '--cd',
    dir,
    '--json',
    '--output-schema',
    join(dir, 'schema.json'),
    '--output-last-message',
    join(dir, 'reply.json'),
    ...(model ? ['--model', model] : []),
    ...images.flatMap((f) => ['--image', f]),
    '-',
  ];
}

export type CodexOutcome =
  | { ok: true; output: unknown; usage: LlmUsage | null; issues?: ReplyIssue[] }
  | { ok: false; reason: InferenceReason; issues?: ReplyIssue[] };

const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;

/** Token counts from the event stream, or null when it does not report them. */
function readUsage(events: Record<string, unknown>[]): LlmUsage | null {
  const turn = events.findLast((e) => e.type === 'turn.completed');
  const u = turn?.usage as Record<string, unknown> | undefined;
  const input = count(u?.input_tokens);
  const output = count(u?.output_tokens);
  if (input === null || output === null) return null;
  const cached = count(u?.cached_input_tokens) ?? 0;
  return {
    input_tokens: Math.max(0, input - cached),
    output_tokens: output,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
  };
}

function readEvents(stdout: string): Record<string, unknown>[] {
  return stdout.split('\n').flatMap((line) => {
    try {
      const e: unknown = JSON.parse(line);
      return e && typeof e === 'object' ? [e as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

const MOST_PAGES = 500;
/** Every page that the searches of a run returned or opened. An address only the model names is none. */
export function pagesIn(events: Record<string, unknown>[]): SeenPage[] {
  const seen = new Map<string, SeenPage>();
  const text = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most) : '');
  for (const e of events) {
    const item = e.item as { type?: unknown; results?: unknown } | undefined;
    if (e.type !== 'item.completed' || item?.type !== 'web_search') continue;
    if (!Array.isArray(item.results)) continue;
    for (const r of item.results as Record<string, unknown>[]) {
      const url = text(r?.url, 2000);
      if (!/^https?:\/\//.test(url) || !URL.canParse(url)) continue;
      const had = seen.get(url);
      const page = { url, title: text(r.title, 300), snippet: text(r.snippet, 600) };
      // Opening a page answers with a count of lines in place of its words.
      if (/^Total lines: \d+$/.test(page.snippet)) page.snippet = had?.snippet ?? '';
      if (had || seen.size < MOST_PAGES) seen.set(url, page);
    }
  }
  return [...seen.values()];
}

/** The failure text is only matched, never returned or logged. */
const hitUsageLimit = (events: Record<string, unknown>[]): boolean =>
  events.some(
    (e) =>
      (e.type === 'turn.failed' || e.type === 'error') &&
      /usage limit|rate limit|quota/i.test(JSON.stringify(e)),
  );

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** One run without anything that this program knows of it: what is sent, and the shape of the reply. */
export interface WireRequest {
  stdin: string;
  schema: Record<string, unknown>;
  model?: string;
  search?: { domains: string[] };
}
export type WireOutcome =
  | { ok: true; reply: unknown; usage: LlmUsage | null; pages?: SeenPage[] }
  | { ok: false; reason: InferenceReason; issues?: ReplyIssue[] };

export const wireRequest = (req: StructuredRequest, model?: string): WireRequest => ({
  stdin: `${req.system}\n\n---\n${req.user}\n`,
  schema: outputFormatFor(req.schema).wire,
  ...(model ? { model } : {}),
  ...(req.search ? { search: req.search } : {}),
});
/** The reply, checked against everything the request asked for. */
export function fromWire(req: StructuredRequest, res: WireOutcome): CodexOutcome {
  if (!res.ok) return res;
  const issues: ReplyIssue[] = [];
  const broken = (): CodexOutcome => ({
    ok: false,
    reason: 'invalid_result',
    issues: tidyIssues(issues),
  });
  try {
    const output = outputFormatFor(req.schema).restore(res.reply);
    const whole = req.schema.safeParse(output);
    if (whole.error) issues.push(...issuesOf('shape', whole.error));
    const kept = req.salvage
      ? req.salvage.take(output, res.pages ?? [])
      : whole.success
        ? { output }
        : null;
    if (!kept) return broken();
    issues.push(...(kept.issues ?? []));
    const fits = (req.salvage?.schema ?? req.schema).safeParse(kept.output);
    if (!fits.success) return broken();
    return {
      ok: true,
      output: kept.output,
      usage: res.usage,
      ...(issues.length ? { issues: tidyIssues(issues) } : {}),
    };
  } catch {
    issues.push({ stage: 'reply', code: 'unreadable', path: '', constraint: null, count: 1 });
    return broken();
  }
}

export async function executeCodex(
  req: StructuredRequest,
  opts: { run: CodexRunner; model?: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<CodexOutcome> {
  return fromWire(req, await runWire(wireRequest(req, opts.model), { ...opts, req }));
}
export async function runWire(
  wire: WireRequest,
  opts: {
    run: CodexRunner;
    timeoutMs: number;
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    /** What the child needs besides: where its sign-in is, and its only way out. */
    also?: Record<string, string>;
    req?: StructuredRequest;
  },
): Promise<WireOutcome> {
  const { req } = opts;
  const dir = await mkdtemp(join(tmpdir(), 'wma-codex-'));
  try {
    const images: string[] = [];
    for (const [i, img] of (req?.images ?? []).entries()) {
      const file = join(dir, `image-${i}.${EXT[img.mediaType]}`);
      await writeFile(file, Buffer.from(img.data, 'base64'), { mode: 0o600 });
      images.push(file);
    }
    await writeFile(join(dir, 'schema.json'), JSON.stringify(wire.schema), { mode: 0o600 });
    const res = await opts.run({
      args: codexArgs(dir, wire.model, images, wire.search),
      stdin: wire.stdin,
      cwd: dir,
      env: { ...childEnvironment(opts.env), ...opts.also },
      timeoutMs: opts.timeoutMs,
      signal: opts.signal ?? req?.signal,
    });
    if (res.status === 'missing') return { ok: false, reason: 'executable_missing' };
    if (res.status !== 'exited') return { ok: false, reason: res.status };
    const events = readEvents(res.stdout);
    if (hitUsageLimit(events)) return { ok: false, reason: 'quota_exhausted' };
    if (res.code !== 0) return { ok: false, reason: 'execution_failed' };
    const nothing = (code: string): WireOutcome => ({
      ok: false,
      reason: 'invalid_result',
      issues: [{ stage: 'reply', code, path: '', constraint: null, count: 1 }],
    });
    const said = await readFile(join(dir, 'reply.json'), 'utf8').catch(() => null);
    if (!said?.trim()) return nothing(said === null ? 'missing' : 'empty');
    try {
      return {
        ok: true,
        reply: JSON.parse(said) as unknown,
        usage: readUsage(events),
        ...(wire.search ? { pages: pagesIn(events) } : {}),
      };
    } catch {
      return nothing('not_json');
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
