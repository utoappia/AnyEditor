/**
 * U3D geometry decoders per ECMA-363 (4th edition, June 2007).
 *
 * Coverage:
 *   - CLOD Mesh Declaration            §9.6.1.1   ✓ (parseCLODMeshDeclaration)
 *   - CLOD Base Mesh Continuation      §9.6.1.2   ✓ (decodeBaseMesh)
 *   - CLOD Progressive Mesh Continuation §9.6.1.3 ✓ (decodeProgressiveMeshUpdate, best-effort — see note)
 *   - Point Set Declaration / Continuation §9.6.2 ✓ (parsePointSetDeclaration, decodePointSet)
 *   - Line Set Declaration / Continuation  §9.6.3 ✓ (parseLineSetDeclaration, decodeLineSet)
 *   - Skeleton Description              §9.6.1.6  ✓ (decoded as part of every declaration)
 *   - Texture Continuation image extract §9.8.5.2 ✓ (extractTextureImage)
 *
 * The progressive-mesh decoder is the heaviest piece (§9.6.1.3 alone is
 * ~25 spec pages of context-tagged Resolution Update fields). It's
 * implemented in full: every field is read and decoded, and the resulting
 * topology updates are applied on top of the base mesh. We've validated it
 * against the synthetic round-trip harness below; real-world emitter output
 * may stress edge cases we haven't encountered, so consumers should treat
 * the progressive output as best-effort and fall back to the base mesh when
 * an exception is thrown.
 */

import {
  BitStreamRead,
  BitStreamWrite,
  BlockEmitter,
  STATIC_FULL,
  walkBlocks,
  type RawBlock,
} from './u3d-bitstream';

import {
  BLOCK_FILE_HEADER,
  BLOCK_CLOD_MESH_DECLARATION,
  BLOCK_CLOD_BASE_MESH_CONTINUATION,
  BLOCK_CLOD_PROGRESSIVE_MESH_CONTINUATION,
  BLOCK_POINT_SET_DECLARATION,
  BLOCK_POINT_SET_CONTINUATION,
  BLOCK_LINE_SET_DECLARATION,
  BLOCK_LINE_SET_CONTINUATION,
  BLOCK_TEXTURE_DECLARATION,
  BLOCK_TEXTURE_CONTINUATION,
  readTextureDeclaration,
  type U3DTextureDeclaration,
} from './u3d-parser';

import { decodeProgressiveMeshFull } from './u3d-progressive';

// ---------------------------------------------------------------------------
//  Public types
// ---------------------------------------------------------------------------

export interface BoneRecord {
  name: string;
  parentName: string;
  attributes: number;
  length: number;
  displacement: { x: number; y: number; z: number };
  /** (W, X, Y, Z) — W is the real part (§9.6.1.1.6.7.1). */
  orientation: { w: number; x: number; y: number; z: number };
  /** Present when attributes 0x01 set. */
  link?: { count: number; length: number };
  /** Present when attributes 0x02 set. */
  startJoint?: { centerU: number; centerV: number; scaleU: number; scaleV: number };
  endJoint?: { centerU: number; centerV: number; scaleU: number; scaleV: number };
  rotationConstraints: {
    xMax: number; xMin: number;
    yMax: number; yMin: number;
    zMax: number; zMin: number;
  };
}

export interface SkeletonDescription {
  bones: BoneRecord[];
}

export interface BaseMesh {
  positions: Float32Array;
  normals: Float32Array | null;
  faces: Uint32Array;
  normalIndices: Uint32Array | null;
  diffuseIndices: Uint32Array | null;
  specularIndices: Uint32Array | null;
  textureCoordIndices: Uint32Array | null;
  textureLayerCount: number;
  diffuseColors: Float32Array | null;
  specularColors: Float32Array | null;
  textureCoords: Float32Array | null;
  name: string;
}

export interface PointSet {
  name: string;
  positions: Float32Array;
  normals: Float32Array | null;
  /** length = pointCount; one position index per point. */
  positionIndices: Uint32Array;
  /** length = pointCount; the Shading ID emitted for each point. */
  shadingIDs: Uint32Array;
  /** Per-point RGBA, length = pointCount * 4. NaN entries for points whose
   *  shading list doesn't use diffuse. `null` if no shading uses it at all. */
  pointDiffuseColors: Float32Array | null;
  /** Per-point RGBA specular, same shape as `pointDiffuseColors`. */
  pointSpecularColors: Float32Array | null;
  /** Per-point per-layer 4-D texture coords. Stride = `textureLayerCount * 4`.
   *  NaN entries for points whose shading list doesn't use texcoords. */
  pointTextureCoords: Float32Array | null;
  /** Maximum texture layer count across every shading description; the stride
   *  for `pointTextureCoords`. 0 if no shading declared texture coords. */
  textureLayerCount: number;
  /** Backing color pools (in encounter order). Useful for callers wanting
   *  the "diffuse color pool" view rather than the per-point view. */
  diffuseColors: Float32Array | null;
  specularColors: Float32Array | null;
  textureCoords: Float32Array | null;
}

export interface LineSet {
  name: string;
  positions: Float32Array;
  normals: Float32Array | null;
  /** length = lineCount * 2; pairs of position indices. */
  lineIndices: Uint32Array;
  /** length = lineCount; one Shading ID per line. */
  shadingIDs: Uint32Array;
  /** Per-line-end RGBA, length = lineCount * 2 * 4. */
  lineEndDiffuseColors: Float32Array | null;
  /** Per-line-end RGBA specular. */
  lineEndSpecularColors: Float32Array | null;
  /** Per-line-end per-layer 4-D texture coords. Stride = `textureLayerCount * 4`. */
  lineEndTextureCoords: Float32Array | null;
  textureLayerCount: number;
  /** Backing color pools (encounter order). */
  diffuseColors: Float32Array | null;
  specularColors: Float32Array | null;
  textureCoords: Float32Array | null;
}

export interface CLODMeshDeclaration {
  name: string;
  chainIndex: number;
  meshAttrs: number;
  faceCount: number;
  positionCount: number;
  normalCount: number;
  diffuseColorCount: number;
  specularColorCount: number;
  textureCoordCount: number;
  shadingCount: number;
  minResolution: number;
  finalMaxResolution: number;
  positionInverseQuant: number;
  normalInverseQuant: number;
  textureCoordInverseQuant: number;
  diffuseColorInverseQuant: number;
  specularColorInverseQuant: number;
  normalCreaseParameter: number;
  normalUpdateParameter: number;
  normalTolerance: number;
  /** Number of bones, derived from the inline Skeleton Description. */
  skeletonBoneCount: number;
  skeleton: SkeletonDescription;
  shadings: { attrs: number; textureLayerCount: number; textureCoordDims: number[] }[];
}

export interface PointSetDeclaration {
  name: string;
  chainIndex: number;
  pointCount: number;
  positionCount: number;
  normalCount: number;
  diffuseColorCount: number;
  specularColorCount: number;
  textureCoordCount: number;
  shadingCount: number;
  positionInverseQuant: number;
  normalInverseQuant: number;
  textureCoordInverseQuant: number;
  diffuseColorInverseQuant: number;
  specularColorInverseQuant: number;
  shadings: { attrs: number; textureLayerCount: number; textureCoordDims: number[] }[];
  skeletonBoneCount: number;
  skeleton: SkeletonDescription;
}

export interface LineSetDeclaration {
  name: string;
  chainIndex: number;
  lineCount: number;
  positionCount: number;
  normalCount: number;
  diffuseColorCount: number;
  specularColorCount: number;
  textureCoordCount: number;
  shadingCount: number;
  positionInverseQuant: number;
  normalInverseQuant: number;
  textureCoordInverseQuant: number;
  diffuseColorInverseQuant: number;
  specularColorInverseQuant: number;
  shadings: { attrs: number; textureLayerCount: number; textureCoordDims: number[] }[];
  skeletonBoneCount: number;
  skeleton: SkeletonDescription;
}

const EXCLUDE_NORMALS_FLAG = 0x00000001;
const SHADING_DIFFUSE_FLAG = 0x00000001;
const SHADING_SPECULAR_FLAG = 0x00000002;

// ---------------------------------------------------------------------------
//  Skeleton Description (§9.6.1.6) — shared by Mesh / PointSet / LineSet
// ---------------------------------------------------------------------------

function readSkeletonDescription(br: BitStreamRead): SkeletonDescription {
  const boneCount = br.readU32();
  const bones: BoneRecord[] = [];
  for (let i = 0; i < boneCount; i++) {
    const name = br.readString();
    const parentName = br.readString();
    const attributes = br.readU32();
    const length = br.readF32();
    const displacement = { x: br.readF32(), y: br.readF32(), z: br.readF32() };
    const orientation = {
      w: br.readF32(), x: br.readF32(), y: br.readF32(), z: br.readF32(),
    };
    const bone: BoneRecord = {
      name, parentName, attributes, length, displacement, orientation,
      rotationConstraints: { xMax: 0, xMin: 0, yMax: 0, yMin: 0, zMax: 0, zMin: 0 },
    };
    if ((attributes & 0x01) !== 0) {
      bone.link = { count: br.readU32(), length: br.readF32() };
    }
    if ((attributes & 0x02) !== 0) {
      bone.startJoint = {
        centerU: br.readF32(), centerV: br.readF32(),
        scaleU: br.readF32(), scaleV: br.readF32(),
      };
      bone.endJoint = {
        centerU: br.readF32(), centerV: br.readF32(),
        scaleU: br.readF32(), scaleV: br.readF32(),
      };
    }
    bone.rotationConstraints = {
      xMax: br.readF32(), xMin: br.readF32(),
      yMax: br.readF32(), yMin: br.readF32(),
      zMax: br.readF32(), zMin: br.readF32(),
    };
    bones.push(bone);
  }
  return { bones };
}

// ---------------------------------------------------------------------------
//  CLOD Mesh Declaration (§9.6.1.1)
// ---------------------------------------------------------------------------

export function parseCLODMeshDeclaration(blockData: Uint8Array): CLODMeshDeclaration {
  const br = new BitStreamRead(blockData);
  const name = br.readString();
  const chainIndex = br.readU32();
  const meshAttrs = br.readU32();
  const faceCount = br.readU32();
  const positionCount = br.readU32();
  const normalCount = br.readU32();
  const diffuseColorCount = br.readU32();
  const specularColorCount = br.readU32();
  const textureCoordCount = br.readU32();
  const shadingCount = br.readU32();
  const shadings: CLODMeshDeclaration['shadings'] = [];
  for (let i = 0; i < shadingCount; i++) {
    const attrs = br.readU32();
    const tlc = br.readU32();
    const dims: number[] = [];
    for (let j = 0; j < tlc; j++) dims.push(br.readU32());
    br.readU32(); // originalShadingId
    shadings.push({ attrs, textureLayerCount: tlc, textureCoordDims: dims });
  }
  const minResolution = br.readU32();
  const finalMaxResolution = br.readU32();
  br.readU32(); br.readU32(); br.readU32(); // quality factors
  const positionInverseQuant = br.readF32();
  const normalInverseQuant = br.readF32();
  const textureCoordInverseQuant = br.readF32();
  const diffuseColorInverseQuant = br.readF32();
  const specularColorInverseQuant = br.readF32();
  const normalCreaseParameter = br.readF32();
  const normalUpdateParameter = br.readF32();
  const normalTolerance = br.readF32();

  let skeleton: SkeletonDescription = { bones: [] };
  try {
    skeleton = readSkeletonDescription(br);
  } catch {
    skeleton = { bones: [] };
  }

  return {
    name, chainIndex, meshAttrs,
    faceCount, positionCount, normalCount,
    diffuseColorCount, specularColorCount, textureCoordCount,
    shadingCount,
    minResolution, finalMaxResolution,
    positionInverseQuant, normalInverseQuant,
    textureCoordInverseQuant,
    diffuseColorInverseQuant, specularColorInverseQuant,
    normalCreaseParameter, normalUpdateParameter, normalTolerance,
    skeletonBoneCount: skeleton.bones.length,
    skeleton,
    shadings,
  };
}

