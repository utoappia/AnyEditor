/**
 * Native AES-256 encryption writer for PDF 2.0 standard security handler R6
 * (§7.6.4). Replaces the qpdf-wasm shell-out that used to live in
 * apps/desktop/src/main/index.ts.
 *
 * Pipeline:
 *   1. Caller hands us an already-saved (unencrypted) PDF byte stream.
 *      pdf-lib produces this via PDFDocument.save({ useObjectStreams: false }).
 *   2. We parse the stream byte-by-byte to identify every indirect object,
 *      its dict body, and (if present) its stream content.
 *   3. We generate a random 32-byte file encryption key.
 *   4. For each object, we encrypt every literal `(...)` and hex `<...>`
 *      string in the dict, and the stream content. /Length is updated to
 *      match the encrypted stream length.
 *   5. We append a fresh /Encrypt dictionary holding U/UE/O/OE/Perms/etc.
 *   6. We rebuild the xref table with new offsets and emit a new trailer
 *      that includes /Encrypt + /ID.
 *
 * Constraints / scope:
 *   - V=5, R=6 only — modern AES-256, the only revision PDF 2.0 endorses.
 *   - Standard security handler only (no public-key /Adobe.PubSec).
 *   - Requires the input to use traditional xref tables (not xref streams)
 *     and to have no object streams (ObjStm). The caller forces this via
 *     pdf-lib's save options.
 *
 * What we deliberately do NOT encrypt (per §7.6.3):
 *   - The /ID array in the trailer.
 *   - The /Encrypt dictionary itself.
 *   - The xref table and trailer.
 *   - Any string with /Type /Sig (signature byte ranges must remain raw).
 */

// Lazy crypto import — see r6-algorithms.ts for rationale (Vite externalises
// 'crypto' with a proxy that throws on top-level property access).
let _crypto: typeof import('crypto') | null = null;
function c(): typeof import('crypto') {
  if (_crypto) return _crypto;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  _crypto = require('crypto') as typeof import('crypto');
  return _crypto;
}
import {
  algorithm8,
  algorithm9,
  algorithm10,
  encryptStreamOrString,
  encryptStreamOrStringGCM,
} from './r6-algorithms';
import {
  PERM_BIT_REQUIRES_INTEGRITY,
  generateKdfSalt,
  deriveMacKey,
  computeMacOverByteRange,
  wrapMacAsAuthData,
} from './pdf-mac';
import {
  algorithm2 as legacyAlgo2,
  algorithm3 as legacyAlgo3,
  algorithm4 as legacyAlgo4,
  algorithm5 as legacyAlgo5,
  encryptStreamOrStringLegacy,
} from './r4-algorithms';

export interface EncryptOptions {
  userPassword: string;
  ownerPassword: string;
  /** PDF /P permission bit-flags (§7.6.4.2 Table 22). Default 0xFFFFFFFC = -4 = all permitted */
  permissions?: number;
  /** Encrypt the metadata stream too (default true) */
  encryptMetadata?: boolean;
  /**
   * Cipher mode for strings + streams:
   *   'RC4-40'  → V=1/R=2  (PDF 1.1+; weak — DRM only)
   *   'RC4-128' → V=2/R=3  (PDF 1.4+)
   *   'AESV2'   → V=4/R=4  (PDF 1.5+; AES-128 via crypt filter)
   *   'AESV3' (default) → V=5/R=6, AES-256-CBC (ISO 32000-2:2020 baseline).
   *   'AESV4'   → V=6/R=7, AES-256-GCM (ISO/TS 32003:2023 — authenticated).
   *
   * The legacy modes round-trip PDF 1.7 files without forcing them up to
   * AES-256, which old viewers can't read. RC4 modes are NOT secure
   * against modern attacks and should only be used for compatibility.
   */
  cipherMode?: 'RC4-40' | 'RC4-128' | 'AESV2' | 'AESV3' | 'AESV4';
  /**
   * Add ISO/TS 32004:2024 PDF MAC integrity protection. Adds /KDFSalt to
   * the /Encrypt dict, sets /P bit 13, and emits an /AuthCode dict in the
   * trailer holding an HMAC-SHA-256 (CMS authData) over the file. Recommended
   * when cipherMode='AESV4' but works with 'AESV3' too.
   */
  enableIntegrity?: boolean;
}

/**
 * Encrypt an unencrypted PDF byte stream and return the encrypted bytes.
 * The input must come from pdf-lib's save() with useObjectStreams: false
 * (or any writer that emits a traditional xref table without ObjStm).
 */
