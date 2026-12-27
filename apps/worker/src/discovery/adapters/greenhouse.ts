import { Candidate, parseAtsJobUrl } from '@wma/shared';
import { boardApiUrl } from '@wma/discovery';
import { escapedHtmlToText, toIso } from '../text';
import type { SourceAdapter } from '../types';
import { readRows, sweepBoards } from './board';

interface GreenhouseJob {
  id: number | string;
  title?: string;
  absolute_url?: string;
  location?: { name?: string } | null;
  updated_at?: string;
  first_published?: string;
  content?: string;
  departments?: Array<{ name?: string }>;
}

export const greenhouseAdapter: SourceAdapter = {
  id: 'greenhouse',
  fetch: (ctx) =>
    sweepBoards('greenhouse', ctx, async (board) => {
      const body = await ctx.http.json<{ jobs?: unknown } | null>(
        boardApiUrl('greenhouse', board.boardSlug, { full: true, region: board.region }),
      );
      return readRows<GreenhouseJob>(body?.jobs, (j) => {
        if (!j.title || j.id == null) throw new Error('unreadable listing');
        const id = String(j.id);
        // A company-hosted careers page is not the hosted form; use the board URL for those.
        const named = j.absolute_url ? parseAtsJobUrl(j.absolute_url) : null;
        if (named && named.atsJobId !== id) throw new Error('two numbers');
        const url =
          named && j.absolute_url
            ? j.absolute_url
            : `${board.region === 'eu' ? 'https://job-boards.eu.greenhouse.io' : 'https://job-boards.greenhouse.io'}/${board.boardSlug}/jobs/${id}`;
        return Candidate.parse({
          source: 'greenhouse',
          title: j.title,
          companyName: board.companyName,
          companyId: board.companyId,
          url,
          ats: 'greenhouse',
          atsJobId: id,
          description: j.content == null ? null : escapedHtmlToText(j.content),
          location: j.location?.name ?? null,
          postedAt: toIso(j.first_published ?? j.updated_at),
          raw: { departments: (j.departments ?? []).map((d) => d.name).filter(Boolean) },
        });
      });
    }),
};
