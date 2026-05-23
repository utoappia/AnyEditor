// PRC §8.11 Surface readers.
//
// Reads every PRC_TYPE_SURF_* entity into a structured record. Like curves,
// we deserialize fields without implementing surface evaluation (which would
// mean a full NURBS surface evaluator + sweep + revolution stack).
//
// Entity-type tag values per §8.11.1 Table 284:
//   PRC_TYPE_SURF = 75
//   PRC_TYPE_SURF_Base = 76
//   PRC_TYPE_SURF_Blend01 = 77
//   PRC_TYPE_SURF_Blend02 = 78
//   PRC_TYPE_SURF_Blend03 = 79
//   PRC_TYPE_SURF_NURBS = 80
//   PRC_TYPE_SURF_Cone = 81
//   PRC_TYPE_SURF_Cylinder = 82
//   PRC_TYPE_SURF_Cylindrical = 83
//   PRC_TYPE_SURF_Offset = 84
//   PRC_TYPE_SURF_Pipe = 85
//   PRC_TYPE_SURF_Plane = 86
//   PRC_TYPE_SURF_Ruled = 87
//   PRC_TYPE_SURF_Sphere = 88
//   PRC_TYPE_SURF_Revolution = 89
//   PRC_TYPE_SURF_Extrusion = 90
//   PRC_TYPE_SURF_FromCurves = 91
//   PRC_TYPE_SURF_Torus = 92
//   PRC_TYPE_SURF_Transform = 93
//   PRC_TYPE_SURF_Blend04 = 94

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';
import { readMath3D, type Math3D } from './prc-math';
import {
  readContentCurveLike as readContentSurface,
  readTransformation,
  readVector2d,
  readVector3d,
  type Transformation,
  type Vector3d,
  type Vector2d,
  type ContentSurface,
} from './prc-surfaces-shared';

export const PRC_TYPE_SURF = 75;
export const PRC_TYPE_SURF_Base = 76;
export const PRC_TYPE_SURF_Blend01 = 77;
export const PRC_TYPE_SURF_Blend02 = 78;
export const PRC_TYPE_SURF_Blend03 = 79;
export const PRC_TYPE_SURF_NURBS = 80;
export const PRC_TYPE_SURF_Cone = 81;
export const PRC_TYPE_SURF_Cylinder = 82;
export const PRC_TYPE_SURF_Cylindrical = 83;
export const PRC_TYPE_SURF_Offset = 84;
export const PRC_TYPE_SURF_Pipe = 85;
export const PRC_TYPE_SURF_Plane = 86;
export const PRC_TYPE_SURF_Ruled = 87;
export const PRC_TYPE_SURF_Sphere = 88;
export const PRC_TYPE_SURF_Revolution = 89;
export const PRC_TYPE_SURF_Extrusion = 90;
export const PRC_TYPE_SURF_FromCurves = 91;
export const PRC_TYPE_SURF_Torus = 92;
export const PRC_TYPE_SURF_Transform = 93;
export const PRC_TYPE_SURF_Blend04 = 94;

interface BR extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
}

export interface UVDomain { minU: number; minV: number; maxU: number; maxV: number }
export interface UVParameterization {
  swapUV: boolean;
  surfaceDomain: UVDomain;
  uCoeffA: number; vCoeffA: number; uCoeffB: number; vCoeffB: number;
}

export function readUVDomain(br: BR): UVDomain {
  const minU = readPrcDouble(br); const minV = readPrcDouble(br);
  const maxU = readPrcDouble(br); const maxV = readPrcDouble(br);
  return { minU, minV, maxU, maxV };
}

export function readUVParameterization(br: BR): UVParameterization {
  const swapUV = br.readBoolean();
  const surfaceDomain = readUVDomain(br);
  const uCoeffA = readPrcDouble(br);
  const vCoeffA = readPrcDouble(br);
  const uCoeffB = readPrcDouble(br);
  const vCoeffB = readPrcDouble(br);
  return { swapUV, surfaceDomain, uCoeffA, vCoeffA, uCoeffB, vCoeffB };
}