export function encryptPdfNative(
  unencrypted: Uint8Array,
  options: EncryptOptions,
): Uint8Array {
  const input = Buffer.from(unencrypted);
  let permissions = options.permissions ?? -4;
  const encryptMetadata = options.encryptMetadata ?? true;
  const cipherMode = options.cipherMode ?? 'AESV3';
  const enableIntegrity = options.enableIntegrity ?? false;

  // Dispatch on cipher revision. The R<=4 family uses an entirely
  // different key-derivation lineage (MD5 + RC4) so it lives in its
  // own helper; the R6/R7 family uses Algorithms 8/9/10/2.B (SHA-256
  // chain) and stays in this function.
  if (cipherMode === 'RC4-40' || cipherMode === 'RC4-128' || cipherMode === 'AESV2') {
    return encryptPdfLegacy(input, options, cipherMode);
  }

  // 1. Parse the PDF structure
  const parsed = parsePdfBytes(input);

  // 2. Extract /ID from the trailer — required as input to encryption per
  // older revisions but not strictly used in R6 (the file key comes from
  // randomBytes); we keep it because we need to write it back into the new
  // trailer (preservation across encryption). When the input has no /ID,
  // synthesize one — emitEncryptedPdf would otherwise mint a different
  // random one and break round-trip with legacy paths that hash /ID into
  // the file key.
  let idArr = parsed.trailer.idArr;
  if (!idArr) {
    const id1 = c().randomBytes(16).toString('hex').toUpperCase();
    const id2 = c().randomBytes(16).toString('hex').toUpperCase();
    idArr = `[<${id1}> <${id2}>]`;
  }

  // 3. Generate the random 32-byte file encryption key
  const fileKey = c().randomBytes(32);

  // 4. Integrity (ISO/TS 32004): generate KDFSalt, set /P bit 13.
  let kdfSalt: Buffer | null = null;
  if (enableIntegrity) {
    kdfSalt = generateKdfSalt();
    permissions = permissions | PERM_BIT_REQUIRES_INTEGRITY;
  }

  // 5. Compute the password-derived keys per Algorithms 8, 9, 10
  const { U, UE } = algorithm8(fileKey, options.userPassword);
  const { O, OE } = algorithm9(fileKey, options.ownerPassword, U);
  const Perms = algorithm10(fileKey, permissions, encryptMetadata);

  // 6. Encrypt strings + streams in every object that needs it
  const encryptedObjects: ParsedObject[] = parsed.objects.map((obj) => {
    if (isMetadataStream(obj) && !encryptMetadata) {
      return obj; // Leave metadata unencrypted per /EncryptMetadata=false
    }
    return encryptObjectInPlace(obj, fileKey, cipherMode);
  });

  // 7. Allocate a new object number for the /Encrypt dict
  const encryptObjNum = parsed.maxObjNum + 1;
  const encryptDictBody = buildEncryptDict({
    U,
    UE,
    O,
    OE,
    Perms,
    P: permissions,
    encryptMetadata,
    cipherMode,
    kdfSalt,
  });
  const encryptObjBytes = Buffer.from(
    `${encryptObjNum} 0 obj\n${encryptDictBody}\nendobj\n`,
    'latin1',
  );

  // 8. Re-emit the PDF with a fresh xref + trailer (and optional /AuthCode)
  return emitEncryptedPdf({
    header: parsed.header,
    objects: encryptedObjects,
    encryptObjBytes,
    encryptObjNum,
    rootRef: parsed.trailer.rootRef,
    infoRef: parsed.trailer.infoRef,
    idArr,
    newSize: encryptObjNum + 1,
    integrity: kdfSalt ? { fileKey, kdfSalt } : null,
  });
}

/**
 * Legacy R<=4 encryption path. PDF 1.7 / ISO 32000-1:2008 §7.6.3.
 * Implements:
 *   RC4-40   — V=1 R=2  Length=40
 *   RC4-128  — V=2 R=3  Length=128
 *   AESV2    — V=4 R=4  Length=128 (AES-128 via /CF /StdCF /CFM /AESV2)
 */
