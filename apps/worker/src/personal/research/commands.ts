import { text } from 'node:stream/consumers';
import { leads, operationStore, verification, type TenantHandle } from '@wma/db';
import { readEmployer, type StructuredLlm } from '@wma/llm';
import { tidyIssues, type ReplyIssue } from '@wma/shared';
import { Standard } from '@wma/shared/research';
import { watched } from '../semantic';

/** What the owner does with employer research. Reading and comparing decide nothing. */

const out = (s: string) => process.stdout.write(`${s}\n`);
const count = (o: Record<string, number>) =>
  Object.entries(o)
    .sort()
    .map(([k, n]) => `${n} ${k.replaceAll('_', ' ')}`)
    .join(', ') || 'none';
const add = (o: Record<string, number>, k: string) => (o[k] = (o[k] ?? 0) + 1);

export class ResearchError extends Error {
  override name = 'EvaluationError';
}
async function input(): Promise<unknown> {
  try {
    return JSON.parse(await text(process.stdin));
  } catch {
    throw new ResearchError('give the file on standard input: ... < file.json');
  }
}
async function standardFrom(): Promise<Standard> {
  const r = Standard.safeParse(await input());
  if (r.success) return r.data;
  const i = r.error.issues[0]!;
  throw new ResearchError(`this is no standard: ${i.path.join('.') || 'file'}, ${i.message}`);
}

export async function researchStatus(h: TenantHandle, me: string): Promise<number> {
  const { employers, standard } = await verification.researchStatus(h, me);
  out(
    standard
      ? `standard         on since ${standard.since.toISOString()}, ${standard.sha256}`
      : 'standard         off. Research is shown and decides nothing',
  );
  for (const e of employers)
    out(`  ${e.name}: ${e.sources} pages, ${e.statements} statements, ${e.reader}`);
  return 0;
}

/** One dossier with the words of its pages, `{ "dossier": ..., "texts": { "s1": ... } }`. */
export async function researchImport(h: TenantHandle, me: string): Promise<number> {
  const { dossier, texts } = (await input()) as {
    dossier: unknown;
    texts: Record<string, string>;
  };
  try {
    const r = await verification.saveDossier(h, me, dossier, texts ?? {});
    out(r.saved ? 'kept. It decides nothing by itself' : 'there already');
    return 0;
  } catch (e) {
    if (e instanceof verification.DossierError) throw new ResearchError(e.message);
    if ((e as Error).name === 'ZodError') throw new ResearchError('this is no dossier');
    throw e;
  }
}

/** The open postings by the standard in force and by another one, side by side. Keeps nothing. */
export async function researchCompare(
  h: TenantHandle,
  me: string,
  now: () => Date,
): Promise<number> {
  const standard = await standardFrom();
  const deps = { now };
  const [from, to, moves]: Record<string, number>[] = [{}, {}, {}];
  const results: Record<string, Record<string, number>> = {};
  for (const l of await leads.openLeads(h, me, deps)) {
    const [a, b] = await verification.compareResearch(h, me, l.id, [null, standard], deps);
    add(from!, a!.outcome);
    add(to!, b!.outcome);
    if (a!.outcome !== b!.outcome) add(moves!, `${a!.outcome} > ${b!.outcome}`);
    const s = b!.sources.find((x) => x.source_id === b!.source_id)!;
    for (const f of s.findings)
      if (f.code.startsWith('research_')) add((results[f.subject ?? 'identity'] ??= {}), f.code);
  }
  out(`digest           ${verification.standardDigest(standard)}`);
  out(`without          ${count(from!)}`);
  out(`with             ${count(to!)}`);
  out(`changes          ${count(moves!)}`);
  for (const [k, r] of Object.entries(results).sort()) out(`  ${k}: ${count(r)}`);
  out('nothing was changed. To switch it on: evaluation research-on --reviewed DIGEST < file');
  return 0;
}

export async function researchOn(
  h: TenantHandle,
  me: string,
  reviewed: string | undefined,
): Promise<number> {
  const standard = await standardFrom();
  if (!reviewed || reviewed !== verification.standardDigest(standard))
    throw new ResearchError(
      'say --reviewed with the digest that `research-compare` printed for this very file',
    );
  await verification.setStandard(h, me, { standard, reviewed_sha256: reviewed });
  out('on. Every decision about an employer has to be made again');
  return 0;
}
export async function researchOff(h: TenantHandle, me: string): Promise<number> {
  await verification.setStandard(h, me, null);
  out('off. Research is shown and decides nothing');
  return 0;
}

/** Has Codex describe the employers whose pages were collected and not read. */
export async function readEmployers(
  h: TenantHandle,
  me: string,
  client: (dossierId: string) => StructuredLlm,
  o: { most: number; until: Date; now: () => Date; stopped: () => boolean; signal: AbortSignal },
): Promise<{
  read: number;
  outcomes: Record<string, number>;
  issues: ReplyIssue[];
  ended: string | null;
}> {
  const outcomes: Record<string, number> = {};
  const operations = operationStore(h, me);
  let issues: ReplyIssue[] = [];
  let read = 0;
  let tried = 0;
  for (const d of await verification.unreadDossiers(h, me)) {
    if (o.stopped() || o.signal.aborted) return { read, outcomes, issues, ended: 'stopped' };
    if (tried >= o.most) return { read, outcomes, issues, ended: 'enough_for_now' };
    if (o.now() >= o.until) return { read, outcomes, issues, ended: 'out_of_time' };
    tried++;
    const { llm, waits } = watched(client(d.id));
    const got = await readEmployer(llm, d.dossier, d.texts, { operations, signal: o.signal });
    issues = tidyIssues([...issues, ...(got.issues ?? [])]);
    if (!got.ok) {
      add(outcomes, waits() ? 'waiting' : got.reason);
      // It failed before and waits for the owner: nothing was asked, and the next one may do.
      if (waits()) tried--;
      if (waits() || got.reason === 'invalid_result') continue;
      // Anything else would go wrong with the next employer too.
      return { read, outcomes, issues, ended: got.reason };
    }
    read++;
    await verification.saveDossier(h, me, got.dossier, d.texts);
    add(outcomes, 'read');
    if (got.refused) outcomes.quotes_refused = (outcomes.quotes_refused ?? 0) + got.refused;
    if (got.left_out) outcomes.pages_left_out = (outcomes.pages_left_out ?? 0) + got.left_out;
  }
  return { read, outcomes, issues, ended: null };
}
