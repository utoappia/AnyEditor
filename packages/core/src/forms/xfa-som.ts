/**
 * SOM (Scripting Object Model) expression evaluator per §3.
 *
 * SOM expressions navigate the template and data DOMs using dot-separated
 * paths with optional indexing. The grammar is:
 *
 *   somExpr ::= '$' ('.' identifier ('[' index ']')?)*
 *             | 'xfa' ('.' identifier ('[' index ']')?)*
 *
 * The root `$` resolves to the template root. `xfa` resolves to the
 * XFA host object (for data access: `xfa.datasets`, `xfa.form`, etc.).
 *
 * Indexing uses 0-based integers or `*` for wildcard (all instances).
 *
 * Examples:
 *   `$.form.page1.field1`     — absolute template path
 *   `$.form.*.name`           — wildcard: name child of any subform child
 *   `xfa.datasets.data.row[2]` — data DOM access
 *   `$parent`                 — parent reference
 *   `$host`                   — host application
 */

import type { XfaTemplateNode, XfaTemplateDom, XfaDataNode } from './xfa-types';

// ---------------------------------------------------------------------------
// SOM path components
// ---------------------------------------------------------------------------

export interface SomSegment {
  identifier: string;
  index: number | '*'; // '*' = wildcard (all)
}

// ---------------------------------------------------------------------------
// Parse SOM expression
// ---------------------------------------------------------------------------

/**
 * Parse a SOM expression string into its root and segments.
 *
 * Returns `{ root: '$' | 'xfa' | '$parent' | '$host', segments }`.
 * Returns null if the expression is malformed.
 */
export function parseSom(expr: string): { root: string; segments: SomSegment[] } | null {
  const s = expr.trim();
  if (!s) return null;

  // Handle special refs
  if (s === '$parent' || s === '$host' || s === '$form' || s === '$data' || s === '$template') {
    return { root: s, segments: [] };
  }

  // Must start with $ or xfa
  let root: string;
  let rest: string;
  if (s.startsWith('$.')) {
    root = '$';
    rest = s.slice(2);
  } else if (s.startsWith('xfa.')) {
    root = 'xfa';
    rest = s.slice(4);
  } else if (s === '$') {
    return { root: '$', segments: [] };
  } else {
    return null;
  }

  if (!rest) return { root, segments: [] };

  // Split into segments
  const segments: SomSegment[] = [];
  const parts = rest.split('.');
  for (const part of parts) {
    const idxMatch = part.match(/^(.+?)\[(\d+|\*)\]$/);
    if (idxMatch) {
      const indexVal = idxMatch[2] === '*' ? '*' : parseInt(idxMatch[2], 10);
      segments.push({ identifier: idxMatch[1], index: indexVal });
    } else {
      segments.push({ identifier: part, index: 0 });
    }
  }

  return { root, segments };
}

// ---------------------------------------------------------------------------
// SOM resolution on template DOM
// ---------------------------------------------------------------------------

/**
 * Resolve a SOM expression against a template DOM tree.
 *
 * For `$` root: walks the template tree matching segment identifiers
 * against node names (universal.name) or tag names.
 *
 * For `xfa` root: resolves well-known XFA host object paths.
 *
 * Returns the resolved XfaTemplateNode(s), or null if not found.
 */
export function resolveSom(
  dom: XfaTemplateDom,
  expr: string,
  dataRoot?: XfaDataNode | null,
): XfaTemplateNode | XfaTemplateNode[] | XfaDataNode | XfaDataNode[] | null {
  const parsed = parseSom(expr);
  if (!parsed) return null;

  if (parsed.root === '$parent' || parsed.root === '$host' ||
      parsed.root === '$form' || parsed.root === '$data' || parsed.root === '$template') {
    // These special refs need a context node — handled elsewhere
    return null;
  }

  if (parsed.root === '$') {
    return resolveTemplatePath(dom.root, parsed.segments);
  }

  if (parsed.root === 'xfa') {
    return resolveXfaPath(dom, parsed.segments, dataRoot);
  }

  return null;
}

/**
 * Resolve a template SOM path from a given context node.
 */
