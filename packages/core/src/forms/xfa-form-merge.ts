/**
 * XFA Form Merge (Proto/Use) per §17.
 *
 * Handles template composition via:
 * - <proto>: template fragment definitions
 * - use="name": instantiate a proto fragment
 * - usehref="uri": reference an external fragment
 */

import type { XfaTemplateNode } from './xfa-types';
import { findChild, findChildren } from './xfa-template-parser';

// ---------------------------------------------------------------------------
// Proto resolution
// ---------------------------------------------------------------------------

/**
 * Find all proto declarations in a template tree.
 * Returns a map of name → template node.
 */
export function findProtos(root: XfaTemplateNode): Map<string, XfaTemplateNode> {
  const protos = new Map<string, XfaTemplateNode>();

  function walk(node: XfaTemplateNode): void {
    if (node.domType === 'proto' || node.tagName === 'proto') {
      const name = node.attributes['name'] ?? node.universal.name;
      if (name) protos.set(name, node);
    }
    for (const child of node.children) {
      walk(child);
    }
  }

  walk(root);
  return protos;
}

/**
 * Merge proto/use references in a template tree.
 *
 * Per the XFA spec, when a node has `use="protoName"`:
 * - Proto children are merged/interleaved with existing children (not a full replacement).
 * - If a proto child has the same name as an existing child, the proto version takes precedence.
 * - Non-proto existing children are preserved.
 * - Proto children are inserted at the position indicated by the `use` attribute or appended.
 */
export function mergeProtos(root: XfaTemplateNode): void {
  const protos = findProtos(root);

  function walk(node: XfaTemplateNode, visited: Set<XfaTemplateNode>): void {
    if (visited.has(node)) return; // Cycle protection
    visited.add(node);

    const useRef = node.attributes['use'];
    if (useRef) {
      const proto = protos.get(useRef);
      if (proto) {
        const protoChildren = cloneChildren(proto.children, node, visited);

        if (node.children.length === 0) {
          // No existing children — just use proto children
          node.children = protoChildren;
        } else {
          // Merge: proto children with matching names replace existing ones;
          // proto children without matches are appended.
          const existingNames = new Set(node.children.map(c => c.tagName));
          const replaced = new Set<number>();

          for (const protoChild of protoChildren) {
            const existingIdx = node.children.findIndex(
              c => c.tagName === protoChild.tagName,
            );
            if (existingIdx >= 0) {
              // Proto version takes precedence
              protoChild.parent = node;
              node.children[existingIdx] = protoChild;
              replaced.add(existingIdx);
            } else {
              // New child from proto — append
              protoChild.parent = node;
              node.children.push(protoChild);
            }
          }

          // Existing children not replaced by proto stay in place (already there)
        }
      }
    }

    for (const child of node.children) {
      walk(child, visited);
    }
  }

  walk(root, new Set());
}

/**
 * Resolve a `usehref` attribute on a node.
 *
 * Reads the `usehref` attribute, resolves it relative to baseUrl,
 * and returns the resolved URI. Since we cannot fetch external
 * resources in this context, this returns null with a console warning.
 *
 * A full implementation would fetch the external template fragment
 * and merge its contents into the template tree.
 */
export function resolveUseHref(
  node: XfaTemplateNode,
  _protoMap?: Map<string, XfaTemplateNode>,
  baseUrl?: string,
): string | null {
  const href = node.attributes['usehref'];
  if (!href) return null;

  // Resolve relative to base URL if provided
  const resolvedUrl = baseUrl
    ? new URL(href, baseUrl).href
    : href;

  // External resolution requires a fetch mechanism which is not available
  // in this synchronous context. Log a warning and return null.
  console.warn(
    `[xfa-form-merge] usehref="${href}" resolved to "${resolvedUrl}" ` +
    `but external resource fetching is not supported in this context. ` +
    `The proto/use reference will not be resolved.`,
  );

  return null;
}

/**
 * Clone a list of child nodes, setting parent references.
 *
 * Tracks visited nodes in a Set to prevent infinite recursion
 * on circular proto references.
 */
function cloneChildren(
  children: XfaTemplateNode[],
  newParent: XfaTemplateNode,
  visited: Set<XfaTemplateNode>,
): XfaTemplateNode[] {
  return children
    .filter(child => !visited.has(child)) // Cycle protection: skip already-visited nodes
    .map(child => {
      const childVisited = new Set(visited);
      childVisited.add(child);
      return {
        ...child,
        parent: newParent,
        children: cloneChildren(child.children, child, childVisited),
        universal: { ...child.universal },
        properties: { ...child.properties },
        attributes: { ...child.attributes },
      };
    });
}
