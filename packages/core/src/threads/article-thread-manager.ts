import {
  PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFString,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Article threads per ISO 32000-2:2020 §12.4.3. The catalog /Threads
 * array holds Thread dicts; each thread has a chain of Bead dicts
 * doubly-linked via /N (next) + /V (prev), where each bead references
 * a page (/P) and a rectangle (/R) on that page.
 *
 * Thread (Table 163):
 *   /Type = Thread
 *   /F — first bead (required)
 *   /I — info dict (Title/Author/Subject/Keywords/Creator/Producer/CreationDate/ModDate)
 *   /ID — thread identifier (byte string)
 *
 * Bead (Table 162):
 *   /Type = Bead (optional for first bead in chain)
 *   /T — parent thread (required for first bead)
 *   /N — next bead in same thread (required)
 *   /V — previous bead in same thread (required)
 *   /P — page (required)
 *   /R — rectangle (required)
 *
 * The chain is circular: the last bead's /N points back to /F, and /F's
 * /V points to the last bead.
 */

export interface ArticleBead {
  /** /P — page reference. */
  page: PDFRef;
  /** /R — rectangle [llx lly urx ury] in default user space. */
  rect: [number, number, number, number];
}

export interface ArticleThreadInfo {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

export interface ArticleThread {
  /** Beads in document order; manager links them into a circular chain. */
  beads: ArticleBead[];
  /** /I optional info dict. */
  info?: ArticleThreadInfo;
  /** /ID thread identifier. */
  id?: string;
}

export class ArticleThreadManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read the catalog /Threads array as ArticleThread records. */
  list(): ArticleThread[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const text = (v: any): string | undefined => {
      if (v === undefined) return undefined;
      if (typeof (v as any).decodeText === 'function') return (v as any).decodeText();
      return String(v).replace(/^\((.*)\)$/, '$1');
    };

    const threadsArr = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/Threads')?.[1]);
    if (!threadsArr || !(threadsArr as any).array) return [];

    const out: ArticleThread[] = [];
    for (const tref of (threadsArr as any).array) {
      const t = lookup(tref);
      if (!t?.entries) continue;
      const firstBeadRef = get(t, '/F');
      const beads: ArticleBead[] = [];
      let beadRef = firstBeadRef;
      const seen = new Set<string>();
      while (beadRef && !seen.has(String(beadRef))) {
        seen.add(String(beadRef));
        const b = lookup(beadRef);
        if (!b?.entries) break;
        const page = get(b, '/P');
        const rRaw = lookup(get(b, '/R'));
        if (rRaw && (rRaw as any).array && (rRaw as any).array.length === 4) {
          const rect = (rRaw as any).array.map((x: any) => {
            const n = typeof x.asNumber === 'function' ? x.asNumber() : Number(String(x));
            return Number.isFinite(n) ? n : 0;
          }) as [number, number, number, number];
          if (page) beads.push({ page, rect });
        }
        const nextRef = get(b, '/N');
        if (!nextRef || String(nextRef) === String(firstBeadRef)) break;
        beadRef = nextRef;
      }

      const thread: ArticleThread = { beads };
      const info = lookup(get(t, '/I'));
      if (info?.entries) {
        thread.info = {
          title: text(get(info, '/Title')),
          author: text(get(info, '/Author')),
          subject: text(get(info, '/Subject')),
          keywords: text(get(info, '/Keywords')),
        };
      }
      const idEntry = get(t, '/ID');
      if (idEntry) thread.id = text(idEntry);

      out.push(thread);
    }
    return out;
  }

  /**
   * Replace the catalog /Threads with the given threads. Each thread's
   * beads are emitted in order and linked into a circular chain via
   * /N/V back-pointers; each bead also gets /T pointing back at its
   * thread.
   */
  write(threads: ArticleThread[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    if (threads.length === 0) {
      doc.catalog.delete(PDFName.of('Threads'));
      return;
    }

    const arr = PDFArray.withContext(ctx);
    for (const thread of threads) {
      if (thread.beads.length === 0) continue;

      // Allocate refs for the thread + each bead up front so we can wire
      // the circular chain.
      const threadRef = ctx.nextRef();
      const beadRefs = thread.beads.map(() => ctx.nextRef());

      // Build the thread dict
      const tm = new Map<any, any>();
      tm.set(PDFName.of('Type'), PDFName.of('Thread'));
      tm.set(PDFName.of('F'), beadRefs[0]);
      if (thread.info) {
        const im = new Map<any, any>();
        if (thread.info.title) im.set(PDFName.of('Title'), PDFString.of(thread.info.title));
        if (thread.info.author) im.set(PDFName.of('Author'), PDFString.of(thread.info.author));
        if (thread.info.subject) im.set(PDFName.of('Subject'), PDFString.of(thread.info.subject));
        if (thread.info.keywords) im.set(PDFName.of('Keywords'), PDFString.of(thread.info.keywords));
        if (im.size) tm.set(PDFName.of('I'), PDFDict.fromMapWithContext(im, ctx));
      }
      if (thread.id) tm.set(PDFName.of('ID'), PDFString.of(thread.id));
      ctx.assign(threadRef, PDFDict.fromMapWithContext(tm, ctx));

      // Build each bead with /T (thread back-ref), /P, /R, /N, /V circular
      for (let i = 0; i < thread.beads.length; i++) {
        const bead = thread.beads[i];
        const bm = new Map<any, any>();
        bm.set(PDFName.of('Type'), PDFName.of('Bead'));
        bm.set(PDFName.of('T'), threadRef);
        bm.set(PDFName.of('P'), bead.page);
        const rectArr = PDFArray.withContext(ctx);
        for (const n of bead.rect) rectArr.push(PDFNumber.of(n));
        bm.set(PDFName.of('R'), rectArr);
        const nextIdx = (i + 1) % thread.beads.length;
        const prevIdx = (i - 1 + thread.beads.length) % thread.beads.length;
        bm.set(PDFName.of('N'), beadRefs[nextIdx]);
        bm.set(PDFName.of('V'), beadRefs[prevIdx]);
        ctx.assign(beadRefs[i], PDFDict.fromMapWithContext(bm, ctx));
      }

      arr.push(threadRef);
    }
    doc.catalog.set(PDFName.of('Threads'), arr);
  }
}
