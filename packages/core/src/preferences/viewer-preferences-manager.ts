import { PDFName, PDFBool, PDFNumber, PDFString, PDFDict, PDFArray } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Viewer preferences dictionary per ISO 32000-2 §12.2 Table 157. Controls how
 * a PDF processor displays the document — toolbar visibility, page layout
 * fit, default print scaling, etc. Read + write of the most commonly-used
 * keys; less-used keys (PrintArea/ClipArea/etc.) pass through untouched on
 * write so we don't drop information from the source document.
 */
export interface ViewerPreferences {
  /** Hide UI toolbar */
  hideToolbar?: boolean;
  /** Hide UI menubar */
  hideMenubar?: boolean;
  /** Hide window UI elements (scrollbars, navigation panel) */
  hideWindowUI?: boolean;
  /** Resize window to fit first page on open */
  fitWindow?: boolean;
  /** Center the document window on screen */
  centerWindow?: boolean;
  /** Show document title from /Info /Title or /Metadata as window title */
  displayDocTitle?: boolean;
  /** Behaviour when entering full-screen mode: UseNone | UseOutlines | UseThumbs | UseOC */
  nonFullScreenPageMode?: 'UseNone' | 'UseOutlines' | 'UseThumbs' | 'UseOC';
  /** Predominant reading order: L2R (left-to-right) | R2L (right-to-left) */
  direction?: 'L2R' | 'R2L';
  /** Default print page-scaling: None | AppDefault */
  printScaling?: 'None' | 'AppDefault';
  /** Default duplex mode: Simplex | DuplexFlipShortEdge | DuplexFlipLongEdge */
  duplex?: 'Simplex' | 'DuplexFlipShortEdge' | 'DuplexFlipLongEdge';
  /** Default page size from media box (true) vs print dialog default (false) */
  pickTrayByPDFSize?: boolean;
  /** Page numbers to print by default; array of integer ranges [from, to] */
  printPageRange?: Array<[number, number]>;
  /** Number of copies to print by default */
  numCopies?: number;
  /**
   * /ViewArea — page-boundary name to use when displaying (deprecated PDF 2.0).
   * Values: MediaBox, CropBox, BleedBox, TrimBox, ArtBox.
   */
  viewArea?: 'MediaBox' | 'CropBox' | 'BleedBox' | 'TrimBox' | 'ArtBox';
  /** /ViewClip — page boundary used to clip displayed content (deprecated PDF 2.0). */
  viewClip?: 'MediaBox' | 'CropBox' | 'BleedBox' | 'TrimBox' | 'ArtBox';
  /** /PrintArea — page boundary for printing (deprecated PDF 2.0). */
  printArea?: 'MediaBox' | 'CropBox' | 'BleedBox' | 'TrimBox' | 'ArtBox';
  /** /PrintClip — page boundary used to clip printed content (deprecated PDF 2.0). */
  printClip?: 'MediaBox' | 'CropBox' | 'BleedBox' | 'TrimBox' | 'ArtBox';
  /**
   * /Enforce — array of viewer-preference key names whose values the
   * processor MUST honour rather than allowing user override (PDF 2.0).
   */
  enforce?: string[];
}

