import * as pdfjsLib from 'pdfjs-dist';
import type { SearchResult, TextSelection } from '../types';

export class TextExtractor {
  private pdfjsDoc: any = null;

  async load(data: Uint8Array): Promise<void> {
    const loadingTask = pdfjsLib.getDocument({ data });
    this.pdfjsDoc = await loadingTask.promise;
  }

  /** Use an already-loaded pdfjs document (e.g. one decrypted with a password). */
  setPdfjsDoc(doc: any): void {
    this.pdfjsDoc = doc;
  }

  async getPageText(pageIndex: number): Promise<string> {
    if (!this.pdfjsDoc) throw new Error('No document loaded for text extraction');
    const page = await this.pdfjsDoc.getPage(pageIndex + 1);
    const content = await page.getTextContent();
    return content.items.map((item: any) => item.str).join(' ');
  }

  async getFullText(): Promise<string> {
    if (!this.pdfjsDoc) throw new Error('No document loaded');
    const texts: string[] = [];
    for (let i = 0; i < this.pdfjsDoc.numPages; i++) {
      texts.push(await this.getPageText(i));
    }
    return texts.join('\n\n');
  }

  async search(query: string, options?: { caseSensitive?: boolean; wholeWord?: boolean }): Promise<SearchResult[]> {
    if (!this.pdfjsDoc) throw new Error('No document loaded');
    if (!query) return [];
    const results: SearchResult[] = [];
    const caseSensitive = options?.caseSensitive ?? false;
    const wholeWord = options?.wholeWord ?? false;

    for (let i = 0; i < this.pdfjsDoc.numPages; i++) {
      const page = await this.pdfjsDoc.getPage(i + 1);
      const content = await page.getTextContent();

      // Build a flat string from text items along with a per-character map
      // to (item index, rect) so we can recover bounding rects for any match.
      let pageText = '';
      const charToItem: number[] = [];
      const itemRects: Array<{ x: number; y: number; width: number; height: number }> = [];

      for (let j = 0; j < content.items.length; j++) {
        const item: any = content.items[j];
        // pdfjs transform is [a b c d e f] – e,f are translation, a,d are scale.
        // pdf coords have origin at bottom-left.
        const [a, , , d, e, f] = item.transform;
        const w = item.width || Math.abs(a * (item.str?.length ?? 1) * 0.5);
        const h = item.height || Math.abs(d);
        itemRects.push({ x: e, y: f, width: w, height: h });
        for (let k = 0; k < item.str.length; k++) charToItem.push(j);
        pageText += item.str;
      }

      const searchText = caseSensitive ? pageText : pageText.toLowerCase();
      const searchQuery = caseSensitive ? query : query.toLowerCase();

      let pos = 0;
      let matchIndex = 0;
      while ((pos = searchText.indexOf(searchQuery, pos)) !== -1) {
        if (wholeWord) {
          const before = pos > 0 ? searchText[pos - 1] : ' ';
          const after = pos + searchQuery.length < searchText.length ? searchText[pos + searchQuery.length] : ' ';
          if (/\w/.test(before) || /\w/.test(after)) {
            pos++;
            continue;
          }
        }

        // Group consecutive characters in the match by source item, taking the
        // union of those item rects (ignores per-glyph offset within an item — good enough)
        const itemsInMatch = new Set<number>();
        for (let k = pos; k < pos + searchQuery.length; k++) {
          if (charToItem[k] !== undefined) itemsInMatch.add(charToItem[k]);
        }
        const rects = Array.from(itemsInMatch)
          .sort((a, b) => a - b)
          .map((idx) => itemRects[idx])
          .filter((r) => r);

        results.push({
          pageIndex: i,
          matchIndex: matchIndex++,
          text: pageText.substring(pos, pos + query.length),
          rects,
        });
        pos++;
      }
    }

    return results;
  }

  async getSelectionText(pageIndex: number, startOffset: number, endOffset: number): Promise<TextSelection | null> {
    if (!this.pdfjsDoc) return null;
    const page = await this.pdfjsDoc.getPage(pageIndex + 1);
    const content = await page.getTextContent();

    let text = '';
    for (const item of content.items) {
      text += item.str;
    }

    const selectedText = text.substring(startOffset, endOffset);
    return {
      pageIndex,
      text: selectedText,
      rects: [],
    };
  }
}
