import { describe, expect, it } from 'vitest';
import {
  Candidate,
  dedupeKey,
  hasJobKey,
  Judgment,
  JudgmentJsonSchema,
  normalizeJobUrl,
  parseAtsJobUrl,
  readAtsLink,
  sameJobKey,
  PendingReason,
} from '../src';

const GOOD = {
  apply: true,
  rationale: 'Strong match on the backend stack.',
  fit: 4,
  pay_min: null,
  pay_max: null,
  currency: null,
  location_mode: 'remote',
  seniority: 'senior',
  application_deadline: '2026-12-01',
};

describe('Judgment', () => {
  it('accepts a complete judgment', () => {
    expect(Judgment.parse(GOOD).fit).toBe(4);
  });

  it('rejects a judgment missing apply', () => {
    const rest: Record<string, unknown> = { ...GOOD };
    delete rest.apply;
    expect(Judgment.safeParse(rest).success).toBe(false);
  });

  it('enforces fit 1..5, rationale length and deadline format', () => {
    expect(Judgment.safeParse({ ...GOOD, fit: 0 }).success).toBe(false);
    expect(Judgment.safeParse({ ...GOOD, fit: 6 }).success).toBe(false);
    expect(Judgment.safeParse({ ...GOOD, fit: 2.5 }).success).toBe(false);
    expect(Judgment.safeParse({ ...GOOD, rationale: 'x'.repeat(601) }).success).toBe(false);
    expect(Judgment.safeParse({ ...GOOD, rationale: 'x'.repeat(600) }).success).toBe(true);
    expect(Judgment.safeParse({ ...GOOD, application_deadline: '12/01/2026' }).success).toBe(false);
    expect(Judgment.safeParse({ ...GOOD, application_deadline: '2026-02-30' }).success).toBe(false);
    expect(Judgment.safeParse({ ...GOOD, application_deadline: null }).success).toBe(true);
  });

  it('exposes a JSON schema listing every field', () => {
    const props = Object.keys((JudgmentJsonSchema as { properties: object }).properties);
    expect(props.sort()).toEqual(Object.keys(GOOD).sort());
  });
});

describe('Candidate and enums', () => {
  it('defaults the optional fields', () => {
    const c = Candidate.parse({
      source: 'hn',
      title: 'Engineer',
      companyName: 'Acme',
      url: 'https://acme.test/j',
    });
    expect(c.ats).toBeNull();
    expect(c.description).toBeNull();
  });

  it('PendingReason lists the twelve reasons', () => {
    expect(PendingReason.options).toHaveLength(12);
    expect(PendingReason.safeParse('browser-error').success).toBe(true);
    expect(PendingReason.safeParse('nope').success).toBe(false);
  });
});

describe('normalizeJobUrl', () => {
  it('lowercases the host, drops fragment and trailing slash', () => {
    expect(normalizeJobUrl('https://Careers.Example.COM/Jobs/Eng/#apply')).toBe(
      'https://careers.example.com/Jobs/Eng',
    );
    expect(normalizeJobUrl('https://example.com/')).toBe('https://example.com');
  });

  it('strips tracking parameters but keeps gh_jid', () => {
    expect(
      normalizeJobUrl('https://example.com/careers?utm_source=x&gh_jid=123&ref=li&gclid=a'),
    ).toBe('https://example.com/careers?gh_jid=123');
    expect(normalizeJobUrl('https://example.com/careers?utm_source=x&fbclid=1')).toBe(
      'https://example.com/careers',
    );
  });

  it('cuts the three ATS shapes back to board and job id', () => {
    const lever = '0a1b2c3d-1111-2222-3333-444455556666';
    const ashby = 'AABBCCDD-1111-2222-3333-444455556666';
    expect(normalizeJobUrl('https://boards.greenhouse.io/Acme/jobs/4567?gh_src=abc#x')).toBe(
      'https://boards.greenhouse.io/Acme/jobs/4567',
    );
    expect(normalizeJobUrl('https://job-boards.greenhouse.io/acme/jobs/4567/')).toBe(
      'https://job-boards.greenhouse.io/acme/jobs/4567',
    );
    expect(normalizeJobUrl(`https://jobs.lever.co/acme/${lever}/apply?lever-source=x`)).toBe(
      `https://jobs.lever.co/acme/${lever}`,
    );
    expect(normalizeJobUrl(`https://jobs.ashbyhq.com/acme/${ashby}/application?utm_source=y`)).toBe(
      `https://jobs.ashbyhq.com/acme/${ashby}`,
    );
  });

  it('returns non-URLs trimmed', () => {
    expect(normalizeJobUrl('  not a url ')).toBe('not a url');
  });
});

