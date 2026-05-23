/**
 * XFA Locale Set parser per Adobe XFA 3.3 §19 ("Locale Set Specification").
 *
 * The localeSet packet of an xdp:xdp bundle carries the locale-specific
 * data referenced by picture clauses: month / day names, era / meridiem
 * tokens, currency symbols, and the predefined date/time/numeric patterns
 * (short / med / long / full). Picture-clause processing relies on this
 * data to convert canonical values into culturally appropriate displays
 * (e.g. ISO-8601 `2012-02-17` → German `17.02.2012` for `de_DE`).
 *
 * The grammar is XML in namespace `http://www.xfa.org/schema/xfa-locale-set/2.7/`
 * with one `<locale name="…">` element per supported locale. We parse only
 * the subset that picture-clause output formatting actually needs:
 *   - calendarSymbols → monthNames (abbreviated + full), dayNames, eras, meridiem
 *   - datePatterns / timePatterns (short / med / long / full)
 *   - numberPatterns (numeric / currency / percent)
 *   - dateTimeSymbols (the localized symbol-substitution string for picture
 *     symbols — e.g. for German the day symbol stays `D` but full month
 *     is rendered with localized name)
 *
 * What we deliberately ignore
 *   - Asian script-specific extensions (kanji-numeric, full-width digits)
 *   - The reverse direction (input parsing of localized strings)
 */

export interface LocaleData {
  /** xml:lang-style id, e.g. "de_DE", "en_US". */
  name: string;
  /** Month names by length: index 0..11. */
  monthNamesAbbr: string[];
  monthNamesFull: string[];
  /** Day-of-week names (Sunday=0). */
  dayNamesAbbr: string[];
  dayNamesFull: string[];
  /** Era names (BC / AD). */
  eraNames: string[];
  /** Meridiem (AM / PM). */
  meridiemNames: string[];
  /** Predefined patterns by name. */
  datePatterns: { full?: string; long?: string; med?: string; short?: string };
  timePatterns: { full?: string; long?: string; med?: string; short?: string };
  /**
   * Numeric pattern is keyed by name: numeric / integer / decimal / currency / percent.
   * Picture-clause processors apply integer/decimal/currency/percent for the
   * predefined `num.{integer,decimal,currency,percent}{}` clauses.
   */
  numberPatterns: { numeric?: string; integer?: string; decimal?: string; currency?: string; percent?: string };
  /** Currency symbol(s) — { symbol: '$', isoname: 'USD', decimal: '.' } */
  currencySymbol: string;
  currencyIsoName: string;
  currencyDecimal: string;
  /**
   * Localized symbol-substitution string for picture clauses (16 chars).
   * Spec is opaque about layout in §19's dateTimeSymbols (it just says
   * "fixed-position array"). For our purposes we treat it as decorative —
   * the actual symbol meaning still comes from the spec table.
   */
  dateTimeSymbols?: string;
}

/**
 * Parse a localeSet packet's XML body into a name→LocaleData map.
 * The parser is regex-driven (matching our wider XFA-manager strategy)
 * and tolerant of LiveCycle's whitespace-before-`>` quirk.
 */
export function parseLocaleSet(localeSetXml: string): Map<string, LocaleData> {
  const out = new Map<string, LocaleData>();
  const localeRe = /<locale\b([^>]*?)\s*>([\s\S]*?)<\/locale\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = localeRe.exec(localeSetXml))) {
    const attrs = m[1];
    const body = m[2];
    const name = attrAt(attrs, 'name');
    if (!name) continue;
    out.set(name, parseOneLocale(name, body));
  }
  return out;
}

function parseOneLocale(name: string, body: string): LocaleData {
  const months = readNamedSymbolBlock(body, 'monthNames');
  const days = readNamedSymbolBlock(body, 'dayNames');
  const datePatterns = readPatternBlock(body, 'datePatterns', 'datePattern');
  const timePatterns = readPatternBlock(body, 'timePatterns', 'timePattern');
  const numberPatterns = readPatternBlock(body, 'numberPatterns', 'numberPattern');
  const currency = readCurrency(body);
  const era = readPlainList(body, 'eraNames', 'era');
  const meridiem = readPlainList(body, 'meridiemNames', 'meridiem');
  const dateTimeSymbols = readPlainText(body, 'dateTimeSymbols');

  return {
    name,
    monthNamesAbbr: months.abbr ?? months.full ?? [],
    monthNamesFull: months.full ?? months.abbr ?? [],
    dayNamesAbbr: days.abbr ?? days.full ?? [],
    dayNamesFull: days.full ?? days.abbr ?? [],
    eraNames: era,
    meridiemNames: meridiem,
    datePatterns,
    timePatterns,
    numberPatterns,
    currencySymbol: currency.symbol,
    currencyIsoName: currency.isoname,
    currencyDecimal: currency.decimal,
    dateTimeSymbols,
  };
}

/**
 * monthNames / dayNames each appear up to twice — once unabbreviated
 * (default) and once with `abbr="1"` for the abbreviated names.
 */
