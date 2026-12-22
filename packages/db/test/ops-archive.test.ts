import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ArchiveCipherError, decryptArchive, encryptArchive } from '../src/vault/archive';

const dir = mkdtempSync(join(tmpdir(), 'woma-archive-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('backup archive cipher (00-F)', () => {
  const key = randomBytes(32);
  const plain = join(dir, 'plain.bin');
  const enc = join(dir, 'plain.wbk');
  writeFileSync(plain, randomBytes(200_000));

  it('round-trips and never contains the plaintext', async () => {
    await encryptArchive(plain, enc, key);
    const out = join(dir, 'out.bin');
    await decryptArchive(enc, out, key);
    expect(readFileSync(out).equals(readFileSync(plain))).toBe(true);
    expect(readFileSync(enc).includes(readFileSync(plain).subarray(0, 64))).toBe(false);
  });

  it.each([
    ['a different key', 'wrong_key', (b: Buffer) => b, randomBytes(32)],
    ['a flipped ciphertext byte', 'damaged', (b: Buffer) => ((b[5000]! ^= 1), b), key],
    ['a flipped header byte (authenticated)', 'damaged', (b: Buffer) => ((b[20]! ^= 1), b), key],
    ['a truncated tag', 'damaged', (b: Buffer) => b.subarray(0, b.length - 3), key],
    ['a foreign file', 'format', () => Buffer.from('plain text, not an archive at all'), key],
  ] as const)('refuses %s and leaves no plaintext behind', async (_n, kind, mutate, useKey) => {
    const bad = join(dir, `bad-${kind}.wbk`);
    writeFileSync(bad, mutate(Buffer.from(readFileSync(enc))));
    const out = join(dir, `bad-${kind}.out`);
    const err = await decryptArchive(bad, out, useKey).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArchiveCipherError);
    expect((err as ArchiveCipherError).kind).toBe(kind);
    expect(() => readFileSync(out)).toThrow();
  });
});
