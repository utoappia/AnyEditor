import { PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFNumber, decodePDFRawStream } from 'pdf-lib';
import { PDFDocumentModel } from '../parser/document-model';

/**
 * Associated File Relationship taxonomy per ISO 32000-2 §14.13.4 Table 408.
 *   Source    — alternate representation of the source content
 *   Data      — data the file is based on
 *   Alternative — alternative representation of the page contents
 *   Supplement — additional supporting material
 *   EncryptedPayload — encrypted-payload wrapper documents (§7.6.7)
 *   FormData  — submission-format form data (FDF/XFDF)
 *   Schema    — schema for structured data
 *   Unspecified — relationship not characterized (default)
 */
export type AFRelationship =
  | 'Source'
  | 'Data'
  | 'Alternative'
  | 'Supplement'
  | 'EncryptedPayload'
  | 'FormData'
  | 'Schema'
  | 'Unspecified';

/**
 * Target object on which to attach an Associated File per §14.13. AF arrays
 * may live on the catalog, a page, an annotation, a structure element,
 * a Form / Image XObject, a metadata stream, or marked-content properties.
 *
 * For arbitrary owners pass `{ kind: 'object', dict }` and supply the
 * pdf-lib dict directly.
 */
export type AttachmentTarget =
  | { kind: 'catalog' }
  | { kind: 'page'; pageIndex: number }
  | { kind: 'annotation'; pageIndex: number; annotationIndex: number }
  | { kind: 'object'; dict: any };

export interface EmbeddedFile {
  /** Name in the /EmbeddedFiles name tree */
  name: string;
  /** Filename from /Filespec /F or /UF */
  fileName: string;
  /** Bytes of the file */
  bytes: Uint8Array;
  /** Optional MIME type / subtype */
  mimeType: string | null;
  /** Optional description */
  description: string;
  /** Optional creation/modification date strings */
  creationDate: string | null;
  modificationDate: string | null;
  /** Size in bytes (from /Params /Size) */
  size: number;
  /** /AFRelationship name on the file spec (§14.13.4). null when unset. */
  afRelationship?: AFRelationship | null;
  /**
   * If the file was discovered through an /AF array on a specific object,
   * this surfaces where it lives. Otherwise the file is in the
   * /EmbeddedFiles name tree at catalog level.
   */
  attachedTo?: AttachmentTarget | null;
}

/**
 * Read and write file attachments embedded in the PDF.
 * Per ISO 32000-2 §7.11 (file specifications) and §7.11.4 (embedded file streams).
 */
