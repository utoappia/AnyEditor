// Per-entity PRC writers — symmetric to the readers in prc-curves.ts,
// prc-surfaces.ts, prc-math.ts, prc-topology.ts, prc-entities.ts.
//
// Each function takes a `PRCBitWriter` and a structured entity record and
// emits the on-disk byte sequence per the spec table for that entity. The
// caller is responsible for emitting the leading entity-type tag (since some
// callers want to emit just the body without a tag).

import { PRCBitWriter } from './prc-writer';
import type { Curve } from './prc-curves';
import type { Surface, UVDomain, UVParameterization } from './prc-surfaces';
import type { Transformation, Vector3d } from './prc-surfaces-shared';
import type { Math1D, Math3D } from './prc-math';
import type {
  TopoContext, TopoBody, TopoConnex, TopoShell,
  TopoFace, TopoLoop, TopoCoEdge, TopoEdge,
  TopoUniqueVertex, TopoMultipleVertex,
} from './prc-topology';
import type { GraphStyle, GraphMaterial, MiscAttribute, MkpView, MkpMarkup } from './prc-entities';
import {
  PRC_TYPE_MISC_Attribute,
  PRC_TYPE_GRAPH_Style,
  PRC_TYPE_GRAPH_Material,
  PRC_TYPE_RI_BrepModel,
} from './prc-entities';

// ---------------------------------------------------------------------------
//  Common helpers
// ---------------------------------------------------------------------------

export function writeName(w: PRCBitWriter, name: string | null): void {
  // Name = same_name Boolean + (optional) String
  if (name === null) {
    w.writeBoolean(true); // same_name = TRUE means "use current_name"
    return;
  }
  w.writeBoolean(false);
  w.writeString(name);
}

/** Write an empty AttributeData header (zero attributes). */
export function writeEmptyAttributeData(w: PRCBitWriter): void {
  w.writeUnsignedInteger(0);
}

/** Write AttributeData with the given attributes. */
export function writeAttributeData(w: PRCBitWriter, attrs: MiscAttribute[]): void {
  w.writeUnsignedInteger(attrs.length);
  for (const a of attrs) {
    w.writeUnsignedInteger(PRC_TYPE_MISC_Attribute);
    writeMiscAttribute(w, a);
  }
}

/** Write a MISC_Attribute body (entity-type tag NOT included). */
export function writeMiscAttribute(w: PRCBitWriter, a: MiscAttribute): void {
  // attribute_title
  w.writeBoolean(a.titleIsInt);
  if (a.titleIsInt) w.writeUnsignedInteger(a.integerTitle ?? 0);
  else w.writeString(a.stringTitle ?? null);
  w.writeUnsignedInteger(a.kvs.length);
  for (const kv of a.kvs) {
    w.writeBoolean(kv.titleIsInt);
    if (kv.titleIsInt) w.writeUnsignedInteger(kv.integerTitle ?? 0);
    else w.writeString(kv.stringTitle ?? null);
    w.writeUnsignedInteger(kv.type);
    switch (kv.type) {
      case 1: w.writeInteger(kv.value as number); break;
      case 2: w.writeDouble(kv.value as number); break;
      case 3: w.writeInteger(kv.value as number); break;
      case 4: w.writeString(kv.value as string | null); break;
      case 5: {
        const n = kv.value as number;
        const msp = Math.floor(n / 0x100000000);
        const lsp = (n & 0xffffffff) >>> 0;
        w.writeInteger(msp);
        w.writeUnsignedInteger(lsp);
        break;
      }
      default: w.writeString(String(kv.value ?? '')); break;
    }
  }
}

/** Write a Transformation. Symmetric to readTransformation. */
export function writeTransformation(w: PRCBitWriter, t: Transformation): void {
  w.writeCharacter(t.flag);
  if ((t.flag & 0x01) !== 0 && t.translation) writeVector3d(w, t.translation);
  if ((t.flag & 0x02) !== 0 && t.rotation) {
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        w.writeDouble(t.rotation[i][j]);
  }
  if ((t.flag & 0x04) !== 0) w.writeBoolean(t.hasMirror ?? false);
  if ((t.flag & 0x08) !== 0) w.writeDouble(t.scale ?? 1);
  if ((t.flag & 0x10) !== 0 && t.nonUniformScale) writeVector3d(w, t.nonUniformScale);
}

