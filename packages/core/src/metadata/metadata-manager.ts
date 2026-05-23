import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { PDFDocumentModel } from '../parser/document-model';
import type { PDFDocumentInfo } from '../types';

export interface XmpMetadata {
  raw: string | null;
  /** Common dublin-core / pdf / xmp properties surfaced from the XMP packet. */
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  creationDate?: string;
  modifyDate?: string;
  /** Format e.g. application/pdf */
  format?: string;
  /** PDF/A or PDF/UA conformance markers if present */
  pdfaConformance?: string;
  pdfaPart?: string;
  pdfuaPart?: string;
  /** PDF/UA-2 revision year (pdfuaid:rev) when present */
  pdfuaRev?: string;
}

export interface XmpInput {
  /** dc:title — single string or per-language map (xml:lang → text). */
  title?: string | Record<string, string>;
  /** dc:creator (author) — comma-separated names go into rdf:Seq. */
  authors?: string[];
  /** dc:description (subject). */
  description?: string | Record<string, string>;
  /** pdf:Keywords — flat string per Adobe convention. */
  keywords?: string;
  /** xmp:CreatorTool — application that created the original document. */
  creator?: string;
  /** pdf:Producer — application that produced this PDF. */
  producer?: string;
  /** xmp:CreateDate — ISO 8601 string. */
  createDate?: string;
  /** xmp:ModifyDate — ISO 8601 string; defaults to createDate when omitted. */
  modifyDate?: string;
  /** xmp:MetadataDate — defaults to modifyDate / createDate / now. */
  metadataDate?: string;
  /** dc:format — defaults to "application/pdf". */
  format?: string;
  /** dc:rights — copyright statement. */
  rights?: string | Record<string, string>;
  /** xmpRights:Marked, xmpRights:WebStatement, xmpRights:UsageTerms. */
  rightsMarked?: boolean;
  rightsWebStatement?: string;
  rightsUsageTerms?: string | Record<string, string>;
  /** xmpMM:DocumentID, xmpMM:InstanceID — RFC 4122 URN-format UUID strings. */
  documentId?: string;
  instanceId?: string;
  /**
   * PDF/A identification per ISO 19005. Sets the pdfaid:part and
   * pdfaid:conformance properties. Parts: 1, 2, 3, 4. Conformances:
   * 'A' (full accessibility), 'B' (basic visual), 'U' (Unicode, PDF/A-2+),
   * 'E' (engineering, PDF/A-4 only), 'F' (PDF/A-4 with embedded files).
   */
  pdfa?: {
    part: 1 | 2 | 3 | 4;
    conformance?: 'A' | 'B' | 'U' | 'E' | 'F';
  };
  /**
   * PDF/UA identification — sets pdfuaid:part. PDF/UA-1 (ISO 14289-1:2014)
   * uses part=1; PDF/UA-2 (ISO 14289-2:2024) uses part=2 and is the
   * recommended target for new tagged documents.
   */
  pdfua?: { part: 1 | 2 };
  /**
   * pdfuaid:rev — year of conformance, REQUIRED for PDF/UA-2 per
   * ISO 14289-2:2024 §7.1. Format is the four-digit year e.g. "2024".
   */
  pdfuaRev?: string;
  /** PDF/X identification — pdfx:GTS_PDFXVersion. */
  pdfx?: { version: string };
  /**
   * PDF Declarations per the PDF Association spec — declares conformance
   * to one or more 3rd-party standards (URI identifiers). Each entry can
   * carry optional claim metadata: who made the claim, when, and proof.
   * Standard well-known URIs:
   *   https://pdfa.org/declarations#iso32005   (ISO/TS 32005 namespace mix)
   *   https://pdfa.org/declarations#wtpdf      (Well-Tagged PDF 1.0)
   *   https://pdfa.org/declarations#hipaa      (HIPAA privacy)
   * Custom URIs are also permitted.
   */
  declarations?: Array<{
    /** /pdfd:conformsTo — URI identifying the standard. */
    conformsTo: string;
    /** /pdfd:claimData — optional supporting claim records. */
    claimData?: Array<{
      claimBy?: string;
      claimDate?: string;
      claimCredentials?: string;
      claimReport?: string;
    }>;
  }>;
}

