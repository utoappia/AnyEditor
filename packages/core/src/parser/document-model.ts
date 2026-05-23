import { PDFDocument, PDFName } from 'pdf-lib';
import type { PDFDocumentInfo, PDFPageInfo } from '../types';

export class PDFDocumentModel {
  private pdfDoc: PDFDocument | null = null;
  private pdfBytes: Uint8Array | null = null;

  /** Original bytes captured at load — used for incremental save. */
  private originalBytes: Uint8Array | null = null;
  /** Object refs present in the original document at load. */
  private originalRefs = new Set<string>();

  async load(data: Uint8Array | ArrayBuffer): Promise<void> {
    this.pdfBytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.originalBytes = new Uint8Array(this.pdfBytes); // copy
    this.pdfDoc = await PDFDocument.load(this.pdfBytes, { ignoreEncryption: true });
    // Snapshot the set of object refs present at load
    this.originalRefs.clear();
    for (const [ref] of this.pdfDoc.context.enumerateIndirectObjects()) {
      this.originalRefs.add(ref.toString());
    }
  }

  getOriginalBytes(): Uint8Array | null {
    return this.originalBytes;
  }

  async loadFromFile(path: string): Promise<void> {
    const fs = await import('fs');
    const buffer = fs.readFileSync(path);
    await this.load(new Uint8Array(buffer));
  }

  getDocument(): PDFDocument {
    if (!this.pdfDoc) throw new Error('No document loaded');
    return this.pdfDoc;
  }

  getBytes(): Uint8Array {
    if (!this.pdfBytes) throw new Error('No document loaded');
    return this.pdfBytes;
  }

  getInfo(): PDFDocumentInfo {
    const doc = this.getDocument();
    const stripBom = (s: string) => s.replace(/^﻿/, '');
    const safeDate = (fn: () => Date | undefined): Date | null => {
      try {
        return fn() ?? null;
      } catch {
        return null;
      }
    };
    return {
      title: stripBom(doc.getTitle() ?? ''),
      author: stripBom(doc.getAuthor() ?? ''),
      subject: stripBom(doc.getSubject() ?? ''),
      keywords: stripBom(doc.getKeywords() ?? ''),
      creator: stripBom(doc.getCreator() ?? ''),
      producer: stripBom(doc.getProducer() ?? ''),
      creationDate: safeDate(() => doc.getCreationDate()),
      modificationDate: safeDate(() => doc.getModificationDate()),
      pageCount: doc.getPageCount(),
      pdfVersion: this.getEffectiveVersion(),
      isEncrypted: false,
      isLinearized: false,
      fileSize: this.pdfBytes?.length ?? 0,
    };
  }

  getPageInfo(index: number): PDFPageInfo {
    const doc = this.getDocument();
    const page = doc.getPage(index);
    const { width, height } = page.getSize();
    return {
      index,
      width,
      height,
      rotation: page.getRotation().angle,
      label: null,
    };
  }

  getAllPageInfo(): PDFPageInfo[] {
    const doc = this.getDocument();
    return Array.from({ length: doc.getPageCount() }, (_, i) => this.getPageInfo(i));
  }

  async save(): Promise<Uint8Array> {
    const doc = this.getDocument();
    const bytes = await doc.save();
    this.pdfBytes = bytes;
    return bytes;
  }

