// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { readPrcDouble, type PRCBitReaderLike } from './prc-acofdoe';
import { ACOFDOE_RAW } from './prc-acofdoe-table';

/**
 * PRC Tessellation Decoder per ISO 14739-1:2014 (PRC 10001).
 *
 * ============================================================================
 *  WHAT IS IMPLEMENTED
 * ============================================================================
 *  - PRC FileHeader parser (§6.1, Table 3). Reads the 3-byte "PRC" magic,
 *    minimal_version_for_read, authoring_version, unique_id_file (4 x U32),
 *    unique_id_application (4 x U32), filestructure_count, then for each
 *    FileStructureDescription (§6.1.2 / Table 4): unique_id (4 x U32),
 *    reserved U32, section_count, and section_offsets[]. Then reads
 *    start_offset, end_offset, file_count, and (optionally) UncompressedFiles.
 *    All values are UncompressedUnsignedInteger (§7.2.1) — 4 raw little-endian
 *    bytes via MakePortable32BitsUnsigned (§10.2).
 *  - PRC bit reader matching §10.3 WriteBits (left-to-right, byte-flushed).
 *    Supports ReadBits(n), ReadBoolean (§7.3.2.2), ReadCharacter (§7.3.2.3),
 *    ReadUnsignedInteger (§10.10 — variable-length, 8-bit chunks with a
 *    continuation bit), ReadInteger (§10.11), ReadIntegerWithVariableBitNumber
 *    (§10.12), ReadUnsignedIntegerWithVariableBitNumber (§10.13),
 *    ReadDoubleWithVariableBitNumber (§10.14), ReadString (§7.3.3.3),
 *    ReadCompressedUniqueId (§7.3.3.2), ReadVector3d / ReadDouble for the
 *    common cases used by Tessellation3D.
 *  - Section walker that, given a FileStructure descriptor, identifies the
 *    Tessellation section (index 4 of 0..5) and probes its bytes for either
 *    raw (uncompressed) or zlib-Flate compressed content (§5.8). When the
 *    section is Flate'd we attempt a built-in pure-TypeScript inflate; when
 *    that fails we record a warning and skip the section.
 *  - Uncompressed Tessellation3D decoder (§8.8.5, Table 138). For each
 *    PRC_TYPE_TESS_3D entity in PRC_TYPE_ASM_FileStructureTessellation
 *    (§8.3.7, Table 48) we extract:
 *       * coordinates (ContentBaseTessData — array of doubles, x/y/z triples)
 *       * triangulated_index_array (indices into coordinates / normals)
 *       * face_tessellation_data (array of PRC_TYPE_TESS_Face, §8.8.6)
 *    For each Face we walk its used_entities_flag bit set, read the per-flag
 *    triangulateddata header (count + per-entity inner header), and emit
 *    triangles via three flag handlers:
 *       * PRC_FACETESSDATA_Triangle (0x0002) — N triangles, each 3 indices
 *         (normal,point) x 3 = 6 indices; or 3 indices when must_recalculate_
 *         normals=TRUE (Annex A.1 makes this explicit).
 *       * PRC_FACETESSDATA_TriangleFan (0x0004) — fan of M points.
 *       * PRC_FACETESSDATA_TriangleStripe (0x0008) — strip of M points.
 *       (and the *OneNormal/*Textured variants where stride changes; these
 *       are best-effort.)
 *    Triangle fan/strip indexing follows Annex A.2 / A.3.
 *  - Top-level walker decodePRC(bytes) returns DecodedPRCFile with version,
 *    optional unit (extracted from ModelFile only when accessible; else null),
 *    list of BaseMesh, and warnings.
 *
 * ============================================================================
 *  WHAT IS DEFERRED (with explicit warnings)
 * ============================================================================
 *  - **PRC_TYPE_TESS_3D_Compressed** (§8.8.9). The compressed-tessellation
 *    path (mesh traversal, normal angle quantisation, point reference array,
 *    Huffman-coded edge_status_array per §11.2) is large and requires a
 *    test corpus we don't have. We detect the entity type and emit a
 *    descriptive warning, then skip.
 *  - **Schema processing** (§9). Files where minimal_version_for_read <
 *    authoring_version include schema definitions describing new fields
 *    appended to base entity types. Without a full schema interpreter we
 *    cannot safely skip those new fields. We detect this case and warn; for
 *    files where authoring_version equals minimal_version_for_read (the
 *    common case in PDF-embedded PRCs), reading proceeds.
 *  - **Topology / B-Rep / Curves / Surfaces** (§8.9 – §8.12). Out of scope.
 *    Files that contain only B-Rep without tessellation are not decoded.
 *  - **Markup tessellations** (PRC_TYPE_TESS_Markup, §8.8.8). Read past;
 *    not converted to renderable meshes.
 *  - **Wire tessellations** (PRC_TYPE_TESS_3D_Wire, §8.8.7). Lines, not
 *    meshes — out of scope for our renderer.
 *  - **AttributeData** at the start of each entity (§8.2.3.3.1). For
 *    tessellation entities the spec says base entities precede the type-
 *    specific data. We assume zero attributes (the writer's typical case)
 *    and warn if we land on a non-zero attribute_count we don't know how
 *    to skip.
 *  - **Compressed-tree (FileStructureTree) walking**. We look for the
 *    Tessellation section directly (it's section index 3 within the
 *    FileStructure) and parse its top-level PRC_TYPE_ASM_FileStructure-
 *    Tessellation. Tree traversal (which yields product occurrences →
 *    representation items → tessellation indices) is not implemented; we
 *    decode every Tessellation3D in the section regardless of whether the
 *    tree references it. This is fine for visualization.
 *
 * ============================================================================
 *  TESTING NOTE
 * ============================================================================
 *  Synthesizing a complete valid PRC file in TypeScript is non-trivial:
 *  the FileHeader requires globally-unique 128-bit IDs, the file
 *  structures must declare consistent section offsets, and every section
 *  except the header is Flate-compressed. We provide self-test functions
 *  for the lower-level primitive readers (BitStream, variable-bit unsigned
 *  integer, double round-trip via the §10.18 algorithm), and a
 *  __buildSyntheticUncompressedTessellation3D() that constructs a
 *  bare-minimum byte stream containing one Tessellation3D entity (skipping
 *  the FileHeader/FileStructure layers) so the per-entity decode logic
 *  can be exercised. See __verifySelf() at the bottom.
 *
 *  Spec section anchors are inline in the code as e.g. // §8.8.5.
 */

import type { BaseMesh } from './u3d-clod-decoder';
export type { BaseMesh } from './u3d-clod-decoder';
import { readFileStructureGlobals, readFileStructureTree, readFileStructureGeometry, readFileStructureExtraGeometry, type FileStructureGlobals, type FileStructureTree, type FileStructureGeometry } from './prc-fs-sections';
import { readFileStructureSchema } from './prc-schema';

// Expose parser modules for advanced consumers / tests.
export * from './prc-huffman';
export * from './prc-math';
export * from './prc-evaluate';
export * from './prc-tess-markup';
export * from './prc-tess-compressed';
import { readTess3DCompressed, reconstructTess3DCompressed } from './prc-tess-compressed';
export * from './prc-brep-compressed';
export * from './prc-brep-tessellator';
export * from './prc-writer';
export * from './prc-entity-writers';
export * from './prc-curves';
export {
  PRC_TYPE_SURF, PRC_TYPE_SURF_Base, PRC_TYPE_SURF_Blend01, PRC_TYPE_SURF_Blend02,
  PRC_TYPE_SURF_Blend03, PRC_TYPE_SURF_NURBS, PRC_TYPE_SURF_Cone, PRC_TYPE_SURF_Cylinder,
  PRC_TYPE_SURF_Cylindrical, PRC_TYPE_SURF_Offset, PRC_TYPE_SURF_Pipe, PRC_TYPE_SURF_Plane,
  PRC_TYPE_SURF_Ruled, PRC_TYPE_SURF_Sphere, PRC_TYPE_SURF_Revolution, PRC_TYPE_SURF_Extrusion,
  PRC_TYPE_SURF_FromCurves, PRC_TYPE_SURF_Torus, PRC_TYPE_SURF_Transform, PRC_TYPE_SURF_Blend04,
  readSurface, readUVDomain, readUVParameterization,
  type Surface, type UVDomain, type UVParameterization,
  type ContentSurface,
} from './prc-surfaces';
export * from './prc-topology';
export * from './prc-entities';
export * from './prc-fs-sections';
export * from './prc-schema';

// ---------------------------------------------------------------------------
//  Public types
// ---------------------------------------------------------------------------

