// PRC_TYPE_TESS_Markup entity decoder (§8.8.8).
//
// Decodes the per-entity drawing-command stream into a list of tagged
// records. The stream is interleaved code + doubles where each entity has
// an extra-data type (high bits of the code), an inner-code count, and a
// number-of-doubles value pointing into the parent's coordinates array.
//
// Entity codes per Tables 152-169:
//   0x00000000 — Polyline
//   0x04400000 — Triangles
//   0x04600000 — Quads
//   0x06000000 — Polygon
//   0x05e00000 — Points
//   0x04c00000 — Face View Mode
//   0x04e00000 — Frame Draw Mode
//   0x05000000 — Fixed Size Mode
//   0x08000000 — Matrix Mode
//   0x05200001 — Symbol
//   0x05400000 — Cylinder
//   0x05600001 — Color
//   0x05800000 — Line Style Mode
//   0x05a00001 — Font
//   0x05c00001 — Text
//   0x06200000 — Line Width Mode
//   0x04020000 — Image
//   0x04000000 — Pattern
//
// The lower bits of the code (mask 0x001FFFFF) hold the inner-code count
// for block-defining entities. We mask off the upper "extra-data type" bits
// to identify the entity.

const MASK_TYPE = 0xFFE00000;
const MASK_COUNT = 0x001FFFFF;

export type MarkupEntity =
  | { kind: 'Polyline'; pointStart: number; numPoints: number }
  | { kind: 'Triangles'; pointStart: number; numTriangles: number }
  | { kind: 'Quads'; pointStart: number; numQuads: number }
  | { kind: 'Polygon'; pointStart: number; numPoints: number }
  | { kind: 'Points'; pointStart: number; numPoints: number }
  | { kind: 'FaceViewMode'; doubleStart: number; numDoubles: number; entities: MarkupEntity[] }
  | { kind: 'FrameDrawMode'; doubleStart: number; numDoubles: number; entities: MarkupEntity[] }
  | { kind: 'FixedSizeMode'; doubleStart: number; numDoubles: number; entities: MarkupEntity[] }
  | { kind: 'MatrixMode'; matrix: number[]; entities: MarkupEntity[] }
  | { kind: 'Symbol'; pictureIndex: number; pointStart: number }
  | { kind: 'Cylinder'; doubleStart: number /* radius, height, x */ }
  | { kind: 'Color'; colorIndex: number }
  | { kind: 'LineStyleMode'; styleIndex: number; isStart: boolean }
  | { kind: 'Font'; fontIndex: number }
  | { kind: 'Text'; stringIndex: number; width: number; height: number }
  | { kind: 'LineWidthMode'; width: number; isStart: boolean }
  | { kind: 'Image'; pictureIndex: number }
  | { kind: 'Pattern'; patternIndex: number; filledMode: number; behavior: number; loopCounts: number[]; pointStart: number };

export interface MarkupTess {
  /** All double values from ContentBaseTessData.coordinates. */
  coordinates: number[];
  /** Strings from the tessellation_label/tessellation_text_strings arrays. */
  strings: string[];
  /** Decoded entities. */
  entities: MarkupEntity[];
  /** Optional label string. */
  label: string | null;
  /** Behaviour byte from the entity trailer. */
  behavior: number;
}

/**
 * Decode a flat code+doubles stream into MarkupEntity records.
 *
 * `codes` is the raw `tessellation_codes` UnsignedInteger array.
 * `doublesPos` is a running cursor into the parent's coordinates double
 * array (caller passes it as a number, we mutate via return).
 *
 * Returns the produced entity list. A caller wishing to walk inside Matrix /
 * FaceView / FrameDraw / FixedSize blocks should recursively decode the
 * inner codes (we do that automatically via the block layout).
 */
