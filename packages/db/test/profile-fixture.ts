import type { TenantHandle } from '../src';
import { ownerProfile } from '../src';

/** A fictional owner. Every name, date and rule here is made up. */
export const CV = `Robin Placeholder
robin@example.test

Experience
Engineer, Example Mill (Jan 2020 – Mar 2022)
Clerk at Sample Shop, 2018 - 2019

Skills
Haskell, SQL
`;

type Owner = { handle: TenantHandle; userId: string };
type Item = Record<string, unknown>;

export const base = (source_id: string) => ({
  state: 'stated',
  confidence: 'documented',
  sources: [{ source_id }],
});

/** One of each thing the sections can hold, with sentinel words where nothing may leak. */
export function sampleSections(source: string): Record<string, Item[]> {
  const b = base(source);
  const p = (start: string, end: string | null) => ({ start, end });
  return {
    facts: [
      {
        ...b,
        id: 'job-1',
        kind: 'employment',
        organization: 'Example Mill',
        title: 'Engineer',
        arrangement: 'salaried',
        engineering: true,
        employed: p('2020-01-01', '2022-04-01'),
        active: [p('2020-01-01', '2022-01-01')],
        away: [{ period: p('2021-03-01', '2021-04-01'), reason: 'furlough' }],
        private_note: 'SENTINEL-NOTE',
      },
      {
        ...b,
        id: 'skill-1',
        kind: 'experience',
        competency: 'Haskell',
        basis: 'paid_production',
        authorship: 'independent',
        periods: [p('2020-01-01', '2022-01-01')],
        approved_wording: 'Two years of production Haskell.',
        disclosure: 'public',
      },
      {
        ...b,
        id: 'project-1',
        kind: 'project',
        name: 'Tiny Parser',
        description: null,
        technologies: ['Haskell'],
        basis: 'personal_project',
        authorship: 'independent',
        period: p('2024-01', '2024-03'),
      },
      {
        ...b,
        id: 'gap-1',
        kind: 'experience',
        state: 'absent',
        competency: 'Kubernetes',
        basis: 'paid_production',
        authorship: 'unknown',
        periods: [],
      },
    ],
    preferences: [
      { ...b, id: 'home', kind: 'location', fully_remote: true, home: 'OH', portability: ['ME'] },
      { ...b, id: 'out', kind: 'exclusions', undisclosed_party: true, unrelated_labor: true },
      {
        ...b,
        id: 'pay',
        kind: 'compensation',
        channel: 'agency',
        arrangement: 'any',
        employer: null,
        minimum: { amount: '12345', currency: 'USD' },
        basis: 'base',
        period: 'year',
        private_note: 'SENTINEL-FLOOR',
      },
    ],
    answers: [
      {
        ...b,
        id: 'a1',
        kind: 'answer',
        state: 'unknown',
        topic: 'sponsorship',
        question: null,
        answer: null,
      },
    ],
    principles: [
      {
        ...b,
        id: 'p1',
        kind: 'principle',
        label: 'SENTINEL-PRINCIPLE',
        category: 'neutral_a',
        rules: [{ relation: 'own_activity', stance: 'exclude' }],
      },
    ],
    employers: [
      {
        ...b,
        id: 'e1',
        kind: 'precedent',
        organization: 'Example Mill',
        division: null,
        topic: 'neutral_a',
        decision: 'allow',
        rationale: 'SENTINEL-RATIONALE',
        effective_from: '2026-01-01',
        expires_on: null,
      },
    ],
    commercial: [
      {
        ...b,
        id: 'c1',
        kind: 'client_evidence',
        topic: 'haskell',
        wording: 'Shipped a Haskell service for a client.',
        fact_id: 'skill-1',
        client_approved: true,
      },
      {
        ...b,
        id: 'c2',
        kind: 'client_evidence',
        topic: 'dsl',
        wording: 'SENTINEL-HOBBY',
        fact_id: 'project-1',
        client_approved: true,
      },
      {
        ...b,
        id: 'c3',
        kind: 'restriction',
        topic: 'confidentiality',
        description: 'SENTINEL-LIMIT',
      },
    ],
  };
}

/** Saves and approves every section, as the owner would one by one. */
export async function approveAll(o: Owner, now: () => Date): Promise<string> {
  const source = await ownerProfile.addSource(o.handle, o.userId, {
    kind: 'document',
    label: 'Synthetic letter',
  });
  for (const [name, items] of Object.entries(sampleSections(source.id))) {
    const section = name as 'facts';
    await ownerProfile.saveDraft(
      o.handle,
      o.userId,
      section,
      { expected_version: 0, items },
      { now },
    );
    await ownerProfile.approve(
      o.handle,
      o.userId,
      section,
      {
        expected_version: 1,
        expected_revision_id: null,
        item_ids: items.map((i) => i.id as string),
      },
      { now },
    );
  }
  return source.id;
}
