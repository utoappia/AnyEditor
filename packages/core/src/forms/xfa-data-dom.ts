/**
 * XFA Data DOM tree per §4.1.
 *
 * Mutable data DOM with source-offset tracking. Supports:
 * - `findByPath` — SOM-style path resolution on data nodes
 * - `setValue` — set text content, marking modified
 * - `addChild` — add child data nodes
 * - `removeNode` — remove a child
 * - `serialize` — convert back to XML string
 *
 * The data DOM is parsed from the `<xfa:datasets>` packet XML.
 * Each XML element becomes an `XfaDataNode` with text content
 * (from mixed content / leaf text nodes) and child elements.
 */

import type { XfaDataNode } from './xfa-types';
import { splitTopLevelChildren, decodeXmlEntities, encodeXmlEntities } from './xfa-xml-walker';

// ---------------------------------------------------------------------------
// Parse datasets XML → XfaDataNode tree
// ---------------------------------------------------------------------------

/**
 * Parse the `<xfa:datasets>` packet XML into a data DOM tree.
 * Returns the root data node (which is typically `<xfa:data>`).
 */
export function parseDataDom(datasetsXml: string): XfaDataNode | null {
  // Find the <data> element within datasets
  const dataRe = /<(?:[^:>\\s]+:)?data\b([^>]*)>([\s\S]*)<\/(?:[^:>\\s]+:)?data\s*>/;
  const m = dataRe.exec(datasetsXml);
  if (!m) return null;

  return buildDataNode('data', m[1], m[2], 0, 0);
}

/**
 * Parse an arbitrary XML fragment into a data node.
 */
function buildDataNode(
  tagName: string,
  attrsStr: string,
  body: string,
  sourceStart: number,
  sourceEnd: number,
): XfaDataNode {
  const attributes = parseAttrs(attrsStr);
  const children: XfaDataNode[] = [];

  // Extract text content (everything that isn't a child element)
  const rawChildren = splitTopLevelChildren(body);
  let textContent = '';

  if (rawChildren.length === 0) {
    // Leaf node — entire body is text
    textContent = decodeXmlEntities(body.trim());
  } else {
    // Mixed content — text is interspersed with elements
    let lastEnd = 0;
    for (const child of rawChildren) {
      const childStart = body.indexOf(`<${child.name}`, lastEnd);
      if (childStart > lastEnd) {
        const interstitial = body.slice(lastEnd, childStart).trim();
        if (interstitial) {
          if (textContent) textContent += ' ';
          textContent += decodeXmlEntities(interstitial);
        }
      }
      // Rough source offset tracking
      const childNode = buildDataNode(
        child.name,
        child.attrs,
        child.body,
        sourceStart + childStart,
        sourceStart + childStart + child.body.length,
      );
      children.push(childNode);
      childNode.parent = undefined as any; // set below
      lastEnd = body.indexOf('>', childStart + child.name.length + child.attrs.length) + 1;
      // Advance past the child's closing tag
      const closeTag = `</${child.name}>`;
      const closeIdx = body.indexOf(closeTag, lastEnd);
      if (closeIdx >= 0) lastEnd = closeIdx + closeTag.length;
    }
  }

  const node: XfaDataNode = {
    tagName,
    attributes,
    textContent,
    children,
    parent: null,
    sourceStart,
    sourceEnd,
    modified: false,
  };

  for (const child of children) {
    child.parent = node;
  }

  return node;
}

function parseAttrs(attrsStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /\b([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrsStr))) out[m[1]] = m[2];
  return out;
}

// ---------------------------------------------------------------------------
// Query operations
// ---------------------------------------------------------------------------

/**
 * Find a data node by a dotted path (SOM-style).
 * E.g. `form.page1.field1` finds data/form/page1/field1.
 * Supports [n] indexing.
 */
export function findByPath(root: XfaDataNode, path: string): XfaDataNode | null {
  const segments = splitPath(path);
  return resolvePath(root, segments, 0);
}

function splitPath(path: string): Array<{ name: string; index: number }> {
  const parts = path.split('.');
  return parts.map(part => {
    const idxMatch = part.match(/^(.+?)\[(\d+)\]$/);
    if (idxMatch) {
      return { name: idxMatch[1], index: parseInt(idxMatch[2], 10) };
    }
    return { name: part, index: 0 };
  });
}

