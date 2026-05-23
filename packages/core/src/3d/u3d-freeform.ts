/**
 * U3D Free-Form Curve and Surface Extension — ECMA-363 §11.
 *
 * Decodes the optional NURBS / Bezier surface extension that the spec adds
 * via the New Object Type extensibility mechanism (§9.4.5–§9.4.6). The
 * extension is identified by its New Object Type Name "Free-Form Object"
 * and Extension ID GUID `{0x95467df, 0xee24, 0x4c59,
 *  {0x9a, 0xa5, 0x76, 0x8e, 0x39, 0xe2, 0x68, 0xde}}`.
 *
 * Coverage:
 *   - §11.5 Free-Form Object Declaration       ✓ (parseFreeFormDeclaration)
 *   - §11.6 Free-Form Object Continuation      ✓ (decodeFreeFormContinuation)
 *     including Surface Description (§11.6.5),
 *     Face Description (§11.6.7) with trim curve loops,
 *     Edge Description (§11.6.9) with first/second face linkage.
 *   - Bezier and B-Spline basis evaluation (§11.3 architecture).
 *
 * The continuation is the complex part: every surface carries its own knot
 * arrays (uniform / general; F32 / F64), control point arrays (positions,
 * optional colors, optional texcoords, optional weights), and a list of
 * Faces — each Face is a list of Trim Curve Loops, each Loop is a list of
 * Trim Curve Segments. Edges associate a (loop, segment, range) on this
 * face with the same on a previously-declared face.
 *
 * Normals are not stored — callers compute them via `evaluateSurfaceNormal`
 * by partial-differentiating the surface.
 */

import {
  BitStreamRead,
  STATIC_FULL,
  walkBlocks,
} from './u3d-bitstream';
import {
  isNewObjectBlock,
  type U3DNewObjectType,
} from './u3d-parser';

// ---------------------------------------------------------------------------
//  Spec constants
// ---------------------------------------------------------------------------

export const FREEFORM_EXTENSION_GUID = '095467df-ee24-4c59-9aa5-768e39e268de';

/** Free-Form Attributes (§11.5.3). */
export const FREEFORM_ATTR_DOUBLE_KNOTS = 0x00000001;
export const FREEFORM_ATTR_DOUBLE_WEIGHTS = 0x00000002;
export const FREEFORM_ATTR_DOUBLE_CURVE_CONTROL_POINTS = 0x00000004;

/** Surface Attributes (§11.6.5.1). */
export const SURFACE_ATTR_NON_RATIONAL = 0x00000001;
export const SURFACE_ATTR_BEZIER = 0x00000002;
export const SURFACE_ATTR_UNIFORM_U = 0x00000004;
export const SURFACE_ATTR_UNIFORM_V = 0x00000008;
export const SURFACE_ATTR_INDEPENDENT_KNOTS = 0x00000010;

/** Independent Knot Attributes (§11.6.5.8). */
export const IKA_UNIFORM_U_POSITION = 0x00000001;
export const IKA_UNIFORM_V_POSITION = 0x00000002;
export const IKA_UNIFORM_U_DIFFUSE = 0x00000004;
export const IKA_UNIFORM_V_DIFFUSE = 0x00000008;
export const IKA_UNIFORM_U_SPECULAR = 0x00000010;
export const IKA_UNIFORM_V_SPECULAR = 0x00000020;

/** Tex Coord Knot Attributes (§11.6.5.15). */
export const TCKA_UNIFORM_U_TEXCOORD = 0x00000001;
export const TCKA_UNIFORM_V_TEXCOORD = 0x00000002;

/** Trim Curve Segment Attributes (§11.6.7.2.2.1). */
export const TCSA_NON_RATIONAL = 0x00000001;
export const TCSA_BEZIER = 0x00000002;
export const TCSA_BSPLINE = 0x00000004;
export const TCSA_NATURAL_BOUNDARY_MIN_U = 0x00000008;
export const TCSA_NATURAL_BOUNDARY_MAX_U = 0x00000010;
export const TCSA_NATURAL_BOUNDARY_MIN_V = 0x00000020;
export const TCSA_NATURAL_BOUNDARY_MAX_V = 0x00000040;
export const TCSA_UNIFORM_KNOT = 0x00000800;