/**
 * XMP namespace URIs per the XMP Specification Part 1 Section 8.3 and the
 * PDF/A and PDF/UA standards.
 */
const XMP_NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  dc: 'http://purl.org/dc/elements/1.1/',
  xmp: 'http://ns.adobe.com/xap/1.0/',
  pdf: 'http://ns.adobe.com/pdf/1.3/',
  pdfaid: 'http://www.aiim.org/pdfa/ns/id/',
  pdfuaid: 'http://www.aiim.org/pdfua/ns/id/',
  pdfx: 'http://ns.adobe.com/pdfx/1.3/',
  xmpMM: 'http://ns.adobe.com/xap/1.0/mm/',
  xmpRights: 'http://ns.adobe.com/xap/1.0/rights/',
  pdfd: 'http://pdfa.org/declarations/',
} as const;

export class MetadataManager {
  constructor(private model: PDFDocumentModel) {}

  getMetadata(): PDFDocumentInfo {
    return this.model.getInfo();
  }

  setTitle(title: string): void {
    this.model.getDocument().setTitle(title);
  }

  setAuthor(author: string): void {
    this.model.getDocument().setAuthor(author);
  }

  setSubject(subject: string): void {
    this.model.getDocument().setSubject(subject);
  }

  setKeywords(keywords: string[]): void {
    this.model.getDocument().setKeywords(keywords);
  }

  setCreator(creator: string): void {
    this.model.getDocument().setCreator(creator);
  }

  setProducer(producer: string): void {
    this.model.getDocument().setProducer(producer);
  }

