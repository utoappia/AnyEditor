import { decodePDFRawStream, PDFName } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

export interface ExtractedImage {
  pageIndex: number;
  /** Resource name (e.g. "Im0") */
  resourceName: string;
  width: number;
  height: number;
  bitsPerComponent: number;
  colorSpace: string;
  /** Filter name on the PDF stream (DCTDecode = JPEG, JPXDecode = JP2, CCITTFaxDecode = TIFF…) */
  filter: string | null;
  /** Decoded bytes when we can pass them through to the OS as-is, or raw bytes otherwise */
  bytes: Uint8Array;
  /** File extension we suggest for the output */
  suggestedExtension: 'jpg' | 'jp2' | 'tiff' | 'png' | 'jbig2' | 'bin';
  suggestedName: string;
}

export class ImageExtractor {
  constructor(private model: PDFDocumentModel) {}

  list(): ExtractedImage[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;

    const toName = (o: any) => o ? String(o).replace(/^\//, '') : '';
    const toNum = (o: any): number => {
      if (!o) return 0;
      if (typeof o.asNumber === 'function') return o.asNumber();
      const n = Number(String(o));
      return Number.isFinite(n) ? n : 0;
    };

    // First pass: collect all unique images and their resource names
    const imageDefs = new Map<string, { refStr: string; value: any; name: string }>();
    const seenRefs = new Set<string>();

    const pages = doc.getPages();
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      let resources: any;
      try { resources = ctx.lookup(page.node.get(PDFName.of('Resources'))); } catch { continue; }
      if (!resources) continue;

      let xobj: any;
      try { xobj = ctx.lookup(resources.get(PDFName.of('XObject'))); } catch { continue; }
      if (!xobj || typeof xobj.entries !== 'function') continue;

      for (const [nameKey, value] of xobj.entries()) {
        const refStr = String(value);
        if (seenRefs.has(refStr)) continue;
        seenRefs.add(refStr);

        const name = toName(nameKey);
        // Check if it's actually an image
        let stream: any;
        try { stream = ctx.lookup(value); } catch { continue; }
        if (!stream) continue;
        const dict = stream.dict ?? stream;
        if (typeof dict.get !== 'function') continue;
        const subtype = toName(dict.get(PDFName.of('Subtype')));
        if (subtype !== 'Image') continue;

        imageDefs.set(name, { refStr, value, name });
      }
    }

    if (imageDefs.size === 0) return [];

    // Second pass: for each image, find which pages actually draw it
    // by checking content streams for the XObject name in a Do operator.
    // Content streams are often Flate-compressed, so we decode them first.
    const decodeStreamText = (s: any): string => {
      try {
        const decoded = decodePDFRawStream(s).decode();
        return new TextDecoder('latin1').decode(decoded);
      } catch { return ''; }
    };

    const imagePages = new Map<string, number[]>();
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const contentsRef = page.node.get(PDFName.of('Contents'));
      if (!contentsRef) continue;

      const combined: string[] = [];
      const resolveContents = (ref: any) => {
        const resolved = ctx.lookup(ref);
        if (!resolved) return;
        // Array of streams
        if (resolved.constructor?.name === 'PDFArray') {
          (resolved as any).forEach((item: any) => resolveContents(item));
          return;
        }
        // Single stream (PDFRawStream or similar)
        combined.push(decodeStreamText(resolved));
      };
      resolveContents(contentsRef);

      const text = combined.join(' ');
      for (const name of imageDefs.keys()) {
        if (text.includes(`/${name} `) || text.includes(`/${name}\n`) || text.includes(`/${name}\r`)) {
          let list = imagePages.get(name);
          if (!list) { list = []; imagePages.set(name, list); }
          list.push(i);
        }
      }
    }

    // Third pass: build output, assigning each image to its first page that draws it
    const out: ExtractedImage[] = [];

