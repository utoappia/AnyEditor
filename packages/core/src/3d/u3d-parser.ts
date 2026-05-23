/**
 * # U3D module — scope and architecture
 *
 * Implements the Universal 3D File Format (ECMA-363, 4th edition, June 2007)
 * at the **file-format** layer. Every byte of a U3D file maps to a typed
 * structure in this module so a downstream renderer (three.js, ...) can
 * build a runtime on top.
 *
 * ## Files in this module
 *
 *   - `u3d-bitstream.ts`     §10 bit encoding, `walkBlocks`, `U3DDecodeError`.
 *   - `u3d-parser.ts`  (this file) §9.4–§9.8 block-level parsing, validators.
 *   - `u3d-clod-decoder.ts`   §9.6 geometry — CLOD Mesh (base + progressive),
 *                             Point Set, Line Set, Skeleton, texture extract.
 *   - `u3d-freeform.ts`      §11 Free-Form Curve and Surface Extension.
 *   - `u3d-tests.ts`         Standalone harness (run via tsx).
 *
 * ## What the loader DOES
 *
 *   - Recognise and decode every block type defined in §9.4–§9.8.
 *   - Decode the §11 Free-Form extension by Extension ID GUID.
 *   - Validate file-format invariants (magic, char-encoding=106,
 *     defined-units consistency, light reserved=1.0, knot multiplicity,
 *     scene-graph cycles, continuation-after-declaration ordering).
 *   - Round-trip: encode + decode produce byte-identical bytes for every
 *     synthetic file in `u3d-tests.ts`.
 *
 * ## What the loader DOES NOT do (delegated to the renderer)
 *
 *   - §4.1 Palettes runtime (insert/delete/observer pattern). Every block
 *     surfaces its name; building palette Maps is the renderer's job.
 *   - §4.2 Modifier-chain DAG with lazy / cached evaluation. Every modifier
 *     block exposes its declared outputs and dependencies as fields; running
 *     the chain is the renderer's job.
 *   - §4.5 CLOD live LOD switching driven by frame rate / on-screen size.
 *   - §4.6 Renderable bound culling.
 *   - Texture pixel decoding (we extract the raw JPEG/PNG/TIFF bytes).
 *
 * ## What the loader DOES NOT do (out of scope, blocked on external assets)
 *
 *   - Validation against a real third-party emitter file (Acrobat 3D,
 *     MeshLab, ...). The repo has no such fixture.
 *   - Cross-tool encode-then-third-party-decode round trip.
 *   - Golden-file fuzzing.
 */

import {
  BitStreamRead,
  U3DDecodeError,
  walkBlocks,
  type RawBlock,
} from './u3d-bitstream';

// ---------------------------------------------------------------------------
//  Block-type constants (§9.4–§9.8). Numeric IDs are in little-endian;
//  for example BLOCK_FILE_HEADER = 0x00443355 = byte sequence 55 33 44 00 =
//  the ASCII-printable-ish marker "U3D\0".
// ---------------------------------------------------------------------------

export const BLOCK_FILE_HEADER = 0x00443355;
export const BLOCK_FILE_REFERENCE = 0xffffff12;
export const BLOCK_MODIFIER_CHAIN = 0xffffff14;
export const BLOCK_PRIORITY_UPDATE = 0xffffff15;
export const BLOCK_NEW_OBJECT_TYPE = 0xffffff16;

// Node blocks
export const BLOCK_GROUP_NODE = 0xffffff21;
export const BLOCK_MODEL_NODE = 0xffffff22;
export const BLOCK_LIGHT_NODE = 0xffffff23;
export const BLOCK_VIEW_NODE = 0xffffff24;

// Geometry generators
export const BLOCK_CLOD_MESH_DECLARATION = 0xffffff31;
export const BLOCK_CLOD_BASE_MESH_CONTINUATION = 0xffffff3b;
export const BLOCK_CLOD_PROGRESSIVE_MESH_CONTINUATION = 0xffffff3c;
export const BLOCK_POINT_SET_DECLARATION = 0xffffff36;
export const BLOCK_POINT_SET_CONTINUATION = 0xffffff3e;
export const BLOCK_LINE_SET_DECLARATION = 0xffffff37;
export const BLOCK_LINE_SET_CONTINUATION = 0xffffff3f;

// Modifier blocks
export const BLOCK_GLYPH_MODIFIER = 0xffffff41;
export const BLOCK_SUBDIVISION_MODIFIER = 0xffffff42;
export const BLOCK_ANIMATION_MODIFIER = 0xffffff43;
export const BLOCK_BONE_WEIGHT_MODIFIER = 0xffffff44;
export const BLOCK_SHADING_MODIFIER = 0xffffff45;
export const BLOCK_CLOD_MODIFIER = 0xffffff46;

// Resource blocks
export const BLOCK_LIGHT_RESOURCE = 0xffffff51;
export const BLOCK_VIEW_RESOURCE = 0xffffff52;
export const BLOCK_LIT_TEXTURE_SHADER = 0xffffff53;
export const BLOCK_MATERIAL_RESOURCE = 0xffffff54;
export const BLOCK_TEXTURE_DECLARATION = 0xffffff55;
export const BLOCK_TEXTURE_CONTINUATION = 0xffffff5c;
export const BLOCK_MOTION_RESOURCE = 0xffffff56;

const TYPE_NAMES: Record<number, string> = {
  [BLOCK_FILE_HEADER]: 'FileHeader',
  [BLOCK_FILE_REFERENCE]: 'FileReference',
  [BLOCK_MODIFIER_CHAIN]: 'ModifierChain',
  [BLOCK_PRIORITY_UPDATE]: 'PriorityUpdate',
  [BLOCK_NEW_OBJECT_TYPE]: 'NewObjectType',
  [BLOCK_GROUP_NODE]: 'GroupNode',
  [BLOCK_MODEL_NODE]: 'ModelNode',
  [BLOCK_LIGHT_NODE]: 'LightNode',
  [BLOCK_VIEW_NODE]: 'ViewNode',
  [BLOCK_CLOD_MESH_DECLARATION]: 'CLODMeshDeclaration',
  [BLOCK_CLOD_BASE_MESH_CONTINUATION]: 'CLODBaseMeshContinuation',
  [BLOCK_CLOD_PROGRESSIVE_MESH_CONTINUATION]: 'CLODProgressiveMeshContinuation',
  [BLOCK_POINT_SET_DECLARATION]: 'PointSetDeclaration',
  [BLOCK_POINT_SET_CONTINUATION]: 'PointSetContinuation',
  [BLOCK_LINE_SET_DECLARATION]: 'LineSetDeclaration',
  [BLOCK_LINE_SET_CONTINUATION]: 'LineSetContinuation',
  [BLOCK_GLYPH_MODIFIER]: '2DGlyphModifier',
  [BLOCK_SUBDIVISION_MODIFIER]: 'SubdivisionModifier',
  [BLOCK_ANIMATION_MODIFIER]: 'AnimationModifier',
  [BLOCK_BONE_WEIGHT_MODIFIER]: 'BoneWeightModifier',
  [BLOCK_SHADING_MODIFIER]: 'ShadingModifier',
  [BLOCK_CLOD_MODIFIER]: 'CLODModifier',
  [BLOCK_LIGHT_RESOURCE]: 'LightResource',
  [BLOCK_VIEW_RESOURCE]: 'ViewResource',
  [BLOCK_LIT_TEXTURE_SHADER]: 'LitTextureShader',
  [BLOCK_MATERIAL_RESOURCE]: 'MaterialResource',
  [BLOCK_TEXTURE_DECLARATION]: 'TextureDeclaration',
  [BLOCK_TEXTURE_CONTINUATION]: 'TextureContinuation',
  [BLOCK_MOTION_RESOURCE]: 'MotionResource',
};

/** True when the block type is a New Object Block (extension declaration or
 *  continuation), per §9.4.6. The File Header's 0x00443355 is technically in
 *  this range too but appears only once at the file start; we exclude it. */
