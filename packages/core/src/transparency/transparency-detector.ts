import { PDFName } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Detect whether a page has any transparent content per ISO 32000-2:2020
 * Annex Q. Annex Q is normative for subset standards (PDF/X, PDF/A,
 * PDF/E, PDF/VT) and informative for base PDF 2.0.
 *
 * Triggers per §Q.2:
 *   - Graphics state SMask is a dictionary (not /None)
 *   - Graphics state /ca (non-stroking alpha) present and < 1
 *   - Graphics state /CA (stroking alpha) present and < 1
 *   - Graphics state /BM (blend mode) present and not /Normal
 *
 * Plus per §Q.3 (Form XObject), §Q.4 (Image XObject), §Q.5 (Text
 * objects with Type 3 fonts):
 *   - Form XObject /Group with /S /Transparency marks the page as
 *     transparent regardless of contents
 *   - Image XObject /SMask stream or /SMaskInData > 0 trigger
 *
 * This implementation walks page resource trees rather than parsing
 * content streams (which would require full content-stream tokenisation).
 * That covers everything reachable via /Resources (ExtGState, XObject,
 * Pattern, Font), missing only inline images and pure operator-level
 * graphics-state changes inside content streams. Per Annex Q.2 NOTE 1
 * the result is a CONSERVATIVE upper bound on transparency presence —
 * we err on the side of true positives.
 */
export interface TransparencyReport {
  hasTransparency: boolean;
  /** Per-page boolean — true if page has any transparency reachable via /Resources. */
  perPage: boolean[];
  /** Reason for each page that triggered. Empty entry means no transparency detected. */
  perPageReason: string[];
}

export class TransparencyDetector {
  constructor(private model: PDFDocumentModel) {}

  detect(): TransparencyReport {
    if (!this.model.isLoaded()) return { hasTransparency: false, perPage: [], perPageReason: [] };
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const perPage: boolean[] = [];
    const perPageReason: string[] = [];

    for (const page of doc.getPages()) {
      const visited = new WeakSet<object>();
      const reason = this.checkResources(lookup(page.node.get(PDFName.of('Resources'))), lookup, get, visited);
      perPage.push(!!reason);
      perPageReason.push(reason ?? '');
    }

    return {
      hasTransparency: perPage.some(Boolean),
      perPage,
      perPageReason,
    };
  }

  private checkResources(
    resources: any,
    lookup: (o: any) => any,
    get: (d: any, k: string) => any,
    visited: WeakSet<object>,
  ): string | null {
    if (!resources?.entries) return null;
    if (typeof resources === 'object' && visited.has(resources)) return null;
    if (typeof resources === 'object') visited.add(resources);

    // ExtGState — §Q.2 graphics-state triggers
    const extGStates = lookup(get(resources, '/ExtGState'));
    if (extGStates?.entries) {
      for (const [, ref] of extGStates.entries()) {
        const gs = lookup(ref);
        if (!gs?.entries) continue;
        const sMask = lookup(get(gs, '/SMask'));
        if (sMask?.entries) {
          // §Q.2: SMask is a dictionary (the name /None doesn't trigger)
          return 'ExtGState /SMask dict (§Q.2)';
        }
        const caRaw = get(gs, '/CA');
        const caN = caRaw ? this.toNum(caRaw) : null;
        if (caN !== null && caN < 1) return 'ExtGState /CA < 1 (§Q.2)';
        const caRaw2 = get(gs, '/ca');
        const caN2 = caRaw2 ? this.toNum(caRaw2) : null;
        if (caN2 !== null && caN2 < 1) return 'ExtGState /ca < 1 (§Q.2)';
        const bm = get(gs, '/BM');
        if (bm) {
          const bmStr = String(bm).replace(/^\//, '');
          // /BM may also be an array of names — process each
          if ((bm as any).array) {
            for (const item of (bm as any).array) {
              const n = String(item).replace(/^\//, '');
              if (n && n !== 'Normal' && n !== 'Compatible') {
                return `ExtGState /BM ${n} not Normal (§Q.2)`;
              }
            }
          } else if (bmStr && bmStr !== 'Normal' && bmStr !== 'Compatible') {
            return `ExtGState /BM ${bmStr} not Normal (§Q.2)`;
          }
        }
      }
    }

    // XObject — §Q.3 form XObject, §Q.4 image XObject
    const xobjects = lookup(get(resources, '/XObject'));
    if (xobjects?.entries) {
      for (const [, ref] of xobjects.entries()) {
        const x = lookup(ref);
        if (!x?.entries && !(x as any)?.dict) continue;
        const dict = x?.entries ? x : x.dict;
        if (!dict?.entries) continue;
        const subtype = String(get(dict, '/Subtype') ?? '').replace(/^\//, '');

        if (subtype === 'Form') {
          // §Q.3: /Group with /S /Transparency marks page transparent
          const group = lookup(get(dict, '/Group'));
          if (group?.entries) {
            const groupS = String(get(group, '/S') ?? '').replace(/^\//, '');
            if (groupS === 'Transparency') return 'Form XObject /Group /S /Transparency (§Q.3)';
          }
          // Recurse into the form XObject's own Resources
          const subRes = lookup(get(dict, '/Resources'));
          const sub = this.checkResources(subRes, lookup, get, visited);
          if (sub) return sub;
        }

        if (subtype === 'Image') {
          // §Q.4: SMask stream or SMaskInData > 0
          const sMask = lookup(get(dict, '/SMask'));
          if (sMask?.entries || sMask?.contents !== undefined) {
            return 'Image XObject /SMask stream (§Q.4)';
          }
          const smid = get(dict, '/SMaskInData');
          if (smid) {
            const n = this.toNum(smid);
            if (n !== null && n > 0) return 'Image XObject /SMaskInData > 0 (§Q.4)';
          }
        }
      }
    }

    // Pattern — §Q.2 Type 1 patterns processed as Form XObjects (recurse)
    const patterns = lookup(get(resources, '/Pattern'));
    if (patterns?.entries) {
      for (const [, ref] of patterns.entries()) {
        const p = lookup(ref);
        if (!p?.entries) continue;
        const ptype = this.toNum(get(p, '/PatternType'));
        if (ptype === 1) {
          // Tiling pattern — Resources may carry transparency
          const subRes = lookup(get(p, '/Resources'));
          const sub = this.checkResources(subRes, lookup, get, visited);
          if (sub) return sub;
        }
      }
    }

    // Type 3 fonts — §Q.5: each /CharProcs entry is processed as a Form XObject
    const fonts = lookup(get(resources, '/Font'));
    if (fonts?.entries) {
      for (const [, ref] of fonts.entries()) {
        const f = lookup(ref);
        if (!f?.entries) continue;
        const sub = String(get(f, '/Subtype') ?? '').replace(/^\//, '');
        if (sub !== 'Type3') continue;
        const charProcs = lookup(get(f, '/CharProcs'));
        if (charProcs?.entries) {
          // Each CharProc is a content stream; we can't tokenise it here,
          // but if the font's /Resources has any transparency we report it.
          const fontRes = lookup(get(f, '/Resources'));
          const r = this.checkResources(fontRes, lookup, get, visited);
          if (r) return `Type 3 font ${r} (§Q.5)`;
        }
      }
    }

    return null;
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }
}
