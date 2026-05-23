import { PDFDocument, degrees, PDFName, PDFNumber, PDFDict, PDFBool, PDFArray } from 'pdf-lib';
import { PDFDocumentModel } from '../parser/document-model';
import type { PDFPageInfo } from '../types';

/** AlternatePresentation entry (§13.5, deprecated in PDF 2.0). */
export interface AlternatePresentation {
  name: string;
  type: 'SlideShow';
  subtype: 'Embedded';
  resources: any;
  startResource: string;
}

export type ProcSetName = 'PDF' | 'Text' | 'ImageB' | 'ImageC' | 'ImageI';

export interface ProcSetValidation {
  present: ProcSetName[];
  missing: ProcSetName[];
  deprecated: boolean;
}

export type TransitionStyle =
  | 'Split' | 'Blinds' | 'Box' | 'Wipe' | 'Dissolve' | 'Glitter'
  | 'R' | 'Fly' | 'Push' | 'Cover' | 'Uncover' | 'Fade';

export interface PageTransition {
  /** Display duration in seconds (D) */
  duration?: number;
  /** Transition style (S) */
  style: TransitionStyle;
  /** Effect-specific dimension Dm: 'H' or 'V' */
  dimension?: 'H' | 'V';
  /** Effect-specific motion M: 'I' (inward) or 'O' (outward) */
  motion?: 'I' | 'O';
  /** Direction Di: angle in degrees, or 'None' */
  direction?: number;
  /** Speed scale SS (default 1.0) */
  speedScale?: number;
  /** Transparent flag B */
  transparent?: boolean;
}

export class PageManager {
  constructor(private model: PDFDocumentModel) {}

  getPageCount(): number {
    return this.model.getDocument().getPageCount();
  }

  getPageInfo(index: number): PDFPageInfo {
    return this.model.getPageInfo(index);
  }

