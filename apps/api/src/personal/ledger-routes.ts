import { Readable } from 'node:stream';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z, ZodError } from 'zod';
import { ledger } from '@wma/db';
import {
  ImportCommitInput,
  ImportFormat,
  ImportPreviewInput,
  CorrectActivityInput,
  LinkEvidenceInput,
  NewEvidenceInput,
  LedgerListQuery,
  RecordActivityInput,
  VoidActivityInput,
} from '@wma/shared';
import type { PersonalEnv } from './app';

const UUID = z.uuid();

/** Ledger errors as plain, owner-facing JSON; nothing internal leaks. */
export function ledgerError(e: unknown, c: Context<PersonalEnv>): Response | null {
  if (e instanceof BadRequestError) return c.json({ code: 'invalid', message: e.message }, 400);
  if (e instanceof ZodError) {
    return c.json(
      {
        code: 'invalid',
        message: 'Some fields are not valid.',
        issues: e.issues.slice(0, 20).map((i) => ({
          field: i.path.join('.'),
          code: i.code,
          message: i.message,
        })),
      },
      400,
    );
  }
  if (e instanceof ledger.LedgerValidationError) {
    return c.json({ code: e.code, message: e.message, issues: e.issues }, 422);
  }
  if (e instanceof ledger.LedgerConflictError) {
    return c.json({ code: e.code, message: e.message, detail: e.detail }, 409);
  }
  if (e instanceof ledger.EvidenceRejectedError) {
    return c.json({ code: e.code, message: e.message }, e.code === 'too_large' ? 413 : 415);
  }
  if (e instanceof ledger.CsvError) {
    return c.json(
      { code: e.code, message: e.message },
      e.code === 'too_large' || e.code === 'too_many_rows' ? 413 : 400,
    );
  }
  if (e instanceof ledger.LedgerNotFoundError) {
    return c.json({ code: 'not_found', message: 'Not found' }, 404);
  }
  return null;
}

/** A malformed request (not JSON, wrong content type). */
export class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

export async function jsonBody(c: Context<PersonalEnv>): Promise<unknown> {
  if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new BadRequestError('Send JSON (application/json).');
  }
  try {
    return await c.req.json();
  } catch {
    throw new BadRequestError('The body is not valid JSON.');
  }
}

function idParam(c: Context<PersonalEnv>): string {
  return UUID.parse(c.req.param('id'));
}

const deps = (c: Context<PersonalEnv>) => ({ now: c.get('now') });

