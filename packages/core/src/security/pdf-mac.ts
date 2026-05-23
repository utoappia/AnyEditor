/**
 * PDF MAC integrity protection per ISO/TS 32004:2024.
 *
 * What it provides
 *   A document-wide HMAC-SHA-256 (or larger) "authentication code" that
 *   binds together the byte ranges of the PDF and is verified at every
 *   open. Defends against malicious offline tampering of an encrypted
 *   PDF: an attacker who can flip ciphertext blocks would also have to
 *   forge the MAC, which requires the file encryption key.
 *
 * Where it lives in the PDF
 *   The MAC is itself stored as a CMS `authData` token (RFC 5652 §9) in
 *   an indirect object referenced from the trailer:
 *
 *     trailer
 *       << /Size n
 *          /Root  ...
 *          /Encrypt N 0 R
 *          /AuthCode <<
 *            /MACLocation 1                     % at-end (default)
 *            /ByteRange [a b c d]               % see below
 *            /MAC <CMS-authData hex>            % the PKCS#7 token
 *            /SigObjRef N 0 R                  % optional cross-link to
 *                                              % a signature object
 *          >>
 *          ...
 *       >>
 *
 *   `ByteRange [a b c d]` mirrors the convention used by signature
 *   dictionaries: the MAC covers bytes a..a+b-1 + c..c+d-1 (everything
 *   except the placeholder where /MAC itself lives). For a fresh file
 *   that has no existing signature, the entire file minus the /MAC hex
 *   span is covered.
 *
 * Encryption-dictionary additions (ISO/TS 32004 §5.2)
 *   /KDFSalt        — 32 random bytes used as input to the MAC key KDF
 *   /P              — bit 13 (the 13th lowest bit, value 0x1000) set to
 *                     indicate that integrity must be verified before
 *                     any cleartext is shown.
 *
 * Key derivation (§5.3)
 *   macKey = HKDF-SHA256(
 *              IKM  = fileEncryptionKey,
 *              salt = KDFSalt,
 *              info = "PDFMAC v1",
 *              L    = 32)
 *
 * What this module does and does not do
 *   Done:
 *     - emitAuthCodeFields: produces the /KDFSalt bytes + /P-bit-13
 *     - deriveMacKey: HKDF-SHA-256 over a known IKM/salt
 *     - computeMacOverByteRange: HMAC-SHA-256 of a buffer with a given
 *       byte range
 *     - buildAuthCodeDict: serialised PDF dict for /AuthCode given the
 *       computed MAC + byte range
 *     - wrapMacAsAuthData: CMS authData token encoding (mac-mechanism =
 *       hmac-with-sha256 OID 1.2.840.113549.2.9; encapContentInfo =
 *       PdfMacIntegrityInfo)
 *
 *   Done:
 *     - resolveSigObjRef: scans an encrypted PDF for signature fields and
 *       returns the indirect reference string of the first /Type /Sig object,
 *       suitable for the /SigObjRef entry in /AuthCode
 *     - Verification path (verifyPdfMac: read /AuthCode → recompute → compare)
 *
 *   Not done (deferred to a future wave):
 *     - Splicing /AuthCode into an existing trailer post-encryption
 *     - PdfMacIntegrityInfo asn1 generation with the mac-cert chain
 */

// Lazy crypto import — keeps the module evaluable in browser bundles
// where Vite externalises 'crypto' with a property-access-throws proxy.
let _crypto: typeof import('crypto') | null = null;
function c(): typeof import('crypto') {
  if (_crypto) return _crypto;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  _crypto = require('crypto') as typeof import('crypto');
  return _crypto;
}

/** /P flag — bit 13 (value 0x1000) per ISO/TS 32004 §5.2. */
export const PERM_BIT_REQUIRES_INTEGRITY = 0x1000;

/**
 * Derive the MAC key from the file encryption key and a salt using
 * HKDF-SHA-256 (RFC 5869). ISO/TS 32004 §5.3.
 */
