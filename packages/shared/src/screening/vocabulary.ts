import { z } from 'zod';
import { UsState } from '../ledger';

/** The words a listing's facts are recorded in. Safe to load in a browser. */

export const SourceRole = z.enum([
  'self_hiring_employer',
  'recruiting_firm',
  'staffing_supplier',
  'job_board',
  'aggregator',
  'unknown',
]);
export type SourceRole = z.infer<typeof SourceRole>;

export const PartyRole = z.enum(['employer', 'end_client', 'payroll_agency', 'publisher']);
export type PartyRole = z.infer<typeof PartyRole>;

export const LABOR_KINDS = [
  'restaurant_service',
  'retail_service',
  'warehouse_work',
  'other_operational_labor',
] as const;
export const DutyKind = z.enum([
  'role_work',
  'technical_support',
  'customer_conversation',
  'volunteering',
  'field_observation',
  'site_visit',
  'office_attendance',
  ...LABOR_KINDS,
  'unclassified',
]);
export type DutyKind = z.infer<typeof DutyKind>;

export const WorkMode = z.enum(['remote', 'hybrid', 'onsite', 'unspecified']);
const States = z.array(UsState).min(1).max(51);
export const Residence = z.discriminatedUnion('rule', [
  z.strictObject({ rule: z.literal('anywhere_us') }),
  z.strictObject({ rule: z.literal('only'), states: States }),
  z.strictObject({ rule: z.literal('except'), states: States }),
  /** These states are named as eligible; the text does not say the list is exhaustive. */
  z.strictObject({ rule: z.literal('including'), states: States }),
  z.strictObject({ rule: z.literal('outside_us') }),
  /** Includes a bare country name, which says nothing about where staff may live. */
  z.strictObject({ rule: z.literal('unspecified') }),
]);
export type Residence = z.infer<typeof Residence>;

export const Seniority = z.enum([
  'intern',
  'junior',
  'mid',
  'senior',
  'lead',
  'staff',
  'principal',
  'manager',
  'director',
  'executive',
  'unstated',
]);
