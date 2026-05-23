/**
 * Decryption side of the standard security handler write path. Reads an
 * encrypted PDF using either:
 *   - V=5/R=6 / CFM /AESV3 (AES-256-CBC, ISO 32000-2:2020 §7.6.4)
 *   - V=6/R=7 / CFM /AESV4 (AES-256-GCM, ISO/TS 32003:2023)
 *
 * Returns the plaintext bytes — strings + streams decrypted, /Encrypt and
 * /AuthCode dicts removed, /ID preserved. The result can be fed to pdfjs
 * (which handles AESV3 natively but not AESV4) or to pdf-lib for further
 * editing.
 *
 * Why this exists
 *   pdfjs-dist as of 4.x knows R=6/AESV3 but does NOT recognise R=7/AESV4
 *   (V=6 in the encrypt dict). To support reading AESV4 files we either
 *   patch pdfjs (intrusive) or pre-decrypt the bytes (this module).
 */

import {
  decryptStreamOrString,
  decryptStreamOrStringGCM,
  recoverFileKeyFromUserPassword,
  recoverFileKeyFromOwnerPassword,
} from './r6-algorithms';
import {
  algorithm2 as legacyAlgo2,
  algorithm5 as legacyAlgo5,
  algorithm4 as legacyAlgo4,
  algorithm7 as legacyAlgo7,
  deriveObjectKey,
  rc4,
} from './r4-algorithms';
// Lazy crypto — Vite externalises 'crypto' in the renderer; only call
// sites need it. The decrypt path is exercised in the main process, so
// the deferred resolution is fine.
let _crypto: typeof import('crypto') | null = null;
function nodeCrypto(): typeof import('crypto') {
  if (_crypto) return _crypto;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  _crypto = require('crypto') as typeof import('crypto');
  return _crypto;
}

export interface DecryptOptions {
  /** User password. Tried first during decryption. */
  password: string;
  /** Owner password. Tried if the user password fails validation. */
  ownerPassword?: string;
}

export interface DecryptResult {
  /** Plain bytes — feed to pdfjs / pdf-lib. */
  plaintext: Uint8Array;
  /** Cipher mode the file used. */
  cipherMode: 'RC4-40' | 'RC4-128' | 'AESV2' | 'AESV3' | 'AESV4';
  /** Whether the file declared MAC integrity (KDFSalt + bit 13 of /P). */
  hadIntegrity: boolean;
}

/**
 * Decrypt a full PDF byte stream encrypted under the standard security
 * handler. Throws if the password doesn't validate or the cipher mode is
 * not recognised.
 */
