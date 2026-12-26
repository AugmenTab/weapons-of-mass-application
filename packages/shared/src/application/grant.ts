import { z } from 'zod';
import { OrganizationInput } from '../verification';

/** What the owner says when giving the standing permission. Nothing in it has a default. */
export const GrantInput = z.strictObject({
  /** Domains of employers, or every employer that is verified. */
  employers: z.union([
    z.literal('verified'),
    z.array(OrganizationInput.shape.domain.unwrap()).min(1).max(200),
  ]),
  /** The facts and answers that may be given away. */
  item_ids: z.array(z.string().min(1).max(100)).min(1).max(200),
  per_day: z.number().int().min(1).max(5),
  days: z.number().int().min(1).max(30),
});
export type GrantInput = z.infer<typeof GrantInput>;
