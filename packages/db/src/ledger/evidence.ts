import { createHash, randomUUID } from 'node:crypto';
import { constants, type ReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  DEFAULT_EVIDENCE_MAX_BYTES,
  EvidenceMediaType,
  LinkEvidenceInput,
  NewEvidenceInput,
  type LedgerIssue,
  type LinkEvidenceRequest,
  type NewEvidenceRequest,
} from '@wma/shared';
import type { TenantHandle, Tx } from '../client';
import {
  ledgerActivities,
  ledgerBlobs,
  ledgerEvidence,
  ledgerEvidenceLinks,
  ledgerRequests,
} from '../schema';
import type { LedgerDeps } from './commands';
import { LedgerConflictError, LedgerNotFoundError, LedgerValidationError } from './errors';
import { canonicalJson, lockLedger, sha256Hex } from './util';

/** Per-file limit: WMA_EVIDENCE_MAX_BYTES, default 15 MiB. */
export function evidenceMaxBytes(): number {
  const v = Number(process.env.WMA_EVIDENCE_MAX_BYTES);
  return Number.isInteger(v) && v > 0 ? v : DEFAULT_EVIDENCE_MAX_BYTES;
}

export class EvidenceRejectedError extends Error {
  constructor(
    readonly code: 'too_large' | 'empty' | 'unsupported_type' | 'type_mismatch' | 'active_content',
    message: string,
  ) {
    super(message);
    this.name = 'EvidenceRejectedError';
  }
}

const SEGMENT = /^[0-9a-f-]{36}$/;
const blobKeyFor = (tenantId: string, sha: string) => {
  if (!SEGMENT.test(tenantId) || !/^[0-9a-f]{64}$/.test(sha)) throw new Error('bad blob key parts');
  return `ledger/${tenantId}/${sha.slice(0, 2)}/${sha}`;
};

/** Resolves a store-relative key inside the root, refusing traversal and symlinked components. */
export async function safePath(root: string, key: string, create = false): Promise<string> {
  if (key.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error('evidence key is not a plain relative path');
  }
  const realRoot = await realpath(root);
  const abs = resolve(realRoot, key);
  if (!abs.startsWith(realRoot + sep)) throw new Error('evidence key escapes the store');
  // Every existing component below the root must be a real directory, not a link.
  let cur = realRoot;
  const parts = key.split('/');
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]!);
    const last = i === parts.length - 1;
    try {
      const st = await lstat(cur);
      if (st.isSymbolicLink()) throw new Error('evidence path contains a link');
      if (!last && !st.isDirectory()) throw new Error('evidence path is not a directory');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      if (!last && create) await mkdir(cur, { mode: 0o700 });
      else if (!last) break;
    }
  }
  return abs;
}

/** Detects the actual content type from the first bytes and the text body. */
export function sniffMediaType(head: Buffer, declared: string): EvidenceMediaType {
  const allowed = EvidenceMediaType.safeParse(declared);
  if (!allowed.success) {
    throw new EvidenceRejectedError(
      'unsupported_type',
      'Only PDF, PNG, JPEG, plain text and saved email (.eml) files are accepted.',
    );
  }
  if (head.subarray(0, 5).toString('latin1') === '%PDF-')
    return expect(allowed.data, 'application/pdf');
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return expect(allowed.data, 'image/png');
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    return expect(allowed.data, 'image/jpeg');
  // Text: valid UTF-8, no NUL bytes, and not markup a browser would render.
  if (head.includes(0))
    throw new EvidenceRejectedError('type_mismatch', 'The file content does not match its type.');
  const text = new TextDecoder('utf-8', { fatal: false }).decode(head);
  if (/^\s*(<!doctype|<html|<svg|<script|<\?xml)/i.test(text)) {
    throw new EvidenceRejectedError(
      'active_content',
      'Web pages and markup are not accepted; save the page as PDF or plain text instead.',
    );
  }
  if (allowed.data === 'message/rfc822') {
    if (!/^[\x21-\x39\x3b-\x7e]+:/m.test(text)) {
      throw new EvidenceRejectedError(
        'type_mismatch',
        'The file does not look like a saved email.',
      );
    }
    return 'message/rfc822';
  }
  return expect(allowed.data, 'text/plain');
}
function expect(declared: EvidenceMediaType, actual: EvidenceMediaType): EvidenceMediaType {
  if (declared !== actual)
    throw new EvidenceRejectedError('type_mismatch', 'The file content does not match its type.');
  return actual;
}

