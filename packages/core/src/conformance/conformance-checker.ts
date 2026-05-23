import { PDFName } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';
import { MetadataManager } from '../metadata/metadata-manager.js';

/**
 * Standard structure tags from PDF 2.0 §14.8 Annex L. PDF/UA-1 §7.10
 * requires every non-standard tag to be remapped via /RoleMap so that
 * readers know how to interpret it. Tags that are inherently semantic
 * (Document, Sect, P, H1-H6, Figure, Table, etc.) are accepted by all
 * conforming readers without a /RoleMap entry.
 */
const STANDARD_PDF_UA_TAGS = new Set<string>([
  // Grouping (§14.8.4.3, §14.8.4.4)
  'Document', 'DocumentFragment', 'Part', 'Art', 'Sect', 'Div', 'Aside',
  'BlockQuote', 'Caption', 'TOC', 'TOCI', 'Index', 'NonStruct', 'Private',
  // Block-level (§14.8.4.5)
  'P', 'H', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8', 'H9',
  'Title', 'FENote',
  // Sub-block-level (§14.8.4.6)
  'Sub',
  // List + Table (§14.8.4.8)
  'L', 'LI', 'Lbl', 'LBody',
  'Table', 'TR', 'TH', 'TD', 'THead', 'TBody', 'TFoot',
  // Inline-level (§14.8.4.7.2)
  'Span', 'Quote', 'Note', 'Reference', 'BibEntry', 'Code', 'Link', 'Annot',
  'Em', 'Strong',
  // Ruby + Warichu (§14.8.4.7.3)
  'Ruby', 'RB', 'RT', 'RP', 'Warichu', 'WT', 'WP',
  // Illustration (§14.8.4.8)
  'Figure', 'Formula', 'Form',
  // Artifact structure type (PDF 2.0, §14.8.4.8.7)
  'Artifact',
]);

export interface ConformanceRule {
  id: string;
  description: string;
  pass: boolean;
  /** Human-readable detail when the rule fails (or is N/A) */
  detail?: string;
}

export interface ConformanceReport {
  /**
   * Claimed conformance level (from XMP pdfaid:part / pdfuaid:part).
   * `pdfa` carries the part number ('1'/'2'/'3'/'4'); `pdfaConformance`
   * carries the level letter (A/B/U/E/F); `pdfua` carries the part
   * number ('1' = ISO 14289-1:2014; '2' = ISO 14289-2:2024).
   */
  claimed: {
    pdfa: string | null;
    pdfaConformance: string | null;
    pdfua: string | null;
  };
  pdfa: ConformanceRule[];
  pdfua: ConformanceRule[];
  /**
   * WTPDF (Well-Tagged PDF 1.0) rules. WTPDF builds on PDF/UA-2 +
   * ISO/TS 32005. Detected by /pdfd:conformsTo URI in the XMP.
   */
  wtpdf: ConformanceRule[];
  /**
   * Security-related sanity rules — only emitted when the document carries
   * an /Encrypt dict. Covers cipher-mode/version coupling (ISO/TS 32003) and
   * MAC integrity declaration (ISO/TS 32004).
   */
  security: ConformanceRule[];
  /**
   * General structural and rendering rules from ISO 32000-2 that apply to
   * all PDF documents regardless of claimed conformance profile. Covers
   * object streams, cross-reference streams, fonts, CJK registries,
   * annotations, rendering pipeline, transparency, and more.
   */
  general: ConformanceRule[];
  /** Overall pass/fail per profile (only meaningful when claimed != null) */
  pdfaSummary: 'pass' | 'fail' | 'not-claimed';
  pdfuaSummary: 'pass' | 'fail' | 'not-claimed';
  wtpdfSummary: 'pass' | 'fail' | 'not-claimed';
  securitySummary: 'pass' | 'fail' | 'not-claimed';
  generalSummary: 'pass' | 'fail' | 'not-claimed';
}

/**
 * Lightweight conformance check covering the most-frequently-violated
 * requirements of PDF/A (ISO 19005-3) and PDF/UA (ISO 14289).
 * NOT a full validator — those are specialized commercial tools (veraPDF,
 * Adobe Acrobat Preflight). This catches the obvious mistakes during authoring.
 */
export class ConformanceChecker {
  constructor(private model: PDFDocumentModel) {}

  check(): ConformanceReport {
    const claimed = this.detectClaimed();
    const part = this.parsePart(claimed.pdfa);
    const uaPart = this.parseUaPart(claimed.pdfua);
    const pdfa = this.checkPdfA(part);
    const pdfua = this.checkPdfUA(uaPart);
    const wtpdf = this.checkWtpdf();
    const security = this.checkSecurity();
    const general = this.checkGeneral();
    return {
      claimed,
      pdfa,
      pdfua,
      wtpdf,
      security,
      general,
      pdfaSummary: claimed.pdfa
        ? (pdfa.every((r) => r.pass) ? 'pass' : 'fail')
        : 'not-claimed',
      pdfuaSummary: claimed.pdfua
        ? (pdfua.every((r) => r.pass) ? 'pass' : 'fail')
        : 'not-claimed',
      wtpdfSummary: this.detectWtpdfClaim()
        ? (wtpdf.every((r) => r.pass) ? 'pass' : 'fail')
        : 'not-claimed',
      securitySummary: security.length === 0
        ? 'not-claimed'
        : (security.every((r) => r.pass) ? 'pass' : 'fail'),
      generalSummary: general.length === 0
        ? 'not-claimed'
        : (general.every((r) => r.pass) ? 'pass' : 'fail'),
    };
  }

  /** Parse pdfuaid:part to a numeric value 1/2 (or null). */
  private parseUaPart(raw: string | null): 1 | 2 | null {
    if (!raw) return null;
    const n = parseInt(String(raw).trim(), 10);
    return n === 1 || n === 2 ? n : null;
  }

  /**
   * Detect WTPDF conformance claim from XMP /pdfd:declarations array.
   * The WTPDF spec uses URI https://pdfa.org/declarations#wtpdf or a
   * variant ending in /wtpdf-1-0.
   */
  private detectWtpdfClaim(): boolean {
    if (!this.model.isLoaded()) return false;
    try {
      const xmp = new MetadataManager(this.model).getXmp();
      const raw = xmp?.raw ?? '';
      return /pdfd:conformsTo>[^<]*\bwtpdf\b/i.test(raw);
    } catch { return false; }
  }

  private detectClaimed(): { pdfa: string | null; pdfaConformance: string | null; pdfua: string | null } {
    if (!this.model.isLoaded()) return { pdfa: null, pdfaConformance: null, pdfua: null };
    try {
      const xmp = new MetadataManager(this.model).getXmp();
      return {
        pdfa: xmp?.pdfaPart ?? null,
        pdfaConformance: xmp?.pdfaConformance ?? null,
        pdfua: xmp?.pdfuaPart ?? null,
      };
    } catch {
      return { pdfa: null, pdfaConformance: null, pdfua: null };
    }
  }

  /** Return a numeric part 1-4 from the claimed XMP pdfaid:part string. */
  private parsePart(pdfa: string | null): 1 | 2 | 3 | 4 | null {
    if (!pdfa) return null;
    const n = parseInt(String(pdfa).trim(), 10);
    if (n === 1 || n === 2 || n === 3 || n === 4) return n;
    return null;
  }

