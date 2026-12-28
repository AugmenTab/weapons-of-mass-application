import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { ownerProfile } from '@wma/db';
import {
  competencyTenure,
  DayDate,
  engineeringTenure,
  independentProficiency,
  ItemId,
  nameKey,
  SectionName,
} from '@wma/shared/owner-profile';
import type { PersonalEnv } from './app';
import { jsonBody } from './ledger-routes';

const Version = z.number().int().min(0);
const Text = z.string().min(1).max(200_000);
const Label = z.string().trim().min(1).max(200);

const DraftBody = z.strictObject({
  expected_version: Version,
  items: z.array(z.unknown()).max(500),
});
const ApproveBody = z.strictObject({
  expected_version: Version,
  expected_revision_id: z.uuid().nullable(),
  item_ids: z.array(ItemId).max(500),
  remove_ids: z.array(ItemId).max(500).optional(),
});
const RevokeBody = z.strictObject({ reason: z.string().trim().min(1).max(1000) });
const PreviewBody = z.strictObject({ text: Text });
const ImportBody = z.strictObject({
  text: Text,
  label: Label,
  expected_version: Version,
  choices: z
    .array(z.strictObject({ id: ItemId, action: z.enum(['add', 'amend', 'dispute', 'replace']) }))
    .max(500),
});
const SourceBody = z.strictObject({ kind: z.enum(['document', 'statement']), label: Label });
const AsOf = z.strictObject({ as_of: DayDate });

/**
 * /api/owner-profile: the private profile, owner session required. Text travels in bodies only,
 * so nothing private reaches a URL or a log.
 */
export function ownerProfileRoutes(): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.use(
    '*',
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) => c.json({ code: 'too_large', message: 'The request is too large.' }, 413),
    }),
  );
  const who = (c: Context<PersonalEnv>) => c.get('session');
  const deps = (c: Context<PersonalEnv>) => ({ now: c.get('now') });
  const section = (c: Context<PersonalEnv>) => SectionName.parse(c.req.param('section'));
  const id = (c: Context<PersonalEnv>) => z.uuid().parse(c.req.param('id'));

  r.get('/', async (c) => {
    const { handle, userId } = who(c);
    return c.json({ sections: await ownerProfile.overview(handle, userId) });
  });
  r.get('/sections/:section', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await ownerProfile.getSection(handle, userId, section(c)));
  });
  r.put('/sections/:section/draft', async (c) => {
    const { handle, userId } = who(c);
    const body = DraftBody.parse(await jsonBody(c));
    return c.json(await ownerProfile.saveDraft(handle, userId, section(c), body, deps(c)));
  });
  r.post('/sections/:section/approve', async (c) => {
    const { handle, userId } = who(c);
    const body = ApproveBody.parse(await jsonBody(c));
    return c.json(await ownerProfile.approve(handle, userId, section(c), body, deps(c)), 201);
  });
  r.get('/revisions/:id', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await ownerProfile.getRevision(handle, userId, id(c)));
  });
  r.post('/revisions/:id/revoke', async (c) => {
    const { handle, userId } = who(c);
    const { reason } = RevokeBody.parse(await jsonBody(c));
    return c.json(await ownerProfile.revoke(handle, userId, id(c), reason, deps(c)));
  });

  r.get('/sources', async (c) => {
    const { handle, userId } = who(c);
    return c.json({ sources: await ownerProfile.listSources(handle, userId) });
  });
  r.post('/sources', async (c) => {
    const { handle, userId } = who(c);
    return c.json(
      await ownerProfile.addSource(handle, userId, SourceBody.parse(await jsonBody(c))),
      201,
    );
  });
  r.post('/import/preview', async (c) => {
    const { handle, userId } = who(c);
    const { text } = PreviewBody.parse(await jsonBody(c));
    return c.json(await ownerProfile.importPreview(handle, userId, text));
  });
  r.post('/import', async (c) => {
    const { handle, userId } = who(c);
    const body = ImportBody.parse(await jsonBody(c));
    return c.json(await ownerProfile.importResume(handle, userId, body, deps(c)));
  });

  r.post('/public-view', async (c) => {
    const { handle, userId } = who(c);
    const { as_of } = AsOf.parse(await jsonBody(c));
    return c.json(await ownerProfile.publicView(handle, userId, as_of));
  });
  r.post('/manifests', async (c) => {
    const { handle, userId } = who(c);
    const { as_of } = AsOf.parse(await jsonBody(c));
    return c.json(await ownerProfile.freezeManifest(handle, userId, as_of), 201);
  });
  r.get('/manifests/:id', async (c) => {
    const { handle, userId } = who(c);
    return c.json(await ownerProfile.loadManifest(handle, userId, id(c)));
  });

  /** Time worked, from the draft or the approved facts, with the facts each figure came from. */
  r.post('/tenure', async (c) => {
    const { handle, userId } = who(c);
    const body = AsOf.extend({ from: z.enum(['draft', 'approved']) }).parse(await jsonBody(c));
    const s = await ownerProfile.getSection(handle, userId, 'facts');
    const facts = body.from === 'draft' ? s.draft.items : (s.approved?.items ?? []);
    const names = new Map(
      facts.flatMap((f) =>
        f.kind === 'experience' ? [[nameKey(f.competency), f.competency]] : [],
      ),
    );
    return c.json({
      as_of: body.as_of,
      engineering: engineeringTenure(facts, body.as_of),
      competencies: [...names.values()].map((name) => ({
        name,
        paid: competencyTenure(facts, name, body.as_of),
        independent: independentProficiency(facts, name),
      })),
    });
  });
  return r;
}