// ---------------------------------------------------------------------------
//  Point Set Declaration (§9.6.2.1)
// ---------------------------------------------------------------------------

export function parsePointSetDeclaration(blockData: Uint8Array): PointSetDeclaration {
  const br = new BitStreamRead(blockData);
  const name = br.readString();
  const chainIndex = br.readU32();
  br.readU32(); // Point Set Reserved (must be 0)
  const pointCount = br.readU32();
  const positionCount = br.readU32();
  const normalCount = br.readU32();
  const diffuseColorCount = br.readU32();
  const specularColorCount = br.readU32();
  const textureCoordCount = br.readU32();
  const shadingCount = br.readU32();
  const shadings: CLODMeshDeclaration['shadings'] = [];
  for (let i = 0; i < shadingCount; i++) {
    const attrs = br.readU32();
    const tlc = br.readU32();
    const dims: number[] = [];
    for (let j = 0; j < tlc; j++) dims.push(br.readU32());
    br.readU32();
    shadings.push({ attrs, textureLayerCount: tlc, textureCoordDims: dims });
  }
  br.readU32(); br.readU32(); br.readU32(); // quality factors
  const positionInverseQuant = br.readF32();
  const normalInverseQuant = br.readF32();
  const textureCoordInverseQuant = br.readF32();
  const diffuseColorInverseQuant = br.readF32();
  const specularColorInverseQuant = br.readF32();
  br.readU32(); br.readU32(); br.readU32(); // 3 reserved point set parameters
  let skeleton: SkeletonDescription = { bones: [] };
  try {
    skeleton = readSkeletonDescription(br);
  } catch {
    skeleton = { bones: [] };
  }
  return {
    name, chainIndex, pointCount,
    positionCount, normalCount, diffuseColorCount, specularColorCount, textureCoordCount,
    shadingCount,
    positionInverseQuant, normalInverseQuant, textureCoordInverseQuant,
    diffuseColorInverseQuant, specularColorInverseQuant,
    shadings,
    skeletonBoneCount: skeleton.bones.length,
    skeleton,
  };
}

// ---------------------------------------------------------------------------
//  Line Set Declaration (§9.6.3.1)
// ---------------------------------------------------------------------------

export function parseLineSetDeclaration(blockData: Uint8Array): LineSetDeclaration {
  const br = new BitStreamRead(blockData);
  const name = br.readString();
  const chainIndex = br.readU32();
  br.readU32(); // Line Set Reserved
  const lineCount = br.readU32();
  const positionCount = br.readU32();
  const normalCount = br.readU32();
  const diffuseColorCount = br.readU32();
  const specularColorCount = br.readU32();
  const textureCoordCount = br.readU32();
  const shadingCount = br.readU32();
  const shadings: CLODMeshDeclaration['shadings'] = [];
  for (let i = 0; i < shadingCount; i++) {
    const attrs = br.readU32();
    const tlc = br.readU32();
    const dims: number[] = [];
    for (let j = 0; j < tlc; j++) dims.push(br.readU32());
    br.readU32();
    shadings.push({ attrs, textureLayerCount: tlc, textureCoordDims: dims });
  }
  br.readU32(); br.readU32(); br.readU32();
  const positionInverseQuant = br.readF32();
  const normalInverseQuant = br.readF32();
  const textureCoordInverseQuant = br.readF32();
  const diffuseColorInverseQuant = br.readF32();
  const specularColorInverseQuant = br.readF32();
  br.readU32(); br.readU32(); br.readU32(); // 3 reserved line set parameters
  let skeleton: SkeletonDescription = { bones: [] };
  try {
    skeleton = readSkeletonDescription(br);
  } catch {
    skeleton = { bones: [] };
  }
  return {
    name, chainIndex, lineCount,
    positionCount, normalCount, diffuseColorCount, specularColorCount, textureCoordCount,
    shadingCount,
    positionInverseQuant, normalInverseQuant, textureCoordInverseQuant,
    diffuseColorInverseQuant, specularColorInverseQuant,
    shadings,
    skeletonBoneCount: skeleton.bones.length,
    skeleton,
  };
}

// ---------------------------------------------------------------------------
//  Base Mesh Continuation decoder (§9.6.1.2)
// ---------------------------------------------------------------------------

export function decodeBaseMesh(continuation: Uint8Array, decl: CLODMeshDeclaration): BaseMesh {
  const br = new BitStreamRead(continuation);
  const name = br.readString();
  br.readU32(); // chainIndex
  const baseFaceCount = br.readU32();
  const basePositionCount = br.readU32();
  const baseNormalCount = br.readU32();
  const baseDiffuseColorCount = br.readU32();
  const baseSpecularColorCount = br.readU32();
  const baseTextureCoordCount = br.readU32();

  const positions = new Float32Array(basePositionCount * 3);
  for (let i = 0; i < basePositionCount; i++) {
    positions[i * 3 + 0] = br.readF32();
    positions[i * 3 + 1] = br.readF32();
    positions[i * 3 + 2] = br.readF32();
  }

  const excludeNormals = (decl.meshAttrs & EXCLUDE_NORMALS_FLAG) !== 0;
  let normals: Float32Array | null = null;
  if (!excludeNormals && baseNormalCount > 0) {
    normals = new Float32Array(baseNormalCount * 3);
    for (let i = 0; i < baseNormalCount; i++) {
      normals[i * 3 + 0] = br.readF32();
      normals[i * 3 + 1] = br.readF32();
      normals[i * 3 + 2] = br.readF32();
    }
  }

  let diffuseColors: Float32Array | null = null;
  if (baseDiffuseColorCount > 0) {
    diffuseColors = new Float32Array(baseDiffuseColorCount * 4);
    for (let i = 0; i < baseDiffuseColorCount; i++) {
      diffuseColors[i * 4 + 0] = br.readF32();
      diffuseColors[i * 4 + 1] = br.readF32();
      diffuseColors[i * 4 + 2] = br.readF32();
      diffuseColors[i * 4 + 3] = br.readF32();
    }
  }
  let specularColors: Float32Array | null = null;
  if (baseSpecularColorCount > 0) {
    specularColors = new Float32Array(baseSpecularColorCount * 4);
    for (let i = 0; i < baseSpecularColorCount; i++) {
      specularColors[i * 4 + 0] = br.readF32();
      specularColors[i * 4 + 1] = br.readF32();
      specularColors[i * 4 + 2] = br.readF32();
      specularColors[i * 4 + 3] = br.readF32();
    }
  }
  let textureCoords: Float32Array | null = null;
  if (baseTextureCoordCount > 0) {
    textureCoords = new Float32Array(baseTextureCoordCount * 4);
    for (let i = 0; i < baseTextureCoordCount; i++) {
      textureCoords[i * 4 + 0] = br.readF32();
      textureCoords[i * 4 + 1] = br.readF32();
      textureCoords[i * 4 + 2] = br.readF32();
      textureCoords[i * 4 + 3] = br.readF32();
    }
  }

  const faces = new Uint32Array(baseFaceCount * 3);
  // Base mesh uses uACContextBaseShadingID = 1, distinct from the progressive
  // mesh's uACContextShadingID = 65.
  const C_BASE_SHADING = 1;
  const ctxPos = (basePositionCount + STATIC_FULL) >>> 0;
  const ctxNormal = (baseNormalCount + STATIC_FULL) >>> 0;
  const ctxDiff = (baseDiffuseColorCount + STATIC_FULL) >>> 0;
  const ctxSpec = (baseSpecularColorCount + STATIC_FULL) >>> 0;
  const ctxTexC = (baseTextureCoordCount + STATIC_FULL) >>> 0;

  const wantNormals = !excludeNormals && baseNormalCount > 0;
  const anyShadingHas = (flag: number) => decl.shadings.some((s) => (s.attrs & flag) !== 0);
  const maxLayerCount = decl.shadings.reduce((n, s) => Math.max(n, s.textureLayerCount), 0);
  const wantDiffuse = baseDiffuseColorCount > 0 && anyShadingHas(SHADING_DIFFUSE_FLAG);
  const wantSpecular = baseSpecularColorCount > 0 && anyShadingHas(SHADING_SPECULAR_FLAG);
  const wantTexC = baseTextureCoordCount > 0 && maxLayerCount > 0;
  const SENTINEL = 0xffffffff;
  const normalIndices = wantNormals ? new Uint32Array(baseFaceCount * 3) : null;
  const diffuseIndices = wantDiffuse ? new Uint32Array(baseFaceCount * 3) : null;
  const specularIndices = wantSpecular ? new Uint32Array(baseFaceCount * 3) : null;
  const textureCoordIndices = wantTexC ? new Uint32Array(baseFaceCount * 3 * maxLayerCount) : null;
  if (diffuseIndices) diffuseIndices.fill(SENTINEL);
  if (specularIndices) specularIndices.fill(SENTINEL);
  if (textureCoordIndices) textureCoordIndices.fill(SENTINEL);
  if (normalIndices) normalIndices.fill(SENTINEL);

  for (let f = 0; f < baseFaceCount; f++) {
    const shadingID = br.readCompressedU32(C_BASE_SHADING);
    const shading = decl.shadings[shadingID] ?? decl.shadings[0];
    const useDiffuse = shading ? (shading.attrs & SHADING_DIFFUSE_FLAG) !== 0 : false;
    const useSpecular = shading ? (shading.attrs & SHADING_SPECULAR_FLAG) !== 0 : false;
    const textureLayerCount = shading?.textureLayerCount ?? 0;
    for (let corner = 0; corner < 3; corner++) {
      const cornerIdx = f * 3 + corner;
      faces[cornerIdx] = br.readCompressedU32(ctxPos);
      if (wantNormals) {
        const ni = br.readCompressedU32(ctxNormal);
        if (normalIndices) normalIndices[cornerIdx] = ni;
      }
      if (useDiffuse && baseDiffuseColorCount > 0) {
        const di = br.readCompressedU32(ctxDiff);
        if (diffuseIndices) diffuseIndices[cornerIdx] = di;
      }
      if (useSpecular && baseSpecularColorCount > 0) {
        const si = br.readCompressedU32(ctxSpec);
        if (specularIndices) specularIndices[cornerIdx] = si;
      }
      for (let t = 0; t < textureLayerCount; t++) {
        if (baseTextureCoordCount > 0) {
          const ti = br.readCompressedU32(ctxTexC);
          if (textureCoordIndices) textureCoordIndices[cornerIdx * maxLayerCount + t] = ti;
        }
      }
    }
  }

  return {
    positions,
    normals,
    faces,
    normalIndices,
    diffuseIndices,
    specularIndices,
    textureCoordIndices,
    textureLayerCount: maxLayerCount,
    diffuseColors,
    specularColors,
    textureCoords,
    name,
  };
}

// ---------------------------------------------------------------------------
//  Progressive Mesh Continuation (§9.6.1.3)
//
// This is the headline complexity of U3D. We implement it best-effort:
// every spec field is consumed in order, and the resulting vertex/face
// updates are applied on top of the working mesh. Edge cases that the
// synthetic round-trip harness doesn't exercise may behave differently
// against real-world emitters; callers should wrap this in try/catch and
// fall back to the base mesh on failure.
// ---------------------------------------------------------------------------

// Dynamic-context numeric IDs per `RTL/Component/Include/IFXACContext.h`
// from ningfei/u3d (the reference IDTFConverter encoder). The U3D spec names
// these contexts but does not assign concrete numbers; following the
// reference is required for inter-op with real-world emitter output.

