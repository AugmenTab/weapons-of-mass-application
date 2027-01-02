import type { Assessment } from '@wma/shared/research';
import { words } from '../profile/fields';
import type { Verification } from './verification';

const RESULT: Record<Assessment['result'], string> = {
  violation: 'Shown: your rule excludes it',
  ambiguous: 'Something was found that only you can judge',
  contradictory: 'Sources disagree',
  adequate: 'Enough was read, and nothing of the kind was found',
  insufficient: 'Not enough was read to say',
};
const WHY: Record<string, string> = {
  shown: 'Shown by',
  sources_disagree: 'These do not agree',
  not_settled: 'Alleged, not settled',
  not_current: 'Not shown to go on today',
  unclear_words: 'The words can be read either way',
  extent_unclear: 'Small, or of unknown extent',
  about_another_entity: 'About a parent, a subsidiary or somebody unclear',
  field_asks: 'Your standard asks you about this kind of activity',
  your_rule_asks: 'Your rule asks you to decide',
  no_rule_for_relation: 'Your principle has no rule for this connection',
  role_contribution: 'It is not shown that this role would contribute',
  division_unknown: 'About one division, and the opening’s is not known',
  needs_independent_evidence: 'Only an interested party says so',
  few_employer_pages: 'Too few of its own pages were read in full',
  few_independent_pages: 'Too few pages by others were read in full',
  identity_not_shown: 'Nobody else shows who this employer is',
  parent_not_read: 'Its parent was not looked at',
  not_covered: 'Not covered',
  no_requirement: 'Your standard says nothing about this principle',
  reader_not_accepted: 'Your standard does not accept who read it',
  out_of_date: 'Read too long ago',
  denied: 'The words deny it',
  side_matter: 'Only a side matter',
  in_the_past: 'In the past',
  incidental: 'Only an incidental connection',
  other_division: 'About another division',
};
const SAYS = { does: '', does_not: 'Denied: ', unclear: 'Unclear: ' };

/** What public pages say about the employer. It says plainly whether that decides anything. */
export function ResearchView({ v }: { v: Verification }) {
  if (!v.research?.employers.length) return null;
  return (
    <details className="card" aria-label="Employer research" role="group">
      <summary>What public pages say about the employer</summary>
      <div className="stack">
        <p className="muted">
          {v.research.counts
            ? 'Your research standard is on, so this counts in decisions.'
            : 'Shown only. No research standard is on, so this decides nothing.'}
        </p>
        {v.research.employers.map(({ organization_id, dossier: d, assessments }) => {
          const link = (id: string) => {
            const s = d.sources.find((x) => x.id === id)!;
            return (
              <a href={s.final_url} rel="noreferrer noopener" target="_blank">
                {new URL(s.final_url).hostname}
              </a>
            );
          };
          const quote = (i: number) => {
            const s = d.statements[i]!;
            return (
              <li key={i}>
                {SAYS[s.says]}
                {s.summary} <span className="muted">({words(s.standing).toLowerCase()})</span>
                <br />
                <span className="muted">
                  “{s.quote}” {link(s.source)}
                </span>
              </li>
            );
          };
          const read = d.sources.filter((s) => s.ok && s.read_in_full).length;
          const failed = d.sources.filter((s) => !s.ok);
          return (
            <section key={organization_id} className="stack" aria-label={d.employer.name}>
              <h4>{d.employer.name}</h4>
              <p className="muted small">
                Read {d.as_of}. {read} of {d.sources.length} pages read in full.
                {d.employer.parent && ` Controlled by ${d.employer.parent}.`}
              </p>
              {assessments.map((a) => (
                <div key={a.category} role="group" aria-label={a.label}>
                  <strong>{a.label}</strong>
                  <p className="small">{RESULT[a.result]}.</p>
                  <ul className="small">
                    {[...a.reasons, ...(a.result === 'violation' ? [] : a.missing)].map((r) => (
                      <li key={`${r.code}-${r.subject}`}>
                        {WHY[r.code] ?? r.code}
                        {r.code === 'not_covered' && r.subject && `: ${words(r.subject)}`}
                        {r.statements.length > 0 && <ul>{r.statements.map(quote)}</ul>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {[...new Set(d.looks.map((l) => l.subject))].map((subject) => {
                const all = d.looks.filter((l) => l.subject === subject);
                const notes = [...new Set(all.map((l) => l.note).filter(Boolean))];
                const said = d.statements.flatMap((s, i) => (s.subject === subject ? [i] : []));
                return (
                  <details key={subject}>
                    <summary>
                      {words(subject)}: {said.length || 'nothing'} found
                    </summary>
                    <ul className="small">{said.map(quote)}</ul>
                    {notes.map((n) => (
                      <p key={n} className="muted small">
                        {n}
                      </p>
                    ))}
                  </details>
                );
              })}
              {failed.length > 0 && (
                <p className="muted small">
                  Could not be read:{' '}
                  {failed
                    .map(
                      (s) =>
                        `${new URL(s.url).hostname} (${s.ok ? '' : words(s.failure).toLowerCase()})`,
                    )
                    .join(', ')}
                </p>
              )}
            </section>
          );
        })}
      </div>
    </details>
  );
}
