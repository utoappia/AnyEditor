// PRC §8.9.21 compressed BRep face/curve/NURBS readers.
//
// Compressed BRep is a lossy quantised encoding of trimmed surfaces:
// the surface is identified by a compressed-entity-type tag, the face's
// trimming loops are stored as CompressedCurves (Line/Circle/Hermite/
// Composite), and shared vertices/points are quantised to a tolerance.
//
// This module parses the entity headers and trim-loop top-level structure.
// It does NOT reconstruct the original BRep — that requires the analytic
// surface definitions to be derived from loop vertices (per spec notes
// like "should recognize and classify circles to reconstruct the sphere"),
// which is out of scope here.

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';

interface BR extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
}

// ---------------------------------------------------------------------------
//  Compressed entity type enumeration (§8.9.21.5.2 Table 202)
// ---------------------------------------------------------------------------

export const PRC_HCG_NewLoop = 0;
export const PRC_HCG_EndLoop = 1;
export const PRC_HCG_IsoPlane = 2;
export const PRC_HCG_IsoCylinder = 3;
export const PRC_HCG_IsoTorus = 4;
export const PRC_HCG_IsoSphere = 5;
export const PRC_HCG_IsoCone = 6;
export const PRC_HCG_IsoNurbs = 7;
export const PRC_HCG_AnaPlane = 8;
export const PRC_HCG_AnaCylinder = 9;
export const PRC_HCG_AnaTorus = 10;
export const PRC_HCG_AnaSphere = 11;
export const PRC_HCG_AnaCone = 12;
export const PRC_HCG_AnaNurbs = 13;
export const PRC_HCG_AnaGenericFace = 14;

// Curves use a separate enumeration (§8.9.21.9):
export const PRC_HCG_Line = 0;
export const PRC_HCG_Circle = 1;
export const PRC_HCG_BsplineHermiteCurve = 2;
export const PRC_HCG_Ellipse = 12; // reserved for future use
export const PRC_HCG_CompositeCurve = 13;

// ---------------------------------------------------------------------------
//  CompressedEntityType (§10.16) — variable-bit entity type
// ---------------------------------------------------------------------------

/**
 * Read a CompressedEntityType. The encoding uses a variable bit-count
 * prefix: read 4 bits; if all 1s (=15), read 4 more bits for the high
 * nibble and combine. Otherwise the value fits in 4 bits.
 */
export function readCompressedEntityType(br: BR): number {
  const lo = br.readBits(4);
  if (lo !== 15) return lo;
  const hi = br.readBits(4);
  return 16 + hi; // 16..31
}

// ---------------------------------------------------------------------------
//  CompressedPoint (§8.9.21.11) and CompressedVertex (§8.9.21.10)
// ---------------------------------------------------------------------------

/**
 * Read a CompressedPoint: bit_count_per_coord + 3 quantised values.
 */
export function readCompressedPoint(br: BR, tolerance: number): { x: number; y: number; z: number } {
  const bitCount = br.readCharacter();
  const x = readSignedBits(br, bitCount) * tolerance;
  const y = readSignedBits(br, bitCount) * tolerance;
  const z = readSignedBits(br, bitCount) * tolerance;
  return { x, y, z };
}

/** Read CompressedVertex — same as CompressedPoint plus an optional reference flag. */
export function readCompressedVertex(br: BR, tolerance: number): { isReference: boolean; index: number; point?: { x: number; y: number; z: number } } {
  const isReference = br.readBoolean();
  if (isReference) {
    const index = br.readUnsignedInteger();
    return { isReference: true, index };
  }
  const point = readCompressedPoint(br, tolerance);
  return { isReference: false, index: -1, point };
}

function readSignedBits(br: BR, bitCount: number): number {
  if (bitCount === 0) return 0;
  const negative = br.readBoolean();
  const v = bitCount > 1 ? br.readBits(bitCount - 1) : 0;
  return negative ? -v : v;
}

// ---------------------------------------------------------------------------
//  CompressedNurbs (§8.9.21.6)
// ---------------------------------------------------------------------------

