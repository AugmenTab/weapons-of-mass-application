import type { EvidenceLabel } from '@wma/shared';
import { errorMessage, request } from '../../api';
import { newRequestKey } from './api';

export interface PendingFile {
  file: File;
  label: EvidenceLabel;
  purpose: 'confirmation' | 'supporting';
  attestation: string;
}

/** Declared type for a local file; the server checks the content itself. */
export function mediaTypeOf(file: File): string {
  const n = file.name.toLowerCase();
  if (n.endsWith('.eml')) return 'message/rfc822';
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.txt')) return 'text/plain';
  return file.type || 'application/octet-stream';
}

export async function uploadEvidence(
  file: File,
  domain: string,
  label: string,
  redactionOf?: string,
): Promise<{ evidence_id: string; deduplicated: boolean }> {
  const q = new URLSearchParams({
    idempotency_key: newRequestKey(),
    domain,
    label,
    name: file.name,
  });
  if (redactionOf) q.set('redaction_of', redactionOf);
  return request('POST', `/api/ledger/evidence?${q}`, {
    raw: { body: file, type: mediaTypeOf(file) },
  });
}

export function linkEvidence(
  activityId: string,
  evidenceId: string,
  purpose: 'confirmation' | 'supporting',
  attestation: string | null,
) {
  return request<{ link_id: string }>('POST', `/api/ledger/activities/${activityId}/evidence`, {
    json: { idempotency_key: newRequestKey(), evidence_id: evidenceId, purpose, attestation },
  });
}

/** Uploads and links each file; the activity stays saved, and any file problem is reported. */
export async function uploadAndLink(
  activityId: string,
  domain: string,
  files: PendingFile[],
): Promise<string[]> {
  return (await uploadAndLinkAll(activityId, domain, files)).problems;
}

/** Like uploadAndLink, also counting confirmation links that succeeded. */
export async function uploadAndLinkAll(
  activityId: string,
  domain: string,
  files: PendingFile[],
): Promise<{ problems: string[]; confirmations: number }> {
  const problems: string[] = [];
  let confirmations = 0;
  for (const f of files) {
    try {
      const up = await uploadEvidence(f.file, domain, f.label);
      await linkEvidence(
        activityId,
        up.evidence_id,
        f.purpose,
        f.purpose === 'confirmation' ? f.attestation.trim() || null : null,
      );
      if (f.purpose === 'confirmation') confirmations++;
    } catch (e) {
      problems.push(`${f.file.name}: ${errorMessage(e)} The activity was saved without it.`);
    }
  }
  return { problems, confirmations };
}