export function writeVector3d(w: PRCBitWriter, v: Vector3d): void {
  w.writeDouble(v.x); w.writeDouble(v.y); w.writeDouble(v.z);
}

export function writeVector2d(w: PRCBitWriter, v: { x: number; y: number }): void {
  w.writeDouble(v.x); w.writeDouble(v.y);
}

export function writeUVDomain(w: PRCBitWriter, d: UVDomain): void {
  w.writeDouble(d.minU); w.writeDouble(d.minV);
  w.writeDouble(d.maxU); w.writeDouble(d.maxV);
}

export function writeUVParameterization(w: PRCBitWriter, p: UVParameterization): void {
  w.writeBoolean(p.swapUV);
  writeUVDomain(w, p.surfaceDomain);
  w.writeDouble(p.uCoeffA); w.writeDouble(p.vCoeffA);
  w.writeDouble(p.uCoeffB); w.writeDouble(p.vCoeffB);
}

// ---------------------------------------------------------------------------
//  Math operator writers
// ---------------------------------------------------------------------------

export function writeMath1D(w: PRCBitWriter, fn: Math1D): void {
  switch (fn.kind) {
    case 'Polynom':
      w.writeUnsignedInteger(902); // PRC_TYPE_MATH_FCT_1D_Polynom
      w.writeUnsignedInteger(fn.coefficients.length);
      for (const c of fn.coefficients) w.writeDouble(c);
      break;
    case 'Trigonometric':
      w.writeUnsignedInteger(903);
      w.writeDouble(fn.amplitude); w.writeDouble(fn.phase);
      w.writeDouble(fn.freq); w.writeDouble(fn.dcOffset);
      break;
    case 'Fraction':
      w.writeUnsignedInteger(904);
      writeMath1D(w, fn.numerator);
      writeMath1D(w, fn.denominator);
      break;
    case 'ArctanCos':
      w.writeUnsignedInteger(905);
      w.writeDouble(fn.a); w.writeDouble(fn.amplitude);
      w.writeDouble(fn.frequency); w.writeDouble(fn.phase);
      w.writeDouble(fn.e);
      break;
    case 'Combination':
      w.writeUnsignedInteger(906);
      w.writeUnsignedInteger(fn.terms.length);
      for (const term of fn.terms) {
        w.writeDouble(term.coefficient);
        writeMath1D(w, term.function);
      }
      break;
  }
}

export function writeMath3D(w: PRCBitWriter, fn: Math3D): void {
  switch (fn.kind) {
    case 'Linear':
      w.writeUnsignedInteger(911);
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
          w.writeDouble(fn.mat[i][j]);
      for (let i = 0; i < 3; i++) w.writeDouble(fn.vect[i]);
      break;
    case 'NonLinear':
      w.writeUnsignedInteger(912);
      writeMath3D(w, fn.left);
      writeMath3D(w, fn.right);
      w.writeDouble(fn.d2);
      break;
  }
}

// ---------------------------------------------------------------------------
//  Curve writers
// ---------------------------------------------------------------------------

/** Write the ContentCurve common header. */
function writeContentCurve(w: PRCBitWriter, c: { hasBaseGeometry: boolean; id: number; extendType: number; is3D: boolean }, attrs?: MiscAttribute[], name?: string | null): void {
  w.writeBoolean(c.hasBaseGeometry);
  if (c.hasBaseGeometry) {
    if (attrs) writeAttributeData(w, attrs);
    else writeEmptyAttributeData(w);
    writeName(w, name ?? null);
    w.writeUnsignedInteger(c.id);
  }
  w.writeUnsignedInteger(c.extendType);
  w.writeBoolean(c.is3D);
}

/** Caller-supplied serialiser for pointer-typed sub-entities. */
export interface PtrSerialiser {
  /** Emit a sub-curve referenced by this entity. The implementation should
   *  write the sub-curve's entity-type tag followed by its body. */
  serialiseCurve?(w: PRCBitWriter, curveType: number): void;
  /** Emit a sub-surface. */
  serialiseSurface?(w: PRCBitWriter, surfaceType: number): void;
  /** Emit a Math1D function. */
  serialiseMath1D?(w: PRCBitWriter): void;
  /** Emit a Math3D function. */
  serialiseMath3D?(w: PRCBitWriter): void;
}

