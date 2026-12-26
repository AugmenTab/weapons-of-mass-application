import { createHash } from 'node:crypto';
import { boardPublicUrl } from '@wma/discovery';
import { discovery, leads, verification } from '@wma/db';
import { partyKey } from '@wma/shared/screening';
import { boardLine, formAddress, pageReader, readFormText } from './pages';
import { postingUrl } from '../discovery/alerts';
import type { DiscoverDeps } from './discover';
import type { Employer, Reference } from './settings';

/**
 * After the boards were read: reads each posting by fixed rules, judges it, and verifies the ones
 * nothing speaks against. Every record names its rule. What no rule settles stays open and is
 * counted, so that what is left for the owner can be seen.
 */

/** Days a rule's record about an organization counts, and when it is worth reading again. */
const KEEP = 30;
const AGAIN = 23;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface Judged {
  counts: Record<string, number>;
  items: discovery.Item[];
  detail: string | null;
}
type Posting = Awaited<ReturnType<typeof discovery.listed>>[number];
type Lead = Awaited<ReturnType<typeof leads.getLead>>;

/** The sentence, where it stands by itself. In the middle of another one it may be denied. */
export function standsAlone(text: string, sentence: string): boolean {
  const at = text.indexOf(sentence);
  if (at < 0 || text.indexOf(sentence, at + 1) >= 0) return false;
  const before = text.slice(0, at);
  const after = text[at + sentence.length];
  return (
    /(?:^|\n|[.!?] )$/.test(before) && (after === undefined || after === '\n' || after === ' ')
  );
}
export const filled = (s: string, e: Employer, encode = false) =>
  s.replace(/\{(name|domain)\}/g, (_m, k: 'name' | 'domain') =>
    encode ? encodeURIComponent(e[k]) : e[k],
  );

class Judge {
  readonly today: string;
  readonly reader: verification.SourceReader;
  readonly deps: { now: () => Date };
  constructor(
    readonly d: DiscoverDeps,
    /** Fails once the run was stopped or taken over. */
    readonly go: () => Promise<void>,
  ) {
    this.deps = { now: d.now };
    this.today = d.now().toISOString().slice(0, 10);
    const pages = d.settings.employers.flatMap((e) => [
      ...e.pages,
      ...d.settings.references.map((r) => filled(r.url, e, true)),
    ]);
    this.reader = pageReader({
      fetch: d.pages,
      now: d.now,
      stopped: d.stopped,
      hosts: new Set(pages.map((p) => new URL(p).host)),
    });
  }

  /** The newest text of a page beside this lead, read now. Null when it could not be read. */
  private async page(lead: Lead, url: string) {
    await this.go();
    const { handle: h, userId } = this.d;
    const { id } = await leads.addSource(h, userId, lead.id, {
      role: 'unknown',
      purpose: 'evidence',
      url,
    });
    const a = await verification.acquire(h, userId, id, `page.${this.today}.${id}`, {
      ...this.deps,
      reader: this.reader,
      sleep: async (ms) => {
        await this.d.sleep(ms);
        await this.go();
      },
    });
    if (!a.observation_id || a.status !== 'succeeded') return null;
    const now = await leads.getLead(h, userId, lead.id, this.deps);
    const text = now.sources
      .find((s) => s.id === id)!
      .observations.find((o) => o.id === a.observation_id)!.text!;
    return { id: a.observation_id, text };
  }

  private record(rule: string, observation_id: string, quote: string, days: number, check: object) {
    return verification.recordByRule(this.d.handle, this.d.userId, rule, {
      evidence: [{ observation_id, quote }],
      confidence: 'high',
      effective_from: null,
      effective_until: null,
      expires_on: addDays(this.today, days),
      note: null,
      ...check,
    });
  }