  /**
   * Read the document /Info /Trapped name (§14.3.3 / §14.11.6 Table 405).
   * Values: 'True', 'False', 'Unknown'. Returns null if absent.
   */
  getTrapped(): 'True' | 'False' | 'Unknown' | null {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const info: any = ctx.lookup(doc.context.trailerInfo.Info);
    if (!info?.entries) return null;
    const trapped = info.entries().find((e: any[]) => e[0].toString() === '/Trapped')?.[1];
    if (!trapped) return null;
    const s = String(trapped).replace(/^\//, '');
    return s === 'True' || s === 'False' || s === 'Unknown' ? s : null;
  }

  /** Write /Info /Trapped (§14.3.3, §14.11.6). */
  setTrapped(value: 'True' | 'False' | 'Unknown'): void {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const info = ctx.lookup(doc.context.trailerInfo.Info) as any;
    if (info?.set) {
      info.set(PDFName.of('Trapped'), PDFName.of(value));
    }
  }

  /**
   * Read the catalog /Metadata stream (XMP packet) per PDF spec §14.3.2.
   * Returns null if the document has no XMP metadata stream.
   */
  getXmp(): XmpMetadata | null {
    const doc = this.model.getDocument();
    const metaEntry = doc.catalog.entries().find(([k]) => k.toString() === '/Metadata');
    if (!metaEntry) return null;
    let stream: any = metaEntry[1];
    // Resolve indirect reference if needed
    try {
      stream = doc.context.lookup(stream);
    } catch {}
    if (!stream) return null;
    // Vite renames classes (PDFRawStream2). Detect by capability.
    const isStream =
      typeof (stream as any).contents !== 'undefined' ||
      typeof (stream as any).getContents === 'function' ||
      String(stream?.constructor?.name ?? '').includes('Stream');
    if (!isStream) return null;
    let bytes: Uint8Array;
    try {
      bytes = decodePDFRawStream(stream as PDFRawStream).decode();
    } catch {
      try {
        bytes = (stream as any).getContents?.() ?? (stream as any).contents ?? new Uint8Array();
      } catch {
        bytes = new Uint8Array();
      }
    }
    const raw = new TextDecoder().decode(bytes);
    return { raw, ...this.parseXmp(raw) };
  }

  private parseXmp(xml: string): Partial<XmpMetadata> {
    if (!xml) return {};
    // Pull simple text content from common XMP properties; tolerate namespace prefixes.
    const grab = (re: RegExp): string | undefined => {
      const m = xml.match(re);
      return m ? this.stripWrappers(m[1]).trim() : undefined;
    };
    return {
      title: grab(/<dc:title>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/) ??
             grab(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/),
      author: grab(/<dc:creator>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/) ??
              grab(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/),
      subject: grab(/<dc:description>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/) ??
               grab(/<dc:description[^>]*>([\s\S]*?)<\/dc:description>/),
      keywords: grab(/<pdf:Keywords[^>]*>([\s\S]*?)<\/pdf:Keywords>/),
      producer: grab(/<pdf:Producer[^>]*>([\s\S]*?)<\/pdf:Producer>/),
      creator: grab(/<xmp:CreatorTool[^>]*>([\s\S]*?)<\/xmp:CreatorTool>/),
      creationDate: grab(/<xmp:CreateDate[^>]*>([\s\S]*?)<\/xmp:CreateDate>/),
      modifyDate: grab(/<xmp:ModifyDate[^>]*>([\s\S]*?)<\/xmp:ModifyDate>/),
      format: grab(/<dc:format[^>]*>([\s\S]*?)<\/dc:format>/),
      pdfaConformance: grab(/<pdfaid:conformance[^>]*>([\s\S]*?)<\/pdfaid:conformance>/),
      pdfaPart: grab(/<pdfaid:part[^>]*>([\s\S]*?)<\/pdfaid:part>/),
      pdfuaPart: grab(/<pdfuaid:part[^>]*>([\s\S]*?)<\/pdfuaid:part>/),
      pdfuaRev: grab(/<pdfuaid:rev[^>]*>([\s\S]*?)<\/pdfuaid:rev>/) ?? undefined,
    };
  }

  private stripWrappers(s: string): string {
    return s.replace(/<[^>]+>/g, '').trim();
  }

  /**
   * Write/replace the catalog /Metadata XMP packet. Pass an XMP RDF/XML string;
   * the caller is responsible for ensuring it is well-formed XMP.
   */
  setXmp(xmp: string): void {
    const doc = this.model.getDocument();
    const stream = doc.context.flateStream(xmp, {
      Type: 'Metadata',
      Subtype: 'XML',
    });
    const ref = doc.context.register(stream);
    doc.catalog.set(PDFName.of('Metadata'), ref);
  }

  /**
   * Build a well-formed XMP packet from structured input (no manual XML
   * authoring). Emits the standard Dublin Core, XMP Basic, Adobe PDF, and
   * conformance schemas. The packet is wrapped in <?xpacket?> processing
   * instructions per the XMP Specification, with read-only padding so a
   * post-signing in-place edit is possible.
   */
  buildXmp(input: XmpInput): string {
    const esc = (s: string): string => s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    const langAlt = (val: string | Record<string, string> | undefined): string => {
      if (val === undefined) return '';
      if (typeof val === 'string') {
        return `<rdf:Alt><rdf:li xml:lang="x-default">${esc(val)}</rdf:li></rdf:Alt>`;
      }
      const items = Object.entries(val)
        .map(([lang, text]) => `<rdf:li xml:lang="${esc(lang)}">${esc(text)}</rdf:li>`)
        .join('');
      return `<rdf:Alt>${items}</rdf:Alt>`;
    };
    const seq = (vals: string[]): string =>
      `<rdf:Seq>${vals.map((v) => `<rdf:li>${esc(v)}</rdf:li>`).join('')}</rdf:Seq>`;

    const props: string[] = [];
    if (input.title !== undefined) {
      props.push(`<dc:title>${langAlt(input.title)}</dc:title>`);
    }
    if (input.authors?.length) {
      props.push(`<dc:creator>${seq(input.authors)}</dc:creator>`);
    }
    if (input.description !== undefined) {
      props.push(`<dc:description>${langAlt(input.description)}</dc:description>`);
    }
    if (input.format !== undefined) {
      props.push(`<dc:format>${esc(input.format)}</dc:format>`);
    } else {
      props.push(`<dc:format>application/pdf</dc:format>`);
    }
    if (input.rights !== undefined) {
      props.push(`<dc:rights>${langAlt(input.rights)}</dc:rights>`);
    }
    if (input.keywords) {
      props.push(`<pdf:Keywords>${esc(input.keywords)}</pdf:Keywords>`);
    }
    if (input.producer) {
      props.push(`<pdf:Producer>${esc(input.producer)}</pdf:Producer>`);
    }
    if (input.creator) {
      props.push(`<xmp:CreatorTool>${esc(input.creator)}</xmp:CreatorTool>`);
    }

    const nowIso = (() => {
      const d = new Date();
      return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
    })();
    const createDate = input.createDate ?? nowIso;
    const modifyDate = input.modifyDate ?? createDate;
    const metadataDate = input.metadataDate ?? modifyDate;
    props.push(`<xmp:CreateDate>${esc(createDate)}</xmp:CreateDate>`);
    props.push(`<xmp:ModifyDate>${esc(modifyDate)}</xmp:ModifyDate>`);
    props.push(`<xmp:MetadataDate>${esc(metadataDate)}</xmp:MetadataDate>`);

    if (typeof input.rightsMarked === 'boolean') {
      props.push(`<xmpRights:Marked>${input.rightsMarked ? 'True' : 'False'}</xmpRights:Marked>`);
    }
    if (input.rightsWebStatement) {
      props.push(`<xmpRights:WebStatement>${esc(input.rightsWebStatement)}</xmpRights:WebStatement>`);
    }
    if (input.rightsUsageTerms !== undefined) {
      props.push(`<xmpRights:UsageTerms>${langAlt(input.rightsUsageTerms)}</xmpRights:UsageTerms>`);
    }

    if (input.documentId) {
      props.push(`<xmpMM:DocumentID>${esc(input.documentId)}</xmpMM:DocumentID>`);
    }
    if (input.instanceId) {
      props.push(`<xmpMM:InstanceID>${esc(input.instanceId)}</xmpMM:InstanceID>`);
    }

    if (input.pdfa) {
      props.push(`<pdfaid:part>${input.pdfa.part}</pdfaid:part>`);
      if (input.pdfa.conformance) {
        props.push(`<pdfaid:conformance>${input.pdfa.conformance}</pdfaid:conformance>`);
      }
    }
    if (input.pdfua) {
      props.push(`<pdfuaid:part>${input.pdfua.part}</pdfuaid:part>`);
      // PDF/UA-2 §7.1: pdfuaid:rev is required (year of conformance).
      // Emit it whenever supplied, including for UA-1 where it's harmless.
      if (input.pdfuaRev) {
        props.push(`<pdfuaid:rev>${esc(input.pdfuaRev)}</pdfuaid:rev>`);
      }
    }
    if (input.pdfx) {
      props.push(`<pdfx:GTS_PDFXVersion>${esc(input.pdfx.version)}</pdfx:GTS_PDFXVersion>`);
    }

    // PDF Declarations per the PDF Association PDF Declarations spec.
    // Emitted as a /pdfd:declarations bag of /pdfd:Declaration entries,
    // each with /pdfd:conformsTo URI + optional /pdfd:claimData bag.
    if (input.declarations?.length) {
      const declItems = input.declarations.map((d) => {
        const claimDataBlock = d.claimData?.length
          ? `<pdfd:claimData><rdf:Bag>${
              d.claimData.map((cd) => {
                const fields: string[] = [];
                if (cd.claimBy) fields.push(`<pdfd:claimBy>${esc(cd.claimBy)}</pdfd:claimBy>`);
                if (cd.claimDate) fields.push(`<pdfd:claimDate>${esc(cd.claimDate)}</pdfd:claimDate>`);
                if (cd.claimCredentials) fields.push(`<pdfd:claimCredentials>${esc(cd.claimCredentials)}</pdfd:claimCredentials>`);
                if (cd.claimReport) fields.push(`<pdfd:claimReport>${esc(cd.claimReport)}</pdfd:claimReport>`);
                return `<rdf:li rdf:parseType="Resource">${fields.join('')}</rdf:li>`;
              }).join('')
            }</rdf:Bag></pdfd:claimData>`
          : '';
        return `<rdf:li rdf:parseType="Resource"><pdfd:conformsTo>${esc(d.conformsTo)}</pdfd:conformsTo>${claimDataBlock}</rdf:li>`;
      }).join('');
      props.push(`<pdfd:declarations><rdf:Bag>${declItems}</rdf:Bag></pdfd:declarations>`);
    }

    const namespaces = [
      `xmlns:rdf="${XMP_NS.rdf}"`,
      `xmlns:dc="${XMP_NS.dc}"`,
      `xmlns:xmp="${XMP_NS.xmp}"`,
      `xmlns:pdf="${XMP_NS.pdf}"`,
      input.pdfa ? `xmlns:pdfaid="${XMP_NS.pdfaid}"` : '',
      input.pdfua ? `xmlns:pdfuaid="${XMP_NS.pdfuaid}"` : '',
      input.pdfx ? `xmlns:pdfx="${XMP_NS.pdfx}"` : '',
      input.declarations?.length ? `xmlns:pdfd="${XMP_NS.pdfd}"` : '',
      (input.documentId || input.instanceId) ? `xmlns:xmpMM="${XMP_NS.xmpMM}"` : '',
      (typeof input.rightsMarked === 'boolean' || input.rightsWebStatement || input.rightsUsageTerms !== undefined)
        ? `xmlns:xmpRights="${XMP_NS.xmpRights}"` : '',
    ].filter(Boolean).join(' ');

    // Padding — XMP best practice is 2KB of whitespace so an in-place rewrite
    // can grow without re-flowing the file. PDF 2.0 spec §14.3.2 references
    // the XMP "Specification". The xpacket end="w" marker means writable.
    const pad = (' '.repeat(99) + '\n').repeat(20);

    return [
      `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>`,
      `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="PDFEditor XMP Toolkit">`,
      `  <rdf:RDF xmlns:rdf="${XMP_NS.rdf}">`,
      `    <rdf:Description rdf:about="" ${namespaces}>`,
      `      ${props.join('\n      ')}`,
      `    </rdf:Description>`,
      `  </rdf:RDF>`,
      `</x:xmpmeta>`,
      pad,
      `<?xpacket end="w"?>`,
    ].join('\n');
  }

  /**
   * Build a structured XMP packet from typed input and write it as the
   * catalog /Metadata stream. Convenience wrapper over buildXmp + setXmp.
   */
  setStructuredXmp(input: XmpInput): void {
    this.setXmp(this.buildXmp(input));
  }

  /**
   * Convenience: claim PDF/UA-2 (ISO 14289-2:2024) conformance. Merges the
   * UA-2 part + revision into existing structured XMP and emits the WTPDF
   * 1.0 declaration when `wtpdf=true`. Caller is responsible for ensuring
   * the document also has /Extensions /ISO_ ExtensionLevel 32005 (use
   * DeveloperExtensionsManager.ensureISO).
   */
  claimPdfUA2(options: { rev?: string; wtpdf?: boolean; existing?: XmpInput } = {}): void {
    const existing: XmpInput = options.existing ?? this.toXmpInputFromCurrent();
    const merged: XmpInput = {
      ...existing,
      pdfua: { part: 2 },
      pdfuaRev: options.rev ?? new Date().getUTCFullYear().toString(),
    };
    if (options.wtpdf) {
      const decls = existing.declarations ? [...existing.declarations] : [];
      const wtpdfUri = 'https://pdfa.org/declarations/wtpdf-1-0';
      if (!decls.some((d) => d.conformsTo === wtpdfUri)) {
        decls.push({ conformsTo: wtpdfUri });
      }
      // Also claim ISO/TS 32005 for namespace conformance.
      const iso32005 = 'https://pdfa.org/declarations/iso_ts_32005';
      if (!decls.some((d) => d.conformsTo === iso32005)) {
        decls.push({ conformsTo: iso32005 });
      }
      merged.declarations = decls;
    }
    this.setStructuredXmp(merged);
  }

  /**
   * Best-effort hydration of XmpInput from the current XMP (so claimPdfUA2
   * preserves dc/xmp/pdf fields). Falls back to an empty object when there
   * is no current XMP packet.
   */
  private toXmpInputFromCurrent(): XmpInput {
    const cur = this.getXmp();
    if (!cur) return {};
    const xi: XmpInput = {};
    if (cur.title != null) xi.title = cur.title;
    if (cur.author != null) xi.authors = [cur.author];
    if (cur.subject != null) xi.description = cur.subject;
    if (cur.keywords != null) xi.keywords = cur.keywords;
    if (cur.producer != null) xi.producer = cur.producer;
    if (cur.creator != null) xi.creator = cur.creator;
    if (cur.creationDate) xi.createDate = cur.creationDate;
    if (cur.modifyDate) xi.modifyDate = cur.modifyDate;
    if (cur.pdfaPart) xi.pdfa = { part: parseInt(cur.pdfaPart, 10) as 1 | 2 | 3 | 4, conformance: (cur.pdfaConformance ?? 'B') as any };
    return xi;
  }

  /**
   * Read the per-page /Metadata XMP stream (§14.3.2 Table 350). Returns
   * null when the page has no /Metadata entry.
   */
  getXmpForPage(pageIndex: number): XmpMetadata | null {
    const doc = this.model.getDocument();
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return null; }
    const stream = doc.context.lookup(page.node.get(PDFName.of('Metadata')));
    if (!stream) return null;
    let bytes: Uint8Array;
    try {
      bytes = decodePDFRawStream(stream as PDFRawStream).decode();
    } catch {
      const raw = (stream as any).getContents?.() ?? (stream as any).contents;
      bytes = raw instanceof Uint8Array ? raw : new Uint8Array();
    }
    const raw = new TextDecoder().decode(bytes);
    return { raw, ...this.parseXmp(raw) };
  }

