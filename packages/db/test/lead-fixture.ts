import { randomUUID } from 'node:crypto';
import type { Extraction, LeadContext } from '@wma/shared/evaluation';
import { build, fact, type Line } from '../../shared/test/evaluation/post';

export const LEAD: LeadContext = {
  type: 'employment',
  variant: 'primary',
  engagement: 'employee',
  channel: 'direct',
};
/** A synthetic posting that fits the sample owner in profile-fixture. */
export const LINES: Line[] = [
  ['Internal Tools Engineer', fact.title()],
  ['Company: Juniper Example', fact.employer('Juniper Example')],
  ['Fully remote. Ohio residents are eligible.', fact.remote],
  ['At least one year of Haskell.', fact.need(fact.years('Haskell', 12))],
  'We make paper.',
];
export const posting = (lines: Line[] = LINES): { text: string; extraction: Extraction } => {
  const b = build({ lines });
  return { text: b.supplied.text, extraction: b.extraction };
};
export const key = () => `rq-${randomUUID()}`;
