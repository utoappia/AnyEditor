// PRC §11.2 per-call Huffman algorithm.
//
// This is the per-call dynamic Huffman used by the compressed-tessellation
// decoder (§8.8.9) — distinct from the static §10.18 acofdoe table used by
// readPrcDouble (which lives in prc-acofdoe.ts). The encoding is described
// in §11.2 and the bit-stream layout matches the writer pseudocode in the
// spec verbatim:
//
//   numberOfBitsForValues + 1   bits — uNumberOfLeaves
//   8                           bits — uMaxCodeLength
//   per leaf:
//     numberOfBitsForValues     bits — leaf value
//     uMaxCodeLength            bits — leaf code length
//     puLeafCodeLength[v]       bits — leaf code value
//   32                          bits — uCharArraySize (number of symbols to follow)
//   per symbol:
//     puLeafCodeLength[code]    bits — Huffman-coded symbol
//
// Output is packed into machine-word-sized chunks by the spec writer; the
// reader unwraps that container before walking the Huffman bit stream.
//
// CharacterArray writer (§10.6, compressed path):
//   WriteUnsignedInteger(uHuffmanArraySize);
//   for u: WriteUncompressedUnsignedInteger(puHuffmanArray[u]);   // 32 bits each
//   WriteUnsignedInteger(NumberOfBitsUsedInLastInteger);
//
// Within those 32-bit ints, bits are packed LSB-first via
// `*puCurrent |= (pbBitArray[uTot] ? 1 : 0) << v;` where v ∈ [0, 31].
// So bit 0 of int[0] is pbBitArray[0], bit 31 of int[0] is pbBitArray[31],
// bit 0 of int[1] is pbBitArray[32], etc.
//
// All multi-bit fields inside the unpacked stream are also LSB-first per
// the writer pseudocode `&(1 << u)` indexing.

import type { PRCBitReaderLike } from './prc-acofdoe';

interface HuffmanLeaf {
  value: number;
  codeLength: number;
  codeValue: number;
}

interface HuffmanNode {
  zero: HuffmanNode | null;
  one: HuffmanNode | null;
  leaf: HuffmanLeaf | null;
}

/**
 * Decode a §11.2 Huffman-encoded array from the current bit position.
 *
 * @param br        bit reader (same one used by the surrounding entity)
 * @param uNumberOfBitsForValues   number of bits per leaf value (caller-supplied; e.g. 2 for edge_status_array)
 * @returns Uint8Array (or Uint16Array if values exceed 8 bits) of decoded symbols.
 */
interface UIReader extends PRCBitReaderLike {
  readUnsignedInteger?(): number;
}

/**
 * LSB-first cursor over a buffer of pre-extracted bits. The §11.2 Huffman
 * writer packs every multi-bit field LSB-first via `&(1<<u)` indexing, so
 * the reader has to mirror that. We materialise the entire bit stream into
 * a flat array up-front to keep the per-bit logic simple.
 */
class LSBBitReader {
  bits: Uint8Array;
  pos = 0;
  constructor(bits: Uint8Array) { this.bits = bits; }
  readN(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v |= (this.bits[this.pos++] & 1) << i;
    return v >>> 0;
  }
  readBit(): number { return this.bits[this.pos++] & 1; }
}

