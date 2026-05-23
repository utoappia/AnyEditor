/**
 * XFA measurement parsing and conversion per §2.2.
 *
 * XFA uses measurement values on nearly every layout property:
 * dimensions (w, h), position (x, y), margins, padding, borders,
 * font sizes, paragraph spacing, etc.
 *
 * Syntax: `[+|-]number[unit]`
 * Default unit when omitted: inches (per §2.2.2).
 *
 * Absolute units (§2.2.3):
 *   - in  — inches          (1 in  = 72 pt)
 *   - pt  — points          (base unit)
 *   - cm  — centimetres     (1 cm  = 28.346457 pt)
 *   - mm  — millimetres     (1 mm  = 2.834646 pt)
 *   - px  — pixels          (1 px  = 0.75 pt)
 *
 * Relative units (§2.2.4, XFA 2.8+):
 *   - em  — em width of current font (resolved against parent font size)
 *
 * Angles (§2.2.5): degrees, counter-clockwise from +X axis.
 */

import type { XfaMeasurement, XfaMeasurementUnit } from './xfa-types';

// ---- Conversion table (to points) ----

const UNIT_TO_PT: Record<string, number> = {
  in: 72,
  pt: 1,
  cm: 72 / 2.54,
  mm: 72 / 25.4,
  px: 0.75,
  em: 12, // default; overridden by emSize parameter
};

/** Measurement unit aliases accepted in attribute values. */
const UNIT_ALIASES: Record<string, XfaMeasurementUnit> = {
  'in': 'in', 'inch': 'in', 'inches': 'in',
  'pt': 'pt', 'point': 'pt', 'points': 'pt',
  'cm': 'cm', 'centimeter': 'cm', 'centimetres': 'cm',
  'mm': 'mm', 'millimeter': 'mm', 'millimetres': 'mm',
  'px': 'px', 'pixel': 'px', 'pixels': 'px',
  'em': 'em',
};

// ---- Parser ----

const MEASUREMENT_RE = /^([+-]?\d*\.?\d+)\s*([a-zA-Z]*)$/;

/**
 * Parse an XFA measurement string.
 *
 * Examples:
 *   `parseMeasurement("1.5in")` → { value: 1.5, unit: 'in', pt: 108 }
 *   `parseMeasurement("12pt")`  → { value: 12,  unit: 'pt', pt: 12 }
 *   `parseMeasurement("3")`     → { value: 3,   unit: 'in', pt: 216 }
 *   `parseMeasurement(null)`    → null
 */
export function parseMeasurement(s: string | null | undefined): XfaMeasurement | null {
  if (s == null || s === '') return null;
  const m = MEASUREMENT_RE.exec(s.trim());
  if (!m) return null;
  const value = parseFloat(m[1]);
  if (!isFinite(value)) return null;
  const rawUnit = m[2].toLowerCase();
  const unit = rawUnit ? (UNIT_ALIASES[rawUnit] ?? 'in') : 'in';
  const pt = value * (UNIT_TO_PT[unit] ?? 72);
  return { value, unit, pt };
}

/**
 * Convert a measurement to points, resolving `em` against a parent
 * font size.  All other units use fixed conversion.
 */
export function measurementToPoints(m: XfaMeasurement, emSize?: number): number {
  if (m.unit === 'em') {
    const emPt = (emSize ?? 12);
    return m.value * emPt;
  }
  return m.pt;
}

/**
 * Format a point value into an XFA measurement string.
 */
export function formatMeasurement(pt: number, unit: XfaMeasurementUnit): string {
  const divisor = UNIT_TO_PT[unit] ?? 1;
  const value = pt / divisor;
  // Drop trailing zeros but keep at least one decimal for clean output.
  const formatted = value === Math.floor(value) ? String(Math.round(value)) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return `${formatted}${unit}`;
}

/**
 * Parse an angle value (degrees). Returns the numeric degree value.
 */
export function parseAngle(s: string | null | undefined): number | null {
  if (s == null || s === '') return null;
  const n = parseFloat(s.trim());
  return isFinite(n) ? n : null;
}

/**
 * Parse a raw numeric attribute (no unit). Returns NaN for non-numeric values.
 */
export function parseNumeric(s: string | null | undefined): number {
  if (s == null || s === '') return NaN;
  return parseFloat(s.trim());
}

/**
 * Parse a boolean attribute (XFA uses `1`/`0` or `true`/`false`).
 */
export function parseBoolean(s: string | null | undefined): boolean {
  if (s == null || s === '') return false;
  const v = s.trim().toLowerCase();
  return v === '1' || v === 'true';
}

/**
 * Clamp a measurement value between min and max (in points).
 */
export function clampMeasurement(m: XfaMeasurement, minPt?: number, maxPt?: number): XfaMeasurement {
  let pt = m.pt;
  if (minPt !== undefined && pt < minPt) pt = minPt;
  if (maxPt !== undefined && pt > maxPt) pt = maxPt;
  if (pt === m.pt) return m;
  return { value: pt / (UNIT_TO_PT[m.unit] ?? 1), unit: m.unit, pt };
}
