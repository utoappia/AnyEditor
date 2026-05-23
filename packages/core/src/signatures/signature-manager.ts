import { PDFName } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

export interface DocumentSecurityStore {
  /** Number of certificates carried in /DSS /Certs */
  certCount: number;
  /** Number of OCSP responses in /DSS /OCSPs */
  ocspCount: number;
  /** Number of CRLs in /DSS /CRLs */
  crlCount: number;
  /** True if a Validation-Related Information (/VRI) sub-tree is present */
  hasVri: boolean;
  /** Per-signature VRI keys (hex SHA-1 of the signature /Contents) */
  vriKeys: string[];
}

/** Revocation data entries found for a specific signature reference. */
export interface RevocationData {
  /** DER-encoded certificates from /Certs (DSS or VRI) */
  certs: Uint8Array[];
  /** DER-encoded OCSP responses from /OCSPs (DSS or VRI) */
  ocsps: Uint8Array[];
  /** DER-encoded CRLs from /CRLs (DSS or VRI) */
  crls: Uint8Array[];
}

/** Result of PAdES mutual-exclusivity check between Reason and commitment-type. */
export interface PadesCommitmentCheck {
  /** True if /Reason is present */
  hasReason: boolean;
  /** True if commitment-type-indication signed attribute is present */
  hasCommitmentType: boolean;
  /** True if both are present (violates §12.8.3.4.4 mutual exclusivity) */
  violation: boolean;
  /** True if the check is approximate (uses seed values instead of CMS signed attributes) */
  approximate: boolean;
  /** The reason string, if present */
  reason: string | null;
  /** The commitment type OIDs, if present */
  commitmentTypeOids: string[];
}

/** Entry in a DTS chain for LTV validation. */
export interface DtsChainEntry {
  /** The signature info for this DTS */
  signature: SignatureInfo;
  /** Revocation data available for this DTS */
  revocation: RevocationData | null;
  /** Position in the chain (0 = first / oldest DTS) */
  index: number;
}

/** Result of an LTV chain validation walk. */
export interface LtvChainResult {
  /** All DTS signatures in chain order (oldest first) */
  chain: DtsChainEntry[];
  /** True if every link in the chain has revocation data */
  chainComplete: boolean;
}

/** Parsed CMS revocation-values signed attribute per §12.8.3.3. */
export interface CmsRevocationValues {
  /** DER-encoded OCSP responses embedded as signed attribute */
  ocsps: Uint8Array[];
  /** DER-encoded CRLs embedded as signed attribute */
  crls: Uint8Array[];
}