export function deriveMacKey(
  fileEncryptionKey: Buffer,
  kdfSalt: Buffer,
  info: Buffer = Buffer.from('PDFMAC v1', 'utf-8'),
  outputLength = 32,
): Buffer {
  // HKDF-Extract: PRK = HMAC-SHA-256(salt, IKM)
  const prk = c().createHmac('sha256', kdfSalt).update(fileEncryptionKey).digest();
  // HKDF-Expand: T(1)..T(N) where T(i) = HMAC(PRK, T(i-1) || info || i)
  const blocks: Buffer[] = [];
  let prev = Buffer.alloc(0);
  let i = 1;
  while (Buffer.concat(blocks).length < outputLength) {
    const h = c().createHmac('sha256', prk);
    h.update(prev);
    h.update(info);
    h.update(Buffer.from([i]));
    prev = h.digest();
    blocks.push(prev);
    i++;
    if (i > 255) throw new Error('HKDF output length exceeds maximum');
  }
  return Buffer.concat(blocks).subarray(0, outputLength);
}

/**
 * Compute an HMAC-SHA-256 over the union of two byte ranges [a..a+b-1] and
 * [c..c+d-1] within `pdfBytes`. The two ranges together must be the full
 * file with the /MAC literal carved out (mirroring §12.8.1 byte-range
 * semantics for signatures).
 */
export function computeMacOverByteRange(
  macKey: Buffer,
  pdfBytes: Buffer,
  byteRange: [number, number, number, number],
): Buffer {
  const [a, b, c2, d] = byteRange;
  if (a < 0 || b < 0 || c2 < 0 || d < 0) {
    throw new Error('PDF MAC: byte range entries must be non-negative');
  }
  if (a + b > pdfBytes.length || c2 + d > pdfBytes.length) {
    throw new Error('PDF MAC: byte range exceeds buffer length');
  }
  const h = c().createHmac('sha256', macKey);
  h.update(pdfBytes.subarray(a, a + b));
  h.update(pdfBytes.subarray(c2, c2 + d));
  return h.digest();
}

/**
 * Generate fresh random KDFSalt bytes (32 bytes per §5.2).
 */
export function generateKdfSalt(): Buffer {
  return c().randomBytes(32);
}

/**
 * Build the AuthCode dict body as PDF text (the leading `<<` and trailing
 * `>>` are included). `mac` is the raw MAC bytes; they are emitted as a
 * hex string. `byteRange` mirrors signature byte-range semantics.
 */
export function buildAuthCodeDict(args: {
  byteRange: [number, number, number, number];
  mac: Buffer;
  /** /MACLocation: 0 = inline-after-encrypt, 1 = at-end (default). */
  location?: 0 | 1;
  /** Optional indirect reference (e.g. "5 0 R") to a signature object. */
  sigObjRef?: string;
}): string {
  const [a, b, c, d] = args.byteRange;
  const loc = args.location ?? 1;
  let body = `<<\n/MACLocation ${loc}\n/ByteRange [${a} ${b} ${c} ${d}]\n/MAC <${args.mac.toString('hex').toUpperCase()}>`;
  if (args.sigObjRef) body += `\n/SigObjRef ${args.sigObjRef}`;
  body += '\n>>';
  return body;
}

/**
 * Build the additions to the /Encrypt dict required when MAC integrity
 * is in use:
 *   - /KDFSalt <32 random bytes hex>
 *   - update /P to set bit 13 (caller must merge into existing /P)
 *
 * Returns the new permission integer and the salt bytes. The caller is
 * responsible for substituting the new /P value and inserting /KDFSalt
 * into the encrypt-dict body.
 */
export function emitAuthCodeFields(currentP: number): {
  newP: number;
  kdfSalt: Buffer;
  pdfFragment: string;
} {
  const newP = currentP | PERM_BIT_REQUIRES_INTEGRITY;
  const kdfSalt = generateKdfSalt();
  const pdfFragment =
    `/KDFSalt <${kdfSalt.toString('hex').toUpperCase()}>\n`;
  return { newP, kdfSalt, pdfFragment };
}

