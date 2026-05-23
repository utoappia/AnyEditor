/**
 * XFA UX Properties per §14 and §2.1.5.
 *
 * Extracts access keys, traversal order, placeholder text,
 * scroll policies, and other UX-related properties from template nodes.
 */

import type { XfaTemplateNode } from './xfa-types';
import { findChild } from './xfa-template-parser';

// ---------------------------------------------------------------------------
// UX property extraction
// ---------------------------------------------------------------------------

export interface XfaUXProperties {
  /** Access key (keyboard shortcut) from assist/accessKey or ui/accessKey. */
  accessKey?: string;
  /** Tooltip text from <assist><toolTip>. */
  tooltip?: string;
  /** Screen reader text from <assist><speak>. */
  speak?: string;
  /** ARIA role from <assist><role>. */
  role?: string;
  /** Placeholder text from <ui placeholder="…">. */
  placeholder?: string;
  /** Horizontal scroll policy. */
  hScrollPolicy?: 'auto' | 'off' | 'on';
  /** Vertical scroll policy. */
  vScrollPolicy?: 'auto' | 'off' | 'on';
  /** Traversal order (ref to next field). */
  traversalRef?: string;
  /** Traversal operation. */
  traversalOp?: string;
}

/**
 * Extract UX properties from a template node.
 */
export function extractUXProps(node: XfaTemplateNode): XfaUXProperties {
  const props: XfaUXProperties = {};

  // Assist
  const assist = findChild(node, 'assist');
  if (assist) {
    props.tooltip = assist.attributes['toolTip'];
    props.speak = assist.attributes['speak'];
    props.role = assist.attributes['role'];
    props.accessKey = assist.attributes['accessKey'];
  }

  // UI
  const ui = findChild(node, 'ui');
  if (ui) {
    props.placeholder = ui.attributes['placeholder'];
    props.accessKey = ui.attributes['accessKey'] ?? props.accessKey;
  }

  // Direct field attributes — validate against union type
  const validScroll = ['auto', 'off', 'on'] as const;
  const hScroll = node.attributes['hScrollPolicy'];
  props.hScrollPolicy = validScroll.includes(hScroll as any)
    ? hScroll as 'auto' | 'off' | 'on'
    : undefined;
  const vScroll = node.attributes['vScrollPolicy'];
  props.vScrollPolicy = validScroll.includes(vScroll as any)
    ? vScroll as 'auto' | 'off' | 'on'
    : undefined;

  // Traversal — check direct child first, then inside <ui> children
  const traversal = findChild(node, 'traversal');
  if (traversal) {
    props.traversalRef = traversal.attributes['ref'];
    props.traversalOp = traversal.attributes['operation'];
  } else if (ui) {
    // Check for <traversal> inside <ui> child elements (e.g. <ui><traversal .../></ui>)
    for (const uiChild of ui.children) {
      if (uiChild.domType === 'traversal' || uiChild.tagName === 'traversal') {
        props.traversalRef = uiChild.attributes['ref'];
        props.traversalOp = uiChild.attributes['operation'];
        break;
      }
    }
  }

  // Field-level access key fallback
  if (!props.accessKey) {
    props.accessKey = node.attributes['accessKey'];
  }

  return props;
}

/**
 * Build traversal order for all fields in a template tree.
 * Returns fields in tab-order sequence.
 */
export function buildTraversalOrder(root: XfaTemplateNode): XfaTemplateNode[] {
  const ordered: XfaTemplateNode[] = [];
  const visited = new Set<XfaTemplateNode>();

  // Walk the tree in document order, collecting fields
  walkFields(root, ordered, visited);

  // Apply explicit traversal order where specified
  const withRef = ordered.filter(n => {
    const t = findChild(n, 'traversal');
    return t?.attributes['ref'];
  });

  if (withRef.length > 0) {
    // Build a map of name → node for ref resolution
    const byName = new Map<string, XfaTemplateNode>();
    for (const n of ordered) {
      const name = n.universal.name ?? n.tagName;
      if (name) byName.set(name, n);
    }

    // Reorder: start with the first explicit ref, follow the chain
    const reordered: XfaTemplateNode[] = [];
    const used = new Set<XfaTemplateNode>();

    let current: XfaTemplateNode | undefined = withRef[0];
    while (current) {
      if (used.has(current)) break;
      reordered.push(current);
      used.add(current);
      const traversal = findChild(current, 'traversal');
      const nextName = traversal?.attributes['ref'];
      current = nextName ? (byName.get(nextName) ?? undefined) : undefined;
    }

    // Append remaining fields not in the explicit order
    for (const n of ordered) {
      if (!used.has(n)) reordered.push(n);
    }

    return reordered;
  }

  return ordered;
}

function walkFields(node: XfaTemplateNode, result: XfaTemplateNode[], visited: Set<XfaTemplateNode>): void {
  if (visited.has(node)) return;
  visited.add(node);

  if (node.domType === 'field' || node.domType === 'exclGroup') {
    result.push(node);
  }

  for (const child of node.children) {
    walkFields(child, result, visited);
  }
}
