import type {
  DatedDecision,
  Effective,
  EvaluationResult,
  Extraction,
  LeadContext,
  OwnerDecision,
  PilotInput,
  PilotOutcome,
} from '@wma/shared/evaluation';
import { request } from '../../api';
import type { DecisionView } from './verification';

const L = '/api/leads';

export interface Observation {
  id: string;
  kind: 'capture' | 'failure';
  observed_at: string;
  text: string | null;
  sha256: string | null;
  outcome: string | null;
  extraction: { revision: number; body: Extraction } | null;
}
export interface LeadSource {
  id: string;
  purpose?: 'listing' | 'evidence';
  role: string;
  url: string | null;
  observations: Observation[];
}
export const newestText = (s: LeadSource): Observation | undefined =>
  s.observations.findLast((o) => o.text !== null);
export const lookName = (s: LeadSource, o: Observation): string =>
  `look ${s.observations.indexOf(o) + 1}, ${new Date(o.observed_at).toLocaleDateString('en-CA')}`;
export interface Evaluation {
  id: string;
  number: number;
  created_at: string;
  as_of: string;
  result: EvaluationResult;
  decisions: (DatedDecision & { id: string })[];
  effective: Effective;
}
export interface Lead {
  id: string;
  label: string;
  context: LeadContext;
  version: number;
  sources: LeadSource[];
  evaluations: Evaluation[];
}
export interface LeadSummary {
  id: string;
  label: string;
  context: LeadContext;
  created_at: string;
  latest: {
    id: string;
    effective: Effective;
    duplicate: EvaluationResult['duplicate'];
    priority: EvaluationResult['priority'];
  } | null;
  /** What its newest decision is worth now. Null without one, or where the lead does not suit. */
  verification: DecisionView['standing'] | null;
}

/** One discovery run and what each source answered. */
export interface FoundRun {
  id: string;
  status: string;
  started_at: string;
  sources: {
    source: string;
    status: string;
    detail: string | null;
    counts: Record<string, number>;
    items: { lead_id: string; what: string; label: string }[];
  }[];
}

const post = <T>(path: string, json: unknown) => request<T>('POST', `${L}${path}`, { json });

export const leadsApi = {
  list: () => request<{ leads: LeadSummary[] }>('GET', L),
  found: () => request<{ runs: FoundRun[] }>('GET', '/api/discovery'),
  get: (id: string) => request<Lead>('GET', `${L}/${id}`),
  create: (body: {
    request_key: string;
    label: string;
    context: LeadContext;
    source: { role: string; url: string | null };
    text?: string;
  }) => post<{ id: string }>('', body),
  setContext: (id: string, expected_version: number, context: LeadContext) =>
    request<{ version: number }>('PUT', `${L}/${id}/context`, {
      json: { expected_version, context },
    }),
  addSource: (
    id: string,
    role: string,
    url: string | null,
    purpose: 'listing' | 'evidence' = 'listing',
  ) => post<{ id: string }>(`/${id}/sources`, { role, url, purpose }),
  observe: (
    sourceId: string,
    body: { request_key: string; method: 'manual'; text?: string; outcome?: string },
  ) => post<{ id: string }>(`/sources/${sourceId}/observations`, body),
  /** Checks a pasted draft against the stored text. Saves nothing. */
  checkDraft: (id: string, body: { expected_revision: number; sha256: string; draft: string }) =>
    post<{ extraction: Extraction }>(`/observations/${id}/draft`, body),
  saveFacts: (id: string, expected_revision: number, extraction: Extraction) =>
    post<{ revision: number }>(`/observations/${id}/extractions`, {
      expected_revision,
      extraction,
    }),
  evaluate: (id: string, as_of: string) => post<Evaluation>(`/${id}/evaluate`, { as_of }),
  reproduce: (id: string) => post<{ matches: boolean }>(`/evaluations/${id}/reproduce`, {}),
  decide: (id: string, body: OwnerDecision) =>
    post<Evaluation>(`/evaluations/${id}/decisions`, body),
  pilot: (body: PilotInput) => post<{ outcomes: PilotOutcome[] }>('/pilot', body),
};
