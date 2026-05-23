/**
 * Legacy standard-security-handler algorithms for PDF 1.7 / ISO 32000-1:2008
 * §7.6.3. Covers revisions R=2 (RC4 40-bit), R=3 (RC4 128-bit), and R=4
 * (AES-128 or RC4-128 via crypt filter). PDF 2.0 deprecated all of these
 * in favour of R=6 (AES-256), but real-world PDF 1.7 files still use them
 * heavily — without this module we can't round-trip a legacy-encrypted
 * file without forcing it up to AES-256 (which old viewers can't read).
 *
 * Algorithm map (all references to ISO 32000-1:2008 §7.6.3):
 *   - Algorithm 1 — encrypt a string/stream (per-object key derivation)
 *   - Algorithm 2 — compute the file encryption key from password+/ID
 *   - Algorithm 3 — compute /O (owner-key) from owner+user passwords
 *   - Algorithm 4 — compute /U for R=2 (RC4)
 *   - Algorithm 5 — compute /U for R=3,4 (MD5 + RC4 iterations)
 *
 * Why this lives separately from r6-algorithms.ts
 *   R6 introduced an entirely different key-derivation tree (Algorithm 2.B
 *   chained SHA-256/384/512). The R<=4 algorithms are a much simpler MD5
 *   + RC4 lineage that's quicker to read in isolation.
 */

// Lazy crypto — see r6-algorithms.ts. Vite externalises 'crypto' in the
// renderer bundle; touching its properties at module-eval time crashes
// before any function runs. Only call sites need the real module.
let _crypto: typeof import('crypto') | null = null;
function c(): typeof import('crypto') {
  if (_crypto) return _crypto;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  _crypto = require('crypto') as typeof import('crypto');
  return _crypto;
}

/**
 * Padding string per §7.6.3.3 — used to pad user/owner passwords up to
 * 32 bytes before hashing. This is the literal byte sequence emitted by
 * Adobe's reference implementation; do not change.
 *
 * Stored as Uint8Array at module top so the module evaluates in the
 * renderer bundle (Buffer is a Node-only global Vite doesn't polyfill).
 * `getPasswordPad()` lazily builds the Buffer-typed view used at call
 * sites — only invoked from main-process code paths.
 */
const PASSWORD_PAD_BYTES: Uint8Array = new Uint8Array([
  0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41,
  0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
  0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80,
  0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
]);
let _passwordPad: Buffer | null = null;
function getPasswordPad(): Buffer {
  if (!_passwordPad) _passwordPad = Buffer.from(PASSWORD_PAD_BYTES);
  return _passwordPad;
}
export const PASSWORD_PAD = { get bytes() { return getPasswordPad(); } };

/** Pad a password to exactly 32 bytes per Algorithm 2 step (a). */
export function padPassword(password: string): Buffer {
  const raw = Buffer.from(password, 'latin1');
  if (raw.length >= 32) return raw.subarray(0, 32);
  return Buffer.concat([raw, getPasswordPad().subarray(0, 32 - raw.length)]);
}

/**
 * Algorithm 2 (§7.6.3.3) — derive the file encryption key from the user
 * password, /O entry, /P, /ID[0], and (for R≥4) /EncryptMetadata flag.
 *
 *   keyBitLength: 40 for V=1, 128 for V=2 / V=4.
 *   R: revision (2/3/4).
 */
export function algorithm2(args: {
  userPassword: string;
  O: Buffer;
  P: number;
  id0: Buffer;
  R: 2 | 3 | 4;
  keyBitLength: 40 | 128;
  encryptMetadata: boolean;
}): Buffer {
  const padded = padPassword(args.userPassword);
  const md = c().createHash('md5');
  // Step (a): pad password.
  md.update(padded);
  // Step (b): /O.
  md.update(args.O.subarray(0, 32));
  // Step (c): /P as little-endian 32-bit signed.
  const pBuf = Buffer.alloc(4);
  pBuf.writeInt32LE(args.P, 0);
  md.update(pBuf);
  // Step (d): /ID[0].
  md.update(args.id0);
  // Step (e): R≥4 + /EncryptMetadata=false → append 0xFFFFFFFF.
  if (args.R >= 4 && !args.encryptMetadata) {
    md.update(Buffer.from([0xff, 0xff, 0xff, 0xff]));
  }
  let hash = md.digest();
  // Step (f): R≥3 — repeat MD5 50 times on the truncated hash.
  if (args.R >= 3) {
    const n = args.keyBitLength / 8;
    for (let i = 0; i < 50; i++) {
      hash = c().createHash('md5').update(hash.subarray(0, n)).digest();
    }
    return hash.subarray(0, n);
  }
  return hash.subarray(0, 5); // R=2 → 5 bytes (40 bits)
}