describe('parseAtsJobUrl and dedupeKey', () => {
  const uuid = '0a1b2c3d-1111-2222-3333-444455556666';

  it('reads the three shapes', () => {
    expect(parseAtsJobUrl('https://boards.greenhouse.io/acme/jobs/99')).toEqual({
      ats: 'greenhouse',
      boardSlug: 'acme',
      atsJobId: '99',
      region: '',
    });
    expect(parseAtsJobUrl('https://job-boards.greenhouse.io/acme/jobs/99')?.ats).toBe('greenhouse');
    expect(parseAtsJobUrl(`https://jobs.lever.co/acme/${uuid}`)?.ats).toBe('lever');
    expect(parseAtsJobUrl(`https://jobs.ashbyhq.com/acme/${uuid}`)?.ats).toBe('ashby');
    expect(parseAtsJobUrl('https://example.com/jobs/1')).toBeNull();
    expect(parseAtsJobUrl('https://boards.greenhouse.io/acme')).toBeNull();
  });

  it('reads the embedded Greenhouse application form as (greenhouse, slug, token)', () => {
    const embed = 'https://boards.greenhouse.io/embed/job_app?for=Acme&token=12345';
    expect(parseAtsJobUrl(embed)).toEqual({
      ats: 'greenhouse',
      boardSlug: 'acme',
      atsJobId: '12345',
      region: '',
    });
    expect(
      parseAtsJobUrl('https://job-boards.greenhouse.io/embed/job_app?for=acme&token=7'),
    ).toMatchObject({ atsJobId: '7' });
    // without a numeric token or a board it is not an application link
    expect(parseAtsJobUrl('https://boards.greenhouse.io/embed/job_app?for=acme')).toBeNull();
    expect(parseAtsJobUrl('https://boards.greenhouse.io/embed/job_app?token=1')).toBeNull();
    expect(
      parseAtsJobUrl('https://boards.greenhouse.io/embed/job_app?for=acme&token=abc'),
    ).toBeNull();
    // two embedded applications are two keys, and they agree with the board's own URL for the job
    const other = 'https://boards.greenhouse.io/embed/job_app?for=acme&token=67890';
    expect(dedupeKey({ url: embed })).toBe('greenhouse:acme/12345');
    expect(dedupeKey({ url: other })).not.toBe(dedupeKey({ url: embed }));
    expect(dedupeKey({ url: embed })).toBe(
      dedupeKey({ url: 'https://boards.greenhouse.io/acme/jobs/12345' }),
    );
  });

  it('normalizes an embedded application URL without collapsing it onto /embed/job_app', () => {
    expect(
      normalizeJobUrl(
        'https://Boards.greenhouse.io/embed/job_app/?token=12345&for=Acme&utm_source=x#frag',
      ),
    ).toBe('https://boards.greenhouse.io/embed/job_app?for=acme&token=12345');
  });

  it('reports the EU region of Lever and Greenhouse hosts', () => {
    expect(parseAtsJobUrl(`https://jobs.eu.lever.co/acme/${uuid}`)?.region).toBe('eu');
    expect(parseAtsJobUrl(`https://jobs.lever.co/acme/${uuid}`)?.region).toBe('');
    expect(parseAtsJobUrl('https://boards.eu.greenhouse.io/acme/jobs/9')?.region).toBe('eu');
  });

  it('uses ats:id when both fields are known', () => {
    expect(dedupeKey({ ats: 'lever', atsJobId: uuid.toUpperCase(), url: 'https://x.test/a' })).toBe(
      `lever:${uuid}`,
    );
  });

  it('derives ats:id from a hosted URL when the fields are missing, so HN and board agree', () => {
    const board = dedupeKey({
      ats: 'greenhouse',
      atsJobId: '99',
      url: 'https://boards.greenhouse.io/acme/jobs/99',
    });
    const hn = dedupeKey({ url: 'https://job-boards.greenhouse.io/acme/jobs/99?utm_source=hn' });
    expect(hn).toBe(board);
    expect(board).toBe('greenhouse:acme/99');
  });

  it('falls back to the normalized URL', () => {
    expect(dedupeKey({ url: 'https://Example.com/jobs/7/?utm_medium=x#top' })).toBe(
      'https://example.com/jobs/7',
    );
  });
});

