import { createHash } from 'node:crypto';
import { constants, lstatSync, readdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import PostalMime from 'postal-mime';
import { discovery } from '@wma/db';
import { boardPublicUrl } from '@wma/discovery';
import { parseAtsJobUrl, type AtsJobRef } from '@wma/shared';
import { decodeEntities, htmlToText } from './text';

/**
 * Job alerts that LinkedIn and Indeed already sent by email. Only the job number in a link is used:
 * no address in a message is ever opened, and nothing a message says is taken as an instruction. A
 * link to a posting on a job board names that board, which is then read through its public API.
 */

export const MAX_MESSAGE_BYTES = 4_000_000;

export interface AlertJob {
  /** `linkedin:123` or `greenhouse:acme/7`, the same however the link was written. */
  key: string;
  /** Rebuilt from the job number, so no tracking or sign-in detail survives. */
  url: string;
  /** Words of the link, when it had any. A claim, like everything else in a message. */
  title: string | null;
  /** The posting, when it is on a board that can be read. */
  ref: AtsJobRef | null;
}
export interface Alert {
  jobs: AlertJob[];
  /** Links on those sites that look like a job and name none, such as a click tracker. */
  unresolved: number;
}

type Read = Omit<AlertJob, 'title'> | 'unresolved' | null;

/** A posting's public address, rebuilt from its parts. */
export const postingUrl = (r: AtsJobRef): string =>
  `${boardPublicUrl(r.ats, r.boardSlug, r.region)}/${r.ats === 'greenhouse' ? 'jobs/' : ''}${r.atsJobId}`;

export function readJobLink(raw: string): Read {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
  const ref = parseAtsJobUrl(raw);
  if (ref) return { key: discovery.jobKey(ref), url: postingUrl(ref), ref };
  const site = /^(?:[a-z0-9-]+\.)*(linkedin|indeed)\.com$/.exec(u.hostname.toLowerCase())?.[1];
  if (site === 'linkedin') {
    const id =
      /^\/(?:comm\/)?jobs\/view\/(?:[^/]*-)?(\d{1,20})\/?$/.exec(u.pathname)?.[1] ??
      (/^\/(?:comm\/)?jobs\/(?:search|collections)/.test(u.pathname)
        ? u.searchParams.get('currentJobId')
        : null);
    if (id && /^\d{1,20}$/.test(id))
      return { key: `linkedin:${id}`, url: `https://www.linkedin.com/jobs/view/${id}`, ref: null };
    return /^\/(?:comm\/)?jobs\/view\//.test(u.pathname) ? 'unresolved' : null;
  }
  if (site === 'indeed') {
    const id = (u.searchParams.get('jk') ?? u.searchParams.get('vjk'))?.toLowerCase();
    if (id && /^[a-f0-9]{16}$/.test(id))
      return { key: `indeed:${id}`, url: `https://www.indeed.com/viewjob?jk=${id}`, ref: null };
    return /^\/(?:viewjob|rc\/clk|pagead\/clk)/.test(u.pathname) ? 'unresolved' : null;
  }
  return null;
}

/** One message. Transfer encodings are decoded only where the message declares them. */
export async function parseAlert(raw: Uint8Array): Promise<Alert> {
  const mail = await PostalMime.parse(raw);
  const jobs = new Map<string, AlertJob>();
  const open = new Set<string>();
  const take = (href: string, title: string | null) => {
    const r = readJobLink(href);
    if (r === 'unresolved') open.add(href);
    else if (r) jobs.set(r.key, { ...r, title: jobs.get(r.key)?.title ?? title });
  };
  const anchors = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]{0,5000}?)<\/a>/gi;
  for (const m of (mail.html ?? '').matchAll(anchors)) {
    const words = htmlToText(m[3]!).replace(/\s+/g, ' ').slice(0, 160).trim();
    take(decodeEntities(m[1] ?? m[2]!).trim(), words || null);
  }
  for (const m of (mail.text ?? '').matchAll(/https?:\/\/[^\s"'<>()[\]]+/gi))
    take(m[0].replace(/[.,;:!?]+$/, ''), null);
  return { jobs: [...jobs.values()], unresolved: open.size };
}

export interface AlertMessage extends Alert {
  /** Digest of the message, so the same one is recognized wherever the folder puts it. */
  digest: string;
}
export interface AlertFolder {
  /** `missing` is a delivery that is not set up or stopped. It is never an empty result. */
  status: 'ok' | 'partial' | 'missing';
  messages: AlertMessage[];
  unreadable: number;
  /** When the newest message arrived, to tell a quiet day from a stalled sync. */
  newest: string | null;
}

/**
 * Reads one configured folder: plain files, or a synchronized Maildir's `new` and `cur`. Follows no
 * link and goes no deeper.
 */
export async function readAlertFolder(folder: string): Promise<AlertFolder> {
  const realDir = (p: string) => {
    try {
      return lstatSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  if (!realDir(folder)) return { status: 'missing', messages: [], unreadable: 0, newest: null };
  const dirs = [folder, join(folder, 'new'), join(folder, 'cur')].filter(realDir);
  const seen = new Map<string, AlertMessage>();
  let unreadable = 0;
  let newest = 0;
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isDirectory()) continue;
      let file;
      try {
        // Refuses a link even when it replaced the file after the listing.
        file = await open(join(dir, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW);
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_MESSAGE_BYTES) throw new Error('refused');
        const raw = await file.readFile();
        if (raw.length > MAX_MESSAGE_BYTES) throw new Error('refused');
        const digest = createHash('sha256').update(raw).digest('hex');
        if (!seen.has(digest)) seen.set(digest, { digest, ...(await parseAlert(raw)) });
        newest = Math.max(newest, info.mtimeMs);
      } catch {
        unreadable++;
      } finally {
        await file?.close();
      }
    }
  }
  return {
    status: unreadable ? 'partial' : 'ok',
    messages: [...seen.values()],
    unreadable,
    newest: newest ? new Date(newest).toISOString() : null,
  };
}