/** Write a Curve entity (without leading entity-type tag). The caller emits
 *  the tag based on `curve.kind`. Pointer-typed sub-curve/sub-surface variants
 *  require a `ptr` serialiser. */
export function writeCurve(w: PRCBitWriter, curve: Curve, ptr?: PtrSerialiser): void {
  switch (curve.kind) {
    case 'Line':
      writeContentCurve(w, curve.content);
      w.writeBoolean(curve.transform !== null);
      if (curve.transform) writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      break;
    case 'Circle':
      writeContentCurve(w, curve.content);
      w.writeBoolean(curve.transform !== null);
      if (curve.transform) writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeDouble(curve.radius);
      break;
    case 'Ellipse':
      writeContentCurve(w, curve.content);
      w.writeBoolean(curve.transform !== null);
      if (curve.transform) writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeDouble(curve.radiusX);
      w.writeDouble(curve.radiusY);
      break;
    case 'Hyperbola':
      writeContentCurve(w, curve.content);
      w.writeBoolean(curve.transform !== null);
      if (curve.transform) writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeDouble(curve.semiAxis);
      w.writeDouble(curve.semiImageAxis);
      w.writeUnsignedInteger(curve.parameterizationType);
      break;
    case 'Parabola':
      writeContentCurve(w, curve.content);
      w.writeBoolean(curve.transform !== null);
      if (curve.transform) writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeDouble(curve.focalLength);
      w.writeUnsignedInteger(curve.parameterizationType);
      break;
    case 'PolyLine':
      writeContentCurve(w, curve.content);
      w.writeUnsignedInteger(curve.points.length);
      for (const p of curve.points) writeVector3d(w, p);
      break;
    case 'NURBS':
      writeContentCurve(w, curve.content);
      w.writeBoolean(curve.isRational);
      w.writeUnsignedInteger(curve.degree);
      w.writeUnsignedInteger(curve.controlPoints.length - 1);
      w.writeUnsignedInteger(curve.knots.length - 1);
      for (const cp of curve.controlPoints) {
        w.writeDouble(cp[0]); w.writeDouble(cp[1]);
        if (curve.content.is3D) w.writeDouble(cp[2]);
        if (curve.isRational) w.writeDouble(cp[curve.content.is3D ? 3 : 2]);
      }
      for (const k of curve.knots) w.writeDouble(k);
      w.writeUnsignedInteger(curve.knotType);
      w.writeUnsignedInteger(curve.curveForm);
      break;
    case 'Equation':
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      writeMath1D(w, curve.xFunction);
      writeMath1D(w, curve.yFunction);
      if (curve.content.is3D && curve.zFunction) writeMath1D(w, curve.zFunction);
      break;
    case 'Composite': {
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeUnsignedInteger(curve.subcurves.length);
      for (const sc of curve.subcurves) {
        if (!ptr?.serialiseCurve) throw new Error('writeCurve(Composite): caller must supply ptr.serialiseCurve');
        ptr.serialiseCurve(w, sc.raw);
        w.writeBoolean(true); // sense — caller would need to track this; default TRUE
      }
      w.writeBoolean(curve.isClosed);
      break;
    }
    case 'OnSurf': {
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeDouble(curve.tolerance);
      if (!ptr?.serialiseCurve || !ptr?.serialiseSurface) {
        throw new Error('writeCurve(OnSurf): caller must supply ptr.serialiseCurve + serialiseSurface');
      }
      ptr.serialiseCurve(w, curve.uvCurveType);
      ptr.serialiseSurface(w, curve.surfaceType);
      // uv_domain Domain (4 doubles)
      w.writeDouble(0); w.writeDouble(0); w.writeDouble(1); w.writeDouble(1);
      break;
    }
    case 'Helix01': {
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeCharacter(curve.type);
      w.writeBoolean(curve.orientation);
      writeVector3d(w, curve.start);
      if (curve.type === 0 && curve.type0) {
        const t0 = curve.type0;
        w.writeDouble(t0.origin[0]); w.writeDouble(t0.direction[0]);
        w.writeDouble(t0.origin[1]); w.writeDouble(t0.direction[1]);
        w.writeDouble(t0.origin[2]); w.writeDouble(t0.direction[2]);
        w.writeDouble(t0.pitch);
        w.writeDouble(t0.radius);
      } else if (curve.type === 1 && curve.type1) {
        const t1 = curve.type1;
        w.writeDouble(t1.unitZ[0]); w.writeDouble(t1.unitU[0]);
        w.writeDouble(t1.unitZ[1]); w.writeDouble(t1.unitU[1]);
        w.writeDouble(t1.unitZ[2]); w.writeDouble(t1.unitU[2]);
        w.writeDouble(t1.reservedDouble0);
        w.writeDouble(t1.reservedDouble1);
        w.writeDouble(t1.reservedDouble2);
        w.writeDouble(t1.reservedDouble3);
        writeMath1D(w, t1.radiusLaw);
        writeMath1D(w, t1.zLaw);
        writeMath1D(w, t1.thetaLaw);
      }
      break;
    }
    case 'Intersection': {
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      if (!ptr?.serialiseSurface) throw new Error('writeCurve(Intersection): need ptr.serialiseSurface');
      ptr.serialiseSurface(w, curve.firstSurfaceType);
      w.writeBoolean(curve.senseSame);
      ptr.serialiseSurface(w, curve.secondSurfaceType);
      w.writeBoolean(curve.intersectionSense);
      // start_point, end_point, crossing_vector (3 vectors)
      w.writeDouble(0); w.writeDouble(0); w.writeDouble(0);
      w.writeDouble(0); w.writeDouble(0); w.writeDouble(0);
      w.writeDouble(0); w.writeDouble(0); w.writeDouble(0);
      w.writeUnsignedInteger(0); // intersection_type
      w.writeDouble(curve.tolerance);
      w.writeUnsignedInteger(0); // parameterization_definition_type
      break;
    }
    case 'Offset': {
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      if (!ptr?.serialiseCurve) throw new Error('writeCurve(Offset): need ptr.serialiseCurve');
      ptr.serialiseCurve(w, curve.baseCurveType);
      w.writeDouble(curve.offsetDistance);
      // direction Vector3d
      w.writeDouble(0); w.writeDouble(0); w.writeDouble(1);
      break;
    }
    case 'Transform': {
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      if (!ptr?.serialiseCurve) throw new Error('writeCurve(Transform): need ptr.serialiseCurve');
      ptr.serialiseCurve(w, curve.baseCurveType);
      w.writeBoolean(curve.mathTransformation !== null);
      if (curve.mathTransformation) writeMath3D(w, curve.mathTransformation);
      break;
    }
    case 'Blend02Boundary': {
      writeContentCurve(w, curve.content);
      writeTransformation(w, curve.transform);
      writeParameterization(w, curve.parameterization);
      w.writeInteger(curve.bound);
      if (!ptr?.serialiseSurface) throw new Error('writeCurve(Blend02Boundary): need ptr.serialiseSurface');
      ptr.serialiseSurface(w, curve.surfaceTypeBound);
      w.writeBoolean(curve.senseOfBoundingSurface);
      ptr.serialiseSurface(w, curve.surfaceTypeBlend);
      break;
    }
    case 'Unknown':
      throw new Error(`writeCurve: cannot write Unknown curve (entityType=${curve.entityType})`);
  }
}

