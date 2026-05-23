/**
 * FDF (Forms Data Format) read + write per ISO 32000-2:2020 §12.7.7-12.7.8.
 *
 * FDF is a lightweight container for form field values. It uses the same
 * lexical syntax as PDF (header, indirect objects, trailer, %%EOF) but with
 * a tiny structure: one indirect object whose dict has an `/FDF` key whose
 * value is a dict with `/Fields [...]`, `/F` (source PDF), `/ID`, etc.
 *
 * Each field in /Fields is `<< /T (name) /V <value> /Kids [...] >>` —
 * /T is the partial field name, /V is the value (text/number/name/array),
 * and /Kids holds nested fields for hierarchical forms.
 *
 * Use cases:
 *   - Server returns an FDF response that the PDF should adopt.
 *   - User exports a PDF's filled values for archival or comparison.
 *   - Form submissions with /SubmitForm action and Flags bit 2 (FDF).
 */

import type { PDFDocumentModel } from '../parser/document-model';
import type { FormManager } from './form-manager';
import type { FormField } from '../types';

export interface FdfExportOptions {
  /** If set, embed as the /F entry — the relative path back to the PDF. */
  sourcePdfPath?: string;
  /** Include only fields whose value differs from default (currently always true) */
  onlyChanged?: boolean;
  /**
   * Two-element /ID array — file identifier of the source PDF. Strings
   * are treated as hex if they match /^[0-9a-fA-F]+$/, otherwise as
   * UTF-8 text strings.
   */
  id?: [string, string];
  /**
   * /Status — text-string note on the form data status, used by Acrobat
   * to show e.g. "Form submitted successfully" or an error reason.
   */
  status?: string;
  /**
   * /Encoding — text-string encoding name. PDF 2.0 §12.7.8.3 enumerates:
   * Shift_JIS, BigFive, GBK, UHC, utf_8, utf_16. Defaults to PDFDocEncoding
   * when omitted.
   */
  encoding?: 'Shift_JIS' | 'BigFive' | 'GBK' | 'UHC' | 'utf_8' | 'utf_16';
  /**
   * /JavaScript dict — document-level scripts to run at FDF import time
   * (§12.7.8.3 Table 248). Each entry is a name+JS pair; the array is
   * emitted as /Doc [(name) (script) (name) (script) ...].
   */
  javaScript?: {
    /** Scripts to run before form data is imported. */
    before?: string;
    /** Scripts to run after form data is imported. */
    after?: string;
    /** Scripts to run after permissions are validated (PDF 1.6+). */
    afterPermsReady?: string;
    /** Document-level scripts to install — array of [name, script] pairs. */
    doc?: Array<{ name: string; script: string }>;
  };
  /**
   * /Annots array — annotation dicts to import alongside form values
   * (§12.7.8.3). Each entry is a dict-shaped record; we emit verbatim
   * key/value pairs (caller is responsible for valid annotation
   * structure). Movie/Widget/PrinterMark/Screen/TrapNet/Link annotations
   * are NOT permitted in FDF per the spec — we filter them out.
   */
  annots?: Array<Record<string, string | number>>;
}

/**
 * Serialise all form field values from `forms` into an FDF byte stream.
 * Returns the FDF bytes ready to write to disk.
 */
