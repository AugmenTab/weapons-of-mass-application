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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_MESSAGE_BYTES, readAlertFolder } from '../../src/discovery/alerts';
import {
  copyAlerts,
  FRESH_MS,
  lookOnce,
  readCopiedAlerts,
  stopSeen,
  withdraw,
} from '../../src/personal/alerts-copy';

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
it('notices another text of the same size and date, and one that was closed again', async () => {
  const when = 1_700_000_000;
  put('new/a', 'first');
  put('new/b', 'other');
  for (const n of ['a', 'b']) utimesSync(join(mail, 'new', n), when, when);
  copyAlerts(mail, copy);
  writeFileSync(join(mail, 'new/a'), 'Subject: x\r\n\r\nother');
  utimesSync(join(mail, 'new/a'), when, when);
  copyAlerts(mail, copy);
  expect(readFileSync(join(copy, 'new/a'), 'utf8')).toContain('other');
  chmodSync(join(mail, 'new/b'), 0);
  copyAlerts(mail, copy);
  expect([statSync(join(copy, 'new/b')).size, mode('new/b')]).toEqual([0, 0]);
  expect(await readAlertFolder(copy)).toMatchObject({ status: 'partial', unreadable: 1 });
});
it('counts a part of the folder that is closed, and fails when all of it is', () => {
  put('new/a');
  put('cur/b');
  copyAlerts(mail, copy);
  chmodSync(join(mail, 'cur'), 0);
  expect(copyAlerts(mail, copy)).toBe(1);
  expect(readdirSync(copy)).toEqual(['new']);
  chmodSync(join(mail, 'cur'), 0o700);
  // It can be listed, but nothing in it can be looked at.
  chmodSync(mail, 0o600);
  expect(() => copyAlerts(mail, copy)).toThrow();
  chmodSync(mail, 0o700);
});

describe('stop', () => {
  it('is asked before each message is read, and again before its copy appears', async () => {
    put('new/a');
    put('new/b');
    // For every time it is asked: on from then on. Nothing more appears after it.
    for (let n = 1; ; n++) {
      rmSync(copy, { recursive: true });
      mkdirSync(copy);
      let asked = 0;
      let shown: string[] | null = null;
      const all = () => (existsSync(join(copy, 'new')) ? readdirSync(join(copy, 'new')) : []);
      const said = lookOnce(mail, copy, () => {
        if (++asked < n) return false;
        shown = all().filter((f) => !f.startsWith('.'));
        return true;
      });
      if (shown === null) {
        expect(asked).toBeGreaterThanOrEqual(6);
        expect(said).toContain('job alerts is read');
        break;
      }
      expect([n, said, all()]).toEqual([n, 'stop is on, so no mail is read', shown]);
      expect(
        await readCopiedAlerts(
          copy,
          () => undefined,
          async () => undefined,
        ),
      ).toMatchObject({
        messages: [],
      });
    }
  });
  it('counts as on when it cannot be seen', () => {
    const at = join(dir, 'run');
    mkdirSync(at);
    expect(stopSeen(join(at, 'STOP'))).toBe(false);
    writeFileSync(join(at, 'STOP'), '');
    expect(stopSeen(join(at, 'STOP'))).toBe(true);
    rmSync(join(at, 'STOP'));
    chmodSync(at, 0);
    expect(stopSeen(join(at, 'STOP'))).toBe(true);
    chmodSync(at, 0o700);
  });
});

