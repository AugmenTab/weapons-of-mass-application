import { dedupeKey, sameJobKey } from '../jobs';
import { nameKey } from '../owner-profile/rules';

export interface Listing {
  source_id: string;
  url: string | null;
  /** Named employer or client. Null when the listing discloses none. */
  organization: string | null;
  title: string | null;
  requisition: string | null;
}
export interface Match {
  source_id: string;
  other_id: string;
  /** `same`: one posting by its number or address. `possible`: only similar words. */
  strength: 'same' | 'possible';
  because: 'requisition' | 'address' | 'title';
}

/**
 * Listings that may be one opening. Only ever a suggestion for the owner. A listing that hides its
 * employer matches nothing, and two different requisitions are two openings.
 */
export function suggestMatches(listings: readonly Listing[]): Match[] {
  const out: Match[] = [];
  for (const [i, a] of listings.entries()) {
    for (const b of listings.slice(i + 1)) {
      if (!a.organization || !b.organization) continue;
      const sameOrg = nameKey(a.organization) === nameKey(b.organization);
      const both = a.requisition && b.requisition;
      const add = (strength: Match['strength'], because: Match['because']) =>
        out.push({ source_id: a.source_id, other_id: b.source_id, strength, because });
      if (sameOrg && both) {
        if (nameKey(a.requisition!) === nameKey(b.requisition!)) add('same', 'requisition');
      } else if (
        a.url &&
        b.url &&
        sameJobKey(dedupeKey({ url: a.url }), dedupeKey({ url: b.url }))
      ) {
        add(sameOrg ? 'same' : 'possible', 'address');
      } else if (sameOrg && a.title && b.title && nameKey(a.title) === nameKey(b.title)) {
        add('possible', 'title');
      }
    }
  }
  return out;
}
