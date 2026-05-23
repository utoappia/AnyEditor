/**
 * Shared regex-based XML walking utilities for the XFA subsystem.
 *
 * Extracted from xfa-manager.ts, xfa-locale.ts, and xfa-picture.ts to
 * eliminate duplication. All XFA XML parsing uses these functions —
 * no DOM parser dependency.
 *
 * The utilities handle LiveCycle / Designer quirks:
 *   - Whitespace before `>` in tags (e.g. `<field\n>`).
 *   - Self-closing tags with space (e.g. `<tag />`).
 *   - Namespace-prefixed tags (e.g. `<xfa:datasets>`).
 *   - XML entity decoding/encoding.
 */

// ---------------------------------------------------------------------------
// Attribute access
// ---------------------------------------------------------------------------

/**
 * Extract the value of a named attribute from an attribute string.
 * Returns null if the attribute is not found.
 *
 * Example: `attrAt('name="foo" id="bar"', 'name')` → `'foo'`
 */
export function attrAt(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${escapeRegex(name)}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(attrs);
  return m ? m[1] : null;
}

/**
 * Extract all attribute key-value pairs from an attribute string.
 *
 * Example: `attrAtAll('name="foo" id="bar"')` → `{ name: 'foo', id: 'bar' }`
 */
export function attrAtAll(attrs: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /\b([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrs))) out[m[1]] = m[2];
  return out;
}

// ---------------------------------------------------------------------------
// Entity helpers
// ---------------------------------------------------------------------------

const ENTITY_MAP: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&apos;': "'",
};

/** Decode XML entities in a string. */
export function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

/** Encode XML entities in a string (minimal: &, <, >). */
export function encodeXmlEntities(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Escape special regex characters in a string. */
export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Tag matching
// ---------------------------------------------------------------------------

/**
 * Given an offset pointing at `<tag…>`, return the offset just past the
 * matching `</tag>`. Skips nested same-name elements. Self-closing tags
 * (`<tag …/>`) return immediately. Returns -1 on imbalance.
 *
 * Handles both `<tag/>` and `<tag />`.
 */
export function findMatchingClose(text: string, startIdx: number, tag: string): number {
  // Self-closing?
  const headEnd = text.indexOf('>', startIdx);
  if (headEnd < 0) return -1;
  if (/\/\s*$/.test(text.slice(startIdx, headEnd))) return headEnd + 1;

  let depth = 1;
  let i = headEnd + 1;
  const open = `<${tag}`;
  const close = `</${tag}`;
  while (i < text.length && depth > 0) {
    const nextOpen = text.indexOf(open, i);
    const nextClose = text.indexOf(close, i);
    if (nextClose < 0) return -1;
    let isOpen = false;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      const c = text[nextOpen + open.length];
      if (c === ' ' || c === '>' || c === '/' || c === '\t' || c === '\n') {
        const eo = text.indexOf('>', nextOpen);
        if (eo > 0 && !/\/\s*$/.test(text.slice(nextOpen, eo))) {
          depth++;
          isOpen = true;
        }
        i = (eo > 0 ? eo : nextOpen) + 1;
      } else {
        i = nextOpen + 1;
      }
    }
    if (!isOpen) {
      const ce = text.indexOf('>', nextClose);
      if (ce < 0) return -1;
      depth--;
      i = ce + 1;
    }
  }
  return depth === 0 ? i : -1;
}

/**
 * Find the matching closing tag for a given opening tag body.
 * Starts scanning at `fromIdx` (which should point just past the opening tag).
 */
