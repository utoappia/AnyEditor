/**
 * XFA Template XML → XfaTemplateDom tree parser per §17.
 *
 * Uses the ELEMENT_REGISTRY from xfa-template-elements.ts to determine
 * domType and known attributes for each element. Builds a full DOM tree
 * with parent links and a name index for fast SOM lookup.
 *
 * Parser is regex-based (consistent with the rest of the XFA subsystem).
 * Handles LiveCycle quirks: whitespace before `>`, namespace prefixes,
 * self-closing tags with space.
 */

import type { XfaTemplateNode, XfaTemplateDom, XfaVersion, XfaUniversalProps, XfaDomType } from './xfa-types';
import { ELEMENT_REGISTRY, type ElementDescriptor } from './xfa-template-elements';
import { attrAt, attrAtAll, splitTopLevelChildren, decodeXmlEntities } from './xfa-xml-walker';
import { detectVersion } from './xfa-version';

// ---------------------------------------------------------------------------
// Registry lookup
// ---------------------------------------------------------------------------

const registryMap = new Map<string, ElementDescriptor>();
for (const entry of ELEMENT_REGISTRY) {
  registryMap.set(entry.tagName, entry);
}

// ---------------------------------------------------------------------------
// Parse entry point
// ---------------------------------------------------------------------------

/**
 * Parse a full XFA template XML string into an XfaTemplateDom tree.
 *
 * Returns `{ version, root, nameIndex }` where:
 * - `version` — detected XFA version from namespace
 * - `root` — the `<template>` XfaTemplateNode (with children populated)
 * - `nameIndex` — Map of name → nodes for fast SOM resolution
 */
export function parseTemplate(templateXml: string): XfaTemplateDom {
  const version = detectVersion(templateXml);

  const root = parseElement(templateXml, 'template', 0, null);
  if (!root) {
    return {
      version,
      root: {
        domType: 'template',
        tagName: 'template',
        attributes: {},
        children: [],
        parent: null,
        universal: {},
        properties: {},
        sourceOffset: 0,
        sourceLength: 0,
      },
      nameIndex: new Map(),
    };
  }

  const nameIndex = buildNameIndex(root);
  return { version, root, nameIndex };
}

// ---------------------------------------------------------------------------
// Element parsing
// ---------------------------------------------------------------------------

/**
 * Parse a named top-level element from XML.
 * Returns null if the element is not found.
 */
function parseElement(
  xml: string,
  tag: string,
  offsetHint: number,
  parent: XfaTemplateNode | null,
): XfaTemplateNode | null {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `<(?:[^:>\\s]+:)?${escaped}\\b([^>]*)>([\\s\\S]*?)</(?:[^:>\\s]+:)?${escaped}\\s*>`,
  );
  const m = re.exec(xml);
  if (!m) return null;

  const attrs = m[1];
  const body = m[2];
  const startOffset = m.index;
  const endOffset = startOffset + m[0].length;

  return buildNode(tag, attrs, body, startOffset, endOffset - startOffset, parent);
}

/**
 * Build an XfaTemplateNode from a tag name, attribute string, and body.
 */