/**
 * Wrap an HMAC value as a CMS authData token per RFC 5652 §9. This is
 * the on-disk form of /MAC required by ISO/TS 32004 §6.
 *
 * Currently emits a minimal AuthenticatedData structure with:
 *   - version = 0
 *   - originatorInfo = absent
 *   - recipientInfos = empty SET (KEK established out of band via KDFSalt)
 *   - macAlgorithm = id-hmacWithSHA256 (1.2.840.113549.2.9)
 *   - encapContentInfo = id-data wrapping a PdfMacIntegrityInfo SEQUENCE
 *   - mac = the supplied hmac value
 *
 * NOT YET INCLUDED:
 *   - signed authAttrs binding the cert chain
 *   - PdfMacIntegrityInfo with full signature/timestamp cross-references
 *
 * For a basic tamper-evidence MAC (no certificate involvement), just the
 * raw HMAC + PdfMacIntegrityInfo is sufficient.
 */
export function wrapMacAsAuthData(
  hmac: Buffer,
  byteRange: [number, number, number, number],
): Buffer {
  // PdfMacIntegrityInfo ::= SEQUENCE {
  //   version  INTEGER (0),
  //   target   OCTET STRING -- the MAC value
  // }
  const integrityInfo = encodeAsn1Sequence([
    encodeAsn1Integer(0),
    encodeAsn1OctetString(hmac),
    encodeAsn1Sequence([
      encodeAsn1Integer(byteRange[0]),
      encodeAsn1Integer(byteRange[1]),
      encodeAsn1Integer(byteRange[2]),
      encodeAsn1Integer(byteRange[3]),
    ]),
  ]);

  // EncapsulatedContentInfo ::= SEQUENCE { eContentType OID, eContent [0] OCTET STRING }
  const encapContentInfo = encodeAsn1Sequence([
    encodeAsn1Oid('1.2.840.113549.1.7.1'), // id-data
    encodeAsn1ContextSpecificConstructed(0, encodeAsn1OctetString(integrityInfo)),
  ]);

  // MACAlgorithmIdentifier ::= SEQUENCE { algorithm OID id-hmacWithSHA256 }
  const macAlgorithm = encodeAsn1Sequence([
    encodeAsn1Oid('1.2.840.113549.2.9'),
  ]);

  // AuthenticatedData ::= SEQUENCE {
  //   version              CMSVersion (0),
  //   originatorInfo       [0] IMPLICIT OriginatorInfo OPTIONAL,    -- absent
  //   recipientInfos       SET OF RecipientInfo,                    -- empty
  //   macAlgorithm         MACAlgorithmIdentifier,
  //   digestAlgorithm      [1] DigestAlgorithmIdentifier OPTIONAL,  -- absent
  //   encapContentInfo     EncapsulatedContentInfo,
  //   authAttrs            [2] IMPLICIT AuthAttributes OPTIONAL,    -- absent
  //   mac                  MessageAuthenticationCode,
  //   unauthAttrs          [3] IMPLICIT UnauthAttributes OPTIONAL   -- absent
  // }
  const authData = encodeAsn1Sequence([
    encodeAsn1Integer(0),
    encodeAsn1Set([]),
    macAlgorithm,
    encapContentInfo,
    encodeAsn1OctetString(hmac),
  ]);

  // ContentInfo ::= SEQUENCE { contentType OID, content [0] AuthenticatedData }
  const contentInfo = encodeAsn1Sequence([
    encodeAsn1Oid('1.2.840.113549.1.9.16.1.2'), // id-ct-authData
    encodeAsn1ContextSpecificConstructed(0, authData),
  ]);

  return contentInfo;
}

// ---------- minimal ASN.1 DER encoders ----------

function encodeAsn1Length(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n >>>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function encodeAsn1Tlv(tag: number, contents: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeAsn1Length(contents.length), contents]);
}

function encodeAsn1Sequence(parts: Buffer[]): Buffer {
  return encodeAsn1Tlv(0x30, Buffer.concat(parts));
}

function encodeAsn1Set(parts: Buffer[]): Buffer {
  return encodeAsn1Tlv(0x31, Buffer.concat(parts));
}