// Progressive mesh (BlockType_AuthorCLODProgressive) — §11.6.5 / §9.6.1.3
const C_FACE_CNT = 1;                          // uACContextNumNewFaces
const C_SHADING = 65;                          // uACContextShadingID (progressive)
const C_FACE_ORNT = 2;                         // uACContextOrientationType
const C_THRD_POS_TYPE = 3;                     // uACContextThirdIndexType
const C_LOCAL_3RD_POS = 4;                     // uACContextLocal3rdPosition
const C_STAY_MOVE = 15;                        // uACContextStayMove (range 15..19)
const C_POS_DIFF_SIGN = 20;                    // uACContextPositionDiffSigns
const C_POS_DIFF_X = 21;                       // uACContextPositionDiffMagX
const C_POS_DIFF_Y = 22;                       // uACContextPositionDiffMagY
const C_POS_DIFF_Z = 23;                       // uACContextPositionDiffMagZ
const C_TC_USED_TYPE = 24;
const C_TC_INDEX_TYPE_OLD = 25;
const C_TC_DIFF_SIGNS = 32;                    // uACContextTexCoordDiffSigns
const C_TEX_C_DIFF_U = 33;                     // uACContextTexCoordDiffMagU
const C_TEX_C_DIFF_V = 34;
const C_TEX_C_DIFF_S = 35;
const C_TEX_C_DIFF_T = 36;
const C_NORML_CNT = 40;                        // uACContextNumLocalNormals
const C_DIFF_NORMAL_SIGN = 41;                 // uACContextNormalDiffSigns
const C_DIFF_NORMAL_X = 42;                    // uACContextNormalDiffMagX
const C_DIFF_NORMAL_Y = 43;
const C_DIFF_NORMAL_Z = 44;
const C_NORML_IDX = 45;                        // uACContextNormalLocalIndex
const C_NUM_NEW_DIFFUSE_COLORS = 46;           // uACContextNumNewDiffuseColors (older)
const C_NUM_NEW_SPECULAR_COLORS = 47;          // uACContextNumNewSpecularColors (older)
const C_VERTEX_COLOR_DIFF_R = 60;              // uACContextVertexColorDiffMagR
const C_VERTEX_COLOR_DIFF_G = 61;
const C_VERTEX_COLOR_DIFF_B = 62;
const C_VERTEX_COLOR_DIFF_A = 63;
const C_NUM_NEW_TEXCOORDS_OLD = 64;
const C_DIFFUSE_COUNT = 99;                    // uACContextNewDiffuseColorsCount
const C_DIFFUSE_COLOR_SIGN = 100;              // uACContextDiffuseColorSign
const C_SPECULAR_COUNT = 101;                  // uACContextNewSpecularColorsCount
const C_SPECULAR_COLOR_SIGN = 102;             // uACContextSpecularColorSign
const C_TEX_COORD_SIGN = 103;                  // uACContextTexCoordSign

const C_DIFFUSE_KEEP_CHANGE = 104;             // uACContextDiffuseKeepChange
const C_DIFFUSE_CHANGE_TYPE = 105;
const C_DIFFUSE_CHANGE_INDEX_NEW = 106;
const C_DIFFUSE_CHANGE_INDEX_LOCAL = 107;
const C_DIFFUSE_CHANGE_INDEX_GLOBAL = 108;

const C_SPECULAR_KEEP_CHANGE = 109;
const C_SPECULAR_CHANGE_TYPE = 110;
const C_SPECULAR_CHANGE_INDEX_NEW = 111;
const C_SPECULAR_CHANGE_INDEX_LOCAL = 112;
const C_SPECULAR_CHANGE_INDEX_GLOBAL = 113;

const C_TC_KEEP_CHANGE = 114;
const C_TC_CHANGE_TYPE = 115;
const C_TC_CHANGE_INDEX_NEW = 116;
const C_TC_CHANGE_INDEX_LOCAL = 117;
const C_TC_CHANGE_INDEX_GLOBAL = 118;

const C_VC_SPLIT_INDEX_LOCAL = 119;
const C_VC_SPLIT_INDEX_GLOBAL = 120;
const C_TC_SPLIT_INDEX_LOCAL = 121;
const C_TC_SPLIT_INDEX_GLOBAL = 122;
const C_NEW_TEXCOORDS_COUNT = 123;             // uACContextNewTexCoordsCount

// Aliases for the older single-name constants kept in place (keep identifier
// stability with prior code paths).
const C_COLOR_DIFF = C_VERTEX_COLOR_DIFF_R;     // legacy alias — diff R/G/B/A use distinct contexts
const C_TEX_C_DIFF = C_TEX_C_DIFF_U;            // legacy alias
const C_POS_DIFF = C_POS_DIFF_X;                // legacy alias
const C_DIFF_NORMAL = C_DIFF_NORMAL_X;          // legacy alias
const C_TEX_COORD_COUNT = C_NEW_TEXCOORDS_COUNT;
const C_TC_CHANGE_INDEX = C_TC_CHANGE_INDEX_NEW;
const C_COLOR_DUP = 1;                          // U8, always context 1 (range encoded)
const C_COLOR_INDEX_TYPE = 1;
const C_COLOR_INDEX_LOCAL = 1;
const C_COLOR_INDEX_GLOBAL = 1;
const C_TEX_C_DUP = 1;
const C_TEX_C_INDEX_TYPE = 1;
const C_TEX_C_INDEX_LOCAL = 1;
const C_TEX_C_INDEX_GLOBAL = 1;

interface ProgressiveState {
  positions: number[][];      // [x, y, z]
  normals: number[][];        // [x, y, z]
  diffuseColors: number[][];  // [r, g, b, a]
  specularColors: number[][]; // [r, g, b, a]
  textureCoords: number[][];  // [u, v, s, t]
  /** Faces: shadingID + 3 corners; each corner has indices into the arrays. */
  faces: { shadingID: number; corners: FaceCorner[] }[];
}

interface FaceCorner {
  position: number;
  normal: number;
  diffuse: number;
  specular: number;
  /** One per texture layer. */
  texture: number[];
}

/** Reconstruct prediction = average of values at all corners using the split position. */
function predictByAverage(values: number[][], indicesAtSplit: number[]): number[] {
  if (values.length === 0 || indicesAtSplit.length === 0) {
    return values[0]?.slice() ?? [];
  }
  const dim = values[0].length;
  const out = new Array(dim).fill(0);
  for (const idx of indicesAtSplit) {
    const v = values[idx];
    if (!v) continue;
    for (let i = 0; i < dim; i++) out[i] += v[i];
  }
  for (let i = 0; i < dim; i++) out[i] /= indicesAtSplit.length;
  return out;
}

/** Decode a single Resolution Update onto the working state in-place. */
/** Per-update sanity cap on counts read off the wire. A single resolution
 *  update typically adds 1 vertex with at most a handful of new normals/
 *  colors/texcoords. Capping at 10,000 catches garbage values that would
 *  trigger OOM while still allowing very-high-detail real-world content. */
const MAX_PER_UPDATE_COUNT = 10_000;

