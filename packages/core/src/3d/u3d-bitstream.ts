/**
 * U3D bit-encoding primitives — ECMA-363 (4th edition, June 2007), §10 +
 * Annex A.
 *
 * The U3D file format passes every value in a block's Data section through
 * a static-range arithmetic coder with byte-bit-reversal. The block header
 * (block type, data size, meta data size — 12 bytes total) is the only
 * portion of a block that is plain little-endian; everything inside the
 * Data and Meta-Data sections must be read through these primitives.
 *
 * This module exports:
 *   - {@link BitStreamRead}  — Annex A.3.2 mirror, used to decode block bodies.
 *   - {@link BitStreamWrite} — Annex A.3.1 mirror, used by the test harness
 *                              and the (eventual) U3D writer.
 *   - {@link ContextManager} — adaptive cumulative-frequency tables.
 *   - constants: STATIC_FULL, MAX_RANGE, etc.
 *
 * Both readers and writers maintain identical state machines, so a value
 * round-trips byte-for-byte.
 */

// ---------------------------------------------------------------------------
//  Constants
// ---------------------------------------------------------------------------

export const CONTEXT8 = 0;
/**
 * Boundary between dynamic and static contexts.
 *
 * Per Annex A.2.3 (page 180) of the spec, dynamic contexts occupy
 * `0x0001..0x3FFF` and static contexts `0x4000..0x7FFF`, suggesting
 * STATIC_FULL = `0x4000`. **However**, the reference implementation
 * (`ningfei/u3d` — the IDTFConverter shipped with the spec sample
 * software) declares `uACStaticFull = 0x00000400` in
 * `RTL/Component/Include/IFXACContext.h`. Real-world files written by
 * IDTFConverter (and Acrobat 3D, which derives from the same code base)
 * follow the *reference* convention. Decoders that use 0x4000 fail to
 * read those files because the context numbers used by the encoder
 * (e.g. `uACContextShadingID = 65`) fall in the dynamic range under
 * the encoder's 0x400 convention but in *no* range under the spec's
 * 0x4000 convention. We follow the reference.
 */
export const STATIC_FULL = 0x00000400;
/** Per §10.4: max R for static contexts. Reference: `uACMaxRange = uACStaticFull + 0x3FFF`. */
export const MAX_RANGE = 0x00003fff;
export const HALF_MASK = 0x00008000;
export const NOT_HALF_MASK = 0x00007fff;
export const QUARTER_MASK = 0x00004000;
export const NOT_THREE_QUARTER_MASK = 0x00003fff;

/** "Elephant": when total occurrences in a context histogram exceed this,
 *  halve all counts to give recent values more weight. */
export const ELEPHANT = 0x00001fff;
export const MAX_SYMBOL_IN_HISTOGRAM = 0x0000ffff;

/** Bit-reverse of 4-bit nibbles, used by Read15Bits and SwapBits8. */
export const SWAP8 = new Uint8Array([0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15]);

/** Number of leading equal HBit pairs in a (high, low) state, used by the
 *  reader's bit-shift loop. */
