/**
 * XFA Data Binding per §4.
 *
 * Full binding algorithm connecting template nodes to data nodes:
 * - Default (name-walk): template node names map to data element names
 * - Explicit `<bind ref="…">`: SOM reference to data location
 * - Match modes: dataRef, globalRef, none, picture
 * - Data type coercion per §4.4
 * - Null/empty handling per §4.3
 */

import type { XfaTemplateNode, XfaDataNode, XfaContentType } from './xfa-types';
import { findByPath, ensurePath, setValue, addChild } from './xfa-data-dom';

// ---------------------------------------------------------------------------
// Binding resolution
// ---------------------------------------------------------------------------

export interface BindingResult {
  /** The bound data node (may be created if not existing). */
  dataNode: XfaDataNode;
  /** Whether the node was newly created. */
  created: boolean;
  /** The effective data ref SOM expression. */
  ref: string;
}

/**
 * Resolve the data binding for a template node.
 *
 * Algorithm per §4.4:
 * 1. If node has explicit `<bind ref="…">` with match != 'none',
 *    use that ref to find/create the data node.
 * 2. Otherwise, use default name-walk (collect named ancestors
 *    from root to this node, build path, resolve in data DOM).
 * 3. For globalRef match, search entire data tree for matching nodes.
 */
export function resolveBinding(
  templateNode: XfaTemplateNode,
  dataRoot: XfaDataNode,
): BindingResult | null {
  const bindRef = getExplicitBindRef(templateNode);

  if (bindRef) {
    const match = getBindMatch(templateNode);
    if (match === 'none') return null;

    if (match === 'globalRef') {
      return resolveGlobalRef(bindRef, templateNode, dataRoot);
    }

    // dataRef (default) or picture — use the explicit ref
    return resolveDataRef(bindRef, dataRoot);
  }

  // Default: name-walk
  return resolveDefaultBinding(templateNode, dataRoot);
}

// ---------------------------------------------------------------------------
// Explicit binding
// ---------------------------------------------------------------------------

function getExplicitBindRef(node: XfaTemplateNode): string | null {
  for (const child of node.children) {
    if (child.domType === 'bind') {
      const ref = child.attributes['ref'];
      if (ref) return ref;
    }
  }
  return null;
}

function getBindMatch(node: XfaTemplateNode): string {
  for (const child of node.children) {
    if (child.domType === 'bind') {
      return child.attributes['match'] ?? 'dataRef';
    }
  }
  return 'dataRef';
}

function getBindDataType(node: XfaTemplateNode): string | null {
  for (const child of node.children) {
    if (child.domType === 'bind') {
      return child.attributes['dataType'] ?? null;
    }
  }
  return null;
}

/**
 * Resolve a dataRef binding. The ref is a SOM expression
 * relative to the data root.
 */
function resolveDataRef(ref: string, dataRoot: XfaDataNode): BindingResult {
  // Strip any `xfa.datasets.` prefix
  let path = ref;
  if (path.startsWith('xfa.datasets.')) {
    path = path.slice('xfa.datasets.'.length);
  } else if (path.startsWith('$data.')) {
    path = path.slice('$data.'.length);
  }

  let node = findByPath(dataRoot, path);
  let created = false;

  if (!node) {
    node = ensurePath(dataRoot, path);
    created = true;
  }

  return { dataNode: node, created, ref };
}

/**
 * Resolve a globalRef binding — search entire data tree
 * for elements matching the ref expression.
 */
