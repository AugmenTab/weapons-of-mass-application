import { fitsPosting, isAtsJobId, type AtsId, type Candidate } from '@wma/shared';
import { counted, hasWords, htmlToText } from '../text';
import type { BoardRef, SourceContext, SourceId, SourceResult } from '../types';

/** What one board answered. `invalid` counts listings that could not be read. */
export interface BoardRead {
  candidates: Candidate[];
  invalid: number;
}

/**
 * Reads every listing of a board by itself, so a malformed one costs only that one. `rows` is
 * whatever stood where the list belongs: anything but a list is a failed board, never an empty one.
 * `read` checks the type of everything it uses before it converts any of it. It returns null for a
 * listing the board does not publish, else the listing and the address the board gives for it, which
 * must not name another posting. A listing whose title has no letter or number cannot be read; a
 * description without one is none.
 */
export function readRows(
  board: BoardRef,
  rows: unknown,
  read: (row: unknown) => { candidate: Candidate; hosted: unknown } | null,
): BoardRead {
  if (!Array.isArray(rows)) throw new Error('unexpected board response');
  const listings = new Map<string, Candidate | null>();
  let invalid = 0;
  for (const row of rows as unknown[]) {
    try {
      const r = read(row);
      if (!r) continue;
      if (!hasWords(htmlToText(r.candidate.title))) throw new Error('no title');
      const blank = !hasWords(r.candidate.description ?? '');
      const c = blank ? { ...r.candidate, description: null } : r.candidate;
      const id = c.atsJobId;
      if (!c.ats || !id || !isAtsJobId(c.ats, id)) throw new Error('not a posting number');
      const ref = { ats: c.ats, boardSlug: board.boardSlug, atsJobId: id, region: board.region };
      if (r.hosted != null && !(typeof r.hosted === 'string' && fitsPosting(r.hosted, ref)))
        throw new Error('its address names another posting');
      const same = listings.get(id);
      if (same === undefined) listings.set(id, c);
      else if (same === null || JSON.stringify(same) !== JSON.stringify(c)) {
        // One number for two different listings says nothing about either.
        listings.set(id, null);
        throw new Error('two listings with one number');
      }
    } catch {
      invalid++;
    }
  }
  if (rows.length > 0 && invalid === rows.length) throw new Error('no readable listing');
  return { candidates: [...listings.values()].filter((c) => c !== null), invalid };
}

/**
 * Shared board sweep for the three ATS adapters: every board of that ATS on the user's list is
 * fetched; a failing board is skipped and named, all failing means the source is unavailable.
 * A board with unreadable listings keeps the others and makes the source partial.
 */
export async function sweepBoards(
  id: SourceId & AtsId,
  ctx: SourceContext,
  fetchBoard: (board: BoardRef) => Promise<BoardRead>,
): Promise<SourceResult> {
  const boards = ctx.boards.filter((b) => b.ats === id);
  if (boards.length === 0) return { status: 'ok', candidates: [] };
  const failed: string[] = [];
  const incomplete: string[] = [];
  let invalid = 0;
  const results = await Promise.all(
    boards.map(async (b) => {
      try {
        const r = await fetchBoard(b);
        if (r.invalid) {
          incomplete.push(b.boardSlug);
          invalid += r.invalid;
        }
        return r.candidates;
      } catch {
        failed.push(b.boardSlug);
        return [] as Candidate[];
      }
    }),
  );
  const candidates = results.flat();
  if (failed.length === 0 && invalid === 0) return { status: 'ok', candidates };
  const detail = [
    failed.length ? `${failed.length} of ${counted(boards.length, 'board')} failed` : '',
    invalid ? `${counted(invalid, 'listing')} could not be read` : '',
  ];
  return {
    status: failed.length === boards.length ? 'unavailable' : 'partial',
    candidates,
    detail: detail.filter(Boolean).join('; '),
    ...(failed.length ? { failedBoards: failed.sort() } : {}),
    ...(incomplete.length ? { incompleteBoards: incomplete.sort() } : {}),
  };
}