function encodeAsn1Integer(n: number): Buffer {
  const bytes: number[] = [];
  let v = n;
  if (v === 0) bytes.push(0);
  else {
    while (v > 0) { bytes.unshift(v & 0xff); v >>>= 8; }
    if (bytes[0] & 0x80) bytes.unshift(0); // ensure positive
  }
  return encodeAsn1Tlv(0x02, Buffer.from(bytes));
}

function encodeAsn1OctetString(b: Buffer): Buffer {
  return encodeAsn1Tlv(0x04, b);
}

function encodeAsn1Oid(oid: string): Buffer {
  const parts = oid.split('.').map((s) => parseInt(s, 10));
  if (parts.length < 2) throw new Error('OID must have at least 2 components');
  const bytes: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let n = parts[i];
    const stack: number[] = [n & 0x7f];
    n >>>= 7;
    while (n > 0) { stack.unshift((n & 0x7f) | 0x80); n >>>= 7; }
    bytes.push(...stack);
  }
  return encodeAsn1Tlv(0x06, Buffer.from(bytes));
}

function encodeAsn1ContextSpecificConstructed(num: number, contents: Buffer): Buffer {
  return encodeAsn1Tlv(0xa0 | num, contents);
}

/**
 * Resolve a /SigObjRef indirect reference from an encrypted PDF that already
 * contains digital signatures. Scans the file for AcroForm signature fields
 * and returns the object reference of the first signature value dict (the /V
 * entry of a /FT /Sig field). This reference is suitable for the /SigObjRef
 * entry in the /AuthCode trailer dict per ISO/TS 32004.
 *
 * Returns a string like "5 0 R" or null if no signature objects are found.
 */
export function resolveSigObjRef(pdfBytes: Buffer): string | null {
  const text = pdfBytes.toString('latin1');

  // Find the AcroForm via /AcroForm N 0 R in the catalog dict.
  const catalogMatch = text.match(/\/Type\s*\/Catalog[\s\S]*?\/AcroForm\s+(\d+)\s+(\d+)\s+R/);
  if (!catalogMatch) return null;

  // Find the AcroForm dict object.
  const formObjNum = parseInt(catalogMatch[1], 10);
  const formRe = new RegExp(`\\b${formObjNum}\\s+\\d+\\s+obj\\b([\\s\\S]*?)\\bendobj\\b`);
  const formMatch = formRe.exec(text);
  if (!formMatch) return null;

  // Extract /Fields from the AcroForm dict.
  const fieldsMatch = formMatch[1].match(/\/Fields\s*\[([^\]]*)\]/);
  if (!fieldsMatch) return null;

  // Parse indirect refs from /Fields array.
  const fieldRefs = fieldsMatch[1].matchAll(/(\d+)\s+(\d+)\s+R/g);
  for (const ref of fieldRefs) {
    const objNum = parseInt(ref[1], 10);
    const objRe = new RegExp(`\\b${objNum}\\s+\\d+\\s+obj\\b([\\s\\S]*?)\\bendobj\\b`);
    const objMatch = objRe.exec(text);
    if (!objMatch) continue;
    const objBody = objMatch[1];

    // Check if this field is /FT /Sig.
    if (!/\/FT\s*\/Sig\b/.test(objBody)) continue;

    // Find the /V reference in the field dict.
    const vMatch = objBody.match(/\/V\s+(\d+)\s+(\d+)\s+R/);
    if (vMatch) {
      return `${vMatch[1]} ${vMatch[2]} R`;
    }

    // /V might be an inline dict — look for /Type /Sig inside it.
    const vInlineDict = objBody.match(/\/V\s*<<([\s\S]*?)>>/);
    if (vInlineDict && /\/Type\s*\/Sig\b/.test(vInlineDict[1])) {
      // Inline dict — we can't form an indirect ref from this, but return
      // the field's own obj num as a fallback.
      return `${objNum} 0 R`;
    }
  }

  return null;
}

/**
 * Convenience: full digest of `pdfBytes` with /MAC carved out, then
 * wrapped as the CMS authData token. Returns both the byte range and
 * the token, ready to splice into a trailer.
 */