export const READ_COUNT = new Uint8Array([4, 3, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);

/** Mask that clears the upper N bits of a 16-bit value (N = 0..4). */
export const FAST_NOT_MASK = new Uint32Array([0x0000ffff, 0x00007fff, 0x00003fff, 0x00001fff, 0x00000fff]);

// ---------------------------------------------------------------------------
//  ContextManager — adaptive cumulative-frequency tables.
// ---------------------------------------------------------------------------

/**
 * Implementation of Annex A.3.3.
 *
 * For dynamic contexts (1..STATIC_FULL-1) we keep a histogram (`symbolCount`)
 * and a derived cumulative-from-the-top sum (`cumulativeCount[k]` = number of
 * occurrences of any symbol >= k). The escape symbol lives at index 0.
 *
 * For static contexts (>= STATIC_FULL) and CONTEXT8 the histogram is
 * uniform and frequencies are 1 for every legal symbol.
 */
export class ContextManager {
  private symbolCount: (Uint32Array | null)[] = [];
  private cumulativeCount: (Uint32Array | null)[] = [];

  /** Increment the frequency of `symbol` in the dynamic histogram for
   *  `context`. No-op for static contexts (context > STATIC_FULL) and
   *  CONTEXT8. Context == STATIC_FULL is the largest dynamic context. */
  addSymbol(context: number, symbol: number): void {
    if (context > STATIC_FULL || context === CONTEXT8) return;
    if (symbol >= MAX_SYMBOL_IN_HISTOGRAM) return;

    let cum = this.cumulativeCount[context];
    let sym = this.symbolCount[context];

    if (!cum || cum.length <= symbol) {
      // (Re)allocate. The reference grows by symbol+ARRAY_SIZE_INCR (=32).
      const newLen = symbol + 32;
      const newCum = new Uint32Array(newLen);
      const newSym = new Uint32Array(newLen);
      if (!cum) {
        // Fresh context: seed escape symbol at index 0 with frequency 1.
        newCum[0] = 1;
        newSym[0] = 1;
      } else {
        for (let i = 0; i < cum.length; i++) {
          newCum[i] = cum[i];
          newSym[i] = sym![i];
        }
      }
      cum = newCum;
      sym = newSym;
      this.cumulativeCount[context] = cum;
      this.symbolCount[context] = sym;
    }

    const symArr = sym!;
    const cumArr = cum!;

    if (cumArr[0] >= ELEPHANT) {
      let acc = 0;
      for (let i = cumArr.length - 1; i >= 0; i--) {
        symArr[i] = symArr[i] >>> 1;
        acc += symArr[i];
        cumArr[i] = acc;
      }
      symArr[0] += 1;
      cumArr[0] += 1;
    }

    symArr[symbol] += 1;
    for (let i = 0; i <= symbol; i++) {
      cumArr[i] += 1;
    }
  }

  getSymbolFrequency(context: number, symbol: number): number {
    // Reference: dynamic path is taken for `context <= STATIC_FULL` (and != 0).
    // STATIC_FULL itself is a dynamic context, NOT static R=0.
    if (context > STATIC_FULL || context === CONTEXT8) return 1;
    const sym = this.symbolCount[context];
    if (sym && symbol < sym.length) return sym[symbol] >>> 0;
    if (symbol === 0) return 1;
    return 0;
  }

  /** Cumulative frequency of all symbols whose value is *less than* `symbol`,
   *  per Annex A.3.3 GetCumulativeSymbolFrequency. */
  getCumulativeSymbolFrequency(context: number, symbol: number): number {
    if (context > STATIC_FULL || context === CONTEXT8) {
      return symbol - 1;
    }
    const cum = this.cumulativeCount[context];
    if (!cum) return 0;
    if (symbol < cum.length) return (cum[0] - cum[symbol]) >>> 0;
    return cum[0] >>> 0;
  }

  /** Total occurrences of all symbols in this context (including escape). */
  getTotalSymbolFrequency(context: number): number {
    if (context <= STATIC_FULL && context !== CONTEXT8) {
      const cum = this.cumulativeCount[context];
      return cum ? cum[0] >>> 0 : 1;
    }
    if (context === CONTEXT8) return 256;
    return context - STATIC_FULL;
  }

  /** Inverse of `getCumulativeSymbolFrequency`: smallest symbol whose
   *  cumulative-frequency-of-smaller-symbols is <= `freq`. */
  getSymbolFromFrequency(context: number, freq: number): number {
    if (context <= STATIC_FULL && context !== CONTEXT8) {
      const cum = this.cumulativeCount[context];
      if (!cum || freq === 0 || cum[0] < freq) return 0;
      let r = 0;
      for (let i = 0; i < cum.length; i++) {
        const cumFreq = (cum[0] - cum[i]) >>> 0;
        if (cumFreq <= freq) r = i;
        else break;
      }
      return r;
    }
    return freq + 1;
  }
}

// ---------------------------------------------------------------------------
//  Float helpers — shared scratch buffer for U32 <-> F32 / F64 marshaling.
//  An ArrayBuffer of size 8 lets us alias U32/F32/F64 by reading the same
//  underlying bytes through different typed-array views.
// ---------------------------------------------------------------------------

const _scratch = new ArrayBuffer(8);
const _u32 = new Uint32Array(_scratch);
const _f32 = new Float32Array(_scratch);
const _f64 = new Float64Array(_scratch);

export function u32ToF32(u: number): number {
  _u32[0] = u >>> 0;
  return _f32[0];
}

export function f32ToU32(f: number): number {
  _f32[0] = f;
  return _u32[0] >>> 0;
}

export function u32PairToF64(lo: number, hi: number): number {
  _u32[0] = lo >>> 0;
  _u32[1] = hi >>> 0;
  return _f64[0];
}

export function f64ToU32Pair(d: number): { lo: number; hi: number } {
  _f64[0] = d;
  return { lo: _u32[0] >>> 0, hi: _u32[1] >>> 0 };
}

// ---------------------------------------------------------------------------
//  Typed errors — surface common failure modes so callers can react.
// ---------------------------------------------------------------------------

/** Thrown when a U3D file-format invariant is violated. */
export class U3DDecodeError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'U3DDecodeError';
  }
}