export function matchClosingTag(text: string, fromIdx: number, tag: string): number {
  let depth = 1;
  const both = new RegExp(`<(\\/?)${escapeRegex(tag)}\\b([^>]*)>`, 'g');
  both.lastIndex = fromIdx;
  let m: RegExpExecArray | null;
  while ((m = both.exec(text))) {
    const isClose = m[1] === '/';
    const isSelf = !isClose && /\/\s*$/.test(m[2]);
    if (isSelf) continue;
    if (isClose) {
      depth--;
      if (depth === 0) return m.index;
    } else {
      depth++;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Element children
// ---------------------------------------------------------------------------

/**
 * Split an XML body into its direct (top-level) children, balancing
 * nested same-name elements properly. Returns each child's tag name,
 * attributes, and inner body. Self-closing elements get an empty body.
 */
export function splitTopLevelChildren(
  body: string,
): Array<{ name: string; attrs: string; body: string }> {
  const out: Array<{ name: string; attrs: string; body: string }> = [];
  let i = 0;
  while (i < body.length) {
    if (body[i] !== '<') { i++; continue; }
    if (body.startsWith('<!--', i)) { const e = body.indexOf('-->', i + 4); i = e < 0 ? body.length : e + 3; continue; }
    if (body.startsWith('<?', i)) { const e = body.indexOf('?>', i + 2); i = e < 0 ? body.length : e + 2; continue; }
    const tagMatch = /^<(?:[^:>\s]+:)?([A-Za-z_][\w-]*)\b([^>]*)>/.exec(body.slice(i));
    if (!tagMatch) { i++; continue; }
    const name = tagMatch[1];
    const attrs = tagMatch[2];
    const headEnd = i + tagMatch[0].length;
    if (headEnd > body.length) break;
    const isSelf = /\/\s*$/.test(body.slice(i, headEnd));
    if (isSelf) {
      out.push({ name, attrs: body.slice(i, headEnd).length > 0 ? attrs : '', body: '' });
      i = headEnd;
      continue;
    }
    // Find matching close — balance same-name nests.
    let depth = 1;
    let cursor = headEnd;
    const open = `<${name}`;
    const close = `</${name}`;
    while (cursor < body.length && depth > 0) {
      const nextOpen = body.indexOf(open, cursor);
      const nextClose = body.indexOf(close, cursor);
      if (nextClose < 0) break;
      if (nextOpen >= 0 && nextOpen < nextClose) {
        const after = body[nextOpen + open.length];
        if (after === ' ' || after === '>' || after === '/' || after === '\t' || after === '\n') {
          const eo = body.indexOf('>', nextOpen);
          if (eo > 0 && !/\/\s*$/.test(body.slice(nextOpen, eo))) depth++;
          cursor = (eo > 0 ? eo : nextOpen) + 1;
          continue;
        }
        cursor = nextOpen + 1;
        continue;
      }
      const closeEnd = body.indexOf('>', nextClose);
      if (closeEnd < 0) break;
      depth--;
      cursor = closeEnd + 1;
      if (depth === 0) {
        out.push({ name, attrs, body: body.slice(headEnd, nextClose) });
        i = closeEnd;
        break;
      }
    }
    if (depth > 0) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Element search
// ---------------------------------------------------------------------------

/**
 * Find the first occurrence of a named child element within an XML body.
 * Returns `{ body, attrs, offset }` or null.
 */
export function findElement(
  xml: string,
  tagName: string,
  attrsFilter?: Record<string, string>,
): { body: string; attrs: string; offset: number } | null {
  const escaped = escapeRegex(tagName);
  const re = new RegExp(`<(?:[^:>\\s]+:)?${escaped}\\b([^>]*)>([\\s\\S]*?)</(?:[^:>\\s]+:)?${escaped}\\s*>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (attrsFilter) {
      let match = true;
      for (const [k, v] of Object.entries(attrsFilter)) {
        if (!new RegExp(`\\b${escapeRegex(k)}\\s*=\\s*"${escapeRegex(v)}"`).test(m[1])) {
          match = false;
          break;
        }
      }
      if (!match) continue;
    }
    return { body: m[2], attrs: m[1], offset: m.index };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Element walking
// ---------------------------------------------------------------------------

type ElementVisitor = (path: string, name: string, body: string) => void;

/**
 * Recursive element walker — invokes visit(path, name, body) per element.
 * Balances nested same-name elements.
 */
export function walkElements(
  xml: string,
  parentPath: string,
  visit: ElementVisitor,
): void {
  const re = /<(?:[^:>\s]+:)?([A-Za-z_][\w-]*)\b[^>]*?>([\s\S]*?)<\/(?:[^:>\s]+:)?\1\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const name = m[1];
    const body = m[2];
    const path = parentPath ? `${parentPath}/${name}` : name;
    visit(path, name, body);
    walkElements(body, path, visit);
  }
}

// ---------------------------------------------------------------------------
// Byte helpers (for raw PDF parsing)
// ---------------------------------------------------------------------------

/** Convert a Uint8Array to a latin1 string (1 byte → 1 char). */
export function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as any);
  }
  return out;
}

/** Convert a latin1 string back to bytes. */
export function latin1ToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Decode UTF-8 bytes to a string. */
export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}
