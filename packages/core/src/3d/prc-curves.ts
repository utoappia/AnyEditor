// PRC §8.10 Curve readers.
//
// Reads every PRC_TYPE_CRV_* entity into a structured record. We don't
// implement curve evaluation for every type (that would mean a full NURBS
// evaluator + composite + transform stack); we focus on field-level
// deserialisation so the bit cursor stays honest and downstream consumers
// can introspect the curve.
//
// Entity-type tag values per §8.10.1 Table 244:
//   PRC_TYPE_CRV = ROOT + 10 = 10
//   PRC_TYPE_CRV_Base = 11
//   PRC_TYPE_CRV_Blend02Boundary = 12
//   PRC_TYPE_CRV_NURBS = 13
//   PRC_TYPE_CRV_Circle = 14
//   PRC_TYPE_CRV_Composite = 15
//   PRC_TYPE_CRV_OnSurf = 16
//   PRC_TYPE_CRV_Ellipse = 17
//   PRC_TYPE_CRV_Equation = 18
//   PRC_TYPE_CRV_Helix01 = 19
//   PRC_TYPE_CRV_Hyperbola = 20
//   PRC_TYPE_CRV_Intersection = 21
//   PRC_TYPE_CRV_Line = 22
//   PRC_TYPE_CRV_Offset = 23
//   PRC_TYPE_CRV_Parabola = 24
//   PRC_TYPE_CRV_PolyLine = 25
//   PRC_TYPE_CRV_Transform = 26

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';
import { readMath1D, readMath3D, type Math1D, type Math3D } from './prc-math';

export const PRC_TYPE_CRV = 10;
export const PRC_TYPE_CRV_Base = 11;
export const PRC_TYPE_CRV_Blend02Boundary = 12;
export const PRC_TYPE_CRV_NURBS = 13;
export const PRC_TYPE_CRV_Circle = 14;
export const PRC_TYPE_CRV_Composite = 15;
export const PRC_TYPE_CRV_OnSurf = 16;
export const PRC_TYPE_CRV_Ellipse = 17;
export const PRC_TYPE_CRV_Equation = 18;
export const PRC_TYPE_CRV_Helix01 = 19;
export const PRC_TYPE_CRV_Hyperbola = 20;
export const PRC_TYPE_CRV_Intersection = 21;
export const PRC_TYPE_CRV_Line = 22;
export const PRC_TYPE_CRV_Offset = 23;
export const PRC_TYPE_CRV_Parabola = 24;
export const PRC_TYPE_CRV_PolyLine = 25;
export const PRC_TYPE_CRV_Transform = 26;

interface BR extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
}

// ---------------------------------------------------------------------------
//  Common types
// ---------------------------------------------------------------------------

export interface ContentCurve {
  hasBaseGeometry: boolean;
  /** Originating CAD identifier — informational only. */
  id: number;
  extendType: number;
  is3D: boolean;
}

export interface Interval { min: number; max: number }
export interface Parameterization {
  trimInterval: Interval;
  coeffA: number;
  coeffB: number;
}
// Re-imported from prc-surfaces-shared so curves and surfaces use the same types.
import type { Vector3d, Vector2d, Transformation as TransformationT } from './prc-surfaces-shared';
export type { Vector3d, Vector2d };

/** Read ContentCurve (§8.10.3.2 Table 245). */
export function readContentCurve(br: BR, warnings: string[]): ContentCurve {
  const hasBaseGeometry = br.readBoolean();
  let id = 0;
  if (hasBaseGeometry) {
    // attribute_data + name + id
    skipAttributeData(br, warnings);
    skipName(br);
    id = br.readUnsignedInteger();
  }
  const extendType = br.readUnsignedInteger();
  const is3D = br.readBoolean();
  return { hasBaseGeometry, id, extendType, is3D };
}

export function readInterval(br: BR): Interval {
  return { min: readPrcDouble(br), max: readPrcDouble(br) };
}

export function readParameterization(br: BR): Parameterization {
  return {
    trimInterval: readInterval(br),
    coeffA: readPrcDouble(br),
    coeffB: readPrcDouble(br),
  };
}

