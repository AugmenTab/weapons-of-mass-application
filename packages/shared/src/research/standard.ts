import { z } from 'zod';
import { Field, PageKind, Publisher, Subject } from './contract';

/**
 * What it takes to say something about an employer under one of the owner's principles. The owner
 * gives it, and it lives with their private data. The product has none of its own: without a
 * standard that is switched on, research is shown and decides nothing.
 */

const Tag = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/);

/** Pages that have to be read from start to end. One of each entry is enough. */
export const Reading = z.strictObject({
  publishers: z.array(Publisher).min(1).max(7),
  kinds: z.array(PageKind).min(1).max(20),
});

export const Need = z.strictObject({
  subject: Subject,
  /**
   * `statement`: the pages have to say it. `reading`: where they say nothing, having read the pages
   * below in full is enough. Never the other way round: a page nobody read shows nothing.
   */
  by: z.enum(['statement', 'reading']),
  /** Who has to be the one saying it. */
  from: z.enum(['anyone', 'employer', 'independent']).default('anyone'),
  pages: z.array(Reading).max(6).default([]),
});
export type Need = z.infer<typeof Need>;

export const Requirement = z
  .strictObject({
    /** The neutral tag of the principle. */
    category: Tag,
    /** Fields that are what the principle is about. */
    counts: z.array(Field).max(20),
    /** Fields that may be, and are always the owner's call. */
    asks: z.array(Field).max(20).default([]),
    needs: z.array(Need).min(1).max(10),
  })
  .refine((r) => r.needs.every((n) => n.by === 'statement' || n.pages.length > 0), {
    path: ['needs'],
    message: 'say which pages have to be read',
  })
  .refine((r) => !r.counts.some((f) => r.asks.includes(f)), {
    path: ['asks'],
    message: 'a field either counts or is asked about',
  });
export type Requirement = z.infer<typeof Requirement>;

export const Standard = z
  .strictObject({
    schema: z.literal('woma.research-standard/1'),
    /** Whose reading is good enough. */
    readers: z
      .array(z.string().regex(/^[a-z][a-z-]{1,40}\/\d{1,3}$/))
      .min(1)
      .max(5),
    /** Days that what was read may be relied on. */
    max_age_days: z.number().int().min(1).max(180),
    /** Pages read in full, by the employer and by different others. */
    employer_pages: z.number().int().min(1).max(20),
    independent_publishers: z.number().int().min(1).max(10),
    requirements: z.array(Requirement).max(100),
  })
  .refine((s) => new Set(s.requirements.map((r) => r.category)).size === s.requirements.length, {
    path: ['requirements'],
    message: 'one entry for each category',
  });
export type Standard = z.infer<typeof Standard>;
