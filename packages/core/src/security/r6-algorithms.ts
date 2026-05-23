/**
 * Standard Security Handler Revision 6 (AES-256) algorithms per
 * ISO 32000-2:2020 §7.6.4. Implements:
 *   - Algorithm 2.B — chained SHA-256/384/512 + AES-128-CBC password→key
 *   - Algorithm 8 — Compute U + UE (user password)
 *   - Algorithm 9 — Compute O + OE (owner password)
 *   - Algorithm 10 — Compute Perms (encrypted permission block)
 *
 * These are the building blocks for native AES-256 encryption write —
 * they replace the qpdf-wasm shell-out in apps/desktop/src/main/index.ts.
 *
 * All of these run server-side (Electron main process) using Node's
 * built-in crypto module. They do not depend on any external crypto lib.
 */

// Lazy access to Node's `crypto`. This module can be evaluated in a
// browser bundle (e.g. via Vite's renderer pipeline) — Vite externalises
// 'crypto' with a Proxy that throws on every property access, so we
// MUST NOT touch any property at module-eval time. Each function calls
// `c()` which lazily resolves the real Node module on first use. The
// renderer never invokes any function in this file at runtime.
let _crypto: typeof import('crypto') | null = null;
function c(): typeof import('crypto') {
  if (_crypto) return _crypto;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  _crypto = require('crypto') as typeof import('crypto');
  return _crypto;
}

/**
 * Algorithm 2.B (§7.6.4.3.4): derive a 32-byte hash from a password and
 * optional salt + owner-key dependency. Used as a building block by
 * Algorithms 8 and 9.
 *
 * The algorithm runs at least 64 rounds. Each round:
 *   1. Build K1 by repeating (password || K || optionalUserKey) 64 times.
 *   2. Encrypt K1 with AES-128-CBC, key = K[0:16], IV = K[16:32], no padding.
 *   3. Sum the first 16 ciphertext bytes mod 3 → choose SHA-256 (0),
 *      SHA-384 (1), or SHA-512 (2).
 *   4. K = chosen-hash(E).
 *   5. If round ≥ 64 AND last byte of E ≤ round - 32, terminate.
 *
 * @param input  password || salt || (U[0:48] for owner) — initial SHA-256 input.
 * @param password  the raw password bytes (used inside the K1 repeat block).
 * @param userKey  for owner password derivations, the U[0:48] value to mix in.
 *                 For user password derivations, pass undefined.
 * @returns 32-byte derived hash.
 */
export function algorithm2B(
  input: Buffer,
  password: Buffer,
  userKey?: Buffer,
): Buffer {
  let K = c().createHash('sha256').update(input).digest();
  let round = 0;
  // The block repeated 64 times to form K1 each round.
  let E: Buffer = Buffer.alloc(0);
  while (true) {
    round++;
    const blockParts: Buffer[] = [password, K];
    if (userKey && userKey.length > 0) blockParts.push(userKey);
    const block = Buffer.concat(blockParts);
    const K1 = Buffer.alloc(block.length * 64);
    for (let i = 0; i < 64; i++) block.copy(K1, i * block.length);

    const aesKey = K.subarray(0, 16);
    const aesIv = K.subarray(16, 32);
    const cipher = c().createCipheriv('aes-128-cbc', aesKey, aesIv);
    cipher.setAutoPadding(false);
    E = Buffer.concat([cipher.update(K1), cipher.final()]);

    let sum = 0;
    for (let i = 0; i < 16; i++) sum += E[i];
    const branch = sum % 3;
    if (branch === 0) K = c().createHash('sha256').update(E).digest();
    else if (branch === 1) K = c().createHash('sha384').update(E).digest();
    else K = c().createHash('sha512').update(E).digest();

    // Termination: at least 64 rounds AND last byte of E ≤ round - 32.
    if (round >= 64 && E[E.length - 1] <= round - 32) break;
  }
  return K.subarray(0, 32);
}

/**
 * Algorithm 8 (§7.6.4.4.7): compute U + UE for the user password.
 *
 * @param fileKey  the random 32-byte file encryption key.
 * @param userPassword  the user password (UTF-8 string; SASLprep ideally).
 * @returns U (48 bytes) and UE (32 bytes).
 */
export function algorithm8(
  fileKey: Buffer,
  userPassword: string,
): { U: Buffer; UE: Buffer } {
  const passwordBytes = passwordToBytes(userPassword);
  const validationSalt = c().randomBytes(8);
  const keySalt = c().randomBytes(8);

  // U[0:32] = Algorithm 2.B(password || validationSalt, password, undefined)
  const uHash = algorithm2B(
    Buffer.concat([passwordBytes, validationSalt]),
    passwordBytes,
    undefined,
  );
  const U = Buffer.concat([uHash, validationSalt, keySalt]);

  // UE encryption key = Algorithm 2.B(password || keySalt, password, undefined)
  const ueKey = algorithm2B(
    Buffer.concat([passwordBytes, keySalt]),
    passwordBytes,
    undefined,
  );

  // UE = AES-256-CBC(fileKey, key=ueKey, iv=zero, no padding) — exactly 32 bytes.
  const cipher = c().createCipheriv('aes-256-cbc', ueKey, Buffer.alloc(16, 0));
  cipher.setAutoPadding(false);
  const UE = Buffer.concat([cipher.update(fileKey), cipher.final()]);

  return { U, UE };
}

