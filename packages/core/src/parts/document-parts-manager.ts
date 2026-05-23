import { PDFName, PDFArray, PDFDict, PDFNumber, PDFString, decodePDFRawStream, type PDFRef } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Document Parts (DPart) per ISO 32000-2 §14.12 — a hierarchical organisation
 * of pages into a tree of parts. Used by structured workflows: regulatory
 * filings, multi-part deliverables, billing statements where each invoice
 * is a "record" within the document.
 *
 * The catalog gets a /DPartRoot dict that references:
 *   - /DPartRootNode → root DPart node
 *   - /NodeNameList  → array of names defining hierarchy levels
 *                       (e.g. ["Statement", "Account", "Page"])
 *   - /RecordLevel   → integer ≤ length(NodeNameList) indicating the level
 *                       at which records (one per part of structured data)
 *                       start
 *
 * Each DPart node has:
 *   - /Type /DPart
 *   - /Parent → ref to parent DPart (omitted on root)
 *   - /DParts [refs] for non-leaf nodes → child DParts
 *   - /Start (or /Start + /End) for leaf nodes → indirect ref(s) to page
 *     objects (or single ref representing one page)
 *   - /DPM → DocPart Metadata dict (§14.12.5) — semantic key/value bag
 *   - /AF  → array of file specifications (Associated Files)
 *
 * Each page that belongs to a DPart can carry a /DPart back-reference on
 * the page object pointing at the leaf DPart.
 */

export interface DPartMetadata {
  /** Free-form key/value pairs per §14.12.5. Strings only at this layer. */
  [key: string]: string | number | boolean;
}

export interface DPartNode {
  /** 0-based start page index (leaf nodes) — required for leaves. */
  startPage?: number;
  /** 0-based end page index inclusive (leaf nodes spanning a range). Optional. */
  endPage?: number;
  /** DocPart metadata (§14.12.5). Optional. */
  dpm?: DPartMetadata;
  /** Associated-file refs (filespec indirect refs from AttachmentManager). */
  afRefs?: PDFRef[];
  /**
   * Standalone XMP /Metadata stream (§14.12.4.1, PDF 2.0). When present,
   * the manager emits an indirect Type=Metadata Subtype=XML stream and
   * sets /Metadata on this DPart. Use this when the metadata for a
   * DPart is rich/structured — for simple key/value bags, prefer /DPM
   * instead.
   */
  metadataXmp?: string;
  /** Children — nodes nested under this one. Mutually exclusive with startPage. */
  children?: DPartNode[];
}

export interface DPartTree {
  /** Names of each hierarchy level, e.g. ["Statement", "Account", "Page"]. */
  nodeNameList: string[];
  /** Optional record level (§14.12.3 Table 354). */
  recordLevel?: number;
  /** Root of the DPart tree. */
  root: DPartNode;
}

