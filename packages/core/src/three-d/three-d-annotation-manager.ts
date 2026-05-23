import { PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFBool } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * 3D annotation read/write per ISO 32000-2:2020 §13.6:
 *   §13.6.4  3D views (Table 314)
 *   §13.6.5  3D cross sections (Table 320)
 *   §13.6.7  3D activation (Table 322)
 *   §13.6.9  3D measurements (new in PDF 2.0)
 *
 * The U3D/PRC mesh content itself is decoded by the existing
 * packages/core/src/3d/* parsers — this manager covers the PDF-level
 * dicts that surround that mesh data: the annotation /3D entry, the
 * /3DV view-spec array, /3DA activation behaviour, /3DC cross sections
 * inside views, and /3DM measurements.
 */

export interface Three3DActivation {
  /** /A — activation event: XA (explicit), PO (page open), PV (page visible) */
  activation?: 'XA' | 'PO' | 'PV';
  /** /AIS — state when activated: I (instantiated), L (live) */
  activationState?: 'I' | 'L';
  /** /D — deactivation event: XD (explicit), PC (page close), PI (page invisible) */
  deactivation?: 'XD' | 'PC' | 'PI';
  /** /DIS — state when deactivated: U (uninstantiated), I (instantiated), L (live) */
  deactivationState?: 'U' | 'I' | 'L';
  /** /TB — toolbar visibility, default true */
  toolbar?: boolean;
  /** /NP — navigation-pane visibility, default false */
  navigationPane?: boolean;
  /** /Style — Embedded or Windowed (PDF 2.0) */
  style?: 'Embedded' | 'Windowed';
  /** /Transparent — transparent background (PDF 2.0) */
  transparent?: boolean;
}

export interface Three3DCrossSection {
  /** /C — point on the plane (model coords, 3 numbers). */
  point: [number, number, number];
  /** /O — plane orientation: 3-number normal OR 3 Euler angles. */
  orientation: [number, number, number];
  /** /PO — plane opacity, default 1.0 */
  planeOpacity?: number;
  /** /PC — plane colour as a 3-number RGB array, default [0.5, 0.5, 0.5]. */
  planeColor?: [number, number, number];
  /** /IV — intersection visible, default false */
  intersectionVisible?: boolean;
  /** /IC — intersection colour [r, g, b], default [1, 0, 0]. */
  intersectionColor?: [number, number, number];
  /** /ST — section transparent, default false */
  sectionTransparent?: boolean;
  /** /SC — section cap visible, default false */
  sectionCap?: boolean;
}

/**
 * 3D projection dict per §13.6.4.2 Table 316. /P entry on a view dict.
 *
 * Subtype 'O' = orthographic (uses /OS scale)
 * Subtype 'P' = perspective (uses /FOV field-of-view)
 *
 * /CS = clip-space mode: XNF (explicit /F /N) or ANF (automatic, default)
 * /PS = projection scaling: number, or W/H/Min/Max name
 */
export interface Three3DProjection {
  subtype?: 'O' | 'P';
  clipSpaceMode?: 'XNF' | 'ANF';
  /** /F — far clipping distance (XNF only). */
  farClip?: number;
  /** /N — near clipping; positive for P, ≥0 default 0 for O. */
  nearClip?: number;
  /** /FOV — field-of-view degrees 0–180 (Subtype=P). */
  fieldOfView?: number;
  /** /PS — number, or 'W' | 'H' | 'Min' | 'Max'. */
  projectionScaling?: number | 'W' | 'H' | 'Min' | 'Max';
  /** /OS — orthographic scale (Subtype=O), default 1. */
  orthographicScale?: number;
}

/**
 * 3D background dict per §13.6.4.3. /BG entry on a view dict.
 *   /CS — colour space; default DeviceRGB
 *   /C  — colour array (3 numbers for DeviceRGB)
 *   /EA — applies to entire annotation rect when true; default false
 */
export interface Three3DBackground {
  /** /CS — name of the colour space. Defaults to DeviceRGB. */
  colorSpace?: string;
  /** /C — colour values; length matches the colour space components. */
  color?: number[];
  /** /EA — apply to entire annotation rectangle, not just 3D area. */
  entireAnnotation?: boolean;
}

/**
 * 3D render-mode dict per §13.6.4.4 Table 318. /RM entry on a view dict.
 *
 * /Subtype names from the spec:
 *   Solid, SolidWireframe, Transparent, TransparentWireframe, BoundingBox,
 *   TransparentBoundingBox, TransparentBoundingBoxOutline, Wireframe,
 *   ShadedWireframe, HiddenWireframe, Vertices, ShadedVertices,
 *   Illustration, SolidOutline, ShadedIllustration
 */
export type Three3DRenderModeSubtype =
  | 'Solid' | 'SolidWireframe' | 'Transparent' | 'TransparentWireframe'
  | 'BoundingBox' | 'TransparentBoundingBox' | 'TransparentBoundingBoxOutline'
  | 'Wireframe' | 'ShadedWireframe' | 'HiddenWireframe'
  | 'Vertices' | 'ShadedVertices'
  | 'Illustration' | 'SolidOutline' | 'ShadedIllustration'
  | 'ShadedIllustrationWireframe' | 'TechnicalIllustration' | 'TechnicalIllustrationWireframe';

export interface Three3DRenderMode {
  subtype: Three3DRenderModeSubtype;
  /** /AC — auxiliary colour for outlines / wireframe. 3-number RGB. */
  auxColor?: [number, number, number];
  /** /FC — face colour: 3-number RGB array OR name 'BG' (use background). */
  faceColor?: [number, number, number] | 'BG';
  /** /Opaque — boolean (used by some Wireframe variants). */
  opaque?: boolean;
  /** /CV — crease angle in degrees (Wireframe). Default 45. */
  creaseValue?: number;
  /**
   * /L — lighting/illumination (some sources call this `Illuminate`).
   * Few real-world PDFs set this; pass-through.
   */
  lighting?: string;
}

/**
 * 3D lighting scheme dict per §13.6.4.5 Table 319. /LS entry on view.
 * The PDF spec defines 12 named schemes; viewers map each to a fixed
 * light layout. /Subtype is the only required field; optional /Lights
 * array enables custom schemes (rare).
 */
export type Three3DLightingScheme =
  | 'Artwork' | 'None' | 'White' | 'Day' | 'Night' | 'Hard'
  | 'Primary' | 'Blue' | 'Red' | 'Cube' | 'CAD' | 'Headlamp';

export interface Three3DLighting {
  subtype: Three3DLightingScheme;
}

