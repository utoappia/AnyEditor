import { PDFName, PDFNumber, PDFString, PDFArray, PDFDict } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

export type PageLabelStyle = 'D' | 'R' | 'r' | 'A' | 'a';

export interface PageLabelRange {
  /** First page index (0-based) covered by this range */
  startIndex: number;
  /** Numbering style: D = Decimal, R/r = Roman, A/a = Alpha */
  style?: PageLabelStyle;
  /** Optional label prefix string */
  prefix?: string;
  /** Starting integer for this range (default 1) */
  startValue?: number;
}

/**
 * Parse and write PDF page labels per ISO 32000-2 §12.4.2.
 * The /PageLabels entry is a number tree mapping page indices to label dicts.
 */
export class PageLabels {
  constructor(private model: PDFDocumentModel) {}

  /** Read every label range from the catalog /PageLabels number tree. */
  list(): PageLabelRange[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const root = lookup(get(doc.catalog, '/PageLabels'));
    if (!root) return [];
    const out: PageLabelRange[] = [];
    this.walkNumberTree(root, ctx, (key, value) => {
      const dict = lookup(value);
      if (!dict?.entries) return;
      const style = String(get(dict, '/S') ?? '').replace(/^\//, '') as PageLabelStyle | '';
      const prefix = this.toText(get(dict, '/P'));
      const startValue = this.toNum(get(dict, '/St'));
      out.push({
        startIndex: key,
        style: style ? (style as PageLabelStyle) : undefined,
        prefix: prefix || undefined,
        startValue: startValue ?? undefined,
      });
    });
    return out.sort((a, b) => a.startIndex - b.startIndex);
  }

  /** Compute the displayed label for a given 0-based page index. */
  labelFor(pageIndex: number): string {
    const ranges = this.list();
    if (ranges.length === 0) return String(pageIndex + 1);
    let active: PageLabelRange = ranges[0];
    for (const r of ranges) {
      if (r.startIndex <= pageIndex) active = r;
      else break;
    }
    const offset = pageIndex - active.startIndex;
    const start = active.startValue ?? 1;
    const num = start + offset;
    const prefix = active.prefix ?? '';
    const numStr = formatNumber(num, active.style);
    return `${prefix}${numStr}`;
  }

  /** Replace the entire /PageLabels tree with the given ranges. */
  setRanges(ranges: PageLabelRange[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const sorted = [...ranges].sort((a, b) => a.startIndex - b.startIndex);

    const numsArr = PDFArray.withContext(ctx);
    for (const r of sorted) {
      const labelMap = new Map<any, any>();
      if (r.style) labelMap.set(PDFName.of('S'), PDFName.of(r.style));
      if (r.prefix) labelMap.set(PDFName.of('P'), PDFString.of(r.prefix));
      if (r.startValue !== undefined) labelMap.set(PDFName.of('St'), PDFNumber.of(r.startValue));
      numsArr.push(PDFNumber.of(r.startIndex));
      numsArr.push(PDFDict.fromMapWithContext(labelMap, ctx));
    }
    const root = new Map<any, any>();
    root.set(PDFName.of('Nums'), numsArr);
    doc.catalog.set(PDFName.of('PageLabels'), PDFDict.fromMapWithContext(root, ctx));
  }

  private walkNumberTree(node: any, ctx: any, visit: (key: number, value: any) => void): void {
    if (!node?.entries) return;
    const get = (d: any, k: string) => d.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const nums = lookup(get(node, '/Nums'));
    if (nums?.array) {
      for (let i = 0; i + 1 < nums.array.length; i += 2) {
        const k = this.toNum(nums.array[i]);
        if (k !== null) visit(k, nums.array[i + 1]);
      }
    }
    const kids = lookup(get(node, '/Kids'));
    if (kids?.array) {
      for (const kid of kids.array) {
        this.walkNumberTree(lookup(kid), ctx, visit);
      }
    }
  }

  private toText(o: any): string {
    if (!o) return '';
    if (typeof o.decodeText === 'function') return o.decodeText();
    if (typeof o.value === 'function') return o.value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof o.asNumber === 'function') return o.asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }
}

function formatNumber(n: number, style: PageLabelStyle | undefined): string {
  switch (style) {
    case 'R': return toRoman(n).toUpperCase();
    case 'r': return toRoman(n).toLowerCase();
    case 'A': return toAlpha(n).toUpperCase();
    case 'a': return toAlpha(n).toLowerCase();
    case 'D':
    default:
      return style === undefined && n === 0 ? '' : String(n);
  }
}

function toRoman(n: number): string {
  if (n <= 0) return '';
  const map: [number, string][] = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let out = '';
  for (const [v, s] of map) { while (n >= v) { out += s; n -= v; } }
  return out;
}

function toAlpha(n: number): string {
  if (n <= 0) return '';
  // Per spec: 1=A..26=Z, 27=AA..52=ZZ, 53=AAA, etc.
  let out = '';
  let i = n - 1;
  const repeat = Math.floor(i / 26) + 1;
  const letter = String.fromCharCode(65 + (i % 26));
  for (let r = 0; r < repeat; r++) out += letter;
  return out;
}