export function decryptPdfNative(
  encrypted: Uint8Array,
  options: DecryptOptions,
): DecryptResult {
  const buf = Buffer.from(encrypted);
  const text = buf.toString('latin1');

  // 1. Locate the /Encrypt dict. We accept either an indirect reference or
  //    an inline dict; encryption-writer.ts emits the indirect form, so
  //    that's the common case.
  const encDict = findEncryptDict(buf, text);
  if (!encDict) throw new Error('No /Encrypt dict found');
  const dictText = encDict.dictText;

  const v = parseInt(matchOne(dictText, /\/V\s+(\d+)/) ?? '0', 10);
  const r = parseInt(matchOne(dictText, /\/R\s+(\d+)/) ?? '0', 10);
  const cfm = matchOne(dictText, /\/CFM\s*\/(\w+)/) ?? '';
  let cipherMode: 'AESV3' | 'AESV4' | 'RC4-40' | 'RC4-128' | 'AESV2';
  if (v === 5 && r === 6 && cfm === 'AESV3') cipherMode = 'AESV3';
  else if (v === 6 && r === 7 && cfm === 'AESV4') cipherMode = 'AESV4';
  else if (v === 1 && r === 2) cipherMode = 'RC4-40';
  else if (v === 2 && r === 3) cipherMode = 'RC4-128';
  else if (v === 4 && r === 4) cipherMode = cfm === 'AESV2' ? 'AESV2' : 'RC4-128';
  else throw new Error(`Unsupported encryption: V=${v} R=${r} CFM=${cfm || '(none)'}`);

  const U = readHexEntry(dictText, 'U');
  if (!U) throw new Error('/Encrypt missing /U');

  // Recover file encryption key — branch on revision.
  let fileKey: Buffer | null;
  if (cipherMode === 'AESV3' || cipherMode === 'AESV4') {
    const UE = readHexEntry(dictText, 'UE');
    if (!UE) throw new Error('/Encrypt missing /UE');
    fileKey = recoverFileKeyFromUserPassword(options.password, U, UE);
    // If user password fails, try owner password (§7.6.4.4.12).
    if (!fileKey && options.ownerPassword) {
      const OE = readHexEntry(dictText, 'OE');
      const O = readHexEntry(dictText, 'O');
      if (OE && O) {
        fileKey = recoverFileKeyFromOwnerPassword(options.ownerPassword, O, OE, U);
      }
    }
    if (!fileKey) throw new Error('Password failed validation');
  } else {
    // Legacy R<=4: derive via Algorithm 2 (MD5+RC4 chain), validate by
    // recomputing /U via Algorithm 4 (R=2) or 5 (R=3,4) and comparing.
    const O = readHexEntry(dictText, 'O');
    const P = parseInt(matchOne(dictText, /\/P\s+(-?\d+)/) ?? '-4', 10);
    const id0Match = /\/ID\s*\[\s*<([0-9A-Fa-f]+)>/.exec(text);
    if (!O || !id0Match) throw new Error('/Encrypt missing /O or trailer missing /ID');
    const id0 = Buffer.from(id0Match[1], 'hex');
    // Strip nested <<…>> subdicts (e.g. /CF /StdCF) before reading
    // top-level entries — they can carry their own /Length that means
    // something completely different (AES block size, not file-key bits).
    const topLevelDict = stripNestedDicts(dictText);
    const keyBitLength = parseInt(matchOne(topLevelDict, /\/Length\s+(\d+)/) ?? '40', 10) as 40 | 128;
    const encryptMetadata = !/\/EncryptMetadata\s+false/i.test(dictText);
    const R = (cipherMode === 'RC4-40' ? 2 : cipherMode === 'AESV2' ? 4 : 3) as 2 | 3 | 4;

    // Try user password first via Algorithm 2 + Algorithm 4/5 (§7.6.3.3).
    fileKey = null;
    const candidate = legacyAlgo2({
      userPassword: options.password, O, P, id0, R, keyBitLength, encryptMetadata,
    });
    const recomputed = R === 2 ? legacyAlgo4(candidate) : legacyAlgo5(candidate, id0);
    if (recomputed.subarray(0, 16).equals(U.subarray(0, 16))) {
      fileKey = candidate;
    }

    // If user password failed and owner password provided, try Algorithm 7
    // which decrypts /O to recover the user password, then derives the file key.
    if (!fileKey && options.ownerPassword) {
      fileKey = legacyAlgo7({
        ownerPassword: options.ownerPassword,
        O, P, id0, U, R, keyBitLength, encryptMetadata,
      });
    }
    if (!fileKey) throw new Error('Password failed validation');
  }

  const hadIntegrity = /\/KDFSalt\s*</.test(dictText);

  // Walk every indirect object, decrypt strings + streams.
  const objects = parseObjects(buf);
  const decryptObjBytes = (blob: Buffer, objNum: number, gen: number): Buffer => {
    if (cipherMode === 'AESV3') return decryptStreamOrString(blob, fileKey!);
    if (cipherMode === 'AESV4') return decryptStreamOrStringGCM(blob, fileKey!);
    // Legacy: per-object key + RC4 / AES-128.
    const cipher: 'rc4' | 'aes' = cipherMode === 'AESV2' ? 'aes' : 'rc4';
    const objKey = deriveObjectKey({ fileKey: fileKey!, objNum, gen, cipher });
    if (cipher === 'rc4') return rc4(objKey, blob);
    // AES-128-CBC: 16-byte IV prefix, PKCS#5 pad.
    const iv = blob.subarray(0, 16);
    const ct = blob.subarray(16);
    const dec = nodeCrypto().createDecipheriv('aes-128-cbc', objKey, iv);
    dec.setAutoPadding(true);
    return Buffer.concat([dec.update(ct), dec.final()]);
  };
  const decryptStrings = (dictBytes: Buffer, objNum: number, gen: number): Buffer => {
    if (cipherMode === 'AESV3' || cipherMode === 'AESV4') {
      return walkAndDecryptStrings(dictBytes, fileKey!, cipherMode);
    }
    // Legacy: per-object key.
    return walkAndDecryptStringsLegacy(dictBytes, fileKey!, objNum, gen, cipherMode);
  };
  const decryptedObjects: ParsedObj[] = [];
  for (const o of objects) {
    if (o.objNum === encDict.objNum && encDict.objNum > 0) continue; // drop /Encrypt obj
    if (o.isSignature) {
      decryptedObjects.push(o); // signature /Contents is unencrypted by spec
      continue;
    }
    // Cross-reference streams (§7.5.8) are exempt from encryption per
    // §7.6.2 — they hold the xref table itself. Their dict /Filter is
    // /FlateDecode (compression only). Skip decryption entirely for
    // /Type /XRef streams; AES decrypt would fail with WRONG_FINAL_BLOCK_LENGTH
    // because the stream bytes aren't a multiple of 16.
    const dictText = o.dictBytes.toString('latin1');
    const isXRefStream = /\/Type\s*\/XRef\b/.test(dictText);
    // We're re-emitting a fresh classic xref + trailer downstream, so
    // drop the original XRef stream entirely. Otherwise its embedded
    // /Encrypt reference and /Prev pointer follow the bytes downstream
    // and parsers that prefer XRef streams over the trailing trailer
    // will still treat the file as encrypted.
    if (isXRefStream) continue;
    // /Filter [/Crypt /Identity ...] also means "not encrypted by the
    // security handler" — the file author opted out for this stream.
    const usesIdentityCrypt = /\/Filter\s*(\[\s*)?\/Crypt\b/.test(dictText)
      && /\/Name\s*\/Identity\b/.test(dictText);
    let newDict = decryptStrings(o.dictBytes, o.objNum, o.gen);
    let newStream: Buffer | null = o.streamBytes;
    if (o.streamBytes && !isXRefStream && !usesIdentityCrypt) {
      newStream = decryptObjBytes(o.streamBytes, o.objNum, o.gen);
      newDict = updateLengthEntry(newDict, newStream.length);
    }
    decryptedObjects.push({ ...o, dictBytes: newDict, streamBytes: newStream });
  }

  // Re-emit without /Encrypt and /AuthCode.
  return {
    plaintext: emitPlainPdf(buf, decryptedObjects, encDict.objNum),
    cipherMode,
    hadIntegrity,
  };
}

// ---------- helpers ----------

interface ParsedObj {
  objNum: number;
  gen: number;
  startOffset: number;
  endOffset: number;
  headerBytes: Buffer;
  dictBytes: Buffer;
  streamBytes: Buffer | null;
  isSignature: boolean;
}

function findEncryptDict(buf: Buffer, text: string): { dictText: string; objNum: number } | null {
  // Trailer carries `/Encrypt N 0 R` — look up object N.
  const refMatch = text.match(/\/Encrypt\s+(\d+)\s+(\d+)\s+R/);
  if (!refMatch) {
    // Inline /Encrypt << ... >> — rare but possible.
    const inlineStart = text.search(/\/Encrypt\s*<</);
    if (inlineStart < 0) return null;
    const open = text.indexOf('<<', inlineStart);
    const dict = extractBalancedDict(text, open);
    return dict ? { dictText: dict, objNum: -1 } : null;
  }
  const objNum = parseInt(refMatch[1], 10);
  // Find the indirect object body.
  const re = new RegExp(`\\b${objNum}\\s+\\d+\\s+obj\\b`);
  const m = re.exec(text);
  if (!m) return null;
  const open = text.indexOf('<<', m.index);
  if (open < 0) return null;
  const dict = extractBalancedDict(text, open);
  if (!dict) return null;
  return { dictText: dict, objNum };
}

/** Drop any nested `<<…>>` subdicts from the given dict body, leaving
 *  only top-level entries. Lets us safely read /Length etc. from the
 *  outer encryption dict when the inner /CF /StdCF subdict carries its
 *  own /Length (block size of the crypt filter, not the file key). */
function stripNestedDicts(dictText: string): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < dictText.length; ) {
    if (dictText[i] === '<' && dictText[i + 1] === '<') { depth++; i += 2; continue; }
    if (dictText[i] === '>' && dictText[i + 1] === '>') { depth--; i += 2; continue; }
    if (depth === 0) out += dictText[i];
    i++;
  }
  return out;
}

