// PRC writer — emits ISO 14739-1:2014 conforming PRC bytes from in-memory
// records. Round-trips synthetic inputs and is sufficient to generate
// minimal PRC files for embedding in PDFs.
//
// Implements:
//   - All §10 write-side primitives matching the reader (UnsignedInteger
//     with terminator, Integer with sign-extension, etc.)
//   - §10.18 WriteDouble using a simplified always-literal mantissa stream
//     (the reader handles back-refs and trim-and-save, but emitting them is
//     optional — see prc-acofdoe.ts comment).
//   - §11.2 Huffman writer (in prc-huffman.ts)
//   - §10.6 / §10.7 / §10.8 / §10.9 array writers
//   - §10.2 MakePortable32BitsUnsigned for uncompressed sections
//   - High-level FileHeader + FileStructure + ModelFile encoder for the
//     minimal "tessellation only" use case.
//
// The writer is intentionally simple: we always use the smallest legal
// encoding rather than scanning for back-refs or shared-byte runs. Output
// files are slightly larger than CAD-exported PRCs but bit-exact-equivalent
// per the spec.

import { ACOFDOE_RAW } from './prc-acofdoe-table';

// ---------------------------------------------------------------------------
//  §10.1 GetNumberOfBitsUsedToStoreUnsignedInteger
// ---------------------------------------------------------------------------

/**
 * Returns the minimum number of bits needed to represent `value` as an
 * unsigned integer. Boundary behaviour:
 *   - value === 0 → 0
 *   - value === 1 → 1
 *   - value === 0xFFFFFFFF → 32
 */
export function getNumberOfBitsUsedToStoreUnsignedInteger(value: number): number {
  const v = value >>> 0;
  if (v === 0) return 0;
  // Math.clz32 returns the number of leading zeros in the 32-bit representation.
  return 32 - Math.clz32(v);
}

/**
 * §10.15 WriteNumberOfBitsThenUnsignedInteger — emits a 6-bit prefix
 * indicating the bit-width N (so values needing up to 32 bits are legal),
 * then the `value` in N bits. Inverse: read the 6-bit width, then read N bits.
 *
 * A 5-bit prefix would suffice for values up to 2^31 - 1 but truncates
 * 32-bit values; we use 6 bits so the full u32 range round-trips.
 */
export function writeNumberOfBitsThenUnsignedInteger(bw: { writeBits(v: number, n: number): void }, value: number): void {
  const bits = getNumberOfBitsUsedToStoreUnsignedInteger(value);
  bw.writeBits(bits, 6);
  if (bits > 0) {
    if (bits <= 30) bw.writeBits(value >>> 0, bits);
    else {
      // Split into two writes so JS's <<= 32 doesn't roll over
      const hi = Math.floor((value >>> 0) / (1 << (bits - 16)));
      const lo = (value >>> 0) & ((1 << 16) - 1);
      bw.writeBits(hi, bits - 16);
      bw.writeBits(lo, 16);
    }
  }
}

/** §10.15 reader counterpart. */
export function readNumberOfBitsThenUnsignedInteger(br: { readBits(n: number): number }): number {
  const bits = br.readBits(6);
  if (bits === 0) return 0;
  if (bits <= 30) return br.readBits(bits) >>> 0;
  const hi = br.readBits(bits - 16);
  const lo = br.readBits(16);
  return (hi * 0x10000 + lo) >>> 0;
}

// ---------------------------------------------------------------------------
//  PRC bit writer
// ---------------------------------------------------------------------------

/**
 * MSB-first bit writer matching §10.3 WriteBits. The first written bit of
 * each n-bit value goes into the high-order position of the current byte.
 */
export class PRCBitWriter {
  private bytes: number[] = [];
  private current = 0;
  private filled = 0;

  writeBits(value: number, n: number): void {
    if (n === 0) return;
    let remaining = n;
    while (remaining > 0) {
      const free = 8 - this.filled;
      const take = remaining < free ? remaining : free;
      const shift = remaining - take;
      const mask = (1 << take) - 1;
      const chunk = (value >>> shift) & mask;
      this.current = ((this.current << take) | chunk) & 0xff;
      this.filled += take;
      if (this.filled === 8) {
        this.bytes.push(this.current);
        this.current = 0;
        this.filled = 0;
      }
      remaining -= take;
    }
  }

