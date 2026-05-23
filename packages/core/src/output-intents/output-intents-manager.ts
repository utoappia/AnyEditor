import { PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Output Intents per ISO 32000-2 §14.11.5 — a catalog-level (and PDF 2.0
 * page-level) array of dicts that declare the colour-rendering intent for
 * print or display reproduction. Each output-intent dict identifies a
 * destination colour space (typically via embedded ICC profile) and the
 * print/display condition the document was produced for.
 *
 * Common subtypes (the /S name):
 *   /GTS_PDFX  — PDF/X (prepress, ISO 15930)
 *   /GTS_PDFA1 — PDF/A-1
 *   /GTS_PDFA2/3/4 — later PDF/A revisions
 *   /ISO_PDFE1 — PDF/E (engineering)
 *   /GTS_PDFVT — PDF/VT (variable transactional)
 *
 * PDF 2.0 introduced /MixingHints and /SpectralData for the prepress
 * extensions and per-page /OutputIntents.
 */
export type OutputIntentSubtype =
  | 'GTS_PDFX' | 'GTS_PDFA1' | 'GTS_PDFA2' | 'GTS_PDFA3' | 'GTS_PDFA4'
  | 'ISO_PDFE1' | 'GTS_PDFVT'
  | string; // allow non-standard subtypes

export interface OutputIntent {
  /** /S — subtype name without leading slash. */
  subtype: OutputIntentSubtype;
  /** /OutputCondition — human-readable display name. */
  outputCondition?: string;
  /** /OutputConditionIdentifier — registry-defined ID (e.g. "FOGRA39"). */
  outputConditionIdentifier?: string;
  /** /RegistryName — URL or name of the registry holding the identifier. */
  registryName?: string;
  /** /Info — additional rendering hints. */
  info?: string;
  /** /DestOutputProfile — ICC profile bytes. null/undefined when absent. */
  destOutputProfile?: Uint8Array;
  /** /DestOutputProfileRef — alternate to embedded profile (PDF 2.0). */
  destOutputProfileRef?: { url?: string; checksum?: Uint8Array };
  /**
   * /MixingHints (PDF 2.0, §14.11.5) — prepress mixing hints. Same shape
   * as DeviceN /MixingHints (Table 72) BUT /DotGain is forbidden in the
   * OutputIntent context (§14.11.5: "without DotGain key").
   */
  mixingHints?: {
    /** /Solidities — colourant name → solidity (0.0–1.0). */
    solidities?: Record<string, number>;
    /**
     * /PrintingOrder — array of colourant names in the order they're
     * applied during printing. Required if /Solidities is present per
     * Table 72.
     */
    printingOrder?: string[];
  };
  /**
   * /SpectralData (PDF 2.0, §14.11.5) — CxF/X-4 SpotInkCharacterisation
   * stream per ISO 17972-4. Mutually exclusive with /Solidities for the
   * same colourant.
   */
  spectralData?: Uint8Array;
}

export class OutputIntentsManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read all output intents on the catalog (§14.11.5). */
  list(): OutputIntent[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const arr = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/OutputIntents')?.[1]);
    if (!arr || !(arr as any).array) return [];
    const out: OutputIntent[] = [];
    for (const entry of (arr as any).array) {
      const dict = lookup(entry);
      const oi = this.parseOutputIntent(dict);
      if (oi) out.push(oi);
    }
    return out;
  }

  /** Read all output intents on a specific page (PDF 2.0). */
  listForPage(pageIndex: number): OutputIntent[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return []; }
    const arr = lookup(page.node.get(PDFName.of('OutputIntents')));
    if (!arr || !(arr as any).array) return [];
    const out: OutputIntent[] = [];
    for (const entry of (arr as any).array) {
      const dict = lookup(entry);
      const oi = this.parseOutputIntent(dict);
      if (oi) out.push(oi);
    }
    return out;
  }

  /**
   * Replace (or set) the catalog /OutputIntents array. Each entry's
   * destOutputProfile bytes are emitted as an ICC stream via flateStream.
   */
  setCatalogIntents(intents: OutputIntent[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    if (intents.length === 0) {
      doc.catalog.delete(PDFName.of('OutputIntents'));
      return;
    }
    const arr = PDFArray.withContext(ctx);
    for (const oi of intents) {
      arr.push(this.buildOutputIntent(oi));
    }
    doc.catalog.set(PDFName.of('OutputIntents'), arr);
  }

  /** Write per-page /OutputIntents (PDF 2.0). */
  setPageIntents(pageIndex: number, intents: OutputIntent[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return; }
    if (intents.length === 0) {
      page.node.delete(PDFName.of('OutputIntents'));
      return;
    }
    const arr = PDFArray.withContext(ctx);
    for (const oi of intents) arr.push(this.buildOutputIntent(oi));
    page.node.set(PDFName.of('OutputIntents'), arr);
  }

  // ---------- private ----------

  private parseOutputIntent(dict: any): OutputIntent | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const subtype = this.toName(get('/S'));
    if (!subtype) return null;

    const oi: OutputIntent = { subtype };
    const condition = this.toText(get('/OutputCondition'));
    if (condition) oi.outputCondition = condition;
    const id = this.toText(get('/OutputConditionIdentifier'));
    if (id) oi.outputConditionIdentifier = id;
    const reg = this.toText(get('/RegistryName'));
    if (reg) oi.registryName = reg;
    const info = this.toText(get('/Info'));
    if (info) oi.info = info;

    const profileEntry = lookup(get('/DestOutputProfile'));
    if (profileEntry) {
      const stream = profileEntry as PDFRawStream;
      try {
        oi.destOutputProfile = decodePDFRawStream(stream).decode();
      } catch {
        const raw = (stream as any).getContents?.() ?? (stream as any).contents;
        if (raw instanceof Uint8Array) oi.destOutputProfile = raw;
      }
    }

    const profileRefDict = lookup(get('/DestOutputProfileRef'));
    if (profileRefDict?.entries) {
      const url = this.toText(profileRefDict.entries().find((e: any[]) => e[0].toString() === '/URL')?.[1]);
      const checksumRaw = profileRefDict.entries().find((e: any[]) => e[0].toString() === '/CheckSum')?.[1];
      const checksum = this.hexBytes(checksumRaw);
      if (url || checksum) {
        oi.destOutputProfileRef = {};
        if (url) oi.destOutputProfileRef.url = url;
        if (checksum) oi.destOutputProfileRef.checksum = checksum;
      }
    }

    // /MixingHints (PDF 2.0)
    const mixingHintsDict = lookup(get('/MixingHints'));
    if (mixingHintsDict?.entries) {
      const mh: NonNullable<OutputIntent['mixingHints']> = {};
      const solDict = lookup(mixingHintsDict.entries().find((e: any[]) => e[0].toString() === '/Solidities')?.[1]);
      if (solDict?.entries) {
        const solidities: Record<string, number> = {};
        for (const [k, v] of solDict.entries()) {
          const name = String(k).replace(/^\//, '');
          const n = typeof (v as any).asNumber === 'function' ? (v as any).asNumber() : Number(String(v));
          if (Number.isFinite(n)) solidities[name] = n;
        }
        if (Object.keys(solidities).length) mh.solidities = solidities;
      }
      const orderArr = lookup(mixingHintsDict.entries().find((e: any[]) => e[0].toString() === '/PrintingOrder')?.[1]);
      if (orderArr?.array) {
        mh.printingOrder = orderArr.array.map((x: any) => String(x).replace(/^\//, ''));
      }
      if (mh.solidities || mh.printingOrder) oi.mixingHints = mh;
    }

    // /SpectralData (PDF 2.0) — stream
    const spectralEntry = lookup(get('/SpectralData'));
    if (spectralEntry) {
      try {
        oi.spectralData = decodePDFRawStream(spectralEntry as PDFRawStream).decode();
      } catch {
        const raw = (spectralEntry as any).getContents?.() ?? (spectralEntry as any).contents;
        if (raw instanceof Uint8Array) oi.spectralData = raw;
      }
    }

    return oi;
  }

  private buildOutputIntent(oi: OutputIntent): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('OutputIntent'));
    m.set(PDFName.of('S'), PDFName.of(oi.subtype));
    if (oi.outputCondition) m.set(PDFName.of('OutputCondition'), PDFString.of(oi.outputCondition));
    if (oi.outputConditionIdentifier) {
      m.set(PDFName.of('OutputConditionIdentifier'), PDFString.of(oi.outputConditionIdentifier));
    }
    if (oi.registryName) m.set(PDFName.of('RegistryName'), PDFString.of(oi.registryName));
    if (oi.info) m.set(PDFName.of('Info'), PDFString.of(oi.info));

    if (oi.destOutputProfile) {
      // ICC profile stream — Type/Subtype not required by spec but harmless
      const stream = (ctx as any).flateStream(oi.destOutputProfile, { N: this.iccComponentCount(oi.destOutputProfile) });
      const ref = ctx.register(stream);
      m.set(PDFName.of('DestOutputProfile'), ref);
    }

    if (oi.destOutputProfileRef) {
      const refMap = new Map<any, any>();
      if (oi.destOutputProfileRef.url) refMap.set(PDFName.of('URL'), PDFString.of(oi.destOutputProfileRef.url));
      if (oi.destOutputProfileRef.checksum) {
        const hex = Buffer.from(oi.destOutputProfileRef.checksum).toString('hex').toUpperCase();
        // PDFHexString creation — pdf-lib has PDFHexString.of but takes text
        // we want raw bytes encoded, so use a small inline approach
        m.set(PDFName.of('DestOutputProfileRef'), this.dictWithHex(refMap, 'CheckSum', hex));
      } else {
        m.set(PDFName.of('DestOutputProfileRef'), PDFDict.fromMapWithContext(refMap, ctx));
      }
    }

    // /MixingHints (PDF 2.0) — Solidities + PrintingOrder, NO DotGain.
    if (oi.mixingHints) {
      const mhMap = new Map<any, any>();
      if (oi.mixingHints.solidities) {
        const solMap = new Map<any, any>();
        for (const [name, value] of Object.entries(oi.mixingHints.solidities)) {
          if (Number.isFinite(value)) {
            solMap.set(PDFName.of(name), PDFNumber.of(value));
          }
        }
        if (solMap.size > 0) mhMap.set(PDFName.of('Solidities'), PDFDict.fromMapWithContext(solMap, ctx));
      }
      if (oi.mixingHints.printingOrder?.length) {
        const orderArr = PDFArray.withContext(ctx);
        for (const name of oi.mixingHints.printingOrder) orderArr.push(PDFName.of(name));
        mhMap.set(PDFName.of('PrintingOrder'), orderArr);
      }
      if (mhMap.size > 0) m.set(PDFName.of('MixingHints'), PDFDict.fromMapWithContext(mhMap, ctx));
    }

    // /SpectralData (PDF 2.0) — flate-compressed CxF/X-4 stream
    if (oi.spectralData) {
      const stream = (ctx as any).flateStream(oi.spectralData, {});
      m.set(PDFName.of('SpectralData'), ctx.register(stream));
    }

    return PDFDict.fromMapWithContext(m, ctx);
  }

  /**
   * Read the N (component count) tag from the ICC profile header. Per
   * ICC.1:2010 §7.2 the profile-header bytes 16..19 hold the colour space
   * signature; we map the common ones to N. Defaults to 4 (CMYK) when
   * we can't tell.
   */
  private iccComponentCount(profile: Uint8Array): number {
    if (profile.length < 20) return 4;
    const sig = String.fromCharCode(profile[16], profile[17], profile[18], profile[19]).trim();
    if (sig === 'GRAY') return 1;
    if (sig === 'RGB') return 3;
    if (sig === 'CMYK') return 4;
    if (sig === 'Lab') return 3;
    if (sig === 'XYZ') return 3;
    return 4;
  }

  private dictWithHex(map: Map<any, any>, hexKey: string, hex: string): PDFDict {
    const ctx = this.model.getDocument().context;
    // Re-create via a fresh map and append a literal hex string token. pdf-lib
    // doesn't expose raw-bytes hex string, so we use ctx.obj() which accepts
    // a tagged value form.
    const obj: Record<string, any> = {};
    for (const [k, v] of map) obj[String(k).replace(/^\//, '')] = v;
    // pdf-lib's ctx.obj() will accept Uint8Array as PDFHexString-compatible
    obj[hexKey] = ctx.obj(`<${hex}>` as any);
    return ctx.obj(obj) as PDFDict;
  }

  private toName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private toText(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    if (typeof (o as any).value === 'function') return (o as any).value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private hexBytes(o: any): Uint8Array | undefined {
    if (!o) return undefined;
    const s = String(o);
    const m = s.match(/^<([0-9a-fA-F\s]*)>$/);
    if (!m) return undefined;
    const clean = m[1].replace(/\s+/g, '');
    if (clean.length % 2 !== 0) return undefined;
    return new Uint8Array(Buffer.from(clean, 'hex'));
  }

  /**
   * Validate that a PDF/X-4 output intent uses the OutputIntent profile
   * as the page blending space (§11.4.7). Per PDF/X-4 (ISO 15930-7:2010),
   * the first OutputIntent's DestOutputProfile must be the document's
   * blending colour space. This method checks:
   *   1. The intent subtype is GTS_PDFX (or a known PDF/X variant).
   *   2. A DestOutputProfile ICC profile is present.
   *   3. The profile's colour space signature matches expected blending.
   *
   * Returns { valid: boolean, reason?: string }.
   */
  isOutputIntentBlendingSpace(intent: OutputIntent): { valid: boolean; reason?: string } {
    const isPdfX = intent.subtype === 'GTS_PDFX'
      || intent.subtype.startsWith('GTS_PDFX')
      || intent.subtype === 'ISO_PDFX';
    if (!isPdfX) {
      return { valid: false, reason: 'Not a PDF/X output intent subtype' };
    }
    if (!intent.destOutputProfile || intent.destOutputProfile.length === 0) {
      return { valid: false, reason: 'PDF/X output intent lacks DestOutputProfile ICC profile' };
    }
    const profile = intent.destOutputProfile;
    if (profile.length < 20) {
      return { valid: false, reason: 'ICC profile too short to read colour space signature' };
    }
    const sig = String.fromCharCode(profile[16], profile[17], profile[18], profile[19]).trim();
    // PDF/X-4 expects a CMYK or RGB profile for blending space.
    // CMYK is the typical prepress blending space.
    if (sig !== 'CMYK' && sig !== 'RGB' && sig !== 'GRAY' && sig !== 'Lab') {
      return { valid: false, reason: `ICC profile colour space '${sig}' is not a valid blending space (expected CMYK, RGB, GRAY, or Lab)` };
    }
    // Check profile class: 'mntr' (monitor) or 'prtr' (printer) is expected.
    // Bytes 12..15 hold the profile class signature.
    const classSig = String.fromCharCode(profile[12], profile[13], profile[14], profile[15]).trim();
    if (classSig !== 'mntr' && classSig !== 'prtr' && classSig !== 'link' && classSig !== 'spac' && classSig !== 'abst') {
      return { valid: false, reason: `ICC profile class '${classSig}' is not a valid output class (expected mntr, prtr, link, spac, or abst)` };
    }
    return { valid: true };
  }
}