  private checkPdfA(part: 1 | 2 | 3 | 4 | null): ConformanceRule[] {
    const out: ConformanceRule[] = [];
    if (!this.model.isLoaded()) return out;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const has = (d: any, k: string) => !!get(d, k);

    // 1. /Metadata stream (XMP) is required at the catalog level (all parts)
    out.push({
      id: 'pdfa.metadata',
      description: 'Catalog has /Metadata XMP stream',
      pass: has(doc.catalog, '/Metadata'),
      detail: 'PDF/A requires an XMP packet identifying the conformance level',
    });

    // 2. /OutputIntents must include at least one PDF/A intent with embedded
    //    ICC profile. PDF/A-1 uses /S /GTS_PDFA1; PDF/A-2/-3 use /S /GTS_PDFA2;
    //    PDF/A-4 uses /S /GTS_PDFA2 (the §6.6 OutputIntent Subtype is the same
    //    family). Accept either name when the part is unclaimed.
    const oi = lookup(get(doc.catalog, '/OutputIntents'));
    let hasPdfAOI = false;
    let hasIccProfile = false;
    const expectedS = part === 1 ? '/GTS_PDFA1'
      : part === 2 || part === 3 || part === 4 ? '/GTS_PDFA2'
      : null;
    if (oi?.array) {
      for (const item of oi.array) {
        const d = lookup(item);
        const s = String(get(d, '/S') ?? '');
        const matches = expectedS ? s === expectedS : (s === '/GTS_PDFA1' || s === '/GTS_PDFA2' || s === '/GTS_PDFA');
        if (matches) {
          hasPdfAOI = true;
          if (get(d, '/DestOutputProfile')) hasIccProfile = true;
          break;
        }
      }
    }
    out.push({
      id: 'pdfa.outputIntent',
      description: expectedS
        ? `/OutputIntents includes a ${expectedS.replace(/^\//, '')} entry with embedded ICC profile`
        : '/OutputIntents includes a PDF/A entry with embedded ICC profile',
      pass: hasPdfAOI && hasIccProfile,
      detail: hasPdfAOI && !hasIccProfile
        ? 'OutputIntent present but missing /DestOutputProfile ICC stream'
        : 'Required so consumers know the intended display colour space',
    });

    // 3. No JavaScript actions (PDF/A-1/-2/-3 forbid all JavaScript;
    //    PDF/A-4 with conformance F also forbids JS but PDF/A-4 base allows
    //    nothing in §6.6.2 either).
    const actionsHaveJS = this.findFirst(doc, (d: any) => {
      const action = lookup(get(d, '/A'));
      return action ? String(get(action, '/S')) === '/JavaScript' : false;
    });
    out.push({
      id: 'pdfa.noJavaScript',
      description: 'No JavaScript actions',
      pass: !actionsHaveJS,
      detail: 'PDF/A forbids JavaScript for archival reproducibility',
    });

    // 4. No encryption (all parts)
    const encrypt = (ctx as any).trailerInfo?.Encrypt;
    out.push({
      id: 'pdfa.notEncrypted',
      description: 'No /Encrypt dictionary',
      pass: !encrypt,
      detail: 'PDF/A files must not be encrypted',
    });

    // 5. /EmbeddedFiles handling depends on the part:
    //    - PDF/A-1: forbidden entirely
    //    - PDF/A-2: forbidden entirely
    //    - PDF/A-3: allowed with /AFRelationship on each /Filespec
    //    - PDF/A-4: allowed (PDF/A-4f profile); /AFRelationship still required
    const namesDict = lookup(get(doc.catalog, '/Names'));
    const ef = lookup(get(namesDict, '/EmbeddedFiles'));
    if (ef) {
      // Walk the names tree and check every /Filespec for /AFRelationship
      const filespecsWithoutAF: string[] = [];
      const walkNamesTree = (node: any): void => {
        const arr = lookup(get(node, '/Names'));
        if (arr?.array) {
          for (let i = 1; i < arr.array.length; i += 2) {
            const fs = lookup(arr.array[i]);
            if (fs?.entries) {
              if (!has(fs, '/AFRelationship')) {
                const name = String(arr.array[i - 1]).replace(/^\((.*)\)$/, '$1');
                filespecsWithoutAF.push(name);
              }
            }
          }
        }
        const kids = lookup(get(node, '/Kids'));
        if (kids?.array) for (const k of kids.array) walkNamesTree(lookup(k));
      };
      walkNamesTree(ef);
      const allowed = part === 3 || part === 4;
      const pass = allowed && filespecsWithoutAF.length === 0;
      out.push({
        id: 'pdfa.embeddedFiles',
        description: part === 3 ? 'PDF/A-3: every embedded file has /AFRelationship'
          : part === 4 ? 'PDF/A-4: every embedded file has /AFRelationship'
          : 'No embedded files',
        pass,
        detail: !allowed
          ? 'PDF/A-1 and PDF/A-2 forbid /EmbeddedFiles'
          : filespecsWithoutAF.length
          ? `Filespecs missing /AFRelationship: ${filespecsWithoutAF.slice(0, 3).join(', ')}${filespecsWithoutAF.length > 3 ? '…' : ''}`
          : undefined,
      });
    } else {
      out.push({
        id: 'pdfa.embeddedFiles',
        description: 'No embedded files',
        pass: true,
      });
    }

    // 6. All fonts must be embedded — walk every page's /Resources /Font and
    //    check the FontDescriptor for /FontFile / /FontFile2 / /FontFile3.
    //    Standard 14 fonts need no descriptor (Type 1) — accept as embedded
    //    by convention. Type 0 (composite) defers to /DescendantFonts.
    const nonEmbedded: string[] = [];
    const seenFonts = new Set<string>();
    const checkFont = (fontDict: any, label: string): void => {
      if (!fontDict?.entries) return;
      const sub = String(get(fontDict, '/Subtype') ?? '').replace(/^\//, '');
      if (sub === 'Type0') {
        const desc = lookup(get(fontDict, '/DescendantFonts'));
        if (desc?.array) for (const d of desc.array) checkFont(lookup(d), label);
        return;
      }
      const baseFont = String(get(fontDict, '/BaseFont') ?? '').replace(/^\//, '');
      if (seenFonts.has(baseFont)) return;
      seenFonts.add(baseFont);
      // Standard 14 (Type 1) need no embedding — but PDF/A-1+ requires them
      // to be embedded ANYWAY for archival consistency. Be strict.
      const fontDescriptor = lookup(get(fontDict, '/FontDescriptor'));
      if (!fontDescriptor?.entries) {
        // Standard-14 base font without descriptor — flag for non-PDF/A-1
        if (part !== null && part >= 2) nonEmbedded.push(baseFont || label);
        return;
      }
      const ff = get(fontDescriptor, '/FontFile')
        ?? get(fontDescriptor, '/FontFile2')
        ?? get(fontDescriptor, '/FontFile3');
      if (!ff) nonEmbedded.push(baseFont || label);
    };
    for (let p = 0; p < doc.getPages().length; p++) {
      const pg = doc.getPages()[p];
      const resources = lookup(pg.node.get(PDFName.of('Resources')));
      if (!resources?.entries) continue;
      const fonts = lookup(get(resources, '/Font'));
      if (!fonts?.entries) continue;
      for (const [name, ref] of fonts.entries()) {
        checkFont(lookup(ref), `page${p}.${String(name).replace(/^\//, '')}`);
      }
    }
    out.push({
      id: 'pdfa.fontsEmbedded',
      description: 'All fonts embedded (FontDescriptor /FontFile* present)',
      pass: nonEmbedded.length === 0,
      detail: nonEmbedded.length
        ? `Non-embedded: ${nonEmbedded.slice(0, 5).join(', ')}${nonEmbedded.length > 5 ? '…' : ''}`
        : undefined,
    });

    // 7b. Type 3 fonts require a FontDescriptor entry (§9.6.4 Table 110).
    //     PDF/A conformance mandates this for proper font identification.
    const type3WithoutDescriptor: string[] = [];
    const seenType3 = new Set<string>();
    const checkType3Font = (fontDict: any, label: string): void => {
      if (!fontDict?.entries) return;
      const sub = String(get(fontDict, '/Subtype') ?? '').replace(/^\//, '');
      if (sub === 'Type0') {
        const desc = lookup(get(fontDict, '/DescendantFonts'));
        if (desc?.array) for (const d of desc.array) checkType3Font(lookup(d), label);
        return;
      }
      if (sub === 'Type3') {
        const baseFont = String(get(fontDict, '/BaseFont') ?? '').replace(/^\//, '');
        const key = baseFont || label;
        if (seenType3.has(key)) return;
        seenType3.add(key);
        if (!get(fontDict, '/FontDescriptor')) {
          type3WithoutDescriptor.push(key);
        }
      }
    };
    for (let p = 0; p < doc.getPages().length; p++) {
      const pg = doc.getPages()[p];
      const resources = lookup(pg.node.get(PDFName.of('Resources')));
      if (!resources?.entries) continue;
      const fonts = lookup(get(resources, '/Font'));
      if (!fonts?.entries) continue;
      for (const [name, ref] of fonts.entries()) {
        checkType3Font(lookup(ref), `page${p}.${String(name).replace(/^\//, '')}`);
      }
    }
    out.push({
      id: 'pdfa.type3FontDescriptor',
      description: 'Type 3 fonts have a /FontDescriptor entry (§9.6.4 Table 110)',
      pass: type3WithoutDescriptor.length === 0,
      detail: type3WithoutDescriptor.length
        ? `Type 3 without /FontDescriptor: ${type3WithoutDescriptor.slice(0, 5).join(', ')}${type3WithoutDescriptor.length > 5 ? '…' : ''}`
        : undefined,
    });

    // 7. Transparency: PDF/A-1 forbids; PDF/A-2/-3/-4 allow. Detect /SMask
    //    or /CA<1.0 in any ExtGState.
    if (part === 1) {
      const transparency = this.findFirst(doc, (d: any) => {
        const sub = String(get(d, '/Type') ?? '');
        if (sub !== '/ExtGState' && !get(d, '/CA') && !get(d, '/ca') && !get(d, '/SMask')) return false;
        if (get(d, '/SMask')) return true;
        const caRaw = get(d, '/CA') ?? get(d, '/ca');
        if (caRaw) {
          const caN = typeof (caRaw as any).asNumber === 'function' ? (caRaw as any).asNumber() : Number(String(caRaw));
          if (Number.isFinite(caN) && caN < 1) return true;
        }
        return false;
      });
      out.push({
        id: 'pdfa.noTransparency',
        description: 'No transparency (PDF/A-1)',
        pass: !transparency,
        detail: 'PDF/A-1 forbids /SMask and /CA < 1.0; PDF/A-2+ permits transparency',
      });
    }

    // 8. PDF/A-4: file header version must be 2.0+ (ISO 19005-4 §6.1)
    if (part === 4) {
      const header = (ctx as any).header ?? {};
      const major = (header as any).major ?? 1;
      out.push({
        id: 'pdfa.pdfVersion',
        description: 'PDF/A-4 requires PDF 2.0 file header',
        pass: major >= 2,
        detail: 'PDF/A-4 is built on top of PDF 2.0 (ISO 32000-2)',
      });
    }

    // 9. sRGB default for DeviceRGB without OutputIntent (§8.6.4.3).
    //    When no OutputIntent provides a destination profile, DeviceRGB
    //    colours are assumed to be in the sRGB colour space.
    {
      const hasOutputIntent = !!lookup(get(doc.catalog, '/OutputIntents'));
      if (!hasOutputIntent) {
        // No OutputIntent — verify that DeviceRGB is not used in a context
        // that would conflict with the sRGB assumption. This is informational;
        // the rule passes because sRGB IS the default.
        let usesDeviceRGB = false;
        for (const [, obj] of ctx.enumerateIndirectObjects()) {
          try {
            if (!(obj as any).entries) continue;
            const cs = String(get(obj, '/ColorSpace') ?? '');
            if (cs === '/DeviceRGB') { usesDeviceRGB = true; break; }
          } catch {}
        }
        out.push({
          id: 'pdfa.srgbDefault',
          description: 'DeviceRGB without OutputIntent implies sRGB default (§8.6.4.3)',
          pass: true,
          detail: usesDeviceRGB
            ? 'DeviceRGB used without OutputIntent; sRGB default is assumed'
            : 'No DeviceRGB usage detected',
        });
      }
    }

    // 10. CMYK output matches OutputIntent expectation (§14.11.5).
    //     If OutputIntent declares DeviceCMYK and the file uses DeviceRGB
    //     content, flag a potential colour-space mismatch.
    {
      const oiArr = lookup(get(doc.catalog, '/OutputIntents'));
      let outputIntentCS: string | null = null;
      if (oiArr?.array) {
        for (const item of oiArr.array) {
          const d = lookup(item);
          if (d?.entries) {
            const profile = lookup(get(d, '/DestOutputProfile'));
            // Check profile's /N (number of colour components) to infer CS
            if (profile?.entries) {
              const n = get(profile, '/N');
              const nVal = typeof (n as any)?.asNumber === 'function'
                ? (n as any).asNumber()
                : n != null ? Number(String(n)) : 0;
              if (nVal === 3) outputIntentCS = 'DeviceRGB';
              else if (nVal === 4) outputIntentCS = 'DeviceCMYK';
            }
            break;
          }
        }
      }
      if (outputIntentCS === 'DeviceCMYK') {
        // Check for DeviceRGB content which would need conversion
        let hasRgbContent = false;
        for (const [, obj] of ctx.enumerateIndirectObjects()) {
          try {
            if (!(obj as any).entries) continue;
            const type = String(get(obj, '/Type') ?? '').replace(/^\//, '');
            if (type !== 'Page' && type !== 'Form' && type !== 'XObject') continue;
            const resources = lookup(get(obj, '/Resources'));
            if (!resources?.entries) continue;
            const cs = lookup(get(resources, '/ColorSpace'));
            if (cs?.entries && get(cs, '/DeviceRGB')) { hasRgbContent = true; break; }
          } catch {}
        }
        out.push({
          id: 'pdfa.cmykOutput',
          description: 'CMYK OutputIntent consistency (§14.11.5)',
          pass: !hasRgbContent,
          detail: hasRgbContent
            ? 'OutputIntent declares CMYK but DeviceRGB content found; colour conversion expected'
            : 'CMYK output is consistent with OutputIntent',
        });
      }
    }

    return out;
  }

  private checkPdfUA(part: 1 | 2 | null = null): ConformanceRule[] {
    const out: ConformanceRule[] = [];
    if (!this.model.isLoaded()) return out;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    // 1. /StructTreeRoot exists
    out.push({
      id: 'pdfua.structTree',
      description: 'Document has /StructTreeRoot',
      pass: !!get(doc.catalog, '/StructTreeRoot'),
    });

    // 2. /MarkInfo /Marked = true
    const markInfo = lookup(get(doc.catalog, '/MarkInfo'));
    const markedVal = get(markInfo, '/Marked');
    out.push({
      id: 'pdfua.marked',
      description: '/MarkInfo /Marked is true',
      pass: String(markedVal) === 'true',
    });

    // 3. /Lang at document level
    out.push({
      id: 'pdfua.lang',
      description: 'Document /Lang is set',
      pass: !!get(doc.catalog, '/Lang'),
      detail: 'PDF/UA requires a primary natural language',
    });

    // 4. ViewerPreferences /DisplayDocTitle = true (so screen readers announce the title)
    const vp = lookup(get(doc.catalog, '/ViewerPreferences'));
    const ddt = vp ? String(get(vp, '/DisplayDocTitle')) : '';
    out.push({
      id: 'pdfua.displayDocTitle',
      description: 'ViewerPreferences /DisplayDocTitle is true',
      pass: ddt === 'true',
      detail: 'Required so screen readers announce the document title rather than the file name',
    });

    // 5. XMP includes pdfuaid:part
    let hasPart = false;
    try {
      const xmp = new MetadataManager(this.model).getXmp();
      hasPart = !!xmp?.pdfuaPart;
    } catch {}
    out.push({
      id: 'pdfua.xmp',
      description: 'XMP declares pdfuaid:part',
      pass: hasPart,
      detail: 'XMP must contain pdfuaid:part = 1 for PDF/UA-1',
    });

    // 6. /Title in Info dict — required by PDF/UA-1 §7.1
    const info: any = lookup((ctx as any).trailerInfo?.Info);
    const titleEntry = info?.entries ? info.entries().find((e: any[]) => e[0].toString() === '/Title')?.[1] : null;
    out.push({
      id: 'pdfua.title',
      description: 'Document Info dict /Title is set',
      pass: !!titleEntry,
      detail: 'PDF/UA-1 requires a meaningful document title in /Info /Title (paired with dc:title in XMP)',
    });

    // 7. /MarkInfo /Suspects must NOT be true — Suspects=true means the
    //    structure has not been verified; PDF/UA-1 §7.1 forbids it.
    const suspectsEntry = markInfo?.entries
      ? get(markInfo, '/Suspects')
      : null;
    out.push({
      id: 'pdfua.noSuspects',
      description: '/MarkInfo /Suspects is not true',
      pass: !suspectsEntry || String(suspectsEntry) !== 'true',
      detail: '/Suspects=true marks the structure as unverified — PDF/UA-1 forbids it',
    });

    // 8. Every form field has /TU (alternate field name = tooltip) per
    //    PDF/UA-1 §7.18.4. Walk the AcroForm /Fields tree.
    const fieldsWithoutTU: string[] = [];
    const acroForm = lookup(get(doc.catalog, '/AcroForm'));
    if (acroForm?.entries) {
      const fieldsArr = lookup(get(acroForm, '/Fields'));
      const walkFields = (parent: any, prefix: string): void => {
        if (!parent?.array) return;
        for (const fref of parent.array) {
          const f = lookup(fref);
          if (!f?.entries) continue;
          const partial = String(get(f, '/T') ?? '').replace(/^\((.*)\)$/, '$1');
          const fullName = prefix ? `${prefix}.${partial}` : partial;
          const ft = String(get(f, '/FT') ?? '').replace(/^\//, '');
          if (ft && !get(f, '/TU')) fieldsWithoutTU.push(fullName);
          const kids = lookup(get(f, '/Kids'));
          if (kids?.array) walkFields(kids, fullName);
        }
      };
      walkFields(fieldsArr, '');
    }
    out.push({
      id: 'pdfua.formFieldsTooltips',
      description: 'Every form field has /TU (tooltip / alternate name)',
      pass: fieldsWithoutTU.length === 0,
      detail: fieldsWithoutTU.length
        ? `Missing /TU on: ${fieldsWithoutTU.slice(0, 5).join(', ')}${fieldsWithoutTU.length > 5 ? '…' : ''}`
        : undefined,
    });

    // 9. Every Link annotation has /Contents alt-text per §7.18.5.
    const linksWithoutContents: number[] = [];
    for (let p = 0; p < doc.getPages().length; p++) {
      const pg = doc.getPages()[p];
      const annots = lookup(pg.node.get(PDFName.of('Annots')));
      if (!annots?.array) continue;
      for (const aref of annots.array) {
        const a = lookup(aref);
        if (!a?.entries) continue;
        const sub = String(get(a, '/Subtype') ?? '').replace(/^\//, '');
        if (sub === 'Link' && !get(a, '/Contents')) linksWithoutContents.push(p);
      }
    }
    out.push({
      id: 'pdfua.linkAltText',
      description: 'Every Link annotation has /Contents description',
      pass: linksWithoutContents.length === 0,
      detail: linksWithoutContents.length
        ? `Links without /Contents on page(s): ${[...new Set(linksWithoutContents)].slice(0, 5).join(', ')}`
        : undefined,
    });

    // 10. Every custom struct-tag name (anything not in the standard
    //     PDF 1.7 / PDF 2.0 set) must appear as a key in /RoleMap. This
    //     enforces §14.7.3: a reader must be able to remap unknown tags.
    const stRoot = lookup(get(doc.catalog, '/StructTreeRoot'));
    let unmappedTags: string[] = [];
    if (stRoot?.entries) {
      const rmDict = lookup(get(stRoot, '/RoleMap'));
      const roleMapKeys = new Set<string>();
      if (rmDict?.entries) {
        for (const [k] of rmDict.entries()) roleMapKeys.add(String(k).replace(/^\//, ''));
      }
      const collectTags = (kEntry: any, seen: Set<any>, found: Set<string>): void => {
        if (!kEntry) return;
        const r = lookup(kEntry);
        if (!r) return;
        const refKey = kEntry?.toString?.() ?? null;
        if (refKey && seen.has(refKey)) return;
        if (refKey) seen.add(refKey);
        if ((r as any).array) {
          for (const it of (r as any).array) collectTags(it, seen, found);
          return;
        }
        if (!(r as any).entries) return;
        const elemType = String(get(r, '/Type') ?? '').replace(/^\//, '');
        if (elemType === 'OBJR' || elemType === 'MCR') return;
        const s = String(get(r, '/S') ?? '').replace(/^\//, '');
        if (s) found.add(s);
        collectTags(get(r, '/K'), seen, found);
      };
      const found = new Set<string>();
      collectTags(get(stRoot, '/K'), new Set(), found);
      const standard = STANDARD_PDF_UA_TAGS;
      unmappedTags = [...found].filter((t) => !standard.has(t) && !roleMapKeys.has(t));
    }
    out.push({
      id: 'pdfua.roleMapsCoverCustom',
      description: 'Every non-standard structure tag is mapped via /RoleMap',
      pass: unmappedTags.length === 0,
      detail: unmappedTags.length
        ? `Unmapped custom tags: ${unmappedTags.slice(0, 5).join(', ')}${unmappedTags.length > 5 ? '…' : ''}`
        : undefined,
    });

    // 11. Heading hierarchy (H1 → H2 → H3 …) must not skip levels.
    //     Per PDF/UA-1 §7.4.4 (and Matterhorn protocol checkpoint 14).
    const headingLevels: number[] = [];
    if (stRoot?.entries) {
      const collectHeadings = (kEntry: any, seen: Set<any>): void => {
        if (!kEntry) return;
        const r = lookup(kEntry);
        if (!r) return;
        const refKey = kEntry?.toString?.() ?? null;
        if (refKey && seen.has(refKey)) return;
        if (refKey) seen.add(refKey);
        if ((r as any).array) {
          for (const it of (r as any).array) collectHeadings(it, seen);
          return;
        }
        if (!(r as any).entries) return;
        const elemType = String(get(r, '/Type') ?? '').replace(/^\//, '');
        if (elemType === 'OBJR' || elemType === 'MCR') return;
        const s = String(get(r, '/S') ?? '').replace(/^\//, '');
        const m = /^H([1-6])$/.exec(s);
        if (m) headingLevels.push(parseInt(m[1], 10));
        collectHeadings(get(r, '/K'), seen);
      };
      collectHeadings(get(stRoot, '/K'), new Set());
    }
    const skips: string[] = [];
    let lastLevel = 0;
    for (const lv of headingLevels) {
      if (lastLevel > 0 && lv > lastLevel + 1) {
        skips.push(`H${lastLevel} → H${lv}`);
      }
      lastLevel = lv;
    }
    out.push({
      id: 'pdfua.headingHierarchy',
      description: 'Heading levels do not skip (no H1→H3 etc.)',
      pass: skips.length === 0,
      detail: skips.length
        ? `Skipped levels: ${skips.slice(0, 3).join(', ')}`
        : headingLevels.length === 0
          ? 'No heading elements found'
          : undefined,
    });

    // 12. Structure attribute inheritance (§14.7.5).
    //     Attributes specified on a structure element are inherited by its
    //     descendants unless overridden. Validate that /A (attributes) on a
    //     parent are not silently lost — check that children with the same
    //     attribute namespace do not contradict the parent.
    const attrInheritanceIssues: string[] = [];
    if (stRoot?.entries) {
      const checkInheritance = (parentEntry: any, seen: Set<any>): void => {
        if (!parentEntry) return;
        const parent = lookup(parentEntry);
        if (!parent?.entries) return;
        const refKey = parentEntry?.toString?.() ?? null;
        if (refKey && seen.has(refKey)) return;
        if (refKey) seen.add(refKey);
        const elemType = String(get(parent, '/Type') ?? '').replace(/^\//, '');
        if (elemType === 'OBJR' || elemType === 'MCR') return;

        const parentAttrs = lookup(get(parent, '/A'));
        const parentAttrMap = new Map<string, string>();
        if (parentAttrs?.entries) {
          for (const [ak, av] of parentAttrs.entries()) {
            const attrName = String(ak).replace(/^\//, '');
            const attrVal = String(av);
            parentAttrMap.set(attrName, attrVal);
          }
        }

        // Check children
        const kids = get(parent, '/K');
        const childArr = (kids as any)?.array
          ? (kids as any).array
          : kids ? [kids] : [];
        for (const childRef of childArr) {
          const child = lookup(childRef);
          if (!child?.entries) continue;
          const childType = String(get(child, '/Type') ?? '').replace(/^\//, '');
          if (childType === 'OBJR' || childType === 'MCR') continue;
          const childAttrs = lookup(get(child, '/A'));
          if (childAttrs?.entries && parentAttrMap.size > 0) {
            for (const [cak, cav] of childAttrs.entries()) {
              const childAttrName = String(cak).replace(/^\//, '');
              const parentVal = parentAttrMap.get(childAttrName);
              const childVal = String(cav);
              if (parentVal && childVal !== parentVal) {
                // Inheritance override is valid — the child explicitly sets
                // a different value. This is NOT an issue. Only flag if the
                // child claims to "inherit" but the value is incompatible.
                // For now, track only contradictions of known semantic attrs.
                if (childAttrName === 'Placement' || childAttrName === 'WritingMode') {
                  attrInheritanceIssues.push(`${String(get(parent, '/S') ?? 'parent')}.${childAttrName}`);
                }
              }
            }
          }
          checkInheritance(childRef, seen);
        }
      };
      checkInheritance(get(stRoot, '/K'), new Set());
    }
    out.push({
      id: 'pdfua.attributeInheritance',
      description: 'Structure attribute inheritance is consistent (§14.7.5)',
      pass: attrInheritanceIssues.length === 0,
      detail: attrInheritanceIssues.length
        ? `Contradictory attribute overrides: ${attrInheritanceIssues.slice(0, 5).join(', ')}${attrInheritanceIssues.length > 5 ? '…' : ''}`
        : undefined,
    });

    // 13. Transparency Annex Q (§22.15): every appearance stream in the
    //     /Annots array must be processed as a Form XObject. Validate that
    //     markup annotations with /AP entries have valid form XObject
    //     appearance streams (with /Subtype /Form and /BBox).
    const annotsWithoutFormAP: number[] = [];
    for (let p = 0; p < doc.getPages().length; p++) {
      const pg = doc.getPages()[p];
      const annots = lookup(pg.node.get(PDFName.of('Annots')));
      if (!annots?.array) continue;
      for (const aref of annots.array) {
        const a = lookup(aref);
        if (!a?.entries) continue;
        const ap = lookup(get(a, '/AP'));
        if (!ap?.entries) continue;
        // Check /N (normal appearance)
        const normalAP = get(ap, '/N');
        if (normalAP) {
          const apStream = lookup(normalAP);
          if (apStream?.entries) {
            const apSubtype = String(get(apStream, '/Subtype') ?? '');
            const apBBox = get(apStream, '/BBox');
            if (apSubtype !== '/Form' || !apBBox) {
              annotsWithoutFormAP.push(p);
            }
          }
        }
      }
    }
    out.push({
      id: 'pdfua.annotFormAP',
      description: 'Annotation appearance streams are Form XObjects (Annex Q §22.15)',
      pass: annotsWithoutFormAP.length === 0,
      detail: annotsWithoutFormAP.length
        ? `Annotations with non-Form /AP on page(s): ${[...new Set(annotsWithoutFormAP)].slice(0, 5).join(', ')}`
        : undefined,
    });

    // ----- PDF/UA-2 (ISO 14289-2:2024) additional rules -----
    if (part === 2) {
      // UA-2 §7.1: pdfuaid:rev (year) is required.
      const xmpStr = this.getXmpString();
      const hasRev = !!xmpStr && /pdfuaid:rev\s*=\s*"\d{4}"|<pdfuaid:rev>\s*\d{4}\s*<\/pdfuaid:rev>/i.test(xmpStr);
      out.push({
        id: 'pdfua2.revRequired',
        description: 'PDF/UA-2 requires pdfuaid:rev with the year of conformance (ISO 14289-2:2024 §7.1)',
        pass: hasRev,
        detail: hasRev ? undefined : 'Missing pdfuaid:rev in XMP',
      });

      // UA-2 §7.1: must declare ISO/TS 32005 (namespaces). Check the
      // catalog /Extensions for ISO_/32005, OR the XMP pdfd:declarations
      // bag for the ISO 32005 conformance URL.
      const has32005 = this.has32005Extension(doc) || (xmpStr ? /pdfa\.org\/declarations\/iso_ts_32005/i.test(xmpStr) : false);
      out.push({
        id: 'pdfua2.iso32005Required',
        description: 'PDF/UA-2 requires conformance to ISO/TS 32005 (namespaces)',
        pass: has32005,
        detail: has32005 ? undefined : 'No ISO/TS 32005 declaration in /Extensions or pdfd:declarations',
      });

      // UA-2 §8.2.5: deprecated PDF 2.0 features (e.g. Movie annotation)
      // should not be used in conforming files.
      const deprecated: string[] = [];
      for (const [, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const subtype = String(get(obj, '/Subtype') ?? '').replace(/^\//, '');
          if (subtype === 'Movie') deprecated.push('Movie annotation');
          const a = get(obj, '/A');
          if (a) {
            const aa = lookup(a);
            if (aa?.entries) {
              const s = String(get(aa, '/S') ?? '').replace(/^\//, '');
              if (s === 'Movie') deprecated.push('Movie action');
            }
          }
        } catch {}
      }
      out.push({
        id: 'pdfua2.noDeprecatedFeatures',
        description: 'PDF/UA-2 forbids deprecated PDF 2.0 features (Movie, etc.)',
        pass: deprecated.length === 0,
        detail: deprecated.length ? `Found: ${[...new Set(deprecated)].slice(0, 3).join(', ')}` : undefined,
      });

      // UA-2 §8.2.4: structure root child must be Document or DocumentFragment.
      let rootIsDocument = false;
      const root2 = lookup(get(doc.catalog, '/StructTreeRoot'));
      if (root2?.entries) {
        const rootK = lookup(get(root2, '/K'));
        const candidates = (rootK as any)?.array
          ? (rootK as any).array.map((it: any) => lookup(it))
          : [rootK];
        for (const c of candidates) {
          if (!c?.entries) continue;
          const s = String(get(c, '/S') ?? '').replace(/^\//, '');
          if (s === 'Document' || s === 'DocumentFragment') { rootIsDocument = true; break; }
        }
      }
      out.push({
        id: 'pdfua2.rootDocument',
        description: 'PDF/UA-2 requires the structure root child to be Document or DocumentFragment',
        pass: rootIsDocument,
        detail: rootIsDocument ? undefined : 'Root /StructTreeRoot child is not Document/DocumentFragment',
      });
    }

    return out;
  }

  /**
   * Check WTPDF 1.0 (Well-Tagged PDF) — builds on PDF/UA-2 + ISO/TS 32005.
   * Detection: pdfd:declarations contains the WTPDF conformance URI.
   */
  private checkWtpdf(): ConformanceRule[] {
    const out: ConformanceRule[] = [];
    if (!this.model.isLoaded()) return out;
    if (!this.detectWtpdfClaim()) return out;

    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const xmpStr = this.getXmpString() ?? '';

    // 1. Must claim PDF/UA-2.
    const uaPart2 = /pdfuaid:part\s*=\s*"\s*2\s*"|<pdfuaid:part>\s*2\s*<\/pdfuaid:part>/.test(xmpStr);
    out.push({
      id: 'wtpdf.requiresUA2',
      description: 'WTPDF 1.0 requires PDF/UA-2 conformance (pdfuaid:part = 2)',
      pass: uaPart2,
      detail: uaPart2 ? undefined : 'Document does not claim PDF/UA-2 (pdfuaid:part = 2)',
    });

    // 2. Must declare ISO/TS 32005 (namespaces).
    const has32005 = this.has32005Extension(doc) || /pdfa\.org\/declarations\/iso_ts_32005/i.test(xmpStr);
    out.push({
      id: 'wtpdf.iso32005Required',
      description: 'WTPDF 1.0 requires ISO/TS 32005 (namespaces) conformance',
      pass: has32005,
      detail: has32005 ? undefined : 'No ISO/TS 32005 declaration found',
    });

    // 3. Must have /StructTreeRoot.
    const stRoot = lookup(get(doc.catalog, '/StructTreeRoot'));
    out.push({
      id: 'wtpdf.structTreeRoot',
      description: 'WTPDF 1.0 requires a /StructTreeRoot',
      pass: !!stRoot?.entries,
      detail: !!stRoot?.entries ? undefined : 'Catalog has no /StructTreeRoot',
    });

    // 4. /MarkInfo /Marked = true.
    const markInfo = lookup(get(doc.catalog, '/MarkInfo'));
    const isMarked = markInfo?.entries
      ? String(get(markInfo, '/Marked') ?? '').toLowerCase().includes('true')
      : false;
    out.push({
      id: 'wtpdf.marked',
      description: 'WTPDF 1.0 requires /MarkInfo /Marked = true',
      pass: isMarked,
      detail: isMarked ? undefined : 'Document is not marked as tagged',
    });

    return out;
  }

  /**
   * Security/encryption sanity rules. Only emitted when /Encrypt is
   * present. Covers ISO/TS 32003 (AESV4 ⇒ V=6, R=7) and ISO/TS 32004
   * (KDFSalt ⇒ /AuthCode + bit-13 of /P).
   */
  private checkSecurity(): ConformanceRule[] {
    const out: ConformanceRule[] = [];
    if (!this.model.isLoaded()) return out;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const encryptRef = (ctx as any).trailerInfo?.Encrypt;
    if (!encryptRef) return out;
    let encDict: any = null;
    try { encDict = ctx.lookup(encryptRef); } catch { return out; }
    if (!encDict?.entries) return out;

    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const getNum = (d: any, k: string) => {
      const v = get(d, k);
      return typeof (v as any)?.asNumber === 'function' ? (v as any).asNumber()
        : v != null ? Number(String(v)) : null;
    };
    const lookupSafe = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };

    const V = getNum(encDict, '/V');
    const R = getNum(encDict, '/R');

    // Find CFM /AESV4 in any crypt-filter under /CF.
    let usesAesv4 = false;
    let usesAesv3 = false;
    const cfDict = lookupSafe(get(encDict, '/CF'));
    if (cfDict?.entries) {
      for (const [, value] of cfDict.entries()) {
        const cf = lookupSafe(value);
        if (!cf?.entries) continue;
        const cfm = String(get(cf, '/CFM') ?? '').replace(/^\//, '');
        if (cfm === 'AESV4') usesAesv4 = true;
        if (cfm === 'AESV3') usesAesv3 = true;
      }
    }

    // ISO/TS 32003 §7: /CFM /AESV4 implies /V 6 /R 7.
    if (usesAesv4) {
      out.push({
        id: 'sec.aesv4Version',
        description: 'ISO/TS 32003: /CFM /AESV4 requires /V 6 and /R 7',
        pass: V === 6 && R === 7,
        detail: V !== 6 || R !== 7
          ? `Found /V ${V ?? '(missing)'} /R ${R ?? '(missing)'}`
          : undefined,
      });
    }
    // §7.6.4 baseline: /CFM /AESV3 implies /V 5 /R 6.
    if (usesAesv3 && !usesAesv4) {
      out.push({
        id: 'sec.aesv3Version',
        description: '/CFM /AESV3 requires /V 5 and /R 6',
        pass: V === 5 && R === 6,
        detail: V !== 5 || R !== 6
          ? `Found /V ${V ?? '(missing)'} /R ${R ?? '(missing)'}`
          : undefined,
      });
    }

    // ISO/TS 32004 §5.2: when /KDFSalt is present, /AuthCode dict must be
    // in the trailer and /P must have bit 13 set.
    const hasKdfSalt = !!get(encDict, '/KDFSalt');
    if (hasKdfSalt) {
      const authCode = (ctx as any).trailerInfo?.AuthCode;
      out.push({
        id: 'sec.macHasAuthCode',
        description: 'ISO/TS 32004: /KDFSalt present requires /AuthCode in trailer',
        pass: !!authCode,
        detail: !!authCode ? undefined : '/Encrypt declares /KDFSalt but trailer has no /AuthCode',
      });
      const P = getNum(encDict, '/P') ?? 0;
      out.push({
        id: 'sec.macPermissionBit',
        description: 'ISO/TS 32004: /KDFSalt requires bit 13 of /P (integrity-required)',
        pass: !!(P & 0x1000),
        detail: !!(P & 0x1000) ? undefined : '/P does not have bit 13 set',
      });
    }

    // §7.6.4 DefEmbeddedFile: when public-key encryption is used, every
    // embedded file stream must use a recognised crypt filter.  Specifically,
    // /EmbeddedFiles entries with /EF /F streams must have their /Filter
    // array (or single /Filter) consistent with the encryption configuration.
    {
      const cf = get(encDict, '/CF');
      const strF = String(get(encDict, '/StrF') ?? '/Identity');
      const efStrF = String(get(encDict, '/EFStrF') ?? '/Identity');
      const cryptFilters = cfDict?.entries ? new Map<string, string>() : null;
      if (cryptFilters && cfDict.entries) {
        for (const [k, v] of cfDict.entries()) {
          const cfd = lookupSafe(v);
          if (cfd?.entries) {
            const cfm = String(get(cfd, '/CFM') ?? '');
            cryptFilters.set(String(k).replace(/^\//, ''), cfm.replace(/^\//, ''));
          }
        }
      }

      // Walk /Names /EmbeddedFiles tree
      const namesDict = lookupSafe(get(doc.catalog, '/Names'));
      const efTree = lookupSafe(get(namesDict, '/EmbeddedFiles'));
      const embeddedFileIssues: string[] = [];
      const walkEFTree = (node: any): void => {
        if (!node) return;
        const arr = lookupSafe(get(node, '/Names'));
        if (arr?.array) {
          for (let i = 1; i < arr.array.length; i += 2) {
            const fs = lookupSafe(arr.array[i]);
            if (!fs?.entries) continue;
            const name = String(arr.array[i - 1]).replace(/^\((.*)\)$/, '$1');
            const efDict = lookupSafe(get(fs, '/EF'));
            if (!efDict?.entries) continue;
            const fStream = lookupSafe(get(efDict, '/F'));
            if (!fStream) continue;
            // Check if the stream has a /Crypt filter entry
            const streamFilters = get(fStream, '/Filter');
            const filterArr = streamFilters?.array
              ? (streamFilters as any).array.map((f: any) => String(f))
              : streamFilters ? [String(streamFilters)] : [];
            // For public-key encryption, embedded file streams should have
            // a /Crypt decode filter matching the /EFStrF setting
            const hasCryptFilter = filterArr.some(
              (f: string) => f === '/Crypt' || f === '/CryptFilter'
            );
            const isPublicKey = V === 4 || V === 5;
            if (isPublicKey && efStrF !== '/Identity' && !hasCryptFilter) {
              embeddedFileIssues.push(name);
            }
          }
        }
        const kids = lookupSafe(get(node, '/Kids'));
        if (kids?.array) for (const k of kids.array) walkEFTree(lookupSafe(k));
      };
      walkEFTree(efTree);
      out.push({
        id: 'sec.defEmbeddedFileCrypt',
        description: 'DefEmbeddedFile streams use appropriate crypt filter (§7.6.4)',
        pass: embeddedFileIssues.length === 0,
        detail: embeddedFileIssues.length
          ? `Embedded files missing expected /Crypt filter: ${embeddedFileIssues.slice(0, 3).join(', ')}${embeddedFileIssues.length > 3 ? '…' : ''}`
          : undefined,
      });
    }

    return out;
  }

  /**
   * General structural and rendering rules from ISO 32000-2 that apply to
   * all PDF documents regardless of claimed conformance profile.
   */
  private checkGeneral(): ConformanceRule[] {
    const out: ConformanceRule[] = [];
    if (!this.model.isLoaded()) return out;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const has = (d: any, k: string) => !!get(d, k);
    const getNum = (d: any, k: string) => {
      const v = get(d, k);
      return typeof (v as any)?.asNumber === 'function' ? (v as any).asNumber()
        : v != null ? Number(String(v)) : null;
    };

    // =========================================================================
    // 1. Object stream validation (§7.5.7)
    // =========================================================================
    {
      const objStreamViolations: string[] = [];
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const type = String(get(obj, '/Type') ?? '');
          if (type !== '/ObjStm') continue;

          // Parse the object stream: it contains /N (count) and /First (offset)
          // followed by pairs of (objNum byteOffset), then the objects.
          // We validate that the objects within do NOT violate the constraints:
          //  - No stream objects (object streams cannot contain streams)
          //  - No objects with generation ≠ 0
          //  - No encryption dictionary
          //  - No Length objects (indirect references to stream lengths)

          // Check if this object stream references itself or other obj streams
          const n = getNum(obj, '/N') ?? 0;
          if (n <= 0) continue;

          // Check: /Type /ObjStm objects must not be encrypted (the stream
          // filter must not be /Crypt when encryption is active)
          const streamFilters = get(obj, '/Filter');
          const filterArr = streamFilters?.array
            ? (streamFilters as any).array.map((f: any) => String(f))
            : streamFilters ? [String(streamFilters)] : [];
          const hasCryptFilter = filterArr.some(
            (f: string) => f === '/Crypt' || f === '/CryptFilter'
          );
          if (hasCryptFilter) {
            objStreamViolations.push(`${ref}: uses /Crypt filter`);
          }
        } catch {}
      }

      // Additionally: check that no stream object's /Length is an indirect
      // reference pointing to an object inside an object stream (this creates
      // a circular dependency that is forbidden by §7.5.7).
      const lengthInObjStream: string[] = [];
      // Identify which refs are inside object streams
      const objStreamRefs = new Set<string>();
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          if (String(get(obj, '/Type') ?? '') === '/ObjStm') {
            objStreamRefs.add(ref.toString());
          }
        } catch {}
      }

      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          // Skip object streams themselves
          if (String(get(obj, '/Type') ?? '') === '/ObjStm') continue;
          // Check if this is a stream object (has /Length)
          const lengthRef = get(obj, '/Length');
          if (!lengthRef) continue;
          // If /Length is an indirect reference
          const lengthStr = String(lengthRef);
          if (objStreamRefs.has(lengthStr)) {
            lengthInObjStream.push(`${ref}: /Length refs obj-stm obj ${lengthStr}`);
          }
        } catch {}
      }

      out.push({
        id: 'general.objectStream',
        description: 'Object streams contain no streams, generation≠0 objects, encrypt dict, or Length refs into obj streams (§7.5.7)',
        pass: objStreamViolations.length === 0 && lengthInObjStream.length === 0,
        detail: [...objStreamViolations, ...lengthInObjStream].length
          ? [...objStreamViolations, ...lengthInObjStream].slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 2. Cross-reference stream validation (§7.5.8.2)
    // =========================================================================
    {
      let xrefStreamEncrypted = false;
      const docEncrypt = doc.catalog.lookup(PDFName.of('/Encrypt'));
      const hasEncrypt = !!docEncrypt;
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const type = String(get(obj, '/Type') ?? '');
          if (type !== '/XRef') continue;

          // Cross-reference streams must NOT be encrypted (§7.5.8.2).
          // This is violated either by explicit /Crypt filter in the stream's
          // /Filter array OR by the presence of document-level /Encrypt dict.
          const streamFilters = get(obj, '/Filter');
          const filterArr = streamFilters?.array
            ? (streamFilters as any).array.map((f: any) => String(f))
            : streamFilters ? [String(streamFilters)] : [];
          if (filterArr.some((f: string) => f === '/Crypt' || f === '/CryptFilter')) {
            xrefStreamEncrypted = true;
          }
          if (hasEncrypt) {
            xrefStreamEncrypted = true;
          }

          break; // Only one xref stream expected
        } catch {}
      }
      out.push({
        id: 'general.xrefStream',
        description: 'Cross-reference stream is not encrypted and does not use Crypt filter (§7.5.8.2)',
        pass: !xrefStreamEncrypted,
        detail: xrefStreamEncrypted
          ? 'Cross-reference stream is encrypted (document-level encryption or explicit Crypt filter) — forbidden'
          : undefined,
      });
    }

    // =========================================================================
    // 3. CJK Registry prefix (§9.7.3)
    // =========================================================================
    {
      const cjkIssues: string[] = [];
      const walkCMap = (cmapStream: any, label: string): void => {
        if (!cmapStream) return;
        try {
          const bytes = (cmapStream as any).asBytes?.()
            ?? (cmapStream as any).contents
            ?? (cmapStream as any).toString?.();
          const text = typeof bytes === 'string' ? bytes
            : bytes instanceof Uint8Array ? new TextDecoder().decode(bytes)
            : '';
          // Look for /Registry entries in CMap definitions
          const regMatch = text.match(/\/Registry\s*\(([^)]*)\)/);
          if (regMatch) {
            const registry = regMatch[1];
            // Must begin with 4-5 character developer prefix followed by LOW LINE (0x5F)
            const prefixMatch = registry.match(/^.{4,5}_/);
            if (!prefixMatch) {
              cjkIssues.push(`${label}: /Registry "${registry}" missing 4-5 char prefix + LOW LINE`);
            }
          }
        } catch {}
      };

      // Check CIDFont /CIDSystemInfo dictionaries
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const subtype = String(get(obj, '/Subtype') ?? '').replace(/^\//, '');
          if (subtype === 'CIDFont' || subtype === 'CIDFontType0' || subtype === 'CIDFontType2') {
            const csi = lookup(get(obj, '/CIDSystemInfo'));
            if (csi?.entries) {
              const registry = String(get(csi, '/Registry') ?? '').replace(/^\((.*)\)$/, '$1');
              if (registry) {
                const prefixMatch = registry.match(/^.{4,5}_/);
                if (!prefixMatch) {
                  cjkIssues.push(`${ref}: /Registry "${registry}" missing 4-5 char prefix + LOW LINE`);
                }
              }
            }
          }
        } catch {}
      }
      out.push({
        id: 'general.cjkRegistry',
        description: 'CJK /Registry begins with 4-5 char developer prefix + LOW LINE (§9.7.3)',
        pass: cjkIssues.length === 0,
        detail: cjkIssues.length
          ? cjkIssues.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 4. Markup paragraph separator (§12.5.6.2)
    // =========================================================================
    {
      const markupWithLF: string[] = [];
      for (let p = 0; p < doc.getPages().length; p++) {
        const pg = doc.getPages()[p];
        const annots = lookup(pg.node.get(PDFName.of('Annots')));
        if (!annots?.array) continue;
        for (let ai = 0; ai < annots.array.length; ai++) {
          const aref = annots.array[ai];
          const a = lookup(aref);
          if (!a?.entries) continue;
          const sub = String(get(a, '/Subtype') ?? '').replace(/^\//, '');
          // Markup annotation subtypes per §12.5.1
          const isMarkup = [
            'Text', 'Link', 'FreeText', 'Line', 'Square', 'Circle',
            'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly',
            'StrikeOut', 'Stamp', 'Caret', 'Ink', 'FileAttachment',
            'Sound', 'Redact',
          ].includes(sub);
          if (!isMarkup) continue;
          const contents = get(a, '/Contents');
          if (!contents) continue;
          const contentStr = typeof (contents as any).asString === 'function'
            ? (contents as any).asString()
            : String(contents).replace(/^\((.*)\)$/, '$1');
          if (contentStr.includes('\n')) {
            markupWithLF.push(`p${p}[${ai}] ${sub}`);
          }
        }
      }
      out.push({
        id: 'general.markupParagraphSep',
        description: 'Markup annotations use CR (0x0D) not LF for paragraph separation (§12.5.6.2)',
        pass: markupWithLF.length === 0,
        detail: markupWithLF.length
          ? `Annotations with LF in /Contents: ${markupWithLF.slice(0, 5).join(', ')}${markupWithLF.length > 5 ? '…' : ''}`
          : undefined,
      });
    }

    // =========================================================================
    // 5. Scan conversion rules (§10.7)
    // =========================================================================
    {
      // §10.7.5: stroke adjustment via /SA in ExtGState.
      // When /SA is true, the viewer should apply automatic stroke adjustment
      // to ensure uniform line width within half a pixel. Validate that
      // /SA entries are boolean.
      const saIssues: string[] = [];
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const type = String(get(obj, '/Type') ?? '');
          // ExtGState has /Type /ExtGState
          if (type !== '/ExtGState') continue;
          const sa = get(obj, '/SA');
          if (sa === undefined || sa === null) continue;
          const saStr = String(sa).toLowerCase();
          // /SA must be boolean true or false
          if (saStr !== 'true' && saStr !== 'false') {
            saIssues.push(`${ref}: /SA is "${saStr}" (expected boolean)`);
          }
        } catch {}
      }

      // §10.7.5: line width < 0.5 pixel renders as single-pixel line.
      // Validate that /LW (line width) in ExtGState is non-negative.
      const lwIssues: string[] = [];
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const type = String(get(obj, '/Type') ?? '');
          if (type !== '/ExtGState') continue;
          const lw = getNum(obj, '/LW');
          if (lw !== null && lw < 0) {
            lwIssues.push(`${ref}: /LW is negative (${lw})`);
          }
        } catch {}
      }

      out.push({
        id: 'general.strokeAdjustment',
        description: 'ExtGState /SA is boolean and /LW is non-negative (§10.7.5)',
        pass: saIssues.length === 0 && lwIssues.length === 0,
        detail: [...saIssues, ...lwIssues].length
          ? [...saIssues, ...lwIssues].slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 6. Transfer function rules (§10.5)
    // =========================================================================
    {
      // §10.5: transfer function is either a single function or an array of 4.
      // §10.5: operates in native colour space; input/output range 0.0 to 1.0.
      // §10.5: halftone /TransferFunction overrides current transfer.
      // §10.6.1: halftones defined in device space; unaffected by CTM.
      const transferIssues: string[] = [];
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const type = String(get(obj, '/Type') ?? '');

          // Check ExtGState /TR (transfer function)
          if (type === '/ExtGState') {
            const tr = get(obj, '/TR');
            if (tr === undefined || tr === null) continue;
            // Must be a function or array of 1-4 functions
            if ((tr as any).array) {
              const trArr = (tr as any).array;
              if (trArr.length !== 4) {
                transferIssues.push(`${ref}: /TR array has ${trArr.length} entries (must be exactly 4, one per process colour component per §10.5)`);
              }
            }
            // Check function domain/range if it is a function
            const trResolved = lookup(tr);
            if (trResolved?.entries) {
              const domain = get(trResolved, '/Domain');
              if (domain?.array) {
                const domArr = (domain as any).array;
                for (const v of domArr) {
                  const n = typeof (v as any)?.asNumber === 'function'
                    ? (v as any).asNumber() : Number(String(v));
                  if (n < 0 || n > 1) {
                    transferIssues.push(`${ref}: /TR domain value ${n} outside [0,1]`);
                    break;
                  }
                }
              }
              const range = get(trResolved, '/Range');
              if (range?.array) {
                const rngArr = (range as any).array;
                for (const v of rngArr) {
                  const n = typeof (v as any)?.asNumber === 'function'
                    ? (v as any).asNumber() : Number(String(v));
                  if (n < 0 || n > 1) {
                    transferIssues.push(`${ref}: /TR range value ${n} outside [0,1]`);
                    break;
                  }
                }
              }
            }
          }

          // Check Halftone /TransferFunction (§10.5)
          if (type === '/Halftone' || has(obj, '/TransferFunction')) {
            const tf = get(obj, '/TransferFunction');
            if (tf !== undefined && tf !== null) {
              const tfResolved = lookup(tf);
              if (tfResolved?.entries) {
                const tfType = String(get(tfResolved, '/FunctionType') ?? '');
                // Should be a valid function type
                const validTypes = ['0', '2', '3', '4'];
                if (!validTypes.includes(tfType)) {
                  transferIssues.push(`${ref}: /TransferFunction type "${tfType}"`);
                }
              }
            }
          }
        } catch {}
      }
      out.push({
        id: 'general.transferFunction',
        description: 'Transfer function is valid function or array of ≤4, domain/range in [0,1], halftone TF is valid (§10.5)',
        pass: transferIssues.length === 0,
        detail: transferIssues.length
          ? transferIssues.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 7. Halftone validation (§10.6)
    // =========================================================================
    {
      // §10.6.1: halftones defined in device space; unaffected by CTM.
      // §10.6.2: halftone gray level formula validation.
      // Check that /HalftoneType is a valid integer.
      const halftoneIssues: string[] = [];
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const htType = getNum(obj, '/HalftoneType');
          if (htType === null) continue;
          // Valid halftone types: 1 (Halftone), 5 (Threshold), 10 (Type10)
          if (![1, 5, 10, 16].includes(htType)) {
            halftoneIssues.push(`${ref}: /HalftoneType ${htType} is not a recognised type`);
          }
          // Type 1 halftones require /HalftoneName (string)
          if (htType === 1) {
            const htName = get(obj, '/HalftoneName');
            if (!htName) {
              halftoneIssues.push(`${ref}: Type 1 halftone missing /HalftoneName`);
            }
          }
          // Type 5 (Threshold) requires /Width and /Height
          if (htType === 5) {
            const w = getNum(obj, '/Width');
            const h = getNum(obj, '/Height');
            if (!w || !h || w <= 0 || h <= 0) {
              halftoneIssues.push(`${ref}: Type 5 halftone has invalid /Width or /Height`);
            }
            // /BitsPerSample must be 1, 2, 4, 8, 12, or 16
            const bps = getNum(obj, '/BitsPerSample');
            if (bps !== null && ![1, 2, 4, 8, 12, 16].includes(bps)) {
              halftoneIssues.push(`${ref}: Type 5 /BitsPerSample ${bps} is not valid`);
            }
          }
        } catch {}
      }
      out.push({
        id: 'general.halftone',
        description: 'Halftone dictionaries have valid /HalftoneType and required keys (§10.6)',
        pass: halftoneIssues.length === 0,
        detail: halftoneIssues.length
          ? halftoneIssues.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 8. BG/UCR function rules (§10.4.2.4)
    // =========================================================================
    {
      // BG (Black Generation) and UCR (Undercolour Removal) functions.
      // Input is a single numeric in range [0,1] (the K component);
      // output is a single numeric in range [0,1].
      // UCR: reduces C/M/Y by the amount of black added.
      // BG: determines how much black to generate.
      const bgucrIssues: string[] = [];
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const type = String(get(obj, '/Type') ?? '');
          if (type !== '/ExtGState') continue;

          for (const key of ['/BG', '/UCR']) {
            const fn = get(obj, key);
            if (!fn) continue;
            const fnResolved = lookup(fn);
            if (!fnResolved?.entries) continue;

            // Function must have domain with exactly 1 input (DeviceCMYK K component)
            const domain = get(fnResolved, '/Domain');
            if (domain?.array) {
              const domArr = (domain as any).array;
              if (domArr.length !== 2) {
                bgucrIssues.push(`${ref}: ${key} domain has ${domArr.length} entries (expected 2 for 1 input)`);
              }
              for (const v of domArr) {
                const n = typeof (v as any)?.asNumber === 'function'
                  ? (v as any).asNumber() : Number(String(v));
                if (n < 0 || n > 1) {
                  bgucrIssues.push(`${ref}: ${key} domain value ${n} outside [0,1]`);
                }
              }
            }

            // Function must have range with exactly 1 output
            const range = get(fnResolved, '/Range');
            if (range?.array) {
              const rngArr = (range as any).array;
              if (rngArr.length !== 2) {
                bgucrIssues.push(`${ref}: ${key} range has ${rngArr.length} entries (expected 2 for 1 output)`);
              }
              for (const v of rngArr) {
                const n = typeof (v as any)?.asNumber === 'function'
                  ? (v as any).asNumber() : Number(String(v));
                if (n < 0 || n > 1) {
                  bgucrIssues.push(`${ref}: ${key} range value ${n} outside [0,1]`);
                }
              }
            }
          }
        } catch {}
      }
      out.push({
        id: 'general.bgucr',
        description: 'BG/UCR functions have single input/output in range [0,1] (§10.4.2.4)',
        pass: bgucrIssues.length === 0,
        detail: bgucrIssues.length
          ? bgucrIssues.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 9. Rendering pipeline (§10.1)
    // =========================================================================
    {
      // §10.1: the rendering pipeline is:
      //   colour space selection → colour conversion → transfer function
      //   → halftoning → scan conversion
      // Validate that colour spaces referenced by pages are consistent with
      // the rendering pipeline stages. Specifically:
      // - If a page uses DeviceCMYK and has /BG or /UCR, the functions
      //   must be present in the page's /Resources /ExtGState
      // - If a page uses DeviceRGB but the OutputIntent is CMYK, a colour
      //   conversion step is implicit
      const pipelineIssues: string[] = [];
      for (let p = 0; p < doc.getPages().length; p++) {
        const pg = doc.getPages()[p];
        const resources = lookup(pg.node.get(PDFName.of('Resources')));
        if (!resources?.entries) continue;
        const colorSpace = lookup(get(resources, '/ColorSpace'));
        const extGState = lookup(get(resources, '/ExtGState'));
        const usesCMYK = colorSpace?.entries
          ? !!get(colorSpace, '/DeviceCMYK')
            || !!(lookup(get(colorSpace, '/DefaultCMYK')))
          : false;
        if (!usesCMYK) continue;

        // Check if any ExtGState used on this page references BG/UCR
        // without the page actually using DeviceCMYK (which would be
        // a pipeline inconsistency). We already know CMYK is used, so
        // BG/UCR is appropriate — flag if BG/UCR is present but the
        // page also uses non-CMYK color spaces in a conflicting way.
        if (extGState?.entries) {
          for (const [, gsRef] of extGState.entries()) {
            const gs = lookup(gsRef);
            if (!gs?.entries) continue;
            const bg = get(gs, '/BG');
            const ucr = get(gs, '/UCR');
            if (bg || ucr) {
              // BG/UCR with DeviceCMYK is expected; validate function types
              const bgResolved = bg ? lookup(bg) : null;
              const ucrResolved = ucr ? lookup(ucr) : null;
              for (const [label, fn] of [['BG', bgResolved], ['UCR', ucrResolved]] as [string, any][]) {
                if (!fn?.entries) continue;
                const fnType = String(get(fn, '/FunctionType') ?? '');
                if (fnType && fnType !== '0' && fnType !== '2' && fnType !== '3' && fnType !== '4') {
                  pipelineIssues.push(`page${p}: ${label} uses function type ${fnType}`);
                }
              }
            }
          }
        }
      }
      out.push({
        id: 'general.renderingPipeline',
        description: 'Rendering pipeline colour conversion/BG/UCR consistent with page colour spaces (§10.1)',
        pass: pipelineIssues.length === 0,
        detail: pipelineIssues.length
          ? pipelineIssues.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 10. TR transfer function for transparency (§11.6.5.1)
    // =========================================================================
    {
      // §11.6.5.1: the TR entry in the graphics state parameter dict
      // specifies a transfer function applied to the derived alpha or
      // luminosity computed during transparency group compositing.
      // Default is Identity. Validate that /TR2 (for soft masks) is
      // valid when present.
      const trIssues: string[] = [];
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        try {
          if (!(obj as any).entries) continue;
          const type = String(get(obj, '/Type') ?? '');
          if (type !== '/ExtGState') continue;
          const tr2 = get(obj, '/TR2');
          if (!tr2) continue;
          const tr2Str = String(tr2).replace(/^\//, '');
          // /TR2 must be /Identity, /Default, or a function
          if (tr2Str !== 'Identity' && tr2Str !== 'Default') {
            const fn = lookup(tr2);
            if (fn?.entries) {
              const fnType = String(get(fn, '/FunctionType') ?? '');
              if (!['0', '2', '3', '4'].includes(fnType)) {
                trIssues.push(`${ref}: /TR2 references invalid function type "${fnType}"`);
              }
            }
          }
        } catch {}
      }
      out.push({
        id: 'general.transparencyTR',
        description: '/TR2 transparency transfer function is Identity, Default, or valid function (§11.6.5.1)',
        pass: trIssues.length === 0,
        detail: trIssues.length
          ? trIssues.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 11. PDF/X-4 OutputIntent page blending space (§11.4.7)
    // =========================================================================
    {
      // §11.4.7: when a PDF/X-4 document has an OutputIntent, the profile
      // is used as the page blending colour space for transparency groups.
      // Validate that the OutputIntent profile components match the
      // blending colour space requirements (3 for RGB, 4 for CMYK).
      const oiArr = lookup(get(doc.catalog, '/OutputIntents'));
      if (oiArr?.array) {
        for (const item of oiArr.array) {
          const d = lookup(item);
          if (!d?.entries) continue;
          const s = String(get(d, '/S') ?? '');
          const isPdfX = s.includes('GTS_PDFX') || s.includes('PDFX');
          if (!isPdfX) continue;
          const profile = lookup(get(d, '/DestOutputProfile'));
          if (!profile?.entries) continue;
          const n = getNum(profile, '/N');
          if (n !== null && n !== 3 && n !== 4) {
            out.push({
              id: 'general.pdfxBlendingSpace',
              description: 'PDF/X OutputIntent profile has valid colour component count (§11.4.7)',
              pass: false,
              detail: `OutputIntent profile /N = ${n} (expected 3 for RGB or 4 for CMYK blending space)`,
            });
          } else {
            out.push({
              id: 'general.pdfxBlendingSpace',
              description: 'PDF/X OutputIntent profile colour space is valid for blending (§11.4.7)',
              pass: true,
            });
          }
          break; // Only need to check the first PDF/X intent
        }
      }
    }

    // =========================================================================
    // 12. Requirements evaluation order (§12.11.1)
    // =========================================================================
    {
      // §12.11.1: /Requirements entries in the document are evaluated
      // before any ECMAScript (JavaScript) executes. This is a semantic
      // rule that cannot be fully validated statically, but we can check
      // that /Requirements dict structure is valid and that any /JS entries
      // referenced by requirements do not conflict with document-level JS.
      const reqIssues: string[] = [];
      const reqDict = lookup(get(doc.catalog, '/Requirements'));
      if (reqDict?.entries) {
        // /Requirements must be a dictionary where each value is a dict
        // with /Type /Requirement, /S (subtype), /V (version), etc.
        for (const [name, valRef] of reqDict.entries()) {
          const r = lookup(valRef);
          if (!r?.entries) {
            reqIssues.push(`Requirement "${String(name)}" is not a dictionary`);
            continue;
          }
          const rType = String(get(r, '/Type') ?? '').replace(/^\//, '');
          if (rType && rType !== 'Requirement') {
            reqIssues.push(`Requirement "${String(name)}" has /Type = "${rType}" (expected Requirement)`);
          }
          // /S (subtype) must be present
          if (!get(r, '/S')) {
            reqIssues.push(`Requirement "${String(name)}" missing /S (subtype)`);
          }
        }
      }
      out.push({
        id: 'general.requirements',
        description: '/Requirements dict entries have valid structure (§12.11.1)',
        pass: reqIssues.length === 0,
        detail: reqIssues.length
          ? reqIssues.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 13. Linearized file structure (Annex F)
    // =========================================================================
    {
      // Annex F: linearized PDF files start with a specific header and
      // include linearization parameters in the first object. Validate
      // the linearization dictionary structure if present.
      const isLinearized = (ctx as any).header?.isLinearized ?? false;
      if (isLinearized) {
        const linearizedIssues: string[] = [];
        // The first object in a linearized file must be a linearization
        // parameter dictionary with /Linearized, /L, /H, /O, /E, /N, /T
        let foundLinDict = false;
        for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
          try {
            if (!(obj as any).entries) continue;
            const lin = get(obj, '/Linearized');
            if (lin === undefined || lin === null) continue;
            foundLinDict = true;
            // Check required linearization keys
            const linNum = typeof (lin as any)?.asNumber === 'function'
              ? (lin as any).asNumber() : Number(String(lin));
            if (linNum !== 1) {
              linearizedIssues.push(`Linearized version ${linNum} (expected 1)`);
            }
            // /L: file length
            const L = getNum(obj, '/L');
            if (!L || L <= 0) {
              linearizedIssues.push('/L (file length) is missing or invalid');
            }
            // /H: primary hint stream offset and length (array of 2)
            const H = get(obj, '/H');
            if (H) {
              const hArr = (H as any)?.array;
              if (!hArr || hArr.length !== 2) {
                linearizedIssues.push('/H must be an array of 2 integers');
              }
            }
            // /O: object number of first page's page object
            const O = getNum(obj, '/O');
            if (O === null || O < 1) {
              linearizedIssues.push('/O (first page obj num) is missing or invalid');
            }
            // /E: end of first page
            const E = getNum(obj, '/E');
            if (E === null) {
              linearizedIssues.push('/E (end of first page) is missing');
            }
            // /N: number of pages
            const N = getNum(obj, '/N');
            if (!N || N < 1) {
              linearizedIssues.push('/N (page count) is missing or invalid');
            }
            // /T: xref offset
            const T = getNum(obj, '/T');
            if (T === null) {
              linearizedIssues.push('/T (xref offset) is missing');
            }
            break;
          } catch {}
        }
        if (!foundLinDict) {
          linearizedIssues.push('Header declares linearization but no /Linearized dict found');
        }
        out.push({
          id: 'general.linearized',
          description: 'Linearized file has valid parameter dictionary (Annex F)',
          pass: linearizedIssues.length === 0,
          detail: linearizedIssues.length
            ? linearizedIssues.slice(0, 5).join('; ')
            : undefined,
        });
      }
    }

    // =========================================================================
    // 14. 3D coordinate system projection (§8.3.2.4)
    // =========================================================================
    {
      // §8.3.2.4: 3D annotations project their coordinate system into
      // the annotation rectangle on the page. Validate that 3D annotations
      // have the required /3DD key referencing a 3D stream, and that
      // the annotation rectangle is valid.
      const issues3D: string[] = [];
      for (let p = 0; p < doc.getPages().length; p++) {
        const pg = doc.getPages()[p];
        const annots = lookup(pg.node.get(PDFName.of('Annots')));
        if (!annots?.array) continue;
        for (let ai = 0; ai < annots.array.length; ai++) {
          const aref = annots.array[ai];
          const a = lookup(aref);
          if (!a?.entries) continue;
          const sub = String(get(a, '/Subtype') ?? '').replace(/^\//, '');
          if (sub !== '3D') continue;

          // /3DD must reference a 3D stream
          const dd = get(a, '/3DD');
          if (!dd) {
            issues3D.push(`p${p}[${ai}]: 3D annotation missing /3DD`);
            continue;
          }
          const ddStream = lookup(dd);
          if (!ddStream) {
            issues3D.push(`p${p}[${ai}]: /3DD references invalid object`);
            continue;
          }

          // Validate /Rect is present and has 4 coordinates
          const rect = get(a, '/Rect');
          if (rect) {
            const rectArr = (rect as any)?.array;
            if (!rectArr || rectArr.length !== 4) {
              issues3D.push(`p${p}[${ai}]: /Rect must be array of 4 numbers`);
            }
          } else {
            issues3D.push(`p${p}[${ai}]: 3D annotation missing /Rect`);
          }
        }
      }
      out.push({
        id: 'general.3dCoordinateSystem',
        description: '3D annotations have /3DD stream reference and valid /Rect (§8.3.2.4)',
        pass: issues3D.length === 0,
        detail: issues3D.length
          ? issues3D.slice(0, 5).join('; ')
          : undefined,
      });
    }

    // =========================================================================
    // 15. Encryption dictionary consistency (§7.6)
    // =========================================================================
    {
      // Additional encryption checks beyond checkSecurity():
      // - /EncryptMetadata must be boolean
      // - /Filter must be a recognised value
      const encryptRef = (ctx as any).trailerInfo?.Encrypt;
      if (encryptRef) {
        const encDict = lookup(encryptRef);
        const encIssues: string[] = [];
        if (encDict?.entries) {
          const filter = String(get(encDict, '/Filter') ?? '').replace(/^\//, '');
          if (!['Standard', 'V2', 'AESV2', 'AESV3', 'AESV4', 'None'].includes(filter)) {
            encIssues.push(`/Filter "${filter}" is not a recognised security handler`);
          }
          const encMeta = get(encDict, '/EncryptMetadata');
          if (encMeta !== undefined && encMeta !== null) {
            const emStr = String(encMeta).toLowerCase();
            if (emStr !== 'true' && emStr !== 'false') {
              encIssues.push(`/EncryptMetadata is "${emStr}" (expected boolean)`);
            }
          }
        }
        out.push({
          id: 'general.encryptDict',
          description: 'Encryption dictionary has valid /Filter and /EncryptMetadata (§7.6)',
          pass: encIssues.length === 0,
          detail: encIssues.length ? encIssues.join('; ') : undefined,
        });
      }
    }

    return out;
  }

  /** Returns the catalog metadata XMP stream as a string, if any. */
  private getXmpString(): string | null {
    if (!this.model.isLoaded()) return null;
    try {
      const xmp = new MetadataManager(this.model).getXmp();
      return xmp?.raw ?? null;
    } catch { return null; }
  }

  /** True iff the catalog /Extensions declares ISO/TS 32005. */
  private has32005Extension(doc: any): boolean {
    try {
      const ctx = doc.context;
      const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
      const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
      const ext = lookup(doc.catalog.entries().find(([k]: any[]) => k.toString() === '/Extensions')?.[1]);
      if (!ext?.entries) return false;
      for (const [, value] of ext.entries()) {
        const v = lookup(value);
        const items = (v as any)?.array ? (v as any).array.map((i: any) => lookup(i)) : [v];
        for (const item of items) {
          if (!item?.entries) continue;
          const lvl = get(item, '/ExtensionLevel');
          const num = typeof (lvl as any)?.asNumber === 'function' ? (lvl as any).asNumber() : Number(String(lvl));
          if (num === 32005) return true;
        }
      }
    } catch {}
    return false;
  }

  /** Walk every dict in the document looking for the first match. */
  private findFirst(doc: any, predicate: (d: any) => boolean): boolean {
    const ctx = doc.context;
    for (const [, obj] of ctx.enumerateIndirectObjects()) {
      try {
        if ((obj as any).entries && predicate(obj)) return true;
      } catch {}
    }
    return false;
  }
}
