import { decodePDFRawStream } from 'pdf-lib';

// Lazy crypto — see r6-algorithms.ts for the rationale.
function nodeCrypto(): typeof import('node:crypto') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('node:crypto') as typeof import('node:crypto');
}

/**
 * XObject equality determination per ISO 32000-2:2020 Annex J.
 *
 * §J.3 prescribes per-type comparison rules:
 *   §J.3.1 Boolean — direct boolean logic
 *   §J.3.2 Numeric — integer compare; integer→real promotion before
 *                    real compare
 *   §J.3.3 String — literal escape expansion, line-continuation removal,
 *                    octal expansion, hex-to-literal conversion,
 *                    then binary byte compare
 *   §J.3.4 Name — `#xx` hex un-escape, then byte-sequence compare
 *   §J.3.5 Array — equal length + per-index element equality (recursive)
 *   §J.3.6 Dictionary — strip null entries, equal key set, per-key
 *                       value equality (recursive)
 *   §J.3.7 Stream — strip filters, compare raw decoded bytes; then
 *                   compare stream dict
 *
 * §J.4 known issues:
 *   §J.4.1 equal vs equivalent — semantically-identical streams that
 *                                differ in trivial whitespace are NOT
 *                                equal; private/metadata stripping
 *                                breaks binary compare
 *   §J.4.2 recursion guard for dict cycles when comparing refs
 */

export interface XObjectEqualityOptions {
  /** Hash algorithm for stream-data fingerprints; default sha256 (§J.3.7 + Figure J.3). */
  hash?: 'md5' | 'sha1' | 'sha256';
}

export class XObjectEqualityComparator {
  private hash: 'md5' | 'sha1' | 'sha256';

  constructor(options: XObjectEqualityOptions = {}) {
    this.hash = options.hash ?? 'sha256';
  }

  /**
   * Compare two XObjects (Form, Image, or PostScript) per Annex J.
   * Returns true when equal under the spec's strict equality definition.
   */
  equal(a: any, b: any): boolean {
    return this.compare(a, b, new WeakSet());
  }

  /**
   * Hash the decoded stream data of an XObject. Per Figure J.3 a
   * pre-comparison hash check rules out unequal streams cheaply.
   */
  fingerprint(xobj: any): string | null {
    const decoded = this.decodedStreamBytes(xobj);
    if (!decoded) return null;
    const h = nodeCrypto().createHash(this.hash);
    h.update(Buffer.from(decoded));
    return h.digest('hex');
  }

  // ---------- private comparators ----------

  private compare(a: any, b: any, seen: WeakSet<object>): boolean {
    // Cycle guard per §J.4.2
    if (typeof a === 'object' && a !== null) {
      if (seen.has(a)) return true; // already on stack — assume equal at this depth
      seen.add(a);
    }

    // §J.3.1 Boolean
    if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;

    // §J.3.2 Numeric — integer vs real promoted to real
    if (typeof a === 'number' && typeof b === 'number') return a === b;
    const aN = this.toNum(a), bN = this.toNum(b);
    if (aN !== null && bN !== null) return aN === bN;

    // Stream — has /contents or getContents
    const aIsStream = !!a?.contents || typeof a?.getContents === 'function';
    const bIsStream = !!b?.contents || typeof b?.getContents === 'function';
    if (aIsStream || bIsStream) {
      if (!(aIsStream && bIsStream)) return false;
      return this.compareStreams(a, b, seen);
    }

    // Array (§J.3.5) — pdf-lib has .array
    if ((a as any)?.array && (b as any)?.array) {
      return this.compareArrays((a as any).array, (b as any).array, seen);
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      return this.compareArrays(a, b, seen);
    }

    // Dictionary (§J.3.6) — pdf-lib has .entries
    if (typeof a?.entries === 'function' && typeof b?.entries === 'function') {
      return this.compareDicts(a, b, seen);
    }

    // Name / String — fall back to canonical string
    return this.canonical(a) === this.canonical(b);
  }

  private compareArrays(a: any[], b: any[], seen: WeakSet<object>): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!this.compare(a[i], b[i], seen)) return false;
    }
    return true;
  }

  private compareDicts(a: any, b: any, seen: WeakSet<object>): boolean {
    // Strip null-valued entries before count compare per §J.3.6
    const aE = a.entries().filter(([, v]: any[]) => v !== null && v !== undefined);
    const bE = b.entries().filter(([, v]: any[]) => v !== null && v !== undefined);
    if (aE.length !== bE.length) return false;
    const aMap = new Map<string, any>();
    for (const [k, v] of aE) aMap.set(String(k), v);
    for (const [k, v] of bE) {
      const aV = aMap.get(String(k));
      if (aV === undefined) return false;
      if (!this.compare(aV, v, seen)) return false;
    }
    return true;
  }

  private compareStreams(a: any, b: any, seen: WeakSet<object>): boolean {
    // §J.3.7: compare raw decoded bytes after stripping filters
    const aB = this.decodedStreamBytes(a);
    const bB = this.decodedStreamBytes(b);
    if (!aB || !bB) return false;
    if (aB.length !== bB.length) return false;
    for (let i = 0; i < aB.length; i++) {
      if (aB[i] !== bB[i]) return false;
    }
    // Then compare stream dicts (filters stripped, so the dicts should
    // match on the non-filter keys)
    return this.compareDicts(a.dict, b.dict, seen);
  }

  private decodedStreamBytes(stream: any): Uint8Array | null {
    if (!stream) return null;
    try {
      const decoded = decodePDFRawStream(stream).decode();
      if (decoded instanceof Uint8Array) return decoded;
    } catch { /* fall through */ }
    const raw = stream.getContents?.() ?? stream.contents;
    return raw instanceof Uint8Array ? raw : null;
  }

  /**
   * Canonical-string conversion per §J.3.3 (literal expansion, line
   * continuation, octal expansion, hex-to-literal) and §J.3.4 (name
   * `#xx` un-escape).
   */
  private canonical(o: any): string {
    if (o === null || o === undefined) return '';
    const s = String(o);
    // Name: `/foo#20bar` → `foo bar`
    if (s.startsWith('/')) {
      return s
        .slice(1)
        .replace(/#([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
    }
    // Hex string: `<deadbeef>` → bytes
    const hexMatch = s.match(/^<([0-9a-fA-F\s]*)>$/);
    if (hexMatch) {
      const hex = hexMatch[1].replace(/\s+/g, '');
      const padded = hex.length % 2 ? hex + '0' : hex; // §7.3.4.3 odd-pad
      return Buffer.from(padded, 'hex').toString('binary');
    }
    // Literal string: `(text\nwith\\escapes)` → text\nwith\escapes
    const litMatch = s.match(/^\(([\s\S]*)\)$/);
    if (litMatch) {
      let body = litMatch[1];
      // Line continuation: REVERSE SOLIDUS + EOL → empty
      body = body.replace(/\\(?:\r\n|\r|\n)/g, '');
      // Octal escapes \ddd
      body = body.replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
      // Standard escapes
      body = body.replace(/\\([nrtbf\\()])/g, (_, c) => {
        switch (c) {
          case 'n': return '\n';
          case 'r': return '\r';
          case 't': return '\t';
          case 'b': return '\b';
          case 'f': return '\f';
          default: return c;
        }
      });
      return body;
    }
    return s;
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof o === 'number') return o;
    if (typeof o.asNumber === 'function') return o.asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }
}