/**
 * Algorithm 9 (§7.6.4.4.8): compute O + OE for the owner password. The
 * derivation incorporates U[0:48] so that the owner password can validate
 * even when the user password changes (it doesn't, but the spec ties them).
 *
 * @param fileKey  the file encryption key (must match Algorithm 8's input).
 * @param ownerPassword  the owner password.
 * @param U  the U value from Algorithm 8 (first 48 bytes are mixed in).
 * @returns O (48 bytes) and OE (32 bytes).
 */
export function algorithm9(
  fileKey: Buffer,
  ownerPassword: string,
  U: Buffer,
): { O: Buffer; OE: Buffer } {
  const passwordBytes = passwordToBytes(ownerPassword);
  const validationSalt = c().randomBytes(8);
  const keySalt = c().randomBytes(8);
  const u48 = U.subarray(0, 48);

  const oHash = algorithm2B(
    Buffer.concat([passwordBytes, validationSalt, u48]),
    passwordBytes,
    u48,
  );
  const O = Buffer.concat([oHash, validationSalt, keySalt]);

  const oeKey = algorithm2B(
    Buffer.concat([passwordBytes, keySalt, u48]),
    passwordBytes,
    u48,
  );

  const cipher = c().createCipheriv('aes-256-cbc', oeKey, Buffer.alloc(16, 0));
  cipher.setAutoPadding(false);
  const OE = Buffer.concat([cipher.update(fileKey), cipher.final()]);

  return { O, OE };
}

/**
 * Algorithm 10 (§7.6.4.4.9): compute the encrypted Perms block. The
 * structure is a 16-byte block:
 *   [0:4]   = P (signed int32, little-endian)
 *   [4:8]   = 0xFF padding
 *   [8]     = 'T' (0x54) or 'F' (0x46) for EncryptMetadata
 *   [9:12]  = 'a','d','b' (0x61, 0x64, 0x62) integrity marker
 *   [12:16] = random ignored bytes
 * Then encrypted with AES-256-ECB using fileKey, no padding (single block).
 *
 * Verification (§7.6.4.4.12): decrypt, check bytes 9-11 are 'a','d','b'.
 */
export function algorithm10(
  fileKey: Buffer,
  P: number,
  encryptMetadata: boolean,
): Buffer {
  const block = Buffer.alloc(16);
  block.writeInt32LE(P, 0);
  block[4] = 0xff;
  block[5] = 0xff;
  block[6] = 0xff;
  block[7] = 0xff;
  block[8] = encryptMetadata ? 0x54 : 0x46;
  block[9] = 0x61;
  block[10] = 0x64;
  block[11] = 0x62;
  c().randomBytes(4).copy(block, 12);

  // Node refuses an empty IV for AES-256-ECB; pass null explicitly.
  const cipher = c().createCipheriv('aes-256-ecb', fileKey, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

/**
 * Encrypt a single string or stream with AES-256-CBC under R6 conventions:
 *   - 16-byte random IV prepended to ciphertext.
 *   - PKCS#7 padding (1..16 bytes appended to make plain a multiple of 16).
 *   - Per ISO 32000-2 §7.6.3.4: with AES-V3 the per-string/stream key is
 *     just the file encryption key directly (no per-object derivation as
 *     in older AESV2/RC4 handlers).
 *
 * Output length = 16 + ceil((plain.length + 1) / 16) * 16.
 */
export function encryptStreamOrString(plain: Buffer, fileKey: Buffer): Buffer {
  const iv = c().randomBytes(16);
  const cipher = c().createCipheriv('aes-256-cbc', fileKey, iv);
  cipher.setAutoPadding(true);
  return Buffer.concat([iv, cipher.update(plain), cipher.final()]);
}

/**
 * Encrypt a single string or stream with AES-256-GCM under V=6/R=7
 * conventions (ISO/TS 32003:2023, /CFM = /AESV4):
 *   - 12-byte random IV (NIST SP 800-38D §8.2.1) prepended to output.
 *   - AAD = empty (per ISO/TS 32003 §6).
 *   - 16-byte auth tag appended after the ciphertext.
 *   - The per-string/stream key is the file encryption key directly.
 *
 * Output layout: IV(12) || ciphertext(N) || tag(16). Length: N + 28.
 *
 * Per ISO/TS 32003 §6.2: a single key+IV pair shall not be used to
 * encrypt more than 2^39 - 256 bytes. Each object gets its own random
 * 12-byte IV so this is enforced naturally.
 */
export function encryptStreamOrStringGCM(plain: Buffer, fileKey: Buffer): Buffer {
  const iv = c().randomBytes(12);
  const cipher = c().createCipheriv('aes-256-gcm', fileKey, iv);
  // No AAD per ISO/TS 32003.
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, encrypted, tag]);
}

