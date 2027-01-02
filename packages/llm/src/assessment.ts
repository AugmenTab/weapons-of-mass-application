import { InferenceDeniedError, type InferenceReason } from '@wma/shared';
import {
  Assessment,
  ASSESSMENT_INSTRUCTIONS,
  ASSESSMENT_PROMPT,
  assessmentMessage,
} from '@wma/shared/assessment';
import { z } from 'zod';
import type { OperationStore, StructuredLlm } from './types';

const Reply = z.record(z.string(), z.unknown());

/**
 * One posting held against the owner's background and policy, in one call without any tool. The
 * reply is kept as it is: `checkAssessment` says field by field what of it can be used.
 */
export async function assessPosting(
  llm: StructuredLlm,
  input: { background: string; policy: string; posting: string },
  options: { operations: OperationStore; signal?: AbortSignal },
): Promise<{ ok: true; reply: unknown } | { ok: false; reason: InferenceReason }> {
  try {
    const r = await llm.generateStructured({
      ...options,
      prompt: ASSESSMENT_PROMPT,
      system: ASSESSMENT_INSTRUCTIONS,
      user: assessmentMessage(input.background, input.policy, input.posting),
      schema: Assessment,
      salvage: {
        schema: Reply,
        take: (v) => {
          const o = Reply.safeParse(v).data;
          return o ? { output: o } : null;
        },
      },
    });
    return { ok: true, reply: r.output };
  } catch (e) {
    const reason = e instanceof InferenceDeniedError ? e.report.reason : null;
    return { ok: false, reason: reason ?? 'execution_failed' };
  }
}