  /**
   * Write/replace a per-page /Metadata XMP stream (§14.3.2 Table 350).
   * Useful for per-page provenance, layer metadata, page-specific
   * watermark notices, etc.
   */
  setXmpForPage(pageIndex: number, xmp: string): void {
    const doc = this.model.getDocument();
    const page = doc.getPage(pageIndex);
    const stream = doc.context.flateStream(xmp, { Type: 'Metadata', Subtype: 'XML' });
    const ref = doc.context.register(stream);
    page.node.set(PDFName.of('Metadata'), ref);
  }

  /** Convenience: build structured XMP and attach to a single page. */
  setStructuredXmpForPage(pageIndex: number, input: XmpInput): void {
    this.setXmpForPage(pageIndex, this.buildXmp(input));
  }

  /**
   * Attach an XMP /Metadata stream to ANY pdf-lib dict (form XObject,
   * image XObject, OCG, etc.) per §14.3.2 Table 350. The supplied dict
   * gets a /Metadata key pointing at the new flate-compressed stream.
   */
  setXmpForObject(targetDict: any, xmp: string): void {
    if (!targetDict?.set || typeof targetDict.set !== 'function') {
      throw new Error('setXmpForObject: target must be a pdf-lib dict with .set()');
    }
    const doc = this.model.getDocument();
    const stream = doc.context.flateStream(xmp, { Type: 'Metadata', Subtype: 'XML' });
    const ref = doc.context.register(stream);
    targetDict.set(PDFName.of('Metadata'), ref);
  }