describe('what discovery takes for the mailbox', () => {
  const never = () => false;
  let slept: number;
  const reads = (during: () => void = () => undefined) => {
    slept = 0;
    return readCopiedAlerts(copy, during, async (ms) => void (slept += ms));
  };
  const aged = (ms: number) => {
    const f = join(copy, '.state');
    const s = JSON.parse(readFileSync(f, 'utf8')) as { at: number };
    writeFileSync(f, JSON.stringify({ ...s, at: Date.now() - ms }));
  };
  it('is a copy that is new and went well', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    expect(await reads()).toMatchObject({ status: 'ok', messages: [{}] });
    expect(slept).toBe(0);
    aged(FRESH_MS - 5_000);
    expect(await reads()).toMatchObject({ status: 'ok' });
  });
  it('is not an old copy, and not one from a time to come', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    for (const by of [FRESH_MS, -FRESH_MS - 5_000]) {
      aged(by);
      expect(await reads()).toMatchObject({ status: 'failed', messages: [], newest: null });
      expect(slept).toBe(15_000);
    }
  });
  it('is not a folder that nobody copies into, or whose record is broken', async () => {
    expect(await reads()).toMatchObject({ status: 'missing' });
    writeFileSync(join(copy, '.state'), '{');
    expect(await reads()).toMatchObject({ status: 'failed' });
  });
  it('fails with the mail folder and comes back with it', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    chmodSync(mail, 0);
    expect(lookOnce(mail, copy, never)).toContain('cannot be read (EACCES)');
    expect(readdirSync(copy)).toEqual(['.state']);
    expect(await reads()).toMatchObject({ status: 'failed', messages: [] });
    chmodSync(mail, 0o700);
    lookOnce(mail, copy, never);
    expect(await reads()).toMatchObject({ status: 'ok', messages: [{}] });
  });
  it('fails when that happens while it is read, and says so of a part', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    const gone = () => {
      renameSync(mail, `${mail}-gone`);
      lookOnce(mail, copy, never);
    };
    let once = false;
    expect(
      await reads(() => {
        if (!once) gone();
        once = true;
      }),
    ).toMatchObject({ status: 'failed', messages: [] });
    renameSync(`${mail}-gone`, mail);
    chmodSync(join(mail, 'cur'), 0);
    lookOnce(mail, copy, never);
    expect(await reads()).toMatchObject({ status: 'partial', closed: 1, messages: [{}] });
    chmodSync(join(mail, 'cur'), 0o700);
  });
  const subjects = (r: Awaited<ReturnType<typeof reads>>) => [r.status, r.messages.length];
  /** Two new messages instead of the old one, which is in a copy that is whole and new. */
  const replaced = () => {
    for (const n of ['a', 'b']) rmSync(join(mail, 'new', n), { force: true });
    put('new/old');
    lookOnce(mail, copy, never);
    rmSync(join(mail, 'new/old'));
    put('new/a');
    put('new/b');
  };
  it('is not half of a new copy, wherever stop came in between', async () => {
    let between = 0;
    for (let n = 1; ; n++) {
      rmSync(copy, { recursive: true });
      mkdirSync(copy);
      replaced();
      let asked = 0;
      const said = lookOnce(mail, copy, () => ++asked >= n);
      const names = readdirSync(join(copy, 'new')).filter((f) => !f.startsWith('.'));
      const seen = subjects(await reads());
      if (said.includes('job alerts is read')) {
        expect(seen).toEqual(['ok', 2]);
        break;
      }
      // Either still all of the old one, or nothing.
      expect([n, names, seen]).toEqual([n, names, names[0] === 'old' ? ['ok', 1] : ['failed', 0]]);
      if (names.length === 1 && names[0] !== 'old') between++;
      lookOnce(mail, copy, never);
      expect(subjects(await reads())).toEqual(['ok', 2]);
    }
    expect(between).toBeGreaterThan(0);
  });
  it('is read again when another copy was finished meanwhile', async () => {
    put('cur/z');
    replaced();
    let once = false;
    const r = await reads(() => {
      // Only once it has begun to read the messages: asked first before that.
      if (once || !new Error().stack?.includes('readAlertFolder')) return;
      once = true;
      lookOnce(mail, copy, never);
    });
    expect(once).toBe(true);
    expect(subjects(r)).toEqual(['ok', 3]);
    expect(slept).toBe(0);
  });
  it('is nothing when that never ends', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    let n = 0;
    const r = await reads(() => {
      put('new/a', `text ${++n}`);
      lookOnce(mail, copy, never);
    });
    expect(subjects(r)).toEqual(['failed', 0]);
  });
  it('is still the same copy when nothing changed while it was read', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    let n = 0;
    expect(subjects(await reads(() => (n++, void lookOnce(mail, copy, never))))).toEqual(['ok', 1]);
    expect(n).toBe(2);
  });
  it('is nothing from an earlier copier until this one has looked', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    withdraw(copy);
    expect(subjects(await reads())).toEqual(['failed', 0]);
    lookOnce(mail, copy, never);
    expect(subjects(await reads())).toEqual(['ok', 1]);
  });
  it('gets a moment to be made again after resume', async () => {
    put('new/a');
    lookOnce(mail, copy, never);
    aged(FRESH_MS * 2);
    const r = await readCopiedAlerts(
      copy,
      () => undefined,
      async () => void lookOnce(mail, copy, never),
    );
    expect(r).toMatchObject({ status: 'ok', messages: [{}] });
  });
});