export function readHuffmanArray(
  br: PRCBitReaderLike,
  uNumberOfBitsForValues: number,
): Uint16Array {
  const reader = br as UIReader;
  if (typeof reader.readUnsignedInteger !== 'function') {
    throw new Error('prc-huffman: bit reader must expose readUnsignedInteger() for the §10.6 wrapper');
  }
  // 1. §10.6 wrapper: uHuffmanArraySize, then that many 32-bit words, then
  //    NumberOfBitsUsedInLastInteger. Each word is read MSB-first 32 bits.
  const uHuffmanArraySize = reader.readUnsignedInteger();
  if (uHuffmanArraySize > 1 << 24) {
    throw new Error(`prc-huffman: implausible huffman_array_size ${uHuffmanArraySize}`);
  }
  if (uHuffmanArraySize === 0) {
    // No bits — symbol count must be 0 per the spec invariants.
    reader.readUnsignedInteger();
    return new Uint16Array(0);
  }
  const words = new Uint32Array(uHuffmanArraySize);
  for (let i = 0; i < uHuffmanArraySize; i++) {
    // WriteUncompressedUnsignedInteger writes the 32-bit value as 4 bytes
    // little-endian (byte 0 = LSB byte first), each byte serialised MSB-first
    // by WriteBits. So the bit-stream layout is: [b0 (MSB-first 8 bits)],
    // [b1], [b2], [b3]. Re-pack into the original uint32 with byte 0 in the
    // low octet.
    const b0 = readNBits(br, 8);
    const b1 = readNBits(br, 8);
    const b2 = readNBits(br, 8);
    const b3 = readNBits(br, 8);
    words[i] = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }
  const numberOfBitsUsedInLastInteger = reader.readUnsignedInteger();

  // 2. Materialise the LSB-first bit stream.
  const totalBits = (uHuffmanArraySize - 1) * 32 + numberOfBitsUsedInLastInteger;
  const bits = new Uint8Array(totalBits);
  let bp = 0;
  for (let w = 0; w < uHuffmanArraySize; w++) {
    const word = words[w];
    const cap = (w === uHuffmanArraySize - 1) ? numberOfBitsUsedInLastInteger : 32;
    for (let v = 0; v < cap; v++) bits[bp++] = (word >>> v) & 1;
  }
  const lsb = new LSBBitReader(bits);

  // 3. Header — all fields are LSB-first within the unpacked stream.
  const uNumberOfLeaves = lsb.readN(uNumberOfBitsForValues + 1);
  if (uNumberOfLeaves === 0) return new Uint16Array(0);
  // Despite its name, `uMaxCodeLength` here is the BIT-WIDTH used to encode
  // each per-leaf codeLength value, not the maximum codeLength itself. The
  // spec writer uses `for(u=0; u < uMaxCodeLength; u++)` so a leaf's
  // codeLength can be up to 2^uMaxCodeLength - 1.
  const codeLengthBitWidth = lsb.readN(8);
  if (codeLengthBitWidth === 0 || codeLengthBitWidth > 8) {
    throw new Error(`prc-huffman: codeLength bit-width ${codeLengthBitWidth} out of (0, 8]`);
  }

  // 4. Per leaf: value, code length, code value (all LSB-first in the unpacked stream).
  const leaves: HuffmanLeaf[] = [];
  for (let i = 0; i < uNumberOfLeaves; i++) {
    const value = lsb.readN(uNumberOfBitsForValues);
    const codeLength = lsb.readN(codeLengthBitWidth);
    if (codeLength === 0 || codeLength > 32) {
      throw new Error(`prc-huffman: leaf[${i}] code length ${codeLength} out of (0, 32]`);
    }
    const codeValue = lsb.readN(codeLength);
    leaves.push({ value, codeLength, codeValue });
  }

  // 5. Build the tree. The codeValue is stored as a bit-reversed canonical
  //    Huffman code: writer emits `&(1<<v)` for v=0..codeLength-1, so the
  //    bit at uCodeValue's LSB position is the FIRST bit in the stream,
  //    which corresponds to the canonical MSB. Equivalently — to walk the
  //    canonical tree, traverse codeValue MSB-first (bit codeLength-1 first).
  //    Verified against ISO 14739-1:2014 sample files where this is the only
  //    interpretation that produces a prefix-free code.
  const root: HuffmanNode = { zero: null, one: null, leaf: null };
  for (const lf of leaves) {
    let node = root;
    for (let i = lf.codeLength - 1; i >= 0; i--) {
      const bit = (lf.codeValue >>> i) & 1;
      if (bit === 0) { node.zero ??= { zero: null, one: null, leaf: null }; node = node.zero; }
      else           { node.one  ??= { zero: null, one: null, leaf: null }; node = node.one; }
    }
    if (node.leaf) {
      throw new Error(`prc-huffman: duplicate code 0x${lf.codeValue.toString(16)} (length ${lf.codeLength})`);
    }
    node.leaf = lf;
  }

  // 6. Symbol count + decoded symbols.
  const uCharArraySize = lsb.readN(32);
  if (uCharArraySize > 1 << 28) {
    throw new Error(`prc-huffman: implausible symbol count ${uCharArraySize}`);
  }
  const out = new Uint16Array(uCharArraySize);
  for (let i = 0; i < uCharArraySize; i++) {
    let node: HuffmanNode = root;
    while (!node.leaf) {
      const bit = lsb.readBit();
      const next = bit === 0 ? node.zero : node.one;
      if (!next) throw new Error(`prc-huffman: invalid code at symbol ${i}`);
      node = next;
    }
    out[i] = node.leaf.value;
  }
  return out;
}

/**
 * Read up to 32 bits into an unsigned integer. Wrapper that handles n=0
 * and n>30 (the latter must be split because JS's `<<` operator works on
 * 32-bit signed ints and can yield negative results for n=31/32).
 */
function readNBits(br: PRCBitReaderLike, n: number): number {
  if (n === 0) return 0;
  if (n <= 30) return br.readBits(n) >>> 0;
  // Split into two reads.
  const high = br.readBits(n - 16);
  const low = br.readBits(16);
  return (high * 0x10000 + low) >>> 0;
}

// ---------------------------------------------------------------------------
//  Encoder — only used for self-tests; produces the same bit stream as
//  the spec's WriteHuffman pseudocode.
// ---------------------------------------------------------------------------

