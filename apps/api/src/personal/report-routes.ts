import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { ownerProfile, reports } from '@wma/db';
import {
  DEFAULT_ZONE,
  DownloadRequest,
  isValidZone,
  ReminderInput,
  RequirementInput,
  SnapshotNotes,
} from '@wma/shared';
import type { PersonalEnv } from './app';
import { BadRequestError, jsonBody, ledgerError } from './ledger-routes';
import { downloadReport, RenderError } from './reports/export';

const UUID = z.uuid();
const KEY = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9._:-]+$/);

/** Maps report errors; everything else falls through to the ledger mapping. */
export function reportError(e: unknown, c: Context<PersonalEnv>): Response | null {
  if (e instanceof reports.ReportScopeError) {
    return c.json({ code: e.code, message: e.message }, 422);
  }
  if (e instanceof RenderError) {
    return c.json({ code: e.code, message: e.message }, 503);
  }
  if (e instanceof reports.ReportConflictError) {
    return c.json({ code: e.code, message: e.message, detail: e.detail }, 409);
  }
  return ledgerError(e, c);
}

const zoneOf = (c: Context<PersonalEnv>): string => {
  const z = c.req.query('zone');
  if (z === undefined) return DEFAULT_ZONE;
  if (!isValidZone(z)) throw new BadRequestError('Unknown time zone.');
  return z;
};

/** /api/reports: owner session required (mounted behind the owner-session guard). */
export function reportRoutes(filesDir: string | null | undefined): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.use(
    '*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ code: 'too_large', message: 'The request is too large.' }, 413),
    }),
  );
  const deps = (c: Context<PersonalEnv>): reports.ReportDeps => {
    if (!filesDir) throw new BadRequestError('This instance has no file store.');
    return { now: c.get('now'), filesDir };
  };
  const session = (c: Context<PersonalEnv>) => c.get('session');

  r.get('/', async (c) => {
    const { handle, userId } = session(c);
    return c.json({ reports: await reports.listReports(handle, userId) });
  });

  r.post('/', async (c) => {
    const { handle, userId } = session(c);
    const body = await jsonBody(c);
    const before = await reports.listReports(handle, userId);
    const view = await reports.createReport(handle, userId, body, deps(c));
    return c.json(view, before.some((x) => x.id === view.id) ? 200 : 201);
  });

  r.get('/dashboard', async (c) => {
    const { handle, userId } = session(c);
    return c.json(await reports.dashboard(handle, userId, zoneOf(c), deps(c)));
  });

  r.get('/log', async (c) => {
    const { handle, userId } = session(c);
    const day = z.iso.date();
    const range = { start: day.parse(c.req.query('start')), end: day.parse(c.req.query('end')) };
    const [log, facts] = await Promise.all([
      reports.logCandidates(handle, userId, range, zoneOf(c)),
      ownerProfile.getSection(handle, userId, 'facts'),
    ]);
    // Only a name that the owner approved is offered, and they can print another.
    const name = facts.approved?.items.find(
      (x) => x.kind === 'identity' && x.field === 'name' && x.state === 'stated',
    );
    return c.json({ ...log, claimant_name: name?.kind === 'identity' ? name.value : null });
  });

  r.get('/requirements', async (c) => {
    const { handle, userId } = session(c);
    return c.json({ requirements: await reports.listRequirements(handle, userId) });
  });

  r.post('/requirements', async (c) => {
    const { handle, userId } = session(c);
    const input = RequirementInput.parse(await jsonBody(c));
    await reports.addRequirement(handle, userId, input);
    return c.json({ requirements: await reports.listRequirements(handle, userId) }, 201);
  });

  r.post('/reminders', async (c) => {
    const { handle, userId } = session(c);
    const input = ReminderInput.parse(await jsonBody(c));
    const rem = await reports.addReminder(handle, userId, input);
    return c.json({ id: rem.id }, 201);
  });

  r.post('/reminders/:id', async (c) => {
    const { handle, userId } = session(c);
    const id = UUID.parse(c.req.param('id'));
    const change = z
      .object({
        acknowledge: z.boolean().optional(),
        snooze_until: z.iso.date().nullable().optional(),
      })
      .strict()
      .parse(await jsonBody(c));
    await reports.updateReminder(handle, userId, id, change, deps(c));
    return c.body(null, 204);
  });

  r.post('/:id/download', async (c) => {
    const { handle, userId } = session(c);
    const input = DownloadRequest.parse(await jsonBody(c));
    const id = UUID.parse(c.req.param('id'));
    const f = await downloadReport(handle, userId, id, input, deps(c));
    const type = {
      pdf: 'application/pdf',
      csv: 'text/csv; charset=utf-8',
      json: 'application/json',
      zip: 'application/zip',
    }[input.format];
    c.header('Content-Type', type);
    c.header('Content-Length', String(f.bytes.byteLength));
    c.header(
      'Content-Disposition',
      `attachment; filename="${f.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    );
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "sandbox; default-src 'none'");
    return c.body(new Uint8Array(f.bytes));
  });

  r.get('/:id', async (c) => {
    const { handle, userId } = session(c);
    return c.json(await reports.getReport(handle, userId, UUID.parse(c.req.param('id'))));
  });

  r.post('/:id/regenerate', async (c) => {
    const { handle, userId } = session(c);
    const { request_key } = z
      .object({ request_key: KEY })
      .strict()
      .parse(await jsonBody(c));
    const view = await reports.regenerateReport(
      handle,
      userId,
      UUID.parse(c.req.param('id')),
      request_key,
      deps(c),
    );
    return c.json(view, 201);
  });

  r.post('/:id/notes', async (c) => {
    const { handle, userId } = session(c);
    const notes = SnapshotNotes.parse(await jsonBody(c));
    return c.json(
      await reports.setReportNotes(handle, userId, UUID.parse(c.req.param('id')), notes),
    );
  });

  r.onError((e, c) => {
    const res = reportError(e, c);
    if (res) return res;
    throw e;
  });
  return r;
}
