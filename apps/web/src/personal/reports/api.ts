import type {
  DownloadRequestInput,
  ReminderInput,
  ReportData,
  ReportRequestInput,
  RequirementInput,
} from '@wma/shared';
import { request, requestFile } from '../../api';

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
  latest_in_chain: boolean;
}

export interface LogCandidate {
  activity_id: string;
  date: string;
  time: string | null;
  kind: string;
  result: string | null;
  mode: string;
  organization: string | null;
  title: string | null;
  state: 'selectable' | 'needs_review' | 'not_creditable' | 'not_an_action';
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
    done: number;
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
  /** The browser puts the file where it puts every download. */
  download: async (id: string, body: DownloadRequestInput) => {
    const { blob, name } = await requestFile(`/api/reports/${id}/download`, body);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name ?? `report.${body.format}`;
    document.body.append(a);
    a.click();
    a.remove();
    // The browser may still be reading it right after the click.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
  log: (start: string, end: string) =>
    request<{
      candidates: LogCandidate[];
      requirement: NonNullable<ReportData['requirement']>;
      claimant_name?: string | null;
    }>('GET', `/api/reports/log?${new URLSearchParams({ start, end }).toString()}`),
  requirements: () => request<{ requirements: Requirement[] }>('GET', '/api/reports/requirements'),
  addRequirement: (body: RequirementInput) =>
    request<{ requirements: Requirement[] }>('POST', '/api/reports/requirements', { json: body }),
  dashboard: () => request<Dashboard>('GET', '/api/reports/dashboard'),
  addReminder: (body: ReminderInput) =>
    request<{ id: string }>('POST', '/api/reports/reminders', { json: body }),
  updateReminder: (id: string, body: { acknowledge?: boolean; snooze_until?: string | null }) =>
    request<void>('POST', `/api/reports/reminders/${id}`, { json: body }),
};