  /**
   * Incremental save per ISO 32000-2 §7.5.6.
   *
   * Returns:
   *   [original bytes][new/modified objects][new xref section][trailer with
   *    /Prev pointing at the original startxref][startxref new][%%EOF]
   *
   * Use this instead of save() to preserve digital signatures and the original
   * byte layout. Only objects added or whose refs are new since load are
   * written; the rest of the document is byte-identical to the original.
   *
   * Returns the original bytes unchanged if nothing has been added.
   */
  async saveIncremental(modifiedRefs: Iterable<any> = []): Promise<Uint8Array> {
    if (!this.originalBytes || !this.pdfDoc) {
      throw new Error('Document was not loaded with original bytes; cannot incremental-save');
    }
    const doc = this.pdfDoc;
    const ctx = doc.context;

    // Find the original startxref offset (search backward from end)
    const origStartXref = this.findStartXref(this.originalBytes);
    if (origStartXref === null) {
      // Original PDF has no parseable xref; fall back to full save.
      return this.save();
    }
    // PDFs that use a cross-reference STREAM (an indirect object at
    // `startxref` rather than the classic `xref` keyword) can't be
    // extended by a classic-xref incremental update without producing
    // a hybrid file that some readers (notably macOS Preview) refuse.
    // Detect by peeking at the bytes at origStartXref — `xref\n` means
    // classic, `<digits> <digits> obj` means XRef stream. Fall back to
    // a full save when it's a stream.
    {
      const peek = new TextDecoder('latin1').decode(
        this.originalBytes.subarray(origStartXref, Math.min(this.originalBytes.length, origStartXref + 64)),
      );
      const looksClassic = /^\s*xref\s/.test(peek);
      const looksStream = /^\s*\d+\s+\d+\s+obj/.test(peek);
      if (looksStream && !looksClassic) {
        return this.save();
      }
    }

    // Determine which refs are "new" (added since load) plus any caller-supplied
    // modified refs (typically pages whose /Annots changed).
    const newRefs: any[] = [];
    const seen = new Set<string>();
    for (const [ref] of ctx.enumerateIndirectObjects()) {
      if (this.originalRefs.has(ref.toString())) continue;
      newRefs.push(ref);
      seen.add(ref.toString());
    }
    for (const ref of modifiedRefs) {
      const key = ref.toString();
      if (!seen.has(key)) {
        newRefs.push(ref);
        seen.add(key);
      }
    }

    if (newRefs.length === 0) {
      return this.originalBytes;
    }

    // Serialize each new/modified object.
    const original = this.originalBytes;
    const eolNeedsNewline = !this.endsWithNewline(original);
    const chunks: Uint8Array[] = [original];
    if (eolNeedsNewline) chunks.push(this.encode('\n'));

    // Compute byte offset where appended content begins
    let cursor = original.length + (eolNeedsNewline ? 1 : 0);

    // Map ref -> offset of its object header in the new file
    const offsets = new Map<string, number>();

    for (const ref of newRefs) {
      const obj = ctx.lookup(ref);
      if (!obj) continue;
      const header = `${(ref as any).objectNumber} ${(ref as any).generationNumber} obj\n`;
      const trailer = `\nendobj\n`;
      const objSize = (obj as any).sizeInBytes();
      const headerBytes = this.encode(header);
      const trailerBytes = this.encode(trailer);
      const objBuf = new Uint8Array(objSize);
      (obj as any).copyBytesInto(objBuf, 0);
      offsets.set(ref.toString(), cursor);
      chunks.push(headerBytes, objBuf, trailerBytes);
      cursor += headerBytes.length + objSize + trailerBytes.length;
    }

    // Build new xref section. Per spec, we emit:
    //   xref
    //   0 1
    //   0000000000 65535 f
    //   <object_num> <count>
    //   <10-digit offset> <5-digit gen> n
    //   ...
    // Group consecutive object numbers into runs.
    const sortedRefs = newRefs
      .filter((r) => offsets.has(r.toString()))
      .sort((a, b) => (a.objectNumber as number) - (b.objectNumber as number));

    let xrefBody = 'xref\n0 1\n0000000000 65535 f \n';
    let i = 0;
    while (i < sortedRefs.length) {
      let j = i;
      while (j + 1 < sortedRefs.length && (sortedRefs[j + 1] as any).objectNumber === (sortedRefs[j] as any).objectNumber + 1) {
        j++;
      }
      const startNum = (sortedRefs[i] as any).objectNumber as number;
      const count = j - i + 1;
      xrefBody += `${startNum} ${count}\n`;
      for (let k = i; k <= j; k++) {
        const r = sortedRefs[k];
        const off = offsets.get(r.toString())!;
        const gen = (r as any).generationNumber as number;
        xrefBody += `${String(off).padStart(10, '0')} ${String(gen).padStart(5, '0')} n \n`;
      }
      i = j + 1;
    }

    const xrefStart = cursor;
    chunks.push(this.encode(xrefBody));
    cursor += this.encode(xrefBody).length;

    // Trailer: borrow Size and Root from original, add /Prev = original startxref
    // Build the appended trailer. We MUST emit /Root — otherwise the
    // file looks rootless to readers that don't follow /Prev properly,
    // and even those that do may pick up an inconsistent catalog.
    // Two sources, in order of reliability:
    //   1. pdf-lib's parsed trailerInfo (works for XRef-stream PDFs too)
    //   2. Regex scan of the byte range (works for classic trailer dicts)
    const origTrailerRegex = this.parseOriginalTrailer(original, origStartXref);
    const tinfo = (ctx as any).trailerInfo as { Root?: any; Info?: any; ID?: any } | undefined;
    const refToStr = (r: any) => {
      if (!r) return null;
      // PDFRef has objectNumber + generationNumber properties.
      if (typeof r.objectNumber === 'number') return `${r.objectNumber} ${r.generationNumber ?? 0} R`;
      const s = String(r);
      // PDFRef.toString() formats as "N G R"
      return /^\d+\s+\d+\s+R$/.test(s) ? s : null;
    };
    const rootRef = refToStr(tinfo?.Root) ?? origTrailerRegex.rootRef;
    const infoRef = refToStr(tinfo?.Info) ?? origTrailerRegex.infoRef;
    // For /ID we PREFER pdf-lib's parse over the regex result — the
    // regex stops at the first `]`, but PDF literal-string contents
    // routinely include 0x5D bytes (e.g. the MD5 hashes that make up
    // each ID). Using the regex value can write a truncated /ID
    // array ending mid-string, which leaves pdf-lib unable to re-parse
    // ("unbalanced parenthesis").
    let idArr: string | null = null;
    if (tinfo?.ID) {
      try { idArr = String(tinfo.ID); } catch {}
    }
    if (!idArr) idArr = origTrailerRegex.idArr;
    const newSize = Math.max(
      origTrailerRegex.size,
      Math.max(...sortedRefs.map((r: any) => r.objectNumber as number)) + 1,
    );
    let trailer = `trailer\n<<\n/Size ${newSize}\n/Prev ${origStartXref}\n`;
    if (rootRef) trailer += `/Root ${rootRef}\n`;
    if (infoRef) trailer += `/Info ${infoRef}\n`;
    if (idArr) trailer += `/ID ${idArr}\n`;
    trailer += `>>\nstartxref\n${xrefStart}\n%%EOF\n`;
    chunks.push(this.encode(trailer));

    // Concatenate
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    this.pdfBytes = out;
    return out;
  }

