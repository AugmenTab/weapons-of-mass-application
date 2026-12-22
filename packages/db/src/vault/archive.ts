/**
 * Backup archive encryption (AES-256-GCM, header authenticated as AAD). Lives in the vault module
 * because cipher functions are confined here (credential-vault rule 9). The key is a separate,
 * user-controlled 32-byte file; this module never stores or prints it.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  openSync,
  readSync,
  rmSync,
  statSync,
} from 'node:fs';
import { pipeline } from 'node:stream/promises';

export class ArchiveCipherError extends Error {
  constructor(
    readonly kind: 'wrong_key' | 'damaged' | 'format',
    message: string,
  ) {
    super(message);
    this.name = 'ArchiveCipherError';
  }
}

const MAGIC = Buffer.from('WOMABK01', 'ascii');
const HEADER_LEN = MAGIC.length + 8 + 12;
const TAG_LEN = 16;
const keyId = (key: Buffer) => createHash('sha256').update(key).digest().subarray(0, 8);

export async function encryptArchive(src: string, dst: string, key: Buffer): Promise<void> {
  const iv = randomBytes(12);
  const header = Buffer.concat([MAGIC, keyId(key), iv]);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  // Never truncates an existing file: the destination must be new.
  const out = createWriteStream(dst, { mode: 0o600, flags: 'wx' });
  out.write(header);
  await pipeline(createReadStream(src), cipher, out, { end: false });
  await new Promise<void>((res, rej) =>
    out.end(cipher.getAuthTag(), (e?: Error | null) => (e ? rej(e) : res())),
  );
}

/** Decrypts to `dst`; the plaintext is usable only when this resolves (the tag was verified). */
export async function decryptArchive(src: string, dst: string, key: Buffer): Promise<void> {
  const size = statSync(src).size;
  if (size < HEADER_LEN + TAG_LEN)
    throw new ArchiveCipherError('format', 'not a WoMA backup archive');
  const fd = openSync(src, 'r');
  const header = Buffer.alloc(HEADER_LEN);
  const tag = Buffer.alloc(TAG_LEN);
  try {
    readFileSyncRange(fd, header, 0);
    readFileSyncRange(fd, tag, size - TAG_LEN);
  } finally {
    closeSync(fd);
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new ArchiveCipherError('format', 'not a WoMA backup archive');
  }
  if (!timingSafeEqual(header.subarray(MAGIC.length, MAGIC.length + 8), keyId(key))) {
    throw new ArchiveCipherError('wrong_key', 'this archive was encrypted with a different key');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length + 8));
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  try {
    await pipeline(
      createReadStream(src, { start: HEADER_LEN, end: size - TAG_LEN - 1 }),
      decipher,
      createWriteStream(dst, { mode: 0o600 }),
    );
  } catch {
    rmSync(dst, { force: true });
    throw new ArchiveCipherError('damaged', 'the archive is damaged or was altered');
  }
}

function readFileSyncRange(fd: number, buf: Buffer, position: number): void {
  readSync(fd, buf, 0, buf.length, position);
}
