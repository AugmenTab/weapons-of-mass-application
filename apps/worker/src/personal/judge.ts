import { createHash } from 'node:crypto';
import { boardPublicUrl } from '@wma/discovery';
import { discovery, leads, verification } from '@wma/db';
import { partyKey } from '@wma/shared/screening';
import { postingOf, type CheckRule } from '@wma/shared/verification';
import { NOT_SHOWN } from './html';
import {
  boardLine,
  formAddress,
  jobLinkOn,
  linksTo,
  pageReader,
  pageWords,
  readFormText,
} from './pages';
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
/** Days a link to one posting counts. Its own site may take a job down sooner than its board. */
const JOB_KEEP = 14;
/** The version of the page reader. What an earlier one kept today is not taken for its answer. */
const PAGES = 'page7';
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface Judged {
  counts: Record<string, number>;
  items: discovery.Item[];
  detail: string | null;
}
type Posting = Awaited<ReturnType<typeof discovery.listed>>[number];
/** By posting: the saved text its source gave again in this run. Null: another text is the newest. */
export type Seen = Map<string, verification.Basis | null>;
/** What the owner saved and what the board says are two texts. Which one counts is theirs to say. */
const DIFFERS = 'needs.your_text_differs';
type Lead = Awaited<ReturnType<typeof leads.getLead>>;

