import {
  PDFArray, PDFDict, PDFName, PDFNumber, PDFString, type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Document Requirements per ISO 32000-2:2020 §12.11. The catalog
 * /Requirements array lets a producer declare what processor features the
 * document NEEDS — JavaScript, OCG interactivity, multimedia, signatures,
 * etc. A reader consults this BEFORE running scripts (§12.11.1) so that
 * documents requiring features the reader doesn't support degrade
 * gracefully (or refuse to render the relevant content).
 *
 * Each requirement is a dict with /Type=Requirement, /S (the requirement
 * name), an optional /V version, an optional /RH handler entry, an
 * optional /Penalty (0=optional, 100=required, >100=do-not-display), and
 * subtype-specific extras (/Encrypt for S=Encryption, /DigSig for the
 * DigSig family).
 *
 * /RH is a "requirement handler" that supplies a fallback script to run
 * when the named requirement is unmet — pattern: /Type=ReqHandler /S=JS
 * /Script "(...)" or S=NoOp.
 */

export type RequirementType =
  | 'OCInteract' | 'OCAutoStates' | 'AcroFormInteract' | 'Navigation'
  | 'Markup' | '3DMarkup' | 'Multimedia' | 'U3D' | 'PRC' | 'Action'
  | 'EnableJavaScripts' | 'Attachment' | 'AttachmentEditing'
  | 'Collection' | 'CollectionEditing' | 'DigSigValidation' | 'DigSig'
  | 'DigSigMDP' | 'RichMedia' | 'Geospatial2D' | 'Geospatial3D'
  | 'DPartInteract' | 'SeparationSimulation' | 'Transitions' | 'Encryption'
  | 'AcceptedSignaturesPADES' | 'AcceptedSignaturesCADES'
  | string; // allow new/non-standard types

export interface RequirementHandler {
  /** /S — handler subtype: 'JS' (run /Script) or 'NoOp' (do nothing). */
  subtype: 'JS' | 'NoOp';
  /** /Script — ECMAScript text run when the requirement is unmet. */
  script?: string;
}

export interface Requirement {
  /** /S — required, the requirement name. See RequirementType for standards. */
  type: RequirementType;
  /**
   * /V — optional version. May be a name like '1.7' / '2.0' OR a name
   * extensions dict per Annex E. We surface as raw string; caller chooses
   * the form when writing.
   */
  version?: string;
  /**
   * /RH — handler dict OR array of handler dicts that supply fallback
   * scripts when the requirement is unmet.
   */
  handlers?: RequirementHandler[];
  /**
   * /Penalty — PDF 2.0 integer; 0 = optional, 100 = fully required
   * (default), >100 = do-not-display the document.
   */
  penalty?: number;
  /**
   * /Encrypt — sub-dict for S=Encryption (parameters required of the
   * processor's encryption support).
   */
  encrypt?: Record<string, unknown>;
  /**
   * /DigSig — sub-dict for S=DigSig/DigSigValidation/DigSigMDP describing
   * the required signature subfilter, hash, etc.
   */
  digSig?: Record<string, unknown>;
}

export class RequirementsManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read all entries in the catalog /Requirements array. */
  list(): Requirement[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const arr = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Requirements')?.[1]);
    if (!arr || !(arr as any).array) return [];
    const out: Requirement[] = [];
    for (const entry of (arr as any).array) {
      const dict = lookup(entry);
      const r = this.parse(dict);
      if (r) out.push(r);
    }
    return out;
  }

  /**
   * Replace (or set) the catalog /Requirements array. Pass an empty array
   * to remove the entry entirely.
   */
  write(reqs: Requirement[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    if (reqs.length === 0) {
      doc.catalog.delete(PDFName.of('Requirements'));
      return;
    }
    const arr = PDFArray.withContext(ctx);
    for (const r of reqs) arr.push(this.build(r));
    doc.catalog.set(PDFName.of('Requirements'), arr);
  }

  /**
   * Convenience: append a requirement to the catalog /Requirements array
   * (creating the array if it doesn't exist). Returns the resulting count.
   */
  add(req: Requirement): number {
    const existing = this.list();
    existing.push(req);
    this.write(existing);
    return existing.length;
  }

  // ---------- private ----------

  private parse(dict: any): Requirement | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];

    const s = String(get('/S') ?? '').replace(/^\//, '');
    if (!s) return null;

    const out: Requirement = { type: s };
    const v = get('/V');
    if (v) out.version = String(v).replace(/^\//, '').replace(/^\((.*)\)$/, '$1');

    const penaltyEntry = get('/Penalty');
    if (penaltyEntry) {
      const n = typeof (penaltyEntry as any).asNumber === 'function'
        ? (penaltyEntry as any).asNumber()
        : Number(String(penaltyEntry));
      if (Number.isFinite(n)) out.penalty = n;
    }

    const rh = lookup(get('/RH'));
    if (rh) {
      const handlers: RequirementHandler[] = [];
      const items = (rh as any).array ? (rh as any).array : [rh];
      for (const item of items) {
        const h = lookup(item);
        if (!h?.entries) continue;
        const subEntry = String(h.entries().find((e: any[]) => e[0].toString() === '/S')?.[1] ?? '').replace(/^\//, '');
        if (subEntry !== 'JS' && subEntry !== 'NoOp') continue;
        const handler: RequirementHandler = { subtype: subEntry };
        const scriptEntry = h.entries().find((e: any[]) => e[0].toString() === '/Script')?.[1];
        if (scriptEntry) {
          handler.script = typeof (scriptEntry as any).decodeText === 'function'
            ? (scriptEntry as any).decodeText()
            : String(scriptEntry).replace(/^\((.*)\)$/, '$1');
        }
        handlers.push(handler);
      }
      if (handlers.length) out.handlers = handlers;
    }

    const encrypt = lookup(get('/Encrypt'));
    if (encrypt?.entries) out.encrypt = this.flattenDict(encrypt);
    const digSig = lookup(get('/DigSig'));
    if (digSig?.entries) out.digSig = this.flattenDict(digSig);

    return out;
  }

  private build(req: Requirement): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Requirement'));
    m.set(PDFName.of('S'), PDFName.of(req.type));
    if (req.version) m.set(PDFName.of('V'), PDFName.of(req.version));
    if (typeof req.penalty === 'number' && Number.isFinite(req.penalty)) {
      m.set(PDFName.of('Penalty'), PDFNumber.of(req.penalty));
    }
    if (req.handlers?.length) {
      const buildHandler = (h: RequirementHandler): PDFDict => {
        const hm = new Map<any, any>();
        hm.set(PDFName.of('Type'), PDFName.of('ReqHandler'));
        hm.set(PDFName.of('S'), PDFName.of(h.subtype));
        if (h.script) hm.set(PDFName.of('Script'), PDFString.of(h.script));
        return PDFDict.fromMapWithContext(hm, ctx);
      };
      if (req.handlers.length === 1) {
        m.set(PDFName.of('RH'), buildHandler(req.handlers[0]));
      } else {
        const arr = PDFArray.withContext(ctx);
        for (const h of req.handlers) arr.push(buildHandler(h));
        m.set(PDFName.of('RH'), arr);
      }
    }
    if (req.encrypt) {
      m.set(PDFName.of('Encrypt'), (ctx as any).obj(req.encrypt));
    }
    if (req.digSig) {
      m.set(PDFName.of('DigSig'), (ctx as any).obj(req.digSig));
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private flattenDict(d: any): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!d?.entries) return out;
    for (const [k, v] of d.entries()) {
      const key = String(k).replace(/^\//, '');
      out[key] = String(v).replace(/^\//, '').replace(/^\((.*)\)$/, '$1');
    }
    return out;
  }
}