import { readVector3d as readVector3dShared, readVector2d as readVector2dShared } from './prc-surfaces-shared';
export const readVector3d = readVector3dShared;
export const readVector2d = readVector2dShared;

// ---------------------------------------------------------------------------
//  Transformation (§8.4.11). Stored as a flag byte + payload per flag.
//  We surface it as a simple structured record. Since most curve subtypes
//  only allow Identity/Translate/Rotate/Scale, this is a reduced reader.
// ---------------------------------------------------------------------------

export type Transformation = TransformationT;

import { readTransformation as readTransformationShared } from './prc-surfaces-shared';
export const readTransformation = readTransformationShared;

// ---------------------------------------------------------------------------
//  Curve descriptors
// ---------------------------------------------------------------------------

export type Curve =
  | { kind: 'NURBS'; content: ContentCurve; isRational: boolean; degree: number; controlPoints: number[][]; knots: number[]; knotType: number; curveForm: number }
  | { kind: 'Circle'; content: ContentCurve; transform: Transformation | null; parameterization: Parameterization; radius: number }
  | { kind: 'Ellipse'; content: ContentCurve; transform: Transformation | null; parameterization: Parameterization; radiusX: number; radiusY: number }
  | { kind: 'Line'; content: ContentCurve; transform: Transformation | null; parameterization: Parameterization }
  | { kind: 'Hyperbola'; content: ContentCurve; transform: Transformation | null; parameterization: Parameterization; semiAxis: number; semiImageAxis: number; parameterizationType: number }
  | { kind: 'Parabola'; content: ContentCurve; transform: Transformation | null; parameterization: Parameterization; focalLength: number; parameterizationType: number }
  | { kind: 'PolyLine'; content: ContentCurve; points: Vector3d[] }
  | { kind: 'Composite'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; subcurves: { /* opaque pointer payload skipped */ raw: number }[]; isClosed: boolean }
  | { kind: 'OnSurf'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; tolerance: number; uvCurveType: number; surfaceType: number }
  | { kind: 'Equation'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; xFunction: Math1D; yFunction: Math1D; zFunction: Math1D | null }
  | { kind: 'Helix01'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; type: number; orientation: boolean; start: Vector3d; type0?: { origin: number[]; direction: number[]; pitch: number; radius: number }; type1?: { unitZ: number[]; unitU: number[]; reservedDouble0: number; reservedDouble1: number; reservedDouble2: number; reservedDouble3: number; radiusLaw: Math1D; zLaw: Math1D; thetaLaw: Math1D } }
  | { kind: 'Intersection'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; firstSurfaceType: number; secondSurfaceType: number; senseSame: boolean; intersectionSense: boolean; tolerance: number }
  | { kind: 'Offset'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; offsetDistance: number; baseCurveType: number }
  | { kind: 'Transform'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; baseCurveType: number; mathTransformation: Math3D | null }
  | { kind: 'Blend02Boundary'; content: ContentCurve; transform: Transformation; parameterization: Parameterization; bound: number; surfaceTypeBound: number; senseOfBoundingSurface: boolean; surfaceTypeBlend: number }
  | { kind: 'Unknown'; entityType: number };

/**
 * Read a single curve entity. Caller has already consumed the entity-type
 * UnsignedInteger if known; otherwise we read it.
 *
 * For pointer-typed sub-fields (Composite subcurves, OnSurf surface, etc.)
 * we only record the inner entity-type tag and SKIP the payload using a
 * recursive call with `skipMode = true` flag — but to keep this reader
 * self-contained, we instead delegate via the caller-supplied skipPtr
 * callback. If no callback is supplied, we throw on encountering a pointer.
 */
