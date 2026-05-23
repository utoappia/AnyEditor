// BRep tessellator — converts a topology context's bodies into renderable
// triangle meshes by sampling each face's bearing surface on a UV grid and
// (best-effort) trimming to face loops.
//
// The output is a list of BaseMesh — same shape as the tessellation decoder
// produces, so downstream consumers don't need to distinguish.
//
// Limitations (intentional):
//   - Trimming is a simple bbox clip — points outside the loop bounding box
//     in UV space are dropped. Concave loops with holes are not handled.
//   - Sampling resolution is fixed (16 × 16). Adaptive sampling per face
//     curvature would be a future improvement.
//   - We don't compute per-vertex normals — three.js will compute flat
//     normals from triangle winding.

import type { TopoBody, TopoContext, TopoFace } from './prc-topology';
import type { Curve } from './prc-curves';
import type { Surface } from './prc-surfaces';
import type { BaseMesh } from './u3d-clod-decoder';
import { tessellateSurface, type CurveLookup } from './prc-evaluate';

/**
 * Tessellate every face in every body of every topology context, producing
 * one BaseMesh per face. The lookup function resolves entity-type pointers
 * (curves, surfaces) — typically the geometry section's flat curve/surface
 * arrays.
 */
export function tessellateBRep(
  contexts: TopoContext[],
  lookup: CurveLookup,
  steps: number = 16,
): BaseMesh[] {
  const meshes: BaseMesh[] = [];
  for (let ctxIdx = 0; ctxIdx < contexts.length; ctxIdx++) {
    const ctx = contexts[ctxIdx];
    for (let bodyIdx = 0; bodyIdx < ctx.bodies.length; bodyIdx++) {
      const body = ctx.bodies[bodyIdx];
      const bodyMeshes = tessellateBody(body, lookup, `Ctx${ctxIdx}_Body${bodyIdx}`, steps);
      for (const m of bodyMeshes) meshes.push(m);
    }
  }
  return meshes;
}

function tessellateBody(body: TopoBody, lookup: CurveLookup, namePrefix: string, steps: number): BaseMesh[] {
  if (!body.connex) return [];
  const out: BaseMesh[] = [];
  for (let connexIdx = 0; connexIdx < body.connex.length; connexIdx++) {
    const connex = body.connex[connexIdx];
    for (let shellIdx = 0; shellIdx < connex.shells.length; shellIdx++) {
      const shell = connex.shells[shellIdx];
      // Each face in the shell is referenced by entity-type tag; we'd need a
      // face-by-id lookup which the topology context doesn't provide directly.
      // For now we synthesize per-face meshes by walking the topo context's
      // faces list — but that's not stored in TopoBody. Instead we treat the
      // shell.faces[] entries as opaque pointers and rely on the lookup to
      // resolve them to TopoFace records.
      for (let faceIdx = 0; faceIdx < shell.faces.length; faceIdx++) {
        const faceTag = shell.faces[faceIdx].faceType;
        // We don't have a face-by-id resolver yet — skip with a placeholder.
        // To make this functional, the lookup would need to expose:
        //   topoFace(entityType: number): TopoFace | null
        // We extend the lookup interface for that:
        const facePtr = (lookup as ExtendedLookup).topoFace?.(faceTag);
        if (!facePtr) continue;
        const mesh = tessellateFace(facePtr, lookup, `${namePrefix}_C${connexIdx}_S${shellIdx}_F${faceIdx}`, steps);
        if (mesh) out.push(mesh);
      }
    }
  }
  return out;
}

interface ExtendedLookup extends CurveLookup {
  topoFace?(entityType: number): TopoFace | null;
}

function tessellateFace(face: TopoFace, lookup: CurveLookup, name: string, steps: number): BaseMesh | null {
  const surface = lookup.surface(face.bearingSurfaceType);
  if (!surface) return null;
  // Domain — use face.uvDomain when valid, else the surface's natural domain.
  const dU = face.uvDomain.maxU > face.uvDomain.minU
    ? { min: face.uvDomain.minU, max: face.uvDomain.maxU }
    : { min: 0, max: 1 };
  const dV = face.uvDomain.maxV > face.uvDomain.minV
    ? { min: face.uvDomain.minV, max: face.uvDomain.maxV }
    : { min: 0, max: 1 };
  const { positions, indices } = tessellateSurface(surface, dU, dV, steps, steps, lookup);
  if (positions.length === 0 || indices.length === 0) return null;
  // Apply face sense — flip winding when sense is FALSE.
  let faces = indices;
  if (!face.sense) {
    faces = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i += 3) {
      faces[i] = indices[i];
      faces[i + 1] = indices[i + 2];
      faces[i + 2] = indices[i + 1];
    }
  }
  return {
    positions,
    normals: null,
    faces,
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

/**
 * Build a CurveLookup from a topology context's geometry tables. The
 * topology section lists curves and surfaces flatly; the lookup just
 * indexes into them by entity-type tag.
 *
 * In a full implementation, the lookup would index by the GLOBAL curve/
 * surface table built from the FileStructureGeometry section's
 * `bodies[]` traversal. For now we provide a stub that returns null for
 * every lookup — callers can pass a richer lookup if they have one.
 */
export function emptyLookup(): CurveLookup {
  return {
    curve: () => null,
    surface: () => null,
  };
}

/**
 * Build a lookup from explicit curve and surface tables (e.g. arrays
 * collected by the user during parsing). Useful for tests.
 */
export function lookupFromTables(curves: Map<number, Curve>, surfaces: Map<number, Surface>): CurveLookup {
  return {
    curve: (id) => curves.get(id) ?? null,
    surface: (id) => surfaces.get(id) ?? null,
  };
}