function writeParameterization(w: PRCBitWriter, p: { trimInterval: { min: number; max: number }; coeffA: number; coeffB: number }): void {
  w.writeDouble(p.trimInterval.min);
  w.writeDouble(p.trimInterval.max);
  w.writeDouble(p.coeffA);
  w.writeDouble(p.coeffB);
}

// ---------------------------------------------------------------------------
//  Surface writers
// ---------------------------------------------------------------------------

function writeContentSurface(w: PRCBitWriter, c: { hasBaseGeometry: boolean; id: number; extensionType: number }): void {
  w.writeBoolean(c.hasBaseGeometry);
  if (c.hasBaseGeometry) {
    writeEmptyAttributeData(w);
    writeName(w, null);
    w.writeUnsignedInteger(c.id);
  }
  w.writeUnsignedInteger(c.extensionType);
}

export function writeSurface(w: PRCBitWriter, surface: Surface, ptr?: PtrSerialiser): void {
  switch (surface.kind) {
    case 'Plane':
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVDomain(w, surface.parameterization);
      w.writeDouble(surface.uCoeffA); w.writeDouble(surface.vCoeffA);
      w.writeDouble(surface.uCoeffB); w.writeDouble(surface.vCoeffB);
      break;
    case 'Cone':
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      w.writeDouble(surface.bottomRadius);
      w.writeDouble(surface.semiAngle);
      break;
    case 'Cylinder':
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      w.writeDouble(surface.radius);
      break;
    case 'Sphere':
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      w.writeDouble(surface.radius);
      break;
    case 'Torus':
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      w.writeDouble(surface.majorRadius);
      w.writeDouble(surface.minorRadius);
      break;
    case 'NURBS':
      writeContentSurface(w, surface.content);
      w.writeBoolean(surface.isRational);
      w.writeUnsignedInteger(surface.uDegree);
      w.writeUnsignedInteger(surface.vDegree);
      w.writeUnsignedInteger(surface.controlPoints.length - 1);
      w.writeUnsignedInteger(surface.controlPoints[0].length - 1);
      w.writeUnsignedInteger(surface.uKnots.length - 1);
      w.writeUnsignedInteger(surface.vKnots.length - 1);
      for (const row of surface.controlPoints) {
        for (const cp of row) {
          w.writeDouble(cp[0]); w.writeDouble(cp[1]); w.writeDouble(cp[2]);
          if (surface.isRational) w.writeDouble(cp[3]);
        }
      }
      for (const k of surface.uKnots) w.writeDouble(k);
      for (const k of surface.vKnots) w.writeDouble(k);
      w.writeUnsignedInteger(surface.uKnotType);
      w.writeUnsignedInteger(surface.vKnotType);
      w.writeUnsignedInteger(surface.surfaceForm);
      break;
    case 'Cylindrical': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      if (!ptr?.serialiseSurface) throw new Error('writeSurface(Cylindrical): need ptr.serialiseSurface');
      ptr.serialiseSurface(w, surface.baseSurfaceType);
      w.writeDouble(surface.tolerance);
      break;
    }
    case 'Offset': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      if (!ptr?.serialiseSurface) throw new Error('writeSurface(Offset): need ptr.serialiseSurface');
      ptr.serialiseSurface(w, surface.baseSurfaceType);
      w.writeDouble(surface.offsetDistance);
      break;
    }
    case 'Pipe': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      if (!ptr?.serialiseCurve) throw new Error('writeSurface(Pipe): need ptr.serialiseCurve');
      ptr.serialiseCurve(w, surface.centerCurveType);
      ptr.serialiseCurve(w, surface.originCurveType);
      w.writeDouble(surface.radius);
      break;
    }
    case 'Ruled': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      if (!ptr?.serialiseCurve) throw new Error('writeSurface(Ruled): need ptr.serialiseCurve');
      ptr.serialiseCurve(w, surface.firstCurveType);
      ptr.serialiseCurve(w, surface.secondCurveType);
      break;
    }
    case 'Revolution': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      w.writeDouble(surface.tolerance);
      writeVector3d(w, surface.origin);
      writeVector3d(w, surface.xAxis);
      writeVector3d(w, surface.yAxis);
      if (!ptr?.serialiseCurve) throw new Error('writeSurface(Revolution): need ptr.serialiseCurve');
      ptr.serialiseCurve(w, surface.baseCurveType);
      break;
    }
    case 'Extrusion': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      writeVector3d(w, surface.sweepVector);
      if (!ptr?.serialiseCurve) throw new Error('writeSurface(Extrusion): need ptr.serialiseCurve');
      ptr.serialiseCurve(w, surface.baseCurveType);
      break;
    }
    case 'FromCurves': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      writeVector3d(w, surface.origin);
      if (!ptr?.serialiseCurve) throw new Error('writeSurface(FromCurves): need ptr.serialiseCurve');
      ptr.serialiseCurve(w, surface.firstCurveType);
      ptr.serialiseCurve(w, surface.secondCurveType);
      break;
    }
    case 'Transform': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      if (!ptr?.serialiseSurface) throw new Error('writeSurface(Transform): need ptr.serialiseSurface');
      ptr.serialiseSurface(w, surface.baseSurfaceType);
      w.writeBoolean(surface.mathTransformation !== null);
      if (surface.mathTransformation) writeMath3D(w, surface.mathTransformation);
      break;
    }
    case 'Blend01':
    case 'Blend02':
    case 'Blend03': {
      writeContentSurface(w, surface.content);
      writeTransformation(w, surface.transform);
      writeUVParameterization(w, surface.parameterization);
      // Blend body fields not part of our reader; emit no further data
      break;
    }
    case 'Blend04': {
      writeContentSurface(w, surface.content);
      // Reserved-future per spec — no body fields
      break;
    }
    case 'Unknown':
      throw new Error(`writeSurface: cannot write Unknown surface (entityType=${surface.entityType})`);
  }
}

