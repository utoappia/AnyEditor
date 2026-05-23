import { PDFDict, PDFName, type PDFRef } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Trigger events per ISO 32000-2:2020 §12.6.3 — the /AA additional-actions
 * dict on annotations, pages, form fields, and the catalog. Each key in
 * /AA is an event name (E/X/D/U/Fo/Bl/PO/PC/PV/PI for annotations,
 * O/C for pages, K/F/V/C for form fields, WC/WS/DS/WP/DP for the
 * catalog) whose value is an action dict (or chain).
 *
 * This module is purely a wiring layer over ActionManager — callers
 * build their action via ActionManager.build() (or buildChain) and pass
 * the resulting PDFRef plus the trigger they want to attach it to.
 *
 * Spec semantics (§12.6.3):
 *   - Annotation E (enter) — fires only when mouse button is up
 *   - Annotation X (exit)  — never without a preceding E
 *   - Annotation U (up)    — never without preceding E and D
 *   - /A entry takes precedence over /U for backward compatibility
 *   - Fo/Bl are widget-only (focus gain / lose-focus)
 *   - PO/PC fire when the annotation's page opens/closes
 *   - PV/PI fire when the annotation becomes visible/invisible
 *     (distinct from page open/close: scrolling between visible pages
 *     fires PV/PI without firing PO/PC)
 *   - Form-field K/F/V/C are NOT defined for button fields
 *   - Catalog AA actions are JavaScript actions ONLY
 */

export type AnnotationTriggerEvent =
  | 'E' | 'X' | 'D' | 'U' | 'Fo' | 'Bl' | 'PO' | 'PC' | 'PV' | 'PI';
export type PageTriggerEvent = 'O' | 'C';
export type FieldTriggerEvent = 'K' | 'F' | 'V' | 'C';
export type CatalogTriggerEvent = 'WC' | 'WS' | 'DS' | 'WP' | 'DP';

export class TriggerEventManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Attach an action to a trigger on an annotation's /AA dict
   * (§12.6.3 Table 197).
   */
  setAnnotationTrigger(annotation: any, event: AnnotationTriggerEvent, action: PDFRef): void {
    this.attach(annotation, event, action);
  }

  /**
   * Attach an action to a page-level trigger /AA /O or /AA /C
   * (§12.6.3 Table 198).
   */
  setPageTrigger(pageRef: any, event: PageTriggerEvent, action: PDFRef): void {
    const page: any = this.lookup(pageRef);
    if (!page) return;
    this.attach(page, event, action);
  }

  /**
   * Attach an action to a form-field trigger /AA (K/F/V/C).
   * §12.6.3 Table 199. The spec NOTE explicitly forbids these on button
   * fields — caller is responsible for the field type check.
   */
  setFieldTrigger(field: any, event: FieldTriggerEvent, action: PDFRef): void {
    const f: any = this.lookup(field);
    if (!f) return;
    this.attach(f, event, action);
  }

  /**
   * Attach a JavaScript action to the catalog /AA dict (WC/WS/DS/WP/DP).
   * Per §12.6.3 Table 200 catalog AA values must be JavaScript actions
   * ONLY — caller is responsible for ensuring the supplied action ref
   * resolves to /S /JavaScript.
   */
  setCatalogTrigger(event: CatalogTriggerEvent, action: PDFRef): void {
    const doc = this.model.getDocument();
    this.attach(doc.catalog, event, action);
  }

  /**
   * Read all trigger events on an /AA-bearing dict. Returns a map of
   * event name → action ref (or array of refs when /Next fans out to
   * multiple terminals).
   */
  read(target: any): Record<string, any> {
    const t: any = this.lookup(target);
    if (!t?.entries) return {};
    const aa = this.lookup(t.entries().find((e: any[]) => e[0].toString() === '/AA')?.[1]);
    if (!aa?.entries) return {};
    const out: Record<string, any> = {};
    for (const [k, v] of aa.entries()) {
      out[String(k).replace(/^\//, '')] = v;
    }
    return out;
  }

  // ---------- private ----------

  private attach(target: any, event: string, action: PDFRef): void {
    if (!target?.set) return;
    const ctx = this.model.getDocument().context;
    let aa: any = target.entries
      ? this.lookup(target.entries().find((e: any[]) => e[0].toString() === '/AA')?.[1])
      : null;
    if (!aa?.entries || typeof aa.set !== 'function') {
      aa = PDFDict.fromMapWithContext(new Map(), ctx);
      target.set(PDFName.of('AA'), aa);
    }
    aa.set(PDFName.of(event), action);
  }

  private lookup(o: any): any {
    if (!o) return o;
    try {
      return this.model.getDocument().context.lookup(o);
    } catch {
      return o;
    }
  }
}
