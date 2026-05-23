import { PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFNumber } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Web Capture per ISO 32000-2:2020 §14.10. Stores provenance + retrieval
 * info for content captured from the web — the URLs/HTML/CSS/etc. that
 * produced the document. This is a niche feature (deprecated in many
 * profiles) but the spec still defines it.
 *
 * Catalog /SpiderInfo dict (Table 388):
 *   /V             — version number (default 1.0)
 *   /C             — array of SpiderContentSet refs
 *
 * SpiderContentSet dict (Table 389):
 *   /Type          — SpiderContentSet
 *   /S             — SPS (page set) or SIS (image set)
 *   /ID            — byte string identifier (16 bytes typical)
 *   /O             — array of object refs (pages or images)
 *   /SI            — source-info dict OR array of source-info dicts
 *   /CT            — content-type string (MIME)
 *   /TS            — timestamp date string
 *
 * SpiderSourceInfo dict (Table 390):
 *   /AU            — alias URL strings
 *   /TS            — current timestamp
 *   /E             — expiration date
 *   /S             — submit code 0/1/2
 *   /C             — command dict
 *
 * SpiderCommand dict (Table 391):
 *   /URL           — URL string
 *   /L             — array of HTTP request fields
 *   /F             — flags integer
 *   /P             — POST data
 *   /CT            — content-type
 *   /H             — HTTP headers
 */

export interface SpiderInfo {
  version?: number;
  contentSets: SpiderContentSet[];
}

export type SpiderContentSetSubtype = 'SPS' | 'SIS';

export interface SpiderContentSet {
  /** /S — SPS = spider page set, SIS = spider image set */
  subtype: SpiderContentSetSubtype;
  /** /ID — 16-byte identifier for the content set, hex-encoded. */
  id: Uint8Array;
  /** /CT — MIME content type. */
  contentType?: string;
  /** /TS — capture timestamp (PDF date string). */
  timestamp?: string;
  /** /SI — source info(s); spec allows single dict or array of dicts. */
  sourceInfo: SpiderSourceInfo[];
  /**
   * /O — array of object refs (pages OR images depending on subtype).
   * Resolved as page indices when subtype=SPS; for SIS we surface the
   * raw refs since image XObjects don't have a stable index.
   */
  objectPageIndices?: number[];
  /** Raw refs for SIS or unresolved entries. */
  rawObjectRefs?: any[];
}

export interface SpiderSourceInfo {
  /** /AU — array of alias URL strings (URL aliases for the same content). */
  aliases?: string[];
  /** /TS — timestamp of this capture. */
  timestamp?: string;
  /** /E — expiration date. */
  expiration?: string;
  /** /S — submit code: 0 = no-submit, 1 = submit, 2 = post-submit. */
  submitCode?: 0 | 1 | 2;
  /** /C — command dict that produced this content. */
  command?: SpiderCommand;
}

export interface SpiderCommand {
  /** /URL — request URL (required). */
  url: string;
  /** /L — request line; array of strings (e.g. ['GET', '/foo', 'HTTP/1.1']). */
  requestLine?: string[];
  /** /F — flags integer (per Table 391). */
  flags?: number;
  /** /P — POST body (text or hex). */
  postData?: string;
  /** /CT — Content-Type of POST body. */
  contentType?: string;
  /** /H — HTTP headers (single string with CRLFs per spec). */
  headers?: string;
}

