import { existsSync } from 'node:fs';
import { applications, createDb, leads, verification } from '@wma/db';
import { appConnection, NOT_READY, personalPaths, schemaReady, stopFlagPresent } from '@wma/db/ops';
import { FormStop, readForm, sendApplication, type ApplyDeps } from './apply';

export class ApplyError extends Error {
  override name = 'ApplyError';
}
const out = (s: string) => process.stdout.write(`${s}\n`);
/** At most this many in 24 hours, whatever was approved. */
export const PER_DAY = 5;
const refusal = (e: unknown): string => {
  if (e instanceof FormStop) return e.why;
  if (e instanceof applications.ApplicationRefusedError)
    return (e.detail ?? e.code).replaceAll('_', ' ');
  throw e;
};

export type Prepared =
  { packet: applications.PacketView; why: null } | { packet: null; why: string };
export async function prepare(d: ApplyDeps, leadId: string): Promise<Prepared> {
  const decision = await verification.currentDecision(d.handle, d.userId, leadId, d);
  if (decision?.standing !== 'verified' || !decision.result.destination)
    return { packet: null, why: 'the lead is not verified today' };
  const resume = await applications.latestResume(d.handle, d.userId);
  if (!resume) return { packet: null, why: 'file your resume as evidence first, as a PDF' };
  try {
    const form = await readForm(d, decision.result.destination);
    const packet = await applications.prepare(
      d.handle,
      d.userId,
      { lead_id: leadId, decision_id: decision.id, form, resume_evidence_id: resume },
      d,
    );
    return { packet, why: null };
  } catch (e) {
    return { packet: null, why: refusal(e) };
  }
}
export const sayPrepared = (p: Prepared): string[] =>
  p.packet
    ? [
        `prepared version ${p.packet.revision}. Nothing was sent. Look at it in the app.`,
        ...p.packet.body.blocks.map((b) => `  open: ${b.code.replaceAll('_', ' ')}`),
      ]
    : [`not prepared: ${p.why}`];

/** Settles and files what a crash left open, then sends every packet the owner approved, one by one. */
export async function sendApproved(d: ApplyDeps, per_day = PER_DAY): Promise<string[]> {
  const said = (await applications.recover(d.handle, d.userId, d)).map(
    (r) => `broke off earlier: ${r.state.replaceAll('_', ' ')}`,
  );
  for (const r of await applications.fileMissingReceipts(d.handle, d.userId, d.evidenceRoot, d))
    said.push(r.filed ? 'filed a receipt that was missing' : 'a receipt could not be filed yet');
  for (const p of await applications.listPackets(d.handle, d.userId, d)) {
    if (!p.authorization || d.stopped()) continue;
    try {
      const s = await sendApplication(d, { authorization_id: p.authorization.id, per_day });
      said.push(
        `${s.state.replaceAll('_', ' ')}${s.detail ? `: ${s.detail.replaceAll('_', ' ')}` : ''}`,
      );
    } catch (e) {
      said.push(`not sent: ${refusal(e)}`);
    }
  }
  return said.length ? said : ['nothing is approved'];
}

/** Forms opened in one pass at most. */
const MAX_FORMS = 25;
const NOT_NOW = {
  grant: 'off: there is no standing permission, or it no longer covers anything',
  pass: 'nothing new since the last pass',
  lost: 'another run has taken this pass over',
  stopped: 'stopped',
};
type Outcome = Omit<applications.Visit, 'lead_id' | 'opening_id'>;
/** What an open point is about: the question, without what the page may have filled in. */
const asksOf = (b: applications.PacketBody): string[] =>
  b.blocks.flatMap((x) => {
    const asks = b.form.fields.find((f) => f.id === x.field_id)?.label ?? x.code;
    return [asks.replaceAll('_', ' ')];
  });
/** One opening, start to end. */
async function visit(d: ApplyDeps, leadId: string, pass: applications.PassHold): Promise<Outcome> {
  let packet_id: string | null = null;
  try {
    const p = await prepare(d, leadId);
    if (!p.packet) return { packet_id, result: 'not_prepared', why: p.why, asks: [] };
    packet_id = p.packet.id;
    if (p.packet.body.blocks.length)
      return { packet_id, result: 'needs_you', why: null, asks: asksOf(p.packet.body) };
    const { id } = await applications.authorizeByGrant(d.handle, d.userId, packet_id, pass, d);
    const s = await sendApplication(d, { authorization_id: id, per_day: PER_DAY });
    const why = s.detail?.replaceAll('_', ' ') ?? null;
    return { packet_id, result: s.state, why, asks: [] };
  } catch (e) {
    if (e instanceof applications.ApplicationRefusedError)
      return { packet_id, result: 'not_sent', why: refusal(e), asks: e.asks };
    if (e instanceof FormStop) return { packet_id, result: 'not_sent', why: e.why, asks: [] };
    return { packet_id, result: 'failed', why: null, asks: [] };
  }
}
/**
 * One pass without the owner, after a discovery run: prepares verified openings, asks the standing
 * permission for each, and sends what it covers. One that fails costs only itself. Those that had
 * no turn yet come first, then those whose turn was longest ago, so none waits behind the others.
 */