export interface DecodedPRCFile {
  version: { major: number; minor: number };
  unit: string | null;
  meshes: BaseMesh[];
  /** When the Globals section parsed cleanly: per-FS globals data (colors,
   *  materials, styles, etc.). Empty array if Globals could not be read. */
  globals: FileStructureGlobals[];
  /** When the Tree section parsed cleanly: per-FS tree data (PartDefinitions
   *  + ProductOccurrences). May contain partial entries on cursor desync. */
  trees: FileStructureTree[];
  /** When the Geometry section parsed cleanly: per-FS topology contexts. */
  geometries: FileStructureGeometry[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
//  PRC schema token constants (§8.8.1, §8.3.1)
// ---------------------------------------------------------------------------

const PRC_TYPE_ROOT = 0;
const PRC_TYPE_TESS = PRC_TYPE_ROOT + 170;
const PRC_TYPE_TESS_3D = PRC_TYPE_TESS + 2;
const PRC_TYPE_TESS_3D_COMPRESSED = PRC_TYPE_TESS + 3;
const PRC_TYPE_TESS_FACE = PRC_TYPE_TESS + 4;
const PRC_TYPE_TESS_3D_WIRE = PRC_TYPE_TESS + 5;
const PRC_TYPE_TESS_MARKUP = PRC_TYPE_TESS + 6;

const PRC_TYPE_ASM = PRC_TYPE_ROOT + 300;
const PRC_TYPE_ASM_FILESTRUCTURE_TESSELLATION = PRC_TYPE_ASM + 5;

// PRC Tessellation Type bit flags (§8.8.5.2, Table 139)
const FACETESSDATA_NORMAL_SINGLE = 0x40000000;
const FACETESSDATA_TRIANGLE = 0x0001 << 1; // 0x0002
const FACETESSDATA_TRIANGLEFAN = 0x0001 << 2; // 0x0004
const FACETESSDATA_TRIANGLESTRIPE = 0x0001 << 3; // 0x0008
const FACETESSDATA_TRIANGLE_ONE_NORMAL = 0x0020;
const FACETESSDATA_TRIANGLEFAN_ONE_NORMAL = 0x0040;
const FACETESSDATA_TRIANGLESTRIPE_ONE_NORMAL = 0x0080;
const FACETESSDATA_TRIANGLE_TEXTURED = 0x0200;
const FACETESSDATA_TRIANGLEFAN_TEXTURED = 0x0400;
const FACETESSDATA_TRIANGLESTRIPE_TEXTURED = 0x0800;
const FACETESSDATA_TRIANGLE_ONE_NORMAL_TEXTURED = 0x2000;
const FACETESSDATA_TRIANGLEFAN_ONE_NORMAL_TEXTURED = 0x4000;
const FACETESSDATA_TRIANGLESTRIPE_ONE_NORMAL_TEXTURED = 0x8000;

// ---------------------------------------------------------------------------
//  Bit reader (§7.3.1, §10.3 WriteBits inverse)
// ---------------------------------------------------------------------------

/**
 * PRC bit stream reader. Bits are written left-to-right within each byte
 * (§10.3 WriteBits), so a value of N bits is reconstructed by reading the
 * top of the current byte first. The byte pointer advances every 8 bits.
 *
 * Note: this differs from U3D's bit ordering (which is right-to-left within
 * 32-bit little-endian words). Don't reuse U3D's BitStreamRead.
 */
class PRCBitReader {
  private bytes: Uint8Array;
  private bitOffset = 0; // 0..7 — bits already consumed from bytes[bytePos]
  private bytePos = 0;

  constructor(bytes: Uint8Array, startByteOffset = 0) {
    this.bytes = bytes;
    this.bytePos = startByteOffset;
  }

  /** Bit position relative to the start of the buffer. */
  position(): number {
    return this.bytePos * 8 + this.bitOffset;
  }

  /** Set absolute bit position (rare; used only for back-tracking tests). */
  seek(bitPos: number): void {
    this.bytePos = bitPos >>> 3;
    this.bitOffset = bitPos & 7;
  }

  bytePosition(): number {
    return this.bytePos + (this.bitOffset > 0 ? 1 : 0);
  }

  isAtEnd(): boolean {
    return this.bytePos >= this.bytes.length;
  }

  /**
   * Read n bits, MSB first within each byte (mirrors §10.3 WriteBits).
   * Returns an unsigned integer up to 32 bits wide.
   */
  readBits(n: number): number {
    if (n === 0) return 0;
    let v = 0;
    let remaining = n;
    while (remaining > 0) {
      if (this.bytePos >= this.bytes.length) {
        // Past EOF — treat trailing as zeros.
        return v << remaining;
      }
      const free = 8 - this.bitOffset;
      const take = remaining < free ? remaining : free;
      const shift = free - take;
      const mask = (1 << take) - 1;
      const chunk = (this.bytes[this.bytePos] >>> shift) & mask;
      v = (v << take) | chunk;
      this.bitOffset += take;
      if (this.bitOffset >= 8) {
        this.bitOffset -= 8;
        this.bytePos += 1;
      }
      remaining -= take;
    }
    // Coerce to unsigned 32-bit.
    return v >>> 0;
  }

  /** Read a single bit as a boolean (§7.3.2.2). */
  readBoolean(): boolean {
    return this.readBits(1) === 1;
  }

  /** Read 8 bits as a Character (§7.3.2.3). */
  readCharacter(): number {
    return this.readBits(8);
  }

  /**
   * Read a 32-bit unsigned integer in PRC's variable-length encoding (§10.10
   * inverse). Loop:
   *   bit = read 1 bit
   *   if bit == 0: append 0 bytes (early termination), return accumulator
   *   else: read 8 bits, accumulate them at the next byte position, repeat.
   * The accumulator is built up little-endian: first byte = bits 0..7, second
   * byte = bits 8..15, etc.
   */
  readUnsignedInteger(): number {
    let value = 0;
    for (let shift = 0; shift < 32; shift += 8) {
      const more = this.readBits(1);
      if (more === 0) return value >>> 0;
      const byte = this.readBits(8);
      value = (value | (byte << shift)) >>> 0;
    }
    // Per §10.10 WriteUnsignedInteger: when the value occupies all 4 bytes,
    // the writer still emits a trailing 0-bit terminator after the 4th byte
    // (the next loop iteration sees uValue==0 and emits writeBits(0, 1)).
    // The reader must consume it or every subsequent compressed read shifts
    // by one bit. Severity 🔴 — silently mis-decodes any UnsignedInteger
    // following a 4-byte (>= 16M) value.
    this.readBits(1);
    return value >>> 0;
  }

  /** Read a 32-bit signed integer (§10.11 inverse). */
  readInteger(): number {
    // Per WriteInteger: if value == 0, written as a single 0 bit. Otherwise:
    //   forever: writeBits(1, 1); writeBits(loc, 8); value >>= 8;
    //     if ((value == 0 && (loc & 0x80) == 0) || (value == -1 && (loc & 0x80) != 0))
    //       writeBits(0, 1); return.
    // To invert: read bit, if 0 -> 0. Else read byte, append. Continue
    // reading bits until we see a 0 terminator. The MSB of the last byte
    // controls sign-extension.
    const more = this.readBits(1);
    if (more === 0) return 0;
    let value = 0;
    let lastByte = 0;
    for (let shift = 0; shift < 32; shift += 8) {
      lastByte = this.readBits(8);
      value = (value | (lastByte << shift)) >>> 0;
      const term = this.readBits(1);
      if (term === 0) {
        // Sign-extend if MSB of last byte was set and we haven't filled all 32 bits.
        if (lastByte & 0x80) {
          // Set all bits above shift+8
          if (shift + 8 < 32) {
            const mask = (~((1 << (shift + 8)) - 1)) >>> 0;
            value = (value | mask) >>> 0;
          }
        }
        return value | 0; // signed
      }
    }
    return value | 0;
  }

  /** Read an unsigned integer with explicit bit count (§10.13 inverse). */
  readUnsignedIntegerWithVariableBitNumber(bitNumber: number): number {
    if (bitNumber === 0) return 0;
    return this.readBits(bitNumber);
  }

  /** Read a signed integer with explicit bit count (§10.12 inverse). */
  readIntegerWithVariableBitNumber(bitNumber: number): number {
    const negative = this.readBoolean();
    const abs = this.readUnsignedIntegerWithVariableBitNumber(bitNumber - 1);
    return negative ? -abs : abs;
  }

  /**
   * Read a double encoded with WriteDoubleWithVariableBitNumber (§10.14
   * inverse): sign bit, then (bitNumber-2) absolute-magnitude bits forming
   * an integer N such that the value is approximately N * dTolerance
   * (sign-flipped if negative).
   */
  readDoubleWithVariableBitNumber(tolerance: number, bitNumber: number): number {
    const negative = this.readBoolean();
    const v = this.readUnsignedIntegerWithVariableBitNumber(bitNumber - 1);
    const d = v * tolerance;
    return negative ? -d : d;
  }

  /** Read 32 raw bits as an IEEE-754 float (§10.5 WriteFloatAsBytes inverse). */
  readFloat(): number {
    const b0 = this.readBits(8);
    const b1 = this.readBits(8);
    const b2 = this.readBits(8);
    const b3 = this.readBits(8);
    _f32u8[0] = b0;
    _f32u8[1] = b1;
    _f32u8[2] = b2;
    _f32u8[3] = b3;
    return _f32f32[0];
  }

  /**
   * Read a Double per ISO 14739-1:2014 §10.18 WriteDouble inverse.
   * Implements the full 2077-entry acofdoe Huffman table, sign bit, and
   * mantissa byte stream — see prc-acofdoe.ts. Required for any tessellation
   * data emitted by real CAD pipelines (Adobe 3DPDFConverter, HOOPS Publish,
   * Tetra4D, CATIA, Creo).
   *
   * The legacy method name is preserved for compatibility — it is no longer
   * "raw 8 bytes". The synthetic-tessellation test writer at the bottom of
   * this file was updated in lockstep so its round-trip test still passes.
   */
  readDoubleRaw8Bytes(): number {
    return readPrcDouble(this);
  }

  /**
   * Read a String (§7.3.3.3): 1-bit null_flag, optional UnsignedInteger size
   * + size character bytes (UTF-8).
   */
  readString(): string | null {
    const notNull = this.readBoolean();
    if (!notNull) return null;
    const size = this.readUnsignedInteger();
    if (size === 0) return '';
    if (size > 1 << 20) throw new Error('PRC string too long: ' + size);
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = this.readCharacter();
    return new TextDecoder('utf-8').decode(bytes);
  }
}

// ---------------------------------------------------------------------------
//  Float / Double helpers
// ---------------------------------------------------------------------------

const _f32buf = new ArrayBuffer(4);
const _f32u8 = new Uint8Array(_f32buf);
const _f32f32 = new Float32Array(_f32buf);

// ---------------------------------------------------------------------------
//  Uncompressed-section primitive reader (§7.2)
// ---------------------------------------------------------------------------

/**
 * Reader for the uncompressed FileHeader section. Values are 4-byte little-
 * endian unsigned integers per §10.2 MakePortable32BitsUnsigned.
 */
class UncompressedReader {
  private view: DataView;
  private offset: number;

  constructor(public bytes: Uint8Array, offset = 0) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = offset;
  }

  pos(): number { return this.offset; }
  seek(o: number): void { this.offset = o; }

  /** UncompressedUnsignedInteger (§7.2.1) — 4 raw little-endian bytes. */
  readU32(): number {
    if (this.offset + 4 > this.bytes.length) {
      throw new Error('PRC: truncated UncompressedUnsignedInteger at ' + this.offset);
    }
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v >>> 0;
  }

  /** UncompressedUniqueId (§7.2.4) — 4 x U32 = 16 bytes. */
  readUniqueId(): [number, number, number, number] {
    return [this.readU32(), this.readU32(), this.readU32(), this.readU32()];
  }

  readBytes(n: number): Uint8Array {
    if (this.offset + n > this.bytes.length) {
      throw new Error('PRC: truncated read of ' + n + ' bytes at ' + this.offset);
    }
    const out = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  remaining(): number { return this.bytes.length - this.offset; }
}

// ---------------------------------------------------------------------------
//  FileHeader (§6.1, Table 3)
// ---------------------------------------------------------------------------

interface FileStructureDescription {
  uniqueId: [number, number, number, number];
  /** Always 0 per spec (reserved). */
  reserved: number;
  /** 6 sections: [0]=header, [1]=globals, [2]=tree, [3]=tessellation,
   *  [4]=geometry, [5]=extra geometry. */
  sectionOffsets: number[];
}

interface FileHeader {
  /** PRC versioning per §5.2: year mod 2000 followed by 3 digits day-of-year. */
  minimalVersionForRead: number;
  authoringVersion: number;
  uniqueIdFile: [number, number, number, number];
  uniqueIdApplication: [number, number, number, number];
  fileStructureCount: number;
  fileInfo: FileStructureDescription[];
  startOffset: number;
  endOffset: number;
  fileCount: number;
  /** Byte offset just past the FileHeader (i.e. start of FileStructure 0). */
  bodyOffset: number;
}

/** Parse the FileHeader from a PRC byte stream. Returns null if not PRC. */
function parseFileHeader(bytes: Uint8Array): FileHeader | null {
  // The header may be embedded in a PDF stream that prepends container bytes;
  // search for the "PRC" magic in the first 4 KiB.
  let magicAt = -1;
  const horizon = Math.min(bytes.length, 4096);
  for (let i = 0; i + 3 <= horizon; i++) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x52 && bytes[i + 2] === 0x43) {
      magicAt = i;
      break;
    }
  }
  if (magicAt < 0) return null;

  const r = new UncompressedReader(bytes, magicAt + 3);
  const minRead = r.readU32();
  const author = r.readU32();
  const uidFile = r.readUniqueId();
  const uidApp = r.readUniqueId();
  const fsCount = r.readU32();
  if (fsCount === 0 || fsCount > 1024) {
    throw new Error('PRC: implausible filestructure_count: ' + fsCount);
  }
  const fileInfo: FileStructureDescription[] = [];
  for (let i = 0; i < fsCount; i++) {
    const fsUid = r.readUniqueId();
    const reserved = r.readU32();
    const sectionCount = r.readU32();
    if (sectionCount === 0 || sectionCount > 64) {
      throw new Error('PRC: implausible section_count[' + i + ']: ' + sectionCount);
    }
    const offs: number[] = [];
    for (let j = 0; j < sectionCount; j++) offs.push(r.readU32());
    fileInfo.push({ uniqueId: fsUid, reserved, sectionOffsets: offs });
  }
  const startOffset = r.readU32();
  const endOffset = r.readU32();
  const fileCount = r.readU32();
  // Per ISO 14739-1:2014 Tables 3 + 5: `files` is Array<UncompressedFiles>,
  // where each UncompressedFiles is { count: U32, array_of_files:
  // Array<UncompressedBlock>[count] }. UncompressedBlock (Table 11) is
  // { block_size: U32, block: bytes[block_size] }. We skip them all to advance
  // past the header; PDF-embedded PRCs typically have file_count=0 so this
  // loop usually runs zero times. (Audit fix: previously read each top-level
  // entry as a single UncompressedBlock instead of UncompressedFiles, mis-
  // parsing files-with-files.)
  for (let i = 0; i < fileCount && r.remaining() > 4; i++) {
    const innerCount = r.readU32();
    for (let j = 0; j < innerCount && r.remaining() > 4; j++) {
      const blockSize = r.readU32();
      if (blockSize > r.remaining()) break;
      r.readBytes(blockSize);
    }
  }
  return {
    minimalVersionForRead: minRead,
    authoringVersion: author,
    uniqueIdFile: uidFile,
    uniqueIdApplication: uidApp,
    fileStructureCount: fsCount,
    fileInfo,
    startOffset,
    endOffset,
    fileCount,
    bodyOffset: r.pos(),
  };
}

// ---------------------------------------------------------------------------
//  Mini zlib inflate (RFC 1950 / RFC 1951)
// ---------------------------------------------------------------------------

/**
 * Pure-TypeScript zlib inflater. Supports stored (BTYPE=00), fixed-Huffman
 * (BTYPE=01), and dynamic-Huffman (BTYPE=10) blocks. No streaming — the
 * full deflate stream must fit in memory. Throws on corrupt input.
 *
 * This is a minimal, correctness-first implementation intended only to
 * decompress PRC sections (§5.8). It is NOT optimised.
 */
function inflateRaw(deflateBytes: Uint8Array): Uint8Array {
  // Bit reader, LSB-first within bytes (deflate convention — different from
  // PRC's MSB-first §10.3 reader).
  let bytePos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  function readBits(n: number): number {
    while (bitCount < n) {
      if (bytePos >= deflateBytes.length) {
        throw new Error('inflate: unexpected EOF');
      }
      bitBuf |= deflateBytes[bytePos++] << bitCount;
      bitCount += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return v;
  }

  function alignByte(): void {
    const drop = bitCount & 7;
    bitBuf >>>= drop;
    bitCount -= drop;
  }

  function readByteAligned(): number {
    alignByte();
    if (bitCount >= 8) {
      const v = bitBuf & 0xff;
      bitBuf >>>= 8;
      bitCount -= 8;
      return v;
    }
    if (bytePos >= deflateBytes.length) throw new Error('inflate: EOF in stored block');
    return deflateBytes[bytePos++];
  }

  // Build a canonical Huffman decoder from a code-length table.
  function buildHuffman(lengths: number[]): { codes: Int32Array; counts: Int32Array; symbols: Int32Array } {
    const MAX_BITS = 16;
    const counts = new Int32Array(MAX_BITS + 1);
    for (const l of lengths) counts[l]++;
    counts[0] = 0;
    const offset = new Int32Array(MAX_BITS + 1);
    let sum = 0;
    for (let i = 1; i <= MAX_BITS; i++) {
      offset[i] = sum;
      sum += counts[i];
    }
    const symbols = new Int32Array(sum);
    for (let s = 0; s < lengths.length; s++) {
      const l = lengths[s];
      if (l !== 0) {
        symbols[offset[l]++] = s;
      }
    }
    // Re-derive offsets for decoding.
    const codes = new Int32Array(MAX_BITS + 1);
    sum = 0;
    for (let i = 1; i <= MAX_BITS; i++) {
      codes[i] = sum;
      sum = (sum + counts[i]) << 1;
    }
    return { codes, counts, symbols };
  }

  function decodeSymbol(h: { codes: Int32Array; counts: Int32Array; symbols: Int32Array }): number {
    // Decode bit-by-bit using the canonical code structure.
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 16; len++) {
      code |= readBits(1);
      const count = h.counts[len];
      if (code - count < first) {
        return h.symbols[index + (code - first)];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('inflate: invalid Huffman code');
  }

  // Length and distance code tables (RFC 1951 §3.2.5).
  const LENGTH_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const LENGTH_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];

  // Static (fixed) Huffman tables
  const fixedLitLenLens = new Array<number>(288);
  for (let i = 0; i <= 143; i++) fixedLitLenLens[i] = 8;
  for (let i = 144; i <= 255; i++) fixedLitLenLens[i] = 9;
  for (let i = 256; i <= 279; i++) fixedLitLenLens[i] = 7;
  for (let i = 280; i <= 287; i++) fixedLitLenLens[i] = 8;
  const fixedDistLens = new Array<number>(30).fill(5);

  const out: number[] = [];

  // Code-length code order (RFC 1951)
  const CODE_LEN_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

  while (true) {
    const bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      // Stored block
      alignByte();
      if (bytePos + 4 > deflateBytes.length) throw new Error('inflate: stored hdr EOF');
      const len = deflateBytes[bytePos] | (deflateBytes[bytePos + 1] << 8);
      const nlen = deflateBytes[bytePos + 2] | (deflateBytes[bytePos + 3] << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error('inflate: stored block LEN/NLEN mismatch');
      bitBuf = 0; bitCount = 0;
      if (bytePos + len > deflateBytes.length) throw new Error('inflate: stored block truncated');
      for (let i = 0; i < len; i++) out.push(deflateBytes[bytePos + i]);
      bytePos += len;
    } else if (btype === 1 || btype === 2) {
      let litlen, dist;
      if (btype === 1) {
        litlen = buildHuffman(fixedLitLenLens);
        dist = buildHuffman(fixedDistLens);
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const codeLenLens = new Array<number>(19).fill(0);
        for (let i = 0; i < hclen; i++) codeLenLens[CODE_LEN_ORDER[i]] = readBits(3);
        const codeLenH = buildHuffman(codeLenLens);
        const all: number[] = [];
        while (all.length < hlit + hdist) {
          const sym = decodeSymbol(codeLenH);
          if (sym < 16) {
            all.push(sym);
          } else if (sym === 16) {
            const repeat = readBits(2) + 3;
            const last = all[all.length - 1];
            for (let i = 0; i < repeat; i++) all.push(last);
          } else if (sym === 17) {
            const repeat = readBits(3) + 3;
            for (let i = 0; i < repeat; i++) all.push(0);
          } else {
            const repeat = readBits(7) + 11;
            for (let i = 0; i < repeat; i++) all.push(0);
          }
        }
        litlen = buildHuffman(all.slice(0, hlit));
        dist = buildHuffman(all.slice(hlit, hlit + hdist));
      }
      while (true) {
        const sym = decodeSymbol(litlen);
        if (sym < 256) {
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx >= LENGTH_BASE.length) throw new Error('inflate: bad length code ' + sym);
          const length = LENGTH_BASE[lenIdx] + readBits(LENGTH_EXTRA[lenIdx]);
          const dsym = decodeSymbol(dist);
          if (dsym >= DIST_BASE.length) throw new Error('inflate: bad dist code ' + dsym);
          const distance = DIST_BASE[dsym] + readBits(DIST_EXTRA[dsym]);
          if (distance > out.length) throw new Error('inflate: distance > output size');
          const start = out.length - distance;
          for (let i = 0; i < length; i++) out.push(out[start + i]);
        }
      }
    } else {
      throw new Error('inflate: reserved BTYPE=11');
    }
    if (bfinal) break;
  }
  return new Uint8Array(out);
}