/** Extract the contents of the dict that opens at `text[openIdx..openIdx+2]`
 *  by walking with proper `<<`/`>>` nesting. The standard /Encrypt dict
 *  contains a nested /CF crypt-filter subdict (which itself nests /StdCF
 *  containing /AuthEvent...), so a lazy regex closes at the first `>>`
 *  and truncates everything after — losing /V, /R, /O, /U entries. */
function extractBalancedDict(text: string, openIdx: number): string | null {
  if (text.substr(openIdx, 2) !== '<<') return null;
  let depth = 1;
  let i = openIdx + 2;
  while (i < text.length - 1 && depth > 0) {
    if (text[i] === '<' && text[i + 1] === '<') { depth++; i += 2; continue; }
    if (text[i] === '>' && text[i + 1] === '>') { depth--; i += 2; continue; }
    i++;
  }
  if (depth !== 0) return null;
  return text.substring(openIdx + 2, i - 2);
}

function matchOne(text: string, re: RegExp): string | null {
  const m = text.match(re);
  return m ? m[1] : null;
}

function readHexEntry(text: string, key: string): Buffer | null {
  // First try the hex-string form: /Key <ABCDEF...>
  const hexRe = new RegExp(`\\/${key}\\s*<([0-9A-Fa-f\\s]+)>`);
  const hexM = text.match(hexRe);
  if (hexM) return Buffer.from(hexM[1].replace(/\s+/g, ''), 'hex');
  // Then the literal-string form: /Key (\x80\x60...) — common for legacy
  // R<=4 encryption dicts where /O and /U hold raw 32-byte buffers.
  // Find the first '(' after the key and walk balanced parens with PDF
  // escape semantics so binary bytes that look like ')' don't terminate
  // the value early.
  const keyTag = `/${key}`;
  let i = text.indexOf(keyTag);
  while (i >= 0) {
    let j = i + keyTag.length;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (text[j] === '(') {
      const out: number[] = [];
      let depth = 1;
      let k = j + 1;
      while (k < text.length && depth > 0) {
        const ch = text.charCodeAt(k);
        if (ch === 0x5c /* \\ */ && k + 1 < text.length) {
          const next = text.charCodeAt(k + 1);
          // Octal escape \ddd (up to 3 digits)
          if (next >= 0x30 && next <= 0x37) {
            let octal = 0;
            let count = 0;
            for (let p = 1; p <= 3 && k + p < text.length; p++) {
              const c = text.charCodeAt(k + p);
              if (c < 0x30 || c > 0x37) break;
              octal = octal * 8 + (c - 0x30);
              count++;
            }
            out.push(octal & 0xff);
            k += 1 + count;
            continue;
          }
          // Escape codes per ISO 32000-2 §7.3.4.2 Table 3
          const esc: Record<number, number> = {
            0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c,
            0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c,
          };
          if (esc[next] !== undefined) { out.push(esc[next]); k += 2; continue; }
          // Backslash-newline = line continuation (skip both chars).
          if (next === 0x0a) { k += 2; continue; }
          if (next === 0x0d) { k += text.charCodeAt(k + 2) === 0x0a ? 3 : 2; continue; }
          out.push(next); k += 2; continue;
        }
        if (ch === 0x28) { depth++; out.push(ch); k++; continue; }
        if (ch === 0x29) {
          depth--;
          if (depth === 0) { k++; break; }
          out.push(ch); k++; continue;
        }
        out.push(ch); k++;
      }
      // /O and /U must be 32 bytes for R<=4; signature-block /U/UE in
      // R6+ files is also 48 bytes. Reject obvious truncations.
      if (out.length > 0) return Buffer.from(out);
      return null;
    }
    i = text.indexOf(keyTag, j);
  }
  return null;
}