/**
 * Reverse of encryptStreamOrString. Splits the input into IV (16 bytes)
 * and ciphertext, decrypts AES-256-CBC with PKCS#7 padding using the
 * file encryption key directly.
 *
 * Throws if the buffer is shorter than 32 bytes (16 IV + 16 minimum
 * ciphertext block) or if padding/key is wrong.
 */
export function decryptStreamOrString(blob: Buffer, fileKey: Buffer): Buffer {
  if (blob.length < 32) {
    throw new Error(`AESV3 ciphertext too short (${blob.length} bytes)`);
  }
  const iv = blob.subarray(0, 16);
  const ct = blob.subarray(16);
  const dec = c().createDecipheriv('aes-256-cbc', fileKey, iv);
  dec.setAutoPadding(true);
  return Buffer.concat([dec.update(ct), dec.final()]);
}

/**
 * Reverse of encryptStreamOrStringGCM. Splits the input into IV (12 bytes),
 * ciphertext, and auth tag (last 16 bytes). Verifies the tag and returns
 * the plaintext. Throws if the tag does not match (the authenticated-
 * encryption guarantee).
 */
export function decryptStreamOrStringGCM(blob: Buffer, fileKey: Buffer): Buffer {
  if (blob.length < 28) {
    throw new Error(`AESV4 ciphertext too short (${blob.length} bytes)`);
  }
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(12, blob.length - 16);
  const dec = c().createDecipheriv('aes-256-gcm', fileKey, iv);
  dec.setAuthTag(tag);
  return Buffer.concat([dec.update(ct), dec.final()]);
}

/**
 * Algorithm 2.A user-side: validate `password` against /U and recover the
 * 32-byte file encryption key by decrypting /UE with a key derived via
 * Algorithm 2.B from password + keySalt. Returns the file key on success
 * or null if the password does not validate.
 */
export function recoverFileKeyFromUserPassword(
  password: string,
  U: Buffer,
  UE: Buffer,
): Buffer | null {
  if (U.length < 48 || UE.length < 32) return null;
  const validationSalt = U.subarray(32, 40);
  const keySalt = U.subarray(40, 48);
  const passwordBytes = passwordToBytesPublic(password);
  // Validate
  const uHash = algorithm2B(
    Buffer.concat([passwordBytes, validationSalt]),
    passwordBytes,
  );
  if (!uHash.equals(U.subarray(0, 32))) return null;
  // Decrypt UE
  const ueKey = algorithm2B(
    Buffer.concat([passwordBytes, keySalt]),
    passwordBytes,
  );
  const d = c().createDecipheriv('aes-256-cbc', ueKey, Buffer.alloc(16, 0));
  d.setAutoPadding(false);
  return Buffer.concat([d.update(UE), d.final()]);
}

function passwordToBytesPublic(password: string): Buffer {
  const raw = Buffer.from(password, 'utf-8');
  return raw.length > 127 ? raw.subarray(0, 127) : raw;
}

/**
 * Algorithm 2.A owner-side: validate `password` against /O and recover the
 * 32-byte file encryption key by decrypting /OE with a key derived via
 * Algorithm 2.B from password + keySalt + U[0:48]. Returns the file key
 * on success or null if the password does not validate.
 *
 * Per ISO 32000-2 §7.6.4.4.12: try the user password first (via
 * recoverFileKeyFromUserPassword); if that fails, try the owner password.
 */
export function recoverFileKeyFromOwnerPassword(
  password: string,
  O: Buffer,
  OE: Buffer,
  U: Buffer,
): Buffer | null {
  if (O.length < 48 || OE.length < 32 || U.length < 48) return null;
  const validationSalt = O.subarray(32, 40);
  const keySalt = O.subarray(40, 48);
  const passwordBytes = passwordToBytesPublic(password);
  const u48 = U.subarray(0, 48);
  // Validate against /O
  const oHash = algorithm2B(
    Buffer.concat([passwordBytes, validationSalt, u48]),
    passwordBytes,
    u48,
  );
  if (!oHash.equals(O.subarray(0, 32))) return null;
  // Decrypt /OE
  const oeKey = algorithm2B(
    Buffer.concat([passwordBytes, keySalt, u48]),
    passwordBytes,
    u48,
  );
  const d = c().createDecipheriv('aes-256-cbc', oeKey, Buffer.alloc(16, 0));
  d.setAutoPadding(false);
  return Buffer.concat([d.update(OE), d.final()]);
}

/**
 * Convert a JS string password to bytes. Per ISO 32000-2 §7.6.4.3 the input
 * shall be SASLprepped (RFC 4013) before hashing. We accept raw UTF-8 here
 * since most clients have already normalised the input — Acrobat does the
 * same for ASCII-only passwords.
 *
 * Truncate to 127 bytes per the spec ceiling for R6.
 */
function passwordToBytes(password: string): Buffer {
  const raw = Buffer.from(password, 'utf-8');
  return raw.length > 127 ? raw.subarray(0, 127) : raw;
}
