import { describe, expect, it } from 'vitest';
import { verifyLead, type VerifyInput } from '../../src/verification/engine';
import { dossier, FINE, NO_SALE, PRINCIPLE, say, standard } from '../research/dossier';
import { board, burden, FULL, ORG, rec, route, vacancy, world } from './world';

const principle = {
  id: 'records',
  kind: 'principle',
  label: 'Records',
  state: 'stated',
  ...PRINCIPLE,
} as unknown as NonNullable<VerifyInput['principles']>[number];
const research = (d = dossier(), s = standard()): Partial<VerifyInput> => ({
  research: {
    standard: s,
    dossiers: [{ organization_id: ORG, sha256: 'd'.repeat(64), dossier: d }],
  },
});
const go = (over: Partial<VerifyInput> = {}, checks = FULL()) =>
  verifyLead(world(checks, { principles: [principle], as_of: '2026-12-21', ...over }));
const found = (d: ReturnType<typeof go>) =>
  d.sources[0]!.findings.filter((f) => /^(research|conduct|nothing|evidence)/.test(f.code)).map(
    (f) => [f.code, f.effect],
  );
const clean = () =>
  rec('conduct', 'press', {
    organization_id: ORG,
    division: null,
    category: 'records',
    relation: 'none_found',
    period: 'current',
    role_contributes: 'unknown',
    role_opening_id: null,
  });

describe('employer research in a decision', () => {
  it('is no part of it until a standard is switched on', () => {
    const d = go();
    expect(d.outcome).toBe('review');
    expect(found(d)).toEqual([['conduct_not_checked', 'investigate']]);
  });
  it('clears a principle when enough was read, for as long as that holds', () => {
    const d = go(research());
    expect([d.outcome, found(d)]).toEqual(['verified', [['research_adequate', 'note']]]);
    const old = go({ ...research(), as_of: '2026-12-21' }, FULL());
    expect(old.valid_until <= '2026-12-28').toBe(true);
    expect(go(research(dossier(), standard({ max_age_days: 3 }))).valid_until).toBe('2026-12-23');
  });
  it('rejects what is shown, and leaves disagreement and thin research open', () => {
    expect(go(research(dossier([say(), FINE]))).outcome).toBe('reject');
    expect(found(go(research(dossier([say(), NO_SALE, FINE]))))).toEqual([
      ['research_contradictory', 'investigate'],
    ]);
    expect(found(go(research(dossier([say()]))))).toEqual([
      ['research_insufficient', 'investigate'],
    ]);
  });
  it('asks the owner once, for these words, and only when nothing is left to read', () => {
    const doubt = { ...FINE, standing: 'alleged' as const };
    const d = go(research(dossier([say(), NO_SALE, doubt])));
    expect(found(d)).toEqual([['research_ambiguous', 'owner_choice']]);
    const key = d.sources[0]!.findings.find((f) => f.question_key)!.question_key!;
    const answers = (answer: 'accept' | 'exclude') => ({
      answers: [
        { question_key: key, answer, decided_on: '2026-12-21', expires_on: null, order: 1 },
      ],
    });
    const same = research(dossier([say(), NO_SALE, doubt]));
    expect(go({ ...same, ...answers('accept') }).outcome).toBe('verified');
    expect(go({ ...same, ...answers('exclude') }).outcome).toBe('reject');
    const other = research(
      dossier([
        say(),
        NO_SALE,
        { ...doubt, period: 'historical' as const, quote: 'The company runs a betting shop.' },
      ]),
    );
    expect(go({ ...other, ...answers('accept') }).outcome).toBe('review');
    expect(found(go(research(dossier([say(), doubt]))))).toEqual([
      ['research_unfinished', 'investigate'],
    ]);
  });
  it('sets no record of the owner aside, but reopens one it contradicts', () => {
    const cleared = [...FULL(), clean()];
    expect(go({}, cleared).outcome).toBe('verified');
    expect(go(research(dossier([say()])), cleared).outcome).toBe('verified');
    const d = go(research(dossier([say(), FINE])), cleared);
    expect([d.outcome, found(d)]).toEqual([
      'review',
      [
        ['nothing_found', 'note'],
        ['research_disagrees', 'investigate'],
      ],
    ]);
  });
  it('shows who the employer is where nobody recorded it, and never over a doubt', () => {
    const rest = [board(), vacancy(), route(), burden()];
    expect(go({}, rest).outcome).toBe('review');
    expect(go(research(), rest).outcome).toBe('verified');
    const doubted = [...rest, rec('identity', 'press', { organization_id: ORG, says: 'doubtful' })];
    expect(go(research(), doubted).outcome).toBe('review');
    // The page that was read first decides how old it is, and none is read before its time.
    const aged = dossier();
    aged.sources[2] = { ...aged.sources[2]!, retrieved_at: '2026-06-01T10:00:00.000Z' };
    expect(go(research(aged), rest).outcome).toBe('review');
    expect(go(research(dossier(undefined, { as_of: '2026-12-24' })), rest).outcome).toBe('review');
    const other = dossier();
    other.employer.domain = 'other.example';
    expect(go(research(other), rest).outcome).toBe('review');
    expect(go(research(dossier(undefined, { reader: 'collected/1' })), rest).outcome).toBe(
      'review',
    );
  });
  it('is worked out the same from the same input', () => {
    const input = world(FULL(), { principles: [principle], ...research() });
    expect(verifyLead(structuredClone(input))).toEqual(verifyLead(input));
  });
});