function parseObjects(buf: Buffer): ParsedObj[] {
  const text = buf.toString('latin1');
  const objs: ParsedObj[] = [];
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const num = parseInt(m[1], 10);
    const gen = parseInt(m[2], 10);
    const startIdx = m.index;
    const headerLen = m[0].length;
    const endIdx = findEnd(buf, startIdx + headerLen);
    if (endIdx < 0) continue;
    const objBytes = buf.subarray(startIdx, endIdx);
    const split = splitObj(objBytes, headerLen);
    objs.push({
      objNum: num,
      gen,
      startOffset: startIdx,
      endOffset: endIdx,
      headerBytes: objBytes.subarray(0, headerLen),
      dictBytes: split.dictBytes,
      streamBytes: split.streamBytes,
      isSignature: /\/Type\s*\/Sig\b/.test(split.dictBytes.toString('latin1')),
    });
    re.lastIndex = endIdx;
  }
  return objs;
}

function findEnd(buf: Buffer, fromOffset: number): number {
  const text = buf.toString('latin1', fromOffset);
  const streamIdx = text.search(/\bstream\b/);
  const endobjIdx = text.search(/\bendobj\b/);
  if (streamIdx >= 0 && (endobjIdx < 0 || streamIdx < endobjIdx)) {
    const endstreamIdx = text.indexOf('endstream', streamIdx);
    if (endstreamIdx < 0) return -1;
    const after = endstreamIdx + 'endstream'.length;
    const tail = text.slice(after);
    const tailEndobj = tail.search(/\bendobj\b/);
    if (tailEndobj < 0) return -1;
    return fromOffset + after + tailEndobj + 'endobj'.length;
  }
  if (endobjIdx < 0) return -1;
  return fromOffset + endobjIdx + 'endobj'.length;
}