export type Surface =
  | { kind: 'Plane'; content: ContentSurface; transform: Transformation; parameterization: UVDomain; uCoeffA: number; vCoeffA: number; uCoeffB: number; vCoeffB: number }
  | { kind: 'Cone'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; bottomRadius: number; semiAngle: number }
  | { kind: 'Cylinder'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; radius: number }
  | { kind: 'Sphere'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; radius: number }
  | { kind: 'Torus'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; majorRadius: number; minorRadius: number }
  | { kind: 'Cylindrical'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; baseSurfaceType: number; tolerance: number }
  | { kind: 'Offset'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; baseSurfaceType: number; offsetDistance: number }
  | { kind: 'Pipe'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; centerCurveType: number; originCurveType: number; radius: number }
  | { kind: 'Ruled'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; firstCurveType: number; secondCurveType: number }
  | { kind: 'Revolution'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; tolerance: number; origin: Vector3d; xAxis: Vector3d; yAxis: Vector3d; baseCurveType: number }
  | { kind: 'Extrusion'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; sweepVector: Vector3d; baseCurveType: number }
  | { kind: 'FromCurves'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; origin: Vector3d; firstCurveType: number; secondCurveType: number }
  | { kind: 'Transform'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; baseSurfaceType: number; mathTransformation: Math3D | null }
  | { kind: 'NURBS'; content: ContentSurface; isRational: boolean; uDegree: number; vDegree: number; controlPoints: number[][][]; uKnots: number[]; vKnots: number[]; uKnotType: number; vKnotType: number; surfaceForm: number }
  | { kind: 'Blend01'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; raw: 'opaque' }
  | { kind: 'Blend02'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; raw: 'opaque' }
  | { kind: 'Blend03'; content: ContentSurface; transform: Transformation; parameterization: UVParameterization; raw: 'opaque' }
  | { kind: 'Blend04'; content: ContentSurface; raw: 'reserved-future' }
  | { kind: 'Unknown'; entityType: number };

export function readSurface(
  br: BR,
  warnings: string[],
  entityTypeAlreadyRead: number | null,
  skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void,
): Surface {
  const t = entityTypeAlreadyRead ?? br.readUnsignedInteger();
  switch (t) {
    case PRC_TYPE_SURF_Plane: return readPlane(br, warnings);
    case PRC_TYPE_SURF_Cone: return readCone(br, warnings);
    case PRC_TYPE_SURF_Cylinder: return readCylinder(br, warnings);
    case PRC_TYPE_SURF_Sphere: return readSphere(br, warnings);
    case PRC_TYPE_SURF_Torus: return readTorus(br, warnings);
    case PRC_TYPE_SURF_Cylindrical: return readCylindrical(br, warnings, skipPtr);
    case PRC_TYPE_SURF_Offset: return readOffset(br, warnings, skipPtr);
    case PRC_TYPE_SURF_Pipe: return readPipe(br, warnings, skipPtr);
    case PRC_TYPE_SURF_Ruled: return readRuled(br, warnings, skipPtr);
    case PRC_TYPE_SURF_Revolution: return readRevolution(br, warnings, skipPtr);
    case PRC_TYPE_SURF_Extrusion: return readExtrusion(br, warnings, skipPtr);
    case PRC_TYPE_SURF_FromCurves: return readFromCurves(br, warnings, skipPtr);
    case PRC_TYPE_SURF_Transform: return readTransform(br, warnings, skipPtr);
    case PRC_TYPE_SURF_NURBS: return readNURBS(br, warnings);
    case PRC_TYPE_SURF_Blend01:
    case PRC_TYPE_SURF_Blend02:
    case PRC_TYPE_SURF_Blend03: {
      // We don't decode the blend-specific fields. Callers needing them must
      // implement the per-blend layouts; here we read just the common header
      // and warn so the bit cursor desyncs cleanly.
      const content = readContentSurface(br, warnings);
      const transform = readTransformation(br);
      const parameterization = readUVParameterization(br);
      warnings.push(`SURF_Blend0${t - 76}: per-blend fields not decoded; cursor likely desynced.`);
      const kind = (t === 77 ? 'Blend01' : t === 78 ? 'Blend02' : 'Blend03') as 'Blend01' | 'Blend02' | 'Blend03';
      return { kind, content, transform, parameterization, raw: 'opaque' };
    }
    case PRC_TYPE_SURF_Blend04: {
      const content = readContentSurface(br, warnings);
      warnings.push(`SURF_Blend04 reserved for future use; cursor likely desynced.`);
      return { kind: 'Blend04', content, raw: 'reserved-future' };
    }
    default:
      warnings.push(`readSurface: unknown SURF entity type ${t}`);
      return { kind: 'Unknown', entityType: t };
  }
}

function readPlane(br: BR, warnings: string[]): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVDomain(br);
  const uCoeffA = readPrcDouble(br);
  const vCoeffA = readPrcDouble(br);
  const uCoeffB = readPrcDouble(br);
  const vCoeffB = readPrcDouble(br);
  return { kind: 'Plane', content, transform, parameterization, uCoeffA, vCoeffA, uCoeffB, vCoeffB };
}

function readCone(br: BR, warnings: string[]): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const bottomRadius = readPrcDouble(br);
  const semiAngle = readPrcDouble(br);
  return { kind: 'Cone', content, transform, parameterization, bottomRadius, semiAngle };
}

function readCylinder(br: BR, warnings: string[]): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const radius = readPrcDouble(br);
  return { kind: 'Cylinder', content, transform, parameterization, radius };
}

function readSphere(br: BR, warnings: string[]): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const radius = readPrcDouble(br);
  return { kind: 'Sphere', content, transform, parameterization, radius };
}