function encryptPdfLegacy(
  input: Buffer,
  options: EncryptOptions,
  cipherMode: 'RC4-40' | 'RC4-128' | 'AESV2',
): Uint8Array {
  const permissions = options.permissions ?? -4;
  const encryptMetadata = options.encryptMetadata ?? true;
  const parsed = parsePdfBytes(input);
  let idArr = parsed.trailer.idArr;
  // Extract /ID[0] from the trailer ID array. When the input has no /ID
  // (pdf-lib's fresh PDFDocument save omits it), synthesize one and write
  // it into the trailer too so the value used for encryption MATCHES the
  // value the consumer reads back at decrypt time.
  let id0: Buffer;
  const fromIn = extractFirstIdHex(idArr);
  if (fromIn) {
    id0 = fromIn;
  } else {
    id0 = c().randomBytes(16);
    const id1Hex = c().randomBytes(16).toString('hex').toUpperCase();
    idArr = `[<${id0.toString('hex').toUpperCase()}> <${id1Hex}>]`;
  }

  const cipherKind: 'rc4' | 'aes' = cipherMode === 'AESV2' ? 'aes' : 'rc4';
  const keyBitLength = cipherMode === 'RC4-40' ? 40 : 128;
  const R: 2 | 3 | 4 = cipherMode === 'RC4-40' ? 2 : cipherMode === 'AESV2' ? 4 : 3;
  const V = cipherMode === 'RC4-40' ? 1 : cipherMode === 'AESV2' ? 4 : 2;

  // Algorithm 3 — /O.
  const O = legacyAlgo3({
    ownerPassword: options.ownerPassword,
    userPassword: options.userPassword,
    R, keyBitLength,
  });
  // Algorithm 2 — file encryption key.
  const fileKey = legacyAlgo2({
    userPassword: options.userPassword,
    O, P: permissions, id0, R, keyBitLength, encryptMetadata,
  });
  // Algorithm 4 (R=2) or 5 (R=3,4) — /U.
  const U = R === 2 ? legacyAlgo4(fileKey) : legacyAlgo5(fileKey, id0);

  // Encrypt each object's strings + streams under the per-object key.
  const encrypted = parsed.objects.map((obj) => {
    if (isMetadataStream(obj) && !encryptMetadata) return obj;
    if (obj.isSignature) return obj;
    const newDict = walkAndEncryptStrings(obj.dictBytes, (plain) =>
      encryptStreamOrStringLegacy(plain, fileKey, obj.num, obj.gen, cipherKind));
    let newStream: Buffer | null = null;
    let dictWithLength = newDict;
    if (obj.streamBytes !== null) {
      newStream = encryptStreamOrStringLegacy(obj.streamBytes, fileKey, obj.num, obj.gen, cipherKind);
      dictWithLength = updateLengthEntry(newDict, newStream.length);
    }
    return { ...obj, dictBytes: dictWithLength, streamBytes: newStream };
  });

  const encryptObjNum = parsed.maxObjNum + 1;
  const dictBody = buildLegacyEncryptDict({
    V, R, keyBitLength, U, O, P: permissions, encryptMetadata, cipherMode,
  });
  const encryptObjBytes = Buffer.from(`${encryptObjNum} 0 obj\n${dictBody}\nendobj\n`, 'latin1');

  return emitEncryptedPdf({
    header: parsed.header,
    objects: encrypted,
    encryptObjBytes,
    encryptObjNum,
    rootRef: parsed.trailer.rootRef,
    infoRef: parsed.trailer.infoRef,
    idArr,
    newSize: encryptObjNum + 1,
    integrity: null,
  });
}

/**
 * Walk a dict body and replace every literal `(...)` and hex `<...>` string
 * with its encrypted hex form using a caller-supplied encrypt fn. (Same
 * shape as encryptStringsInDict but parameterised — keeps R<=4 + R6 paths
 * sharing the per-string walker.)
 */
function walkAndEncryptStrings(
  dictBytes: Buffer,
  encrypt: (plain: Buffer) => Buffer,
): Buffer {
  const out: number[] = [];
  let i = 0;
  while (i < dictBytes.length) {
    const ch = dictBytes[i];
    if (ch === 0x2f) { // /name
      out.push(ch); i++;
      while (i < dictBytes.length && !isDelimiter(dictBytes[i])) { out.push(dictBytes[i]); i++; }
      continue;
    }
    if (ch === 0x3c && dictBytes[i + 1] === 0x3c) { out.push(0x3c, 0x3c); i += 2; continue; }
    if (ch === 0x3e && dictBytes[i + 1] === 0x3e) { out.push(0x3e, 0x3e); i += 2; continue; }
    if (ch === 0x3c) {
      const { plain, end } = readHexString(dictBytes, i);
      out.push(...emitHexString(encrypt(plain)));
      i = end; continue;
    }
    if (ch === 0x28) {
      const { plain, end } = readLiteralString(dictBytes, i);
      out.push(...emitHexString(encrypt(plain)));
      i = end; continue;
    }
    out.push(ch); i++;
  }
  return Buffer.from(out);
}

/** Pull the first 16-byte hex group from `[<…> <…>]` ID-array text. */
function extractFirstIdHex(idArr: string | null): Buffer | null {
  if (!idArr) return null;
  const m = /<([0-9A-Fa-f]+)>/.exec(idArr);
  if (!m) return null;
  return Buffer.from(m[1], 'hex');
}

function buildLegacyEncryptDict(params: {
  V: 1 | 2 | 4;
  R: 2 | 3 | 4;
  keyBitLength: 40 | 128;
  U: Buffer;
  O: Buffer;
  P: number;
  encryptMetadata: boolean;
  cipherMode: 'RC4-40' | 'RC4-128' | 'AESV2';
}): string {
  const hex = (b: Buffer) => `<${b.toString('hex').toUpperCase()}>`;
  let body =
    `<<\n/Filter /Standard\n` +
    `/V ${params.V}\n` +
    `/Length ${params.keyBitLength}\n` +
    `/R ${params.R}\n` +
    `/U ${hex(params.U)}\n` +
    `/O ${hex(params.O)}\n` +
    `/P ${params.P}\n`;
  if (params.R >= 4) {
    body += `/EncryptMetadata ${params.encryptMetadata ? 'true' : 'false'}\n`;
  }
  // V=4 requires /CF + /StmF + /StrF entries selecting the crypt filter.
  if (params.V === 4) {
    const cfm = params.cipherMode === 'AESV2' ? 'AESV2' : 'V2';
    body +=
      `/StmF /StdCF\n` +
      `/StrF /StdCF\n` +
      `/CF << /StdCF << /CFM /${cfm} /Length ${params.keyBitLength / 8} /AuthEvent /DocOpen >> >>\n`;
  }
  body += '>>';
  return body;
}

// ---------------------------------------------------------------------------
//  PDF byte-level parser (just enough to find object boundaries + dicts/streams)
// ---------------------------------------------------------------------------

