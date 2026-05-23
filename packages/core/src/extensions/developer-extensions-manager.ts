import { PDFArray, PDFDict, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Developer extensions per ISO 32000-2:2020 §7.12. The catalog
 * `/Extensions` dict declares which non-base extensions a producer used,
 * keyed by developer prefix. PDF 2.0 Technical Specifications (the
 * ISO/TS 32001-32005 series) require their own developer extension
 * entry under the `/ISO_` prefix to assert conformance.
 *
 * Per ISO/TS 32001-04 each TS-specific entry must include:
 *   /Type             = /DeveloperExtensions (note the umbrella entry; the
 *                       per-prefix child uses /Type DeveloperExtensions
 *                       at the pdf-lib level — see PDF 2.0 §7.12.3 Table 7)
 *   /BaseVersion      = /2.0
 *   /ExtensionLevel   = 32001 / 32002 / 32003 / 32004 / 32005
 *   /ExtensionRevision = ":2022" / ":2023" / ":2024"   (note the colon)
 *   /URL              = standard's published URL on iso.org
 *
 * When multiple extensions live under the same prefix (e.g. ISO_), the
 * value is an array of dicts rather than a single dict (§7.12.3
 * "Multiple extensions per developer prefix").
 */

export interface DeveloperExtension {
  /** /BaseVersion — base PDF version (always /2.0 for PDF 2.0 TSs). */
  baseVersion: string;
  /** /ExtensionLevel — integer identifier of the extension. */
  extensionLevel: number;
  /** /ExtensionRevision — text revision (PDF 2.0 onward). */
  extensionRevision?: string;
  /** /URL — informative URL identifying the extension. */
  url?: string;
}

/**
 * Standard developer-extension descriptors for the ISO/TS 32001-04 series.
 * Use these as the array entries under the `ISO_` prefix when emitting
 * extensions.
 */
export const TS_EXTENSIONS = {
  /** ISO/TS 32001:2022 — SHA-3 hash family for digital signatures. */
  ISO_TS_32001: {
    baseVersion: '2.0',
    extensionLevel: 32001,
    extensionRevision: ':2022',
    url: 'https://www.iso.org/standard/45874.html',
  } as DeveloperExtension,
  /** ISO/TS 32002:2022 — Elliptic curve cryptography (ECDSA + EdDSA). */
  ISO_TS_32002: {
    baseVersion: '2.0',
    extensionLevel: 32002,
    extensionRevision: ':2022',
    url: 'https://www.iso.org/standard/45875.html',
  } as DeveloperExtension,
  /** ISO/TS 32003:2023 — AES-GCM encryption (V=6, R=7). */
  ISO_TS_32003: {
    baseVersion: '2.0',
    extensionLevel: 32003,
    extensionRevision: ':2023',
    url: 'https://www.iso.org/standard/45876.html',
  } as DeveloperExtension,
  /** ISO/TS 32004:2024 — PDF MAC integrity protection. */
  ISO_TS_32004: {
    baseVersion: '2.0',
    extensionLevel: 32004,
    extensionRevision: ':2024',
    url: 'https://www.iso.org/standard/45877.html',
  } as DeveloperExtension,
  /** ISO/TS 32005:2023 — PDF 1.7/2.0 namespace mix. */
  ISO_TS_32005: {
    baseVersion: '2.0',
    extensionLevel: 32005,
    extensionRevision: ':2023',
    url: 'https://www.pdfa.org/resource/ISO-32005/',
  } as DeveloperExtension,
} as const;

export class DeveloperExtensionsManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Read the catalog /Extensions dict. Returns a map of
   * developerPrefix → extension(s).
   */
  read(): Record<string, DeveloperExtension[]> {
    if (!this.model.isLoaded()) return {};
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const ext = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Extensions')?.[1]);
    if (!ext?.entries) return {};

    const out: Record<string, DeveloperExtension[]> = {};
    for (const [prefix, value] of ext.entries()) {
      const key = String(prefix).replace(/^\//, '');
      const v = lookup(value);
      const items = v?.array ? v.array.map((item: any) => lookup(item)) : [v];
      const parsed: DeveloperExtension[] = [];
      for (const item of items) {
        if (!item?.entries) continue;
        const baseVersion = String(get(item, '/BaseVersion') ?? '').replace(/^\//, '');
        if (!baseVersion) continue;
        const levelRaw = get(item, '/ExtensionLevel');
        const level = typeof (levelRaw as any)?.asNumber === 'function'
          ? (levelRaw as any).asNumber()
          : Number(String(levelRaw));
        if (!Number.isFinite(level)) continue;
        const e: DeveloperExtension = { baseVersion, extensionLevel: level };
        const rev = get(item, '/ExtensionRevision');
        if (rev) e.extensionRevision = String(rev).replace(/^\((.*)\)$/, '$1');
        const url = get(item, '/URL');
        if (url) e.url = String(url).replace(/^\((.*)\)$/, '$1');
        parsed.push(e);
      }
      if (parsed.length) out[key] = parsed;
    }
    return out;
  }

  /**
   * Replace (or set) the catalog /Extensions entry. Each prefix maps to
   * one or more extension dicts; a single-entry value is emitted as a
   * dict, multi-entry as an array per §7.12.3.
   */
  write(extensions: Record<string, DeveloperExtension[]>): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const prefixes = Object.keys(extensions);
    if (prefixes.length === 0) {
      doc.catalog.delete(PDFName.of('Extensions'));
      return;
    }
    const m = new Map<any, any>();
    for (const prefix of prefixes) {
      const list = extensions[prefix];
      if (!list?.length) continue;
      if (list.length === 1) {
        m.set(PDFName.of(prefix), this.buildExtension(list[0]));
      } else {
        const arr = PDFArray.withContext(ctx);
        for (const e of list) arr.push(this.buildExtension(e));
        m.set(PDFName.of(prefix), arr);
      }
    }
    doc.catalog.set(PDFName.of('Extensions'), PDFDict.fromMapWithContext(m, ctx));
  }

  /**
   * Convenience: ensure the /ISO_ prefix carries the given TS extensions.
   * Merges with any existing /ISO_ entries (deduplicated by /ExtensionLevel).
   */
  ensureISO(ts: DeveloperExtension[]): void {
    const existing = this.read();
    const merged = existing['ISO_'] ?? [];
    for (const ext of ts) {
      const idx = merged.findIndex((e) => e.extensionLevel === ext.extensionLevel);
      if (idx >= 0) merged[idx] = ext;
      else merged.push(ext);
    }
    existing['ISO_'] = merged;
    this.write(existing);
  }

  // ---------- private ----------

  private buildExtension(e: DeveloperExtension): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('DeveloperExtensions'));
    m.set(PDFName.of('BaseVersion'), PDFName.of(e.baseVersion));
    m.set(PDFName.of('ExtensionLevel'), PDFNumber.of(e.extensionLevel));
    if (e.extensionRevision) m.set(PDFName.of('ExtensionRevision'), PDFString.of(e.extensionRevision));
    if (e.url) m.set(PDFName.of('URL'), PDFString.of(e.url));
    return PDFDict.fromMapWithContext(m, ctx);
  }
}
