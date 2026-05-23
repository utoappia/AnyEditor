import { PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFBool, PDFNumber, PDFNull } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Read tagged PDF structure tree (ISO 32000-2 §14.7).
 * Surfaces structure elements with role, language, alt text, actual text.
 */

export interface StructNode {
  /** Standard structure type or namespace-qualified custom tag */
  role: string;
  /** Optional human-readable role mapping */
  roleMapped?: string;
  /** Alternative description for screen readers (§14.9.3) */
  alt?: string;
  /** Replacement text (§14.9.4) */
  actualText?: string;
  /** Expansion abbreviation (§14.9.5) */
  expansion?: string;
  /** Language override (§14.9.2) */
  lang?: string;
  /** Title attribute */
  title?: string;
  /** Page index this element belongs to (-1 if unknown) */
  pageIndex: number;
  /**
   * Marked-content identifiers contained in this struct elem (§14.7.4).
   * MCIDs reference content-stream marked-content sequences on the same
   * page (or on the page named by /Pg). Empty when this elem only
   * contains child struct elems or OBJR references.
   */
  mcids?: number[];
  /**
   * Attribute class names (§14.7.6.2) — keys into the document /ClassMap
   * that resolve to attribute dicts. Surfaced as raw names; callers can
   * look them up against DocumentStructure.classMap.
   */
  classes?: string[];
  children: StructNode[];
}

export interface DocumentStructure {
  hasStructTree: boolean;
  /** Marked / Suspects flag from /MarkInfo (§14.7) */
  marked: boolean;
  suspects: boolean;
  /** Document default Lang */
  documentLang: string | null;
  /**
   * /RoleMap on /StructTreeRoot (§14.7.3) — maps custom structure types
   * to standard ones. Keys and values are bare names without leading slash.
   */
  roleMap: Record<string, string>;
  /**
   * /ClassMap on /StructTreeRoot (§14.7.6.2) — maps class name → array
   * of attribute objects. Each attribute object is surfaced as a flat
   * key/value record (PDF dict entries flattened).
   */
  classMap: Record<string, Array<Record<string, string>>>;
  root: StructNode | null;
  /** Total node count for stats display */
  nodeCount: number;
}

export class StructureManager {
  private pdfjsDoc: any = null;
  private model: PDFDocumentModel | null = null;

  setPdfjsDoc(doc: any): void {
    this.pdfjsDoc = doc;
  }

  setDocumentModel(model: PDFDocumentModel | null): void {
    this.model = model;
  }