interface ParsedObject {
  num: number;
  gen: number;
  /** Header bytes including the "N M obj\n" prefix. */
  headerBytes: Buffer;
  /** Dict body bytes: `<<...>>` if present (or empty for stream-only objects). */
  dictBytes: Buffer;
  /** Stream contents (raw bytes between `stream\n` and `\nendstream`); null if no stream. */
  streamBytes: Buffer | null;
  /** Whether this object's dict says it is a /Type /Sig signature dictionary. */
  isSignature: boolean;
  /** Whether this dict has /Type /Metadata (XMP). */
  isMetadata: boolean;
}

interface ParsedTrailer {
  rootRef: string | null;
  infoRef: string | null;
  idArr: string | null;
}

interface ParsedPdf {
  header: Buffer;
  objects: ParsedObject[];
  trailer: ParsedTrailer;
  maxObjNum: number;
}

function parsePdfBytes(input: Buffer): ParsedPdf {
  const text = input.toString('latin1');

  // PDF header — everything up to the first newline after "%PDF-x.y"
  const headerMatch = text.match(/^%PDF-\d\.\d[\s\S]*?(?:\r?\n%[\x80-\xff].*?\r?\n|\r?\n)/);
  const headerEnd = headerMatch ? headerMatch[0].length : 0;
  const header = input.subarray(0, headerEnd);

  // Walk every "N M obj ... endobj" by regex. The dict and stream
  // sub-structure inside is handled per-object.
  const objects: ParsedObject[] = [];
  const objRegex = /(\d+)\s+(\d+)\s+obj\b/g;
  let maxObjNum = 0;
  let m: RegExpExecArray | null;

  while ((m = objRegex.exec(text))) {
    const num = parseInt(m[1], 10);
    const gen = parseInt(m[2], 10);
    if (Number.isNaN(num) || Number.isNaN(gen)) continue;
    const startIdx = m.index;
    const headerLen = m[0].length;
    // Find the matching `endobj`. Stream contents may contain literal bytes
    // that look like "endobj"; the trick is we can use the /Length entry to
    // skip the stream byte range. Simpler: find `endobj` whose preceding
    // newline isn't inside a stream body. We do that by finding `endstream`
    // first and only searching for `endobj` after it (or after the dict
    // closes if no stream).
    const objEnd = findObjectEnd(input, startIdx + headerLen);
    if (objEnd < 0) continue;

    const objBytes = input.subarray(startIdx, objEnd);
    const parsed = splitObject(num, gen, objBytes, headerLen);
    objects.push(parsed);
    if (num > maxObjNum) maxObjNum = num;
    objRegex.lastIndex = objEnd;
  }

  // Trailer — pull from the last `trailer << ... >>` block
  const trailerMatches = [...text.matchAll(/trailer\s*<<([\s\S]*?)>>/g)];
  let rootRef: string | null = null;
  let infoRef: string | null = null;
  let idArr: string | null = null;
  if (trailerMatches.length > 0) {
    const body = trailerMatches[trailerMatches.length - 1][1];
    const rm = body.match(/\/Root\s+(\d+\s+\d+\s+R)/);
    const im = body.match(/\/Info\s+(\d+\s+\d+\s+R)/);
    const idm = body.match(/\/ID\s*(\[[^\]]*\])/);
    rootRef = rm ? rm[1] : null;
    infoRef = im ? im[1] : null;
    idArr = idm ? idm[1] : null;
  }

  return {
    header,
    objects,
    trailer: { rootRef, infoRef, idArr },
    maxObjNum,
  };
}

/**
 * Given the byte offset of the start of an indirect object's body (just
 * after the `N M obj\n` line), return the byte offset just past the matching
 * `endobj` keyword. Returns -1 if no closing `endobj` is found.
 *
 * Implementation: scan for `stream\n` first (or `stream\r\n`). If found,
 * jump past the corresponding `endstream` keyword and look for `endobj`
 * after that. Otherwise, just look for `endobj`.
 */
function findObjectEnd(input: Buffer, fromOffset: number): number {
  const text = input.toString('latin1', fromOffset);
  const streamIdx = text.search(/\bstream\b/);
  const endobjIdx = text.search(/\bendobj\b/);

  if (streamIdx >= 0 && (endobjIdx < 0 || streamIdx < endobjIdx)) {
    // Object has a stream — find its end
    const endstreamIdx = text.indexOf('endstream', streamIdx);
    if (endstreamIdx < 0) return -1;
    const afterEndstream = endstreamIdx + 'endstream'.length;
    const tail = text.slice(afterEndstream);
    const tailEndobj = tail.search(/\bendobj\b/);
    if (tailEndobj < 0) return -1;
    return fromOffset + afterEndstream + tailEndobj + 'endobj'.length;
  }

  if (endobjIdx < 0) return -1;
  return fromOffset + endobjIdx + 'endobj'.length;
}

