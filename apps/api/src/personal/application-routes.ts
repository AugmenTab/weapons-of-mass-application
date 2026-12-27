import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { applications } from '@wma/db';
import type { PersonalEnv } from './app';
import { jsonBody } from './ledger-routes';

/** How long the owner's word for one packet holds. */
const WORD_MS = 24 * 3600_000;
const Approve = z.strictObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const text = z.string().trim().min(3).max(2000);
const Settle = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('received'),
    at: z.iso.datetime({ offset: true }),
    receipt_id: z.string().trim().min(1).max(100).nullable(),
    text,
  }),
  z.strictObject({ outcome: z.literal('refused'), text }),
]);
const SAID: Partial<Record<applications.RefusalCode, string>> = {
  packet_replaced: 'There is a newer version of this application. Look at that one.',
  packet_outdated: 'An earlier version of WoMA prepared this. Prepare it again.',
  packet_blocked: 'This application still has open points, so it cannot be approved.',
  wrong_state: 'This attempt is not open.',
  receipt_mismatch: 'The confirmation has to be from after it was sent, and not from the future.',
};

/**
 * /api/sending: packets, the owner's word for them and what became of them, owner session
 * required. This server opens no form and sends nothing. That is the `applications` service.
 */
export function applicationRoutes(filesDir: string | null | undefined): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.use(
    '*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: (c) => c.json({ code: 'too_large', message: 'The request is too large.' }, 413),
    }),
  );
  const id = (c: Context<PersonalEnv>) => z.uuid().parse(c.req.param('id'));
  const deps = (c: Context<PersonalEnv>) => ({ now: c.get('now') });
  /** Runs one command and says why it was refused. */
  const answer = async (c: Context<PersonalEnv>, run: () => Promise<object>) => {
    try {
      return c.json(await run());
    } catch (e) {
      if (!(e instanceof applications.ApplicationRefusedError)) throw e;
      return c.json({ code: e.code, message: SAID[e.code] ?? 'This is not possible now.' }, 409);
    }
  };
  r.get('/', async (c) => {
    const { handle, userId } = c.get('session');
    return c.json({
      packets: await applications.listPackets(handle, userId, deps(c)),
      attempts: await applications.listAttempts(handle, userId),
      grant: await applications.currentGrant(handle, userId, deps(c)),
      last_pass: await applications.latestPass(handle, userId),
      waiting: await applications.waitingOpenings(handle, userId, deps(c)),
    });
  });
  r.get('/grant/options', async (c) => {
    const { handle, userId } = c.get('session');
    const can = await applications.grantOptions(handle, userId, deps(c));
    return c.json({ version: can.version, resume: can.resume, items: can.items });
  });
  r.post('/grant', async (c) => {
    const { handle, userId } = c.get('session');
    try {
      return c.json(await applications.grant(handle, userId, await jsonBody(c), deps(c)), 201);
    } catch (e) {
      if (!(e instanceof applications.GrantError)) throw e;
      const message =
        e.code === 'no_resume'
          ? 'File your resume as evidence first, as a PDF with the label Resume.'
          : 'Your profile, your resume or the rules changed while this page was open. Nothing was allowed. Look at the choices again.';
      return c.json({ code: e.code, message }, 409);
    }
  });
  r.post('/grant/revoke', async (c) => {
    const { handle, userId } = c.get('session');
    await applications.revokeGrant(handle, userId, deps(c));
    return c.json({ ok: true });
  });
  r.post('/packets/:id/authorize', async (c) => {
    const { handle, userId } = c.get('session');
    const { sha256 } = Approve.parse(await jsonBody(c));
    const expires_at = new Date(c.get('now')().getTime() + WORD_MS).toISOString();
    return answer(c, () =>
      applications.authorize(handle, userId, id(c), { sha256, expires_at }, deps(c)),
    );
  });
  r.post('/authorizations/:id/revoke', async (c) => {
    const { handle, userId } = c.get('session');
    await applications.revoke(handle, userId, id(c), deps(c));
    return c.json({ ok: true });
  });
  r.post('/attempts/:id/settle', async (c) => {
    const { handle, userId } = c.get('session');
    const said = Settle.parse(await jsonBody(c));
    return answer(c, async () => {
      const state = await applications.settleByOwner(handle, userId, id(c), said, deps(c));
      if (state !== 'acknowledged' || !filesDir) return { state };
      // The entry is in the history by now. A file that fails here can be made up for below.
      const receipt_filed = await applications
        .fileReceipt(handle, userId, filesDir, id(c), deps(c))
        .then(
          () => true,
          () => false,
        );
      return { state, receipt_filed };
    });
  });
  // For an attempt that was received and whose receipt was left out. Files it once.
  r.post('/attempts/:id/receipt', async (c) => {
    const { handle, userId } = c.get('session');
    if (!filesDir)
      return c.json({ code: 'no_files', message: 'This server has no place for files.' }, 409);
    return answer(c, async () => ({
      evidence_id: await applications.fileReceipt(handle, userId, filesDir, id(c), deps(c)),
    }));
  });
  return r;
}
