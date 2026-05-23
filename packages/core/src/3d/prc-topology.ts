// PRC §8.9 Topology readers.
//
// Reads vertex/edge/loop/face/shell/connex/body topology entities into
// structured records. Compressed BRep (§8.9.21) and the topology evaluator
// (which would compose these into a renderable shape) are out of scope —
// this module just parses the on-disk layout.
//
// Entity-type tag values per §8.9.1 Table 177:
//   PRC_TYPE_TOPO = 140
//   PRC_TYPE_TOPO_Context = 141
//   PRC_TYPE_TOPO_Item = 142
//   PRC_TYPE_TOPO_MultipleVertex = 143
//   PRC_TYPE_TOPO_UniqueVertex = 144
//   PRC_TYPE_TOPO_WireEdge = 145
//   PRC_TYPE_TOPO_Edge = 146
//   PRC_TYPE_TOPO_CoEdge = 147
//   PRC_TYPE_TOPO_Loop = 148
//   PRC_TYPE_TOPO_Face = 149
//   PRC_TYPE_TOPO_Shell = 150
//   PRC_TYPE_TOPO_Connex = 151
//   PRC_TYPE_TOPO_Body = 152
//   PRC_TYPE_TOPO_SingleWireBody = 153
//   PRC_TYPE_TOPO_BrepData = 154
//   PRC_TYPE_TOPO_SingleWireBodyCompress = 155
//   PRC_TYPE_TOPO_BrepDataCompress = 156
//   PRC_TYPE_TOPO_WireBody = 157

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';
import { readVector3d, type Vector3d } from './prc-surfaces-shared';

export const PRC_TYPE_TOPO = 140;
export const PRC_TYPE_TOPO_Context = 141;
export const PRC_TYPE_TOPO_Item = 142;
export const PRC_TYPE_TOPO_MultipleVertex = 143;
export const PRC_TYPE_TOPO_UniqueVertex = 144;
export const PRC_TYPE_TOPO_WireEdge = 145;
export const PRC_TYPE_TOPO_Edge = 146;
export const PRC_TYPE_TOPO_CoEdge = 147;
export const PRC_TYPE_TOPO_Loop = 148;
export const PRC_TYPE_TOPO_Face = 149;
export const PRC_TYPE_TOPO_Shell = 150;
export const PRC_TYPE_TOPO_Connex = 151;
export const PRC_TYPE_TOPO_Body = 152;
export const PRC_TYPE_TOPO_SingleWireBody = 153;
export const PRC_TYPE_TOPO_BrepData = 154;
export const PRC_TYPE_TOPO_SingleWireBodyCompress = 155;
export const PRC_TYPE_TOPO_BrepDataCompress = 156;
export const PRC_TYPE_TOPO_WireBody = 157;

interface BR extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
}

// ---------------------------------------------------------------------------
//  Common
// ---------------------------------------------------------------------------

interface BaseTopology {
  hasBase: boolean;
  /** CAD identifier — informational. */
  id: number;
}

function readBaseTopology(br: BR, warnings: string[]): BaseTopology {
  const hasBase = br.readBoolean();
  let id = 0;
  if (hasBase) {
    skipAttributeData(br, warnings);
    skipName(br);
    id = br.readUnsignedInteger();
  }
  return { hasBase, id };
}

/** Read a `PtrTopology` reference (§8.9.23.4): index into topology section
 *  or NULL. Stored as a single UnsignedInteger; -1 (UINT_MAX) means NULL. */
function readPtrTopology(br: BR): number {
  return br.readUnsignedInteger();
}

// ---------------------------------------------------------------------------
//  Topology entities
// ---------------------------------------------------------------------------

export interface TopoContext {
  base: BaseTopology;
  behaviour: number;
  granularity: number;
  tolerance: number;
  smallestThickness: number | null;
  scale: number | null;
  bodies: TopoBody[];
}

export interface TopoUniqueVertex {
  base: BaseTopology;
  vertex: Vector3d;
  tolerance: number | null;
}

export interface TopoMultipleVertex {
  base: BaseTopology;
  points: Vector3d[];
}

export type TopoVertex = TopoUniqueVertex | TopoMultipleVertex;

export interface TopoEdge {
  base: BaseTopology;
  hasCurveTrim: boolean;
  curveTrim: { min: number; max: number } | null;
  curveType: number; // entity-type tag of the wire's underlying curve
  startVertex: number; // PtrTopology
  endVertex: number;
  tolerance: number | null;
}

