import type {
  CompetencyEvidence,
  FactItem,
  ImportComparison,
  ImportSuggestion,
  ProfileItem,
  PublicProfile,
  PublicProposal,
  SectionName,
} from '@wma/shared/owner-profile';
import { request } from '../../api';

const P = '/api/owner-profile';

export interface RevisionSummary {
  id: string;
  section: SectionName;
  number: number;
  approved_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  item_count: number;
}
export interface Revision extends Omit<RevisionSummary, 'item_count'> {
  items: ProfileItem[];
}
export interface SectionView {
  section: SectionName;
  draft: { version: number; items: ProfileItem[]; updated_at: string | null };
  approved: Revision | null;
  revisions: RevisionSummary[];
}
export interface SectionOverview {
  section: SectionName;
  draft_items: number;
  approved: RevisionSummary | null;
  pending: boolean;
}
export interface Source {
  id: string;
  kind: string;
  label: string;
}
export interface Preview {
  draft_version: number;
  suggestions: (ImportSuggestion & ImportComparison)[];
  untouched: FactItem[];
  unmapped: { line: number; text: string }[];
}
export interface TimeWorked {
  as_of: string;
  engineering: CompetencyEvidence;
  competencies: { name: string; paid: CompetencyEvidence; independent: string }[];
}

export const profileApi = {
  overview: () => request<{ sections: SectionOverview[] }>('GET', P),
  section: (s: SectionName) => request<SectionView>('GET', `${P}/sections/${s}`),
  save: (s: SectionName, expected_version: number, items: ProfileItem[]) =>
    request<{ version: number }>('PUT', `${P}/sections/${s}/draft`, {
      json: { expected_version, items },
    }),
  approve: (
    s: SectionName,
    body: {
      expected_version: number;
      expected_revision_id: string | null;
      item_ids: string[];
      remove_ids: string[];
    },
  ) => request<Revision>('POST', `${P}/sections/${s}/approve`, { json: body }),
  revision: (id: string) => request<Revision>('GET', `${P}/revisions/${id}`),
  revoke: (id: string, reason: string) =>
    request<RevisionSummary>('POST', `${P}/revisions/${id}/revoke`, { json: { reason } }),
  sources: () => request<{ sources: Source[] }>('GET', `${P}/sources`),
  addSource: (kind: 'document' | 'statement', label: string) =>
    request<Source>('POST', `${P}/sources`, { json: { kind, label } }),
  preview: (text: string) => request<Preview>('POST', `${P}/import/preview`, { json: { text } }),
  importText: (body: {
    text: string;
    label: string;
    expected_version: number;
    choices: { id: string; action: 'add' | 'amend' | 'dispute' | 'replace' }[];
  }) =>
    request<{ version: number; added: number; duplicates: number }>('POST', `${P}/import`, {
      json: body,
    }),
  publicView: (as_of: string) =>
    request<{ profile: PublicProfile; proposal: PublicProposal }>('POST', `${P}/public-view`, {
      json: { as_of },
    }),
  tenure: (as_of: string, from: 'draft' | 'approved') =>
    request<TimeWorked>('POST', `${P}/tenure`, { json: { as_of, from } }),
};