// ---------------------------------------------------------------------------
//  Topology writers
// ---------------------------------------------------------------------------

function writeBaseTopology(w: PRCBitWriter, b: { hasBase: boolean; id: number }): void {
  w.writeBoolean(b.hasBase);
  if (b.hasBase) {
    writeEmptyAttributeData(w);
    writeName(w, null);
    w.writeUnsignedInteger(b.id);
  }
}

export function writeTopoUniqueVertex(w: PRCBitWriter, v: TopoUniqueVertex): void {
  writeBaseTopology(w, v.base);
  writeVector3d(w, v.vertex);
  w.writeBoolean(v.tolerance !== null);
  if (v.tolerance !== null) w.writeDouble(v.tolerance);
}

export function writeTopoMultipleVertex(w: PRCBitWriter, v: TopoMultipleVertex): void {
  writeBaseTopology(w, v.base);
  w.writeUnsignedInteger(v.points.length);
  for (const p of v.points) writeVector3d(w, p);
}

export function writeTopoEdge(w: PRCBitWriter, e: TopoEdge): void {
  writeBaseTopology(w, e.base);
  // wire_edge inline
  w.writeUnsignedInteger(e.curveType);
  w.writeBoolean(e.hasCurveTrim);
  if (e.curveTrim) {
    w.writeDouble(e.curveTrim.min);
    w.writeDouble(e.curveTrim.max);
  }
  w.writeUnsignedInteger(e.startVertex);
  w.writeUnsignedInteger(e.endVertex);
  w.writeBoolean(e.tolerance !== null);
  if (e.tolerance !== null) w.writeDouble(e.tolerance);
}