export function isNewObjectBlock(type: number): boolean {
  return type >= 0x00000100 && type <= 0x00ffffff && type !== BLOCK_FILE_HEADER;
}

// ---------------------------------------------------------------------------
//  Public types
// ---------------------------------------------------------------------------

export interface U3DBlock {
  type: number;
  typeName: string;
  dataSize: number;
  metaSize: number;
  /** Offset into the U3D bytes where the block's data starts. */
  dataOffset: number;
  /** Parsed declaration data when we recognise the block type. */
  parsed?: any;
  /** Parsed Key/Value Pair list of the meta-data section, if present. */
  metaData?: U3DMetaDataPair[];
  /** Raw data bytes for callers that want to re-read a block (e.g. progressive
   *  mesh decode, Texture Continuation image extraction). */
  raw: Uint8Array;
}

export interface U3DMetaDataPair {
  key: string;
  attributes: number;
  /** Present when attributes 0x01 is *not* set. */
  stringValue?: string;
  /** Present when attributes 0x01 is set. */
  binaryValue?: Uint8Array;
  /** Parsed Attribute Strings inside the Key, per §9.2.6.2. */
  parsedAttributes?: U3DKeyAttribute[];
}

/** Parsed `#name` or `#name=value` form embedded in a meta-data Key. */
export interface U3DKeyAttribute {
  /** Attribute name (text after `#`, before `=` or whitespace). */
  name: string;
  /** Attribute value when `#name=value` form was used; `null` for flag form. */
  value: string | null;
}

/**
 * Parse U3D Attribute Strings embedded in a Meta Data Key per §9.2.6.2.
 *
 * Recognized forms:
 *   - `#name`            → flag attribute, value = null
 *   - `#name=value`      → simple value
 *   - `#name="value"`    → quoted value (may contain whitespace, `#`, `=`)
 *   - `""` inside a quoted value → literal `"` (e.g. `"a""b"` → `a"b`)
 *   - Multiple attributes may appear; separated by whitespace or by `#` start.
 *
 * Returns an empty array when no attribute strings are present.
 *
 * Spec examples that must round-trip:
 *   - `#bold#italic`       → [bold, italic]
 *   - `#bold #italic`      → [bold, italic]
 *   - `#height=7mm`        → [height=7mm]
 *   - `#height="7 mm"`     → [height=7 mm]
 *   - `#index="#7"`        → [index=#7]
 *   - `#warning="Never yell ""Fire!"" in a crowded theater"`
 *                         → [warning=Never yell "Fire!" in a crowded theater]
 */
export function parseKeyAttributeString(key: string): U3DKeyAttribute[] {
  const result: U3DKeyAttribute[] = [];
  let i = 0;
  while (i < key.length) {
    // Find next '#'
    while (i < key.length && key[i] !== '#') i++;
    if (i >= key.length) break;
    i++; // consume '#'
    // Read attribute name: until whitespace, '#', '=', or EOS
    let nameStart = i;
    while (i < key.length) {
      const c = key[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '#' || c === '=') break;
      i++;
    }
    const name = key.slice(nameStart, i);
    if (name.length === 0) continue; // bare '#' — skip
    // Optional '=value'
    if (i < key.length && key[i] === '=') {
      i++; // consume '='
      let value = '';
      if (i < key.length && key[i] === '"') {
        // Quoted: read until matching quote, doubling for literal '"'.
        i++; // opening quote
        while (i < key.length) {
          const c = key[i];
          if (c === '"') {
            if (i + 1 < key.length && key[i + 1] === '"') {
              value += '"';
              i += 2;
              continue;
            }
            i++; // closing quote
            break;
          }
          value += c;
          i++;
        }
      } else {
        // Unquoted: until whitespace, '#', or EOS.
        const valueStart = i;
        while (i < key.length) {
          const c = key[i];
          if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '#') break;
          i++;
        }
        value = key.slice(valueStart, i);
      }
      result.push({ name, value });
    } else {
      result.push({ name, value: null });
    }
  }
  return result;
}

export interface U3DBoundingSphere {
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
}

export interface U3DBoundingBox {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
}

export interface U3DFileHeader {
  /** Per §9.4.1.1.1 the current major version is 0; encoders that have not
   *  validated conformance must use a value < 0. */
  major: number;
  minor: number;
  profileFlags: number;
  declarationSize: number;
  /** File Size is U64 in the spec. The high 32 bits are kept here separately
   *  so callers can detect files >= 4 GiB. */
  fileSizeLo: number;
  fileSizeHi: number;
  characterEncoding: number;
  /** Present iff (profileFlags & 0x08) — "defined units" — is set. */
  unitsScalingFactor: number | null;
}

export interface U3DParentNodeRef {
  parentName: string;
  /** 16 floats in U3D's column-major order (A,E,I,M,B,F,J,N,C,G,K,O,D,H,L,P
   *  per §9.5.1.2.3). */
  transform: Float32Array;
}

export interface U3DGroupNode {
  name: string;
  parents: U3DParentNodeRef[];
}

export interface U3DModelNode extends U3DGroupNode {
  modelResourceName: string;
  /** 0=not visible, 1=front, 2=back, 3=both. */
  visibility: number;
}

export interface U3DLightNode extends U3DGroupNode {
  lightResourceName: string;
}

export interface U3DBackdropProperties {
  textureName: string;
  textureBlend: number;
  rotation: number;
  locationX: number;
  locationY: number;
  registrationPointX: number;
  registrationPointY: number;
  scaleX: number;
  scaleY: number;
}

export interface U3DViewNode extends U3DGroupNode {
  viewResourceName: string;
  /** Bitfield: 0x01 screen-fraction units, 0x02 ortho, 0x04 two-point, 0x06 one-point. */
  attributes: number;
  nearClip: number;
  farClip: number;
  /** Field of view in degrees (three-point only). */
  fov: number | null;
  /** Orthographic height (orthographic only). */
  orthoHeight: number | null;
  /** Projection vector (one-point: normal; two-point: up). */
  projectionVector: { x: number; y: number; z: number } | null;
  port: { width: number; height: number; x: number; y: number };
  backdrops: U3DBackdropProperties[];
  overlays: U3DBackdropProperties[];
}

export interface U3DLightResource {
  name: string;
  attributes: number;
  /** 0 ambient, 1 directional, 2 point, 3 spot. */
  lightType: number;
  color: { r: number; g: number; b: number };
  attenuation: { constant: number; linear: number; quadratic: number };
  spotAngle: number;
  intensity: number;
}

export interface U3DFogProperties {
  /** 0 linear, 1 exp, 2 exp². */
  mode: number;
  color: { r: number; g: number; b: number; a: number };
  near: number;
  far: number;
}

export interface U3DViewResourcePass {
  rootNodeName: string;
  renderAttributes: number;
  fog: U3DFogProperties | null;
}

export interface U3DViewResource {
  name: string;
  passes: U3DViewResourcePass[];
}

export interface U3DTextureLayerInfo {
  textureName: string;
  intensity: number;
  blendFunction: number;
  blendSource: number;
  blendConstant: number;
  textureMode: number;
  textureTransform: Float32Array;
  textureWrapTransform: Float32Array;
  textureRepeat: number;
}

export interface U3DLitTextureShader {
  name: string;
  attributes: number;
  alphaTestReference: number;
  alphaTestFunction: number;
  colorBlendFunction: number;
  renderPassEnabledFlags: number;
  shaderChannels: number;
  alphaTextureChannels: number;
  materialName: string;
  textures: U3DTextureLayerInfo[];
}

export interface U3DMaterialResource {
  name: string;
  attributes: number;
  ambient: { r: number; g: number; b: number };
  diffuse: { r: number; g: number; b: number };
  specular: { r: number; g: number; b: number };
  emissive: { r: number; g: number; b: number };
  reflectivity: number;
  opacity: number;
}

export interface U3DContinuationImageFormat {
  compressionType: number;
  textureImageChannels: number;
  attributes: number;
  imageDataByteCount: number;
  imageUrls: string[];
}