  /** The organization's own pages and the reference pages, unless that was done lately. */
  private async organization(
    lead: Lead,
    source: Lead['sources'][number],
    p: Posting,
    e: Employer,
    org: string,
  ) {
    const { handle: h, userId, settings } = this.d;
    const kept = (await verification.checksByRule(h, userId, org)).filter(
      (c) => c.expires_on > addDays(this.today, AGAIN),
    );
    const b = discovery.readBoardKey(p.board!)!;
    const tenant = p.board!;
    const line = boardLine(boardPublicUrl(b.ats, b.slug, b.region));
    const authority = source.role !== 'self_hiring_employer';
    const has = (topic: string, about: object) =>
      kept.some(
        (c) =>
          c.topic === topic &&
          Object.entries(about).every(([k, v]) => (c as Record<string, unknown>)[k] === v),
      );
    if (!has('board', { tenant }) || (authority && !has('authority', { source_id: source.id }))) {
      for (const url of e.pages) {
        const page = await this.page(lead, url);
        if (!page || !standsAlone(page.text, line)) continue;
        await this.record('board-link/1', page.id, line, KEEP, {
          topic: 'board',
          organization_id: org,
          tenant,
          says: 'endorsed',
        });
        // Its own site sends applicants there. That lets the board collect, whoever described it.
        if (authority)
          await this.record('board-link/1', page.id, line, KEEP, {
            topic: 'authority',
            source_id: source.id,
            says: 'authorized',
          });
        break;
      }
    }
    for (const r of settings.references) {
      const check = referenceCheck(r, org);
      if (has(check.topic, 'category' in check ? { category: check.category } : {})) continue;
      const page = await this.page(lead, filled(r.url, e, true));
      const words = filled(r.sentence, e);
      if (page && standsAlone(page.text, words))
        await this.record('reference-page/1', page.id, words, KEEP, check);
    }
  }

  /** Verifies one posting that nothing speaks against. Answers what is in the way, if anything. */
  async verify(lead: Lead, p: Posting): Promise<string[]> {
    const { handle: h, userId, settings } = this.d;
    const source = lead.sources.find((s) => s.id === p.source_id)!;
    const look = source.observations.findLast((o) => o.text !== null)!;
    const facts = look.extraction?.body.annotations ?? [];
    const e = settings.employers.find(
      (x) => p.board && x.boards.some((b) => discovery.boardKey(b) === p.board),
    );
    if (!p.board || !e) return ['employer_not_set_up'];
    // The board is the owner's word. The posting has to agree on whose it is.
    const names = facts.flatMap((a) =>
      a.kind === 'party' && a.role === 'employer' ? [a.name] : [],
    );
    if (!names.length || names.some((n) => partyKey(n) !== partyKey(e.name)))
      return ['employer_differs'];

    const org = await verification.organizationByRule(h, userId, 'configured-employer/1', {
      name: e.name,
      domain: e.domain,
    });
    const b = discovery.readBoardKey(p.board)!;
    const number = p.key.slice(p.board.length + 1);
    const ref = { ats: b.ats, boardSlug: b.slug, region: b.region, atsJobId: number };
    const title = look.text!.split('\n')[0]!;
    const opening = await verification.linkByRule(h, userId, 'posting-number/1', {
      source_id: source.id,
      organization_id: org,
      title,
      requisition: number,
      reason: `Its number on ${p.board}, a board of this employer in your settings`,
    });
    if (!opening) return ['link_is_yours'];
    await this.organization(lead, source, p, e, org);

    // That the board lists it today, as its interface said a moment ago.
    await this.go();
    const url = postingUrl(ref);
    const { id: board } = await leads.addSource(h, userId, lead.id, {
      role: 'unknown',
      purpose: 'evidence',
      url: boardPublicUrl(b.ats, b.slug, b.region),
    });
    const text = `Listed on ${p.board}, by its public interface on ${this.today}.\nPosting ${number}: ${title}\nAddress: <${url}>`;
    const [, posted, address] = text.split('\n');
    const seen = await leads.observe(
      h,
      userId,
      board,
      {
        request_key: `listed.${this.today}.${createHash('sha256').update(text).digest('hex').slice(0, 24)}`,
        method: 'api',
        text,
      },
      this.deps,
    );
    await this.record('listed-today/1', seen.id, posted!, 7, {
      topic: 'vacancy',
      opening_id: opening,
      says: 'open',
    });
    await this.record('listed-today/1', seen.id, address!, 3, {
      topic: 'route',
      opening_id: opening,
      url,
      says: 'available',
    });
    const place = facts.find((a) => a.kind === 'location' && a.mode === 'remote');
    if (source.role !== 'self_hiring_employer' && place) {
      const words = look.text!.slice(place.evidence[0]!.start, place.evidence[0]!.end);
      if (look.text!.split(words).length === 2)
        await this.record('employer-board-says/1', look.id, words, 14, {
          topic: 'remote',
          opening_id: opening,
          says: 'confirmed',
        });
    }
    const kept = await verification.checksByRule(h, userId, opening);
    if (!kept.some((c) => c.topic === 'burden' && c.expires_on > addDays(this.today, 7))) {
      const form = formAddress(ref);
      const page = form && (await this.page(lead, form));
      const asks = page && readFormText(page.text);
      if (page && asks)
        await this.record('form-fields/1', page.id, asks.quote, 14, {
          topic: 'burden',
          opening_id: opening,
          items: asks.items,
          later_stages: 'unknown',
        });
    }
    await this.go();
    const d = await verification.verify(h, userId, lead.id, this.deps);
    if (d.standing === 'verified') return [];
    const main = d.result.sources.find((s) => s.source_id === d.result.source_id)!;
    return [...new Set(main.findings.filter((f) => f.effect !== 'note').map((f) => f.code))];
  }
}

