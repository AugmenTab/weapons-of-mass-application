import { ownerProfile } from '@wma/db';
import type { TestTenant } from '../helpers';

const stated = { state: 'stated', confidence: 'documented' };
/** An owner with made-up work, wishes and one principle, all approved. */
export async function approve(t: TestTenant, deps: { now: () => Date }) {
  const { id } = await ownerProfile.addSource(t.handle, t.userId, {
    kind: 'document',
    label: 'Synthetic letter',
  });
  const b = { ...stated, sources: [{ source_id: id }] };
  const paid = { basis: 'paid_production', authorship: 'independent' };
  const sections: Record<string, Record<string, unknown>[]> = {
    facts: [
      {
        ...b,
        ...paid,
        id: 'haskell',
        kind: 'experience',
        competency: 'Haskell',
        periods: [{ start: '2018-01-01', end: '2022-01-01' }],
      },
    ],
    preferences: [
      { ...b, id: 'home', kind: 'location', fully_remote: true, home: 'OH', portability: [] },
      { ...b, id: 'out', kind: 'exclusions', undisclosed_party: true, unrelated_labor: true },
      { ...b, id: 'oc', kind: 'workload', what: 'on_call', limit: null, beyond: 'exclude' },
    ],
    principles: [
      {
        ...b,
        id: 'p1',
        kind: 'principle',
        label: 'Synthetic principle',
        category: 'neutral_a',
        rules: [{ relation: 'own_activity', stance: 'exclude' }],
      },
    ],
  };
  for (const [section, items] of Object.entries(sections)) {
    const name = section as 'facts';
    await ownerProfile.saveDraft(t.handle, t.userId, name, { expected_version: 0, items }, deps);
    await ownerProfile.approve(
      t.handle,
      t.userId,
      name,
      {
        expected_version: 1,
        expected_revision_id: null,
        item_ids: items.map((i) => i.id as string),
      },
      deps,
    );
  }
}