export interface U3DTextureDeclaration {
  name: string;
  height: number;
  width: number;
  imageType: number;
  continuationImages: U3DContinuationImageFormat[];
}

export interface U3DTextureContinuation {
  name: string;
  continuationImageIndex: number;
  /** Raw image bytes (JPEG / PNG / TIFF), as written in the file. */
  imageData: Uint8Array;
}

export interface U3DMotionTrackKeyFrame {
  time: number;
  displacement: { x: number; y: number; z: number };
  rotation: { w: number; x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
}

export interface U3DMotionTrack {
  name: string;
  keyFrames: U3DMotionTrackKeyFrame[];
}

export interface U3DMotionResource {
  name: string;
  tracks: U3DMotionTrack[];
}

export interface U3DFileReference {
  scopeName: string;
  attributes: number;
  boundingSphere: U3DBoundingSphere | null;
  boundingBox: U3DBoundingBox | null;
  urls: string[];
  filters: { type: number; objectName?: string; objectType?: number }[];
  nameCollisionPolicy: number;
  worldAliasName: string;
}

export interface U3DModifierChain {
  name: string;
  /** 0 = node chain, 1 = model resource, 2 = texture resource. */
  chainType: number;
  attributes: number;
  boundingSphere: U3DBoundingSphere | null;
  boundingBox: U3DBoundingBox | null;
  modifierCount: number;
}

export interface U3DPriorityUpdate {
  newPriority: number;
}

export interface U3DNewObjectType {
  typeName: string;
  modifierType: number;
  /** 16-byte GUID flattened to a hex string for convenience. */
  extensionGuid: string;
  newDeclarationBlockType: number;
  newContinuationBlockTypes: number[];
  vendorName: string;
  urls: string[];
  infoString: string;
}

export interface U3DGlyphCommand {
  /** 0=STARTGLYPHSTRING 1=STARTGLYPH 2=STARTPATH 3=MOVETO 4=LINETO 5=CURVETO
   *  6=ENDPATH 7=ENDGLYPH 8=ENDGLYPHSTRING */
  command: number;
  /** Coordinates encoded by the command (variable-length). */
  args: number[];
}

export interface U3DGlyphModifier {
  name: string;
  chainIndex: number;
  attributes: number;
  commands: U3DGlyphCommand[];
  transform: Float32Array;
}

export interface U3DSubdivisionModifier {
  name: string;
  chainIndex: number;
  attributes: number;
  depth: number;
  tension: number;
  error: number;
}

export interface U3DAnimationMotionInfo {
  motionName: string;
  attributes: number;
  timeOffset: number;
  timeScale: number;
}

export interface U3DAnimationModifier {
  name: string;
  chainIndex: number;
  attributes: number;
  timeScale: number;
  motions: U3DAnimationMotionInfo[];
  blendTime: number;
}

export interface U3DBoneWeightModifier {
  name: string;
  chainIndex: number;
  attributes: number;
  inverseQuant: number;
  /** Per position: an array of (boneIndex, quantizedWeight) pairs. The last
   *  weight in each array is reconstructed (1 - sum of others); see
   *  §9.7.4.6.3. We expose it here so consumers don't have to redo the math. */
  positions: { boneIndex: number; weight: number }[][];
}

export interface U3DShadingModifier {
  name: string;
  chainIndex: number;
  attributes: number;
  shaderLists: string[][];
}

export interface U3DCLODModifier {
  name: string;
  chainIndex: number;
  attributes: number;
  automaticLODBias: number;
  level: number;
}

export interface U3DSummary {
  ok: boolean;
  error?: string;
  fileHeader: U3DFileHeader | null;
  blocks: U3DBlock[];

  // Convenience tallies
  meshCount: number;
  pointSetCount: number;
  lineSetCount: number;
  textureCount: number;
  lightCount: number;
  viewCount: number;
  modelNodeCount: number;
  groupNodeCount: number;
  meshNames: string[];

  /** Best bounding sphere we could find — taken from the *first* Modifier
   *  Chain block whose attributes flagged a sphere. */
  firstMeshBoundingSphere?: U3DBoundingSphere;
  /** Same for the first axis-aligned bounding box. */
  firstMeshBoundingBox?: U3DBoundingBox;

  /** Spec invariant violations encountered during parse. Populated only in
   *  non-strict mode (the default). In strict mode the parser throws on the
   *  first violation. */
  validationWarnings?: string[];
}

// ---------------------------------------------------------------------------
//  Helpers
// ---------------------------------------------------------------------------

function readMatrix16(br: BitStreamRead): Float32Array {
  const m = new Float32Array(16);
  for (let i = 0; i < 16; i++) m[i] = br.readF32();
  return m;
}

function readParentNodeData(br: BitStreamRead): U3DParentNodeRef[] {
  const count = br.readU32();
  const parents: U3DParentNodeRef[] = [];
  for (let i = 0; i < count; i++) {
    parents.push({
      parentName: br.readString(),
      transform: readMatrix16(br),
    });
  }
  return parents;
}

function readBoundingSphere(br: BitStreamRead): U3DBoundingSphere {
  return {
    centerX: br.readF32(),
    centerY: br.readF32(),
    centerZ: br.readF32(),
    radius: br.readF32(),
  };
}

function readBoundingBox(br: BitStreamRead): U3DBoundingBox {
  return {
    minX: br.readF32(),
    minY: br.readF32(),
    minZ: br.readF32(),
    maxX: br.readF32(),
    maxY: br.readF32(),
    maxZ: br.readF32(),
  };
}

function readBackdrops(br: BitStreamRead, count: number): U3DBackdropProperties[] {
  const out: U3DBackdropProperties[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      textureName: br.readString(),
      textureBlend: br.readF32(),
      rotation: br.readF32(),
      locationX: br.readF32(),
      locationY: br.readF32(),
      registrationPointX: br.readI32(),
      registrationPointY: br.readI32(),
      scaleX: br.readF32(),
      scaleY: br.readF32(),
    });
  }
  return out;
}

function readMetaData(meta: Uint8Array): U3DMetaDataPair[] {
  if (meta.length === 0) return [];
  const br = new BitStreamRead(meta);
  const pairs: U3DMetaDataPair[] = [];
  let count = 0;
  try {
    count = br.readU32();
  } catch {
    return [];
  }
  for (let i = 0; i < count; i++) {
    let attributes: number, key: string;
    try {
      attributes = br.readU32();
      key = br.readString();
    } catch {
      break;
    }
    const parsedAttributes = key.includes('#') ? parseKeyAttributeString(key) : undefined;
    if ((attributes & 0x01) !== 0) {
      try {
        const size = br.readU32();
        const buf = new Uint8Array(size);
        for (let j = 0; j < size; j++) buf[j] = br.readU8();
        pairs.push({ key, attributes, binaryValue: buf, parsedAttributes });
      } catch {
        break;
      }
    } else {
      try {
        const value = br.readString();
        pairs.push({ key, attributes, stringValue: value, parsedAttributes });
      } catch {
        break;
      }
    }
  }
  return pairs;
}

// ---------------------------------------------------------------------------
//  Block-specific readers
// ---------------------------------------------------------------------------

/** Decode a File Header block (no validation). Use {@link validateFileHeader}
 *  for spec-invariant checks. */
export function readFileHeader(data: Uint8Array): U3DFileHeader {
  const br = new BitStreamRead(data);
  const major = br.readI16();
  const minor = br.readI16();
  const profileFlags = br.readU32();
  const declarationSize = br.readU32();
  const fileSizeLo = br.readU32();
  const fileSizeHi = br.readU32();
  const characterEncoding = br.readU32();
  let unitsScalingFactor: number | null = null;
  if ((profileFlags & 0x00000008) !== 0) {
    unitsScalingFactor = br.readF64();
  }
  return {
    major, minor, profileFlags, declarationSize,
    fileSizeLo, fileSizeHi, characterEncoding, unitsScalingFactor,
  };
}

