import {
  PDFArray, PDFDict, PDFName, PDFString, type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Page-piece dictionaries per ISO 32000-2:2020 §14.5. /PieceInfo is a
 * dictionary that lets data producers attach private application-specific
 * data to a catalog, page, or form XObject. Each key in the dict is a
 * registered second-class name (per Annex E) and the value is an
 * application-data dict with /LastModified date and /Private payload.
 *
 * Used by Adobe-Acrobat-style "compound type" producers (e.g. layered
 * Photoshop output preserved alongside the rasterised page) and the
 * Web Capture content-set framework.
 *
 * Per §14.5 a stale comparison: a producer's data is current when its
 * /LastModified is equal (not less than or greater than) the page's
 * /LastModified. Inequality of any direction signals stale data.
 */

export interface ApplicationData {
  /** /LastModified — required date string (PDF date format `D:YYYY...`). */
  lastModified: string;
  /** /Private — any-type payload; stored verbatim. */
  private?: any;
}

export type PageInfo = Record<string, ApplicationData>;

export class PagePieceManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read /PieceInfo from a target dict (catalog / page / form XObject). */
  read(target: any): PageInfo | null {
    const t = this.lookup(target);
    if (!t?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const pi = lookup(get(t, '/PieceInfo'));
    if (!pi?.entries) return null;
    const out: PageInfo = {};
    for (const [k, v] of pi.entries()) {
      const producer = String(k).replace(/^\//, '');
      const ad = lookup(v);
      if (!ad?.entries) continue;
      const lm = get(ad, '/LastModified');
      if (!lm) continue;
      const data: ApplicationData = {
        lastModified: typeof (lm as any).decodeText === 'function' ? (lm as any).decodeText() : String(lm).replace(/^\((.*)\)$/, '$1'),
      };
      const priv = get(ad, '/Private');
      if (priv !== undefined) data.private = priv;
      out[producer] = data;
    }
    return out;
  }

  /**
   * Write /PieceInfo on the target dict. Pass null to remove. Each key
   * in `info` becomes a producer entry with its application-data dict.
   */
  write(target: any, info: PageInfo | null): void {
    const t = this.lookup(target);
    if (!t?.set) return;
    if (info === null || Object.keys(info).length === 0) {
      t.delete?.(PDFName.of('PieceInfo'));
      return;
    }
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    for (const [producer, data] of Object.entries(info)) {
      const dm = new Map<any, any>();
      dm.set(PDFName.of('LastModified'), PDFString.of(data.lastModified));
      if (data.private !== undefined) dm.set(PDFName.of('Private'), data.private);
      m.set(PDFName.of(producer), PDFDict.fromMapWithContext(dm, ctx));
    }
    t.set(PDFName.of('PieceInfo'), PDFDict.fromMapWithContext(m, ctx));
  }

  /** Convenience: write to the document catalog. */
  writeCatalog(info: PageInfo | null): void {
    this.write(this.model.getDocument().catalog, info);
  }

  /** Convenience: write to a specific page node. */
  writePage(pageIndex: number, info: PageInfo | null): void {
    const doc = this.model.getDocument();
    try {
      const page = doc.getPage(pageIndex);
      this.write(page.node, info);
    } catch { /* page out of range */ }
  }

  /**
   * Compare a producer's /LastModified to the target's /LastModified to
   * detect staleness per §14.5. Returns:
   *   - 'current' when the producer's date equals the target's
   *   - 'stale' when they differ
   *   - 'unknown' when either date is missing
   */
  isStale(target: any, producer: string): 'current' | 'stale' | 'unknown' {
    const t = this.lookup(target);
    if (!t?.entries) return 'unknown';
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const targetLm = get(t, '/LastModified');
    const info = this.read(t);
    const producerLm = info?.[producer]?.lastModified;
    if (!targetLm || !producerLm) return 'unknown';
    return String(targetLm).replace(/[()]/g, '') === producerLm ? 'current' : 'stale';
  }

  // ---------- private ----------

  private lookup(o: any): any {
    if (!o) return o;
    try { return this.model.getDocument().context.lookup(o); } catch { return o; }
  }
}