export function exportFdf(forms: FormManager, options: FdfExportOptions = {}): Uint8Array {
  const fields = forms.getFields();
  const lines: string[] = [];

  // Header — FDF version 1.2 is the established baseline.
  lines.push('%FDF-1.2');
  lines.push('%\xe2\xe3\xcf\xd3'); // binary marker

  // Build a single indirect object holding /FDF
  const fieldDicts = fields.map((f) => buildFieldDict(f)).filter((s) => s.length > 0);
  let body = '1 0 obj\n<<\n/FDF <<\n';
  body += `/Fields [${fieldDicts.join(' ')}]\n`;
  if (options.sourcePdfPath) {
    body += `/F ${escapeText(options.sourcePdfPath)}\n`;
  }
  if (options.id) {
    body += `/ID [${idEntry(options.id[0])} ${idEntry(options.id[1])}]\n`;
  }
  if (options.status) {
    body += `/Status ${escapeText(options.status)}\n`;
  }
  if (options.encoding) {
    body += `/Encoding /${options.encoding}\n`;
  }
  if (options.javaScript) {
    const js = options.javaScript;
    const parts: string[] = [];
    if (js.before) parts.push(`/Before ${escapeText(js.before)}`);
    if (js.after) parts.push(`/After ${escapeText(js.after)}`);
    if (js.afterPermsReady) parts.push(`/AfterPermsReady ${escapeText(js.afterPermsReady)}`);
    if (js.doc?.length) {
      const pairs = js.doc.flatMap((p) => [escapeText(p.name), escapeText(p.script)]);
      parts.push(`/Doc [${pairs.join(' ')}]`);
    }
    if (parts.length) body += `/JavaScript << ${parts.join(' ')} >>\n`;
  }
  if (options.annots?.length) {
    // Filter out forbidden annotation subtypes per §12.7.8.3
    const forbidden = new Set(['Link', 'Movie', 'Widget', 'PrinterMark', 'Screen', 'TrapNet']);
    const allowedAnnots = options.annots.filter((a) => {
      const sub = String(a.Subtype ?? '').replace(/^\//, '');
      return !forbidden.has(sub);
    });
    if (allowedAnnots.length) {
      const annotDicts = allowedAnnots.map((a) => buildAnnotDict(a));
      body += `/Annots [${annotDicts.join(' ')}]\n`;
    }
  }
  body += '>>\n>>\nendobj\n';
  lines.push(body);

  // Trailer
  lines.push('trailer\n<<\n/Root 1 0 R\n>>\n%%EOF\n');

  const text = lines.join('\n');
  return new TextEncoder().encode(text);
}

/** Encode an /ID element as either a hex string (when input is all hex) or a literal text string. */
function idEntry(s: string): string {
  if (/^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0) {
    return `<${s.toUpperCase()}>`;
  }
  return escapeText(s);
}

/** Build a single annotation dict from a flat key/value record. */
function buildAnnotDict(annot: Record<string, string | number>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(annot)) {
    if (typeof v === 'number') {
      parts.push(`/${k} ${v}`);
    } else if (k === 'Subtype' || k === 'Type' || k === 'NM' && v.length < 64) {
      // Names; NM (annotation name) is text but short identifiers
      // commonly use names too
      parts.push(`/${k} ${v.startsWith('/') ? v : `/${v}`}`);
    } else if (/^\[.*\]$/.test(v)) {
      // Pre-formatted PDF array literal (e.g. /Rect [0 0 100 100])
      parts.push(`/${k} ${v}`);
    } else {
      parts.push(`/${k} ${escapeText(v)}`);
    }
  }
  return `<< ${parts.join(' ')} >>`;
}

/**
 * Result of an FDF import operation.
 */
export interface FdfImportResult {
  /** Number of fields whose value was successfully applied. */
  applied: number;
  /** Per-field "name: error message" for failures. */
  skipped: string[];
  /** /Status from the FDF /F dict (top-level), if present. */
  status?: string;
  /**
   * /Rename flag from the FDF /F dict (Annex J). When true, the FDF
   * targets a different version of the form than the one currently open;
   * field matching falls back to /Identifier when /T doesn't resolve.
   * We don't actually rename the PDF's fields — that would mutate the
   * AcroForm — but we honour the matching semantics so values still land.
   */
  renameFlag?: boolean;
}

/**
 * Parse an FDF byte stream and apply each field's value to the PDF's form.
 * Returns the count of fields successfully applied.
 *
 * Field name matching follows §12.7.4.2: each /Fields entry has /T (partial
 * name), and may have /Kids for sub-fields. We flatten the tree to
 * fully-qualified names with PERIOD separators, then call FormManager
 * setFieldValue for each. Per Annex J, when /F /Rename = true we also try
 * matching by /Identifier when /T fails — this lets an FDF generated for
 * an earlier form version still apply to a renamed-field current form.
 */
