/**
 * PDF URL fragment-identifier parser per ISO 32000-2:2020 Annex O.
 *
 * After a `#` in a PDF URL, the fragment identifier carries open-time
 * parameters that direct the viewer to a specific page, named
 * destination, structure element, comment, embedded file, etc., plus
 * view-position parameters (zoom/view/viewrect/highlight/search).
 *
 * Parameters are separated by `&` (0x26); multiple arguments to a single
 * parameter are separated by `,` (0x2C). Per §O.2 parameters MUST be
 * processed left-to-right in string order; the parser preserves order
 * via the `entries` array. Object-identifier parameters (which select
 * what to show) are listed in §O.2.1 Table O.3 and view-position
 * parameters are listed in §O.2.2 Table O.4.
 *
 * Per Annex O the names are case-sensitive and must be lowercase. We
 * accept any case on read (more lenient than spec) and emit lowercase.
 */

/** §O.2.1 Table O.3 — object identifiers (what to open). */
export interface ObjectIdentifiers {
  /** /page=N (1-based page number per §O.2.1). */
  page?: number;
  /** /nameddest=NAME — matches a §12.3.2.4 named destination. */
  nameddest?: string;
  /** /structelem=ID — URI-decoded StructElem /ID key bytes. */
  structelem?: string;
  /** /comment=commentID — annotation /NM key (§O.2.1). */
  comment?: string;
  /** /ef=name — key in /EmbeddedFiles name tree (§O.2.1). */
  ef?: string;
}

/** §O.2.2 Table O.4 — open parameters (where to position the view). */
export interface OpenParameters {
  /**
   * /zoom — scale percentage (100 = 100%) optionally with left,top per
   * §O.2.2. left/top use top-left origin coordinate system.
   */
  zoom?: { scale: number; left?: number; top?: number };
  /**
   * /view — destination keyword + positional args. Keyword is one of the
   * §12.3.2.2 Table 149 destination types: Fit, FitH, FitV, FitR,
   * FitB, FitBH, FitBV, XYZ.
   */
  view?: { keyword: string; args: number[] };
  /** /viewrect=left,top,width,height (§O.2.2). */
  viewrect?: { left: number; top: number; width: number; height: number };
  /** /highlight=left,right,top,bottom (§O.2.2). */
  highlight?: { left: number; right: number; top: number; bottom: number };
  /** /search=wordList — quoted, URI-encoded space-separated words (§O.2.2). */
  search?: string[];
  /** /fdf=URI — FDF or XFDF file to import after open (§O.2.2). */
  fdf?: string;
}

export interface FragmentIdentifier {
  /** Object-identifier parameters (page selection, structure target, etc.). */
  identifiers: ObjectIdentifiers;
  /** View-position parameters (zoom, view, viewrect, etc.). */
  open: OpenParameters;
  /**
   * Raw entries in the order they appeared (preserved per §O.2 left-to-
   * right processing rule). Useful when the order itself is meaningful
   * (e.g. /comment must come after a page-selector per §O.2.1).
   */
  entries: Array<{ name: string; value: string }>;
  /** Names that didn't match any standard parameter. */
  unknown: Array<{ name: string; value: string }>;
}

/**
 * Parse a fragment identifier string. Accepts the part AFTER the `#`
 * (or the full URL — leading `...#` is stripped).
 */