/** Split a single indirect object's bytes into header + dict + (stream?). */
function splitObject(
  num: number,
  gen: number,
  objBytes: Buffer,
  headerLen: number,
): ParsedObject {
  const headerBytes = objBytes.subarray(0, headerLen);
  const body = objBytes.subarray(headerLen);
  const text = body.toString('latin1');

  // Find dict bounds via balanced << ... >>
  let dictStart = -1;
  let dictEnd = -1;
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] === '<' && text[i + 1] === '<') {
      dictStart = i;
      break;
    }
  }
  if (dictStart >= 0) {
    let depth = 0;
    for (let i = dictStart; i < text.length - 1; i++) {
      if (text[i] === '<' && text[i + 1] === '<') {
        depth++;
        i++;
      } else if (text[i] === '>' && text[i + 1] === '>') {
        depth--;
        i++;
        if (depth === 0) {
          dictEnd = i + 1;
          break;
        }
      }
    }
  }

  let dictBytes: Buffer = Buffer.alloc(0);
  if (dictStart >= 0 && dictEnd > dictStart) {
    dictBytes = body.subarray(dictStart, dictEnd);
  }

  // Stream contents — find `stream` + EOL after dict, then matching `endstream`
  let streamBytes: Buffer | null = null;
  if (dictEnd > 0) {
    const afterDict = text.slice(dictEnd);
    const streamRe = /\bstream\b(\r\n|\r|\n)/.exec(afterDict);
    if (streamRe) {
      const streamContentStart = dictEnd + streamRe.index + streamRe[0].length;
      const endstreamIdx = body.indexOf('endstream', streamContentStart);
      if (endstreamIdx > 0) {
        // Trim trailing EOL before `endstream` per §7.3.8.1 (the EOL is part
        // of the framing, not the stream content).
        let endByte = endstreamIdx;
        if (body[endByte - 1] === 0x0a) {
          endByte--;
          if (body[endByte - 1] === 0x0d) endByte--;
        } else if (body[endByte - 1] === 0x0d) {
          endByte--;
        }
        streamBytes = body.subarray(streamContentStart, endByte);
      }
    }
  }

  const dictText = dictBytes.toString('latin1');
  const isSignature = /\/Type\s*\/Sig\b/.test(dictText);
  const isMetadata = /\/Type\s*\/Metadata\b/.test(dictText);

  return {
    num,
    gen,
    headerBytes,
    dictBytes,
    streamBytes,
    isSignature,
    isMetadata,
  };
}

function isMetadataStream(obj: ParsedObject): boolean {
  return obj.isMetadata;
}

// ---------------------------------------------------------------------------
//  Per-object encryption — replace strings + stream content
// ---------------------------------------------------------------------------

function encryptObjectInPlace(
  obj: ParsedObject,
  fileKey: Buffer,
  cipherMode: 'AESV3' | 'AESV4',
): ParsedObject {
  // Don't touch signature dicts — their /Contents is the cryptographic value
  // (PKCS#7 SignedData), and re-encrypting it would invalidate the signature.
  // Per §7.6.3 "the Contents value of signature dictionaries shall not be
  // encrypted".
  if (obj.isSignature) return obj;

  const enc = cipherMode === 'AESV4' ? encryptStreamOrStringGCM : encryptStreamOrString;
  const newDict = encryptStringsInDict(obj.dictBytes, fileKey, enc);

  let newStream: Buffer | null = null;
  let newDictWithLength = newDict;
  if (obj.streamBytes !== null) {
    newStream = enc(obj.streamBytes, fileKey);
    // Update /Length entry in the dict to match the encrypted byte count.
    newDictWithLength = updateLengthEntry(newDict, newStream.length);
  }

  return {
    ...obj,
    dictBytes: newDictWithLength,
    streamBytes: newStream,
  };
}

/**
 * Walk a dict body and replace every literal `(...)` and hex `<...>` string
 * with its encrypted hex form. We tokenize carefully so we don't confuse
 * `<<` (dict open) with `<` (hex string open), and so escapes inside literal
 * strings are decoded correctly.
 *
 * Names (`/Foo`), numbers, booleans, indirect refs, and dict/array delimiters
 * pass through untouched.
 */
function encryptStringsInDict(
  dictBytes: Buffer,
  fileKey: Buffer,
  encrypt: (plain: Buffer, key: Buffer) => Buffer,
): Buffer {
  const out: number[] = [];
  let i = 0;
  while (i < dictBytes.length) {
    const c = dictBytes[i];
    // Skip name objects: `/foo` — bytes after `/` until whitespace or delimiter
    if (c === 0x2f) {
      out.push(c);
      i++;
      while (i < dictBytes.length && !isDelimiter(dictBytes[i])) {
        out.push(dictBytes[i]);
        i++;
      }
      continue;
    }
    // Dict open `<<`
    if (c === 0x3c && dictBytes[i + 1] === 0x3c) {
      out.push(0x3c, 0x3c);
      i += 2;
      continue;
    }
    // Dict close `>>`
    if (c === 0x3e && dictBytes[i + 1] === 0x3e) {
      out.push(0x3e, 0x3e);
      i += 2;
      continue;
    }
    // Hex string `<...>`
    if (c === 0x3c) {
      const { plain, end } = readHexString(dictBytes, i);
      const enc = encrypt(plain, fileKey);
      out.push(...emitHexString(enc));
      i = end;
      continue;
    }
    // Literal string `(...)`
    if (c === 0x28) {
      const { plain, end } = readLiteralString(dictBytes, i);
      const enc = encrypt(plain, fileKey);
      out.push(...emitHexString(enc));
      i = end;
      continue;
    }
    out.push(c);
    i++;
  }
  return Buffer.from(out);
}