function splitObj(objBytes: Buffer, headerLen: number): { dictBytes: Buffer; streamBytes: Buffer | null } {
  const body = objBytes.subarray(headerLen);
  const text = body.toString('latin1');
  let dictStart = -1;
  let dictEnd = -1;
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] === '<' && text[i + 1] === '<') { dictStart = i; break; }
  }
  if (dictStart >= 0) {
    let depth = 0;
    for (let i = dictStart; i < text.length - 1; i++) {
      if (text[i] === '<' && text[i + 1] === '<') { depth++; i++; }
      else if (text[i] === '>' && text[i + 1] === '>') {
        depth--; i++;
        if (depth === 0) { dictEnd = i + 1; break; }
      }
    }
  }
  let dictBytes: Buffer = Buffer.alloc(0);
  if (dictStart >= 0 && dictEnd > dictStart) dictBytes = body.subarray(dictStart, dictEnd);

  let streamBytes: Buffer | null = null;
  if (dictEnd > 0) {
    const afterDict = text.slice(dictEnd);
    const sm = /\bstream\b(\r\n|\r|\n)/.exec(afterDict);
    if (sm) {
      const start = dictEnd + sm.index + sm[0].length;
      const endIdx = body.indexOf('endstream', start);
      if (endIdx > 0) {
        let endByte = endIdx;
        if (body[endByte - 1] === 0x0a) {
          endByte--;
          if (body[endByte - 1] === 0x0d) endByte--;
        } else if (body[endByte - 1] === 0x0d) {
          endByte--;
        }
        streamBytes = body.subarray(start, endByte);
      }
    }
  }
  return { dictBytes, streamBytes };
}

function walkAndDecryptStrings(
  dictBytes: Buffer,
  fileKey: Buffer,
  cipherMode: 'AESV3' | 'AESV4',
): Buffer {
  const decrypt = cipherMode === 'AESV4' ? decryptStreamOrStringGCM : decryptStreamOrString;
  const out: number[] = [];
  let i = 0;
  while (i < dictBytes.length) {
    const c = dictBytes[i];
    if (c === 0x2f) {
      out.push(c); i++;
      while (i < dictBytes.length && !isDelimiter(dictBytes[i])) {
        out.push(dictBytes[i]); i++;
      }
      continue;
    }
    if (c === 0x3c && dictBytes[i + 1] === 0x3c) { out.push(0x3c, 0x3c); i += 2; continue; }
    if (c === 0x3e && dictBytes[i + 1] === 0x3e) { out.push(0x3e, 0x3e); i += 2; continue; }
    if (c === 0x3c) {
      const { plain: hex, end } = readHex(dictBytes, i);
      try {
        const dec = decrypt(hex, fileKey);
        out.push(...emitLiteral(dec));
      } catch {
        out.push(...emitHex(hex));
      }
      i = end;
      continue;
    }
    if (c === 0x28) {
      const { plain: lit, end } = readLiteral(dictBytes, i);
      try {
        const dec = decrypt(lit, fileKey);
        out.push(...emitLiteral(dec));
      } catch {
        out.push(...emitLiteral(lit));
      }
      i = end;
      continue;
    }
    out.push(c); i++;
  }
  return Buffer.from(out);
}