function readNamedSymbolBlock(
  body: string,
  outerName: string,
): { abbr?: string[]; full?: string[] } {
  const blockRe = new RegExp(`<${outerName}\\b([^>]*?)\\s*>([\\s\\S]*?)</${outerName}\\s*>`, 'g');
  const childRe = new RegExp(`<${outerName.replace(/Names$/, '')}\\b[^>]*?\\s*>([\\s\\S]*?)</${outerName.replace(/Names$/, '')}\\s*>`, 'g');
  const out: { abbr?: string[]; full?: string[] } = {};
  let bm: RegExpExecArray | null;
  while ((bm = blockRe.exec(body))) {
    const attrs = bm[1];
    const inner = bm[2];
    const items: string[] = [];
    let cm: RegExpExecArray | null;
    childRe.lastIndex = 0;
    while ((cm = childRe.exec(inner))) {
      items.push(decodeXmlEntities(cm[1].trim()));
    }
    if (/\babbr\s*=\s*"1"/.test(attrs)) out.abbr = items;
    else out.full = items;
  }
  return out;
}

function readPatternBlock(
  body: string,
  outerName: string,
  childName: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  const blockRe = new RegExp(`<${outerName}\\b[^>]*?\\s*>([\\s\\S]*?)</${outerName}\\s*>`);
  const block = blockRe.exec(body);
  if (!block) return out;
  const childRe = new RegExp(`<${childName}\\b([^>]*?)\\s*>([\\s\\S]*?)</${childName}\\s*>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = childRe.exec(block[1]))) {
    const n = attrAt(m[1], 'name');
    if (n) out[n] = decodeXmlEntities(m[2].trim());
  }
  return out;
}

function readCurrency(body: string): { symbol: string; isoname: string; decimal: string } {
  const out = { symbol: '$', isoname: 'USD', decimal: '.' };
  const blockRe = /<currencySymbols\b[^>]*?\s*>([\s\S]*?)<\/currencySymbols\s*>/;
  const block = blockRe.exec(body);
  if (!block) return out;
  const childRe = /<currencySymbol\b([^>]*?)\s*>([\s\S]*?)<\/currencySymbol\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = childRe.exec(block[1]))) {
    const n = attrAt(m[1], 'name');
    const v = decodeXmlEntities(m[2].trim());
    if (n === 'symbol') out.symbol = v;
    else if (n === 'isoname') out.isoname = v;
    else if (n === 'decimal') out.decimal = v;
  }
  return out;
}

function readPlainList(body: string, outerName: string, childName: string): string[] {
  const blockRe = new RegExp(`<${outerName}\\b[^>]*?\\s*>([\\s\\S]*?)</${outerName}\\s*>`);
  const block = blockRe.exec(body);
  if (!block) return [];
  const childRe = new RegExp(`<${childName}\\b[^>]*?\\s*>([\\s\\S]*?)</${childName}\\s*>`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = childRe.exec(block[1]))) {
    out.push(decodeXmlEntities(m[1].trim()));
  }
  return out;
}

function readPlainText(body: string, name: string): string | undefined {
  const re = new RegExp(`<${name}\\b[^>]*?\\s*>([\\s\\S]*?)</${name}\\s*>`);
  const m = re.exec(body);
  return m ? decodeXmlEntities(m[1].trim()) : undefined;
}

import { attrAt, decodeXmlEntities } from './xfa-xml-walker';

/**
 * Default English locale fallbacks when the localeSet packet doesn't
 * provide the requested locale. Mirrors the en_US shape from §19.
 */
export const DEFAULT_LOCALE: LocaleData = {
  name: 'en_US',
  monthNamesAbbr: ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],
  monthNamesFull: ['January','February','March','April','May','June','July','August','September','October','November','December'],
  dayNamesAbbr: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'],
  dayNamesFull: ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'],
  eraNames: ['BC', 'AD'],
  meridiemNames: ['AM', 'PM'],
  datePatterns: { full: 'EEEE, MMMM D, YYYY', long: 'MMMM D, YYYY', med: 'MMM D, YYYY', short: 'M/D/YY' },
  timePatterns: { full: 'h:MM:SS A Z', long: 'h:MM:SS A Z', med: 'h:MM:SS A', short: 'h:MM A' },
  numberPatterns: { numeric: 'z,zz9.zzz', integer: 'z,zz9', decimal: 'z,zz9.99', currency: '$z,zz9.99', percent: 'z,zz9%' },
  currencySymbol: '$',
  currencyIsoName: 'USD',
  currencyDecimal: '.',
};

/**
 * Resolve a locale by name. Falls back to the language-only form, then
 * to en_US. So `de_DE` → `de_DE` (exact) → `de` (fallback) → en_US.
 */
export function resolveLocale(map: Map<string, LocaleData>, name: string | null | undefined): LocaleData {
  if (!name) return DEFAULT_LOCALE;
  const exact = map.get(name);
  if (exact) return exact;
  const langOnly = name.split(/[_-]/)[0];
  for (const [k, v] of map) {
    if (k === langOnly || k.startsWith(`${langOnly}_`) || k.startsWith(`${langOnly}-`)) return v;
  }
  return DEFAULT_LOCALE;
}