// ---------------------------------------------------------------------------
//  BitStreamRead — Annex A.3.2 mirror.
// ---------------------------------------------------------------------------

export class BitStreamRead {
  private data: Uint32Array;
  private dataPosition = 0;
  private dataBitOffset = 0;
  private dataLocal = 0;
  private dataLocalNext = 0;

  // Arithmetic coder state.
  private high = 0x0000ffff;
  private low = 0;
  private underflow = 0;
  private code = 0;

  private contextManager = new ContextManager();
  /** Length of the source byte buffer. Used to bound `readString` so a
   *  malformed length prefix can't cause an unbounded allocation. */
  private readonly sourceLengthBytes: number;

  constructor(bytes: Uint8Array) {
    // Pad to a multiple of 4 bytes plus 4 extra so dataLocalNext lookahead is safe.
    this.sourceLengthBytes = bytes.length;
    const padded = (bytes.length + 3) & ~3;
    const buf = new Uint8Array(padded + 4);
    buf.set(bytes);
    this.data = new Uint32Array(buf.buffer, buf.byteOffset, buf.length >>> 2);
    this.getLocal();
  }

  // ---- internal bit plumbing -----------------------------------------------

  private incrementPosition(): void {
    this.dataPosition += 1;
    this.dataLocal = this.dataPosition < this.data.length ? this.data[this.dataPosition] : 0;
    this.dataLocalNext =
      this.dataPosition + 1 < this.data.length ? this.data[this.dataPosition + 1] : 0;
  }

  private getLocal(): void {
    this.dataLocal = this.dataPosition < this.data.length ? this.data[this.dataPosition] : 0;
    this.dataLocalNext =
      this.dataPosition + 1 < this.data.length ? this.data[this.dataPosition + 1] : 0;
  }

  private getBitCount(): number {
    return (this.dataPosition << 5) + this.dataBitOffset;
  }

  private seekToBit(position: number): void {
    this.dataPosition = position >>> 5;
    this.dataBitOffset = position & 31;
    this.getLocal();
  }

  private readBit(): number {
    const v = (this.dataLocal >>> this.dataBitOffset) & 1;
    this.dataBitOffset += 1;
    if (this.dataBitOffset >= 32) {
      this.dataBitOffset -= 32;
      this.incrementPosition();
    }
    return v;
  }

  private read15Bits(): number {
    let v = (this.dataLocal >>> this.dataBitOffset) & 0xffffffff;
    if (this.dataBitOffset > 17) {
      v |= (this.dataLocalNext << (32 - this.dataBitOffset)) >>> 0;
    }
    v = (v + v) >>> 0;
    v =
      (SWAP8[(v >>> 12) & 0xf]) |
      ((SWAP8[(v >>> 8) & 0xf]) << 4) |
      ((SWAP8[(v >>> 4) & 0xf]) << 8) |
      ((SWAP8[v & 0xf]) << 12);
    this.dataBitOffset += 15;
    if (this.dataBitOffset >= 32) {
      this.dataBitOffset -= 32;
      this.incrementPosition();
    }
    return v >>> 0;
  }

  // ---- public uncompressed reads (route through CONTEXT8) -----------------

