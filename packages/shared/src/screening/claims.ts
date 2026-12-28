import type { Capture, Residence, ScreeningPolicy } from './contract';
import { absent, excerpts, type EvidenceRef, type Finding } from './findings';

/** `weak` is a general yes that a specific exception may narrow. */
export function answer(r: Residence, state: string): 'yes' | 'weak' | 'no' | null {
  switch (r.rule) {
    case 'anywhere_us':
      return 'weak';
    case 'only':
      return r.states.includes(state) ? 'yes' : 'no';
    case 'except':
      return r.states.includes(state) ? 'no' : 'weak';
    case 'including':
      return r.states.includes(state) ? 'yes' : null;
    case 'outside_us':
      return 'no';
    case 'unspecified':
      return null;
  }
}

/** Whether the listing's own words let somebody living in a state do the job. */
export function eligibility(c: Capture, state: string): 'yes' | 'no' | 'conflict' | 'unknown' {
  const said = new Set(c.location.employer.map((l) => answer(l.residence, state)));
  const abroad = c.location.employer.some((l) => l.residence.rule === 'outside_us');
  if (said.has('no')) return said.has('yes') || (abroad && said.has('weak')) ? 'conflict' : 'no';
  return said.has('yes') || said.has('weak') ? 'yes' : 'unknown';
}

function workMode(c: Capture): 'remote' | 'attended' | 'conflict' | 'unknown' {
  const modes = new Set(c.location.employer.map((l) => l.mode));
  const attended = modes.has('hybrid') || modes.has('onsite');
  if (modes.has('remote')) return attended ? 'conflict' : 'remote';
  return attended ? 'attended' : 'unknown';
}

/** The listing itself confirms fully remote work from the home state. */
export const confirmsRemote = (c: Capture, home: string): boolean =>
  workMode(c) === 'remote' && eligibility(c, home) === 'yes';

/**
 * The remote rule on what the listing says about location. Badges and labels are never read: they
 * can neither confirm remote work nor soften an exclusion.
 */
export function screenLocation(source_id: string, c: Capture, policy: ScreeningPolicy): Finding[] {
  if (!policy.remote.required) return [];
  const mode = workMode(c);
  const home = eligibility(c, policy.remote.home);
  const evidence = excerpts(
    source_id,
    c.location.employer.flatMap((l) => l.evidence),
  );
  if (mode === 'attended' || home === 'no') return [{ code: 'remote', effect: 'reject', evidence }];
  if (mode === 'remote' && home === 'yes') return [];
  if (evidence.length) return [{ code: 'remote_unconfirmed', effect: 'review', evidence }];
  const here: EvidenceRef = { kind: 'observation', source_id, observation_id: c.snapshot_id };
  return c.completeness === 'complete'
    ? [
        {
          code: 'remote_unconfirmed',
          effect: 'review',
          evidence: absent(
            source_id,
            c.absences.filter((a) => a.topic === 'location'),
          ),
        },
      ]
    : [{ code: 'remote_unconfirmed', effect: 'note', evidence: [here] }];
}

export interface ScreeningWarning {
  code: 'portability';
  states: string[];
  evidence: EvidenceRef[];
}

/** Other states of interest the listing rules out. Information only. */
export function portabilityWarnings(
  source_id: string,
  c: Capture,
  policy: ScreeningPolicy,
): ScreeningWarning[] {
  if (!policy.remote.required) return [];
  const states = [...new Set(policy.remote.portability)]
    .filter((s) => eligibility(c, s) === 'no')
    .sort();
  const evidence = excerpts(
    source_id,
    c.location.employer.flatMap((l) => l.evidence),
  );
  return states.length ? [{ code: 'portability', states, evidence }] : [];
}

/** The advertised title and the role's own title must state the same seniority. */
export function screenTitles(source_id: string, c: Capture): Finding[] {
  const { advertised, role } = c.titles;
  if (!advertised || !role || advertised.seniority === role.seniority) return [];
  const evidence = excerpts(source_id, [...advertised.evidence, ...role.evidence]);
  return [{ code: 'seniority', effect: 'review', evidence }];
}
