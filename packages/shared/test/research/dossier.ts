import { createHash } from 'node:crypto';
import type { Dossier, Requirement, Standard, Statement } from '../../src/research';

/** A made-up employer and the pages about it. */
export const digest = (t: string) => createHash('sha256').update(t).digest('hex');
export const TEXTS: Record<string, string> = {
  s1: 'Juniper builds scheduling software for clinics.\n\nIt is a private company.',
  s2: 'We do not sell personal data.\n\nWe keep names and addresses of customers.',
  s3: 'Juniper Inc. is a software company from Ohio. Its site is juniper.example.\n\nThe company was fined for selling call records in 2026.\n\nThe company runs a betting shop.',
  s4: 'Juniper raised money from Birch Partners, who hold a minority.',
};
const source = (
  id: string,
  publisher: 'employer' | 'reference_work' | 'press' | 'interested',
  kind: Dossier['sources'][number]['kind'],
  url: string,
): Dossier['sources'][number] => ({
  ok: true,
  id,
  url,
  final_url: url,
  publisher,
  kind,
  retrieved_at: '2026-12-20T10:00:00.000Z',
  sha256: digest(TEXTS[id]!),
  characters: TEXTS[id]!.length,
  read_in_full: true,
  names_domain: id === 's3',
});
export const say = (over: Partial<Statement> = {}): Statement => ({
  source: 's1',
  quote: 'Juniper builds scheduling software for clinics.',
  subject: 'business',
  field: 'software_application',
  connection: 'own_activity',
  entity: 'employer',
  division: null,
  says: 'does',
  standing: 'described',
  period: 'current',
  weight: 'central',
  summary: 'Makes scheduling software',
  ...over,
});
export const FINE = say({
  source: 's3',
  quote: 'The company was fined for selling call records in 2026.',
  subject: 'record',
  field: 'sale_of_personal_data',
  standing: 'documented',
  weight: 'material',
  summary: 'Fined for selling records',
});
export const NO_SALE = say({
  source: 's2',
  quote: 'We do not sell personal data.',
  subject: 'personal_data',
  field: 'sale_of_personal_data',
  says: 'does_not',
  summary: 'Says it sells none',
});
export const dossier = (statements: Statement[] = [say(), NO_SALE], over = {}): Dossier => ({
  schema: 'woma.employer-dossier/1',
  employer: {
    name: 'Juniper',
    legal_name: null,
    domain: 'juniper.example',
    other_domains: [],
    parent: null,
  },
  reader: 'employer-read/1',
  as_of: '2026-12-20',
  identity: [{ source: 's3', quote: 'Juniper Inc. is a software company from Ohio.' }],
  sources: [
    source('s1', 'employer', 'about', 'https://juniper.example/about'),
    source('s2', 'employer', 'privacy', 'https://juniper.example/privacy'),
    source('s3', 'reference_work', 'encyclopedia', 'https://works.example/juniper'),
    source('s4', 'press', 'article', 'https://news.example.org/juniper'),
  ],
  statements,
  looks: [
    { subject: 'business', result: 'described', note: 'about page', sources: ['s1'] },
    { subject: 'personal_data', result: 'described', note: 'privacy page', sources: ['s2'] },
    {
      subject: 'record',
      result: 'silent',
      note: 'encyclopedia and one article',
      sources: ['s3', 's4'],
    },
  ],
  ...over,
});
export const requirement = (over: Partial<Requirement> = {}): Requirement => ({
  category: 'records',
  counts: ['sale_of_personal_data'],
  shown_at: 'material',
  by_itself: [],
  always_asks: ['own_activity', 'direct_services', 'partnership', 'procurement'],
  asks: ['tracking_of_people'],
  watches: ['advertising'],
  needs: [
    { subject: 'business', by: 'statement', from: 'employer', pages: [] },
    { subject: 'personal_data', by: 'statement', from: 'employer', pages: [] },
    {
      subject: 'record',
      by: 'reading',
      from: 'anyone',
      pages: [{ publishers: ['reference_work', 'press'], kinds: ['encyclopedia', 'article'] }],
    },
  ],
  ...over,
});
export const standard = (over: Partial<Standard> = {}): Standard => ({
  schema: 'woma.research-standard/1',
  readers: ['employer-read/1'],
  max_age_days: 90,
  employer_pages: 2,
  independent_publishers: 2,
  requirements: [requirement()],
  ...over,
});
export const PRINCIPLE = {
  category: 'records',
  rules: [
    { relation: 'own_activity' as const, stance: 'exclude' as const },
    { relation: 'partnership' as const, stance: 'review' as const },
    { relation: 'direct_services' as const, stance: 'exclude' as const },
    { relation: 'incidental_customer' as const, stance: 'accept' as const },
  ],
};
