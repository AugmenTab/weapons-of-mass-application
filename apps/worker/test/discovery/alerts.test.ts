import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_MESSAGE_BYTES,
  parseAlert,
  readAlertFolder,
  readJobLink,
} from '../../src/discovery/alerts';

const LI = 'https://www.linkedin.com/comm/jobs/view/1234/?trackingId=SECRET&midToken=SECRET';
const IN = 'https://www.indeed.com/viewjob?jk=a204bb4aacc24d63&tk=SECRET';
const mail = (body: string, type = 'text/plain; charset=utf-8', encoding = '7bit') =>
  Buffer.from(
    `From: alerts@example.org\r\nSubject: Jobs\r\nMIME-Version: 1.0\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${body}`,
  );
const keys = async (raw: Buffer) => (await parseAlert(raw)).jobs.map((j) => j.key);
const both = ['linkedin:1234', 'indeed:a204bb4aacc24d63'];

describe('one alert', () => {
  it('rebuilds each address from its number, without tracking', async () => {
    const r = await parseAlert(mail(`${LI} ${IN}`));
    expect(r.jobs.map((j) => j.url)).toEqual([
      'https://www.linkedin.com/jobs/view/1234',
      'https://www.indeed.com/viewjob?jk=a204bb4aacc24d63',
    ]);
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });
  it('decodes what is declared and nothing else', async () => {
    const wrapped = `${LI.replaceAll('=', '=3D').replace('jobs', 'jo=\r\nbs')} ${IN.replaceAll('=', '=3D')}`;
    expect(await keys(mail(wrapped, 'text/plain', 'quoted-printable'))).toEqual(both);
    const b64 = Buffer.from(`${LI} ${IN}`).toString('base64');
    expect(await keys(mail(b64, 'text/plain', 'base64'))).toEqual(both);
    // An ordinary key that begins with 3d is not a leftover of an encoding.
    expect(await keys(mail('https://www.indeed.com/viewjob?jk=3d1234567890abcd'))).toEqual([
      'indeed:3d1234567890abcd',
    ]);
  });
  it('reads both alternatives of a multipart message once, and keeps the words of a link', async () => {
    const part = (type: string, enc: string, body: string) =>
      `--b1\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: ${enc}\r\n\r\n${body}\r\n`;
    const html = `<a href="${LI.replaceAll('&', '&amp;')}"><b>Tools</b> Engineer</a> <a href='${IN}'>Second</a>`;
    const r = await parseAlert(
      mail(
        `${part('text/plain', '7bit', LI)}${part('text/html', 'base64', Buffer.from(html).toString('base64'))}--b1--\r\n`,
        'multipart/alternative; boundary="b1"',
      ),
    );
    expect(r.jobs.map((j) => [j.key, j.title])).toEqual([
      ['linkedin:1234', 'Tools Engineer'],
      ['indeed:a204bb4aacc24d63', 'Second'],
    ]);
  });
  it('keeps the resolved job beside one that names no number', async () => {
    const r = await parseAlert(mail(`${IN} https://www.indeed.com/rc/clk?tracker=opaque`));
    expect([r.jobs.length, r.unresolved]).toEqual([1, 1]);
  });
  it.each([
    'https://www.linkedin.com.evil.example/jobs/view/432',
    'https://notlinkedin.com/jobs/view/432',
    'https://user:pass@www.linkedin.com/jobs/view/432',
    'https://www.linkedin.com:8443/jobs/view/432',
    'https://www.linkedin.com/in/somebody',
    'javascript:alert(1)',
  ])('ignores %s', (url) => {
    expect(readJobLink(url)).toBeNull();
  });
});

describe('the configured folder', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'woma-alerts-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a Maildir, and knows a message that moved from new to cur', async () => {
    for (const d of ['new', 'cur', 'tmp']) mkdirSync(join(dir, d));
    writeFileSync(join(dir, 'new', '1.host'), mail(LI));
    writeFileSync(join(dir, 'cur', '1.host:2,S'), mail(LI));
    writeFileSync(join(dir, 'tmp', '2.host'), mail(IN));
    const r = await readAlertFolder(dir);
    expect(r).toMatchObject({ status: 'ok', unreadable: 0 });
    expect(r.messages.map((m) => m.jobs.map((j) => j.key))).toEqual([['linkedin:1234']]);
    expect(r.newest).not.toBeNull();
  });
  it('refuses links and oversized files, and keeps the rest', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'woma-outside-'));
    try {
      writeFileSync(join(outside, 'mail'), mail(IN));
      symlinkSync(join(outside, 'mail'), join(dir, 'linked'));
      symlinkSync(outside, join(dir, 'cur'));
      writeFileSync(join(dir, 'big'), Buffer.alloc(MAX_MESSAGE_BYTES + 1, 32));
      writeFileSync(join(dir, 'good'), mail(LI));
      const r = await readAlertFolder(dir);
      expect(r.status).toBe('partial');
      expect(r.messages.flatMap((m) => m.jobs.map((j) => j.key))).toEqual(['linkedin:1234']);
      symlinkSync(outside, join(dir, 'folder'));
      expect((await readAlertFolder(join(dir, 'folder'))).status).toBe('missing');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it('a folder that is not there is not a quiet day', async () => {
    expect(await readAlertFolder(join(dir, 'none'))).toMatchObject({ status: 'missing' });
    expect(await readAlertFolder(dir)).toMatchObject({ status: 'ok', messages: [], newest: null });
  });
});
