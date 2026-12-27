import { z } from 'zod';
import { OrganizationInput } from '../verification';

/** An id says which item only together with its section: each section counts its own. */
export const GrantItem = z.strictObject({
  section: z.enum(['facts', 'answers']),
  id: z.string().min(1).max(100),
});
export type GrantItem = z.infer<typeof GrantItem>;

/** What the owner says when giving the standing permission. Nothing in it has a default. */
export const GrantInput = z.strictObject({
  /** Of the choices the owner had on screen. Another profile, resume or rule has another one. */
  version: z.string().regex(/^[0-9a-f]{64}$/),
  /** Domains of employers, or every employer that is verified. */
  employers: z.union([
    z.literal('verified'),
    z.array(OrganizationInput.shape.domain.unwrap()).min(1).max(200),
  ]),
  /** The facts and answers that may be given away. */
  items: z.array(GrantItem).min(1).max(200),
  per_day: z.number().int().min(1).max(5),
  days: z.number().int().min(1).max(30),
});
export type GrantInput = z.infer<typeof GrantInput>;
