import {
  inference,
  leads,
  operationStore,
  verification,
  type leads as Leads,
  type TenantHandle,
} from '@wma/db';
import {
  createLiveClient,
  planUse,
  readPosting,
  type CodexPort,
  type PlanUse,
  type StructuredLlm,
} from '@wma/llm';
import { tidyIssues, type InferenceReason, type ReplyIssue } from '@wma/shared';

/**
 * Has Codex read the postings that rules could not read in full, and evaluates each again with what
 * it found. What it reads are facts with their words. The owner's rules are applied here, on this
 * machine, and Codex never sees them.
 */
export interface SemanticRun {
  /** Texts looked at, and what became of them. Codes only. */
  outcomes: Record<string, number>;
  /** What was wrong with the replies: codes and field names. */
  issues: ReplyIssue[];
  /** What an evaluation said before and after, such as `review > reject`. */
  changes: Record<string, number>;
  leads: { id: string; before: string; after: string; facts: number }[];
  claims: number;
  held: number;
  /** Why the rest was left for later, or null when every open posting was looked at. */
  ended: string | null;
}

/** A client that also says whether a failure was an old one: then nothing was asked this time. */
export function watched(llm: StructuredLlm): { llm: StructuredLlm; waits: () => boolean } {
  let waits = false;
  return {
    waits: () => waits,
    llm: {
      model: llm.model,
      generateStructured: async (req) => {
        try {
          return await llm.generateStructured(req);
        } catch (e) {
          const r = (e as { report?: { calls: number; attempts: number } }).report;
          // It failed before and waits for the owner. That says nothing about the next text.
          waits = r !== undefined && r.calls === 0 && r.attempts > 0;
          throw e;
        }
      },
    },
  };
}

/** Longer than any posting seen. More is not sent. */
const MAX_TEXT = 40_000;

/**
 * The calls one run may make, whatever the permission and the last 24 hours leave. Counted before
 * each call and never given back, so a call that fails, breaks off or is tried again counts too.
 */
export function runLimit(most: number): () => boolean {
  let left = most;
  return () => left > 0 && left-- > 0;
}

/** What a run used, as Codex and the account tell it: tokens, and the plan before and after. */
export function countingUse(port: CodexPort) {
  const tokens = { calls: 0, unknown: 0, input: 0, output: 0 };
  let first: PlanUse[] | null = null;
  const watched: CodexPort = {
    async account(...a) {
      const seen = await port.account(...a);
      if (seen) first ??= planUse(seen.limits);
      return seen;
    },
    async run(...a) {
      const r = await port.run(...a);
      tokens.calls++;
      if (r.ok && r.usage) {
        tokens.input += r.usage.input_tokens + r.usage.cache_read_input_tokens;
        tokens.output += r.usage.output_tokens;
      } else tokens.unknown++;
      return r;
    },
  };
  return {
    port: watched,
    /** Looks at the account once more, which is no call to a model. */
    async report(): Promise<string[]> {
      if (!tokens.calls) return [];
      const seen = await port.account().catch(() => null);
      const told = `${tokens.input} in, ${tokens.output} out`;
      const used = (seen ? planUse(seen.limits) : []).map((w) => {
        const was = first?.find((f) => f.minutes === w.minutes)?.percent;
        return `${w.minutes / 60} hours ${was ?? '?'}% > ${w.percent}%`;
      });
      return [
        `tokens           ${told}${tokens.unknown ? `, not told for ${tokens.unknown} calls` : ''}`,
        `plan used        ${used.join(', ') || 'not told'}`,
      ];
    },
  };
}

