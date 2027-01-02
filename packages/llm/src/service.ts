import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { connect } from 'node:net';
import { delimiter, join } from 'node:path';
import { assertExternalCapability, CapabilityDeniedError } from '@wma/shared';
import { z } from 'zod';
import type { AccessSnapshot } from './access';
import { childEnvironment, runWire, spawnCodex, type CodexRunner, type WireOutcome } from './codex';
import type { CodexPort } from './live';

/**
 * The two ends of the wall around the Codex CLI. It runs in a container of its own that has the
 * owner's sign-in and nothing else: no database, no private file, no way out but one gate that
 * knows two names. The evaluation reaches it by two questions, and cannot make it run anything
 * but one fixed command.
 */
const MAX_BODY = 1_000_000;
/** A search over a site takes many steps. */
const RUN_MS = 480_000;
const ALIVE_MS = 60_000;
const Wire = z.strictObject({
  stdin: z.string().max(MAX_BODY),
  schema: z.record(z.string(), z.unknown()),
  model: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{0,60}$/)
    .optional(),
  search: z
    .strictObject({ domains: z.array(z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/)).max(20) })
    .optional(),
});

/** Asks the app server of the CLI for the account and its limits. Sends no content. */
export function askAccount(also: Record<string, string>): Promise<AccessSnapshot | null> {
  assertExternalCapability('cli_exec');
  return new Promise((resolve) => {
    const child = spawn('codex', ['app-server'], {
      env: { ...childEnvironment(process.env), ...also },
      stdio: ['pipe', 'pipe', 'ignore'],
      shell: false,
      detached: true,
    });
    const got = new Map<unknown, unknown>();
    let rest = '';
    const end = (r: AccessSnapshot | null) => {
      clearTimeout(timer);
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
      resolve(r);
    };
    const timer = setTimeout(() => end(null), 30_000);
    const say = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.on('error', () => end(null));
    child.on('close', () => end(null));
    child.stdin.on('error', () => undefined);
    child.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop()!;
      for (const l of lines) {
        let m: { id?: unknown; result?: unknown; error?: unknown };
        try {
          m = JSON.parse(l) as typeof m;
        } catch {
          continue;
        }
        if (m.id === 1 && m.result) {
          say({ method: 'initialized' });
          say({ id: 2, method: 'account/read', params: { refreshToken: true } });
          say({ id: 3, method: 'account/rateLimits/read' });
        }
        if (m.id === 2 || m.id === 3) got.set(m.id, m.result ?? null);
        if (got.size === 2) end({ account: got.get(2), limits: got.get(3), taken_at: new Date() });
      }
    });
    const clientInfo = { name: 'woma', title: null, version: '1' };
    say({ id: 1, method: 'initialize', params: { clientInfo } });
  });
}

/** Digest of the program that `codex` starts, so that a stand-in is never taken for it. */
export async function codexDigest(path = process.env.PATH ?? ''): Promise<string> {
  const file = path
    .split(delimiter)
    .map((d) => join(d, 'codex'))
    .find((f) => existsSync(f));
  if (!file) return 'missing';
  const h = createHash('sha256');
  for await (const c of createReadStream(file)) h.update(c as Buffer);
  return h.digest('hex');
}

const body = async (req: IncomingMessage) => {
  let s = '';
  for await (const c of req) {
    s += c;
    if (s.length > MAX_BODY) throw new Error('too long');
  }
  return s;
};

/** Answers `POST /account` and `POST /run`. One at a time, and nothing while STOP is set. */
export function codexService(options: {
  also: Record<string, string>;
  run?: CodexRunner;
  account?: () => Promise<AccessSnapshot | null>;
}): Server {
  const { also, run = spawnCodex, account = () => askAccount(also) } = options;
  let busy = false;
  const digest = codexDigest();
  return createServer((req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const reply = (status: number, v: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    };
    void (async () => {
      if (req.method === 'GET' && req.url === '/health') return reply(200, { ok: true });
      if (req.method !== 'POST') return reply(404, {});
      if (busy) return reply(409, {});
      busy = true;
      try {
        const sent = await body(req);
        assertExternalCapability('cli_exec');
        if (req.url === '/account') {
          const seen = await account();
          return reply(200, seen && { ...seen, cli: await digest });
        }
        if (req.url !== '/run') return reply(404, {});
        const wire = Wire.safeParse(JSON.parse(sent));
        if (!wire.success) return reply(400, {});
        // `fetch` gives up after five minutes without a byte. A space before JSON means nothing.
        const alive = setInterval(() => {
          if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/json' });
          res.write(' ');
        }, ALIVE_MS);
        try {
          const out: WireOutcome = await runWire(wire.data, {
            run,
            also,
            timeoutMs: RUN_MS,
            env: process.env,
            signal: gone.signal,
          });
          if (res.headersSent) res.end(JSON.stringify(out));
          else reply(200, out);
        } finally {
          clearInterval(alive);
        }
      } finally {
        busy = false;
      }
    })().catch((e: unknown) => {
      // Never what went wrong: it could hold the posting or the account.
      if (!res.headersSent) reply(e instanceof CapabilityDeniedError ? 403 : 500, {});
      else res.destroy();
    });
  });
}

const ACCOUNT_TRIES = 3;
/** The other end: asks a service at this address. */
export function codexAt(url: string, pause = 3_000): CodexPort {
  const post = async (path: string, sent: unknown, signal?: AbortSignal) => {
    const wait = AbortSignal.timeout(RUN_MS + 30_000);
    const res = await fetch(new URL(path, url), {
      method: 'POST',
      body: JSON.stringify(sent),
      signal: signal ? AbortSignal.any([signal, wait]) : wait,
    });
    if (!res.ok) throw new Error('codex_service');
    return (await res.json()) as unknown;
  };
  return {
    // One answer that got lost would end a whole pass. Without a full one nothing is sent, as before.
    async account() {
      for (let left = ACCOUNT_TRIES - 1; ; left--) {
        const r = await post('/account', {}).then(
          (v) => v as (AccessSnapshot & { taken_at: string }) | null,
          (e: unknown) => {
            if (!left) throw e;
            return null;
          },
        );
        if ((r?.account && r.limits) || !left) return r && { ...r, taken_at: new Date(r.taken_at) };
        await new Promise((done) => setTimeout(done, pause));
      }
    },
    async run(req, signal) {
      try {
        return (await post('/run', req, signal)) as WireOutcome;
      } catch (e) {
        if (signal?.aborted) return { ok: false, reason: 'cancelled' };
        throw e;
      }
    },
  };
}

/** Where the CLI may go: the sign-in and the plan. Not the address where usage is sold by the token. */
export const GATE_NAMES = ['auth.openai.com', 'chatgpt.com'];

/** A proxy that opens a line to these names on the usual port, and to nothing else. */
export function codexGate(
  names: readonly string[] = GATE_NAMES,
  open: (host: string) => ReturnType<typeof connect> = (host) => connect(443, host),
): Server {
  const gate = createServer((_req, res) => res.writeHead(403).end());
  gate.on('connect', (req, client, head) => {
    client.on('error', () => client.destroy());
    const host = names.find((n) => req.url === `${n}:443`);
    if (!host) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    const out = open(host);
    out.on('error', () => client.destroy());
    client.on('close', () => out.destroy());
    out.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      out.write(head);
      out.pipe(client).pipe(out);
    });
  });
  return gate;
}
