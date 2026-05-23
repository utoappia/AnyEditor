import { PDFDict, PDFName, PDFNumber, PDFString, PDFBool } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Legal attestation dictionary per ISO 32000-2:2020 §12.8.7 Table 264.
 *
 * The /Legal entry on the catalog tells a verifier what aspects of a
 * document are not security-protected by signing the byte range. The
 * counters disclose the presence of features that could change rendering
 * or behaviour without invalidating the digest — JavaScript, external
 * resources, multimedia actions, device-dependent graphics state, etc.
 *
 * A signer attests via /Attestation (free-form text) that they have
 * inspected those features and accept their effect on the document.
 */
export interface LegalAttestation {
  /** Number of /JavaScript actions in the document. */
  javaScriptActions?: number;
  /** Number of /Launch actions. */
  launchActions?: number;
  /** Number of /URI actions. */
  uriActions?: number;
  /** Number of /Movie actions (deprecated in PDF 2.0). */
  movieActions?: number;
  /** Number of /Sound actions (deprecated in PDF 2.0). */
  soundActions?: number;
  /** Number of /Hide actions. */
  hideAnnotationActions?: number;
  /** Number of /GoToR remote-go-to actions. */
  goToRemoteActions?: number;
  /** Number of alternate-image entries on images. */
  alternateImages?: number;
  /**
   * Number of streams external to the document (file specifications
   * referenced from streams, not embedded).
   */
  externalStreams?: number;
  /** Number of TrueType fonts. */
  trueTypeFonts?: number;
  /** Number of external-reference XObjects (Reference XObjects, /Ref). */
  externalRefXobjects?: number;
  /** Number of external OPI dicts. */
  externalOPIdicts?: number;
  /** Number of non-embedded fonts (fonts referenced but not embedded). */
  nonEmbeddedFonts?: number;
  /** Device-dependent graphics state — Overprint flag count. */
  devDepGS_OP?: number;
  /** Device-dependent graphics state — Halftone count. */
  devDepGS_HT?: number;
  /** Device-dependent graphics state — Transfer function count. */
  devDepGS_TR?: number;
  /** Device-dependent graphics state — Undercolour-removal function count. */
  devDepGS_UCR?: number;
  /** Device-dependent graphics state — Black-generation function count. */
  devDepGS_BG?: number;
  /** Device-dependent graphics state — Flatness tolerance count. */
  devDepGS_FL?: number;
  /** Number of annotations. */
  annotations?: number;
  /** True if the document has optional content (layers / OCGs). */
  optionalContent?: boolean;
  /** Free-form attestation text (the signer's declaration). */
  attestation?: string;
}

const COUNTER_KEYS: Array<keyof LegalAttestation> = [
  'javaScriptActions', 'launchActions', 'uriActions', 'movieActions',
  'soundActions', 'hideAnnotationActions', 'goToRemoteActions',
  'alternateImages', 'externalStreams', 'trueTypeFonts',
  'externalRefXobjects', 'externalOPIdicts', 'nonEmbeddedFonts',
  'devDepGS_OP', 'devDepGS_HT', 'devDepGS_TR', 'devDepGS_UCR',
  'devDepGS_BG', 'devDepGS_FL', 'annotations',
];

const KEY_TO_PDF_NAME: Record<string, string> = {
  javaScriptActions: 'JavaScriptActions',
  launchActions: 'LaunchActions',
  uriActions: 'URIActions',
  movieActions: 'MovieActions',
  soundActions: 'SoundActions',
  hideAnnotationActions: 'HideAnnotationActions',
  goToRemoteActions: 'GoToRemoteActions',
  alternateImages: 'AlternateImages',
  externalStreams: 'ExternalStreams',
  trueTypeFonts: 'TrueTypeFonts',
  externalRefXobjects: 'ExternalRefXobjects',
  externalOPIdicts: 'ExternalOPIdicts',
  nonEmbeddedFonts: 'NonEmbeddedFonts',
  devDepGS_OP: 'DevDepGS_OP',
  devDepGS_HT: 'DevDepGS_HT',
  devDepGS_TR: 'DevDepGS_TR',
  devDepGS_UCR: 'DevDepGS_UCR',
  devDepGS_BG: 'DevDepGS_BG',
  devDepGS_FL: 'DevDepGS_FL',
  annotations: 'Annotations',
};