export class DocumentPartsManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Read the catalog /DPartRoot tree. Returns null when the document has
   * no DPart structure.
   */
  read(): DPartTree | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const dpRootRef = get(doc.catalog, '/DPartRoot');
    if (!dpRootRef) return null;
    const dpRoot = lookup(dpRootRef);
    if (!dpRoot?.entries) return null;

    const nodeNameList: string[] = [];
    const nnl = lookup(get(dpRoot, '/NodeNameList'));
    if (nnl && (nnl as any).array) {
      for (const item of (nnl as any).array) {
        nodeNameList.push(this.toName(item) ?? '');
      }
    }
    const recordLevel = this.toNum(get(dpRoot, '/RecordLevel'));
    const rootNode = lookup(get(dpRoot, '/DPartRootNode'));
    if (!rootNode?.entries) return { nodeNameList, recordLevel: recordLevel ?? undefined, root: { children: [] } };

    return {
      nodeNameList,
      recordLevel: recordLevel ?? undefined,
      root: this.readDPartNode(rootNode, ctx),
    };
  }

  /**
   * Replace (or create) the catalog /DPartRoot tree. This is a wholesale
   * write — all existing DPart structure is replaced. Per-page /DPart
   * back-references are stamped on each leaf's pages.
   */
  write(tree: DPartTree): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;

    // Build the root DPart node (recursively allocates child refs)
    const rootRef = ctx.nextRef();
    const rootDict = this.buildDPartNode(tree.root, null, rootRef, ctx);
    ctx.assign(rootRef, rootDict);

    // Build /DPartRoot
    const dpRootMap = new Map<any, any>();
    dpRootMap.set(PDFName.of('Type'), PDFName.of('DPartRoot'));
    dpRootMap.set(PDFName.of('DPartRootNode'), rootRef);
    if (tree.nodeNameList.length > 0) {
      const nnl = PDFArray.withContext(ctx);
      for (const n of tree.nodeNameList) nnl.push(PDFName.of(n));
      dpRootMap.set(PDFName.of('NodeNameList'), nnl);
    }
    if (typeof tree.recordLevel === 'number') {
      dpRootMap.set(PDFName.of('RecordLevel'), PDFNumber.of(tree.recordLevel));
    }
    const dpRootRef = ctx.register(PDFDict.fromMapWithContext(dpRootMap, ctx));
    doc.catalog.set(PDFName.of('DPartRoot'), dpRootRef);
  }

  /** Convenience: leaf-only flat structure where each page is its own part. */
  buildPerPageTree(options: { nodeNameList?: string[]; recordLevel?: number } = {}): DPartTree {
    const nPages = this.model.getDocument().getPageCount();
    const root: DPartNode = {
      children: Array.from({ length: nPages }, (_, i) => ({ startPage: i })),
    };
    return {
      nodeNameList: options.nodeNameList ?? ['Document', 'Page'],
      recordLevel: options.recordLevel,
      root,
    };
  }

  // ---------- private helpers ----------

  private readDPartNode(node: any, ctx: any): DPartNode {
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const out: DPartNode = {};
    const childArr = lookup(get(node, '/DParts'));
    if (childArr && (childArr as any).array && (childArr as any).array.length > 0) {
      const children: DPartNode[] = [];
      for (const childRef of (childArr as any).array) {
        const child = lookup(childRef);
        if (child?.entries) children.push(this.readDPartNode(child, ctx));
      }
      out.children = children;
    } else {
      // Leaf node — read /Start (and optional /End)
      const startRef = get(node, '/Start');
      const endRef = get(node, '/End');
      if (startRef) {
        out.startPage = this.refToPageIndex(startRef);
      }
      if (endRef) {
        const ep = this.refToPageIndex(endRef);
        if (typeof ep === 'number') out.endPage = ep;
      }
    }

    const dpmDict = lookup(get(node, '/DPM'));
    if (dpmDict?.entries) {
      const dpm: DPartMetadata = {};
      for (const [k, v] of dpmDict.entries()) {
        const key = String(k).replace(/^\//, '');
        dpm[key] = this.decodeDpmValue(v);
      }
      out.dpm = dpm;
    }

    const afArr = lookup(get(node, '/AF'));
    if (afArr && (afArr as any).array) {
      out.afRefs = (afArr as any).array;
    }

    // /Metadata stream (PDF 2.0 §14.12.4.1) — standalone XMP packet
    const metaEntry = lookup(get(node, '/Metadata'));
    if (metaEntry) {
      try {
        const bytes = decodePDFRawStream(metaEntry as any).decode();
        out.metadataXmp = new TextDecoder().decode(bytes);
      } catch {
        const raw = (metaEntry as any).getContents?.() ?? (metaEntry as any).contents;
        if (raw instanceof Uint8Array) {
          out.metadataXmp = new TextDecoder().decode(raw);
        }
      }
    }

    return out;
  }

  private buildDPartNode(
    node: DPartNode,
    parentRef: PDFRef | null,
    selfRef: PDFRef,
    ctx: any,
  ): PDFDict {
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('DPart'));
    if (parentRef) m.set(PDFName.of('Parent'), parentRef);

    if (node.children && node.children.length > 0) {
      // Non-leaf: emit /DParts array of child refs
      const childRefs: PDFRef[] = [];
      for (const child of node.children) {
        const cRef = ctx.nextRef();
        childRefs.push(cRef);
      }
      const arr = PDFArray.withContext(ctx);
      for (const r of childRefs) arr.push(r);
      m.set(PDFName.of('DParts'), arr);

      // Recurse — populate the children we just allocated refs for
      for (let i = 0; i < node.children.length; i++) {
        const childDict = this.buildDPartNode(node.children[i], selfRef, childRefs[i], ctx);
        ctx.assign(childRefs[i], childDict);
      }
    } else if (typeof node.startPage === 'number') {
      // Leaf — /Start and optional /End point to page object refs
      const doc = this.model.getDocument();
      const startPage = doc.getPage(node.startPage);
      m.set(PDFName.of('Start'), startPage.ref);
      if (typeof node.endPage === 'number' && node.endPage !== node.startPage) {
        const endPage = doc.getPage(node.endPage);
        m.set(PDFName.of('End'), endPage.ref);
      }
      // Stamp /DPart back-reference on each page in the range
      const lo = node.startPage;
      const hi = node.endPage ?? node.startPage;
      for (let i = lo; i <= hi; i++) {
        try {
          const p = doc.getPage(i);
          (p.node as any).set(PDFName.of('DPart'), selfRef);
        } catch { /* page out of range — ignore */ }
      }
    }

    if (node.dpm && Object.keys(node.dpm).length > 0) {
      const dpmMap = new Map<any, any>();
      for (const [k, v] of Object.entries(node.dpm)) {
        if (typeof v === 'string') dpmMap.set(PDFName.of(k), PDFString.of(v));
        else if (typeof v === 'number') dpmMap.set(PDFName.of(k), PDFNumber.of(v));
        else if (typeof v === 'boolean') dpmMap.set(PDFName.of(k), v ? (PDFName.of('true')) : (PDFName.of('false')));
      }
      m.set(PDFName.of('DPM'), PDFDict.fromMapWithContext(dpmMap, ctx));
    }

    if (node.afRefs && node.afRefs.length > 0) {
      const afArr = PDFArray.withContext(ctx);
      for (const ref of node.afRefs) afArr.push(ref);
      m.set(PDFName.of('AF'), afArr);
    }

    if (node.metadataXmp) {
      const stream = (ctx as any).flateStream(node.metadataXmp, {
        Type: 'Metadata',
        Subtype: 'XML',
      });
      m.set(PDFName.of('Metadata'), ctx.register(stream));
    }

    return PDFDict.fromMapWithContext(m, ctx);
  }

  private refToPageIndex(ref: any): number | undefined {
    const doc = this.model.getDocument();
    const pages = doc.getPages();
    for (let i = 0; i < pages.length; i++) {
      if (pages[i].ref === ref) return i;
    }
    // Sometimes the ref is a PDFRef vs the raw object — string-compare fallback
    const refStr = String(ref);
    for (let i = 0; i < pages.length; i++) {
      if (String(pages[i].ref) === refStr) return i;
    }
    return undefined;
  }

  private decodeDpmValue(v: any): string | number | boolean {
    if (v === null || v === undefined) return '';
    if (typeof (v as any).asNumber === 'function') return (v as any).asNumber();
    const s = String(v);
    if (s === 'true') return true;
    if (s === 'false') return false;
    // PDFString comes through as `(text)`
    const m = s.match(/^\(([\s\S]*)\)$/);
    if (m) return m[1];
    return s.replace(/^\//, '');
  }

  private toName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }
}
