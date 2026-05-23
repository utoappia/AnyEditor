/**
 * RFC 3161 Time-Stamp Protocol (TSP) client. Builds a TimeStampReq, POSTs
 * it to a TSA, and parses the TimeStampToken from the response.
 *
 * The TimeStampToken is a CMS SignedData (RFC 5652) whose encapsulated
 * content is a TSTInfo (Table 305 of ISO 32000-2 / RFC 3161 §2.4.2). It
 * carries:
 *   - The TSA's signed attestation that hash X existed at time T.
 *   - The TSA's signing certificate (if certReq=true was sent).
 *
 * Used by:
 *   - PAdES-B-T: TimeStampToken embedded as an UNSIGNED attribute (OID
 *     id-aa-timeStampToken 1.2.840.113549.1.9.16.2.14) on the main signer
 *     info, timestamping the signature value (encryptedDigest).
 *   - PAdES-B-LTA: TimeStampToken used as the entire /Contents of a
 *     Document Timestamp signature dict, timestamping the byte range of
 *     the document at archival time.
 *
 * No external dependency — uses the global fetch() and node-forge for
 * ASN.1 building / parsing (consistent with the rest of the signing path).
 */

// node-forge has no types in this workspace; treat as any.
type ForgeNs = any;

export interface TspRequestOptions {
  /** URL of the TSA (e.g. `http://freetsa.org/tsr`, `http://timestamp.digicert.com`) */
  tsaUrl: string;
  /** Hash algorithm to use for messageImprint. Default 'sha256'. */
  hashAlgorithm?: 'sha256' | 'sha384' | 'sha512';
  /** Optional TSA policy OID (rare; some TSAs require it). */
  policyOid?: string;
  /** Whether to ask for the TSA cert in the response. Default true (we need it for verification later). */
  certReq?: boolean;
}

export interface TimeStampToken {
  /** Raw DER bytes of the TimeStampToken (a CMS ContentInfo wrapping SignedData). */
  derBytes: Uint8Array;
  /** Decoded ISO 8601 timestamp from TSTInfo.genTime, if extractable. */
  genTime: string | null;
  /** TSA-assigned serial number from TSTInfo.serialNumber, if extractable. */
  serialNumber: string | null;
}

/**
 * Build, POST, and parse an RFC 3161 timestamp request. The hash digest is
 * pre-computed by the caller (typically over the signature value for B-T,
 * or over the byte range for B-LTA).
 */