export function readCurve(
  br: BR,
  warnings: string[],
  entityTypeAlreadyRead: number | null,
  skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void,
): Curve {
  const t = entityTypeAlreadyRead ?? br.readUnsignedInteger();
  switch (t) {
    case PRC_TYPE_CRV_NURBS: return readNURBS(br, warnings);
    case PRC_TYPE_CRV_Circle: return readCircle(br, warnings);
    case PRC_TYPE_CRV_Ellipse: return readEllipse(br, warnings);
    case PRC_TYPE_CRV_Line: return readLine(br, warnings);
    case PRC_TYPE_CRV_Hyperbola: return readHyperbola(br, warnings);
    case PRC_TYPE_CRV_Parabola: return readParabola(br, warnings);
    case PRC_TYPE_CRV_PolyLine: return readPolyLine(br, warnings);
    case PRC_TYPE_CRV_Composite: return readComposite(br, warnings, skipPtr);
    case PRC_TYPE_CRV_OnSurf: return readOnSurf(br, warnings, skipPtr);
    case PRC_TYPE_CRV_Equation: return readEquation(br, warnings);
    case PRC_TYPE_CRV_Helix01: return readHelix01(br, warnings);
    case PRC_TYPE_CRV_Intersection: return readIntersection(br, warnings, skipPtr);
    case PRC_TYPE_CRV_Offset: return readOffset(br, warnings, skipPtr);
    case PRC_TYPE_CRV_Transform: return readTransform(br, warnings, skipPtr);
    case PRC_TYPE_CRV_Blend02Boundary: return readBlend02Boundary(br, warnings, skipPtr);
    default:
      warnings.push(`readCurve: unknown CRV entity type ${t}`);
      return { kind: 'Unknown', entityType: t };
  }
}

function readNURBS(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const isRational = br.readBoolean();
  const degree = br.readUnsignedInteger();
  if (degree < 1 || degree > 25) {
    warnings.push(`CRV_NURBS: degree ${degree} out of [1, 25]`);
  }
  const highestIdxCp = br.readUnsignedInteger();
  const highestIdxKnots = br.readUnsignedInteger();
  const np = highestIdxCp + 1;
  const nu = highestIdxKnots + 1;
  if (nu !== degree + np + 1) {
    warnings.push(`CRV_NURBS: invariant violated nu=${nu} != degree+np+1=${degree + np + 1}`);
  }
  if (np > 1 << 20 || nu > 1 << 20) {
    throw new Error(`CRV_NURBS: implausible counts np=${np} nu=${nu}`);
  }
  const controlPoints: number[][] = [];
  for (let i = 0; i < np; i++) {
    const cp: number[] = [readPrcDouble(br), readPrcDouble(br)];
    if (content.is3D) cp.push(readPrcDouble(br));
    if (isRational) cp.push(readPrcDouble(br));
    controlPoints.push(cp);
  }
  const knots: number[] = [];
  for (let i = 0; i < nu; i++) knots.push(readPrcDouble(br));
  const knotType = br.readUnsignedInteger();
  const curveForm = br.readUnsignedInteger();
  return { kind: 'NURBS', content, isRational, degree, controlPoints, knots, knotType, curveForm };
}

function readCircle(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const hasTransform = br.readBoolean();
  const transform = hasTransform ? readTransformation(br) : null;
  const parameterization = readParameterization(br);
  const radius = readPrcDouble(br);
  return { kind: 'Circle', content, transform, parameterization, radius };
}

function readEllipse(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const hasTransform = br.readBoolean();
  const transform = hasTransform ? readTransformation(br) : null;
  const parameterization = readParameterization(br);
  const radiusX = readPrcDouble(br);
  const radiusY = readPrcDouble(br);
  return { kind: 'Ellipse', content, transform, parameterization, radiusX, radiusY };
}

function readLine(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const hasTransform = br.readBoolean();
  const transform = hasTransform ? readTransformation(br) : null;
  const parameterization = readParameterization(br);
  return { kind: 'Line', content, transform, parameterization };
}

function readHyperbola(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const hasTransform = br.readBoolean();
  const transform = hasTransform ? readTransformation(br) : null;
  const parameterization = readParameterization(br);
  const semiAxis = readPrcDouble(br);
  const semiImageAxis = readPrcDouble(br);
  const parameterizationType = br.readUnsignedInteger();
  return { kind: 'Hyperbola', content, transform, parameterization, semiAxis, semiImageAxis, parameterizationType };
}