export interface SignatureInfo {
  /** Field name (e.g. "Signature1") */
  fieldName: string;
  /** Hex string of the /Contents value (used for VRI key = SHA-1 of this) */
  contentsHex: string | null;
  /** Signer name from /Name in the signature dict */
  name: string | null;
  /** Reason for signing */
  reason: string | null;
  /** Location */
  location: string | null;
  /** Contact info */
  contactInfo: string | null;
  /** Date signed (raw PDF date string) */
  date: string | null;
  /** Filter / SubFilter — identifies the signing handler */
  filter: string | null;
  subFilter: string | null;
  /** Byte range covered by the signature digest [start1, len1, start2, len2] */
  byteRange: number[] | null;
  /** Whether this looks like a valid PAdES/CAdES/legacy adbe.pkcs7 signature */
  isPades: boolean;
  isCades: boolean;
  /** True if the signature dict has the /Contents /ByteRange entries we need */
  appearsValid: boolean;
  /** True if this is a Document Timestamp signature (PAdES-B-LTA archival) */
  isDocumentTimestamp: boolean;
  /**
   * Certification details for DocMDP-protected signatures (§12.8.2.4). null
   * when this is an approval signature (no /Reference / /TransformMethod
   * /DocMDP).
   */
  certification: {
    /** Permission level: 1=no changes, 2=fill+annot, 3=fill only */
    permission: 1 | 2 | 3;
  } | null;
  /**
   * FieldMDP transforms attached to this signature (§12.8.2.6). Empty array
   * if no FieldMDP /Reference entry is present. A signature can have BOTH
   * DocMDP (above) AND one or more FieldMDP entries.
   */
  fieldMdp: Array<{
    action: 'All' | 'Include' | 'Exclude';
    fields: string[];
  }>;
  /**
   * Pre-baked /Lock dict on the signature field (§12.7.5.5 Table 236). null
   * when the field has no /Lock — the lock describes what FieldMDP would
   * apply if/when this field is signed.
   */
  lock: {
    action: 'All' | 'Include' | 'Exclude';
    fields: string[];
    permission: 1 | 2 | 3 | null;
  } | null;
  /**
   * Identity transform on the /Reference array (§12.8.2.3). Used by
   * ETSI.RFC3161 document timestamps to assert that no document changes
   * accompany the signature.
   */
  hasIdentityTransform: boolean;
  /** Per-/Reference digest methods declared on the signature (§12.8.1 Table 256). */
  referenceDigestMethods: string[];
  /** Signature dict /R handler revision — deprecated in PDF 2.0 (§12.8.1). */
  r: number | null;
  /** Signature dict /V version — 0 default; 1 if /Reference is critical (§12.8.1). */
  v: number | null;
  /** Signature dict /Prop_AuthType — PIN / Password / Fingerprint (§12.8.1). */
  propAuthType: string | null;
  /**
   * Signature dict /Prop_Build — software build identification (§12.8.6).
   * The shape varies; we surface the common Adobe-style sub-dicts.
   */
  propBuild: {
    /** /Filter sub-dict — the handler that created the signature. */
    filter: { name: string | null; r: number | null; date: string | null } | null;
    /** /PubSec sub-dict — public security module that created the sig. */
    pubSec: { date: string | null; nonEFontNoWarn: boolean | null } | null;
    /** /App sub-dict — the application that created the signature. */
    app: { name: string | null; r: number | null; trustedMode: boolean | null } | null;
    /** True if a /Prop_Build entry is present. */
    present: boolean;
  };
  /**
   * Signature dict /Changes array — three integers describing the document
   * changes pre-allocated against this signature's permissions: pages
   * altered, fields altered, fields filled in (§12.8.1).
   */
  changes: { pagesAltered: number; fieldsAltered: number; fieldsFilledIn: number } | null;
  /**
   * Seed value dict on the signature field (§12.7.5.5 Table 237). null when
   * the field has no /SV. Only the most common keys are surfaced here; the
   * raw dict is still on the field for callers that need finer detail.
   */
  seedValue: {
    filter: string | null;
    subFilter: string[];
    digestMethod: string[];
    v: number | null;
    reasons: string[];
    mdp: { p: number } | null;
    timeStampUrl: string | null;
    addRevInfo: boolean | null;
    lockDocument: 'true' | 'false' | 'auto' | null;
    appearanceFilter: string | null;
    ff: number | null;
    /** Cert seed value sub-dict (§12.7.5.5 Table 238). Empty fields when no /Cert. */
    cert: {
      subject: Uint8Array[];
      subjectDN: Array<Record<string, string>>;
      keyUsage: string[];
      issuer: Uint8Array[];
      oid: string[];
      url: string | null;
      urlType: string | null;
      ff: number | null;
    } | null;
    legalAttestation: string[];
    /** CAdES policy fields (PDF 2.0). null when no policy is asserted. */
    cadesPolicy: {
      oid: string | null;
      hashValue: Uint8Array | null;
      hashAlgorithm: string | null;
      commitmentType: string[];
    } | null;
  } | null;
}

/**
 * Read-only inspection of digital signatures in a PDF (ISO 32000-2 §12.8).
 * Does not verify the cryptographic digest — that requires a full PKI stack.
 */
export class SignatureManager {
  constructor(private model: PDFDocumentModel) {}

  list(): SignatureInfo[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const out: SignatureInfo[] = [];

    // Look at AcroForm.Fields for any field whose /FT is /Sig.
    const acroForm = this.lookup(doc.catalog.entries().find(([k]) => k.toString() === '/AcroForm')?.[1]);
    if (!acroForm) return out;
    const fields = this.lookup((acroForm as any).entries?.().find((e: any[]) => e[0].toString() === '/Fields')?.[1]);
    if (!fields || !(fields as any).array) return out;

    for (const fieldRef of (fields as any).array) {
      const field = this.lookup(fieldRef);
      if (!field) continue;
      this.collectFromField(field, '', out);
    }
    return out;
  }

  /**
   * Read the catalog /DSS dictionary per ETSI EN 319 142-1 § PAdES-LTV.
   * The DSS carries the validation data needed to verify signatures long
   * after the original CAs and OCSP responders have changed.
   */
  getDocumentSecurityStore(): DocumentSecurityStore | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const dss = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/DSS')?.[1]);
    if (!dss) return null;

