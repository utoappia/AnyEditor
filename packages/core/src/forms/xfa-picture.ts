/**
 * XFA picture-clause formatting per Adobe XFA 3.3 §26 ("Picture Clause
 * Specification"). Implements the *output formatting* direction: a
 * canonical raw value (per §24 "Canonical Format Reference") is rendered
 * to a localized display string under the direction of a picture clause.
 *
 * Picture-clause shapes supported
 *   1. Simple symbols: e.g. `DD.MM.YYYY`, `9,999.99`, `99-99-9999`
 *   2. Predefined: `date.short{}`, `date.long{}`, `time.med{}`,
 *      `num.integer{}`, `num.currency{}`, `num.percent{}`
 *   3. Locale-prefixed: `(de_DE){DD.MM.YYYY}`
 *   4. Compound: `date{DD.MM.YYYY}time{HH:MM}` (concatenated)
 *   5. Alternate (negative|zero): `9,999.99|(9,999.99)|0` — first match wins
 *
 * Canonical inputs we expect (from datasets)
 *   - Dates: `YYYY-MM-DD` or `YYYYMMDD` (ISO 8601 calendar date)
 *   - Times: `HH:MM:SS` (24-hour, optional fractional seconds)
 *   - DateTimes: `YYYY-MM-DDTHH:MM:SS`
 *   - Numbers: locale-neutral decimal, e.g. `1234.5`
 *   - Text: opaque
 *
 * Why a hand-rolled implementation
 *   The full picture grammar is enormous (chapter 26 spans ~150 pages).
 *   We implement the subset that real LiveCycle / Designer-emitted forms
 *   actually use, which is the de-facto common subset. Complex Asian
 *   ideograph picture forms, alternate picture parsing, and FormCalc
 *   integration are out of scope.
 */

import type { LocaleData } from './xfa-locale';
import { DEFAULT_LOCALE } from './xfa-locale';

export type PictureCategory = 'date' | 'time' | 'datetime' | 'num' | 'text';

export interface PictureContext {
  /** Field's declared category — informs which picture form to apply. */
  category: PictureCategory;
  /** Locale for symbol resolution + month/day names. */
  locale?: LocaleData;
  /** Per-locale data table for resolving locale prefixes inside the picture. */
  localeMap?: Map<string, LocaleData>;
}

/**
 * Format a raw value with a picture clause. Returns the original value
 * unchanged when picture is empty / a no-op or the value can't be parsed
 * in the expected canonical form.
 */
export function formatPicture(
  rawValue: string | null | undefined,
  picture: string | null | undefined,
  ctx: PictureContext,
): string {
  if (rawValue == null) return '';
  const v = rawValue.trim();
  if (!v) return '';
  if (!picture) return v;
  const trimmedPic = picture.trim();
  if (!trimmedPic) return v;
  const locale = ctx.locale ?? DEFAULT_LOCALE;

  // Alternate form `pic|pic|pic` (positive | negative | zero).
  // For text/date this is rarely meaningful — only num benefits — so we
  // pick the right alternate only inside formatNumeric.
  const localeMap = ctx.localeMap ?? new Map();

  // Resolve locale-prefixed picture: `(de_DE){DD.MM.YYYY}` → unwrap.
  const localeWrap = /^\(([^)]+)\)\{(.*)\}$/.exec(trimmedPic);
  if (localeWrap) {
    const sub = resolveLocale(localeMap, localeWrap[1], locale);
    return formatPicture(v, localeWrap[2], { ...ctx, locale: sub });
  }

  // Predefined `category.subcategory{}` form, e.g. `date.short{}`.
  const predef = /^(date|time|datetime|num|text)\.([A-Za-z]+)\{\}$/.exec(trimmedPic);
  if (predef) {
    const cat = predef[1] as PictureCategory;
    const sub = predef[2];
    const resolved = resolvePredefined(cat, sub, locale);
    if (resolved) return formatPicture(v, resolved, { ...ctx, category: cat });
  }

  // Compound: `date{...}time{...}`. Apply each sub-clause to the same value.
  const compound = /^(?:(date|time|datetime|num|text)(?:\(([^)]*)\))?\{([^}]*)\})+$/.exec(trimmedPic);
  if (compound) {
    let out = '';
    const re = /(date|time|datetime|num|text)(?:\(([^)]*)\))?\{([^}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(trimmedPic))) {
      const cat = m[1] as PictureCategory;
      const localeName = m[2];
      const sub = m[3];
      const subLocale = localeName ? resolveLocale(localeMap, localeName, locale) : locale;
      out += formatPicture(v, sub, { ...ctx, category: cat, locale: subLocale });
    }
    return out;
  }

  // Plain symbol picture. Dispatch by category.
  switch (ctx.category) {
    case 'date':     return formatDate(v, trimmedPic, locale);
    case 'time':     return formatTime(v, trimmedPic, locale);
    case 'datetime': return formatDateTime(v, trimmedPic, locale);
    case 'num':      return formatNumeric(v, trimmedPic, locale);
    case 'text':     return formatText(v, trimmedPic);
    default:         return v;
  }
}