// ---------------------------------------------------------------------------
//  Public types
// ---------------------------------------------------------------------------

export interface FreeFormShadingDescription {
  attrs: number;
  textureLayerCount: number;
  textureCoordDims: number[];
  /** Original Shading ID (informative). */
  originalShadingID: number;
}

export interface FreeFormDeclaration {
  name: string;
  chainIndex: number;
  /** OR-combined `FREEFORM_ATTR_*` flags. */
  attributes: number;
  surfaceCount: number;
  faceCount: number;
  edgeCount: number;
  shadings: FreeFormShadingDescription[];
  /** Skeleton bone count (per the inline Skeleton Description). */
  skeletonBoneCount: number;
}

export interface KnotEntry {
  /** Number of times this knot value should appear in the expanded array. */
  multiplicity: number;
  value: number;
}

/** When the Uniform bit is set, only `[min, max]` is stored; the rest of
 *  the array is uniformly spaced and has multiplicity 1. */
export interface UniformKnots {
  uniform: true;
  min: number;
  max: number;
}

export interface GeneralKnots {
  uniform: false;
  knots: KnotEntry[];
}

export type KnotArray = UniformKnots | GeneralKnots;

export interface SurfaceControlPoint {
  position: { x: number; y: number; z: number };
  diffuseColor?: { r: number; g: number; b: number; a: number };
  specularColor?: { r: number; g: number; b: number; a: number };
  /** One entry per texture layer; each entry has `dim` floats. */
  textureCoords?: number[][];
  /** Absent for non-rational surfaces; defaults to 1.0 there. */
  weight?: number;
}

export interface CurveControlPoint {
  u: number;
  v: number;
  weight?: number;
}

export interface TrimCurveSegment {
  attributes: number;
  /** Degree of the trim curve in parameter T. Absent if any natural-boundary bit is set. */
  degree?: number;
  knotsT?: KnotArray;
  controlPoints?: CurveControlPoint[];
}

export interface TrimCurveLoop {
  segments: TrimCurveSegment[];
}

export interface FaceDescription {
  loops: TrimCurveLoop[];
}

export interface EdgeRange {
  loopIndex: number;
  trimCurveSegmentIndex: number;
  rangeStart: number;
  rangeStop: number;
}

export interface EdgeDescription {
  /** Range on the *current* (i.e. owning) face. */
  first: EdgeRange;
  /** Index of the second face — must be < current face index. */
  secondFaceIndex: number;
  /** Range on the second face. */
  second: EdgeRange;
}

export interface SurfaceDescription {
  attributes: number;
  shadingID: number;
  degreeU: number;
  degreeV: number;
  knotsU: KnotArray;
  knotsV: KnotArray;
  /** Per Independent Knot Attributes — present only when `0x10` is set. */
  independentKnots?: {
    attrs: number;
    knotsUPosition: KnotArray;
    knotsVPosition: KnotArray;
    knotsUDiffuse?: KnotArray;
    knotsVDiffuse?: KnotArray;
    knotsUSpecular?: KnotArray;
    knotsVSpecular?: KnotArray;
    texCoordKnotAttributes?: number;
    knotsUTexCoord?: KnotArray[];
    knotsVTexCoord?: KnotArray[];
  };
  controlPointCountU: number;
  controlPointCountV: number;
  /** Length = controlPointCountU * controlPointCountV; ordering iterates V first. */
  controlPoints: SurfaceControlPoint[];
  faces: FaceDescription[];
  edges: EdgeDescription[];
}

export interface FreeFormObject {
  declaration: FreeFormDeclaration;
  surfaces: SurfaceDescription[];
}

// ---------------------------------------------------------------------------
//  Helpers — knot arrays + control points
// ---------------------------------------------------------------------------