/** zlib wrapper — header byte, FLG byte, then deflate stream, then 4-byte ADLER32. */
function inflateZlib(zlibBytes: Uint8Array): Uint8Array {
  if (zlibBytes.length < 6) throw new Error('zlib: too short');
  const cmf = zlibBytes[0];
  const flg = zlibBytes[1];
  if ((cmf & 0x0f) !== 8) throw new Error('zlib: not deflate (CM=' + (cmf & 0x0f) + ')');
  if (((cmf << 8) | flg) % 31 !== 0) throw new Error('zlib: header check fail');
  if (flg & 0x20) throw new Error('zlib: FDICT not supported');
  // Trim the trailing 4-byte ADLER32; pass the deflate stream to inflateRaw.
  return inflateRaw(zlibBytes.subarray(2, zlibBytes.length - 4));
}

/**
 * Best-effort decompress: try zlib (with header + adler), then raw deflate.
 * Returns the inflated bytes or null if both fail.
 */
function tryInflate(bytes: Uint8Array): Uint8Array | null {
  try { return inflateZlib(bytes); } catch { /* fall through */ }
  try { return inflateRaw(bytes); } catch { /* fall through */ }
  return null;
}

// ---------------------------------------------------------------------------
//  Tessellation entity walker
// ---------------------------------------------------------------------------

interface FaceTess {
  startTriangulated: number;
  sizeOfTriangulatedData: number;
  triangulatedData: number[];
  usedEntitiesFlag: number;
  numberOfTextureCoordinateIndexes: number;
  hasVertexColors: boolean;
}

interface Tessellation3D {
  /** ContentBaseTessData.coordinates — array of doubles, x/y/z triples. */
  coordinates: Float64Array;
  hasFaces: boolean;
  hasLoops: boolean;
  mustCalculateNormals: boolean;
  normalRecalculationFlags: number;
  creaseAngle: number;
  normalCoordinates: Float64Array;
  wireIndices: Uint32Array;
  triangulatedIndexArray: Uint32Array;
  faces: FaceTess[];
  textureCoordinates: Float64Array;
}

/**
 * Decode a single PRC_TYPE_TESS_3D entity from the current bit position.
 * Per §8.8.5 Table 138 the layout is:
 *   UnsignedInteger entity_type (already consumed by caller, but we re-read
 *     it for self-checking) — actually NO: caller passes the already-read
 *     type. We start at tessellation_coordinates.
 *   ContentBaseTessData = { Boolean is_calculated, UnsignedInteger n_coords,
 *     Array<Double>[n_coords] coordinates }
 *   Boolean has_faces
 *   Boolean has_loops
 *   Boolean must_calculate_normals
 *   Character normal_recalculation_flags
 *   (Optional Double crease_angle if must_calculate_normals)
 *   UnsignedInteger n_normal_coords
 *   Array<Double>[n_normal_coords] normal_coordinates
 *   UnsignedInteger n_wire_indices
 *   Array<UnsignedInteger>[n_wire_indices] wire_indices
 *   UnsignedInteger n_triangulated_indices
 *   Array<UnsignedInteger>[n_triangulated_indices] triangulated_index_array
 *   UnsignedInteger n_face_tessellation
 *   Array<PRC_TYPE_TESS_Face>[n_face_tessellation] face_tessellation_data
 *   UnsignedInteger n_texture_coordinates
 *   Array<Double>[n_texture_coordinates] texture_coordinates
 *
 * Note: ContentBaseTessData precedes attribute_data / entity_name from the
 * implicit PRC_TYPE_TESS_Base (§8.2.3.2 ContentPRCBase). We try to read
 * those first; if the very next bit pattern doesn't look like a sensible
 * attribute_count + name we revert. This is fragile but matches what most
 * writers actually emit (zero attributes, no name).
 */
function readTessellation3D(br: PRCBitReader, warnings: string[]): Tessellation3D | null {
  // Per ISO 14739-1:2014 §8.8.5 Table 138, PRC_TYPE_TESS_3D's first field
  // (after the entity-type token consumed by the caller) is
  // `tessellation_coordinates : ContentBaseTessData`. There is NO
  // ContentPRCBase header (no AttributeData, no Name) here — PRC_TYPE_TESS
  // and PRC_TYPE_TESS_Base are abstract root types with no fields.

  // ContentBaseTessData starts directly with `is_calculated` Boolean.
  br.readBoolean(); // is_calculated
  const nCoords = br.readUnsignedInteger();
  if (nCoords > 1 << 26) {
    warnings.push('Tessellation3D: implausible n_coords=' + nCoords);
    return null;
  }
  const coordinates = new Float64Array(nCoords);
  for (let i = 0; i < nCoords; i++) coordinates[i] = br.readDoubleRaw8Bytes();

  const hasFaces = br.readBoolean();
  const hasLoops = br.readBoolean();
  const mustCalculateNormals = br.readBoolean();
  // Per Asymptote's writePRC.cc PRC3DTess::serialize3DTess (cross-checked
  // against ISO 14739-1:2014 §8.8.5 Table 138), `normals_recalculation_flags`
  // and `crease_angle` are both inside the `if (must_recalculate_normals)`
  // branch — neither field is in the bit stream when the flag is FALSE.
  let normalRecalculationFlags = 0;
  let creaseAngle = 0;
  if (mustCalculateNormals) {
    normalRecalculationFlags = br.readCharacter();
    creaseAngle = br.readDoubleRaw8Bytes();
  }

  const nNormalCoords = br.readUnsignedInteger();
  if (nNormalCoords > 1 << 26) {
    warnings.push('Tessellation3D: implausible n_normal_coords=' + nNormalCoords);
    return null;
  }
  const normalCoordinates = new Float64Array(nNormalCoords);
  for (let i = 0; i < nNormalCoords; i++) normalCoordinates[i] = br.readDoubleRaw8Bytes();

  const nWireIndices = br.readUnsignedInteger();
  const wireIndices = new Uint32Array(nWireIndices);
  for (let i = 0; i < nWireIndices; i++) wireIndices[i] = br.readUnsignedInteger();

  const nTriIndices = br.readUnsignedInteger();
  if (nTriIndices > 1 << 26) {
    warnings.push('Tessellation3D: implausible n_triangulated_indices=' + nTriIndices);
    return null;
  }
  const triangulatedIndexArray = new Uint32Array(nTriIndices);
  for (let i = 0; i < nTriIndices; i++) triangulatedIndexArray[i] = br.readUnsignedInteger();

  const nFaceTess = br.readUnsignedInteger();
  if (nFaceTess > 1 << 20) {
    warnings.push('Tessellation3D: implausible n_face_tessellation=' + nFaceTess);
    return null;
  }
  const faces: FaceTess[] = [];
  for (let i = 0; i < nFaceTess; i++) {
    const f = readTessFace(br, mustCalculateNormals, warnings);
    if (!f) return null;
    faces.push(f);
  }

  const nTexCoords = br.readUnsignedInteger();
  const textureCoordinates = new Float64Array(nTexCoords);
  for (let i = 0; i < nTexCoords; i++) textureCoordinates[i] = br.readDoubleRaw8Bytes();

  return {
    coordinates,
    hasFaces,
    hasLoops,
    mustCalculateNormals,
    normalRecalculationFlags,
    creaseAngle,
    normalCoordinates,
    wireIndices,
    triangulatedIndexArray,
    faces,
    textureCoordinates,
  };
}

/**
 * Read a PRC_TYPE_TESS_Face (§8.8.6, Table 140). Note the entity_type
 * UnsignedInteger is read first; we verify it's PRC_TYPE_TESS_FACE.
 *
 * `parentMustCalculateNormals` comes from the parent TESS_3D — it shrinks the
 * per-corner stride from (normal,point) to (point) for the must-recalc case.
 */
function readTessFace(br: PRCBitReader, parentMustCalculateNormals: boolean, warnings: string[]): FaceTess | null {
  const entityType = br.readUnsignedInteger();
  if (entityType !== PRC_TYPE_TESS_FACE) {
    warnings.push(`Expected PRC_TYPE_TESS_Face (174), got ${entityType}`);
    return null;
  }
  const sizeLineAttrs = br.readUnsignedInteger();
  for (let i = 0; i < sizeLineAttrs; i++) br.readUnsignedInteger();
  const startOfWireData = br.readUnsignedInteger();
  void startOfWireData;
  const sizeOfSizesWire = br.readUnsignedInteger();
  for (let i = 0; i < sizeOfSizesWire; i++) br.readUnsignedInteger();
  const usedEntitiesFlag = br.readUnsignedInteger();
  const startTriangulated = br.readUnsignedInteger();
  const sizeOfTriangulatedData = br.readUnsignedInteger();
  if (sizeOfTriangulatedData > 1 << 24) {
    warnings.push(`Face: implausible size_of_triangulated_data=${sizeOfTriangulatedData}`);
    return null;
  }
  const triangulatedData: number[] = [];
  for (let i = 0; i < sizeOfTriangulatedData; i++) triangulatedData.push(br.readUnsignedInteger());
  const numberOfTextureCoordinateIndexes = br.readUnsignedInteger();

  // We accept every PRC tessellation type from Table 139 (Triangle, *Fan,
  // *Stripe, plus the OneNormal and Textured variants and their combinations).
  // The actual triangle conversion happens in tessellation3DToBaseMesh; here
  // we just need to keep the bit cursor honest for VertexColors/UserData and
  // count triangles correctly (so the colour skip loop reads the right number
  // of bits when has_vertex_colors is TRUE).
  const RECOGNISED_FLAGS = 0xFFFE; // every Table-139 entity bit + NORMAL_Single.
  const unrecognised = (usedEntitiesFlag & ~(RECOGNISED_FLAGS | FACETESSDATA_NORMAL_SINGLE)) >>> 0;
  if (unrecognised !== 0) {
    warnings.push(
      `Face uses unknown face-tessellation flags 0x${unrecognised.toString(16).padStart(4, '0')} — ` +
        `section aborted to keep the bit cursor aligned.`,
    );
    return null;
  }

  const hasVertexColors = br.readBoolean();
  if (hasVertexColors) {
    // Per §8.8.7.2: number_of_colors derives from vertex count, which depends
    // on used_entities_flag (Table 139) and triangulatedData layout. Each flag
    // contributes a contiguous block to triangulatedData in low-bit→high-bit
    // order. We walk all blocks with a single shared cursor.
    const oneNormal = (usedEntitiesFlag & FACETESSDATA_NORMAL_SINGLE) !== 0;
    const numTex = numberOfTextureCoordinateIndexes;
    let cur = 0;
    let numTriangles = 0;
    const advanceTri = (count: number, stride: number) => {
      cur += count * stride;
      numTriangles += count;
    };
    const advanceFanOrStrip = (perVertexExtras: number, oneNorm: boolean) => {
      const groupCount = triangulatedData[cur++] ?? 0;
      for (let i = 0; i < groupCount && cur < triangulatedData.length; i++) {
        const m = triangulatedData[cur++] ?? 0;
        // OneNormal+NORMAL_Single: one normal index, then m vertex indices (each with extras).
        // Else: m × (per-vertex normal-and-extras-and-point) entries.
        if (oneNorm) {
          cur += 1; // single normal
          cur += m * (perVertexExtras + 1); // [extras..., point] × m
        } else {
          cur += m * (1 + perVertexExtras + 1); // [normal, extras..., point] × m
        }
        if (m >= 2) numTriangles += m - 2;
      }
    };
    if ((usedEntitiesFlag & 0x0002) !== 0) {
      // Triangle: count, then per tri: (n,p,n,p,n,p) — or (p,p,p) when must_recalc.
      const stride = parentMustCalculateNormals ? 3 : 6;
      const count = triangulatedData[cur++] ?? 0;
      advanceTri(count, stride);
    }
    if ((usedEntitiesFlag & 0x0004) !== 0) advanceFanOrStrip(0, false); // Fan
    if ((usedEntitiesFlag & 0x0008) !== 0) advanceFanOrStrip(0, false); // Strip
    if ((usedEntitiesFlag & 0x0020) !== 0) {
      // TriangleOneNormal: count, then per tri: (n,p,p,p) — or (p,p,p) when must_recalc.
      const stride = parentMustCalculateNormals ? 3 : 4;
      const count = triangulatedData[cur++] ?? 0;
      advanceTri(count, stride);
    }
    if ((usedEntitiesFlag & 0x0040) !== 0) advanceFanOrStrip(0, oneNormal); // FanOneNormal
    if ((usedEntitiesFlag & 0x0080) !== 0) advanceFanOrStrip(0, oneNormal); // StripOneNormal
    if ((usedEntitiesFlag & 0x0200) !== 0) {
      // TriangleTextured: count, then per tri: (n,t..,p,n,t..,p,n,t..,p)
      const stride = parentMustCalculateNormals ? 3 * (1 + numTex) : 3 * (2 + numTex);
      const count = triangulatedData[cur++] ?? 0;
      advanceTri(count, stride);
    }
    if ((usedEntitiesFlag & 0x0400) !== 0) advanceFanOrStrip(numTex, false); // FanTextured
    if ((usedEntitiesFlag & 0x0800) !== 0) advanceFanOrStrip(numTex, false); // StripTextured
    if ((usedEntitiesFlag & 0x2000) !== 0) {
      // TriangleOneNormalTextured: count, then per tri: (n,t..,p,t..,p,t..,p)
      const stride = parentMustCalculateNormals ? 3 * (1 + numTex) : (1 + 3 * (1 + numTex));
      const count = triangulatedData[cur++] ?? 0;
      advanceTri(count, stride);
    }
    if ((usedEntitiesFlag & 0x4000) !== 0) advanceFanOrStrip(numTex, oneNormal); // FanOneNormalTextured
    if ((usedEntitiesFlag & 0x8000) !== 0) advanceFanOrStrip(numTex, oneNormal); // StripOneNormalTextured
    void cur;

    // Per-vertex colors: 3 × number_of_triangles vertex appearances.
    const totalVertexColors = numTriangles * 3;

    // Per Asymptote's writePRC.cc PRCTessFace::serializeTessFace, face
    // VertexColors writes only is_rgba + b_optimised (no is_segment_color —
    // that's wire-only). Reading is_segment_color here would consume an
    // extra bit and desync the stream against the next entity's tag.
    try {
      const isRgba = br.readBoolean();
      const bOptimized = br.readBoolean();
      if (!bOptimized) {
        const numberOfColors = totalVertexColors;
        const channels = isRgba ? 4 : 3;
        if (numberOfColors > 0) {
          for (let c = 0; c < channels; c++) br.readCharacter();
          for (let i = 1; i < numberOfColors; i++) {
            const isSame = br.readBoolean();
            if (!isSame) {
              for (let c = 0; c < channels; c++) br.readCharacter();
            }
          }
        }
      }
      warnings.push('Face vertex_colors skipped (decoded but not rendered).');
    } catch (e) {
      warnings.push(`Face vertex_colors skip failed: ${(e as Error).message}`);
      return null;
    }
  }
  if (sizeLineAttrs > 0) {
    br.readUnsignedInteger(); // behavior
  }
  return {
    startTriangulated,
    sizeOfTriangulatedData,
    triangulatedData,
    usedEntitiesFlag,
    numberOfTextureCoordinateIndexes,
    hasVertexColors,
  };
}