/** The client for one text, or one employer: its calls are counted against the owner's permission and tied to it. */
export function liveClient(
  h: TenantHandle,
  userId: string,
  port: CodexPort,
  model: string,
  about: { observation_id: string } | { dossier_id: string },
  now: () => Date,
  build = 'unknown',
  mayCall: () => boolean = () => true,
): StructuredLlm {
  let call: string | null = null;
  return createLiveClient(
    port,
    {
      async statement() {
        const p = await inference.currentPermission(h, userId, now());
        // It names the model too, so another permission does not carry a client over.
        if (!p || p.model !== model) return null;
        const c = await inference.currentConfirmation(h, userId, now());
        return c && { automatic_reload: 'off', said_at: c.said_at };
      },
      sameAccount: (digest) => inference.sameAccount(h, userId, digest, now()),
      async take(key, prompt, cli) {
        if (!mayCall()) return 'limit_reached';
        const r = await inference.takeCall(h, userId, { key, prompt, about, build, cli }, now());
        if ('reason' in r) return r.reason;
        call = r.id;
        return null;
      },
      async settle({ reason, elapsed_ms, issues }) {
        if (call)
          await inference.settleCall(h, userId, call, {
            outcome: reason ?? 'done',
            elapsed_ms,
            issues,
          });
        call = null;
      },
      async credits() {
        await inference.endPermission(h, userId, 'credits_seen', now());
        await inference.withdrawConfirmation(h, userId, 'credits_seen', now());
      },
    },
    { model, now },
  );
}

export async function readOpenPostings(
  h: TenantHandle,
  userId: string,
  client: (observationId: string) => StructuredLlm,
  options: {
    today: string;
    deps: Leads.LeadDeps;
    /** At most this many postings, and no new one after this moment. */
    most: number;
    until?: Date;
    only?: string;
    stopped?: () => boolean;
    signal?: AbortSignal;
  },
): Promise<SemanticRun> {
  const run: SemanticRun = {
    outcomes: {},
    issues: [],
    changes: {},
    leads: [],
    claims: 0,
    held: 0,
    ended: null,
  };
  const add = (to: Record<string, number>, code: string) => (to[code] = (to[code] ?? 0) + 1);
  const { deps, today } = options;
  const operations = operationStore(h, userId);
  let read = 0;
  const open = await leads.openLeads(h, userId, deps, options.only);
  if (options.only && !open.length) return { ...run, ended: 'not_open' };
  for (const lead of open) {
    const texts = await leads.unreadTexts(h, userId, lead.id);
    if (!texts.length) continue;
    for (const t of texts) await leads.readByRules(h, userId, t.basis.observation_id);
    // Rules or a profile that changed since may have settled it. Then nothing is sent.
    const before = await leads.evaluate(h, userId, lead.id, today, deps);
    if (before.effective.action !== 'review') {
      add(run.outcomes, 'settled_by_rules');
      continue;
    }
    let facts = 0;
    let kept = false;
    for (const t of texts) {
      if (options.stopped?.() || options.signal?.aborted) return { ...run, ended: 'stopped' };
      if (read >= options.most) return { ...run, ended: 'enough_for_now' };
      if (options.until && deps.now() >= options.until) return { ...run, ended: 'out_of_time' };
      if (t.text.length > MAX_TEXT) {
        add(run.outcomes, 'too_long');
        continue;
      }
      read++;
      const { llm, waits } = watched(client(t.basis.observation_id));
      const got = await readPosting(llm, t.text, { operations, signal: options.signal });
      run.issues = tidyIssues([...run.issues, ...(got.issues ?? [])]);
      if (!got.ok) {
        add(run.outcomes, waits() ? 'waiting' : got.reason);
        const here: InferenceReason[] = ['invalid_result'];
        if (waits() || here.includes(got.reason)) continue;
        // Anything else would go wrong with the next text too.
        return { ...run, ended: got.reason };
      }
      run.claims += got.claims;
      run.held += got.held;
      for (const [k, n] of Object.entries(got.refused))
        run.outcomes[`refused.${k}`] = (run.outcomes[`refused.${k}`] ?? 0) + n;
      try {
        const saved = await leads.saveSemantic(h, userId, t.basis, got.extraction);
        add(run.outcomes, saved);
        kept ||= saved === 'saved';
        facts += got.extraction.annotations.length;
      } catch (e) {
        if (!(e instanceof verification.SupersededError)) throw e;
        add(run.outcomes, 'text_changed');
      }
    }
    if (!kept) continue;
    const after = await leads.evaluate(h, userId, lead.id, today, deps);
    const [b, a] = [before.effective.action, after.effective.action];
    add(run.changes, `${b} > ${a}`);
    run.leads.push({ id: lead.id, before: b, after: a, facts });
  }
  return run;
}
