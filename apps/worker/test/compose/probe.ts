import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { applications, createDb, discovery } from '@wma/db';
import { appConnection, personalPaths } from '@wma/db/ops';
import { approveMore, nameFact, PDF } from '../../../../packages/db/test/application-fixture';
import { approveAll } from '../../../../packages/db/test/profile-fixture';
import { addLead } from '../../../../packages/db/test/verification-fixture';

/**
 * The owner in the Compose checks. It uses the app over HTTP as a browser would, with the address
 * the owner sees. Only the long profile is saved without it, by the code that the app runs.
 */
const port = process.env.WMA_API_PORT!;
const origin = `http://127.0.0.1:${port}`;
const COOKIE = '/tmp/cookie';
function raw(method: string, path: string, body?: Buffer | string, type = 'application/json') {
  return new Promise<{ status: number; body: Buffer; cookie: string }>((done, fail) => {
    const cookie = existsSync(COOKIE) ? readFileSync(COOKIE, 'utf8') : '';
    const headers = { host: `127.0.0.1:${port}`, origin, cookie, 'content-type': type };
    const r = request({ host: 'app', port, method, path, headers }, (m) => {
      const set = m.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
      buffer(m).then((b) => done({ status: m.statusCode!, body: b, cookie: set }), fail);
    });
    r.on('error', fail);
    r.end(body);
  });
}
async function call<T>(method: string, path: string, data?: unknown): Promise<T> {
  const r = await raw(method, path, data === undefined ? undefined : JSON.stringify(data));
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${r.body.toString()}`);
  return JSON.parse(r.body.toString() || '{}') as T;
}
const file = async (label: string, name: string, bytes: Buffer) => {
  const q = new URLSearchParams({
    idempotency_key: `rq-${randomUUID()}`,
    domain: 'employment',
    label,
    name,
  });
  const r = await raw('POST', `/api/ledger/evidence?${q}`, bytes, 'application/pdf');
  if (r.status !== 201) throw new Error(`evidence ${r.status} ${r.body.toString()}`);
  return (JSON.parse(r.body.toString()) as { evidence_id: string }).evidence_id;
};
interface Shown {
  sources: { observations: { id: string; text: string | null }[] }[];
  evaluations: {
    effective: { action: string };
    result: {
      sources: {
        findings: {
          effect: string;
          evidence: { snapshot_id?: string; start: number; end: number }[];
        }[];
      }[];
    };
  }[];
}
interface Sending {
  packets: { id: string; sha256: string; body: { title: string; blocks: unknown[] } }[];
  attempts: { state: string; events: { state: string }[] }[];
  grant: { covers?: unknown } | null;
  last_pass: { counts: Record<string, number> } | null;
  waiting: unknown[];
}

const commands: Record<string, (...a: string[]) => Promise<unknown>> = {
  async signin() {
    const secret = readFileSync(
      personalPaths(process.env.WMA_HOME!).ownerSecretFile,
      'utf8',
    ).trim();
    const r = await raw('POST', '/auth/local/signin', JSON.stringify({ secret }));
    if (r.status === 200) writeFileSync(COOKIE, r.cookie);
    return { status: r.status };
  },
  /** One entry in the history with a PDF. */
  async record() {
    const { activity_id } = await call<{ activity_id: string }>('POST', '/api/ledger/activities', {
      idempotency_key: `rq-${randomUUID()}`,
      classification: { type: 'employment', variant: 'primary' },
      kind: 'application',
      new_organization: { display_name: 'Acorn Example' },
      new_opportunity: { role_title: 'Backend Engineer', url: 'https://acorn.example/jobs/101' },
      facts: {
        occurred: { precision: 'date', date: '2026-12-13' },
        result: 'submitted',
        method: 'online',
      },
    });
    const evidence_id = await file('receipt', 'receipt.pdf', PDF);
    await call('POST', `/api/ledger/activities/${activity_id}/evidence`, {
      idempotency_key: `rq-${randomUUID()}`,
      evidence_id,
      purpose: 'confirmation',
      attestation: 'Synthetic receipt',
    });
    return { activity_id, evidence_id };
  },
  /** An application that the owner enters by hand, with the address of the posting. */
  sent: (title, slug, n) =>
    call('POST', '/api/ledger/activities', {
      idempotency_key: `rq-${randomUUID()}`,
      classification: { type: 'employment', variant: 'primary' },
      kind: 'application',
      new_organization: { display_name: 'Alder Example' },
      new_opportunity: {
        role_title: title,
        url: `https://jobs.lever.co/${slug}/00000000-0000-4000-8000-0000000000a${n}`,
      },
      facts: {
        occurred: { precision: 'date', date: new Date().toISOString().slice(0, 10) },
        result: 'submitted',
        method: 'online',
      },
    }),
  /** What a pass of an earlier version left when it broke off after 24 openings. */
  async brokenpass() {
    const db = createDb(appConnection(personalPaths(process.env.WMA_HOME!))!.url);
    const { tenantId, userId } = (await db.localOwner())!;
    const o = { handle: db.forTenant(tenantId), userId };
    const deps = { now: () => new Date(Date.now() - 3_600_000) };
    const lead = await addLead(o, deps);
    const { run } = await discovery.claimRun(o.handle, userId, 'old-1', deps);
    await discovery.finishRun(o.handle, userId, run!, 'finished', deps);
    const pass = await applications.claimPass(o.handle, userId, deps);
    for (let i = 0; i < 24; i++)
      await applications.noteVisit(
        o.handle,
        userId,
        pass!,
        {
          lead_id: lead.id,
          opening_id: null,
          packet_id: null,
          result: 'needs_you',
          why: null,
          asks: [],
        },
        deps,
      );
    await db.close();
    return { visits: 24 };
  },
  async kept(activity_id, evidence_id) {
    const a = await raw('GET', `/api/ledger/activities/${activity_id}`);
    const e = await raw('GET', `/api/ledger/evidence/${evidence_id}/download`);
    return {
      status: [a.status, e.status],
      sha256: createHash('sha256').update(e.body).digest('hex'),
    };
  },
  /** A profile, a resume, and nothing that allows anything. */
  async profile() {
    const db = createDb(appConnection(personalPaths(process.env.WMA_HOME!))!.url);
    const o = (await db.localOwner())!;
    const owner = { handle: db.forTenant(o.tenantId), userId: o.userId };
    const deps = { now: () => new Date() };
    await approveAll(owner, deps.now);
    const email = { id: 'my-mail', kind: 'identity', field: 'email', value: 'robin@example.test' };
    await approveMore(owner, deps, 'facts', [nameFact(), email]);
    const answer = (id: string, question: string, said: string) => ({
      id,
      kind: 'answer',
      topic: 'other',
      question,
      answer: said,
    });
    await approveMore(owner, deps, 'answers', [
      answer('move', 'Are you open to relocation?', 'No'),
      answer('licence', 'Do you have a driving licence?', 'Yes'),
    ]);
    await db.close();
    return { resume: await file('resume', 'resume.pdf', PDF) };
  },
  /** An owner who takes no on-call work. */
  async nopager() {
    const db = createDb(appConnection(personalPaths(process.env.WMA_HOME!))!.url);
    const o = (await db.localOwner())!;
    const owner = { handle: db.forTenant(o.tenantId), userId: o.userId };
    const never = { id: 'oc', kind: 'workload', what: 'on_call', limit: null, beyond: 'exclude' };
    await approveMore(owner, { now: () => new Date() }, 'preferences', [never]);
    await db.close();
    return {};
  },
  async grant(per_day = '5') {
    const can = await call<{
      version: string;
      items: { section: string; id: string; asks: string }[];
    }>('GET', '/api/sending/grant/options');
    const items = can.items
      .filter((i) => !i.asks.includes('driving licence'))
      .map(({ section, id }) => ({ section, id }));
    const g = {
      employers: ['alder.example'],
      version: can.version,
      items,
      per_day: Number(per_day),
      days: 7,
    };
    return call('POST', '/api/sending/grant', g);
  },
  revoke: () => call('POST', '/api/sending/grant/revoke', {}),
  /** The owner's word for the prepared packet with this title. */
  async approve(title) {
    const { packets } = await call<Sending>('GET', '/api/sending');
    const p = packets.find((x) => x.body.title === title && !x.body.blocks.length)!;
    return call('POST', `/api/sending/packets/${p.id}/authorize`, { sha256: p.sha256 });
  },
  async leads() {
    const { leads } = await call<{ leads: { id: string; label: string }[] }>('GET', '/api/leads');
    return Object.fromEntries(leads.map((l) => [l.label, l.id]));
  },
  /** What the page of a lead shows: the outcome, and the words of the posting it rests on. */
  async decided(label) {
    const { leads } = await call<{ leads: { id: string; label: string }[] }>('GET', '/api/leads');
    const lead = await call<Shown>(
      'GET',
      `/api/leads/${leads.find((l) => l.label.includes(label!))!.id}`,
    );
    const { result, effective } = lead.evaluations[0]!;
    const texts = new Map(
      lead.sources.flatMap((s) => s.observations.map((o) => [o.id, o.text ?? ''])),
    );
    return {
      action: effective.action,
      because: result.sources.flatMap((s) =>
        s.findings
          .filter((f) => f.effect === 'reject')
          .flatMap((f) =>
            f.evidence.map((e) => texts.get(e.snapshot_id ?? '')?.slice(e.start, e.end)),
          ),
      ),
    };
  },
  /** What the owner sees, in short. */
  async show() {
    const s = await call<Sending>('GET', '/api/sending');
    const h = await call<{ items: { activity_id: string; evidence_count: number }[] }>(
      'GET',
      '/api/ledger/activities?domain=employment&kind=application',
    );
    return {
      attempts: s.attempts.map((a) => a.events.map((e) => e.state).join('>')).sort(),
      grant: !!s.grant?.covers,
      pass: s.last_pass && Object.fromEntries(Object.entries(s.last_pass.counts).sort()),
      waiting: s.waiting.length,
      history: h.items.map((i) => i.evidence_count).sort(),
    };
  },
  board: async () => (await fetch('http://board:8080/_got')).json(),
  set: async (to) => (await fetch('http://board:8080/_set', { method: 'POST', body: to })).json(),
};

const [name, ...rest] = process.argv.slice(2);
process.stdout.write(`${JSON.stringify(await commands[name!]!(...rest))}\n`);