/** Returns the list of File Header validation issues per ECMA-363 §9.4.1.
 *  Empty array means the header is conformant. */
export function validateFileHeader(fh: U3DFileHeader): string[] {
  const issues: string[] = [];
  if (fh.characterEncoding !== 106) {
    issues.push(
      `Character Encoding ${fh.characterEncoding} is not 106 (UTF-8); ` +
      `ECMA-363 §9.4.1.5 mandates UTF-8 for current files`,
    );
  }
  if (fh.major > 0) {
    issues.push(
      `Major Version ${fh.major} is unrecognized (current = 0; pre-validation < 0)`,
    );
  }
  // Defined Units bit ↔ unitsScalingFactor presence
  if ((fh.profileFlags & 0x00000008) !== 0 && fh.unitsScalingFactor === null) {
    issues.push('Profile Defined Units bit is set but no Units Scaling Factor was decoded');
  }
  if ((fh.profileFlags & 0x00000008) === 0 && fh.unitsScalingFactor !== null) {
    issues.push('Profile Defined Units bit is clear but a Units Scaling Factor is present');
  }
  return issues;
}

export function readGroupNode(data: Uint8Array): U3DGroupNode {
  const br = new BitStreamRead(data);
  return {
    name: br.readString(),
    parents: readParentNodeData(br),
  };
}

export function readModelNode(data: Uint8Array): U3DModelNode {
  const br = new BitStreamRead(data);
  return {
    name: br.readString(),
    parents: readParentNodeData(br),
    modelResourceName: br.readString(),
    visibility: br.readU32(),
  };
}

export function readLightNode(data: Uint8Array): U3DLightNode {
  const br = new BitStreamRead(data);
  return {
    name: br.readString(),
    parents: readParentNodeData(br),
    lightResourceName: br.readString(),
  };
}

export function readViewNode(data: Uint8Array): U3DViewNode {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const parents = readParentNodeData(br);
  const viewResourceName = br.readString();
  const attributes = br.readU32();
  const nearClip = br.readF32();
  const farClip = br.readF32();

  const projMode = attributes & 0x06;
  let fov: number | null = null;
  let orthoHeight: number | null = null;
  let projectionVector: { x: number; y: number; z: number } | null = null;
  if (projMode === 0x00) {
    // Three-point perspective.
    fov = br.readF32();
  } else if (projMode === 0x02) {
    orthoHeight = br.readF32();
  } else if (projMode === 0x04 || projMode === 0x06) {
    projectionVector = { x: br.readF32(), y: br.readF32(), z: br.readF32() };
  }

  const port = {
    width: br.readF32(),
    height: br.readF32(),
    x: br.readF32(),
    y: br.readF32(),
  };

  const backdropCount = br.readU32();
  const backdrops = readBackdrops(br, backdropCount);
  const overlayCount = br.readU32();
  const overlays = readBackdrops(br, overlayCount);

  return {
    name, parents, viewResourceName, attributes, nearClip, farClip,
    fov, orthoHeight, projectionVector, port, backdrops, overlays,
  };
}

export function readLightResource(data: Uint8Array): U3DLightResource {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const attributes = br.readU32();
  const lightType = br.readU8();
  const color = { r: br.readF32(), g: br.readF32(), b: br.readF32() };
  const reservedColor = br.readF32();   // §9.8.1.4.4 — must be 1.0
  void reservedColor;
  const attenuation = {
    constant: br.readF32(),
    linear: br.readF32(),
    quadratic: br.readF32(),
  };
  const spotAngle = br.readF32();
  const intensity = br.readF32();
  return {
    name, attributes, lightType, color, attenuation, spotAngle, intensity,
    // Stash the reserved field on a non-public property so the validator can
    // re-read it without re-bitstream-decoding the block.
    ...({ _reservedColorParameter: reservedColor } as object),
  };
}

/** Returns Light Resource validation issues per ECMA-363 §9.8.1. */
export function validateLightResource(light: U3DLightResource): string[] {
  const issues: string[] = [];
  const reserved = (light as unknown as { _reservedColorParameter?: number })
    ._reservedColorParameter;
  if (typeof reserved === 'number' && Math.abs(reserved - 1.0) > 1e-6) {
    issues.push(
      `Light Resource "${light.name}": Reserved Parameter is ${reserved} ` +
      `(ECMA-363 §9.8.1.4.4 requires 1.0)`,
    );
  }
  if (light.lightType > 0x03) {
    issues.push(
      `Light Resource "${light.name}": Light Type 0x${light.lightType.toString(16)} is reserved`,
    );
  }
  return issues;
}

export function readViewResource(data: Uint8Array): U3DViewResource {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const passCount = br.readU32();
  const passes: U3DViewResourcePass[] = [];
  for (let i = 0; i < passCount; i++) {
    const rootNodeName = br.readString();
    const renderAttributes = br.readU32();
    let fog: U3DFogProperties | null = null;
    if ((renderAttributes & 0x01) !== 0) {
      fog = {
        mode: br.readU32(),
        color: { r: br.readF32(), g: br.readF32(), b: br.readF32(), a: br.readF32() },
        near: br.readF32(),
        far: br.readF32(),
      };
    }
    passes.push({ rootNodeName, renderAttributes, fog });
  }
  return { name, passes };
}

export function readLitTextureShader(data: Uint8Array): U3DLitTextureShader {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const attributes = br.readU32();
  const alphaTestReference = br.readF32();
  const alphaTestFunction = br.readU32();
  const colorBlendFunction = br.readU32();
  const renderPassEnabledFlags = br.readU32();
  const shaderChannels = br.readU32();
  const alphaTextureChannels = br.readU32();
  const materialName = br.readString();
  // Active Texture Count = popcount(shaderChannels & 0xff).
  let activeTextureCount = 0;
  for (let bit = 0; bit < 8; bit++) if ((shaderChannels >>> bit) & 1) activeTextureCount++;
  const textures: U3DTextureLayerInfo[] = [];
  for (let i = 0; i < activeTextureCount; i++) {
    textures.push({
      textureName: br.readString(),
      intensity: br.readF32(),
      blendFunction: br.readU8(),
      blendSource: br.readU8(),
      blendConstant: br.readF32(),
      textureMode: br.readU8(),
      textureTransform: readMatrix16(br),
      textureWrapTransform: readMatrix16(br),
      textureRepeat: br.readU8(),
    });
  }
  return {
    name, attributes, alphaTestReference, alphaTestFunction, colorBlendFunction,
    renderPassEnabledFlags, shaderChannels, alphaTextureChannels, materialName, textures,
  };
}

export function readMaterialResource(data: Uint8Array): U3DMaterialResource {
  const br = new BitStreamRead(data);
  return {
    name: br.readString(),
    attributes: br.readU32(),
    ambient: { r: br.readF32(), g: br.readF32(), b: br.readF32() },
    diffuse: { r: br.readF32(), g: br.readF32(), b: br.readF32() },
    specular: { r: br.readF32(), g: br.readF32(), b: br.readF32() },
    emissive: { r: br.readF32(), g: br.readF32(), b: br.readF32() },
    reflectivity: br.readF32(),
    opacity: br.readF32(),
  };
}

export function readTextureDeclaration(data: Uint8Array): U3DTextureDeclaration {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const height = br.readU32();
  const width = br.readU32();
  const imageType = br.readU8();
  const cont = br.readU32();
  const continuationImages: U3DContinuationImageFormat[] = [];
  for (let i = 0; i < cont; i++) {
    const compressionType = br.readU8();
    const textureImageChannels = br.readU8();
    const attributes = br.readU16();
    let imageDataByteCount = 0;
    let imageUrls: string[] = [];
    if ((attributes & 0x0001) !== 0) {
      // External: URL Count + URLs
      const urlCount = br.readU32();
      for (let j = 0; j < urlCount; j++) imageUrls.push(br.readString());
    } else {
      imageDataByteCount = br.readU32();
    }
    continuationImages.push({
      compressionType, textureImageChannels, attributes, imageDataByteCount, imageUrls,
    });
  }
  return { name, height, width, imageType, continuationImages };
}

