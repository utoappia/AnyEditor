import * as pdfjsLib from 'pdfjs-dist';
import type { Bookmark } from '../types';

interface RawOutlineItem {
  title: string;
  bold: boolean;
  italic: boolean;
  color?: Uint8ClampedArray;
  dest?: any;
  url?: string | null;
  unsafeUrl?: string;
  newWindow?: boolean;
  count?: number;
  items: RawOutlineItem[];
}

export class BookmarkManager {
  private pdfjsDoc: any = null;
  private rawOutline: RawOutlineItem[] | null = null;

  async load(data: Uint8Array): Promise<void> {
    const loadingTask = pdfjsLib.getDocument({ data });
    this.pdfjsDoc = await loadingTask.promise;
    this.rawOutline = null;
  }

  setPdfjsDoc(doc: any): void {
    this.pdfjsDoc = doc;
    this.rawOutline = null;
  }

  async getBookmarks(): Promise<Bookmark[]> {
    if (!this.pdfjsDoc) return [];
    const outline: RawOutlineItem[] | null = await this.pdfjsDoc.getOutline();
    this.rawOutline = outline;
    if (!outline) return [];
    return this.convertOutline(outline, []);
  }

  private convertOutline(items: RawOutlineItem[], path: number[]): Bookmark[] {
    return items.map((item, index) => {
      const idPath = [...path, index];
      return {
        id: `bookmark-${idPath.join('-')}`,
        title: item.title,
        pageIndex: 0,
        children: item.items ? this.convertOutline(item.items, idPath) : [],
        isOpen: !!item.bold,
        dest: undefined,
        _raw: item,
      } as Bookmark & { _raw: RawOutlineItem };
    });
  }

  async resolveBookmarkDest(
    bookmark: Bookmark,
  ): Promise<{ pageIndex: number; x: number; y: number; zoom: number | null } | null> {
    const raw = (bookmark as any)._raw as RawOutlineItem | undefined;
    if (!raw || !this.pdfjsDoc) return null;

    let dest: any = raw.dest;
    if (typeof dest === 'string') {
      dest = await this.pdfjsDoc.getDestination(dest);
    }
    if (!Array.isArray(dest) || dest.length === 0) return null;

    const ref = dest[0];
    let pageIndex: number;
    try {
      pageIndex = await this.pdfjsDoc.getPageIndex(ref);
    } catch {
      return null;
    }

    // Explicit destination forms (PDF 2.0 §12.3.2.2):
    // [page /XYZ left top zoom] [page /Fit] [page /FitH top] [page /FitV left]
    // [page /FitR left bottom right top] [page /FitB] [page /FitBH top] [page /FitBV left]
    const fit = dest[1]?.name ?? dest[1];
    let x = 0;
    let y = 0;
    let zoom: number | null = null;
    switch (fit) {
      case 'XYZ':
        x = (dest[2] as number) ?? 0;
        y = (dest[3] as number) ?? 0;
        zoom = (dest[4] as number) ?? null;
        break;
      case 'FitH':
      case 'FitBH':
        y = (dest[2] as number) ?? 0;
        break;
      case 'FitV':
      case 'FitBV':
        x = (dest[2] as number) ?? 0;
        break;
      case 'FitR':
        x = (dest[2] as number) ?? 0;
        y = (dest[5] as number) ?? 0;
        break;
    }
    return { pageIndex, x, y, zoom };
  }
}