function isDelimiter(b: number): boolean {
  // PDF delimiters per §7.2.3 Table 2 + whitespace
  return (
    b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20 ||
    b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d ||
    b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25
  );
}

/** Read a hex string starting at the `<` byte. Returns plaintext bytes and end offset. */
function readHexString(buf: Buffer, start: number): { plain: Buffer; end: number } {
  let hex = '';
  let i = start + 1;
  while (i < buf.length && buf[i] !== 0x3e) {
    const b = buf[i];
    if (
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x46) ||
      (b >= 0x61 && b <= 0x66)
    ) {
      hex += String.fromCharCode(b);
    }
    // skip whitespace and unknown chars per §7.3.4.3
    i++;
  }
  if (hex.length % 2 === 1) hex += '0';
  return { plain: Buffer.from(hex, 'hex'), end: i + 1 };
}

/** Read a literal string starting at the `(` byte. Handles escapes + nested parens. */
function readLiteralString(buf: Buffer, start: number): { plain: Buffer; end: number } {
  const out: number[] = [];
  let i = start + 1;
  let depth = 1;
  while (i < buf.length && depth > 0) {
    const b = buf[i];
    if (b === 0x5c) {
      // Escape sequence
      const next = buf[i + 1];
      if (next === undefined) {
        i++;
        continue;
      }
      if (next === 0x6e) {
        out.push(0x0a);
        i += 2;
      } // \n
      else if (next === 0x72) {
        out.push(0x0d);
        i += 2;
      } // \r
      else if (next === 0x74) {
        out.push(0x09);
        i += 2;
      } // \t
      else if (next === 0x62) {
        out.push(0x08);
        i += 2;
      } // \b
      else if (next === 0x66) {
        out.push(0x0c);
        i += 2;
      } // \f
      else if (next === 0x28 || next === 0x29 || next === 0x5c) {
        out.push(next);
        i += 2;
      } else if (next === 0x0a) {
        // line continuation
        i += 2;
      } else if (next === 0x0d) {
        i += 2;
        if (buf[i] === 0x0a) i++;
      } else if (next >= 0x30 && next <= 0x37) {
        // Octal 1..3 digits
        let octal = String.fromCharCode(next);
        let j = i + 2;
        for (let k = 1; k < 3; k++) {
          const d = buf[j];
          if (d !== undefined && d >= 0x30 && d <= 0x37) {
            octal += String.fromCharCode(d);
            j++;
          } else {
            break;
          }
        }
        out.push(parseInt(octal, 8) & 0xff);
        i = j;
      } else {
        // Unknown escape — drop the backslash, keep the char (per §7.3.4.2)
        i++;
      }
    } else if (b === 0x28) {
      depth++;
      out.push(b);
      i++;
    } else if (b === 0x29) {
      depth--;
      if (depth > 0) out.push(b);
      i++;
    } else {
      out.push(b);
      i++;
    }
  }
  return { plain: Buffer.from(out), end: i };
}

/** Emit a buffer as a hex string with `<...>` framing. */
function emitHexString(b: Buffer): number[] {
  const hex = b.toString('hex').toUpperCase();
  const out: number[] = [0x3c]; // '<'
  for (let i = 0; i < hex.length; i++) out.push(hex.charCodeAt(i));
  out.push(0x3e); // '>'
  return out;
}

/**
 * Replace `/Length N` in a dict body with `/Length newLen`. The new value is
 * padded so the dict body length is preserved (avoids reflowing). If padding
 * would corrupt other entries we just substitute and let lengths shift —
 * the xref recomputation handles it.
 */
function updateLengthEntry(dictBytes: Buffer, newLength: number): Buffer {
  const text = dictBytes.toString('latin1');
  const re = /\/Length\s+(\d+)/;
  const m = text.match(re);
  if (!m) return dictBytes;
  const replaced = text.replace(re, `/Length ${newLength}`);
  return Buffer.from(replaced, 'latin1');
}

// ---------------------------------------------------------------------------
//  /Encrypt dict + final emission
// ---------------------------------------------------------------------------

function buildEncryptDict(params: {
  U: Buffer;
  UE: Buffer;
  O: Buffer;
  OE: Buffer;
  Perms: Buffer;
  P: number;
  encryptMetadata: boolean;
  cipherMode: 'AESV3' | 'AESV4';
  kdfSalt: Buffer | null;
}): string {
  const hex = (b: Buffer) => `<${b.toString('hex').toUpperCase()}>`;
  // ISO/TS 32003:2023 §7: AESV4 ⇒ /V 6, /R 7. /Length stays 256 (key size in bits).
  const V = params.cipherMode === 'AESV4' ? 6 : 5;
  const R = params.cipherMode === 'AESV4' ? 7 : 6;
  const CFM = params.cipherMode; // 'AESV3' or 'AESV4'
  let body =
    `<<\n` +
    `/Filter /Standard\n` +
    `/V ${V}\n` +
    `/Length 256\n` +
    `/R ${R}\n` +
    `/U ${hex(params.U)}\n` +
    `/UE ${hex(params.UE)}\n` +
    `/O ${hex(params.O)}\n` +
    `/OE ${hex(params.OE)}\n` +
    `/Perms ${hex(params.Perms)}\n` +
    `/P ${params.P}\n` +
    `/EncryptMetadata ${params.encryptMetadata ? 'true' : 'false'}\n` +
    `/StmF /StdCF\n` +
    `/StrF /StdCF\n` +
    `/CF << /StdCF << /CFM /${CFM} /Length 32 /AuthEvent /DocOpen >> >>\n`;
  // ISO/TS 32004:2024 §5.2 — /KDFSalt is included when MAC integrity is on.
  if (params.kdfSalt) {
    body += `/KDFSalt ${hex(params.kdfSalt)}\n`;
  }
  body += `>>`;
  return body;
}

