import { PDFName, PDFArray, PDFDict, PDFString, PDFNumber, PDFBool } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Geospatial features per ISO 32000-2 §12.10. A page can carry one or more
 * Viewports (/VP entries) that map page regions to either rectilinear
 * (engineering-drawing) or geospatial (lat/lon) coordinate systems. The
 * /Measure dict on each viewport defines the mapping; /PtData carries
 * additional point-data attributes for the region.
 *
 * Subtypes:
 *   /RL  — rectilinear measure (§12.9 — measurement properties)
 *   /GEO — geospatial measure (§12.10) — lat/lon mapping
 *
 * Common workflow: a CAD/engineering PDF carries /RL measures so a viewer
 * can display "this length on the page = 23.5 m"; a map PDF carries /GEO
 * measures so a viewer can show lat/lon at the cursor.
 *
 * This manager covers READ + WRITE of /VP arrays and /Measure dicts on
 * pages. The geographic coordinate transformations (e.g. WGS84 ↔ projected
 * coordinate systems) are NOT computed here — we surface the raw GCS / DCS
 * dicts and let callers do the maths.
 */

export interface ViewportRect {
  /** /BBox — page-space rectangle [llx, lly, urx, ury]. */
  bbox: [number, number, number, number];
  /** /Name — friendly identifier. */
  name?: string;
  /** /Measure — measurement dict for converting bbox→world coords. */
  measure?: RLMeasure | GEOMeasure;
  /** /PtData — raw point-data dict (passed through opaquely). */
  ptData?: PointData;
}

export interface RLMeasure {
  subtype: 'RL';
  /**
   * /R — required scale ratio string in human-readable form, e.g.
   * "1in = 0.1 mi". Used purely for display — the numeric ratio comes
   * from /X.
   */
  ratio?: string;
  /** /X — required: array of NumberFormat dicts for X axis. */
  xFormat?: NumberFormat[];
  /** /Y — Y axis NumberFormat dicts (defaults to /X). */
  yFormat?: NumberFormat[];
  /** /D — distance NumberFormat dicts (default RU = "ft"). */
  distance?: NumberFormat[];
  /** /A — area NumberFormat dicts. */
  area?: NumberFormat[];
  /** /T — angle NumberFormat dicts. */
  angle?: NumberFormat[];
  /** /S — slope NumberFormat dicts (PDF 2.0). */
  slope?: NumberFormat[];
  /** /O — origin point [x, y] in the /X coordinate frame. */
  origin?: [number, number];
  /** /CYX — y-to-x scale ratio (PDF 1.7) for non-equal axes. */
  cyx?: number;
}

export interface GEOMeasure {
  subtype: 'GEO';
  /**
   * /Bounds — required: array of 8 numbers giving 4 corner points of the
   * bounded region in the page coordinate frame.
   */
  bounds: [number, number, number, number, number, number, number, number];
  /**
   * /GPTS — required: geographic latitudes and longitudes corresponding
   * to /Bounds corners. Length must be 8 (4 lat/lon pairs).
   */
  gpts: [number, number, number, number, number, number, number, number];
  /** /LPTS — optional: lat/lon pairs if different from /GPTS. */
  lpts?: number[];
  /** /GCS — geographic coordinate system dict. Stored opaquely. */
  gcs?: Record<string, unknown>;
  /** /DCS — display coordinate system dict. Stored opaquely. */
  dcs?: Record<string, unknown>;
  /** /PCSM — preferred coordinate system mode (PDF 2.0). */
  pcsm?: string;
  /** /PDU — preferred display units array (e.g. ["KM", "SQKM"]). */
  pdu?: string[];
}

export interface NumberFormat {
  /** /Type — required, always "NumberFormat". */
  /** /U — required label/unit string, e.g. "ft" or "deg". */
  unit: string;
  /** /C — required conversion factor from upstream unit. */
  conversion: number;
  /** /F — fraction-decimal display: D, F, R, T (one of these). */
  fractionStyle?: 'D' | 'F' | 'R' | 'T';
  /** /D — denominator for fractional display (when /F = F). */
  denominator?: number;
  /** /FD — force denominator true/false. */
  forceDenominator?: boolean;
  /** /RT — radix text (e.g. "."). */
  radixText?: string;
  /** /RD — radix denominator separator. */
  radixDenom?: string;
  /** /PS — prefix string. */
  prefix?: string;
  /** /SS — suffix string. */
  suffix?: string;
  /** /O — output style: S (signed) or U (unsigned). */
  output?: 'S' | 'U';
}