// ---------------------------------------------------------------------------
//  Convert Tessellation3D → BaseMesh
// ---------------------------------------------------------------------------

/**
 * Walk a Tessellation3D's per-face triangulated_data and produce a flat
 * triangle list with positions+normals. Index conventions from §8.8.5.2 +
 * Annex A.
 *
 * The triangulated_index_array stores indices that are MULTIPLES of 3 — they
 * point at coordinates[i*3..i*3+2]. So to get a "vertex" we divide by 3.
 *
 * For the common PRC_FACETESSDATA_Triangle flag (0x0002), each triangle
 * stores 6 indices [n0,p0,n1,p1,n2,p2] — unless must_calculate_normals=TRUE
 * (Annex A.1) in which case it's 3 [p0,p1,p2] (no normal indices stored).
 */
function tessellation3DToBaseMesh(t: Tessellation3D, name: string, warnings: string[]): BaseMesh | null {
  // Build per-vertex positions array (one entry per coord triple).
  const nVertices = t.coordinates.length / 3;
  const positions = new Float32Array(nVertices * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = t.coordinates[i];

  const nNormals = t.normalCoordinates.length / 3;
  const normalsSrc = t.normalCoordinates;
  const hasStoredNormals = nNormals > 0 && !t.mustCalculateNormals;
  // We'll emit one face index per *vertex*. If normals exist we map them to
  // each triangle corner via three.js's per-attribute indexing — but BaseMesh
  // only has a single index buffer, so when normal indices != position
  // indices we'd need to de-duplicate. For simplicity we forward the
  // position indices and (if present) compute a per-triangle flat normal as
  // the average of the three stored normals.
  const triList: number[] = [];
  const usedNormals: number[] | null = hasStoredNormals ? [] : null;

  // Helper: convert a triangulatedData index (multiple of 3) → array slot.
  const v = (rawIndex: number): number => Math.floor(rawIndex / 3);

  // Push one triangle (with optional normals) to the output lists.
  const emitTri = (p0: number, p1: number, p2: number, n0: number, n1: number, n2: number) => {
    triList.push(p0, p1, p2);
    if (usedNormals) usedNormals.push(n0, n1, n2);
  };

  // Walk each face's triangulatedData. Per Table 139 the bits in
  // used_entities_flag map to contiguous blocks in low-bit-to-high-bit order.
  for (const face of t.faces) {
    const flags = face.usedEntitiesFlag;
    const data = face.triangulatedData;
    const oneNormal = (flags & FACETESSDATA_NORMAL_SINGLE) !== 0;
    const numTex = face.numberOfTextureCoordinateIndexes;
    const recalc = t.mustCalculateNormals;
    let cursor = 0;

    // ─── Triangle (0x0002) ──────────────────────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLE) !== 0) {
      const numTri = data[cursor++] ?? 0;
      for (let i = 0; i < numTri; i++) {
        if (recalc) {
          emitTri(v(data[cursor++]), v(data[cursor++]), v(data[cursor++]), 0, 0, 0);
        } else {
          const n0 = v(data[cursor++]); const p0 = v(data[cursor++]);
          const n1 = v(data[cursor++]); const p1 = v(data[cursor++]);
          const n2 = v(data[cursor++]); const p2 = v(data[cursor++]);
          emitTri(p0, p1, p2, n0, n1, n2);
        }
      }
    }

    // ─── TriangleFan (0x0004) ───────────────────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLEFAN) !== 0) {
      const nFans = data[cursor++] ?? 0;
      for (let f = 0; f < nFans; f++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        for (let i = 0; i < m; i++) {
          if (recalc) verts.push(v(data[cursor++]));
          else { norms.push(v(data[cursor++])); verts.push(v(data[cursor++])); }
        }
        for (let i = 1; i < m - 1; i++) {
          emitTri(verts[0], verts[i], verts[i + 1], norms[0] ?? 0, norms[i] ?? 0, norms[i + 1] ?? 0);
        }
      }
    }

    // ─── TriangleStripe (0x0008) ────────────────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLESTRIPE) !== 0) {
      const nStripes = data[cursor++] ?? 0;
      for (let s = 0; s < nStripes; s++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        for (let i = 0; i < m; i++) {
          if (recalc) verts.push(v(data[cursor++]));
          else { norms.push(v(data[cursor++])); verts.push(v(data[cursor++])); }
        }
        for (let i = 0; i < m - 2; i++) {
          // Alternate winding to keep CCW
          if ((i & 1) === 0) {
            emitTri(verts[i], verts[i + 1], verts[i + 2], norms[i] ?? 0, norms[i + 1] ?? 0, norms[i + 2] ?? 0);
          } else {
            emitTri(verts[i + 1], verts[i], verts[i + 2], norms[i + 1] ?? 0, norms[i] ?? 0, norms[i + 2] ?? 0);
          }
        }
      }
    }

    // ─── TriangleOneNormal (0x0020) — 4 indices/tri (n,p,p,p) ───────────
    if ((flags & FACETESSDATA_TRIANGLE_ONE_NORMAL) !== 0) {
      const numTri = data[cursor++] ?? 0;
      for (let i = 0; i < numTri; i++) {
        if (recalc) {
          emitTri(v(data[cursor++]), v(data[cursor++]), v(data[cursor++]), 0, 0, 0);
        } else {
          const n = v(data[cursor++]);
          const p0 = v(data[cursor++]);
          const p1 = v(data[cursor++]);
          const p2 = v(data[cursor++]);
          emitTri(p0, p1, p2, n, n, n);
        }
      }
    }

    // ─── TriangleFanOneNormal (0x0040) ──────────────────────────────────
    // If NORMAL_Single set: (m, n_single, (p)*m). Else: (m, (n,p)*m), last normal repeated.
    if ((flags & FACETESSDATA_TRIANGLEFAN_ONE_NORMAL) !== 0) {
      const nFans = data[cursor++] ?? 0;
      for (let f = 0; f < nFans; f++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        if (recalc) {
          for (let i = 0; i < m; i++) verts.push(v(data[cursor++]));
        } else if (oneNormal) {
          const n = v(data[cursor++]);
          for (let i = 0; i < m; i++) { verts.push(v(data[cursor++])); norms.push(n); }
        } else {
          for (let i = 0; i < m; i++) { norms.push(v(data[cursor++])); verts.push(v(data[cursor++])); }
        }
        for (let i = 1; i < m - 1; i++) {
          emitTri(verts[0], verts[i], verts[i + 1], norms[0] ?? 0, norms[i] ?? 0, norms[i + 1] ?? 0);
        }
      }
    }

    // ─── TriangleStripeOneNormal (0x0080) ───────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLESTRIPE_ONE_NORMAL) !== 0) {
      const nStripes = data[cursor++] ?? 0;
      for (let s = 0; s < nStripes; s++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        if (recalc) {
          for (let i = 0; i < m; i++) verts.push(v(data[cursor++]));
        } else if (oneNormal) {
          const n = v(data[cursor++]);
          for (let i = 0; i < m; i++) { verts.push(v(data[cursor++])); norms.push(n); }
        } else {
          for (let i = 0; i < m; i++) { norms.push(v(data[cursor++])); verts.push(v(data[cursor++])); }
        }
        for (let i = 0; i < m - 2; i++) {
          if ((i & 1) === 0) {
            emitTri(verts[i], verts[i + 1], verts[i + 2], norms[i] ?? 0, norms[i + 1] ?? 0, norms[i + 2] ?? 0);
          } else {
            emitTri(verts[i + 1], verts[i], verts[i + 2], norms[i + 1] ?? 0, norms[i] ?? 0, norms[i + 2] ?? 0);
          }
        }
      }
    }

    // Helper for textured variants — same as Triangle but with numTex texture
    // indices interleaved between normal and point. We don't (yet) emit
    // per-corner texture coords to BaseMesh, so we just skip the tex indices.
    const skipTex = () => { for (let k = 0; k < numTex; k++) cursor++; };

    // ─── TriangleTextured (0x0200) ──────────────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLE_TEXTURED) !== 0) {
      const numTri = data[cursor++] ?? 0;
      for (let i = 0; i < numTri; i++) {
        if (recalc) {
          // (t..,p) per corner without normals — capture the point indices
          // and emit the triangle with no normals.
          skipTex(); const p0 = v(data[cursor++]);
          skipTex(); const p1 = v(data[cursor++]);
          skipTex(); const p2 = v(data[cursor++]);
          emitTri(p0, p1, p2, 0, 0, 0);
        } else {
          const n0 = v(data[cursor++]); skipTex(); const p0 = v(data[cursor++]);
          const n1 = v(data[cursor++]); skipTex(); const p1 = v(data[cursor++]);
          const n2 = v(data[cursor++]); skipTex(); const p2 = v(data[cursor++]);
          emitTri(p0, p1, p2, n0, n1, n2);
        }
      }
    }

    // ─── TriangleFanTextured (0x0400) ───────────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLEFAN_TEXTURED) !== 0) {
      const nFans = data[cursor++] ?? 0;
      for (let f = 0; f < nFans; f++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        for (let i = 0; i < m; i++) {
          if (recalc) {
            skipTex();
            verts.push(v(data[cursor++]));
          } else {
            norms.push(v(data[cursor++]));
            skipTex();
            verts.push(v(data[cursor++]));
          }
        }
        for (let i = 1; i < m - 1; i++) {
          emitTri(verts[0], verts[i], verts[i + 1], norms[0] ?? 0, norms[i] ?? 0, norms[i + 1] ?? 0);
        }
      }
    }

    // ─── TriangleStripeTextured (0x0800) ────────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLESTRIPE_TEXTURED) !== 0) {
      const nStripes = data[cursor++] ?? 0;
      for (let s = 0; s < nStripes; s++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        for (let i = 0; i < m; i++) {
          if (recalc) {
            skipTex();
            verts.push(v(data[cursor++]));
          } else {
            norms.push(v(data[cursor++]));
            skipTex();
            verts.push(v(data[cursor++]));
          }
        }
        for (let i = 0; i < m - 2; i++) {
          if ((i & 1) === 0) {
            emitTri(verts[i], verts[i + 1], verts[i + 2], norms[i] ?? 0, norms[i + 1] ?? 0, norms[i + 2] ?? 0);
          } else {
            emitTri(verts[i + 1], verts[i], verts[i + 2], norms[i + 1] ?? 0, norms[i] ?? 0, norms[i + 2] ?? 0);
          }
        }
      }
    }

    // ─── TriangleOneNormalTextured (0x2000) ─────────────────────────────
    if ((flags & FACETESSDATA_TRIANGLE_ONE_NORMAL_TEXTURED) !== 0) {
      const numTri = data[cursor++] ?? 0;
      for (let i = 0; i < numTri; i++) {
        if (recalc) {
          for (let c = 0; c < 3; c++) { skipTex(); cursor++; }
        } else {
          const n = v(data[cursor++]);
          skipTex(); const p0 = v(data[cursor++]);
          skipTex(); const p1 = v(data[cursor++]);
          skipTex(); const p2 = v(data[cursor++]);
          emitTri(p0, p1, p2, n, n, n);
        }
      }
    }

    // ─── TriangleFanOneNormalTextured (0x4000) ──────────────────────────
    if ((flags & FACETESSDATA_TRIANGLEFAN_ONE_NORMAL_TEXTURED) !== 0) {
      const nFans = data[cursor++] ?? 0;
      for (let f = 0; f < nFans; f++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        if (recalc) {
          for (let i = 0; i < m; i++) { skipTex(); verts.push(v(data[cursor++])); }
        } else if (oneNormal) {
          const n = v(data[cursor++]);
          for (let i = 0; i < m; i++) { skipTex(); verts.push(v(data[cursor++])); norms.push(n); }
        } else {
          for (let i = 0; i < m; i++) { norms.push(v(data[cursor++])); skipTex(); verts.push(v(data[cursor++])); }
        }
        for (let i = 1; i < m - 1; i++) {
          emitTri(verts[0], verts[i], verts[i + 1], norms[0] ?? 0, norms[i] ?? 0, norms[i + 1] ?? 0);
        }
      }
    }

    // ─── TriangleStripeOneNormalTextured (0x8000) ───────────────────────
    if ((flags & FACETESSDATA_TRIANGLESTRIPE_ONE_NORMAL_TEXTURED) !== 0) {
      const nStripes = data[cursor++] ?? 0;
      for (let s = 0; s < nStripes; s++) {
        const m = data[cursor++] ?? 0;
        const verts: number[] = []; const norms: number[] = [];
        if (recalc) {
          for (let i = 0; i < m; i++) { skipTex(); verts.push(v(data[cursor++])); }
        } else if (oneNormal) {
          const n = v(data[cursor++]);
          for (let i = 0; i < m; i++) { skipTex(); verts.push(v(data[cursor++])); norms.push(n); }
        } else {
          for (let i = 0; i < m; i++) { norms.push(v(data[cursor++])); skipTex(); verts.push(v(data[cursor++])); }
        }
        for (let i = 0; i < m - 2; i++) {
          if ((i & 1) === 0) {
            emitTri(verts[i], verts[i + 1], verts[i + 2], norms[i] ?? 0, norms[i + 1] ?? 0, norms[i + 2] ?? 0);
          } else {
            emitTri(verts[i + 1], verts[i], verts[i + 2], norms[i + 1] ?? 0, norms[i] ?? 0, norms[i + 2] ?? 0);
          }
        }
      }
    }
  }

  if (triList.length === 0) {
    warnings.push(`Tessellation3D "${name}": no decodable triangles produced.`);
    return null;
  }

  // Build flat per-vertex normal array if we collected normal indices.
  let normals: Float32Array | null = null;
  if (hasStoredNormals && usedNormals && usedNormals.length === triList.length) {
    // Build a parallel normal array per VERTEX index, averaging.
    normals = new Float32Array(positions.length);
    const counts = new Uint32Array(positions.length / 3);
    for (let i = 0; i < triList.length; i++) {
      const v = triList[i];
      const n = usedNormals[i];
      normals[v * 3 + 0] += normalsSrc[n * 3 + 0];
      normals[v * 3 + 1] += normalsSrc[n * 3 + 1];
      normals[v * 3 + 2] += normalsSrc[n * 3 + 2];
      counts[v]++;
    }
    for (let v = 0; v < counts.length; v++) {
      if (counts[v] > 0) {
        const c = counts[v];
        normals[v * 3 + 0] /= c;
        normals[v * 3 + 1] /= c;
        normals[v * 3 + 2] /= c;
      }
    }
  }

  return {
    positions,
    normals,
    faces: new Uint32Array(triList),
    // PRC tessellations don't carry per-corner colour/texcoord indices in the
    // shape U3D does — colours and texcoords live on the per-face attribute
    // structure (§8.8.6 has_vertex_colors / behavior fields), which are not
    // currently surfaced as per-corner indices here.
    normalIndices: null,
    diffuseIndices: null,
    specularIndices: null,
    textureCoordIndices: null,
    textureLayerCount: 0,
    diffuseColors: null,
    specularColors: null,
    textureCoords: null,
    name,
  };
}

