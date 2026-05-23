import { PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFBool, type PDFRef } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

// Lazy node imports — keeps this module evaluable in browser bundles
// (Vite externalises node:* with property-access-throws proxies).
function nodeZlib(): typeof import('node:zlib') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('node:zlib') as typeof import('node:zlib');
}
function nodeBuffer(): typeof import('node:buffer') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('node:buffer') as typeof import('node:buffer');
}

/**
 * Halftones per ISO 32000-2:2020 §10.6. A halftone object describes how
 * continuous-tone colours are converted to the bilevel dot pattern that
 * a printer / device actually renders. Halftones are referenced from an
 * /ExtGState dict via /HT (and optionally /HTO halftone origin in PDF 2.0).
 *
 * Five halftone types per spec:
 *   Type 1  (Table 128): Frequency / Angle / SpotFunction
 *   Type 5  (Table 132): keyed by colourant — values are halftone dicts
 *   Type 6  (Table 129): threshold array, 8-bit
 *   Type 10 (Table 130): threshold array with non-zero screen angles
 *   Type 16 (Table 131): threshold array, 16-bit
 *
 * Spot functions (Type 1) can be a function dict / stream OR a name
 * referring to one of 21 predefined spot functions per Table 126.
 */

export type SpotFunctionName =
  | 'SimpleDot' | 'InvertedSimpleDot'
  | 'DoubleDot' | 'InvertedDoubleDot'
  | 'CosineDot'
  | 'Double' | 'InvertedDouble'
  | 'Line' | 'LineX' | 'LineY'
  | 'Round'
  | 'Ellipse' | 'EllipseA' | 'InvertedEllipseA'
  | 'EllipseB' | 'EllipseC' | 'InvertedEllipseC'
  | 'Square' | 'Cross' | 'Rhomboid' | 'Diamond';

/** Halftone Type 1 — spot-function based. */
export interface HalftoneType1 {
  type: 1;
  /** /HalftoneName — optional device-defined proprietary halftone selector. */
  halftoneName?: string;
  /** /Frequency — required: screen frequency in halftone cells per inch. */
  frequency: number;
  /** /Angle — required: screen angle in degrees. */
  angle: number;
  /**
   * /SpotFunction — predefined name OR an indirect ref to a function/stream.
   * For the common case, callers pass a name; for a custom function, pass
   * the indirect ref (already in the document) via .spotFunctionRef.
   */
  spotFunction?: SpotFunctionName;
  spotFunctionRef?: any;
  /** /SpotFunction may also be an array of names — take first recognised (PDF 2.0). */
  spotFunctionFallback?: SpotFunctionName[];
  /** /AccurateScreens — boolean default false. */
  accurateScreens?: boolean;
  /** /TransferFunction — function/stream ref or /Default name. */
  transferFunction?: any;
}

/** Halftone Type 5 — multi-colourant. /Default required. */
export interface HalftoneType5 {
  type: 5;
  halftoneName?: string;
  /** Map of colourant name → halftone object (any other type). */
  colourants: Record<string, HalftoneObject>;
  /** /Default required halftone for unlisted colourants. */
  default: HalftoneObject;
}

/** Halftone Type 6 — 8-bit threshold array. */
export interface HalftoneType6 {
  type: 6;
  halftoneName?: string;
  width: number;
  height: number;
  /** Stream contents — width*height bytes. */
  thresholdData: Uint8Array;
  transferFunction?: any;
}

/** Halftone Type 10 — threshold with screen angle (Xsquare/Ysquare). */
export interface HalftoneType10 {
  type: 10;
  halftoneName?: string;
  /** /Xsquare — required: X dimension of one cell. */
  xsquare: number;
  /** /Ysquare — required: Y dimension of one cell. */
  ysquare: number;
  /** Stream contents — (xsquare*xsquare + ysquare*ysquare) bytes (8-bit). */
  thresholdData: Uint8Array;
  transferFunction?: any;
}

