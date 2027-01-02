import { Candidate } from '@wma/shared';
import { boardApiUrl, boardPublicUrl } from '@wma/discovery';
import { z } from 'zod';
import { eitherText, hasWords, htmlToText, toIso } from '../text';
import type { SourceAdapter } from '../types';
import { readRows, sweepBoards } from './board';

const Text = z.string().nullish();
const Posting = z.object({
  id: z.string(),
  text: z.string(),
  hostedUrl: Text,
  // Only a date for show: one that cannot be read costs nothing else.
  createdAt: z.union([z.number(), z.string()]).nullish().catch(null),
  categories: z.object({ location: Text }).nullish(),
  workplaceType: Text,
  descriptionPlain: Text,
  description: Text,
  /**
   * Named sections. Requirements, on-call and schedules are usually here and nowhere else, so a
   * listing with one that cannot be read is not kept.
   */
  lists: z.array(z.object({ text: Text, content: Text })).nullish(),
  additionalPlain: Text,
  additional: Text,
  salaryDescriptionPlain: Text,
  salaryDescription: Text,
  salaryRange: z
    .object({
      min: z.number().nullish(),
      max: z.number().nullish(),
      currency: Text,
      interval: Text,
    })
    .nullish(),
});

export const leverAdapter: SourceAdapter = {
  id: 'lever',
  fetch: (ctx) =>
    sweepBoards('lever', ctx, async (board) => {
      const body = await ctx.http.json<unknown>(
        boardApiUrl('lever', board.boardSlug, { region: board.region }),
      );
      return readRows(board, body, (row) => {
        const p = Posting.parse(row);
        // Sections and a footer around a missing description do not make up for it.
        const main = eitherText(p.descriptionPlain, p.description);
        // Unless Lever says that there is none, in both of its fields, and the employer wrote the
        // posting as named sections. A field that is left out says nothing, and one section is a footer.
        const sections = (p.lists ?? []).filter(
          (l) => hasWords(l.text ?? '') && hasWords(htmlToText(l.content ?? '')),
        );
        const inSections =
          p.descriptionPlain === '' && p.description === '' && sections.length >= 2;
        const description = [
          main,
          ...(p.lists ?? []).map((l) =>
            [l.text?.trim(), l.content ? htmlToText(l.content) : ''].filter(Boolean).join('\n'),
          ),
          eitherText(p.additionalPlain, p.additional),
          eitherText(p.salaryDescriptionPlain, p.salaryDescription),
        ]
          .filter(Boolean)
          .join('\n\n');
        const candidate = Candidate.parse({
          source: 'lever',
          title: p.text,
          companyName: board.companyName,
          companyId: board.companyId,
          url: p.hostedUrl ?? `${boardPublicUrl('lever', board.boardSlug, board.region)}/${p.id}`,
          ats: 'lever',
          atsJobId: p.id.toLowerCase(),
          description: main || inSections ? description : null,
          location: p.categories?.location ?? null,
          postedAt: toIso(p.createdAt),
          raw: { pay: p.salaryRange ?? null, workplaceType: p.workplaceType ?? null },
        });
        return { candidate, hosted: p.hostedUrl };
      });
    }),
};
