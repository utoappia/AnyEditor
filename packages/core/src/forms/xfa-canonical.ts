/**
 * XFA canonical input parsing per §26 (reverse of picture-clause output).
 *
 * Converts user-entered display strings back to canonical form:
 * - Date: `"15.01.2024"` + picture `DD.MM.YYYY` → `"2024-01-15"`
 * - Time: `"3:30 PM"` + picture `h:MM A` → `"15:30:00"`
 * - Numeric: strip locale symbols, parse digits → `"1234.5"`
 * - Text: mask validation per text-picture symbols
 *
 * This is the inverse of xfa-picture.ts's formatPicture().
 */

import type { LocaleData } from './xfa-locale';
import { DEFAULT_LOCALE } from './xfa-locale';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface CanonicalParseOptions {
  category: 'date' | 'time' | 'datetime' | 'num' | 'text';
  locale?: LocaleData;
}

/**
 * Parse a display string back to canonical form using a picture clause.
 * Returns null if parsing fails.
 */
export function parseCanonicalInput(
  display: string,
  picture: string,
  options: CanonicalParseOptions,
): string | null {
  if (!display) return null;
  if (!picture) return null;

  switch (options.category) {
    case 'date':     return parseCanonicalDate(display, picture, options.locale);
    case 'time':     return parseCanonicalTime(display, picture, options.locale);
    case 'datetime': return parseCanonicalDateTime(display, picture, options.locale);
    case 'num':      return parseCanonicalNumeric(display, picture, options.locale);
    case 'text':     return parseCanonicalText(display, picture);
  }
}

// ---------------------------------------------------------------------------
// Date parsing (reverse of formatDate)
// ---------------------------------------------------------------------------

