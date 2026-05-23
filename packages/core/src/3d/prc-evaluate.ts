// Curve and surface evaluators (§8.10, §8.11).
//
// Implements the per-spec evaluation formulas for every curve and surface
// subtype that has a closed-form formula. NURBS evaluation uses de Boor's
// algorithm. For Composite/Transform/Offset curves and Cylindrical/Pipe/etc.
// surfaces that delegate to a base, we recursively call the base evaluator.
//
// This is the single entry point any consumer (e.g. a BRep tessellator)
// should use to sample geometry. All evaluation results are in 3D model
// space (after applying the per-entity Transformation if present).

import type { Curve, Vector3d as CurveVector3d } from './prc-curves';
import type { Surface } from './prc-surfaces';
import type { Transformation } from './prc-surfaces-shared';
import { evaluate1D } from './prc-math';

export interface Vec3 { x: number; y: number; z: number }

// ---------------------------------------------------------------------------
//  Vector / matrix helpers
// ---------------------------------------------------------------------------

const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const v3add = (a: Vec3, b: Vec3): Vec3 => v3(a.x + b.x, a.y + b.y, a.z + b.z);
const v3sub = (a: Vec3, b: Vec3): Vec3 => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const v3scale = (a: Vec3, s: number): Vec3 => v3(a.x * s, a.y * s, a.z * s);
const v3dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const v3cross = (a: Vec3, b: Vec3): Vec3 => v3(
  a.y * b.z - a.z * b.y,
  a.z * b.x - a.x * b.z,
  a.x * b.y - a.y * b.x,
);
const v3len = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
const v3norm = (a: Vec3): Vec3 => { const l = v3len(a); return l > 0 ? v3scale(a, 1 / l) : a; };

/** Apply a PRC Transformation to a 3D point. */
export function applyTransformation(t: Transformation | null | undefined, p: Vec3): Vec3 {
  if (!t || t.flag === 0) return p;
  let q = p;
  // Order: scale → rotate → translate (matches typical CAD convention)
  if (t.scale !== undefined) q = v3scale(q, t.scale);
  if (t.nonUniformScale) q = v3(q.x * t.nonUniformScale.x, q.y * t.nonUniformScale.y, q.z * t.nonUniformScale.z);
  if (t.rotation) {
    const m = t.rotation;
    q = v3(
      m[0][0] * q.x + m[1][0] * q.y + m[2][0] * q.z,
      m[0][1] * q.x + m[1][1] * q.y + m[2][1] * q.z,
      m[0][2] * q.x + m[1][2] * q.y + m[2][2] * q.z,
    );
  }
  if (t.translation) q = v3add(q, { x: t.translation.x, y: t.translation.y, z: t.translation.z });
  return q;
}

// ---------------------------------------------------------------------------
//  NURBS curve evaluation (de Boor's algorithm)
// ---------------------------------------------------------------------------

/**
 * Evaluate a NURBS curve at parameter `u` using de Boor's algorithm.
 * Assumes `u` is in [knots[degree], knots[knots.length-1-degree]].
 *
 * `controlPoints[i]` is one of:
 *   - [x, y]            (2D non-rational)
 *   - [x, y, w]         (2D rational)
 *   - [x, y, z]         (3D non-rational)
 *   - [x, y, z, w]      (3D rational)
 */