export interface Three3DView {
  /** /XN — external name (shown to user, may be Unicode). */
  externalName?: string;
  /** /IN — internal name (referenced from JS / NA). */
  internalName?: string;
  /** /MS — matrix source: M (use /C2W) or U3D (use /U3DPath). */
  matrixSource?: 'M' | 'U3D';
  /** /C2W — camera-to-world transform, 12-number array. */
  cameraToWorld?: number[];
  /** /U3DPath — node-name path to the U3D view node. */
  u3dPath?: string[];
  /** /CO — camera-to-target distance. */
  cameraOrbitDistance?: number;
  /** /O — boolean: true = orthographic projection. */
  orthographic?: boolean;
  /** /SA — cross sections active in this view. */
  crossSections?: Three3DCrossSection[];
  /** /P — projection dict (§13.6.4.2). */
  projection?: Three3DProjection;
  /** /BG — background dict (§13.6.4.3). */
  background?: Three3DBackground;
  /** /RM — render-mode dict (§13.6.4.4). */
  renderMode?: Three3DRenderMode;
  /** /LS — lighting-scheme dict (§13.6.4.5). */
  lighting?: Three3DLighting;
  /** /NR — restore-original-state flag (§13.6.4 Table 314). */
  restoreOriginal?: boolean;
  /** /BGround — background opacity override (PDF 2.0). */
  backgroundOpacity?: number;
  /** /Opacity — general 3D opacity (PDF 2.0). */
  opacity?: number;
  /** /MA — measurement/markup array (PDF 2.0). */
  measurements?: Three3DMeasurement[];
  /** /O — form XObject for 2D overlay. */
  overlayRef?: any;
  /** /NA — node-state dictionaries array. */
  nodeStates?: Three3DNodeState[];
  /** /RM — render mode name string (alternate view-key form). */
  renderModeName?: Three3DRenderModeSubtype;
}

export interface Three3DMeasurement {
  /**
   * /S — subtype:
   *   PD3 (perpendicular distance), 3DC (3D coordinate),
   *   3DD (3D distance), 3DR (3D radius), 3DV (3D angle)
   */
  subtype: 'PD3' | '3DC' | '3DD' | '3DR' | '3DV';
  /** /N — points referenced by the measurement. */
  points: Array<[number, number, number]>;
  /** /TS — text scale (default 1). */
  textScale?: number;
  /** /TY — text typeface name. */
  textTypeface?: string;
}

/** 3D node per §13.6.4.7. */
export interface Three3DNode {
  /** /N — unique text-string node name. */
  name?: string;
  /** /O — opacity [0,1], inherits from parent/artwork. */
  opacity?: number;
  /** /V — visibility boolean, inherits from parent/artwork. */
  visible?: boolean;
  /** /M — 12-element 3D transform matrix. */
  matrix?: number[];
  /** /Instance — RichMediaInstance dict reference (PDF 2.0). */
  instanceRef?: any;
  /** /Data — state data passed to instance (PDF 2.0). */
  data?: any;
  /** /RM — render mode dict (PDF 2.0). */
  renderMode?: Three3DRenderMode;
  /** /Children — array of child 3D nodes. */
  children?: Three3DNode[];
}

/** Node-state dict per §13.6.4.7 /NA on a view. */
export interface Three3DNodeState {
  /** /N — node name matching a 3DNode /N. */
  nodeName?: string;
  /** /O — opacity override. */
  opacity?: number;
  /** /V — visibility override. */
  visible?: boolean;
  /** /M — 12-element transform matrix. */
  matrix?: number[];
  /** /Instance — RichMediaInstance dict reference (PDF 2.0). */
  instanceRef?: any;
  /** /Data — state data (PDF 2.0). */
  data?: any;
  /** /RM — render mode (PDF 2.0). */
  renderMode?: Three3DRenderMode;
}

/** 3D animation-style dict per §13.6.3.2. */
export interface Three3DAnimationStyle {
  /** /Subtype — None, Linear, or Oscillating. */
  subtype: 'None' | 'Linear' | 'Oscillating';
  /** /PC — play count (negative = infinite). Default 1. */
  playCount?: number;
  /** /TM — time multiplier (default 1). */
  timeMultiplier?: number;
}

/**
 * Compute the animation parameter for Linear style.
 * t = (m * (ta - t0) + r0) % (r1 - r0), period p = (r1 - r0) / m
 */
export function linearAnimationValue(
  ta: number, t0: number, tm: number,
  r0: number, r1: number,
): { value: number; period: number } {
  const m = tm;
  const range = r1 - r0;
  if (m === 0 || range === 0) return { value: r0, period: Infinity };
  const p = range / m;
  const raw = (m * (ta - t0) + r0) % range;
  return { value: raw < 0 ? raw + range : raw, period: p };
}

/**
 * Compute the animation parameter for Oscillating style.
 * t = 0.5 * (r1 - r0) * (1 - cos(m * (ta - t0))) + r0, period p = 2*pi / m
 */
export function oscillatingAnimationValue(
  ta: number, t0: number, tm: number,
  r0: number, r1: number,
): { value: number; period: number } {
  const m = tm;
  const range = r1 - r0;
  const p = m === 0 ? Infinity : (2 * Math.PI) / m;
  const value = 0.5 * range * (1 - Math.cos(m * (ta - t0))) + r0;
  return { value, period: p };
}

/** 3D reference dictionary per §13.6.3.3. */
export interface Three3DRef {
  /** /Type — always "3DRef". */
  type: '3DRef';
  /** /3DD — required 3D stream reference. */
  streamRef: any;
}

/** 3D markup external data per §13.6.6. */
export interface Three3DMarkupExData {
  /** /Type — always "ExData". */
  type: 'ExData';
  /** /Subtype — always "Markup3D". */
  subtype: 'Markup3D';
  /** /3DA — child dict or NM-name of 3D annotation. */
  annotation: any;
  /** /3DV — associated 3D view dict reference. */
  viewRef?: any;
  /** /MD5 — 16-byte MD5 checksum (hex string). Warn on mismatch. */
  md5?: string;
}

/** 3D stream resources name tree entry. */
export interface Three3DStreamResource {
  name: string;
  ref: any;
}

/** 3D annotation stream-level color space (PDF 2.0). */
export type Three3DColorSpace = 'DeviceRGB' | 'CalRGB' | 'ICCBased';

export interface Three3DAnnotationInfo {
  /** Page index this annotation lives on. */
  pageIndex: number;
  /** Which annotation in the page's /Annots array. */
  annotationIndex: number;
  /** /Subtype on the annotation; always "3D" for 3D annotations. */
  subtype: '3D';
  /** /3DD — 3D stream (U3D / PRC) reference present. */
  hasStream: boolean;
  /** /3DA — activation dict. */
  activation: Three3DActivation | null;
  /** /3DV — view list (default + named views). */
  views: Three3DView[];
  /** /3DI — interactive flag. */
  interactive?: boolean;
  /** /3DB — view box (4-number array). */
  viewBox?: [number, number, number, number];
  /** /3DM — measurement annotations on this 3D annot. */
  measurements: Three3DMeasurement[];
  /** /VA — array of 3D view dictionaries (§13.6.3). */
  viewArray?: Three3DView[];
  /** /DV — default view (view dict / index / IN string / F/L name). */
  defaultView?: any;
  /** /Resources — name tree of stream-modifying objects (§13.6.3). */
  resources?: Three3DStreamResource[];
  /** /OnInstantiate — ECMAScript stream executed on read (§13.6.3). */
  onInstantiate?: string;
  /** /AN — animation-style dictionary (§13.6.3.2). */
  animationStyle?: Three3DAnimationStyle;
  /** /ColorSpace — DeviceRGB / CalRGB / ICCBased (PDF 2.0, §13.6.3). */
  colorSpace?: Three3DColorSpace;
  /** /3DRef — reference dictionaries (§13.6.3.3). */
  references?: Three3DRef[];
  /** Parsed 3D nodes from the stream (§13.6.4.7). */
  nodes?: Three3DNode[];
}