export class WebCaptureManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read catalog /SpiderInfo. Returns null when absent. */
  read(): SpiderInfo | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const dict = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/SpiderInfo')?.[1]);
    if (!dict?.entries) return null;
    const out: SpiderInfo = { contentSets: [] };
    const v = this.toNum(this.dictGet(dict, '/V'));
    if (v !== null) out.version = v;
    const cArr = lookup(this.dictGet(dict, '/C'));
    if (cArr && (cArr as any).array) {
      for (const csRef of (cArr as any).array) {
        const cs = this.parseContentSet(lookup(csRef));
        if (cs) out.contentSets.push(cs);
      }
    }
    return out;
  }

  /** Replace (or set) catalog /SpiderInfo. Pass null to delete. */
  write(info: SpiderInfo | null): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    if (info === null) {
      doc.catalog.delete(PDFName.of('SpiderInfo'));
      return;
    }
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('SpiderInfo'));
    m.set(PDFName.of('V'), PDFNumber.of(info.version ?? 1.0));
    if (info.contentSets.length > 0) {
      const arr = PDFArray.withContext(ctx);
      for (const cs of info.contentSets) {
        arr.push(this.buildContentSet(cs));
      }
      m.set(PDFName.of('C'), arr);
    }
    doc.catalog.set(PDFName.of('SpiderInfo'), PDFDict.fromMapWithContext(m, ctx));
  }

  // ---------- private parsing ----------

  private parseContentSet(dict: any): SpiderContentSet | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const subtype = this.toName(this.dictGet(dict, '/S'));
    if (subtype !== 'SPS' && subtype !== 'SIS') return null;
    const idBytes = this.parseHexBytes(this.dictGet(dict, '/ID')) ?? new Uint8Array(0);
    const out: SpiderContentSet = {
      subtype,
      id: idBytes,
      sourceInfo: [],
    };
    const ct = this.toText(this.dictGet(dict, '/CT'));
    if (ct) out.contentType = ct;
    const ts = this.toText(this.dictGet(dict, '/TS'));
    if (ts) out.timestamp = ts;

    // /SI — single dict or array of dicts
    const siRaw = lookup(this.dictGet(dict, '/SI'));
    if (siRaw) {
      if ((siRaw as any).array) {
        for (const entry of (siRaw as any).array) {
          const si = this.parseSourceInfo(lookup(entry));
          if (si) out.sourceInfo.push(si);
        }
      } else if ((siRaw as any).entries) {
        const si = this.parseSourceInfo(siRaw);
        if (si) out.sourceInfo.push(si);
      }
    }

    // /O — array of object refs (pages for SPS, images for SIS)
    const oArr = lookup(this.dictGet(dict, '/O'));
    if (oArr && (oArr as any).array) {
      const pages = this.model.getDocument().getPages();
      const indices: number[] = [];
      const raw: any[] = [];
      for (const ref of (oArr as any).array) {
        let resolved = false;
        if (subtype === 'SPS') {
          const refStr = String(ref);
          for (let i = 0; i < pages.length; i++) {
            if (String(pages[i].ref) === refStr || pages[i].ref === ref) {
              indices.push(i);
              resolved = true;
              break;
            }
          }
        }
        if (!resolved) raw.push(ref);
      }
      if (indices.length) out.objectPageIndices = indices;
      if (raw.length) out.rawObjectRefs = raw;
    }
    return out;
  }

  private parseSourceInfo(dict: any): SpiderSourceInfo | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: SpiderSourceInfo = {};
    const auArr = lookup(this.dictGet(dict, '/AU'));
    if (auArr && (auArr as any).array) {
      out.aliases = ((auArr as any).array as any[]).map((s) => this.toText(s)).filter(Boolean);
    }
    const ts = this.toText(this.dictGet(dict, '/TS'));
    if (ts) out.timestamp = ts;
    const e = this.toText(this.dictGet(dict, '/E'));
    if (e) out.expiration = e;
    const s = this.toNum(this.dictGet(dict, '/S'));
    if (s === 0 || s === 1 || s === 2) out.submitCode = s;
    const cmd = lookup(this.dictGet(dict, '/C'));
    if (cmd?.entries) {
      const c = this.parseCommand(cmd);
      if (c) out.command = c;
    }
    return out;
  }

  private parseCommand(dict: any): SpiderCommand | null {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const url = this.toText(this.dictGet(dict, '/URL'));
    if (!url) return null;
    const out: SpiderCommand = { url };
    const lArr = lookup(this.dictGet(dict, '/L'));
    if (lArr && (lArr as any).array) {
      out.requestLine = ((lArr as any).array as any[]).map((s) => this.toText(s)).filter(Boolean);
    }
    const f = this.toNum(this.dictGet(dict, '/F'));
    if (f !== null) out.flags = f;
    const p = this.toText(this.dictGet(dict, '/P'));
    if (p) out.postData = p;
    const ct = this.toText(this.dictGet(dict, '/CT'));
    if (ct) out.contentType = ct;
    const h = this.toText(this.dictGet(dict, '/H'));
    if (h) out.headers = h;
    return out;
  }

  // ---------- private building ----------

  private buildContentSet(cs: SpiderContentSet): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('SpiderContentSet'));
    m.set(PDFName.of('S'), PDFName.of(cs.subtype));
    if (cs.id.length > 0) {
      const hex = Buffer.from(cs.id).toString('hex').toUpperCase();
      m.set(PDFName.of('ID'), PDFHexString.of(hex));
    }
    if (cs.contentType) m.set(PDFName.of('CT'), PDFString.of(cs.contentType));
    if (cs.timestamp) m.set(PDFName.of('TS'), PDFString.of(cs.timestamp));

    if (cs.sourceInfo.length > 0) {
      if (cs.sourceInfo.length === 1) {
        m.set(PDFName.of('SI'), this.buildSourceInfo(cs.sourceInfo[0]));
      } else {
        const arr = PDFArray.withContext(ctx);
        for (const si of cs.sourceInfo) arr.push(this.buildSourceInfo(si));
        m.set(PDFName.of('SI'), arr);
      }
    }

    // /O — page refs for SPS
    if (cs.subtype === 'SPS' && cs.objectPageIndices?.length) {
      const arr = PDFArray.withContext(ctx);
      const doc = this.model.getDocument();
      for (const idx of cs.objectPageIndices) {
        try {
          arr.push(doc.getPage(idx).ref);
        } catch { /* index out of range; skip */ }
      }
      // Append any raw refs the caller passed through
      if (cs.rawObjectRefs) for (const r of cs.rawObjectRefs) arr.push(r);
      m.set(PDFName.of('O'), arr);
    } else if (cs.rawObjectRefs?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const r of cs.rawObjectRefs) arr.push(r);
      m.set(PDFName.of('O'), arr);
    }

    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildSourceInfo(si: SpiderSourceInfo): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('SpiderSourceInfo'));
    if (si.aliases?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const a of si.aliases) arr.push(PDFString.of(a));
      m.set(PDFName.of('AU'), arr);
    }
    if (si.timestamp) m.set(PDFName.of('TS'), PDFString.of(si.timestamp));
    if (si.expiration) m.set(PDFName.of('E'), PDFString.of(si.expiration));
    if (typeof si.submitCode === 'number') m.set(PDFName.of('S'), PDFNumber.of(si.submitCode));
    if (si.command) m.set(PDFName.of('C'), this.buildCommand(si.command));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildCommand(c: SpiderCommand): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('SpiderCommand'));
    m.set(PDFName.of('URL'), PDFString.of(c.url));
    if (c.requestLine?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const s of c.requestLine) arr.push(PDFString.of(s));
      m.set(PDFName.of('L'), arr);
    }
    if (typeof c.flags === 'number') m.set(PDFName.of('F'), PDFNumber.of(c.flags));
    if (c.postData) m.set(PDFName.of('P'), PDFString.of(c.postData));
    if (c.contentType) m.set(PDFName.of('CT'), PDFString.of(c.contentType));
    if (c.headers) m.set(PDFName.of('H'), PDFString.of(c.headers));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  // ---------- helpers ----------

  private parseHexBytes(o: any): Uint8Array | null {
    if (!o) return null;
    const s = String(o);
    const m = s.match(/^<([0-9a-fA-F\s]*)>$/);
    if (!m) return null;
    const clean = m[1].replace(/\s+/g, '');
    if (clean.length % 2 !== 0) return null;
    return new Uint8Array(Buffer.from(clean, 'hex'));
  }

  private dictGet(dict: any, key: string): any {
    if (!dict?.entries) return undefined;
    return dict.entries().find((e: any[]) => e[0].toString() === key)?.[1];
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

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }
}