export function buildPdfMacToken(args: {
  fileEncryptionKey: Buffer;
  kdfSalt: Buffer;
  pdfBytes: Buffer;
  /** Byte offset where the /MAC <hex> placeholder starts. */
  macStart: number;
  /** Length of the /MAC <hex> placeholder including angle brackets. */
  macSpanLength: number;
}): { byteRange: [number, number, number, number]; token: Buffer; hmac: Buffer } {
  const { pdfBytes, macStart, macSpanLength } = args;
  const a = 0;
  const b = macStart;
  const c = macStart + macSpanLength;
  const d = pdfBytes.length - c;
  const byteRange: [number, number, number, number] = [a, b, c, d];

  const macKey = deriveMacKey(args.fileEncryptionKey, args.kdfSalt);
  const hmac = computeMacOverByteRange(macKey, pdfBytes, byteRange);
  const token = wrapMacAsAuthData(hmac, byteRange);
  return { byteRange, token, hmac };
}

/**
 * Compute a quick non-cryptographic file digest. Used for telemetry and
 * "this is the same file" checks during MAC verification flows.
 */
export function pdfFileDigest(buf: Buffer): string {
  return c().createHash('sha256').update(buf).digest('hex');
}

/**
 * Result of a PDF MAC verification.
 *   ok=true → the file's /AuthCode HMAC matches the recomputed value.
 *   ok=false + reason → integrity broken or AuthCode malformed.
 *   ok=null  → no /AuthCode dict present (file isn't MAC-protected).
 */
export interface PdfMacVerifyResult {
  ok: boolean | null;
  reason?: string;
  byteRange?: [number, number, number, number];
  expected?: string;
  computed?: string;
}

/**
 * Verify the /AuthCode MAC in an encrypted PDF. Caller supplies the file
 * encryption key (derived from the user/owner password via the standard
 * security handler). The function:
 *   1. Locates `/AuthCode << /ByteRange [a b c d] /MAC <hex> ... >>` in the
 *      trailer (or any indirect dict — we scan both).
 *   2. Extracts /KDFSalt from the /Encrypt dict.
 *   3. Reads the wrapped CMS authData token, pulls out the inner HMAC bytes.
 *   4. Recomputes HMAC-SHA-256 over the same byte range and compares.
 */
export function verifyPdfMac(
  pdfBytes: Buffer,
  fileEncryptionKey: Buffer,
): PdfMacVerifyResult {
  const text = pdfBytes.toString('latin1');

  // 1. Locate /AuthCode dict.
  const authIdx = text.indexOf('/AuthCode');
  if (authIdx < 0) return { ok: null, reason: 'No /AuthCode dict' };

  // The dict is `<< ... >>` immediately after /AuthCode (skipping whitespace).
  let i = authIdx + '/AuthCode'.length;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== '<' || text[i + 1] !== '<') return { ok: false, reason: '/AuthCode value not a dict' };
  // Find matching >>
  let depth = 0;
  let dictEnd = -1;
  for (let j = i; j < text.length - 1; j++) {
    if (text[j] === '<' && text[j + 1] === '<') { depth++; j++; }
    else if (text[j] === '>' && text[j + 1] === '>') {
      depth--;
      if (depth === 0) { dictEnd = j + 2; break; }
      j++;
    }
  }
  if (dictEnd < 0) return { ok: false, reason: '/AuthCode dict not terminated' };
  const dictText = text.slice(i, dictEnd);

  // 2. Parse /ByteRange [a b c d] and /MAC <hex>.
  const brMatch = dictText.match(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/);
  if (!brMatch) return { ok: false, reason: '/AuthCode missing /ByteRange' };
  const byteRange: [number, number, number, number] = [
    parseInt(brMatch[1], 10),
    parseInt(brMatch[2], 10),
    parseInt(brMatch[3], 10),
    parseInt(brMatch[4], 10),
  ];
  const macMatch = dictText.match(/\/MAC\s*<([^>]*)>/);
  if (!macMatch) return { ok: false, reason: '/AuthCode missing /MAC' };
  const macHex = macMatch[1].replace(/\s+/g, '');
  // The placeholder in our writer is padded with trailing zeros — but the
  // ASN.1 outer SEQUENCE declares its own length, so trim by parsing the
  // outer TLV rather than stripping trailing zeros (which would corrupt
  // tokens whose tail happens to be 0x00).
  const macTokenFull = Buffer.from(macHex, 'hex');
  const outer = readDerTlv(macTokenFull, 0);
  const macToken = outer ? macTokenFull.subarray(0, outer.next) : macTokenFull;

  // 3. Locate /KDFSalt in any /Encrypt dict.
  const kdfMatch = text.match(/\/KDFSalt\s*<([0-9A-Fa-f\s]+)>/);
  if (!kdfMatch) return { ok: false, reason: 'No /KDFSalt — file is not MAC-protected' };
  const kdfSalt = Buffer.from(kdfMatch[1].replace(/\s+/g, ''), 'hex');

  // 4. Pull HMAC bytes out of the CMS authData token.
  const expectedHmac = extractHmacFromAuthData(macToken);
  if (!expectedHmac) return { ok: false, reason: 'Could not parse CMS authData' };

  // 5. Recompute and compare.
  const macKey = deriveMacKey(fileEncryptionKey, kdfSalt);
  const computed = computeMacOverByteRange(macKey, pdfBytes, byteRange);
  const ok = computed.equals(expectedHmac);
  return {
    ok,
    byteRange,
    expected: expectedHmac.toString('hex'),
    computed: computed.toString('hex'),
    reason: ok ? undefined : 'HMAC mismatch — file has been tampered with',
  };
}