function readTorus(br: BR, warnings: string[]): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const majorRadius = readPrcDouble(br);
  const minorRadius = readPrcDouble(br);
  return { kind: 'Torus', content, transform, parameterization, majorRadius, minorRadius };
}

function readCylindrical(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const baseSurfaceType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', baseSurfaceType);
  const tolerance = readPrcDouble(br);
  return { kind: 'Cylindrical', content, transform, parameterization, baseSurfaceType, tolerance };
}

function readOffset(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const baseSurfaceType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', baseSurfaceType);
  const offsetDistance = readPrcDouble(br);
  return { kind: 'Offset', content, transform, parameterization, baseSurfaceType, offsetDistance };
}

function readPipe(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const centerCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', centerCurveType);
  const originCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', originCurveType);
  const radius = readPrcDouble(br);
  return { kind: 'Pipe', content, transform, parameterization, centerCurveType, originCurveType, radius };
}

function readRuled(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const firstCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', firstCurveType);
  const secondCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', secondCurveType);
  return { kind: 'Ruled', content, transform, parameterization, firstCurveType, secondCurveType };
}

function readRevolution(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const tolerance = readPrcDouble(br);
  const origin = readVector3d(br);
  const xAxis = readVector3d(br);
  const yAxis = readVector3d(br);
  const baseCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', baseCurveType);
  return { kind: 'Revolution', content, transform, parameterization, tolerance, origin, xAxis, yAxis, baseCurveType };
}

function readExtrusion(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const sweepVector = readVector3d(br);
  const baseCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', baseCurveType);
  return { kind: 'Extrusion', content, transform, parameterization, sweepVector, baseCurveType };
}

function readFromCurves(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const origin = readVector3d(br);
  const firstCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', firstCurveType);
  const secondCurveType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'curve', secondCurveType);
  return { kind: 'FromCurves', content, transform, parameterization, origin, firstCurveType, secondCurveType };
}

function readTransform(br: BR, warnings: string[], skipPtr?: (br: BR, kind: 'curve' | 'surface' | 'math1d' | 'math3d', entityType: number) => void): Surface {
  const content = readContentSurface(br, warnings);
  const transform = readTransformation(br);
  const parameterization = readUVParameterization(br);
  const baseSurfaceType = br.readUnsignedInteger();
  if (skipPtr) skipPtr(br, 'surface', baseSurfaceType);
  const hasMath = br.readBoolean();
  let mathTransformation: Math3D | null = null;
  if (hasMath) mathTransformation = readMath3D(br);
  return { kind: 'Transform', content, transform, parameterization, baseSurfaceType, mathTransformation };
}

function readNURBS(br: BR, warnings: string[]): Surface {
  const content = readContentSurface(br, warnings);
  const isRational = br.readBoolean();
  const uDegree = br.readUnsignedInteger();
  const vDegree = br.readUnsignedInteger();
  if (uDegree < 1 || uDegree > 25 || vDegree < 1 || vDegree > 25) {
    warnings.push(`SURF_NURBS: degrees out of [1,25]: u=${uDegree}, v=${vDegree}`);
  }
  const highestU = br.readUnsignedInteger();
  const highestV = br.readUnsignedInteger();
  const highestKnotsU = br.readUnsignedInteger();
  const highestKnotsV = br.readUnsignedInteger();
  const npu = highestU + 1;
  const npv = highestV + 1;
  const nu = highestKnotsU + 1;
  const nv = highestKnotsV + 1;
  if (nu !== uDegree + npu + 1 || nv !== vDegree + npv + 1) {
    warnings.push(`SURF_NURBS: knot/cp invariant violated`);
  }
  if (npu * npv > 1 << 22) {
    throw new Error(`SURF_NURBS: implausible CP grid ${npu}×${npv}`);
  }
  const controlPoints: number[][][] = [];
  for (let i = 0; i < npu; i++) {
    const row: number[][] = [];
    for (let j = 0; j < npv; j++) {
      const cp: number[] = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
      if (isRational) cp.push(readPrcDouble(br));
      row.push(cp);
    }
    controlPoints.push(row);
  }
  const uKnots: number[] = [];
  const vKnots: number[] = [];
  for (let i = 0; i < nu; i++) uKnots.push(readPrcDouble(br));
  for (let i = 0; i < nv; i++) vKnots.push(readPrcDouble(br));
  const uKnotType = br.readUnsignedInteger();
  const vKnotType = br.readUnsignedInteger();
  const surfaceForm = br.readUnsignedInteger();
  return { kind: 'NURBS', content, isRational, uDegree, vDegree, controlPoints, uKnots, vKnots, uKnotType, vKnotType, surfaceForm };
}

// Re-export shared types for convenience
export type { Vector3d, Vector2d, Transformation, ContentSurface };
