import { sameJobKey } from '../jobs';
import { partyKey } from '../screening/contract';

/**
 * Telling postings apart by what they say of themselves, where no number does. A title alone never
 * makes two postings one: that takes the number of a board or a site, or the same title in full, the
 * same employer and the same place on two different sites.
 */

/** An employer's name as boards write it, in one word. */
export const employerKey = (name: string) => partyKey(name).replaceAll(' ', '');

/**
 * What two sites both call the same job, without what each adds to it. Words in brackets stay, since
 * "(Payments)" and "(Infrastructure)" are two jobs.
 */
export const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/\bu\.\s?s\.(?:\s?a\.)?/g, ' ')
    .replace(/\bsr\b\.?/g, 'senior')
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .replace(/\b(?:remote|usa?|united states|full time|w2|contract)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** The same without anything in brackets. It says that two may be one, and never that they are. */
export const roughTitle = (title: string) => titleKey(title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));

const BOARD = /^(?:ashby|greenhouse|lever)(?:-eu)?:/;
/** A key that the employer's own board gave, and not a site that lists the jobs of others. */
export const isBoardKey = (key: string) => BOARD.test(key);
/** Two numbers of boards are two postings, however alike the titles are. */
export const provenApart = (a: string, b: string) =>
  isBoardKey(a) && isBoardKey(b) && !sameJobKey(a, b);
