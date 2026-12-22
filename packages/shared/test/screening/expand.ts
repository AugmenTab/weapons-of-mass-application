import type { Observation, ScreeningRequest, SourceRole } from '../../src/screening';
import { failure, listing, REMOTE_OK, request, source, type ListingFacts } from './builder';

/** Compact scenario labels. Every label has one meaning, whichever scenario uses it. */
export const OPPORTUNITIES = {
  employment_primary: { type: 'employment', variant: 'primary', engagement: 'employee' },
  employment_supplemental: { type: 'employment', variant: 'supplemental', engagement: 'employee' },
  contract_placement: { type: 'consulting', variant: null, engagement: 'staff_placement' },
  deliverable: { type: 'deliverable', variant: 'piecework', engagement: 'scoped_work' },
  unclear: { type: 'unclear', variant: null, engagement: 'unclear' },
} as const satisfies Record<string, ScreeningRequest['opportunity']>;

const ORIGINAL = 'https://src-original.example/jobs/1';
const AGENCY = { role: 'publisher', name: 'Bright Staffing Example' } as const;
export const IDENTITIES = {
  own_team: { parties: [{ role: 'employer', name: 'Juniper Example' }] },
  agency_own_team: {
    parties: [{ role: 'publisher', name: 'Bright Staffing Example' }],
    hiring_for: 'own_team',
  },
  employer_named: { parties: [AGENCY, { role: 'employer', name: 'Juniper Example' }] },
  client_named: {
    parties: [
      { role: 'payroll_agency', name: 'Bright Staffing Example' },
      { role: 'end_client', name: 'Juniper Example' },
    ],
  },
  withheld_until_call: {
    parties: [AGENCY, { role: 'employer', withheld: 'We share the employer on our first call.' }],
  },
  confidential: { parties: [AGENCY, { role: 'employer', withheld: 'Employer: confidential.' }] },
  omitted: { parties: [AGENCY] },
  payroll_only: {
    parties: [
      { role: 'employer', name: 'Bright Staffing Example' },
      { role: 'payroll_agency', name: 'Bright Staffing Example' },
    ],
  },
  client_omitted: { parties: [{ role: 'payroll_agency', name: 'Bright Staffing Example' }] },
  guess_only: { parties: [{ role: 'employer', hint: 'guess' }] },
  not_seen: { parties: [] },
  contradictory: {
    parties: [
      { role: 'employer', name: 'Juniper Example' },
      { role: 'employer', name: 'Harbor Example' },
    ],
  },
  linked_original: { parties: [], link: { source_id: 'src-original', url: ORIGINAL } },
} as const satisfies Record<string, ListingFacts>;

export const DUTIES: Record<string, ListingFacts['duties']> = {
  none: [],
  restaurant_shift: [
    {
      kind: 'restaurant_service',
      says: [['required', 'in_person', 'Must work a restaurant shift']],
    },
  ],
  retail_training_shift: [
    {
      kind: 'retail_service',
      says: [['required', 'in_person', 'One mandatory shop training shift']],
    },
  ],
  warehouse_picking: [
    { kind: 'warehouse_work', says: [['required', 'in_person', 'Picks orders in the warehouse']] },
  ],
  unpaid_restaurant_service: [
    {
      kind: 'restaurant_service',
      says: [['required', 'in_person', 'Unpaid restaurant service is part of onboarding']],
    },
  ],
  optional_volunteering: [
    { kind: 'volunteering', says: [['optional', 'in_person', 'Volunteer days, if you like']] },
  ],
  remote_support: [
    { kind: 'technical_support', says: [['required', 'remote', 'Help customers debug by video']] },
  ],
  onsite_observation: [
    { kind: 'field_observation', says: [['required', 'in_person', 'Observes work at a site']] },
  ],
  possible_shift: [
    {
      kind: 'retail_service',
      says: [['unclear', 'unclear', 'Staff may be asked to take a shift']],
    },
  ],
  weekly_office: [
    { kind: 'office_attendance', says: [['required', 'in_person', 'In the office every Tuesday']] },
  ],
  quarterly_office_day: [
    { kind: 'office_attendance', says: [['required', 'in_person', 'One office day a quarter']] },
  ],
  shelf_stocking_shift: [
    { kind: 'retail_service', says: [['required', 'in_person', 'One shift stocking shelves']] },
  ],
  optional_onsite_visit: [
    { kind: 'site_visit', says: [['optional', 'in_person', 'Visits to our site are welcome']] },
  ],
};