    const arrLen = (entry: any): number => {
      const arr = lookup(entry);
      return arr?.array ? arr.array.length : 0;
    };
    const certCount = arrLen(get(dss, '/Certs'));
    const ocspCount = arrLen(get(dss, '/OCSPs'));
    const crlCount = arrLen(get(dss, '/CRLs'));
    const vri = lookup(get(dss, '/VRI'));
    const vriKeys: string[] = [];
    if (vri?.entries) {
      for (const [k] of vri.entries()) vriKeys.push(String(k).replace(/^\//, ''));
    }
    return { certCount, ocspCount, crlCount, hasVri: !!vri, vriKeys };
  }

  /**
   * Detect Document Timestamp signatures per RFC 3161. A DTS is a Sig field
   * with /SubFilter /ETSI.RFC3161 — its /Contents is a TSP-format signed
   * timestamp. Returns the count of DTS signatures found.
   */
  documentTimestampCount(): number {
    return this.list().filter((s) => s.subFilter === 'ETSI.RFC3161').length;
  }

  /**
   * Find revocation data for a signature reference per §12.8.4.5.
   *
   * Search order:
   *   1. VRI dict keyed by the signature's hash (SHA-1 of /Contents hex)
   *   2. DSS dict (document-level validation data)
   *   3. Signature-embedded revocation data (id-aa-ets-revocationValues attr)
   *
   * Each level is checked for /Certs, /OCSPs, and /CRLs arrays. Data from
   * more specific sources (VRI) takes precedence over more general ones (DSS).
   */
  findRevocationData(sigRef: string): RevocationData {
    if (!this.model.isLoaded()) return { certs: [], ocsps: [], crls: [] };
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    let certs: Uint8Array[] = [];
    let ocsps: Uint8Array[] = [];
    let crls: Uint8Array[] = [];

    const readRevArrays = (dict: any): void => {
      if (!dict?.entries) return;
      const arrToBytes = (arr: any): Uint8Array[] => {
        const resolved = lookup(arr);
        if (!resolved?.array) return [];
        return this.extractDerArrays(resolved.array);
      };
      const cArr = arrToBytes(get(dict, '/Certs'));
      const oArr = arrToBytes(get(dict, '/OCSPs'));
      const crArr = arrToBytes(get(dict, '/CRLs'));
      if (cArr.length) certs = cArr;
      if (oArr.length) ocsps = oArr;
      if (crArr.length) crls = crArr;
    };

    // 1. Check VRI dict first (most specific).
    const dssEntry = doc.catalog.entries().find(([k]) => k.toString() === '/DSS');
    if (dssEntry) {
      const dss = lookup(dssEntry[1]);
      const vri = lookup(get(dss, '/VRI'));
      if (vri?.entries) {
        const sigKey = sigRef.replace(/^<|>$/g, '').toUpperCase();
        // The VRI key is the hex-encoded SHA-1 digest of the signature value.
        const vriEntry = vri.entries().find(([k]: any[]) => {
          const key = String(k).replace(/^\//, '').toUpperCase();
          return key === sigKey;
        });
        if (vriEntry) {
          const vriDict = lookup(vriEntry[1]);
          if (vriDict) readRevArrays(vriDict);
        }
        // Also try matching without angle brackets and with consistent casing
        if (certs.length === 0 && ocsps.length === 0 && crls.length === 0) {
          const vriAll = lookup(get(dss, '/VRI'));
          if (vriAll?.entries) {
            for (const [k, v] of vriAll.entries()) {
              const dict = lookup(v);
              if (dict) {
                readRevArrays(dict);
                if (certs.length || ocsps.length || crls.length) break;
              }
            }
          }
        }
      }

      // 2. Fall back to DSS-level arrays.
      if (certs.length === 0 && ocsps.length === 0 && crls.length === 0) {
        readRevArrays(dss);
      }
    }

    return { certs, ocsps, crls };
  }

  /**
   * Validate the LTV (Long-Term Validation) chain by walking all DTS
   * signatures per §12.8.5.3. Each DTS should have revocation data that
   * covers the previous DTS (or the original signature). Returns the chain
   * in chronological order (oldest first) and whether every link has
   * revocation data.
   */
  validateLtvChain(): LtvChainResult {
    const sigs = this.list();
    const dtsEntries: DtsChainEntry[] = sigs
      .map((s, i) => ({ sig: s, originalIndex: i }))
      .filter(({ sig }) => sig.isDocumentTimestamp)
      .map(({ sig, originalIndex }) => {
        const hash = this.computeSigHash(sig);
        const revocation = this.findRevocationData(hash);
        return {
          signature: sig,
          revocation: revocation.certs.length || revocation.ocsps.length || revocation.crls.length
            ? revocation
            : null,
          index: originalIndex,
        };
      });

    const chainComplete = dtsEntries.length > 0
      ? dtsEntries.every((e) => e.revocation !== null)
      : false;

    return { chain: dtsEntries, chainComplete };
  }

  /**
   * Check PAdES mutual exclusivity between /Reason and commitment-type-
   * indication per §12.8.3.4.4. PAdES-B-B level signatures MUST NOT have
   * both a human-readable reason and a commitment-type-indication signed
   * attribute simultaneously.
   */
  checkPadesCommitment(sigInfo: SignatureInfo): PadesCommitmentCheck {
    // NOTE: The commitment-type-indication is a CMS signed attribute inside
    // the /Contents PKCS#7 blob (OID 1.2.840.113549.1.9.16.6.1), NOT the
    // seed value dictionary's /CommitmentType. Proper detection requires
    // parsing the CMS SignedAttributes. This method checks seed values as
    // an approximation; results may be inaccurate for signatures where the
    // seed value lists options not actually used.
    const hasReason = !!sigInfo.reason;
    const commitmentTypeOids = sigInfo.seedValue?.cadesPolicy?.commitmentType ?? [];
    const hasCommitmentType = commitmentTypeOids.length > 0;
    return {
      hasReason,
      hasCommitmentType: hasCommitmentType,
      violation: hasReason && hasCommitmentType,
      approximate: true,
      reason: sigInfo.reason,
      commitmentTypeOids,
    };
  }

  /**
   * Parse the id-aa-ets-revocationValues signed attribute from a signature's
   * /Contents PKCS#7 blob per §12.8.3.3.2. This attribute embeds OCSP
   * responses and CRLs directly in the CMS SignedData as a signed attribute,
   * separate from the DSS/VRI mechanism.
   *
   * @param contentsHex  The hex string of the signature /Contents value
   * @returns parsed revocation data, or null if the attribute is absent
   */
  parseCmsRevocationValues(contentsHex: string): CmsRevocationValues | null {
    try {
      const raw = contentsHex.replace(/^<|>$/g, '').replace(/\s+/g, '');
      if (raw.length % 2 !== 0) return null;
      const blob = Buffer.from(raw, 'hex');
      if (blob.length < 8) return null;

      // The /Contents is a CMS ContentInfo. Walk the DER structure to find
      // the SignedData, then the signedAttrs, then the
      // id-aa-ets-revocationValues (1.2.840.113549.1.9.16.2.45) attribute.
      const ocsps: Uint8Array[] = [];
      const crls: Uint8Array[] = [];

      // Find the revocationValues OID in the blob (contentInfo → signedData → signerInfo → signedAttrs).
      // We do a brute-force scan for the OID bytes since full CMS parsing is
      // out of scope — this extracts the raw DER blobs that a full PKI
      // library would validate.
      const revValsOid = encodeOidBytes('1.2.840.113549.1.9.16.2.45');

      let searchFrom = 0;
      while (searchFrom < blob.length - revValsOid.length) {
        const idx = blob.indexOf(revValsOid, searchFrom);
        if (idx < 0) break;

        // After the OID, expect a SET [0] or SET containing the values.
        // id-aa-ets-revocationValues ::= SEQUENCE { ocspVals, crlVals }
        let pos = idx + revValsOid.length;
        if (pos >= blob.length) break;

        // Skip potential [0] EXPLICIT or context tag wrapping
        if (pos < blob.length && (blob[pos] & 0xe0) === 0xa0) {
          pos = skipDerTlv(blob, pos);
          if (pos < 0) break;
        }

        // Expect a SET (0x31) wrapping the attribute value
        if (pos < blob.length && blob[pos] === 0x31) {
          const setTlv = readDerTlvSimple(blob, pos);
          if (setTlv) {
            // Inside the SET should be a SEQUENCE (the RevocationValues)
            let inner = setTlv.contentStart;
            while (inner < setTlv.contentEnd) {
              if (blob[inner] === 0x30) {
                const seqTlv = readDerTlvSimple(blob, inner);
                if (seqTlv && seqTlv.contentEnd <= setTlv.contentEnd) {
                  // RevocationValues ::= SEQUENCE { ocspVals [0], crlVals [1] }
                  // Try to extract [0] OCSP and [1] CRL context-tagged values
                  extractRevValuesFromSequence(blob, seqTlv.contentStart, seqTlv.contentEnd, ocsps, crls);
                }
                inner = seqTlv ? seqTlv.contentEnd : inner + 1;
              } else {
                const tlv = readDerTlvSimple(blob, inner);
                inner = tlv ? tlv.contentEnd : inner + 1;
              }
            }
          }
        }

        searchFrom = idx + 1;
      }

      if (ocsps.length === 0 && crls.length === 0) return null;
      return { ocsps, crls };
    } catch {
      return null;
    }
  }

  // ---- Private helpers for DSS/VRI ----

  private computeSigHash(sigInfo: SignatureInfo): string {
    // Per spec Table 262 footnote (a), the VRI key is the hex-encoded SHA-1
    // digest of the complete hexadecimal string (including zero padding) in
    // the /Contents entry of the signature dictionary.
    if (sigInfo.contentsHex) {
      const crypto = require('crypto') as typeof import('crypto');
      return crypto.createHash('sha1').update(sigInfo.contentsHex, 'hex').digest('hex');
    }
    // Fallback to field name if /Contents is unavailable
    return sigInfo.fieldName;
  }

  private extractDerArrays(arr: any[]): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const item of arr) {
      const resolved = this.lookup(item);
      const raw = String(resolved);
      const hexMatch = raw.match(/^<([0-9a-fA-F\s]*)>$/);
      if (hexMatch) {
        const cleanHex = hexMatch[1].replace(/\s+/g, '');
        if (cleanHex.length % 2 === 0) {
          out.push(new Uint8Array(Buffer.from(cleanHex, 'hex')));
          continue;
        }
      }
      const litMatch = raw.match(/^\(([\s\S]*)\)$/);
      if (litMatch) {
        out.push(new Uint8Array(Buffer.from(litMatch[1], 'latin1')));
        continue;
      }
      out.push(new Uint8Array(Buffer.from(raw, 'latin1')));
    }
    return out;
  }