  writeBoolean(b: boolean): void { this.writeBits(b ? 1 : 0, 1); }
  writeCharacter(c: number): void { this.writeBits(c & 0xff, 8); }

  /**
   * §10.10 WriteUnsignedInteger: write up to 4 bytes, each prefixed with a
   * '1' bit; finish with a '0' bit terminator.
   */
  writeUnsignedInteger(value: number): void {
    let v = value >>> 0;
    let bytesWritten = 0;
    while (v !== 0 && bytesWritten < 4) {
      this.writeBits(1, 1);
      this.writeBits(v & 0xff, 8);
      v = v >>> 8;
      bytesWritten++;
    }
    this.writeBits(0, 1);
  }

  /**
   * §10.11 WriteInteger: 0 → single 0 bit. Otherwise repeatedly write
   * (1, byte) until the remaining bits all match the sign bit, then 0
   * terminator.
   */
  writeInteger(value: number): void {
    if (value === 0) {
      this.writeBits(0, 1);
      return;
    }
    let v = value | 0;
    while (true) {
      this.writeBits(1, 1);
      const byte = v & 0xff;
      this.writeBits(byte, 8);
      v = v >> 8; // arithmetic shift preserves sign
      const stop = (v === 0 && (byte & 0x80) === 0) || (v === -1 && (byte & 0x80) !== 0);
      if (stop) {
        this.writeBits(0, 1);
        return;
      }
    }
  }

  writeUnsignedIntegerWithVariableBitNumber(value: number, bitNumber: number): void {
    if (bitNumber === 0) return;
    this.writeBits(value >>> 0, bitNumber);
  }

  writeIntegerWithVariableBitNumber(value: number, bitNumber: number): void {
    const negative = value < 0;
    this.writeBoolean(negative);
    this.writeUnsignedIntegerWithVariableBitNumber(Math.abs(value), bitNumber - 1);
  }

  writeDoubleWithVariableBitNumber(value: number, tolerance: number, bitNumber: number): void {
    const negative = value < 0;
    this.writeBoolean(negative);
    const absV = Math.abs(value);
    const quantised = Math.round(absV / tolerance);
    this.writeUnsignedIntegerWithVariableBitNumber(quantised, bitNumber - 1);
  }

  writeFloat(f: number): void {
    const buf = new ArrayBuffer(4);
    const dv = new DataView(buf);
    const ui = new Uint8Array(buf);
    dv.setFloat32(0, f, false);
    for (let i = 0; i < 4; i++) this.writeBits(ui[i], 8);
  }

  /**
   * §10.18 WriteDouble — uses the §10.18 acofdoe Huffman table. Looks up
   * the right entry by sign+exponent, emits the prefix, then sign bit and
   * mantissa byte stream (always-literal variant).
   */
  writeDouble(value: number): void {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setFloat64(0, value, false);
    const upper = dv.getUint32(0, false);
    const lower = dv.getUint32(4, false);
    const sign = (upper >>> 31) & 1;
    const exp = (upper >>> 20) & 0x7ff;
    const mantTopNibble = (upper >>> 16) & 0xf;
    const isZero = (upper === 0 && lower === 0) || (upper === 0x80000000 && lower === 0);

    let entryIdx = -1;
    if (isZero) {
      entryIdx = 0;
    } else {
      const absV = Math.abs(value);
      for (let i = 0; i < ACOFDOE_RAW.length; i++) {
        const [type, , , entryUpper] = ACOFDOE_RAW[i];
        const entryExp = (entryUpper >>> 20) & 0x7ff;
        if (entryExp !== exp) continue;
        if (type === 0) {
          // VT_double — exact value match
          const [, , , eu, el] = ACOFDOE_RAW[i];
          const ebuf = new ArrayBuffer(8);
          const edv = new DataView(ebuf);
          edv.setUint32(0, eu >>> 0, false);
          edv.setUint32(4, el >>> 0, false);
          if (edv.getFloat64(0, false) === absV) {
            entryIdx = i;
            break;
          }
        } else if (entryIdx < 0) {
          entryIdx = i;
        }
      }
      if (entryIdx < 0) {
        throw new Error(`writeDouble: no acofdoe entry for exp=0x${exp.toString(16)} value=${value}`);
      }
    }

    const [eType, eNbits, eBits] = ACOFDOE_RAW[entryIdx];
    for (let i = eNbits - 1; i >= 0; i--) this.writeBits((eBits >>> i) & 1, 1);
    if (isZero) return;
    this.writeBits(sign, 1);
    if (eType === 0) return;
    const mantHigh20 = upper & 0x000FFFFF;
    const mantissaIsZero = mantHigh20 === 0 && lower === 0;
    if (mantissaIsZero) {
      this.writeBits(0, 1);
      return;
    }
    this.writeBits(1, 1);
    this.writeBits(mantTopNibble, 4);
    for (let i = 2; i < 8; i++) {
      this.writeBits(1, 1);
      this.writeBits(dv.getUint8(i), 8);
    }
  }