function parseCanonicalDate(
  display: string,
  picture: string,
  locale?: LocaleData,
): string | null {
  const loc = locale ?? DEFAULT_LOCALE;
  const tokens = tokenizePicture(picture);

  let year = -1, month = -1, day = -1;
  let dispIdx = 0;

  for (const t of tokens) {
    if (t.kind === 'lit') {
      // Skip literal separators in display
      if (dispIdx < display.length) {
        const expected = t.value;
        if (display.startsWith(expected, dispIdx)) {
          dispIdx += expected.length;
        }
      }
      continue;
    }
    // Symbol: extract the right number of chars from display
    const symLen = t.value.length;
    const chunk = display.slice(dispIdx, dispIdx + symLen);
    dispIdx += symLen;

    switch (t.value) {
      case 'YYYY': case 'YY':
        year = parseInt(chunk, 10);
        if (t.value === 'YY') year += year < 50 ? 2000 : 1900;
        break;
      case 'MM': case 'M':
        month = parseMonthFromDisplay(chunk, loc);
        break;
      case 'DD': case 'D':
        day = parseInt(chunk, 10);
        break;
      case 'MMMM': case 'MMM':
        month = lookupMonthByName(chunk, loc, t.value === 'MMMM');
        break;
      case 'EEEE': case 'EEE': case 'E':
        // Day of week — not needed for canonical date
        break;
      case 'G':
        // Era — handle BC
        if (chunk.trim().toLowerCase() === (loc.eraNames[0] ?? 'BC').toLowerCase()) {
          year = -Math.abs(year);
        }
        break;
    }
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year < 0 ? '-' : ''}${String(Math.abs(year)).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseMonthFromDisplay(chunk: string, locale: LocaleData): number {
  const n = parseInt(chunk, 10);
  if (n >= 1 && n <= 12) return n;
  // Try abbreviated/full month name lookup
  const idx = locale.monthNamesAbbr.findIndex(m => m.toLowerCase() === chunk.toLowerCase());
  if (idx >= 0) return idx + 1;
  const idx2 = locale.monthNamesFull.findIndex(m => m.toLowerCase() === chunk.toLowerCase());
  if (idx2 >= 0) return idx2 + 1;
  return -1;
}

function lookupMonthByName(chunk: string, locale: LocaleData, full: boolean): number {
  const names = full ? locale.monthNamesFull : locale.monthNamesAbbr;
  const idx = names.findIndex(m => m.toLowerCase() === chunk.toLowerCase());
  return idx >= 0 ? idx + 1 : -1;
}

// ---------------------------------------------------------------------------
// Time parsing (reverse of formatTime)
// ---------------------------------------------------------------------------

function parseCanonicalTime(
  display: string,
  picture: string,
  locale?: LocaleData,
): string | null {
  const loc = locale ?? DEFAULT_LOCALE;
  const tokens = tokenizePicture(picture);

  let hour = -1, minute = -1, second = 0;
  let isPm = false;
  let hasMeridiem = false;
  let dispIdx = 0;

  for (const t of tokens) {
    if (t.kind === 'lit') {
      if (dispIdx < display.length) {
        const expected = t.value;
        if (display.startsWith(expected, dispIdx)) {
          dispIdx += expected.length;
        }
      }
      continue;
    }

    const symLen = t.value.length;
    const chunk = display.slice(dispIdx, dispIdx + symLen).trim();
    dispIdx += symLen;

    switch (t.value) {
      case 'HH': case 'H':
        hour = parseInt(chunk, 10);
        break;
      case 'hh': case 'h':
        hour = parseInt(chunk, 10);
        hasMeridiem = true;
        break;
      case 'kk': case 'k':
        hour = parseInt(chunk, 10);
        if (hour === 24) hour = 0;
        break;
      case 'KK': case 'K':
        hour = parseInt(chunk, 10);
        hasMeridiem = true;
        if (hour === 0) hour = 12; // midnight
        break;
      case 'MM': case 'M':
        minute = parseInt(chunk, 10);
        break;
      case 'SS': case 'S':
        second = parseInt(chunk, 10);
        break;
      case 'A': case 'a': {
        const pmName = (loc.meridiemNames[1] ?? 'PM').toLowerCase();
        const amName = (loc.meridiemNames[0] ?? 'AM').toLowerCase();
        const lower = chunk.toLowerCase();
        isPm = lower === pmName || lower.startsWith('p');
        hasMeridiem = true;
        break;
      }
      case 'm':
        minute = parseInt(chunk, 10);
        break;
    }
  }

  if (hour < 0) return null;
  if (minute < 0) minute = 0;

  // Convert 12-hour to 24-hour
  if (hasMeridiem && isPm && hour < 12) hour += 12;
  if (hasMeridiem && !isPm && hour === 12) hour = 0;

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// DateTime parsing
// ---------------------------------------------------------------------------

function parseCanonicalDateTime(
  display: string,
  picture: string,
  locale?: LocaleData,
): string | null {
  // Compound: date{...}time{...}
  const compound = /^(date\{[^}]*\})(time\{[^}]*\})/.exec(picture);
  if (compound) {
    const datePic = /\{([^}]*)\}/.exec(compound[1])?.[1] ?? '';
    const timePic = /\{([^}]*)\}/.exec(compound[2])?.[1] ?? '';

    // Heuristic: split display by trying date portion first
    const dateResult = parseCanonicalDate(display, datePic, locale);
    if (!dateResult) return null;

    // The time portion comes after the date portion in display.
    // Try progressively larger date spans to find where time starts.
    let timeResult: string | null = null;
    const maxDateLen = display.length;
    // Try from the full display minus time picture length down
    const timeTokens = tokenizePicture(timePic);
    let timeCharCount = 0;
    for (const t of timeTokens) {
      timeCharCount += t.value.length;
    }

    // Start from the longest possible date portion and shrink until time parses
    const startDateEnd = Math.min(maxDateLen - Math.min(timeCharCount, 4), maxDateLen - 1);
    for (let dateEnd = startDateEnd; dateEnd >= dateResult.length; dateEnd--) {
      const candidate = display.slice(dateEnd);
      const parsed = parseCanonicalTime(candidate, timePic, locale);
      if (parsed) {
        timeResult = parsed;
        break;
      }
    }

    if (!timeResult) return dateResult + 'T00:00:00';
    return dateResult + 'T' + timeResult;
  }

  // Non-compound datetime: try as date-only (common fallback)
  return parseCanonicalDate(display, picture, locale);
}