function resolvePath(
  node: XfaDataNode,
  segments: Array<{ name: string; index: number }>,
  segIdx: number,
): XfaDataNode | null {
  if (segIdx >= segments.length) return node;

  const seg = segments[segIdx];
  let count = 0;

  for (const child of node.children) {
    if (child.tagName === seg.name) {
      if (count === seg.index) {
        return resolvePath(child, segments, segIdx + 1);
      }
      count++;
    }
  }

  return null;
}

/**
 * Find all data nodes matching a path (wildcard [n] → all).
 */
export function findAllByPath(root: XfaDataNode, path: string): XfaDataNode[] {
  const segments = splitPath(path);
  return resolvePathAll(root, segments, 0);
}

function resolvePathAll(
  node: XfaDataNode,
  segments: Array<{ name: string; index: number }>,
  segIdx: number,
): XfaDataNode[] {
  if (segIdx >= segments.length) return [node];

  const seg = segments[segIdx];
  const results: XfaDataNode[] = [];

  for (const child of node.children) {
    if (child.tagName === seg.name) {
      results.push(...resolvePathAll(child, segments, segIdx + 1));
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Mutation operations
// ---------------------------------------------------------------------------

/**
 * Set the text content of a data node, marking it as modified.
 */
export function setValue(node: XfaDataNode, value: string): void {
  node.textContent = value;
  node.modified = true;
}

/**
 * Add a child data node.
 */
export function addChild(parent: XfaDataNode, tagName: string, textContent?: string): XfaDataNode {
  const child: XfaDataNode = {
    tagName,
    attributes: {},
    textContent: textContent ?? '',
    children: [],
    parent: parent,
    sourceStart: -1,
    sourceEnd: -1,
    modified: true,
  };
  parent.children.push(child);
  parent.modified = true;
  return child;
}

/**
 * Remove a child node from its parent.
 */
export function removeNode(node: XfaDataNode): boolean {
  if (!node.parent) return false;
  const idx = node.parent.children.indexOf(node);
  if (idx < 0) return false;
  node.parent.children.splice(idx, 1);
  node.parent.modified = true;
  node.parent = null;
  return true;
}

/**
 * Ensure a path exists in the data DOM, creating intermediate nodes as needed.
 * Returns the leaf node.
 */
export function ensurePath(root: XfaDataNode, path: string): XfaDataNode {
  const segments = splitPath(path);
  return ensurePathSegments(root, segments, 0);
}

function ensurePathSegments(
  node: XfaDataNode,
  segments: Array<{ name: string; index: number }>,
  segIdx: number,
): XfaDataNode {
  if (segIdx >= segments.length) return node;

  const seg = segments[segIdx];

  // Look for existing child
  let count = 0;
  for (const child of node.children) {
    if (child.tagName === seg.name) {
      if (count === seg.index) {
        return ensurePathSegments(child, segments, segIdx + 1);
      }
      count++;
    }
  }

  // Need to create — create up to index
  while (count <= seg.index) {
    const child = addChild(node, seg.name);
    if (count === seg.index) {
      return ensurePathSegments(child, segments, segIdx + 1);
    }
    count++;
  }

  // Should not reach here
  return node;
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/**
 * Serialize a data DOM tree back to XML string.
 * Only includes modified nodes and their ancestors.
 * When `full` is true, serializes the entire tree.
 */
export function serialize(node: XfaDataNode, indent: string = ''): string {
  const tag = node.tagName;
  const attrs = serializeAttrs(node.attributes);
  const attrStr = attrs ? ' ' + attrs : '';

  if (node.children.length === 0 && !node.textContent) {
    return `${indent}<${tag}${attrStr}/>`;
  }

  if (node.children.length === 0) {
    return `${indent}<${tag}${attrStr}>${encodeXmlEntities(node.textContent)}</${tag}>`;
  }

  const parts = [`${indent}<${tag}${attrStr}>`];
  if (node.textContent) {
    parts.push(encodeXmlEntities(node.textContent));
  }
  for (const child of node.children) {
    parts.push(serialize(child, indent + '  '));
  }
  parts.push(`${indent}</${tag}>`);
  return parts.join('\n');
}

/**
 * Serialize only modified nodes, producing a minimal diff XML.
 * Returns a list of { path, node } for all modified leaf nodes.
 */
export function getModifications(root: XfaDataNode): Array<{ path: string; value: string }> {
  const mods: Array<{ path: string; value: string }> = [];
  collectModifications(root, '', mods);
  return mods;
}

function collectModifications(
  node: XfaDataNode,
  parentPath: string,
  mods: Array<{ path: string; value: string }>,
): void {
  const path = parentPath ? `${parentPath}.${node.tagName}` : node.tagName;

  if (node.modified && node.children.length === 0) {
    mods.push({ path, value: node.textContent });
  }

  for (const child of node.children) {
    collectModifications(child, path, mods);
  }
}

function serializeAttrs(attrs: Record<string, string>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      parts.push(`${k}="${encodeXmlEntities(v)}"`);
    }
  }
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Diff-based serialization (for save)
// ---------------------------------------------------------------------------

/**
 * Generate a modified datasets XML by applying changes to the original XML.
 * This preserves the original structure and only updates changed text values.
 */
export function applyModifications(
  originalXml: string,
  modifications: Array<{ path: string; value: string }>,
): string {
  let result = originalXml;

  for (const mod of modifications) {
    const pathParts = mod.path.split('.');
    // Build a regex to find the leaf element and replace its text content
    const leafTag = pathParts[pathParts.length - 1];

    // Simple approach: find the last occurrence of <leafTag>...</leafTag>
    // and replace the content if it's the only one with that path
    const escaped = leafTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(
      `(<(?:[^:>\\s]+:)?${escaped}\\b[^>]*>)([\\s\\S]*?)(</(?:[^:>\\s]+:)?${escaped}\\s*>)`,
      'g',
    );

    // Find all occurrences and try to match the right one by context
    let match: RegExpExecArray | null;
    const matches: Array<{ fullMatch: string; textContent: string; index: number }> = [];
    while ((match = re.exec(result))) {
      matches.push({
        fullMatch: match[0],
        textContent: decodeXmlEntities(match[2].trim()),
        index: match.index,
      });
    }

    // If only one match, update it directly
    if (matches.length === 1) {
      const m = matches[0];
      const escapedValue = encodeXmlEntities(mod.value);
      result =
        result.slice(0, m.index) +
        m.fullMatch.replace(/>([^<]*)</, `>${escapedValue}<`) +
        result.slice(m.index + m.fullMatch.length);
    } else if (matches.length > 1) {
      // Multiple matches — use path context to find the right one.
      // Check what ancestor tags precede each match to match the full path.
      const targetIdx = findMatchByPathContext(result, matches, pathParts);
      const m = matches[targetIdx];
      const escapedValue = encodeXmlEntities(mod.value);
      result =
        result.slice(0, m.index) +
        m.fullMatch.replace(/>([^<]*)</, `>${escapedValue}<`) +
        result.slice(m.index + m.fullMatch.length);
    }
  }

  return result;
}

/**
 * Among multiple same-named element matches, find the one whose ancestor
 * context best matches the full modification path.
 */
function findMatchByPathContext(
  xml: string,
  matches: Array<{ fullMatch: string; index: number }>,
  pathParts: string[],
): number {
  if (pathParts.length <= 1 || matches.length <= 1) return 0;

  // For each match, look at the XML before it and count how many
  // ancestor tags from the path appear in order
  let bestIdx = 0;
  let bestScore = -1;

  for (let mi = 0; mi < matches.length; mi++) {
    const prefix = xml.slice(0, matches[mi].index);
    let score = 0;
    // Count how many ancestor path parts (excluding leaf) appear as open tags
    for (let p = 0; p < pathParts.length - 1; p++) {
      const escaped = pathParts[p].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`<(?:[^:>\\s]+:)?${escaped}\\b[^>]*>`, 'g');
      const ancestorMatches = prefix.match(re);
      if (ancestorMatches && ancestorMatches.length > score) {
        score = ancestorMatches.length;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = mi;
    }
  }

  return bestIdx;
}