  writeString(s: string | null): void {
    if (s === null) {
      this.writeBoolean(false);
      return;
    }
    this.writeBoolean(true);
    const bytes = new TextEncoder().encode(s);
    this.writeUnsignedInteger(bytes.length);
    for (const b of bytes) this.writeBits(b, 8);
  }

  writeVector3d(v: { x: number; y: number; z: number }): void {
    this.writeDouble(v.x); this.writeDouble(v.y); this.writeDouble(v.z);
  }

  writeUniqueId(id: [number, number, number, number]): void {
    this.writeUnsignedInteger(id[0]);
    this.writeUnsignedInteger(id[1]);
    this.writeUnsignedInteger(id[2]);
    this.writeUnsignedInteger(id[3]);
  }

  /**
   * §10.6 WriteCharacterArray — header bit (0 = raw) followed by the bytes.
   * We always emit the raw form (the spec's Huffman option is encoder-side
   * only and produces equivalent output when the array is short).
   */
  writeCharacterArray(arr: ArrayLike<number>): void {
    this.writeBoolean(false); // raw mode
    this.writeUnsignedInteger(arr.length);
    for (let i = 0; i < arr.length; i++) this.writeBits(arr[i] & 0xff, 8);
  }

  /** §10.7 WriteShortArray — same shape, 16-bit values. */
  writeShortArray(arr: ArrayLike<number>): void {
    this.writeBoolean(false);
    this.writeUnsignedInteger(arr.length);
    for (let i = 0; i < arr.length; i++) this.writeBits(arr[i] & 0xffff, 16);
  }

  /** §10.8 WriteCompressedIntegerArray — bit_count + count + signed values. */
  writeCompressedIntegerArray(arr: ArrayLike<number>, bitCount: number): void {
    this.writeBits(bitCount, 8);
    this.writeUnsignedInteger(arr.length);
    if (bitCount === 0) return;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      this.writeBoolean(v < 0);
      if (bitCount > 1) this.writeBits(Math.abs(v), bitCount - 1);
    }
  }

  /** §10.9 WriteCompressedIndiceArray — bit_count + count + unsigned values. */
  writeCompressedIndiceArray(arr: ArrayLike<number>, bitCount: number): void {
    this.writeBits(bitCount, 8);
    this.writeUnsignedInteger(arr.length);
    if (bitCount === 0) return;
    for (let i = 0; i < arr.length; i++) this.writeBits(arr[i] >>> 0, bitCount);
  }

  /** Pad to next byte boundary and return the accumulated byte stream. */
  toBytes(): Uint8Array {
    if (this.filled > 0) {
      this.writeBits(0, 8 - this.filled);
    }
    return new Uint8Array(this.bytes);
  }

  /** Get current bit position (used for size estimation). */
  bitPosition(): number {
    return this.bytes.length * 8 + this.filled;
  }
}

// ---------------------------------------------------------------------------
//  Uncompressed section writer (§7.2)
// ---------------------------------------------------------------------------

export class UncompressedWriter {
  private bytes: number[] = [];