/**
 * Algorithm 3 (§7.6.3.3) — compute /O from owner + user passwords.
 *
 * If ownerPassword is empty, userPassword is used (per §7.6.3.4 step (a)).
 */
export function algorithm3(args: {
  ownerPassword: string;
  userPassword: string;
  R: 2 | 3 | 4;
  keyBitLength: 40 | 128;
}): Buffer {
  const ownerPad = padPassword(args.ownerPassword || args.userPassword);
  let hash = c().createHash('md5').update(ownerPad).digest();
  if (args.R >= 3) {
    for (let i = 0; i < 50; i++) {
      hash = c().createHash('md5').update(hash).digest();
    }
  }
  const n = args.keyBitLength / 8;
  const oKey = hash.subarray(0, n);

  const userPad = padPassword(args.userPassword);
  let O = rc4(oKey, userPad);
  if (args.R >= 3) {
    // 19 more iterations with key XORed with iteration index byte.
    for (let i = 1; i <= 19; i++) {
      const iterKey = Buffer.alloc(n);
      for (let j = 0; j < n; j++) iterKey[j] = oKey[j] ^ i;
      O = rc4(iterKey, O);
    }
  }
  return O;
}

/**
 * Algorithm 4 (§7.6.3.4) — compute /U for R=2.
 * Encrypt the predefined padding with the file encryption key.
 */
export function algorithm4(fileKey: Buffer): Buffer {
  return rc4(fileKey, getPasswordPad());
}

/**
 * Algorithm 5 (§7.6.3.4) — compute /U for R=3 or R=4.
 * MD5 of (padding || /ID[0]) → RC4 with fileKey → 19 RC4 iterations
 * with progressively-XORed key. Returns 32 bytes (left-padded to that
 * length with arbitrary bytes per spec).
 */
export function algorithm5(fileKey: Buffer, id0: Buffer): Buffer {
  const md = c().createHash('md5');
  md.update(getPasswordPad());
  md.update(id0);
  let hash: Buffer = md.digest();
  hash = rc4(fileKey, hash);
  const n = fileKey.length;
  for (let i = 1; i <= 19; i++) {
    const iterKey = Buffer.alloc(n);
    for (let j = 0; j < n; j++) iterKey[j] = fileKey[j] ^ i;
    hash = rc4(iterKey, hash);
  }
  // Pad to 32 bytes with arbitrary bytes (spec says any value — Acrobat uses
  // a second copy of the same 16-byte hash).
  return Buffer.concat([hash, hash]).subarray(0, 32);
}

/**
 * Algorithm 7 (§7.6.3.4) — authenticate with the owner password (R<=4).
 *
 * Steps: (a) compute a key from the supplied password using Algorithm 3
 * steps (a)-(d) — MD5 the padded password 50 times for R>=3; (b) decrypt
 * /O with RC4 using that key (20 iterations for R>=3, XORed with counter);
 * (c) use the decrypted value as the user password input to Algorithm 2
 * to recover the file encryption key.
 *
 * Returns the file key if authentication succeeds, or null on failure.
 */