  readU8(): number {
    const sym = this.readSymbol(CONTEXT8) - 1;
    return ((SWAP8[sym & 0xf] << 4) | SWAP8[(sym >>> 4) & 0xf]) >>> 0;
  }
  readU16(): number {
    const lo = this.readU8();
    const hi = this.readU8();
    return (lo | (hi << 8)) >>> 0;
  }
  readU32(): number {
    const lo = this.readU16();
    const hi = this.readU16();
    return (lo | (hi << 16)) >>> 0;
  }
  readU64(): { lo: number; hi: number } {
    const lo = this.readU32();
    const hi = this.readU32();
    return { lo, hi };
  }
  readI16(): number {
    const u = this.readU16();
    return u > 0x7fff ? u - 0x10000 : u;
  }
  readI32(): number {
    return this.readU32() | 0;
  }
  readF32(): number {
    return u32ToF32(this.readU32());
  }
  readF64(): number {
    const lo = this.readU32();
    const hi = this.readU32();
    return u32PairToF64(lo, hi);
  }
  readString(): string {
    const len = this.readU16();
    // Bound length against the underlying buffer so a malformed length prefix
    // can't trigger a multi-megabyte allocation. The bit stream pads to word
    // boundaries, so a string can occupy at most `sourceLengthBytes` bytes.
    if (len > this.sourceLengthBytes) {
      throw new U3DDecodeError(
        `String length ${len} exceeds block data size ${this.sourceLengthBytes}`,
      );
    }
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = this.readU8();
    return new TextDecoder('utf-8').decode(bytes);
  }

  // ---- compressed reads ----------------------------------------------------

  /** Per ECMA-363 §10.4.5–§10.4.7. Compressed when context is dynamic
   *  (1..STATIC_FULL-1) or when context is static with R <= MAX_RANGE.
   *  Otherwise read uncompressed. */
  private isCompressedContext(context: number): boolean {
    if (context === CONTEXT8) return false;
    if (context < STATIC_FULL) return true;
    return context - STATIC_FULL <= MAX_RANGE;
  }

  readCompressedU32(context: number): number {
    if (this.isCompressedContext(context)) {
      const symbol = this.readSymbol(context);
      if (symbol !== 0) return symbol - 1;
      const v = this.readU32();
      this.contextManager.addSymbol(context, (v + 1) >>> 0);
      return v;
    }
    return this.readU32();
  }
  readCompressedU16(context: number): number {
    if (this.isCompressedContext(context)) {
      const symbol = this.readSymbol(context);
      if (symbol !== 0) return symbol - 1;
      const v = this.readU16();
      this.contextManager.addSymbol(context, (v + 1) >>> 0);
      return v;
    }
    return this.readU16();
  }
  readCompressedU8(context: number): number {
    if (this.isCompressedContext(context)) {
      const symbol = this.readSymbol(context);
      if (symbol !== 0) return symbol - 1;
      const v = this.readU8();
      this.contextManager.addSymbol(context, (v + 1) >>> 0);
      return v;
    }
    return this.readU8();
  }

  /** Bit position in the stream (for diagnostics). */
  position(): number {
    return this.getBitCount();
  }

  /** Current byte offset into the source buffer. Only meaningful when the
   *  reader is byte-aligned (e.g. after reading a sequence of bit-encoded
   *  uncompressed bytes). The static-256 arithmetic coder used for U8/U16/
   *  U32/F32 reads produces exactly 8 bits per source byte, so this is
   *  reliable after such reads. */
  byteOffset(): number {
    return Math.ceil(this.getBitCount() / 8);
  }