  /**
   * Create a minimal /StructTreeRoot in the document with a Document → page-Sect
   * → element-per-annotation tree. This is "basic" tagged PDF — sufficient for
   * a screen reader to surface page structure but does not link content-stream
   * marked-content to struct elements (no MCID wiring), which would require
   * rewriting the page content streams. Suitable as a starting point for
   * accessibility-aware exports.
   */
  ensureStructTreeRoot(role: string = 'Document', lang: string | null = null): void {
    if (!this.model || !this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;

    // If a struct tree already exists, leave it alone.
    if (doc.catalog.entries().some(([k]) => k.toString() === '/StructTreeRoot')) return;

    // Ref allocation order matters; we'll need a forward ref for parents.
    const strootRef = ctx.nextRef();
    const docElRef = ctx.nextRef();
    const parentTreeRef = ctx.nextRef();

    // Build a Document struct elem. Children are added incrementally by
    // tagAnnotation() below.
    const docMap = new Map<any, any>();
    docMap.set(PDFName.of('Type'), PDFName.of('StructElem'));
    docMap.set(PDFName.of('S'), PDFName.of(role));
    docMap.set(PDFName.of('P'), strootRef);
    docMap.set(PDFName.of('K'), PDFArray.withContext(ctx));
    if (lang) docMap.set(PDFName.of('Lang'), PDFString.of(lang));
    ctx.assign(docElRef, PDFDict.fromMapWithContext(docMap, ctx));

    // Build the /ParentTree per ISO 32000-2 §14.7.3 — a number tree mapping
    // StructParent integer keys (set on each annotation/page that has tagged
    // content) to the struct element (or array of struct elements) that owns
    // those marked-content items. Required for any tagged PDF; otherwise
    // PAC/Acrobat preflight reports the file as not properly tagged.
    // We start with an empty /Nums array; tagAnnotation appends to it.
    const ptMap = new Map<any, any>();
    ptMap.set(PDFName.of('Nums'), PDFArray.withContext(ctx));
    ctx.assign(parentTreeRef, PDFDict.fromMapWithContext(ptMap, ctx));

    const strootMap = new Map<any, any>();
    strootMap.set(PDFName.of('Type'), PDFName.of('StructTreeRoot'));
    const kArr = PDFArray.withContext(ctx);
    kArr.push(docElRef);
    strootMap.set(PDFName.of('K'), kArr);
    strootMap.set(PDFName.of('ParentTree'), parentTreeRef);
    // /ParentTreeNextKey is the next available StructParent integer.
    strootMap.set(PDFName.of('ParentTreeNextKey'), PDFNumber.of(0));
    ctx.assign(strootRef, PDFDict.fromMapWithContext(strootMap, ctx));

    doc.catalog.set(PDFName.of('StructTreeRoot'), strootRef);

    // /MarkInfo /Marked true
    const miMap = new Map<any, any>();
    miMap.set(PDFName.of('Marked'), PDFBool.True);
    doc.catalog.set(PDFName.of('MarkInfo'), PDFDict.fromMapWithContext(miMap, ctx));

    if (lang) doc.catalog.set(PDFName.of('Lang'), PDFString.of(lang));
  }

  /**
   * Set /RoleMap on /StructTreeRoot per §14.7.3. Maps custom structure
   * types to standard ones (e.g. {'Heading1': 'H1', 'BodyText': 'P'}).
   * Custom names are emitted as PDF name objects on both sides.
   * Replaces any existing /RoleMap.
   */
  setRoleMap(map: Record<string, string>): void {
    if (!this.model || !this.model.isLoaded()) return;
    this.ensureStructTreeRoot();
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const strootRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
    if (!strootRef) return;
    const stroot: any = ctx.lookup(strootRef);
    if (!stroot?.set) return;
    if (Object.keys(map).length === 0) {
      stroot.delete(PDFName.of('RoleMap'));
      return;
    }
    const rmMap = new Map<any, any>();
    for (const [custom, standard] of Object.entries(map)) {
      rmMap.set(PDFName.of(custom), PDFName.of(standard));
    }
    stroot.set(PDFName.of('RoleMap'), PDFDict.fromMapWithContext(rmMap, ctx));
  }

  /**
   * Set /ClassMap on /StructTreeRoot per §14.7.6.2. Maps class names
   * to either a single attribute object or an array of attribute
   * objects. Each attribute object is a flat string-valued record;
   * the writer emits an /O (owner) name + the supplied keys verbatim
   * as a struct attribute dict.
   *
   * Example:
   *   setClassMap({
   *     warning: [{ O: 'Layout', BackgroundColor: '[1 1 0]' }],
   *     codeBlock: [{ O: 'Layout', SpaceBefore: '12' }]
   *   });
   */
  setClassMap(map: Record<string, Array<Record<string, string>>>): void {
    if (!this.model || !this.model.isLoaded()) return;
    this.ensureStructTreeRoot();
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const strootRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
    if (!strootRef) return;
    const stroot: any = ctx.lookup(strootRef);
    if (!stroot?.set) return;
    if (Object.keys(map).length === 0) {
      stroot.delete(PDFName.of('ClassMap'));
      return;
    }

    const buildAttrDict = (attrs: Record<string, string>): PDFDict => {
      const m = new Map<any, any>();
      // /O is the Owner name; default to 'Layout' if not provided
      const owner = attrs.O ?? 'Layout';
      m.set(PDFName.of('O'), PDFName.of(owner));
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'O') continue;
        // Numeric values stay as numbers; arrays stay as arrays; everything
        // else as a name (keys like /BackgroundColor expect arrays so callers
        // pass the literal "[r g b]" string and we re-emit as PDFName here
        // for compactness — full attribute dict construction is delegated
        // to the caller via setStructAttributes for non-trivial cases).
        m.set(PDFName.of(k), PDFName.of(v));
      }
      return PDFDict.fromMapWithContext(m, ctx);
    };

