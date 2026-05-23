import {
  PDFArray, PDFDict, PDFName, PDFString, type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Structure namespaces per ISO 32000-2:2020 §14.7.4 (PDF 2.0). A
 * namespace lets a tagged PDF distinguish standard structure types from
 * application-defined types of the same name (e.g. "math" in MathML 3.0
 * vs the lowercase "math" type defined in §14.8.6.3).
 *
 * Standard namespace URIs:
 *   PDF 1.7 default: http://iso.org/pdf/ssn
 *   PDF 2.0:         http://iso.org/pdf2/ssn
 *   MathML 3.0:      http://www.w3.org/1998/Math/MathML
 *
 * /StructTreeRoot.Namespaces is an array of Namespace dicts. Each
 * structure element's /NS entry points at one. /RoleMapNS on a
 * Namespace lets cross-namespace types role-map to a different
 * namespace's standard type.
 */

export const STANDARD_STRUCTURE_NAMESPACES = {
  PDF17: 'http://iso.org/pdf/ssn',
  PDF20: 'http://iso.org/pdf2/ssn',
  MathML3: 'http://www.w3.org/1998/Math/MathML',
} as const;

export interface NamespaceDict {
  /** /NS — namespace URI (text string). */
  ns: string;
  /** /Schema — file specification ref to an XML/RNG/XSD schema. */
  schema?: PDFRef;
  /**
   * /RoleMapNS — dict mapping local type → either a standard PDF type
   * (name) OR a 2-element array `[name, namespaceRef]` for cross-
   * namespace mapping.
   */
  roleMapNS?: Record<string, string | { type: string; namespace: PDFRef }>;
}

export class StructureNamespaceManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read /Namespaces array on /StructTreeRoot. */
  list(): NamespaceDict[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const stRoot = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1]);
    if (!stRoot?.entries) return [];
    const nsArr = lookup(get(stRoot, '/Namespaces'));
    if (!nsArr || !(nsArr as any).array) return [];

    const out: NamespaceDict[] = [];
    for (const entry of (nsArr as any).array) {
      const dict = lookup(entry);
      if (!dict?.entries) continue;
      const nsValue = get(dict, '/NS');
      const ns = typeof (nsValue as any)?.decodeText === 'function'
        ? (nsValue as any).decodeText()
        : String(nsValue ?? '').replace(/^\((.*)\)$/, '$1');
      if (!ns) continue;
      const ndict: NamespaceDict = { ns };
      const schema = get(dict, '/Schema');
      if (schema) ndict.schema = schema;
      const rmns = lookup(get(dict, '/RoleMapNS'));
      if (rmns?.entries) {
        const map: NamespaceDict['roleMapNS'] = {};
        for (const [k, v] of rmns.entries()) {
          const localName = String(k).replace(/^\//, '');
          const target = lookup(v);
          if (target?.array && target.array.length === 2) {
            map[localName] = {
              type: String(target.array[0]).replace(/^\//, ''),
              namespace: target.array[1],
            };
          } else {
            map[localName] = String(target ?? v).replace(/^\//, '');
          }
        }
        if (Object.keys(map).length) ndict.roleMapNS = map;
      }
      out.push(ndict);
    }
    return out;
  }

  /**
   * Replace /Namespaces on /StructTreeRoot. Returns refs in the same
   * order as input so callers can wire struct elem /NS entries.
   */
  write(namespaces: NamespaceDict[]): PDFRef[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const stRootRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
    if (!stRootRef) return [];
    const stRoot: any = ctx.lookup(stRootRef);
    if (!stRoot?.set) return [];

    if (namespaces.length === 0) {
      stRoot.delete?.(PDFName.of('Namespaces'));
      return [];
    }

    const refs: PDFRef[] = [];
    const arr = PDFArray.withContext(ctx);
    for (const ns of namespaces) {
      const m = new Map<any, any>();
      m.set(PDFName.of('Type'), PDFName.of('Namespace'));
      m.set(PDFName.of('NS'), PDFString.of(ns.ns));
      if (ns.schema) m.set(PDFName.of('Schema'), ns.schema);
      if (ns.roleMapNS) {
        const rm = new Map<any, any>();
        for (const [local, target] of Object.entries(ns.roleMapNS)) {
          if (typeof target === 'string') {
            rm.set(PDFName.of(local), PDFName.of(target));
          } else {
            const pair = PDFArray.withContext(ctx);
            pair.push(PDFName.of(target.type));
            pair.push(target.namespace);
            rm.set(PDFName.of(local), pair);
          }
        }
        m.set(PDFName.of('RoleMapNS'), PDFDict.fromMapWithContext(rm, ctx));
      }
      const ref = ctx.register(PDFDict.fromMapWithContext(m, ctx));
      refs.push(ref);
      arr.push(ref);
    }
    stRoot.set(PDFName.of('Namespaces'), arr);
    return refs;
  }

  /**
   * Pronunciation lexicon (§14.7.2 PDF 2.0). Replaces the
   * /StructTreeRoot /PronunciationLexicon array of file-spec refs
   * (PLS 1.0 XML).
   */
  setPronunciationLexicon(filespecs: PDFRef[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const stRootRef = doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1];
    if (!stRootRef) return;
    const stRoot: any = ctx.lookup(stRootRef);
    if (!stRoot?.set) return;
    if (filespecs.length === 0) {
      stRoot.delete?.(PDFName.of('PronunciationLexicon'));
      return;
    }
    const arr = PDFArray.withContext(ctx);
    for (const ref of filespecs) arr.push(ref);
    stRoot.set(PDFName.of('PronunciationLexicon'), arr);
  }
}