/**
 * Predefined picture lookup: returns the locale's pattern for a name like
 * date.short, time.med, num.currency. When the locale doesn't carry the
 * pattern, falls back to the en_US default.
 */
function resolvePredefined(cat: PictureCategory, sub: string, locale: LocaleData): string | null {
  const fallback = (m: Record<string, string | undefined>, k: string): string | undefined =>
    m[k] ?? DEFAULT_LOCALE.datePatterns[k as keyof typeof DEFAULT_LOCALE.datePatterns];
  if (cat === 'date') {
    const map = locale.datePatterns as Record<string, string | undefined>;
    return fallback(map, sub) ?? null;
  }
  if (cat === 'time') {
    const map = locale.timePatterns as Record<string, string | undefined>;
    return map[sub] ?? DEFAULT_LOCALE.timePatterns[sub as keyof typeof DEFAULT_LOCALE.timePatterns] ?? null;
  }
  if (cat === 'datetime') {
    // Per §26: datetime is composed from date + time predefined patterns.
    const datePart = (locale.datePatterns as Record<string, string | undefined>)[sub]
      ?? DEFAULT_LOCALE.datePatterns[sub as keyof typeof DEFAULT_LOCALE.datePatterns];
    const timePart = (locale.timePatterns as Record<string, string | undefined>)[sub]
      ?? DEFAULT_LOCALE.timePatterns[sub as keyof typeof DEFAULT_LOCALE.timePatterns];
    if (datePart && timePart) return `date{${datePart}}time{${timePart}}`;
    return null;
  }
  if (cat === 'num') {
    const map = locale.numberPatterns as Record<string, string | undefined>;
    return map[sub] ?? DEFAULT_LOCALE.numberPatterns[sub as keyof typeof DEFAULT_LOCALE.numberPatterns] ?? null;
  }
  return null;
}

function resolveLocale(
  map: Map<string, LocaleData>,
  name: string,
  fallback: LocaleData,
): LocaleData {
  return map.get(name) ?? fallback;
}

// =====================================================================
// Date / time formatting
// =====================================================================

interface DateParts {
  year: number; month: number; day: number;
  hour: number; minute: number; second: number;
}

/** Parse `YYYY-MM-DD`, `YYYYMMDD`, or `YYYY-MM-DDTHH:MM:SS` into a DateParts. */
function parseCanonicalDateTime(v: string): DateParts | null {
  const isoFull = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
  if (isoFull) {
    return {
      year: parseInt(isoFull[1], 10),
      month: parseInt(isoFull[2], 10),
      day: parseInt(isoFull[3], 10),
      hour: parseInt(isoFull[4] ?? '0', 10),
      minute: parseInt(isoFull[5] ?? '0', 10),
      second: parseInt(isoFull[6] ?? '0', 10),
    };
  }
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (compact) {
    return {
      year: parseInt(compact[1], 10),
      month: parseInt(compact[2], 10),
      day: parseInt(compact[3], 10),
      hour: 0, minute: 0, second: 0,
    };
  }
  // Bare time `HH:MM:SS`.
  const timeOnly = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  if (timeOnly) {
    return {
      year: 1970, month: 1, day: 1,
      hour: parseInt(timeOnly[1], 10),
      minute: parseInt(timeOnly[2], 10),
      second: parseInt(timeOnly[3] ?? '0', 10),
    };
  }
  return null;
}