/** A display name with no path, control characters or leading dots; never used as a path. */
export function safeDisplayName(name: string, mediaType: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}"<>:|?*]/gu, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  const ext =
    {
      'application/pdf': '.pdf',
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'text/plain': '.txt',
      'message/rfc822': '.eml',
    }[mediaType] ?? '';
  if (!clean) return `evidence${ext}`;
  return clean;
}

export interface StagedFile {
  path: string;
  sha256: string;
  byteCount: number;
  mediaType: EvidenceMediaType;
}

/**
 * Streams a body into a private staging file under a random name, enforcing the byte limit as it
 * goes, hashing and checking the content type. The caller promotes or discards it.
 */
export async function stageEvidence(
  root: string,
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
  declaredType: string,
  maxBytes = evidenceMaxBytes(),
): Promise<StagedFile> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stagingDir = join(await realpath(root), '.staging');
  await mkdir(stagingDir, { recursive: true, mode: 0o700 });
  const st = await lstat(stagingDir);
  if (st.isSymbolicLink() || !st.isDirectory())
    throw new Error('evidence staging is not a directory');
  const path = join(stagingDir, randomUUID());
  const fh = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  const hash = createHash('sha256');
  let total = 0;
  const head: Buffer[] = [];
  let headLen = 0;
  try {
    const iterable: AsyncIterable<Uint8Array> =
      Symbol.asyncIterator in body
        ? (body as AsyncIterable<Uint8Array>)
        : streamIterable(body as ReadableStream<Uint8Array>);
    for await (const chunk of iterable) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        throw new EvidenceRejectedError(
          'too_large',
          `The file is larger than the ${Math.floor(maxBytes / 1048576)} MiB limit.`,
        );
      }
      hash.update(chunk);
      if (headLen < 64 * 1024) {
        head.push(Buffer.from(chunk));
        headLen += chunk.byteLength;
      }
      await fh.write(chunk);
    }
    if (total === 0) throw new EvidenceRejectedError('empty', 'The file is empty.');
    await fh.sync();
    const mediaType = sniffMediaType(Buffer.concat(head).subarray(0, 64 * 1024), declaredType);
    await fh.close();
    return { path, sha256: hash.digest('hex'), byteCount: total, mediaType };
  } catch (e) {
    await fh.close().catch(() => undefined);
    await rm(path, { force: true });
    throw e;
  }
}