  /** Annex A.3.2 ReadSymbol. */
  private readSymbol(context: number): number {
    const position = this.getBitCount();
    this.code = this.readBit();
    this.dataBitOffset += this.underflow;
    while (this.dataBitOffset >= 32) {
      this.dataBitOffset -= 32;
      this.incrementPosition();
    }
    const fifteen = this.read15Bits();
    this.code = ((this.code << 15) | fifteen) >>> 0;
    this.seekToBit(position);

    const totalCumFreq = this.contextManager.getTotalSymbolFrequency(context);
    const range = this.high + 1 - this.low;
    const codeCumFreq = Math.floor((totalCumFreq * (1 + this.code - this.low) - 1) / range);
    const symbol = this.contextManager.getSymbolFromFrequency(context, codeCumFreq);
    const valueCumFreq = this.contextManager.getCumulativeSymbolFrequency(context, symbol);
    const valueFreq = this.contextManager.getSymbolFrequency(context, symbol);

    let low = this.low;
    let high = this.high;
    high = (low - 1 + Math.floor((range * (valueCumFreq + valueFreq)) / totalCumFreq)) >>> 0;
    low = (low + Math.floor((range * valueCumFreq) / totalCumFreq)) >>> 0;
    this.contextManager.addSymbol(context, symbol);

    let bitCount = READ_COUNT[((low >>> 12) ^ (high >>> 12)) & 0x0f];
    low = (low & FAST_NOT_MASK[bitCount]) >>> 0;
    high = (high & FAST_NOT_MASK[bitCount]) >>> 0;
    high = ((high << bitCount) | ((1 << bitCount) - 1)) >>> 0;
    low = (low << bitCount) >>> 0;

    let maskedLow = low & HALF_MASK;
    let maskedHigh = high & HALF_MASK;
    // Cap the renormalization loop. In a healthy stream this loop runs at
    // most ~16 times (the bits in low/high get shifted out). If the bit
    // stream is exhausted and we're feeding all zeros, low/high can become
    // EQUAL, which makes the loop spin forever (their HALF_MASK bits stay
    // identical no matter how many shifts). Throwing here surfaces the
    // exhaustion as a typed error rather than an OOM.
    let renormIterations = 0;
    while ((maskedLow | maskedHigh) === 0 || (maskedLow === HALF_MASK && maskedHigh === HALF_MASK)) {
      if (renormIterations++ > 64) {
        throw new U3DDecodeError(
          'Arithmetic-coder renormalization loop exceeded 64 iterations — ' +
          'bit stream is likely exhausted or misaligned',
        );
      }
      low = ((low & NOT_HALF_MASK) << 1) >>> 0;
      high = (((high & NOT_HALF_MASK) << 1) | 1) >>> 0;
      maskedLow = low & HALF_MASK;
      maskedHigh = high & HALF_MASK;
      bitCount++;
    }

    const savedBitsLow = maskedLow;
    const savedBitsHigh = maskedHigh;
    if (bitCount > 0) {
      bitCount += this.underflow;
      this.underflow = 0;
    }

    maskedLow = low & QUARTER_MASK;
    maskedHigh = high & QUARTER_MASK;
    let extraUnderflow = 0;
    while (maskedLow === QUARTER_MASK && maskedHigh === 0) {
      if (extraUnderflow > 64) {
        throw new U3DDecodeError(
          'Arithmetic-coder underflow loop exceeded 64 iterations — ' +
          'bit stream is likely exhausted or misaligned',
        );
      }
      low = (low & NOT_THREE_QUARTER_MASK) >>> 0;
      high = (high & NOT_THREE_QUARTER_MASK) >>> 0;
      low = (low + low) >>> 0;
      high = ((high + high) | 1) >>> 0;
      maskedLow = low & QUARTER_MASK;
      maskedHigh = high & QUARTER_MASK;
      extraUnderflow++;
    }
    this.underflow += extraUnderflow;

    low |= savedBitsLow;
    high |= savedBitsHigh;
    this.low = low >>> 0;
    this.high = high >>> 0;

    this.dataBitOffset += bitCount;
    while (this.dataBitOffset >= 32) {
      this.dataBitOffset -= 32;
      this.incrementPosition();
    }
    return symbol;
  }
}

// ---------------------------------------------------------------------------
//  BitStreamWrite — Annex A.3.1 mirror. Writers are needed for the synthetic
//  test harness and any future U3D *writer*.
// ---------------------------------------------------------------------------

export class BitStreamWrite {
  private data: number[] = [];
  private dataPosition = 0;
  private dataBitOffset = 0;
  private dataLocal = 0;
  private dataLocalNext = 0;
  private high = 0x0000ffff;
  private low = 0;
  private underflow = 0;
  private compressed = false;
  private contextManager = new ContextManager();