/**
 * Tokenise a picture clause into runs of repeated symbols and literal
 * characters. Single-quoted strings become a literal; symbol runs of
 * variable length encode the spec's `D`, `DD`, `MMMM`, `YYYY`, etc.
 */
function tokenizePicture(picture: string): Array<{ kind: 'sym' | 'lit'; value: string }> {
  const out: Array<{ kind: 'sym' | 'lit'; value: string }> = [];
  let i = 0;
  while (i < picture.length) {
    const c = picture[i];
    // Quoted literal: '...' (two single quotes embed one quote)
    if (c === "'") {
      let s = '';
      i++;
      while (i < picture.length) {
        if (picture[i] === "'" && picture[i + 1] === "'") { s += "'"; i += 2; continue; }
        if (picture[i] === "'") { i++; break; }
        s += picture[i]; i++;
      }
      out.push({ kind: 'lit', value: s });
      continue;
    }
    // Backslash escape
    if (c === '\\' && i + 1 < picture.length) {
      out.push({ kind: 'lit', value: picture[i + 1] });
      i += 2;
      continue;
    }
    // Symbol run — accumulate the same letter.
    if (/[A-Za-z]/.test(c)) {
      let s = c;
      while (i + 1 < picture.length && picture[i + 1] === c) { s += picture[++i]; }
      out.push({ kind: 'sym', value: s });
      i++;
      continue;
    }
    // `9` is a text-picture mask digit symbol — accumulate as a run
    // so formatText can substitute input characters.
    if (c === '9') {
      let s = c;
      while (i + 1 < picture.length && picture[i + 1] === c) { s += picture[++i]; }
      out.push({ kind: 'sym', value: s });
      i++;
      continue;
    }
    // Standalone symbol (numeric sign / separator) — literal pass-through.
    if ('zZsS,.+-$%‰?*'.includes(c)) {
      out.push({ kind: 'lit', value: c });
      i++;
      continue;
    }
    // Anything else (separator) is a literal.
    out.push({ kind: 'lit', value: c });
    i++;
  }
  return out;
}

function pad(n: number, width: number): string {
  const s = String(n);
  return s.length >= width ? s : '0'.repeat(width - s.length) + s;
}

function dayOfWeek(year: number, month: number, day: number): number {
  // Zeller-friendly direct: use JS Date in UTC to avoid TZ surprises.
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCDay(); // 0 = Sunday
}

function formatDate(value: string, picture: string, locale: LocaleData): string {
  const parts = parseCanonicalDateTime(value);
  if (!parts) return value;
  return renderDateTokens(parts, picture, locale, 'date');
}

function formatTime(value: string, picture: string, locale: LocaleData): string {
  const parts = parseCanonicalDateTime(value);
  if (!parts) return value;
  return renderDateTokens(parts, picture, locale, 'time');
}

function formatDateTime(value: string, picture: string, locale: LocaleData): string {
  const parts = parseCanonicalDateTime(value);
  if (!parts) return value;
  return renderDateTokens(parts, picture, locale, 'datetime');
}

function renderDateTokens(
  parts: DateParts, picture: string, locale: LocaleData,
  mode: 'date' | 'time' | 'datetime' = 'date',
): string {
  const tokens = tokenizePicture(picture);
  let out = '';
  for (const t of tokens) {
    if (t.kind === 'lit') { out += t.value; continue; }
    out += renderDateSymbol(t.value, parts, locale, mode);
  }
  return out;
}

