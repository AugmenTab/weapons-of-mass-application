import { Candidate } from '@wma/shared';
import { boardApiUrl, boardPublicUrl } from '@wma/discovery';
import { z } from 'zod';
import { eitherText, toIso } from '../text';
import type { SourceAdapter } from '../types';
import { readRows, sweepBoards } from './board';

const Text = z.string().nullish();
const Job = z.object({
  id: z.string(),
  title: z.string(),
  location: Text,
  isRemote: z.boolean().nullish(),
  workplaceType: Text,
  secondaryLocations: z.array(z.object({ location: Text })).nullish(),
  isListed: z.boolean().nullish(),
  jobUrl: Text,
  publishedAt: Text,
  descriptionPlain: Text,
  descriptionHtml: Text,
  compensation: z
    .object({ compensationTierSummary: Text, scrapeableCompensationSalarySummary: Text })
    .nullish(),
});

export const ashbyAdapter: SourceAdapter = {
  id: 'ashby',
  fetch: (ctx) =>
    sweepBoards('ashby', ctx, async (board) => {
      const body = await ctx.http.json<{ jobs?: unknown } | null>(
        boardApiUrl('ashby', board.boardSlug, { full: true, region: board.region }),
      );
      return readRows(board, body?.jobs, (row) => {
        // The employer took it off the board. A direct link may still work; it is not offered.
        if ((row as { isListed?: unknown } | null)?.isListed === false) return null;
        const j = Job.parse(row);
        const candidate = Candidate.parse({
          source: 'ashby',
          title: j.title,
          companyName: board.companyName,
          companyId: board.companyId,
          url: j.jobUrl ?? `${boardPublicUrl('ashby', board.boardSlug)}/${j.id}`,
          ats: 'ashby',
          atsJobId: j.id.toLowerCase(),
          description: eitherText(j.descriptionPlain, j.descriptionHtml),
          location: j.location ?? null,
          postedAt: toIso(j.publishedAt),
          raw: {
            pay:
              j.compensation?.scrapeableCompensationSalarySummary ??
              j.compensation?.compensationTierSummary ??
              null,
            // Ashby also says yes here for hybrid work. Only its other field tells the two apart, so
            // a yes without that field says nothing.
            isRemote: j.workplaceType
              ? j.workplaceType.toLowerCase() === 'remote'
              : j.isRemote === false
                ? false
                : null,
            workplaceType: j.workplaceType ?? null,
            otherLocations: (j.secondaryLocations ?? []).flatMap((l) => l.location?.trim() || []),
          },
        });
        return { candidate, hosted: j.jobUrl };
      });
    }),
};
