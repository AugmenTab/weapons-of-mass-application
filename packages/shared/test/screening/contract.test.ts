import { describe, expect, it } from 'vitest';
import * as shared from '../../src/index';
import { partyKey, screeningDigest, screenVacancy, validateScreening } from '../../src/screening';
import { closure, failure, listing, request, source } from './builder';

const direct = (...o: Parameters<typeof source>[1]) => request([source('self_hiring_employer', o)]);
const codes = (input: unknown) => {
  const r = validateScreening(input);
  return r.ok ? [] : [...new Set(r.issues.map((i) => i.code))].sort();
};
/** A valid request with one change applied to a deep copy. */
const broken = (change: (r: ReturnType<typeof direct>) => void, base = direct(listing())) => {
  const copy = structuredClone(base);
  change(copy);
  return copy;
};
const capture = (r: ReturnType<typeof direct>) => {
  const o = r.sources[0]!.observations[0]!;
  if (o.kind !== 'capture') throw new Error('expected a capture');
  return o;
};

type Loose = Record<string, Record<string, unknown>>;

describe('screening input', () => {
  it('accepts a fully cited listing and does not change it', () => {
    const input = direct(
      listing({ duties: [{ kind: 'role_work', says: [['required', 'remote', 'Write code']] }] }),
    );
    const before = structuredClone(input);
    expect(validateScreening(input)).toMatchObject({ ok: true });
    expect(input).toEqual(before);
  });

  it('is kept out of the main entry, which the web app bundles', () => {
    expect(Object.keys(shared).filter((k) => /screening/i.test(k))).toEqual([]);
  });

  it.each([
    ['no policy', (r: Record<string, unknown>) => delete r.policy],
    ['null policy', (r: Record<string, unknown>) => (r.policy = null)],
    ['another schema version', (r: Record<string, unknown>) => (r.schema = 'woma.screening/2')],
    ['no sources', (r: Record<string, unknown>) => (r.sources = [])],
    ['an unknown key', (r: Record<string, unknown>) => (r.approve = true)],
  ])('refuses %s', (_name, change) => {
    const input = structuredClone(direct(listing())) as unknown as Record<string, unknown>;
    change(input);
    expect(validateScreening(input).ok).toBe(false);
  });

  it('refuses a policy with a switch left out, an unknown ruleset or an unknown state', () => {
    const paths = (change: (p: Loose) => void) => {
      const r = validateScreening(broken((x) => change(x.policy as unknown as Loose)));
      return r.ok ? [] : r.issues.map((i) => i.path);
    };
    expect(paths((p) => delete p.exclusions!.unrelated_labor)).toEqual([
      'policy.exclusions.unrelated_labor',
    ]);
    expect(paths((p) => (p.ruleset = 'early-screen/9' as never))).toEqual(['policy.ruleset']);
    expect(paths((p) => (p.remote!.home = 'ZZ'))).toEqual(['policy.remote.home']);
  });

  it.each([
    ['source role', (r: ReturnType<typeof direct>) => (r.sources[0]!.role = 'headhunter' as never)],
    [
      'completeness',
      (r: ReturnType<typeof direct>) => (capture(r).completeness = 'mostly' as never),
    ],
    ['opportunity type', (r: ReturnType<typeof direct>) => (r.opportunity.type = 'gig' as never)],
  ])('refuses an unknown %s', (_name, change) => {
    expect(codes(broken(change)).length).toBeGreaterThan(0);
  });

  it('uses the ledger rules for type and variant', () => {
    expect(codes(broken((r) => (r.opportunity.variant = null)))).toEqual(['variant_required']);
    expect(codes(broken((r) => (r.opportunity.type = 'consulting')))).toEqual([
      'variant_not_allowed',
    ]);
    expect(codes(broken((r) => (r.opportunity.type = 'unclear')))).toEqual(['variant_not_allowed']);
  });

  it('issues never repeat input text', () => {
    const r = validateScreening(
      broken((x) => {
        capture(x).snapshot_id = 'SECRET listing text';
        (x as unknown as Record<string, unknown>).SECRET = 'SECRET';
      }),
    );
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });
});