function renderDateSymbol(
  sym: string, p: DateParts, locale: LocaleData,
  mode: 'date' | 'time' | 'datetime' = 'date',
): string {
  // M / MM are ambiguous: month in date context, minute in time context.
  // For datetime the compound form date{...}time{...} already splits them,
  // so a non-compound datetime picture defaults to month interpretation.
  if (sym === 'M' || sym === 'MM') {
    if (mode === 'time') {
      return sym === 'M' ? String(p.minute) : pad(p.minute, 2);
    }
    return sym === 'M' ? String(p.month) : pad(p.month, 2);
  }
  // Date symbols
  switch (sym) {
    case 'D':    return String(p.day);
    case 'DD':   return pad(p.day, 2);
    case 'MMM':  return locale.monthNamesAbbr[p.month - 1] ?? pad(p.month, 2);
    case 'MMMM': return locale.monthNamesFull[p.month - 1] ?? pad(p.month, 2);
    case 'YY':   return pad(p.year % 100, 2);
    case 'YYYY': return pad(p.year, 4);
    case 'E':    return String(dayOfWeek(p.year, p.month, p.day) || 7);
    case 'EEE':  return locale.dayNamesAbbr[dayOfWeek(p.year, p.month, p.day)] ?? '';
    case 'EEEE': return locale.dayNamesFull[dayOfWeek(p.year, p.month, p.day)] ?? '';
    case 'G':    return locale.eraNames[p.year < 0 ? 0 : 1] ?? '';
  }
  // Time symbols
  switch (sym) {
    case 'h': {
      // 12-hour, no leading zero.
      const h12 = p.hour % 12 || 12;
      return String(h12);
    }
    case 'hh': {
      const h12 = p.hour % 12 || 12;
      return pad(h12, 2);
    }
    case 'k':  return String(p.hour === 0 ? 24 : p.hour);
    case 'kk': return pad(p.hour === 0 ? 24 : p.hour, 2);
    case 'H':  return String(p.hour);
    case 'HH': return pad(p.hour, 2);
    case 'K':  return String(p.hour % 12);
    case 'KK': return pad(p.hour % 12, 2);
    case 'S':  return String(p.second);
    case 'SS': return pad(p.second, 2);
    case 'A':  return locale.meridiemNames[p.hour < 12 ? 0 : 1] ?? '';
    case 'a':  return (locale.meridiemNames[p.hour < 12 ? 0 : 1] ?? '').toLowerCase();
    case 'Z':  return ''; // timezone — out of scope
    case 'z':  return '';
  }
  // Unknown symbol: emit literally.
  return sym;
}

// =====================================================================
// Numeric formatting
// =====================================================================

function formatNumeric(value: string, picture: string, locale: LocaleData): string {
  // Alternate form: `pos|neg|zero`. First position is positive, second
  // negative, third zero.
  const alts = picture.split('|');
  const num = Number(value.replace(/,/g, '').replace(/^\$/, ''));
  if (!isFinite(num)) return value;
  let pic = alts[0];
  if (num < 0 && alts.length >= 2) pic = alts[1];
  else if (num === 0 && alts.length >= 3) pic = alts[2];
  return renderNumberPicture(num, pic, locale);
}

/**
 * Render a number against a picture clause. Supports digit symbols
 * `9` (required), `Z`/`z` (suppressible), the group `,` and decimal `.`
 * separators (treated as literal in the output but with locale-aware
 * substitution), the percent `%` suffix, and the `$` currency symbol.
 *
 * The implementation is a straightforward two-pass: walk the integer
 * picture from right to left over the integer digits of the value, then
 * the fractional picture left to right. A leading `S`/`s` is a sign
 * placeholder (always-on / negative-only).
 */