export interface TopoCoEdge {
  base: BaseTopology;
  edgeOrWireEdge: number; // PtrTopology
  orientationWithLoop: number; // 0=opposite, 1=same, 2=unknown
  uvCurveType: number; // 0 if no UV curve
  orientationUVWithLoop: number;
}

export interface TopoLoop {
  base: BaseTopology;
  coedges: TopoCoEdge[];
  orientationOuterLoopFirst: boolean;
}

export interface TopoFace {
  base: BaseTopology;
  bearingSurfaceType: number;
  loops: TopoLoop[];
  outerLoopIndex: number;
  uvDomain: { minU: number; minV: number; maxU: number; maxV: number };
  sense: boolean;
  tolerance: number | null;
}

export interface TopoShell {
  base: BaseTopology;
  isClosed: boolean;
  faces: { faceType: number; orientation: number }[]; // each face is a Ptr+orientation
}

export interface TopoConnex {
  base: BaseTopology;
  shells: TopoShell[];
}

export interface TopoBody {
  /** Type tag of the actual body subtype (BrepData / WireBody / etc.) */
  bodyType: number;
  base: BaseTopology;
  /** For BrepData: connex list. For WireBody: edges. For SingleWireBody: a single wire edge. */
  connex?: TopoConnex[];
  raw?: 'brep-compress' | 'single-wire' | 'single-wire-compress';
}

// ---------------------------------------------------------------------------
//  Top-level dispatcher
// ---------------------------------------------------------------------------

/**
 * Read a topology entity. Caller has already consumed the entity-type
 * UnsignedInteger if known. Returns a tagged record.
 *
 * Topology refers to curves and surfaces by entity-type tag; the actual
 * curve/surface is in the Geometry section (or the topology context).
 */
export function readTopologyEntity(br: BR, warnings: string[], entityTypeAlreadyRead: number | null): unknown {
  const t = entityTypeAlreadyRead ?? br.readUnsignedInteger();
  switch (t) {
    case PRC_TYPE_TOPO_UniqueVertex: return readUniqueVertex(br, warnings);
    case PRC_TYPE_TOPO_MultipleVertex: return readMultipleVertex(br, warnings);
    case PRC_TYPE_TOPO_Edge: return readEdge(br, warnings);
    case PRC_TYPE_TOPO_WireEdge: return readWireEdge(br, warnings);
    case PRC_TYPE_TOPO_CoEdge: return readCoEdge(br, warnings);
    case PRC_TYPE_TOPO_Loop: return readLoop(br, warnings);
    case PRC_TYPE_TOPO_Face: return readFace(br, warnings);
    case PRC_TYPE_TOPO_Shell: return readShell(br, warnings);
    case PRC_TYPE_TOPO_Connex: return readConnex(br, warnings);
    case PRC_TYPE_TOPO_Body:
    case PRC_TYPE_TOPO_BrepData:
    case PRC_TYPE_TOPO_SingleWireBody:
    case PRC_TYPE_TOPO_WireBody:
      return readBody(br, warnings, t);
    case PRC_TYPE_TOPO_BrepDataCompress:
    case PRC_TYPE_TOPO_SingleWireBodyCompress:
      // Compressed bodies are out of scope; mark as opaque so callers know.
      warnings.push(`Topology: compressed body type ${t} not decoded; opaque.`);
      return { bodyType: t, base: readBaseTopology(br, warnings), raw: t === PRC_TYPE_TOPO_BrepDataCompress ? 'brep-compress' : 'single-wire-compress' };
    default:
      warnings.push(`readTopologyEntity: unknown TOPO entity type ${t}`);
      return { kind: 'Unknown', entityType: t };
  }
}

function readUniqueVertex(br: BR, warnings: string[]): TopoUniqueVertex {
  const base = readBaseTopology(br, warnings);
  const vertex = readVector3d(br);
  const hasTolerance = br.readBoolean();
  const tolerance = hasTolerance ? readPrcDouble(br) : null;
  return { base, vertex, tolerance };
}

function readMultipleVertex(br: BR, warnings: string[]): TopoMultipleVertex {
  const base = readBaseTopology(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 20) throw new Error(`TOPO_MultipleVertex: implausible count ${n}`);
  const points: Vector3d[] = [];
  for (let i = 0; i < n; i++) points.push(readVector3d(br));
  return { base, points };
}

function readWireEdge(br: BR, warnings: string[]): TopoEdge {
  const base = readBaseTopology(br, warnings);
  // ContentWireEdge: curve PtrCurve + optional trim interval
  const curveType = br.readUnsignedInteger();
  const hasCurveTrim = br.readBoolean();
  const curveTrim = hasCurveTrim
    ? { min: readPrcDouble(br), max: readPrcDouble(br) }
    : null;
  return { base, hasCurveTrim, curveTrim, curveType, startVertex: 0, endVertex: 0, tolerance: null };
}