export class ViewerPreferencesManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read /ViewerPreferences from the catalog. Returns null if absent. */
  get(): ViewerPreferences | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const vp = lookup(get(doc.catalog, '/ViewerPreferences'));
    if (!vp?.entries) return null;

    const bool = (v: any): boolean | undefined => {
      if (v === undefined || v === null) return undefined;
      const s = String(v);
      if (s === 'true') return true;
      if (s === 'false') return false;
      return undefined;
    };
    const num = (v: any): number | undefined => {
      if (v === undefined || v === null) return undefined;
      if (typeof v.asNumber === 'function') return v.asNumber();
      const n = Number(String(v));
      return Number.isFinite(n) ? n : undefined;
    };
    const name = (v: any): string | undefined =>
      v ? String(v).replace(/^\//, '') : undefined;

    const out: ViewerPreferences = {};
    out.hideToolbar = bool(get(vp, '/HideToolbar'));
    out.hideMenubar = bool(get(vp, '/HideMenubar'));
    out.hideWindowUI = bool(get(vp, '/HideWindowUI'));
    out.fitWindow = bool(get(vp, '/FitWindow'));
    out.centerWindow = bool(get(vp, '/CenterWindow'));
    out.displayDocTitle = bool(get(vp, '/DisplayDocTitle'));
    const nfsm = name(get(vp, '/NonFullScreenPageMode'));
    if (nfsm === 'UseNone' || nfsm === 'UseOutlines' || nfsm === 'UseThumbs' || nfsm === 'UseOC') {
      out.nonFullScreenPageMode = nfsm;
    }
    const dir = name(get(vp, '/Direction'));
    if (dir === 'L2R' || dir === 'R2L') out.direction = dir;
    const ps = name(get(vp, '/PrintScaling'));
    if (ps === 'None' || ps === 'AppDefault') out.printScaling = ps;
    const dup = name(get(vp, '/Duplex'));
    if (dup === 'Simplex' || dup === 'DuplexFlipShortEdge' || dup === 'DuplexFlipLongEdge') {
      out.duplex = dup;
    }
    out.pickTrayByPDFSize = bool(get(vp, '/PickTrayByPDFSize'));
    out.numCopies = num(get(vp, '/NumCopies'));

    // /PrintPageRange is an array of integer pairs [from1, to1, from2, to2, ...]
    const prRaw = lookup(get(vp, '/PrintPageRange'));
    if (prRaw && Array.isArray((prRaw as any).array)) {
      const flat = (prRaw as any).array.map(num).filter((n: number | undefined) => typeof n === 'number') as number[];
      const ranges: Array<[number, number]> = [];
      for (let i = 0; i + 1 < flat.length; i += 2) {
        ranges.push([flat[i], flat[i + 1]]);
      }
      if (ranges.length) out.printPageRange = ranges;
    }

    const boxName = (n: any): ViewerPreferences['viewArea'] => {
      const s = name(n);
      return (s === 'MediaBox' || s === 'CropBox' || s === 'BleedBox' || s === 'TrimBox' || s === 'ArtBox') ? s : undefined;
    };
    out.viewArea = boxName(get(vp, '/ViewArea'));
    out.viewClip = boxName(get(vp, '/ViewClip'));
    out.printArea = boxName(get(vp, '/PrintArea'));
    out.printClip = boxName(get(vp, '/PrintClip'));

    const enforceArr = lookup(get(vp, '/Enforce'));
    if (enforceArr && (enforceArr as any).array) {
      out.enforce = (enforceArr as any).array.map((x: any) => String(x).replace(/^\//, ''));
    }

    // Strip undefined keys for clean output
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as ViewerPreferences;
  }

  /**
   * Replace /ViewerPreferences with the given values. Keys not provided are
   * dropped from the dictionary. To preserve other keys, read first, merge,
   * then write.
   */
  set(prefs: ViewerPreferences): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const m = new Map<any, any>();
    if (prefs.hideToolbar !== undefined) m.set(PDFName.of('HideToolbar'), prefs.hideToolbar ? PDFBool.True : PDFBool.False);
    if (prefs.hideMenubar !== undefined) m.set(PDFName.of('HideMenubar'), prefs.hideMenubar ? PDFBool.True : PDFBool.False);
    if (prefs.hideWindowUI !== undefined) m.set(PDFName.of('HideWindowUI'), prefs.hideWindowUI ? PDFBool.True : PDFBool.False);
    if (prefs.fitWindow !== undefined) m.set(PDFName.of('FitWindow'), prefs.fitWindow ? PDFBool.True : PDFBool.False);
    if (prefs.centerWindow !== undefined) m.set(PDFName.of('CenterWindow'), prefs.centerWindow ? PDFBool.True : PDFBool.False);
    if (prefs.displayDocTitle !== undefined) m.set(PDFName.of('DisplayDocTitle'), prefs.displayDocTitle ? PDFBool.True : PDFBool.False);
    if (prefs.nonFullScreenPageMode) m.set(PDFName.of('NonFullScreenPageMode'), PDFName.of(prefs.nonFullScreenPageMode));
    if (prefs.direction) m.set(PDFName.of('Direction'), PDFName.of(prefs.direction));
    if (prefs.printScaling) m.set(PDFName.of('PrintScaling'), PDFName.of(prefs.printScaling));
    if (prefs.duplex) m.set(PDFName.of('Duplex'), PDFName.of(prefs.duplex));
    if (prefs.pickTrayByPDFSize !== undefined) m.set(PDFName.of('PickTrayByPDFSize'), prefs.pickTrayByPDFSize ? PDFBool.True : PDFBool.False);
    if (prefs.numCopies !== undefined) m.set(PDFName.of('NumCopies'), PDFNumber.of(prefs.numCopies));
    if (prefs.printPageRange?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const [from, to] of prefs.printPageRange) {
        arr.push(PDFNumber.of(from));
        arr.push(PDFNumber.of(to));
      }
      m.set(PDFName.of('PrintPageRange'), arr);
    }
    if (prefs.viewArea) m.set(PDFName.of('ViewArea'), PDFName.of(prefs.viewArea));
    if (prefs.viewClip) m.set(PDFName.of('ViewClip'), PDFName.of(prefs.viewClip));
    if (prefs.printArea) m.set(PDFName.of('PrintArea'), PDFName.of(prefs.printArea));
    if (prefs.printClip) m.set(PDFName.of('PrintClip'), PDFName.of(prefs.printClip));
    if (prefs.enforce?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const n of prefs.enforce) arr.push(PDFName.of(n));
      m.set(PDFName.of('Enforce'), arr);
    }
    doc.catalog.set(PDFName.of('ViewerPreferences'), PDFDict.fromMapWithContext(m, ctx));
  }
}