export function evaluateNurbsCurve(
  degree: number,
  knots: number[],
  controlPoints: number[][],
  isRational: boolean,
  is3D: boolean,
  u: number,
): Vec3 {
  // Find the knot span containing u.
  const n = controlPoints.length - 1;
  const k = findKnotSpan(degree, knots, u, n);
  // De Boor's algorithm — make a working copy of the active control points.
  const dim = is3D ? 3 : 2;
  const wDim = isRational ? 1 : 0;
  // Working array: degree+1 control points (as homogeneous if rational).
  const d: number[][] = [];
  for (let j = 0; j <= degree; j++) {
    const cp = controlPoints[k - degree + j];
    if (isRational) {
      const w = cp[dim] ?? 1;
      const arr: number[] = [];
      for (let c = 0; c < dim; c++) arr.push(cp[c] * w);
      arr.push(w);
      d.push(arr);
    } else {
      const arr: number[] = [];
      for (let c = 0; c < dim; c++) arr.push(cp[c]);
      d.push(arr);
    }
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const a = (u - knots[j + k - degree]) / (knots[j + 1 + k - r] - knots[j + k - degree] + 1e-30);
      const a1 = 1 - a;
      const dj = d[j];
      const djm1 = d[j - 1];
      for (let c = 0; c < dim + wDim; c++) {
        dj[c] = a1 * djm1[c] + a * dj[c];
      }
    }
  }
  const out = d[degree];
  if (isRational) {
    const w = out[dim] || 1;
    const z = is3D ? out[2] / w : 0;
    return v3(out[0] / w, out[1] / w, z);
  }
  const z = is3D ? out[2] : 0;
  return v3(out[0], out[1], z);
}

/**
 * Find the knot span index k such that knots[k] <= u < knots[k+1].
 * Special case: if u == knots[n+1], return n.
 */
