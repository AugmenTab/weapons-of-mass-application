import { Candidate, parseAtsJobUrl } from '@wma/shared';
import { boardApiUrl } from '@wma/discovery';
import { z } from 'zod';
import { escapedHtmlToText, toIso } from '../text';
import type { SourceAdapter } from '../types';
import { readRows, sweepBoards } from './board';

const Text = z.string().nullish();
const Job = z.object({
  // A number beyond the safe range was rounded when it was read, and may be another job's.
  id: z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string()]),
  title: z.string(),
  company_name: Text,
  absolute_url: Text,
  location: z.object({ name: Text }).nullish(),
  updated_at: Text,
  first_published: Text,
  content: Text,
  departments: z.array(z.object({ name: Text })).nullish(),
});

export const greenhouseAdapter: SourceAdapter = {
  id: 'greenhouse',
  fetch: (ctx) =>
    sweepBoards('greenhouse', ctx, async (board) => {
      const body = await ctx.http.json<{ jobs?: unknown } | null>(
        boardApiUrl('greenhouse', board.boardSlug, { full: true, region: board.region }),
      );
      return readRows(board, body?.jobs, (row) => {
        const j = Job.parse(row);
        const id = String(j.id);
        // A company-hosted careers page is not the hosted form; use the board URL for those.
        const url =
          j.absolute_url && parseAtsJobUrl(j.absolute_url)
            ? j.absolute_url
            : `${board.region === 'eu' ? 'https://job-boards.eu.greenhouse.io' : 'https://job-boards.greenhouse.io'}/${board.boardSlug}/jobs/${id}`;
        const candidate = Candidate.parse({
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
          raw: {
            departments: (j.departments ?? []).map((d) => d.name).filter(Boolean),
            company: j.company_name?.trim() || null,
          },
        });
        return { candidate, hosted: j.absolute_url };
      });
    }),
};