describe('one identity for a posting', () => {
  const key = (url: string) => dedupeKey({ url });
  const uuid = '0a1b2c3d-1111-2222-3333-444455556666';
  const HEX = 'a204bb4aacc24d63';
  it.each([
    // Unrelated jobs.
    [
      `https://www.indeed.com/viewjob?jk=${HEX}`,
      'https://www.indeed.com/viewjob?jk=b204bb4aacc24d63',
      false,
    ],
    ['https://news.ycombinator.com/item?id=20', 'https://news.ycombinator.com/item?id=21', false],
    ['https://www.linkedin.com/jobs/view/12', 'https://www.linkedin.com/jobs/view/13', false],
    [
      'https://boards.greenhouse.io/acme/jobs/42',
      'https://boards.greenhouse.io/other/jobs/42',
      false,
    ],
    [
      'https://boards.greenhouse.io/acme/jobs/42',
      'https://boards.eu.greenhouse.io/acme/jobs/42',
      false,
    ],
    ['https://acme.example/jobs?id=1', 'https://acme.example/jobs?id=2', false],
    ['https://www.indeed.com/viewjob?tk=a', 'https://www.indeed.com/viewjob?tk=b', false],
    [
      'https://boards.greenhouse.io/acme/jobs/42/jobs/43',
      'https://boards.greenhouse.io/acme/jobs/42',
      false,
    ],
    [
      'https://www.linkedin.com/jobs/view/12?currentJobId=13',
      'https://www.linkedin.com/jobs/view/12',
      false,
    ],
    // One job under several addresses.
    [
      `https://uk.indeed.com/rc/clk?jk=${HEX}&tk=x`,
      `https://www.indeed.com/jobs?q=a&vjk=${HEX}`,
      true,
    ],
    [
      'https://news.ycombinator.com/item?id=20&utm_source=x',
      'https://news.ycombinator.com/item?id=20',
      true,
    ],
    [
      'https://www.linkedin.com/comm/jobs/view/tools-engineer-12/?trackingId=x',
      'https://linkedin.com/jobs/search?currentJobId=12',
      true,
    ],
    [
      'https://job-boards.greenhouse.io/Acme/jobs/42?gh_src=x',
      'https://boards.greenhouse.io/embed/job_app?for=acme&token=42',
      true,
    ],
    [
      `https://jobs.lever.co/acme/${uuid}/apply`,
      `https://jobs.lever.co/acme/${uuid.toUpperCase()}`,
      true,
    ],
    [
      'https://boards.greenhouse.io/%6Auniper/jobs/42',
      'https://boards.greenhouse.io/juniper/jobs/42',
      true,
    ],
    [
      `https://jobs.ashbyhq.com/Juniper%20Co/${uuid}`,
      `https://jobs.ashbyhq.com/juniper%20co/${uuid}/application`,
      true,
    ],
    ['https://acme.example/jobs?id=1&utm_source=x', 'https://acme.example/jobs?id=1', true],
  ])('%s and %s: %s', (a, b, same) => {
    expect([sameJobKey(key(a), key(b)), key(a) === key(b)]).toEqual([same, same]);
  });
  describe("an employer's own address for a posting on its board", () => {
    const BOARD = 'https://boards.greenhouse.io/acme/jobs/4200042';
    const same = (a: string, b: string) => {
      const [x, y] = [key(a), key(b)];
      expect(sameJobKey(x, y)).toBe(sameJobKey(y, x));
      return sameJobKey(x, y);
    };
    it.each([
      'https://acme.com/jobs?gh_jid=4200042',
      'https://www.acme.com/jobs/tools-engineer/?gh_jid=4200042&utm_source=x',
      'https://careers.acme.co.uk/open?gh_jid=4200042#apply',
      'https://acme.com/jobs/4200042?gh_jid=4200042',
      'https://acme.com/jobs?gh_jid=4200042&gh_jid=4200042',
    ])('%s is the same posting', (own) => {
      expect(same(own, BOARD)).toBe(true);
      expect(same(own, 'https://job-boards.greenhouse.io/Acme/jobs/4200042?gh_src=z')).toBe(true);
      expect(same(own, 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4200042')).toBe(
        true,
      );
      // The number alone was recorded, without its board.
      expect(sameJobKey(key(own), 'greenhouse:4200042')).toBe(true);
    });
    it.each([
      ['another requisition', 'https://acme.com/jobs?gh_jid=4200043'],
      ['another employer', 'https://oak.com/jobs?gh_jid=4200042'],
      ['a name that only starts alike', 'https://acme-labs.com/jobs?gh_jid=4200042'],
      ['a site of many tenants', 'https://acme.sites.example/jobs?gh_jid=4200042'],
      ['a tenant of a site called the same', 'https://oak.acme.com/jobs?gh_jid=4200042'],
      ['the name in the path only', 'https://jobs.example/acme/jobs?gh_jid=4200042'],
      ['a name in front of another', 'https://acme.com.example/jobs?gh_jid=4200042'],
      ['a number of its own', 'https://acme.com/jobs/4200042'],
      ['a number by another name', 'https://acme.com/jobs?id=4200042'],
      ['another provider', `https://jobs.lever.co/acme/${uuid}`],
      ['two numbers', 'https://acme.com/jobs?gh_jid=4200042&gh_jid=4200043'],
      ['a second number of another kind', 'https://acme.com/jobs?gh_jid=4200042&id=7'],
      ['a number in the path against it', 'https://acme.com/jobs/7?gh_jid=4200042'],
      ['no number', 'https://acme.com/jobs?gh_jid='],
      ['no whole number', 'https://acme.com/jobs?gh_jid=42x'],
      ['a port', 'https://acme.com:8443/jobs?gh_jid=4200042'],
    ])('%s is not', (_n, url) => expect(same(url, BOARD)).toBe(false));
    it('does not guess the region, and holds between two pages of one site', () => {
      const own = 'https://acme.com/jobs?gh_jid=4200042';
      expect(same(own, BOARD.replace('boards.', 'boards.eu.'))).toBe(false);
      expect(same(own, 'https://www.acme.com/careers/tools?gh_jid=4200042')).toBe(true);
      expect(same(own, 'https://acme.org/jobs?gh_jid=4200042')).toBe(false);
    });
  });
  it('fits a number without a board to any board, and never two boards to each other', () => {
    const bare = dedupeKey({ ats: 'greenhouse', atsJobId: '42', url: '' });
    expect(bare).toBe('greenhouse:42');
    for (const k of ['greenhouse:acme/42', 'greenhouse-eu:other/42', 'greenhouse:42'])
      expect([sameJobKey(bare, k), hasJobKey([k], bare)]).toEqual([true, true]);
    for (const k of ['greenhouse:acme/421', 'lever:acme/42', 'greenhouse:43'])
      expect(sameJobKey(bare, k)).toBe(false);
    expect(sameJobKey('greenhouse:acme/42', 'greenhouse:other/42')).toBe(false);
  });
  it('reads no posting from an address that names two or none', () => {
    for (const url of [
      'https://boards.greenhouse.io/juniper/jobs/42/jobs/43',
      'https://boards.greenhouse.io/juniper/jobs/42?gh_jid=43',
      `https://jobs.lever.co/juniper/${uuid}/${uuid}`,
      'https://jobs.ashbyhq.com/juniper/not-a-number',
    ])
      expect([parseAtsJobUrl(url), readAtsLink(url)]).toEqual([null, 'unresolved']);
    for (const url of [
      'https://boards.greenhouse.io/juniper',
      'https://jobs.lever.co/',
      'https://juniper.example/jobs/42',
    ])
      expect(readAtsLink(url)).toBeNull();
  });
});