function resolveGlobalRef(
  ref: string,
  templateNode: XfaTemplateNode,
  dataRoot: XfaDataNode,
): BindingResult | null {
  // Global refs search by SOM expression across all data nodes.
  // The ref typically includes a predicate or specific path.
  let path = ref;
  if (path.startsWith('xfa.datasets.')) {
    path = path.slice('xfa.datasets.'.length);
  }

  // Try direct path first
  const direct = findByPath(dataRoot, path);
  if (direct) return { dataNode: direct, created: false, ref };

  // Search for nodes by tag name matching the last segment
  const parts = path.split('.');
  const leafName = parts[parts.length - 1];
  const matches = findAllByTagName(dataRoot, leafName);

  if (matches.length > 0) {
    return { dataNode: matches[0], created: false, ref };
  }

  // Create at the path as fallback
  const node = ensurePath(dataRoot, path);
  return { dataNode: node, created: true, ref };
}

function findAllByTagName(node: XfaDataNode, tagName: string): XfaDataNode[] {
  const results: XfaDataNode[] = [];
  walkTree(node, tagName, results);
  return results;
}

function walkTree(node: XfaDataNode, tagName: string, results: XfaDataNode[]): void {
  for (const child of node.children) {
    if (child.tagName === tagName) results.push(child);
    walkTree(child, tagName, results);
  }
}

// ---------------------------------------------------------------------------
// Default name-walk binding
// ---------------------------------------------------------------------------

/**
 * Build default data binding by walking up the template tree
 * and collecting named ancestors.
 */
function resolveDefaultBinding(
  templateNode: XfaTemplateNode,
  dataRoot: XfaDataNode,
): BindingResult | null {
  const parts: string[] = [];
  let current: XfaTemplateNode | null = templateNode;

  while (current) {
    const name = current.universal.name;
    if (name) {
      if (current.parent) {
        const siblings = current.parent.children.filter(s =>
          s.universal.name === name,
        );
        const idx = siblings.indexOf(current);
        parts.unshift(idx > 0 ? `${name}[${idx}]` : name);
      } else {
        // Root template — skip
        if (name !== 'template' && name !== 'form') {
          parts.unshift(name);
        }
      }
    }
    current = current.parent;
  }

  if (parts.length === 0) return null;

  const path = parts.join('.');
  let node = findByPath(dataRoot, path);
  let created = false;

  if (!node) {
    node = ensurePath(dataRoot, path);
    created = true;
  }

  return { dataNode: node, created, ref: path };
}

// ---------------------------------------------------------------------------
// Data type coercion
// ---------------------------------------------------------------------------

/**
 * Coerce a string value to the specified data type.
 * Returns the coerced value as a string (canonical form).
 */
export function coerceValue(value: string, dataType: string | null): string {
  if (!dataType || !value) return value;

  switch (dataType.toLowerCase()) {
    case 'integer':
      return String(Math.round(Number(value)));

    case 'decimal':
    case 'float': {
      const n = Number(value);
      return isFinite(n) ? String(n) : value;
    }

    case 'boolean':
      return coerceBoolean(value);

    case 'date':
      return coerceDate(value);

    case 'time':
      return coerceTime(value);

    case 'datetime':
      return coerceDateTime(value);

    default:
      return value;
  }
}

function coerceBoolean(v: string): string {
  const lower = v.toLowerCase();
  if (['1', 'true', 'yes', 'on', 't'].includes(lower)) return '1';
  if (['0', 'false', 'no', 'off', 'f'].includes(lower)) return '0';
  return v;
}

function coerceDate(v: string): string {
  // Already ISO format?
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  // Compact format
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  // Try parsing common formats
  const d = new Date(v);
  if (isNaN(d.getTime())) return v;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function coerceTime(v: string): string {
  // Already ISO format HH:MM:SS
  if (/^\d{2}:\d{2}:\d{2}$/.test(v)) return v;
  // HH:MM without seconds
  if (/^\d{2}:\d{2}$/.test(v)) return v + ':00';
  // Compact HHMMSS
  if (/^\d{6}$/.test(v)) return `${v.slice(0, 2)}:${v.slice(2, 4)}:${v.slice(4, 6)}`;
  // Compact HHMM
  if (/^\d{4}$/.test(v)) return `${v.slice(0, 2)}:${v.slice(2, 4)}:00`;
  // HH:MM AM/PM or HH:MM:SS AM/PM
  const ampmMatch = v.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|am|pm)$/i);
  if (ampmMatch) {
    let hour = parseInt(ampmMatch[1], 10);
    const minute = parseInt(ampmMatch[2], 10);
    const second = ampmMatch[3] ? parseInt(ampmMatch[3], 10) : 0;
    const isPm = ampmMatch[4].toUpperCase() === 'PM';
    if (isPm && hour < 12) hour += 12;
    if (!isPm && hour === 12) hour = 0;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  }
  return v;
}