export class Three3DAnnotationManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read every 3D annotation in the document. */
  list(): Three3DAnnotationInfo[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: Three3DAnnotationInfo[] = [];
    const pages = doc.getPages();
    for (let p = 0; p < pages.length; p++) {
      const annots = lookup(pages[p].node.get(PDFName.of('Annots')));
      if (!annots || !(annots as any).array) continue;
      const arr = (annots as any).array;
      for (let i = 0; i < arr.length; i++) {
        const aDict = lookup(arr[i]);
        if (!aDict?.entries) continue;
        const subtype = this.toName(this.dictGet(aDict, '/Subtype'));
        if (subtype !== '3D') continue;
        out.push(this.parse3DAnnotation(aDict, p, i));
      }
    }
    return out;
  }

  /**
   * Embed a PRC byte stream as a new /Subtype /3D annotation on the given page.
   *
   * The annotation rectangle is in default-user-space coordinates (PDF
   * units, points). The PRC bytes are embedded as a flate-compressed
   * stream with /Subtype /PRC per ISO 32000-2:2020 §13.6.2.
   *
   * Returns the annotation index within the page's /Annots array.
   */
  embedPRC(pageIndex: number, prcBytes: Uint8Array, opts: {
    rect: [number, number, number, number];
    activation?: Three3DActivation;
    interactive?: boolean;
    viewBox?: [number, number, number, number];
    /** Optional default view (becomes /3DV[0]). */
    defaultView?: Three3DView;
  }): number {
    if (!this.model.isLoaded()) throw new Error('embedPRC: document not loaded');
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const pages = doc.getPages();
    if (pageIndex < 0 || pageIndex >= pages.length) {
      throw new Error(`embedPRC: page index ${pageIndex} out of range`);
    }
    const page = pages[pageIndex];
    // Build the PRC stream (3D stream dict per §13.6.3).
    const streamDict = ctx.obj({
      Type: PDFName.of('3D'),
      Subtype: PDFName.of('PRC'),
    } as any);
    const stream = (ctx as any).flateStream
      ? (ctx as any).flateStream(prcBytes, streamDict)
      : (ctx as any).stream(prcBytes, streamDict);
    const streamRef = ctx.register(stream);
    // Build the 3D annotation dict.
    const annot: any = {
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('3D'),
      Rect: ctx.obj([
        PDFNumber.of(opts.rect[0]),
        PDFNumber.of(opts.rect[1]),
        PDFNumber.of(opts.rect[2]),
        PDFNumber.of(opts.rect[3]),
      ]),
      '3DD': streamRef,
    };
    if (opts.activation) annot['3DA'] = this.buildActivation(opts.activation);
    if (opts.interactive !== undefined) annot['3DI'] = opts.interactive ? PDFBool.True : PDFBool.False;
    if (opts.viewBox) annot['3DB'] = ctx.obj([
      PDFNumber.of(opts.viewBox[0]),
      PDFNumber.of(opts.viewBox[1]),
      PDFNumber.of(opts.viewBox[2]),
      PDFNumber.of(opts.viewBox[3]),
    ]);
    if (opts.defaultView) {
      const arr = PDFArray.withContext(ctx);
      arr.push(this.buildView(opts.defaultView));
      annot['3DV'] = arr;
    }
    const annotDict = ctx.obj(annot);
    const annotRef = ctx.register(annotDict);
    // Append to page's /Annots array (creating it if needed).
    let annots = page.node.get(PDFName.of('Annots'));
    if (!annots || !(annots as any).array) {
      annots = PDFArray.withContext(ctx);
      page.node.set(PDFName.of('Annots'), annots as any);
    }
    const arr = (annots as any).array as any[];
    arr.push(annotRef);
    return arr.length - 1;
  }

  /**
   * Set or replace the /3DA activation dict on a 3D annotation. Pass null
   * to delete the entry (the viewer will use spec defaults).
   */
  setActivation(pageIndex: number, annotIndex: number, act: Three3DActivation | null): void {
    const annot = this.getAnnotationDict(pageIndex, annotIndex);
    if (!annot) return;
    if (act === null) {
      annot.delete(PDFName.of('3DA'));
      return;
    }
    annot.set(PDFName.of('3DA'), this.buildActivation(act));
  }

  /**
   * Set or replace the /3DV view list on a 3D annotation. /3DV in the
   * spec is "first element default view, rest named views" — this method
   * takes the array verbatim.
   */
  setViews(pageIndex: number, annotIndex: number, views: Three3DView[]): void {
    const annot = this.getAnnotationDict(pageIndex, annotIndex);
    if (!annot) return;
    if (views.length === 0) {
      annot.delete(PDFName.of('3DV'));
      return;
    }
    const ctx = this.model.getDocument().context;
    const arr = PDFArray.withContext(ctx);
    for (const v of views) arr.push(this.buildView(v));
    annot.set(PDFName.of('3DV'), arr);
  }

  /**
   * Set or replace the /3DM measurements on a 3D annotation. Per
   * §13.6.9 each measurement is its own indirect dict in this array.
   */
  setMeasurements(pageIndex: number, annotIndex: number, measures: Three3DMeasurement[]): void {
    const annot = this.getAnnotationDict(pageIndex, annotIndex);
    if (!annot) return;
    if (measures.length === 0) {
      annot.delete(PDFName.of('3DM'));
      return;
    }
    const ctx = this.model.getDocument().context;
    const arr = PDFArray.withContext(ctx);
    for (const m of measures) arr.push(this.buildMeasurement(m));
    annot.set(PDFName.of('3DM'), arr);
  }

  // ---------- private parsing ----------

  private parse3DAnnotation(annot: any, pageIndex: number, annotationIndex: number): Three3DAnnotationInfo {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };

    const hasStream = !!this.dictGet(annot, '/3DD');
    const activation = this.parseActivation(lookup(this.dictGet(annot, '/3DA')));
    const views = this.parseViewArray(lookup(this.dictGet(annot, '/3DV')));
    const interactive = this.toBool(this.dictGet(annot, '/3DI'));
    const viewBox = this.toNumArray(lookup(this.dictGet(annot, '/3DB')), 4) as [number, number, number, number] | null;
    const measurements = this.parseMeasurements(lookup(this.dictGet(annot, '/3DM')));

    // §13.6.3 — /VA (view array), /DV (default view)
    const viewArray = this.parseViewArray(lookup(this.dictGet(annot, '/VA')));
    const defaultView = this.parseDefaultView(lookup(this.dictGet(annot, '/DV')));

    // §13.6.3 — /Resources name tree
    const resources = this.parseResourceNameTree(lookup(this.dictGet(annot, '/Resources')));

    // §13.6.3 — /OnInstantiate ECMAScript stream
    const onInstantiateStream = lookup(this.dictGet(annot, '/OnInstantiate'));
    let onInstantiate: string | undefined;
    if (onInstantiateStream) {
      try {
        const { decodePDFRawStream } = require('pdf-lib') as any;
        onInstantiate = new TextDecoder().decode(decodePDFRawStream(onInstantiateStream as any).decode());
      } catch {
        onInstantiate = undefined;
      }
    }

    // §13.6.3.2 — /AN animation-style dict
    const animStyle = this.parseAnimationStyle(lookup(this.dictGet(annot, '/AN')));

    // §13.6.3 — /ColorSpace (PDF 2.0)
    const cs = this.toName(this.dictGet(annot, '/ColorSpace'));
    const colorSpace: Three3DColorSpace | undefined =
      cs === 'DeviceRGB' || cs === 'CalRGB' || cs === 'ICCBased' ? cs : undefined;

    // §13.6.3.3 — 3D reference dictionaries.
    // Per spec, /3DD may point to either a 3D stream or a 3D reference
    // dict (Type=3DRef). Check whether /3DD is a 3DRef dict.
    const ddRef = this.dictGet(annot, '/3DD');
    const ddObj = lookup(ddRef);
    const ddType = ddObj ? this.toName(this.dictGet(ddObj, '/Type')) : null;
    let references: Three3DRef[] = [];
    if (ddType === '3DRef') {
      // /3DD itself is a single 3D reference dict
      const stream3dd = this.dictGet(ddObj, '/3DD');
      if (stream3dd) references.push({ type: '3DRef', streamRef: stream3dd });
    }

    return {
      pageIndex,
      annotationIndex,
      subtype: '3D',
      hasStream,
      activation,
      views,
      interactive: interactive ?? undefined,
      viewBox: viewBox ?? undefined,
      measurements,
      viewArray: viewArray.length > 0 ? viewArray : undefined,
      defaultView,
      resources: resources.length > 0 ? resources : undefined,
      onInstantiate,
      animationStyle: animStyle ?? undefined,
      colorSpace,
      references: references.length > 0 ? references : undefined,
    };
  }

  private parseActivation(dict: any): Three3DActivation | null {
    if (!dict?.entries) return null;
    const out: Three3DActivation = {};
    const a = this.toName(this.dictGet(dict, '/A'));
    if (a === 'XA' || a === 'PO' || a === 'PV') out.activation = a;
    const ais = this.toName(this.dictGet(dict, '/AIS'));
    if (ais === 'I' || ais === 'L') out.activationState = ais;
    const d = this.toName(this.dictGet(dict, '/D'));
    if (d === 'XD' || d === 'PC' || d === 'PI') out.deactivation = d;
    const dis = this.toName(this.dictGet(dict, '/DIS'));
    if (dis === 'U' || dis === 'I' || dis === 'L') out.deactivationState = dis;
    const tb = this.toBool(this.dictGet(dict, '/TB'));
    if (tb !== null) out.toolbar = tb;
    const np = this.toBool(this.dictGet(dict, '/NP'));
    if (np !== null) out.navigationPane = np;
    const style = this.toName(this.dictGet(dict, '/Style'));
    if (style === 'Embedded' || style === 'Windowed') out.style = style;
    const trans = this.toBool(this.dictGet(dict, '/Transparent'));
    if (trans !== null) out.transparent = trans;
    return out;
  }

  private parseViewArray(arr: any): Three3DView[] {
    if (!arr || !(arr as any).array) return [];
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: Three3DView[] = [];
    for (const entry of (arr as any).array) {
      const dict = lookup(entry);
      if (!dict?.entries) continue;
      const view = this.parseView(dict);
      if (view) out.push(view);
    }
    return out;
  }

  private parseView(dict: any): Three3DView | null {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: Three3DView = {};
    const xn = this.toText(this.dictGet(dict, '/XN'));
    if (xn) out.externalName = xn;
    const inName = this.toText(this.dictGet(dict, '/IN'));
    if (inName) out.internalName = inName;
    const ms = this.toName(this.dictGet(dict, '/MS'));
    if (ms === 'M' || ms === 'U3D') out.matrixSource = ms;
    const c2w = this.toNumArray(lookup(this.dictGet(dict, '/C2W')), 12);
    if (c2w) out.cameraToWorld = c2w;
    const u3dPath = lookup(this.dictGet(dict, '/U3DPath'));
    if (u3dPath && (u3dPath as any).array) {
      out.u3dPath = ((u3dPath as any).array as any[]).map((s) => this.toText(s)).filter(Boolean);
    }
    const co = this.toNum(this.dictGet(dict, '/CO'));
    if (co !== null) out.cameraOrbitDistance = co;
    const o = this.toBool(this.dictGet(dict, '/O'));
    if (o !== null) out.orthographic = o;
    const sa = lookup(this.dictGet(dict, '/SA'));
    if (sa && (sa as any).array) {
      const sections: Three3DCrossSection[] = [];
      for (const csEntry of (sa as any).array) {
        const csDict = lookup(csEntry);
        const cs = this.parseCrossSection(csDict);
        if (cs) sections.push(cs);
      }
      if (sections.length) out.crossSections = sections;
    }

    const projDict = lookup(this.dictGet(dict, '/P'));
    if (projDict?.entries) {
      const p = this.parseProjection(projDict);
      if (p) out.projection = p;
    }
    const bgDict = lookup(this.dictGet(dict, '/BG'));
    if (bgDict?.entries) {
      const bg = this.parseBackground(bgDict);
      if (bg) out.background = bg;
    }
    const rmDict = lookup(this.dictGet(dict, '/RM'));
    if (rmDict?.entries) {
      const rm = this.parseRenderMode(rmDict);
      if (rm) out.renderMode = rm;
    }
    const lsDict = lookup(this.dictGet(dict, '/LS'));
    if (lsDict?.entries) {
      const ls = this.parseLighting(lsDict);
      if (ls) out.lighting = ls;
    }
    const nr = this.toBool(this.dictGet(dict, '/NR'));
    if (nr !== null) out.restoreOriginal = nr;

    // §13.6.4 — /MA measurement/markup array (PDF 2.0)
    const maArr = lookup(this.dictGet(dict, '/MA'));
    if (maArr && (maArr as any).array) {
      const maMeasures = this.parseMeasurements(maArr);
      if (maMeasures.length) out.measurements = maMeasures;
    }

    // §13.6.4 — /O form XObject for 2D overlay
    const overlayEntry = this.dictGet(dict, '/O');
    if (overlayEntry) out.overlayRef = overlayEntry;

    // §13.6.4.7 — /NA node-state dictionaries array
    const naArr = lookup(this.dictGet(dict, '/NA'));
    if (naArr && (naArr as any).array) {
      const nodeStates: Three3DNodeState[] = [];
      for (const entry of (naArr as any).array) {
        const nsDict = lookup(entry);
        if (!nsDict?.entries) continue;
        const ns = this.parseNodeState(nsDict);
        if (ns) nodeStates.push(ns);
      }
      if (nodeStates.length) out.nodeStates = nodeStates;
    }

    // /RM as render-mode name string (alternate form)
    const rmName = this.toName(this.dictGet(dict, '/RM'));
    if (rmName && !out.renderMode) {
      const validRm: Three3DRenderModeSubtype[] = [
        'Solid', 'SolidWireframe', 'Transparent', 'TransparentWireframe',
        'BoundingBox', 'TransparentBoundingBox', 'TransparentBoundingBoxOutline',
        'Wireframe', 'ShadedWireframe', 'HiddenWireframe',
        'Vertices', 'ShadedVertices',
        'Illustration', 'SolidOutline', 'ShadedIllustration',
        'ShadedIllustrationWireframe', 'TechnicalIllustration', 'TechnicalIllustrationWireframe',
      ];
      if (validRm.includes(rmName as Three3DRenderModeSubtype)) {
        out.renderModeName = rmName as Three3DRenderModeSubtype;
      }
    }

    return out;
  }

  private parseProjection(dict: any): Three3DProjection | null {
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const out: Three3DProjection = {};
    const sub = this.toName(get('/Subtype'));
    if (sub === 'O' || sub === 'P') out.subtype = sub;
    const cs = this.toName(get('/CS'));
    if (cs === 'XNF' || cs === 'ANF') out.clipSpaceMode = cs;
    const f = this.toNum(get('/F')); if (f !== null) out.farClip = f;
    const n = this.toNum(get('/N')); if (n !== null) out.nearClip = n;
    const fov = this.toNum(get('/FOV')); if (fov !== null) out.fieldOfView = fov;
    const psName = this.toName(get('/PS'));
    if (psName === 'W' || psName === 'H' || psName === 'Min' || psName === 'Max') {
      out.projectionScaling = psName;
    } else {
      const psNum = this.toNum(get('/PS'));
      if (psNum !== null) out.projectionScaling = psNum;
    }
    const os = this.toNum(get('/OS')); if (os !== null) out.orthographicScale = os;
    return out;
  }

  private parseBackground(dict: any): Three3DBackground | null {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const out: Three3DBackground = {};
    const cs = this.toName(get('/CS'));
    if (cs) out.colorSpace = cs;
    const c = this.toNumArray(lookup(get('/C')));
    if (c) out.color = c;
    const ea = this.toBool(get('/EA'));
    if (ea !== null) out.entireAnnotation = ea;
    return out;
  }

  private parseRenderMode(dict: any): Three3DRenderMode | null {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const sub = this.toName(get('/Subtype'));
    const valid: Three3DRenderModeSubtype[] = [
      'Solid', 'SolidWireframe', 'Transparent', 'TransparentWireframe',
      'BoundingBox', 'TransparentBoundingBox', 'TransparentBoundingBoxOutline',
      'Wireframe', 'ShadedWireframe', 'HiddenWireframe',
      'Vertices', 'ShadedVertices',
      'Illustration', 'SolidOutline', 'ShadedIllustration',
      'ShadedIllustrationWireframe', 'TechnicalIllustration', 'TechnicalIllustrationWireframe',
    ];
    if (!sub || !valid.includes(sub as Three3DRenderModeSubtype)) return null;
    const out: Three3DRenderMode = { subtype: sub as Three3DRenderModeSubtype };
    const ac = this.toNumArray(lookup(get('/AC')), 3);
    if (ac) out.auxColor = ac as [number, number, number];
    // /FC may be 3-number RGB OR a name 'BG'
    const fcName = this.toName(get('/FC'));
    if (fcName === 'BG') {
      out.faceColor = 'BG';
    } else {
      const fc = this.toNumArray(lookup(get('/FC')), 3);
      if (fc) out.faceColor = fc as [number, number, number];
    }
    const opaque = this.toBool(get('/Opaque'));
    if (opaque !== null) out.opaque = opaque;
    const cv = this.toNum(get('/CV'));
    if (cv !== null) out.creaseValue = cv;
    const l = this.toName(get('/L')) ?? this.toText(get('/L'));
    if (l) out.lighting = l;
    return out;
  }

  private parseLighting(dict: any): Three3DLighting | null {
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const sub = this.toName(get('/Subtype'));
    const valid: Three3DLightingScheme[] = [
      'Artwork', 'None', 'White', 'Day', 'Night', 'Hard',
      'Primary', 'Blue', 'Red', 'Cube', 'CAD', 'Headlamp',
    ];
    if (!sub || !valid.includes(sub as Three3DLightingScheme)) {
      // Per §13.6.4.5 NOTE: ignore view dict if it has an unknown lighting scheme
      return null;
    }
    return { subtype: sub as Three3DLightingScheme };
  }

  private parseCrossSection(dict: any): Three3DCrossSection | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const point = this.toNumArray(lookup(this.dictGet(dict, '/C')), 3);
    const orient = this.toNumArray(lookup(this.dictGet(dict, '/O')), 3);
    if (!point || !orient) return null;
    const out: Three3DCrossSection = {
      point: point as [number, number, number],
      orientation: orient as [number, number, number],
    };
    const po = this.toNum(this.dictGet(dict, '/PO'));
    if (po !== null) out.planeOpacity = po;
    const pc = this.toNumArray(lookup(this.dictGet(dict, '/PC')), 3);
    if (pc) out.planeColor = pc as [number, number, number];
    const iv = this.toBool(this.dictGet(dict, '/IV'));
    if (iv !== null) out.intersectionVisible = iv;
    const ic = this.toNumArray(lookup(this.dictGet(dict, '/IC')), 3);
    if (ic) out.intersectionColor = ic as [number, number, number];
    const st = this.toBool(this.dictGet(dict, '/ST'));
    if (st !== null) out.sectionTransparent = st;
    const sc = this.toBool(this.dictGet(dict, '/SC'));
    if (sc !== null) out.sectionCap = sc;
    return out;
  }

  private parseMeasurements(arr: any): Three3DMeasurement[] {
    if (!arr || !(arr as any).array) return [];
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: Three3DMeasurement[] = [];
    for (const entry of (arr as any).array) {
      const dict = lookup(entry);
      if (!dict?.entries) continue;
      const subtype = this.toName(this.dictGet(dict, '/S'));
      if (subtype !== 'PD3' && subtype !== '3DC' && subtype !== '3DD' && subtype !== '3DR' && subtype !== '3DV') continue;
      const ptsArr = lookup(this.dictGet(dict, '/N'));
      const points: Array<[number, number, number]> = [];
      if (ptsArr && (ptsArr as any).array) {
        for (const p of (ptsArr as any).array) {
          const pt = this.toNumArray(lookup(p), 3);
          if (pt) points.push(pt as [number, number, number]);
        }
      }
      const m: Three3DMeasurement = {
        subtype,
        points,
      };
      const ts = this.toNum(this.dictGet(dict, '/TS'));
      if (ts !== null) m.textScale = ts;
      const ty = this.toText(this.dictGet(dict, '/TY'));
      if (ty) m.textTypeface = ty;
      out.push(m);
    }
    return out;
  }

  // ---------- private building ----------

  private buildActivation(act: Three3DActivation): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('3DActivation'));
    if (act.activation) m.set(PDFName.of('A'), PDFName.of(act.activation));
    if (act.activationState) m.set(PDFName.of('AIS'), PDFName.of(act.activationState));
    if (act.deactivation) m.set(PDFName.of('D'), PDFName.of(act.deactivation));
    if (act.deactivationState) m.set(PDFName.of('DIS'), PDFName.of(act.deactivationState));
    if (typeof act.toolbar === 'boolean') m.set(PDFName.of('TB'), act.toolbar ? PDFBool.True : PDFBool.False);
    if (typeof act.navigationPane === 'boolean') m.set(PDFName.of('NP'), act.navigationPane ? PDFBool.True : PDFBool.False);
    if (act.style) m.set(PDFName.of('Style'), PDFName.of(act.style));
    if (typeof act.transparent === 'boolean') m.set(PDFName.of('Transparent'), act.transparent ? PDFBool.True : PDFBool.False);
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildView(v: Three3DView): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('3DView'));
    if (v.externalName) m.set(PDFName.of('XN'), PDFString.of(v.externalName));
    if (v.internalName) m.set(PDFName.of('IN'), PDFString.of(v.internalName));
    if (v.matrixSource) m.set(PDFName.of('MS'), PDFName.of(v.matrixSource));
    if (v.cameraToWorld) {
      if (v.cameraToWorld.length !== 12) {
        throw new Error(`3DView /C2W must have exactly 12 numbers (got ${v.cameraToWorld.length})`);
      }
      const arr = PDFArray.withContext(ctx);
      for (const n of v.cameraToWorld) arr.push(PDFNumber.of(n));
      m.set(PDFName.of('C2W'), arr);
    }
    if (v.u3dPath?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const s of v.u3dPath) arr.push(PDFString.of(s));
      m.set(PDFName.of('U3DPath'), arr);
    }
    if (typeof v.cameraOrbitDistance === 'number') m.set(PDFName.of('CO'), PDFNumber.of(v.cameraOrbitDistance));
    if (typeof v.orthographic === 'boolean') m.set(PDFName.of('O'), v.orthographic ? PDFBool.True : PDFBool.False);
    if (v.crossSections?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const cs of v.crossSections) arr.push(this.buildCrossSection(cs));
      m.set(PDFName.of('SA'), arr);
    }
    if (v.projection) m.set(PDFName.of('P'), this.buildProjection(v.projection));
    if (v.background) m.set(PDFName.of('BG'), this.buildBackground(v.background));
    if (v.renderMode) m.set(PDFName.of('RM'), this.buildRenderMode(v.renderMode));
    if (v.lighting) m.set(PDFName.of('LS'), this.buildLighting(v.lighting));
    if (typeof v.restoreOriginal === 'boolean') {
      m.set(PDFName.of('NR'), v.restoreOriginal ? PDFBool.True : PDFBool.False);
    }
    if (typeof v.backgroundOpacity === 'number') m.set(PDFName.of('BGround'), PDFNumber.of(v.backgroundOpacity));
    if (typeof v.opacity === 'number') m.set(PDFName.of('Opacity'), PDFNumber.of(v.opacity));
    if (v.measurements?.length) {
      const maArr = PDFArray.withContext(ctx);
      for (const me of v.measurements) maArr.push(this.buildMeasurement(me));
      m.set(PDFName.of('MA'), maArr);
    }
    if (v.overlayRef) m.set(PDFName.of('O'), v.overlayRef);
    if (v.nodeStates?.length) {
      const naArr = PDFArray.withContext(ctx);
      for (const ns of v.nodeStates) naArr.push(this.buildNodeState(ns));
      m.set(PDFName.of('NA'), naArr);
    }
    if (v.renderModeName) m.set(PDFName.of('RM'), PDFName.of(v.renderModeName));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildProjection(p: Three3DProjection): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Projection'));
    if (p.subtype) m.set(PDFName.of('Subtype'), PDFName.of(p.subtype));
    if (p.clipSpaceMode) m.set(PDFName.of('CS'), PDFName.of(p.clipSpaceMode));
    if (typeof p.farClip === 'number') m.set(PDFName.of('F'), PDFNumber.of(p.farClip));
    if (typeof p.nearClip === 'number') m.set(PDFName.of('N'), PDFNumber.of(p.nearClip));
    if (typeof p.fieldOfView === 'number') m.set(PDFName.of('FOV'), PDFNumber.of(p.fieldOfView));
    if (p.projectionScaling !== undefined) {
      if (typeof p.projectionScaling === 'number') {
        m.set(PDFName.of('PS'), PDFNumber.of(p.projectionScaling));
      } else {
        m.set(PDFName.of('PS'), PDFName.of(p.projectionScaling));
      }
    }
    if (typeof p.orthographicScale === 'number') {
      m.set(PDFName.of('OS'), PDFNumber.of(p.orthographicScale));
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildBackground(bg: Three3DBackground): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('3DBG'));
    if (bg.colorSpace) m.set(PDFName.of('CS'), PDFName.of(bg.colorSpace));
    if (bg.color?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const n of bg.color) arr.push(PDFNumber.of(n));
      m.set(PDFName.of('C'), arr);
    }
    if (typeof bg.entireAnnotation === 'boolean') {
      m.set(PDFName.of('EA'), bg.entireAnnotation ? PDFBool.True : PDFBool.False);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildRenderMode(rm: Three3DRenderMode): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('3DRenderMode'));
    m.set(PDFName.of('Subtype'), PDFName.of(rm.subtype));
    if (rm.auxColor) {
      const ac = PDFArray.withContext(ctx);
      for (const n of rm.auxColor) ac.push(PDFNumber.of(n));
      m.set(PDFName.of('AC'), ac);
    }
    if (rm.faceColor !== undefined) {
      if (rm.faceColor === 'BG') {
        m.set(PDFName.of('FC'), PDFName.of('BG'));
      } else {
        const fc = PDFArray.withContext(ctx);
        for (const n of rm.faceColor) fc.push(PDFNumber.of(n));
        m.set(PDFName.of('FC'), fc);
      }
    }
    if (typeof rm.opaque === 'boolean') {
      m.set(PDFName.of('Opaque'), rm.opaque ? PDFBool.True : PDFBool.False);
    }
    if (typeof rm.creaseValue === 'number') m.set(PDFName.of('CV'), PDFNumber.of(rm.creaseValue));
    if (rm.lighting) m.set(PDFName.of('L'), PDFName.of(rm.lighting));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildLighting(ls: Three3DLighting): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('3DLightingScheme'));
    m.set(PDFName.of('Subtype'), PDFName.of(ls.subtype));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildCrossSection(cs: Three3DCrossSection): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('3DCrossSection'));
    const c = PDFArray.withContext(ctx);
    for (const n of cs.point) c.push(PDFNumber.of(n));
    m.set(PDFName.of('C'), c);
    const o = PDFArray.withContext(ctx);
    for (const n of cs.orientation) o.push(PDFNumber.of(n));
    m.set(PDFName.of('O'), o);
    if (typeof cs.planeOpacity === 'number') m.set(PDFName.of('PO'), PDFNumber.of(cs.planeOpacity));
    if (cs.planeColor) {
      const pc = PDFArray.withContext(ctx);
      for (const n of cs.planeColor) pc.push(PDFNumber.of(n));
      m.set(PDFName.of('PC'), pc);
    }
    if (typeof cs.intersectionVisible === 'boolean') {
      m.set(PDFName.of('IV'), cs.intersectionVisible ? PDFBool.True : PDFBool.False);
    }
    if (cs.intersectionColor) {
      const ic = PDFArray.withContext(ctx);
      for (const n of cs.intersectionColor) ic.push(PDFNumber.of(n));
      m.set(PDFName.of('IC'), ic);
    }
    if (typeof cs.sectionTransparent === 'boolean') {
      m.set(PDFName.of('ST'), cs.sectionTransparent ? PDFBool.True : PDFBool.False);
    }
    if (typeof cs.sectionCap === 'boolean') {
      m.set(PDFName.of('SC'), cs.sectionCap ? PDFBool.True : PDFBool.False);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildMeasurement(m3d: Three3DMeasurement): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('3DMeasure'));
    m.set(PDFName.of('S'), PDFName.of(m3d.subtype));
    if (m3d.points.length > 0) {
      const arr = PDFArray.withContext(ctx);
      for (const p of m3d.points) {
        const pa = PDFArray.withContext(ctx);
        for (const n of p) pa.push(PDFNumber.of(n));
        arr.push(pa);
      }
      m.set(PDFName.of('N'), arr);
    }
    if (typeof m3d.textScale === 'number') m.set(PDFName.of('TS'), PDFNumber.of(m3d.textScale));
    if (m3d.textTypeface) m.set(PDFName.of('TY'), PDFString.of(m3d.textTypeface));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildNodeState(ns: Three3DNodeState): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    if (ns.nodeName) m.set(PDFName.of('N'), PDFString.of(ns.nodeName));
    if (typeof ns.opacity === 'number') m.set(PDFName.of('O'), PDFNumber.of(ns.opacity));
    if (typeof ns.visible === 'boolean') m.set(PDFName.of('V'), ns.visible ? PDFBool.True : PDFBool.False);
    if (ns.matrix?.length === 12) {
      const arr = PDFArray.withContext(ctx);
      for (const n of ns.matrix) arr.push(PDFNumber.of(n));
      m.set(PDFName.of('M'), arr);
    }
    if (ns.instanceRef) m.set(PDFName.of('Instance'), ns.instanceRef);
    if (ns.data) m.set(PDFName.of('Data'), ctx.obj(ns.data));
    if (ns.renderMode) m.set(PDFName.of('RM'), this.buildRenderMode(ns.renderMode));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private parseNodeState(dict: any): Three3DNodeState | null {
    if (!dict?.entries) return null;
    const out: Three3DNodeState = {};
    const n = this.toText(this.dictGet(dict, '/N'));
    if (n) out.nodeName = n;
    const o = this.toNum(this.dictGet(dict, '/O'));
    if (o !== null) out.opacity = o;
    const v = this.toBool(this.dictGet(dict, '/V'));
    if (v !== null) out.visible = v;
    const mat = this.toNumArray(this.model.getDocument().context.lookup(this.dictGet(dict, '/M')), 12);
    if (mat) out.matrix = mat;
    const inst = this.dictGet(dict, '/Instance');
    if (inst) out.instanceRef = inst;
    const data = this.dictGet(dict, '/Data');
    if (data) out.data = data;
    const rmDict = this.model.getDocument().context.lookup(this.dictGet(dict, '/RM')) as any;
    if (rmDict?.entries) {
      const rm = this.parseRenderMode(rmDict);
      if (rm) out.renderMode = rm;
    }
    return out;
  }

  private parseDefaultView(dv: any): any {
    if (!dv) return undefined;
    // /DV can be: a view dict, an integer index, an IN-string, or F/L/N/P/D name
    if (typeof (dv as any).asNumber === 'function') {
      return (dv as any).asNumber();
    }
    if (typeof dv === 'number') return dv;
    const name = this.toName(dv);
    if (name === 'F' || name === 'L' || name === 'N' || name === 'P' || name === 'D') {
      return name;
    }
    const text = this.toText(dv);
    if (text) return text;
    // view dict reference
    return dv;
  }

  private parseResourceNameTree(tree: any): Three3DStreamResource[] {
    if (!tree) return [];
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const resources: Three3DStreamResource[] = [];
    this.walkNameTree(tree, (name, value) => {
      resources.push({ name, ref: value });
    });
    return resources;
  }

  private parseAnimationStyle(dict: any): Three3DAnimationStyle | null {
    if (!dict?.entries) return null;
    const subtype = this.toName(this.dictGet(dict, '/Subtype'));
    if (subtype !== 'None' && subtype !== 'Linear' && subtype !== 'Oscillating') return null;
    const out: Three3DAnimationStyle = { subtype: subtype as Three3DAnimationStyle['subtype'] };
    const pc = this.toNum(this.dictGet(dict, '/PC'));
    if (pc !== null) out.playCount = pc;
    const tm = this.toNum(this.dictGet(dict, '/TM'));
    if (tm !== null) out.timeMultiplier = tm;
    return out;
  }

  private parse3DRefArray(arr: any): Three3DRef[] {
    if (!arr || !(arr as any).array) return [];
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const refs: Three3DRef[] = [];
    for (const entry of (arr as any).array) {
      const dict = lookup(entry);
      if (!dict?.entries) continue;
      const type = this.toName(this.dictGet(dict, '/Type'));
      if (type !== '3DRef') continue;
      const stream3dd = this.dictGet(dict, '/3DD');
      if (!stream3dd) continue;
      refs.push({ type: '3DRef', streamRef: stream3dd });
    }
    return refs;
  }

  /**
   * Parse 3D nodes (§13.6.4.7) from a node array or a single node dict.
   * Nodes may appear as the value of the /C (children) key on the 3D stream
   * or on view /NA node-state entries.
   */
  parseNodes(nodeArray: any): Three3DNode[] {
    if (!nodeArray) return [];
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    if (nodeArray && (nodeArray as any).array) {
      const out: Three3DNode[] = [];
      for (const entry of (nodeArray as any).array) {
        const dict = lookup(entry);
        if (dict?.entries) {
          const node = this.parse3DNode(dict);
          if (node) out.push(node);
        }
      }
      return out;
    }
    if (nodeArray?.entries) {
      const node = this.parse3DNode(nodeArray);
      return node ? [node] : [];
    }
    return [];
  }

  private parse3DNode(dict: any): Three3DNode | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: Three3DNode = {};
    const n = this.toText(this.dictGet(dict, '/N'));
    if (n) out.name = n;
    const o = this.toNum(this.dictGet(dict, '/O'));
    if (o !== null) out.opacity = o;
    const v = this.toBool(this.dictGet(dict, '/V'));
    if (v !== null) out.visible = v;
    const mat = this.toNumArray(lookup(this.dictGet(dict, '/M')), 12);
    if (mat) out.matrix = mat;
    const inst = this.dictGet(dict, '/Instance');
    if (inst) out.instanceRef = inst;
    const data = this.dictGet(dict, '/Data');
    if (data) out.data = data;
    const rmDict = lookup(this.dictGet(dict, '/RM'));
    if (rmDict?.entries) {
      const rm = this.parseRenderMode(rmDict);
      if (rm) out.renderMode = rm;
    }
    const children = lookup(this.dictGet(dict, '/Children'));
    if (children && (children as any).array) {
      const childNodes: Three3DNode[] = [];
      for (const entry of (children as any).array) {
        const childDict = lookup(entry);
        if (childDict?.entries) {
          const child = this.parse3DNode(childDict);
          if (child) childNodes.push(child);
        }
      }
      if (childNodes.length) out.children = childNodes;
    }
    return out;
  }

  /**
   * Parse 3D markup external data (§13.6.6) from an ExData dict.
   * Type=ExData, Subtype=Markup3D.
   */
  parseMarkupExData(exDataDict: any): Three3DMarkupExData | null {
    if (!exDataDict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const type = this.toName(this.dictGet(exDataDict, '/Type'));
    const subtype = this.toName(this.dictGet(exDataDict, '/Subtype'));
    if (type !== 'ExData' || subtype !== 'Markup3D') return null;
    const annot = this.dictGet(exDataDict, '/3DA');
    if (!annot) return null;
    const out: Three3DMarkupExData = {
      type: 'ExData',
      subtype: 'Markup3D',
      annotation: annot,
    };
    const viewRef = this.dictGet(exDataDict, '/3DV');
    if (viewRef) out.viewRef = viewRef;
    const md5Raw = this.dictGet(exDataDict, '/MD5');
    if (md5Raw) {
      const md5Str = String(md5Raw).replace(/^<(.*)>$/, '$1').trim();
      if (md5Str.length === 32) out.md5 = md5Str;
    }
    return out;
  }

  /**
   * Project a 3D world point into annotation rectangle coordinates (§8.3.2.4).
   * Uses the camera-to-world matrix from the view to transform world coordinates
   * into screen space, then maps to the annotation rectangle.
   * Returns { x, y } in annotation-relative PDF coordinates, or null if
   * the projection fails (e.g. behind the camera or degenerate matrix).
   */
  project3DToAnnotation(
    worldPoint: [number, number, number],
    annotationRect: { x: number; y: number; width: number; height: number },
    view?: Three3DView,
  ): { x: number; y: number } | null {
    if (!view?.cameraToWorld || view.cameraToWorld.length !== 12) return null;

    const c2w = view.cameraToWorld;
    // camera-to-world is a 12-element row-major 3x4 affine matrix:
    // [m00 m01 m02 tx; m10 m11 m12 ty; m20 m21 m22 tz]
    const m00 = c2w[0], m01 = c2w[1], m02 = c2w[2], tx = c2w[3];
    const m10 = c2w[4], m11 = c2w[5], m12 = c2w[6], ty = c2w[7];
    const m20 = c2w[8], m21 = c2w[9], m22 = c2w[10], tz = c2w[11];

    // Compute the camera position (translation column): camera is at (tx, ty, tz)
    // Forward direction = camera's -Z axis = (m02, m12, m22)
    const fwdX = m02, fwdY = m12, fwdZ = m22;
    // Right direction = camera's X axis = (m00, m10, m20)
    const rightX = m00, rightY = m10, rightZ = m20;
    // Up direction = camera's Y axis = (m01, m11, m21)
    const upX = m01, upY = m11, upZ = m21;

    // Vector from camera to world point
    const dx = worldPoint[0] - tx;
    const dy = worldPoint[1] - ty;
    const dz = worldPoint[2] - tz;

    // Project onto camera axes
    const depth = dx * fwdX + dy * fwdY + dz * fwdZ;
    if (depth <= 0) return null; // behind camera

    // Use orthographic or perspective projection based on view settings
    let screenX: number, screenY: number;
    if (view.orthographic && view.projection?.subtype === 'O') {
      // Orthographic: no perspective division
      screenX = dx * rightX + dy * rightY + dz * rightZ;
      screenY = dx * upX + dy * upY + dz * upZ;
    } else {
      // Perspective: per spec §13.6.4.2, x1 = x * n / z
      const nearClip = view.projection?.nearClip ?? 1;
      const scale = nearClip / depth;
      screenX = (dx * rightX + dy * rightY + dz * rightZ) * scale;
      screenY = (dx * upX + dy * upY + dz * upZ) * scale;
    }

    // Normalize to [-1, 1] range using the view box if available, else unit cube
    const boxW = 2;
    const boxH = 2;
    const normX = screenX / boxW + 0.5;
    const normY = screenY / boxH + 0.5;

    if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return null;

    return {
      x: annotationRect.x + normX * annotationRect.width,
      y: annotationRect.y + normY * annotationRect.height,
    };
  }

  // ---------- helpers ----------

  private getAnnotationDict(pageIndex: number, annotIndex: number): any | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return null; }
    const annots = lookup(page.node.get(PDFName.of('Annots')));
    if (!annots || !(annots as any).array) return null;
    const ref = (annots as any).array[annotIndex];
    if (!ref) return null;
    return lookup(ref);
  }

  private dictGet(dict: any, key: string): any {
    if (!dict?.entries) return undefined;
    return dict.entries().find((e: any[]) => e[0].toString() === key)?.[1];
  }

  private toName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private toText(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    if (typeof (o as any).value === 'function') return (o as any).value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }

  private toBool(o: any): boolean | null {
    if (o === null || o === undefined) return null;
    const s = String(o);
    if (s === 'true') return true;
    if (s === 'false') return false;
    return null;
  }

  private toNumArray(o: any, expectedLen?: number): number[] | null {
    if (!o || !(o as any).array) return null;
    const arr = (o as any).array.map((n: any) => this.toNum(n)).filter((n: number | null): n is number => n !== null);
    if (expectedLen !== undefined && arr.length !== expectedLen) return null;
    return arr;
  }

  private walkNameTree(tree: any, visit: (name: string, value: any) => void): void {
    if (!tree) return;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const resolved = lookup(tree);
    if (!resolved?.entries) return;
    const get = (k: string) => resolved.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const names = lookup(get('/Names'));
    if (names && (names as any).array) {
      for (let i = 0; i + 1 < (names as any).array.length; i += 2) {
        const key = this.toText((names as any).array[i]);
        const value = (names as any).array[i + 1];
        visit(key, value);
      }
    }
    const kids = lookup(get('/Kids'));
    if (kids && (kids as any).array) {
      for (const kid of (kids as any).array) this.walkNameTree(kid, visit);
    }
  }
}