export function resolveSomFrom(
  contextNode: XfaTemplateNode,
  expr: string,
): XfaTemplateNode | XfaTemplateNode[] | null {
  const parsed = parseSom(expr);
  if (!parsed) return null;

  // $parent
  if (parsed.root === '$parent') {
    return contextNode.parent;
  }

  // $template — walk up to root
  if (parsed.root === '$template') {
    let root = contextNode;
    while (root.parent) root = root.parent;
    if (parsed.segments.length > 0) {
      return resolveTemplatePath(root, parsed.segments);
    }
    return root;
  }

  // $form — same as $template for template access
  if (parsed.root === '$form') {
    let root = contextNode;
    while (root.parent) root = root.parent;
    if (parsed.segments.length > 0) {
      return resolveTemplatePath(root, parsed.segments);
    }
    return root;
  }

  // $data — needs data DOM, handled elsewhere
  if (parsed.root === '$data' || parsed.root === '$host') {
    return null;
  }

  // Relative path (no root prefix) — resolve relative to context
  if (parsed.root === '$' && parsed.segments.length > 0) {
    // Try relative from context first, then absolute from root
    const relativeResult = resolveTemplatePath(contextNode, parsed.segments);
    if (relativeResult) return relativeResult;

    // Fall back to absolute from root
    let root = contextNode;
    while (root.parent) root = root.parent;
    return resolveTemplatePath(root, parsed.segments);
  }

  return null;
}

/**
 * Walk template nodes matching SOM segments.
 */
function resolveTemplatePath(
  startNode: XfaTemplateNode,
  segments: SomSegment[],
): XfaTemplateNode | XfaTemplateNode[] | null {
  if (segments.length === 0) return startNode;

  const [first, ...rest] = segments;

  // Match the first segment against children
  const matches = matchChildren(startNode, first.identifier, first.index);

  if (matches.length === 0) return null;

  if (rest.length === 0) {
    return first.index === '*'
      ? matches
      : matches[0] ?? null;
  }

  // Recurse for remaining segments
  if (first.index === '*') {
    // Wildcard: collect results from all matched children
    const results: XfaTemplateNode[] = [];
    for (const match of matches) {
      const sub = resolveTemplatePath(match, rest);
      if (Array.isArray(sub)) results.push(...sub);
      else if (sub) results.push(sub);
    }
    return results.length > 0 ? results : null;
  }

  return resolveTemplatePath(matches[0], rest);
}

/**
 * Find child nodes matching a segment identifier.
 * Matches against universal.name first, then tagName.
 */
function matchChildren(
  node: XfaTemplateNode,
  identifier: string,
  index: number | '*',
): XfaTemplateNode[] {
  const all: XfaTemplateNode[] = [];
  for (const child of node.children) {
    const childName = child.universal.name ?? child.tagName;
    if (childName === identifier) {
      all.push(child);
    }
  }
  return all;
}

// ---------------------------------------------------------------------------
// XFA host object path resolution
// ---------------------------------------------------------------------------

/**
 * Resolve paths starting with `xfa.`.
 *
 * Known paths:
 * - `xfa.form` — the template root (same as `$`)
 * - `xfa.datasets` — the datasets packet root (needs data DOM)
 * - `xfa.localeSet` — locale set (needs locale map)
 * - `xfa.config` — config packet
 * - `xfa.template` — same as `xfa.form`
 * - `xfa.connectionSet` — connection set packet
 * - `xfa.sourceSet` — source set packet
 */
function resolveXfaPath(
  dom: XfaTemplateDom,
  segments: SomSegment[],
  dataRoot?: XfaDataNode | null,
): XfaTemplateNode | XfaTemplateNode[] | XfaDataNode | XfaDataNode[] | null {
  if (segments.length === 0) return null;

  const first = segments[0].identifier;

  // xfa.form, xfa.template → template root
  if (first === 'form' || first === 'template') {
    if (segments.length === 1) return dom.root;
    return resolveTemplatePath(dom.root, segments.slice(1));
  }

  // xfa.datasets → data DOM
  if (first === 'datasets') {
    if (!dataRoot) return null;
    if (segments.length === 1) return dataRoot;
    const second = segments[1].identifier;
    if (second === 'data' && segments.length === 2) {
      // xfa.datasets.data → return dataRoot itself (or first child named 'data')
      if (dataRoot.tagName === 'data') return dataRoot;
      const dataChild = dataRoot.children.find(c => c.tagName === 'data');
      return dataChild ?? dataRoot;
    }
    if (second === 'data') {
      // xfa.datasets.data.path → skip 'datasets.data' and resolve rest on dataRoot
      return resolveDataPath(dataRoot, segments.slice(2));
    }
    // xfa.datasets.path → resolve on dataRoot
    return resolveDataPath(dataRoot, segments.slice(1));
  }

  // xfa.localeSet → locale is handled separately
  if (first === 'localeSet') return null;

  // xfa.config → config is handled separately
  if (first === 'config') return null;

  // xfa.connectionSet → connection set is handled separately
  if (first === 'connectionSet') return null;

  // xfa.sourceSet → source set is handled separately
  if (first === 'sourceSet') return null;

  return null;
}