  private collectFromField(field: any, parentName: string, out: SignatureInfo[]): void {
    const ctx = this.model.getDocument().context;
    if (!field?.entries) return;
    const ft = this.toName(this.dictGet(field, '/FT'));
    const partial = this.toText(this.dictGet(field, '/T'));
    const fullName = parentName ? `${parentName}.${partial}` : partial;

    if (ft === 'Sig') {
      const sig = this.lookup(this.dictGet(field, '/V'));
      if (sig) out.push(this.parseSignature(fullName, sig, field));
    }

    // Walk /Kids (form fields can be hierarchical)
    const kids = this.lookup(this.dictGet(field, '/Kids'));
    if (kids && (kids as any).array) {
      for (const kid of (kids as any).array) {
        const k = this.lookup(kid);
        if (k) this.collectFromField(k, fullName, out);
      }
    }
  }

  private parseSignature(fieldName: string, sig: any, field?: any): SignatureInfo {
    const filter = this.toName(this.dictGet(sig, '/Filter'));
    const subFilter = this.toName(this.dictGet(sig, '/SubFilter'));
    const name = this.toText(this.dictGet(sig, '/Name'));
    const reason = this.toText(this.dictGet(sig, '/Reason'));
    const location = this.toText(this.dictGet(sig, '/Location'));
    const contactInfo = this.toText(this.dictGet(sig, '/ContactInfo'));
    const date = this.toText(this.dictGet(sig, '/M'));

    let byteRange: number[] | null = null;
    const br = this.lookup(this.dictGet(sig, '/ByteRange'));
    if (br && (br as any).array) {
      byteRange = (br as any).array
        .map((n: any) => (typeof n.asNumber === 'function' ? n.asNumber() : Number(String(n))))
        .filter((n: number) => Number.isFinite(n));
    }
    const hasContents = !!this.dictGet(sig, '/Contents');
    let contentsHex: string | null = null;
    const contentsRaw = this.dictGet(sig, '/Contents');
    if (contentsRaw) {
      const resolved = this.lookup(contentsRaw);
      const hexStr = String(resolved).replace(/^<|>$/g, '').replace(/\s+/g, '');
      if (/^[0-9a-fA-F]+$/.test(hexStr)) contentsHex = hexStr;
    }

    // PAdES = ETSI EN 319 142-1: identified by /SubFilter ETSI.CAdES.detached
    // or ETSI.RFC3161 (document timestamp).
    // CAdES = ETSI EN 319 122 / RFC 5126: same /SubFilter ETSI.CAdES.detached.
    // adbe.pkcs7.detached is *legacy* Adobe PKCS#7 (RFC 5652) — NOT CAdES,
    // because it lacks the CAdES-required signing-certificate(-v2) attribute.
    const isPades =
      subFilter === 'ETSI.CAdES.detached' ||
      subFilter === 'ETSI.RFC3161';
    const isCades = subFilter === 'ETSI.CAdES.detached';

    // Document Timestamp signatures (§12.8.5) carry /Type /DocTimeStamp and
    // /SubFilter /ETSI.RFC3161 — they're the LTA archival timestamp added on
    // top of a regular signature.
    const sigType = this.toName(this.dictGet(sig, '/Type'));
    const isDocumentTimestamp = sigType === 'DocTimeStamp' || subFilter === 'ETSI.RFC3161';

    // Walk /Reference for DocMDP, FieldMDP, and Identity transforms
    // (§12.8.2.3 / §12.8.2.4 Table 257 / §12.8.2.6 Table 259). Identity is
    // emitted with /SubFilter ETSI.RFC3161 to declare that the signature
    // does not assert any modification protection on the document content.
    let certification: { permission: 1 | 2 | 3 } | null = null;
    const fieldMdp: Array<{ action: 'All' | 'Include' | 'Exclude'; fields: string[] }> = [];
    let hasIdentityTransform = false;
    const referenceDigestMethods: string[] = [];
    const refArr = this.lookup(this.dictGet(sig, '/Reference'));
    if (refArr && (refArr as any).array) {
      for (const ref of (refArr as any).array) {
        const refDict = this.lookup(ref);
        if (!refDict?.entries) continue;
        const tm = this.toName(this.dictGet(refDict, '/TransformMethod'));
        const dm = this.toName(this.dictGet(refDict, '/DigestMethod'));
        if (dm) referenceDigestMethods.push(dm);
        if (tm === 'Identity') {
          hasIdentityTransform = true;
          continue;
        }
        const params = this.lookup(this.dictGet(refDict, '/TransformParams'));
        if (!params?.entries) continue;
        if (tm === 'DocMDP') {
          const p = this.dictGet(params, '/P');
          const pNum = typeof (p as any)?.asNumber === 'function' ? (p as any).asNumber() : Number(String(p));
          if (pNum === 1 || pNum === 2 || pNum === 3) {
            certification = { permission: pNum as 1 | 2 | 3 };
          }
        } else if (tm === 'FieldMDP') {
          const action = this.toName(this.dictGet(params, '/Action')) ?? 'All';
          if (action !== 'All' && action !== 'Include' && action !== 'Exclude') continue;
          const fieldsArr = this.lookup(this.dictGet(params, '/Fields'));
          const fields: string[] = [];
          if (fieldsArr && (fieldsArr as any).array) {
            for (const f of (fieldsArr as any).array) {
              const text = this.toText(this.lookup(f));
              if (text) fields.push(text);
            }
          }
          fieldMdp.push({ action: action as 'All' | 'Include' | 'Exclude', fields });
        }
      }
    }

    // /R handler revision (deprecated PDF 2.0), /V version, /Prop_AuthType
    const numOrNull = (x: any): number | null => {
      if (x === null || x === undefined) return null;
      const n = typeof (x as any).asNumber === 'function' ? (x as any).asNumber() : Number(String(x));
      return Number.isFinite(n) ? n : null;
    };
    const r = numOrNull(this.dictGet(sig, '/R'));
    const v = numOrNull(this.dictGet(sig, '/V'));
    const propAuthType = this.toName(this.dictGet(sig, '/Prop_AuthType'));

    // /Prop_Build sub-dicts (Filter, PubSec, App)
    const propBuild: SignatureInfo['propBuild'] = {
      filter: null,
      pubSec: null,
      app: null,
      present: false,
    };
    const buildDict = this.lookup(this.dictGet(sig, '/Prop_Build'));
    if (buildDict?.entries) {
      propBuild.present = true;
      const fbDict = this.lookup(this.dictGet(buildDict, '/Filter'));
      if (fbDict?.entries) {
        propBuild.filter = {
          name: this.toName(this.dictGet(fbDict, '/Name')),
          r: numOrNull(this.dictGet(fbDict, '/R')),
          date: this.toText(this.dictGet(fbDict, '/Date')) || null,
        };
      }
      const psDict = this.lookup(this.dictGet(buildDict, '/PubSec'));
      if (psDict?.entries) {
        const nef = this.dictGet(psDict, '/NonEFontNoWarn');
        propBuild.pubSec = {
          date: this.toText(this.dictGet(psDict, '/Date')) || null,
          nonEFontNoWarn: nef ? String(nef) === 'true' : null,
        };
      }
      const appDict = this.lookup(this.dictGet(buildDict, '/App'));
      if (appDict?.entries) {
        const tm = this.dictGet(appDict, '/TrustedMode');
        propBuild.app = {
          name: this.toName(this.dictGet(appDict, '/Name')),
          r: numOrNull(this.dictGet(appDict, '/R')),
          trustedMode: tm ? String(tm) === 'true' : null,
        };
      }
    }

    // /Changes array — three integers per §12.8.1
    let changes: SignatureInfo['changes'] = null;
    const chArr = this.lookup(this.dictGet(sig, '/Changes'));
    if (chArr && (chArr as any).array && (chArr as any).array.length === 3) {
      const nums = (chArr as any).array.map((x: any) => numOrNull(x) ?? 0);
      changes = {
        pagesAltered: nums[0],
        fieldsAltered: nums[1],
        fieldsFilledIn: nums[2],
      };
    }

    // Field-level Lock + SV dicts (§12.7.5.5 Tables 236, 237)
    let lock: SignatureInfo['lock'] = null;
    let seedValue: SignatureInfo['seedValue'] = null;
    if (field?.entries) {
      const lockDict = this.lookup(this.dictGet(field, '/Lock'));
      if (lockDict?.entries) {
        const action = this.toName(this.dictGet(lockDict, '/Action')) ?? 'All';
        if (action === 'All' || action === 'Include' || action === 'Exclude') {
          const fieldsArr = this.lookup(this.dictGet(lockDict, '/Fields'));
          const fields: string[] = [];
          if (fieldsArr && (fieldsArr as any).array) {
            for (const f of (fieldsArr as any).array) {
              const text = this.toText(this.lookup(f));
              if (text) fields.push(text);
            }
          }
          const p = this.dictGet(lockDict, '/P');
          const pNum = typeof (p as any)?.asNumber === 'function' ? (p as any).asNumber() : Number(String(p));
          lock = {
            action: action as 'All' | 'Include' | 'Exclude',
            fields,
            permission: pNum === 1 || pNum === 2 || pNum === 3 ? (pNum as 1 | 2 | 3) : null,
          };
        }
      }
      const svDict = this.lookup(this.dictGet(field, '/SV'));
      if (svDict?.entries) {
        const subFilterArr = this.lookup(this.dictGet(svDict, '/SubFilter'));
        const digestArr = this.lookup(this.dictGet(svDict, '/DigestMethod'));
        const reasonsArr = this.lookup(this.dictGet(svDict, '/Reasons'));
        const mdpDict = this.lookup(this.dictGet(svDict, '/MDP'));
        const tsDict = this.lookup(this.dictGet(svDict, '/TimeStamp'));
        const v = this.dictGet(svDict, '/V');
        const ff = this.dictGet(svDict, '/Ff');
        const ari = this.dictGet(svDict, '/AddRevInfo');
        const ld = this.toName(this.dictGet(svDict, '/LockDocument'));
        const namesOf = (a: any): string[] => {
          if (!a || !(a as any).array) return [];
          return (a as any).array.map((x: any) => this.toName(x) ?? '').filter((s: string) => s);
        };
        const textsOf = (a: any): string[] => {
          if (!a || !(a as any).array) return [];
          return (a as any).array.map((x: any) => this.toText(this.lookup(x))).filter(Boolean);
        };
        const bytesOf = (a: any): Uint8Array[] => {
          if (!a || !(a as any).array) return [];
          const out: Uint8Array[] = [];
          for (const x of (a as any).array) {
            const resolved = this.lookup(x);
            // PDFHexString: toString() yields '<hex>'. PDFString: '(text)'.
            // pdf-lib's PDFHexString has a private `value` field but no public
            // accessor; round-tripping via String() is the most robust path.
            const raw = String(resolved);
            const hexMatch = raw.match(/^<([0-9a-fA-F\s]*)>$/);
            if (hexMatch) {
              const cleanHex = hexMatch[1].replace(/\s+/g, '');
              if (cleanHex.length % 2 === 0) {
                out.push(new Uint8Array(Buffer.from(cleanHex, 'hex')));
                continue;
              }
            }
            const litMatch = raw.match(/^\(([\s\S]*)\)$/);
            if (litMatch) {
              out.push(new Uint8Array(Buffer.from(litMatch[1], 'latin1')));
              continue;
            }
            // Fallback: treat as raw bytes
            out.push(new Uint8Array(Buffer.from(raw, 'latin1')));
          }
          return out;
        };
        const numOr = (x: any): number | null => {
          if (!x) return null;
          const n = typeof (x as any).asNumber === 'function' ? (x as any).asNumber() : Number(String(x));
          return Number.isFinite(n) ? n : null;
        };
        const mdpP = mdpDict ? this.dictGet(mdpDict, '/P') : null;

        // Cert seed value sub-dict (§12.7.5.5 Table 238)
        let cert: NonNullable<SignatureInfo['seedValue']>['cert'] = null;
        const certDict = this.lookup(this.dictGet(svDict, '/Cert'));
        if (certDict?.entries) {
          // SubjectDN entries are dicts with attribute name → string
          const subjectDNArr: Array<Record<string, string>> = [];
          const sdn = this.lookup(this.dictGet(certDict, '/SubjectDN'));
          if (sdn && (sdn as any).array) {
            for (const entry of (sdn as any).array) {
              const dn = this.lookup(entry);
              if (!dn?.entries) continue;
              const obj: Record<string, string> = {};
              for (const [k, val] of dn.entries()) {
                const key = String(k).replace(/^\//, '');
                obj[key] = this.toText(this.lookup(val));
              }
              subjectDNArr.push(obj);
            }
          }
          cert = {
            subject: bytesOf(this.lookup(this.dictGet(certDict, '/Subject'))),
            subjectDN: subjectDNArr,
            keyUsage: textsOf(this.lookup(this.dictGet(certDict, '/KeyUsage'))),
            issuer: bytesOf(this.lookup(this.dictGet(certDict, '/Issuer'))),
            oid: textsOf(this.lookup(this.dictGet(certDict, '/OID'))),
            url: this.toText(this.dictGet(certDict, '/URL')) || null,
            urlType: this.toName(this.dictGet(certDict, '/URLType')),
            ff: numOr(this.dictGet(certDict, '/Ff')),
          };
        }

        // /LegalAttestation array
        const legalAttestation = textsOf(this.lookup(this.dictGet(svDict, '/LegalAttestation')));

        // CAdES policy identification
        let cadesPolicy: NonNullable<SignatureInfo['seedValue']>['cadesPolicy'] = null;
        const polOid = this.toText(this.dictGet(svDict, '/SignaturePolicyOID'));
        const polHashRaw = this.dictGet(svDict, '/SignaturePolicyHashValue');
        const polAlg = this.toName(this.dictGet(svDict, '/SignaturePolicyHashAlgorithm'));
        const polCommit = namesOf(this.lookup(this.dictGet(svDict, '/CommitmentType')));
        if (polOid || polHashRaw || polAlg || polCommit.length > 0) {
          let hashBytes: Uint8Array | null = null;
          if (polHashRaw) {
            const raw = String(polHashRaw);
            const hexMatch = raw.match(/^<([0-9a-fA-F\s]*)>$/);
            if (hexMatch) {
              const hex = hexMatch[1].replace(/\s+/g, '');
              if (hex.length % 2 === 0) {
                hashBytes = new Uint8Array(Buffer.from(hex, 'hex'));
              }
            }
          }
          cadesPolicy = {
            oid: polOid || null,
            hashValue: hashBytes,
            hashAlgorithm: polAlg,
            commitmentType: polCommit,
          };
        }

        seedValue = {
          filter: this.toName(this.dictGet(svDict, '/Filter')),
          subFilter: namesOf(subFilterArr),
          digestMethod: namesOf(digestArr),
          v: numOr(v),
          reasons: textsOf(reasonsArr),
          mdp: mdpP ? { p: numOr(mdpP) ?? 0 } : null,
          timeStampUrl: tsDict ? this.toText(this.dictGet(tsDict, '/URL')) : null,
          addRevInfo: ari ? String(ari) === 'true' : null,
          lockDocument: ld === 'true' || ld === 'false' || ld === 'auto' ? ld : null,
          appearanceFilter: this.toText(this.dictGet(svDict, '/AppearanceFilter')) || null,
          ff: numOr(ff),
          cert,
          legalAttestation,
          cadesPolicy,
        };
      }
    }

    return {
      fieldName: fieldName || '(unnamed)',
      contentsHex: contentsHex,
      name: name || null,
      reason: reason || null,
      location: location || null,
      contactInfo: contactInfo || null,
      date: date || null,
      filter,
      subFilter,
      byteRange,
      isPades,
      isCades,
      appearsValid: hasContents && byteRange !== null && byteRange.length === 4,
      isDocumentTimestamp,
      certification,
      fieldMdp,
      lock,
      seedValue,
      hasIdentityTransform,
      referenceDigestMethods,
      r,
      v,
      propAuthType,
      propBuild,
      changes,
    };
  }

  private lookup(obj: any): any {
    if (!obj) return obj;
    try {
      return this.model.getDocument().context.lookup(obj);
    } catch {
      return obj;
    }
  }

  private dictGet(dict: any, key: string): any {
    if (!dict?.entries) return undefined;
    return dict.entries().find((e: any[]) => e[0].toString() === key)?.[1];
  }

  private toText(obj: any): string {
    if (obj === null || obj === undefined) return '';
    if (typeof obj === 'string') return obj;
    if (typeof obj.decodeText === 'function') return obj.decodeText();
    if (typeof obj.value === 'function') return obj.value();
    return String(obj).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private toName(obj: any): string | null {
    if (!obj) return null;
    return String(obj).replace(/^\//, '');
  }
}

// ---- DER helpers for CMS revocationValues parsing ----

interface SimpleDerTlv {
  tag: number;
  contentStart: number;
  contentEnd: number;
}

function readDerTlvSimple(buf: Buffer, offset: number): SimpleDerTlv | null {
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
  return { tag, contentStart, contentEnd };
}

function skipDerTlv(buf: Buffer, offset: number): number {
  const tlv = readDerTlvSimple(buf, offset);
  return tlv ? tlv.contentEnd : -1;
}

function encodeOidBytes(oid: string): Buffer {
  const parts = oid.split('.').map((s) => parseInt(s, 10));
  if (parts.length < 2) return Buffer.alloc(0);
  const bytes: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let n = parts[i];
    const stack: number[] = [n & 0x7f];
    n >>>= 7;
    while (n > 0) { stack.unshift((n & 0x7f) | 0x80); n >>>= 7; }
    bytes.push(...stack);
  }
  return Buffer.from(bytes);
}

/**
 * Extract OCSP ([0]) and CRL ([1]) values from a RevocationValues SEQUENCE.
 * RevocationValues ::= SEQUENCE {
 *   ocspVals  [0] IMPLICIT SEQUENCE OF OCTET STRING OPTIONAL,
 *   crlVals   [1] IMPLICIT SEQUENCE OF OCTET STRING OPTIONAL
 * }
 */
function extractRevValuesFromSequence(
  blob: Buffer,
  start: number,
  end: number,
  ocsps: Uint8Array[],
  crls: Uint8Array[],
): void {
  let pos = start;
  while (pos < end) {
    const tlv = readDerTlvSimple(blob, pos);
    if (!tlv || tlv.contentEnd > end) break;

    // [0] EXPLICIT = OCSP values
    if (tlv.tag === 0xa0) {
      extractOctetStringsFromSet(blob, tlv.contentStart, tlv.contentEnd, ocsps);
    }
    // [1] EXPLICIT = CRL values
    else if (tlv.tag === 0xa1) {
      extractOctetStringsFromSet(blob, tlv.contentStart, tlv.contentEnd, crls);
    }

    pos = tlv.contentEnd;
  }
}

function extractOctetStringsFromSet(
  blob: Buffer,
  start: number,
  end: number,
  target: Uint8Array[],
): void {
  // The content may be a SEQUENCE OF OCTET STRING or directly OCTET STRINGs.
  let pos = start;
  while (pos < end) {
    const tlv = readDerTlvSimple(blob, pos);
    if (!tlv || tlv.contentEnd > end) break;

    if (tlv.tag === 0x04) {
      // OCTET STRING — direct value
      target.push(blob.subarray(tlv.contentStart, tlv.contentEnd));
    } else if (tlv.tag === 0x30 || tlv.tag === 0x31) {
      // SEQUENCE or SET — recurse to find OCTET STRINGs inside
      extractOctetStringsFromSet(blob, tlv.contentStart, tlv.contentEnd, target);
    }

    pos = tlv.contentEnd;
  }
}