export interface PointData {
  /** /Subtype — typically "Cloud". */
  subtype?: string;
  /** /Names — array of attribute name strings. */
  names?: string[];
  /** /XPTS — flat array of point coordinates. */
  xpts?: number[];
}

export class GeospatialManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read all viewports on a given page. Returns [] when the page has none. */
  listViewports(pageIndex: number): ViewportRect[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return []; }
    const vp = lookup(page.node.get(PDFName.of('VP')));
    if (!vp || !(vp as any).array) return [];
    const out: ViewportRect[] = [];
    for (const entry of (vp as any).array) {
      const dict = lookup(entry);
      const v = this.parseViewport(dict);
      if (v) out.push(v);
    }
    return out;
  }

  /** Replace (or set) a page's /VP array. */
  setViewports(pageIndex: number, viewports: ViewportRect[]): void {
    if (!this.model.isLoaded()) return;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return; }
    if (viewports.length === 0) {
      page.node.delete(PDFName.of('VP'));
      return;
    }
    const arr = PDFArray.withContext(ctx);
    for (const v of viewports) arr.push(this.buildViewport(v));
    page.node.set(PDFName.of('VP'), arr);
  }

  // ---------- private ----------

  private parseViewport(dict: any): ViewportRect | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];

    const bboxArr = lookup(get('/BBox'));
    if (!bboxArr || !(bboxArr as any).array || (bboxArr as any).array.length !== 4) return null;
    const bbox = (bboxArr as any).array.map((n: any) => this.toNum(n)) as [number, number, number, number];

    const out: ViewportRect = { bbox };
    const name = this.toText(get('/Name'));
    if (name) out.name = name;

    const measure = lookup(get('/Measure'));
    if (measure?.entries) {
      const sub = this.toName(measure.entries().find((e: any[]) => e[0].toString() === '/Subtype')?.[1]);
      if (sub === 'RL') out.measure = this.parseRLMeasure(measure);
      else if (sub === 'GEO') {
        const geo = this.parseGEOMeasure(measure);
        if (geo) out.measure = geo;
      }
    }

    const ptData = lookup(get('/PtData'));
    if (ptData?.entries) out.ptData = this.parsePointData(ptData);

    return out;
  }

  private parseRLMeasure(dict: any): RLMeasure {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const m: RLMeasure = { subtype: 'RL' };
    const r = this.toText(get('/R')); if (r) m.ratio = r;
    const fmt = (key: string) => {
      const arr = lookup(get(key));
      if (!arr || !(arr as any).array) return undefined;
      return ((arr as any).array as any[]).map((d) => this.parseNumberFormat(lookup(d))).filter(Boolean) as NumberFormat[];
    };
    m.xFormat = fmt('/X');
    m.yFormat = fmt('/Y');
    m.distance = fmt('/D');
    m.area = fmt('/A');
    m.angle = fmt('/T');
    m.slope = fmt('/S');
    const origin = lookup(get('/O'));
    if (origin && (origin as any).array && (origin as any).array.length === 2) {
      m.origin = (origin as any).array.map((n: any) => this.toNum(n)) as [number, number];
    }
    const cyx = this.toNum(get('/CYX'));
    if (cyx !== null) m.cyx = cyx;
    return m;
  }

  private parseGEOMeasure(dict: any): GEOMeasure | null {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const numArr = (entry: any, expectedLen?: number): number[] | null => {
      const a = lookup(entry);
      if (!a || !(a as any).array) return null;
      const arr = ((a as any).array as any[]).map((n) => this.toNum(n)).filter((n: number | null): n is number => n !== null);
      if (expectedLen !== undefined && arr.length !== expectedLen) return null;
      return arr;
    };
    const bounds = numArr(get('/Bounds'), 8);
    const gpts = numArr(get('/GPTS'), 8);
    if (!bounds || !gpts) return null;
    const m: GEOMeasure = {
      subtype: 'GEO',
      bounds: bounds as GEOMeasure['bounds'],
      gpts: gpts as GEOMeasure['gpts'],
    };
    const lpts = numArr(get('/LPTS'));
    if (lpts) m.lpts = lpts;
    const gcs = lookup(get('/GCS'));
    if (gcs?.entries) m.gcs = this.dictToObject(gcs);
    const dcs = lookup(get('/DCS'));
    if (dcs?.entries) m.dcs = this.dictToObject(dcs);
    const pcsm = this.toName(get('/PCSM'));
    if (pcsm) m.pcsm = pcsm;
    const pdu = lookup(get('/PDU'));
    if (pdu && (pdu as any).array) {
      m.pdu = ((pdu as any).array as any[]).map((n) => this.toName(n) ?? '').filter(Boolean);
    }
    return m;
  }

  private parseNumberFormat(dict: any): NumberFormat | null {
    if (!dict?.entries) return null;
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const unit = this.toText(get('/U'));
    const conversion = this.toNum(get('/C'));
    if (!unit || conversion === null) return null;
    const nf: NumberFormat = { unit, conversion };
    const f = this.toName(get('/F'));
    if (f === 'D' || f === 'F' || f === 'R' || f === 'T') nf.fractionStyle = f;
    const d = this.toNum(get('/D'));
    if (d !== null) nf.denominator = d;
    const fd = get('/FD');
    if (fd !== undefined) nf.forceDenominator = String(fd) === 'true';
    const rt = this.toText(get('/RT'));
    if (rt) nf.radixText = rt;
    const rd = this.toText(get('/RD'));
    if (rd) nf.radixDenom = rd;
    const ps = this.toText(get('/PS'));
    if (ps) nf.prefix = ps;
    const ss = this.toText(get('/SS'));
    if (ss) nf.suffix = ss;
    const o = this.toName(get('/O'));
    if (o === 'S' || o === 'U') nf.output = o;
    return nf;
  }

  private parsePointData(dict: any): PointData {
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const out: PointData = {};
    const sub = this.toName(get('/Subtype'));
    if (sub) out.subtype = sub;
    const names = get('/Names');
    if (names && (names as any).array) {
      out.names = ((names as any).array as any[]).map((n) => this.toText(n)).filter(Boolean);
    }
    const xpts = get('/XPTS');
    if (xpts && (xpts as any).array) {
      out.xpts = ((xpts as any).array as any[]).map((n) => this.toNum(n)).filter((n): n is number => n !== null);
    }
    return out;
  }

  private buildViewport(v: ViewportRect): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Viewport'));
    const bbox = PDFArray.withContext(ctx);
    for (const n of v.bbox) bbox.push(PDFNumber.of(n));
    m.set(PDFName.of('BBox'), bbox);
    if (v.name) m.set(PDFName.of('Name'), PDFString.of(v.name));
    if (v.measure) {
      m.set(PDFName.of('Measure'), v.measure.subtype === 'RL'
        ? this.buildRLMeasure(v.measure)
        : this.buildGEOMeasure(v.measure));
    }
    if (v.ptData) {
      m.set(PDFName.of('PtData'), this.buildPointData(v.ptData));
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildRLMeasure(rl: RLMeasure): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Measure'));
    m.set(PDFName.of('Subtype'), PDFName.of('RL'));
    if (rl.ratio) m.set(PDFName.of('R'), PDFString.of(rl.ratio));
    const setFmt = (key: string, arr?: NumberFormat[]) => {
      if (!arr?.length) return;
      const a = PDFArray.withContext(ctx);
      for (const f of arr) a.push(this.buildNumberFormat(f));
      m.set(PDFName.of(key), a);
    };
    setFmt('X', rl.xFormat);
    setFmt('Y', rl.yFormat);
    setFmt('D', rl.distance);
    setFmt('A', rl.area);
    setFmt('T', rl.angle);
    setFmt('S', rl.slope);
    if (rl.origin) {
      const o = PDFArray.withContext(ctx);
      o.push(PDFNumber.of(rl.origin[0]));
      o.push(PDFNumber.of(rl.origin[1]));
      m.set(PDFName.of('O'), o);
    }
    if (typeof rl.cyx === 'number') m.set(PDFName.of('CYX'), PDFNumber.of(rl.cyx));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildGEOMeasure(geo: GEOMeasure): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Measure'));
    m.set(PDFName.of('Subtype'), PDFName.of('GEO'));
    const numsArr = (xs: number[]) => {
      const a = PDFArray.withContext(ctx);
      for (const n of xs) a.push(PDFNumber.of(n));
      return a;
    };
    m.set(PDFName.of('Bounds'), numsArr(geo.bounds));
    m.set(PDFName.of('GPTS'), numsArr(geo.gpts));
    if (geo.lpts) m.set(PDFName.of('LPTS'), numsArr(geo.lpts));
    if (geo.gcs) m.set(PDFName.of('GCS'), this.objectToDict(geo.gcs));
    if (geo.dcs) m.set(PDFName.of('DCS'), this.objectToDict(geo.dcs));
    if (geo.pcsm) m.set(PDFName.of('PCSM'), PDFName.of(geo.pcsm));
    if (geo.pdu?.length) {
      const a = PDFArray.withContext(ctx);
      for (const u of geo.pdu) a.push(PDFName.of(u));
      m.set(PDFName.of('PDU'), a);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildNumberFormat(nf: NumberFormat): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('NumberFormat'));
    m.set(PDFName.of('U'), PDFString.of(nf.unit));
    m.set(PDFName.of('C'), PDFNumber.of(nf.conversion));
    if (nf.fractionStyle) m.set(PDFName.of('F'), PDFName.of(nf.fractionStyle));
    if (typeof nf.denominator === 'number') m.set(PDFName.of('D'), PDFNumber.of(nf.denominator));
    if (typeof nf.forceDenominator === 'boolean') {
      m.set(PDFName.of('FD'), nf.forceDenominator ? PDFBool.True : PDFBool.False);
    }
    if (nf.radixText) m.set(PDFName.of('RT'), PDFString.of(nf.radixText));
    if (nf.radixDenom) m.set(PDFName.of('RD'), PDFString.of(nf.radixDenom));
    if (nf.prefix) m.set(PDFName.of('PS'), PDFString.of(nf.prefix));
    if (nf.suffix) m.set(PDFName.of('SS'), PDFString.of(nf.suffix));
    if (nf.output) m.set(PDFName.of('O'), PDFName.of(nf.output));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildPointData(pd: PointData): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('PtData'));
    if (pd.subtype) m.set(PDFName.of('Subtype'), PDFName.of(pd.subtype));
    if (pd.names?.length) {
      const a = PDFArray.withContext(ctx);
      for (const n of pd.names) a.push(PDFString.of(n));
      m.set(PDFName.of('Names'), a);
    }
    if (pd.xpts?.length) {
      const a = PDFArray.withContext(ctx);
      for (const n of pd.xpts) a.push(PDFNumber.of(n));
      m.set(PDFName.of('XPTS'), a);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private dictToObject(dict: any): Record<string, unknown> {
    if (!dict?.entries) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of dict.entries()) {
      out[String(k).replace(/^\//, '')] = this.decodeAny(v);
    }
    return out;
  }

  private objectToDict(obj: Record<string, unknown>): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string') {
        // Heuristic: looks like an EPSG/WKT identifier → name; otherwise text
        if (/^[A-Z][A-Z0-9_]*$/.test(v)) m.set(PDFName.of(k), PDFName.of(v));
        else m.set(PDFName.of(k), PDFString.of(v));
      } else if (typeof v === 'number') {
        m.set(PDFName.of(k), PDFNumber.of(v));
      } else if (typeof v === 'boolean') {
        m.set(PDFName.of(k), v ? PDFBool.True : PDFBool.False);
      } else if (Array.isArray(v) && v.every((x) => typeof x === 'number')) {
        const a = PDFArray.withContext(ctx);
        for (const n of v) a.push(PDFNumber.of(n));
        m.set(PDFName.of(k), a);
      }
      // Other types (nested dicts) deliberately not round-tripped — would
      // need richer typing. Caller can pass through opaquely via passthrough
      // map when needed.
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private decodeAny(o: any): unknown {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const s = String(o);
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s.startsWith('/')) return s.slice(1);
    const m = s.match(/^\(([\s\S]*)\)$/);
    if (m) return m[1];
    return s;
  }

  private toName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private toText(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    if (typeof (o as any).value === 'function') return (o as any).value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }
}