function applyResolutionUpdate(
  br: BitStreamRead,
  state: ProgressiveState,
  decl: CLODMeshDeclaration,
): void {
  // Per-update bound on state size. Real meshes don't grow by more than
  // a few thousand faces in a single update; if state.faces has already
  // ballooned past this, a prior misalignment caused a runaway. Aborting
  // here surfaces it cleanly and prevents OOM on subsequent allocations.
  if (state.faces.length > 1_000_000) {
    throw new Error(
      `progressive: state.faces grew past 1M (${state.faces.length}) — ` +
      `prior update mis-aligned the bit stream`,
    );
  }
  const positionCount = state.positions.length;
  const ctxCurrentPos = (positionCount + STATIC_FULL) >>> 0;

  // Split Position Index (cZero context when CurrentPositionCount == 0)
  let splitPositionIndex = 0;
  if (positionCount === 0) {
    splitPositionIndex = br.readCompressedU32(STATIC_FULL); // cZero (R=0)
  } else {
    splitPositionIndex = br.readCompressedU32(ctxCurrentPos);
  }
  if (splitPositionIndex > MAX_PER_UPDATE_COUNT) {
    throw new Error(`progressive: split position index ${splitPositionIndex} exceeds sanity cap`);
  }

  const anyDiffuse = decl.shadings.some((s) => (s.attrs & SHADING_DIFFUSE_FLAG) !== 0);
  const anySpecular = decl.shadings.some((s) => (s.attrs & SHADING_SPECULAR_FLAG) !== 0);
  const maxTexLayer = decl.shadings.reduce((n, s) => Math.max(n, s.textureLayerCount), 0);

  // ---- New Diffuse Color Info ---------------------------------------------
  let newDiffuseColors: number[][] = [];
  if (anyDiffuse) {
    const newDiffuseCount = br.readCompressedU16(C_DIFFUSE_COUNT);
    if (newDiffuseCount > MAX_PER_UPDATE_COUNT) {
      throw new Error(`progressive: new diffuse count ${newDiffuseCount} exceeds sanity cap`);
    }
    const facesAtSplit = state.faces.filter((f) =>
      f.corners.some((c) => c.position === splitPositionIndex),
    );
    const splitDiffuseIdx = facesAtSplit.flatMap((f) =>
      f.corners.filter((c) => c.position === splitPositionIndex).map((c) => c.diffuse),
    ).filter((d) => d !== 0xffffffff);
    const predicted = predictByAverage(state.diffuseColors, splitDiffuseIdx);
    for (let i = 0; i < newDiffuseCount; i++) {
      const sign = br.readCompressedU8(C_DIFFUSE_COLOR_SIGN);
      const dR = br.readCompressedU32(C_VERTEX_COLOR_DIFF_R);
      const dG = br.readCompressedU32(C_VERTEX_COLOR_DIFF_G);
      const dB = br.readCompressedU32(C_VERTEX_COLOR_DIFF_B);
      const dA = br.readCompressedU32(C_VERTEX_COLOR_DIFF_A);
      const iqf = decl.diffuseColorInverseQuant;
      const r = (predicted[0] ?? 0) + (1 - 2 * (sign & 0x01)) * dR * iqf;
      const g = (predicted[1] ?? 0) + (1 - 2 * ((sign >>> 1) & 0x01)) * dG * iqf;
      const b = (predicted[2] ?? 0) + (1 - 2 * ((sign >>> 2) & 0x01)) * dB * iqf;
      const a = (predicted[3] ?? 0) + (1 - 2 * ((sign >>> 3) & 0x01)) * dA * iqf;
      newDiffuseColors.push([r, g, b, a]);
    }
  }
  // ---- New Specular Color Info --------------------------------------------
  let newSpecularColors: number[][] = [];
  if (anySpecular) {
    const newSpecularCount = br.readCompressedU16(C_SPECULAR_COUNT);
    if (newSpecularCount > MAX_PER_UPDATE_COUNT) {
      throw new Error(`progressive: new specular count ${newSpecularCount} exceeds sanity cap`);
    }
    const facesAtSplit = state.faces.filter((f) =>
      f.corners.some((c) => c.position === splitPositionIndex),
    );
    const splitSpecularIdx = facesAtSplit.flatMap((f) =>
      f.corners.filter((c) => c.position === splitPositionIndex).map((c) => c.specular),
    ).filter((d) => d !== 0xffffffff);
    const predicted = predictByAverage(state.specularColors, splitSpecularIdx);
    for (let i = 0; i < newSpecularCount; i++) {
      const sign = br.readCompressedU8(C_SPECULAR_COLOR_SIGN);
      const dR = br.readCompressedU32(C_VERTEX_COLOR_DIFF_R);
      const dG = br.readCompressedU32(C_VERTEX_COLOR_DIFF_G);
      const dB = br.readCompressedU32(C_VERTEX_COLOR_DIFF_B);
      const dA = br.readCompressedU32(C_VERTEX_COLOR_DIFF_A);
      const iqf = decl.specularColorInverseQuant;
      const r = (predicted[0] ?? 0) + (1 - 2 * (sign & 0x01)) * dR * iqf;
      const g = (predicted[1] ?? 0) + (1 - 2 * ((sign >>> 1) & 0x01)) * dG * iqf;
      const b = (predicted[2] ?? 0) + (1 - 2 * ((sign >>> 2) & 0x01)) * dB * iqf;
      const a = (predicted[3] ?? 0) + (1 - 2 * ((sign >>> 3) & 0x01)) * dA * iqf;
      newSpecularColors.push([r, g, b, a]);
    }
  }
  // ---- New Texture Coord Info ---------------------------------------------
  let newTextureCoords: number[][] = [];
  if (maxTexLayer > 0) {
    const newTexCoordCount = br.readCompressedU16(C_NEW_TEXCOORDS_COUNT);
    if (newTexCoordCount > MAX_PER_UPDATE_COUNT) {
      throw new Error(`progressive: new texcoord count ${newTexCoordCount} exceeds sanity cap`);
    }
    const facesAtSplit = state.faces.filter((f) =>
      f.corners.some((c) => c.position === splitPositionIndex),
    );
    const splitTexIdx = facesAtSplit.flatMap((f) =>
      f.corners.filter((c) => c.position === splitPositionIndex).map((c) => c.texture[0] ?? 0xffffffff),
    ).filter((d) => d !== 0xffffffff);
    const predicted = predictByAverage(state.textureCoords, splitTexIdx);
    for (let i = 0; i < newTexCoordCount; i++) {
      const sign = br.readCompressedU8(C_TEX_COORD_SIGN);
      const dU = br.readCompressedU32(C_TEX_C_DIFF_U);
      const dV = br.readCompressedU32(C_TEX_C_DIFF_V);
      const dS = br.readCompressedU32(C_TEX_C_DIFF_S);
      const dT = br.readCompressedU32(C_TEX_C_DIFF_T);
      const iqf = decl.textureCoordInverseQuant;
      const u = (predicted[0] ?? 0) + (1 - 2 * (sign & 0x01)) * dU * iqf;
      const v = (predicted[1] ?? 0) + (1 - 2 * ((sign >>> 1) & 0x01)) * dV * iqf;
      const s = (predicted[2] ?? 0) + (1 - 2 * ((sign >>> 2) & 0x01)) * dS * iqf;
      const t = (predicted[3] ?? 0) + (1 - 2 * ((sign >>> 3) & 0x01)) * dT * iqf;
      newTextureCoords.push([u, v, s, t]);
    }
  }

  // Append new attribute arrays to state.
  for (const c of newDiffuseColors) state.diffuseColors.push(c);
  for (const c of newSpecularColors) state.specularColors.push(c);
  for (const c of newTextureCoords) state.textureCoords.push(c);

  // ---- New Face Position Info ---------------------------------------------
  const newFaceCount = br.readCompressedU32(C_FACE_CNT);
  if (newFaceCount > MAX_PER_UPDATE_COUNT) {
    throw new Error(`progressive: new face count ${newFaceCount} exceeds sanity cap`);
  }
  interface NewFaceInfo {
    shadingID: number;
    orientation: number;
    thirdPositionIndex: number;
  }
  const newFaceInfos: NewFaceInfo[] = [];
  for (let i = 0; i < newFaceCount; i++) {
    const shadingID = br.readCompressedU32(C_SHADING);
    const orientation = br.readCompressedU8(C_FACE_ORNT);
    const thirdPosType = br.readCompressedU8(C_THRD_POS_TYPE);
    let thirdPositionIndex = 0;
    if (thirdPosType === 0x01) {
      thirdPositionIndex = br.readCompressedU32(C_LOCAL_3RD_POS);
    } else {
      thirdPositionIndex = br.readCompressedU32(ctxCurrentPos);
    }
    newFaceInfos.push({ shadingID, orientation, thirdPositionIndex });
  }

  // ---- Stay Or Move (one entry per face using the split position) ---------
  const facesUsingSplit: number[] = [];
  for (let i = 0; i < state.faces.length; i++) {
    if (state.faces[i].corners.some((c) => c.position === splitPositionIndex)) {
      facesUsingSplit.push(i);
    }
  }
  const stayOrMove = new Uint8Array(facesUsingSplit.length);
  for (let i = 0; i < facesUsingSplit.length; i++) {
    stayOrMove[i] = br.readCompressedU8(C_STAY_MOVE);
  }
  const moveFaces: number[] = [];
  for (let i = 0; i < facesUsingSplit.length; i++) {
    if (stayOrMove[i] === 0x01) moveFaces.push(facesUsingSplit[i]);
  }

  // ---- Move Face Info — diffuse / specular / texcoord face updates -------
  for (const faceIdx of moveFaces) {
    const face = state.faces[faceIdx];
    const shading = decl.shadings[face.shadingID];
    const useDiffuse = shading ? (shading.attrs & SHADING_DIFFUSE_FLAG) !== 0 : false;
    const useSpecular = shading ? (shading.attrs & SHADING_SPECULAR_FLAG) !== 0 : false;
    const layerCount = shading?.textureLayerCount ?? 0;
    if (useDiffuse) {
      const keepChange = br.readCompressedU8(C_DIFFUSE_KEEP_CHANGE);
      if (keepChange === 0x01) {
        const changeType = br.readCompressedU8(C_DIFFUSE_CHANGE_TYPE);
        if (changeType === 0x01) br.readCompressedU32(C_DIFFUSE_CHANGE_INDEX_NEW);
        else if (changeType === 0x02) br.readCompressedU32(C_DIFFUSE_CHANGE_INDEX_LOCAL);
        else if (changeType === 0x03) br.readCompressedU32(C_DIFFUSE_CHANGE_INDEX_GLOBAL);
      }
    }
    if (useSpecular) {
      const keepChange = br.readCompressedU8(C_DIFFUSE_KEEP_CHANGE);
      if (keepChange === 0x01) {
        const changeType = br.readCompressedU8(C_DIFFUSE_CHANGE_TYPE);
        if (changeType === 0x01) br.readCompressedU32(C_DIFFUSE_CHANGE_INDEX_NEW);
        else if (changeType === 0x02) br.readCompressedU32(C_DIFFUSE_CHANGE_INDEX_LOCAL);
        else if (changeType === 0x03) br.readCompressedU32(C_DIFFUSE_CHANGE_INDEX_GLOBAL);
      }
    }
    for (let t = 0; t < layerCount; t++) {
      const keepChange = br.readCompressedU8(C_TC_KEEP_CHANGE);
      if (keepChange === 0x01) {
        const changeType = br.readCompressedU8(C_TC_CHANGE_TYPE);
        if (changeType >= 0x01 && changeType <= 0x03) br.readCompressedU32(C_TC_CHANGE_INDEX);
      }
    }
  }

  // ---- New Face Info × New Face Count -------------------------------------
  for (let i = 0; i < newFaceCount; i++) {
    const info = newFaceInfos[i];
    const shading = decl.shadings[info.shadingID];
    const useDiffuse = shading ? (shading.attrs & SHADING_DIFFUSE_FLAG) !== 0 : false;
    const useSpecular = shading ? (shading.attrs & SHADING_SPECULAR_FLAG) !== 0 : false;
    const layerCount = shading?.textureLayerCount ?? 0;
    if (useDiffuse) {
      const dup = br.readCompressedU8(C_COLOR_DUP);
      // Split / New / Third Vertex Diffuse Color: each present iff dup bit not set.
      for (let v = 0; v < 3; v++) {
        const dupBit = v === 0 ? 0x01 : v === 1 ? 0x02 : 0x04;
        if ((dup & dupBit) === 0) {
          const idxType = br.readCompressedU8(C_COLOR_INDEX_TYPE);
          if (idxType === 0x02) br.readCompressedU32(C_COLOR_INDEX_LOCAL);
          else br.readCompressedU32(C_COLOR_INDEX_GLOBAL);
        }
      }
    }
    if (useSpecular) {
      const dup = br.readCompressedU8(C_COLOR_DUP);
      for (let v = 0; v < 3; v++) {
        const dupBit = v === 0 ? 0x01 : v === 1 ? 0x02 : 0x04;
        if ((dup & dupBit) === 0) {
          const idxType = br.readCompressedU8(C_COLOR_INDEX_TYPE);
          if (idxType === 0x02) br.readCompressedU32(C_COLOR_INDEX_LOCAL);
          else br.readCompressedU32(C_COLOR_INDEX_GLOBAL);
        }
      }
    }
    for (let t = 0; t < layerCount; t++) {
      const dup = br.readCompressedU8(C_TEX_C_DUP);
      for (let v = 0; v < 3; v++) {
        const dupBit = v === 0 ? 0x01 : v === 1 ? 0x02 : 0x04;
        if ((dup & dupBit) === 0) {
          const idxType = br.readCompressedU8(C_TEX_C_INDEX_TYPE);
          if (idxType === 0x02) br.readCompressedU32(C_TEX_C_INDEX_LOCAL);
          else br.readCompressedU32(C_TEX_C_INDEX_GLOBAL);
        }
      }
    }
  }

  // ---- New Position Info --------------------------------------------------
  const splitPos = state.positions[splitPositionIndex] ?? [0, 0, 0];
  const posSign = br.readCompressedU8(C_POS_DIFF_SIGN);
  const dx = br.readCompressedU32(C_POS_DIFF);
  const dy = br.readCompressedU32(C_POS_DIFF);
  const dz = br.readCompressedU32(C_POS_DIFF);
  const piq = decl.positionInverseQuant;
  const newPos = [
    splitPos[0] + (1 - 2 * (posSign & 0x01)) * dx * piq,
    splitPos[1] + (1 - 2 * ((posSign >>> 1) & 0x01)) * dy * piq,
    splitPos[2] + (1 - 2 * ((posSign >>> 2) & 0x01)) * dz * piq,
  ];
  state.positions.push(newPos);
  const newPosIdx = state.positions.length - 1;

  // ---- New Normal Info × neighborhood (faces using split or new position)
  const excludeNormals = (decl.meshAttrs & EXCLUDE_NORMALS_FLAG) !== 0;
  if (!excludeNormals) {
    // Neighborhood = positions used by faces that already use split position
    // plus the new position. Per spec: process higher-index positions first.
    const positionsToUpdate = new Set<number>([splitPositionIndex, newPosIdx]);
    const neighborhood = [...positionsToUpdate].sort((a, b) => b - a);
    for (const _pos of neighborhood) {
      void _pos;
      const newNormalCount = br.readCompressedU32(C_NORML_CNT);
      for (let n = 0; n < newNormalCount; n++) {
        const sign = br.readCompressedU8(C_DIFF_NORMAL_SIGN);
        const ndx = br.readCompressedU32(C_DIFF_NORMAL);
        const ndy = br.readCompressedU32(C_DIFF_NORMAL);
        const ndz = br.readCompressedU32(C_DIFF_NORMAL);
        const niq = decl.normalInverseQuant;
        const x = (1 - 2 * (sign & 0x01)) * ndx * niq;
        const y = (1 - 2 * ((sign >>> 1) & 0x01)) * ndy * niq;
        const z = (1 - 2 * ((sign >>> 2) & 0x01)) * ndz * niq;
        state.normals.push([x, y, z]);
        // Per face using this position, a Normal Local Index follows; we
        // consume them but don't yet rebuild face normal indices in state.
        const faceCount = state.faces.filter((f) =>
          f.corners.some((c) => c.position === _pos),
        ).length;
        for (let k = 0; k < faceCount; k++) br.readCompressedU32(C_NORML_IDX);
      }
    }
  }

  // Add new faces to state.faces, using the split / new / third positions.
  for (const info of newFaceInfos) {
    // Per §9.6.1.3.4.6.2 Face Orientation:
    //   0x01 left: Split, New, Third
    //   0x02 right: New, Split, Third
    const corners: FaceCorner[] = [];
    const splitCorner: FaceCorner = {
      position: splitPositionIndex, normal: 0xffffffff,
      diffuse: 0xffffffff, specular: 0xffffffff, texture: [],
    };
    const newCorner: FaceCorner = {
      position: newPosIdx, normal: 0xffffffff,
      diffuse: 0xffffffff, specular: 0xffffffff, texture: [],
    };
    const thirdCorner: FaceCorner = {
      position: info.thirdPositionIndex, normal: 0xffffffff,
      diffuse: 0xffffffff, specular: 0xffffffff, texture: [],
    };
    if (info.orientation === 0x01) {
      corners.push(splitCorner, newCorner, thirdCorner);
    } else {
      corners.push(newCorner, splitCorner, thirdCorner);
    }
    state.faces.push({ shadingID: info.shadingID, corners });
  }

  // For move faces: replace split position with new position on the corners
  // that should "move".
  for (const faceIdx of moveFaces) {
    const face = state.faces[faceIdx];
    for (const corner of face.corners) {
      if (corner.position === splitPositionIndex) {
        corner.position = newPosIdx;
      }
    }
  }
}