describe('screening evidence', () => {
  it('refuses text that does not match its digest', () => {
    expect(codes(broken((r) => (capture(r).text += 'edited')))).toEqual(['digest_mismatch']);
  });

  it.each([
    ['reversed', 9, 3, 'invalid_span'],
    ['past the end', 0, 99_999, 'invalid_span'],
  ])('refuses a %s span', (_name, start, end, code) => {
    const input = broken((r) =>
      Object.assign(capture(r).titles.role!.evidence[0]!, { start, end }),
    );
    expect(codes(input)).toEqual([code]);
  });

  it('refuses a span that cites nothing or cuts a character in half', () => {
    const c = listing({ extra: '   \u{1F680}' });
    const rocket = c.text.indexOf('\u{1F680}');
    const cite = (start: number, end: number) =>
      codes(
        broken(
          (r) => Object.assign(capture(r).titles.role!.evidence[0]!, { start, end }),
          direct(c),
        ),
      );
    expect(cite(rocket - 3, rocket)).toEqual(['blank_span']);
    expect(cite(rocket, rocket + 1)).toEqual(['invalid_span']);
    expect(cite(rocket + 1, rocket + 2)).toEqual(['invalid_span']);
    expect(cite(rocket, rocket + 2)).toEqual([]);
  });

  it('refuses text with no exact UTF-8 form', () => {
    const input = broken((r) => {
      const c = capture(r);
      c.text += '\ud800';
      c.sha256 = screeningDigest(c.text);
    });
    expect(codes(input)).toEqual(['invalid_text']);
  });

  it('refuses evidence from another snapshot, even one supplied in the same request', () => {
    const input = request([
      source('self_hiring_employer', [listing()]),
      source('job_board', [listing({ source_id: 'src-2' })], 'src-2'),
    ]);
    const swapped = broken((r) => {
      capture(r).titles.role!.evidence[0]!.snapshot_id = 'src-2.v1';
    }, input);
    expect(codes(input)).toEqual([]);
    expect(codes(swapped)).toEqual(['unrelated_snapshot']);
  });

  it('refuses a party name the cited text does not contain', () => {
    const named = (name: string) =>
      codes(broken((r) => Object.assign(capture(r).parties[0]!, { name })));
    expect(named('Another Example')).toEqual(['name_not_in_evidence']);
    expect(named('Juni')).toEqual(['name_not_in_evidence']);
    expect(named('JUNIPER example, Inc.')).toEqual([]);
  });

  it('refuses an observation filed under another source', () => {
    expect(codes(broken((r) => (capture(r).source_id = 'src-9')))).toEqual(['source_mismatch']);
    const copied = [
      source('self_hiring_employer', [listing()]),
      source('job_board', [listing()], 'src-2'),
    ];
    expect(codes(request(copied))).toEqual(['source_mismatch']);
  });

  it('needs every topic of a complete listing stated or read and found absent', () => {
    const anonymous = direct(listing({ parties: [], location: [] }));
    expect(codes(anonymous)).toEqual([]);
    expect(codes(broken((r) => (capture(r).absences = []), anonymous))).toEqual([
      'unaccounted_topic',
    ]);
    const narrow = broken((r) => {
      for (const a of capture(r).absences) a.inspected.end = 12;
    }, anonymous);
    expect(codes(narrow)).toEqual(['absence_not_inspected']);
  });

  it('refuses an absence the same capture contradicts', () => {
    const input = broken((r) => {
      const c = capture(r);
      c.absences.push({ topic: 'employer', inspected: c.absences[0]!.inspected });
    });
    expect(codes(input)).toEqual(['absence_contradicted']);
  });

  it('refuses a summary presented as a complete listing', () => {
    expect(codes(broken((r) => (capture(r).form = 'summary')))).toEqual(['summary_not_complete']);
  });

  it('accepts a linked original only for the exact address of a supplied source', () => {
    const linked = (url: string, source_id = 'src-2') =>
      codes(
        request([
          source('job_board', [listing({ parties: [], link: { source_id, url } })]),
          source('self_hiring_employer', [listing({ source_id: 'src-2' })], 'src-2'),
        ]),
      );
    expect(linked('https://src-2.example/jobs/1')).toEqual([]);
    expect(linked('https://src-2.example/jobs/12')).toEqual(['link_mismatch']);
    expect(linked('https://src-2.example/jobs/1', 'src-3')).toEqual(['unknown_original']);
    expect(linked('https://src-1.example/jobs/1', 'src-1')).toEqual(['unknown_original']);
  });
});

