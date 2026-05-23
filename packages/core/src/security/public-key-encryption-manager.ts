import { PDFName } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Public-key encryption per ISO 32000-2:2020 §7.6.5.
 *
 * Public-key encryption uses /Filter /Adobe.PubSec instead of the standard
 * security handler. Each authorised recipient has their own PKCS#7
 * EnvelopedData blob in the /Recipients array; their corresponding private
 * key can decrypt it to recover a 24-byte plaintext containing:
 *   - 4 bytes: per-recipient permission bits
 *   - 20 bytes: file encryption key seed (used to derive the file key)
 *
 * SubFilters:
 *   /adbe.pkcs7.s3 — RC4 40-bit (deprecated in PDF 2.0)
 *   /adbe.pkcs7.s4 — RC4 128-bit / AES-128 (deprecated in PDF 2.0)
 *   /adbe.pkcs7.s5 — AES-256 (PDF 2.0 modern)
 *
 * This manager READS the structure of public-key encrypted PDFs so callers
 * can inspect / display recipient info, expected algorithms, and per-
 * recipient permissions. WRITING (enrollment of new recipients with
 * X.509 certificates and CMS EnvelopedData construction) is deferred —
 * it requires recipient cert parsing + ECDH-ES or RSA key wrapping +
 * symmetric file-key generation, all of which is substantial.
 *
 * Decryption is delegated to pdfjs which has full public-key support;
 * this module only inspects the catalog/encrypt structure.
 */

export type PubSecSubFilter = 'adbe.pkcs7.s3' | 'adbe.pkcs7.s4' | 'adbe.pkcs7.s5';

export interface PubSecRecipient {
  /** Index in the /Recipients array. */
  index: number;
  /** Raw DER bytes of the PKCS#7 EnvelopedData for this recipient. */
  envelopeBytes: Uint8Array;
  /**
   * Best-effort surface of the recipient identity (issuer/serial). Decoded
   * from the EnvelopedData's RecipientInfo when possible, null when the
   * format is non-standard.
   */
  recipientIdentifier: {
    issuerCommonName?: string;
    serialNumberHex?: string;
  } | null;
}

export interface PubSecEncryptionInfo {
  /** /Filter — always 'Adobe.PubSec' for public-key. */
  filter: 'Adobe.PubSec';
  /** /SubFilter — the encryption algorithm family. */
  subFilter: PubSecSubFilter;
  /** /V — algorithm version (1, 2, 4, 5). */
  v: number;
  /** /Length — key length in bits. */
  length?: number;
  /** All Recipients across all crypt filters (deduplicated by envelope bytes). */
  recipients: PubSecRecipient[];
  /** /CF crypt-filter dict by name → CFM and Recipients indices. */
  cryptFilters: Array<{
    name: string;
    cfm: string;
    /** Indices into the top-level recipients[] array. */
    recipientIndices: number[];
    /** /AuthEvent — DocOpen | EFOpen. */
    authEvent?: 'DocOpen' | 'EFOpen';
    /** Per-stream / per-string filter selection: name from /StmF or /StrF. */
    isDefault?: boolean;
  }>;
  /** /StmF — default crypt filter for streams. */
  stmF?: string;
  /** /StrF — default crypt filter for strings. */
  strF?: string;
  /** /EFF — default crypt filter for embedded files. */
  eff?: string;
  /** /DefEmbeddedFile — default crypt filter for embedded file streams (§7.6.4). */
  defEmbeddedFile?: string;
}

/**
 * Per-recipient permission bits for public-key encryption per
 * ISO 32000-2:2020 §7.6.5.2 Table 24. These live as a 4-byte flag word
 * inside each recipient's CMS-decrypted plaintext (preceding the 20-byte
 * file-encryption-key seed). Bit indices are 1-based per spec; bit 1 is
 * reserved (must be 1) and not present in the named flags.
 */