export class LegalAttestationManager {
  constructor(private model: PDFDocumentModel) {}

  read(): LegalAttestation | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const legal = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Legal')?.[1]);
    if (!legal?.entries) return null;

    const out: LegalAttestation = {};
    const numOf = (raw: any): number | undefined => {
      if (raw === undefined || raw === null) return undefined;
      const n = typeof (raw as any).asNumber === 'function' ? (raw as any).asNumber() : Number(String(raw));
      return Number.isFinite(n) ? n : undefined;
    };

    for (const key of COUNTER_KEYS) {
      const pdfKey = `/${KEY_TO_PDF_NAME[key as string]}`;
      const v = numOf(get(legal, pdfKey));
      if (v !== undefined) (out as any)[key] = v;
    }

    const oc = get(legal, '/OptionalContent');
    if (oc !== undefined) out.optionalContent = String(oc) === 'true';

    const att = get(legal, '/Attestation');
    if (att !== undefined) {
      out.attestation = typeof (att as any).decodeText === 'function'
        ? (att as any).decodeText()
        : String(att).replace(/^\((.*)\)$/, '$1');
    }

    return out;
  }

  /**
   * Write or replace the catalog /Legal dict. Pass null to remove. Counters
   * default to 0 when omitted from the input.
   */
  write(info: LegalAttestation | null): void {
    if (!this.model.isLoaded()) throw new Error('document not loaded');
    const doc = this.model.getDocument();
    const ctx = doc.context;
    if (info === null) {
      doc.catalog.delete(PDFName.of('Legal'));
      return;
    }
    const m = new Map<any, any>();
    for (const key of COUNTER_KEYS) {
      const pdfKey = KEY_TO_PDF_NAME[key as string];
      const v = (info as any)[key];
      if (typeof v === 'number' && Number.isFinite(v)) {
        m.set(PDFName.of(pdfKey), PDFNumber.of(v));
      }
    }
    if (typeof info.optionalContent === 'boolean') {
      m.set(PDFName.of('OptionalContent'), info.optionalContent ? PDFBool.True : PDFBool.False);
    }
    if (info.attestation) {
      m.set(PDFName.of('Attestation'), PDFString.of(info.attestation));
    }
    const dict = PDFDict.fromMapWithContext(m, ctx);
    doc.catalog.set(PDFName.of('Legal'), dict);
  }

  /**
   * Compute counters by scanning the document. Best-effort — actions
   * embedded inside content streams of nested form XObjects are not
   * traversed, only the top-level action chains and resource trees.
   */
  computeCounters(): LegalAttestation {
    const out: LegalAttestation = {
      javaScriptActions: 0, launchActions: 0, uriActions: 0,
      movieActions: 0, soundActions: 0, hideAnnotationActions: 0,
      goToRemoteActions: 0, alternateImages: 0, externalStreams: 0,
      trueTypeFonts: 0, externalRefXobjects: 0, externalOPIdicts: 0,
      nonEmbeddedFonts: 0, devDepGS_OP: 0, devDepGS_HT: 0,
      devDepGS_TR: 0, devDepGS_UCR: 0, devDepGS_BG: 0, devDepGS_FL: 0,
      annotations: 0,
    };
    if (!this.model.isLoaded()) return out;

    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const visited = new WeakSet<object>();
    const walkAction = (action: any): void => {
      const a = lookup(action);
      if (!a?.entries || visited.has(a)) return;
      visited.add(a);
      const s = String(get(a, '/S') ?? '').replace(/^\//, '');
      switch (s) {
        case 'JavaScript': out.javaScriptActions!++; break;
        case 'Launch': out.launchActions!++; break;
        case 'URI': out.uriActions!++; break;
        case 'Movie': out.movieActions!++; break;
        case 'Sound': out.soundActions!++; break;
        case 'Hide': out.hideAnnotationActions!++; break;
        case 'GoToR': out.goToRemoteActions!++; break;
      }
      const next = lookup(get(a, '/Next'));
      if (next?.array) for (const n of next.array) walkAction(n);
      else if (next) walkAction(next);
    };

    // Walk catalog-level /Names trees (JavaScript, etc.) and /OpenAction
    walkAction(get(doc.catalog, '/OpenAction'));
    const aa = lookup(get(doc.catalog, '/AA'));
    if (aa?.entries) for (const [, ref] of aa.entries()) walkAction(ref);
    const names = lookup(get(doc.catalog, '/Names'));
    if (names?.entries) {
      const js = lookup(get(names, '/JavaScript'));
      if (js?.entries) {
        const namesArr = lookup(get(js, '/Names'));
        if (namesArr?.array) {
          // /Names is interleaved [name, ref, name, ref, ...]
          for (let i = 1; i < namesArr.array.length; i += 2) {
            const dict = lookup(namesArr.array[i]);
            if (dict?.entries) {
              out.javaScriptActions!++;
            }
          }
        }
      }
    }

    // /OCProperties presence indicates optional content
    const ocp = lookup(get(doc.catalog, '/OCProperties'));
    out.optionalContent = !!(ocp?.entries);

    // Per-page: annotations, page-level AA, resources
    for (const page of doc.getPages()) {
      const pageNode = page.node;
      const annots = lookup(pageNode.get(PDFName.of('Annots')));
      if (annots?.array) {
        out.annotations! += annots.array.length;
        for (const ar of annots.array) {
          const ann = lookup(ar);
          if (!ann?.entries) continue;
          // Annotation /A action + /AA dict
          walkAction(get(ann, '/A'));
          const aaa = lookup(get(ann, '/AA'));
          if (aaa?.entries) for (const [, r] of aaa.entries()) walkAction(r);
        }
      }
      const pageAA = lookup(pageNode.get(PDFName.of('AA')));
      if (pageAA?.entries) for (const [, r] of pageAA.entries()) walkAction(r);

      // Walk Resources/Font and Resources/ExtGState for counters
      const resources = lookup(pageNode.get(PDFName.of('Resources')));
      if (resources?.entries) {
        const fonts = lookup(get(resources, '/Font'));
        if (fonts?.entries) {
          for (const [, ref] of fonts.entries()) {
            const f = lookup(ref);
            if (!f?.entries) continue;
            const sub = String(get(f, '/Subtype') ?? '').replace(/^\//, '');
            if (sub === 'TrueType') out.trueTypeFonts!++;
            // Non-embedded: descriptor without /FontFile/FontFile2/FontFile3
            const desc = lookup(get(f, '/FontDescriptor'));
            if (desc?.entries) {
              const ff = get(desc, '/FontFile') ?? get(desc, '/FontFile2') ?? get(desc, '/FontFile3');
              if (!ff) out.nonEmbeddedFonts!++;
            }
          }
        }
        const xo = lookup(get(resources, '/XObject'));
        if (xo?.entries) {
          for (const [, ref] of xo.entries()) {
            const x = lookup(ref);
            if (!x?.entries) continue;
            // Reference XObject — has /Ref entry
            if (get(x, '/Ref')) out.externalRefXobjects!++;
            // OPI dict
            if (get(x, '/OPI')) out.externalOPIdicts!++;
            // Alternate image array
            const alt = lookup(get(x, '/Alternates'));
            if (alt?.array) out.alternateImages! += alt.array.length;
          }
        }
        const exts = lookup(get(resources, '/ExtGState'));
        if (exts?.entries) {
          for (const [, ref] of exts.entries()) {
            const gs = lookup(ref);
            if (!gs?.entries) continue;
            if (get(gs, '/OP') !== undefined || get(gs, '/op') !== undefined) out.devDepGS_OP!++;
            if (get(gs, '/HT')) out.devDepGS_HT!++;
            if (get(gs, '/TR') || get(gs, '/TR2')) out.devDepGS_TR!++;
            if (get(gs, '/UCR') || get(gs, '/UCR2')) out.devDepGS_UCR!++;
            if (get(gs, '/BG') || get(gs, '/BG2')) out.devDepGS_BG!++;
            if (get(gs, '/FL') !== undefined) out.devDepGS_FL!++;
          }
        }
      }
    }

    return out;
  }
}
