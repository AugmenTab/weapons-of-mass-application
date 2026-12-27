import { existsSync } from 'node:fs';
import { applications, createDb, verification } from '@wma/db';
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
  if (e instanceof applications.ApplicationRefusedError) return e.code.replaceAll('_', ' ');
  throw e;
};

export async function prepare(d: ApplyDeps, leadId: string): Promise<string[]> {
  const decision = await verification.currentDecision(d.handle, d.userId, leadId, d);
  if (decision?.standing !== 'verified' || !decision.result.destination)
    return ['not prepared: the lead is not verified today'];
  const resume = await applications.latestResume(d.handle, d.userId);
  if (!resume) return ['not prepared: file your resume as evidence first, as a PDF'];
  try {
    const form = await readForm(d, decision.result.destination);
    const p = await applications.prepare(
      d.handle,
      d.userId,
      { lead_id: leadId, decision_id: decision.id, form, resume_evidence_id: resume },
      d,
    );
    const open = p.body.blocks.map((b) => `  open: ${b.code.replaceAll('_', ' ')}`);
    return [`prepared version ${p.revision}. Nothing was sent. Look at it in the app.`, ...open];
  } catch (e) {
    return [`not prepared: ${refusal(e)}`];
  }
}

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

export async function main(argv: string[], stopped: boolean): Promise<number> {
  const [command, lead] = argv;
  const known = command === 'send' || command === 'status' || (command === 'prepare' && lead);
  if (!known) {
    out('usage: pnpm personal:apply <prepare <lead>|send|status>');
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
    (command === 'send' ? await sendApproved(d) : await prepare(d, lead!)).forEach(out);
    return 0;
  } finally {
    await db.close();
  }
}