export function importFdf(forms: FormManager, fdfBytes: Uint8Array): FdfImportResult {
  const text = new TextDecoder('latin1').decode(fdfBytes);
  if (!text.startsWith('%FDF-')) {
    throw new Error('Not an FDF file: missing %FDF- header');
  }

  const status = readFdfDictText(text, 'Status');
  const renameFlag = readFdfDictBool(text, 'Rename');
  const fields = parseFieldsArray(text);
  let applied = 0;
  const skipped: string[] = [];

  // Build a name → field map from the form for the rename-fallback path.
  const allFields = forms.getFields();
  const byName = new Map<string, string>();
  for (const f of allFields) byName.set(f.name, f.name);

  for (const f of flattenFdfFields(fields, '')) {
    if (!f.name) continue;
    if (f.value === undefined) continue;
    let targetName = f.name;
    if (!byName.has(targetName) && renameFlag && f.identifier) {
      // Try to match by /Identifier — Annex J fallback when the form's
      // field set doesn't include the FDF's /T name.
      const byId = allFields.find((af) => (af as any).identifier === f.identifier);
      if (byId) targetName = byId.name;
    }
    try {
      forms.setFieldValue(targetName, f.value);
      applied++;
    } catch (e) {
      skipped.push(`${f.name}: ${(e as Error).message}`);
    }
  }
  const result: FdfImportResult = { applied, skipped };
  if (status !== null) result.status = status;
  if (renameFlag !== null) result.renameFlag = renameFlag;
  return result;
}

/** Read a `/Key (text)` entry from the top-level FDF /F dict. */
function readFdfDictText(text: string, key: string): string | null {
  const fDict = /\/F\s*<<([\s\S]*?)>>/.exec(text);
  const scope = fDict ? fDict[1] : text;
  const m = new RegExp(`\\/${key}\\s*\\(([^)]*)\\)`).exec(scope);
  return m ? m[1] : null;
}

/** Read a `/Key true|false` entry from the top-level FDF /F dict. */
function readFdfDictBool(text: string, key: string): boolean | null {
  const fDict = /\/F\s*<<([\s\S]*?)>>/.exec(text);
  const scope = fDict ? fDict[1] : text;
  const m = new RegExp(`\\/${key}\\s+(true|false)\\b`).exec(scope);
  return m ? m[1] === 'true' : null;
}

// ---------------------------------------------------------------------------
//  Serialisation helpers
// ---------------------------------------------------------------------------

function buildFieldDict(field: FormField): string {
  const parts: string[] = [];
  parts.push(`/T ${escapeText(field.name)}`);
  // /V — value form depends on field type
  if (field.type === 'checkbox') {
    parts.push(`/V /${field.value === true ? 'Yes' : 'Off'}`);
  } else if (field.type === 'radio' || field.type === 'dropdown') {
    // pdf-lib's PDFDropdown.getSelected() returns string[] (typically one
    // element). FDF /V for choice fields with single selection is a name
    // (export value); for multi-select it's a text-string array. We pick
    // the first element for single-select dropdowns.
    let v: string | null = null;
    if (typeof field.value === 'string' && field.value) v = field.value;
    else if (Array.isArray(field.value) && field.value.length > 0) v = String(field.value[0]);
    if (v) parts.push(`/V /${escapeName(v)}`);
  } else if (field.type === 'listbox') {
    if (Array.isArray(field.value)) {
      if (field.value.length === 1) {
        // Single-element listbox value — write as text string per spec
        parts.push(`/V ${escapeText(field.value[0])}`);
      } else if (field.value.length > 0) {
        const arr = field.value.map((v) => escapeText(v)).join(' ');
        parts.push(`/V [${arr}]`);
      }
    } else if (typeof field.value === 'string' && field.value) {
      parts.push(`/V ${escapeText(field.value)}`);
    }
  } else if (field.type === 'text') {
    if (typeof field.value === 'string') {
      parts.push(`/V ${escapeText(field.value)}`);
    }
  }
  // Other types (button, signature) — no value
  if (parts.length === 1) return ''; // No /V — skip the entry
  return `<< ${parts.join(' ')} >>`;
}

/**
 * Escape a JS string to a PDF text string (literal `(...)` form). For
 * non-ASCII we emit a UTF-16BE hex string `<feff...>` per §7.9.2.
 */
function escapeText(s: string): string {
  // Test ASCII range
  let isAscii = true;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) {
      isAscii = false;
      break;
    }
  }
  if (isAscii) {
    const escaped = s
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
    return `(${escaped})`;
  }
  // UTF-16BE with BOM
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    hex += ((c >>> 8) & 0xff).toString(16).padStart(2, '0').toUpperCase();
    hex += (c & 0xff).toString(16).padStart(2, '0').toUpperCase();
  }
  return `<${hex}>`;
}

