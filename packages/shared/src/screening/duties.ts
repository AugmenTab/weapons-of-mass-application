import { LABOR_KINDS, type Capture, type Duty, type ScreeningPolicy } from './contract';
import { excerpts, type Finding } from './findings';

const isLabor = (d: Duty) => (LABOR_KINDS as readonly string[]).includes(d.kind);

/** Statements that disagree about one duty leave its obligation unclear, never settled. */
function obligationOf(d: Duty): 'required' | 'optional' | 'unclear' {
  const said = new Set(d.statements.map((s) => s.obligation));
  if (said.has('required')) return said.has('optional') ? 'unclear' : 'required';
  return said.has('unclear') ? 'unclear' : 'optional';
}

/** Whether the duty needs presence somewhere; `unclear` when the text leaves it open. */
function presenceOf(d: Duty): 'in_person' | 'unclear' | 'none' {
  if (d.kind === 'office_attendance') return 'in_person';
  const said = new Set(d.statements.map((s) => s.attendance));
  if (said.has('in_person')) return said.has('remote') ? 'unclear' : 'in_person';
  if (said.has('unclear')) return 'unclear';
  // These happen at a place, so a text that does not say how leaves the question open.
  const placed = isLabor(d) || d.kind === 'site_visit' || d.kind === 'field_observation';
  return placed && !said.has('remote') ? 'unclear' : 'none';
}

/**
 * Required unrelated operational labor and required office attendance are exclusions, whatever the
 * frequency, pay or stated reason. Other required presence, and unclear obligations, need review.
 */
export function screenDuties(source_id: string, c: Capture, policy: ScreeningPolicy): Finding[] {
  const findings: Finding[] = [];
  for (const d of c.duties) {
    const obligation = obligationOf(d);
    if (obligation === 'optional') continue;
    const evidence = excerpts(
      source_id,
      d.statements.flatMap((s) => s.evidence),
    );
    const push = (code: Finding['code'], effect: Finding['effect'] = 'review') =>
      findings.push({ code, effect, evidence, duty: d.kind });

    const labor = policy.exclusions.unrelated_labor && isLabor(d);
    const presence = policy.remote.required ? presenceOf(d) : 'none';
    if (policy.exclusions.unrelated_labor && d.kind === 'unclassified') push('duty_unclear');
    if (obligation === 'unclear') {
      if (labor || presence !== 'none') push('obligation');
      continue;
    }
    if (labor) push('unrelated', 'reject');
    if (d.kind === 'office_attendance' && presence !== 'none') push('remote', 'reject');
    else if (presence !== 'none') push('attendance');
  }
  return findings;
}

/**
 * Whether the listing says nobody has to do this duty. The catch-all kind never matches: two
 * unnamed kinds of labor are not known to be the same one.
 */
export function statesOptional(c: Capture, kind: Duty['kind'] | undefined): boolean {
  if (!kind || kind === 'other_operational_labor') return false;
  return c.duties.some((d) => d.kind === kind && obligationOf(d) === 'optional');
}