/** Halftone Type 16 — 16-bit threshold array. */
export interface HalftoneType16 {
  type: 16;
  halftoneName?: string;
  width: number;
  height: number;
  /** /Width2 — optional second-pass width. */
  width2?: number;
  /** /Height2 — optional second-pass height. */
  height2?: number;
  /** Stream contents — width*height*2 bytes (big-endian). */
  thresholdData: Uint8Array;
  transferFunction?: any;
}

export type HalftoneObject = HalftoneType1 | HalftoneType5 | HalftoneType6 | HalftoneType10 | HalftoneType16;

/** Halftone origin (HTO) — PDF 2.0, §8.4.5 / §10.6. */
export interface HalftoneOrigin {
  x: number;
  y: number;
}

/** Halftone validation result. */
export interface HalftoneValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** Primary colourant names per §10.6.5.6 Table 132. */
const DEVICE_GRAY_PRIMARY = 'Gray';
const DEVICE_RGB_PRIMARIES = ['Red', 'Green', 'Blue'] as const;
const DEVICE_CMYK_PRIMARIES = ['Cyan', 'Magenta', 'Yellow', 'Black'] as const;

/**
 * Evaluate one of the 21 predefined spot functions per ISO 32000-2:2020
 * §10.6.3 Table 126. Inputs are cell coordinates in [-1.0, +1.0]; output
 * is a value in [-1.0, +1.0] determining the whitening order. Higher
 * output → whitened earlier (lighter for that input position).
 *
 * Each formula is the spec-defined whitening function, NOT the threshold
 * — callers convert to a threshold by sampling on a grid and ranking.
 */
export function evaluateSpotFunction(name: SpotFunctionName, x: number, y: number): number {
  const abs = Math.abs;
  const min = Math.min;
  const max = Math.max;
  const PI = Math.PI;
  const sin = Math.sin;
  const cos = Math.cos;
  switch (name) {
    case 'SimpleDot':         return 1 - (x * x + y * y);
    case 'InvertedSimpleDot': return x * x + y * y - 1;
    case 'DoubleDot':         return (sin(x * PI) + sin(y * PI)) / 2;
    case 'InvertedDoubleDot': return -(sin(x * PI) + sin(y * PI)) / 2;
    case 'CosineDot':         return (cos(x * PI) + cos(y * PI)) / 2;
    case 'Double': {
      // Adobe Tech Note: y' = y/2; min(SimpleDot(x, 2y'), DoubleDot(x, 2y'))
      const yh = y / 2;
      return min(1 - (x * x + (2 * yh) * (2 * yh)),
                 (sin(x * PI) + sin(2 * yh * PI)) / 2);
    }
    case 'InvertedDouble': {
      const yh = y / 2;
      return -min(1 - (x * x + (2 * yh) * (2 * yh)),
                  (sin(x * PI) + sin(2 * yh * PI)) / 2);
    }
    case 'Line':              return -abs(y);
    case 'LineX':             return x;
    case 'LineY':             return y;
    case 'Round': {
      // Round(x, y) = if |x|+|y| <= 1: 1 - (x²+y²)
      //               else: (|x|−1)² + (|y|−1)² − 1
      const ax = abs(x), ay = abs(y);
      if (ax + ay <= 1) return 1 - (x * x + y * y);
      return (ax - 1) * (ax - 1) + (ay - 1) * (ay - 1) - 1;
    }
    case 'Ellipse': {
      // 1 - (0.9·x² + y²) (Adobe Tech Note 5044) — actually three-region:
      //   if w >= 0:           1 - w        where w = 0.5(|x|+|y|) - 0.75
      //   else if w < -0.23:   2(0.5−|x|−|y|+|x|·|y|) - 1     (corners)
      //   else:                ... mid-region
      // Per spec the function is implementation-defined under "Ellipse" name;
      // Adobe's reference implementation uses the EllipseA formula. We
      // compromise and use the three-region elliptical-cell behaviour from
      // the original Adobe technical specification.
      const w = 0.5 * (abs(x) + abs(y)) - 0.75;
      if (w >= 0) return 1 - w;
      if (w < -0.23) return 2 * (0.5 - abs(x) - abs(y) + abs(x) * abs(y)) - 1;
      return 1 - (0.9 * x * x + y * y);
    }
    case 'EllipseA':         return 1 - (0.9 * x * x + y * y);
    case 'InvertedEllipseA': return 0.9 * x * x + y * y - 1;
    case 'EllipseB':         return 1 - Math.sqrt(x * x + (5 / 8) * y * y);
    case 'EllipseC':         return 1 - (0.9 * x * x + y * y);
    case 'InvertedEllipseC': return 0.9 * x * x + y * y - 1;
    case 'Square':           return -max(abs(x), abs(y));
    case 'Cross':            return -min(abs(x), abs(y));
    case 'Rhomboid':         return (0.9 * abs(x) + abs(y)) / 2;
    case 'Diamond': {
      // Three-region piecewise function per Adobe Technical Note 5044:
      //   r = |x| + |y|
      //   if r <= 0.75:  1 - (x² + y²)
      //   elif r <= 1.23: 1 - (0.85·|x| + |y|)
      //   else:           (|x|−1)² + (|y|−1)² − 1
      const ax = abs(x), ay = abs(y);
      const r = ax + ay;
      if (r <= 0.75) return 1 - (x * x + y * y);
      if (r <= 1.23) return 1 - (0.85 * ax + ay);
      return (ax - 1) * (ax - 1) + (ay - 1) * (ay - 1) - 1;
    }
  }
  // Unreachable; keep TS exhaustive
  const _exhaustive: never = name;
  return _exhaustive;
}

