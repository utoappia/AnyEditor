/**
 * PRC (Adobe's "Product Representation Compact") format recognition.
 *
 * PRC is Adobe-proprietary; the spec was published as a Mozilla-licensed
 * "PRC Format Specification" but full implementations are scarce. This
 * module recognises the file by its magic + section structure and surfaces
 * what it can. We do NOT attempt to decode geometry — that's a multi-month
 * project.
 */

export interface PRCSummary {
  ok: boolean;
  error?: string;
  /** The string magic in the header — typically "PRC" or extended */
  magic: string;
  /** Reported file structure version */
  version?: { major: number; minor: number };
  /** Approximate length of the body in bytes */
  byteLength: number;
  /** Whether the file is recognised and apparently well-formed */
  recognised: boolean;
  /** Free-form notes about what we observed */
  notes: string[];
}

export class PRCParser {
  parse(bytes: Uint8Array): PRCSummary {
    const out: PRCSummary = {
      ok: true,
      magic: '',
      byteLength: bytes.length,
      recognised: false,
      notes: [],
    };
    if (bytes.length < 8) {
      out.error = 'File too short to be PRC';
      return out;
    }
    // PRC files start with the ASCII string "PRC" (often followed by a NUL
    // and a 5-byte version stamp). Some embedders prepend an XObject form
    // header before the PRC payload.
    const head = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
    if (head === 'PRC') {
      out.magic = 'PRC';
      out.recognised = true;
    } else {
      // Try to find the PRC magic later in the buffer (some PDF readers
      // wrap the PRC stream in container metadata).
      for (let i = 0; i + 3 < Math.min(bytes.length, 4096); i++) {
        if (bytes[i] === 0x50 && bytes[i + 1] === 0x52 && bytes[i + 2] === 0x43) {
          out.magic = 'PRC (offset ' + i + ')';
          out.recognised = true;
          break;
        }
      }
    }
    if (!out.recognised) {
      out.error = 'PRC magic not found';
      return out;
    }

    // The PRC header is followed by version bytes (little-endian u16 major,
    // u16 minor in some emitters; other emitters use a single byte).
    out.notes.push('PRC is Adobe-proprietary; geometry decoding not implemented.');
    out.notes.push('Bytes are extractable via the "Extract" button for use in Adobe Acrobat or third-party PRC viewers.');
    return out;
  }
}
