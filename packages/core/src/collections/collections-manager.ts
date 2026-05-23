import {
  PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFString, type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Collections / Portfolios per ISO 32000-2:2020 §12.3.5. A collection is
 * a set of file attachments displayed as a "portfolio" — the catalog
 * /Collection entry tells viewers to render the document as a portfolio
 * landing page rather than the page tree.
 *
 * A collection has:
 *   - /Schema — defines the columns/fields shown for each file (Table 154)
 *   - /D — initial document name (required for unencrypted wrapper docs)
 *   - /View — display style: D=Details, T=Tile, H=Hidden, C=CustomNavigator
 *   - /Navigator — custom navigator dict (PDF 2.0)
 *   - /Colors — UI color palette (PDF 2.0)
 *   - /Sort — sort dict (Table 156)
 *   - /Folders — root folder dict (Table 159, PDF 2.0)
 *   - /Split — split-view dict (Table 158, PDF 2.0)
 */

export interface CollectionField {
  /** /Subtype — field semantic. */
  subtype: 'S' | 'D' | 'N' | 'F' | 'Desc' | 'ModDate' | 'CreationDate' | 'Size' | 'CompressedSize';
  /** /N — display name (text shown in column header). */
  displayName: string;
  /** /O — column display order (sort key, ascending). */
  order?: number;
  /** /V — visible by default. */
  visible?: boolean;
  /** /E — editable by user. */
  editable?: boolean;
}

export interface CollectionSchema {
  /** Map from field key → field definition. */
  fields: Record<string, CollectionField>;
}

export interface CollectionSort {
  /** /S — single field key or array of field keys. */
  fields: string | string[];
  /** /A — ascending; single bool or array matching /S length. */
  ascending?: boolean | boolean[];
}

export interface CollectionColors {
  /** /Background — RGB triple 0..1. */
  background?: [number, number, number];
  /** /CardBackground — RGB triple. */
  cardBackground?: [number, number, number];
  /** /CardBorder — RGB triple. */
  cardBorder?: [number, number, number];
  /** /PrimaryText — RGB triple. */
  primaryText?: [number, number, number];
  /** /SecondaryText — RGB triple. */
  secondaryText?: [number, number, number];
}

export interface CollectionSplit {
  /** /Direction — H/V/N (none). */
  direction: 'H' | 'V' | 'N';
  /** /Position — 0..100 percentage. */
  position?: number;
}

export interface CollectionFolder {
  /** /ID — folder identifier. */
  id: number;
  /** /Name — display name. */
  name: string;
  /** /Parent — parent folder ref (or null at root). */
  parent?: PDFRef;
  /** /Child — first child folder ref. */
  child?: PDFRef;
  /** /Next — next sibling folder ref. */
  next?: PDFRef;
  /** /CI — collection-item refs (file specs in this folder). */
  collectionItems?: PDFRef[];
  /** /Desc — description. */
  description?: string;
  /** /CreationDate — ISO date string. */
  creationDate?: string;
  /** /ModDate — modification date. */
  modificationDate?: string;
  /** /Thumb — thumbnail image XObject ref. */
  thumb?: PDFRef;
  /** /Free — array of available folder IDs (root only). */
  free?: number[];
}

export interface CollectionNavigator {
  /** /Layout — D/T/H/FilmStrip/FreeForm/Linear/Tree. */
  layout: 'D' | 'T' | 'H' | 'FilmStrip' | 'FreeForm' | 'Linear' | 'Tree';
}

export interface Collection {
  /** /Schema — column definitions. */
  schema?: CollectionSchema;
  /** /D — initial document name. */
  initialDocument?: string;
  /** /View — display style. */
  view?: 'D' | 'T' | 'H' | 'C';
  /** /Navigator — custom navigator (PDF 2.0). */
  navigator?: CollectionNavigator;
  /** /Colors — UI colours (PDF 2.0). */
  colors?: CollectionColors;
  /** /Sort — sort dict. */
  sort?: CollectionSort;
  /** /Folders — root folder ref (PDF 2.0). */
  rootFolder?: CollectionFolder;
  /** /Split — split-view (PDF 2.0). */
  split?: CollectionSplit;
}

export class CollectionsManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read the catalog /Collection entry. */
  read(): Collection | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const dict = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Collection')?.[1]);
    if (!dict?.entries) return null;

    const out: Collection = {};
    const initial = get(dict, '/D');
    if (initial) out.initialDocument = this.text(initial);
    const view = String(get(dict, '/View') ?? '').replace(/^\//, '');
    if (view === 'D' || view === 'T' || view === 'H' || view === 'C') out.view = view;

    const schema = lookup(get(dict, '/Schema'));
    if (schema?.entries) {
      const fields: Record<string, CollectionField> = {};
      for (const [k, v] of schema.entries()) {
        const fk = String(k).replace(/^\//, '');
        if (fk === 'Type') continue;
        const f = lookup(v);
        if (!f?.entries) continue;
        const subtype = String(get(f, '/Subtype') ?? '').replace(/^\//, '');
        const valid: CollectionField['subtype'][] = ['S', 'D', 'N', 'F', 'Desc', 'ModDate', 'CreationDate', 'Size', 'CompressedSize'];
        if (!valid.includes(subtype as any)) continue;
        fields[fk] = {
          subtype: subtype as CollectionField['subtype'],
          displayName: this.text(get(f, '/N')),
          order: this.num(get(f, '/O')),
          visible: this.bool(get(f, '/V')),
          editable: this.bool(get(f, '/E')),
        };
      }
      if (Object.keys(fields).length) out.schema = { fields };
    }

    return out;
  }

  /**
   * Replace (or set) the catalog /Collection entry. Pass null to remove.
   */
  write(collection: Collection | null): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    if (collection === null) {
      doc.catalog.delete(PDFName.of('Collection'));
      return;
    }

    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Collection'));
    if (collection.initialDocument) m.set(PDFName.of('D'), PDFString.of(collection.initialDocument));
    if (collection.view) m.set(PDFName.of('View'), PDFName.of(collection.view));

    if (collection.schema) {
      const sm = new Map<any, any>();
      sm.set(PDFName.of('Type'), PDFName.of('CollectionSchema'));
      for (const [key, field] of Object.entries(collection.schema.fields)) {
        const fm = new Map<any, any>();
        fm.set(PDFName.of('Type'), PDFName.of('CollectionField'));
        fm.set(PDFName.of('Subtype'), PDFName.of(field.subtype));
        fm.set(PDFName.of('N'), PDFString.of(field.displayName));
        if (typeof field.order === 'number') fm.set(PDFName.of('O'), PDFNumber.of(field.order));
        if (typeof field.visible === 'boolean') fm.set(PDFName.of('V'), field.visible ? PDFBool.True : PDFBool.False);
        if (typeof field.editable === 'boolean') fm.set(PDFName.of('E'), field.editable ? PDFBool.True : PDFBool.False);
        sm.set(PDFName.of(key), PDFDict.fromMapWithContext(fm, ctx));
      }
      m.set(PDFName.of('Schema'), PDFDict.fromMapWithContext(sm, ctx));
    }

    if (collection.sort) {
      const sm = new Map<any, any>();
      sm.set(PDFName.of('Type'), PDFName.of('CollectionSort'));
      if (Array.isArray(collection.sort.fields)) {
        const arr = PDFArray.withContext(ctx);
        for (const f of collection.sort.fields) arr.push(PDFName.of(f));
        sm.set(PDFName.of('S'), arr);
      } else {
        sm.set(PDFName.of('S'), PDFName.of(collection.sort.fields));
      }
      if (collection.sort.ascending !== undefined) {
        if (Array.isArray(collection.sort.ascending)) {
          const arr = PDFArray.withContext(ctx);
          for (const a of collection.sort.ascending) arr.push(a ? PDFBool.True : PDFBool.False);
          sm.set(PDFName.of('A'), arr);
        } else {
          sm.set(PDFName.of('A'), collection.sort.ascending ? PDFBool.True : PDFBool.False);
        }
      }
      m.set(PDFName.of('Sort'), PDFDict.fromMapWithContext(sm, ctx));
    }

    if (collection.colors) {
      const cm = new Map<any, any>();
      cm.set(PDFName.of('Type'), PDFName.of('CollectionColors'));
      const c = collection.colors;
      const rgb = (v: [number, number, number]) => {
        const arr = PDFArray.withContext(ctx);
        for (const n of v) arr.push(PDFNumber.of(n));
        return arr;
      };
      if (c.background) cm.set(PDFName.of('Background'), rgb(c.background));
      if (c.cardBackground) cm.set(PDFName.of('CardBackground'), rgb(c.cardBackground));
      if (c.cardBorder) cm.set(PDFName.of('CardBorder'), rgb(c.cardBorder));
      if (c.primaryText) cm.set(PDFName.of('PrimaryText'), rgb(c.primaryText));
      if (c.secondaryText) cm.set(PDFName.of('SecondaryText'), rgb(c.secondaryText));
      m.set(PDFName.of('Colors'), PDFDict.fromMapWithContext(cm, ctx));
    }

    if (collection.split) {
      const sm = new Map<any, any>();
      sm.set(PDFName.of('Type'), PDFName.of('CollectionSplit'));
      sm.set(PDFName.of('Direction'), PDFName.of(collection.split.direction));
      if (typeof collection.split.position === 'number') {
        sm.set(PDFName.of('Position'), PDFNumber.of(collection.split.position));
      }
      m.set(PDFName.of('Split'), PDFDict.fromMapWithContext(sm, ctx));
    }

    if (collection.navigator) {
      const nm = new Map<any, any>();
      nm.set(PDFName.of('Type'), PDFName.of('Navigator'));
      nm.set(PDFName.of('Layout'), PDFName.of(collection.navigator.layout));
      m.set(PDFName.of('Navigator'), PDFDict.fromMapWithContext(nm, ctx));
    }

    if (collection.rootFolder) {
      m.set(PDFName.of('Folders'), this.buildFolder(collection.rootFolder, ctx));
    }

    doc.catalog.set(PDFName.of('Collection'), PDFDict.fromMapWithContext(m, ctx));
  }

  // ---------- private ----------

  private buildFolder(folder: CollectionFolder, ctx: any): PDFDict {
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Folder'));
    m.set(PDFName.of('ID'), PDFNumber.of(folder.id));
    m.set(PDFName.of('Name'), PDFString.of(folder.name));
    if (folder.parent) m.set(PDFName.of('Parent'), folder.parent);
    if (folder.child) m.set(PDFName.of('Child'), folder.child);
    if (folder.next) m.set(PDFName.of('Next'), folder.next);
    if (folder.collectionItems?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const r of folder.collectionItems) arr.push(r);
      m.set(PDFName.of('CI'), arr);
    }
    if (folder.description) m.set(PDFName.of('Desc'), PDFString.of(folder.description));
    if (folder.creationDate) m.set(PDFName.of('CreationDate'), PDFString.of(folder.creationDate));
    if (folder.modificationDate) m.set(PDFName.of('ModDate'), PDFString.of(folder.modificationDate));
    if (folder.thumb) m.set(PDFName.of('Thumb'), folder.thumb);
    if (folder.free?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const id of folder.free) arr.push(PDFNumber.of(id));
      m.set(PDFName.of('Free'), arr);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private text(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    return String(o).replace(/^\((.*)\)$/, '$1');
  }

  private num(o: any): number | undefined {
    if (!o) return undefined;
    const n = typeof (o as any).asNumber === 'function' ? (o as any).asNumber() : Number(String(o));
    return Number.isFinite(n) ? n : undefined;
  }

  private bool(o: any): boolean | undefined {
    if (o === undefined || o === null) return undefined;
    return String(o) === 'true';
  }
}