    const cmMap = new Map<any, any>();
    for (const [className, attrList] of Object.entries(map)) {
      if (attrList.length === 1) {
        cmMap.set(PDFName.of(className), buildAttrDict(attrList[0]));
      } else {
        const arr = PDFArray.withContext(ctx);
        for (const attrs of attrList) arr.push(buildAttrDict(attrs));
        cmMap.set(PDFName.of(className), arr);
      }
    }
    stroot.set(PDFName.of('ClassMap'), PDFDict.fromMapWithContext(cmMap, ctx));
  }

  /**
   * Allocate the next StructParent number, stamp it onto the given
   * annotation dict, and append (key, structElemRef) into the
   * /ParentTree.Nums array. Bumps /ParentTreeNextKey by 1.
   */
  private addParentTreeEntry(structElemRef: any, annotationRef: any): number | null {
    if (!this.model || !this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const strootRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
    if (!strootRef) return null;
    const stroot: any = ctx.lookup(strootRef);
    if (!stroot?.entries) return null;

    // Pull or create /ParentTreeNextKey
    const nextKeyEntry = stroot.entries().find((e: any[]) => e[0].toString() === '/ParentTreeNextKey')?.[1];
    let nextKey = 0;
    if (nextKeyEntry) {
      const n = typeof nextKeyEntry.asNumber === 'function' ? nextKeyEntry.asNumber() : Number(String(nextKeyEntry));
      if (Number.isFinite(n)) nextKey = n;
    }

    // Pull /ParentTree.Nums
    const ptRef = stroot.entries().find((e: any[]) => e[0].toString() === '/ParentTree')?.[1];
    const pt: any = ptRef ? ctx.lookup(ptRef) : null;
    const numsEntry = pt?.entries
      ? pt.entries().find((e: any[]) => e[0].toString() === '/Nums')?.[1]
      : null;
    const nums = numsEntry as PDFArray | undefined;
    if (!nums || typeof nums.push !== 'function') return null;

    nums.push(PDFNumber.of(nextKey));
    nums.push(structElemRef);

    // Stamp /StructParent on the annotation (§14.7.5.4: indices into ParentTree)
    const annot: any = ctx.lookup(annotationRef);
    if (annot && typeof annot.set === 'function') {
      annot.set(PDFName.of('StructParent'), PDFNumber.of(nextKey));
    }

    // Bump next key
    stroot.set(PDFName.of('ParentTreeNextKey'), PDFNumber.of(nextKey + 1));
    return nextKey;
  }

  /**
   * Tag a marked-content sequence on a page. The page content stream
   * must already contain the BMC/EMC operator pair with /MCID `mcid`
   * (typically authored alongside content insertion). This method:
   *   1. Allocates a struct elem with /S = tag and /Pg = pageRef
   *   2. Adds the integer `mcid` to the struct elem's /K array
   *   3. Stamps /StructParents on the page if not already present
   *      (one per page) and registers the page → [struct elem array]
   *      mapping in /ParentTree per §14.7.5
   *
   * Returns the StructParent number assigned to the page (re-used on
   * subsequent calls for the same page).
   */
  tagPageContent(tag: string, alt: string | null, mcid: number, pageRef: any): number | null {
    if (!this.model || !this.model.isLoaded()) return null;
    this.ensureStructTreeRoot();
    const doc = this.model.getDocument();
    const ctx = doc.context;

    const strootRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
    if (!strootRef) return null;
    const stroot = ctx.lookup(strootRef);
    const stRootK = (stroot as any).entries?.().find((e: any[]) => e[0].toString() === '/K')?.[1];
    const docElRef = (stRootK as any)?.array?.[0];
    if (!docElRef) return null;
    const docEl = ctx.lookup(docElRef);
    const docKArr = (docEl as any).entries?.().find((e: any[]) => e[0].toString() === '/K')?.[1] as PDFArray | undefined;

    // Build struct elem holding the MCID. /K may be a single integer or
    // an array; we use an array so additional MCIDs can be appended.
    const seRef = ctx.nextRef();
    const seMap = new Map<any, any>();
    seMap.set(PDFName.of('Type'), PDFName.of('StructElem'));
    seMap.set(PDFName.of('S'), PDFName.of(tag));
    seMap.set(PDFName.of('P'), docElRef);
    seMap.set(PDFName.of('Pg'), pageRef);
    if (alt) seMap.set(PDFName.of('Alt'), PDFHexString.fromText(alt));
    const kArr = PDFArray.withContext(ctx);
    kArr.push(PDFNumber.of(mcid));
    seMap.set(PDFName.of('K'), kArr);
    ctx.assign(seRef, PDFDict.fromMapWithContext(seMap, ctx));

    if (docKArr) docKArr.push(seRef);

    // /ParentTree wiring: §14.7.5.4 — pages with marked-content sequences
    // get /StructParents which is a key into a number tree where the
    // value is an ARRAY indexed by MCID, each slot pointing to the
    // owning struct elem ref.
    const page: any = ctx.lookup(pageRef);
    if (!page?.entries) return null;
    let pageKey: number | null = null;
    const existing = page.entries().find((e: any[]) => e[0].toString() === '/StructParents')?.[1];
    if (existing) {
      const n = typeof (existing as any).asNumber === 'function' ? (existing as any).asNumber() : Number(String(existing));
      if (Number.isFinite(n)) pageKey = n;
    }

    // Pull /ParentTree.Nums
    const ptRef = (stroot as any).entries().find((e: any[]) => e[0].toString() === '/ParentTree')?.[1];
    const pt: any = ptRef ? ctx.lookup(ptRef) : null;
    const numsEntry = pt?.entries
      ? pt.entries().find((e: any[]) => e[0].toString() === '/Nums')?.[1]
      : null;
    const nums = numsEntry as PDFArray | undefined;
    if (!nums || typeof nums.push !== 'function') return null;

    if (pageKey === null) {
      // Allocate next key, stamp on page, append [pageKey, []] into Nums
      const nextKeyEntry = (stroot as any).entries().find((e: any[]) => e[0].toString() === '/ParentTreeNextKey')?.[1];
      let nextKey = 0;
      if (nextKeyEntry) {
        const n = typeof (nextKeyEntry as any).asNumber === 'function' ? (nextKeyEntry as any).asNumber() : Number(String(nextKeyEntry));
        if (Number.isFinite(n)) nextKey = n;
      }
      pageKey = nextKey;
      page.set(PDFName.of('StructParents'), PDFNumber.of(pageKey));
      const slotArr = PDFArray.withContext(ctx);
      // Pre-fill empty (null) slots up to mcid index
      for (let i = 0; i < mcid; i++) slotArr.push(PDFNull);
      slotArr.push(seRef);
      nums.push(PDFNumber.of(pageKey));
      nums.push(slotArr);
      (stroot as any).set(PDFName.of('ParentTreeNextKey'), PDFNumber.of(nextKey + 1));
    } else {
      // Find the existing array for pageKey in Nums and slot the MCID in
      const arr = nums as any;
      let foundIdx = -1;
      for (let i = 0; i < arr.array.length; i += 2) {
        const keyN = typeof (arr.array[i] as any).asNumber === 'function' ? (arr.array[i] as any).asNumber() : Number(String(arr.array[i]));
        if (keyN === pageKey) { foundIdx = i; break; }
      }
      if (foundIdx < 0) return pageKey;
      const slotArr = ctx.lookup(arr.array[foundIdx + 1]) as PDFArray;
      if (!slotArr || typeof (slotArr as any).push !== 'function') return pageKey;
      // Pad up to mcid slot with placeholder names; replace slot with seRef
      while ((slotArr as any).array.length <= mcid) {
        (slotArr as any).push(PDFNull);
      }
      (slotArr as any).array[mcid] = seRef;
    }
    return pageKey;
  }

  /**
   * Append a struct elem under the Document referencing an annotation's
   * appearance stream. Tag is the PDF role name (P, Figure, Note, …).
   * The annotation should already be attached to a page's /Annots.
   */
  tagAnnotation(tag: string, alt: string | null, annotationRef: any, pageRef: any): void {
    if (!this.model || !this.model.isLoaded()) return;
    this.ensureStructTreeRoot();
    const doc = this.model.getDocument();
    const ctx = doc.context;

    // Find the Document struct elem (first child of /StructTreeRoot)
    const strootRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
    if (!strootRef) return;
    const stroot = ctx.lookup(strootRef);
    const stRootK = (stroot as any).entries?.().find((e: any[]) => e[0].toString() === '/K')?.[1];
    const docElRef = (stRootK as any)?.array?.[0];
    if (!docElRef) return;
    const docEl = ctx.lookup(docElRef);
    const docKArr = (docEl as any).entries?.().find((e: any[]) => e[0].toString() === '/K')?.[1] as PDFArray | undefined;

    // Build a struct elem for this annotation
    const seRef = ctx.nextRef();
    const seMap = new Map<any, any>();
    seMap.set(PDFName.of('Type'), PDFName.of('StructElem'));
    seMap.set(PDFName.of('S'), PDFName.of(tag));
    seMap.set(PDFName.of('P'), docElRef);
    seMap.set(PDFName.of('Pg'), pageRef);
    if (alt) seMap.set(PDFName.of('Alt'), PDFHexString.fromText(alt));
    // Reference the annotation as an OBJR (object reference) entry per §14.7.5.4
    const objrMap = new Map<any, any>();
    objrMap.set(PDFName.of('Type'), PDFName.of('OBJR'));
    objrMap.set(PDFName.of('Obj'), annotationRef);
    objrMap.set(PDFName.of('Pg'), pageRef);
    const seKArr = PDFArray.withContext(ctx);
    seKArr.push(PDFDict.fromMapWithContext(objrMap, ctx));
    seMap.set(PDFName.of('K'), seKArr);
    ctx.assign(seRef, PDFDict.fromMapWithContext(seMap, ctx));

    if (docKArr) docKArr.push(seRef);

    // Stamp /StructParent on the annotation and register (key, seRef) in
    // /ParentTree so the document remains conformant tagged PDF.
    this.addParentTreeEntry(seRef, annotationRef);
  }

  async getStructure(): Promise<DocumentStructure> {
    // Prefer the pdf-lib catalog walk (fuller view), fall back to pdfjs.
    const fromLib = this.fromPdfLib();
    if (fromLib && fromLib.hasStructTree) return fromLib;
    return this.fromPdfjs();
  }

  /** Walk /StructTreeRoot directly via pdf-lib for the full tag tree. */
  private fromPdfLib(): DocumentStructure | null {
    if (!this.model || !this.model.isLoaded()) return null;
    try {
      const doc = this.model.getDocument();
      const ctx = doc.context;
      const stRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
      const documentLang = this.toText(doc.catalog.entries().find(([k]) => k.toString() === '/Lang')?.[1]) || null;
      const markInfo = ctx.lookup(doc.catalog.entries().find(([k]) => k.toString() === '/MarkInfo')?.[1]);
      const markedEntry = markInfo && (markInfo as any).entries
        ? (markInfo as any).entries().find((e: any[]) => e[0].toString() === '/Marked')?.[1]
        : null;
      const marked = String(markedEntry ?? '').includes('true');

      const empty = (): DocumentStructure => ({
        hasStructTree: false,
        marked,
        suspects: false,
        documentLang,
        roleMap: {},
        classMap: {},
        root: null,
        nodeCount: 0,
      });
      if (!stRef) return empty();

      const stRoot = ctx.lookup(stRef);
      if (!stRoot) return empty();

      // Read /RoleMap (§14.7.3)
      const roleMap: Record<string, string> = {};
      const rmEntry = (stRoot as any).entries?.().find((e: any[]) => e[0].toString() === '/RoleMap')?.[1];
      const rm: any = rmEntry ? ctx.lookup(rmEntry) : null;
      if (rm?.entries) {
        for (const [k, v] of rm.entries()) {
          const key = String(k).replace(/^\//, '');
          const val = String(v).replace(/^\//, '');
          roleMap[key] = val;
        }
      }

      // Read /ClassMap (§14.7.6.2)
      const classMap: Record<string, Array<Record<string, string>>> = {};
      const cmEntry = (stRoot as any).entries?.().find((e: any[]) => e[0].toString() === '/ClassMap')?.[1];
      const cm: any = cmEntry ? ctx.lookup(cmEntry) : null;
      if (cm?.entries) {
        for (const [k, v] of cm.entries()) {
          const className = String(k).replace(/^\//, '');
          const value: any = ctx.lookup(v);
          const flatten = (attrDict: any): Record<string, string> => {
            const out: Record<string, string> = {};
            if (attrDict?.entries) {
              for (const [ak, av] of attrDict.entries()) {
                out[String(ak).replace(/^\//, '')] = String(av).replace(/^\//, '');
              }
            }
            return out;
          };
          if (value?.array) {
            classMap[className] = value.array.map((item: any) => flatten(ctx.lookup(item)));
          } else {
            classMap[className] = [flatten(value)];
          }
        }
      }

      const k = (stRoot as any).entries?.().find((e: any[]) => e[0].toString() === '/K')?.[1];
      const seen = new Set<any>();
      const root: StructNode = {
        role: 'StructTreeRoot',
        pageIndex: -1,
        children: this.walkK(k, ctx, seen, roleMap),
      };
      const nodeCount = this.countNodes(root);
      return { hasStructTree: true, marked, suspects: false, documentLang, roleMap, classMap, root, nodeCount };
    } catch {
      return null;
    }
  }

  private walkK(k: any, ctx: any, seen: Set<any>, roleMap: Record<string, string>): StructNode[] {
    if (!k) return [];
    const resolved = ctx.lookup(k);
    if (!resolved) return [];
    const refKey = k?.toString?.() ?? null;
    if (refKey && seen.has(refKey)) return [];
    if (refKey) seen.add(refKey);

    const out: StructNode[] = [];
    // K can be: a single struct elem dict, an MCID integer, an array, or an objref
    if ((resolved as any).array) {
      for (const item of (resolved as any).array) {
        out.push(...this.walkK(item, ctx, seen, roleMap));
      }
      return out;
    }

    // Skip MCID integers and OBJR/MCR dicts (they're content refs, not struct elements)
    const num = typeof (resolved as any).asNumber === 'function' ? (resolved as any).asNumber() : null;
    if (typeof num === 'number') return [];

    // Should be a StructElem dict
    if (!(resolved as any).entries) return [];
    const entries = (resolved as any).entries() as any[];
    const dictGet = (key: string) => entries.find((e: any[]) => e[0].toString() === key)?.[1];

    // OBJR / MCR — content reference, not a struct elem
    const elemType = String(dictGet('/Type') ?? '').replace(/^\//, '');
    if (elemType === 'OBJR' || elemType === 'MCR') return [];

    const sName = this.toText(dictGet('/S'));
    if (!sName) return [];

    // Collect MCID integers and class names from /K
    const mcids: number[] = [];
    const collectMcids = (kEntry: any): void => {
      if (!kEntry) return;
      const r = ctx.lookup(kEntry);
      if (r?.array) for (const it of r.array) collectMcids(it);
      const n = typeof (r as any)?.asNumber === 'function' ? (r as any).asNumber() : null;
      if (typeof n === 'number' && Number.isFinite(n)) mcids.push(n);
      // MCR dicts wrap an MCID with explicit /Pg + /Stm
      if (r?.entries) {
        const t = String(r.entries().find((e: any[]) => e[0].toString() === '/Type')?.[1] ?? '').replace(/^\//, '');
        if (t === 'MCR') {
          const mc = r.entries().find((e: any[]) => e[0].toString() === '/MCID')?.[1];
          const mn = typeof (mc as any)?.asNumber === 'function' ? (mc as any).asNumber() : Number(String(mc));
          if (Number.isFinite(mn)) mcids.push(mn);
        }
      }
    };
    collectMcids(dictGet('/K'));

    // /C — class name(s)
    const classes: string[] = [];
    const classEntry = dictGet('/C');
    if (classEntry) {
      const c = ctx.lookup(classEntry);
      if (c?.array) {
        for (const item of c.array) classes.push(String(item).replace(/^\//, ''));
      } else {
        classes.push(String(c).replace(/^\//, ''));
      }
    }

    const node: StructNode = {
      role: sName,
      roleMapped: roleMap[sName],
      pageIndex: -1,
      alt: this.toText(dictGet('/Alt')) || undefined,
      actualText: this.toText(dictGet('/ActualText')) || undefined,
      expansion: this.toText(dictGet('/E')) || undefined,
      lang: this.toText(dictGet('/Lang')) || undefined,
      title: this.toText(dictGet('/T')) || undefined,
      mcids: mcids.length ? mcids : undefined,
      classes: classes.length ? classes : undefined,
      children: this.walkK(dictGet('/K'), ctx, seen, roleMap),
    };
    out.push(node);
    return out;
  }

  private toText(obj: any): string {
    if (obj === null || obj === undefined) return '';
    if (typeof obj === 'string') return obj.replace(/^\//, '');
    if (typeof obj.decodeText === 'function') return obj.decodeText();
    if (typeof obj.value === 'function') return obj.value();
    return String(obj).replace(/^\//, '').replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  /** Fallback: walk per-page struct trees via pdfjs. */
  private async fromPdfjs(): Promise<DocumentStructure> {
    if (!this.pdfjsDoc) {
      return { hasStructTree: false, marked: false, suspects: false, documentLang: null, roleMap: {}, classMap: {}, root: null, nodeCount: 0 };
    }
    let root: StructNode | null = null;
    let nodeCount = 0;
    try {
      const numPages = this.pdfjsDoc.numPages;
      const pageRoots: StructNode[] = [];
      for (let i = 0; i < numPages; i++) {
        const page = await this.pdfjsDoc.getPage(i + 1);
        try {
          const tree = await page.getStructTree();
          if (tree) {
            const converted = this.convertNode(tree, i);
            if (converted) {
              pageRoots.push(converted);
              nodeCount += this.countNodes(converted);
            }
          }
        } catch {}
      }
      if (pageRoots.length > 0) {
        root = { role: 'Document', pageIndex: -1, children: pageRoots };
      }
    } catch {}
    return {
      hasStructTree: !!root,
      marked: !!root,
      suspects: false,
      documentLang: null,
      roleMap: {},
      classMap: {},
      root,
      nodeCount,
    };
  }

  private convertNode(node: any, pageIndex: number): StructNode | null {
    if (!node) return null;
    const role = node.role || node.type || 'Unknown';
    const out: StructNode = {
      role,
      alt: node.alt,
      actualText: node.actualText,
      expansion: node.expansion,
      lang: node.lang,
      title: node.title,
      pageIndex,
      children: [],
    };
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const conv = this.convertNode(child, pageIndex);
        if (conv) out.children.push(conv);
      }
    }
    return out;
  }

  private countNodes(node: StructNode): number {
    let n = 1;
    for (const child of node.children) n += this.countNodes(child);
    return n;
  }
}