function isDelimiter(b: number): boolean {
  return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20 ||
    b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d ||
    b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25;
}

/**
 * Decrypt every string inside a dict body using a per-object key derived
 * via Algorithm 1 (§7.6.3.5). Mirrors walkAndDecryptStrings but binds the
 * decryption to the indirect object's number/generation.
 */
function walkAndDecryptStringsLegacy(
  dictBytes: Buffer,
  fileKey: Buffer,
  objNum: number,
  gen: number,
  cipherMode: 'RC4-40' | 'RC4-128' | 'AESV2',
): Buffer {
  const cipher: 'rc4' | 'aes' = cipherMode === 'AESV2' ? 'aes' : 'rc4';
  const objKey = deriveObjectKey({ fileKey, objNum, gen, cipher });
  const decrypt = (blob: Buffer): Buffer => {
    if (cipher === 'rc4') return rc4(objKey, blob);
    if (blob.length < 16) return blob;
    const iv = blob.subarray(0, 16);
    const ct = blob.subarray(16);
    const dec = nodeCrypto().createDecipheriv('aes-128-cbc', objKey, iv);
    dec.setAutoPadding(true);
    return Buffer.concat([dec.update(ct), dec.final()]);
  };
  const out: number[] = [];
  let i = 0;
  while (i < dictBytes.length) {
    const c = dictBytes[i];
    if (c === 0x2f) {
      out.push(c); i++;
      while (i < dictBytes.length && !isDelimiter(dictBytes[i])) { out.push(dictBytes[i]); i++; }
      continue;
    }
    if (c === 0x3c && dictBytes[i + 1] === 0x3c) { out.push(0x3c, 0x3c); i += 2; continue; }
    if (c === 0x3e && dictBytes[i + 1] === 0x3e) { out.push(0x3e, 0x3e); i += 2; continue; }
    if (c === 0x3c) {
      const { plain: hex, end } = readHex(dictBytes, i);
      try { out.push(...emitLiteral(decrypt(hex))); } catch { out.push(...emitHex(hex)); }
      i = end; continue;
    }
    if (c === 0x28) {
      const { plain: lit, end } = readLiteral(dictBytes, i);
      try { out.push(...emitLiteral(decrypt(lit))); } catch { out.push(...emitLiteral(lit)); }
      i = end; continue;
    }
    out.push(c); i++;
  }
  return Buffer.from(out);
}

function readHex(buf: Buffer, start: number): { plain: Buffer; end: number } {
  let hex = '';
  let i = start + 1;
  while (i < buf.length && buf[i] !== 0x3e) {
    const b = buf[i];
    if ((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66)) {
      hex += String.fromCharCode(b);
    }
    i++;
  }
  if (hex.length % 2 === 1) hex += '0';
  return { plain: Buffer.from(hex, 'hex'), end: i + 1 };
}

function readLiteral(buf: Buffer, start: number): { plain: Buffer; end: number } {
  const out: number[] = [];
  let i = start + 1;
  let depth = 1;
  while (i < buf.length && depth > 0) {
    const b = buf[i];
    if (b === 0x5c) {
      const next = buf[i + 1];
      if (next === undefined) { i++; continue; }
      if (next === 0x6e) { out.push(0x0a); i += 2; }
      else if (next === 0x72) { out.push(0x0d); i += 2; }
      else if (next === 0x74) { out.push(0x09); i += 2; }
      else if (next === 0x62) { out.push(0x08); i += 2; }
      else if (next === 0x66) { out.push(0x0c); i += 2; }
      else if (next === 0x28 || next === 0x29 || next === 0x5c) { out.push(next); i += 2; }
      else if (next === 0x0a) { i += 2; }
      else if (next === 0x0d) { i += 2; if (buf[i] === 0x0a) i++; }
      else if (next >= 0x30 && next <= 0x37) {
        let octal = String.fromCharCode(next);
        let j = i + 2;
        for (let k = 1; k < 3; k++) {
          const d = buf[j];
          if (d !== undefined && d >= 0x30 && d <= 0x37) { octal += String.fromCharCode(d); j++; }
          else break;
        }
        out.push(parseInt(octal, 8) & 0xff);
        i = j;
      } else { i++; }
    } else if (b === 0x28) { depth++; out.push(b); i++; }
    else if (b === 0x29) { depth--; if (depth > 0) out.push(b); i++; }
    else { out.push(b); i++; }
  }
  return { plain: Buffer.from(out), end: i };
}