/** Words near a sentence that may take it back, or say that it is not the page's own. */
const DOUBT =
  /\b(?:false|untrue|not|never|nobody|no one|none|neither|nor|cannot|\w+n['\u2019]t|no longer|incorrect(?:ly)?|wrong(?:ly)?|den(?:y|ies|ied)|disputed?|revoked|expired|withdrawn|suspended|dissolved|struck off|alleged(?:ly)?|claims?|claimed|pretends?|rumou?rs?|myths?|hoax|fake|scams?|fraud\w*|former(?:ly)?|previously|until|unless|if|whether|for example|an example|a sample|template|demo|quote[sd]?|error)\b/i;

/**
 * The sentence, where it stands by itself in the words of a page: as a whole paragraph, or complete
 * with its full stop between other sentences of one. A line break ends nothing. What stands before
 * it has to be complete as well, or a heading, and nothing around it may speak against it.
 */
export function standsAlone(words: string, sentence: string): boolean {
  const at = words.indexOf(sentence);
  if (at < 0 || words.indexOf(sentence, at + 1) >= 0) return false;
  const blocks = words.split(/\n{2,}/);
  const n = blocks.findIndex((b) => b.includes(sentence));
  if (n < 0) return false;
  const one = (b: string | undefined) => (b ?? '').replace(/\s+/g, ' ').trim();
  const isHeading = (b: string) => b.startsWith('# ');
  const block = one(blocks[n]).replace(/^# /, '');
  const i = block.indexOf(sentence);
  const [before, after] = [block.slice(0, i), block.slice(i + sentence.length)];
  const complete = /[.!]$/.test(sentence);
  const alone =
    (!before || (complete && /[.!] $/.test(before))) &&
    (!after || (complete && /^ \p{Lu}/u.test(after)));
  const [previous, next] = [one(blocks[n - 1]), one(blocks[n + 1])];
  const heading = one(blocks.slice(0, n).findLast(isHeading));
  const begins =
    !previous ||
    /[.!]$/.test(previous) ||
    (isHeading(previous) && !/[:,;]$|\b(?:that|say|says|said)$/i.test(previous));
  const ends = !/^[\p{Ll}([,;:]/u.test(next);
  return (
    alone &&
    begins &&
    ends &&
    // What may not be seen there could change what the rest of it says.
    ![before, after, previous, next, heading].some((t) => t.includes(NOT_SHOWN) || DOUBT.test(t))
  );
}
export const filled = (s: string, e: Employer, encode = false) =>
  s.replace(/\{(name|domain)\}/g, (_m, k: 'name' | 'domain') =>
    encode ? encodeURIComponent(e[k]) : e[k],
  );

class Judge {
  readonly today: string;
  readonly employers: Employer[];
  readonly reader: verification.SourceReader;
  readonly deps: { now: () => Date };
  constructor(
    readonly d: DiscoverDeps,
    /** Fails once the run was stopped or taken over. */
    readonly go: () => Promise<void>,
  ) {
    this.deps = { now: d.now };
    this.today = d.now().toISOString().slice(0, 10);
    // Only the owner's word says whose a board or a domain is. What a search found is for reading.
    this.employers = d.settings.employers;
    const pages = this.employers.flatMap((e) => [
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

  /** Whether the owner skipped this posting or already applied for it, whatever its text says. */
  async settled(p: Posting): Promise<boolean> {
    const { handle: h, userId } = this.d;
    const lead = await leads.getLead(h, userId, p.lead_id, this.deps);
    if (lead.evaluations[0]?.effective.action === 'skipped') return true;
    const urls = lead.sources.flatMap((s) => (s.purpose === 'listing' && s.url ? [s.url] : []));
    return (await leads.findDuplicate(h, userId, lead.id, urls))?.kind === 'submitted';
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
    const a = await verification.acquire(h, userId, id, `${PAGES}.${this.today}.${id}`, {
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

  private record(
    basis: verification.Basis,
    rule: CheckRule,
    observation_id: string,
    quote: string,
    days: number,
    check: object,
  ) {
    const body = {
      evidence: [{ observation_id, quote }],
      confidence: 'high',
      effective_from: null,
      effective_until: null,
      expires_on: addDays(this.today, days),
      note: null,
      ...check,
    };
    return verification.recordByRule(this.d.handle, this.d.userId, rule, body, basis);
  }

  /** The organization's own pages and the reference pages, unless that was done lately. */
  private async organization(
    lead: Lead,
    basis: verification.Basis,
    source: Lead['sources'][number],
    p: Posting,
    e: Employer,
    org: string,
    job: { opening: string; url: string; title: string },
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
    const posting = postingOf(job.url);
    const listed = (await verification.checksByRule(h, userId, job.opening)).some(
      (c) => c.topic === 'job' && c.posting === posting && c.expires_on > addDays(this.today, 7),
    );
    const known = has('board', { tenant }) || listed;
    if (!known || (authority && !has('authority', { source_id: source.id }))) {
      let one: { id: string; line: string } | null = null;
      let whole = false;
      for (const url of e.pages) {
        const page = await this.page(lead, url);
        if (!page) continue;
        if (!linksTo(page.text, line)) {
          const found = posting && jobLinkOn(page.text, posting, job.title);
          if (found) one ??= { id: page.id, line: found };
          continue;
        }
        whole = true;
        await this.record(basis, 'board-link/6', page.id, line, KEEP, {
          topic: 'board',
          organization_id: org,
          tenant,
          says: 'endorsed',
        });
        // Its own site sends applicants there. That lets the board collect, whoever described it.
        if (authority)
          await this.record(basis, 'board-link/6', page.id, line, KEEP, {
            topic: 'authority',
            source_id: source.id,
            says: 'authorized',
          });
        break;
      }
      // No page links to the whole board. A link to this one posting vouches for this one posting.
      if (!whole && one) {
        await this.record(basis, 'job-link/1', one.id, one.line, JOB_KEEP, {
          topic: 'job',
          opening_id: job.opening,
          posting,
          says: 'listed',
        });
        if (authority)
          await this.record(basis, 'job-link/1', one.id, one.line, JOB_KEEP, {
            topic: 'authority',
            source_id: source.id,
            says: 'authorized',
          });
      }
    }
    for (const r of settings.references) {
      const check = referenceCheck(r, org);
      if (has(check.topic, 'category' in check ? { category: check.category } : {})) continue;
      const page = await this.page(lead, filled(r.url, e, true));
      const words = filled(r.sentence, e);
      if (page && standsAlone(pageWords(page.text) ?? '', words))
        await this.record(basis, 'reference-page/6', page.id, words, KEEP, check);
    }
  }

  /**
   * Looks up and records what is needed to verify one posting that nothing speaks against. Answers
   * what is in the way of that, if anything.
   */
  async prepare(lead: Lead, p: Posting, basis: verification.Basis): Promise<string[]> {
    const { handle: h, userId } = this.d;
    const source = lead.sources.find((s) => s.id === p.source_id)!;
    const look = source.observations.find((o) => o.id === basis.observation_id)!;
    const facts = look.extraction?.body.annotations ?? [];
    const e = this.employers.find(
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
    const opening = await verification.linkByRule(h, userId, 'posting-number/2', {
      basis,
      organization_id: org,
      title,
      key: p.key,
      reason: `Its number on ${p.board}, a board of this employer in your settings`,
    });
    if (!opening) return ['link_is_yours'];
    const url = postingUrl(ref);
    await this.organization(lead, basis, source, p, e, org, { opening, url, title });

    // That the board lists it today, as its interface said a moment ago.
    await this.go();
    const { id: board } = await leads.addSource(h, userId, lead.id, {
      role: 'unknown',
      purpose: 'evidence',
      url: boardPublicUrl(b.ats, b.slug, b.region),
    });
    const text = `Listed on ${p.board}, by its public interface on ${this.today}.\nPosting ${number}: ${title}\nAddress: <${url}>`;
    const address = text.split('\n')[2];
    // With its address, so that the words themselves say which posting they are about.
    const posted = text.slice(text.indexOf('\n') + 1);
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
    await this.record(basis, 'listed-today/1', seen.id, posted, 7, {
      topic: 'vacancy',
      opening_id: opening,
      says: 'open',
    });
    await this.record(basis, 'listed-today/1', seen.id, address!, 3, {
      topic: 'route',
      opening_id: opening,
      url,
      says: 'available',
    });
    const place = facts.find((a) => a.kind === 'location' && a.mode === 'remote');
    if (source.role !== 'self_hiring_employer' && place) {
      const words = look.text!.slice(place.evidence[0]!.start, place.evidence[0]!.end);
      if (look.text!.split(words).length === 2)
        await this.record(basis, 'employer-board-says/1', look.id, words, 14, {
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
        await this.record(basis, 'form-fields/6', page.id, asks.quote, 14, {
          topic: 'burden',
          opening_id: opening,
          items: asks.items,
          later_stages: 'unknown',
        });
    }
    return [];
  }

  /** Decides from everything on record. Answers what is in the way, if anything. */
  async decide(leadId: string, basis: verification.Basis): Promise<string[]> {
    const { handle: h, userId } = this.d;
    await this.go();
    const d = await verification.verify(h, userId, leadId, this.deps, basis);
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
  seen: Seen,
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
  const differs = (p: Posting) => {
    add('open');
    add(DIFFERS);
    items.push({ lead_id: p.lead_id, what: 'yours' });
  };
  const eligible = (p: Posting, open: string[]) => {
    add('eligible');
    for (const c of open) add(`needs.${c}`);
    items.push({ lead_id: p.lead_id, what: 'yours' });
  };
  /** One lead that cannot be judged says so, and costs the others nothing. */
  const failed = (p: Posting, x: unknown) => {
    if (isFatal(x)) throw x;
    if (x instanceof verification.SupersededError) return differs(p);
    add('not_judged');
    failures.add(x instanceof Error ? x.name : 'unknown');
  };
  const ready: [Posting, verification.Basis][] = [];
  for (const p of await discovery.listed(h, userId)) {
    // Nothing new is known about a posting its source did not return in this run. An earlier look, or
    // a mention elsewhere, does not show that it is listed today. Nor is one judged by a text its
    // source no longer gives, which is so while a board is read only in part.
    const basis = seen.get(p.key);
    if (basis === undefined) {
      add('not_read');
      continue;
    }
    await go();
    try {
      // Another text says nothing about what is listed today, so nothing is judged by it. What the
      // owner did about the posting itself still counts.
      if (!basis) {
        if (await judge.settled(p)) add('done');
        else differs(p);
        continue;
      }
      await leads.readByRules(h, userId, basis.observation_id);
      const e = await leads.evaluate(h, userId, p.lead_id, judge.today, judge.deps, basis);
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
      const open = await judge.prepare(lead, p, basis);
      if (open.length) eligible(p, open);
      else ready.push([p, basis]);
    } catch (x) {
      failed(p, x);
    }
  }
  // Decided last. What was found for one posting may be about the employer of another, and a
  // decision made before that would be out of date at once.
  for (const [p, basis] of ready) {
    try {
      const open = await judge.decide(p.lead_id, basis);
      if (open.length) eligible(p, open);
      else {
        add('verified');
        items.push({ lead_id: p.lead_id, what: 'verified' });
      }
    } catch (x) {
      failed(p, x);
    }
  }
  const detail = failures.size
    ? `${counts.not_judged} could not be judged (${[...failures].sort().join(', ')})`
    : null;
  return { counts, items, detail };
}
