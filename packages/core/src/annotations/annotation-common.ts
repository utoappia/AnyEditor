import { PDFArray, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Read+write the §12.5.2 Table 166 annotation common entries that aren't
 * exposed by AnnotationManager creation paths: /CA + /ca opacity, /BM
 * blend mode, /Lang, and /OC optional-content reference.
 *
 * Most callers will set these AFTER an annotation is created (typical
 * authoring flow). Each setter is independent — pass null to remove.
 */
export class AnnotationCommonAccessor {
  constructor(private model: PDFDocumentModel) {}

  /** /CA stroking opacity 0..1, default 1.0 (PDF 2.0). */
  setStrokingOpacity(annotation: any, value: number | null): void {
    this.setOrDelete(annotation, 'CA', value === null ? null : PDFNumber.of(value));
  }

  /** /ca non-stroking opacity 0..1, default 1.0 (PDF 2.0). */
  setNonStrokingOpacity(annotation: any, value: number | null): void {
    this.setOrDelete(annotation, 'ca', value === null ? null : PDFNumber.of(value));
  }

  /** /BM blend mode name, default Normal (PDF 2.0). */
  setBlendMode(annotation: any, mode: string | null): void {
    this.setOrDelete(annotation, 'BM', mode === null ? null : PDFName.of(mode));
  }

  /** /Lang annotation language (BCP 47, PDF 2.0). */
  setLang(annotation: any, lang: string | null): void {
    this.setOrDelete(annotation, 'Lang', lang === null ? null : PDFString.of(lang));
  }

  /** /OC optional-content reference (OCG / OCMD ref). */
  setOptionalContent(annotation: any, ref: any | null): void {
    this.setOrDelete(annotation, 'OC', ref);
  }

  /**
   * /Border array [hr vr w] or [hr vr w dashArray]. Default [0 0 1] when
   * absent. Pass null to remove (which means "use default").
   */
  setBorder(annotation: any, border: { hr: number; vr: number; w: number; dash?: number[] } | null): void {
    if (border === null) {
      this.setOrDelete(annotation, 'Border', null);
      return;
    }
    const ctx = this.model.getDocument().context;
    const arr = PDFArray.withContext(ctx);
    arr.push(PDFNumber.of(border.hr));
    arr.push(PDFNumber.of(border.vr));
    arr.push(PDFNumber.of(border.w));
    if (border.dash?.length) {
      const dashArr = PDFArray.withContext(ctx);
      for (const d of border.dash) dashArr.push(PDFNumber.of(d));
      arr.push(dashArr);
    }
    this.setOrDelete(annotation, 'Border', arr);
  }

  /** Read /CA, /ca, /BM, /Lang, /OC into a flat record. */
  read(annotation: any): {
    strokingOpacity?: number;
    nonStrokingOpacity?: number;
    blendMode?: string;
    lang?: string;
    optionalContent?: any;
  } {
    const a = this.lookup(annotation);
    if (!a?.entries) return {};
    const get = (k: string) => a.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const num = (v: any): number | undefined => {
      if (v === undefined || v === null) return undefined;
      const n = typeof v.asNumber === 'function' ? v.asNumber() : Number(String(v));
      return Number.isFinite(n) ? n : undefined;
    };
    const out: {
      strokingOpacity?: number;
      nonStrokingOpacity?: number;
      blendMode?: string;
      lang?: string;
      optionalContent?: any;
    } = {};
    const ca = num(get('/CA'));
    if (ca !== undefined) out.strokingOpacity = ca;
    const caa = num(get('/ca'));
    if (caa !== undefined) out.nonStrokingOpacity = caa;
    const bm = get('/BM');
    if (bm) out.blendMode = String(bm).replace(/^\//, '');
    const lang = get('/Lang');
    if (lang) {
      out.lang = typeof (lang as any).decodeText === 'function'
        ? (lang as any).decodeText()
        : String(lang).replace(/^\((.*)\)$/, '$1');
    }
    const oc = get('/OC');
    if (oc) out.optionalContent = oc;
    return out;
  }

  // ---------- private ----------

  private setOrDelete(annotation: any, key: string, value: any | null): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    if (value === null) {
      a.delete?.(PDFName.of(key));
      return;
    }
    a.set(PDFName.of(key), value);
  }

  private lookup(o: any): any {
    if (!o) return o;
    try { return this.model.getDocument().context.lookup(o); } catch { return o; }
  }
}