export function parseFragment(input: string): FragmentIdentifier {
  if (!input) return { identifiers: {}, open: {}, entries: [], unknown: [] };
  const hashIdx = input.indexOf('#');
  const frag = hashIdx >= 0 ? input.slice(hashIdx + 1) : input;
  const entries: Array<{ name: string; value: string }> = [];
  for (const piece of frag.split('&')) {
    if (!piece) continue;
    const eq = piece.indexOf('=');
    if (eq < 0) {
      entries.push({ name: piece.toLowerCase(), value: '' });
    } else {
      entries.push({ name: piece.slice(0, eq).toLowerCase(), value: piece.slice(eq + 1) });
    }
  }

  const identifiers: ObjectIdentifiers = {};
  const open: OpenParameters = {};
  const unknown: Array<{ name: string; value: string }> = [];
  const num = (s: string): number | undefined => {
    if (!s) return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  };

  for (const e of entries) {
    switch (e.name) {
      case 'page': {
        const n = num(e.value);
        if (n !== undefined && n >= 1 && Number.isInteger(n)) identifiers.page = n;
        break;
      }
      case 'nameddest':
        identifiers.nameddest = decodeURIComponent(e.value);
        break;
      case 'structelem':
        identifiers.structelem = decodeURIComponent(e.value);
        break;
      case 'comment':
        identifiers.comment = decodeURIComponent(e.value);
        break;
      case 'ef':
        identifiers.ef = decodeURIComponent(e.value);
        break;
      case 'zoom': {
        const parts = e.value.split(',').map((p) => num(p));
        if (parts.length >= 1 && parts[0] !== undefined) {
          const z: NonNullable<OpenParameters['zoom']> = { scale: parts[0] };
          // Per §O.2.2 both left and top must be present if either is
          if (parts.length >= 3 && parts[1] !== undefined && parts[2] !== undefined) {
            z.left = parts[1];
            z.top = parts[2];
          }
          open.zoom = z;
        }
        break;
      }
      case 'view': {
        const parts = e.value.split(',');
        const keyword = parts[0] ?? '';
        const args = parts.slice(1).map((p) => num(p)).filter((n): n is number => n !== undefined);
        if (keyword) open.view = { keyword, args };
        break;
      }
      case 'viewrect': {
        const parts = e.value.split(',').map((p) => num(p));
        if (parts.length === 4 && parts.every((p) => p !== undefined)) {
          open.viewrect = {
            left: parts[0] as number,
            top: parts[1] as number,
            width: parts[2] as number,
            height: parts[3] as number,
          };
        }
        break;
      }
      case 'highlight': {
        const parts = e.value.split(',').map((p) => num(p));
        if (parts.length === 4 && parts.every((p) => p !== undefined)) {
          open.highlight = {
            left: parts[0] as number,
            right: parts[1] as number,
            top: parts[2] as number,
            bottom: parts[3] as number,
          };
        }
        break;
      }
      case 'search':
        // Per §O.2.2 the value is URI-encoded (so spaces become %20). Decode
        // and split on spaces; quoted phrases are preserved literally.
        open.search = decodeURIComponent(e.value).split(/\s+/).filter(Boolean);
        break;
      case 'fdf':
        open.fdf = decodeURIComponent(e.value);
        break;
      default:
        unknown.push(e);
        break;
    }
  }

  return { identifiers, open, entries, unknown };
}

/**
 * Build a fragment-identifier string. Order of emission matches the
 * §O.2 recommended sequence: object-identifier parameters first
 * (page/nameddest/structelem/comment/ef), then view-position parameters
 * (view/viewrect/zoom/highlight/search), then /fdf last per §O.2.2
 * recommendation.
 *
 * Returns the part AFTER `#` (no leading `#`).
 */
export function buildFragment(input: { identifiers?: ObjectIdentifiers; open?: OpenParameters }): string {
  const parts: string[] = [];
  const ids = input.identifiers ?? {};
  const open = input.open ?? {};

  // Page-selector first (object identifiers)
  if (typeof ids.page === 'number') parts.push(`page=${ids.page}`);
  if (ids.nameddest !== undefined) parts.push(`nameddest=${encodeURIComponent(ids.nameddest)}`);
  if (ids.structelem !== undefined) parts.push(`structelem=${encodeURIComponent(ids.structelem)}`);
  if (ids.ef !== undefined) parts.push(`ef=${encodeURIComponent(ids.ef)}`);
  // /comment shall appear AFTER any page-selector parameter per §O.2.1
  if (ids.comment !== undefined) parts.push(`comment=${encodeURIComponent(ids.comment)}`);

  // View-position parameters
  if (open.view) {
    const args = open.view.args.length ? `,${open.view.args.join(',')}` : '';
    parts.push(`view=${open.view.keyword}${args}`);
  }
  if (open.viewrect) {
    const r = open.viewrect;
    parts.push(`viewrect=${r.left},${r.top},${r.width},${r.height}`);
  }
  if (open.zoom) {
    const z = open.zoom;
    if (z.left !== undefined && z.top !== undefined) {
      parts.push(`zoom=${z.scale},${z.left},${z.top}`);
    } else {
      parts.push(`zoom=${z.scale}`);
    }
  }
  if (open.highlight) {
    const h = open.highlight;
    parts.push(`highlight=${h.left},${h.right},${h.top},${h.bottom}`);
  }
  if (open.search?.length) {
    parts.push(`search=${encodeURIComponent(open.search.join(' '))}`);
  }
  // /fdf last per §O.2.2 recommendation
  if (open.fdf !== undefined) parts.push(`fdf=${encodeURIComponent(open.fdf)}`);

  return parts.join('&');
}
