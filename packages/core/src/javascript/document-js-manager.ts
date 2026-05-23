import { PDFName, PDFArray, PDFDict, PDFString, PDFHexString } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Document-level JavaScript per ISO 32000-2 §12.6.4.17 + §12.7.3 + §12.7.4.
 *
 * The PDF SPEC defines storage and triggers, NOT execution:
 *   - The catalog /Names /JavaScript name tree holds named scripts that run
 *     when the document opens. Each entry is a JavaScript action dict
 *     (/S /JavaScript /JS <code>).
 *   - Form fields can carry /AA action dicts whose K/F/V/C entries fire
 *     keystroke / format / validate / calculate JavaScript actions.
 *   - The catalog /AA dict holds document open/close/print/save events.
 *   - The catalog /AcroForm /CO array sets calculation order across fields.
 *
 * Adobe's PDF JavaScript API (Doc, Field, app, event, util, …) is a
 * separate proprietary specification — conforming readers MAY execute,
 * MAY refuse for security, or MAY shim a subset.
 *
 * This manager implements the storage layer in full. Execution is opt-in
 * via the companion js-runtime module which provides a sandboxed engine
 * for the most common patterns (calculations, formatting).
 */

export interface DocumentScript {
  /** Name in the catalog /Names /JavaScript name tree. */
  name: string;
  /** JavaScript source code. */
  source: string;
  /** Whether the source was stored as a stream (true) vs text string (false). */
  fromStream: boolean;
}

export interface FieldActions {
  /** Field's fully-qualified name. */
  fieldName: string;
  /** /AA /K — keystroke action; fires per character. */
  keystroke?: string;
  /** /AA /F — format action; fires before display. */
  format?: string;
  /** /AA /V — validate action; fires on commit. */
  validate?: string;
  /** /AA /C — calculate action; fires when calculation order triggers. */
  calculate?: string;
}