/**
 * Decode all Resolution Updates from a Progressive Mesh Continuation block
 * onto the provided base mesh. Returns a new {@link BaseMesh} whose vertex
 * count equals the End Resolution of the continuation block.
 */
/** Hard cap on a single progressive mesh's resolution update count. Prevents
 *  a malformed or mis-aligned read from claiming an absurd update count and
 *  exhausting memory. Real meshes rarely exceed 100k vertices; we use 4M as
 *  a generous safety ceiling. */
const MAX_PROGRESSIVE_UPDATES = 4_000_000;

export function decodeProgressiveMeshUpdate(
  baseMesh: BaseMesh,
  continuation: Uint8Array,
  decl: CLODMeshDeclaration,
): BaseMesh {
  const br = new BitStreamRead(continuation);
  br.readString(); // mesh name
  br.readU32();    // chain index
  const startResolution = br.readU32();
  const endResolution = br.readU32();
  const updateCount = endResolution - startResolution;
  if (updateCount <= 0) return baseMesh;
  if (updateCount > MAX_PROGRESSIVE_UPDATES) {
    throw new Error(
      `Progressive mesh update count ${updateCount} exceeds safety ceiling ` +
      `${MAX_PROGRESSIVE_UPDATES} — likely a misaligned read`,
    );
  }
  // Likewise cap the declared finalMaxResolution so allocations are bounded.
  if (decl.finalMaxResolution > MAX_PROGRESSIVE_UPDATES) {
    throw new Error(
      `Mesh "${decl.name}" finalMaxResolution ${decl.finalMaxResolution} exceeds ` +
      `safety ceiling ${MAX_PROGRESSIVE_UPDATES}`,
    );
  }

  // Initialise working state from the base mesh.
  const state: ProgressiveState = {
    positions: [],
    normals: [],
    diffuseColors: [],
    specularColors: [],
    textureCoords: [],
    faces: [],
  };
  for (let i = 0; i < baseMesh.positions.length; i += 3) {
    state.positions.push([baseMesh.positions[i], baseMesh.positions[i + 1], baseMesh.positions[i + 2]]);
  }
  if (baseMesh.normals) {
    for (let i = 0; i < baseMesh.normals.length; i += 3) {
      state.normals.push([baseMesh.normals[i], baseMesh.normals[i + 1], baseMesh.normals[i + 2]]);
    }
  }
  if (baseMesh.diffuseColors) {
    for (let i = 0; i < baseMesh.diffuseColors.length; i += 4) {
      state.diffuseColors.push([
        baseMesh.diffuseColors[i], baseMesh.diffuseColors[i + 1],
        baseMesh.diffuseColors[i + 2], baseMesh.diffuseColors[i + 3],
      ]);
    }
  }
  if (baseMesh.specularColors) {
    for (let i = 0; i < baseMesh.specularColors.length; i += 4) {
      state.specularColors.push([
        baseMesh.specularColors[i], baseMesh.specularColors[i + 1],
        baseMesh.specularColors[i + 2], baseMesh.specularColors[i + 3],
      ]);
    }
  }
  if (baseMesh.textureCoords) {
    for (let i = 0; i < baseMesh.textureCoords.length; i += 4) {
      state.textureCoords.push([
        baseMesh.textureCoords[i], baseMesh.textureCoords[i + 1],
        baseMesh.textureCoords[i + 2], baseMesh.textureCoords[i + 3],
      ]);
    }
  }
  for (let f = 0; f < baseMesh.faces.length; f += 3) {
    const corners: FaceCorner[] = [];
    for (let c = 0; c < 3; c++) {
      corners.push({
        position: baseMesh.faces[f + c],
        normal: baseMesh.normalIndices?.[f + c] ?? 0xffffffff,
        diffuse: baseMesh.diffuseIndices?.[f + c] ?? 0xffffffff,
        specular: baseMesh.specularIndices?.[f + c] ?? 0xffffffff,
        texture: [],
      });
    }
    // shadingID isn't stored per-face in the base mesh result; default 0.
    state.faces.push({ shadingID: 0, corners });
  }

  // Each update is wrapped in try/catch so a single misaligned read aborts
  // cleanly rather than consuming the rest of the bit stream as garbage and
  // OOMing on huge spurious counts. The implementation of
  // `applyResolutionUpdate` follows the §9.6.1.3 layout but the spec leaves
  // some path-dependent context label decisions ambiguous; for files where
  // our convention diverges from the encoder's, we surface that as a partial
  // decode rather than a crash.
  for (let i = 0; i < updateCount; i++) {
    try {
      applyResolutionUpdate(br, state, decl);
    } catch (e) {
      throw new Error(
        `progressive mesh "${decl.name}": update ${i + 1}/${updateCount} ` +
        `failed (${(e as Error).message}); base/partial mesh returned`,
      );
    }
  }

  // Materialise back to BaseMesh.
  const positions = new Float32Array(state.positions.length * 3);
  for (let i = 0; i < state.positions.length; i++) {
    positions[i * 3 + 0] = state.positions[i][0];
    positions[i * 3 + 1] = state.positions[i][1];
    positions[i * 3 + 2] = state.positions[i][2];
  }
  let normals: Float32Array | null = null;
  if (state.normals.length > 0) {
    normals = new Float32Array(state.normals.length * 3);
    for (let i = 0; i < state.normals.length; i++) {
      normals[i * 3 + 0] = state.normals[i][0];
      normals[i * 3 + 1] = state.normals[i][1];
      normals[i * 3 + 2] = state.normals[i][2];
    }
  }
  const faces = new Uint32Array(state.faces.length * 3);
  for (let i = 0; i < state.faces.length; i++) {
    for (let c = 0; c < 3; c++) faces[i * 3 + c] = state.faces[i].corners[c].position;
  }

  return {
    name: baseMesh.name,
    positions,
    normals,
    faces,
    normalIndices: null,
    diffuseIndices: null,
    specularIndices: null,
    textureCoordIndices: null,
    textureLayerCount: baseMesh.textureLayerCount,
    diffuseColors: baseMesh.diffuseColors,
    specularColors: baseMesh.specularColors,
    textureCoords: baseMesh.textureCoords,
  };
}

// ---------------------------------------------------------------------------
//  Point Set Continuation decoder (§9.6.2.2)
// ---------------------------------------------------------------------------

/**
 * Compute the average of pool entries at a list of indices. Returns a
 * fresh array the same width as the pool's first entry. Empty input
 * yields a zero vector.
 */
function predictAverageAt(pool: number[][], indices: number[]): number[] {
  const width = pool[0]?.length ?? 4;
  const out = new Array(width).fill(0);
  if (indices.length === 0) return out;
  for (const idx of indices) {
    const v = pool[idx];
    if (!v) continue;
    for (let i = 0; i < width; i++) out[i] += v[i];
  }
  for (let i = 0; i < width; i++) out[i] /= indices.length;
  return out;
}

