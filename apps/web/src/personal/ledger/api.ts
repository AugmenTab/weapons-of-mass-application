import type {
  CorrectActivityRequest,
  LedgerIssueDto,
  RecordActivityRequest,
  RecordResult,
} from '@wma/shared';
import { ApiError, request } from '../../api';

export interface LedgerListItem {
  activity_id: string;
  kind: string;
  domain: 'employment' | 'commercial' | 'unclassified';
  opportunity_type: string | null;
  opportunity_variant: string | null;
  organization_name: string | null;
  title: string | null;
  local_date: string | null;
  time_precision: string;
  occurred_at: string | null;
  zone: string;
  result: string | null;
  mode: string;
  status: 'draft' | 'recorded';
  voided: boolean;
  revision: number;
  evidence_count: number;
  confirmation_count: number;
  subject_id: string | null;
  missing: string[];
}

export interface EvidenceRef {
  link_id: string;
  evidence_id: string;
  label: string;
  purpose: 'confirmation' | 'supporting';
  attestation: string | null;
  linked_at: string;
  removed_at: string | null;
  removed_reason: string | null;
  media_type: string;
  display_name: string;
  byte_count: number;
  sha256: string;
  blob_state: string;
  redaction_of: string | null;
}

export interface Facts {
  occurred:
    | { precision: 'unknown'; zone: string }
    | { precision: 'date'; date: string; zone: string }
    | { precision: 'local'; date: string; time: string; zone: string; offset?: string | null }
    | { precision: 'instant'; instant: string; zone: string };
  result: string | null;
  mode: string;
  method: string;
  authorization_ref: string | null;
  evidence_claim: string | null;
  role_title: string | null;
  posting_url: string | null;
  contact: Record<string, string | null>;
  description: string | null;
  terms: {
    amount: string;
    currency: string;
    basis: string;
    volume: string | null;
    unit: string | null;
  } | null;
  acceptance_description: string | null;
  private_note: string | null;
}

export interface Revision {
  event_id: string;
  revision: number;
  op: 'record' | 'correct' | 'void' | 'restore';
  status: string;
  reason: string | null;
  recorded_at: string;
  actor: string;
  time_precision: string;
  occurred_at: string | null;
  local_date: string | null;
  zone: string;
  facts: Facts;
}

export interface ActivityDetail {
  activity: LedgerListItem & {
    opportunity_id: string | null;
    organization_id: string | null;
    source_namespace: string;
    source_key: string | null;
  };
  revisions: Revision[];
  evidence: EvidenceRef[];
  opportunity: {
    id: string;
    type: string;
    variant: string | null;
    label: string;
    role_title: string | null;
    source_url: string | null;
    location: string | null;
  } | null;
  subject: { id: string; kind: string; label: string | null; parent_id: string | null } | null;
  timeline: LedgerListItem[];
}

export interface Organization {
  id: string;
  display_name: string;
  roles: Array<'employer' | 'client'>;
  city: string | null;
  state: string | null;
}

export interface RevisionResult {
  activity_id: string;
  revision: number;
  voided: boolean;
  warnings: LedgerIssueDto[];
}

const qs = (params: Record<string, string | undefined>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) u.set(k, v);
  const s = u.toString();
  return s ? `?${s}` : '';
};

export const ledgerApi = {
  list: (params: Record<string, string | undefined>) =>
    request<{ items: LedgerListItem[]; next_cursor: string | null }>(
      'GET',
      `/api/ledger/activities${qs(params)}`,
    ),
  detail: (id: string) => request<ActivityDetail>('GET', `/api/ledger/activities/${id}`),
  record: (body: RecordActivityRequest) =>
    request<RecordResult>('POST', '/api/ledger/activities', { json: body }),
  correct: (id: string, body: CorrectActivityRequest) =>
    request<RevisionResult>('POST', `/api/ledger/activities/${id}/corrections`, { json: body }),
  void: (
    id: string,
    body: { idempotency_key: string; expected_revision: number; reason: string },
  ) => request<RevisionResult>('POST', `/api/ledger/activities/${id}/void`, { json: body }),
  restore: (
    id: string,
    body: { idempotency_key: string; expected_revision: number; reason: string },
  ) => request<RevisionResult>('POST', `/api/ledger/activities/${id}/restore`, { json: body }),
  organizations: (q?: string) =>
    request<{ organizations: Organization[] }>('GET', `/api/ledger/organizations${qs({ q })}`),
};

export const newRequestKey = (): string =>
  `ui-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)}`;

/** Field issues from a 400/422 response, keyed by the last path segment. */
export function fieldIssues(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError)) return {};
  const issues = (e.details as { issues?: Array<{ field: string; message: string }> } | null)
    ?.issues;
  const out: Record<string, string> = {};
  for (const i of issues ?? []) {
    const key = i.field.split('.').filter((p) => p !== 'facts' && p !== 'changes')[0] ?? 'form';
    out[key] = out[key] ? `${out[key]} ${i.message}` : i.message;
  }
  return out;
}