  getPageTransition(index: number): PageTransition | null {
    const page = this.model.getDocument().getPage(index);
    const transRef = page.node.get(PDFName.of('Trans'));
    if (!transRef) return null;
    const ctx = this.model.getDocument().context;
    let dict: any = transRef;
    try { dict = ctx.lookup(transRef); } catch {}
    if (!dict?.entries) return null;
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const num = (v: any): number | undefined => {
      if (!v) return undefined;
      if (typeof v.asNumber === 'function') return v.asNumber();
      const n = Number(String(v));
      return Number.isFinite(n) ? n : undefined;
    };
    const name = (v: any): string | undefined => v ? String(v).replace(/^\//, '') : undefined;
    const style = name(get('/S')) as TransitionStyle | undefined;
    if (!style) return null;
    return {
      duration: num(get('/D')),
      style,
      dimension: name(get('/Dm')) as 'H' | 'V' | undefined,
      motion: name(get('/M')) as 'I' | 'O' | undefined,
      direction: num(get('/Di')),
      speedScale: num(get('/SS')),
      transparent: String(get('/B')) === 'true',
    };
  }

  setPageTransition(index: number, t: PageTransition | null): void {
    const page = this.model.getDocument().getPage(index);
    if (!t) {
      page.node.delete(PDFName.of('Trans'));
      return;
    }
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Trans'));
    m.set(PDFName.of('S'), PDFName.of(t.style));
    if (t.duration !== undefined) m.set(PDFName.of('D'), PDFNumber.of(t.duration));
    if (t.dimension) m.set(PDFName.of('Dm'), PDFName.of(t.dimension));
    if (t.motion) m.set(PDFName.of('M'), PDFName.of(t.motion));
    if (t.direction !== undefined) m.set(PDFName.of('Di'), PDFNumber.of(t.direction));
    if (t.speedScale !== undefined) m.set(PDFName.of('SS'), PDFNumber.of(t.speedScale));
    if (typeof t.transparent === 'boolean') m.set(PDFName.of('B'), t.transparent ? PDFBool.True : PDFBool.False);
    page.node.set(PDFName.of('Trans'), PDFDict.fromMapWithContext(m, ctx));
  }

  rotatePage(index: number, angle: 0 | 90 | 180 | 270): void {
    const page = this.model.getDocument().getPage(index);
    page.setRotation(degrees(angle));
  }

  rotatePageBy(index: number, delta: 90 | -90 | 180): void {
    const page = this.model.getDocument().getPage(index);
    const current = page.getRotation().angle;
    const newAngle = ((current + delta) % 360 + 360) % 360;
    page.setRotation(degrees(newAngle as 0 | 90 | 180 | 270));
  }

  removePage(index: number): void {
    this.model.getDocument().removePage(index);
  }

  /**
   * Read a page-boundary box per §14.11.2. Returns the rect as
   * [llx, lly, urx, ury] or null when the box is absent. /MediaBox
   * is always present (it falls back through the page tree); the
   * others (Bleed/Trim/Art/Crop) default to /MediaBox per spec when
   * absent — this method returns null in that case so callers can
   * distinguish authored vs inherited boxes.
   */
  getPageBox(index: number, box: 'MediaBox' | 'CropBox' | 'BleedBox' | 'TrimBox' | 'ArtBox'): number[] | null {
    const page = this.model.getDocument().getPage(index);
    const entry = page.node.get(PDFName.of(box));
    if (!entry) return null;
    const arr: any = entry;
    if (!arr?.array) return null;
    return arr.array.map((x: any) => {
      const n = typeof x.asNumber === 'function' ? x.asNumber() : Number(String(x));
      return Number.isFinite(n) ? n : 0;
    });
  }

  /**
   * Set a page-boundary box per §14.11.2. Pass null to remove. Boxes
   * other than MediaBox are optional and default to MediaBox when
   * absent (or to the parent's value via inheritance for MediaBox/CropBox).
   */
  setPageBox(index: number, box: 'MediaBox' | 'CropBox' | 'BleedBox' | 'TrimBox' | 'ArtBox', rect: [number, number, number, number] | null): void {
    const page = this.model.getDocument().getPage(index);
    if (rect === null) {
      page.node.delete(PDFName.of(box));
      return;
    }
    const ctx = this.model.getDocument().context;
    page.node.set(PDFName.of(box), (ctx as any).obj(rect));
  }

  /**
   * Read /UserUnit — the page-coordinate-system scale multiplier.
   * Default 1.0 (one unit = 1/72 inch). Spec §7.7.3.3.
   */
  getUserUnit(index: number): number {
    const page = this.model.getDocument().getPage(index);
    const entry = page.node.get(PDFName.of('UserUnit'));
    if (!entry) return 1;
    const n = typeof (entry as any).asNumber === 'function' ? (entry as any).asNumber() : Number(String(entry));
    return Number.isFinite(n) ? n : 1;
  }

  /** Set /UserUnit. Pass null or 1 to remove (default). */
  setUserUnit(index: number, unit: number | null): void {
    const page = this.model.getDocument().getPage(index);
    if (unit === null || unit === 1) {
      page.node.delete(PDFName.of('UserUnit'));
      return;
    }
    page.node.set(PDFName.of('UserUnit'), PDFNumber.of(unit));
  }

  /**
   * Read /Tabs — annotation/field tab-order name. Values per §7.7.3.3:
   * R (row order), C (column order), S (structure order), A (annot
   * array order, PDF 2.0), W (widget order, PDF 2.0).
   */
  getTabsOrder(index: number): 'R' | 'C' | 'S' | 'A' | 'W' | null {
    const page = this.model.getDocument().getPage(index);
    const entry = page.node.get(PDFName.of('Tabs'));
    if (!entry) return null;
    const s = String(entry).replace(/^\//, '');
    return (s === 'R' || s === 'C' || s === 'S' || s === 'A' || s === 'W') ? s : null;
  }

  /** Set /Tabs name. Pass null to remove. */
  setTabsOrder(index: number, order: 'R' | 'C' | 'S' | 'A' | 'W' | null): void {
    const page = this.model.getDocument().getPage(index);
    if (order === null) {
      page.node.delete(PDFName.of('Tabs'));
      return;
    }
    page.node.set(PDFName.of('Tabs'), PDFName.of(order));
  }

  async addBlankPage(
    width: number = 612,
    height: number = 792,
    insertAt?: number,
  ): Promise<void> {
    const doc = this.model.getDocument();
    if (insertAt !== undefined) {
      doc.insertPage(insertAt, [width, height]);
    } else {
      doc.addPage([width, height]);
    }
  }

  movePage(fromIndex: number, toIndex: number): void {
    const doc = this.model.getDocument();
    const page = doc.getPage(fromIndex);
    doc.removePage(fromIndex);
    const adjustedTo = fromIndex < toIndex ? toIndex - 1 : toIndex;
    doc.insertPage(adjustedTo, page);
  }

  async copyPagesFrom(
    sourceBytes: Uint8Array,
    pageIndices: number[],
    insertAt?: number,
  ): Promise<void> {
    const doc = this.model.getDocument();
    const sourceDoc = await PDFDocument.load(sourceBytes);
    const copiedPages = await doc.copyPages(sourceDoc, pageIndices);

    for (let i = 0; i < copiedPages.length; i++) {
      const target = insertAt !== undefined ? insertAt + i : undefined;
      if (target !== undefined) {
        doc.insertPage(target, copiedPages[i]);
      } else {
        doc.addPage(copiedPages[i]);
      }
    }
  }

  /**
   * Stamp a text watermark on every (or selected) page. The watermark is drawn
   * to the page content stream using pdf-lib's drawText with a rotation and
   * lower opacity so it appears as a stamp behind regular content.
   */
  /**
   * Apply hard redaction to a list of regions on a page. Per ISO 32000-2 §12.5.6.23:
   *   1. The covered area is filled with the redaction colour (black by default)
   *      so the underlying content cannot be recovered visually.
   *   2. A /Subtype /Redact annotation is left behind so other processors know
   *      the redaction was applied (rather than mistaking it for a regular fill).
   * Note: true cryptographic content removal would require rewriting the page
   * content stream to exclude the covered glyphs/paths — pdf-lib doesn't expose
   * an easy API for that. The visual layer + /Redact marker is the standard
   * workflow for "applied" redactions.
   */
  async applyRedaction(
    pageIndex: number,
    regions: Array<{ x: number; y: number; width: number; height: number }>,
    options: { fillColor?: { r: number; g: number; b: number }; overlayText?: string } = {},
  ): Promise<void> {
    const doc = this.model.getDocument();
    const { rgb, PDFName, PDFArray, PDFDict, PDFNumber, PDFString } = await import('pdf-lib');
    const ctx = doc.context;
    const page = doc.getPage(pageIndex);
    const fill = options.fillColor ?? { r: 0, g: 0, b: 0 };

    for (const r of regions) {
      // Draw the redaction fill into the page content stream
      page.drawRectangle({
        x: r.x, y: r.y, width: r.width, height: r.height,
        color: rgb(fill.r, fill.g, fill.b),
        borderColor: rgb(fill.r, fill.g, fill.b),
        borderWidth: 0,
      });
      if (options.overlayText) {
        page.drawText(options.overlayText, {
          x: r.x + 4, y: r.y + r.height / 2 - 6, size: 10,
          color: rgb(1 - fill.r, 1 - fill.g, 1 - fill.b),
        });
      }

      // Append a /Subtype /Redact annotation
      const map = new Map<any, any>();
      map.set(PDFName.of('Type'), PDFName.of('Annot'));
      map.set(PDFName.of('Subtype'), PDFName.of('Redact'));
      const rectArr = PDFArray.withContext(ctx);
      [r.x, r.y, r.x + r.width, r.y + r.height].forEach((n) => rectArr.push(PDFNumber.of(n)));
      map.set(PDFName.of('Rect'), rectArr);
      // Mark it as already applied: the visible representation is now the page content
      map.set(PDFName.of('F'), PDFNumber.of(4)); // Print
      const ic = PDFArray.withContext(ctx);
      [fill.r, fill.g, fill.b].forEach((n) => ic.push(PDFNumber.of(n)));
      map.set(PDFName.of('IC'), ic);
      if (options.overlayText) map.set(PDFName.of('OverlayText'), PDFString.of(options.overlayText));
      const ref = ctx.register(PDFDict.fromMapWithContext(map, ctx));

      // Append to page /Annots
      let annots: any = page.node.get(PDFName.of('Annots'));
      try { annots = ctx.lookup(annots); } catch {}
      if (!annots || typeof annots.push !== 'function') {
        annots = PDFArray.withContext(ctx);
        page.node.set(PDFName.of('Annots'), annots);
      }
      annots.push(ref);
    }
  }

  async addWatermark(
    text: string,
    options: {
      pages?: number[];
      fontSize?: number;
      opacity?: number;
      rotateDegrees?: number;
      color?: { r: number; g: number; b: number };
    } = {},
  ): Promise<void> {
    const doc = this.model.getDocument();
    const { rgb, degrees, StandardFonts } = await import('pdf-lib');
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const fontSize = options.fontSize ?? 60;
    const opacity = options.opacity ?? 0.2;
    const rotateAngle = options.rotateDegrees ?? -45;
    const color = options.color ?? { r: 0.6, g: 0.6, b: 0.6 };
    const indices = options.pages ?? Array.from({ length: doc.getPageCount() }, (_, i) => i);
    for (const i of indices) {
      const page = doc.getPage(i);
      const { width, height } = page.getSize();
      const textWidth = font.widthOfTextAtSize(text, fontSize);
      page.drawText(text, {
        x: width / 2 - textWidth / 2,
        y: height / 2,
        size: fontSize,
        font,
        color: rgb(color.r, color.g, color.b),
        opacity,
        rotate: degrees(rotateAngle),
      });
    }
  }

  /**
   * Parse AlternatePresentations name tree from the document catalog (§13.5).
   * Deprecated in PDF 2.0 but readers must handle it for legacy files.
   * Each entry has: Type=SlideShow, Subtype=Embedded, Resources, StartResource.
   */
  getAlternatePresentations(): AlternatePresentation[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const treeRoot = lookup(doc.catalog.entries().find(([k]: any[]) => k.toString() === '/AlternatePresentations')?.[1]);
    if (!treeRoot) return [];
    const results: AlternatePresentation[] = [];
    this.walkNameTree(treeRoot, (name, value) => {
      const dict = lookup(value);
      if (!dict?.entries) return;
      const type = this.pToName(this.pDictGet(dict, '/Type'));
      const subtype = this.pToName(this.pDictGet(dict, '/Subtype'));
      if (type !== 'SlideShow' || subtype !== 'Embedded') return;
      const resources = this.pDictGet(dict, '/Resources');
      const startResource = this.pToText(this.pDictGet(dict, '/StartResource'));
      if (!startResource) return;
      results.push({ name, type: 'SlideShow', subtype: 'Embedded', resources, startResource });
    });
    return results;
  }

  /**
   * Parse a ProcSet array from a resource dict (§14.2, deprecated in PDF 2.0).
   * ProcSet is implicit in PDF 2.0 — all resource types are assumed available.
   * Valid names: PDF, Text, ImageB, ImageC, ImageI.
   */
  parseProcSet(resourceDict: any): ProcSetName[] {
    if (!resourceDict?.entries) return [];
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const procSetEntry = lookup(this.pDictGet(resourceDict, '/ProcSet'));
    if (!procSetEntry || !(procSetEntry as any).array) return [];
    const valid = new Set<ProcSetName>(['PDF', 'Text', 'ImageB', 'ImageC', 'ImageI']);
    const result: ProcSetName[] = [];
    for (const entry of (procSetEntry as any).array) {
      const name = this.pToName(entry);
      if (name && valid.has(name as ProcSetName)) {
        result.push(name as ProcSetName);
      }
    }
    return result;
  }

  /**
   * Validate that a ProcSet is complete for the resources used on a page.
   * If a resource type is used but its ProcSet entry is missing, it is
   * non-conforming. In PDF 2.0, ProcSet is deprecated (implicit), so
   * missing entries are not flagged as errors for PDF 2.0 documents.
   */
  validateProcSet(pageIndex: number): ProcSetValidation {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return { present: [], missing: [], deprecated: false }; }
    const resources = lookup(page.node.get(PDFName.of('Resources')));
    if (!resources?.entries) return { present: [], missing: [], deprecated: false };
    const present = this.parseProcSet(resources);
    const used: Set<ProcSetName> = new Set();
    used.add('PDF');
    const fontEntry = lookup(this.pDictGet(resources, '/Font'));
    if (fontEntry?.entries) used.add('Text');
    const xobjEntry = lookup(this.pDictGet(resources, '/XObject'));
    if (xobjEntry?.entries) {
      used.add('ImageB');
      used.add('ImageC');
      used.add('ImageI');
    }
    const missing: ProcSetName[] = [];
    for (const u of used) {
      if (!present.includes(u)) missing.push(u);
    }
    // Check if PDF 2.0 (ProcSet deprecated)
    const version = this.pToText(doc.catalog.entries().find(([k]: any[]) => k.toString() === '/Version')?.[1]);
    const deprecated = version === '2.0';
    return { present, missing, deprecated };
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
        const key = this.pToText((names as any).array[i]);
        const value = (names as any).array[i + 1];
        visit(key, value);
      }
    }
    const kids = lookup(get('/Kids'));
    if (kids && (kids as any).array) {
      for (const kid of (kids as any).array) this.walkNameTree(kid, visit);
    }
  }

  private pDictGet(dict: any, key: string): any {
    if (!dict?.entries) return undefined;
    return dict.entries().find((e: any[]) => e[0].toString() === key)?.[1];
  }

  private pToName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private pToText(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    if (typeof (o as any).value === 'function') return (o as any).value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  async extractPages(pageIndices: number[]): Promise<Uint8Array> {
    const doc = this.model.getDocument();
    const newDoc = await PDFDocument.create();
    const copiedPages = await newDoc.copyPages(doc, pageIndices);
    copiedPages.forEach((page) => newDoc.addPage(page));
    return newDoc.save();
  }
}

export { PageManager as PDFPageManager };
