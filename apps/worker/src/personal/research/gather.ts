import { verification, work, type TenantHandle } from '@wma/db';
import type { EmployerSources } from '@wma/llm';
import { DOSSIER_SCHEMA, ownedBy, type Source } from '@wma/shared/research';
import { partyKey } from '@wma/shared/screening';
import { Employer } from '../settings';
import { collector, type CollectDeps } from './collect';

/** Requests for one employer, robots.txt and redirects included. */
const REQUESTS = 60;
const GAP_MS = 1500;
/** Days that collected pages are not asked for again. */
const FRESH = 30;

/**
 * Collects the pages the owner named for one employer and keeps them with their words. It says
 * nothing about them: until somebody reads them they are pages, and count for nothing.
 */
export async function gatherEmployer(
  h: TenantHandle,
  userId: string,
  e: Employer,
  d: CollectDeps,
): Promise<{ read: number; failed: Record<string, number>; saved: boolean; stopped: boolean }> {
  const read = collector(d, { requests: REQUESTS, gap_ms: GAP_MS });
  const sources: Source[] = [];
  const texts: Record<string, string> = {};
  const failed: Record<string, number> = {};
  for (const [i, p] of e.research.entries()) {
    const id = `s${i + 1}`;
    const r = await read(p.url);
    const about = {
      id,
      url: p.url,
      final_url: r.final_url,
      publisher: p.publisher,
      kind: p.kind,
      retrieved_at: r.retrieved_at,
    };
    // The owner said whose page it is. One that leads to another's site is not that page any more.
    const away = r.ok && ownedBy(e, r.final_url) !== (p.publisher === 'employer');
    if (r.ok && !away) {
      texts[id] = r.text;
      sources.push({
        ok: true,
        ...about,
        sha256: r.sha256,
        characters: r.text.length,
        read_in_full: false,
        names_domain: false,
      });
    } else if (!r.ok && r.failure === 'stopped')
      return { read: 0, failed, saved: false, stopped: true };
    else {
      const failure = r.ok ? 'moved_elsewhere' : r.failure;
      failed[failure] = (failed[failure] ?? 0) + 1;
      sources.push({ ok: false, ...about, failure });
    }
  }
  const { saved } = await verification.saveDossier(
    h,
    userId,
    {
      schema: DOSSIER_SCHEMA,
      employer: {
        name: e.name,
        legal_name: null,
        domain: e.domain,
        other_domains: e.other_domains,
        parent: null,
      },
      reader: verification.COLLECTED,
      as_of: d.now().toISOString().slice(0, 10),
      identity: [],
      sources,
      statements: [],
      looks: [],
    },
    texts,
  );
  return { read: Object.keys(texts).length, failed, saved, stopped: false };
}

/** Employers with pages to read, and none collected lately. */
export async function dueEmployers(
  h: TenantHandle,
  userId: string,
  employers: Employer[],
  now: Date,
): Promise<Employer[]> {
  const { employers: kept } = await verification.researchStatus(h, userId);
  return employers.filter((e) => {
    const last = kept.find((k) => k.domain === e.domain);
    return (
      e.research.length > 0 && (!last || now.getTime() - last.at.getTime() > FRESH * 86_400_000)
    );
  });
}

/**
 * Employers whose pages a search found, in the shape of those the owner set up. Whose board it is
 * has to be shown by a page of theirs, exactly as for the others. The owner's own entries win.
 */
export async function foundEmployers(
  h: TenantHandle,
  userId: string,
  own: Employer[],
): Promise<Employer[]> {
  const out: Employer[] = [];
  const domains = new Set(own.map((e) => e.domain));
  const names = new Set(own.map((e) => partyKey(e.name)));
  for (const r of await work.employers(h, userId)) {
    const found = r.body as EmployerSources | null;
    if (r.state !== 'found' || !r.domain || !found) continue;
    if (domains.has(r.domain) || names.has(partyKey(r.name))) continue;
    const pages = [found.careers, `https://${r.domain}/careers`].filter((x) => x !== null);
    const e = Employer.safeParse({
      name: r.name,
      domain: r.domain,
      boards: [found.board ?? r.posting.split(' ')[0]],
      pages: [...new Set(pages)].slice(0, 5),
      research: found.pages.slice(0, 14),
    });
    // Without a board that can be read there is nothing to verify, and its pages still say who it is.
    const kept = e.success ? e.data : researchOnly(r.name, r.domain, found);
    if (!kept) continue;
    domains.add(r.domain);
    out.push(kept);
  }
  return out;
}
function researchOnly(name: string, domain: string, found: EmployerSources): Employer | null {
  const e = Employer.safeParse({
    name,
    domain,
    boards: ['https://boards.greenhouse.io/none'],
    research: found.pages.slice(0, 14),
  });
  return e.success ? { ...e.data, boards: [] } : null;
}