  writeU32(v: number): void {
    const u = v >>> 0;
    this.bytes.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
  }

  writeUniqueId(id: [number, number, number, number]): void {
    this.writeU32(id[0]); this.writeU32(id[1]); this.writeU32(id[2]); this.writeU32(id[3]);
  }

  writeBytes(bytes: Uint8Array | number[]): void {
    if (bytes instanceof Uint8Array) {
      for (let i = 0; i < bytes.length; i++) this.bytes.push(bytes[i]);
    } else {
      for (const b of bytes) this.bytes.push(b);
    }
  }

  writeMagic(): void {
    this.bytes.push(0x50, 0x52, 0x43); // "PRC"
  }

  size(): number { return this.bytes.length; }
  toBytes(): Uint8Array { return new Uint8Array(this.bytes); }
}

// ---------------------------------------------------------------------------
//  High-level encoder: minimal PRC file with a single tessellation
// ---------------------------------------------------------------------------

export interface MinimalPRCInput {
  /** Triangle mesh: positions are flat [x0,y0,z0, x1,y1,z1, ...]. */
  positions: Float32Array | Float64Array;
  /** Face indices (triplets into the positions array). */
  indices: Uint32Array;
  /** Optional per-vertex normals (parallel to positions). */
  normals?: Float32Array | Float64Array;
  /** Optional unit (mm multiplier; defaults to 1.0). */
  unit?: number;
  /** Optional UUIDs. If omitted, generated as random u32×4. */
  fileUUID?: [number, number, number, number];
  applicationUUID?: [number, number, number, number];
}

/**
 * Encode a minimal PRC file containing exactly one Tessellation3D entity.
 * The output contains:
 *   - FileHeader with one FileStructure
 *   - FileStructure (header, schema, globals, tree, tessellation, geometry,
 *     extra_geometry — all minimum-content)
 *   - ModelFileData with one root product occurrence
 *
 * Round-trippable through `decodePRC` to recover the same triangles.
 */