function escapeName(s: string): string {
  // PDF name encoding: chars outside 0x21..0x7e excluding delimiters need #hh
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (
      c < 0x21 || c > 0x7e ||
      c === 0x23 || // '#'
      c === 0x28 || c === 0x29 ||
      c === 0x3c || c === 0x3e ||
      c === 0x5b || c === 0x5d ||
      c === 0x7b || c === 0x7d ||
      c === 0x2f
    ) {
      out += '#' + c.toString(16).padStart(2, '0').toUpperCase();
    } else {
      out += s[i];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Parsing helpers
// ---------------------------------------------------------------------------

interface FdfFieldNode {
  partialName: string;
  value: string | string[] | boolean | undefined;
  kids: FdfFieldNode[];
  /**
   * /Identifier (Annex J) — alternate matching key used when the importing
   * form has been renamed and /T no longer matches. Optional.
   */
  identifier?: string;
}

/**
 * Walk the FDF text to find the /Fields array. We ignore the broader PDF
 * structure (xref, trailer details) — FDF files are tiny enough that we
 * just regex-scan for the /Fields entry.
 */
function parseFieldsArray(text: string): FdfFieldNode[] {
  // Find "/Fields ["
  const idx = text.indexOf('/Fields');
  if (idx < 0) return [];
  // Skip whitespace and find '['
  let i = idx + '/Fields'.length;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== '[') return [];
  i++; // past '['
  // Parse array of dicts up to matching ']'
  const fields: FdfFieldNode[] = [];
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] === ']') break;
    if (text[i] !== '<' || text[i + 1] !== '<') break;
    const { node, end } = parseFieldDict(text, i);
    fields.push(node);
    i = end;
  }
  return fields;
}

/** Parse a single `<< ... >>` field dict starting at `start` index. */
function parseFieldDict(text: string, start: number): { node: FdfFieldNode; end: number } {
  let i = start + 2; // past '<<'
  let depth = 1;
  let dictEnd = -1;
  while (i < text.length && depth > 0) {
    if (text[i] === '<' && text[i + 1] === '<') {
      depth++;
      i += 2;
    } else if (text[i] === '>' && text[i + 1] === '>') {
      depth--;
      i += 2;
      if (depth === 0) {
        dictEnd = i;
        break;
      }
    } else if (text[i] === '(') {
      // Skip literal string with escapes
      i++;
      let parenDepth = 1;
      while (i < text.length && parenDepth > 0) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === '(') parenDepth++;
        else if (text[i] === ')') parenDepth--;
        i++;
      }
    } else if (text[i] === '<' && text[i + 1] !== '<') {
      // Skip hex string
      while (i < text.length && text[i] !== '>') i++;
      i++;
    } else {
      i++;
    }
  }
  const dictBody = text.slice(start + 2, dictEnd - 2);
  const identifier = extractText(dictBody, '/Identifier');
  const node: FdfFieldNode = {
    partialName: extractText(dictBody, '/T') ?? '',
    value: extractValue(dictBody, '/V'),
    kids: extractKids(dictBody),
  };
  if (identifier) node.identifier = identifier;
  return { node, end: dictEnd };
}

function extractText(body: string, key: string): string | null {
  const idx = body.indexOf(key);
  if (idx < 0) return null;
  let i = idx + key.length;
  while (i < body.length && /\s/.test(body[i])) i++;
  if (body[i] === '(') {
    return readLiteralString(body, i).value;
  }
  if (body[i] === '<') {
    return readHexString(body, i);
  }
  if (body[i] === '/') {
    // Name — read until whitespace/delimiter
    let j = i + 1;
    while (j < body.length && !/[\s/<>\[\]()]/.test(body[j])) j++;
    return body.slice(i + 1, j);
  }
  return null;
}

function extractValue(body: string, key: string): string | string[] | boolean | undefined {
  const idx = body.indexOf(key);
  if (idx < 0) return undefined;
  let i = idx + key.length;
  while (i < body.length && /\s/.test(body[i])) i++;
  if (body[i] === '(') {
    return readLiteralString(body, i).value;
  }
  if (body[i] === '<') {
    if (body[i + 1] === '<') return undefined; // It's a sub-dict, not a value
    return readHexString(body, i) ?? undefined;
  }
  if (body[i] === '/') {
    // Name — checkbox/radio Yes/Off/On etc.
    let j = i + 1;
    while (j < body.length && !/[\s/<>\[\]()]/.test(body[j])) j++;
    const name = body.slice(i + 1, j);
    if (name === 'Yes' || name === 'On') return true;
    if (name === 'Off') return false;
    return name;
  }
  if (body[i] === '[') {
    // Array — collect text strings
    const arr: string[] = [];
    i++;
    while (i < body.length && body[i] !== ']') {
      while (i < body.length && /\s/.test(body[i])) i++;
      if (body[i] === '(') {
        const r = readLiteralString(body, i);
        arr.push(r.value);
        i = r.end;
      } else if (body[i] === '<') {
        const v = readHexString(body, i);
        if (v !== null) arr.push(v);
        // skip past closing '>'
        while (i < body.length && body[i] !== '>') i++;
        i++;
      } else {
        i++;
      }
    }
    return arr;
  }
  return undefined;
}