async function* streamIterable(s: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
  const reader = s.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

export interface EvidenceResult {
  evidence_id: string;
  sha256: string;
  byte_count: number;
  media_type: string;
  display_name: string;
  /** True when the same bytes were already stored for this owner (one physical copy). */
  deduplicated: boolean;
  replayed: boolean;
}

/**
 * Promotes a staged file and records the artifact. Owner-scoped SHA-256 dedupe keeps one physical
 * copy; the artifact row is always new (an association history of its own). If the database
 * write fails, a newly promoted file is removed again (compensation).
 */
export async function createEvidence(
  handle: TenantHandle,
  userId: string,
  root: string,
  staged: StagedFile,
  request: NewEvidenceRequest,
  deps: LedgerDeps,
): Promise<EvidenceResult> {
  const input = NewEvidenceInput.parse(request);
  const hash = sha256Hex(
    canonicalJson({ op: 'evidence', ...input, idempotency_key: undefined, sha: staged.sha256 }),
  );
  let promoted: string | null = null;
  try {
    return await handle.run(async (tx) => {
      await lockLedger(tx, handle.tenantId);
      const [prior] = await tx
        .select()
        .from(ledgerRequests)
        .where(
          and(
            eq(ledgerRequests.tenantId, handle.tenantId),
            eq(ledgerRequests.userId, userId),
            eq(ledgerRequests.key, input.idempotency_key),
          ),
        );
      if (prior) {
        if (prior.requestHash !== hash)
          throw new LedgerConflictError(
            'idempotency_mismatch',
            'This request key was already used for a different file.',
          );
        return { ...(prior.response as EvidenceResult), replayed: true };
      }
      if (input.redaction_of) {
        const [orig] = await tx
          .select()
          .from(ledgerEvidence)
          .where(
            and(
              eq(ledgerEvidence.tenantId, handle.tenantId),
              eq(ledgerEvidence.id, input.redaction_of),
            ),
          );
        if (!orig || orig.userId !== userId) throw new LedgerNotFoundError('evidence');
        if (orig.domain !== input.domain) {
          throw new LedgerValidationError([
            {
              field: 'redaction_of',
              code: 'cross_domain',
              message: 'A redacted copy stays in the same history as its original.',
            },
          ]);
        }
      }
      const key = blobKeyFor(handle.tenantId, staged.sha256);
      const finalPath = await safePath(root, key, true);
      let [blob] = await tx
        .select()
        .from(ledgerBlobs)
        .where(
          and(
            eq(ledgerBlobs.tenantId, handle.tenantId),
            eq(ledgerBlobs.userId, userId),
            eq(ledgerBlobs.sha256, staged.sha256),
          ),
        );
      const exists = await stat(finalPath).then(
        (s) => s.isFile() && s.size === staged.byteCount,
        () => false,
      );
      if (!exists) {
        await rename(staged.path, finalPath);
        promoted = finalPath;
      }
      if (!blob) {
        [blob] = await tx
          .insert(ledgerBlobs)
          .values({
            tenantId: handle.tenantId,
            userId,
            sha256: staged.sha256,
            byteCount: staged.byteCount,
            blobKey: key,
            checkedAt: deps.now(),
          })
          .returning();
      } else if (blob.state !== 'available' && promoted) {
        await tx
          .update(ledgerBlobs)
          .set({ state: 'available', checkedAt: deps.now() })
          .where(and(eq(ledgerBlobs.tenantId, handle.tenantId), eq(ledgerBlobs.id, blob.id)));
      }
      const displayName = safeDisplayName(input.display_name, staged.mediaType);
      const [ev] = await tx
        .insert(ledgerEvidence)
        .values({
          tenantId: handle.tenantId,
          userId,
          blobId: blob!.id,
          domain: input.domain,
          label: input.label,
          mediaType: staged.mediaType,
          displayName,
          acquiredAt: input.acquired_at ? new Date(input.acquired_at) : null,
          sourceRef: input.source_ref,
          redactionOf: input.redaction_of,
        })
        .returning({ id: ledgerEvidence.id });
      const result: EvidenceResult = {
        evidence_id: ev!.id,
        sha256: staged.sha256,
        byte_count: staged.byteCount,
        media_type: staged.mediaType,
        display_name: displayName,
        deduplicated: !promoted && Boolean(blob),
        replayed: false,
      };
      await tx.insert(ledgerRequests).values({
        tenantId: handle.tenantId,
        userId,
        key: input.idempotency_key,
        requestHash: hash,
        response: result,
      });
      return result;
    });
  } catch (e) {
    if (promoted) await rm(promoted, { force: true }).catch(() => undefined);
    throw e;
  } finally {
    await rm(staged.path, { force: true }).catch(() => undefined);
  }
}

/**
 * A deliberate, dated association. Confirmation links require an attestation of what the file
 * shows; an upload alone proves nothing. Owner and domain must match the activity.
 */
export async function linkEvidence(
  handle: TenantHandle,
  userId: string,
  activityId: string,
  request: LinkEvidenceRequest,
  deps: LedgerDeps,
): Promise<{ link_id: string; replayed: boolean }> {
  const input = LinkEvidenceInput.parse(request);
  const hash = sha256Hex(
    canonicalJson({ op: 'link', activityId, ...input, idempotency_key: undefined }),
  );
  return handle.run(async (tx) => {
    await lockLedger(tx, handle.tenantId);
    const [prior] = await tx
      .select()
      .from(ledgerRequests)
      .where(
        and(
          eq(ledgerRequests.tenantId, handle.tenantId),
          eq(ledgerRequests.userId, userId),
          eq(ledgerRequests.key, input.idempotency_key),
        ),
      );
    if (prior) {
      if (prior.requestHash !== hash)
        throw new LedgerConflictError(
          'idempotency_mismatch',
          'This request key was already used for a different change.',
        );
      return { ...(prior.response as { link_id: string }), replayed: true };
    }
    const [activity] = await tx
      .select()
      .from(ledgerActivities)
      .where(
        and(eq(ledgerActivities.tenantId, handle.tenantId), eq(ledgerActivities.id, activityId)),
      );
    if (!activity || activity.userId !== userId) throw new LedgerNotFoundError('activity');
    const [ev] = await tx
      .select()
      .from(ledgerEvidence)
      .where(
        and(eq(ledgerEvidence.tenantId, handle.tenantId), eq(ledgerEvidence.id, input.evidence_id)),
      );
    if (!ev || ev.userId !== userId) throw new LedgerNotFoundError('evidence');
    const issues: LedgerIssue[] = [];
    if (ev.domain !== activity.domain) {
      issues.push({
        field: 'evidence_id',
        code: 'cross_domain',
        message: 'This file belongs to a different history; upload it separately for this one.',
      });
    }
    if (input.purpose === 'confirmation' && !input.attestation) {
      issues.push({
        field: 'attestation',
        code: 'attestation_required',
        message: 'Say what the file shows before linking it as confirmation.',
      });
    }
    if (issues.length) throw new LedgerValidationError(issues);
    const [existing] = await tx
      .select({ id: ledgerEvidenceLinks.id })
      .from(ledgerEvidenceLinks)
      .where(
        and(
          eq(ledgerEvidenceLinks.tenantId, handle.tenantId),
          eq(ledgerEvidenceLinks.evidenceId, ev.id),
          eq(ledgerEvidenceLinks.activityId, activity.id),
          isNull(ledgerEvidenceLinks.removedSeq),
        ),
      );
    if (existing)
      throw new LedgerConflictError(
        'already_recorded',
        'This file is already linked to this activity.',
      );
    const [link] = await tx
      .insert(ledgerEvidenceLinks)
      .values({
        tenantId: handle.tenantId,
        userId,
        evidenceId: ev.id,
        activityId: activity.id,
        domain: activity.domain,
        purpose: input.purpose,
        attestation: input.attestation,
        linkedAt: deps.now(),
      })
      .returning({ id: ledgerEvidenceLinks.id });
    const result = { link_id: link!.id, replayed: false };
    await tx.insert(ledgerRequests).values({
      tenantId: handle.tenantId,
      userId,
      key: input.idempotency_key,
      requestHash: hash,
      response: result,
    });
    return result;
  });
}

/** Ends an association (dated; the history keeps it). Never removes the blob. */
export async function unlinkEvidence(
  handle: TenantHandle,
  userId: string,
  linkId: string,
  reason: string,
  deps: LedgerDeps,
): Promise<void> {
  const why = reason.trim();
  if (why.length < 3 || why.length > 500) {
    throw new LedgerValidationError([
      { field: 'reason', code: 'reason_required', message: 'Give a short reason.' },
    ]);
  }
  await handle.run(async (tx) => {
    await lockLedger(tx, handle.tenantId);
    const [link] = await tx
      .select()
      .from(ledgerEvidenceLinks)
      .where(
        and(eq(ledgerEvidenceLinks.tenantId, handle.tenantId), eq(ledgerEvidenceLinks.id, linkId)),
      );
    if (!link || link.userId !== userId) throw new LedgerNotFoundError('link');
    if (link.removedSeq !== null)
      throw new LedgerConflictError(
        'already_voided',
        'This file was already removed from the activity.',
      );
    const seq = BigInt(
      (await tx.execute<{ n: string }>(sql`select nextval('ledger_seq')::text as n`)).rows[0]!.n,
    );
    await tx
      .update(ledgerEvidenceLinks)
      .set({ removedAt: deps.now(), removedSeq: seq, removedReason: why })
      .where(
        and(eq(ledgerEvidenceLinks.tenantId, handle.tenantId), eq(ledgerEvidenceLinks.id, linkId)),
      );
  });
}

export interface OpenedEvidence {
  stream: ReadStream;
  mediaType: string;
  displayName: string;
  byteCount: number;
  sha256: string;
}

/** Owner-checked bytes of an artifact. A missing file is recorded as missing, never substituted. */
export async function openEvidence(
  handle: TenantHandle,
  userId: string,
  root: string,
  evidenceId: string,
  deps: LedgerDeps,
): Promise<OpenedEvidence> {
  const row = await handle.run(async (tx) => {
    const r = await tx
      .select({ ev: ledgerEvidence, blob: ledgerBlobs })
      .from(ledgerEvidence)
      .innerJoin(
        ledgerBlobs,
        and(
          eq(ledgerBlobs.tenantId, ledgerEvidence.tenantId),
          eq(ledgerBlobs.id, ledgerEvidence.blobId),
        ),
      )
      .where(and(eq(ledgerEvidence.tenantId, handle.tenantId), eq(ledgerEvidence.id, evidenceId)));
    return r[0];
  });
  if (!row || row.ev.userId !== userId || row.blob.userId !== userId)
    throw new LedgerNotFoundError('evidence');
  let fh: Awaited<ReturnType<typeof open>>;
  try {
    const path = await safePath(root, row.blob.blobKey);
    fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = await fh.stat();
    if (!st.isFile() || st.size !== row.blob.byteCount) {
      await fh.close();
      throw new Error('size');
    }
  } catch {
    await markBlob(handle, row.blob.id, 'missing', deps);
    throw new LedgerNotFoundError('evidence file');
  }
  return {
    stream: fh.createReadStream(),
    mediaType: row.ev.mediaType,
    displayName: row.ev.displayName,
    byteCount: row.blob.byteCount,
    sha256: row.blob.sha256,
  };
}

async function markBlob(
  handle: TenantHandle,
  blobId: string,
  state: 'available' | 'missing' | 'damaged',
  deps: LedgerDeps,
) {
  await handle.run((tx) =>
    tx
      .update(ledgerBlobs)
      .set({ state, checkedAt: deps.now() })
      .where(and(eq(ledgerBlobs.tenantId, handle.tenantId), eq(ledgerBlobs.id, blobId))),
  );
}

export interface ReconcileReport {
  checked: number;
  available: number;
  missing: Array<{ blob_id: string; sha256: string }>;
  damaged: Array<{ blob_id: string; sha256: string }>;
  /** Files in the store with no blob row (kept; never deleted automatically). */
  unreferenced_files: string[];
  /** Blob rows with no artifact referencing them (kept). */
  unreferenced_blobs: string[];
  staging_leftovers: number;
}

/**
 * Checks every stored blob of this owner against its hash, records missing and damaged ones, and
 * lists unreferenced content. It deletes nothing.
 */
export async function reconcileEvidence(
  handle: TenantHandle,
  userId: string,
  root: string,
  deps: LedgerDeps,
): Promise<ReconcileReport> {
  const rows = await handle.run((tx: Tx) =>
    tx
      .select({
        id: ledgerBlobs.id,
        sha: ledgerBlobs.sha256,
        key: ledgerBlobs.blobKey,
        size: ledgerBlobs.byteCount,
        refs: sql<number>`(select count(*)::int from ledger_evidence e where e.tenant_id = ${ledgerBlobs.tenantId} and e.blob_id = ${ledgerBlobs.id})`,
      })
      .from(ledgerBlobs)
      .where(and(eq(ledgerBlobs.tenantId, handle.tenantId), eq(ledgerBlobs.userId, userId))),
  );
  const report: ReconcileReport = {
    checked: 0,
    available: 0,
    missing: [],
    damaged: [],
    unreferenced_files: [],
    unreferenced_blobs: [],
    staging_leftovers: 0,
  };
  const known = new Set<string>();
  for (const b of rows) {
    report.checked++;
    known.add(b.key);
    if (Number(b.refs) === 0) report.unreferenced_blobs.push(b.id);
    let state: 'available' | 'missing' | 'damaged' = 'available';
    try {
      const path = await safePath(root, b.key);
      const h = createHash('sha256');
      const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        for await (const chunk of fh.createReadStream({ autoClose: false }))
          h.update(chunk as Buffer);
      } finally {
        await fh.close();
      }
      if (h.digest('hex') !== b.sha) state = 'damaged';
    } catch {
      state = 'missing';
    }
    if (state === 'available') report.available++;
    else report[state].push({ blob_id: b.id, sha256: b.sha });
    await markBlob(handle, b.id, state, deps);
  }
  const tenantDir = join(root, 'ledger', handle.tenantId);
  for (const sub of await readdir(tenantDir).catch(() => [] as string[])) {
    for (const f of await readdir(join(tenantDir, sub)).catch(() => [] as string[])) {
      const key = `ledger/${handle.tenantId}/${sub}/${f}`;
      if (!known.has(key)) report.unreferenced_files.push(key);
    }
  }
  report.staging_leftovers = (
    await readdir(join(root, '.staging')).catch(() => [] as string[])
  ).length;
  return report;
}