export function algorithm7(args: {
  ownerPassword: string;
  O: Buffer;
  P: number;
  id0: Buffer;
  U: Buffer;
  R: 2 | 3 | 4;
  keyBitLength: 40 | 128;
  encryptMetadata: boolean;
}): Buffer | null {
  // (a) Compute key from owner password (Algorithm 3 steps a-d)
  const padded = padPassword(args.ownerPassword);
  let hash = c().createHash('md5').update(padded).digest();
  if (args.R >= 3) {
    for (let i = 0; i < 50; i++) {
      hash = c().createHash('md5').update(hash).digest();
    }
  }
  const n = args.keyBitLength / 8;
  const oKey = hash.subarray(0, n);

  // (b) Decrypt /O using RC4 (20 iterations for R>=3)
  let decrypted = rc4(oKey, args.O);
  if (args.R >= 3) {
    for (let i = 1; i <= 19; i++) {
      const iterKey = Buffer.alloc(n);
      for (let j = 0; j < n; j++) iterKey[j] = oKey[j] ^ i;
      decrypted = rc4(iterKey, decrypted);
    }
  }

  // (c) Use decrypted value as the user password in Algorithm 2
  // The decrypted /O contains the padded user password bytes.
  // Convert back to a string: truncate at first zero byte if any,
  // then interpret as PDFDocEncoding (latin1 subset).
  let userPw = '';
  for (let i = 0; i < decrypted.length; i++) {
    if (decrypted[i] === 0) break;
    userPw += String.fromCharCode(decrypted[i]);
  }

  const fileKey = algorithm2({
    userPassword: userPw,
    O: args.O,
    P: args.P,
    id0: args.id0,
    R: args.R,
    keyBitLength: args.keyBitLength,
    encryptMetadata: args.encryptMetadata,
  });

  // Validate the file key against /U (same as Algorithm 6)
  const recomputed = args.R === 2 ? algorithm4(fileKey) : algorithm5(fileKey, args.id0);
  if (recomputed.subarray(0, 16).equals(args.U.subarray(0, 16))) {
    return fileKey;
  }
  return null;
}

/**
 * Algorithm 1 (§7.6.3.5) — derive a per-object encryption key by hashing
 * fileKey || objNum(3LE) || gen(2LE) || (AES-only) "sAlT". Then truncate
 * to min(keyLen + 5, 16) bytes.
 *
 * For AES-128 encryption the per-object key is used with a 16-byte random
 * IV prepended to ciphertext + PKCS#5 padding.
 */
export function deriveObjectKey(args: {
  fileKey: Buffer;
  objNum: number;
  gen: number;
  cipher: 'rc4' | 'aes';
}): Buffer {
  const md = c().createHash('md5');
  md.update(args.fileKey);
  // 3-byte little-endian object number.
  md.update(Buffer.from([args.objNum & 0xff, (args.objNum >> 8) & 0xff, (args.objNum >> 16) & 0xff]));
  // 2-byte little-endian generation.
  md.update(Buffer.from([args.gen & 0xff, (args.gen >> 8) & 0xff]));
  if (args.cipher === 'aes') {
    md.update(Buffer.from('sAlT', 'latin1'));
  }
  const keyLen = Math.min(args.fileKey.length + 5, 16);
  return md.digest().subarray(0, keyLen);
}

/**
 * Encrypt a string or stream under R<=4 conventions:
 *   - cipher='rc4': RC4 with the per-object key (no IV / no padding).
 *   - cipher='aes': AES-128-CBC, 16-byte random IV prepended, PKCS#5.
 */
export function encryptStreamOrStringLegacy(
  plain: Buffer,
  fileKey: Buffer,
  objNum: number,
  gen: number,
  cipher: 'rc4' | 'aes',
): Buffer {
  const key = deriveObjectKey({ fileKey, objNum, gen, cipher });
  if (cipher === 'rc4') return rc4(key, plain);
  // AES-128-CBC
  const iv = c().randomBytes(16);
  const aes = c().createCipheriv('aes-128-cbc', key, iv);
  aes.setAutoPadding(true);
  return Buffer.concat([iv, aes.update(plain), aes.final()]);
}

/**
 * Pure-JS RC4. Node's `createCipheriv('rc4-40' | 'rc4')` is unavailable on
 * recent OpenSSL builds (RC4 is disabled by default in OpenSSL 3.x). We
 * keep RC4 in-process so legacy file generation still works on hosts that
 * have stripped RC4 from their crypto provider.
 *
 * The implementation is the classic ARC4: a 256-byte permutation S
 * keyed via KSA, then PRGA xors a keystream byte against each plaintext
 * byte. Operates in-place on a fresh output buffer.
 */
export function rc4(key: Buffer, data: Buffer): Buffer {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 0xff;
    [S[i], S[j]] = [S[j], S[i]];
  }
  let i2 = 0; let j2 = 0;
  const out = Buffer.alloc(data.length);
  for (let n = 0; n < data.length; n++) {
    i2 = (i2 + 1) & 0xff;
    j2 = (j2 + S[i2]) & 0xff;
    [S[i2], S[j2]] = [S[j2], S[i2]];
    out[n] = data[n] ^ S[(S[i2] + S[j2]) & 0xff];
  }
  return out;
}
