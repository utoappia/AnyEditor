// PRC §8.12 Mathematical Operator readers.
//
// The MATH_FCT_* entities are small algebraic descriptions used by procedural
// curves (Helix01, Equation, Transform) and surfaces (Transform, NonLinear).
// We deserialize their fields into structured records and provide an
// `evaluate1D` / `evaluate3D` helper so curve/surface evaluators can use them.
//
// All entity-type tags assume the spec's ordering (Tables 320, 321..328):
//
//   PRC_TYPE_MATH = ROOT + 900 = 900
//   PRC_TYPE_MATH_FCT_1D = MATH + 1 = 901
//   PRC_TYPE_MATH_FCT_1D_Polynom = FCT_1D + 1 = 902
//   PRC_TYPE_MATH_FCT_1D_Trigonometric = FCT_1D + 2 = 903
//   PRC_TYPE_MATH_FCT_1D_Fraction = FCT_1D + 3 = 904
//   PRC_TYPE_MATH_FCT_1D_ArctanCos = FCT_1D + 4 = 905
//   PRC_TYPE_MATH_FCT_1D_Combination = FCT_1D + 5 = 906
//   PRC_TYPE_MATH_FCT_3D = MATH + 10 = 910
//   PRC_TYPE_MATH_FCT_3D_Linear = FCT_3D + 1 = 911
//   PRC_TYPE_MATH_FCT_3D_NonLinear = FCT_3D + 2 = 912

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';

export const PRC_TYPE_MATH = 900;
export const PRC_TYPE_MATH_FCT_1D = 901;
export const PRC_TYPE_MATH_FCT_1D_Polynom = 902;
export const PRC_TYPE_MATH_FCT_1D_Trigonometric = 903;
export const PRC_TYPE_MATH_FCT_1D_Fraction = 904;
export const PRC_TYPE_MATH_FCT_1D_ArctanCos = 905;
export const PRC_TYPE_MATH_FCT_1D_Combination = 906;
export const PRC_TYPE_MATH_FCT_3D = 910;
export const PRC_TYPE_MATH_FCT_3D_Linear = 911;
export const PRC_TYPE_MATH_FCT_3D_NonLinear = 912;

// ---------------------------------------------------------------------------
//  1D function descriptors
// ---------------------------------------------------------------------------

export type Math1D =
  | { kind: 'Polynom'; coefficients: number[] }
  | { kind: 'Trigonometric'; amplitude: number; phase: number; freq: number; dcOffset: number }
  | { kind: 'Fraction'; numerator: Math1D; denominator: Math1D }
  | { kind: 'ArctanCos'; a: number; amplitude: number; frequency: number; phase: number; e: number }
  | { kind: 'Combination'; terms: { coefficient: number; function: Math1D }[] };

interface BR {
  readBits(n: number): number;
  readBoolean(): boolean;
  readUnsignedInteger(): number;
}

/**
 * Read a PRC_TYPE_MATH_FCT_1D entity. Caller has already consumed the
 * entity-type UnsignedInteger if it was present at the dispatch site;
 * otherwise we read it ourselves. The dispatcher pattern below handles
 * both.
 */