const C_KNOT_CNT = 0x0040;
const C_KNOT_MULT = 0x0041;
const C_SHADING = 1;
const C_KNOT_ATTR = 0x0042;
const C_TC_KNOT_ATTR = 0x0043;
const C_TCL_COUNT = 0x0044;
const C_TCS_COUNT = 0x0045;
const C_TCS_ATTR = 0x0046;
const C_C_DEGR_T = 0x0047;
const C_CP_COUNT_T = 0x0048;
const C_LOOP_INDEX = 0x0049;
const C_TCS_INDEX = 0x004a;

function readKnotArray(br: BitStreamRead, isUniform: boolean, doubleKnots: boolean): KnotArray {
  if (isUniform) {
    if (doubleKnots) {
      const min = br.readF64();
      const max = br.readF64();
      return { uniform: true, min, max };
    }
    const min = br.readF32();
    const max = br.readF32();
    return { uniform: true, min, max };
  }
  const uniqueCount = br.readCompressedU32(C_KNOT_CNT);
  const knots: KnotEntry[] = [];
  for (let i = 0; i < uniqueCount; i++) {
    const multiplicity = br.readCompressedU32(C_KNOT_MULT);
    const value = doubleKnots ? br.readF64() : br.readF32();
    knots.push({ multiplicity, value });
  }
  return { uniform: false, knots };
}

function readCurveControlPoint(br: BitStreamRead, doubleCP: boolean): CurveControlPoint {
  const u = doubleCP ? br.readF64() : br.readF32();
  const v = doubleCP ? br.readF64() : br.readF32();
  return { u, v };
}

function readSurfaceControlPoint(
  br: BitStreamRead,
  decl: FreeFormDeclaration,
  shading: FreeFormShadingDescription,
  isNonRational: boolean,
): SurfaceControlPoint {
  const doubleCP = (decl.attributes & FREEFORM_ATTR_DOUBLE_CURVE_CONTROL_POINTS) !== 0;
  const doubleW = (decl.attributes & FREEFORM_ATTR_DOUBLE_WEIGHTS) !== 0;
  const cp: SurfaceControlPoint = {
    position: doubleCP
      ? { x: br.readF64(), y: br.readF64(), z: br.readF64() }
      : { x: br.readF32(), y: br.readF32(), z: br.readF32() },
  };
  const useDiffuse = (shading.attrs & 0x01) !== 0;
  const useSpecular = (shading.attrs & 0x02) !== 0;
  if (useDiffuse) {
    cp.diffuseColor = {
      r: br.readF32(), g: br.readF32(), b: br.readF32(), a: br.readF32(),
    };
  }
  if (useSpecular) {
    cp.specularColor = {
      r: br.readF32(), g: br.readF32(), b: br.readF32(), a: br.readF32(),
    };
  }
  if (shading.textureLayerCount > 0) {
    const layers: number[][] = [];
    for (let t = 0; t < shading.textureLayerCount; t++) {
      const dim = shading.textureCoordDims[t] ?? 2;
      const coords: number[] = [];
      for (let d = 0; d < dim; d++) coords.push(br.readF32());
      layers.push(coords);
    }
    cp.textureCoords = layers;
  }
  if (!isNonRational) {
    cp.weight = doubleW ? br.readF64() : br.readF32();
  }
  return cp;
}

function readTrimCurveSegment(br: BitStreamRead, doubleCP: boolean): TrimCurveSegment {
  const attributes = br.readCompressedU32(C_TCS_ATTR);
  const isNaturalBoundary =
    (attributes & TCSA_NATURAL_BOUNDARY_MIN_U) !== 0 ||
    (attributes & TCSA_NATURAL_BOUNDARY_MAX_U) !== 0 ||
    (attributes & TCSA_NATURAL_BOUNDARY_MIN_V) !== 0 ||
    (attributes & TCSA_NATURAL_BOUNDARY_MAX_V) !== 0;
  if (isNaturalBoundary) {
    return { attributes };
  }
  const degree = br.readCompressedU32(C_C_DEGR_T);
  const isUniform = (attributes & TCSA_UNIFORM_KNOT) !== 0;
  const knotsT = readKnotArray(br, isUniform, false);
  const cpCountT = br.readCompressedU32(C_CP_COUNT_T);
  const isNonRational = (attributes & TCSA_NON_RATIONAL) !== 0;
  const controlPoints: CurveControlPoint[] = [];
  for (let i = 0; i < cpCountT; i++) {
    const cp = readCurveControlPoint(br, doubleCP);
    if (!isNonRational) cp.weight = br.readF32();
    controlPoints.push(cp);
  }
  return { attributes, degree, knotsT, controlPoints };
}

