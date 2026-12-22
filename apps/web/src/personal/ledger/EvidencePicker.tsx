import { useId, useState, type DragEvent } from 'react';
import { EvidenceLabel } from '@wma/shared';
import type { PendingFile } from './evidence-upload';

export const EVIDENCE_LABEL_TEXT: Record<string, string> = {
  receipt: 'Receipt',
  confirmation_page: 'Confirmation page',
  resume: 'Résumé',
  cover_letter: 'Cover letter',
  listing_snapshot: 'Listing snapshot',
  interview: 'Interview material',
  correspondence: 'Correspondence',
  other: 'Other',
};

/**
 * Local files only (PDF, PNG, JPEG, text, saved email). Choosing a file links nothing until the
 * record is saved; a confirmation needs a sentence on what the file shows.
 */
export function EvidencePicker({
  files,
  onChange,
}: {
  files: PendingFile[];
  onChange: (f: PendingFile[]) => void;
}) {
  const id = useId();
  const [over, setOver] = useState(false);
  const add = (list: FileList | null) => {
    if (!list) return;
    onChange([
      ...files,
      ...[...list].map((file): PendingFile => ({
        file,
        label: 'receipt',
        purpose: 'confirmation',
        attestation: '',
      })),
    ]);
  };
  const update = (i: number, patch: Partial<PendingFile>) =>
    onChange(files.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    add(e.dataTransfer.files);
  };
  return (
    <fieldset className="field">
      <legend>Receipts and documents (optional)</legend>
      <div
        className={`dropzone${over ? ' over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <label htmlFor={id}>Choose files, or drop them here</label>
        <input
          id={id}
          type="file"
          multiple
          accept=".pdf,.png,.jpg,.jpeg,.txt,.eml,application/pdf,image/png,image/jpeg,text/plain,message/rfc822"
          onChange={(e) => {
            add(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {files.length > 0 && (
        <ul className="rows">
          {files.map((f, i) => (
            <li key={`${f.file.name}-${i}`}>
              <span>{f.file.name}</span>
              <label>
                Kind
                <select
                  value={f.label}
                  onChange={(e) => update(i, { label: e.target.value as PendingFile['label'] })}
                >
                  {EvidenceLabel.options.map((l) => (
                    <option key={l} value={l}>
                      {EVIDENCE_LABEL_TEXT[l]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Use
                <select
                  value={f.purpose}
                  onChange={(e) => update(i, { purpose: e.target.value as PendingFile['purpose'] })}
                >
                  <option value="confirmation">Shows this happened</option>
                  <option value="supporting">Supporting material</option>
                </select>
              </label>
              {f.purpose === 'confirmation' && (
                <label>
                  What it shows
                  <input
                    value={f.attestation}
                    onChange={(e) => update(i, { attestation: e.target.value })}
                    placeholder="e.g. the employer's receipt for this application"
                  />
                </label>
              )}
              <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
