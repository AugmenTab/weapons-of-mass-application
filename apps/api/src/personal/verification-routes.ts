import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { verification } from '@wma/db';
import type { PersonalEnv } from './app';
import { jsonBody } from './ledger-routes';

const Link = z.strictObject({
  opening_id: z.uuid().nullable(),
  expected_opening_id: z.uuid().nullable(),
  reason: z.string().trim().min(1).max(500),
});
const Rename = z.strictObject({
  expected_version: z.number().int().min(1),
  organization: z.unknown(),
});

/**
 * /api/verification: records about who is behind a lead, owner session required. Nothing here
 * opens an address, reads a form, calls a model or contacts anyone.
 */
export function verificationRoutes(): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.use(
    '*',
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => c.json({ code: 'too_large', message: 'The request is too large.' }, 413),
    }),
  );
  const who = (c: Context<PersonalEnv>) => c.get('session');
  const deps = (c: Context<PersonalEnv>) => ({ now: c.get('now') });
  const id = (c: Context<PersonalEnv>) => z.uuid().parse(c.req.param('id'));

  r.get('/leads/:id', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await verification.leadVerification(handle, userId, id(c), deps(c)));
  });
  r.post('/leads/:id/decide', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await verification.verify(handle, userId, id(c), deps(c)), 201);
  });
  r.post('/decisions/:id/reproduce', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await verification.reproduceDecision(handle, userId, id(c)));
  });
  r.put('/sources/:id/link', async (c) => {
    const { handle, userId } = who(c);
    await verification.linkSource(handle, userId, id(c), Link.parse(await jsonBody(c)));
    return c.json({ ok: true });
  });
  r.put('/organizations/:id', async (c) => {
    const { handle, userId } = who(c);
    const { expected_version, organization } = Rename.parse(await jsonBody(c));
    return c.json(
      await verification.updateOrganization(handle, userId, id(c), {
        expected_version,
        organization,
      }),
    );
  });
  for (const [path, add] of [
    ['/organizations', verification.createOrganization],
    ['/relations', verification.addRelation],
    ['/openings', verification.createOpening],
    ['/checks', verification.recordCheck],
  ] as const) {
    r.post(path, async (c) => {
      const { handle, userId } = who(c);
      return c.json(await add(handle, userId, await jsonBody(c)), 201);
    });
  }
  r.post('/answers', async (c) => {
    const { handle, userId } = who(c);
    await verification.answerQuestion(handle, userId, await jsonBody(c), deps(c));
    return c.json({ ok: true }, 201);
  });
  return r;
}
