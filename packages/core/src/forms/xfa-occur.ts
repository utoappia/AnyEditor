/**
 * XFA Occurrence Management per §6.
 *
 * Handles dynamic adding/removing/moving of subform instances:
 * - addInstance / removeInstance / moveInstance
 * - Min/max constraint enforcement
 * - Data-driven expansion
 * - Nested repeating subform support
 */

import type { XfaTemplateNode, XfaTemplateDom, XfaDataNode } from './xfa-types';
import { getOccurProps, findChild, findChildren } from './xfa-template-parser';
import { findByPath, findAllByPath, ensurePath, addChild, removeNode } from './xfa-data-dom';

// ---------------------------------------------------------------------------
// Occurrence info
// ---------------------------------------------------------------------------

export interface OccurrenceInfo {
  /** Minimum occurrences (from <occur min="…">). 0 = optional. */
  min: number;
  /** Maximum occurrences (from <occur max="…">). -1 = unbounded. */
  max: number;
  /** Initial occurrences (from <occur initial="…">). */
  initial: number;
  /** Current number of instances. */
  current: number;
}

/**
 * Get occurrence constraints for a template node.
 */
export function getOccurrenceInfo(node: XfaTemplateNode): OccurrenceInfo {
  const props = getOccurProps(node);
  return {
    min: props?.min ?? 1,
    max: props?.max ?? 1,
    initial: props?.initial ?? 1,
    current: countInstances(node),
  };
}

/**
 * Count how many instances of a node exist in the data DOM.
 */
function countInstances(node: XfaTemplateNode): number {
  // For template-level counting, we check the parent's children
  // for same-named siblings
  if (!node.parent) return 1;
  const name = node.universal.name ?? node.tagName;
  return node.parent.children.filter(c =>
    (c.universal.name ?? c.tagName) === name,
  ).length;
}

// ---------------------------------------------------------------------------
// Instance management
// ---------------------------------------------------------------------------

/**
 * Add a new instance of a repeating subform.
 * Creates a new template node clone and corresponding data node.
 */
export function addInstance(
  node: XfaTemplateNode,
  dataRoot: XfaDataNode,
  templateDom: XfaTemplateDom,
): { templateNode: XfaTemplateNode; dataNode: XfaDataNode } | null {
  const info = getOccurrenceInfo(node);

  // Check max constraint
  if (info.max >= 0 && info.current >= info.max) {
    return null; // max reached
  }

  // Clone the template node (deep — full subtree is preserved)
  const clone: XfaTemplateNode = {
    domType: node.domType,
    tagName: node.tagName,
    attributes: { ...node.attributes },
    children: deepCloneChildren(node.children),
    parent: node.parent,
    universal: { ...node.universal },
    properties: { ...node.properties },
    sourceOffset: -1,
    sourceLength: 0,
  };

  // Add to parent's children
  if (node.parent) {
    const name = node.universal.name ?? node.tagName;
    const idx = node.parent.children.indexOf(node);
    // Insert after the last same-named sibling
    let insertIdx = idx + 1;
    while (insertIdx < node.parent.children.length &&
           (node.parent.children[insertIdx].universal.name ?? node.parent.children[insertIdx].tagName) === name) {
      insertIdx++;
    }
    node.parent.children.splice(insertIdx, 0, clone);
    clone.parent = node.parent;
  }

  // Create corresponding data node at the correct nested position
  const dataPath = buildDataPath(node);
  const parentDataPath = dataPath.substring(0, dataPath.lastIndexOf('.'));
  const parentDataNode = parentDataPath
    ? (findByPath(dataRoot, parentDataPath) ?? dataRoot)
    : dataRoot;
  const dataNode = addChild(parentDataNode, node.universal.name ?? node.tagName);

  // Initialize child data nodes for fields
  initializeDataChildren(node, dataNode, dataRoot);

  return { templateNode: clone, dataNode };
}

/**
 * Remove an instance of a repeating subform.
 */
export function removeInstance(
  node: XfaTemplateNode,
  instanceIndex: number,
  dataRoot: XfaDataNode,
): boolean {
  const info = getOccurrenceInfo(node);

  // Check min constraint
  if (info.current <= info.min) {
    return false; // min reached
  }

  if (!node.parent) return false;
  const name = node.universal.name ?? node.tagName;
  const siblings = node.parent.children.filter(c =>
    (c.universal.name ?? c.tagName) === name,
  );

  if (instanceIndex < 0 || instanceIndex >= siblings.length) return false;

  const target = siblings[instanceIndex];
  node.parent.children.splice(node.parent.children.indexOf(target), 1);

  // Remove corresponding data node
  const dataPath = buildDataPath(target);
  const indexedPath = instanceIndex > 0 ? `${dataPath}[${instanceIndex}]` : dataPath;
  const dataNode = findByPath(dataRoot, indexedPath);
  if (dataNode) removeNode(dataNode);

  return true;
}