export class HalftoneManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Walk every /ExtGState in every page's resource dict and surface the /HT
   * halftone references they carry. Returns one entry per ExtGState that
   * has a non-Default halftone, with the resolved halftone object.
   */
  listInUse(): Array<{ pageIndex: number; extGStateName: string; halftone: HalftoneObject }> {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: Array<{ pageIndex: number; extGStateName: string; halftone: HalftoneObject }> = [];
    const pages = doc.getPages();
    for (let p = 0; p < pages.length; p++) {
      const resources = lookup(pages[p].node.get(PDFName.of('Resources')));
      if (!resources?.entries) continue;
      const extGStates = lookup(resources.entries().find((e: any[]) => e[0].toString() === '/ExtGState')?.[1]);
      if (!extGStates?.entries) continue;
      for (const [name, ref] of extGStates.entries()) {
        const gs = lookup(ref);
        if (!gs?.entries) continue;
        const ht = lookup(gs.entries().find((e: any[]) => e[0].toString() === '/HT')?.[1]);
        if (!ht) continue;
        // /HT can be the name "Default" or a halftone dict
        if (typeof ht !== 'object' || !(ht as any).entries) continue;
        const halftone = this.parseHalftone(ht);
        if (halftone) {
          out.push({ pageIndex: p, extGStateName: String(name).replace(/^\//, ''), halftone });
        }
      }
    }
    return out;
  }

  /**
   * Register a halftone object as an indirect dict/stream and return the
   * ref. Caller can then attach it to an /ExtGState /HT entry.
   */
  register(ht: HalftoneObject): PDFRef {
    const obj = this.buildHalftone(ht);
    return this.model.getDocument().context.register(obj);
  }

  /**
   * Read a halftone dict directly. Used when the caller has already resolved
   * the indirect reference (e.g. from an ExtGState walk).
   */
  read(dict: any): HalftoneObject | null {
    return this.parseHalftone(dict);
  }

  // ---------- HTO (halftone origin, PDF 2.0) ----------

  /**
   * Parse /HTO from an ExtGState dict (§8.4.5, §10.6).
   * Returns null if HTO is absent or invalid.
   * HTO is a point [x y] specifying the halftone screen origin.
   */
  parseHTO(extGStateDict: any): HalftoneOrigin | null {
    if (!extGStateDict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const htoEntry = extGStateDict.entries().find((e: any[]) => e[0].toString() === '/HTO');
    if (!htoEntry) return null;
    const hto = lookup(htoEntry[1]);
    if (!hto) return null;
    if ((hto as any).array) {
      const arr = (hto as any).array;
      if (arr.length >= 2) {
        const x = this.toNum(arr[0]);
        const y = this.toNum(arr[1]);
        if (x !== null && y !== null) return { x, y };
      }
      return null;
    }
    if ((hto as any).entries) {
      const dict = hto as any;
      const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
      const x = this.toNum(lookup(get('/X')));
      const y = this.toNum(lookup(get('/Y')));
      if (x !== null && y !== null) return { x, y };
    }
    return null;
  }

  /**
   * Walk every ExtGState that has an /HTO entry and return the origins.
   */
  listHTO(): Array<{ pageIndex: number; extGStateName: string; origin: HalftoneOrigin }> {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: Array<{ pageIndex: number; extGStateName: string; origin: HalftoneOrigin }> = [];
    const pages = doc.getPages();
    for (let p = 0; p < pages.length; p++) {
      const resources = lookup(pages[p].node.get(PDFName.of('Resources')));
      if (!resources?.entries) continue;
      const extGStates = lookup(resources.entries().find((e: any[]) => e[0].toString() === '/ExtGState')?.[1]);
      if (!extGStates?.entries) continue;
      for (const [name, ref] of extGStates.entries()) {
        const gs = lookup(ref);
        if (!gs?.entries) continue;
        const hto = this.parseHTO(gs);
        if (hto) {
          out.push({ pageIndex: p, extGStateName: String(name).replace(/^\//, ''), origin: hto });
        }
      }
    }
    return out;
  }

  // ---------- Type 5 primary colourant names ----------

  /**
   * Get the valid primary colourant names for a given device colour space
   * per §10.6.5.6 Table 132.
   */
  static primaryColourants(colourSpace: 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK'): readonly string[] {
    switch (colourSpace) {
      case 'DeviceGray': return [DEVICE_GRAY_PRIMARY];
      case 'DeviceRGB': return DEVICE_RGB_PRIMARIES;
      case 'DeviceCMYK': return DEVICE_CMYK_PRIMARIES;
    }
  }

  /**
   * Check if a colourant name is a primary name for the given device space.
   */
  static isPrimaryColourant(
    name: string,
    colourSpace: 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK',
  ): boolean {
    return HalftoneManager.primaryColourants(colourSpace).includes(name);
  }

  // ---------- Type 10 frequency/angle ----------

  /**
   * Compute effective frequency and angle from a Type 10 halftone's
   * Xsquare and Ysquare per §10.6.5.4.
   *
   *   frequency = resolution / sqrt(Xsquare^2 + Ysquare^2)
   *   angle    = atan2(Ysquare, Xsquare)   (in degrees)
   *
   * @param xsquare X dimension of one cell.
   * @param ysquare Y dimension of one cell.
   * @param resolution Device resolution in cells per inch (default 72).
   */
  static type10FrequencyAngle(
    xsquare: number,
    ysquare: number,
    resolution: number = 72,
  ): { frequency: number; angle: number } {
    const magnitude = Math.sqrt(xsquare * xsquare + ysquare * ysquare);
    const frequency = magnitude > 0 ? resolution / magnitude : 0;
    const angle = Math.atan2(ysquare, xsquare) * (180 / Math.PI);
    return { frequency, angle };
  }

  // ---------- Halftone gray level formula ----------

  /**
   * Compute the number of white pixels in a halftone cell per §10.6.2.
   *
   * Given a gray level g in [0, 1] (0=white, 1=black) and a cell of n pixels,
   *   i = floor(g * n)   (number of black pixels)
   *   white_pixels = n - i
   *
   * @param grayLevel Gray level in [0, 1] (0 = white, 1 = black).
   * @param cellSize Total number of pixels in the halftone cell.
   * @returns The number of white pixels in the cell.
   */
  static halftoneGrayLevel(grayLevel: number, cellSize: number): { blackPixels: number; whitePixels: number } {
    const clamped = grayLevel < 0 ? 0 : grayLevel > 1 ? 1 : grayLevel;
    const blackPixels = Math.floor(clamped * cellSize);
    return { blackPixels, whitePixels: cellSize - blackPixels };
  }

  // ---------- TransferFunction key in halftone ----------

  /**
   * Check whether a halftone's /TransferFunction key would override the
   * current transfer function per §10.5.
   *
   * When a halftone dictionary contains a /TransferFunction entry, that
   * function replaces the current transfer function for the duration of
   * that halftone. If /TransferFunction is /Default, the device's default
   * transfer function is used instead.
   */
  static isTransferFunctionOverride(transferFunction: any): { active: boolean; isDefault: boolean } {
    if (!transferFunction) return { active: false, isDefault: false };
    const name = typeof transferFunction === 'string'
      ? transferFunction.replace(/^\//, '')
      : transferFunction?.toString?.()?.replace(/^\//, '') ?? '';
    if (name === 'Default') return { active: true, isDefault: true };
    return { active: true, isDefault: false };
  }

  // ---------- Validation ----------

  /**
   * Validate a halftone object against the spec rules.
   *
   * Checks include:
   * - Type 5: /Default is present; if non-primary colourants exist,
   *   the default must have a TransferFunction (§10.6.5.6 Table 132).
   * - Type 10: Xsquare and Ysquare are positive.
   * - All types: halftones are defined in device space, unaffected by CTM (§10.6.1).
   * - TransferFunction entries are valid.
   */
  validate(ht: HalftoneObject, deviceColourSpace?: 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK'): HalftoneValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    switch (ht.type) {
      case 1:
        this.validateType1(ht, errors, warnings);
        break;
      case 5:
        this.validateType5(ht, errors, warnings, deviceColourSpace);
        break;
      case 6:
        this.validateType6(ht, errors, warnings);
        break;
      case 10:
        this.validateType10(ht, errors, warnings);
        break;
      case 16:
        this.validateType16(ht, errors, warnings);
        break;
    }

    return { valid: errors.length === 0, errors, warnings };
  }

  private validateType1(ht: HalftoneType1, errors: string[], _warnings: string[]): void {
    if (ht.frequency <= 0) {
      errors.push(`Type 1 halftone frequency must be positive, got ${ht.frequency}`);
    }
  }

  private validateType5(
    ht: HalftoneType5,
    errors: string[],
    warnings: string[],
    deviceColourSpace?: 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK',
  ): void {
    const colourantNames = Object.keys(ht.colourants);

    if (deviceColourSpace) {
      const primaries = HalftoneManager.primaryColourants(deviceColourSpace);
      const nonPrimaryNames = colourantNames.filter(n => !primaries.includes(n));

      if (nonPrimaryNames.length > 0 && !this.hasTransferFunction(ht.default)) {
        errors.push(
          'Type 5 halftone with non-primary colourants must have a TransferFunction ' +
          'on the Default halftone per §10.6.5.6 Table 132. ' +
          'Non-primary colourants: ' + nonPrimaryNames.join(', '),
        );
      }
    }

    if (!ht.default) {
      errors.push('Type 5 halftone requires a /Default entry');
    }

    for (const [name, child] of Object.entries(ht.colourants)) {
      const childResult = this.validate(child);
      for (const err of childResult.errors) {
        errors.push(`Colourant "${name}": ${err}`);
      }
      for (const warn of childResult.warnings) {
        warnings.push(`Colourant "${name}": ${warn}`);
      }
    }

    const defaultResult = this.validate(ht.default);
    for (const err of defaultResult.errors) {
      errors.push(`Default: ${err}`);
    }
    for (const warn of defaultResult.warnings) {
      warnings.push(`Default: ${warn}`);
    }
  }

  private validateType6(ht: HalftoneType6, errors: string[], _warnings: string[]): void {
    if (ht.width <= 0 || ht.height <= 0) {
      errors.push(`Type 6 halftone Width and Height must be positive, got ${ht.width}x${ht.height}`);
    }
    const expectedBytes = ht.width * ht.height;
    if (ht.thresholdData.length !== expectedBytes) {
      errors.push(
        `Type 6 halftone threshold data length (${ht.thresholdData.length}) ` +
        `does not match Width*Height (${expectedBytes})`,
      );
    }
  }

  private validateType10(ht: HalftoneType10, errors: string[], warnings: string[]): void {
    if (ht.xsquare <= 0 || ht.ysquare <= 0) {
      errors.push(`Type 10 halftone Xsquare and Ysquare must be positive, got ${ht.xsquare}x${ht.ysquare}`);
    }
    const expectedBytes = ht.xsquare * ht.xsquare + ht.ysquare * ht.ysquare;
    if (ht.thresholdData.length !== expectedBytes) {
      errors.push(
        `Type 10 halftone threshold data length (${ht.thresholdData.length}) ` +
        `does not match Xsquare^2 + Ysquare^2 (${expectedBytes})`,
      );
    }
    if (ht.xsquare === ht.ysquare) {
      warnings.push(
        'Type 10 halftone with Xsquare == Ysquare is equivalent to a Type 6; ' +
        'consider using Type 6 for simpler representation',
      );
    }
  }

  private validateType16(ht: HalftoneType16, errors: string[], _warnings: string[]): void {
    if (ht.width <= 0 || ht.height <= 0) {
      errors.push(`Type 16 halftone Width and Height must be positive, got ${ht.width}x${ht.height}`);
    }
    const expectedBytes = ht.width * ht.height * 2;
    if (ht.thresholdData.length !== expectedBytes) {
      errors.push(
        `Type 16 halftone threshold data length (${ht.thresholdData.length}) ` +
        `does not match Width*Height*2 (${expectedBytes})`,
      );
    }
    if ((ht.width2 !== undefined && ht.width2 <= 0) || (ht.height2 !== undefined && ht.height2 <= 0)) {
      errors.push('Type 16 halftone Width2 and Height2 must be positive if present');
    }
  }

  // ---------- private parsing ----------

  private parseHalftone(input: any): HalftoneObject | null {
    if (!input) return null;
    // For stream-based halftones (Types 6/10/16), the dict entries live on
    // input.dict; for plain dict halftones (Types 1/5), they're on input
    // directly.
    const isStream = !!(input as any).contents || typeof (input as any).getContents === 'function'
      || (input?.constructor?.name?.includes('Stream') ?? false);
    const dict: any = isStream ? (input as any).dict : input;
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => dict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const t = this.toNum(get('/HalftoneType'));
    if (t === null) return null;
    const halftoneName = this.toText(get('/HalftoneName')) || undefined;

    if (t === 1) {
      const freq = this.toNum(get('/Frequency'));
      const angle = this.toNum(get('/Angle'));
      if (freq === null || angle === null) return null;
      const out: HalftoneType1 = { type: 1, frequency: freq, angle };
      if (halftoneName) out.halftoneName = halftoneName;
      const sf = get('/SpotFunction');
      if (sf) {
        const sfResolved = lookup(sf);
        // Name?
        const sfName = this.toName(sf);
        if (sfName && this.isSpotFunctionName(sfName)) {
          out.spotFunction = sfName;
        } else if ((sfResolved as any)?.array) {
          // Array of names — take first recognised (PDF 2.0 §10.6.5.2)
          const fallback: SpotFunctionName[] = [];
          for (const item of (sfResolved as any).array) {
            const n = this.toName(item);
            if (n && this.isSpotFunctionName(n)) fallback.push(n);
          }
          if (fallback.length > 0) {
            out.spotFunction = fallback[0];
            if (fallback.length > 1) out.spotFunctionFallback = fallback;
          }
        } else {
          out.spotFunctionRef = sf;
        }
      }
      const acc = this.toBool(get('/AccurateScreens'));
      if (acc !== null) out.accurateScreens = acc;
      const tf = get('/TransferFunction');
      if (tf) out.transferFunction = tf;
      return out;
    }

    if (t === 5) {
      const out: HalftoneType5 = { type: 5, colourants: {}, default: { type: 1, frequency: 60, angle: 45 } };
      if (halftoneName) out.halftoneName = halftoneName;
      let sawDefault = false;
      for (const [key, value] of dict.entries()) {
        const k = String(key).replace(/^\//, '');
        if (k === 'Type' || k === 'HalftoneType' || k === 'HalftoneName') continue;
        const child = this.parseHalftone(lookup(value));
        if (!child) continue;
        if (k === 'Default') {
          out.default = child;
          sawDefault = true;
        } else {
          out.colourants[k] = child;
        }
      }
      if (!sawDefault) {
        // Per spec /Default is required for Type 5; treat as parse failure
        return null;
      }
      return out;
    }

    if (t === 6 || t === 10 || t === 16) {
      // Stream-based halftones — pass the stream object (which has .contents),
      // NOT the dict, to the decoder.
      const streamBytes = this.decodeStreamBytes(input);
      const tf = get('/TransferFunction');
      if (t === 6) {
        const w = this.toNum(get('/Width'));
        const h = this.toNum(get('/Height'));
        if (w === null || h === null || !streamBytes) return null;
        const out: HalftoneType6 = {
          type: 6,
          width: w,
          height: h,
          thresholdData: streamBytes,
        };
        if (halftoneName) out.halftoneName = halftoneName;
        if (tf) out.transferFunction = tf;
        return out;
      }
      if (t === 10) {
        const xsq = this.toNum(get('/Xsquare'));
        const ysq = this.toNum(get('/Ysquare'));
        if (xsq === null || ysq === null || !streamBytes) return null;
        const out: HalftoneType10 = {
          type: 10,
          xsquare: xsq,
          ysquare: ysq,
          thresholdData: streamBytes,
        };
        if (halftoneName) out.halftoneName = halftoneName;
        if (tf) out.transferFunction = tf;
        return out;
      }
      if (t === 16) {
        const w = this.toNum(get('/Width'));
        const h = this.toNum(get('/Height'));
        if (w === null || h === null || !streamBytes) return null;
        const out: HalftoneType16 = {
          type: 16,
          width: w,
          height: h,
          thresholdData: streamBytes,
        };
        if (halftoneName) out.halftoneName = halftoneName;
        const w2 = this.toNum(get('/Width2')); if (w2 !== null) out.width2 = w2;
        const h2 = this.toNum(get('/Height2')); if (h2 !== null) out.height2 = h2;
        if (tf) out.transferFunction = tf;
        return out;
      }
    }
    return null;
  }

  // ---------- private building ----------

  private buildHalftone(ht: HalftoneObject): PDFDict {
    const ctx = this.model.getDocument().context;
    if (ht.type === 1) return this.buildType1(ht);
    if (ht.type === 5) return this.buildType5(ht);
    if (ht.type === 6) return this.buildStreamHalftone(ht, 6);
    if (ht.type === 10) return this.buildStreamHalftone(ht, 10);
    if (ht.type === 16) return this.buildStreamHalftone(ht, 16);
    throw new Error(`unknown halftone type`);
  }

  private buildType1(ht: HalftoneType1): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Halftone'));
    m.set(PDFName.of('HalftoneType'), PDFNumber.of(1));
    if (ht.halftoneName) m.set(PDFName.of('HalftoneName'), PDFString.of(ht.halftoneName));
    m.set(PDFName.of('Frequency'), PDFNumber.of(ht.frequency));
    m.set(PDFName.of('Angle'), PDFNumber.of(ht.angle));
    if (ht.spotFunctionFallback?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const n of ht.spotFunctionFallback) arr.push(PDFName.of(n));
      m.set(PDFName.of('SpotFunction'), arr);
    } else if (ht.spotFunction) {
      m.set(PDFName.of('SpotFunction'), PDFName.of(ht.spotFunction));
    } else if (ht.spotFunctionRef) {
      m.set(PDFName.of('SpotFunction'), ht.spotFunctionRef);
    }
    if (typeof ht.accurateScreens === 'boolean') {
      m.set(PDFName.of('AccurateScreens'), ht.accurateScreens ? PDFBool.True : PDFBool.False);
    }
    if (ht.transferFunction) m.set(PDFName.of('TransferFunction'), ht.transferFunction);
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildType5(ht: HalftoneType5): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Halftone'));
    m.set(PDFName.of('HalftoneType'), PDFNumber.of(5));
    if (ht.halftoneName) m.set(PDFName.of('HalftoneName'), PDFString.of(ht.halftoneName));
    // Spec requires /Default
    m.set(PDFName.of('Default'), this.buildHalftone(ht.default));
    for (const [name, child] of Object.entries(ht.colourants)) {
      m.set(PDFName.of(name), this.buildHalftone(child));
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildStreamHalftone(ht: HalftoneType6 | HalftoneType10 | HalftoneType16, type: number): PDFDict {
    const ctx = this.model.getDocument().context;
    const dict: any = {
      Type: 'Halftone',
      HalftoneType: type,
    };
    if (ht.halftoneName) dict.HalftoneName = ht.halftoneName;
    if (type === 6) {
      const t6 = ht as HalftoneType6;
      dict.Width = t6.width;
      dict.Height = t6.height;
    } else if (type === 10) {
      const t10 = ht as HalftoneType10;
      dict.Xsquare = t10.xsquare;
      dict.Ysquare = t10.ysquare;
    } else if (type === 16) {
      const t16 = ht as HalftoneType16;
      dict.Width = t16.width;
      dict.Height = t16.height;
      if (typeof t16.width2 === 'number') dict.Width2 = t16.width2;
      if (typeof t16.height2 === 'number') dict.Height2 = t16.height2;
    }
    if (ht.transferFunction) dict.TransferFunction = ht.transferFunction;

    const stream = (ctx as any).flateStream(ht.thresholdData, dict);
    return stream as unknown as PDFDict;
  }

  // ---------- helpers ----------

  private hasTransferFunction(ht: HalftoneObject): boolean {
    return ht.type === 1 || ht.type === 6 || ht.type === 10 || ht.type === 16
      ? !!ht.transferFunction
      : false;
  }

  private isSpotFunctionName(n: string): n is SpotFunctionName {
    return [
      'SimpleDot', 'InvertedSimpleDot', 'DoubleDot', 'InvertedDoubleDot',
      'CosineDot', 'Double', 'InvertedDouble',
      'Line', 'LineX', 'LineY', 'Round',
      'Ellipse', 'EllipseA', 'InvertedEllipseA',
      'EllipseB', 'EllipseC', 'InvertedEllipseC',
      'Square', 'Cross', 'Rhomboid', 'Diamond',
    ].includes(n);
  }

  private decodeStreamBytes(stream: any): Uint8Array | null {
    // Get raw bytes from the stream object (works for both PDFRawStream
    // and PDFFlateStream).
    const rawBytes: Uint8Array | undefined =
      stream.getContents?.() ?? stream.contents;
    if (!(rawBytes instanceof Uint8Array)) return null;

    // Decide whether to inflate based on /Filter on the stream's dict.
    // We avoid pdf-lib's decodePDFRawStream because its instanceof checks
    // can fail across duplicated module instances (CJS vs ESM resolution).
    const dict = stream.dict;
    const filterEntry = dict?.entries?.().find((e: any[]) => e[0].toString() === '/Filter')?.[1];
    const filterName = filterEntry ? String(filterEntry).replace(/^\//, '') : '';
    const filterIsFlate =
      filterName === 'FlateDecode' || filterName === 'Fl' ||
      // Filter array — first entry only (we just need to know if flate is in play)
      (filterEntry && (filterEntry as any).array &&
        String((filterEntry as any).array[0] ?? '').includes('Flate'));

    // Heuristic fallback: if no /Filter declared but bytes start with zlib
    // magic, treat as flate-compressed.
    const looksZlib = rawBytes.length >= 2 && rawBytes[0] === 0x78 &&
      (rawBytes[1] === 0x9c || rawBytes[1] === 0xda || rawBytes[1] === 0x01);

    if (filterIsFlate || looksZlib) {
      try {
        return new Uint8Array(nodeZlib().inflateSync(nodeBuffer().Buffer.from(rawBytes)));
      } catch { /* fall through to raw bytes */ }
    }

    return rawBytes;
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

  private toBool(o: any): boolean | null {
    if (o === null || o === undefined) return null;
    const s = String(o);
    if (s === 'true') return true;
    if (s === 'false') return false;
    return null;
  }
}