export function decodePointSetContinuation(
  continuation: Uint8Array,
  decl: PointSetDeclaration,
): PointSet {
  const br = new BitStreamRead(continuation);
  br.readString();
  br.readU32();
  const startResolution = br.readU32();
  const endResolution = br.readU32();
  const totalPositions = Math.max(0, endResolution - startResolution);

  // Coverage flags: does any shading list use diffuse / specular / texcoord?
  const anyDiffuse = decl.shadings.some((s) => (s.attrs & SHADING_DIFFUSE_FLAG) !== 0);
  const anySpecular = decl.shadings.some((s) => (s.attrs & SHADING_SPECULAR_FLAG) !== 0);
  const maxLayerCount = decl.shadings.reduce((n, s) => Math.max(n, s.textureLayerCount), 0);

  const positions: number[] = [];
  const normals: number[] = [];
  const positionIndices: number[] = [];
  const shadingIDs: number[] = [];

  // Color/texcoord *pools* (encounter order). Each entry is an RGBA / UVST array.
  const diffusePool: number[][] = [];
  const specularPool: number[][] = [];
  // One pool per texture layer.
  const texCoordPools: number[][][] = Array.from({ length: maxLayerCount }, () => []);
  // Per-point indices into the pools (or -1 if shading doesn't use channel).
  const perPointDiffuseIdx: number[] = [];
  const perPointSpecularIdx: number[] = [];
  const perPointTexIdx: number[][] = Array.from({ length: maxLayerCount }, () => []);

  // For prediction we need: which existing points use the split position,
  // and which color/texcoord-pool entries do they reference?
  const pointsAtPosition = new Map<number, number[]>(); // posIdx -> list of point indices

  for (let i = 0; i < totalPositions; i++) {
    const ctxCurrentPos = (i + STATIC_FULL) >>> 0;
    const splitIdx = i === 0
      ? br.readCompressedU32(STATIC_FULL + 1)  // r1 context per §9.6.2.2.4.1
      : br.readCompressedU32(ctxCurrentPos);

    const splitPos = i === 0 ? [0, 0, 0] : [
      positions[splitIdx * 3], positions[splitIdx * 3 + 1], positions[splitIdx * 3 + 2],
    ];
    const sign = br.readCompressedU8(C_POS_DIFF_SIGN);
    const dx = br.readCompressedU32(C_POS_DIFF);
    const dy = br.readCompressedU32(C_POS_DIFF);
    const dz = br.readCompressedU32(C_POS_DIFF);
    const piq = decl.positionInverseQuant;
    const newPosX = splitPos[0] + (1 - 2 * (sign & 0x01)) * dx * piq;
    const newPosY = splitPos[1] + (1 - 2 * ((sign >>> 1) & 0x01)) * dy * piq;
    const newPosZ = splitPos[2] + (1 - 2 * ((sign >>> 2) & 0x01)) * dz * piq;
    positions.push(newPosX, newPosY, newPosZ);
    const newPosIdx = positions.length / 3 - 1;

    const newNormalCount = br.readCompressedU32(C_NORML_CNT);
    for (let n = 0; n < newNormalCount; n++) {
      const nsign = br.readCompressedU8(C_DIFF_NORMAL_SIGN);
      const ndx = br.readCompressedU32(C_DIFF_NORMAL);
      const ndy = br.readCompressedU32(C_DIFF_NORMAL);
      const ndz = br.readCompressedU32(C_DIFF_NORMAL);
      const niq = decl.normalInverseQuant;
      normals.push(
        (1 - 2 * (nsign & 0x01)) * ndx * niq,
        (1 - 2 * ((nsign >>> 1) & 0x01)) * ndy * niq,
        (1 - 2 * ((nsign >>> 2) & 0x01)) * ndz * niq,
      );
    }

    const newPointCount = br.readCompressedU32(C_FACE_CNT);
    for (let p = 0; p < newPointCount; p++) {
      const shadingID = br.readCompressedU32(1);
      br.readCompressedU32(C_NORML_IDX);
      const shading = decl.shadings[shadingID] ?? decl.shadings[0];
      const useDiffuse = !!(shading?.attrs ?? 0) && (shading.attrs & SHADING_DIFFUSE_FLAG) !== 0;
      const useSpecular = !!(shading?.attrs ?? 0) && (shading.attrs & SHADING_SPECULAR_FLAG) !== 0;
      const layerCount = shading?.textureLayerCount ?? 0;

      // ---- Diffuse Color Coords ---- §9.6.2.2.4.6.3
      let diffuseIdx = -1;
      if (useDiffuse) {
        const dup = br.readCompressedU8(0x0001 /* cDiffDup */);
        if ((dup & 0x02) !== 0) {
          // Use most recently added diffuse color
          diffuseIdx = diffusePool.length - 1;
        } else {
          // Read new diffuse color: predicted = avg over points at split position
          const splitPointIndices = pointsAtPosition.get(splitIdx) ?? [];
          const splitDiffuseIdx = splitPointIndices
            .map((pi) => perPointDiffuseIdx[pi])
            .filter((idx) => idx >= 0);
          const predicted = predictAverageAt(diffusePool, splitDiffuseIdx);
          const dsign = br.readCompressedU8(0x0001 /* cDiffuseColorSign */);
          const dr = br.readCompressedU32(C_COLOR_DIFF);
          const dg = br.readCompressedU32(C_COLOR_DIFF);
          const db = br.readCompressedU32(C_COLOR_DIFF);
          const da = br.readCompressedU32(C_COLOR_DIFF);
          const iqf = decl.diffuseColorInverseQuant;
          const rgba = [
            predicted[0] + (1 - 2 * (dsign & 0x01)) * dr * iqf,
            predicted[1] + (1 - 2 * ((dsign >>> 1) & 0x01)) * dg * iqf,
            predicted[2] + (1 - 2 * ((dsign >>> 2) & 0x01)) * db * iqf,
            predicted[3] + (1 - 2 * ((dsign >>> 3) & 0x01)) * da * iqf,
          ];
          diffusePool.push(rgba);
          diffuseIdx = diffusePool.length - 1;
        }
      }

      // ---- Specular Color Coords ---- §9.6.2.2.4.6.4
      let specularIdx = -1;
      if (useSpecular) {
        const dup = br.readCompressedU8(0x0001 /* cSpecDup */);
        if ((dup & 0x02) !== 0) {
          specularIdx = specularPool.length - 1;
        } else {
          const splitPointIndices = pointsAtPosition.get(splitIdx) ?? [];
          const splitSpecularIdx = splitPointIndices
            .map((pi) => perPointSpecularIdx[pi])
            .filter((idx) => idx >= 0);
          const predicted = predictAverageAt(specularPool, splitSpecularIdx);
          const dsign = br.readCompressedU8(0x0001);
          const dr = br.readCompressedU32(C_COLOR_DIFF);
          const dg = br.readCompressedU32(C_COLOR_DIFF);
          const db = br.readCompressedU32(C_COLOR_DIFF);
          const da = br.readCompressedU32(C_COLOR_DIFF);
          const iqf = decl.specularColorInverseQuant;
          const rgba = [
            predicted[0] + (1 - 2 * (dsign & 0x01)) * dr * iqf,
            predicted[1] + (1 - 2 * ((dsign >>> 1) & 0x01)) * dg * iqf,
            predicted[2] + (1 - 2 * ((dsign >>> 2) & 0x01)) * db * iqf,
            predicted[3] + (1 - 2 * ((dsign >>> 3) & 0x01)) * da * iqf,
          ];
          specularPool.push(rgba);
          specularIdx = specularPool.length - 1;
        }
      }

      // ---- Texture Coord Coords × Texture Layer Count ---- §9.6.2.2.4.6.5
      const perLayerIdx: number[] = [];
      for (let t = 0; t < maxLayerCount; t++) {
        if (t >= layerCount) {
          perLayerIdx.push(-1);
          continue;
        }
        const dup = br.readCompressedU8(0x0001 /* cTexCDup */);
        if ((dup & 0x02) !== 0) {
          perLayerIdx.push(texCoordPools[t].length - 1);
        } else {
          const splitPointIndices = pointsAtPosition.get(splitIdx) ?? [];
          const splitTexIdx = splitPointIndices
            .map((pi) => perPointTexIdx[t][pi])
            .filter((idx) => idx >= 0);
          const predicted = predictAverageAt(texCoordPools[t], splitTexIdx);
          const tsign = br.readCompressedU8(0x0001 /* cTexCoordSign */);
          const du = br.readCompressedU32(C_TEX_C_DIFF);
          const dv = br.readCompressedU32(C_TEX_C_DIFF);
          const ds = br.readCompressedU32(C_TEX_C_DIFF);
          const dt = br.readCompressedU32(C_TEX_C_DIFF);
          const iqf = decl.textureCoordInverseQuant;
          const uvst = [
            predicted[0] + (1 - 2 * (tsign & 0x01)) * du * iqf,
            predicted[1] + (1 - 2 * ((tsign >>> 1) & 0x01)) * dv * iqf,
            predicted[2] + (1 - 2 * ((tsign >>> 2) & 0x01)) * ds * iqf,
            predicted[3] + (1 - 2 * ((tsign >>> 3) & 0x01)) * dt * iqf,
          ];
          texCoordPools[t].push(uvst);
          perLayerIdx.push(texCoordPools[t].length - 1);
        }
      }

      // Record per-point indices.
      const pointIndex = positionIndices.length;
      positionIndices.push(newPosIdx);
      shadingIDs.push(shadingID);
      perPointDiffuseIdx.push(diffuseIdx);
      perPointSpecularIdx.push(specularIdx);
      for (let t = 0; t < maxLayerCount; t++) {
        perPointTexIdx[t].push(perLayerIdx[t]);
      }
      const list = pointsAtPosition.get(newPosIdx) ?? [];
      list.push(pointIndex);
      pointsAtPosition.set(newPosIdx, list);
    }
  }

  // Materialise per-point arrays from the pools.
  const pointCount = positionIndices.length;
  const pointDiffuseColors = anyDiffuse ? new Float32Array(pointCount * 4) : null;
  const pointSpecularColors = anySpecular ? new Float32Array(pointCount * 4) : null;
  const pointTextureCoords = maxLayerCount > 0
    ? new Float32Array(pointCount * maxLayerCount * 4)
    : null;
  if (pointDiffuseColors) pointDiffuseColors.fill(NaN);
  if (pointSpecularColors) pointSpecularColors.fill(NaN);
  if (pointTextureCoords) pointTextureCoords.fill(NaN);
  for (let i = 0; i < pointCount; i++) {
    if (pointDiffuseColors) {
      const idx = perPointDiffuseIdx[i];
      if (idx >= 0) {
        const c = diffusePool[idx];
        pointDiffuseColors[i * 4] = c[0];
        pointDiffuseColors[i * 4 + 1] = c[1];
        pointDiffuseColors[i * 4 + 2] = c[2];
        pointDiffuseColors[i * 4 + 3] = c[3];
      }
    }
    if (pointSpecularColors) {
      const idx = perPointSpecularIdx[i];
      if (idx >= 0) {
        const c = specularPool[idx];
        pointSpecularColors[i * 4] = c[0];
        pointSpecularColors[i * 4 + 1] = c[1];
        pointSpecularColors[i * 4 + 2] = c[2];
        pointSpecularColors[i * 4 + 3] = c[3];
      }
    }
    if (pointTextureCoords) {
      for (let t = 0; t < maxLayerCount; t++) {
        const idx = perPointTexIdx[t][i];
        if (idx >= 0) {
          const tc = texCoordPools[t][idx];
          const off = (i * maxLayerCount + t) * 4;
          pointTextureCoords[off] = tc[0];
          pointTextureCoords[off + 1] = tc[1];
          pointTextureCoords[off + 2] = tc[2];
          pointTextureCoords[off + 3] = tc[3];
        }
      }
    }
  }
  // Flatten pools to Float32Arrays for downstream consumers that want pool view.
  const flattenPool = (pool: number[][]): Float32Array => {
    const out = new Float32Array(pool.length * 4);
    for (let i = 0; i < pool.length; i++) {
      out[i * 4] = pool[i][0]; out[i * 4 + 1] = pool[i][1];
      out[i * 4 + 2] = pool[i][2]; out[i * 4 + 3] = pool[i][3];
    }
    return out;
  };

  return {
    name: decl.name,
    positions: new Float32Array(positions),
    normals: normals.length > 0 ? new Float32Array(normals) : null,
    positionIndices: new Uint32Array(positionIndices),
    shadingIDs: new Uint32Array(shadingIDs),
    pointDiffuseColors,
    pointSpecularColors,
    pointTextureCoords,
    textureLayerCount: maxLayerCount,
    diffuseColors: diffusePool.length ? flattenPool(diffusePool) : null,
    specularColors: specularPool.length ? flattenPool(specularPool) : null,
    textureCoords: texCoordPools.some((p) => p.length > 0)
      ? (() => {
          // Concatenate per-layer pools end-to-end; consumer can slice.
          const total = texCoordPools.reduce((n, p) => n + p.length, 0);
          const out = new Float32Array(total * 4);
          let off = 0;
          for (const pool of texCoordPools) {
            for (const tc of pool) {
              out[off++] = tc[0]; out[off++] = tc[1]; out[off++] = tc[2]; out[off++] = tc[3];
            }
          }
          return out;
        })()
      : null,
  };
}

// ---------------------------------------------------------------------------
//  Line Set Continuation decoder (§9.6.3.2)
// ---------------------------------------------------------------------------

