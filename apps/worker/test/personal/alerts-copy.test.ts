import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MAX_MESSAGE_BYTES, readAlertFolder } from '../../src/discovery/alerts';
import { copyAlerts } from '../../src/personal/alerts-copy';

let dir: string;
let mail: string;
let copy: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'woma-alerts-'));
  [mail, copy] = [join(dir, 'mail'), join(dir, 'copy')];
  for (const d of ['new', 'cur', 'tmp']) mkdirSync(join(mail, d), { recursive: true, mode: 0o700 });
  mkdirSync(copy);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const put = (at: string, text = at) =>
  writeFileSync(join(mail, at), `Subject: x\r\n\r\n${text}`, { mode: 0o600 });
const mode = (at: string) => statSync(join(copy, at)).mode & 0o777;

it('copies messages for the group and for nobody else, with their time', () => {
  put('new/a');
  put('b');
  put('tmp/half');
  put('new/.hidden');
  utimesSync(join(mail, 'new/a'), 1_700_000_000, 1_700_000_000);
  copyAlerts(mail, copy);
  expect(readdirSync(copy).sort()).toEqual(['b', 'cur', 'new']);
  expect(readdirSync(join(copy, 'new'))).toEqual(['a']);
  expect([mode('new/a'), mode('b'), mode('new') & 0o007]).toEqual([0o640, 0o640, 0]);
  expect(statSync(join(copy, 'new/a')).mtimeMs).toBe(1_700_000_000_000);
});
it('follows what the mail program does, and copies nothing twice', () => {
  put('new/a');
  copyAlerts(mail, copy);
  const first = statSync(join(copy, 'new/a')).ino;
  copyAlerts(mail, copy);
  expect(statSync(join(copy, 'new/a')).ino).toBe(first);
  renameSync(join(mail, 'new/a'), join(mail, 'cur/a:2,S'));
  copyAlerts(mail, copy);
  expect([readdirSync(join(copy, 'new')), readdirSync(join(copy, 'cur'))]).toEqual([[], ['a:2,S']]);
  put('cur/a:2,S', 'other text');
  copyAlerts(mail, copy);
  expect(readFileSync(join(copy, 'cur/a:2,S'), 'utf8')).toContain('other text');
  rmSync(join(mail, 'cur'), { recursive: true });
  copyAlerts(mail, copy);
  expect(existsSync(join(copy, 'cur'))).toBe(false);
});
it('gives away nothing that a link points to, and discovery counts what could not be copied', async () => {
  writeFileSync(join(dir, 'elsewhere'), 'private');
  symlinkSync(join(dir, 'elsewhere'), join(mail, 'new/link'));
  writeFileSync(join(mail, 'new/big'), Buffer.alloc(MAX_MESSAGE_BYTES + 1), { mode: 0o600 });
  put('new/closed');
  chmodSync(join(mail, 'new/closed'), 0);
  put('new/a');
  copyAlerts(mail, copy);
  copyAlerts(mail, copy);
  for (const n of ['link', 'big', 'closed'])
    expect([n, statSync(join(copy, 'new', n)).size, mode(`new/${n}`)]).toEqual([n, 0, 0]);
  expect(await readAlertFolder(copy)).toMatchObject({ status: 'partial', unreadable: 3 });
  chmodSync(join(mail, 'new/closed'), 0o600);
  copyAlerts(mail, copy);
  expect(await readAlertFolder(copy)).toMatchObject({ unreadable: 2 });
});
it('says so when the folder is not there, and keeps the last copy', () => {
  put('new/a');
  copyAlerts(mail, copy);
  rmSync(mail, { recursive: true });
  expect(() => copyAlerts(mail, copy)).toThrow();
  expect(readdirSync(join(copy, 'new'))).toEqual(['a']);
});