  /**
   * Read the /Metadata XMP stream attached to any pdf-lib dict.
   *
   * Per PDF 2.0 AppNote 003 (Object Metadata Locations) the /Metadata key
   * may be present on:
   *   - Image XObjects, Form XObjects (Tables 87, 93)
   *   - Embedded font streams (Table 125)
   *   - Tiling pattern streams (Type 1, Table 74)
   *   - Shading dictionaries (Type 2 patterns, Table 77)
   *   - ICC Profile streams (Table 65)
   *   - Document Thread dicts (Table 162)
   *   - Annotations, OCGs, Rich Media instances, 3D artwork, etc.
   * Returns null when the dict has no /Metadata entry.
   */
  getXmpForObject(targetDict: any): XmpMetadata | null {
    if (!targetDict?.get || typeof targetDict.get !== 'function') return null;
    const doc = this.model.getDocument();
    const ref = targetDict.get(PDFName.of('Metadata'));
    if (!ref) return null;
    const stream = doc.context.lookup(ref);
    if (!stream) return null;
    let bytes: Uint8Array;
    if (stream instanceof PDFRawStream) {
      bytes = decodePDFRawStream(stream).decode();
    } else if ((stream as any).contents) {
      bytes = (stream as any).contents as Uint8Array;
    } else {
      return null;
    }
    const xml = Buffer.from(bytes).toString('utf8');
    return { raw: xml, ...this.parseXmp(xml) };
  }
}