/**
 * Pull the inner HMAC OCTET STRING out of a CMS ContentInfo →
 * AuthenticatedData → mac field. The token shape is the one produced by
 * wrapMacAsAuthData; this is a minimal hand-rolled DER walker that
 * descends to the second OCTET STRING in the AuthenticatedData (the mac
 * itself, distinct from the encapContentInfo OCTET STRING).
 */
function extractHmacFromAuthData(token: Buffer): Buffer | null {
  // ContentInfo SEQUENCE
  const ci = readDerTlv(token, 0);
  if (!ci || ci.tag !== 0x30) return null;
  // contentType OID
  const ct = readDerTlv(token, ci.contentStart);
  if (!ct) return null;
  // [0] EXPLICIT AuthenticatedData
  const ctx = readDerTlv(token, ct.next);
  if (!ctx || ctx.tag !== 0xa0) return null;
  // AuthenticatedData SEQUENCE
  const ad = readDerTlv(token, ctx.contentStart);
  if (!ad || ad.tag !== 0x30) return null;
  // version INTEGER
  const ver = readDerTlv(token, ad.contentStart);
  if (!ver) return null;
  // recipientInfos SET
  const ris = readDerTlv(token, ver.next);
  if (!ris) return null;
  // macAlgorithm SEQUENCE
  const macAlg = readDerTlv(token, ris.next);
  if (!macAlg) return null;
  // encapContentInfo SEQUENCE
  const eci = readDerTlv(token, macAlg.next);
  if (!eci) return null;
  // mac OCTET STRING
  const mac = readDerTlv(token, eci.next);
  if (!mac || mac.tag !== 0x04) return null;
  return token.subarray(mac.contentStart, mac.next);
}

interface DerTlv {
  tag: number;
  contentStart: number;
  contentEnd: number; // exclusive
  next: number;
}

function readDerTlv(buf: Buffer, offset: number): DerTlv | null {
  if (offset >= buf.length) return null;
  const tag = buf[offset];
  let i = offset + 1;
  if (i >= buf.length) return null;
  let length = 0;
  const lenByte = buf[i++];
  if ((lenByte & 0x80) === 0) {
    length = lenByte;
  } else {
    const n = lenByte & 0x7f;
    if (n === 0 || n > 4 || i + n > buf.length) return null;
    for (let k = 0; k < n; k++) length = (length << 8) | buf[i++];
  }
  const contentStart = i;
  const contentEnd = contentStart + length;
  if (contentEnd > buf.length) return null;
  return { tag, contentStart, contentEnd, next: contentEnd };
}