function readParabola(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const hasTransform = br.readBoolean();
  const transform = hasTransform ? readTransformation(br) : null;
  const parameterization = readParameterization(br);
  const focalLength = readPrcDouble(br);
  const parameterizationType = br.readUnsignedInteger();
  return { kind: 'Parabola', content, transform, parameterization, focalLength, parameterizationType };
}

function readPolyLine(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 22) throw new Error(`CRV_PolyLine: implausible point count ${n}`);
  const points: Vector3d[] = [];
  for (let i = 0; i < n; i++) points.push(readVector3d(br));
  return { kind: 'PolyLine', content, points };
}

function readComposite(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`CRV_Composite: implausible subcurve count ${n}`);
  const subcurves: { raw: number }[] = [];
  for (let i = 0; i < n; i++) {
    const subType = br.readUnsignedInteger();
    if (skipPtr) skipPtr(br, 'curve', subType);
    else throw new Error(`CRV_Composite: needs skipPtr to consume subcurve ${i} (type ${subType})`);
    const sense = br.readBoolean();
    void sense;
    subcurves.push({ raw: subType });
  }
  const isClosed = br.readBoolean();
  return { kind: 'Composite', content, transform, parameterization, subcurves, isClosed };
}

function readOnSurf(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  const tolerance = readPrcDouble(br);
  // uv_curve : PtrCurve
  const uvCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', uvCurveType);
  // surface : PtrSurface
  const surfaceType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', surfaceType);
  // uv_domain : Domain (2D min/max)
  readVector2d(br); readVector2d(br);
  return { kind: 'OnSurf', content, transform, parameterization, tolerance, uvCurveType, surfaceType };
}

function readEquation(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  const xFunction = readMath1D(br);
  const yFunction = readMath1D(br);
  let zFunction: Math1D | null = null;
  if (content.is3D) zFunction = readMath1D(br);
  return { kind: 'Equation', content, transform, parameterization, xFunction, yFunction, zFunction };
}

function readHelix01(br: BR, warnings: string[]): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  const type = br.readCharacter();
  const orientation = br.readBoolean();
  const start = readVector3d(br);
  const out: Curve = { kind: 'Helix01', content, transform, parameterization, type, orientation, start };
  if (type === 0) {
    out.type0 = {
      origin: [readPrcDouble(br), 0, 0], // origin[0], direction[0], origin[1], direction[1], origin[2], direction[2]
      direction: [0, 0, 0],
      pitch: 0,
      radius: 0,
    };
    // Per Table 266 the layout interleaves origin and direction.
    out.type0.direction[0] = readPrcDouble(br);
    out.type0.origin[1] = readPrcDouble(br);
    out.type0.direction[1] = readPrcDouble(br);
    out.type0.origin[2] = readPrcDouble(br);
    out.type0.direction[2] = readPrcDouble(br);
    out.type0.pitch = readPrcDouble(br);
    out.type0.radius = readPrcDouble(br);
  } else if (type === 1) {
    const unitZ: number[] = [0, 0, 0];
    const unitU: number[] = [0, 0, 0];
    unitZ[0] = readPrcDouble(br); unitU[0] = readPrcDouble(br);
    unitZ[1] = readPrcDouble(br); unitU[1] = readPrcDouble(br);
    unitZ[2] = readPrcDouble(br); unitU[2] = readPrcDouble(br);
    const reservedDouble0 = readPrcDouble(br);
    const reservedDouble1 = readPrcDouble(br);
    const reservedDouble2 = readPrcDouble(br);
    const reservedDouble3 = readPrcDouble(br);
    const radiusLaw = readMath1D(br);
    const zLaw = readMath1D(br);
    const thetaLaw = readMath1D(br);
    out.type1 = { unitZ, unitU, reservedDouble0, reservedDouble1, reservedDouble2, reservedDouble3, radiusLaw, zLaw, thetaLaw };
  } else {
    warnings.push(`CRV_Helix01: unknown type ${type} (expected 0 or 1)`);
  }
  return out;
}