/**
 * Move an instance from one position to another.
 */
export function moveInstance(
  node: XfaTemplateNode,
  fromIndex: number,
  toIndex: number,
): boolean {
  if (!node.parent) return false;
  const name = node.universal.name ?? node.tagName;
  const siblings = node.parent.children.filter(c =>
    (c.universal.name ?? c.tagName) === name,
  );

  if (fromIndex < 0 || fromIndex >= siblings.length) return false;
  if (toIndex < 0 || toIndex >= siblings.length) return false;

  const target = siblings[fromIndex];
  node.parent.children.splice(node.parent.children.indexOf(target), 1);

  const dest = siblings[toIndex];
  const destIdx = node.parent.children.indexOf(dest);
  node.parent.children.splice(destIdx + (toIndex > fromIndex ? 1 : 0), 0, target);

  return true;
}

// ---------------------------------------------------------------------------
// Data-driven expansion
// ---------------------------------------------------------------------------

/**
 * Expand a repeating subform based on data occurrences.
 * For each data occurrence, a template instance is created.
 */
export function expandFromData(
  node: XfaTemplateNode,
  dataRoot: XfaDataNode,
): XfaTemplateNode[] {
  const info = getOccurrenceInfo(node);
  if (info.max === 1 && info.min === 1) return [node]; // not repeating

  const dataPath = buildDataPath(node);
  const allInstances = findAllByPath(dataRoot, dataPath);

  if (allInstances.length === 0) {
    // No data — return just the original node
    return [node];
  }

  // Data-driven: create instances for each data occurrence
  const instances: XfaTemplateNode[] = [];
  const count = allInstances.length;
  const maxInstances = info.max < 0 ? count : info.max;

  for (let i = 0; i < Math.min(count, maxInstances); i++) {
    if (i === 0) {
      instances.push(node);
    } else {
      const clone: XfaTemplateNode = {
        domType: node.domType,
        tagName: node.tagName,
        attributes: { ...node.attributes },
        children: deepCloneChildren(node.children),
        parent: node.parent,
        universal: { ...node.universal },
        properties: { ...node.properties },
        sourceOffset: -1,
        sourceLength: 0,
      };
      instances.push(clone);

      // Insert clone into parent tree after the last same-named sibling
      if (node.parent) {
        const name = node.universal.name ?? node.tagName;
        let insertIdx = node.parent.children.indexOf(node);
        while (insertIdx < node.parent.children.length - 1 &&
               (node.parent.children[insertIdx + 1].universal.name ?? node.parent.children[insertIdx + 1].tagName) === name) {
          insertIdx++;
        }
        node.parent.children.splice(insertIdx + 1, 0, clone);
      }
    }
  }

  // Remove excess template instances if data has fewer
  if (node.parent) {
    const name = node.universal.name ?? node.tagName;
    while (true) {
      const siblings = node.parent.children.filter(c =>
        (c.universal.name ?? c.tagName) === name,
      );
      if (siblings.length <= maxInstances || siblings.length <= info.min) break;
      const excess = siblings[siblings.length - 1];
      const idx = node.parent.children.indexOf(excess);
      if (idx >= 0) node.parent.children.splice(idx, 1);
    }
  }

  return instances;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function deepCloneChildren(children: XfaTemplateNode[]): XfaTemplateNode[] {
  return children.map(child => ({
    ...child,
    parent: null,
    children: deepCloneChildren(child.children),
    universal: { ...child.universal },
    properties: { ...child.properties },
  }));
}

function buildDataPath(node: XfaTemplateNode): string {
  const parts: string[] = [];
  let current: XfaTemplateNode | null = node;
  while (current) {
    const name = current.universal.name;
    if (name) {
      if (current.parent) {
        const siblings = current.parent.children.filter(s => s.universal.name === name);
        const idx = siblings.indexOf(current);
        parts.unshift(idx > 0 ? `${name}[${idx}]` : name);
      }
    }
    current = current.parent;
  }
  return parts.join('.');
}

function initializeDataChildren(
  templateNode: XfaTemplateNode,
  dataParent: XfaDataNode,
  dataRoot: XfaDataNode,
): void {
  for (const child of templateNode.children) {
    if (child.domType === 'field') {
      const name = child.universal.name ?? child.tagName;
      addChild(dataParent, name, '');
    } else if (child.domType === 'subform') {
      const name = child.universal.name ?? child.tagName;
      const subData = addChild(dataParent, name);
      initializeDataChildren(child, subData, dataRoot);
    }
  }
}
