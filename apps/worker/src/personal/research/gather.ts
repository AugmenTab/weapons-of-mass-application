import { verification, type TenantHandle } from '@wma/db';
import { DOSSIER_SCHEMA, type Source } from '@wma/shared/research';
import type { Employer } from '../settings';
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
    if (r.ok) {
      texts[id] = r.text;
      sources.push({
        ok: true,
        ...about,
        sha256: r.sha256,
        characters: r.text.length,
        read_in_full: false,
        names_domain: false,
      });
    } else if (r.failure === 'stopped') return { read: 0, failed, saved: false, stopped: true };
    else {
      failed[r.failure] = (failed[r.failure] ?? 0) + 1;
      sources.push({ ok: false, ...about, failure: r.failure });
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
