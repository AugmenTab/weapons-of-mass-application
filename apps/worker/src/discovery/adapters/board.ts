import { isAtsJobId, type AtsId, type Candidate } from '@wma/shared';
import type { BoardRef, SourceContext, SourceId, SourceResult } from '../types';

/** What one board answered. `invalid` counts listings that could not be read. */
export interface BoardRead {
  candidates: Candidate[];
  invalid: number;
}

/**
 * Reads every listing of a board by itself, so a malformed one costs only that one. `rows` is
 * whatever stood where the list belongs: anything but a list is a failed board, never an empty one.
 * `read` returns null for a listing the board does not publish. A `description` of null means the
 * board gave none, which is not the same as an empty one.
 */
export function readRows<T>(rows: unknown, read: (row: T) => Candidate | null): BoardRead {
  if (!Array.isArray(rows)) throw new Error('unexpected board response');
  const listings = new Map<string, Candidate | null>();
  let invalid = 0;
  for (const row of rows as T[]) {
    try {
      const c = read(row);
      if (!c) continue;
      const id = c.atsJobId;
      if (!c.ats || !id || !isAtsJobId(c.ats, id)) throw new Error('not a posting number');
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
    failed.length ? `${failed.length} of ${boards.length} boards failed` : '',
    invalid ? `${invalid} listings could not be read` : '',
  ];
  return {
    status: failed.length === boards.length ? 'unavailable' : 'partial',
    candidates,
    detail: detail.filter(Boolean).join('; '),
    ...(failed.length ? { failedBoards: failed.sort() } : {}),
    ...(incomplete.length ? { incompleteBoards: incomplete.sort() } : {}),
  };
}