/** /api/ledger: owner session required (mounted behind requireOwnerSession). */
export function ledgerRoutes(filesDir: string | null | undefined): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  const jsonLimit = bodyLimit({
    maxSize: 256 * 1024,
    onError: (c) => c.json({ code: 'too_large', message: 'The request is too large.' }, 413),
  });
  const importLimit = bodyLimit({
    maxSize: 3 * 1024 * 1024,
    onError: (c) => c.json({ code: 'too_large', message: 'The file is too large to import.' }, 413),
  });
  // Evidence uploads stream with their own per-file limit; imports carry a CSV file; every other
  // route takes small JSON.
  r.use('*', async (c, next) => {
    if (c.req.method === 'POST' && c.req.path.endsWith('/api/ledger/evidence')) return next();
    if (c.req.path.includes('/api/ledger/import/')) return importLimit(c, next);
    return jsonLimit(c, next);
  });
  const store = () => {
    if (!filesDir) throw new ledger.LedgerNotFoundError('file store');
    return filesDir;
  };

  r.get('/organizations', async (c) => {
    const { handle, userId } = c.get('session');
    const q = z.string().trim().max(200).optional().parse(c.req.query('q'));
    return c.json({ organizations: await ledger.listOrganizations(handle, userId, q) });
  });

  r.get('/activities', async (c) => {
    const { handle, userId } = c.get('session');
    const q = LedgerListQuery.parse(c.req.query());
    return c.json(await ledger.listLedgerActivities(handle, userId, q));
  });

  r.post('/activities', async (c) => {
    const { handle, userId } = c.get('session');
    const input = RecordActivityInput.parse(await jsonBody(c));
    const result = await ledger.recordActivity(handle, userId, input, deps(c));
    return c.json(result, result.replayed ? 200 : 201);
  });

  r.get('/activities/:id', async (c) => {
    const { handle, userId } = c.get('session');
    return c.json(await ledger.getActivityDetail(handle, userId, idParam(c)));
  });

  r.post('/activities/:id/corrections', async (c) => {
    const { handle, userId } = c.get('session');
    const id = idParam(c);
    const raw = await jsonBody(c);
    CorrectActivityInput.parse(raw);
    return c.json(await ledger.correctActivity(handle, userId, id, raw as never, deps(c)));
  });

  for (const op of ['void', 'restore'] as const) {
    r.post(`/activities/:id/${op}`, async (c) => {
      const { handle, userId } = c.get('session');
      const id = idParam(c);
      const input = VoidActivityInput.parse(await jsonBody(c));
      const fn = op === 'void' ? ledger.voidActivity : ledger.restoreActivity;
      return c.json(await fn(handle, userId, id, input, deps(c)));
    });
  }

  // Evidence: raw file bytes in the body, metadata in the query (no multipart buffering).
  r.post('/evidence', async (c) => {
    const { handle, userId } = c.get('session');
    const root = store();
    const meta = z
      .object({
        idempotency_key: z.string(),
        domain: z.string(),
        label: z.string(),
        name: z.string().max(400),
        acquired_at: z.string().optional(),
        source_ref: z.string().optional(),
        redaction_of: z.string().optional(),
      })
      .parse(c.req.query());
    const declared = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const length = Number(c.req.header('content-length') ?? NaN);
    if (Number.isFinite(length) && length > ledger.evidenceMaxBytes()) {
      return c.json(
        { code: 'too_large', message: 'The file is larger than the upload limit.' },
        413,
      );
    }
    const body = c.req.raw.body;
    if (!body) return c.json({ code: 'empty', message: 'The file is empty.' }, 400);
    const input = NewEvidenceInput.parse({
      idempotency_key: meta.idempotency_key,
      domain: meta.domain,
      label: meta.label,
      display_name: meta.name,
      acquired_at: meta.acquired_at ?? null,
      source_ref: meta.source_ref ?? null,
      redaction_of: meta.redaction_of ?? null,
    });
    const staged = await ledger.stageEvidence(root, body, declared);
    const result = await ledger.createEvidence(handle, userId, root, staged, input, deps(c));
    return c.json(result, result.replayed ? 200 : 201);
  });

  r.post('/activities/:id/evidence', async (c) => {
    const { handle, userId } = c.get('session');
    const id = idParam(c);
    const input = LinkEvidenceInput.parse(await jsonBody(c));
    const result = await ledger.linkEvidence(handle, userId, id, input, deps(c));
    return c.json(result, result.replayed ? 200 : 201);
  });

  r.post('/evidence-links/:id/remove', async (c) => {
    const { handle, userId } = c.get('session');
    const id = idParam(c);
    const { reason } = z
      .object({ reason: z.string() })
      .strict()
      .parse(await jsonBody(c));
    await ledger.unlinkEvidence(handle, userId, id, reason, deps(c));
    return c.body(null, 204);
  });

  r.get('/evidence/:id/download', async (c) => {
    const { handle, userId } = c.get('session');
    const file = await ledger.openEvidence(handle, userId, store(), idParam(c), deps(c));
    const ascii = file.displayName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    c.header('Content-Type', file.mediaType);
    c.header('Content-Length', String(file.byteCount));
    c.header(
      'Content-Disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.displayName)}`,
    );
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "sandbox; default-src 'none'");
    return c.body(Readable.toWeb(file.stream) as ReadableStream);
  });

  r.get('/import/template/:format', (c) => {
    const format = ImportFormat.parse(c.req.param('format'));
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="woma-${format}-template.csv"`);
    return c.body(ledger.importTemplate(format));
  });

  r.post('/import/preview', async (c) => {
    const { handle, userId } = c.get('session');
    const input = ImportPreviewInput.parse(await jsonBody(c));
    return c.json(await ledger.previewImport(handle, userId, input));
  });

  r.post('/import/commit', async (c) => {
    const { handle, userId } = c.get('session');
    const input = ImportCommitInput.parse(await jsonBody(c));
    const result = await ledger.commitImport(handle, userId, input, deps(c));
    return c.json(result, result.replayed ? 200 : 201);
  });

  r.onError((e, c) => {
    const res = ledgerError(e, c);
    if (res) return res;
    throw e;
  });
  return r;
}
