# Security: Encryption, Decryption, Signing, Conformance

PDF security spans four concerns:

1. **Encryption** — file body is enciphered; readers need a password
   or certificate to decrypt
2. **Digital signatures** — cryptographic seals over byte ranges
   (PAdES / CMS-style)
3. **Document MAC** (ISO/TS 32004) — authentication code over the
   entire document, separate from per-signature MACs
4. **Conformance** — meta-checks that the file matches PDF/A,
   PDF/UA, WTPDF, or ISO/TS 32004 requirements

All four live under `packages/core/src/security/` and
`packages/core/src/signatures/`. The main process exposes IPC for
the operations that need Node primitives (crypto, child_process).

## Encryption (read side)

### Why we wrote our own decrypter

pdf-lib **cannot read encrypted PDFs** in any meaningful way — its
parser is too lenient and silently produces broken documents. We
work around this in two steps:

1. **Decrypt the bytes ourselves** in main (using Node's crypto +
   our `decryption-reader.ts` module).
2. Feed the resulting plaintext bytes to pdf-lib.

### `decryption-reader.ts`

Parses the `/Encrypt` dictionary, derives the file key from the
user (or empty) password using the appropriate revision algorithm:

| Revision | Algorithm | Used in |
|---|---|---|
| R2 | RC4 40-bit (Algorithm 2 from PDF 1.4) | Legacy PDFs, very old Acrobat |
| R3 | RC4 128-bit | PDF 1.4–1.5 |
| R4 | AES-128 (`AESV2`) | PDF 1.6 (Algorithm 2.A) |
| R5 | AES-256 (deprecated) | Adobe Reader 9 — broken spec, avoid |
| R6 | AES-256 (`AESV3`) | PDF 2.0 standard (Algorithm 2.A) |
| R7 | AES-256-GCM (`AESV4`) | ISO/TS 32003 (2023) authenticated encryption |

R4 / R6 are decrypted in `r4-algorithms.ts` / `r6-algorithms.ts`.

The decrypter walks every indirect object, decrypts strings + streams
per the security handler, and **re-emits a fresh plaintext PDF** via
`emitPlainPdf()`:

- Writes a new classic xref + trailer
- Drops the `/Encrypt` indirect object entirely
- Drops the original XRef stream object (because we're emitting a
  classic xref + trailer — leaving the XRef stream object intact
  causes some readers to use its embedded `/Encrypt` reference and
  treat the file as encrypted)
- Preserves `/Root`, `/Info`, `/ID` in the new trailer

This decoupling means pdf-lib only ever sees genuinely-decrypted
bytes, regardless of which encryption scheme the original used.

### Identity-crypt streams

PDFs sometimes use `/Filter [/Crypt /Identity ...]` to opt a specific
stream OUT of encryption (e.g. /XFA datasets). We detect these and
skip decryption — the stream is already plaintext.

### Cross-reference streams (XRef stream objects)

PDFs using `/Type /XRef` streams (most modern files) need careful
handling — the XRef stream's dict has `/Encrypt` ref entries that
mislead our decrypter. We drop the entire XRef stream object when
re-emitting and write a fresh classic xref instead.

### `decrypt-first` in `loadDocument`

```ts
const looksEncryptedUpFront = /\/Encrypt\b/.test(
  new TextDecoder('latin1').decode(data.subarray(Math.max(0, data.length - 8192))),
);
if (looksEncryptedUpFront) {
  const res = await electronAPI.decryptPdf(data, '');
  if ('plaintext' in res) {
    await documentModel.load(res.plaintext);
    documentModel.getInfo();
    documentModel.getDocument().getPages();
  }
}
```

The 8KB-tail peek is fast and catches every standard PDF (the
`/Encrypt` ref lives in the trailer).

## Encryption (write side)

`encryption-writer.ts` writes AES-256 R6 (CBC) + R7 (GCM). We support:

- `AESV3` (R=6, CBC, 256-bit key derived per ISO 32000-2 §7.6.4.3)
- `AESV4` (R=7, GCM, ISO/TS 32003) with `/KDFSalt` + integrity check

The flow: user picks "Export Encrypted...", supplies user password +
owner password + cipher choice + integrity-yes/no. We:

1. Build the `/Encrypt` dict (`/V`, `/R`, `/Length`, `/CF`, `/P`)
2. Derive owner/user hashes via Algorithm 2.A (R6) or analogous for R7
3. Encrypt every stream + string in the document
4. Emit the file with the new `/Encrypt` ref in the trailer
5. For R7, append a `/AuthCode` dict (separate from `/Encrypt`) with
   the GCM authentication tag covering the whole document

### Public-key encryption