  private getLocal(): void {
    while (this.data.length <= this.dataPosition + 1) this.data.push(0);
    this.dataLocal = this.data[this.dataPosition];
    this.dataLocalNext = this.data[this.dataPosition + 1];
  }
  private putLocal(): void {
    while (this.data.length <= this.dataPosition + 1) this.data.push(0);
    this.data[this.dataPosition] = this.dataLocal;
    this.data[this.dataPosition + 1] = this.dataLocalNext;
  }
  private incrementPosition(): void {
    this.dataPosition += 1;
    while (this.data.length <= this.dataPosition + 1) this.data.push(0);
    this.dataLocal = this.data[this.dataPosition];
    this.dataLocalNext = this.data[this.dataPosition + 1];
  }
  private writeBit(bit: number): void {
    this.getLocal();
    const mask = 1 << this.dataBitOffset;
    this.dataLocal = ((this.dataLocal & ~mask) | ((bit & 1) << this.dataBitOffset)) >>> 0;
    this.putLocal();
    this.dataBitOffset += 1;
    if (this.dataBitOffset >= 32) {
      this.dataBitOffset -= 32;
      this.incrementPosition();
    }
  }

  /** WriteSymbol from Annex A.3.1. */
  private writeSymbol(context: number, value: number): boolean {
    let symbol = value + 1;
    let escape = false;
    let totalCumFreq = this.contextManager.getTotalSymbolFrequency(context);
    let symbolCumFreq = this.contextManager.getCumulativeSymbolFrequency(context, symbol);
    let symbolFreq = this.contextManager.getSymbolFrequency(context, symbol);
    if (symbolFreq === 0) {
      symbol = 0;
      symbolCumFreq = this.contextManager.getCumulativeSymbolFrequency(context, symbol);
      symbolFreq = this.contextManager.getSymbolFrequency(context, symbol);
    }
    if (symbol === 0) escape = true;
    const range = this.high + 1 - this.low;
    this.high = (this.low - 1 + Math.floor((range * (symbolCumFreq + symbolFreq)) / totalCumFreq)) >>> 0;
    this.low = (this.low + Math.floor((range * symbolCumFreq) / totalCumFreq)) >>> 0;
    this.contextManager.addSymbol(context, symbol);

    let bit = (this.low >>> 15) & 1;
    while ((this.high & HALF_MASK) === (this.low & HALF_MASK)) {
      this.high = (this.high & ~HALF_MASK) >>> 0;
      this.high = ((this.high + this.high + 1) | 0) >>> 0;
      this.writeBit(bit);
      while (this.underflow > 0) {
        this.underflow -= 1;
        this.writeBit((~bit) & 1);
      }
      this.low = (this.low & ~HALF_MASK) >>> 0;
      this.low = (this.low + this.low) >>> 0;
      bit = (this.low >>> 15) & 1;
    }
    while ((this.high & QUARTER_MASK) === 0 && (this.low & QUARTER_MASK) === QUARTER_MASK) {
      this.high = (this.high & ~HALF_MASK) >>> 0;
      this.high = (this.high << 1) >>> 0;
      this.low = (this.low << 1) >>> 0;
      this.high = (this.high | HALF_MASK) >>> 0;
      this.high = (this.high | 1) >>> 0;
      this.low = (this.low & ~HALF_MASK) >>> 0;
      this.underflow += 1;
    }
    return escape;
  }

  u8(value: number): void {
    let symbol = value & 0xff;
    symbol = ((SWAP8[symbol & 0xf] << 4) | (SWAP8[(symbol >>> 4) & 0xf])) >>> 0;
    this.writeSymbol(CONTEXT8, symbol);
  }
  u16(value: number): void {
    this.u8(value & 0xff);
    this.u8((value >>> 8) & 0xff);
  }
  u32(value: number): void {
    this.u16(value & 0xffff);
    this.u16((value >>> 16) & 0xffff);
  }
  u64(lo: number, hi: number): void {
    this.u32(lo);
    this.u32(hi);
  }
  i16(value: number): void {
    this.u16(value < 0 ? value + 0x10000 : value);
  }
  i32(value: number): void {
    this.u32(value | 0);
  }
  f32(value: number): void {
    this.u32(f32ToU32(value));
  }
  f64(value: number): void {
    const { lo, hi } = f64ToU32Pair(value);
    this.u32(lo);
    this.u32(hi);
  }
  string(s: string): void {
    const bytes = new TextEncoder().encode(s);
    this.u16(bytes.length);
    for (const b of bytes) this.u8(b);
  }