export async function sendCovered(d: ApplyDeps, max = MAX_FORMS): Promise<string[]> {
  const { handle: h, userId } = d;
  // Leftovers of a crash are settled whether or not anything may be sent.
  await applications.recover(h, userId, d);
  await applications.fileMissingReceipts(h, userId, d.evidenceRoot, d);
  const covers = async () => !!(await applications.currentGrant(h, userId, d))?.covers;
  if (!(await covers())) return [NOT_NOW.grant];
  if (d.stopped()) return [NOT_NOW.stopped];
  const pass = await applications.claimPass(h, userId, d);
  if (!pass) return [NOT_NOW.pass];

  const counts: Record<string, number> = {};
  const count = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);
  const tried = new Set(
    (await applications.listAttempts(h, userId))
      .filter((a) => a.state !== 'not_sent')
      .map((a) => a.opening_id),
  );
  const found = new Map<string, { lead_id: string; opening_id: string | null }>();
  for (const lead of (await leads.listLeads(h, userId, d)).reverse()) {
    try {
      const v = await verification.currentDecision(h, userId, lead.id, d);
      const opening = v?.standing === 'verified' ? v.result.opening_id : null;
      if (!opening || found.has(opening)) continue;
      count('verified');
      if (tried.has(opening)) count('already_tried');
      else found.set(opening, { lead_id: lead.id, opening_id: opening });
    } catch {
      found.set(lead.id, { lead_id: lead.id, opening_id: null });
    }
  }
  const turns = await applications.lastTurns(h, userId);
  const queue = [...found]
    // One that broke off goes on where it was.
    .filter(([key]) => turns.get(key)?.pass !== pass.id)
    .sort(([a], [b]) => (turns.get(a)?.at ?? 0) - (turns.get(b)?.at ?? 0));
  let full = false;
  for (const [, at] of queue) {
    if (d.stopped()) return [NOT_NOW.stopped];
    if (!(await covers())) return [NOT_NOW.grant];
    // Before the form is opened, so that a worker that takes over knows about it.
    if (at.opening_id && !full) {
      const form = await applications.takeForm(h, userId, pass, max, d);
      if (form === 'lost') return [NOT_NOW.lost];
      full = form === 'spent';
    }
    if (at.opening_id && full) {
      count('left_for_next_time');
      continue;
    }
    const became: Outcome = at.opening_id
      ? await visit(d, at.lead_id, pass)
      : { packet_id: null, result: 'failed', why: 'the lead could not be read', asks: [] };
    if (!(await applications.noteVisit(h, userId, pass, { ...at, ...became }, d)))
      return [NOT_NOW.lost];
    // Nothing more can be sent today, so no other form is opened for it.
    if (became.why === 'daily limit') full = true;
  }
  if (!(await applications.finishPass(h, userId, pass, counts, d))) return [NOT_NOW.lost];
  const all = Object.entries((await applications.latestPass(h, userId))!.counts);
  return all.length
    ? all.map(([k, n]) => `${k.replaceAll('_', ' ')}: ${n}`)
    : ['no verified opening'];
}

export async function main(argv: string[], stopped: boolean): Promise<number> {
  const [command, lead] = argv;
  const known =
    ['send', 'auto', 'status'].includes(command ?? '') || (command === 'prepare' && lead);
  if (!known) {
    out('usage: docker compose run --rm applications <prepare LEAD_ID|send|auto|status>');
    return 2;
  }
  if (stopped && command !== 'status') {
    out('the stop flag is present; nothing was opened or sent');
    return 0;
  }
  const paths = personalPaths(process.env.WMA_HOME!);
  const at = appConnection(paths);
  if (!at) throw new ApplyError('there is no personal instance yet; run docker compose up -d');
  if (!schemaReady(paths)) throw new ApplyError(NOT_READY);
  const busy = () => existsSync(paths.maintenanceFile) || !schemaReady(paths);
  if (busy() && command !== 'status') {
    out('a backup is running; try again later');
    return 0;
  }
  const db = createDb(at.url);
  try {
    const owner = await db.localOwner();
    if (!owner) throw new ApplyError('no owner yet; run docker compose up -d');
    const handle = db.forTenant(owner.tenantId);
    if (command === 'status') {
      const all = await applications.listAttempts(handle, owner.userId);
      if (!all.length) out('no attempt yet');
      for (const a of all)
        out(`${a.events[0]!.at} ${a.events.map((e) => e.state.replaceAll('_', ' ')).join(' > ')}`);
      return 0;
    }
    const d: ApplyDeps = {
      handle,
      userId: owner.userId,
      evidenceRoot: paths.filesDir,
      now: () => new Date(),
      stopped: () => stopFlagPresent() || busy(),
    };
    const said =
      command === 'send'
        ? await sendApproved(d)
        : command === 'auto'
          ? await sendCovered(d)
          : sayPrepared(await prepare(d, lead!));
    said.forEach(out);
    return 0;
  } finally {
    await db.close();
  }
}