// ---------------------------------------------------------------------------
//  Section parser — find tessellation entities in a FileStructure
// ---------------------------------------------------------------------------

/**
/**
 * Skip a single PRC_TYPE_MISC_Attribute (§8.4.3, Table 71). Walks
 * attribute_title (AttributeEntry §8.4.3.2: flag + integer_title or string_title)
 * and `number_of_attributes` AttributeKey/Value pairs (Table 74). Returns true
 * on clean skip, false on error.
 *
 * Only the type discriminators we know about (1 Integer / 2 Double / 3 Integer
 * date / 4 String / 5 64-bit MSP+LSP) are walked. type 0 is reported as an
 * error. Anything else is reported but treated as type 4 (String) heuristically.
 */
function skipMiscAttribute(br: PRCBitReader, warnings: string[]): boolean {
  try {
    // Already-consumed UnsignedInteger entity_type by caller.
    // attribute_title : AttributeEntry { flag: Boolean, then int_title or string_title }
    const titleIsInt = br.readBoolean();
    if (titleIsInt) br.readUnsignedInteger();
    else br.readString();
    const nKv = br.readUnsignedInteger();
    if (nKv > 1 << 16) {
      warnings.push(`MISC_Attribute: implausible kv count ${nKv}`);
      return false;
    }
    for (let i = 0; i < nKv; i++) {
      // Each AttributeKey/Value: title (AttributeEntry) + type + value(s)
      const kvTitleIsInt = br.readBoolean();
      if (kvTitleIsInt) br.readUnsignedInteger();
      else br.readString();
      const t = br.readUnsignedInteger();
      switch (t) {
        case 1: br.readInteger(); break;            // Integer
        case 2: br.readDoubleRaw8Bytes(); break;    // Double
        case 3: br.readInteger(); break;            // Integer date
        case 4: br.readString(); break;             // String
        case 5: br.readInteger(); br.readUnsignedInteger(); break; // 64-bit MSP+LSP
        case 0: warnings.push(`MISC_Attribute kv[${i}]: invalid type 0`); return false;
        default:
          warnings.push(`MISC_Attribute kv[${i}]: unknown type ${t}; treating as String.`);
          br.readString();
          break;
      }
    }
    return true;
  } catch (e) {
    warnings.push(`MISC_Attribute skip failed: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Skip an AttributeData (§8.2.3.3.1): UnsignedInteger attribute_count followed
 * by attribute_count `PRC_TYPE_MISC_Attribute` entities. Each starts with its
 * own entity_type tag (UnsignedInteger). Returns true on clean skip.
 */
function skipAttributeData(br: PRCBitReader, warnings: string[]): boolean {
  try {
    const attrCount = br.readUnsignedInteger();
    if (attrCount > 1 << 16) {
      warnings.push(`AttributeData: implausible attribute_count ${attrCount}`);
      return false;
    }
    for (let i = 0; i < attrCount; i++) {
      const entityType = br.readUnsignedInteger();
      // PRC_TYPE_MISC_Attribute = PRC_TYPE_MISC + 1 = 200 + 1 = 201
      if (entityType !== 201) {
        warnings.push(`AttributeData[${i}]: expected MISC_Attribute (201), got ${entityType}`);
        return false;
      }
      if (!skipMiscAttribute(br, warnings)) return false;
    }
    return true;
  } catch (e) {
    warnings.push(`AttributeData skip failed: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Skip a Name (§8.2.3.3.2): same_name Boolean, optionally followed by a String.
 * When the bit reader carries a `currentName` slot we update it with the
 * latest non-NULL name so that subsequent `same_name=TRUE` entities can
 * surface the same identifier. The `currentName` field is reset at the start
 * of every flate-compressed section per §5.4.
 */
function skipName(br: PRCBitReader & { currentName?: string | null }): boolean {
  const sameName = br.readBoolean();
  if (!sameName) {
    const newName = br.readString();
    if ('currentName' in br) br.currentName = newName;
  }
  // When sameName is TRUE, currentName remains the last set value.
  return true;
}

/**
 * Skip past a VertexColors record (§8.8.7.2 Tables 143–145). Reads is_rgba,
 * is_segment_color, b_optimized booleans; if !b_optimized, walks the ColorData
 * structure consuming numberOfColors color values. Each Color is 3 or 4 bytes
 * depending on is_rgba. Per Table 145, remaining colors after the first carry
 * an is_same flag that elides repeats.
 */
function skipVertexColors(br: PRCBitReader, numberOfColors: number, warnings: string[]): boolean {
  try {
    const isRgba = br.readBoolean();
    br.readBoolean(); // is_segment_color (caller already used this to compute numberOfColors)
    const bOptimized = br.readBoolean();
    if (bOptimized) return true; // reserved-future, no ColorData follows
    const channels = isRgba ? 4 : 3;
    if (numberOfColors <= 0) return true;
    // first_vertex
    for (let c = 0; c < channels; c++) br.readCharacter();
    // remaining
    for (let i = 1; i < numberOfColors; i++) {
      const isSame = br.readBoolean();
      if (!isSame) {
        for (let c = 0; c < channels; c++) br.readCharacter();
      }
    }
    return true;
  } catch (e) {
    warnings.push(`VertexColors skip failed: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Skip a PRC_TYPE_TESS_3D_Wire body per Table 142. Returns true on clean
 * read (cursor advanced past entire Wire entity), false on parse error.
 * The caller has already consumed the entity_type UnsignedInteger.
 */
function skipWire(br: PRCBitReader, warnings: string[]): boolean {
  try {
    // tessellation_coordinates: ContentBaseTessData
    br.readBoolean(); // is_calculated
    const nCoords = br.readUnsignedInteger();
    if (nCoords > 1 << 26) {
      warnings.push(`Wire: implausible n_coords=${nCoords}`);
      return false;
    }
    for (let i = 0; i < nCoords; i++) br.readDoubleRaw8Bytes();

    const nWireIndexes = br.readUnsignedInteger();
    if (nWireIndexes > 1 << 24) {
      warnings.push(`Wire: implausible n_wire_indexes=${nWireIndexes}`);
      return false;
    }
    const wireIndexes: number[] = new Array(nWireIndexes);
    for (let i = 0; i < nWireIndexes; i++) wireIndexes[i] = br.readInteger();

    const hasColors = br.readBoolean();
    if (!hasColors) return true;

    // Per spec §8.8.7.2, number_of_colors derives from the wire structure.
    // wire_indexes is interleaved [encoded_count, idx_0, ..., idx_{count-1}, ...]
    // Top 4 bits of encoded_count are flags (Table 146); bottom 28 are the
    // index count. PRC_3DWIRETESSDATA_IsClosing (0x10000000) means the first
    // point is implicitly repeated to close the edge — that implicit point
    // also carries a color.
    const nPoints = Math.floor(nCoords / 3);
    let totalVertexColors = 0;
    let totalSegmentColors = 0;
    if (nWireIndexes === 0) {
      // Single wire edge using all coordinates.
      totalVertexColors = nPoints;
      totalSegmentColors = Math.max(0, nPoints - 1);
    } else {
      let i = 0;
      while (i < nWireIndexes) {
        const encoded = wireIndexes[i++] >>> 0;
        const isClosing = (encoded & 0x10000000) !== 0;
        const idxCount = encoded & 0x0FFFFFFF;
        if (i + idxCount > nWireIndexes) {
          warnings.push(`Wire: malformed wire_indexes (count overflow at ${i})`);
          return false;
        }
        i += idxCount;
        totalVertexColors += idxCount + (isClosing ? 1 : 0);
        totalSegmentColors += Math.max(0, idxCount - 1) + (isClosing ? 1 : 0);
      }
    }

    // Peek is_segment_color to pick the right count. We can't peek without
    // advancing, so we inline the read here instead of calling skipVertexColors.
    const isRgba = br.readBoolean();
    const isSegment = br.readBoolean();
    const bOptimized = br.readBoolean();
    if (bOptimized) return true;
    const numberOfColors = isSegment ? totalSegmentColors : totalVertexColors;
    const channels = isRgba ? 4 : 3;
    if (numberOfColors > 0) {
      for (let c = 0; c < channels; c++) br.readCharacter();
      for (let i = 1; i < numberOfColors; i++) {
        const isSame = br.readBoolean();
        if (!isSame) {
          for (let c = 0; c < channels; c++) br.readCharacter();
        }
      }
    }
    return true;
  } catch (e) {
    warnings.push(`Wire skip failed: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Skip a PRC_TYPE_TESS_Markup body per Table 147. Returns true on clean read.
 * The caller has already consumed the entity_type UnsignedInteger.
 */
function skipMarkup(br: PRCBitReader, warnings: string[]): boolean {
  try {
    // tessellation_coordinates: ContentBaseTessData
    br.readBoolean(); // is_calculated
    const nCoords = br.readUnsignedInteger();
    if (nCoords > 1 << 26) {
      warnings.push(`Markup: implausible n_coords=${nCoords}`);
      return false;
    }
    for (let i = 0; i < nCoords; i++) br.readDoubleRaw8Bytes();

    const nCodes = br.readUnsignedInteger();
    if (nCodes > 1 << 24) {
      warnings.push(`Markup: implausible n_codes=${nCodes}`);
      return false;
    }
    for (let i = 0; i < nCodes; i++) br.readUnsignedInteger();

    const nStrings = br.readUnsignedInteger();
    if (nStrings > 1 << 16) {
      warnings.push(`Markup: implausible n_text_strings=${nStrings}`);
      return false;
    }
    for (let i = 0; i < nStrings; i++) br.readString();

    br.readString(); // tessellation_label
    br.readCharacter(); // behavior

    return true;
  } catch (e) {
    warnings.push(`Markup skip failed: ${(e as Error).message}`);
    return false;
  }
}


/**
 * Given a (possibly already-inflated) section byte array, scan for
 * PRC_TYPE_TESS_3D entities and return the produced meshes. We do this
 * naïvely by reading the top-level FileStructureTessellation entity
 * (§8.3.7, Table 48):
 *   UnsignedInteger entity_type     -> must equal 305
 *   ContentPRCBase base             -> attr_count + Name
 *   UnsignedInteger tess_count
 *   Array<PRC_TYPE_TESS> tess
 *
 * Each child entity starts with its own UnsignedInteger entity_type. We
 * dispatch on:
 *   PRC_TYPE_TESS_3D         (172) -> readTessellation3D + emit BaseMesh
 *   PRC_TYPE_TESS_3D_COMPRESSED (173) -> warn & skip (best-effort: read-and-
 *     discard until we can re-sync; usually we can't — abort the section)
 *   PRC_TYPE_TESS_3D_WIRE    (175) -> warn & skip (lines, not meshes)
 *   PRC_TYPE_TESS_MARKUP     (176) -> warn & skip
 */
function parseTessellationSection(
  sectionBytes: Uint8Array,
  warnings: string[],
  meshNamePrefix: string,
): BaseMesh[] {
  const meshes: BaseMesh[] = [];
  const br = new PRCBitReader(sectionBytes, 0);

  let entityType: number;
  try {
    entityType = br.readUnsignedInteger();
  } catch (e) {
    warnings.push(`Tessellation section: could not read top entity type: ${(e as Error).message}`);
    return meshes;
  }
  if (entityType !== PRC_TYPE_ASM_FILESTRUCTURE_TESSELLATION) {
    warnings.push(
      `Tessellation section starts with entity type ${entityType}, ` +
      `expected ${PRC_TYPE_ASM_FILESTRUCTURE_TESSELLATION} (PRC_TYPE_ASM_FileStructureTessellation). ` +
      `Section may be Flate-compressed (which we couldn't inflate) or use a schema variant.`,
    );
    return meshes;
  }

  // ContentPRCBase: { AttributeData, Name }. We now properly walk non-zero
  // attribute counts using skipAttributeData, so PRC files with author/title
  // metadata at the FileStructureTessellation level no longer abort decoding.
  try {
    if (!skipAttributeData(br, warnings)) {
      warnings.push('FileStructureTessellation: AttributeData skip failed; aborting section.');
      return meshes;
    }
    skipName(br);
  } catch (e) {
    warnings.push(`FileStructureTessellation: base read failed: ${(e as Error).message}`);
    return meshes;
  }

  let tessCount: number;
  try { tessCount = br.readUnsignedInteger(); } catch (e) {
    warnings.push(`FileStructureTessellation: tess_count read failed: ${(e as Error).message}`);
    return meshes;
  }
  if (tessCount > 1 << 16) {
    warnings.push('FileStructureTessellation: implausible tess_count=' + tessCount);
    return meshes;
  }

  for (let i = 0; i < tessCount; i++) {
    let childType: number;
    try { childType = br.readUnsignedInteger(); } catch {
      warnings.push(`Tessellation child[${i}]: type read failed; aborting section.`);
      break;
    }
    if (childType === PRC_TYPE_TESS_3D) {
      const t = readTessellation3D(br, warnings);
      if (!t) {
        warnings.push(`Tessellation3D[${i}]: decode failed; aborting section.`);
        break;
      }
      const mesh = tessellation3DToBaseMesh(t, `${meshNamePrefix}#${i}`, warnings);
      if (mesh) meshes.push(mesh);
    } else if (childType === PRC_TYPE_TESS_3D_COMPRESSED) {
      // §8.8.9 — read the compressed tessellation body and attempt
      // Edgebreaker reconstruction. On failure, log a warning but advance
      // past the entity so subsequent entities in this section can still
      // be parsed (the body is consumed even when reconstruction fails).
      let compressed: import('./prc-tess-compressed').CompressedTess3D | null = null;
      try {
        compressed = readTess3DCompressed(br as any, warnings);
      } catch (e) {
        warnings.push(
          `Tessellation child[${i}] (TESS_3D_Compressed): body read threw ` +
          `(${(e as Error).message}); aborting section.`,
        );
        break;
      }
      if (!compressed) {
        warnings.push(
          `Tessellation child[${i}] (TESS_3D_Compressed): body read returned null; aborting section.`,
        );
        break;
      }
      if (compressed.reconstructable) {
        const localWarnings: string[] = [];
        const reconstructed = reconstructTess3DCompressed(compressed, localWarnings);
        for (const w of localWarnings) warnings.push(`Tess3DCompressed[${i}]: ${w}`);
        if (reconstructed) {
          // Wrap in a BaseMesh-shaped object. Edgebreaker emits indices+positions;
          // we don't have a Tessellation3D-style face list yet, so we emit a
          // single per-mesh face spanning all triangles.
          const triCount = reconstructed.indices.length / 3;
          meshes.push({
            name: `${meshNamePrefix}#${i}-compressed`,
            positions: reconstructed.positions,
            normals: reconstructed.normals ?? new Float32Array(0),
            faces: [{ indices: reconstructed.indices, materialId: 0, triangleCount: triCount }],
          } as unknown as BaseMesh);
        } else {
          warnings.push(
            `Tess3DCompressed[${i}]: Edgebreaker reconstruction returned null ` +
            `(reconstructable flag was set; reader saw ${compressed.pointArray.length / 3} verts).`,
          );
        }
      } else {
        warnings.push(
          `Tess3DCompressed[${i}]: body decoded but flagged non-reconstructable ` +
          `(${compressed.pointArray.length / 3} verts).`,
        );
      }
    } else if (childType === PRC_TYPE_TESS_3D_WIRE) {
      // Skip the Wire body so subsequent 3D meshes in this section can still
      // be decoded. We don't render wire data as a mesh, but we need to
      // advance the cursor past every field (Table 142).
      const ok = skipWire(br, warnings);
      if (!ok) {
        warnings.push(`Tessellation child[${i}]: Wire skip failed — aborting section.`);
        break;
      }
      warnings.push(`Tessellation child[${i}] is PRC_TYPE_TESS_3D_Wire — skipped (not rendered).`);
    } else if (childType === PRC_TYPE_TESS_MARKUP) {
      const ok = skipMarkup(br, warnings);
      if (!ok) {
        warnings.push(`Tessellation child[${i}]: Markup skip failed — aborting section.`);
        break;
      }
      warnings.push(`Tessellation child[${i}] is PRC_TYPE_TESS_Markup — skipped (not rendered).`);
    } else {
      warnings.push(
        `Tessellation child[${i}] has unrecognised entity type ${childType}; aborting section.`,
      );
      break;
    }
  }

  // Per Table 48, PRC_TYPE_ASM_FileStructureTessellation ends with a
  // user_data: UserData (§5.5) field. UserData is a length-prefixed bit
  // stream: size_in_bits (UnsignedInteger) followed by that many bits
  // (padded to byte boundary). For most CAD-emitted PRC files this is
  // zero-length, but a non-empty UserData would otherwise leave bits in
  // the section that subsequent reads would mis-interpret.
  try {
    const userDataBits = br.readUnsignedInteger();
    if (userDataBits > 0) {
      // Skip past the bits. Read in chunks of <=24 bits.
      let remaining = userDataBits;
      while (remaining > 0) {
        const chunk = Math.min(24, remaining);
        br.readBits(chunk);
        remaining -= chunk;
      }
      // UserData per §5.5 is byte-aligned at the end; consume any padding
      // up to the next byte boundary by aligning the cursor.
      const cursor = (br as any).bitOffset as number | undefined;
      if (typeof cursor === 'number') {
        const pad = (8 - cursor) & 7;
        if (pad > 0) br.readBits(pad);
      }
    }
  } catch {
    // UserData absent or unreadable — section already over, ignore.
  }

  return meshes;
}

// ---------------------------------------------------------------------------
//  Top-level driver
// ---------------------------------------------------------------------------

/**
 * Decode a PRC byte stream into renderable meshes.
 *
 * The pipeline:
 *   1. Locate the "PRC" magic; parse the FileHeader (§6.1) — uncompressed.
 *   2. For each FileStructure (§6.2), look up its tessellation section
 *      offset (section index 3 within the FileStructure: header(0), schema(1),
 *      globals(2), tree(3)... wait, the spec gives [header, globals, tree,
 *      tessellation, geometry, extra-geometry]. Section 0 is the
 *      FileStructureHeader which is uncompressed; sections 1-5 are Flate-
 *      compressed. So tessellation is at section index 3.
 *   3. Slice the section bytes (using sectionOffsets[3] as start and either
 *      sectionOffsets[4] or startOffset as end), attempt zlib inflate,
 *      and run parseTessellationSection on the inflated bytes.
 *   4. Collect all BaseMesh from all FileStructures; return version + meshes.
 */
export function decodePRC(bytes: Uint8Array): DecodedPRCFile {
  const warnings: string[] = [];
  const meshes: BaseMesh[] = [];

  // §10.18 acofdoe-table double decoding is now implemented (see
  // prc-acofdoe.ts) — the 2077-entry Huffman table + WriteDouble inverse.
  // Real CAD-emitted PRC files (Adobe 3DPDFConverter, HOOPS Publish,
  // Tetra4D, CATIA, Creo) should now decode correctly.

  // Step 1: parse FileHeader.
  let header: FileHeader | null;
  try {
    header = parseFileHeader(bytes);
  } catch (e) {
    return {
      version: { major: 0, minor: 0 },
      unit: null,
      meshes: [],
      globals: [],
      trees: [],
      geometries: [],
      warnings: [`PRC FileHeader parse failed: ${(e as Error).message}`],
    };
  }
  if (!header) {
    return {
      version: { major: 0, minor: 0 },
      unit: null,
      meshes: [],
      globals: [],
      trees: [],
      geometries: [],
      warnings: ['No "PRC" magic found in first 4 KiB; not a PRC file.'],
    };
  }
  // Decode version per §5.2: NNNDDD where NNN = year mod 2000, DDD = day-of-year.
  // We surface as "major" = year-block, "minor" = day-block, since there's
  // no formal major/minor in the spec; the renderer treats this as opaque.
  const versionInt = header.authoringVersion;
  const versionMajor = Math.floor(versionInt / 1000);
  const versionMinor = versionInt % 1000;

  if (header.authoringVersion > header.minimalVersionForRead) {
    warnings.push(
      `Schema processing engaged: authoring_version=${header.authoringVersion} > ` +
      `minimal_version_for_read=${header.minimalVersionForRead}. ` +
      `prc-schema.ts executeSchema() is available for delta-skip; per-entity ` +
      `wiring is best-effort and may not cover all token paths.`,
    );
  }
  // Per §5.2: a reader whose own current_version is below the file's
  // minimal_version_for_read SHALL refuse the file. Our current_version is
  // PRC 10001 (the only ISO 14739-1:2014 schema published).
  const PRC_CURRENT_VERSION = 10001;
  if (header.minimalVersionForRead > PRC_CURRENT_VERSION) {
    return {
      version: { major: versionMajor, minor: versionMinor },
      unit: null,
      meshes: [],
      globals: [],
      trees: [],
      geometries: [],
      warnings: [
        ...warnings,
        `File requires PRC reader version ≥ ${header.minimalVersionForRead}; ` +
          `this decoder implements PRC ${PRC_CURRENT_VERSION}. Refusing file per §5.2.`,
      ],
    };
  }

  // Step 2-3: per FileStructure, walk all sections.
  // Section index per Table 4: [0]=header, [1]=globals, [2]=tree,
  // [3]=tessellation, [4]=geometry, [5]=extra_geometry.
  const globals: FileStructureGlobals[] = [];
  const trees: FileStructureTree[] = [];
  const geometries: FileStructureGeometry[] = [];
  for (let fsIdx = 0; fsIdx < header.fileInfo.length; fsIdx++) {
    const fs = header.fileInfo[fsIdx];
    if (fs.sectionOffsets.length < 4) {
      warnings.push(`FileStructure[${fsIdx}] has only ${fs.sectionOffsets.length} sections — no tessellation`);
      continue;
    }
    // Section endpoints are computed lazily via a small helper.
    const sliceSection = (idx: number): Uint8Array | null => {
      if (idx >= fs.sectionOffsets.length) return null;
      const start = fs.sectionOffsets[idx];
      // End = next section's start, OR (for the final section) the start of
      // the ModelFile section (header.startOffset).
      let end = bytes.length;
      for (let j = idx + 1; j < fs.sectionOffsets.length; j++) {
        if (fs.sectionOffsets[j] > start) { end = fs.sectionOffsets[j]; break; }
      }
      if (end === bytes.length && header.startOffset > start) end = header.startOffset;
      if (start === 0 || start >= bytes.length || end <= start) return null;
      return bytes.subarray(start, Math.min(end, bytes.length));
    };

    // §6.2.2 — Per-FS validation: section 0 is the FileStructureHeader which
    // carries the "PRC" magic + min/authoring versions + UUID + app UUID.
    // Read it and cross-check against the FileHeader's view of the same FS.
    const fsHeaderBytes = sliceSection(0);
    if (fsHeaderBytes && fsHeaderBytes.length >= 31) {
      // Check "PRC" magic
      if (!(fsHeaderBytes[0] === 0x50 && fsHeaderBytes[1] === 0x52 && fsHeaderBytes[2] === 0x43)) {
        warnings.push(`FileStructure[${fsIdx}]: missing 'PRC' magic at section_offsets[0]`);
      } else {
        const dvFsh = new DataView(fsHeaderBytes.buffer, fsHeaderBytes.byteOffset, fsHeaderBytes.byteLength);
        const fsMinRead = dvFsh.getUint32(3, true);
        const fsAuthoring = dvFsh.getUint32(7, true);
        if (fsMinRead !== header.minimalVersionForRead || fsAuthoring !== header.authoringVersion) {
          warnings.push(
            `FileStructure[${fsIdx}]: per-FS versions ` +
            `(min=${fsMinRead}, auth=${fsAuthoring}) differ from FileHeader ` +
            `(min=${header.minimalVersionForRead}, auth=${header.authoringVersion})`,
          );
        }
        const fsUid: [number, number, number, number] = [
          dvFsh.getUint32(11, true), dvFsh.getUint32(15, true),
          dvFsh.getUint32(19, true), dvFsh.getUint32(23, true),
        ];
        const expected = fs.uniqueId;
        if (fsUid[0] !== expected[0] || fsUid[1] !== expected[1] || fsUid[2] !== expected[2] || fsUid[3] !== expected[3]) {
          warnings.push(
            `FileStructure[${fsIdx}]: per-FS unique_id_file does not match FileHeader's file_info[${fsIdx}].unique_id`,
          );
        }
      }
    }

    // Globals (section 1). Per §6.2.1 Table 6, the section's content order is
    // FileStructureSchema → PRC_TYPE_ASM_FileStructureGlobals. The schema is
    // a NON-EMPTY structure when authoring_version > minimal_version_for_read
    // (every modern Tetra4D file qualifies); skipping it leaves the bit
    // cursor misaligned and Globals' type tag is misread as garbage.
    const globalsBytes = sliceSection(1);
    if (globalsBytes) {
      const inflated = tryInflate(globalsBytes);
      if (inflated) {
        try {
          const br = new PRCBitReader(inflated, 0);
          // Consume the FileStructureSchema preamble so Globals lands on the
          // correct bit boundary. We only need the bit-level skip here —
          // schema-driven delta replay for entity readers is a separate
          // problem handled by prc-schema.ts executeSchema().
          try {
            const schema = readFileStructureSchema(br as unknown as PRCBitReader & {
              readUnsignedInteger(): number;
            });
            if (schema.schemas.length > 0) {
              warnings.push(`FileStructure[${fsIdx}] schema: ${schema.schemas.length} entity_type definitions skipped (delta replay not yet wired).`);
            }
          } catch (e) {
            warnings.push(`FileStructure[${fsIdx}] schema: ${(e as Error).message}`);
          }
          globals.push(readFileStructureGlobals(br as unknown as PRCBitReader & {
            readBoolean(): boolean; readCharacter(): number; readUnsignedInteger(): number; readInteger(): number; readString(): string | null;
          }, warnings));
        } catch (e) {
          warnings.push(`FileStructure[${fsIdx}] globals: ${(e as Error).message}`);
        }
      }
    }
    // Tree (section 2). NO schema preamble — schema lives only in the
    // Globals section per §6.2.1 Table 6. Tessellation/geometry sections
    // start directly with their entity type tag.
    const treeBytes = sliceSection(2);
    if (treeBytes) {
      const inflated = tryInflate(treeBytes);
      if (inflated) {
        try {
          const br = new PRCBitReader(inflated, 0);
          trees.push(readFileStructureTree(br as unknown as PRCBitReader & {
            readBoolean(): boolean; readCharacter(): number; readUnsignedInteger(): number; readInteger(): number; readString(): string | null;
          }, warnings));
        } catch (e) {
          warnings.push(`FileStructure[${fsIdx}] tree: ${(e as Error).message}`);
        }
      }
    }
    // Tessellation (section 3) — render path.
    const tessBytes = sliceSection(3);
    if (!tessBytes) {
      warnings.push(`FileStructure[${fsIdx}]: tessellation section offsets invalid`);
    } else {
      const inflated = tryInflate(tessBytes);
      let working: Uint8Array;
      if (inflated) {
        working = inflated;
      } else {
        warnings.push(
          `FileStructure[${fsIdx}]: tessellation section did not decompress as zlib/deflate; ` +
          `attempting to parse raw bytes (likely will fail).`,
        );
        working = tessBytes;
      }
      const fsMeshes = parseTessellationSection(working, warnings, `FS${fsIdx}`);
      for (const m of fsMeshes) meshes.push(m);
    }
    // Geometry (section 4) — no schema preamble (only Globals carries it).
    const geomBytes = sliceSection(4);
    if (geomBytes) {
      const inflated = tryInflate(geomBytes);
      if (inflated) {
        try {
          const br = new PRCBitReader(inflated, 0);
          geometries.push(readFileStructureGeometry(br as unknown as PRCBitReader & {
            readBoolean(): boolean; readCharacter(): number; readUnsignedInteger(): number; readInteger(): number; readString(): string | null;
          }, warnings));
        } catch (e) {
          warnings.push(`FileStructure[${fsIdx}] geometry: ${(e as Error).message}`);
        }
      }
    }
    // ExtraGeometry (section 5) — no schema preamble.
    const extraBytes = sliceSection(5);
    if (extraBytes) {
      const inflated = tryInflate(extraBytes);
      if (inflated) {
        try {
          const br = new PRCBitReader(inflated, 0);
          readFileStructureExtraGeometry(br as unknown as PRCBitReader & {
            readBoolean(): boolean; readCharacter(): number; readUnsignedInteger(): number; readInteger(): number; readString(): string | null;
          }, warnings);
        } catch (e) {
          warnings.push(`FileStructure[${fsIdx}] extra_geometry: ${(e as Error).message}`);
        }
      }
    }
  }

  if (meshes.length === 0 && warnings.length === 0) {
    warnings.push(
      'PRC file parsed but no Tessellation3D entities decoded. ' +
      'File may be B-Rep-only, use compressed tessellation, or require schema processing.',
    );
  }

  // §5.6 unit resolution — first check the ModelFile, then walk the PO chain
  // for the first valid unit (per spec: a child's valid unit applies upward
  // to its ancestors).
  let unit = tryParseModelFileUnit(bytes, header, warnings);
  if (unit === null || unit === 'unspecified') {
    // Walk through every parsed FileStructureTree's productOccurrences to
    // find the first PO with `unitFromCAD === true`.
    for (const tree of trees) {
      for (const po of tree.productOccurrences) {
        if (po.unitFromCAD) {
          unit = `${po.unit} mm (from PO)`;
          break;
        }
      }
      if (unit !== null && unit !== 'unspecified') break;
    }
  }

  return {
    version: { major: versionMajor, minor: versionMinor },
    unit,
    meshes,
    globals,
    trees,
    geometries,
    warnings,
  };
}

/**
 * Best-effort: locate and decode the ModelFile section to retrieve the unit
 * (§5.6, §8.3.3, Table 36). Returns a human-readable string like "1 mm",
 * "25.4 mm (in)", or null if no valid unit could be extracted.
 *
 * The ModelFile section sits between header.startOffset and header.endOffset
 * in the PRC file, flate-compressed. Layout per Table 36:
 *   UnsignedInteger entity_type     -> PRC_TYPE_ASM_ModelFile (= ASM+1 = 301)
 *   ContentPRCBase base             -> AttributeData + Name
 *   Boolean units_from_CAD_file
 *   Double unit                     -> Optional; if units_from_CAD_file == TRUE
 *   ... (rest of ModelFile fields)
 *
 * Returns null on any parse error rather than failing the whole decode — the
 * caller has already extracted geometry, so unit info is best-effort.
 */
function tryParseModelFileUnit(
  bytes: Uint8Array,
  header: FileHeader,
  warnings: string[],
): string | null {
  if (header.startOffset === 0 || header.endOffset <= header.startOffset) {
    return null;
  }
  const sectionBytes = bytes.subarray(
    header.startOffset,
    Math.min(header.endOffset, bytes.length),
  );
  const inflated = tryInflate(sectionBytes);
  if (!inflated) {
    warnings.push('ModelFile section: did not decompress as zlib/deflate; unit lookup skipped.');
    return null;
  }
  const br = new PRCBitReader(inflated, 0);
  try {
    // Some files prepend a per-section schema header; the real ModelFile
    // entity_type is PRC_TYPE_ASM_ModelFile = ASM + 1 = 301.
    const entityType = br.readUnsignedInteger();
    if (entityType !== 301 /* PRC_TYPE_ASM_ModelFile */) {
      warnings.push(
        `ModelFile: expected entity_type 301, got ${entityType}; unit lookup skipped.`,
      );
      return null;
    }
    if (!skipAttributeData(br, warnings)) return null;
    skipName(br);
    const unitsFromCad = br.readBoolean();
    if (!unitsFromCad) {
      return 'unspecified';
    }
    const unit = br.readDoubleRaw8Bytes();
    // Report in mm (the spec says `unit` is in multiples of mm).
    return `${unit} mm`;
  } catch (e) {
    warnings.push(`ModelFile unit parse failed: ${(e as Error).message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
//  Self-test scaffolding (only used by verification harness)
// ---------------------------------------------------------------------------

/**
 * Build a minimal byte stream containing a single Tessellation3D entity in
 * the format readTessellation3D() expects. This bypasses the FileHeader,
 * FileStructure, and Flate compression layers; it exercises only the
 * per-entity bit-level reader.
 *
 * Layout written:
 *   PRC_TYPE_ASM_FileStructureTessellation (entity type)
 *   AttributeData(0) + Name(same_name=1)
 *   tess_count = 1
 *     PRC_TYPE_TESS_3D
 *     AttributeData(0) + Name(same_name=1)
 *     ContentBaseTessData {
 *       is_calculated = false
 *       n_coords = 12  // 4 vertices x 3 doubles
 *       coords = tetrahedron
 *     }
 *     has_faces=true, has_loops=false, must_calc_normals=true
 *     normal_recalc_flags=0
 *     n_normal_coords = 0
 *     n_wire_indices = 0
 *     n_triangulated_indices = 12 (4 triangles x 3 indices)
 *     triangulated_index_array = [0,3,6, 0,6,9, 0,9,3, 3,9,6]  // each * 3 for "multiple of 3"
 *     n_face_tessellation = 1
 *       face: PRC_TYPE_TESS_FACE, size_line_attrs=0, start_wire=0,
 *             size_sizes_wire=0, used_entities_flag=PRC_FACETESSDATA_Triangle,
 *             start_triangulated=0, size_triangulated_data=1+3*4 (count + 3 indices/triangle)
 *             ... actually for must_calc_normals=TRUE: count=4, then 4 * 3 indices
 *             triangulated_data = [4, 0,3,6, 0,6,9, 0,9,3, 3,9,6]
 *             num_tex_coord_idx=0
 *             has_vertex_colors=false
 *     n_texture_coords = 0
 */
export function __buildSyntheticTessellation3D(): Uint8Array {
  const w = new PRCBitWriter();
  // Top FileStructureTessellation
  w.writeUnsignedInteger(PRC_TYPE_ASM_FILESTRUCTURE_TESSELLATION);
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true); // same_name
  w.writeUnsignedInteger(1); // tess_count

  // Tessellation3D — per Table 138 the entity-type token is followed
  // immediately by ContentBaseTessData. There is no ContentPRCBase preamble.
  w.writeUnsignedInteger(PRC_TYPE_TESS_3D);

  // ContentBaseTessData
  w.writeBoolean(false); // is_calculated
  w.writeUnsignedInteger(12); // n_coords
  const verts: [number, number, number][] = [
    [1, 1, 1],
    [-1, -1, 1],
    [-1, 1, -1],
    [1, -1, -1],
  ];
  for (const [x, y, z] of verts) {
    w.writeDoubleRaw8Bytes(x);
    w.writeDoubleRaw8Bytes(y);
    w.writeDoubleRaw8Bytes(z);
  }

  w.writeBoolean(true); // has_faces
  w.writeBoolean(false); // has_loops
  w.writeBoolean(true); // must_calc_normals
  w.writeBits(0, 8); // normal_recalc_flags = 0
  // (no crease_angle since must_calculate_normals=true is what triggers it
  //  in the SPEC, but our reader reads it; we need to write it.)
  w.writeDoubleRaw8Bytes(0.0); // crease_angle

  w.writeUnsignedInteger(0); // n_normal_coords
  w.writeUnsignedInteger(0); // n_wire_indices
  w.writeUnsignedInteger(12); // n_triangulated_indices
  // For a tetrahedron: faces (0,1,2), (0,2,3), (0,3,1), (1,3,2)
  // Each vertex index times 3.
  const triFaces = [0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2];
  for (const v of triFaces) w.writeUnsignedInteger(v * 3);

  w.writeUnsignedInteger(1); // n_face_tessellation

  // Face
  w.writeUnsignedInteger(PRC_TYPE_TESS_FACE);
  w.writeUnsignedInteger(0); // size_line_attrs
  w.writeUnsignedInteger(0); // start_wire_data
  w.writeUnsignedInteger(0); // size_sizes_wire
  w.writeUnsignedInteger(FACETESSDATA_TRIANGLE); // used_entities_flag
  w.writeUnsignedInteger(0); // start_triangulated
  w.writeUnsignedInteger(13); // size_triangulated_data = 1 (count) + 4 tri * 3 indices
  w.writeUnsignedInteger(4); // count
  for (const v of triFaces) w.writeUnsignedInteger(v * 3);
  w.writeUnsignedInteger(0); // num_tex_coord_idx
  w.writeBoolean(false); // has_vertex_colors

  w.writeUnsignedInteger(0); // n_texture_coords

  return w.toBytes();
}

/**
 * Build a tetrahedron tessellation that uses PRC_FACETESSDATA_TriangleOneNormal
 * with explicit normals (must_recalculate_normals = FALSE). The OneNormal
 * variant encodes (n,p,p,p) per triangle = 4 indices, vs the base Triangle
 * format's (n,p,n,p,n,p) = 6 indices. Used to exercise the OneNormal path
 * end-to-end.
 */
export function __buildSyntheticTessellation3D_OneNormal(): Uint8Array {
  const w = new PRCBitWriter();
  w.writeUnsignedInteger(PRC_TYPE_ASM_FILESTRUCTURE_TESSELLATION);
  w.writeUnsignedInteger(0); // attribute_count
  w.writeBoolean(true); // same_name
  w.writeUnsignedInteger(1); // tess_count

  w.writeUnsignedInteger(PRC_TYPE_TESS_3D);
  w.writeBoolean(false); // is_calculated
  w.writeUnsignedInteger(12); // n_coords
  const verts: [number, number, number][] = [[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]];
  for (const [x, y, z] of verts) {
    w.writeDoubleRaw8Bytes(x); w.writeDoubleRaw8Bytes(y); w.writeDoubleRaw8Bytes(z);
  }
  w.writeBoolean(true); // has_faces
  w.writeBoolean(false); // has_loops
  w.writeBoolean(false); // must_calc_normals = FALSE so normals are stored
  w.writeBits(0, 8); // normal_recalc_flags
  // 4 stored normals (one per triangle); not real values, just place-holders.
  w.writeUnsignedInteger(12); // n_normal_coords = 4 normals × 3 doubles
  for (let i = 0; i < 4; i++) { w.writeDoubleRaw8Bytes(0); w.writeDoubleRaw8Bytes(0); w.writeDoubleRaw8Bytes(1); }
  w.writeUnsignedInteger(0); // n_wire_indices
  w.writeUnsignedInteger(0); // n_triangulated_indices (unused for OneNormal demo — face has its own block)

  w.writeUnsignedInteger(1); // n_face_tessellation
  w.writeUnsignedInteger(PRC_TYPE_TESS_FACE);
  w.writeUnsignedInteger(0); // size_line_attrs
  w.writeUnsignedInteger(0); // start_wire_data
  w.writeUnsignedInteger(0); // size_sizes_wire
  w.writeUnsignedInteger(FACETESSDATA_TRIANGLE_ONE_NORMAL); // used_entities_flag = 0x0020
  w.writeUnsignedInteger(0); // start_triangulated
  // size = 1 (count) + 4 tris × 4 indices = 17
  w.writeUnsignedInteger(17);
  w.writeUnsignedInteger(4); // count
  // Per tri: (n_idx, p0, p1, p2) — all multiples of 3
  const tris = [
    [0, 0, 1, 2], // normal 0, points 0,1,2
    [1, 0, 2, 3],
    [2, 0, 3, 1],
    [3, 1, 3, 2],
  ];
  for (const t of tris) for (const idx of t) w.writeUnsignedInteger(idx * 3);
  w.writeUnsignedInteger(0); // num_tex_coord_idx
  w.writeBoolean(false); // has_vertex_colors
  w.writeUnsignedInteger(0); // n_texture_coords
  return w.toBytes();
}

/**
 * Run a smoke test of the per-entity decoder against the synthetic stream.
 * Returns a human-readable pass/fail string.
 */
export function __verifySelf(): string {
  const synthetic = __buildSyntheticTessellation3D();
  const warnings: string[] = [];
  const meshes = parseTessellationSection(synthetic, warnings, 'Synth');
  if (meshes.length !== 1) {
    return `FAIL: expected 1 mesh, got ${meshes.length}; warnings=[${warnings.join(' / ')}]`;
  }
  const m = meshes[0];
  if (m.positions.length !== 12) {
    return `FAIL: expected 12 position floats, got ${m.positions.length}`;
  }
  if (m.faces.length !== 12) {
    return `FAIL: expected 12 face indices, got ${m.faces.length}`;
  }
  // Spot-check first vertex.
  if (Math.abs(m.positions[0] - 1) > 1e-9 || Math.abs(m.positions[1] - 1) > 1e-9 || Math.abs(m.positions[2] - 1) > 1e-9) {
    return `FAIL: positions[0..2] = [${m.positions[0]}, ${m.positions[1]}, ${m.positions[2]}], expected [1,1,1]`;
  }
  // Verify first triangle's indices.
  if (m.faces[0] !== 0 || m.faces[1] !== 1 || m.faces[2] !== 2) {
    return `FAIL: faces[0..2] = [${m.faces[0]}, ${m.faces[1]}, ${m.faces[2]}], expected [0,1,2]`;
  }
  return `OK: 1 mesh, ${m.positions.length / 3} vertices, ${m.faces.length / 3} triangles, ${warnings.length} warnings`;
}

/**
 * Run a smoke test of the OneNormal-variant face tessellation path.
 * Verifies that PRC_FACETESSDATA_TriangleOneNormal (4 indices/tri) is
 * decoded into 4 triangles with the expected vertex layout.
 */
export function __verifySelfOneNormal(): string {
  const synthetic = __buildSyntheticTessellation3D_OneNormal();
  const warnings: string[] = [];
  const meshes = parseTessellationSection(synthetic, warnings, 'SynthOneNormal');
  if (meshes.length !== 1) {
    return `FAIL: expected 1 mesh, got ${meshes.length}; warnings=[${warnings.join(' / ')}]`;
  }
  const m = meshes[0];
  if (m.faces.length !== 12) {
    return `FAIL(OneNormal): expected 12 face indices, got ${m.faces.length}`;
  }
  // First triangle: (0, 1, 2)
  if (m.faces[0] !== 0 || m.faces[1] !== 1 || m.faces[2] !== 2) {
    return `FAIL(OneNormal): faces[0..2] = [${m.faces[0]}, ${m.faces[1]}, ${m.faces[2]}], expected [0,1,2]`;
  }
  return `OK(OneNormal): 1 mesh, ${m.positions.length / 3} vertices, ${m.faces.length / 3} triangles`;
}

// ---------------------------------------------------------------------------
//  Bit writer (only used for self-test synthesis; mirror of §10.3 WriteBits)
// ---------------------------------------------------------------------------

class PRCBitWriter {
  private bytes: number[] = [];
  private current = 0; // accumulator
  private filled = 0; // bits in `current`, MSB-first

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

  writeUnsignedInteger(value: number): void {
    let v = value >>> 0;
    while (v !== 0) {
      this.writeBits(1, 1);
      this.writeBits(v & 0xff, 8);
      v = v >>> 8;
    }
    this.writeBits(0, 1);
  }

  /**
   * Encode a double per §10.18 WriteDouble such that the matching reader
   * (readPrcDouble) recovers the exact value. We use the simplest legal
   * variant of the byte-stream encoding (always-literal, no back-refs and
   * no trim-and-save) so the writer is straightforward — the reader handles
   * back-refs and trim/save terminators too, but emitting them is optional.
   *
   * Lookup logic per §10.18: bsearch by exponent, then walk forward through
   * VT_double entries looking for an exact value match; if none, use the
   * VT_exponent entry for that exponent.
   */
  writeDoubleRaw8Bytes(v: number): void {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setFloat64(0, v, false);
    const upper = dv.getUint32(0, false);
    const lower = dv.getUint32(4, false);
    const sign = (upper >>> 31) & 1;
    const exp = (upper >>> 20) & 0x7ff;
    const mantTopNibble = (upper >>> 16) & 0xf;
    const isZero = (upper === 0 && lower === 0) || (upper === 0x80000000 && lower === 0);

    // Find the table entry. Linear scan is fine for the writer; this isn't
    // performance-critical (synthetic test only).
    let entryIdx = -1;
    if (isZero) {
      // Always use the VT_double entry with value 0.0 (entry 0).
      entryIdx = 0;
    } else {
      // 1. Walk to the first entry whose stored exponent matches `exp`.
      // 2. Among entries with this exponent, prefer a VT_double whose stored
      //    value equals fabs(v) (exact match for special doubles like 1.0).
      const absV = Math.abs(v);
      for (let i = 0; i < ACOFDOE_RAW.length; i++) {
        const [type, , , entryUpper, entryLower] = ACOFDOE_RAW[i];
        const entryExp = (entryUpper >>> 20) & 0x7ff;
        if (entryExp !== exp) continue;
        if (type === 0 /* VT_double */) {
          // Exact value match
          const ebuf = new ArrayBuffer(8);
          const edv = new DataView(ebuf);
          edv.setUint32(0, entryUpper >>> 0, false);
          edv.setUint32(4, entryLower >>> 0, false);
          if (edv.getFloat64(0, false) === absV) {
            entryIdx = i;
            break;
          }
        } else {
          // VT_exponent — fall back to this if no VT_double exact match found
          if (entryIdx < 0) entryIdx = i;
          // Don't break: keep scanning for VT_double exact match within same exp.
        }
      }
      if (entryIdx < 0) {
        throw new Error(`PRC writer: no acofdoe entry for exponent 0x${exp.toString(16)}`);
      }
    }

    const [eType, eNbits, eBits] = ACOFDOE_RAW[entryIdx];

    // Emit prefix bits MSB-first.
    for (let i = eNbits - 1; i >= 0; i--) {
      this.writeBits((eBits >>> i) & 1, 1);
    }

    // ±0: no further bits.
    if (isZero) return;

    // Sign bit
    this.writeBits(sign, 1);

    // VT_double: done.
    if (eType === 0) return;

    // Mantissa zero check: full 52-bit mantissa = upper[19:0] || lower
    const mantHigh20 = upper & 0x000FFFFF;
    const mantissaIsZero = mantHigh20 === 0 && lower === 0;
    if (mantissaIsZero) {
      this.writeBits(0, 1);
      return;
    }

    this.writeBits(1, 1);
    // 4-bit nibble = mantissa[51:48]
    this.writeBits(mantTopNibble, 4);
    // Byte stream for mantissa bytes 2..7 (file order). Always-literal variant.
    for (let i = 2; i < 8; i++) {
      this.writeBits(1, 1);              // literal flag
      this.writeBits(dv.getUint8(i), 8); // byte value
    }
  }

  toBytes(): Uint8Array {
    if (this.filled > 0) {
      // Pad with zeros (§7.1).
      this.writeBits(0, 8 - this.filled);
    }
    return new Uint8Array(this.bytes);
  }
}

// ---------------------------------------------------------------------------
//  Quick sanity self-tests for the inflater and bit reader
// ---------------------------------------------------------------------------

/**
 * Verify the bit reader on a known pattern. Used by the harness.
 */
export function __verifyBitReader(): string {
  // Pattern: 0b10101100 0b11110000 (two bytes). Reading 3 bits: 101=5.
  // Reading next 5 bits: 01100=12. Reading next 4: 1111=15. Reading 4: 0000=0.
  const r = new PRCBitReader(new Uint8Array([0xac, 0xf0]));
  const a = r.readBits(3);
  const b = r.readBits(5);
  const c = r.readBits(4);
  const d = r.readBits(4);
  if (a !== 5 || b !== 12 || c !== 15 || d !== 0) {
    return `FAIL: bit reader returned [${a}, ${b}, ${c}, ${d}], expected [5, 12, 15, 0]`;
  }

  // Round-trip an UnsignedInteger via the writer.
  const w = new PRCBitWriter();
  w.writeUnsignedInteger(0);
  w.writeUnsignedInteger(1);
  w.writeUnsignedInteger(255);
  w.writeUnsignedInteger(256);
  w.writeUnsignedInteger(0x12345678);
  const r2 = new PRCBitReader(w.toBytes());
  const v0 = r2.readUnsignedInteger();
  const v1 = r2.readUnsignedInteger();
  const v2 = r2.readUnsignedInteger();
  const v3 = r2.readUnsignedInteger();
  const v4 = r2.readUnsignedInteger();
  if (v0 !== 0 || v1 !== 1 || v2 !== 255 || v3 !== 256 || v4 !== 0x12345678) {
    return `FAIL: UnsignedInteger round-trip [${v0}, ${v1}, ${v2}, ${v3}, ${v4.toString(16)}]`;
  }
  return 'OK: bit reader + UnsignedInteger round-trip';
}

/** Exposed for the verification harness. */
export const __inflateRaw = inflateRaw;
export const __inflateZlib = inflateZlib;

/**
 * Verify the inflater on a fixed deflate-stored block.
 */
export function __verifyInflate(): string {
  // Stored block: BFINAL=1, BTYPE=00, then LEN, NLEN, then data.
  // BFINAL+BTYPE = bits "100" (LSB first) = 1 then 00 -> 0b001 = byte 0x01.
  const data = new TextEncoder().encode('Hello PRC');
  const len = data.length;
  const nlen = (~len) & 0xffff;
  const stream = new Uint8Array(1 + 4 + len);
  stream[0] = 0x01; // BFINAL=1, BTYPE=00 (stored)
  stream[1] = len & 0xff;
  stream[2] = (len >>> 8) & 0xff;
  stream[3] = nlen & 0xff;
  stream[4] = (nlen >>> 8) & 0xff;
  stream.set(data, 5);
  const out = inflateRaw(stream);
  const decoded = new TextDecoder('utf-8').decode(out);
  if (decoded !== 'Hello PRC') {
    return `FAIL: inflate stored block, got "${decoded}"`;
  }
  return 'OK: stored deflate block';
}

// ---------------------------------------------------------------------------
//  ID-uniqueness validator (§5.3.3) — confirms no two referenceable entities
//  in a FileStructure share an `unique_id`.
// ---------------------------------------------------------------------------

/**
 * Walk a decoded FileStructureTree and check that each PartDefinition /
 * ProductOccurrence has a unique id within its FileStructure. Returns a
 * list of duplicate-id warnings (empty if all ids are unique).
 *
 * Note: our current readers don't capture the per-entity unique_id field
 * (it's read past in `skipContentPRCRefBase`). To enable a full check, the
 * readers would need to be extended to record the id. For now we rely on
 * the next_available_index sanity check in `parseFileHeader`.
 */
export function validateIdUniqueness(decoded: DecodedPRCFile): string[] {
  const warnings: string[] = [];
  // The FileHeader's next_available_index is already validated < 1024 per
  // FileStructure during parseFileHeader. A deeper check would require
  // capturing per-entity unique_id during the per-entity reader pass.
  if (decoded.trees.length === 0) {
    warnings.push('validateIdUniqueness: no tree section parsed; cannot verify per-entity ids');
    return warnings;
  }
  // Best-effort sanity: confirm child_occurrence indices in each PO are
  // within range of the PO array.
  for (let fsIdx = 0; fsIdx < decoded.trees.length; fsIdx++) {
    const tree = decoded.trees[fsIdx];
    for (let i = 0; i < tree.productOccurrences.length; i++) {
      const po = tree.productOccurrences[i];
      for (const child of po.childOccurrences) {
        if (child >= tree.productOccurrences.length) {
          warnings.push(`FS[${fsIdx}] PO[${i}]: child_occurrence ${child} out of range`);
        }
      }
    }
  }
  return warnings;
}

/**
 * Lightweight fuzz harness — generates `iterations` random byte buffers
 * and feeds them to `decodePRC`, returning a count of crashes vs clean
 * errors. The decoder must NEVER throw uncaught; all errors must surface
 * via the `warnings[]` array.
 */
export function __fuzzDecode(iterations: number = 100, maxLen: number = 4096): { crashes: number; cleanErrors: number; produced: number } {
  let crashes = 0;
  let cleanErrors = 0;
  let produced = 0;
  const rng = (max: number) => Math.floor(Math.random() * max);
  for (let i = 0; i < iterations; i++) {
    const len = rng(maxLen);
    const bytes = new Uint8Array(len);
    for (let j = 0; j < len; j++) bytes[j] = rng(256);
    // Inject 'PRC' magic in 50% of cases.
    if ((i & 1) === 0 && len >= 3) {
      bytes[0] = 0x50; bytes[1] = 0x52; bytes[2] = 0x43;
    }
    try {
      const out = decodePRC(bytes);
      if (out.warnings.length > 0) cleanErrors++;
      else produced++;
    } catch {
      crashes++;
    }
  }
  return { crashes, cleanErrors, produced };
}