`public-key-encryption-manager.ts` reads (but doesn't write) PKCS#7
public-key encrypted PDFs. The user supplies a recipient certificate;
we extract the session key from the recipient's `Recipients` array
entry by RSA-decrypting with the matching private key.

## Document MAC (ISO/TS 32004)

`pdf-mac.ts` implements the per-document authentication code:

```
HKDF(/ID + /KDFSalt) → MAC key
HMAC-SHA-256(MAC key, file bytes minus the AuthCode placeholder)
  → AuthCode entry
```

The verifier recomputes the HMAC over the same byte range with the
same MAC key and compares. Tamper of any byte (other than the
AuthCode entry itself) flips the result.

For our save path, after writing the file we patch in the AuthCode
via three-marker substitution (`patchAuthCode`). Verify with
`verifyPdfMac(bytes, password)`.

## PAdES signing

`signatures/signature-manager.ts` + `signatures/sign-pades.ts`.

PAdES (PDF Advanced Electronic Signatures) is a CMS-based signature
format with extra constraints over plain PDF signing (timestamp
support, revocation embedding, qualified-certificate compatibility).

### Signing flow

1. **Reserve space** in the file for the signature `/Contents`
   bytestring — usually 16KB padded.
2. **Compute `/ByteRange`** — `[0, contentsStart, contentsEnd,
   fileEnd]` — covers everything except the signature content
   bytes.
3. **Hash the byte range** with SHA-256 (or larger).
4. **Build the CMS SignedData**:
   - `/Contents` is the CMS DER blob
   - Signed attributes: contentType, messageDigest,
     signing-certificate-v2 (ESS), signing-time
   - Signer info: signatureAlgorithm + signature value
5. **Sign**: either software (PKCS#12 file + password via node-forge)
   or hardware (PKCS#11 token via pkcs11js)
6. **Patch the signature** into the reserved `/Contents` placeholder
7. **Optionally**: timestamp via TSA, embed OCSP + CRL
   revocation info, get a document timestamp at the end (DTS) for
   B-LT / B-LTA levels

### PKCS#11 hardware tokens

`pkcs11-detect` and `pkcs11-sign` IPC handlers wrap the pkcs11js
library. The user picks a module (`.so` or `.dylib`), the handler
lists slots, then for the chosen slot lists certs + their handles.
Signing a digest goes through `C_Sign` with the chosen cert.

### LTV upgrade

`upgradeToLTV(pdfBytes)` adds a `/DSS` (Document Security Store)
entry to an already-signed file:

- Embed every cert in the signer's chain
- Embed an OCSP response or CRL for each cert
- Add a `/DocTimestamp` signature (TS over the whole prior document)

This converts a basic B-B signature into B-LT or B-LTA.

## Conformance

`conformance/conformance-checker.ts` runs ~150 rules across:

- PDF/A-1 / A-2 / A-3 / A-4 (B / U / A variants where applicable)
- PDF/UA-1 (ISO 14289-1:2014)
- PDF/UA-2 (ISO 14289-2:2024)
- WTPDF 1.0 (Well-Tagged PDF, 2024)
- Security (AESV4 ↔ V=6/R=7, KDFSalt ↔ AuthCode, etc.)

Each rule returns `{ id, description, pass, detail? }`. The sidebar's
"Check Conformance" button surfaces results with pass/fail per rule.

### Sample rules

- PDF/A-1: no transparency, no encryption, embed every font, no
  JavaScript, no multimedia
- PDF/UA-1: must be tagged, every annotation has /Contents and TU,
  every form field has /TU, every link has /Contents, no Suspects
  flag, etc.
- PDF/UA-2: roles use namespace prefixes, structure tree top-down
  consistency
- WTPDF: tagged + minimum role coverage
- Security (per ISO/TS 32004): KDFSalt requires AuthCode, etc.

### Claim helpers

`MetadataManager.claimPdfUA2()` sets the right XMP entries
(`pdfuaid:part=2`, `pdfaid:part / conformance` if applicable) so the
saved file declares its conformance level.

## Where main hands off to renderer

| IPC | Main handler | Renderer caller |
|---|---|---|
| `app:decryptPdf` | `decryption-reader.decryptPdfNative` | `loadDocument` |
| `app:encryptPdf` | `encryption-writer.encrypt` | `exportEncrypted` (menu) |
| `app:verifySignatures` | `signature-manager.list` + extractSignatures | `loadDocument` signature inspection |
| `app:signPdf` | `signatures/sign-pades` | `showSignDialog` |
| `app:createPkcs12` | node-forge cert + key generation | `showSignDialog` (generate self-signed) |
| `app:upgradeToLTV` | LTV upgrade flow | menu "Upgrade to LTV" |
| `app:addDocumentTimestamp` | DTS signing flow | menu "Add Document Timestamp" |
| `app:checkConformance` | `ConformanceChecker.check` | sidebar Check Conformance button |
| `app:getSecurityInfo` | `SecurityManager.read` | `loadDocument` security panel |
| `app:pkcs11Detect` | pkcs11js slot scan | sign dialog hardware-token picker |
| `app:pkcs11Sign` | pkcs11js C_Sign | signature backend |

## Threat model considerations

- Tab renderers don't see private keys. Signing happens in main.
- Hardware-token PINs entered in the renderer travel via contextBridge
  IPC to main, then to pkcs11js. Both processes are local (same user
  account); the boundary doesn't add isolation beyond best practice.
- Encrypted PDF passwords entered in the renderer prompt travel via
  IPC to main for decryption. Same boundary as above. The plaintext
  bytes returned are kept only in the tab's renderer memory.
- No keys / passwords are written to disk by the app. Temp files for
  print + open-attachment are unencrypted and remain in the OS temp
  dir until the user clears it.

## Limitations

- pdf-lib can't write encrypted output natively. Encryption save
  goes through `encryption-writer.ts` which post-processes the
  pdf-lib output bytes.
- The XFA-specific signature mechanism (`xfa-signatures.ts`) is
  partially implemented — read works, writing isn't wired into the
  UI.
- We don't currently handle Adobe LiveCycle Rights Management (RM)
  encrypted documents.
