import type {
  ExportRequestInput,
  ReminderInput,
  ReportData,
  ReportRequestInput,
  RequirementInput,
  SelectionInput,
} from '@wma/shared';
import { request } from '../../api';

export interface ReportFile {
  id: string;
  format: string;
  file_name: string;
  sha256: string;
  byte_count: number;
  export_id: string;
  created_at: string;
}

export interface ReportView {
  id: string;
  root_id: string;
  parent_id: string | null;
  revision: number;
  type: 'employment' | 'weekly' | 'commercial';
  request: Record<string, unknown>;
  generated_at: string;
  template: string;
  data: ReportData;
  data_sha256: string;
  filing_date: string | null;
  hold: boolean;
  live_changed: boolean;
  files: ReportFile[];
  revisions: Array<{ id: string; revision: number; generated_at: string }>;
  retention: { suggested_review_after: string | null; reason: string };
}

export interface ReportSummary {
  id: string;
  root_id: string;
  revision: number;
  type: string;
  range: ReportData['range'];
  generated_at: string;
  file_count: number;
  latest_in_chain: boolean;
}

export interface WeekCandidate {
  activity_id: string;
  revision: number;
  date: string;
  time: string | null;
  kind: string;
  result: string | null;
  mode: string;
  organization: string | null;
  title: string | null;
  state: 'selectable' | 'needs_review' | 'not_creditable' | 'not_an_action' | 'outside_week';
  selected: boolean;
  stale: boolean;
  reviewed_assisted: boolean;
}

export interface Requirement {
  id: string;
  effective_sunday: string;
  end_sunday: string | null;
  status: 'value' | 'unknown' | 'exempt';
  value: number | null;
  note: string | null;
  created_at: string;
}

export interface Dashboard {
  today: string;
  reminders: Array<{
    id: string;
    kind: string;
    title: string;
    due_date: string;
    note: string | null;
    snoozed_until: string | null;
    state: 'upcoming' | 'due' | 'overdue' | 'later' | 'snoozed' | 'done';
  }>;
  weeks: Array<{
    week_start: string;
    week_end: string;
    requirement: { status: string; value: number | null };
    selected: number;
    incomplete: boolean;
    in_progress: boolean;
  }>;
}

export const reportsApi = {
  list: () => request<{ reports: ReportSummary[] }>('GET', '/api/reports'),
  create: (body: ReportRequestInput) => request<ReportView>('POST', '/api/reports', { json: body }),
  get: (id: string) => request<ReportView>('GET', `/api/reports/${id}`),
  regenerate: (id: string, requestKey: string) =>
    request<ReportView>('POST', `/api/reports/${id}/regenerate`, {
      json: { request_key: requestKey },
    }),
  notes: (id: string, body: { filing_date: string | null; hold: boolean }) =>
    request<ReportView>('POST', `/api/reports/${id}/notes`, { json: body }),
  exportFiles: (id: string, body: ExportRequestInput) =>
    request<{ export_id: string; files: ReportFile[]; replayed: boolean }>(
      'POST',
      `/api/reports/${id}/exports`,
      { json: body },
    ),
  week: (sunday: string) =>
    request<{
      week_start: string;
      week_end: string;
      candidates: WeekCandidate[];
      requirement: { status: string; value: number | null };
      claimant_name?: string | null;
    }>('GET', `/api/reports/weeks/${sunday}`),
  select: (body: SelectionInput) =>
    request<void>('POST', '/api/reports/selections', { json: body }),
  deselect: (week_start: string, activity_id: string) =>
    request<void>('POST', '/api/reports/selections/remove', { json: { week_start, activity_id } }),
  requirements: () => request<{ requirements: Requirement[] }>('GET', '/api/reports/requirements'),
  addRequirement: (body: RequirementInput) =>
    request<{ requirements: Requirement[] }>('POST', '/api/reports/requirements', { json: body }),
  dashboard: () => request<Dashboard>('GET', '/api/reports/dashboard'),
  addReminder: (body: ReminderInput) =>
    request<{ id: string }>('POST', '/api/reports/reminders', { json: body }),
  updateReminder: (id: string, body: { acknowledge?: boolean; snooze_until?: string | null }) =>
    request<void>('POST', `/api/reports/reminders/${id}`, { json: body }),
};

export const fileUrl = (id: string) => `/api/reports/files/${id}`;