function readIntersection(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  // first_surface : PtrSurface
  const firstSurfaceType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', firstSurfaceType);
  const senseSame = br.readBoolean();
  // second_surface : PtrSurface
  const secondSurfaceType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', secondSurfaceType);
  const intersectionSense = br.readBoolean();
  // start_point + end_point + crossing_vector + intersection_type + tolerance
  // Per spec Table 263:
  //  start_point Vector3d, end_point Vector3d, crossing_vector Vector3d
  //  intersection_type UnsignedInteger, tolerance Double, parameterization_definition_type UnsignedInteger
  readVector3d(br); readVector3d(br); readVector3d(br);
  br.readUnsignedInteger(); // intersection type
  const tolerance = readPrcDouble(br);
  br.readUnsignedInteger(); // parameterization_definition_type
  return { kind: 'Intersection', content, transform, parameterization, firstSurfaceType, secondSurfaceType, senseSame, intersectionSense, tolerance };
}

function readOffset(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  // base_curve : PtrCurve
  const baseCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', baseCurveType);
  const offsetDistance = readPrcDouble(br);
  // direction : Vector3d
  readVector3d(br);
  return { kind: 'Offset', content, transform, parameterization, baseCurveType, offsetDistance };
}

function readTransform(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  // base_curve : PtrCurve
  const baseCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', baseCurveType);
  // math_transformation : PRC_TYPE_MATH_FCT_3D
  const mathHasIt = br.readBoolean();
  let mathTransformation: Math3D | null = null;
  if (mathHasIt) mathTransformation = readMath3D(br);
  return { kind: 'Transform', content, transform, parameterization, baseCurveType, mathTransformation };
}

function readBlend02Boundary(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Curve {
  const content = readContentCurve(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readParameterization(br);
  const bound = br.readInteger();
  // bounding_surface : PtrSurface
  const surfaceTypeBound = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', surfaceTypeBound);
  const senseOfBoundingSurface = br.readBoolean();
  // blend : PRC_TYPE_SURF_Blend02 — surface pointer
  const surfaceTypeBlend = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', surfaceTypeBlend);
  return { kind: 'Blend02Boundary', content, transform, parameterization, bound, surfaceTypeBound, senseOfBoundingSurface, surfaceTypeBlend };
}

// ---------------------------------------------------------------------------
//  Local helpers (mirror prc-decoder's skipAttributeData / skipName, but
//  scoped to this module to avoid circular imports).
// ---------------------------------------------------------------------------

function skipName(br: BR): void {
  const sameName = br.readBoolean();
  if (!sameName) br.readString();
}

function skipAttributeData(br: BR, warnings: string[]): void {
  const attrCount = br.readUnsignedInteger();
  if (attrCount > 1 << 16) {
    warnings.push(`prc-curves: implausible attribute_count ${attrCount}`);
    return;
  }
  for (let i = 0; i < attrCount; i++) {
    const entityType = br.readUnsignedInteger();
    if (entityType !== 201) {
      warnings.push(`prc-curves: AttributeData[${i}]: expected MISC_Attribute (201), got ${entityType}`);
      return;
    }
    // attribute_title (AttributeEntry)
    const titleIsInt = br.readBoolean();
    if (titleIsInt) br.readUnsignedInteger();
    else br.readString();
    const nKv = br.readUnsignedInteger();
    if (nKv > 1 << 16) return;
    for (let j = 0; j < nKv; j++) {
      const kvTitleIsInt = br.readBoolean();
      if (kvTitleIsInt) br.readUnsignedInteger();
      else br.readString();
      const t = br.readUnsignedInteger();
      switch (t) {
        case 1: br.readInteger(); break;
        case 2: readPrcDouble(br); break;
        case 3: br.readInteger(); break;
        case 4: br.readString(); break;
        case 5: br.readInteger(); br.readUnsignedInteger(); break;
        default: br.readString(); break;
      }
    }
  }
}