/**
 * Build a Huffman tree from per-symbol frequencies (priority queue, length-
 * limited to maxCodeLength bits per spec). Returns the canonical leaves.
 */
function buildLeaves(
  symbols: ArrayLike<number>,
  numberOfBitsForValues: number,
  maxCodeLength: number,
): HuffmanLeaf[] {
  // Compute frequencies for each value 0..(2^numberOfBitsForValues - 1).
  const maxValue = 1 << numberOfBitsForValues;
  const freq = new Uint32Array(maxValue);
  for (let i = 0; i < symbols.length; i++) freq[symbols[i]]++;

  // Collect non-zero-frequency symbols.
  type PQ = { value: number; freq: number; left: PQ | null; right: PQ | null; len: number };
  const nodes: PQ[] = [];
  for (let v = 0; v < maxValue; v++) {
    if (freq[v] > 0) nodes.push({ value: v, freq: freq[v], left: null, right: null, len: 0 });
  }
  if (nodes.length === 0) return [];
  if (nodes.length === 1) {
    // Single symbol — represent with a 1-bit code.
    return [{ value: nodes[0].value, codeLength: 1, codeValue: 0 }];
  }

  // Build the tree by repeatedly combining the two lowest-frequency nodes.
  const queue = [...nodes];
  while (queue.length > 1) {
    queue.sort((a, b) => a.freq - b.freq);
    const a = queue.shift()!;
    const b = queue.shift()!;
    queue.push({
      value: -1, freq: a.freq + b.freq, left: a, right: b, len: 0,
    });
  }
  const root = queue[0];

  // Walk the tree to compute code lengths.
  const lengths = new Map<number, number>();
  function walk(node: PQ, depth: number): void {
    if (node.left || node.right) {
      if (node.left) walk(node.left, depth + 1);
      if (node.right) walk(node.right, depth + 1);
    } else {
      lengths.set(node.value, depth || 1);
    }
  }
  walk(root, 0);

  // Cap at maxCodeLength (truncate; in practice for tessellation inputs the
  // tree is small enough this never triggers).
  for (const [k, v] of lengths) {
    if (v > maxCodeLength) lengths.set(k, maxCodeLength);
  }

  // Assign canonical codes (sorted by length then value).
  const sorted = [...lengths.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out: HuffmanLeaf[] = [];
  let code = 0;
  let prevLen = 0;
  for (const [value, len] of sorted) {
    if (prevLen !== 0 && len > prevLen) code <<= (len - prevLen);
    out.push({ value, codeLength: len, codeValue: code });
    code++;
    prevLen = len;
  }
  return out;
}

/**
 * Write a §11.2 Huffman-encoded array. Used by self-tests only.
 *
 * @param bw  bit writer
 * @param symbols  values to encode
 * @param numberOfBitsForValues  bit width per leaf value
 */
export function writeHuffmanArray(
  bw: { writeBits(value: number, n: number): void },
  symbols: ArrayLike<number>,
  numberOfBitsForValues: number,
): void {
  const maxCodeLength = 32;
  const leaves = buildLeaves(symbols, numberOfBitsForValues, maxCodeLength);
  // 1. uNumberOfLeaves on (numberOfBitsForValues + 1) bits.
  writeNBits(bw, leaves.length, numberOfBitsForValues + 1);
  if (leaves.length === 0) {
    writeNBits(bw, 0, 32); // size = 0
    return;
  }
  // 2. uMaxCodeLength on 8 bits.
  const actualMax = leaves.reduce((m, lf) => Math.max(m, lf.codeLength), 0);
  writeNBits(bw, actualMax, 8);
  // 3. Each leaf.
  for (const lf of leaves) {
    writeNBits(bw, lf.value, numberOfBitsForValues);
    writeNBits(bw, lf.codeLength, actualMax);
    writeNBits(bw, lf.codeValue, lf.codeLength);
  }
  // 4. uCharArraySize.
  writeNBits(bw, symbols.length, 32);
  // 5. Encoded symbols (look up code per symbol).
  const codeBy: Map<number, HuffmanLeaf> = new Map();
  for (const lf of leaves) codeBy.set(lf.value, lf);
  for (let i = 0; i < symbols.length; i++) {
    const lf = codeBy.get(symbols[i]);
    if (!lf) throw new Error(`writeHuffmanArray: symbol ${symbols[i]} has no leaf`);
    writeNBits(bw, lf.codeValue, lf.codeLength);
  }
}

function writeNBits(bw: { writeBits(value: number, n: number): void }, value: number, n: number): void {
  if (n === 0) return;
  if (n <= 30) { bw.writeBits(value >>> 0, n); return; }
  const high = Math.floor(value / 0x10000);
  const low = value & 0xffff;
  bw.writeBits(high, n - 16);
  bw.writeBits(low, 16);
}