export interface CompressedNurbsSurface {
  degreeU: number;
  degreeV: number;
  numStoredKnotsU: number;
  multU: { stored: boolean; multiplicity: number }[];
  numStoredKnotsV: number;
  multV: { stored: boolean; multiplicity: number }[];
  isClosedU: boolean;
  isClosedV: boolean;
  numberOfBitsForIsoMin: number;
  numberOfBitsForRest: number;
  /** Decoded control points after delta-accumulation. controlPoints[i][j] = [x,y,z] (or [x,y,z,w] when rational). */
  controlPoints: number[][][];
  knotsU: number[];
  knotsV: number[];
  isRational: boolean;
  weights: number[][] | null;
  /** Effective NURBS tolerance used during decoding (= brep_data_compressed_tolerance / 5). */
  nurbsTolerance: number;
}

/**
 * Read a CompressedNurbs body (§8.9.21.6 Tables 218-225).
 *
 * The format quantises control points and knots to a tolerance derived from
 * the BRep compression tolerance: nurbs_tolerance = brep_compressed_tol / 5.
 *
 * Control points use delta-encoding: P0,0 absolute; row 0 col j = delta from
 * row 0 col j-1; row i col 0 = delta from row i-1 col 0; interior uses
 * predicted-from-3-corners delta.
 */
function readCompressedNurbs(br: BR, brepTolerance: number, warnings: string[]): CompressedNurbsSurface {
  const nurbsTolerance = brepTolerance / 5.0;
  // degree_in_u/v stored with 5 bits
  const degreeU = br.readBits(5);
  const degreeV = br.readBits(5);
  // Number_bits_u = ceil(log2(degreeU + 2)) (or 2 if degreeU == 0)
  const bitsU = degreeU > 0 ? Math.ceil(Math.log2(degreeU + 2)) : 2;
  const bitsV = degreeV > 0 ? Math.ceil(Math.log2(degreeV + 2)) : 2;
  // number_stored_knots_in_u stored with 16 bits
  const numStoredKnotsU = br.readBits(16);
  if (numStoredKnotsU > 1 << 14) {
    warnings.push(`CompressedNurbs: implausible num_stored_knots_in_u ${numStoredKnotsU}`);
  }
  const multU = readCompressedMultiplicities(br, numStoredKnotsU, bitsU);
  const numStoredKnotsV = br.readBits(16);
  if (numStoredKnotsV > 1 << 14) {
    warnings.push(`CompressedNurbs: implausible num_stored_knots_in_v ${numStoredKnotsV}`);
  }
  const multV = readCompressedMultiplicities(br, numStoredKnotsV, bitsV);
  const isClosedU = br.readBoolean();
  const isClosedV = br.readBoolean();
  // number_of_bits_for_isomin / rest stored with 20 bits
  const numberOfBitsForIsoMin = br.readBits(20);
  const numberOfBitsForRest = br.readBits(20);
  // Reconstruct knot counts: number_of_knots = number_stored + 2
  // Reconstruct control point counts from knot count and degree:
  //   number_knots_u = number_of_cp_u + degree_u + 1, so cp_u = num_knots_u - degree_u - 1
  const numKnotsU = numStoredKnotsU + 2;
  const numKnotsV = numStoredKnotsV + 2;
  const numCpU = Math.max(1, numKnotsU - degreeU - 1);
  const numCpV = Math.max(1, numKnotsV - degreeV - 1);
  // Read CompressedControlPoints
  const controlPoints = readCompressedControlPoints(
    br, numCpU, numCpV, numberOfBitsForIsoMin, numberOfBitsForRest, nurbsTolerance, warnings,
  );
  // Read CompressedKnotVector for U and V
  const knotsU = readCompressedKnotVector(br, numKnotsU, warnings);
  const knotsV = readCompressedKnotVector(br, numKnotsV, warnings);
  // is_rational + optional weights
  const isRational = br.readBoolean();
  let weights: number[][] | null = null;
  if (isRational) {
    weights = readCompressedWeights(br, numCpU, numCpV, warnings);
  }
  return {
    degreeU, degreeV, numStoredKnotsU, multU, numStoredKnotsV, multV,
    isClosedU, isClosedV, numberOfBitsForIsoMin, numberOfBitsForRest,
    controlPoints, knotsU, knotsV, isRational, weights, nurbsTolerance,
  };
}

