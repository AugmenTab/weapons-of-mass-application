import { leads, operationStore, verification, type TenantHandle } from '@wma/db';
import { readLead, type StructuredLlm } from '@wma/llm';
import { InferenceDeniedError, type InferenceReport } from '@wma/shared';

/**
 * Has a model propose facts for the postings that rules could not read in full. No command calls
 * this: no mode permits a model, and the gate refuses live calls anyway, so it runs in tests only.
 * What comes back is kept as an unchecked draft. It never clears, rejects or verifies anything.
 *
 * The model is sent one posting at a time and nothing else: no profile, rules, history or notes.
 */
export interface SemanticRun {
  /** Processes started. A reply that was kept from an earlier run starts none. */
  calls: number;
  elapsed_ms: number;
  /** How many texts ended which way. Codes only. */
  outcomes: Record<string, number>;
  /** Why the rest was left for later, or null when every text was looked at. */
  ended: string | null;
}

/** Longer than any posting seen. More is not sent. */
const MAX_TEXT = 40_000;
/** What went wrong with one reply. Anything else would go wrong with the next text too. */
const THIS_TEXT_ONLY = new Set<string>(['invalid_result', 'unsupported_claim']);

export async function proposeFacts(
  h: TenantHandle,
  userId: string,
  llm: StructuredLlm,
  leadIds: string[],
  options: { most?: number; stopped?: () => boolean; signal?: AbortSignal } = {},
): Promise<SemanticRun> {
  const run: SemanticRun = { calls: 0, elapsed_ms: 0, outcomes: {}, ended: null };
  const add = (code: string) => (run.outcomes[code] = (run.outcomes[code] ?? 0) + 1);
  const operations = operationStore(h, userId);
  let report: InferenceReport | null = null;
  const counted: StructuredLlm = {
    model: llm.model,
    async generateStructured(request) {
      report = null;
      try {
        const r = await llm.generateStructured({ ...request, signal: options.signal });
        run.calls += r.calls ?? 1;
        run.elapsed_ms += r.elapsed_ms ?? 0;
        return r;
      } catch (e) {
        if (e instanceof InferenceDeniedError) {
          report = e.report;
          run.calls += e.report.calls;
          // The report counts all attempts, so time is only added for one made just now.
          if (e.report.calls && e.report.attempts === 1) run.elapsed_ms += e.report.elapsed_ms;
        }
        throw e;
      }
    },
  };
  for (const leadId of leadIds) {
    for (const t of await leads.unreadTexts(h, userId, leadId)) {
      if (options.stopped?.() || options.signal?.aborted) return { ...run, ended: 'stopped' };
      if (run.calls >= (options.most ?? 20)) return { ...run, ended: 'enough_for_now' };
      if (t.text.length > MAX_TEXT) {
        add('too_long');
        continue;
      }
      const read = await readLead(counted, t.text, operations);
      if (!read.ok) {
        const r = report as InferenceReport | null;
        // It failed before and waits for the owner. That says nothing about the next text.
        if (r && r.calls === 0 && r.attempts > 0) {
          add('waiting');
          continue;
        }
        add(read.reason);
        if (THIS_TEXT_ONLY.has(read.reason)) continue;
        return { ...run, ended: read.reason };
      }
      try {
        add(await leads.saveProposal(h, userId, t.basis, read.extraction));
      } catch (e) {
        if (!(e instanceof verification.SupersededError)) throw e;
        add('text_changed');
      }
    }
  }
  return run;
}