function buildNode(
  tagName: string,
  attrsStr: string,
  body: string,
  sourceOffset: number,
  sourceLength: number,
  parent: XfaTemplateNode | null,
): XfaTemplateNode {
  const allAttrs = attrAtAll(attrsStr);
  const desc = registryMap.get(tagName);
  const domType = (desc?.domType ?? 'unknown') as XfaDomType;
  const universal = extractUniversal(allAttrs);

  // Parse children from body
  const children: XfaTemplateNode[] = [];
  let textContent = '';
  if (body.trim()) {
    const rawChildren = splitTopLevelChildren(body);
    if (rawChildren.length === 0) {
      // Leaf node — entire body is text content
      textContent = decodeXmlEntities(body.trim());
    } else {
      // Mixed content — extract interstitial text between child elements
      let lastEnd = 0;
      for (const child of rawChildren) {
        // Find the opening tag position of this child
        const escaped = child.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const childRe = new RegExp(`<${escaped}(?:\\s[^>]*)?>`);
        const childStartMatch = childRe.exec(body.slice(lastEnd));
        const childStart = childStartMatch ? lastEnd + childStartMatch.index : lastEnd;

        if (childStart > lastEnd) {
          const interstitial = body.slice(lastEnd, childStart).trim();
          if (interstitial) {
            if (textContent) textContent += ' ';
            textContent += decodeXmlEntities(interstitial);
          }
        }

        const childNode = buildNode(
          child.name,
          child.attrs,
          child.body,
          sourceOffset + (body.indexOf(child.body)),
          child.body.length,
          null,
        );
        childNode.parent = parent; // set below after construction
        children.push(childNode);

        // Advance past the child element
        const closeTag = `</${child.name}>`;
        const closeIdx = body.indexOf(closeTag, childStart);
        lastEnd = closeIdx >= 0 ? closeIdx + closeTag.length : childStart + child.body.length;
      }

      // Text after the last child
      if (lastEnd < body.length) {
        const trailing = body.slice(lastEnd).trim();
        if (trailing) {
          if (textContent) textContent += ' ';
          textContent += decodeXmlEntities(trailing);
        }
      }
    }
  }

  const node: XfaTemplateNode = {
    domType,
    tagName,
    attributes: allAttrs,
    children,
    parent,
    universal,
    properties: { ...allAttrs, _textContent: textContent },
    sourceOffset,
    sourceLength,
  };

  // Fix parent links on children
  for (const child of children) {
    child.parent = node;
  }

  return node;
}

// ---------------------------------------------------------------------------
// Universal property extraction
// ---------------------------------------------------------------------------

function extractUniversal(attrs: Record<string, string>): XfaUniversalProps {
  return {
    name: attrs['name'],
    locale: attrs['locale'],
    relevant: attrs['relevant'] ? attrs['relevant'].split(/\s+/) : undefined,
    use: attrs['use'],
    usehref: attrs['usehref'],
    presence: parsePresence(attrs['presence']),
    access: parseAccess(attrs['access']),
    traverse: parseTraverse(attrs['traverse']),
  };
}

function parsePresence(v: string | undefined): XfaUniversalProps['presence'] {
  if (!v) return undefined;
  if (v === 'visible' || v === 'hidden' || v === 'invisible' || v === 'inactive') return v;
  return undefined;
}

function parseAccess(v: string | undefined): XfaUniversalProps['access'] {
  if (!v) return undefined;
  if (v === 'open' || v === 'readOnly' || v === 'protected' || v === 'nonInteractive') return v;
  return undefined;
}

function parseTraverse(v: string | undefined): XfaUniversalProps['traverse'] {
  if (!v) return undefined;
  if (v === 'false' || v === 'true' || v === 'next' || v === 'prev') return v;
  return undefined;
}

// ---------------------------------------------------------------------------
// Name index
// ---------------------------------------------------------------------------

/**
 * Walk the tree and collect all named nodes into a Map.
 * Multiple nodes with the same name are accumulated in an array.
 */
function buildNameIndex(root: XfaTemplateNode): Map<string, XfaTemplateNode[]> {
  const index = new Map<string, XfaTemplateNode[]>();

  function walk(node: XfaTemplateNode): void {
    const name = node.universal.name;
    if (name) {
      let arr = index.get(name);
      if (!arr) { arr = []; index.set(name, arr); }
      arr.push(node);
    }
    for (const child of node.children) {
      walk(child);
    }
  }

  walk(root);
  return index;
}

// ---------------------------------------------------------------------------
// DOM query helpers
// ---------------------------------------------------------------------------

/**
 * Find the first child node of a given domType.
 */
export function findChild(node: XfaTemplateNode, domType: XfaDomType): XfaTemplateNode | null {
  for (const child of node.children) {
    if (child.domType === domType) return child;
  }
  return null;
}

/**
 * Find all child nodes of a given domType.
 */
export function findChildren(node: XfaTemplateNode, domType: XfaDomType): XfaTemplateNode[] {
  const result: XfaTemplateNode[] = [];
  for (const child of node.children) {
    if (child.domType === domType) result.push(child);
  }
  return result;
}