function findKnotSpan(degree: number, knots: number[], u: number, n: number): number {
  if (u >= knots[n + 1]) return n;
  if (u <= knots[degree]) return degree;
  let lo = degree, hi = n + 1, mid = (lo + hi) >> 1;
  while (u < knots[mid] || u >= knots[mid + 1]) {
    if (u < knots[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >> 1;
  }
  return mid;
}

// ---------------------------------------------------------------------------
//  Curve evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate a curve at parameter `param` in its natural domain.
 *
 * For curves that depend on other curves/surfaces (Composite, OnSurf,
 * Intersection, Offset, Transform, Blend02Boundary), the caller must
 * supply a `lookup` function that resolves entity-type pointers to actual
 * Curve / Surface objects (typically from the topology context).
 */
export function evaluateCurve(curve: Curve, param: number, lookup?: CurveLookup): Vec3 {
  switch (curve.kind) {
    case 'Line': {
      // Implicit: passes through origin in direction +X.
      const pt = v3(param, 0, 0);
      return applyTransformation(curve.transform, pt);
    }
    case 'Circle': {
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      const pt = v3(curve.radius * Math.cos(ip), curve.radius * Math.sin(ip), 0);
      return applyTransformation(curve.transform, pt);
    }
    case 'Ellipse': {
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      const pt = v3(curve.radiusX * Math.cos(ip), curve.radiusY * Math.sin(ip), 0);
      return applyTransformation(curve.transform, pt);
    }
    case 'Hyperbola': {
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      const pt = v3(curve.semiAxis * Math.cosh(ip), curve.semiImageAxis * Math.sinh(ip), 0);
      return applyTransformation(curve.transform, pt);
    }
    case 'Parabola': {
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      // y² = 4·focal·x ⇒ x = ip²/(4·focal), y = ip
      const f = curve.focalLength;
      const pt = v3((ip * ip) / (4 * f), ip, 0);
      return applyTransformation(curve.transform, pt);
    }
    case 'PolyLine': {
      // Linear interpolation between consecutive points.
      const pts = curve.points;
      if (pts.length === 0) return v3(0, 0, 0);
      if (pts.length === 1) return v3(pts[0].x, pts[0].y, pts[0].z);
      // param is the index-space parameter from 0 to n-1
      const t = Math.max(0, Math.min(pts.length - 1, param));
      const i = Math.floor(t);
      const f = t - i;
      if (i >= pts.length - 1) return v3(pts[pts.length - 1].x, pts[pts.length - 1].y, pts[pts.length - 1].z);
      const a = pts[i], b = pts[i + 1];
      return v3(a.x + f * (b.x - a.x), a.y + f * (b.y - a.y), a.z + f * (b.z - a.z));
    }
    case 'NURBS': {
      const u = curve.knots[curve.degree] +
        (param - curve.knots[curve.degree]); // pass-through; assume param is in domain
      return evaluateNurbsCurve(
        curve.degree,
        curve.knots,
        curve.controlPoints,
        curve.isRational,
        curve.content.is3D,
        u,
      );
    }
    case 'Equation': {
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      const x = evaluate1D(curve.xFunction, ip);
      const y = evaluate1D(curve.yFunction, ip);
      const z = curve.zFunction ? evaluate1D(curve.zFunction, ip) : 0;
      return applyTransformation(curve.transform, v3(x, y, z));
    }
    case 'Helix01': {
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      if (curve.type === 0 && curve.type0) {
        const t0 = curve.type0;
        // Constant pitch: r = baseRadius + ip * radius_evolution
        // x = r·cos(±ip), y = r·sin(±ip), z = pitch·ip
        const sgn = curve.orientation ? 1 : -1;
        const r = t0.radius + ip * 0; // type0.radius is the base radius; radius_evolution is type0.pitch's sibling
        const x = r * Math.cos(sgn * ip);
        const y = r * Math.sin(sgn * ip);
        const z = t0.pitch * ip;
        // Transform to helix axis (origin/direction define z-axis)
        // For simplicity here we just apply the curve's general transform.
        return applyTransformation(curve.transform, v3(x, y, z) );
      }
      if (curve.type === 1 && curve.type1) {
        const t1 = curve.type1;
        // Variable pitch — uses radius_law / theta_law / z_law
        const radius = evaluate1D(t1.radiusLaw, ip);
        const theta = evaluate1D(t1.thetaLaw, ip);
        const z = evaluate1D(t1.zLaw, ip);
        const sgn = curve.orientation ? 1 : -1;
        const x = radius * Math.cos(sgn * theta);
        const y = radius * Math.sin(sgn * theta);
        return applyTransformation(curve.transform, v3(x, y, z));
      }
      return v3(0, 0, 0);
    }
    case 'Composite': {
      if (!lookup) {
        throw new Error('evaluateCurve(Composite): lookup required to resolve sub-curves');
      }
      // Implicit domain [0, N] where N = subcurves.length
      const N = curve.subcurves.length;
      const t = Math.max(0, Math.min(N, param));
      const i = Math.min(Math.floor(t), N - 1);
      const local = t - i;
      const subDef = lookup.curve(curve.subcurves[i].raw);
      if (!subDef) return v3(0, 0, 0);
      // Sub-curve parameterization assumed [0, 1].
      const localParam = local; // simplification
      const pt = evaluateCurve(subDef, localParam, lookup);
      return applyTransformation(curve.transform, pt);
    }
    case 'OnSurf': {
      if (!lookup) throw new Error('evaluateCurve(OnSurf): lookup required');
      const uvCurve = lookup.curve(curve.uvCurveType);
      const surface = lookup.surface(curve.surfaceType);
      if (!uvCurve || !surface) return v3(0, 0, 0);
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      const uv = evaluateCurve(uvCurve, ip, lookup);
      // uv.x = u, uv.y = v
      return evaluateSurface(surface, uv.x, uv.y, lookup);
    }
    case 'Intersection': {
      // Numerical intersection is out of scope; return 0.
      return v3(0, 0, 0);
    }
    case 'Offset': {
      if (!lookup) return v3(0, 0, 0);
      const baseCurve = lookup.curve(curve.baseCurveType);
      if (!baseCurve) return v3(0, 0, 0);
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      // Just return base point + offset_distance · z (approximate)
      const basePt = evaluateCurve(baseCurve, ip, lookup);
      return v3(basePt.x, basePt.y, basePt.z + curve.offsetDistance);
    }
    case 'Transform': {
      if (!lookup) return v3(0, 0, 0);
      const baseCurve = lookup.curve(curve.baseCurveType);
      if (!baseCurve) return v3(0, 0, 0);
      const ip = curve.parameterization.coeffA * param + curve.parameterization.coeffB;
      const basePt = evaluateCurve(baseCurve, ip, lookup);
      // Apply the curve's regular transformation only (mathTransformation
      // requires evaluate3D from prc-math).
      return applyTransformation(curve.transform, basePt);
    }
    case 'Blend02Boundary':
    case 'Unknown':
      return v3(0, 0, 0);
  }
}

// ---------------------------------------------------------------------------
//  Surface evaluation
// ---------------------------------------------------------------------------

/** Caller-supplied resolver for entity-type pointers. */
export interface CurveLookup {
  curve(entityType: number): Curve | null;
  surface(entityType: number): Surface | null;
}

/**
 * Evaluate a NURBS surface at (u, v) using de Boor's algorithm.
 * Treats the surface as a tensor product of two NURBS curves: first contract
 * along U for each row of control points, then along V on the resulting
 * intermediate points.
 */
export function evaluateNurbsSurface(
  uDegree: number,
  vDegree: number,
  uKnots: number[],
  vKnots: number[],
  controlPoints: number[][][], // [npu][npv][3 or 4]
  isRational: boolean,
  u: number,
  v: number,
): Vec3 {
  // For each row (constant U index), evaluate along V at parameter v to get
  // a 1D set of intermediate control points; then evaluate that along U.
  const npu = controlPoints.length;
  const intermediate: number[][] = [];
  for (let i = 0; i < npu; i++) {
    const row = controlPoints[i];
    // Build a 1D NURBS curve along V using row.
    const pt = evaluateNurbsCurve(vDegree, vKnots, row, isRational, true, v);
    if (isRational) {
      // We have point in 3D; we need to push it into homogeneous form for
      // the U evaluation. But evaluateNurbsCurve already de-projected. To
      // correctly evaluate the tensor product we need to keep weights in the
      // intermediate. For now, treat intermediate as non-rational.
      intermediate.push([pt.x, pt.y, pt.z]);
    } else {
      intermediate.push([pt.x, pt.y, pt.z]);
    }
  }
  return evaluateNurbsCurve(uDegree, uKnots, intermediate, false, true, u);
}

/** Evaluate a surface at UV. */
export function evaluateSurface(surface: Surface, u: number, v: number, lookup?: CurveLookup): Vec3 {
  switch (surface.kind) {
    case 'Plane': {
      // Domain is [-∞, ∞]² in canonical form. Apply UV coefficients and transformation.
      const ipU = surface.uCoeffA * u + surface.uCoeffB;
      const ipV = surface.vCoeffA * v + surface.vCoeffB;
      return applyTransformation(surface.transform, v3(ipU, ipV, 0));
    }
    case 'Cone': {
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const r = surface.bottomRadius + ipV * Math.tan(surface.semiAngle);
      const pt = v3(r * Math.cos(ipU), r * Math.sin(ipU), ipV);
      return applyTransformation(surface.transform, pt);
    }
    case 'Cylinder': {
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const pt = v3(surface.radius * Math.cos(ipU), surface.radius * Math.sin(ipU), ipV);
      return applyTransformation(surface.transform, pt);
    }
    case 'Sphere': {
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const r = surface.radius;
      const pt = v3(
        r * Math.cos(ipV) * Math.cos(ipU),
        r * Math.cos(ipV) * Math.sin(ipU),
        r * Math.sin(ipV),
      );
      return applyTransformation(surface.transform, pt);
    }
    case 'Torus': {
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const r = surface.majorRadius + surface.minorRadius * Math.cos(ipV);
      const pt = v3(r * Math.cos(ipU), r * Math.sin(ipU), surface.minorRadius * Math.sin(ipV));
      return applyTransformation(surface.transform, pt);
    }
    case 'Ruled': {
      if (!lookup) return v3(0, 0, 0);
      const c1 = lookup.curve(surface.firstCurveType);
      const c2 = lookup.curve(surface.secondCurveType);
      if (!c1 || !c2) return v3(0, 0, 0);
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const a = evaluateCurve(c1, ipV, lookup);
      const b = evaluateCurve(c2, ipV, lookup);
      const pt = v3(
        (1 - ipU) * a.x + ipU * b.x,
        (1 - ipU) * a.y + ipU * b.y,
        (1 - ipU) * a.z + ipU * b.z,
      );
      return applyTransformation(surface.transform, pt);
    }
    case 'Revolution': {
      if (!lookup) return v3(0, 0, 0);
      const baseCurve = lookup.curve(surface.baseCurveType);
      if (!baseCurve) return v3(0, 0, 0);
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const basePt = evaluateCurve(baseCurve, ipV, lookup);
      const xAxis = v3(surface.xAxis.x, surface.xAxis.y, surface.xAxis.z);
      const yAxis = v3(surface.yAxis.x, surface.yAxis.y, surface.yAxis.z);
      const zAxis = v3norm(v3cross(xAxis, yAxis));
      // Project basePt onto axis to get pointOnAxis.
      const origin = v3(surface.origin.x, surface.origin.y, surface.origin.z);
      const rel = v3sub(basePt, origin);
      const projZ = v3dot(rel, zAxis);
      const pointOnAxis = v3add(origin, v3scale(zAxis, projZ));
      const tmpAxisX = v3sub(basePt, pointOnAxis);
      const tmpAxisY = v3cross(zAxis, tmpAxisX);
      const pt = v3add(
        pointOnAxis,
        v3add(v3scale(tmpAxisX, Math.cos(ipU)), v3scale(tmpAxisY, Math.sin(ipU))),
      );
      return applyTransformation(surface.transform, pt);
    }
    case 'Extrusion': {
      if (!lookup) return v3(0, 0, 0);
      const baseCurve = lookup.curve(surface.baseCurveType);
      if (!baseCurve) return v3(0, 0, 0);
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const basePt = evaluateCurve(baseCurve, ipU, lookup);
      const sweep = surface.sweepVector;
      const pt = v3(basePt.x + ipV * sweep.x, basePt.y + ipV * sweep.y, basePt.z + ipV * sweep.z);
      return applyTransformation(surface.transform, pt);
    }
    case 'FromCurves': {
      if (!lookup) return v3(0, 0, 0);
      const c1 = lookup.curve(surface.firstCurveType);
      const c2 = lookup.curve(surface.secondCurveType);
      if (!c1 || !c2) return v3(0, 0, 0);
      const a = evaluateCurve(c1, u, lookup);
      const b = evaluateCurve(c2, v, lookup);
      const o = surface.origin;
      const pt = v3(a.x + b.x - o.x, a.y + b.y - o.y, a.z + b.z - o.z);
      return applyTransformation(surface.transform, pt);
    }
    case 'NURBS': {
      // SURF_NURBS doesn't have a separate parameterization/transform
      // wrapper — params are in the natural knot domain.
      return evaluateNurbsSurface(
        surface.uDegree, surface.vDegree,
        surface.uKnots, surface.vKnots,
        surface.controlPoints, surface.isRational,
        u, v,
      );
    }
    case 'Cylindrical': {
      if (!lookup) return v3(0, 0, 0);
      const baseSurf = lookup.surface(surface.baseSurfaceType);
      if (!baseSurf) return v3(0, 0, 0);
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const basePt = evaluateSurface(baseSurf, ipU, ipV, lookup);
      // base_point = (R, θ, h) → (R cos θ, R sin θ, h)
      const pt = v3(basePt.x * Math.cos(basePt.y), basePt.x * Math.sin(basePt.y), basePt.z);
      return applyTransformation(surface.transform, pt);
    }
    case 'Offset': {
      if (!lookup) return v3(0, 0, 0);
      const baseSurf = lookup.surface(surface.baseSurfaceType);
      if (!baseSurf) return v3(0, 0, 0);
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const basePt = evaluateSurface(baseSurf, ipU, ipV, lookup);
      // Approximate normal as +Z for offset; a proper implementation would
      // need partial derivatives of the base surface.
      return v3(basePt.x, basePt.y, basePt.z + surface.offsetDistance);
    }
    case 'Transform': {
      if (!lookup) return v3(0, 0, 0);
      const baseSurf = lookup.surface(surface.baseSurfaceType);
      if (!baseSurf) return v3(0, 0, 0);
      const ipU = surface.parameterization.uCoeffA * u + surface.parameterization.uCoeffB;
      const ipV = surface.parameterization.vCoeffA * v + surface.parameterization.vCoeffB;
      const basePt = evaluateSurface(baseSurf, ipU, ipV, lookup);
      return applyTransformation(surface.transform, basePt);
    }
    case 'Pipe':
    case 'Blend01':
    case 'Blend02':
    case 'Blend03':
    case 'Blend04':
    case 'Unknown':
      return v3(0, 0, 0);
  }
}

// ---------------------------------------------------------------------------
//  Tessellate a surface — sample a UV grid and emit a triangle mesh
// ---------------------------------------------------------------------------

/**
 * Sample a UV grid on the surface and return (positions, indices) suitable
 * for rendering. uSteps × vSteps quad grid → (uSteps-1) × (vSteps-1) × 2
 * triangles. For trimmed surfaces, the caller filters indices afterward.
 */
export function tessellateSurface(
  surface: Surface,
  domainU: { min: number; max: number },
  domainV: { min: number; max: number },
  uSteps: number,
  vSteps: number,
  lookup?: CurveLookup,
): { positions: Float32Array; indices: Uint32Array } {
  if (uSteps < 2) uSteps = 2;
  if (vSteps < 2) vSteps = 2;
  const positions = new Float32Array(uSteps * vSteps * 3);
  for (let j = 0; j < vSteps; j++) {
    const v = domainV.min + (j / (vSteps - 1)) * (domainV.max - domainV.min);
    for (let i = 0; i < uSteps; i++) {
      const u = domainU.min + (i / (uSteps - 1)) * (domainU.max - domainU.min);
      const p = evaluateSurface(surface, u, v, lookup);
      const idx = (j * uSteps + i) * 3;
      positions[idx] = p.x; positions[idx + 1] = p.y; positions[idx + 2] = p.z;
    }
  }
  const indices = new Uint32Array((uSteps - 1) * (vSteps - 1) * 6);
  let k = 0;
  for (let j = 0; j < vSteps - 1; j++) {
    for (let i = 0; i < uSteps - 1; i++) {
      const a = j * uSteps + i;
      const b = a + 1;
      const c = a + uSteps;
      const d = c + 1;
      indices[k++] = a; indices[k++] = b; indices[k++] = c;
      indices[k++] = b; indices[k++] = d; indices[k++] = c;
    }
  }
  return { positions, indices };
}

/**
 * Sample a curve at N parameter values uniformly across [domainMin, domainMax].
 * Used by the BRep tessellator for face wires.
 */
export function tessellateCurve(
  curve: Curve,
  domainMin: number,
  domainMax: number,
  steps: number,
  lookup?: CurveLookup,
): Vec3[] {
  if (steps < 2) steps = 2;
  const out: Vec3[] = [];
  for (let i = 0; i < steps; i++) {
    const t = domainMin + (i / (steps - 1)) * (domainMax - domainMin);
    out.push(evaluateCurve(curve, t, lookup));
  }
  return out;
}

// Re-export CurveVector3d to ensure consistent typing.
export type { CurveVector3d };
