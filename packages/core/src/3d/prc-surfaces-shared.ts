// Shared primitives used by curve/surface/topology/etc readers.
//
// Kept in a separate module to avoid circular imports between prc-curves.ts
// (reads ContentCurve) and prc-surfaces.ts (reads ContentSurface) — the two
// types share enough structure that we want them in one place.

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';

interface BR extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
}

export interface Vector3d { x: number; y: number; z: number }
export interface Vector2d { x: number; y: number }

export function readVector3d(br: BR): Vector3d {
  return { x: readPrcDouble(br), y: readPrcDouble(br), z: readPrcDouble(br) };
}

export function readVector2d(br: BR): Vector2d {
  return { x: readPrcDouble(br), y: readPrcDouble(br) };
}

export interface Transformation {
  flag: number;
  translation?: Vector3d;
  /** Row-major 3×3 rotation matrix. */
  rotation?: number[][];
  scale?: number;
  nonUniformScale?: Vector3d;
  hasMirror?: boolean;
}

export function readTransformation(br: BR): Transformation {
  const flag = br.readCharacter();
  const out: Transformation = { flag };
  if ((flag & 0x01) !== 0) out.translation = readVector3d(br);
  if ((flag & 0x02) !== 0) {
    const m: number[][] = [[0,0,0],[0,0,0],[0,0,0]];
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        m[i][j] = readPrcDouble(br);
    out.rotation = m;
  }
  if ((flag & 0x04) !== 0) out.hasMirror = br.readBoolean();
  if ((flag & 0x08) !== 0) out.scale = readPrcDouble(br);
  if ((flag & 0x10) !== 0) out.nonUniformScale = readVector3d(br);
  return out;
}

export interface ContentSurface {
  hasBaseGeometry: boolean;
  id: number;
  extensionType: number;
}

/** Read ContentSurface (§8.11.3.2 Table 285). */
export function readContentCurveLike(br: BR, warnings: string[]): ContentSurface {
  const hasBaseGeometry = br.readBoolean();
  let id = 0;
  if (hasBaseGeometry) {
    skipAttributeData(br, warnings);
    skipName(br);
    id = br.readUnsignedInteger();
  }
  const extensionType = br.readUnsignedInteger();
  return { hasBaseGeometry, id, extensionType };
}

function skipName(br: BR): void {
  const sameName = br.readBoolean();
  if (!sameName) br.readString();
}

function skipAttributeData(br: BR, warnings: string[]): void {
  const attrCount = br.readUnsignedInteger();
  if (attrCount > 1 << 16) {
    warnings.push(`prc-surfaces-shared: implausible attribute_count ${attrCount}`);
    return;
  }
  for (let i = 0; i < attrCount; i++) {
    const entityType = br.readUnsignedInteger();
    if (entityType !== 201) {
      warnings.push(`prc-surfaces-shared: AttributeData[${i}]: expected MISC_Attribute (201), got ${entityType}`);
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
