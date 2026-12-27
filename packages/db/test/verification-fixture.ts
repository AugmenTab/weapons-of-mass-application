import type { TenantHandle } from '../src';
import { leads, verification } from '../src';
import { key, LEAD, LINES, posting } from './lead-fixture';

type Owner = { handle: TenantHandle; userId: string };
type Deps = { now: () => Date };
export const BOARD = 'https://boards.greenhouse.io/juniper/jobs/42';
export const SITE_TEXT = `Juniper Example careers
Open jobs are at https://boards.greenhouse.io/juniper only.
We make paper.`;
export const REGISTER_TEXT = 'Juniper Example Ltd is a registered company.';

/** A read lead from the employer's board. */
export async function addLead(
  o: Owner,
  deps: Deps,
  url: string | null = BOARD,
  role: 'self_hiring_employer' | 'recruiting_firm' = 'self_hiring_employer',
) {
  const p = posting(LINES);
  const { id } = await leads.createLead(
    o.handle,
    o.userId,
    { request_key: key(), label: 'Synthetic', context: LEAD, source: { role, url }, text: p.text },
    deps,
  );
  const l = await leads.getLead(o.handle, o.userId, id, deps);
  const s = l.sources[0]!;
  await leads.saveExtraction(o.handle, o.userId, s.observations[0]!.id, {
    expected_revision: 0,
    extraction: p.extraction,
  });
  return { id, source: s.id, obs: s.observations[0]!.id };
}
export async function addEvidence(o: Owner, deps: Deps, leadId: string, url: string, text: string) {
  const s = await leads.addSource(o.handle, o.userId, leadId, {
    role: 'unknown',
    purpose: 'evidence',
    url,
  });
  const { id } = await leads.observe(
    o.handle,
    o.userId,
    s.id,
    { request_key: key(), method: 'manual', text },
    deps,
  );
  return { source: s.id, obs: id };
}
export const base = (observation_id: string, quote: string) => ({
  evidence: [{ observation_id, quote }],
  confidence: 'high',
  effective_from: null,
  effective_until: null,
  expires_on: '2027-06-01',
  note: null,
});
/** Links the lead to a new opening and records everything a verified opening needs. */
export const GREENHOUSE = {
  url: BOARD,
  tenant: 'greenhouse:juniper',
  board: 'https://boards.greenhouse.io/juniper',
};
export async function verifyAll(
  o: Owner,
  deps: Deps,
  lead: Awaited<ReturnType<typeof addLead>>,
  at = GREENHOUSE,
) {
  const { handle: h, userId: u } = o;
  const org = (
    await verification.createOrganization(h, u, {
      name: 'Juniper Example',
      domain: 'juniper.example',
    })
  ).id;
  const opening = (
    await verification.createOpening(h, u, {
      organization_id: org,
      title: 'Tools Engineer',
      requisition: 'R-42',
      division: null,
    })
  ).id;
  await verification.linkSource(h, u, lead.source, {
    opening_id: opening,
    expected_opening_id: null,
    reason: 'Same requisition',
  });
  const site = await addEvidence(
    o,
    deps,
    lead.id,
    'https://juniper.example/careers',
    SITE_TEXT.replace(GREENHOUSE.board, at.board),
  );
  const register = await addEvidence(
    o,
    deps,
    lead.id,
    'https://register.example.org/juniper',
    REGISTER_TEXT,
  );
  const add = (c: object) => verification.recordCheck(h, u, c);
  const listing = base(lead.obs, 'Fully remote. Ohio residents are eligible.');
  await add({
    ...base(register.obs, REGISTER_TEXT),
    topic: 'identity',
    organization_id: org,
    says: 'confirmed',
  });
  await add({
    ...base(site.obs, `Open jobs are at ${at.board} only.`),
    topic: 'board',
    organization_id: org,
    tenant: at.tenant,
    says: 'endorsed',
  });
  await add({ ...listing, topic: 'vacancy', opening_id: opening, says: 'open' });
  await add({
    ...listing,
    topic: 'route',
    opening_id: opening,
    url: `${at.url}?token=SENTINEL`,
    says: 'available',
  });
  await add({ ...listing, topic: 'burden', opening_id: opening, items: [], later_stages: 'known' });
  await add({
    ...base(register.obs, 'registered company'),
    topic: 'conduct',
    organization_id: org,
    division: null,
    category: 'neutral_a',
    relation: 'none_found',
    period: 'current',
    role_contributes: 'no',
  });
  return { org, opening, site, register };
}