describe('screening history', () => {
  const order = (...o: Parameters<typeof source>[1]) => {
    const r = validateScreening(direct(...o));
    if (!r.ok) return r.issues.map((i) => i.code);
    return r.request.sources[0]!.observations.map((x) => x.sequence);
  };

  it('puts late deliveries in order and drops exact repeats', () => {
    expect(order(listing({ sequence: 3 }), failure('blocked', 1), closure(2))).toEqual([1, 2, 3]);
    expect(order(listing(), listing())).toEqual([1]);
  });

  it('refuses an id reused for different content, in one source or across two', () => {
    const edited = listing({ pay: 'USD 1', snapshot_id: 'src-1.v1', sequence: 1 });
    expect(order(listing(), edited)).toEqual(['snapshot_reuse']);
    const other = listing({ source_id: 'src-2', snapshot_id: 'src-1.v1' });
    const both = [
      source('self_hiring_employer', [listing()]),
      source('job_board', [other], 'src-2'),
    ];
    expect(codes(request(both))).toEqual(['snapshot_reuse']);
  });

  it('reports a tie or a sequence that disagrees with time', () => {
    expect(order(listing(), listing({ snapshot_id: 'other', sequence: 1 }))).toEqual([
      'order_conflict',
    ]);
    const early = { ...listing({ sequence: 5 }), observed_at: '2026-11-01T00:00:00Z' };
    expect(order(listing(), early)).toEqual(['order_conflict']);
  });

  it('refuses times finer than a millisecond, which could not be ordered', () => {
    const timed = (sequence: number, observed_at: string) => ({
      ...listing({ sequence }),
      observed_at,
    });
    const day = '2026-12-01T12:00:00';
    expect(order(timed(1, `${day}.000900Z`), timed(2, `${day}.000100Z`))).toHaveLength(2);
    expect(codes(direct(timed(1, `${day}.0001Z`)))).toEqual(['custom']);
    expect(codes(direct(timed(1, `${day}.0001+01:00`)))).toEqual(['custom']);
    expect(order(timed(1, `${day}.001Z`), timed(2, `${day}.002Z`))).toEqual([1, 2]);
    expect(order(timed(1, `${day}.002Z`), timed(2, `${day}.001Z`))).toEqual(['order_conflict']);
    // The same moment written with an offset is still the same moment.
    expect(order(timed(1, `${day}Z`), timed(2, '2026-12-01T13:00:00.000+01:00'))).toEqual([1, 2]);
  });
  it('an original first read a moment later is not part of the earlier history', () => {
    const run = (ours: string, theirs: string) => {
      const link = { source_id: 'src-2', url: 'https://src-2.example/jobs/1' };
      return screenVacancy(
        request([
          source('job_board', [{ ...listing({ parties: [], link }), observed_at: ours }]),
          source(
            'self_hiring_employer',
            [{ ...listing({ source_id: 'src-2' }), observed_at: theirs }],
            'src-2',
          ),
        ]),
      );
    };
    const day = '2026-12-01T12:00:00';
    expect(run(`${day}.000100Z`, `${day}.000900Z`).ok).toBe(false);
    expect(run(`${day}.001Z`, `${day}.002Z`)).toMatchObject({
      decisions: [
        { status: 'continue', history: [{ status: 'review', reasons: ['incomplete'] }] },
        {},
      ],
    });
  });
  it('refuses the same source twice', () => {
    const two = [source('job_board', [listing()]), source('job_board', [listing()])];
    expect(codes(request(two))).toContain('duplicate_source');
  });
});

it('partyKey ignores case, accents, punctuation and a legal suffix only', () => {
  expect(partyKey('Caf\u00e9 Example, Inc.')).toBe('cafe example');
  expect(partyKey('Cafe Example Labs')).not.toBe(partyKey('Cafe Example'));
});