function emitEncryptedPdf(args: {
  header: Buffer;
  objects: ParsedObject[];
  encryptObjBytes: Buffer;
  encryptObjNum: number;
  rootRef: string | null;
  infoRef: string | null;
  idArr: string | null;
  newSize: number;
  integrity: { fileKey: Buffer; kdfSalt: Buffer } | null;
}): Uint8Array {
  const chunks: Buffer[] = [];
  // Header
  if (args.header.length === 0) {
    chunks.push(Buffer.from('%PDF-2.0\n%\xff\xff\xff\xff\n', 'latin1'));
  } else {
    chunks.push(args.header);
  }

  // Track byte offset for each object number (xref)
  const offsets = new Map<number, number>();

  let cursor = chunks[0].length;
  for (const obj of args.objects) {
    offsets.set(obj.num, cursor);
    const bytes = serializeObject(obj);
    chunks.push(bytes);
    cursor += bytes.length;
  }

  // Encrypt-dict object
  offsets.set(args.encryptObjNum, cursor);
  chunks.push(args.encryptObjBytes);
  cursor += args.encryptObjBytes.length;

  // Build xref
  const xrefStart = cursor;
  const sortedNums = [...offsets.keys()].sort((a, b) => a - b);
  // Always include object 0 free entry
  let xref = 'xref\n';
  // Group consecutive object numbers
  // We add a synthetic [0, 65535, f] head section.
  // Then groups of consecutive numbers in offsets.
  let i = 0;
  // Section starting at 0
  // Determine how many leading slots we have starting at 0 (since pdf-lib uses
  // 1-based objects, object 0 is "free" by convention).
  let head = '0 1\n0000000000 65535 f \n';
  xref += head;
  while (i < sortedNums.length) {
    let j = i;
    while (j + 1 < sortedNums.length && sortedNums[j + 1] === sortedNums[j] + 1) j++;
    const startNum = sortedNums[i];
    const count = j - i + 1;
    xref += `${startNum} ${count}\n`;
    for (let k = i; k <= j; k++) {
      const off = offsets.get(sortedNums[k])!;
      xref += `${String(off).padStart(10, '0')} 00000 n \n`;
    }
    i = j + 1;
  }

  chunks.push(Buffer.from(xref, 'latin1'));

  // Trailer
  let trailer = `trailer\n<<\n/Size ${args.newSize}\n`;
  if (args.rootRef) trailer += `/Root ${args.rootRef}\n`;
  if (args.infoRef) trailer += `/Info ${args.infoRef}\n`;
  trailer += `/Encrypt ${args.encryptObjNum} 0 R\n`;
  // /ID is REQUIRED when /Encrypt is present (§7.5.5 Table 15). If the source
  // didn't carry one, synthesise a 16-byte random pair.
  if (args.idArr) {
    trailer += `/ID ${args.idArr}\n`;
  } else {
    const id1 = c().randomBytes(16).toString('hex').toUpperCase();
    const id2 = c().randomBytes(16).toString('hex').toUpperCase();
    trailer += `/ID [<${id1}> <${id2}>]\n`;
  }
  // ISO/TS 32004 §6: /AuthCode dict goes in the trailer, alongside /Encrypt.
  // The MAC value is over the entire file with the /MAC <hex> token carved
  // out, so we reserve a fixed-length placeholder, find its byte range after
  // the file is assembled, then patch in the real value.
  let authCodePlaceholder: { startMarker: string } | null = null;
  if (args.integrity) {
    // Placeholder uses a fixed-length hex (CMS authData wrapping a 32-byte
    // HMAC encodes to 141 bytes — round up to 256 for safety against length
    // rolling caused by the trailer byte count itself shifting).
    const PLACEHOLDER = '0'.repeat(512); // 256 bytes encoded as hex
    const macHex = `<${PLACEHOLDER}>`;
    const startMarker = '__PDFMAC_PLACEHOLDER__';
    // Three same-width placeholders: range1.length (= macStart), range2.start
    // (= macStart + macSpanLength), range2.length (= filelen - range2.start).
    // All three are filled in patchAuthCode after the file is assembled.
    trailer +=
      `/AuthCode << /MACLocation 1 /ByteRange [0 ${startMarker} ${startMarker} ${startMarker}] /MAC ${macHex} >>\n`;
    authCodePlaceholder = { startMarker };
  }
  trailer += `>>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, 'latin1'));

  const total = chunks.reduce((n, c) => n + c.length, 0);
  let out: Buffer = Buffer.alloc(total);
  let pos = 0;
  for (const c of chunks) {
    c.copy(out, pos);
    pos += c.length;
  }

  // ----- Patch the /AuthCode placeholder with the real ByteRange + MAC -----
  if (args.integrity && authCodePlaceholder) {
    out = patchAuthCode(out, authCodePlaceholder.startMarker, args.integrity);
  }

  return new Uint8Array(out);
}

/**
 * After the file is assembled, find the /AuthCode placeholder, compute the
 * actual byte range, run HMAC-SHA-256 over it (wrapped in CMS authData),
 * and substitute the real values into the same byte positions so the
 * outer file length is preserved.
 *
 * Layout of the placeholder:
 *   /AuthCode << /MACLocation 1
 *                /ByteRange [0 <m1> <m2> 0]
 *                /MAC <0000…0000 (256 bytes hex)> >>
 *
 * where <m1>/<m2> are the literal text `__PDFMAC_PLACEHOLDER__` we wrote in.
 */
function patchAuthCode(
  buf: Buffer,
  startMarker: string,
  integrity: { fileKey: Buffer; kdfSalt: Buffer },
): Buffer {
  const text = buf.toString('latin1');
  // Find the MAC hex placeholder bounds (the /MAC <…> span).
  const macTagIdx = text.indexOf('/MAC <', text.indexOf('/AuthCode'));
  if (macTagIdx < 0) return buf;
  const macHexStart = macTagIdx + '/MAC <'.length;
  const macHexEnd = text.indexOf('>', macHexStart);
  if (macHexEnd < 0) return buf;
  const macStart = macTagIdx + '/MAC '.length; // points at the '<' of '<…>'
  const macSpanLength = macHexEnd - macStart + 1; // includes both angle brackets

  // Compute byte range: [0, macStart, macStart + macSpanLength, fileLen - (macStart + macSpanLength)]
  const a = 0;
  const b = macStart;
  const c = macStart + macSpanLength;
  const d = buf.length - c;

  // 1. Substitute the byte range placeholders. There are THREE markers
  //    (range1.length, range2.start, range2.length) all with the same text —
  //    replace each in order with leading-zero-padded numerics so the byte
  //    layout is preserved. The PDF parser tolerates leading zeros on
  //    integers per §7.3.3.
  const m1Idx = text.indexOf(startMarker);
  const m2Idx = text.indexOf(startMarker, m1Idx + 1);
  const m3Idx = text.indexOf(startMarker, m2Idx + 1);
  if (m1Idx < 0 || m2Idx < 0 || m3Idx < 0) return buf;

  const bStr = String(b).padStart(startMarker.length, '0');
  const cStr = String(c).padStart(startMarker.length, '0');
  const dStr = String(d).padStart(startMarker.length, '0');
  if (
    bStr.length !== startMarker.length ||
    cStr.length !== startMarker.length ||
    dStr.length !== startMarker.length
  ) {
    throw new Error('PDF MAC: byte range numbers exceed reserved width');
  }
  const patched = Buffer.concat([
    buf.subarray(0, m1Idx),
    Buffer.from(bStr, 'latin1'),
    buf.subarray(m1Idx + startMarker.length, m2Idx),
    Buffer.from(cStr, 'latin1'),
    buf.subarray(m2Idx + startMarker.length, m3Idx),
    Buffer.from(dStr, 'latin1'),
    buf.subarray(m3Idx + startMarker.length),
  ]);

  // 2. Compute MAC over the byte range (now with real numbers in place,
  //    but the /MAC hex is still all zeros — that's fine, the spec excludes
  //    those bytes from the digest).
  const macKey = deriveMacKey(integrity.fileKey, integrity.kdfSalt);
  const hmac = computeMacOverByteRange(macKey, patched, [a, b, c, d]);
  const token = wrapMacAsAuthData(hmac, [a, b, c, d]);
  const tokenHex = token.toString('hex').toUpperCase();
  const placeholderInner = '0'.repeat(512);
  if (tokenHex.length > placeholderInner.length) {
    throw new Error(`PDF MAC token (${tokenHex.length} hex chars) exceeds reserved span (${placeholderInner.length})`);
  }
  // Pad the token with trailing 0s to fill the placeholder exactly.
  const paddedTokenHex = tokenHex + '0'.repeat(placeholderInner.length - tokenHex.length);

  // Substitute into the patched buffer at [macHexStart .. macHexEnd).
  // Note: macStart/macSpanLength were computed from `text` before any patches;
  // since our patches preserved byte length, those offsets remain valid.
  Buffer.from(paddedTokenHex, 'latin1').copy(patched, macHexStart);

  return patched;
}

function serializeObject(obj: ParsedObject): Buffer {
  if (obj.streamBytes === null) {
    return Buffer.concat([obj.headerBytes, obj.dictBytes, Buffer.from('\nendobj\n', 'latin1')]);
  }
  return Buffer.concat([
    obj.headerBytes,
    obj.dictBytes,
    Buffer.from('\nstream\n', 'latin1'),
    obj.streamBytes,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);
}
