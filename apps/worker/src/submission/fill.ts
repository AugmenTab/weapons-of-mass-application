import { decideSelfIdentification } from '@wma/shared';
import { SubmissionFailure } from './failure';
import type { AnswerResolution, FieldDescriptor, FieldValues } from './types';

export interface FillPlan {
  /** Values to type into the form, by field id. */
  values: FieldValues;
  /** What `applications.form_answers` records, by exact question text. */
  answers: Record<string, unknown>;
  /** The form's resume upload, when it has one. */
  resumeField: FieldDescriptor | null;
}

const isSelfIdResolution = (
  r: AnswerResolution | undefined,
): r is Extract<AnswerResolution, { status: 'skipped' | 'disclosure-required' }> =>
  r?.status === 'skipped' || r?.status === 'disclosure-required';

/**
 * Turns the resolver's output into what gets entered and what gets recorded. A self-identification
 * field only ever gets a refusal, and a required one that offers none ends the plan. The first
 * field, in form order, that cannot be filled ends it with the pending reason that names it.
 */
export function planFill(fields: FieldDescriptor[], resolutions: AnswerResolution[]): FillPlan {
  const byId = new Map(resolutions.map((r) => [r.fieldId, r]));
  const values: FieldValues = {};
  const answers: Record<string, unknown> = {};
  let resumeField: FieldDescriptor | null = null;

  for (const f of fields) {
    if (f.classification === 'resume') {
      resumeField ??= f;
      continue;
    }
    const r = byId.get(f.id);
    // Known from the page or found by the resolver: either way the policy decides again here, from
    // the form alone, so no resolver output can put an answer into the plan.
    if (f.classification === 'self-identification' || isSelfIdResolution(r)) {
      const d = decideSelfIdentification(f);
      if (d.action === 'stop') {
        throw new SubmissionFailure('self-identification-required', { field: f.label, why: d.why });
      }
      if (d.action === 'refuse') {
        values[f.id] = f.type === 'checkbox' ? [d.value] : d.value;
        answers[f.label] = values[f.id];
      } else answers[f.label] = { skipped: 'self-identification' };
      continue;
    }
    // The only upload the agent can supply is the resume.
    if (f.type === 'file') {
      if (f.required) throw new SubmissionFailure('unmapped-field', { field: f.label });
      answers[f.label] = null;
      continue;
    }
    if (!r) {
      if (f.required) throw new SubmissionFailure('unmapped-field', { field: f.label });
      answers[f.label] = null;
      continue;
    }
    switch (r.status) {
      case 'filled':
        if (f.required && (r.value === '' || (Array.isArray(r.value) && r.value.length === 0))) {
          throw new SubmissionFailure('unmapped-field', { field: f.label });
        }
        values[f.id] = r.value;
        // Inferred and guessed answers are recorded with their source so they can be shown as such.
        answers[f.label] =
          r.source === 'inferred' || r.source === 'guessed'
            ? { value: r.value, source: r.source }
            : r.value;
        break;
      case 'blank':
        if (f.required && r.reason === 'optional-unanswerable') {
          throw new SubmissionFailure('unanswerable-question', { question: f.label });
        }
        answers[f.label] = null;
        break;
      case 'unanswerable':
        if (f.required) throw new SubmissionFailure('unanswerable-question', { question: f.label });
        answers[f.label] = null;
        break;
      case 'missing-profile-field':
        if (f.required) throw new SubmissionFailure('missing-profile-field', { field: f.label });
        answers[f.label] = null;
        break;
    }
  }
  return { values, answers, resumeField };
}