  compressedU32(context: number, value: number): void {
    this.compressed = true;
    const compressed =
      context !== 0 &&
      (context < STATIC_FULL || context - STATIC_FULL <= MAX_RANGE);
    if (compressed) {
      const escape = this.writeSymbol(context, value);
      if (escape) {
        this.u32(value);
        this.contextManager.addSymbol(context, (value + 1) >>> 0);
      }
    } else {
      this.u32(value);
    }
  }
  compressedU16(context: number, value: number): void {
    this.compressed = true;
    const compressed =
      context !== 0 &&
      (context < STATIC_FULL || context - STATIC_FULL <= MAX_RANGE);
    if (compressed) {
      const escape = this.writeSymbol(context, value);
      if (escape) {
        this.u16(value);
        this.contextManager.addSymbol(context, (value + 1) >>> 0);
      }
    } else {
      this.u16(value);
    }
  }
  compressedU8(context: number, value: number): void {
    this.compressed = true;
    const compressed =
      context !== 0 &&
      (context < STATIC_FULL || context - STATIC_FULL <= MAX_RANGE);
    if (compressed) {
      const escape = this.writeSymbol(context, value);
      if (escape) {
        this.u8(value);
        this.contextManager.addSymbol(context, (value + 1) >>> 0);
      }
    } else {
      this.u8(value);
    }
  }

  toBytes(): Uint8Array {
    if (this.compressed) this.u32(0);
    if ((this.dataBitOffset & 7) !== 0) {
      this.dataBitOffset += 8 - (this.dataBitOffset & 7);
      if (this.dataBitOffset >= 32) {
        this.dataBitOffset -= 32;
        this.incrementPosition();
      }
    }
    const numBytes = (this.dataPosition << 2) + (this.dataBitOffset >>> 3);
    while (this.data.length <= this.dataPosition + 1) this.data.push(0);
    this.putLocal();
    const out = new Uint8Array(numBytes);
    for (let i = 0; i < numBytes; i++) {
      const word = this.data[i >>> 2];
      out[i] = (word >>> ((i & 3) * 8)) & 0xff;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
//  Block walking helpers (block headers are plain little-endian, not bit-encoded).
// ---------------------------------------------------------------------------

export interface RawBlock {
  type: number;
  data: Uint8Array;
  meta: Uint8Array;
  /** Start offset of this block's *data* section in the source bytes. */
  dataOffset: number;
  /** Total size in the byte stream including padding. */
  totalSize: number;
}

export function alignSize(n: number): number {
  return n + ((4 - (n % 4)) % 4);
}

/** Walk all blocks in a U3D byte stream. Stops on truncation or an invalid
 *  Data/Meta size that would extend past EOF. */
export function* walkBlocks(bytes: Uint8Array): Generator<RawBlock> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  let safety = 0;
  while (off + 12 <= bytes.length && safety < 1_000_000) {
    safety++;
    const type = view.getUint32(off, true);
    const dataSize = view.getUint32(off + 4, true);
    const metaSize = view.getUint32(off + 8, true);
    const dataOffset = off + 12;
    const padData = alignSize(dataSize);
    const padMeta = alignSize(metaSize);
    const total = 12 + padData + padMeta;
    if (off + total > bytes.length) break;
    yield {
      type,
      data: bytes.subarray(dataOffset, dataOffset + dataSize),
      meta: bytes.subarray(dataOffset + padData, dataOffset + padData + metaSize),
      dataOffset,
      totalSize: total,
    };
    off += total;
  }
}

// ---------------------------------------------------------------------------
//  BlockEmitter — assemble raw block bytes for the writer / synthetic harness.
// ---------------------------------------------------------------------------

export class BlockEmitter {
  private parts: Uint8Array[] = [];
  emitBlock(type: number, data: Uint8Array, meta: Uint8Array = new Uint8Array(0)): void {
    const padData = alignSize(data.length);
    const padMeta = alignSize(meta.length);
    const out = new Uint8Array(12 + padData + padMeta);
    const view = new DataView(out.buffer);
    view.setUint32(0, type, true);
    view.setUint32(4, data.length, true);
    view.setUint32(8, meta.length, true);
    out.set(data, 12);
    out.set(meta, 12 + padData);
    this.parts.push(out);
  }
  toBytes(): Uint8Array {
    const total = this.parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of this.parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }
}