function readCompressedMultiplicities(br: BR, n: number, bits: number): { stored: boolean; multiplicity: number }[] {
  const out: { stored: boolean; multiplicity: number }[] = [];
  let prev = 1;
  for (let i = 0; i < n; i++) {
    const isStored = br.readBoolean();
    if (isStored) {
      const m = bits > 0 ? br.readBits(bits) : 1;
      out.push({ stored: true, multiplicity: m });
      prev = m;
    } else {
      // multiplicity == prev (or 1 when i == 0)
      out.push({ stored: false, multiplicity: prev });
    }
  }
  return out;
}

function readCompressedControlPoints(
  br: BR, numCpU: number, numCpV: number,
  bitsForIsoMin: number, bitsForRest: number,
  tol: number,
  warnings: string[],
): number[][][] {
  // Allocate a numCpU × numCpV grid of [x,y,z] points.
  const cp: number[][][] = [];
  for (let i = 0; i < numCpU; i++) {
    const row: number[][] = [];
    for (let j = 0; j < numCpV; j++) row.push([0, 0, 0]);
    cp.push(row);
  }
  if (numCpU === 0 || numCpV === 0) return cp;
  // First control point: 3 absolute quantised values using bitsForIsoMin
  cp[0][0][0] = readQuantisedSigned(br, bitsForIsoMin) * tol;
  cp[0][0][1] = readQuantisedSigned(br, bitsForIsoMin) * tol;
  cp[0][0][2] = readQuantisedSigned(br, bitsForIsoMin) * tol;
  // First row (i = 0): each P0,j = P0,j-1 + delta (3 quantised values @ bitsForIsoMin)
  for (let j = 1; j < numCpV; j++) {
    cp[0][j][0] = cp[0][j - 1][0] + readQuantisedSigned(br, bitsForIsoMin) * tol;
    cp[0][j][1] = cp[0][j - 1][1] + readQuantisedSigned(br, bitsForIsoMin) * tol;
    cp[0][j][2] = cp[0][j - 1][2] + readQuantisedSigned(br, bitsForIsoMin) * tol;
  }
  // First column (j = 0): each Pi,0 = Pi-1,0 + delta @ bitsForIsoMin
  for (let i = 1; i < numCpU; i++) {
    cp[i][0][0] = cp[i - 1][0][0] + readQuantisedSigned(br, bitsForIsoMin) * tol;
    cp[i][0][1] = cp[i - 1][0][1] + readQuantisedSigned(br, bitsForIsoMin) * tol;
    cp[i][0][2] = cp[i - 1][0][2] + readQuantisedSigned(br, bitsForIsoMin) * tol;
  }
  // Interior: predicted = P[i-1,j] + P[i,j-1] - P[i-1,j-1]
  // Stored delta = actual - predicted, quantised with bitsForRest.
  for (let i = 1; i < numCpU; i++) {
    for (let j = 1; j < numCpV; j++) {
      for (let c = 0; c < 3; c++) {
        const predicted = cp[i - 1][j][c] + cp[i][j - 1][c] - cp[i - 1][j - 1][c];
        const delta = readQuantisedSigned(br, bitsForRest) * tol;
        cp[i][j][c] = predicted + delta;
      }
    }
  }
  void warnings;
  return cp;
}

function readQuantisedSigned(br: BR, bitCount: number): number {
  if (bitCount === 0) return 0;
  const negative = br.readBoolean();
  const v = bitCount > 1 ? br.readBits(bitCount - 1) : 0;
  return negative ? -v : v;
}

function readCompressedKnotVector(br: BR, numKnots: number, warnings: string[]): number[] {
  // type_param_u/v: UnsignedIntegerWithVariableBitNumber (2 bits)
  const typeParam = br.readBits(2);
  // number_bit_parameter: UnsignedIntegerWithVariableBitNumber (8 bits)
  const numBitParameter = br.readBits(8);
  if (numBitParameter > 32) {
    warnings.push(`CompressedKnotVector: implausible num_bit_parameter ${numBitParameter}`);
    return [];
  }
  const knotTolerance = numBitParameter > 0 ? 1 / (1 << (numBitParameter - 1)) : 0;
  const knots: number[] = [];
  // First knot stored as UnsignedIntegerWithVariableBitNumber on numBitParameter bits
  let prevKnot = 0;
  if (numKnots > 0) {
    prevKnot = readQuantisedSigned(br, numBitParameter) * knotTolerance;
    knots.push(prevKnot);
    // Remaining knots stored as deltas
    for (let i = 1; i < numKnots; i++) {
      const delta = readQuantisedSigned(br, numBitParameter) * knotTolerance;
      const k = prevKnot + delta;
      knots.push(k);
      prevKnot = k;
    }
  }
  void typeParam;
  return knots;
}