function extractKids(body: string): FdfFieldNode[] {
  const idx = body.indexOf('/Kids');
  if (idx < 0) return [];
  // Re-use parseFieldsArray semantics: scan for '[' after '/Kids'
  let i = idx + '/Kids'.length;
  while (i < body.length && /\s/.test(body[i])) i++;
  if (body[i] !== '[') return [];
  const out: FdfFieldNode[] = [];
  i++;
  while (i < body.length && body[i] !== ']') {
    while (i < body.length && /\s/.test(body[i])) i++;
    if (body[i] === '<' && body[i + 1] === '<') {
      const { node, end } = parseFieldDict(body, i);
      out.push(node);
      i = end;
    } else {
      i++;
    }
  }
  return out;
}

function readLiteralString(s: string, start: number): { value: string; end: number } {
  let i = start + 1;
  let depth = 1;
  let out = '';
  while (i < s.length && depth > 0) {
    const ch = s[i];
    if (ch === '\\') {
      const next = s[i + 1];
      if (next === 'n') { out += '\n'; i += 2; }
      else if (next === 'r') { out += '\r'; i += 2; }
      else if (next === 't') { out += '\t'; i += 2; }
      else if (next === '(' || next === ')' || next === '\\') { out += next; i += 2; }
      else if (next === '\n') { i += 2; } // line continuation
      else if (/[0-7]/.test(next)) {
        let octal = next;
        let j = i + 2;
        for (let k = 1; k < 3 && /[0-7]/.test(s[j]); k++) {
          octal += s[j];
          j++;
        }
        out += String.fromCharCode(parseInt(octal, 8));
        i = j;
      } else { i++; }
    } else if (ch === '(') { depth++; out += ch; i++; }
    else if (ch === ')') { depth--; if (depth > 0) out += ch; i++; }
    else { out += ch; i++; }
  }
  // Detect UTF-16BE BOM and decode
  if (out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    let decoded = '';
    for (let k = 2; k + 1 < out.length; k += 2) {
      decoded += String.fromCharCode((out.charCodeAt(k) << 8) | out.charCodeAt(k + 1));
    }
    out = decoded;
  }
  return { value: out, end: i };
}

function readHexString(s: string, start: number): string | null {
  let i = start + 1;
  let hex = '';
  while (i < s.length && s[i] !== '>') {
    const ch = s[i];
    if (/[0-9a-fA-F]/.test(ch)) hex += ch;
    i++;
  }
  if (hex.length % 2 === 1) hex += '0';
  // Detect UTF-16BE BOM
  if (hex.startsWith('FEFF') || hex.startsWith('feff')) {
    let out = '';
    for (let k = 4; k + 3 < hex.length; k += 4) {
      out += String.fromCharCode(parseInt(hex.slice(k, k + 4), 16));
    }
    return out;
  }
  // Otherwise PDFDocEncoding ≈ Latin-1
  let out = '';
  for (let k = 0; k + 1 < hex.length; k += 2) {
    out += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
  }
  return out;
}

/**
 * Flatten a tree of FdfFieldNode into fully-qualified names with PERIODs,
 * yielding only leaves (those with /V or no /Kids).
 */
function* flattenFdfFields(
  nodes: FdfFieldNode[],
  prefix: string,
): Generator<{ name: string; value: string | string[] | boolean | undefined; identifier?: string }> {
  for (const n of nodes) {
    const fullName = prefix ? `${prefix}.${n.partialName}` : n.partialName;
    if (n.kids.length > 0) {
      yield* flattenFdfFields(n.kids, fullName);
    } else if (n.value !== undefined) {
      const out: { name: string; value: typeof n.value; identifier?: string } = { name: fullName, value: n.value };
      if (n.identifier) out.identifier = n.identifier;
      yield out;
    }
  }
}