export class DocumentJavaScriptManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * List all named scripts in the catalog /Names /JavaScript name tree
   * (§7.7.4 Table 31). These execute when the document opens.
   */
  listDocumentScripts(): DocumentScript[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const namesDict = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Names')?.[1]);
    if (!namesDict?.entries) return [];
    const jsTree = lookup(namesDict.entries().find((e: any[]) => e[0].toString() === '/JavaScript')?.[1]);
    if (!jsTree) return [];
    const out: DocumentScript[] = [];
    this.walkNameTree(jsTree, (name, value) => {
      const action = lookup(value);
      const script = this.parseJSAction(action);
      if (script !== null) {
        out.push({ name, source: script.source, fromStream: script.fromStream });
      }
    });
    return out;
  }

  /**
   * Add or replace a named document-level JavaScript. Source longer than
   * a few kilobytes is automatically stored as a stream per spec guidance.
   */
  setDocumentScript(name: string, source: string): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;

    // Build the JavaScript action dict
    const actMap = new Map<any, any>();
    actMap.set(PDFName.of('Type'), PDFName.of('Action'));
    actMap.set(PDFName.of('S'), PDFName.of('JavaScript'));
    if (source.length > 4000) {
      // Use a stream for long scripts (spec recommendation).
      const stream = (ctx as any).flateStream(source, { Type: 'JavaScript' });
      const ref = ctx.register(stream);
      actMap.set(PDFName.of('JS'), ref);
    } else {
      actMap.set(PDFName.of('JS'), PDFString.of(source));
    }
    const actionRef = ctx.register(PDFDict.fromMapWithContext(actMap, ctx));

    // Ensure /Names /JavaScript tree exists
    let namesDict: PDFDict;
    const nEntry = doc.catalog.entries().find(([k]) => k.toString() === '/Names');
    if (nEntry) {
      namesDict = ctx.lookup(nEntry[1]) as PDFDict;
    } else {
      namesDict = PDFDict.fromMapWithContext(new Map(), ctx);
      doc.catalog.set(PDFName.of('Names'), namesDict);
    }
    const jsEntry = (namesDict as any).entries().find((e: any[]) => e[0].toString() === '/JavaScript')?.[1];
    let jsTree: PDFDict;
    if (jsEntry) {
      jsTree = ctx.lookup(jsEntry) as PDFDict;
    } else {
      jsTree = PDFDict.fromMapWithContext(new Map(), ctx);
      (namesDict as any).set(PDFName.of('JavaScript'), jsTree);
    }
    let namesArr: any = (jsTree as any).entries().find((e: any[]) => e[0].toString() === '/Names')?.[1];
    if (!namesArr || !namesArr.array) {
      namesArr = PDFArray.withContext(ctx);
      (jsTree as any).set(PDFName.of('Names'), namesArr);
    }
    // Replace if name exists
    let replaced = false;
    for (let i = 0; i < namesArr.array.length; i += 2) {
      const k = namesArr.array[i];
      const keyStr = this.toText(k);
      if (keyStr === name) {
        namesArr.array[i + 1] = actionRef;
        replaced = true;
        break;
      }
    }
    if (!replaced) {
      namesArr.push(PDFHexString.fromText(name));
      namesArr.push(actionRef);
    }
  }

  /** Remove a named document-level script. */
  removeDocumentScript(name: string): boolean {
    if (!this.model.isLoaded()) return false;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const namesDict = ctx.lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Names')?.[1]) as any;
    if (!namesDict?.entries) return false;
    const jsTree = ctx.lookup(namesDict.entries().find((e: any[]) => e[0].toString() === '/JavaScript')?.[1]) as any;
    if (!jsTree?.entries) return false;
    const namesArr = ctx.lookup(jsTree.entries().find((e: any[]) => e[0].toString() === '/Names')?.[1]) as any;
    if (!namesArr?.array) return false;
    for (let i = 0; i < namesArr.array.length; i += 2) {
      const keyStr = this.toText(namesArr.array[i]);
      if (keyStr === name) {
        namesArr.array.splice(i, 2);
        return true;
      }
    }
    return false;
  }

  /**
   * Read all form fields' JavaScript /AA actions (§12.6.3 + §12.7.4). Returns
   * one entry per field that carries any of K/F/V/C actions.
   */
  listFieldActions(): FieldActions[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const acroForm = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/AcroForm')?.[1]);
    if (!acroForm?.entries) return [];
    const fieldsArr = lookup(acroForm.entries().find((e: any[]) => e[0].toString() === '/Fields')?.[1]);
    if (!fieldsArr || !(fieldsArr as any).array) return [];
    const out: FieldActions[] = [];
    for (const fRef of (fieldsArr as any).array) {
      this.collectFieldActions(lookup(fRef), '', out, lookup);
    }
    return out;
  }

  /**
   * Read the catalog /AcroForm /CO calculation order array. Each element is
   * a fully-qualified field name. The order matters: when one field's value
   * changes, a viewer should run the C action on every field in /CO order.
   */
  getCalculationOrder(): string[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const acroForm = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/AcroForm')?.[1]);
    if (!acroForm?.entries) return [];
    const co = lookup(acroForm.entries().find((e: any[]) => e[0].toString() === '/CO')?.[1]);
    if (!co || !(co as any).array) return [];
    const out: string[] = [];
    for (const fRef of (co as any).array) {
      const field = lookup(fRef);
      const name = this.fieldName(field, lookup);
      if (name) out.push(name);
    }
    return out;
  }

  /**
   * Set the calculation order. Caller passes fully-qualified field names;
   * we resolve to indirect refs by walking /AcroForm /Fields.
   */
  setCalculationOrder(fieldNames: string[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const acroForm = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/AcroForm')?.[1]);
    if (!acroForm?.set) return;
    if (fieldNames.length === 0) {
      (acroForm as any).delete(PDFName.of('CO'));
      return;
    }
    const fieldsArr = lookup(acroForm.entries().find((e: any[]) => e[0].toString() === '/Fields')?.[1]);
    if (!fieldsArr) return;
    // Build a name → ref map
    const nameToRef = new Map<string, any>();
    const visit = (field: any, parentName: string, fieldRef: any) => {
      if (!field?.entries) return;
      const partial = this.toText(field.entries().find((e: any[]) => e[0].toString() === '/T')?.[1]);
      const fullName = parentName ? `${parentName}.${partial}` : partial;
      if (fullName) nameToRef.set(fullName, fieldRef);
      const kids = lookup(field.entries().find((e: any[]) => e[0].toString() === '/Kids')?.[1]);
      if (kids && (kids as any).array) {
        for (const kid of (kids as any).array) visit(lookup(kid), fullName, kid);
      }
    };
    if ((fieldsArr as any).array) {
      for (const fRef of (fieldsArr as any).array) visit(lookup(fRef), '', fRef);
    }

    const co = PDFArray.withContext(ctx);
    for (const name of fieldNames) {
      const ref = nameToRef.get(name);
      if (ref) co.push(ref);
    }
    (acroForm as any).set(PDFName.of('CO'), co);
  }

  // ---------- private ----------

  private collectFieldActions(
    field: any,
    parentName: string,
    out: FieldActions[],
    lookup: (o: any) => any,
  ): void {
    if (!field?.entries) return;
    const partial = this.toText(field.entries().find((e: any[]) => e[0].toString() === '/T')?.[1]);
    const fullName = parentName ? `${parentName}.${partial}` : partial;
    const aaDict = lookup(field.entries().find((e: any[]) => e[0].toString() === '/AA')?.[1]);
    if (aaDict?.entries && fullName) {
      const fa: FieldActions = { fieldName: fullName };
      const sources = (key: string): string | undefined => {
        const action = lookup(aaDict.entries().find((e: any[]) => e[0].toString() === key)?.[1]);
        const parsed = this.parseJSAction(action);
        return parsed?.source;
      };
      const k = sources('/K'); if (k) fa.keystroke = k;
      const f = sources('/F'); if (f) fa.format = f;
      const v = sources('/V'); if (v) fa.validate = v;
      const c = sources('/C'); if (c) fa.calculate = c;
      if (fa.keystroke || fa.format || fa.validate || fa.calculate) out.push(fa);
    }
    const kids = lookup(field.entries().find((e: any[]) => e[0].toString() === '/Kids')?.[1]);
    if (kids && (kids as any).array) {
      for (const kid of (kids as any).array) {
        this.collectFieldActions(lookup(kid), fullName, out, lookup);
      }
    }
  }

  /**
   * Decode a /JavaScript action dict's source. Handles /JS as either text
   * string or stream. Returns null if the dict isn't a JS action.
   */
  private parseJSAction(action: any): { source: string; fromStream: boolean } | null {
    if (!action?.entries) return null;
    const get = (k: string) => action.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const s = this.toName(get('/S'));
    if (s !== 'JavaScript') return null;
    const ctx = this.model.getDocument().context;
    const jsRaw = get('/JS');
    if (!jsRaw) return null;
    const resolved = (() => { try { return ctx.lookup(jsRaw); } catch { return jsRaw; } })();
    // Stream form: try decode
    if (resolved && (typeof (resolved as any).contents !== 'undefined' || typeof (resolved as any).getContents === 'function')) {
      try {
        const { decodePDFRawStream } = require('pdf-lib') as typeof import('pdf-lib');
        const bytes = decodePDFRawStream(resolved as any).decode();
        return { source: new TextDecoder().decode(bytes), fromStream: true };
      } catch {
        const raw = (resolved as any).getContents?.() ?? (resolved as any).contents;
        if (raw instanceof Uint8Array) return { source: new TextDecoder().decode(raw), fromStream: true };
      }
    }
    return { source: this.toText(resolved), fromStream: false };
  }

  private fieldName(field: any, lookup: (o: any) => any): string | null {
    if (!field?.entries) return null;
    const partial = this.toText(field.entries().find((e: any[]) => e[0].toString() === '/T')?.[1]);
    const parentRef = field.entries().find((e: any[]) => e[0].toString() === '/Parent')?.[1];
    if (!parentRef) return partial || null;
    const parentName = this.fieldName(lookup(parentRef), lookup);
    return parentName ? `${parentName}.${partial}` : (partial || null);
  }

  private walkNameTree(tree: any, visit: (name: string, value: any) => void): void {
    if (!tree) return;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const resolved = lookup(tree);
    if (!resolved) return;
    const get = (k: string) => resolved.entries?.()?.find((e: any[]) => e[0].toString() === k)?.[1];
    const names = lookup(get('/Names'));
    if (names && (names as any).array) {
      for (let i = 0; i + 1 < (names as any).array.length; i += 2) {
        const key = this.toText((names as any).array[i]);
        const value = lookup((names as any).array[i + 1]);
        visit(key, value);
      }
    }
    const kids = lookup(get('/Kids'));
    if (kids && (kids as any).array) {
      for (const kid of (kids as any).array) this.walkNameTree(kid, visit);
    }
  }

  private toText(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    if (typeof (o as any).value === 'function') return (o as any).value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private toName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }
}