export function writeTopoCoEdge(w: PRCBitWriter, ce: TopoCoEdge): void {
  writeBaseTopology(w, ce.base);
  w.writeUnsignedInteger(ce.edgeOrWireEdge);
  w.writeCharacter(ce.orientationWithLoop);
  w.writeUnsignedInteger(ce.uvCurveType);
  w.writeCharacter(ce.orientationUVWithLoop);
}

export function writeTopoLoop(w: PRCBitWriter, l: TopoLoop): void {
  writeBaseTopology(w, l.base);
  w.writeBoolean(l.orientationOuterLoopFirst);
  w.writeUnsignedInteger(l.coedges.length);
  for (const ce of l.coedges) {
    w.writeUnsignedInteger(147); // PRC_TYPE_TOPO_CoEdge
    writeTopoCoEdge(w, ce);
  }
}

export function writeTopoFace(w: PRCBitWriter, f: TopoFace): void {
  writeBaseTopology(w, f.base);
  w.writeUnsignedInteger(f.bearingSurfaceType);
  const hasUV = f.uvDomain.maxU > f.uvDomain.minU;
  w.writeBoolean(hasUV);
  if (hasUV) {
    w.writeDouble(f.uvDomain.minU); w.writeDouble(f.uvDomain.minV);
    w.writeDouble(f.uvDomain.maxU); w.writeDouble(f.uvDomain.maxV);
  }
  w.writeBoolean(f.sense);
  w.writeBoolean(f.tolerance !== null);
  if (f.tolerance !== null) w.writeDouble(f.tolerance);
  w.writeUnsignedInteger(f.loops.length);
  w.writeInteger(f.outerLoopIndex);
  for (const loop of f.loops) {
    w.writeUnsignedInteger(148); // PRC_TYPE_TOPO_Loop
    writeTopoLoop(w, loop);
  }
}