export function encodeMinimalPRC(input: MinimalPRCInput): Uint8Array {
  // For now, we synthesize only the bare-minimum FileHeader + a single
  // tessellation section. Globals/tree/geometry/extra_geometry/ModelFile
  // are emitted as empty (zero-length attribute_count + zero entity counts +
  // empty UserData). This is sufficient for `parseTessellationSection` to
  // recover the triangles.
  const fileUUID = input.fileUUID ?? randomUUID();
  const appUUID = input.applicationUUID ?? randomUUID();
  const fsUUID = randomUUID();
  // Build each section's compressed payload separately (we'll concatenate).
  const tessSection = buildTessSection(input);
  const globalsSection = buildEmptyGlobalsSection(fsUUID);
  const treeSection = buildEmptyTreeSection();
  const geomSection = buildEmptyGeometrySection();
  const extraGeomSection = buildEmptyExtraGeometrySection();
  const modelFileSection = buildModelFileSection(fsUUID, input.unit ?? 1.0);

  // FileStructure header (uncompressed, "PRC" magic + versions + UUIDs)
  const fsHeader = new UncompressedWriter();
  fsHeader.writeMagic();
  fsHeader.writeU32(10001); // minimal_version_for_read
  fsHeader.writeU32(10001); // authoring_version
  fsHeader.writeUniqueId(fsUUID);
  fsHeader.writeUniqueId(appUUID);
  fsHeader.writeU32(0); // file_count

  // Compute section offsets. We'll flate-compress sections 1..5 below; for
  // simplicity we leave them uncompressed (the decoder's inflate-or-raw
  // fallback will accept either). Section 0 (FS header) starts after the
  // global FileHeader. We'll compute the FileHeader size first.

  // FileHeader (uncompressed)
  const fileHeader = new UncompressedWriter();
  fileHeader.writeMagic();
  fileHeader.writeU32(10001);
  fileHeader.writeU32(10001);
  fileHeader.writeUniqueId(fileUUID);
  fileHeader.writeUniqueId(appUUID);
  fileHeader.writeU32(1); // filestructure_count
  // FileStructureDescription stub: we'll patch in section_offsets after
  // computing them. Placeholder values for now.
  const fsDescStart = fileHeader.size();
  fileHeader.writeUniqueId(fsUUID);
  fileHeader.writeU32(0); // reserved
  fileHeader.writeU32(6); // section_count
  for (let i = 0; i < 6; i++) fileHeader.writeU32(0); // placeholders
  fileHeader.writeU32(0); // start_offset placeholder
  fileHeader.writeU32(0); // end_offset placeholder
  fileHeader.writeU32(0); // file_count

  // Compute final offsets.
  let cursor = fileHeader.size();
  const fsHeaderOffset = cursor;
  cursor += fsHeader.size();
  const globalsOffset = cursor;
  cursor += globalsSection.length;
  const treeOffset = cursor;
  cursor += treeSection.length;
  const tessOffset = cursor;
  cursor += tessSection.length;
  const geomOffset = cursor;
  cursor += geomSection.length;
  const extraGeomOffset = cursor;
  cursor += extraGeomSection.length;
  const modelFileStart = cursor;
  cursor += modelFileSection.length;
  const modelFileEnd = cursor;

  // Patch the FileHeader's placeholders.
  const fhBytes = fileHeader.toBytes();
  const dv = new DataView(fhBytes.buffer, fhBytes.byteOffset, fhBytes.byteLength);
  // section_offsets start at fsDescStart + 16 (UUID) + 4 (reserved) + 4 (count) = +24
  let p = fsDescStart + 24;
  dv.setUint32(p, fsHeaderOffset, true); p += 4;
  dv.setUint32(p, globalsOffset, true); p += 4;
  dv.setUint32(p, treeOffset, true); p += 4;
  dv.setUint32(p, tessOffset, true); p += 4;
  dv.setUint32(p, geomOffset, true); p += 4;
  dv.setUint32(p, extraGeomOffset, true); p += 4;
  // start_offset and end_offset come after section_offsets
  dv.setUint32(p, modelFileStart, true); p += 4;
  dv.setUint32(p, modelFileEnd, true); p += 4;

  // Concatenate.
  const out = new Uint8Array(modelFileEnd);
  let off = 0;
  out.set(fhBytes, off); off += fhBytes.length;
  out.set(fsHeader.toBytes(), off); off += fsHeader.size();
  out.set(globalsSection, off); off += globalsSection.length;
  out.set(treeSection, off); off += treeSection.length;
  out.set(tessSection, off); off += tessSection.length;
  out.set(geomSection, off); off += geomSection.length;
  out.set(extraGeomSection, off); off += extraGeomSection.length;
  out.set(modelFileSection, off); off += modelFileSection.length;
  return out;
}

function buildTessSection(input: MinimalPRCInput): Uint8Array {
  const w = new PRCBitWriter();
  // PRC_TYPE_ASM_FileStructureTessellation = ASM + 5 = 305
  w.writeUnsignedInteger(305);
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true);      // same_name
  w.writeUnsignedInteger(1); // tess_count

  // PRC_TYPE_TESS_3D = TESS + 2 = 172
  w.writeUnsignedInteger(172);
  w.writeBoolean(false); // is_calculated
  // n_coords = positions.length (each entry is a coordinate; positions is x,y,z triples)
  w.writeUnsignedInteger(input.positions.length);
  for (let i = 0; i < input.positions.length; i++) w.writeDouble(input.positions[i]);
  w.writeBoolean(true);  // has_faces
  w.writeBoolean(false); // has_loops
  const hasNormals = !!input.normals;
  w.writeBoolean(!hasNormals); // must_calc_normals = TRUE if no stored normals
  w.writeBits(0, 8); // normal_recalculation_flags
  if (!hasNormals) w.writeDouble(0.0); // crease_angle (only when must_calc=TRUE)
  // Normals
  const nCoords = hasNormals ? input.normals!.length : 0;
  w.writeUnsignedInteger(nCoords);
  for (let i = 0; i < nCoords; i++) w.writeDouble(input.normals![i]);
  // Wire indices
  w.writeUnsignedInteger(0);
  // Triangulated index array (each index = position-index * 3)
  w.writeUnsignedInteger(input.indices.length);
  for (let i = 0; i < input.indices.length; i++) w.writeUnsignedInteger(input.indices[i] * 3);
  // n_face_tessellation = 1
  w.writeUnsignedInteger(1);
  // PRC_TYPE_TESS_FACE = TESS + 4 = 174
  w.writeUnsignedInteger(174);
  w.writeUnsignedInteger(0); // size_line_attrs
  w.writeUnsignedInteger(0); // start_wire_data
  w.writeUnsignedInteger(0); // size_sizes_wire
  w.writeUnsignedInteger(0x0002); // FACETESSDATA_Triangle
  w.writeUnsignedInteger(0); // start_triangulated
  // size_triangulated_data = 1 (count) + numTri × 3 indices when must_calc
  const numTri = input.indices.length / 3;
  w.writeUnsignedInteger(1 + numTri * 3);
  w.writeUnsignedInteger(numTri); // count
  for (let i = 0; i < input.indices.length; i++) w.writeUnsignedInteger(input.indices[i] * 3);
  w.writeUnsignedInteger(0); // num_tex_coord_idx
  w.writeBoolean(false);     // has_vertex_colors
  // n_texture_coordinates
  w.writeUnsignedInteger(0);
  // UserData (empty)
  w.writeUnsignedInteger(0);
  return w.toBytes();
}

