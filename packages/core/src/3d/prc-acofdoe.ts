// PRC §10.18 acofdoe (codageOfFrequentDoubleOrExponent) double decoder.
// Inverts ISO 14739-1:2014 §10.18 WriteDouble. Required for any tessellation
// data emitted by real CAD pipelines (Adobe 3DPDFConverter, HOOPS Publish,
// Tetra4D, CATIA, Creo) — without it readDoubleRaw8Bytes mis-decodes after
// the first non-trivial double and the bit cursor desyncs.

import { ACOFDOE_RAW } from './prc-acofdoe-table';

interface AcofdoeEntry {
  /** 0 = VT_double (exact value match), 1 = VT_exponent (covers a (sign, exp) family). */
  type: 0 | 1;
  nbits: number;
  bits: number;
  /** High 32 bits of the stored 64-bit IEEE-754 representative. */
  upper: number;
  /** Low 32 bits. Always 0 for VT_exponent entries. */
  lower: number;
}

const ENTRIES: AcofdoeEntry[] = ACOFDOE_RAW.map(([t, n, b, u, l]) => ({
  type: t as 0 | 1,
  nbits: n,
  bits: b,
  upper: u,
  lower: l,
}));

interface HuffmanNode {
  zero: HuffmanNode | null;
  one: HuffmanNode | null;
  leaf: AcofdoeEntry | null;
}

function buildHuffman(): HuffmanNode {
  const root: HuffmanNode = { zero: null, one: null, leaf: null };
  for (const e of ENTRIES) {
    let node = root;
    for (let i = e.nbits - 1; i >= 0; i--) {
      const bit = (e.bits >>> i) & 1;
      if (bit === 0) {
        if (!node.zero) node.zero = { zero: null, one: null, leaf: null };
        node = node.zero;
      } else {
        if (!node.one) node.one = { zero: null, one: null, leaf: null };
        node = node.one;
      }
    }
    if (node.leaf) {
      throw new Error(`acofdoe: duplicate Huffman leaf for nbits=${e.nbits} bits=0x${e.bits.toString(16)}`);
    }
    node.leaf = e;
  }
  return root;
}

let huffmanRoot: HuffmanNode | null = null;
function getHuffmanRoot(): HuffmanNode {
  if (!huffmanRoot) huffmanRoot = buildHuffman();
  return huffmanRoot;
}

/**
 * Minimum reader interface. The PRC bit reader provides readBits(n: number).
 * We accept this contract so the decoder is decoupled from PRCBitReader.
 */
export interface PRCBitReaderLike {
  readBits(n: number): number;
}

/**
 * Reconstruct an IEEE-754 double from its high 32 bits and a 6-byte mantissa
 * tail. The high bits already encode the sign + exponent + first 4 bits of
 * mantissa (mantissa[51:48]). The 6 bytes are mantissa bytes [47:0] in
 * big-endian order — i.e. file bytes 2..7 of the value.
 */
function buildDouble(upper: number, lower: number, mantTail: number[] | null): number {
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setUint32(0, upper >>> 0, false);
  dv.setUint32(4, lower >>> 0, false);
  if (mantTail) {
    for (let i = 0; i < 6 && i < mantTail.length; i++) {
      dv.setUint8(2 + i, mantTail[i] & 0xFF);
    }
  }
  return dv.getFloat64(0, false);
}

/**
 * Read one double from the bit stream per §10.18. Inverts WriteDouble exactly:
 *   1. Match the variable-length prefix in the acofdoe Huffman tree.
 *   2. If the matched entry is the zero entry, return 0 immediately (no sign).
 *   3. Read the sign bit.
 *   4. If VT_double, return the entry's stored value with sign applied.
 *   5. Read the mantissa-zero indicator. If 0, the mantissa is all zeros —
 *      return entry value with sign applied.
 *   6. Read 4 bits = mantissa[51:48].
 *   7. Read the byte stream encoding mantissa[47:0] (6 bytes), with optional
 *      trim-and-save handling of trailing duplicates.
 */
export function readPrcDouble(br: PRCBitReaderLike): number {
  const root = getHuffmanRoot();
  let node: HuffmanNode | null = root;
  // Walk the Huffman tree bit by bit.
  while (node && !node.leaf) {
    const bit = br.readBits(1);
    node = bit === 0 ? node.zero : node.one;
  }
  if (!node || !node.leaf) {
    throw new Error('acofdoe: invalid Huffman code (fell off tree)');
  }
  const e = node.leaf;

  // Special case: the 2-bit zero entry. WriteDouble returns immediately
  // for ±0 without writing the sign bit.
  if (e.type === 0 && e.upper === 0 && e.lower === 0) {
    return 0;
  }

  // Sign bit
  const negative = br.readBits(1) === 1;

  if (e.type === 0) {
    // VT_double — exact value match
    const v = buildDouble(e.upper, e.lower, null);
    return negative ? -v : v;
  }

  // VT_exponent — sign + exp determined by entry; mantissa follows.
  const mantissaNonZero = br.readBits(1) === 1;
  if (!mantissaNonZero) {
    const v = buildDouble(e.upper, e.lower, null);
    return negative ? -v : v;
  }

  // Read the high nibble of mantissa (mantissa[51:48]).
  const mantTopNibble = br.readBits(4);
  // Patch into upper: byte 1 is bits 23:16 of upper. Its low nibble (bits 19:16)
  // is mantissa[51:48]. We MUST clear the entry's stored nibble before OR'ing —
  // most VT_exponent entries store 0 there, but the NaN entry (0x68e98 →
  // 0x7ff80000) stores 8. Bits 15:0 of upper become bytes 2..3 of the value
  // and are overwritten later by the byte stream, so masking 0xFFF00000 is
  // safe.
  const newUpper = ((e.upper & 0xFFF00000) | (mantTopNibble << 16)) >>> 0;

  // Read mantissa bytes 2..7 (6 bytes total).
  const mantBytes: number[] = [];
  let terminated = false;
  while (mantBytes.length < 6 && !terminated) {
    const flag = br.readBits(1);
    if (flag === 1) {
      mantBytes.push(br.readBits(8));
      continue;
    }
    // flag == 0: 3-bit offset OR terminator (0 / 6).
    const offset = br.readBits(3);
    if (offset === 0) {
      // Terminator without save: fill rest with copies of the last byte
      // (or zero if no bytes written yet — defensive, real writers never emit
      // a terminator-0 with zero bytes preceding because they'd elide the
      // entire mantissa via the mantissa-zero shortcut).
      const last = mantBytes.length > 0 ? mantBytes[mantBytes.length - 1] : 0;
      while (mantBytes.length < 6) mantBytes.push(last);
      terminated = true;
    } else if (offset === 6) {
      // Terminator with save-at-end: read final byte, fill middle with last
      const saveByte = br.readBits(8);
      const last = mantBytes.length > 0 ? mantBytes[mantBytes.length - 1] : 0;
      while (mantBytes.length < 5) mantBytes.push(last);
      mantBytes.push(saveByte);
      terminated = true;
    } else {
      // Back-reference: copy byte at (current - offset)
      if (offset > mantBytes.length) {
        throw new Error(`acofdoe: back-ref offset ${offset} > written ${mantBytes.length}`);
      }
      mantBytes.push(mantBytes[mantBytes.length - offset]);
    }
  }

  while (mantBytes.length < 6) mantBytes.push(0);

  const v = buildDouble(newUpper, 0, mantBytes);
  return negative ? -v : v;
}

/**
 * Test hook: round-trip count for diagnostics. Not used in production.
 */
export function _acofdoeEntryCount(): number {
  return ENTRIES.length;
}