export const TITLES: Record<string, Pick<ListingFacts, 'advertised' | 'role'>> = {
  staff_omitted: { advertised: ['unstated', 'AI Engineer'], role: ['staff', 'Staff AI Engineer'] },
  senior_abbreviated: {
    advertised: ['senior', 'Sr. Software Engineer'],
    role: ['senior', 'Senior Software Engineer'],
  },
};

export const LOCATIONS: Record<string, ListingFacts['location']> = {
  none: [],
  country_only: [{ mode: 'unspecified', residence: { rule: 'unspecified' } }],
  home_excluded: [{ mode: 'remote', residence: { rule: 'except', states: ['OH'] } }],
  home_only_list: [{ mode: 'remote', residence: { rule: 'only', states: ['KS', 'NM', 'OH'] } }],
};

export interface CompactCase {
  opportunity: string;
  source: string;
  identity: string;
  duty: string;
  coverage: string;
}

export function lookup<T>(table: Record<string, T>, label: string): T {
  if (!Object.hasOwn(table, label)) throw new Error(`unknown fixture label: ${label}`);
  return table[label]!;
}

export interface EvidenceCase {
  source: string;
  deliveries: {
    sequence: number;
    failure?: string;
    identity?: string;
    titles?: string;
    duty?: string;
    location?: string;
    labels?: string[];
    coverage?: string;
    form?: string;
  }[];
}

/** Deliveries keep their arrival order; anything a delivery leaves out is the compatible default. */
export function expandEvidence(c: EvidenceCase): ScreeningRequest {
  const observations = c.deliveries.map((d): Observation => {
    if (d.failure) return failure(d.failure as Parameters<typeof failure>[0], d.sequence);
    return listing({
      sequence: d.sequence,
      ...lookup<ListingFacts>(IDENTITIES, d.identity ?? 'own_team'),
      ...(d.titles ? lookup(TITLES, d.titles) : {}),
      duties: lookup(DUTIES, d.duty ?? 'none'),
      location: d.location ? lookup(LOCATIONS, d.location) : REMOTE_OK,
      labels: d.labels as ListingFacts['labels'],
      completeness: (d.coverage ?? 'complete') as ListingFacts['completeness'],
      form: (d.form ?? 'listing') as ListingFacts['form'],
    });
  });
  return request([source(c.source as SourceRole, observations)]);
}

/** The scenario's own listing is always `src-1`. */
export function expandCompact(c: CompactCase): ScreeningRequest {
  const facts: ListingFacts = {
    ...lookup<ListingFacts>(IDENTITIES, c.identity),
    duties: lookup(DUTIES, c.duty),
  };
  let observation: Observation;
  if (c.coverage === 'blocked') observation = failure('blocked');
  else if (c.coverage === 'unavailable') observation = failure('error');
  else {
    const completeness = c.coverage as ListingFacts['completeness'];
    // Only a complete listing gets the compatible location; the others never showed one.
    observation = listing({
      ...facts,
      completeness,
      location: c.coverage === 'complete' ? REMOTE_OK : [],
    });
  }
  const sources = [source(c.source as SourceRole, [observation])];
  if (facts.link) {
    const original = listing({ source_id: 'src-original' });
    sources.push(source('self_hiring_employer', [original], 'src-original'));
  }
  return request(sources, { opportunity: lookup(OPPORTUNITIES, c.opportunity) });
}
