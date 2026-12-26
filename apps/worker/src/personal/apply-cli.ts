import { existsSync } from 'node:fs';
import { applications, createDb, leads, verification } from '@wma/db';
import { appUrl, personalPaths, readPersonalConfig, stopFlagPresent } from '@wma/db/ops';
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
      said.push(`${s.state.replaceAll('_', ' ')}${s.detail ? `: ${s.detail}` : ''}`);
    } catch (e) {
      said.push(`not sent: ${refusal(e)}`);
    }
  }
  return said.length ? said : ['nothing is approved'];
}

/** Forms opened in one pass at most. */
const MAX_FORMS = 25;
const NOT_NOW: Record<string, string> = {
  grant: 'off: there is no standing permission, or it no longer covers anything',
  pass: 'nothing new since the last pass',
  stopped: 'stopped',
};
/**
 * One pass without the owner, after a discovery run: prepares every verified opening, asks the
 * standing permission for each, and sends what it covers. One that fails costs only itself.
 */
export async function sendCovered(d: ApplyDeps): Promise<string[]> {
  const { handle: h, userId } = d;
  // Leftovers of a crash are settled whether or not anything may be sent.
  await applications.recover(h, userId, d);
  await applications.fileMissingReceipts(h, userId, d.evidenceRoot, d);
  if (!(await applications.currentGrant(h, userId, d))?.covers) return [NOT_NOW.grant!];
  if (d.stopped()) return [NOT_NOW.stopped!];
  const pass = await applications.claimPass(h, userId, d);
  if (!pass) return [NOT_NOW.pass!];

  const counts: Record<string, number> = {};
  const count = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);
  const seen = new Set(
    (await applications.listAttempts(h, userId))
      .filter((a) => a.state !== 'not_sent')
      .map((a) => a.opening_id),
  );
  let forms = 0;
  for (const lead of (await leads.listLeads(h, userId, d)).reverse()) {
    if (d.stopped()) return [NOT_NOW.stopped!];
    try {
      const v = await verification.currentDecision(h, userId, lead.id, d);
      const opening = v?.standing === 'verified' ? v.result.opening_id : null;
      if (!opening) continue;
      count('verified');
      if (seen.has(opening)) {
        count('already_tried');
        continue;
      }
      seen.add(opening);
      if (++forms > MAX_FORMS) {
        count('left_for_next_time');
        continue;
      }
      const p = await prepare(d, lead.id);
      if (!p.packet) {
        count(`not_prepared.${p.why}`);
        continue;
      }
      if (p.packet.body.blocks.length) {
        count('needs_you');
        continue;
      }
      const { id } = await applications.authorizeByGrant(h, userId, p.packet.id, d);
      const s = await sendApplication(d, { authorization_id: id, per_day: PER_DAY });
      count(s.state);
    } catch (e) {
      const known = e instanceof FormStop || e instanceof applications.ApplicationRefusedError;
      count(known ? `not_sent.${refusal(e)}` : 'failed');
    }
  }
  await applications.finishPass(h, userId, pass, counts, d);
  return Object.entries(counts).length
    ? Object.entries(counts).map(([k, n]) => `${k.replaceAll('_', ' ')}: ${n}`)
    : ['no verified opening'];
}

export async function main(argv: string[], stopped: boolean): Promise<number> {
  const [command, lead] = argv;
  const known =
    ['send', 'auto', 'status'].includes(command ?? '') || (command === 'prepare' && lead);
  if (!known) {
    out('usage: pnpm personal:apply <prepare <lead>|send|auto|status>');
    return 2;
  }
  if (stopped && command !== 'status') {
    out('the stop flag is present; nothing was opened or sent');
    return 0;
  }
  const paths = personalPaths(process.env.WMA_HOME!);
  const cfg = readPersonalConfig(paths);
  if (!cfg) throw new ApplyError('there is no personal instance yet; run pnpm personal:up');
  const busy = () => existsSync(paths.maintenanceFile);
  if (busy() && command !== 'status') {
    out('a backup is running; try again later');
    return 0;
  }
  const db = createDb(appUrl(cfg));
  try {
    const owner = await db.localOwner();
    if (!owner) throw new ApplyError('no owner yet; run pnpm personal:up');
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