function renderNumberPicture(num: number, picture: string, locale: LocaleData): string {
  let pic = picture;
  // Detect %: strip and scale.
  const isPercent = pic.endsWith('%');
  if (isPercent) { pic = pic.slice(0, -1); num = num * 100; }
  // Detect currency symbol.
  let currencyPrefix = '';
  if (pic.startsWith('$')) { currencyPrefix = locale.currencySymbol; pic = pic.slice(1); }
  // Detect sign symbol.
  let signMode: 'always' | 'negOnly' | 'none' = 'none';
  if (pic.startsWith('S')) { signMode = 'always'; pic = pic.slice(1); }
  else if (pic.startsWith('s')) { signMode = 'negOnly'; pic = pic.slice(1); }
  // Locate decimal point.
  const dotIdx = pic.indexOf('.');
  const intPic = dotIdx >= 0 ? pic.slice(0, dotIdx) : pic;
  const fracPic = dotIdx >= 0 ? pic.slice(dotIdx + 1) : '';

  const negative = num < 0;
  const abs = Math.abs(num);
  // Round to fractional-digit count.
  const fracDigits = (fracPic.match(/[9zZ]/g) || []).length;
  const factor = Math.pow(10, fracDigits);
  const rounded = Math.round(abs * factor);
  const intPart = Math.floor(rounded / factor);
  const fracPart = rounded - intPart * factor;

  const intStr = String(intPart);
  const fracStr = fracDigits > 0 ? pad(fracPart, fracDigits) : '';

  // Render integer part right-to-left against intPic. Group separators
  // emit when we cross a `,` in the picture.
  let intOut = '';
  let digitCursor = intStr.length - 1;
  for (let i = intPic.length - 1; i >= 0; i--) {
    const ch = intPic[i];
    if (ch === '9') {
      intOut = (digitCursor >= 0 ? intStr[digitCursor--] : '0') + intOut;
    } else if (ch === 'z' || ch === 'Z') {
      if (digitCursor >= 0) intOut = intStr[digitCursor--] + intOut;
      else intOut = (ch === 'Z' ? ' ' : '') + intOut;
    } else if (ch === ',') {
      // Group separator. Only emit if there are still digits left to render.
      if (digitCursor >= 0 || /[1-9]/.test(intOut)) intOut = ',' + intOut;
    } else {
      intOut = ch + intOut;
    }
  }
  // Any digits the picture didn't consume — prepend them.
  while (digitCursor >= 0) intOut = intStr[digitCursor--] + intOut;

  // Render fractional part L→R.
  let fracOut = '';
  let fc = 0;
  for (let i = 0; i < fracPic.length; i++) {
    const ch = fracPic[i];
    if (ch === '9' || ch === 'Z' || ch === 'z') {
      fracOut += fracStr[fc] ?? (ch === '9' ? '0' : ch === 'Z' ? ' ' : '');
      fc++;
    } else {
      fracOut += ch;
    }
  }

  let result = intOut + (fracPic ? '.' + fracOut : '');
  if (signMode === 'always') result = (negative ? '-' : '+') + result;
  else if (signMode === 'negOnly' && negative) result = '-' + result;
  else if (negative && signMode === 'none') result = '-' + result;
  result = currencyPrefix + result + (isPercent ? '%' : '');
  return result;
}

// =====================================================================
// Text formatting
// =====================================================================

/**
 * Apply a text picture to a raw string. Symbols:
 *   9 — match a digit; A — letter; X — any; O — non-letter
 *   * — literal space
 * Plus single-quoted literals.
 *
 * Common use: phone-number / SSN / postal-code masks like `9999-9999`.
 */
function formatText(value: string, picture: string): string {
  const tokens = tokenizePicture(picture);
  let out = '';
  let cursor = 0;
  for (const t of tokens) {
    if (t.kind === 'lit') { out += t.value; continue; }
    for (const ch of t.value) {
      if (ch === '9' || ch === 'A' || ch === 'X' || ch === 'O') {
        out += value[cursor++] ?? '';
      } else if (ch === '*') {
        out += ' ';
      } else {
        out += ch;
      }
    }
  }
  // Append any tail not consumed (graceful degradation when value is
  // longer than the mask).
  if (cursor < value.length) out += value.slice(cursor);
  return out;
}