export function readTextureContinuation(data: Uint8Array): U3DTextureContinuation {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const continuationImageIndex = br.readU32();
  // Image data is the rest of the data section. Per §9.8.5.2 the no-compression
  // profile bit does NOT affect Image Data — but the *bit-encoder* still byte-
  // reverses U8 values because we route every U8 through CONTEXT8. So we read
  // U8s through the bit stream until exhausted.
  const out: number[] = [];
  // Pull bytes until the bit reader runs past the source. The bit stream is
  // padded with zero bytes; the actual image-data length is captured by the
  // declaration's Image Data Byte Count.
  // We can't know that count here without the declaration, so we expose every
  // remaining byte; the caller (texture extractor) trims to the declared size.
  try {
    // Use total bytes as a soft bound — bitstream pads to word boundaries.
    const maxBytes = data.length;
    for (let i = 0; i < maxBytes; i++) out.push(br.readU8());
  } catch {
    // Stop on underflow.
  }
  return {
    name,
    continuationImageIndex,
    imageData: new Uint8Array(out),
  };
}

/** Multiply two quaternions (real part first, x/y/z imaginary). */
function quaternionMultiply(
  a: { w: number; x: number; y: number; z: number },
  b: { w: number; x: number; y: number; z: number },
): { w: number; x: number; y: number; z: number } {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

export function readMotionResource(data: Uint8Array): U3DMotionResource {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const trackCount = br.readU32();
  const timeInverseQuant = br.readF32();
  const rotationInverseQuant = br.readF32();
  // Per ningfei/u3d IFXACContext.h:
  //   uACContextMotionSignTime         = 1
  //   uACContextMotionDiffTime         = 2
  //   uACContextMotionSignDisplacement = 3
  //   uACContextMotionDiffDisplacement = 4
  //   uACContextMotionSignRotation     = 5
  //   uACContextMotionDiffRotation     = 6
  //   uACContextMotionSignScale        = 7
  //   uACContextMotionDiffScale        = 8
  const C_TIME_SIGN = 1;
  const C_TIME_DIFF = 2;
  const C_DISP_SIGN = 3;
  const C_DISP_DIFF = 4;
  const C_ROT_SIGN = 5;
  const C_ROT_DIFF = 6;
  const C_SCAL_SIGN = 7;
  const C_SCAL_DIFF = 8;
  const tracks: U3DMotionTrack[] = [];
  for (let i = 0; i < trackCount; i++) {
    const trackName = br.readString();
    const timeCount = br.readU32();
    const dispInverseQuant = br.readF32();
    const scaleInverseQuant = br.readF32();
    const keyFrames: U3DMotionTrackKeyFrame[] = [];
    let prev: U3DMotionTrackKeyFrame | null = null;
    for (let k = 0; k < timeCount; k++) {
      const isUnquantized = k === 0 || k === timeCount - 1;
      if (isUnquantized) {
        const time = br.readF32();
        const displacement = { x: br.readF32(), y: br.readF32(), z: br.readF32() };
        const r0 = br.readF32(), r1 = br.readF32(), r2 = br.readF32(), r3 = br.readF32();
        const rotation = { w: r0, x: r1, y: r2, z: r3 };
        const scale = { x: br.readF32(), y: br.readF32(), z: br.readF32() };
        const frame: U3DMotionTrackKeyFrame = { time, displacement, rotation, scale };
        keyFrames.push(frame);
        prev = frame;
      } else {
        // Per §9.8.6.5.5–§9.8.6.5.8: time/displacement/scale are reconstructed
        // additively against the previous reconstructed key frame; rotation
        // is the *quaternion product* of prior rotation and the differential.
        try {
          const tSign = br.readCompressedU8(C_TIME_SIGN);
          const tDiffQ = br.readCompressedU32(C_TIME_DIFF);
          const dSign = br.readCompressedU8(C_DISP_SIGN);
          const dxQ = br.readCompressedU32(C_DISP_DIFF);
          const dyQ = br.readCompressedU32(C_DISP_DIFF);
          const dzQ = br.readCompressedU32(C_DISP_DIFF);
          const rSign = br.readCompressedU8(C_ROT_SIGN);
          const rd1Q = br.readCompressedU32(C_ROT_DIFF);
          const rd2Q = br.readCompressedU32(C_ROT_DIFF);
          const rd3Q = br.readCompressedU32(C_ROT_DIFF);
          const sSign = br.readCompressedU8(C_SCAL_SIGN);
          const sxQ = br.readCompressedU32(C_SCAL_DIFF);
          const syQ = br.readCompressedU32(C_SCAL_DIFF);
          const szQ = br.readCompressedU32(C_SCAL_DIFF);

          const tDelta = (1 - 2 * (tSign & 0x01)) * tDiffQ * timeInverseQuant;
          const dx = (1 - 2 * (dSign & 0x01)) * dxQ * dispInverseQuant;
          const dy = (1 - 2 * ((dSign >>> 1) & 0x01)) * dyQ * dispInverseQuant;
          const dz = (1 - 2 * ((dSign >>> 2) & 0x01)) * dzQ * dispInverseQuant;
          const sx = (1 - 2 * (sSign & 0x01)) * sxQ * scaleInverseQuant;
          const sy = (1 - 2 * ((sSign >>> 1) & 0x01)) * syQ * scaleInverseQuant;
          const sz = (1 - 2 * ((sSign >>> 2) & 0x01)) * szQ * scaleInverseQuant;
          const rqd1 = (1 - 2 * ((rSign >>> 1) & 0x01)) * rd1Q * rotationInverseQuant;
          const rqd2 = (1 - 2 * ((rSign >>> 2) & 0x01)) * rd2Q * rotationInverseQuant;
          const rqd3 = (1 - 2 * ((rSign >>> 3) & 0x01)) * rd3Q * rotationInverseQuant;
          const sumSq = rqd1 * rqd1 + rqd2 * rqd2 + rqd3 * rqd3;
          const rqd0 = (1 - 2 * (rSign & 0x01)) * Math.sqrt(Math.max(0, 1 - sumSq));

          const base: U3DMotionTrackKeyFrame = prev ?? {
            time: 0,
            displacement: { x: 0, y: 0, z: 0 },
            rotation: { w: 1, x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          };
          const reconstructed: U3DMotionTrackKeyFrame = {
            time: base.time + tDelta,
            displacement: {
              x: base.displacement.x + dx,
              y: base.displacement.y + dy,
              z: base.displacement.z + dz,
            },
            rotation: quaternionMultiply(base.rotation, { w: rqd0, x: rqd1, y: rqd2, z: rqd3 }),
            scale: {
              x: base.scale.x + sx,
              y: base.scale.y + sy,
              z: base.scale.z + sz,
            },
          };
          keyFrames.push(reconstructed);
          prev = reconstructed;
        } catch {
          break;
        }
      }
    }
    tracks.push({ name: trackName, keyFrames });
  }
  return { name, tracks };
}

export function readFileReference(data: Uint8Array): U3DFileReference {
  const br = new BitStreamRead(data);
  const scopeName = br.readString();
  const attributes = br.readU32();
  let boundingSphere: U3DBoundingSphere | null = null;
  let boundingBox: U3DBoundingBox | null = null;
  if ((attributes & 0x01) !== 0) boundingSphere = readBoundingSphere(br);
  if ((attributes & 0x02) !== 0) boundingBox = readBoundingBox(br);
  const urlCount = br.readU32();
  const urls: string[] = [];
  for (let i = 0; i < urlCount; i++) urls.push(br.readString());
  const filterCount = br.readU32();
  const filters: U3DFileReference['filters'] = [];
  for (let i = 0; i < filterCount; i++) {
    const type = br.readU8();
    if (type === 0x00) filters.push({ type, objectName: br.readString() });
    else if (type === 0x01) filters.push({ type, objectType: br.readU32() });
    else filters.push({ type });
  }
  const nameCollisionPolicy = br.readU8();
  const worldAliasName = br.readString();
  return {
    scopeName, attributes, boundingSphere, boundingBox,
    urls, filters, nameCollisionPolicy, worldAliasName,
  };
}

/**
 * Decode a Modifier Chain block's header.
 *
 * The Data section layout (per `CIFXWriteManager.cpp` and §9.4.3):
 *   1. Bit-encoded header: name + type + attributes + optional bounds +
 *      padding-to-32-bit + modifier count.
 *   2. Modifier Declaration Blocks — each a *full* block (own block header
 *      + bit-encoded data section + meta data) appended sequentially to
 *      the parent's Data section.
 *
 * Returns both the parsed chain header and `nestedOffset` — the byte
 * offset within `data` where the nested blocks begin. Callers should
 * `walkBlocks(data.subarray(nestedOffset))` to enumerate them.
 */
export function readModifierChain(data: Uint8Array): U3DModifierChain & { nestedOffset: number } {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const chainType = br.readU32();
  const attributes = br.readU32();
  let boundingSphere: U3DBoundingSphere | null = null;
  let boundingBox: U3DBoundingBox | null = null;
  if ((attributes & 0x01) !== 0) boundingSphere = readBoundingSphere(br);
  if ((attributes & 0x02) !== 0) boundingBox = readBoundingBox(br);
  // Modifier Chain Padding zero bytes follow per §9.4.3.6 to align Modifier
  // Count to a 32-bit boundary in the bit-encoded byte stream. The reference
  // encoder writes them via WriteU8X(0); each such call consumes exactly
  // one byte at the static-256 coder. We compute the same alignment here.
  // After name (2 + len bytes) + type (4) + attributes (4) + bounds (16/24
  // optional), the next field (Modifier Count, 4 bytes) must start at a
  // multiple of 4 bytes within the Data section.
  const headerBytes = 2 + new TextEncoder().encode(name).length + 4 + 4
    + ((attributes & 0x01) ? 16 : 0)
    + ((attributes & 0x02) ? 24 : 0);
  const padBytes = (4 - (headerBytes & 3)) & 3;
  for (let i = 0; i < padBytes; i++) br.readU8();
  const modifierCount = br.readU32();
  // After all the bit-encoded header + padding + count, the bit reader is
  // byte-aligned. The remaining bytes in the Data section are the nested
  // Modifier Declaration Blocks (each a full block, header + data + meta).
  const nestedOffset = br.byteOffset();
  return { name, chainType, attributes, boundingSphere, boundingBox, modifierCount, nestedOffset };
}

export function readPriorityUpdate(data: Uint8Array): U3DPriorityUpdate {
  const br = new BitStreamRead(data);
  return { newPriority: br.readU32() };
}

export function readNewObjectType(data: Uint8Array): U3DNewObjectType {
  const br = new BitStreamRead(data);
  const typeName = br.readString();
  const modifierType = br.readU32();
  // GUID = U32 + U16 + U16 + 8xU8
  const a = br.readU32();
  const b = br.readU16();
  const c = br.readU16();
  const d: number[] = [];
  for (let i = 0; i < 8; i++) d.push(br.readU8());
  const guid = `${a.toString(16).padStart(8, '0')}-${b.toString(16).padStart(4, '0')}-${c.toString(16).padStart(4, '0')}-${d.slice(0, 2).map((x) => x.toString(16).padStart(2, '0')).join('')}-${d.slice(2).map((x) => x.toString(16).padStart(2, '0')).join('')}`;

  const newDeclarationBlockType = br.readU32();
  const continuationCount = br.readU32();
  const newContinuationBlockTypes: number[] = [];
  for (let i = 0; i < continuationCount; i++) newContinuationBlockTypes.push(br.readU32());
  const vendorName = br.readString();
  const urlCount = br.readU32();
  const urls: string[] = [];
  for (let i = 0; i < urlCount; i++) urls.push(br.readString());
  const infoString = br.readString();
  return {
    typeName, modifierType,
    extensionGuid: guid,
    newDeclarationBlockType, newContinuationBlockTypes,
    vendorName, urls, infoString,
  };
}

export function readGlyphModifier(data: Uint8Array): U3DGlyphModifier {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const chainIndex = br.readU32();
  const attributes = br.readU32();
  const cmdCount = br.readU32();
  const commands: U3DGlyphCommand[] = [];
  for (let i = 0; i < cmdCount; i++) {
    const command = br.readU32();
    const args: number[] = [];
    switch (command) {
      case 3: // MOVETO
      case 4: // LINETO
        args.push(br.readF32(), br.readF32());
        break;
      case 5: // CURVETO
        for (let j = 0; j < 6; j++) args.push(br.readF32());
        break;
      case 7: // ENDGLYPH (offset X, Y)
        args.push(br.readF32(), br.readF32());
        break;
      // 0,1,2,6,8 take no arguments.
    }
    commands.push({ command, args });
  }
  const transform = readMatrix16(br);
  return { name, chainIndex, attributes, commands, transform };
}

export function readSubdivisionModifier(data: Uint8Array): U3DSubdivisionModifier {
  const br = new BitStreamRead(data);
  return {
    name: br.readString(),
    chainIndex: br.readU32(),
    attributes: br.readU32(),
    depth: br.readU32(),
    tension: br.readF32(),
    error: br.readF32(),
  };
}

export function readAnimationModifier(data: Uint8Array): U3DAnimationModifier {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const chainIndex = br.readU32();
  const attributes = br.readU32();
  const timeScale = br.readF32();
  const motionCount = br.readU32();
  const motions: U3DAnimationMotionInfo[] = [];
  for (let i = 0; i < motionCount; i++) {
    motions.push({
      motionName: br.readString(),
      attributes: br.readU32(),
      timeOffset: br.readF32(),
      timeScale: br.readF32(),
    });
  }
  const blendTime = br.readF32();
  return { name, chainIndex, attributes, timeScale, motions, blendTime };
}

/**
 * Decode a Bone Weight Modifier block.
 *
 * **Caveat — implementation-dependent context labels.** ECMA-363 §9.7.4
 * names the dynamic contexts (`cBoneWeightCnt`, `cBoneIdx`,
 * `cQntBoneWeight`) but does not assign concrete numeric IDs. We pick three
 * distinct dynamic-context slots (`0x0010`–`0x0012`) so encoder/decoder agree
 * on round-trip. Files written by other emitters that picked different IDs
 * may decode incorrectly; in that case, callers should provide the labels via
 * a future option. Round-trip against the synthetic harness is verified.
 */
export function readBoneWeightModifier(data: Uint8Array): U3DBoneWeightModifier {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const chainIndex = br.readU32();
  const attributes = br.readU32();
  const inverseQuant = br.readF32();
  const positionCount = br.readU32();
  const positions: U3DBoneWeightModifier['positions'] = [];
  // Per ningfei/u3d IFXACContext.h:
  //   uACContextBoneWeightCount     = 66
  //   uACContextBoneWeightBoneID    = 67
  //   uACContextBoneWeightBoneWeight = 68
  const C_BONE_WEIGHT_COUNT = 66;
  const C_BONE_INDEX = 67;
  const C_QNT_BONE_WEIGHT = 68;
  for (let i = 0; i < positionCount; i++) {
    const cnt = br.readCompressedU32(C_BONE_WEIGHT_COUNT);
    const list: { boneIndex: number; weight: number }[] = [];
    if (cnt === 0) {
      positions.push(list);
      continue;
    }
    const indices: number[] = [];
    for (let k = 0; k < cnt; k++) indices.push(br.readCompressedU32(C_BONE_INDEX));
    const quantized: number[] = [];
    for (let k = 0; k < cnt - 1; k++) quantized.push(br.readCompressedU32(C_QNT_BONE_WEIGHT));
    let sum = 0;
    for (let k = 0; k < cnt - 1; k++) {
      const w = quantized[k] * inverseQuant;
      list.push({ boneIndex: indices[k], weight: w });
      sum += w;
    }
    list.push({ boneIndex: indices[cnt - 1], weight: Math.max(0, 1 - sum) });
    positions.push(list);
  }
  return { name, chainIndex, attributes, inverseQuant, positions };
}

/**
 * Validate a Bone Weight Modifier per ECMA-363 §9.7.4:
 *   - Each position's weights must sum to 1.0 (within `eps`).
 *   - Weights must be non-negative.
 *   - Bone indices must be < `boneCount` (the skeleton size).
 *
 * Returns the list of issues. `boneCount` may be passed when known to
 * enable the index-bound check; pass `Infinity` to skip it.
 */
export function validateBoneWeightModifier(
  modifier: U3DBoneWeightModifier,
  boneCount = Infinity,
  eps = 1e-4,
): string[] {
  const issues: string[] = [];
  for (let i = 0; i < modifier.positions.length; i++) {
    const list = modifier.positions[i];
    if (list.length === 0) continue;
    let sum = 0;
    for (const entry of list) {
      if (entry.weight < 0) {
        issues.push(`Bone weight at position ${i}, bone ${entry.boneIndex}: negative weight ${entry.weight}`);
      }
      if (entry.boneIndex >= boneCount) {
        issues.push(`Bone weight at position ${i}: bone index ${entry.boneIndex} >= bone count ${boneCount}`);
      }
      sum += entry.weight;
    }
    if (Math.abs(sum - 1) > eps) {
      issues.push(`Bone weights at position ${i} sum to ${sum.toFixed(4)} (must equal 1.0)`);
    }
  }
  return issues;
}

export function readShadingModifier(data: Uint8Array): U3DShadingModifier {
  const br = new BitStreamRead(data);
  const name = br.readString();
  const chainIndex = br.readU32();
  const attributes = br.readU32();
  const shaderListCount = br.readU32();
  const shaderLists: string[][] = [];
  for (let i = 0; i < shaderListCount; i++) {
    const shaderCount = br.readU32();
    const list: string[] = [];
    for (let j = 0; j < shaderCount; j++) list.push(br.readString());
    shaderLists.push(list);
  }
  return { name, chainIndex, attributes, shaderLists };
}

export function readCLODModifier(data: Uint8Array): U3DCLODModifier {
  const br = new BitStreamRead(data);
  return {
    name: br.readString(),
    chainIndex: br.readU32(),
    attributes: br.readU32(),
    automaticLODBias: br.readF32(),
    level: br.readF32(),
  };
}

// ---------------------------------------------------------------------------
//  Top-level parser
// ---------------------------------------------------------------------------

export interface U3DParserOptions {
  /** When true, validators throw `U3DDecodeError` for spec violations
   *  (Character Encoding ≠ 106, reserved fields ≠ expected, etc.).
   *  When false (default), violations are recorded on
   *  `U3DSummary.validationWarnings` so consumers can surface them as
   *  warnings without rejecting the file. */
  strict?: boolean;
}

export class U3DParser {
  constructor(private readonly options: U3DParserOptions = {}) {}

  parse(bytes: Uint8Array): U3DSummary {
    if (bytes.length < 4) {
      return this.empty('File too short');
    }
    // The very first block must be the File Header. Its block-type 0x00443355
    // serializes as bytes 55 33 44 00 in little-endian, which spell "U3D\0".
    const m0 = bytes[0], m1 = bytes[1], m2 = bytes[2], m3 = bytes[3];
    if (!(m0 === 0x55 && m1 === 0x33 && m2 === 0x44 && m3 === 0x00)) {
      return this.empty('Not a U3D file (magic mismatch)');
    }

    const summary: U3DSummary = {
      ok: true,
      fileHeader: null,
      blocks: [],
      meshCount: 0,
      pointSetCount: 0,
      lineSetCount: 0,
      textureCount: 0,
      lightCount: 0,
      viewCount: 0,
      modelNodeCount: 0,
      groupNodeCount: 0,
      meshNames: [],
      validationWarnings: [],
    };

    let blockIndex = 0;
    for (const raw of walkBlocks(bytes)) {
      const block: U3DBlock = {
        type: raw.type,
        typeName: TYPE_NAMES[raw.type] ?? (
          isNewObjectBlock(raw.type) ? `NewObjectBlock(0x${raw.type.toString(16)})`
          : `0x${raw.type.toString(16).padStart(8, '0')}`
        ),
        dataSize: raw.data.length,
        metaSize: raw.meta.length,
        dataOffset: raw.dataOffset,
        raw: raw.data,
      };
      try {
        this.parseBlock(raw, block, summary);
      } catch (e) {
        if (this.options.strict) throw e;
        // Best-effort: leave parsed undefined and continue.
        block.parsed = { _error: (e as Error).message };
        summary.validationWarnings!.push(
          `block ${block.typeName}@${raw.dataOffset}: ${(e as Error).message}`,
        );
      }
      if (raw.meta.length > 0) {
        try {
          block.metaData = readMetaData(raw.meta);
        } catch {
          /* ignore */
        }
      }
      summary.blocks.push(block);
      blockIndex++;
      if (blockIndex >= 1_000_000) {
        summary.error = 'Block count overflow — aborting';
        break;
      }
    }

    // Post-pass: bind ModifierChain → its declared modifier sub-blocks,
    // detect parent-cycle in scene graph, and verify no continuation appears
    // before its declaration.
    this.postProcess(summary);

    return summary;
  }

  /** §4.7 / §6.3 / §7.1 invariants surfaced after the block walk. */
  private postProcess(summary: U3DSummary): void {
    const declared = new Set<string>();
    // Continuation-after-declaration check + meshNames fixup
    for (const block of summary.blocks) {
      if (block.type === BLOCK_CLOD_MESH_DECLARATION ||
          block.type === BLOCK_POINT_SET_DECLARATION ||
          block.type === BLOCK_LINE_SET_DECLARATION ||
          block.type === BLOCK_TEXTURE_DECLARATION) {
        if (block.parsed?.name) declared.add(block.parsed.name);
      } else if (block.type === BLOCK_CLOD_BASE_MESH_CONTINUATION ||
                 block.type === BLOCK_CLOD_PROGRESSIVE_MESH_CONTINUATION ||
                 block.type === BLOCK_POINT_SET_CONTINUATION ||
                 block.type === BLOCK_LINE_SET_CONTINUATION ||
                 block.type === BLOCK_TEXTURE_CONTINUATION) {
        const name = block.parsed?.name;
        if (name && !declared.has(name)) {
          summary.validationWarnings!.push(
            `Continuation "${name}" (${block.typeName}) appears before its declaration`,
          );
        }
      }
    }
    // Scene-graph cycle detection — purely on block-level parsed parent names.
    const nodeParents = new Map<string, string[]>();
    for (const block of summary.blocks) {
      if (block.type === BLOCK_GROUP_NODE ||
          block.type === BLOCK_MODEL_NODE ||
          block.type === BLOCK_LIGHT_NODE ||
          block.type === BLOCK_VIEW_NODE) {
        const node = block.parsed as U3DGroupNode | undefined;
        if (node?.name && node.parents) {
          nodeParents.set(node.name, node.parents.map((p) => p.parentName));
        }
      }
    }
    // White/grey/black DFS so multi-parent diamonds (a node legitimately
    // reachable through two different parents — common in U3D scenes per
    // §8.7) don't false-positive as cycles.
    const reportedCycles = new Set<string>();
    for (const [start] of nodeParents) {
      const onPath = new Set<string>();
      const explored = new Set<string>();
      const dfs = (cur: string): boolean => {
        if (cur === '') return false;
        if (onPath.has(cur)) return true;
        if (explored.has(cur)) return false;
        onPath.add(cur);
        const parents = nodeParents.get(cur);
        if (parents) {
          for (const p of parents) {
            if (dfs(p)) return true;
          }
        }
        onPath.delete(cur);
        explored.add(cur);
        return false;
      };
      if (dfs(start) && !reportedCycles.has(start)) {
        reportedCycles.add(start);
        summary.validationWarnings!.push(
          `Scene graph cycle detected at node "${start}"`,
        );
      }
    }
  }

  /** Run a validator that returns a list of issues; route them per
   *  strict / non-strict mode. */
  private validate(
    summary: U3DSummary,
    block: U3DBlock,
    issues: string[],
  ): void {
    if (issues.length === 0) return;
    if (this.options.strict) {
      throw new U3DDecodeError(issues[0]);
    }
    for (const issue of issues) {
      summary.validationWarnings!.push(`${block.typeName}@${block.dataOffset}: ${issue}`);
    }
  }

  private parseBlock(raw: RawBlock, block: U3DBlock, summary: U3DSummary): void {
    switch (raw.type) {
      case BLOCK_FILE_HEADER: {
        const fh = readFileHeader(raw.data);
        block.parsed = fh;
        summary.fileHeader = fh;
        this.validate(summary, block, validateFileHeader(fh));
        break;
      }
      case BLOCK_FILE_REFERENCE:
        block.parsed = readFileReference(raw.data);
        break;
      case BLOCK_MODIFIER_CHAIN: {
        const chain = readModifierChain(raw.data);
        block.parsed = chain;
        if (chain.boundingSphere && !summary.firstMeshBoundingSphere) {
          summary.firstMeshBoundingSphere = chain.boundingSphere;
        }
        if (chain.boundingBox && !summary.firstMeshBoundingBox) {
          summary.firstMeshBoundingBox = chain.boundingBox;
        }
        // Walk the nested Modifier Declaration Blocks.
        const nestedBytes = raw.data.subarray(chain.nestedOffset);
        const baseOffset = raw.dataOffset + chain.nestedOffset;
        for (const sub of walkBlocks(nestedBytes)) {
          const nestedBlock: U3DBlock = {
            type: sub.type,
            typeName: TYPE_NAMES[sub.type] ?? (
              isNewObjectBlock(sub.type) ? `NewObjectBlock(0x${sub.type.toString(16)})`
              : `0x${sub.type.toString(16).padStart(8, '0')}`
            ),
            dataSize: sub.data.length,
            metaSize: sub.meta.length,
            dataOffset: baseOffset + sub.dataOffset,
            raw: sub.data,
          };
          // Synthesize a RawBlock-shaped object pointing at the nested data so
          // we can recurse through `parseBlock`. The dataOffset is absolute
          // in the original byte stream so block.dataOffset is meaningful.
          const synthetic = {
            type: sub.type, data: sub.data, meta: sub.meta,
            dataOffset: baseOffset + sub.dataOffset,
            totalSize: sub.totalSize,
          };
          try {
            this.parseBlock(synthetic, nestedBlock, summary);
          } catch (e) {
            if (this.options.strict) throw e;
            nestedBlock.parsed = { _error: (e as Error).message };
            summary.validationWarnings!.push(
              `nested ${nestedBlock.typeName}@${nestedBlock.dataOffset}: ${(e as Error).message}`,
            );
          }
          if (sub.meta.length > 0) {
            try { nestedBlock.metaData = readMetaData(sub.meta); } catch { /* */ }
          }
          summary.blocks.push(nestedBlock);
        }
        break;
      }
      case BLOCK_PRIORITY_UPDATE:
        block.parsed = readPriorityUpdate(raw.data);
        break;
      case BLOCK_NEW_OBJECT_TYPE:
        block.parsed = readNewObjectType(raw.data);
        break;
      case BLOCK_GROUP_NODE:
        block.parsed = readGroupNode(raw.data);
        summary.groupNodeCount++;
        break;
      case BLOCK_MODEL_NODE:
        block.parsed = readModelNode(raw.data);
        summary.modelNodeCount++;
        break;
      case BLOCK_LIGHT_NODE:
        block.parsed = readLightNode(raw.data);
        summary.lightCount++;
        break;
      case BLOCK_VIEW_NODE:
        block.parsed = readViewNode(raw.data);
        summary.viewCount++;
        break;
      case BLOCK_LIGHT_RESOURCE: {
        const light = readLightResource(raw.data);
        block.parsed = light;
        this.validate(summary, block, validateLightResource(light));
        break;
      }
      case BLOCK_VIEW_RESOURCE:
        block.parsed = readViewResource(raw.data);
        break;
      case BLOCK_LIT_TEXTURE_SHADER:
        block.parsed = readLitTextureShader(raw.data);
        break;
      case BLOCK_MATERIAL_RESOURCE:
        block.parsed = readMaterialResource(raw.data);
        break;
      case BLOCK_TEXTURE_DECLARATION: {
        const decl = readTextureDeclaration(raw.data);
        block.parsed = decl;
        summary.textureCount++;
        break;
      }
      case BLOCK_TEXTURE_CONTINUATION:
        block.parsed = readTextureContinuation(raw.data);
        break;
      case BLOCK_MOTION_RESOURCE:
        block.parsed = readMotionResource(raw.data);
        break;
      case BLOCK_GLYPH_MODIFIER:
        block.parsed = readGlyphModifier(raw.data);
        break;
      case BLOCK_SUBDIVISION_MODIFIER:
        block.parsed = readSubdivisionModifier(raw.data);
        break;
      case BLOCK_ANIMATION_MODIFIER:
        block.parsed = readAnimationModifier(raw.data);
        break;
      case BLOCK_BONE_WEIGHT_MODIFIER: {
        const bw = readBoneWeightModifier(raw.data);
        block.parsed = bw;
        // Don't have skeleton bone count at this level — pass Infinity so
        // only the weight-sum and non-negative checks run.
        this.validate(summary, block, validateBoneWeightModifier(bw));
        break;
      }
      case BLOCK_SHADING_MODIFIER:
        block.parsed = readShadingModifier(raw.data);
        break;
      case BLOCK_CLOD_MODIFIER:
        block.parsed = readCLODModifier(raw.data);
        break;
      case BLOCK_CLOD_MESH_DECLARATION: {
        // Light-touch: read just the name so the summary list is useful.
        // The real declaration parse lives in u3d-clod-decoder.ts.
        const br = new BitStreamRead(raw.data);
        const name = br.readString();
        block.parsed = { name };
        summary.meshCount++;
        summary.meshNames.push(name);
        break;
      }
      case BLOCK_CLOD_BASE_MESH_CONTINUATION:
      case BLOCK_CLOD_PROGRESSIVE_MESH_CONTINUATION: {
        const br = new BitStreamRead(raw.data);
        const name = br.readString();
        block.parsed = { name };
        break;
      }
      case BLOCK_POINT_SET_DECLARATION: {
        const br = new BitStreamRead(raw.data);
        const name = br.readString();
        block.parsed = { name };
        summary.pointSetCount++;
        break;
      }
      case BLOCK_LINE_SET_DECLARATION: {
        const br = new BitStreamRead(raw.data);
        const name = br.readString();
        block.parsed = { name };
        summary.lineSetCount++;
        break;
      }
      case BLOCK_POINT_SET_CONTINUATION:
      case BLOCK_LINE_SET_CONTINUATION: {
        const br = new BitStreamRead(raw.data);
        const name = br.readString();
        block.parsed = { name };
        break;
      }
      default:
        if (isNewObjectBlock(raw.type)) {
          // Extension declaration / continuation. Read just the Object Name +
          // Chain Index per §9.4.6 (Object Data is opaque).
          const br = new BitStreamRead(raw.data);
          try {
            block.parsed = {
              name: br.readString(),
              chainIndex: br.readU32(),
            };
          } catch {
            /* leave empty */
          }
        }
        break;
    }
  }

  private empty(reason: string): U3DSummary {
    return {
      ok: false,
      error: reason,
      fileHeader: null,
      blocks: [],
      meshCount: 0,
      pointSetCount: 0,
      lineSetCount: 0,
      textureCount: 0,
      lightCount: 0,
      viewCount: 0,
      modelNodeCount: 0,
      groupNodeCount: 0,
      meshNames: [],
    };
  }
}