export function decodeMarkupCodes(
  codes: number[],
  coordinatesLength: number,
): MarkupEntity[] {
  let codeIdx = 0;
  let doubleIdx = 0;

  const decodeOne = (): MarkupEntity | null => {
    if (codeIdx >= codes.length) return null;
    const code = codes[codeIdx++] >>> 0;
    const extraType = code & MASK_TYPE;
    const innerCount = code & MASK_COUNT;
    switch (extraType) {
      case 0x00000000: {
        // Polyline — N doubles, doubles = N*3
        const numDoubles = codes[codeIdx++] ?? 0;
        const numPoints = Math.floor(numDoubles / 3);
        const pointStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Polyline', pointStart, numPoints };
      }
      case 0x04400000: {
        const numDoubles = codes[codeIdx++] ?? 0;
        const numTriangles = Math.floor(numDoubles / 9);
        const pointStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Triangles', pointStart, numTriangles };
      }
      case 0x04600000: {
        const numDoubles = codes[codeIdx++] ?? 0;
        const numQuads = Math.floor(numDoubles / 12);
        const pointStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Quads', pointStart, numQuads };
      }
      case 0x06000000: {
        const numDoubles = codes[codeIdx++] ?? 0;
        const numPoints = Math.floor(numDoubles / 3);
        const pointStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Polygon', pointStart, numPoints };
      }
      case 0x05e00000: {
        const numDoubles = codes[codeIdx++] ?? 0;
        const numPoints = Math.floor(numDoubles / 3);
        const pointStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Points', pointStart, numPoints };
      }
      case 0x04c00000:
      case 0x04e00000:
      case 0x05000000:
      case 0x08000000: {
        // Block-defining entities. innerCount = number of entities inside.
        // numDoubles = doubles in block (≥ 16 for matrix; ≥ 3 for view modes).
        const numDoubles = codes[codeIdx++] ?? 0;
        const doubleStart = doubleIdx;
        doubleIdx += numDoubles;
        const entities: MarkupEntity[] = [];
        for (let i = 0; i < innerCount; i++) {
          const e = decodeOne();
          if (e) entities.push(e);
        }
        // Block-end entity: same code with innerCount=0, numDoubles=0
        if (codeIdx < codes.length) {
          const endCode = codes[codeIdx];
          if ((endCode & MASK_TYPE) === extraType && (endCode & MASK_COUNT) === 0) {
            codeIdx++;
            codeIdx++; // numDoubles = 0
          }
        }
        if (extraType === 0x08000000) {
          // Matrix mode — first 16 doubles are the matrix.
          // We don't have access to the doubles array here; just record the
          // double start index. The caller can read via coordinates[start..].
          return { kind: 'MatrixMode', matrix: [], entities };
        }
        if (extraType === 0x04c00000) return { kind: 'FaceViewMode', doubleStart, numDoubles, entities };
        if (extraType === 0x04e00000) return { kind: 'FrameDrawMode', doubleStart, numDoubles, entities };
        return { kind: 'FixedSizeMode', doubleStart, numDoubles, entities };
      }
      case 0x05200001: {
        // Symbol — innerCount=1 (picture index), numDoubles=3
        const pictureIndex = codes[codeIdx++] ?? 0;
        const numDoubles = codes[codeIdx++] ?? 0;
        const pointStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Symbol', pictureIndex, pointStart };
      }
      case 0x05400000: {
        const numDoubles = codes[codeIdx++] ?? 0;
        const doubleStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Cylinder', doubleStart };
      }
      case 0x05600001: {
        const colorIndex = codes[codeIdx++] ?? 0;
        codeIdx++; // numDoubles = 0
        return { kind: 'Color', colorIndex };
      }
      case 0x05800000: {
        // Line Style Mode — first inner = start(1) or end(0); 0 doubles.
        const styleIndex = innerCount === 1 ? (codes[codeIdx++] ?? 0) : 0;
        codeIdx++; // numDoubles
        return { kind: 'LineStyleMode', styleIndex, isStart: innerCount === 1 };
      }
      case 0x05a00001: {
        const fontIndex = codes[codeIdx++] ?? 0;
        codeIdx++; // numDoubles = 0
        return { kind: 'Font', fontIndex };
      }
      case 0x05c00001: {
        const stringIndex = codes[codeIdx++] ?? 0;
        const numDoubles = codes[codeIdx++] ?? 0;
        const doubleStart = doubleIdx;
        doubleIdx += numDoubles;
        // Width and Height live at coordinates[doubleStart..doubleStart+1]
        // We don't have direct access here; caller resolves via coordinates.
        return { kind: 'Text', stringIndex, width: doubleStart, height: doubleStart + 1 };
      }
      case 0x06200000: {
        // Line width — innerCount=1 marks start (numDoubles=1 → width); innerCount=0 marks end.
        const isStart = innerCount === 1;
        const numDoubles = codes[codeIdx++] ?? 0;
        const doubleStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'LineWidthMode', width: doubleStart, isStart };
      }
      case 0x04020000: {
        const pictureIndex = codes[codeIdx++] ?? 0;
        codeIdx++; // numDoubles = 0
        return { kind: 'Image', pictureIndex };
      }
      case 0x04000000: {
        // Pattern — innerCount = 3 + numLoops. The 3 fixed: pattern_index,
        // filled_mode, behavior. Then numLoops × loop-point-count.
        const numLoops = innerCount - 3;
        const patternIndex = codes[codeIdx++] ?? 0;
        const filledMode = codes[codeIdx++] ?? 0;
        const behavior = codes[codeIdx++] ?? 0;
        const loopCounts: number[] = [];
        for (let i = 0; i < numLoops; i++) loopCounts.push(codes[codeIdx++] ?? 0);
        const numDoubles = codes[codeIdx++] ?? 0;
        const pointStart = doubleIdx;
        doubleIdx += numDoubles;
        return { kind: 'Pattern', patternIndex, filledMode, behavior, loopCounts, pointStart };
      }
      default: {
        // Unknown entity type — try to skip via the next double-count.
        const numDoubles = codes[codeIdx++] ?? 0;
        doubleIdx += numDoubles;
        // Skip inner codes naively
        for (let i = 0; i < innerCount; i++) decodeOne();
        return null;
      }
    }
    void coordinatesLength;
  };

  const out: MarkupEntity[] = [];
  while (codeIdx < codes.length) {
    const e = decodeOne();
    if (e) out.push(e);
  }
  return out;
}