function readCompressedWeights(br: BR, numCpU: number, numCpV: number, warnings: string[]): number[][] {
  const numBitWeight = br.readBits(8);
  const weightTolerance = numBitWeight > 0 ? 1 / (1 << (numBitWeight - 1)) : 0;
  if (numBitWeight > 32) {
    warnings.push(`CompressedWeights: implausible num_bit_weight ${numBitWeight}`);
    return [];
  }
  const weights: number[][] = [];
  for (let i = 0; i < numCpU; i++) {
    const row: number[] = [];
    for (let j = 0; j < numCpV; j++) {
      const w = readQuantisedSigned(br, numBitWeight) * weightTolerance;
      row.push(w);
    }
    weights.push(row);
  }
  return weights;
}

// ---------------------------------------------------------------------------
//  CompressedCurve (§8.9.21.9) — best-effort field reader
// ---------------------------------------------------------------------------

export type CompressedCurve =
  | { kind: 'Line'; start: { x: number; y: number; z: number }; end: { x: number; y: number; z: number } }
  | { kind: 'Circle'; particularRadius: number | null; isParticular: boolean }
  | { kind: 'BsplineHermite'; degree: number; knotCount: number; pointCount: number }
  | { kind: 'Composite'; subcurves: CompressedCurve[] }
  | { kind: 'Unknown'; entityType: number };

export function readCompressedCurve(br: BR, tolerance: number, warnings: string[]): CompressedCurve {
  const t = readCompressedEntityType(br);
  switch (t) {
    case PRC_HCG_Line: {
      const start = readCompressedPoint(br, tolerance);
      const end = readCompressedPoint(br, tolerance);
      return { kind: 'Line', start, end };
    }
    case PRC_HCG_Circle: {
      const isParticular = br.readBoolean();
      let particularRadius: number | null = null;
      if (isParticular) {
        particularRadius = readPrcDouble(br);
      } else {
        // GeneralCircle — we read the headline doubles and skip the rest
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br); // center
        readPrcDouble(br); // radius
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br); // normal
      }
      return { kind: 'Circle', particularRadius, isParticular };
    }
    case PRC_HCG_BsplineHermiteCurve: {
      const degree = br.readCharacter();
      const knotCount = br.readUnsignedInteger();
      const pointCount = br.readUnsignedInteger();
      // Skip per-knot + per-point payloads
      for (let i = 0; i < knotCount; i++) readPrcDouble(br);
      for (let i = 0; i < pointCount; i++) readCompressedPoint(br, tolerance);
      return { kind: 'BsplineHermite', degree, knotCount, pointCount };
    }
    case PRC_HCG_CompositeCurve: {
      const n = br.readUnsignedInteger();
      if (n > 1024) {
        warnings.push(`CompressedCurve(Composite): implausible subcurve count ${n}`);
        return { kind: 'Unknown', entityType: t };
      }
      const subcurves: CompressedCurve[] = [];
      for (let i = 0; i < n; i++) subcurves.push(readCompressedCurve(br, tolerance, warnings));
      return { kind: 'Composite', subcurves };
    }
    default:
      warnings.push(`CompressedCurve: unknown type ${t}`);
      return { kind: 'Unknown', entityType: t };
  }
}

// ---------------------------------------------------------------------------
//  ContentCompressedFace (§8.9.21.7) — common-header reader
// ---------------------------------------------------------------------------

/**
 * Read ContentCompressedFace common header: surface + face metadata. The
 * specific Iso/Ana layouts append more fields after this.
 */