function referenceCheck(r: Reference, organization_id: string) {
  return r.shows === 'registered'
    ? { topic: 'identity' as const, organization_id, says: 'confirmed' as const }
    : {
        topic: 'conduct' as const,
        organization_id,
        division: null,
        category: r.category!,
        relation: 'none_found' as const,
        period: 'current' as const,
        role_contributes: 'unknown' as const,
      };
}

export async function judgeFound(
  d: DiscoverDeps,
  /** Postings whose own source returned the text that is saved, in this run. */
  seen: ReadonlySet<string>,
  go: () => Promise<void>,
  isFatal: (e: unknown) => boolean,
): Promise<Judged> {
  const { handle: h, userId } = d;
  const judge = new Judge(d, go);
  const counts: Record<string, number> = {
    verified: 0,
    eligible: 0,
    open: 0,
    rejected: 0,
    not_judged: 0,
  };
  const items: discovery.Item[] = [];
  /** Only the kind of error. Its message may quote the posting. */
  const failures = new Set<string>();
  const add = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);
  for (const p of await discovery.listed(h, userId)) {
    // Nothing new is known about a posting its source did not return in this run. An earlier look, or
    // a mention elsewhere, does not show that it is listed today. Nor is one judged by a text its
    // source no longer gives, which is so while a board is read only in part.
    if (!seen.has(p.key)) {
      add('not_read');
      continue;
    }
    await go();
    try {
      const before = await leads.getLead(h, userId, p.lead_id, judge.deps);
      const look = before.sources
        .find((s) => s.id === p.source_id)!
        .observations.findLast((o) => o.text !== null);
      if (look) await leads.readByRules(h, userId, look.id);
      const e = await leads.evaluate(h, userId, p.lead_id, judge.today, judge.deps);
      const { action, review } = e.effective;
      if (action === 'reject' || action === 'skipped' || e.result.duplicate?.kind === 'submitted') {
        add(action === 'reject' ? 'rejected' : 'done');
        continue;
      }
      if (action === 'review') {
        add('open');
        const main = e.result.sources.find((s) => s.source_id === e.result.source_id)!;
        const codes = main.findings
          .filter((f) => f.effect === 'investigate' || f.effect === 'owner_choice')
          .map((f) => f.code);
        for (const c of new Set(codes)) add(`needs.${c}`);
        if (review === 'owner_choice') items.push({ lead_id: p.lead_id, what: 'yours' });
        continue;
      }
      const lead = await leads.getLead(h, userId, p.lead_id, judge.deps);
      const open = await judge.verify(lead, p);
      add(open.length ? 'eligible' : 'verified');
      for (const c of open) add(`needs.${c}`);
      items.push({ lead_id: p.lead_id, what: open.length ? 'yours' : 'verified' });
    } catch (x) {
      if (isFatal(x)) throw x;
      // One lead that cannot be judged says so, and costs the others nothing.
      add('not_judged');
      failures.add(x instanceof Error ? x.name : 'unknown');
    }
  }
  const detail = failures.size
    ? `${counts.not_judged} could not be judged (${[...failures].sort().join(', ')})`
    : null;
  return { counts, items, detail };
}
