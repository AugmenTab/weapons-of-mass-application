import { z } from 'zod';

/**
 * Why a reply of a model, or a part of one, was not taken. Codes, field names of the agreed format
 * and the limits written in it. Never a word of the reply, and never a name that it made up.
 */
export const ReplyIssue = z.strictObject({
  /**
   * `reply`: there was none that could be read. `shape`: the agreed format. `fact`: the format of
   * one fact. `evidence`: the words cited for it. `group`: alternatives. `answer`: the second look.
   */
  stage: z.enum(['reply', 'shape', 'fact', 'evidence', 'group', 'answer']),
  code: z.string().regex(/^[a-z][a-z_]{0,39}$/),
  /** Field names, with `[]` for any place in a list. Empty: the whole reply. */
  path: z.string().regex(/^[a-z0-9_.[\]]{0,120}$/),
  constraint: z
    .string()
    .regex(/^[a-z0-9_ .-]{1,80}$/)
    .nullable(),
  count: z.number().int().min(1),
});
export type ReplyIssue = z.infer<typeof ReplyIssue>;
export const MOST_ISSUES = 40;

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
/** What zod found, without any value. */
export function issuesOf(
  stage: ReplyIssue['stage'],
  error: z.ZodError,
  under: readonly PropertyKey[] = [],
): ReplyIssue[] {
  return error.issues.map((e) => {
    const path = [...under, ...e.path]
      .map((k) => (typeof k === 'number' ? '[]' : NAME.test(String(k)) ? `.${String(k)}` : '.x'))
      .join('')
      .replace(/^\./, '')
      .slice(0, 120);
    const limit =
      e.code === 'too_small'
        ? `minimum ${e.minimum} ${e.origin}`
        : e.code === 'too_big'
          ? `maximum ${e.maximum} ${e.origin}`
          : e.code === 'invalid_type'
            ? `type ${e.expected}`
            : e.code === 'invalid_format'
              ? `format ${e.format}`
              : e.code === 'invalid_value'
                ? `one of ${e.values.length}`
                : e.code === 'unrecognized_keys'
                  ? `no other fields than agreed`
                  : null;
    const constraint = limit?.toLowerCase().slice(0, 80) ?? null;
    return {
      stage,
      code: e.code,
      path,
      constraint: constraint && /^[a-z0-9_ .-]+$/.test(constraint) ? constraint : null,
      count: 1,
    };
  });
}

/** The same ones counted together. Anything that is no plain code is left out. */
export function tidyIssues(list: readonly unknown[]): ReplyIssue[] {
  const out = new Map<string, ReplyIssue>();
  for (const raw of list) {
    const i = ReplyIssue.safeParse(raw).data;
    if (!i) continue;
    const key = [i.stage, i.code, i.path, i.constraint].join('|');
    const had = out.get(key);
    if (had) had.count += i.count;
    else if (out.size < MOST_ISSUES) out.set(key, { ...i });
  }
  return [...out.values()];
}