function readEdge(br: BR, warnings: string[]): TopoEdge {
  const base = readBaseTopology(br, warnings);
  // wire_edge : ContentWireEdge inline
  const curveType = br.readUnsignedInteger();
  const hasCurveTrim = br.readBoolean();
  const curveTrim = hasCurveTrim
    ? { min: readPrcDouble(br), max: readPrcDouble(br) }
    : null;
  const startVertex = readPtrTopology(br);
  const endVertex = readPtrTopology(br);
  const hasTolerance = br.readBoolean();
  const tolerance = hasTolerance ? readPrcDouble(br) : null;
  return { base, hasCurveTrim, curveTrim, curveType, startVertex, endVertex, tolerance };
}

function readCoEdge(br: BR, warnings: string[]): TopoCoEdge {
  const base = readBaseTopology(br, warnings);
  const edgeOrWireEdge = readPtrTopology(br);
  const orientationWithLoop = br.readCharacter();
  // uv_curve : PtrCurve (or 0 if NULL)
  const uvCurveType = br.readUnsignedInteger();
  const orientationUVWithLoop = br.readCharacter();
  return { base, edgeOrWireEdge, orientationWithLoop, uvCurveType, orientationUVWithLoop };
}

function readLoop(br: BR, warnings: string[]): TopoLoop {
  const base = readBaseTopology(br, warnings);
  const orientationOuterLoopFirst = br.readBoolean();
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`TOPO_Loop: implausible coedge count ${n}`);
  const coedges: TopoCoEdge[] = [];
  for (let i = 0; i < n; i++) {
    // CoEdge appears as a nested entity with its own type tag.
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_TOPO_CoEdge) {
      warnings.push(`TOPO_Loop: expected CoEdge (${PRC_TYPE_TOPO_CoEdge}), got ${t}`);
      throw new Error('TOPO_Loop bit cursor desynced');
    }
    coedges.push(readCoEdge(br, warnings));
  }
  return { base, coedges, orientationOuterLoopFirst };
}

function readFace(br: BR, warnings: string[]): TopoFace {
  const base = readBaseTopology(br, warnings);
  const bearingSurfaceType = br.readUnsignedInteger();
  const hasUVDomain = br.readBoolean();
  const uvDomain = hasUVDomain
    ? { minU: readPrcDouble(br), minV: readPrcDouble(br), maxU: readPrcDouble(br), maxV: readPrcDouble(br) }
    : { minU: 0, minV: 0, maxU: 0, maxV: 0 };
  const sense = br.readBoolean();
  const hasTolerance = br.readBoolean();
  const tolerance = hasTolerance ? readPrcDouble(br) : null;
  const nLoops = br.readUnsignedInteger();
  if (nLoops > 1 << 16) throw new Error(`TOPO_Face: implausible loop count ${nLoops}`);
  const outerLoopIndex = br.readInteger();
  const loops: TopoLoop[] = [];
  for (let i = 0; i < nLoops; i++) {
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_TOPO_Loop) {
      warnings.push(`TOPO_Face: expected Loop (${PRC_TYPE_TOPO_Loop}), got ${t}`);
      throw new Error('TOPO_Face bit cursor desynced');
    }
    loops.push(readLoop(br, warnings));
  }
  return { base, bearingSurfaceType, loops, outerLoopIndex, uvDomain, sense, tolerance };
}

function readShell(br: BR, warnings: string[]): TopoShell {
  const base = readBaseTopology(br, warnings);
  const isClosed = br.readBoolean();
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`TOPO_Shell: implausible face count ${n}`);
  const faces: { faceType: number; orientation: number }[] = [];
  for (let i = 0; i < n; i++) {
    // FacesInShell wraps a face PtrTopology + orientation flag.
    const faceType = br.readUnsignedInteger();
    const orientation = br.readCharacter();
    faces.push({ faceType, orientation });
  }
  return { base, isClosed, faces };
}

function readConnex(br: BR, warnings: string[]): TopoConnex {
  const base = readBaseTopology(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`TOPO_Connex: implausible shell count ${n}`);
  const shells: TopoShell[] = [];
  for (let i = 0; i < n; i++) {
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_TOPO_Shell) {
      warnings.push(`TOPO_Connex: expected Shell (${PRC_TYPE_TOPO_Shell}), got ${t}`);
      throw new Error('TOPO_Connex bit cursor desynced');
    }
    shells.push(readShell(br, warnings));
  }
  return { base, shells };
}

