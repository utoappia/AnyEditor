import { PDFDict, PDFName, PDFNumber, PDFString, PDFHexString } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Marked-content property-list helpers per ISO 32000-2:2020 §14.6.2.
 *
 * The PDF marked-content operators (MP/DP/BMC/BDC/EMC) live in content
 * streams and bracket sequences of graphics-object marks. The PROPERTY
 * LIST referenced from BDC / DP is a dict with semantic keys per
 * Table 352:
 *   /MCID — integer marked-content identifier (links to /StructTreeRoot
 *            /ParentTree slot)
 *   /Alt — alternate description (accessibility)
 *   /ActualText — replacement text (Unicode)
 *   /E — abbreviation expansion
 *   /Lang — natural-language code
 *   /AF — associated-files array (§14.13.5)
 *   /Type — Pagination / Layout / Page / Background (artifact subtype hint)
 *
 * Per §14.6.2 NOTE 2 indirect references are NOT permitted inside content
 * streams, so the property list dict shall be:
 *   - inline (direct dict in BDC operands), OR
 *   - named in the page's /Resources /Properties subdictionary and then
 *     referenced by name from BDC.
 *
 * This module emits the named-reference form: the caller builds a
 * property list and we register it in /Resources /Properties under a
 * generated name. The caller then issues `<name> BDC ... EMC` in their
 * own content-stream output.
 */

export interface MarkedContentProps {
  /** /MCID — integer marked-content identifier (§14.7.5.4). */
  mcid?: number;
  /** /Alt — alternate description for screen readers. */
  alt?: string;
  /** /ActualText — replacement text. */
  actualText?: string;
  /** /E — expansion (e.g. "Mister" for "Mr."). */
  expansion?: string;
  /** /Lang — BCP 47 language code. */
  lang?: string;
  /**
   * /Type — artifact category hint (§14.8.2.2). Common values:
   * Pagination / Layout / Page / Background. Lets a tagged PDF mark
   * background ornaments as artifacts so screen readers skip them.
   */
  artifactType?: 'Pagination' | 'Layout' | 'Page' | 'Background';
}

export class MarkedContentManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Build a property-list dict from typed input. The caller is expected
   * to pair this with a BMC/BDC content-stream operator referencing the
   * registered name.
   */
  buildPropertyList(props: MarkedContentProps): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    if (typeof props.mcid === 'number' && Number.isFinite(props.mcid)) {
      m.set(PDFName.of('MCID'), PDFNumber.of(props.mcid));
    }
    if (props.alt !== undefined) m.set(PDFName.of('Alt'), PDFHexString.fromText(props.alt));
    if (props.actualText !== undefined) m.set(PDFName.of('ActualText'), PDFHexString.fromText(props.actualText));
    if (props.expansion !== undefined) m.set(PDFName.of('E'), PDFString.of(props.expansion));
    if (props.lang !== undefined) m.set(PDFName.of('Lang'), PDFString.of(props.lang));
    if (props.artifactType !== undefined) m.set(PDFName.of('Type'), PDFName.of(props.artifactType));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  /**
   * Register a property list under the page's /Resources /Properties
   * dict and return the generated name. The caller embeds this name in
   * a BDC operator: `/MyName BDC ... EMC` (with the leading slash).
   *
   * Per §14.6.2 indirect references are NOT permitted in content streams,
   * so the property list itself MUST live in a /Resources dict (which is
   * direct from a content-stream perspective). We register the list as
   * an indirect dict and reference it by name — pdf-lib emits the dict
   * inline at serialization time when /Resources is direct, otherwise
   * via the indirect reference (which is fine because /Resources is not
   * inside the content stream).
   */
  registerOnPage(pageIndex: number, props: MarkedContentProps, hint?: string): string {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const page = doc.getPage(pageIndex);
    let resources: any = ctx.lookup(page.node.get(PDFName.of('Resources')));
    if (!resources?.entries) {
      resources = PDFDict.fromMapWithContext(new Map(), ctx);
      page.node.set(PDFName.of('Resources'), resources);
    }
    let properties: any = ctx.lookup(
      resources.entries().find((e: any[]) => e[0].toString() === '/Properties')?.[1],
    );
    if (!properties?.entries) {
      properties = PDFDict.fromMapWithContext(new Map(), ctx);
      resources.set(PDFName.of('Properties'), properties);
    }
    const name = this.allocateName(properties, hint ?? 'MC');
    properties.set(PDFName.of(name), this.buildPropertyList(props));
    return name;
  }

  // ---------- private ----------

  private allocateName(propertiesDict: any, hint: string): string {
    const existing = new Set<string>();
    if (propertiesDict?.entries) {
      for (const [k] of propertiesDict.entries()) {
        existing.add(String(k).replace(/^\//, ''));
      }
    }
    let i = 0;
    let candidate = hint;
    while (existing.has(candidate)) {
      i++;
      candidate = `${hint}${i}`;
    }
    return candidate;
  }
}