// ---------------------------------------------------------------------------
// Numeric parsing (reverse of formatNumeric)
// ---------------------------------------------------------------------------

function parseCanonicalNumeric(
  display: string,
  picture: string,
  locale?: LocaleData,
): string | null {
  const loc = locale ?? DEFAULT_LOCALE;

  // Strip currency symbol
  let str = display;
  if (str.startsWith(loc.currencySymbol)) str = str.slice(loc.currencySymbol.length);
  if (str.endsWith('%')) str = str.slice(0, -1);

  // Strip sign
  const negative = str.startsWith('-') || str.startsWith('(');
  if (str.startsWith('-')) str = str.slice(1);
  if (str.startsWith('(') && str.endsWith(')')) str = str.slice(1, -1);

  // Remove group separators (comma or locale's)
  const groupSep = loc.currencyDecimal === ',' ? '.' : ',';
  str = str.split(groupSep).join('');

  // Normalize decimal separator
  if (loc.currencyDecimal !== '.') {
    str = str.replace(new RegExp(escapeRegex(loc.currencyDecimal), 'g'), '.');
  }

  // Strip whitespace
  str = str.trim();

  const num = Number(str);
  if (!isFinite(num)) return null;

  let result = String(negateIf(num, negative));
  return result;
}

function negateIf(n: number, neg: boolean): number {
  return neg ? -Math.abs(n) : Math.abs(n);
}

// ---------------------------------------------------------------------------
// Text parsing (mask validation)
// ---------------------------------------------------------------------------

function parseCanonicalText(display: string, picture: string): string | null {
  const tokens = tokenizePicture(picture);
  let out = '';
  let dispIdx = 0;

  for (const t of tokens) {
    if (t.kind === 'lit') {
      // Literals in the picture are skipped in the output (they're formatting)
      if (dispIdx < display.length) {
        const expected = t.value;
        if (display.startsWith(expected, dispIdx)) {
          dispIdx += expected.length;
        }
      }
      continue;
    }

    for (const ch of t.value) {
      if (dispIdx >= display.length) break;
      const input = display[dispIdx];
      dispIdx++;

      switch (ch) {
        case '9':
          if (!/\d/.test(input)) return null; // validation failure
          out += input;
          break;
        case 'A':
          if (!/[A-Za-z]/.test(input)) return null;
          out += input;
          break;
        case 'X':
          out += input; // any character
          break;
        case 'O':
          if (/[A-Za-z]/.test(input)) return null;
          out += input;
          break;
        case '*':
          // literal space in mask — skip
          break;
        default:
          out += input;
      }
    }
  }

  // Append any remaining characters not covered by the mask
  if (dispIdx < display.length) {
    out += display.slice(dispIdx);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Tokenizer (shared with xfa-picture.ts pattern)
// ---------------------------------------------------------------------------

function tokenizePicture(picture: string): Array<{ kind: 'sym' | 'lit'; value: string }> {
  const out: Array<{ kind: 'sym' | 'lit'; value: string }> = [];
  let i = 0;
  while (i < picture.length) {
    const c = picture[i];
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
    if (c === '\\' && i + 1 < picture.length) {
      out.push({ kind: 'lit', value: picture[i + 1] });
      i += 2;
      continue;
    }
    if (/[A-Za-z]/.test(c)) {
      let s = c;
      while (i + 1 < picture.length && picture[i + 1] === c) { s += picture[++i]; }
      out.push({ kind: 'sym', value: s });
      i++;
      continue;
    }
    if (c === '9') {
      let s = c;
      while (i + 1 < picture.length && picture[i + 1] === c) { s += picture[++i]; }
      out.push({ kind: 'sym', value: s });
      i++;
      continue;
    }
    out.push({ kind: 'lit', value: c });
    i++;
  }
  return out;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
