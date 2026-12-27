import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { leads, verification } from '@wma/db';
import {
  LeadContext,
  MAX_DRAFT,
  PilotInput,
  projectPilot,
  SourceRole,
} from '@wma/shared/evaluation';
import { EvaluationInputError } from '@wma/shared/evaluation/engine';
import { DayDate } from '@wma/shared/owner-profile';
import type { PersonalEnv } from './app';
import { jsonBody } from './ledger-routes';

const Key = z.string().regex(/^[A-Za-z0-9._:-]{8,90}$/);
const Text = z.string().min(1).max(500_000);
const Source = z.strictObject({
  role: SourceRole,
  purpose: z.enum(['listing', 'evidence']).optional(),
  url: z.string().max(2000).nullable().optional(),
});
const NewLead = z.strictObject({
  request_key: Key,
  label: z.string().trim().min(1).max(200),
  context: LeadContext,
  source: Source,
  text: Text.optional(),
});
const Observation = z.strictObject({
  request_key: Key,
  method: z.enum(['page', 'email', 'manual']),
  observed_at: z.iso.datetime({ offset: true }).optional(),
  text: Text.optional(),
  outcome: z.enum(['not_found', 'blocked', 'empty', 'error']).optional(),
});
const Version = z.number().int().min(0);

/**
 * /api/leads: judging supplied openings, owner session required. An address is stored, never
 * opened. Nothing here reaches the network, a model or the ledger.
 */
export function leadRoutes(): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.use(
    '*',
    bodyLimit({
      maxSize: 3 * 1024 * 1024,
      onError: (c) => c.json({ code: 'too_large', message: 'The request is too large.' }, 413),
    }),
  );
  const who = (c: Context<PersonalEnv>) => c.get('session');
  const deps = (c: Context<PersonalEnv>) => ({ now: c.get('now') });
  const id = (c: Context<PersonalEnv>) => z.uuid().parse(c.req.param('id'));

  r.get('/', async (c) => {
    const { handle, userId } = who(c);
    const all = await leads.listLeads(handle, userId, deps(c));
    // Only a lead that suits the owner goes on to be verified, so only there it says more.
    const suited = all.filter((l) => l.latest?.effective.action === 'continue').map((l) => l.id);
    const now = await verification.standings(handle, userId, suited, deps(c));
    return c.json({ leads: all.map((l) => ({ ...l, verification: now.get(l.id) ?? null })) });
  });
  r.post('/', async (c) => {
    const { handle, userId } = who(c);
    const made = await leads.createLead(handle, userId, NewLead.parse(await jsonBody(c)), deps(c));
    return c.json({ id: made.id }, made.created ? 201 : 200);
  });
  /** A projection only. Stored nowhere. */
  r.post('/pilot', async (c) =>
    c.json({ outcomes: projectPilot(PilotInput.parse(await jsonBody(c))) }),
  );
  r.get('/:id', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await leads.getLead(handle, userId, id(c), deps(c)));
  });
  r.put('/:id/context', async (c) => {
    const { handle, userId } = who(c);
    const body = z
      .strictObject({ expected_version: Version, context: LeadContext })
      .parse(await jsonBody(c));
    return c.json(await leads.setContext(handle, userId, id(c), body));
  });
  r.post('/:id/sources', async (c) => {
    const { handle, userId } = who(c);
    return c.json(
      await leads.addSource(handle, userId, id(c), Source.parse(await jsonBody(c))),
      201,
    );
  });
  r.post('/sources/:id/observations', async (c) => {
    const { handle, userId } = who(c);
    const body = Observation.parse(await jsonBody(c));
    return c.json(await leads.observe(handle, userId, id(c), body, deps(c)), 201);
  });
  /** WoMA no longer guesses facts from prose. Older open pages still ask, and get a plain answer. */
  r.get('/observations/:id/suggestion', (c) =>
    c.json(
      {
        code: 'suggestions_retired',
        message: 'WoMA no longer suggests facts. Reload the page to record them yourself.',
      },
      410,
    ),
  );
  /** Checks a pasted draft. Stores nothing and sends nothing anywhere. */
  r.post('/observations/:id/draft', async (c) => {
    const { handle, userId } = who(c);
    const body = z
      .strictObject({
        expected_revision: Version,
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        draft: z.string().min(1).max(MAX_DRAFT),
      })
      .parse(await jsonBody(c));
    return c.json(await leads.previewDraft(handle, userId, id(c), body));
  });
  r.post('/observations/:id/extractions', async (c) => {
    const { handle, userId } = who(c);
    const body = z
      .strictObject({ expected_revision: Version, extraction: z.unknown() })
      .parse(await jsonBody(c));
    return c.json(await leads.saveExtraction(handle, userId, id(c), body), 201);
  });
  r.post('/:id/evaluate', async (c) => {
    const { handle, userId } = who(c);
    const { as_of } = z.strictObject({ as_of: DayDate }).parse(await jsonBody(c));
    try {
      return c.json(await leads.evaluate(handle, userId, id(c), as_of, deps(c)), 201);
    } catch (e) {
      if (!(e instanceof EvaluationInputError)) throw e;
      return c.json(
        {
          code: 'evidence_invalid',
          message: 'The recorded facts contradict the text. Check them and try again.',
          issues: e.issues.map((i) => ({ field: i.path, code: i.code, message: i.code })),
        },
        422,
      );
    }
  });
  r.get('/evaluations/:id', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await leads.getEvaluation(handle, userId, id(c), deps(c)));
  });
  r.post('/evaluations/:id/reproduce', async (c) => {
    const { handle, userId } = who(c);
    const { matches } = await leads.reproduce(handle, userId, id(c));
    return c.json({ matches });
  });
  r.post('/evaluations/:id/decisions', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await leads.decide(handle, userId, id(c), await jsonBody(c), deps(c)), 201);
  });
  return r;
}