// ---------------------------------------------------------------------------
// Data DOM SOM resolution
// ---------------------------------------------------------------------------

/**
 * Resolve a SOM expression against the data DOM tree.
 * The expression should use the `xfa.datasets.data…` or `$data.…` form.
 *
 * Data paths walk XML element children matching tag names.
 */
export function resolveDataSom(
  dataRoot: XfaDataNode | null,
  expr: string,
): XfaDataNode | XfaDataNode[] | null {
  if (!dataRoot) return null;

  const parsed = parseSom(expr);
  if (!parsed) return null;

  let root: XfaDataNode;
  let segments: SomSegment[];

  if (parsed.root === 'xfa' && parsed.segments.length > 0 &&
      (parsed.segments[0].identifier === 'datasets' ||
       parsed.segments[0].identifier === 'data')) {
    // xfa.datasets.data.path → skip first 1-2 segments
    root = dataRoot;
    const skip = parsed.segments[0].identifier === 'datasets' ? 2 : 1;
    segments = parsed.segments.slice(skip);
  } else if (parsed.root === '$data') {
    root = dataRoot;
    segments = parsed.segments;
  } else {
    // Treat as relative data path from root
    root = dataRoot;
    segments = parsed.segments;
  }

  if (segments.length === 0) return root;

  return resolveDataPath(root, segments);
}

function resolveDataPath(
  startNode: XfaDataNode,
  segments: SomSegment[],
): XfaDataNode | XfaDataNode[] | null {
  if (segments.length === 0) return startNode;

  const [first, ...rest] = segments;

  // Match children by tagName
  const matches: XfaDataNode[] = [];
  for (const child of startNode.children) {
    if (child.tagName === first.identifier) {
      matches.push(child);
    }
  }

  if (matches.length === 0) return null;

  if (rest.length === 0) {
    return first.index === '*' ? matches : (matches[0] ?? null);
  }

  if (first.index === '*') {
    const results: XfaDataNode[] = [];
    for (const match of matches) {
      const sub = resolveDataPath(match, rest);
      if (Array.isArray(sub)) results.push(...sub);
      else if (sub) results.push(sub);
    }
    return results.length > 0 ? results : null;
  }

  return resolveDataPath(matches[0], rest);
}

// ---------------------------------------------------------------------------
// SOM expression building helpers
// ---------------------------------------------------------------------------

/**
 * Build a SOM expression from segments.
 */
export function buildSom(root: string, ...segments: Array<{ name: string; index?: number | '*' }>): string {
  const parts = segments.map(s => {
    if (s.index !== undefined && s.index !== 0) {
      return `${s.name}[${s.index}]`;
    }
    return s.name;
  });
  return `${root}.${parts.join('.')}`;
}

/**
 * Get the data-binding SOM ref for a template node.
 * This is the effective binding reference (explicit `<bind ref>` or
 * the default name-walk from the node's position in the template).
 */
export function getDataRef(node: XfaTemplateNode): string | null {
  // Check for explicit <bind ref="…">
  for (const child of node.children) {
    if (child.domType === 'bind') {
      const ref = child.attributes['ref'];
      if (ref) return ref;
    }
  }

  // Default: build from name walk
  return buildDefaultDataRef(node);
}

/**
 * Build default data reference by walking up the template tree
 * and collecting named ancestors.
 */
function buildDefaultDataRef(node: XfaTemplateNode): string | null {
  const parts: string[] = [];
  let current: XfaTemplateNode | null = node;

  while (current) {
    const name = current.universal.name;
    if (name && name !== 'template' && name !== 'form') {
      // Count preceding siblings with same name
      if (current.parent) {
        const siblings = current.parent.children.filter(s =>
          s.universal.name === name,
        );
        const idx = siblings.indexOf(current);
        parts.unshift(idx > 0 ? `${name}[${idx}]` : name);
      } else {
        parts.unshift(name);
      }
    }
    current = current.parent;
  }

  if (parts.length === 0) return null;
  return `xfa.datasets.${parts.join('.')}`;
}