function coerceDateTime(v: string): string {
  // Already ISO format
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) return v;
  // ISO date only — append midnight
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v + 'T00:00:00';
  // Compact YYYYMMDDTHHMMSS
  if (/^\d{14}T\d{6}/.test(v)) {
    return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(9, 11)}:${v.slice(11, 13)}:${v.slice(13, 15)}`;
  }
  // DD.MM.YYYY [time]
  const dmyMatch = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+([\d:T]+))?/);
  if (dmyMatch) {
    const datePart = `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
    if (dmyMatch[4]) return datePart + 'T' + coerceTime(dmyMatch[4]);
    return datePart + 'T00:00:00';
  }
  // MM/DD/YYYY [time]
  const mdyMatch = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+([\d:T]+))?/);
  if (mdyMatch) {
    const datePart = `${mdyMatch[3]}-${mdyMatch[1].padStart(2, '0')}-${mdyMatch[2].padStart(2, '0')}`;
    if (mdyMatch[4]) return datePart + 'T' + coerceTime(mdyMatch[4]);
    return datePart + 'T00:00:00';
  }
  // YYYY/MM/DD [time]
  const ymdSlashMatch = v.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+([\d:T]+))?/);
  if (ymdSlashMatch) {
    const datePart = `${ymdSlashMatch[1]}-${ymdSlashMatch[2].padStart(2, '0')}-${ymdSlashMatch[3].padStart(2, '0')}`;
    if (ymdSlashMatch[4]) return datePart + 'T' + coerceTime(ymdSlashMatch[4]);
    return datePart + 'T00:00:00';
  }
  // Fallback: try JavaScript Date parsing
  const d = new Date(v);
  if (isNaN(d.getTime())) return v;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Null / empty handling
// ---------------------------------------------------------------------------

/**
 * Check if a value is considered null/empty per §4.3.
 * XFA considers empty string and whitespace-only as null.
 */
export function isNullValue(value: string | null | undefined): boolean {
  return value == null || value.trim() === '';
}

/**
 * Get the default null representation for a data type.
 */
export function nullForType(dataType: string | null): string {
  if (!dataType) return '';
  switch (dataType.toLowerCase()) {
    case 'integer':
    case 'decimal':
    case 'float':
      return '0';
    case 'boolean':
      return '0';
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Bulk binding resolution
// ---------------------------------------------------------------------------

/**
 * Resolve bindings for all fields in a template tree.
 * Returns a Map of template node → binding result.
 */
export function resolveAllBindings(
  templateRoot: XfaTemplateNode,
  dataRoot: XfaDataNode,
): Map<XfaTemplateNode, BindingResult> {
  const bindings = new Map<XfaTemplateNode, BindingResult>();
  walkTemplate(templateRoot, dataRoot, bindings);
  return bindings;
}

function walkTemplate(
  parent: XfaTemplateNode,
  dataRoot: XfaDataNode,
  bindings: Map<XfaTemplateNode, BindingResult>,
): void {
  for (const child of parent.children) {
    // Only resolve bindings for fields and exclGroups
    if (child.domType === 'field' || child.domType === 'exclGroup') {
      const binding = resolveBinding(child, dataRoot);
      if (binding) bindings.set(child, binding);
    }
    // Recurse into containers
    if (child.children.length > 0) {
      walkTemplate(child, dataRoot, bindings);
    }
  }
}