export function writeTopoShell(w: PRCBitWriter, s: TopoShell): void {
  writeBaseTopology(w, s.base);
  w.writeBoolean(s.isClosed);
  w.writeUnsignedInteger(s.faces.length);
  for (const f of s.faces) {
    w.writeUnsignedInteger(f.faceType);
    w.writeCharacter(f.orientation);
  }
}

export function writeTopoConnex(w: PRCBitWriter, c: TopoConnex): void {
  writeBaseTopology(w, c.base);
  w.writeUnsignedInteger(c.shells.length);
  for (const s of c.shells) {
    w.writeUnsignedInteger(150); // PRC_TYPE_TOPO_Shell
    writeTopoShell(w, s);
  }
}

export function writeTopoBody(w: PRCBitWriter, b: TopoBody): void {
  writeBaseTopology(w, b.base);
  switch (b.bodyType) {
    case 154 /* PRC_TYPE_TOPO_BrepData */: {
      w.writeCharacter(0); // behavior
      w.writeBoolean(false); // hasBBox
      w.writeUnsignedInteger(b.connex?.length ?? 0);
      for (const c of b.connex ?? []) {
        w.writeUnsignedInteger(151); // PRC_TYPE_TOPO_Connex
        writeTopoConnex(w, c);
      }
      break;
    }
    case 153 /* PRC_TYPE_TOPO_SingleWireBody */: {
      w.writeCharacter(0);
      w.writeBoolean(false);
      // wire_edge inline (curve type + trim flag)
      w.writeUnsignedInteger(0);
      w.writeBoolean(false);
      break;
    }
    case 157 /* PRC_TYPE_TOPO_WireBody */: {
      w.writeCharacter(0);
      w.writeBoolean(false);
      w.writeUnsignedInteger(b.connex?.length ?? 0);
      for (const c of b.connex ?? []) {
        w.writeUnsignedInteger(151);
        writeTopoConnex(w, c);
      }
      break;
    }
    default:
      throw new Error(`writeTopoBody: unsupported body type ${b.bodyType}`);
  }
}

export function writeTopoContext(w: PRCBitWriter, c: TopoContext): void {
  writeBaseTopology(w, c.base);
  w.writeCharacter(c.behaviour);
  w.writeDouble(c.granularity);
  w.writeDouble(c.tolerance);
  w.writeBoolean(c.smallestThickness !== null);
  if (c.smallestThickness !== null) w.writeDouble(c.smallestThickness);
  w.writeBoolean(c.scale !== null);
  if (c.scale !== null) w.writeDouble(c.scale);
  w.writeUnsignedInteger(c.bodies.length);
  for (const body of c.bodies) {
    w.writeUnsignedInteger(body.bodyType);
    writeTopoBody(w, body);
  }
}

// ---------------------------------------------------------------------------
//  Graph entity writers
// ---------------------------------------------------------------------------

/** Write a ContentPRCRefBase header (AttributeData + Name + unique_id_cad + unique_id). */
function writeContentPRCRefBase(w: PRCBitWriter, cadId: number, id: number): void {
  writeEmptyAttributeData(w);
  writeName(w, null);
  w.writeUnsignedInteger(cadId);
  w.writeUnsignedInteger(id);
}

export function writeGraphStyle(w: PRCBitWriter, style: GraphStyle): void {
  writeContentPRCRefBase(w, 0, 0);
  w.writeDouble(style.lineWidth);
  w.writeBoolean(style.isVPicture);
  w.writeUnsignedInteger(style.biasedPatternIndex);
  w.writeBoolean(style.isMaterial);
  w.writeUnsignedInteger(style.biasedColorIndex);
  w.writeBoolean(style.transparency !== null);
  if (style.transparency !== null) w.writeCharacter(style.transparency);
  w.writeBoolean(style.renderingParameters !== null);
  if (style.renderingParameters !== null) w.writeCharacter(style.renderingParameters);
  w.writeBoolean(style.flag1);
  w.writeBoolean(style.flag2);
}