export function readContentCompressedFace(br: BR, tolerance: number, warnings: string[]): {
  hasOrientation: boolean;
  orientationSurface: boolean;
  domainBoxIndex: number;
  hasNormalReversed: boolean;
  normalReversed: boolean;
  trimLoops: { vertices: number; curves: CompressedCurve[] }[];
} {
  const hasOrientation = br.readBoolean();
  const orientationSurface = hasOrientation ? br.readBoolean() : false;
  const domainBoxIndex = br.readUnsignedInteger();
  const hasNormalReversed = br.readBoolean();
  const normalReversed = hasNormalReversed ? br.readBoolean() : false;
  // Read loops until we hit PRC_HCG_EndLoop.
  const trimLoops: { vertices: number; curves: CompressedCurve[] }[] = [];
  let safety = 256;
  while (safety-- > 0) {
    const t = readCompressedEntityType(br);
    if (t === PRC_HCG_EndLoop) {
      // Final loop — has its own vertex+curve list
      const loop = readTrimLoopBody(br, tolerance, warnings);
      trimLoops.push(loop);
      break;
    }
    if (t === PRC_HCG_NewLoop) {
      const loop = readTrimLoopBody(br, tolerance, warnings);
      trimLoops.push(loop);
      continue;
    }
    warnings.push(`ContentCompressedFace: expected NewLoop/EndLoop, got ${t}`);
    break;
  }
  return { hasOrientation, orientationSurface, domainBoxIndex, hasNormalReversed, normalReversed, trimLoops };
}

function readTrimLoopBody(br: BR, tolerance: number, warnings: string[]): { vertices: number; curves: CompressedCurve[] } {
  const nVertices = br.readUnsignedInteger();
  if (nVertices > 1 << 16) {
    warnings.push(`TrimLoop: implausible vertex count ${nVertices}`);
    return { vertices: 0, curves: [] };
  }
  for (let i = 0; i < nVertices; i++) readCompressedVertex(br, tolerance);
  const nCurves = br.readUnsignedInteger();
  if (nCurves > 1 << 16) {
    warnings.push(`TrimLoop: implausible curve count ${nCurves}`);
    return { vertices: nVertices, curves: [] };
  }
  const curves: CompressedCurve[] = [];
  for (let i = 0; i < nCurves; i++) curves.push(readCompressedCurve(br, tolerance, warnings));
  return { vertices: nVertices, curves };
}

// ---------------------------------------------------------------------------
//  Compressed face dispatcher
// ---------------------------------------------------------------------------

export interface CompressedFace {
  type: number;
  fields: Record<string, unknown>;
}

export function readCompressedFace(br: BR, tolerance: number, warnings: string[]): CompressedFace {
  const t = readCompressedEntityType(br);
  const fields: Record<string, unknown> = {};
  switch (t) {
    case PRC_HCG_IsoPlane:
    case PRC_HCG_AnaPlane: {
      fields.x = readPrcDouble(br);
      fields.y = readPrcDouble(br);
      fields.positiveZ = br.readBoolean();
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      break;
    }
    case PRC_HCG_IsoCylinder:
    case PRC_HCG_IsoSphere:
    case PRC_HCG_IsoCone: {
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      break;
    }
    case PRC_HCG_IsoTorus: {
      fields.isMajorRadius = br.readBoolean();
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      break;
    }
    case PRC_HCG_AnaCylinder: {
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      fields.point = readCompressedPoint(br, tolerance);
      fields.direction = readCompressedPoint(br, tolerance);
      break;
    }
    case PRC_HCG_AnaTorus: {
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      fields.center = readCompressedPoint(br, tolerance);
      fields.xAxis = readCompressedPoint(br, tolerance);
      fields.yAxis = { x: readPrcDouble(br), y: readPrcDouble(br), z: readPrcDouble(br) };
      break;
    }
    case PRC_HCG_AnaSphere: {
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      fields.sphereCenter = readCompressedPoint(br, tolerance);
      break;
    }
    case PRC_HCG_AnaCone: {
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      fields.axisPoint = readCompressedPoint(br, tolerance);
      fields.apexPoint = readCompressedPoint(br, tolerance);
      break;
    }
    case PRC_HCG_AnaGenericFace: {
      fields.surfaceEntityType = br.readUnsignedInteger();
      warnings.push(`PRC_HCG_AnaGenericFace: surface entity body skip not implemented; cursor may desync.`);
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      break;
    }
    case PRC_HCG_IsoNurbs:
    case PRC_HCG_AnaNurbs: {
      fields.face = readContentCompressedFace(br, tolerance, warnings);
      fields.nurbs = readCompressedNurbs(br, tolerance, warnings);
      break;
    }
    default:
      warnings.push(`readCompressedFace: unknown compressed face type ${t}`);
  }
  return { type: t, fields };
}