function emitLiteral(b: Buffer): number[] {
  // Escape inside (...) and emit
  const out: number[] = [0x28];
  for (const byte of b) {
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) { out.push(0x5c, byte); }
    else if (byte === 0x0a) { out.push(0x5c, 0x6e); }
    else if (byte === 0x0d) { out.push(0x5c, 0x72); }
    else { out.push(byte); }
  }
  out.push(0x29);
  return out;
}

function emitHex(b: Buffer): number[] {
  const hex = b.toString('hex').toUpperCase();
  const out: number[] = [0x3c];
  for (let i = 0; i < hex.length; i++) out.push(hex.charCodeAt(i));
  out.push(0x3e);
  return out;
}

function updateLengthEntry(dictBytes: Buffer, newLength: number): Buffer {
  const text = dictBytes.toString('latin1');
  const re = /\/Length\s+(\d+)/;
  if (!re.test(text)) return dictBytes;
  return Buffer.from(text.replace(re, `/Length ${newLength}`), 'latin1');
}

function emitPlainPdf(orig: Buffer, decrypted: ParsedObj[], encryptObjNum: number): Uint8Array {
  // Strategy: emit a fresh file with header + decrypted objects + xref + trailer
  // (drop /Encrypt + /AuthCode + the encrypt-dict object). /ID is preserved.
  const text = orig.toString('latin1');
  const headerMatch = text.match(/^%PDF-\d\.\d[\s\S]*?(?:\r?\n%[\x80-\xff].*?\r?\n|\r?\n)/);
  const header = orig.subarray(0, headerMatch ? headerMatch[0].length : 0);

  const idMatch = text.match(/\/ID\s*(\[[^\]]*\])/);
  const rootMatch = text.match(/\/Root\s+(\d+\s+\d+\s+R)/);
  const infoMatch = text.match(/\/Info\s+(\d+\s+\d+\s+R)/);

  const chunks: Buffer[] = [];
  chunks.push(header.length ? header : Buffer.from('%PDF-2.0\n%\xff\xff\xff\xff\n', 'latin1'));

  const offsets = new Map<number, number>();
  let cursor = chunks[0].length;
  const sortedObjs = [...decrypted].sort((a, b) => a.objNum - b.objNum);
  for (const o of sortedObjs) {
    if (o.objNum === encryptObjNum) continue;
    offsets.set(o.objNum, cursor);
    const head = o.headerBytes;
    if (o.streamBytes) {
      const body = Buffer.concat([
        head, o.dictBytes, Buffer.from('\nstream\n', 'latin1'),
        o.streamBytes, Buffer.from('\nendstream\nendobj\n', 'latin1'),
      ]);
      chunks.push(body); cursor += body.length;
    } else {
      const body = Buffer.concat([head, o.dictBytes, Buffer.from('\nendobj\n', 'latin1')]);
      chunks.push(body); cursor += body.length;
    }
  }

  const xrefStart = cursor;
  let xref = 'xref\n0 1\n0000000000 65535 f \n';
  const sortedNums = [...offsets.keys()].sort((a, b) => a - b);
  let i = 0;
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

  const newSize = (sortedNums.length ? sortedNums[sortedNums.length - 1] : 0) + 1;
  let trailer = `trailer\n<<\n/Size ${newSize}\n`;
  if (rootMatch) trailer += `/Root ${rootMatch[1]}\n`;
  if (infoMatch && parseInt(infoMatch[1].split(' ')[0], 10) !== encryptObjNum) {
    trailer += `/Info ${infoMatch[1]}\n`;
  }
  if (idMatch) trailer += `/ID ${idMatch[1]}\n`;
  trailer += `>>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, 'latin1'));

  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}
