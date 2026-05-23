import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';

export interface PdfDiff {
  /** Difference in page count */
  pageCountA: number;
  pageCountB: number;
  /** Per-page text diff: pages where extracted text differs */
  textDiffs: Array<{
    pageIndex: number;
    /** unified-diff-style summary */
    summary: string;
    /** lengths of the two text bodies */
    lengthA: number;
    lengthB: number;
  }>;
  /** Differences in document metadata */
  metadataDiff: Record<string, { a: string; b: string }>;
  /** Annotation count diffs per page */
  annotationDiffs: Array<{ pageIndex: number; countA: number; countB: number }>;
}

/**
 * Pragmatic structural diff between two PDFs. Covers the things users typically
 * want to know: did the page count change, did any page's text change, did
 * metadata or annotation counts change. Not a byte-by-byte comparator.
 */
export class PdfComparator {
  async compare(bytesA: Uint8Array, bytesB: Uint8Array): Promise<PdfDiff> {
    const docA = await pdfjsLib.getDocument({ data: new Uint8Array(bytesA) }).promise;
    const docB = await pdfjsLib.getDocument({ data: new Uint8Array(bytesB) }).promise;

    const pdfLibA = await PDFDocument.load(new Uint8Array(bytesA), { ignoreEncryption: true });
    const pdfLibB = await PDFDocument.load(new Uint8Array(bytesB), { ignoreEncryption: true });

    const out: PdfDiff = {
      pageCountA: docA.numPages,
      pageCountB: docB.numPages,
      textDiffs: [],
      metadataDiff: {},
      annotationDiffs: [],
    };

    // Metadata
    const fields: Array<keyof typeof readers> = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer'];
    const readers = {
      Title: (d: PDFDocument) => d.getTitle() ?? '',
      Author: (d: PDFDocument) => d.getAuthor() ?? '',
      Subject: (d: PDFDocument) => d.getSubject() ?? '',
      Keywords: (d: PDFDocument) => d.getKeywords() ?? '',
      Creator: (d: PDFDocument) => d.getCreator() ?? '',
      Producer: (d: PDFDocument) => d.getProducer() ?? '',
    } as const;
    for (const f of fields) {
      const a = readers[f](pdfLibA);
      const b = readers[f](pdfLibB);
      if (a !== b) out.metadataDiff[f] = { a, b };
    }

    const minPages = Math.min(docA.numPages, docB.numPages);
    for (let i = 0; i < minPages; i++) {
      const [pa, pb] = await Promise.all([docA.getPage(i + 1), docB.getPage(i + 1)]);
      const [ca, cb] = await Promise.all([pa.getTextContent(), pb.getTextContent()]);
      const textA = ca.items.map((it: any) => it.str).join('');
      const textB = cb.items.map((it: any) => it.str).join('');
      if (textA !== textB) {
        out.textDiffs.push({
          pageIndex: i,
          summary: this.summarizeDiff(textA, textB),
          lengthA: textA.length,
          lengthB: textB.length,
        });
      }
      const [aa, ab] = await Promise.all([pa.getAnnotations(), pb.getAnnotations()]);
      if (aa.length !== ab.length) {
        out.annotationDiffs.push({ pageIndex: i, countA: aa.length, countB: ab.length });
      }
    }

    return out;
  }

  /** Cheap unified-diff-ish summary that doesn't pull in a real diff library. */
  private summarizeDiff(a: string, b: string): string {
    if (a === b) return '';
    // Find common prefix / suffix
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) suffix++;
    const removed = a.substring(prefix, a.length - suffix);
    const added = b.substring(prefix, b.length - suffix);
    const ctx = (s: string) => s.length > 60 ? s.substring(0, 57) + '…' : s;
    return `- ${ctx(removed)}\n+ ${ctx(added)}`;
  }
}