export const PUBKEY_PERMISSION_FLAGS = {
  /** Bit 2 — change encryption (the top-level recipient permission). */
  ChangeEncryption:        1 << 1,
  /** Bit 3 — printing (low-quality if bit 12 not set). */
  Print:                   1 << 2,
  /** Bit 4 — modify document content. */
  Modify:                  1 << 3,
  /** Bit 5 — copy/extract text and graphics. */
  Copy:                    1 << 4,
  /** Bit 6 — add or modify annotations + fill forms. */
  AnnotateAndFillForms:    1 << 5,
  /** Bit 9 — fill in form fields only (when bit 6 is clear). */
  FillForms:               1 << 8,
  /**
   * Bit 10 — historical accessibility-extract permission. PDF 2.0
   * deprecates control over this and requires it to be set to 1 for
   * conforming files (§7.6.3.2).
   */
  AccessibilityExtract:    1 << 9,
  /** Bit 11 — assemble document (rotate, insert/delete pages). */
  Assemble:                1 << 10,
  /** Bit 12 — print high-quality (requires bit 3 also set). */
  PrintHighQuality:        1 << 11,
} as const;

export type PubKeyPermissionName = keyof typeof PUBKEY_PERMISSION_FLAGS;

export class PublicKeyEncryptionManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Inspect the trailer /Encrypt dict. Returns null when the document
   * is unencrypted OR uses the standard security handler (§7.6.4) rather
   * than public-key.
   */
  read(): PubSecEncryptionInfo | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };

    const encryptRef = (ctx as any).trailerInfo?.Encrypt;
    if (!encryptRef) return null;
    const encDict = lookup(encryptRef);
    if (!encDict?.entries) return null;

    const filter = this.toName(this.dictGet(encDict, '/Filter'));
    if (filter !== 'Adobe.PubSec') return null;

    const subFilter = this.toName(this.dictGet(encDict, '/SubFilter'));
    if (subFilter !== 'adbe.pkcs7.s3' && subFilter !== 'adbe.pkcs7.s4' && subFilter !== 'adbe.pkcs7.s5') {
      return null;
    }

    const v = this.toNum(this.dictGet(encDict, '/V')) ?? 0;
    const length = this.toNum(this.dictGet(encDict, '/Length')) ?? undefined;

    // Collect recipients across all crypt filters and the top-level dict.
    // Newer (V=4/5) PDFs put /Recipients on the /CF /<name> sub-dicts;
    // older V=1/2 put it on the top-level encrypt dict.
    const recipients: PubSecRecipient[] = [];
    const seenEnvelopes = new Set<string>();
    const addRecipients = (arr: any): number[] => {
      const indices: number[] = [];
      if (!arr || !(arr as any).array) return indices;
      for (const entry of (arr as any).array) {
        const bytes = this.parseHexOrLiteralBytes(entry);
        if (!bytes) continue;
        const key = Buffer.from(bytes).toString('base64');
        const existingIdx = recipients.findIndex((r) => Buffer.from(r.envelopeBytes).toString('base64') === key);
        if (existingIdx >= 0) {
          indices.push(existingIdx);
          continue;
        }
        if (seenEnvelopes.has(key)) continue;
        seenEnvelopes.add(key);
        const idx = recipients.length;
        recipients.push({
          index: idx,
          envelopeBytes: bytes,
          recipientIdentifier: this.tryExtractRecipientIdentifier(bytes),
        });
        indices.push(idx);
      }
      return indices;
    };

    // Top-level /Recipients (V=1/2)
    addRecipients(lookup(this.dictGet(encDict, '/Recipients')));

    // /CF crypt filters (V=4/5)
    const cryptFilters: PubSecEncryptionInfo['cryptFilters'] = [];
    const cf = lookup(this.dictGet(encDict, '/CF'));
    if (cf?.entries) {
      const stmF = this.toName(this.dictGet(encDict, '/StmF')) ?? undefined;
      const strF = this.toName(this.dictGet(encDict, '/StrF')) ?? undefined;
      for (const [name, ref] of cf.entries()) {
        const cfDict = lookup(ref);
        if (!cfDict?.entries) continue;
        const filterName = String(name).replace(/^\//, '');
        const cfm = this.toName(this.dictGet(cfDict, '/CFM')) ?? 'None';
        const ae = this.toName(this.dictGet(cfDict, '/AuthEvent'));
        const recipientArr = lookup(this.dictGet(cfDict, '/Recipients'));
        const recIndices = addRecipients(recipientArr);
        cryptFilters.push({
          name: filterName,
          cfm,
          recipientIndices: recIndices,
          authEvent: ae === 'DocOpen' || ae === 'EFOpen' ? ae : undefined,
          isDefault: filterName === stmF || filterName === strF,
        });
      }
    }

    return {
      filter: 'Adobe.PubSec',
      subFilter,
      v,
      length,
      recipients,
      cryptFilters,
      stmF: this.toName(this.dictGet(encDict, '/StmF')) ?? undefined,
      strF: this.toName(this.dictGet(encDict, '/StrF')) ?? undefined,
      eff: this.toName(this.dictGet(encDict, '/EFF')) ?? undefined,
      defEmbeddedFile: this.toName(this.dictGet(encDict, '/DefEmbeddedFile')) ?? undefined,
    };
  }

  // ---------- helpers ----------

  /**
   * Best-effort decode of a PKCS#7 EnvelopedData to surface the first
   * RecipientInfo's issuer common name + serial number. This lets the UI
   * say "encrypted for CN=Alice" without doing key wrapping.
   *
   * EnvelopedData per RFC 5652:
   *   ContentInfo { OID id-envelopedData, [0] EXPLICIT EnvelopedData }
   *   EnvelopedData { version, originatorInfo?, recipientInfos SET OF, ... }
   *   recipientInfos[i] = ktri (KeyTransRecipientInfo) | ... :
   *     ktri { version, rid (issuerAndSerialNumber | subjectKeyIdentifier),
   *            keyEncryptionAlgorithm, encryptedKey }
   */
  private tryExtractRecipientIdentifier(envelope: Uint8Array): PubSecRecipient['recipientIdentifier'] {
    try {
      // Use node-forge to walk the ASN.1
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const forge: any = require('node-forge');
      const A = forge.asn1;
      const buf = (forge as any).util.createBuffer(Buffer.from(envelope).toString('binary'));
      const ci = A.fromDer(buf);
      // ContentInfo.value = [OID, [0] EXPLICIT EnvelopedData]
      const ciChildren = (ci as any).value;
      const ed = ciChildren[1]?.value?.[0];
      if (!ed) return null;
      // EnvelopedData.value = [version, recipientInfos | originatorInfo, ...]
      const edChildren = (ed as any).value as any[];
      // Find first SET OF recipientInfos
      let recipientInfos: any = null;
      for (const child of edChildren) {
        if (child.tagClass === A.Class.UNIVERSAL && child.type === A.Type.SET) {
          recipientInfos = child;
          break;
        }
      }
      if (!recipientInfos?.value?.length) return null;
      const ktri = recipientInfos.value[0];
      // KeyTransRecipientInfo: { version, rid, keyEncryptionAlgorithm, encryptedKey }
      const kc = ktri.value as any[];
      const rid = kc[1];
      // rid is either: SEQUENCE issuerAndSerialNumber, OR [0] subjectKeyIdentifier
      if (rid?.tagClass === A.Class.UNIVERSAL && rid?.type === A.Type.SEQUENCE) {
        // issuerAndSerialNumber: { Name, INTEGER serialNumber }
        const issuerAsn1 = rid.value[0];
        const serialAsn1 = rid.value[1];
        let issuerCN: string | undefined;
        try {
          const dn = forge.pki.RDNAttributesAsArray((issuerAsn1 as any));
          const cnAttr = dn?.find((a: any) => a?.shortName === 'CN' || a?.name === 'commonName');
          if (cnAttr?.value) issuerCN = cnAttr.value;
        } catch { /* fall through */ }
        const serialBytes = (serialAsn1 as any).value;
        let serialHex: string | undefined;
        if (typeof serialBytes === 'string') {
          serialHex = Buffer.from(serialBytes, 'binary').toString('hex').toUpperCase();
        }
        return { issuerCommonName: issuerCN, serialNumberHex: serialHex };
      }
      return null;
    } catch {
      return null;
    }
  }

  private parseHexOrLiteralBytes(o: any): Uint8Array | null {
    if (!o) return null;
    const s = String(o);
    const hex = s.match(/^<([0-9a-fA-F\s]*)>$/);
    if (hex) {
      const clean = hex[1].replace(/\s+/g, '');
      if (clean.length % 2 !== 0) return null;
      return new Uint8Array(Buffer.from(clean, 'hex'));
    }
    const lit = s.match(/^\(([\s\S]*)\)$/);
    if (lit) return new Uint8Array(Buffer.from(lit[1], 'latin1'));
    return null;
  }

  private dictGet(dict: any, key: string): any {
    if (!dict?.entries) return undefined;
    return dict.entries().find((e: any[]) => e[0].toString() === key)?.[1];
  }

  private toName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }
}