export class AttachmentManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Enumerate every embedded file in the document, both at the catalog
   * level (Names → EmbeddedFiles name tree, §7.11.4.2) and via FileAttachment
   * annotations on individual pages (§12.5.6.15).
   */
  list(): EmbeddedFile[] {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const out: EmbeddedFile[] = [];

    // Catalog → /Names → /EmbeddedFiles name tree
    const namesEntry = doc.catalog.entries().find(([k]) => k.toString() === '/Names');
    if (namesEntry) {
      const names = this.lookup(namesEntry[1]);
      if (names && this.isDict(names)) {
        const ef = this.dictGet(names, '/EmbeddedFiles');
        if (ef) {
          const tree = this.lookup(ef);
          this.walkNameTree(tree, (name, value) => {
            const file = this.parseFileSpec(name, value);
            if (file) out.push(file);
          });
        }
      }
    }

    // FileAttachment annotations on pages
    const pages = doc.getPages();
    pages.forEach((page) => {
      const annots = page.node.get(PDFName.of('Annots'));
      if (!annots) return;
      const arr = this.lookup(annots);
      if (!arr || !Array.isArray((arr as any).array)) return;
      for (const item of (arr as any).array) {
        const annoDict = this.lookup(item);
        if (!annoDict || !this.isDict(annoDict)) continue;
        const subtype = this.dictGet(annoDict, '/Subtype');
        if (String(subtype) !== '/FileAttachment') continue;
        const fs = this.dictGet(annoDict, '/FS');
        if (!fs) continue;
        const file = this.parseFileSpec('(annotation attachment)', this.lookup(fs));
        if (file) out.push(file);
      }
    });

    return out;
  }

  /**
   * Embed a file. By default it goes into the catalog-level /EmbeddedFiles
   * name tree (§7.11.4.2). When `attachAs` is set, the resulting filespec
   * is ALSO added to the target's /AF array (§14.13) — making it an
   * Associated File semantically tied to the catalog or a specific page.
   *
   * Returns `{ treeKey, fileSpecRef }`. `treeKey` is the name assigned in the
   * /EmbeddedFiles name tree (empty string if `addToNameTree` was false).
   * `fileSpecRef` is the indirect reference to the constructed Filespec
   * dictionary — useful when attaching the same file to a /FS slot on a
   * FileAttachment annotation.
   */
  attach(
    fileName: string,
    bytes: Uint8Array,
    options: {
      mimeType?: string;
      description?: string;
      /** /AFRelationship taxonomy (§14.13.4 Table 408) */
      afRelationship?: AFRelationship;
      /**
       * If set, also append the filespec to the target's /AF array. Independent
       * of the name-tree placement — both can happen for the same filespec.
       */
      attachAs?: AttachmentTarget;
      /**
       * Add to /EmbeddedFiles name tree as well (default true). Set false to
       * attach ONLY as an Associated File on a target.
       */
      addToNameTree?: boolean;
    } = {},
  ): { treeKey: string; fileSpecRef: any } {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const addToNameTree = options.addToNameTree !== false;

    // Embedded file stream (Type EmbeddedFile, §7.11.4.1)
    const efStreamDict: any = {
      Type: 'EmbeddedFile',
      Subtype: options.mimeType ? options.mimeType.replace(/\//g, '#2F') : undefined,
      Params: ctx.obj({
        Size: bytes.length,
        ModDate: this.formatDate(new Date()),
      }),
    };
    Object.keys(efStreamDict).forEach((k) => efStreamDict[k] === undefined && delete efStreamDict[k]);

    // Use ctx.flateStream for compression
    const efStream = (ctx as any).flateStream(bytes, efStreamDict);
    const efRef = ctx.register(efStream);

    // Filespec dictionary (§7.11.3)
    const fsMap = new Map<any, any>();
    fsMap.set(PDFName.of('Type'), PDFName.of('Filespec'));
    fsMap.set(PDFName.of('F'), PDFString.of(fileName));
    fsMap.set(PDFName.of('UF'), PDFHexString.fromText(fileName));
    if (options.description) {
      fsMap.set(PDFName.of('Desc'), PDFString.of(options.description));
    }
    if (options.afRelationship) {
      // /AFRelationship belongs on the file specification dict per §14.13.3
      fsMap.set(PDFName.of('AFRelationship'), PDFName.of(options.afRelationship));
    }
    const efDict = new Map<any, any>();
    efDict.set(PDFName.of('F'), efRef);
    efDict.set(PDFName.of('UF'), efRef);
    fsMap.set(PDFName.of('EF'), PDFDict.fromMapWithContext(efDict, ctx));
    const fsRef = ctx.register(PDFDict.fromMapWithContext(fsMap, ctx));

    let treeKey = '';
    if (addToNameTree) {
      // Add to /Names → /EmbeddedFiles name tree
      let namesDict: PDFDict;
      const namesEntry = doc.catalog.entries().find(([k]) => k.toString() === '/Names');
      if (namesEntry) {
        namesDict = this.lookup(namesEntry[1]) as PDFDict;
      } else {
        namesDict = PDFDict.fromMapWithContext(new Map(), ctx);
        doc.catalog.set(PDFName.of('Names'), namesDict);
      }
      let efNameTree: PDFDict | null = null;
      const existingEf = this.dictGet(namesDict, '/EmbeddedFiles');
      if (existingEf) {
        efNameTree = this.lookup(existingEf) as PDFDict;
      } else {
        efNameTree = PDFDict.fromMapWithContext(new Map(), ctx);
        (namesDict as any).set(PDFName.of('EmbeddedFiles'), efNameTree);
      }
      let namesArr: PDFArray;
      const existingNamesArr = this.dictGet(efNameTree as any, '/Names');
      if (existingNamesArr && (existingNamesArr as any).array) {
        namesArr = existingNamesArr as PDFArray;
      } else {
        namesArr = PDFArray.withContext(ctx);
        (efNameTree as any).set(PDFName.of('Names'), namesArr);
      }
      treeKey = fileName;
      namesArr.push(PDFHexString.fromText(treeKey));
      namesArr.push(fsRef);
    }

    if (options.attachAs) {
      this.appendToAfArray(options.attachAs, fsRef);
    }

    return { treeKey, fileSpecRef: fsRef };
  }

  /**
   * Attach an EXISTING file specification (already in the /EmbeddedFiles
   * tree) as an Associated File on a different target. Useful when the same
   * file is referenced semantically from multiple places.
   */
  associateExisting(target: AttachmentTarget, treeKey: string): boolean {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    // Walk the EmbeddedFiles tree to find the filespec ref
    const namesDict = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Names')?.[1]);
    if (!namesDict) return false;
    const efTree = lookup(this.dictGet(namesDict, '/EmbeddedFiles'));
    if (!efTree) return false;
    let foundRef: any = null;
    this.walkNameTree(efTree, (key, value) => {
      if (key === treeKey) foundRef = value;
    });
    if (!foundRef) return false;
    this.appendToAfArray(target, foundRef);
    return true;
  }

  /**
   * Resolve a Filespec reference (typically the /FS entry from a
   * FileAttachment annotation) into an EmbeddedFile with the bytes.
   * Returns null when the ref doesn't point at a valid file specification.
   */
  resolveFileSpec(fsRef: any, hint = '(annotation attachment)'): EmbeddedFile | null {
    return this.parseFileSpec(hint, this.lookup(fsRef));
  }

  /** Read all Associated Files attached to a specific target object. */
  listAssociatedFiles(target: AttachmentTarget): EmbeddedFile[] {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const owner = this.resolveAfOwner(target);
    if (!owner?.entries) return [];
    const af = lookup(this.dictGet(owner, '/AF'));
    if (!af || !(af as any).array) return [];
    const out: EmbeddedFile[] = [];
    for (const ref of (af as any).array) {
      const fs = lookup(ref);
      const file = this.parseFileSpec('(associated file)', fs);
      if (file) {
        file.attachedTo = target;
        out.push(file);
      }
    }
    return out;
  }

  /**
   * Append a filespec ref to the /AF array of the given target object,
   * creating the array if absent. Used by attach() and associateExisting().
   */
  private appendToAfArray(target: AttachmentTarget, fsRef: any): void {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const owner = this.resolveAfOwner(target);
    if (!owner) return;
    const existing = (owner as any).get?.(PDFName.of('AF'))
      ?? this.dictGet(owner as any, '/AF');
    let arr: PDFArray;
    if (existing) {
      const resolved = this.lookup(existing);
      if (resolved && typeof (resolved as PDFArray).push === 'function') {
        arr = resolved as PDFArray;
      } else {
        arr = PDFArray.withContext(ctx);
        if (resolved && Array.isArray((resolved as any).array)) {
          for (const item of (resolved as any).array) arr.push(item);
        }
      }
    } else {
      arr = PDFArray.withContext(ctx);
    }
    arr.push(fsRef);
    (owner as any).set?.(PDFName.of('AF'), arr);
  }

  /**
   * Resolve the dictionary object that owns the /AF array for the given
   * target. Catalog/page resolve via pdf-lib; annotations are pulled by
   * (pageIndex, index) into the page's /Annots; arbitrary objects accept
   * the pdf-lib dict directly.
   */
  private resolveAfOwner(target: AttachmentTarget): any {
    const doc = this.model.getDocument();
    if (target.kind === 'catalog') return doc.catalog;
    if (target.kind === 'page') {
      try {
        return doc.getPage(target.pageIndex).node;
      } catch {
        return null;
      }
    }
    if (target.kind === 'annotation') {
      try {
        const page = doc.getPage(target.pageIndex);
        const annots = this.lookup(page.node.get(PDFName.of('Annots')));
        if (!annots || !(annots as any).array) return null;
        const annotRef = (annots as any).array[target.annotationIndex];
        if (!annotRef) return null;
        return this.lookup(annotRef);
      } catch {
        return null;
      }
    }
    if (target.kind === 'object') {
      // Caller-supplied dict — could be a struct elem, form/image XObject,
      // metadata stream's dict, etc. Trust the caller to hand us something
      // with .set() / .get().
      return target.dict;
    }
    return null;
  }

  /** Remove an embedded file by its name tree key. */
  remove(name: string): boolean {
    const doc = this.model.getDocument();
    const namesEntry = doc.catalog.entries().find(([k]) => k.toString() === '/Names');
    if (!namesEntry) return false;
    const namesDict = this.lookup(namesEntry[1]);
    if (!namesDict) return false;
    const efTree = this.lookup(this.dictGet(namesDict as any, '/EmbeddedFiles'));
    if (!efTree) return false;
    const namesArr = this.dictGet(efTree as any, '/Names') as any;
    if (!namesArr?.array) return false;
    for (let i = 0; i < namesArr.array.length; i += 2) {
      const k = namesArr.array[i];
      const keyStr = this.toText(k);
      if (keyStr === name) {
        namesArr.array.splice(i, 2);
        return true;
      }
    }
    return false;
  }

  // ---------- helpers ----------

  private lookup(obj: any): any {
    if (!obj) return obj;
    try {
      const ctx = this.model.getDocument().context;
      return ctx.lookup(obj);
    } catch {
      return obj;
    }
  }

  private isDict(obj: any): boolean {
    return obj && (typeof obj.entries === 'function' || obj.constructor?.name?.includes('Dict'));
  }

  private dictGet(dict: any, key: string): any {
    if (!dict) return undefined;
    if (typeof dict.entries === 'function') {
      const e = dict.entries().find(([k]: any[]) => k.toString() === key);
      return e?.[1];
    }
    return undefined;
  }

  private toText(obj: any): string {
    if (!obj) return '';
    if (typeof obj.decodeText === 'function') return obj.decodeText();
    if (typeof obj.value === 'function') return obj.value();
    return String(obj).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private walkNameTree(tree: any, visit: (name: string, value: any) => void): void {
    if (!tree) return;
    const resolved = this.lookup(tree);
    if (!resolved) return;

    // Leaf node has /Names (flat array of [key, value, key, value, ...])
    const names = this.dictGet(resolved, '/Names') as any;
    if (names?.array) {
      for (let i = 0; i + 1 < names.array.length; i += 2) {
        const key = this.toText(names.array[i]);
        const value = this.lookup(names.array[i + 1]);
        visit(key, value);
      }
    }
    // Intermediate node has /Kids
    const kids = this.dictGet(resolved, '/Kids') as any;
    if (kids?.array) {
      for (const kid of kids.array) {
        this.walkNameTree(kid, visit);
      }
    }
  }

  private parseFileSpec(treeKey: string, fs: any): EmbeddedFile | null {
    if (!fs || !this.isDict(fs)) return null;
    const fileName = this.toText(this.dictGet(fs, '/UF') ?? this.dictGet(fs, '/F')) || treeKey;
    const desc = this.toText(this.dictGet(fs, '/Desc'));
    const ef = this.lookup(this.dictGet(fs, '/EF'));
    if (!ef) return null;
    const efStream = this.lookup(this.dictGet(ef, '/UF') ?? this.dictGet(ef, '/F'));
    if (!efStream) return null;

    let bytes = new Uint8Array();
    try {
      bytes = decodePDFRawStream(efStream).decode();
    } catch {
      const raw = (efStream as any).getContents?.() ?? (efStream as any).contents;
      if (raw instanceof Uint8Array) bytes = raw;
    }

    const subtype = this.toText(this.dictGet(efStream, '/Subtype')).replace(/^\//, '').replace(/#2F/g, '/');
    const params = this.lookup(this.dictGet(efStream, '/Params'));
    const sizeNum = params ? this.dictGet(params, '/Size') : null;
    const size = sizeNum && typeof (sizeNum as any).asNumber === 'function' ? (sizeNum as any).asNumber() : bytes.length;
    const cdate = params ? this.toText(this.dictGet(params, '/CreationDate')) : null;
    const mdate = params ? this.toText(this.dictGet(params, '/ModDate')) : null;

    const af = this.toText(this.dictGet(fs, '/AFRelationship')).replace(/^\//, '');
    const afRelationship = (
      af === 'Source' || af === 'Data' || af === 'Alternative' ||
      af === 'Supplement' || af === 'EncryptedPayload' || af === 'FormData' ||
      af === 'Schema' || af === 'Unspecified'
    ) ? af as AFRelationship : null;

    return {
      name: treeKey,
      fileName,
      bytes,
      mimeType: subtype || null,
      description: desc,
      creationDate: cdate || null,
      modificationDate: mdate || null,
      size,
      afRelationship,
    };
  }

  private formatDate(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  }
}
