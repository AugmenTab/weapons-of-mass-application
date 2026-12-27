import { Candidate } from '@wma/shared';
import { boardApiUrl, boardPublicUrl } from '@wma/discovery';
import { htmlToText, toIso } from '../text';
import type { SourceAdapter } from '../types';
import { readRows, sweepBoards } from './board';

interface LeverPosting {
  id: string;
  text?: string;
  hostedUrl?: string;
  createdAt?: number;
  categories?: { location?: string; commitment?: string; team?: string; allLocations?: string[] };
  workplaceType?: string;
  descriptionPlain?: string;
  description?: string;
  /** Named sections. Requirements, on-call and schedules are usually here and nowhere else. */
  lists?: Array<{ text?: string; content?: string }>;
  additionalPlain?: string;
  additional?: string;
  salaryDescriptionPlain?: string;
  salaryDescription?: string;
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string };
}

export const leverAdapter: SourceAdapter = {
  id: 'lever',
  fetch: (ctx) =>
    sweepBoards('lever', ctx, async (board) => {
      const body = await ctx.http.json<unknown>(
        boardApiUrl('lever', board.boardSlug, { region: board.region }),
      );
      return readRows<LeverPosting>(board, body, (p) => {
        if (!p.id || !p.text) throw new Error('unreadable listing');
        // A section that cannot be read could hide a requirement, so the listing is not kept whole.
        if (p.lists != null && !Array.isArray(p.lists)) throw new Error('unreadable listing');
        const either = (plain?: string, html?: string) => plain || (html ? htmlToText(html) : '');
        const given = [p.descriptionPlain, p.description].some((t) => typeof t === 'string');
        const description = [
          either(p.descriptionPlain, p.description),
          ...(p.lists ?? []).map((l) =>
            [l.text?.trim(), l.content ? htmlToText(l.content) : ''].filter(Boolean).join('\n'),
          ),
          either(p.additionalPlain, p.additional),
          either(p.salaryDescriptionPlain, p.salaryDescription),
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
          description: given ? description : null,
          location: p.categories?.location ?? null,
          postedAt: toIso(p.createdAt),
          raw: { pay: p.salaryRange ?? null, workplaceType: p.workplaceType ?? null },
        });
        return { candidate, hosted: p.hostedUrl };
      });
    }),
};
