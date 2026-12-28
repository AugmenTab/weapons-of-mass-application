import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { TenantHandle } from '../src';
import { ledger, ownerProfile, verification } from '../src';
import { approveAll } from './profile-fixture';
import { addLead, GREENHOUSE, verifyAll } from './verification-fixture';

/** A made-up owner who is ready to apply, and a made-up opening that is verified. */
type Owner = { handle: TenantHandle; userId: string };
type Deps = { now: () => Date };
export const LEVER_ID = '00000000-0000-4000-8000-000000000001';
export const LEVER = {
  url: `https://jobs.lever.co/cedar/${LEVER_ID}`,
  tenant: 'lever:cedar',
  board: 'https://jobs.lever.co/cedar',
};
export const PDF = Buffer.from('%PDF-1.4\n% made up resume of Robin Placeholder\n%%EOF\n');
export const PDF_SHA256 = createHash('sha256').update(PDF).digest('hex');

/** Approves items beside what a section already has. An item with a known id replaces the old one. */
export async function approveMore(
  o: Owner,
  deps: Deps,
  section: 'facts' | 'preferences' | 'answers' | 'commercial',
  items: Record<string, unknown>[],
) {
  const s = await ownerProfile.getSection(o.handle, o.userId, section);
  const ids = items.map((i) => i.id as string);
  const sources = s.draft.items[0]!.sources;
  const all = [
    ...s.draft.items.filter((i) => !ids.includes(i.id)),
    ...items.map((i) => ({ state: 'stated', confidence: 'documented', sources, ...i })),
  ];
  const v = s.draft.version;
  await ownerProfile.saveDraft(
    o.handle,
    o.userId,
    section,
    { expected_version: v, items: all },
    deps,
  );
  await ownerProfile.approve(
    o.handle,
    o.userId,
    section,
    { expected_version: v + 1, expected_revision_id: s.approved!.id, item_ids: ids },
    deps,
  );
}
export const nameFact = (value = 'Robin Placeholder') => ({
  id: 'my-name',
  kind: 'identity',
  field: 'name',
  value,
});
export async function fileResume(
  o: Owner,
  root: string,
  deps: Deps,
  bytes: Buffer = PDF,
  display_name = 'resume.pdf',
) {
  const staged = await ledger.stageEvidence(root, Readable.from([bytes]), 'application/pdf');
  const f = await ledger.createEvidence(
    o.handle,
    o.userId,
    root,
    staged,
    {
      idempotency_key: `rq-${randomUUID()}`,
      domain: 'employment',
      label: 'resume',
      display_name,
    },
    deps,
  );
  return f.evidence_id;
}
export async function readyOwner(o: Owner, root: string, deps: Deps, at = GREENHOUSE) {
  await approveAll(o, deps.now);
  await approveMore(o, deps, 'facts', [
    nameFact(),
    { id: 'my-mail', kind: 'identity', field: 'email', value: 'robin@example.test' },
  ]);
  await approveMore(o, deps, 'answers', [
    {
      id: 'move',
      kind: 'answer',
      topic: 'other',
      question: 'Are you open to relocation?',
      answer: 'No',
    },
  ]);
  const resume = await fileResume(o, root, deps);
  const lead = await addLead(o, deps, at.url);
  const world = await verifyAll(o, deps, lead, at);
  const decision = await verification.verify(o.handle, o.userId, lead.id, deps);
  if (decision.standing !== 'verified') throw new Error(JSON.stringify(decision.result));
  return { lead, world, resume, decision: decision.id };
}