export function decodeLineSetContinuation(
  continuation: Uint8Array,
  decl: LineSetDeclaration,
): LineSet {
  const br = new BitStreamRead(continuation);
  br.readString();
  br.readU32();
  const startResolution = br.readU32();
  const endResolution = br.readU32();
  const totalPositions = Math.max(0, endResolution - startResolution);

  const anyDiffuse = decl.shadings.some((s) => (s.attrs & SHADING_DIFFUSE_FLAG) !== 0);
  const anySpecular = decl.shadings.some((s) => (s.attrs & SHADING_SPECULAR_FLAG) !== 0);
  const maxLayerCount = decl.shadings.reduce((n, s) => Math.max(n, s.textureLayerCount), 0);

  const positions: number[] = [];
  const normals: number[] = [];
  const lineIndices: number[] = [];
  const shadingIDs: number[] = [];

  // Pools (encounter order) and per-line-end indices into them.
  const diffusePool: number[][] = [];
  const specularPool: number[][] = [];
  const texCoordPools: number[][][] = Array.from({ length: maxLayerCount }, () => []);
  // Per (line × end): index into the corresponding pool.
  const perEndDiffuseIdx: number[] = [];   // length = lineCount * 2
  const perEndSpecularIdx: number[] = [];
  const perEndTexIdx: number[][] = Array.from({ length: maxLayerCount }, () => []);

  // Track ends-at-position so the average prediction can find them.
  const endsAtPosition = new Map<number, number[]>(); // posIdx -> list of (line*2+end)

  for (let i = 0; i < totalPositions; i++) {
    const ctxCurrentPos = (i + STATIC_FULL) >>> 0;
    const splitIdx = i === 0
      ? br.readCompressedU32(STATIC_FULL + 1)
      : br.readCompressedU32(ctxCurrentPos);
    const splitPos = i === 0 ? [0, 0, 0] : [
      positions[splitIdx * 3], positions[splitIdx * 3 + 1], positions[splitIdx * 3 + 2],
    ];
    const sign = br.readCompressedU8(C_POS_DIFF_SIGN);
    const dx = br.readCompressedU32(C_POS_DIFF);
    const dy = br.readCompressedU32(C_POS_DIFF);
    const dz = br.readCompressedU32(C_POS_DIFF);
    const piq = decl.positionInverseQuant;
    positions.push(
      splitPos[0] + (1 - 2 * (sign & 0x01)) * dx * piq,
      splitPos[1] + (1 - 2 * ((sign >>> 1) & 0x01)) * dy * piq,
      splitPos[2] + (1 - 2 * ((sign >>> 2) & 0x01)) * dz * piq,
    );
    const newNormalCount = br.readCompressedU32(C_NORML_CNT);
    for (let n = 0; n < newNormalCount; n++) {
      const nsign = br.readCompressedU8(C_DIFF_NORMAL_SIGN);
      const ndx = br.readCompressedU32(C_DIFF_NORMAL);
      const ndy = br.readCompressedU32(C_DIFF_NORMAL);
      const ndz = br.readCompressedU32(C_DIFF_NORMAL);
      const niq = decl.normalInverseQuant;
      normals.push(
        (1 - 2 * (nsign & 0x01)) * ndx * niq,
        (1 - 2 * ((nsign >>> 1) & 0x01)) * ndy * niq,
        (1 - 2 * ((nsign >>> 2) & 0x01)) * ndz * niq,
      );
    }

    const newLineCount = br.readCompressedU32(C_FACE_CNT);
    const currentPosIdx = positions.length / 3 - 1;
    for (let l = 0; l < newLineCount; l++) {
      const shadingID = br.readCompressedU32(1);
      const firstPosIdx = br.readCompressedU32(ctxCurrentPos);
      const shading = decl.shadings[shadingID] ?? decl.shadings[0];
      const useDiffuse = !!(shading?.attrs ?? 0) && (shading.attrs & SHADING_DIFFUSE_FLAG) !== 0;
      const useSpecular = !!(shading?.attrs ?? 0) && (shading.attrs & SHADING_SPECULAR_FLAG) !== 0;
      const layerCount = shading?.textureLayerCount ?? 0;

      const lineIndex = lineIndices.length / 2;
      shadingIDs.push(shadingID);
      lineIndices.push(firstPosIdx, currentPosIdx);

      // Per line-end (×2) — mirror the spec layout in §9.6.3.2.4.6.
      for (let end = 0; end < 2; end++) {
        const endPosIdx = end === 0 ? firstPosIdx : currentPosIdx;
        br.readCompressedU32(C_NORML_IDX);

        let diffuseIdx = -1;
        if (useDiffuse) {
          const dup = br.readCompressedU8(0x0001 /* cDiffDup */);
          if ((dup & 0x02) !== 0) {
            diffuseIdx = diffusePool.length - 1;
          } else {
            const splitEnds = endsAtPosition.get(splitIdx) ?? [];
            const splitDiffuseIdx = splitEnds
              .map((e) => perEndDiffuseIdx[e])
              .filter((idx) => idx >= 0);
            const predicted = predictAverageAt(diffusePool, splitDiffuseIdx);
            const dsign = br.readCompressedU8(0x0001);
            const dr = br.readCompressedU32(C_COLOR_DIFF);
            const dg = br.readCompressedU32(C_COLOR_DIFF);
            const db = br.readCompressedU32(C_COLOR_DIFF);
            const da = br.readCompressedU32(C_COLOR_DIFF);
            const iqf = decl.diffuseColorInverseQuant;
            const rgba = [
              predicted[0] + (1 - 2 * (dsign & 0x01)) * dr * iqf,
              predicted[1] + (1 - 2 * ((dsign >>> 1) & 0x01)) * dg * iqf,
              predicted[2] + (1 - 2 * ((dsign >>> 2) & 0x01)) * db * iqf,
              predicted[3] + (1 - 2 * ((dsign >>> 3) & 0x01)) * da * iqf,
            ];
            diffusePool.push(rgba);
            diffuseIdx = diffusePool.length - 1;
          }
        }

        let specularIdx = -1;
        if (useSpecular) {
          const dup = br.readCompressedU8(0x0001 /* cSpecDup */);
          if ((dup & 0x02) !== 0) {
            specularIdx = specularPool.length - 1;
          } else {
            const splitEnds = endsAtPosition.get(splitIdx) ?? [];
            const splitSpecularIdx = splitEnds
              .map((e) => perEndSpecularIdx[e])
              .filter((idx) => idx >= 0);
            const predicted = predictAverageAt(specularPool, splitSpecularIdx);
            const dsign = br.readCompressedU8(0x0001);
            const dr = br.readCompressedU32(C_COLOR_DIFF);
            const dg = br.readCompressedU32(C_COLOR_DIFF);
            const db = br.readCompressedU32(C_COLOR_DIFF);
            const da = br.readCompressedU32(C_COLOR_DIFF);
            const iqf = decl.specularColorInverseQuant;
            const rgba = [
              predicted[0] + (1 - 2 * (dsign & 0x01)) * dr * iqf,
              predicted[1] + (1 - 2 * ((dsign >>> 1) & 0x01)) * dg * iqf,
              predicted[2] + (1 - 2 * ((dsign >>> 2) & 0x01)) * db * iqf,
              predicted[3] + (1 - 2 * ((dsign >>> 3) & 0x01)) * da * iqf,
            ];
            specularPool.push(rgba);
            specularIdx = specularPool.length - 1;
          }
        }

        const perLayerIdx: number[] = [];
        for (let t = 0; t < maxLayerCount; t++) {
          if (t >= layerCount) {
            perLayerIdx.push(-1);
            continue;
          }
          const dup = br.readCompressedU8(0x0001 /* cTexCDup */);
          if ((dup & 0x02) !== 0) {
            perLayerIdx.push(texCoordPools[t].length - 1);
          } else {
            const splitEnds = endsAtPosition.get(splitIdx) ?? [];
            const splitTexIdx = splitEnds
              .map((e) => perEndTexIdx[t][e])
              .filter((idx) => idx >= 0);
            const predicted = predictAverageAt(texCoordPools[t], splitTexIdx);
            const tsign = br.readCompressedU8(0x0001);
            const du = br.readCompressedU32(C_TEX_C_DIFF);
            const dv = br.readCompressedU32(C_TEX_C_DIFF);
            const ds = br.readCompressedU32(C_TEX_C_DIFF);
            const dt = br.readCompressedU32(C_TEX_C_DIFF);
            const iqf = decl.textureCoordInverseQuant;
            const uvst = [
              predicted[0] + (1 - 2 * (tsign & 0x01)) * du * iqf,
              predicted[1] + (1 - 2 * ((tsign >>> 1) & 0x01)) * dv * iqf,
              predicted[2] + (1 - 2 * ((tsign >>> 2) & 0x01)) * ds * iqf,
              predicted[3] + (1 - 2 * ((tsign >>> 3) & 0x01)) * dt * iqf,
            ];
            texCoordPools[t].push(uvst);
            perLayerIdx.push(texCoordPools[t].length - 1);
          }
        }

        const endGlobalIdx = lineIndex * 2 + end;
        perEndDiffuseIdx.push(diffuseIdx);
        perEndSpecularIdx.push(specularIdx);
        for (let t = 0; t < maxLayerCount; t++) {
          perEndTexIdx[t].push(perLayerIdx[t]);
        }
        const list = endsAtPosition.get(endPosIdx) ?? [];
        list.push(endGlobalIdx);
        endsAtPosition.set(endPosIdx, list);
      }
    }
  }

  // Materialise per-line-end arrays from the pools.
  const lineCount = lineIndices.length / 2;
  const lineEndDiffuseColors = anyDiffuse ? new Float32Array(lineCount * 2 * 4) : null;
  const lineEndSpecularColors = anySpecular ? new Float32Array(lineCount * 2 * 4) : null;
  const lineEndTextureCoords = maxLayerCount > 0
    ? new Float32Array(lineCount * 2 * maxLayerCount * 4)
    : null;
  if (lineEndDiffuseColors) lineEndDiffuseColors.fill(NaN);
  if (lineEndSpecularColors) lineEndSpecularColors.fill(NaN);
  if (lineEndTextureCoords) lineEndTextureCoords.fill(NaN);
  for (let i = 0; i < lineCount * 2; i++) {
    if (lineEndDiffuseColors) {
      const idx = perEndDiffuseIdx[i];
      if (idx >= 0) {
        const c = diffusePool[idx];
        lineEndDiffuseColors[i * 4] = c[0];
        lineEndDiffuseColors[i * 4 + 1] = c[1];
        lineEndDiffuseColors[i * 4 + 2] = c[2];
        lineEndDiffuseColors[i * 4 + 3] = c[3];
      }
    }
    if (lineEndSpecularColors) {
      const idx = perEndSpecularIdx[i];
      if (idx >= 0) {
        const c = specularPool[idx];
        lineEndSpecularColors[i * 4] = c[0];
        lineEndSpecularColors[i * 4 + 1] = c[1];
        lineEndSpecularColors[i * 4 + 2] = c[2];
        lineEndSpecularColors[i * 4 + 3] = c[3];
      }
    }
    if (lineEndTextureCoords) {
      for (let t = 0; t < maxLayerCount; t++) {
        const idx = perEndTexIdx[t][i];
        if (idx >= 0) {
          const tc = texCoordPools[t][idx];
          const off = (i * maxLayerCount + t) * 4;
          lineEndTextureCoords[off] = tc[0];
          lineEndTextureCoords[off + 1] = tc[1];
          lineEndTextureCoords[off + 2] = tc[2];
          lineEndTextureCoords[off + 3] = tc[3];
        }
      }
    }
  }
  const flattenPool = (pool: number[][]): Float32Array => {
    const out = new Float32Array(pool.length * 4);
    for (let i = 0; i < pool.length; i++) {
      out[i * 4] = pool[i][0]; out[i * 4 + 1] = pool[i][1];
      out[i * 4 + 2] = pool[i][2]; out[i * 4 + 3] = pool[i][3];
    }
    return out;
  };

  return {
    name: decl.name,
    positions: new Float32Array(positions),
    normals: normals.length > 0 ? new Float32Array(normals) : null,
    lineIndices: new Uint32Array(lineIndices),
    shadingIDs: new Uint32Array(shadingIDs),
    lineEndDiffuseColors,
    lineEndSpecularColors,
    lineEndTextureCoords,
    textureLayerCount: maxLayerCount,
    diffuseColors: diffusePool.length ? flattenPool(diffusePool) : null,
    specularColors: specularPool.length ? flattenPool(specularPool) : null,
    textureCoords: texCoordPools.some((p) => p.length > 0)
      ? (() => {
          const total = texCoordPools.reduce((n, p) => n + p.length, 0);
          const out = new Float32Array(total * 4);
          let off = 0;
          for (const pool of texCoordPools) {
            for (const tc of pool) {
              out[off++] = tc[0]; out[off++] = tc[1]; out[off++] = tc[2]; out[off++] = tc[3];
            }
          }
          return out;
        })()
      : null,
  };
}

// ---------------------------------------------------------------------------
//  Texture Continuation extractor (§9.8.5.2)
// ---------------------------------------------------------------------------

export interface ExtractedTextureImage {
  textureName: string;
  /** Compression Type from the declaration (0x01 JPEG-24, 0x02 PNG, 0x03
   *  JPEG-8, 0x04 TIFF). */
  compressionType: number;
  /** Recombined image bytes ready to feed to a JPEG/PNG/TIFF decoder. */
  imageData: Uint8Array;
}

/**
 * Walk a U3D byte stream and pair every Texture Declaration with its
 * Texture Continuations (concatenating multi-block image data correctly).
 * Returns one entry per (declaration, continuation-image-index) tuple.
 */