    for (const [name, def] of imageDefs) {
      let stream: any;
      try { stream = ctx.lookup(def.value); } catch { continue; }
      const dict = stream.dict ?? stream;

      const width = toNum(dict.get(PDFName.of('Width')));
      const height = toNum(dict.get(PDFName.of('Height')));
      const bpc = toNum(dict.get(PDFName.of('BitsPerComponent'))) || 8;

      let csObj: any;
      try { csObj = ctx.lookup(dict.get(PDFName.of('ColorSpace'))); } catch { csObj = null; }
      const colorSpace = csObj
        ? (csObj?.array ? toName(csObj.array[0]) : toName(csObj))
        : 'DeviceRGB';

      let filterEntry: any;
      try { filterEntry = ctx.lookup(dict.get(PDFName.of('Filter'))); } catch { filterEntry = null; }
      const filter: string | null = filterEntry?.array
        ? toName(filterEntry.array[filterEntry.array.length - 1])
        : (filterEntry ? toName(filterEntry) : null);

      let bytes: Uint8Array;
      try {
        bytes = stream.getContents();
      } catch {
        bytes = new Uint8Array();
      }

      let suggestedExtension: ExtractedImage['suggestedExtension'] = 'bin';
      if (filter === 'DCTDecode') {
        suggestedExtension = 'jpg';
      } else if (filter === 'JPXDecode') {
        suggestedExtension = 'jp2';
      } else if (filter === 'CCITTFaxDecode') {
        suggestedExtension = 'tiff';
        bytes = this.wrapCcittInTiff(dict, bytes, width, height, bpc);
      } else if (filter === 'JBIG2Decode') {
        suggestedExtension = 'jbig2';
      } else {
        suggestedExtension = 'bin';
      }

      const drawnPages = imagePages.get(name);
      const pageIndex = drawnPages?.[0] ?? 0;

      out.push({
        pageIndex,
        resourceName: name,
        width,
        height,
        bitsPerComponent: bpc,
        colorSpace,
        filter,
        bytes,
        suggestedExtension,
        suggestedName: `image-page${pageIndex + 1}-${name}.${suggestedExtension}`,
      });
    }

    return out;
  }

  private wrapCcittInTiff(dict: any, raw: Uint8Array, width: number, height: number, bpc: number): Uint8Array {
    const decodeParms = dict.get?.(PDFName.of('DecodeParms'));
    let columns = width;
    let rows = height;
    let k = 0;
    if (decodeParms) {
      const colsN = decodeParms.get?.(PDFName.of('Columns')); if (colsN?.asNumber) columns = colsN.asNumber();
      const rowsN = decodeParms.get?.(PDFName.of('Rows')); if (rowsN?.asNumber) rows = rowsN.asNumber();
      const kN = decodeParms.get?.(PDFName.of('K')); if (kN?.asNumber) k = kN.asNumber();
    }
    const compression = k < 0 ? 4 : 3;

    const ifdCount = 8;
    const stripOffset = 8 + 2 + ifdCount * 12 + 4;
    const total = stripOffset + raw.length;
    const buf = new Uint8Array(total);
    const v = new DataView(buf.buffer);
    buf[0] = 0x49; buf[1] = 0x49;
    v.setUint16(2, 42, true);
    v.setUint32(4, 8, true);
    v.setUint16(8, ifdCount, true);
    let off = 10;
    const writeEntry = (tag: number, type: number, count: number, value: number) => {
      v.setUint16(off, tag, true);
      v.setUint16(off + 2, type, true);
      v.setUint32(off + 4, count, true);
      v.setUint32(off + 8, value, true);
      off += 12;
    };
    writeEntry(256, 3, 1, columns);
    writeEntry(257, 3, 1, rows);
    writeEntry(258, 3, 1, bpc);
    writeEntry(259, 3, 1, compression);
    writeEntry(262, 3, 1, 0);
    writeEntry(273, 4, 1, stripOffset);
    writeEntry(278, 3, 1, rows);
    writeEntry(279, 4, 1, raw.length);
    v.setUint32(off, 0, true);
    buf.set(raw, stripOffset);
    return buf;
  }
}