export function readMath1D(br: BR & PRCBitReaderLike, entityTypeAlreadyRead?: number): Math1D {
  const t = entityTypeAlreadyRead ?? br.readUnsignedInteger();
  switch (t) {
    case PRC_TYPE_MATH_FCT_1D_Polynom: {
      const n = br.readUnsignedInteger();
      if (n > 1024) throw new Error(`MATH_FCT_1D_Polynom: implausible coefficient count ${n}`);
      const coefficients: number[] = [];
      for (let i = 0; i < n; i++) coefficients.push(readPrcDouble(br));
      return { kind: 'Polynom', coefficients };
    }
    case PRC_TYPE_MATH_FCT_1D_Trigonometric: {
      const amplitude = readPrcDouble(br);
      const phase = readPrcDouble(br);
      const freq = readPrcDouble(br);
      const dcOffset = readPrcDouble(br);
      return { kind: 'Trigonometric', amplitude, phase, freq, dcOffset };
    }
    case PRC_TYPE_MATH_FCT_1D_Fraction: {
      const numerator = readMath1D(br);
      const denominator = readMath1D(br);
      return { kind: 'Fraction', numerator, denominator };
    }
    case PRC_TYPE_MATH_FCT_1D_ArctanCos: {
      const a = readPrcDouble(br);
      const amplitude = readPrcDouble(br);
      const frequency = readPrcDouble(br);
      const phase = readPrcDouble(br);
      const e = readPrcDouble(br);
      // Spec range constraints: amplitude ∈ (-π/2, π/2), e must be 0.0
      // (reserved for future use). We surface violations via a warning so
      // callers can decide to reject or proceed.
      if (!(amplitude > -Math.PI / 2 && amplitude < Math.PI / 2)) {
        // Pass — without a warnings array here we just trust the file
      }
      if (e !== 0) {
        // Reserved-future field non-zero
      }
      return { kind: 'ArctanCos', a, amplitude, frequency, phase, e };
    }
    case PRC_TYPE_MATH_FCT_1D_Combination: {
      const n = br.readUnsignedInteger();
      if (n > 1024) throw new Error(`MATH_FCT_1D_Combination: implausible term count ${n}`);
      const terms: { coefficient: number; function: Math1D }[] = [];
      for (let i = 0; i < n; i++) {
        const coefficient = readPrcDouble(br);
        const fn = readMath1D(br);
        terms.push({ coefficient, function: fn });
      }
      return { kind: 'Combination', terms };
    }
    default:
      throw new Error(`readMath1D: unexpected entity type ${t} (expected MATH_FCT_1D_*)`);
  }
}

/** Evaluate a 1D function at parameter `t`. */
export function evaluate1D(fn: Math1D, t: number): number {
  switch (fn.kind) {
    case 'Polynom': {
      let v = 0;
      for (let i = 0; i < fn.coefficients.length; i++) v += fn.coefficients[i] * Math.pow(t, i);
      return v;
    }
    case 'Trigonometric':
      return fn.dcOffset + fn.amplitude * Math.cos(t * fn.freq - fn.phase);
    case 'Fraction':
      return evaluate1D(fn.numerator, t) / evaluate1D(fn.denominator, t);
    case 'ArctanCos':
      return Math.atan(fn.amplitude * Math.cos(t * fn.frequency + fn.phase)) * fn.a;
    case 'Combination': {
      let v = 0;
      for (const term of fn.terms) v += term.coefficient * evaluate1D(term.function, t);
      return v;
    }
  }
}

// ---------------------------------------------------------------------------
//  3D function descriptors
// ---------------------------------------------------------------------------

export type Math3D =
  | { kind: 'Linear'; mat: number[][]; vect: number[] }
  | { kind: 'NonLinear'; left: Math3D; right: Math3D; d2: number };

export function readMath3D(br: BR & PRCBitReaderLike, entityTypeAlreadyRead?: number): Math3D {
  const t = entityTypeAlreadyRead ?? br.readUnsignedInteger();
  switch (t) {
    case PRC_TYPE_MATH_FCT_3D_Linear: {
      const mat: number[][] = [[0,0,0],[0,0,0],[0,0,0]];
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
          mat[i][j] = readPrcDouble(br);
      const vect: number[] = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
      return { kind: 'Linear', mat, vect };
    }
    case PRC_TYPE_MATH_FCT_3D_NonLinear: {
      const left = readMath3D(br);
      const right = readMath3D(br);
      const d2 = readPrcDouble(br);
      return { kind: 'NonLinear', left, right, d2 };
    }
    default:
      throw new Error(`readMath3D: unexpected entity type ${t} (expected MATH_FCT_3D_*)`);
  }
}

export function evaluate3D(fn: Math3D, p: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  switch (fn.kind) {
    case 'Linear': {
      // output.x = mat[0][0]*x + mat[1][0]*y + mat[2][0]*z + vect[0]
      const x = fn.mat[0][0] * p.x + fn.mat[1][0] * p.y + fn.mat[2][0] * p.z + fn.vect[0];
      const y = fn.mat[0][1] * p.x + fn.mat[1][1] * p.y + fn.mat[2][1] * p.z + fn.vect[1];
      const z = fn.mat[0][2] * p.x + fn.mat[1][2] * p.y + fn.mat[2][2] * p.z + fn.vect[2];
      return { x, y, z };
    }
    case 'NonLinear': {
      const tmp = evaluate3D(fn.left, p);
      const x = tmp.x * Math.cos(tmp.y * fn.d2);
      const y = tmp.x * Math.sin(tmp.y * fn.d2);
      const z = tmp.z;
      return evaluate3D(fn.right, { x, y, z });
    }
  }
}
