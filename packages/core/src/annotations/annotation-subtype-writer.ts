import {
  PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFString, type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Subtype-specific annotation entries per ISO 32000-2:2020 §12.5.6.4-24.
 *
 * AnnotationManager handles the common dict shape; this writer fills in
 * the per-subtype entries (line endings, interior colour, callout line,
 * etc.) for callers building annotations directly.
 */

/** Standard line-ending styles per §12.5.6.7 Table 179. */
export type LineEndingStyle =
  | 'Square' | 'Circle' | 'Diamond'
  | 'OpenArrow' | 'ClosedArrow' | 'None'
  | 'Butt' | 'ROpenArrow' | 'RClosedArrow' | 'Slash';

export const LINE_ENDING_STYLES: readonly LineEndingStyle[] = [
  'Square', 'Circle', 'Diamond',
  'OpenArrow', 'ClosedArrow', 'None',
  'Butt', 'ROpenArrow', 'RClosedArrow', 'Slash',
];

/** Line annotation specific entries (§12.5.6.7 Table 178). */
export interface LineAnnotationProps {
  /** /L required — `[x1 y1 x2 y2]` line endpoints in default user space. */
  l: [number, number, number, number];
  /** /LE — first/second endpoint styles; default `[/None /None]`. */
  lineEndings?: [LineEndingStyle, LineEndingStyle];
  /** /IC — interior colour 0/1/3/4 components. */
  interiorColor?: number[];
  /** /LL — leader length, positive = clockwise of segment. */
  leaderLength?: number;
  /** /LLE — leader-line extension non-negative. */
  leaderExtension?: number;
  /** /LLO — leader-line offset between annotation and leader start (PDF 1.7). */
  leaderOffset?: number;
  /** /Cap boolean — replicate Contents/RC as caption (PDF 1.6). */
  caption?: boolean;
  /** /CP — Inline (centred inside line) or Top (above line); default Inline. */
  captionPosition?: 'Inline' | 'Top';
  /** /CO — caption offset `[h v]`; default `[0 0]`. */
  captionOffset?: [number, number];
  /** /IT — annotation intent: LineArrow / LineDimension. */
  intent?: 'LineArrow' | 'LineDimension';
  /** /Measure — measurement dictionary ref or built dict. */
  measure?: any;
}

/** Polygon / PolyLine specific entries (§12.5.6.9 Table 181). */
export interface PolygonPolyLineProps {
  /**
   * /Vertices — alternating x/y coordinates. Mutually exclusive with /Path
   * (PDF 2.0).
   */
  vertices?: number[];
  /**
   * /Path (PDF 2.0) — array of subpath arrays of `m`/`l`/`c` operands.
   * Each subpath is `[x y]` (moveto), `[x y]` (lineto), or `[x1 y1 x2 y2 x3 y3]` (curveto).
   */
  path?: number[][];
  /** /LE — line endings (PolyLine only). */
  lineEndings?: [LineEndingStyle, LineEndingStyle];
  /** /IC — interior colour. */
  interiorColor?: number[];
  /** /BE — border-effect dict {/S name, /I number}. */
  borderEffect?: { style: 'S' | 'C'; intensity?: number };
  /** /IT — PolygonCloud / PolyLineDimension / PolygonDimension. */
  intent?: 'PolygonCloud' | 'PolyLineDimension' | 'PolygonDimension';
  /** /Measure — measurement dictionary ref or built dict. */
  measure?: any;
}

/** Square / Circle specific entries (§12.5.6.8 Table 180). */
export interface SquareCircleProps {
  /** /IC — interior colour 0/1/3/4 components. */
  interiorColor?: number[];
  /** /BE — border-effect dict. */
  borderEffect?: { style: 'S' | 'C'; intensity?: number };
  /**
   * /RD — four-number rectangle: left/top/right/bottom differences.
   * Each ≥ 0; sums must be < height/width of /Rect.
   */
  rd?: [number, number, number, number];
}

/** FreeText specific entries (§12.5.6.6 Table 177). */
export interface FreeTextProps {
  /** /DA required default-appearance string. */
  da: string;
  /** /Q quadding 0=left, 1=centre, 2=right; default 0. */
  q?: 0 | 1 | 2;
  /** /RC rich-text contents (XFA Specification 3.3). */
  rc?: string;
  /** /DS default-style string (CSS-like). */
  ds?: string;
  /**
   * /CL callout line — 4 numbers `[x1 y1 x2 y2]` start/end OR 6 numbers
   * `[x1 y1 x2 y2 x3 y3]` start/knee/end.
   */
  cl?: number[];
  /** /IT — FreeText / FreeTextCallout / FreeTextTypeWriter; default FreeText. */
  intent?: 'FreeText' | 'FreeTextCallout' | 'FreeTextTypeWriter';
  /** /BE — border-effect dict. */
  borderEffect?: { style: 'S' | 'C'; intensity?: number };
  /** /RD — rectangle differences. */
  rd?: [number, number, number, number];
  /** /LE — line ending (only when /CL present). */
  lineEnding?: LineEndingStyle;
}

/** Caret specific entries (§12.5.6.11 Table 183). */
export interface CaretProps {
  /** /RD — caret bounds rectangle differences. */
  rd?: [number, number, number, number];
  /** /Sy — P (paragraph ¶) or None; default None. */
  sy?: 'P' | 'None';
}

/** Stamp specific entries (§12.5.6.12). */
export interface StampProps {
  /**
   * /Name — predefined stamp name (Approved/Experimental/NotApproved/
   * AsIs/Expired/NotForPublicRelease/Confidential/Final/Sold/
   * Departmental/ForComment/TopSecret/Draft/ForPublicRelease) OR
   * a non-standard custom name.
   */
  name?: string;
  /** /IT — Stamp / StampImage / StampSnapshot (PDF 2.0). */
  intent?: 'Stamp' | 'StampImage' | 'StampSnapshot';
}

/** Redact specific entries (§12.5.6.23 Table 195). */
export interface RedactProps {
  /** /QuadPoints — 8×n numbers; falls back to /Rect if absent. */
  quadPoints?: number[];
  /** /IC — three DeviceRGB numbers for fill after removal. */
  interiorColor?: [number, number, number];
  /** /RO — overlay form XObject ref (precedence over IC/OverlayText/DA/Q). */
  ro?: PDFRef;
  /** /OverlayText — text drawn over redacted region. */
  overlayText?: string;
  /** /Repeat — boolean to repeat overlay text. */
  repeat?: boolean;
  /** /DA — required if OverlayText present. */
  da?: string;
  /** /Q — quadding 0/1/2. */
  q?: 0 | 1 | 2;
}

/** Watermark specific entries (§12.5.6.22). */
export interface WatermarkProps {
  /**
   * /FixedPrint dict — Type=FixedPrint, Matrix default identity,
   * H horizontal % of media, V vertical % of media.
   */
  fixedPrint?: {
    matrix?: [number, number, number, number, number, number];
    h?: number;
    v?: number;
  };
}

/** PrinterMark specific entries (§12.5.6.20). */
export interface PrinterMarkProps {
  /** /MN — mark name. */
  mn?: string;
}

export class AnnotationSubtypeWriter {
  constructor(private model: PDFDocumentModel) {}

  // ---------- Line ----------

  setLineProps(annotation: any, props: LineAnnotationProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    const ctx = this.model.getDocument().context;

    a.set(PDFName.of('L'), this.numArray(props.l));
    if (props.lineEndings) {
      const arr = PDFArray.withContext(ctx);
      arr.push(PDFName.of(props.lineEndings[0]));
      arr.push(PDFName.of(props.lineEndings[1]));
      a.set(PDFName.of('LE'), arr);
    }
    if (props.interiorColor !== undefined) {
      a.set(PDFName.of('IC'), this.numArray(props.interiorColor));
    }
    if (typeof props.leaderLength === 'number') a.set(PDFName.of('LL'), PDFNumber.of(props.leaderLength));
    if (typeof props.leaderExtension === 'number') a.set(PDFName.of('LLE'), PDFNumber.of(props.leaderExtension));
    if (typeof props.leaderOffset === 'number') a.set(PDFName.of('LLO'), PDFNumber.of(props.leaderOffset));
    if (typeof props.caption === 'boolean') a.set(PDFName.of('Cap'), props.caption ? PDFBool.True : PDFBool.False);
    if (props.captionPosition) a.set(PDFName.of('CP'), PDFName.of(props.captionPosition));
    if (props.captionOffset) {
      a.set(PDFName.of('CO'), this.numArray(props.captionOffset));
    }
    if (props.intent) a.set(PDFName.of('IT'), PDFName.of(props.intent));
    if (props.measure) a.set(PDFName.of('Measure'), props.measure);
  }

  // ---------- Polygon / PolyLine ----------

  setPolygonProps(annotation: any, props: PolygonPolyLineProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    const ctx = this.model.getDocument().context;
    if (props.vertices) a.set(PDFName.of('Vertices'), this.numArray(props.vertices));
    if (props.path) {
      const outer = PDFArray.withContext(ctx);
      for (const subpath of props.path) outer.push(this.numArray(subpath));
      a.set(PDFName.of('Path'), outer);
    }
    if (props.lineEndings) {
      const arr = PDFArray.withContext(ctx);
      arr.push(PDFName.of(props.lineEndings[0]));
      arr.push(PDFName.of(props.lineEndings[1]));
      a.set(PDFName.of('LE'), arr);
    }
    if (props.interiorColor !== undefined) {
      a.set(PDFName.of('IC'), this.numArray(props.interiorColor));
    }
    if (props.borderEffect) {
      a.set(PDFName.of('BE'), this.borderEffectDict(props.borderEffect));
    }
    if (props.intent) a.set(PDFName.of('IT'), PDFName.of(props.intent));
    if (props.measure) a.set(PDFName.of('Measure'), props.measure);
  }

  // ---------- Square / Circle ----------

  setSquareCircleProps(annotation: any, props: SquareCircleProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    if (props.interiorColor !== undefined) {
      a.set(PDFName.of('IC'), this.numArray(props.interiorColor));
    }
    if (props.borderEffect) {
      a.set(PDFName.of('BE'), this.borderEffectDict(props.borderEffect));
    }
    if (props.rd) {
      a.set(PDFName.of('RD'), this.numArray(props.rd));
    }
  }

  // ---------- FreeText ----------

  setFreeTextProps(annotation: any, props: FreeTextProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    a.set(PDFName.of('DA'), PDFString.of(props.da));
    if (typeof props.q === 'number') a.set(PDFName.of('Q'), PDFNumber.of(props.q));
    if (props.rc !== undefined) a.set(PDFName.of('RC'), PDFString.of(props.rc));
    if (props.ds !== undefined) a.set(PDFName.of('DS'), PDFString.of(props.ds));
    if (props.cl) a.set(PDFName.of('CL'), this.numArray(props.cl));
    if (props.intent) a.set(PDFName.of('IT'), PDFName.of(props.intent));
    if (props.borderEffect) a.set(PDFName.of('BE'), this.borderEffectDict(props.borderEffect));
    if (props.rd) a.set(PDFName.of('RD'), this.numArray(props.rd));
    if (props.lineEnding) a.set(PDFName.of('LE'), PDFName.of(props.lineEnding));
  }

  // ---------- Caret ----------

  setCaretProps(annotation: any, props: CaretProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    if (props.rd) a.set(PDFName.of('RD'), this.numArray(props.rd));
    if (props.sy) a.set(PDFName.of('Sy'), PDFName.of(props.sy));
  }

  // ---------- Stamp ----------

  setStampProps(annotation: any, props: StampProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    if (props.name) a.set(PDFName.of('Name'), PDFName.of(props.name));
    if (props.intent) a.set(PDFName.of('IT'), PDFName.of(props.intent));
  }

  // ---------- Redact ----------

  setRedactProps(annotation: any, props: RedactProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    if (props.quadPoints) a.set(PDFName.of('QuadPoints'), this.numArray(props.quadPoints));
    if (props.interiorColor) a.set(PDFName.of('IC'), this.numArray(props.interiorColor));
    if (props.ro) a.set(PDFName.of('RO'), props.ro);
    if (props.overlayText !== undefined) a.set(PDFName.of('OverlayText'), PDFString.of(props.overlayText));
    if (typeof props.repeat === 'boolean') a.set(PDFName.of('Repeat'), props.repeat ? PDFBool.True : PDFBool.False);
    if (props.da !== undefined) a.set(PDFName.of('DA'), PDFString.of(props.da));
    if (typeof props.q === 'number') a.set(PDFName.of('Q'), PDFNumber.of(props.q));
  }

  // ---------- Watermark ----------

  setWatermarkProps(annotation: any, props: WatermarkProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    const ctx = this.model.getDocument().context;
    if (props.fixedPrint) {
      const fp = props.fixedPrint;
      const m = new Map<any, any>();
      m.set(PDFName.of('Type'), PDFName.of('FixedPrint'));
      if (fp.matrix) m.set(PDFName.of('Matrix'), this.numArray(fp.matrix));
      if (typeof fp.h === 'number') m.set(PDFName.of('H'), PDFNumber.of(fp.h));
      if (typeof fp.v === 'number') m.set(PDFName.of('V'), PDFNumber.of(fp.v));
      a.set(PDFName.of('FixedPrint'), PDFDict.fromMapWithContext(m, ctx));
    }
  }

  // ---------- PrinterMark ----------

  setPrinterMarkProps(annotation: any, props: PrinterMarkProps): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    if (props.mn !== undefined) a.set(PDFName.of('MN'), PDFString.of(props.mn));
  }

  // ---------- private ----------

  private numArray(values: readonly number[]): PDFArray {
    const ctx = this.model.getDocument().context;
    const arr = PDFArray.withContext(ctx);
    for (const n of values) arr.push(PDFNumber.of(n));
    return arr;
  }

  private borderEffectDict(be: { style: 'S' | 'C'; intensity?: number }): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('S'), PDFName.of(be.style));
    if (typeof be.intensity === 'number') m.set(PDFName.of('I'), PDFNumber.of(be.intensity));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private lookup(o: any): any {
    if (!o) return o;
    try { return this.model.getDocument().context.lookup(o); } catch { return o; }
  }
}