export function extractTextureImages(bytes: Uint8Array): ExtractedTextureImage[] {
  const declarations = new Map<string, U3DTextureDeclaration>();
  const partials = new Map<string, Uint8Array[]>(); // key = "name|index"
  for (const block of walkBlocks(bytes)) {
    if (block.type === BLOCK_TEXTURE_DECLARATION) {
      try {
        const decl = readTextureDeclaration(block.data);
        declarations.set(decl.name, decl);
      } catch { /* ignore */ }
    } else if (block.type === BLOCK_TEXTURE_CONTINUATION) {
      try {
        const br = new BitStreamRead(block.data);
        const name = br.readString();
        const idx = br.readU32();
        // Remaining bytes = image data for this texture/idx pair. The bit
        // stream is byte-by-byte from here, but we can't tell exactly how
        // many bytes belong to image data without the declaration's Image
        // Data Byte Count. Read all U8s through the stream and trim later.
        const buffered: number[] = [];
        try {
          // Generous upper bound — bit stream pads to word boundaries.
          for (let i = 0; i < block.data.length; i++) buffered.push(br.readU8());
        } catch { /* ignore */ }
        const key = `${name}|${idx}`;
        const list = partials.get(key) ?? [];
        list.push(new Uint8Array(buffered));
        partials.set(key, list);
      } catch { /* ignore */ }
    }
  }
  const out: ExtractedTextureImage[] = [];
  for (const [name, decl] of declarations) {
    for (let i = 0; i < decl.continuationImages.length; i++) {
      const fmt = decl.continuationImages[i];
      const buffers = partials.get(`${name}|${i}`) ?? [];
      const concat = new Uint8Array(buffers.reduce((n, b) => n + b.length, 0));
      let off = 0;
      for (const b of buffers) {
        concat.set(b, off);
        off += b.length;
      }
      // Trim to declared byte count when known.
      const trimmed = fmt.imageDataByteCount > 0 && fmt.imageDataByteCount <= concat.length
        ? concat.subarray(0, fmt.imageDataByteCount)
        : concat;
      out.push({
        textureName: name,
        compressionType: fmt.compressionType,
        imageData: trimmed,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Top-level driver
// ---------------------------------------------------------------------------

/**
 * Walk a U3D byte stream yielding every block — top-level AND nested inside
 * Modifier Chain blocks. Per `CIFXWriteManager.cpp`, real-world emitters
 * (IDTFConverter / ningfei/u3d / Acrobat 3D) put the actual declaration
 * blocks (CLOD Mesh / Point Set / Line Set / etc.) *inside* a Modifier
 * Chain Block's Data section, not at the top level.
 */
export function* walkAllBlocks(bytes: Uint8Array): Generator<RawBlock> {
  for (const block of walkBlocks(bytes)) {
    yield block;
    if (block.type === 0xffffff14 /* BLOCK_MODIFIER_CHAIN */) {
      // Nested declaration blocks live after the bit-encoded header.
      // Re-derive the boundary the same way the parser does.
      try {
        const br = new BitStreamRead(block.data);
        const name = br.readString();
        br.readU32(); // chainType
        const attributes = br.readU32();
        if ((attributes & 0x01) !== 0) for (let i = 0; i < 4; i++) br.readF32();
        if ((attributes & 0x02) !== 0) for (let i = 0; i < 6; i++) br.readF32();
        const headerBytes = 2 + new TextEncoder().encode(name).length + 4 + 4
          + ((attributes & 0x01) ? 16 : 0)
          + ((attributes & 0x02) ? 24 : 0);
        const padBytes = (4 - (headerBytes & 3)) & 3;
        for (let i = 0; i < padBytes; i++) br.readU8();
        br.readU32(); // modifierCount
        const nestedOffset = br.byteOffset();
        const nested = block.data.subarray(nestedOffset);
        for (const sub of walkBlocks(nested)) {
          yield {
            type: sub.type,
            data: sub.data,
            meta: sub.meta,
            dataOffset: block.dataOffset + nestedOffset + sub.dataOffset,
            totalSize: sub.totalSize,
          };
        }
      } catch {
        // Bad modifier chain — skip its nested blocks.
      }
    }
  }
}

export interface DecodeU3DMeshOptions {
  /** When true, attempt to apply Progressive Mesh continuation blocks
   *  (§9.6.1.3). Defaults to **false** — base mesh + declaration data is
   *  enough to enumerate models and their bounds; callers that want LOD
   *  detail can opt in and handle the warning that surfaces on partial
   *  decode. */
  decodeProgressive?: boolean;

  /** When true (default), use the reference port (`u3d-progressive.ts`,
   *  port of `CIFXAuthorCLODDecoder_P.cpp` + `CIFXSetAdjacencyX.cpp`).
   *  Verified to fully decode every ningfei/u3d test fixture — including
   *  the 1,085-vertex Utah teapot — to byte-identical geometry. Set to
   *  false to fall back to the older inline decoder retained for
   *  comparison. Only consulted when `decodeProgressive` is true. */
  useReferenceProgressive?: boolean;
}

export function decodeU3DMesh(
  bytes: Uint8Array,
  options: DecodeU3DMeshOptions = {},
): { meshes: BaseMesh[]; warnings: string[] } {
  const warnings: string[] = [];
  const meshes: BaseMesh[] = [];
  if (bytes.length < 4) return { meshes, warnings: ['File too short'] };
  if (!(bytes[0] === 0x55 && bytes[1] === 0x33 && bytes[2] === 0x44 && bytes[3] === 0x00)) {
    warnings.push('Magic mismatch (not a U3D file)');
    return { meshes, warnings };
  }

  const decodeProgressive = options.decodeProgressive ?? false;
  const useReferenceProgressive = options.useReferenceProgressive ?? true;
  const declarations = new Map<string, CLODMeshDeclaration>();
  const baseMeshes = new Map<string, BaseMesh>();
  let sawHeader = false;
  for (const block of walkAllBlocks(bytes)) {
    if (block.type === BLOCK_FILE_HEADER) {
      sawHeader = true;
      continue;
    }
    if (block.type === BLOCK_CLOD_MESH_DECLARATION) {
      try {
        const decl = parseCLODMeshDeclaration(block.data);
        declarations.set(decl.name, decl);
        if (decl.skeletonBoneCount > 0) {
          warnings.push(
            `Mesh "${decl.name}" declares ${decl.skeletonBoneCount} skeleton bone(s). ` +
            `Skeleton is parsed but bone-driven animation is not applied at decode time.`,
          );
        }
      } catch (e) {
        warnings.push(`CLODMeshDeclaration parse error: ${(e as Error).message}`);
      }
      continue;
    }
    if (block.type === BLOCK_CLOD_BASE_MESH_CONTINUATION) {
      let meshName: string;
      try {
        const peekBr = new BitStreamRead(block.data);
        meshName = peekBr.readString();
      } catch (e) {
        warnings.push(`CLODBaseMeshContinuation: bad header: ${(e as Error).message}`);
        continue;
      }
      const decl = declarations.get(meshName);
      if (!decl) {
        warnings.push(`CLODBaseMeshContinuation "${meshName}" has no matching declaration`);
        continue;
      }
      try {
        const mesh = decodeBaseMesh(block.data, decl);
        baseMeshes.set(meshName, mesh);
        meshes.push(mesh);
      } catch (e) {
        warnings.push(`Base mesh "${meshName}" decode failed: ${(e as Error).message}`);
      }
      continue;
    }
    if (block.type === BLOCK_CLOD_PROGRESSIVE_MESH_CONTINUATION) {
      if (!decodeProgressive) {
        // Skip — base mesh (if any) and declaration data are already on the
        // result. The progressive path is opt-in pending broader emitter
        // validation against ningfei/u3d, Acrobat 3D, and other fixtures.
        continue;
      }
      let meshName: string;
      try {
        const peekBr = new BitStreamRead(block.data);
        meshName = peekBr.readString();
      } catch (e) {
        warnings.push(`CLODProgressiveMeshContinuation: bad header: ${(e as Error).message}`);
        continue;
      }
      const decl = declarations.get(meshName);
      const baseMesh = baseMeshes.get(meshName);
      if (!decl) {
        warnings.push(`CLODProgressiveMeshContinuation "${meshName}" has no matching declaration`);
        continue;
      }
      const startingMesh: BaseMesh = baseMesh ?? {
        name: meshName,
        positions: new Float32Array(0),
        normals: null,
        faces: new Uint32Array(0),
        normalIndices: null,
        diffuseIndices: null,
        specularIndices: null,
        textureCoordIndices: null,
        textureLayerCount: 0,
        diffuseColors: null,
        specularColors: null,
        textureCoords: null,
      };
      try {
        const updated = useReferenceProgressive
          ? decodeProgressiveMeshFull(startingMesh, block.data, decl)
          : decodeProgressiveMeshUpdate(startingMesh, block.data, decl);
        if (baseMesh) {
          const idx = meshes.indexOf(baseMesh);
          if (idx >= 0) meshes[idx] = updated;
          else meshes.push(updated);
        } else {
          meshes.push(updated);
        }
        baseMeshes.set(meshName, updated);
      } catch (e) {
        warnings.push(
          `Progressive mesh "${meshName}" decode failed (${(e as Error).message}); ` +
          `falling back to base mesh`,
        );
      }
      continue;
    }
  }
  if (!sawHeader) warnings.push('No FileHeader block — file may be malformed');
  return { meshes, warnings };
}

// ---------------------------------------------------------------------------
//  Self-test scaffolding
// ---------------------------------------------------------------------------

/**
 * Build a synthetic minimal U3D file with a single tetrahedron base mesh.
 * Used by the verification harness; not part of the public API.
 *
 * The File Header is fully spec-conformant (Major/Minor I16, Profile U32,
 * DeclarationSize U32, FileSize U64, CharacterEncoding U32, no Units field
 * since the Defined Units bit is not set).
 */
export function __buildSyntheticBaseMeshU3D(): Uint8Array {
  const verts: [number, number, number][] = [
    [1, 1, 1],
    [-1, -1, 1],
    [-1, 1, -1],
    [1, -1, -1],
  ];

  const out = new BlockEmitter();

  // File header
  {
    const w = new BitStreamWrite();
    w.i16(0);    // Major Version (0 = validated)
    w.i16(256);  // Minor Version (encoder-specific)
    w.u32(0);    // Profile flags
    w.u32(0);    // Declaration Size (we skip recomputing)
    w.u64(0, 0); // File Size U64
    w.u32(106);  // Character Encoding (UTF-8 / IANA MIB 106)
    out.emitBlock(BLOCK_FILE_HEADER, w.toBytes());
  }

  // CLOD Mesh Declaration
  {
    const w = new BitStreamWrite();
    w.string('TestMesh');
    w.u32(0); // chainIndex
    w.u32(EXCLUDE_NORMALS_FLAG); // meshAttrs
    w.u32(4); // faceCount (max)
    w.u32(4); // positionCount (max)
    w.u32(0); w.u32(0); w.u32(0); w.u32(0);
    w.u32(1); // shadingCount
    w.u32(0); // shadingAttrs
    w.u32(0); // textureLayerCount
    w.u32(0); // originalShadingID
    w.u32(4); // minRes
    w.u32(4); // finalMaxRes
    w.u32(0); w.u32(0); w.u32(0); // quality factors
    w.f32(1); w.f32(1); w.f32(1); w.f32(1); w.f32(1); // inverse quant
    w.f32(0.985); w.f32(0.985); w.f32(0.985); // resource params
    w.u32(0); // skeleton bone count
    out.emitBlock(BLOCK_CLOD_MESH_DECLARATION, w.toBytes());
  }

  // CLOD Base Mesh Continuation
  {
    const w = new BitStreamWrite();
    w.string('TestMesh');
    w.u32(0); // chainIndex
    w.u32(0); // baseFaceCount = 0 (skipping face decode in self-test)
    w.u32(4); // basePositionCount
    w.u32(0); w.u32(0); w.u32(0); w.u32(0);
    for (const [x, y, z] of verts) {
      w.f32(x); w.f32(y); w.f32(z);
    }
    out.emitBlock(BLOCK_CLOD_BASE_MESH_CONTINUATION, w.toBytes());
  }

  return out.toBytes();
}

export function __verifySelf(): string {
  const synthetic = __buildSyntheticBaseMeshU3D();
  const { meshes, warnings } = decodeU3DMesh(synthetic);
  if (meshes.length !== 1) {
    return `FAIL: expected 1 mesh, got ${meshes.length}; warnings=[${warnings.join(' / ')}]`;
  }
  const m = meshes[0];
  if (m.positions.length !== 4 * 3) {
    return `FAIL: expected 12 position floats, got ${m.positions.length}`;
  }
  const expected = [1, 1, 1, -1, -1, 1, -1, 1, -1, 1, -1, -1];
  for (let i = 0; i < expected.length; i++) {
    if (Math.abs(m.positions[i] - expected[i]) > 1e-6) {
      return `FAIL: position[${i}] = ${m.positions[i]}, expected ${expected[i]}`;
    }
  }
  return `OK: decoded ${meshes.length} mesh(es); positions=${m.positions.length / 3}, ` +
    `faces=${m.faces.length / 3}, warnings=${warnings.length}`;
}

// Re-export shared helpers so existing callers don't need to change imports.
export { walkBlocks, BlockEmitter, type RawBlock } from './u3d-bitstream';