  private findStartXref(data: Uint8Array): number | null {
    // Search the trailing region for "startxref" and return the LAST match.
    // For PDFs with prior incremental updates, several startxref keywords may
    // sit within this window; the spec requires the digest/xref chain to use
    // the most recent (last) one.
    const tail = data.subarray(Math.max(0, data.length - 16384));
    const tailStr = new TextDecoder('latin1').decode(tail);
    const matches = [...tailStr.matchAll(/startxref\s+(\d+)/g)];
    if (matches.length === 0) return null;
    return parseInt(matches[matches.length - 1][1], 10);
  }

  private endsWithNewline(data: Uint8Array): boolean {
    if (data.length === 0) return false;
    const last = data[data.length - 1];
    return last === 0x0a || last === 0x0d;
  }

  private encode(s: string): Uint8Array {
    return new TextEncoder().encode(s);
  }

  private parseOriginalTrailer(
    data: Uint8Array,
    startXref: number,
  ): { size: number; rootRef: string | null; infoRef: string | null; idArr: string | null } {
    // Read from startxref to EOF and pick the LAST trailer dict in that
    // region (handles xref-stream-with-trailer-dict and chained updates).
    const tail = new TextDecoder('latin1').decode(data.subarray(Math.max(0, startXref - 1)));
    const trailerMatches = [...tail.matchAll(/trailer\s*<<([\s\S]*?)>>/g)];
    if (trailerMatches.length === 0) {
      return { size: 0, rootRef: null, infoRef: null, idArr: null };
    }
    const body = trailerMatches[trailerMatches.length - 1][1];
    const sizeMatch = body.match(/\/Size\s+(\d+)/);
    const rootMatch = body.match(/\/Root\s+(\d+\s+\d+\s+R)/);
    const infoMatch = body.match(/\/Info\s+(\d+\s+\d+\s+R)/);
    const idMatch = body.match(/\/ID\s*(\[[^\]]*\])/);
    return {
      size: sizeMatch ? parseInt(sizeMatch[1], 10) : 0,
      rootRef: rootMatch ? rootMatch[1] : null,
      infoRef: infoMatch ? infoMatch[1] : null,
      idArr: idMatch ? idMatch[1] : null,
    };
  }

  isLoaded(): boolean {
    return this.pdfDoc !== null;
  }

  private getEffectiveVersion(): string {
    const doc = this.getDocument();
    const headerVer = `${doc.context.header.major}.${doc.context.header.minor}`;
    const versionEntry = doc.catalog.entries().find(([k]) => k.toString() === '/Version');
    if (versionEntry) {
      const cv = String(versionEntry[1]).replace(/^\//, '');
      return this.compareVersion(cv, headerVer) > 0 ? cv : headerVer;
    }
    return headerVer;
  }

  private compareVersion(a: string, b: string): number {
    const [a1, a2] = a.split('.').map(Number);
    const [b1, b2] = b.split('.').map(Number);
    return a1 !== b1 ? a1 - b1 : (a2 || 0) - (b2 || 0);
  }
}