/**
 * Find a descendant node by walking a path of domTypes.
 * E.g. `walkPath(node, ['ui', 'textEdit'])` finds the first `<ui>`
 * child then its first `<textEdit>` child.
 */
export function walkPath(node: XfaTemplateNode, path: XfaDomType[]): XfaTemplateNode | null {
  let current: XfaTemplateNode | null = node;
  for (const step of path) {
    current = findChild(current, step);
    if (!current) return null;
  }
  return current;
}

/**
 * Get the text content of a node (its body text, not children).
 * For leaf nodes like `<value>`, `<script>`, etc.
 */
export function getNodeText(node: XfaTemplateNode): string {
  // Prefer text content extracted from the element body during parsing
  const textContent = node.properties._textContent as string | undefined;
  if (textContent) return textContent;
  return node.attributes['text'] ?? '';
}

/**
 * Get the full SOM path of a node from root to this node.
 * E.g. `template.subform[0].field[0]`
 */
export function getSomPath(node: XfaTemplateNode): string {
  const parts: string[] = [];
  let current: XfaTemplateNode | null = node;

  while (current) {
    const name = current.universal.name ?? current.tagName;
    if (current.parent) {
      // Count preceding siblings with same name for [n] indexing
      const siblings = current.parent.children.filter(s =>
        (s.universal.name ?? s.tagName) === name,
      );
      const idx = siblings.indexOf(current);
      if (siblings.length > 1) {
        parts.unshift(`${name}[${idx}]`);
      } else {
        parts.unshift(name);
      }
    } else {
      parts.unshift('$.' + name);
    }
    current = current.parent;
  }

  return parts.join('.');
}

/**
 * Get the data-binding ref for a node (from its own `<bind ref="…">` child,
 * or null if no explicit binding).
 */
export function getBindRef(node: XfaTemplateNode): string | null {
  const bind = findChild(node, 'bind');
  return bind?.attributes['ref'] ?? null;
}

/**
 * Get the <value> child's text content for a field/draw node.
 */
export function getFieldValue(node: XfaTemplateNode): string {
  const valueNode = findChild(node, 'value');
  if (!valueNode) return '';
  return valueNode.attributes['text'] ?? '';
}

/**
 * Get the <calculate> child's script content for a field node.
 */
export function getCalculateScript(node: XfaTemplateNode): string | null {
  const calc = findChild(node, 'calculate');
  if (!calc) return null;
  return calc.attributes['script'] ?? null;
}

/**
 * Get the <validate> child of a field node.
 */
export function getValidateProps(node: XfaTemplateNode): Record<string, string> | null {
  const v = findChild(node, 'validate');
  return v ? v.attributes : null;
}

/**
 * Get the <format> child's picture clause for a field node.
 */
export function getFormatPicture(node: XfaTemplateNode): string | null {
  const fmt = findChild(node, 'format');
  return fmt?.attributes['picture'] ?? null;
}

/**
 * Get the <occur> child's properties for a container node.
 */
export function getOccurProps(node: XfaTemplateNode): { initial?: number; min?: number; max?: number } | null {
  const occ = findChild(node, 'occur');
  if (!occ) return null;
  const a = occ.attributes;
  return {
    initial: a['initial'] ? parseInt(a['initial'], 10) : undefined,
    min: a['min'] ? parseInt(a['min'], 10) : undefined,
    max: a['max'] ? (a['max'] === '-1' ? -1 : parseInt(a['max'], 10)) : undefined,
  };
}

/**
 * Find all `<event>` children of a node, returning their activity, name, and
 * the script element inside each.
 */
export function getEventHandlers(node: XfaTemplateNode): Array<{
  activity: string;
  name: string;
  script: string;
  language: string;
}> {
  const events = findChildren(node, 'event');
  return events.map(e => {
    const scriptChild = findChild(e, 'script');
    return {
      activity: e.attributes['activity'] ?? '',
      name: e.attributes['name'] ?? '',
      script: scriptChild?.attributes['_body'] ?? '',
      language: scriptChild?.attributes['contentType'] === 'application/x-formcalc'
        ? 'formcalc'
        : 'javascript',
    };
  });
}
