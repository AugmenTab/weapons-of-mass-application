import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

export function alerts(raw: string) {
  const jobs = new Map<string, string>();
  const parts = [raw];
  for (const match of raw.matchAll(
    /^Content-Transfer-Encoding:\s*base64[^\n]*\n(?:[^\n]+\n)*?\r?\n([A-Za-z0-9+/=\r\n]+)/gim,
  )) {
    parts.push(Buffer.from(match[1]!, 'base64').toString('utf8'));
  }
  for (const data of parts) {
    const text = data
      .replace(/=\r?\n/g, '')
      .replace(/=3D/gi, '=')
      .replace(/&amp;|&#38;/gi, '&');
    for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/gi)) {
      let u: URL;
      try {
        u = new URL(match[0]);
      } catch {
        continue;
      }
      if (u.username || u.password || u.port) continue;
      if (/^(www\.)?linkedin\.com$/.test(u.hostname)) {
        const id =
          u.pathname.match(/^\/(?:comm\/)?jobs\/view\/(?:[^/]+-)?(\d+)\/?$/)?.[1] ??
          (u.pathname.startsWith('/jobs/search') ? u.searchParams.get('currentJobId') : null);
        if (id && /^\d{1,20}$/.test(id))
          jobs.set('linkedin:' + id, 'https://www.linkedin.com/jobs/view/' + id);
      }
      if (/^(www\.|click\.|email\.)?indeed\.com$/.test(u.hostname)) {
        const id = u.searchParams.get('jk') ?? u.searchParams.get('vjk');
        if (id && /^[a-f0-9]{16}$/i.test(id))
          jobs.set(
            'indeed:' + id.toLowerCase(),
            'https://www.indeed.com/viewjob?jk=' + id.toLowerCase(),
          );
      }
    }
  }
  return jobs;
}

// Only read the selected directory, including Maildir's cur/new. Never dereference mail links.
export function inbox(folder: string) {
  const found = new Map<string, string>();
  let unreadable = 0,
    unresolved = 0;
  function read(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && dir === folder && ['new', 'cur'].includes(entry.name)) {
        read(path);
        continue;
      }
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      try {
        if (lstatSync(path).size > 4_000_000) {
          unreadable++;
          continue;
        }
        const hits = alerts(readFileSync(path, 'utf8'));
        if (!hits.size) unresolved++;
        for (const [key, url] of hits) found.set(key, url);
      } catch {
        unreadable++;
      }
    }
  }
  read(folder);
  return { links: [...found].map(([id, url]) => ({ id, url })), unreadable, unresolved };
}
