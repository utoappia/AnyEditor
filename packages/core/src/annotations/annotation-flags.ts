import { PDFName, PDFNumber } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Annotation flag bits per ISO 32000-2:2020 §12.5.3 Table 167. The
 * annotation /F entry is a 32-bit integer; each bit controls one
 * rendering / interaction aspect. Bit indices are 1-based per the spec
 * (bit 1 is the LSB).
 */
export const ANNOTATION_FLAGS = {
  /** Bit 1 — annotation is invisible. Reserved for non-standard subtypes. */
  Invisible: 1 << 0,
  /** Bit 2 — never render or interact. */
  Hidden: 1 << 1,
  /** Bit 3 — render when the page is printed. Most authoring sets this on. */
  Print: 1 << 2,
  /** Bit 4 — fixed size regardless of magnification (pivots from upper-left). */
  NoZoom: 1 << 3,
  /** Bit 5 — fixed orientation despite page rotation. */
  NoRotate: 1 << 4,
  /** Bit 6 — hidden from screen but may still print. */
  NoView: 1 << 5,
  /** Bit 7 — no user interaction. Ignored for widget annotations. */
  ReadOnly: 1 << 6,
  /** Bit 8 — content can change but not position/size. */
  Locked: 1 << 7,
  /** Bit 9 — invert NoView on hover or selection (PDF 1.5+). */
  ToggleNoView: 1 << 8,
  /** Bit 10 — contents not modifiable (PDF 1.7+). */
  LockedContents: 1 << 9,
} as const;

export type AnnotationFlagName = keyof typeof ANNOTATION_FLAGS;

/**
 * Read+write the /F flag word on an annotation dict.
 */
export class AnnotationFlagsAccessor {
  constructor(private model: PDFDocumentModel) {}

  /** Read the raw /F integer from an annotation dict. Returns 0 when absent. */
  readRaw(annotation: any): number {
    const a = this.lookup(annotation);
    if (!a?.entries) return 0;
    const f = a.entries().find((e: any[]) => e[0].toString() === '/F')?.[1];
    if (!f) return 0;
    const n = typeof f.asNumber === 'function' ? f.asNumber() : Number(String(f));
    return Number.isFinite(n) ? n : 0;
  }

  /** True if a specific named flag is set. */
  has(annotation: any, flag: AnnotationFlagName): boolean {
    return (this.readRaw(annotation) & ANNOTATION_FLAGS[flag]) !== 0;
  }

  /**
   * Read the /F flag word as an array of named flags. Useful for UI
   * inspection.
   */
  read(annotation: any): AnnotationFlagName[] {
    const raw = this.readRaw(annotation);
    const out: AnnotationFlagName[] = [];
    for (const [name, bit] of Object.entries(ANNOTATION_FLAGS)) {
      if ((raw & bit) !== 0) out.push(name as AnnotationFlagName);
    }
    return out;
  }

  /** Write /F from an array of named flags (replaces any existing). */
  setFlags(annotation: any, flags: AnnotationFlagName[]): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    let v = 0;
    for (const f of flags) v |= ANNOTATION_FLAGS[f];
    a.set(PDFName.of('F'), PDFNumber.of(v));
  }

  /** Set or clear a single named flag without touching the others. */
  toggle(annotation: any, flag: AnnotationFlagName, on: boolean): void {
    const a = this.lookup(annotation);
    if (!a?.set) return;
    let v = this.readRaw(annotation);
    if (on) v |= ANNOTATION_FLAGS[flag];
    else v &= ~ANNOTATION_FLAGS[flag];
    a.set(PDFName.of('F'), PDFNumber.of(v));
  }

  private lookup(o: any): any {
    if (!o) return o;
    try { return this.model.getDocument().context.lookup(o); } catch { return o; }
  }
}