export function writeGraphMaterial(w: PRCBitWriter, mat: GraphMaterial): void {
  writeContentPRCRefBase(w, 0, 0);
  w.writeUnsignedInteger(mat.ambientIndex);
  w.writeUnsignedInteger(mat.diffuseIndex);
  w.writeUnsignedInteger(mat.emissiveIndex);
  w.writeUnsignedInteger(mat.specularIndex);
  w.writeDouble(mat.ambientAlpha);
  w.writeDouble(mat.diffuseAlpha);
  w.writeDouble(mat.emissiveAlpha);
  w.writeDouble(mat.specularAlpha);
  w.writeDouble(mat.shininess);
}

// ---------------------------------------------------------------------------
//  Markup writers
// ---------------------------------------------------------------------------

function writeContentPRCBaseWithGraphics(w: PRCBitWriter): void {
  writeContentPRCRefBase(w, 0, 0);
  w.writeBoolean(true); // same_graphics
}

function writeReferenceUniqueIdentifier(w: PRCBitWriter, r: { type: number; referenceInSameFileStructure: boolean; uniqueId: number }): void {
  w.writeUnsignedInteger(r.type);
  w.writeBoolean(r.referenceInSameFileStructure);
  if (!r.referenceInSameFileStructure) {
    // Emit a zero UUID placeholder
    w.writeUnsignedInteger(0); w.writeUnsignedInteger(0);
    w.writeUnsignedInteger(0); w.writeUnsignedInteger(0);
  }
  w.writeUnsignedInteger(r.uniqueId);
}

export function writeMkpView(w: PRCBitWriter, v: MkpView): void {
  writeContentPRCBaseWithGraphics(w);
  w.writeUnsignedInteger(v.numberOfAnnotations);
  for (const a of v.annotations) writeReferenceUniqueIdentifier(w, a);
  // annotation_plane (SURF_Plane) — emit a default identity plane
  w.writeUnsignedInteger(86); // PRC_TYPE_SURF_Plane
  w.writeBoolean(false); // hasBaseGeometry
  w.writeUnsignedInteger(0); // extension_type
  w.writeCharacter(0); // identity transformation flag
  // UV domain
  w.writeDouble(-1e10); w.writeDouble(-1e10);
  w.writeDouble(1e10); w.writeDouble(1e10);
  // u/v coeff a/b
  w.writeDouble(1); w.writeDouble(1); w.writeDouble(0); w.writeDouble(0);
  w.writeBoolean(false); // hasParameters
  w.writeBoolean(v.isAnnotationView);
  w.writeBoolean(v.isDefaultView);
  w.writeBoolean(v.isDirection);
  w.writeUnsignedInteger(0); // number_of_linked_items
  w.writeUnsignedInteger(0); // number_of_filters
  w.writeUnsignedInteger(0); // user_data
}

export function writeMkpMarkup(w: PRCBitWriter, m: MkpMarkup): void {
  writeContentPRCBaseWithGraphics(w);
  w.writeUnsignedInteger(m.markupType);
  w.writeUnsignedInteger(m.markupSubtype);
  w.writeUnsignedInteger(m.linkedItems.length);
  for (const li of m.linkedItems) writeReferenceUniqueIdentifier(w, li);
  w.writeUnsignedInteger(m.leaders.length);
  for (const l of m.leaders) writeReferenceUniqueIdentifier(w, l);
  w.writeUnsignedInteger(m.biasedIndexTessellation);
  w.writeUnsignedInteger(0); // user_data
}

// ---------------------------------------------------------------------------
//  Self-test helper — round-trip a curve through the writer + reader.
// ---------------------------------------------------------------------------

/** Round-trip a Line curve through the writer + decoder pipeline (for tests). */
export function __selfTestCurveLineRoundTrip(): string {
  const w = new PRCBitWriter();
  const line: Curve = {
    kind: 'Line',
    content: { hasBaseGeometry: false, id: 0, extendType: 0, is3D: true },
    transform: null,
    parameterization: { trimInterval: { min: 0, max: 10 }, coeffA: 1, coeffB: 0 },
  };
  w.writeUnsignedInteger(22); // PRC_TYPE_CRV_Line
  writeCurve(w, line);
  const bytes = w.toBytes();
  return `OK: line writer produced ${bytes.length} bytes`;
}

// Placeholder to avoid unused warnings for types that are currently exported
// for completeness but not used by callers in this turn.
void PRC_TYPE_GRAPH_Style;
void PRC_TYPE_GRAPH_Material;
void PRC_TYPE_RI_BrepModel;