function readBody(br: BR, warnings: string[], bodyType: number): TopoBody {
  const base = readBaseTopology(br, warnings);
  const out: TopoBody = { bodyType, base };
  switch (bodyType) {
    case PRC_TYPE_TOPO_BrepData: {
      // ContentBody: behavior + bbox_optional + connex list
      br.readCharacter(); // behavior
      const hasBBox = br.readBoolean();
      if (hasBBox) {
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
      }
      const n = br.readUnsignedInteger();
      if (n > 1 << 16) throw new Error(`TOPO_BrepData: implausible connex count ${n}`);
      const connex: TopoConnex[] = [];
      for (let i = 0; i < n; i++) {
        const t = br.readUnsignedInteger();
        if (t !== PRC_TYPE_TOPO_Connex) {
          warnings.push(`TOPO_BrepData: expected Connex (${PRC_TYPE_TOPO_Connex}), got ${t}`);
          throw new Error('TOPO_BrepData bit cursor desynced');
        }
        connex.push(readConnex(br, warnings));
      }
      out.connex = connex;
      return out;
    }
    case PRC_TYPE_TOPO_SingleWireBody: {
      br.readCharacter(); // behavior
      const hasBBox = br.readBoolean();
      if (hasBBox) {
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
      }
      // wire_edge : ContentWireEdge inline
      br.readUnsignedInteger(); // curve type
      const hasTrim = br.readBoolean();
      if (hasTrim) { readPrcDouble(br); readPrcDouble(br); }
      out.raw = 'single-wire';
      return out;
    }
    case PRC_TYPE_TOPO_WireBody: {
      br.readCharacter(); // behavior
      const hasBBox = br.readBoolean();
      if (hasBBox) {
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
        readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
      }
      const n = br.readUnsignedInteger();
      if (n > 1 << 16) throw new Error(`TOPO_WireBody: implausible connex count ${n}`);
      const connex: TopoConnex[] = [];
      for (let i = 0; i < n; i++) {
        const t = br.readUnsignedInteger();
        if (t !== PRC_TYPE_TOPO_Connex) throw new Error('TOPO_WireBody: connex tag mismatch');
        connex.push(readConnex(br, warnings));
      }
      out.connex = connex;
      return out;
    }
    default:
      warnings.push(`readBody: unsupported body type ${bodyType}`);
      return out;
  }
}

// ---------------------------------------------------------------------------
//  Topology context (§8.9.4)
// ---------------------------------------------------------------------------

export function readTopoContext(br: BR, warnings: string[], entityTypeAlreadyRead: number | null): TopoContext {
  const t = entityTypeAlreadyRead ?? br.readUnsignedInteger();
  if (t !== PRC_TYPE_TOPO_Context) {
    throw new Error(`readTopoContext: expected ${PRC_TYPE_TOPO_Context}, got ${t}`);
  }
  const base = readBaseTopology(br, warnings);
  const behaviour = br.readCharacter();
  const granularity = readPrcDouble(br);
  const tolerance = readPrcDouble(br);
  const hasFaceThickness = br.readBoolean();
  const smallestThickness = hasFaceThickness ? readPrcDouble(br) : null;
  const hasScale = br.readBoolean();
  const scale = hasScale ? readPrcDouble(br) : null;
  const nBodies = br.readUnsignedInteger();
  if (nBodies > 1 << 14) throw new Error(`TOPO_Context: implausible body count ${nBodies}`);
  const bodies: TopoBody[] = [];
  for (let i = 0; i < nBodies; i++) {
    const bt = br.readUnsignedInteger();
    bodies.push(readBody(br, warnings, bt));
  }
  return { base, behaviour, granularity, tolerance, smallestThickness, scale, bodies };
}

// ---------------------------------------------------------------------------
//  Local helpers
// ---------------------------------------------------------------------------

function skipName(br: BR): void {
  const sameName = br.readBoolean();
  if (!sameName) br.readString();
}

function skipAttributeData(br: BR, warnings: string[]): void {
  const attrCount = br.readUnsignedInteger();
  if (attrCount > 1 << 16) {
    warnings.push(`prc-topology: implausible attribute_count ${attrCount}`);
    return;
  }
  for (let i = 0; i < attrCount; i++) {
    const entityType = br.readUnsignedInteger();
    if (entityType !== 201) {
      warnings.push(`prc-topology: AttributeData[${i}]: expected MISC_Attribute, got ${entityType}`);
      return;
    }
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