function readFaceDescription(br: BitStreamRead, doubleCP: boolean): FaceDescription {
  const loopCount = br.readCompressedU32(C_TCL_COUNT);
  const loops: TrimCurveLoop[] = [];
  for (let l = 0; l < loopCount; l++) {
    const segCount = br.readCompressedU32(C_TCS_COUNT);
    const segments: TrimCurveSegment[] = [];
    for (let s = 0; s < segCount; s++) {
      segments.push(readTrimCurveSegment(br, doubleCP));
    }
    loops.push({ segments });
  }
  return { loops };
}

function readEdgeRange(br: BitStreamRead, faceCount: number): EdgeRange {
  const loopIndex = br.readCompressedU32(C_LOOP_INDEX);
  const trimCurveSegmentIndex = br.readCompressedU32(C_TCS_INDEX);
  const rangeStart = br.readF32();
  const rangeStop = br.readF32();
  void faceCount;
  return { loopIndex, trimCurveSegmentIndex, rangeStart, rangeStop };
}

function readEdgeDescription(br: BitStreamRead, faceCount: number): EdgeDescription {
  const first = readEdgeRange(br, faceCount);
  const ctxFace = (faceCount + STATIC_FULL) >>> 0;
  const secondFaceIndex = br.readCompressedU32(ctxFace);
  const second = readEdgeRange(br, faceCount);
  return { first, secondFaceIndex, second };
}

// ---------------------------------------------------------------------------
//  Declaration (§11.5)
// ---------------------------------------------------------------------------

export function parseFreeFormDeclaration(blockData: Uint8Array): FreeFormDeclaration {
  const br = new BitStreamRead(blockData);
  const name = br.readString();
  const chainIndex = br.readU32();
  const attributes = br.readU32();
  const surfaceCount = br.readU32();
  const faceCount = br.readU32();
  const edgeCount = br.readU32();
  const shadingCount = br.readU32();
  const shadings: FreeFormShadingDescription[] = [];
  for (let i = 0; i < shadingCount; i++) {
    const attrs = br.readU32();
    const tlc = br.readU32();
    const dims: number[] = [];
    for (let j = 0; j < tlc; j++) dims.push(br.readU32());
    const originalShadingID = br.readU32();
    shadings.push({ attrs, textureLayerCount: tlc, textureCoordDims: dims, originalShadingID });
  }
  // Skeleton Description (reuse §9.6.1.6)
  let skeletonBoneCount = 0;
  try {
    skeletonBoneCount = br.readU32();
    // Skip per-bone records; we don't surface them on the free-form object.
    for (let i = 0; i < skeletonBoneCount; i++) {
      br.readString();        // bone name
      br.readString();        // parent name
      const boneAttrs = br.readU32();
      br.readF32();           // bone length
      br.readF32(); br.readF32(); br.readF32(); // displacement XYZ
      br.readF32(); br.readF32(); br.readF32(); br.readF32(); // orientation quaternion
      if ((boneAttrs & 0x01) !== 0) {
        br.readU32();         // link count
        br.readF32();         // link length
      }
      if ((boneAttrs & 0x02) !== 0) {
        for (let j = 0; j < 8; j++) br.readF32(); // start + end joint U/V × 2
      }
      for (let j = 0; j < 6; j++) br.readF32();  // rotation constraints
    }
  } catch {
    /* tolerate truncation */
  }
  return { name, chainIndex, attributes, surfaceCount, faceCount, edgeCount, shadings, skeletonBoneCount };
}

// ---------------------------------------------------------------------------
//  Continuation (§11.6)
// ---------------------------------------------------------------------------