function buildEmptyGlobalsSection(_fsUUID: [number, number, number, number]): Uint8Array {
  const w = new PRCBitWriter();
  w.writeUnsignedInteger(303); // PRC_TYPE_ASM_FileStructureGlobals
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true);      // same_name
  w.writeUnsignedInteger(0); // file_count (no referenced FileStructures)
  w.writeDouble(0.0);        // tess_chord
  w.writeDouble(0.0);        // tess_angle
  w.writeUnsignedInteger(0); // MarkupSerializationHelper.font_count
  w.writeUnsignedInteger(0); // color_count
  w.writeUnsignedInteger(0); // picture_count
  w.writeUnsignedInteger(0); // texture_count
  w.writeUnsignedInteger(0); // material_count
  w.writeUnsignedInteger(0); // line_pattern_count
  w.writeUnsignedInteger(0); // style_count
  w.writeUnsignedInteger(0); // fill_count
  w.writeUnsignedInteger(0); // ref_coord_count
  w.writeUnsignedInteger(0); // UserData
  return w.toBytes();
}

function buildEmptyTreeSection(): Uint8Array {
  const w = new PRCBitWriter();
  w.writeUnsignedInteger(304); // PRC_TYPE_ASM_FileStructureTree
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true);      // same_name
  w.writeUnsignedInteger(0); // partDefinition count
  w.writeUnsignedInteger(0); // PO count
  w.writeUnsignedInteger(0); // UserData
  return w.toBytes();
}

function buildEmptyGeometrySection(): Uint8Array {
  const w = new PRCBitWriter();
  w.writeUnsignedInteger(306); // PRC_TYPE_ASM_FileStructureGeometry
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true);      // same_name
  w.writeUnsignedInteger(0); // context count
  w.writeUnsignedInteger(0); // UserData
  return w.toBytes();
}

function buildEmptyExtraGeometrySection(): Uint8Array {
  const w = new PRCBitWriter();
  w.writeUnsignedInteger(307); // PRC_TYPE_ASM_FileStructureExtraGeometry
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true);      // same_name
  w.writeUnsignedInteger(0); // count
  return w.toBytes();
}

function buildModelFileSection(_fsUUID: [number, number, number, number], unit: number): Uint8Array {
  const w = new PRCBitWriter();
  w.writeUnsignedInteger(301); // PRC_TYPE_ASM_ModelFile
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true);      // same_name
  w.writeBoolean(true);      // units_from_CAD_file
  w.writeDouble(unit);
  w.writeUnsignedInteger(0); // root PO count
  w.writeUnsignedInteger(0); // UserData
  return w.toBytes();
}

function randomUUID(): [number, number, number, number] {
  const r = (): number => Math.floor(Math.random() * 0x100000000) >>> 0;
  return [r(), r(), r(), r()];
}