export async function fetchTimeStampToken(
  forge: ForgeNs,
  digest: Uint8Array,
  options: TspRequestOptions,
): Promise<TimeStampToken> {
  const fetchFn: any = (globalThis as any).fetch;
  if (!fetchFn) {
    throw new Error('Global fetch() unavailable; TSP requests cannot be issued.');
  }

  const A = forge.asn1;
  const hashAlg = options.hashAlgorithm ?? 'sha256';
  const hashOid =
    hashAlg === 'sha256' ? '2.16.840.1.101.3.4.2.1' :
    hashAlg === 'sha384' ? '2.16.840.1.101.3.4.2.2' :
    '2.16.840.1.101.3.4.2.3'; // sha512

  // MessageImprint ::= SEQUENCE { hashAlgorithm AlgorithmIdentifier, hashedMessage OCTET STRING }
  const messageImprint = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
    A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(hashOid).getBytes()),
      A.create(A.Class.UNIVERSAL, A.Type.NULL, false, ''),
    ]),
    A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, Buffer.from(digest).toString('binary')),
  ]);

  // TimeStampReq ::= SEQUENCE { version, messageImprint, reqPolicy?, nonce?, certReq?, extensions? }
  const reqChildren: any[] = [
    A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, '\x01'), // version 1
    messageImprint,
  ];
  if (options.policyOid) {
    reqChildren.push(
      A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(options.policyOid).getBytes()),
    );
  }
  // nonce: random 64-bit integer to protect against replay
  const cryptoMod = await import('crypto');
  const nonceBytes = cryptoMod.randomBytes(8);
  // Strip leading zeros and ensure positive integer encoding
  let nonceHex = nonceBytes.toString('hex');
  while (nonceHex.length > 2 && nonceHex.startsWith('00')) nonceHex = nonceHex.slice(2);
  if (parseInt(nonceHex.charAt(0), 16) >= 8) nonceHex = '00' + nonceHex; // sign bit
  reqChildren.push(
    A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, Buffer.from(nonceHex, 'hex').toString('binary')),
  );
  if (options.certReq !== false) {
    // BOOLEAN encoding — value 0xff for TRUE
    reqChildren.push(A.create(A.Class.UNIVERSAL, A.Type.BOOLEAN, false, '\xff'));
  }

  const tspReq = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, reqChildren);
  const reqDer = A.toDer(tspReq).getBytes();

  // POST to TSA
  const resp = await fetchFn(options.tsaUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/timestamp-query',
      'Accept': 'application/timestamp-reply',
    },
    body: Buffer.from(reqDer, 'binary'),
  });
  if (!resp.ok) {
    throw new Error(`TSA HTTP ${resp.status}: ${resp.statusText}`);
  }
  const respBuf = Buffer.from(await resp.arrayBuffer());

  // TimeStampResp ::= SEQUENCE { status PKIStatusInfo, timeStampToken? }
  const respAsn1 = A.fromDer(forge.util.createBuffer(respBuf.toString('binary'))) as any;
  const statusInfo = respAsn1.value?.[0];
  // PKIStatusInfo ::= SEQUENCE { status INTEGER, statusString?, failInfo? }
  const statusInt = statusInfo?.value?.[0]?.value;
  const statusByte = typeof statusInt === 'string' ? statusInt.charCodeAt(0) : 0;
  // 0 = granted, 1 = grantedWithMods, 2 = rejection, 3 = waiting, 4 = revocationWarning, 5 = revocationNotification
  if (statusByte > 1) {
    // Try to extract any human-readable status string
    let statusMsg = '';
    const msgs = statusInfo?.value?.[1];
    if (msgs?.value) {
      for (const m of msgs.value) {
        if (typeof m?.value === 'string') statusMsg += m.value + ' ';
      }
    }
    throw new Error(`TSA rejected request (status ${statusByte}): ${statusMsg.trim() || 'no message'}`);
  }

  const tstToken = respAsn1.value?.[1];
  if (!tstToken) {
    throw new Error('TSA response missing TimeStampToken');
  }

  // The token IS the ContentInfo we'll embed. Re-encode to DER.
  const tokenDer = A.toDer(tstToken).getBytes();

  // Try to extract genTime + serialNumber from the encapsulated TSTInfo
  // (best-effort; failures don't fail the whole request).
  let genTime: string | null = null;
  let serialNumber: string | null = null;
  try {
    // ContentInfo { contentType OID, content [0] EXPLICIT SignedData }
    const signedData = tstToken.value?.[1]?.value?.[0];
    // SignedData { version, digestAlgs, encapContentInfo, certs?, crls?, signerInfos }
    const encapContentInfo = signedData?.value?.[2];
    // EncapsulatedContentInfo { eContentType OID, eContent [0] EXPLICIT OCTET STRING }
    const eContent = encapContentInfo?.value?.[1]?.value?.[0];
    if (eContent && typeof eContent.value === 'string') {
      // eContent is OCTET STRING containing TSTInfo DER
      const tstInfo = A.fromDer(forge.util.createBuffer(eContent.value));
      // TSTInfo { version, policy OID, messageImprint, serialNumber, genTime, ... }
      const tstChildren = (tstInfo as any).value;
      if (tstChildren) {
        // serialNumber is INTEGER at index 3
        const serialBytes = tstChildren[3]?.value;
        if (typeof serialBytes === 'string') {
          serialNumber = Buffer.from(serialBytes, 'binary').toString('hex').toUpperCase();
        }
        // genTime is GeneralizedTime at index 4
        const gt = tstChildren[4]?.value;
        if (typeof gt === 'string') genTime = gt;
      }
    }
  } catch {
    // Decoding failure — leave fields null; the token itself is still valid.
  }

  return {
    derBytes: new Uint8Array(Buffer.from(tokenDer, 'binary')),
    genTime,
    serialNumber,
  };
}