export function decodeFreeFormContinuation(
  continuation: Uint8Array,
  decl: FreeFormDeclaration,
): SurfaceDescription[] {
  const br = new BitStreamRead(continuation);
  br.readString();   // free-form object name (binds to declaration)
  br.readU32();      // chain index
  const surfaceStartIndex = br.readU32();
  const surfaceEndIndex = br.readU32();
  const surfaceCount = surfaceEndIndex - surfaceStartIndex;
  const doubleCP = (decl.attributes & FREEFORM_ATTR_DOUBLE_CURVE_CONTROL_POINTS) !== 0;
  void doubleCP;
  const out: SurfaceDescription[] = [];
  for (let s = 0; s < surfaceCount; s++) {
    const attributes = br.readCompressedU32(C_TCS_ATTR);
    const shadingID = br.readCompressedU32(C_SHADING);
    const shading = decl.shadings[shadingID] ?? decl.shadings[0] ?? {
      attrs: 0, textureLayerCount: 0, textureCoordDims: [], originalShadingID: 0,
    };
    const degreeU = br.readU32();
    const degreeV = br.readU32();
    const isUniformU = (attributes & SURFACE_ATTR_UNIFORM_U) !== 0;
    const isUniformV = (attributes & SURFACE_ATTR_UNIFORM_V) !== 0;
    const isIndependent = (attributes & SURFACE_ATTR_INDEPENDENT_KNOTS) !== 0;
    const doubleKnots = (decl.attributes & FREEFORM_ATTR_DOUBLE_KNOTS) !== 0;
    let knotsU: KnotArray;
    let knotsV: KnotArray;
    let independentKnots: SurfaceDescription['independentKnots'];
    if (!isIndependent) {
      knotsU = readKnotArray(br, isUniformU, doubleKnots);
      knotsV = readKnotArray(br, isUniformV, doubleKnots);
    } else {
      // Independent: per-component knot arrays for Position/Diffuse/Specular/TexCoord.
      const ikAttrs = br.readCompressedU32(C_KNOT_ATTR);
      const knotsUPosition = readKnotArray(br, (ikAttrs & IKA_UNIFORM_U_POSITION) !== 0, doubleKnots);
      const knotsVPosition = readKnotArray(br, (ikAttrs & IKA_UNIFORM_V_POSITION) !== 0, doubleKnots);
      let knotsUDiffuse: KnotArray | undefined;
      let knotsVDiffuse: KnotArray | undefined;
      let knotsUSpecular: KnotArray | undefined;
      let knotsVSpecular: KnotArray | undefined;
      if ((shading.attrs & 0x01) !== 0) {
        knotsUDiffuse = readKnotArray(br, (ikAttrs & IKA_UNIFORM_U_DIFFUSE) !== 0, doubleKnots);
        knotsVDiffuse = readKnotArray(br, (ikAttrs & IKA_UNIFORM_V_DIFFUSE) !== 0, doubleKnots);
      }
      if ((shading.attrs & 0x02) !== 0) {
        knotsUSpecular = readKnotArray(br, (ikAttrs & IKA_UNIFORM_U_SPECULAR) !== 0, doubleKnots);
        knotsVSpecular = readKnotArray(br, (ikAttrs & IKA_UNIFORM_V_SPECULAR) !== 0, doubleKnots);
      }
      let tcKnotAttributes: number | undefined;
      const knotsUTexCoord: KnotArray[] = [];
      const knotsVTexCoord: KnotArray[] = [];
      if (shading.textureLayerCount > 0) {
        tcKnotAttributes = br.readCompressedU32(C_TC_KNOT_ATTR);
        for (let t = 0; t < shading.textureLayerCount; t++) {
          knotsUTexCoord.push(readKnotArray(br, (tcKnotAttributes & TCKA_UNIFORM_U_TEXCOORD) !== 0, doubleKnots));
          knotsVTexCoord.push(readKnotArray(br, (tcKnotAttributes & TCKA_UNIFORM_V_TEXCOORD) !== 0, doubleKnots));
        }
      }
      knotsU = knotsUPosition;
      knotsV = knotsVPosition;
      independentKnots = {
        attrs: ikAttrs,
        knotsUPosition,
        knotsVPosition,
        knotsUDiffuse, knotsVDiffuse,
        knotsUSpecular, knotsVSpecular,
        texCoordKnotAttributes: tcKnotAttributes,
        knotsUTexCoord: knotsUTexCoord.length ? knotsUTexCoord : undefined,
        knotsVTexCoord: knotsVTexCoord.length ? knotsVTexCoord : undefined,
      };
    }

    const controlPointCountU = br.readU32();
    const controlPointCountV = br.readU32();
    const total = controlPointCountU * controlPointCountV;
    const isNonRational = (attributes & SURFACE_ATTR_NON_RATIONAL) !== 0;
    const controlPoints: SurfaceControlPoint[] = [];
    for (let cp = 0; cp < total; cp++) {
      controlPoints.push(readSurfaceControlPoint(br, decl, shading, isNonRational));
    }

    // Per surface: faces and edges follow.
    const faceCount = br.readU32();
    const faces: FaceDescription[] = [];
    for (let f = 0; f < faceCount; f++) {
      faces.push(readFaceDescription(br, doubleCP));
    }
    const edgeCount = br.readU32();
    const edges: EdgeDescription[] = [];
    for (let e = 0; e < edgeCount; e++) {
      edges.push(readEdgeDescription(br, faceCount));
    }

    out.push({
      attributes, shadingID, degreeU, degreeV,
      knotsU, knotsV, independentKnots,
      controlPointCountU, controlPointCountV, controlPoints,
      faces, edges,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Top-level driver — walk a U3D file, find Free-Form New Object Type
//  declaration + every Free-Form New Object Block, return parsed objects.
// ---------------------------------------------------------------------------

export function decodeFreeFormObjects(
  bytes: Uint8Array,
  newObjectTypes: U3DNewObjectType[],
): FreeFormObject[] {
  // Find the Free-Form NewObjectType (matched by GUID) and discover its
  // Declaration / Continuation block-type IDs.
  const freeFormType = newObjectTypes.find((t) => t.extensionGuid === FREEFORM_EXTENSION_GUID);
  if (!freeFormType) return [];
  const declType = freeFormType.newDeclarationBlockType;
  const contTypes = new Set(freeFormType.newContinuationBlockTypes);

  const declarations = new Map<string, FreeFormDeclaration>();
  // Map name -> accumulated surfaces (continuation ranges may arrive split)
  const surfaceMap = new Map<string, SurfaceDescription[]>();
  for (const block of walkBlocks(bytes)) {
    if (!isNewObjectBlock(block.type)) continue;
    if (block.type === declType) {
      try {
        const decl = parseFreeFormDeclaration(block.data);
        declarations.set(decl.name, decl);
      } catch { /* ignore */ }
    } else if (contTypes.has(block.type)) {
      // Peek the name to bind to the right declaration.
      let name = '';
      try {
        const peek = new BitStreamRead(block.data);
        name = peek.readString();
      } catch { continue; }
      const decl = declarations.get(name);
      if (!decl) continue;
      try {
        const surfaces = decodeFreeFormContinuation(block.data, decl);
        const accum = surfaceMap.get(name) ?? [];
        accum.push(...surfaces);
        surfaceMap.set(name, accum);
      } catch { /* ignore */ }
    }
  }
  const out: FreeFormObject[] = [];
  for (const [name, decl] of declarations) {
    out.push({ declaration: decl, surfaces: surfaceMap.get(name) ?? [] });
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Basis evaluation — Bezier / B-Spline (§11.3)
// ---------------------------------------------------------------------------

function bezierBasis(n: number, i: number, t: number): number {
  // C(n, i) * t^i * (1 - t)^(n - i)
  let c = 1;
  for (let k = 0; k < i; k++) c = (c * (n - k)) / (k + 1);
  return c * Math.pow(t, i) * Math.pow(1 - t, n - i);
}

function bsplineBasis(i: number, n: number, t: number, knots: number[]): number {
  if (n === 0) {
    return knots[i] <= t && t < knots[i + 1] ? 1 : 0;
  }
  let left = 0;
  const denom1 = knots[i + n] - knots[i];
  if (denom1 !== 0) {
    left = ((t - knots[i]) / denom1) * bsplineBasis(i, n - 1, t, knots);
  }
  let right = 0;
  const denom2 = knots[i + n + 1] - knots[i + 1];
  if (denom2 !== 0) {
    right = ((knots[i + n + 1] - t) / denom2) * bsplineBasis(i + 1, n - 1, t, knots);
  }
  return left + right;
}

/**
 * Validate a knot array per the Free-Form spec invariants:
 *   - Unique knot values strictly increasing (§11.6.5.5).
 *   - Multiplicity ≥ 1 (§11.6.5.5.2).
 *   - For Bezier surfaces: multiplicity always = 1.
 *   - For B-Spline surfaces: max multiplicity = degree, except at first
 *     and last unique values where it can be degree+1.
 *   - Total knot count = controlPointCount + degree + 1 for B-Spline,
 *     or `(numParams - 1) × degree + 1 + 1` for Bezier (i.e. spec's
 *     `(controlPointCount - 1)/degree + 1` parameters × `degree` plus 1).
 *
 * Returns the list of issues. Empty array means the array is conformant.
 */
export function validateKnotArray(
  arr: KnotArray,
  degree: number,
  controlPointCount: number,
  isBezier: boolean,
  dimensionLabel = 'U',
): string[] {
  const issues: string[] = [];
  if (degree < 1) {
    issues.push(`Knot ${dimensionLabel}: degree must be >= 1, got ${degree}`);
  }
  if (arr.uniform) {
    if (arr.max < arr.min) {
      issues.push(`Knot ${dimensionLabel}: uniform max ${arr.max} < min ${arr.min}`);
    }
    return issues;
  }
  // General knots: strictly increasing, multiplicities legal.
  let total = 0;
  for (let i = 0; i < arr.knots.length; i++) {
    const k = arr.knots[i];
    if (k.multiplicity < 1) {
      issues.push(`Knot ${dimensionLabel}: entry ${i} has multiplicity ${k.multiplicity} (must be >= 1)`);
    }
    if (i > 0 && k.value <= arr.knots[i - 1].value) {
      issues.push(
        `Knot ${dimensionLabel}: entry ${i} value ${k.value} ` +
        `not strictly greater than previous ${arr.knots[i - 1].value}`,
      );
    }
    if (isBezier && k.multiplicity !== 1) {
      issues.push(
        `Knot ${dimensionLabel}: Bezier requires multiplicity 1, got ${k.multiplicity} at entry ${i}`,
      );
    } else if (!isBezier) {
      const isEndpoint = i === 0 || i === arr.knots.length - 1;
      const maxAllowed = isEndpoint ? degree + 1 : degree;
      if (k.multiplicity > maxAllowed) {
        issues.push(
          `Knot ${dimensionLabel}: B-Spline ${isEndpoint ? 'endpoint' : 'interior'} ` +
          `multiplicity ${k.multiplicity} exceeds degree+${isEndpoint ? 1 : 0} = ${maxAllowed} at entry ${i}`,
        );
      }
    }
    total += k.multiplicity;
  }
  // Required total knot count.
  // §11.6.5.5: for Bezier, total knots (each multiplicity 1) =
  //            (cp − 1) / degree + 1 = numParams + 1.
  // §11.6.5.5: for B-Spline, total = controlPointCount + degree + 1.
  const expectedTotal = isBezier
    ? Math.floor((controlPointCount - 1) / Math.max(degree, 1)) + 1
    : controlPointCount + degree + 1;
  if (total !== expectedTotal) {
    issues.push(
      `Knot ${dimensionLabel}: total multiplicity ${total} != expected ${expectedTotal} ` +
      `(${isBezier ? 'Bezier' : 'B-Spline'}, degree=${degree}, control points=${controlPointCount})`,
    );
  }
  return issues;
}

/** Validate every knot array on a surface. Convenience wrapper around
 *  {@link validateKnotArray}. */
export function validateSurfaceKnots(surface: SurfaceDescription): string[] {
  const isBezier = (surface.attributes & SURFACE_ATTR_BEZIER) !== 0;
  const issues: string[] = [];
  issues.push(...validateKnotArray(surface.knotsU, surface.degreeU, surface.controlPointCountU, isBezier, 'U'));
  issues.push(...validateKnotArray(surface.knotsV, surface.degreeV, surface.controlPointCountV, isBezier, 'V'));
  return issues;
}

/** Expand a knot array into a flat array of values, repeating each unique
 *  value by its multiplicity. For uniform knot arrays, expand to the
 *  required length (degree+1 multiplicity at endpoints, multiplicity 1 in
 *  between, uniformly spaced). */
export function expandKnots(arr: KnotArray, degree: number, controlPointCount: number): number[] {
  if (arr.uniform) {
    const knotCount = controlPointCount + degree + 1;
    const out: number[] = [];
    // First (degree+1) knots equal min, last (degree+1) equal max, middle
    // ones uniformly spaced.
    const interior = knotCount - 2 * (degree + 1);
    for (let i = 0; i < degree + 1; i++) out.push(arr.min);
    if (interior > 0) {
      const step = (arr.max - arr.min) / (interior + 1);
      for (let i = 1; i <= interior; i++) out.push(arr.min + i * step);
    }
    for (let i = 0; i < degree + 1; i++) out.push(arr.max);
    return out;
  }
  const out: number[] = [];
  for (const e of arr.knots) for (let i = 0; i < e.multiplicity; i++) out.push(e.value);
  return out;
}

/**
 * Evaluate a free-form surface at parameter (u, v). Returns position,
 * partial derivatives (∂S/∂u, ∂S/∂v) computed numerically, and the unit
 * normal as their cross product. `eps` controls the finite-difference step.
 */
export function evaluateSurface(
  surface: SurfaceDescription,
  u: number,
  v: number,
  eps = 1e-4,
): {
  position: { x: number; y: number; z: number };
  normal: { x: number; y: number; z: number };
} {
  const p = evalPosition(surface, u, v);
  const pu = evalPosition(surface, u + eps, v);
  const pv = evalPosition(surface, u, v + eps);
  const du = { x: (pu.x - p.x) / eps, y: (pu.y - p.y) / eps, z: (pu.z - p.z) / eps };
  const dv = { x: (pv.x - p.x) / eps, y: (pv.y - p.y) / eps, z: (pv.z - p.z) / eps };
  const nx = du.y * dv.z - du.z * dv.y;
  const ny = du.z * dv.x - du.x * dv.z;
  const nz = du.x * dv.y - du.y * dv.x;
  const len = Math.hypot(nx, ny, nz) || 1;
  return {
    position: p,
    normal: { x: nx / len, y: ny / len, z: nz / len },
  };
}

function evalPosition(
  surface: SurfaceDescription,
  u: number,
  v: number,
): { x: number; y: number; z: number } {
  const isBezier = (surface.attributes & SURFACE_ATTR_BEZIER) !== 0;
  const isNonRational = (surface.attributes & SURFACE_ATTR_NON_RATIONAL) !== 0;
  const knotsU = expandKnots(surface.knotsU, surface.degreeU, surface.controlPointCountU);
  const knotsV = expandKnots(surface.knotsV, surface.degreeV, surface.controlPointCountV);
  let x = 0, y = 0, z = 0, w = 0;
  for (let i = 0; i < surface.controlPointCountU; i++) {
    for (let j = 0; j < surface.controlPointCountV; j++) {
      const cp = surface.controlPoints[i * surface.controlPointCountV + j];
      const wi = isNonRational ? 1 : (cp.weight ?? 1);
      let bU: number, bV: number;
      if (isBezier) {
        bU = bezierBasis(surface.degreeU, i, u);
        bV = bezierBasis(surface.degreeV, j, v);
      } else {
        bU = bsplineBasis(i, surface.degreeU, u, knotsU);
        bV = bsplineBasis(j, surface.degreeV, v, knotsV);
      }
      const b = bU * bV * wi;
      x += cp.position.x * b;
      y += cp.position.y * b;
      z += cp.position.z * b;
      w += b;
    }
  }
  if (isNonRational || w === 0) return { x, y, z };
  return { x: x / w, y: y / w, z: z / w };
}
