/**
 * XFA Layout Engine per §8.
 *
 * Box model layout computation:
 * - margin → border → padding → content
 * - Container layouts: position, tb, lr-tb, rl-tb, row, table
 * - Growth algorithm for dynamic content
 * - Pagination (page break detection)
 *
 * Produces an XfaLayoutBox tree from an XfaTemplateDom tree.
 */

import type { XfaTemplateNode, XfaLayoutBox, XfaMeasurement } from './xfa-types';
import { findChild, findChildren } from './xfa-template-parser';
import { parseMeasurement, measurementToPoints } from './xfa-measurements';

// ---------------------------------------------------------------------------
// Layout computation
// ---------------------------------------------------------------------------

export interface LayoutOptions {
  /** Available width in points. Default: 612 (US Letter width). */
  availableWidth?: number;
  /** Available height in points. Default: 792 (US Letter height). */
  availableHeight?: number;
  /** DPI for px→pt conversion. Default: 72. */
  dpi?: number;
  /** Whether to include hidden nodes in layout. Default: false. */
  includeHidden?: boolean;
}

/**
 * Compute the layout for a template DOM tree.
 * Returns the root layout box.
 */
export function computeLayout(
  rootNode: XfaTemplateNode,
  options: LayoutOptions = {},
): XfaLayoutBox {
  const pageWidth = options.availableWidth ?? 612;
  const pageHeight = options.availableHeight ?? 792;

  return layoutNode(rootNode, {
    x: 0, y: 0,
    width: pageWidth, height: pageHeight,
    availableWidth: pageWidth, availableHeight: pageHeight,
    options,
  });
}

// ---------------------------------------------------------------------------
// Internal layout context
// ---------------------------------------------------------------------------

interface LayoutContext {
  x: number;
  y: number;
  width: number;
  height: number;
  availableWidth: number;
  availableHeight: number;
  options: LayoutOptions;
}

// ---------------------------------------------------------------------------
// Node layout
// ---------------------------------------------------------------------------

function layoutNode(node: XfaTemplateNode, ctx: LayoutContext): XfaLayoutBox {
  const layout = node.attributes['layout'] ?? 'tb';
  const presence = node.attributes['presence'] ?? 'visible';

  if (presence === 'hidden' && !ctx.options.includeHidden) {
    return makeHiddenBox(node);
  }

  // Resolve explicit dimensions
  const w = parseDim(node.attributes['w'] ?? node.attributes['minW'], ctx.options);
  const h = parseDim(node.attributes['h'] ?? node.attributes['minH'], ctx.options);
  const x = parseDim(node.attributes['x'], ctx.options);
  const y = parseDim(node.attributes['y'], ctx.options);

  // Resolve margin
  const marginChild = findChild(node, 'margin');
  const margin = marginChild ? resolveInsets(marginChild.attributes, ctx.options)
    : { top: 0, right: 0, bottom: 0, left: 0 };

  // Resolve padding
  const paddingChild = findChild(node, 'padding');
  const padding = paddingChild ? resolveInsets(paddingChild.attributes, ctx.options)
    : { top: 0, right: 0, bottom: 0, left: 0 };

  // Resolve border
  const borderChild = findChild(node, 'border');
  const border = borderChild ? resolveBorderWidth(borderChild, ctx.options)
    : { top: 0, right: 0, bottom: 0, left: 0 };

  // Content area
  const contentW = (w ?? ctx.availableWidth) - margin.left - margin.right - padding.left - padding.right - border.left - border.right;
  const contentH = h != null ? h - margin.top - margin.bottom - padding.top - padding.bottom - border.top - border.bottom : null;

  // Position
  const boxX = ctx.x + margin.left + border.left + padding.left;
  const boxY = ctx.y + margin.top + border.top + padding.top;

  // Layout children based on container layout type
  const childCtx: LayoutContext = {
    x: boxX,
    y: boxY,
    width: Math.max(0, contentW),
    height: Math.max(0, contentH ?? ctx.availableHeight),
    availableWidth: Math.max(0, contentW),
    availableHeight: contentH != null ? Math.max(0, contentH) : ctx.availableHeight,
    options: ctx.options,
  };

  const children = layoutChildren(node, childCtx, layout);

  // Compute actual height from children if not explicit
  let actualHeight = h ?? 0;
  if (h == null || layout === 'tb') {
    const maxChildBottom = children.reduce((max, child) =>
      Math.max(max, child.y + child.height + padding.bottom + border.bottom), 0);
    actualHeight = maxChildBottom - ctx.y;
  }

  let actualWidth = w ?? ctx.availableWidth;

  // Check overflow
  const overflowed = actualHeight > ctx.availableHeight;
  const pageBreak = overflowed;

  return {
    node,
    x: boxX,
    y: boxY,
    width: actualWidth,
    height: actualHeight,
    margin,
    padding,
    border,
    children,
    overflowed,
    pageBreak,
  };
}

// ---------------------------------------------------------------------------
// Children layout by container type
// ---------------------------------------------------------------------------

function layoutChildren(
  parent: XfaTemplateNode,
  ctx: LayoutContext,
  layout: string,
): XfaLayoutBox[] {
  const children = parent.children.filter(c =>
    c.domType === 'field' || c.domType === 'draw' || c.domType === 'subform' ||
    c.domType === 'exclGroup' || c.domType === 'subformSet'
  );

  switch (layout) {
    case 'position':
      return layoutPositioned(children, ctx);
    case 'tb':
      return layoutTopToBottom(children, ctx);
    case 'lr-tb':
      return layoutLeftToRightTopToBottom(children, ctx);
    case 'rl-tb':
      return layoutRightToLeftTopToBottom(children, ctx);
    case 'row':
      return layoutRow(children, ctx);
    case 'table':
      return layoutTable(children, ctx);
    default:
      return layoutTopToBottom(children, ctx);
  }
}

function layoutTopToBottom(children: XfaTemplateNode[], ctx: LayoutContext): XfaLayoutBox[] {
  const boxes: XfaLayoutBox[] = [];
  let cursor = ctx.y;

  for (const child of children) {
    const childCtx = { ...ctx, y: cursor };
    const box = layoutNode(child, childCtx);
    boxes.push(box);
    cursor = box.y + box.height;
  }

  return boxes;
}

function layoutPositioned(children: XfaTemplateNode[], ctx: LayoutContext): XfaLayoutBox[] {
  return children.map(child => {
    const x = parseDim(child.attributes['x'], ctx.options) ?? 0;
    const y = parseDim(child.attributes['y'], ctx.options) ?? 0;
    const w = parseDim(child.attributes['w'], ctx.options) ?? ctx.availableWidth;
    const h = parseDim(child.attributes['h'], ctx.options);
    return layoutNode(child, {
      ...ctx,
      x: ctx.x + x,
      y: ctx.y + y,
      width: w,
      height: h ?? ctx.availableHeight,
    });
  });
}

function layoutLeftToRightTopToBottom(children: XfaTemplateNode[], ctx: LayoutContext): XfaLayoutBox[] {
  const boxes: XfaLayoutBox[] = [];
  let cursorX = ctx.x;
  let cursorY = ctx.y;
  let rowHeight = 0;

  for (const child of children) {
    const childCtx = { ...ctx, x: cursorX, y: cursorY };
    const box = layoutNode(child, childCtx);
    boxes.push(box);

    cursorX += box.width;
    rowHeight = Math.max(rowHeight, box.height);

    if (cursorX >= ctx.x + ctx.availableWidth) {
      cursorX = ctx.x;
      cursorY += rowHeight;
      rowHeight = 0;
    }
  }

  return boxes;
}

function layoutRightToLeftTopToBottom(children: XfaTemplateNode[], ctx: LayoutContext): XfaLayoutBox[] {
  // Compute LTR positions first, then mirror x-coordinates
  const boxes = layoutLeftToRightTopToBottom(children, ctx);
  const totalWidth = ctx.availableWidth;
  return boxes.map(box => ({
    ...box,
    x: (ctx.x + totalWidth) - box.x - box.width,
    children: mirrorChildrenX(box.children, ctx.x + totalWidth),
  }));
}

function layoutRow(children: XfaTemplateNode[], ctx: LayoutContext): XfaLayoutBox[] {
  const boxes: XfaLayoutBox[] = [];
  const totalWidth = ctx.availableWidth;

  // First pass: check for explicit widths
  const explicitWidths = children.map(c => parseDim(c.attributes['w'], ctx.options));
  const explicitSum: number = explicitWidths.reduce<number>((sum, w) => sum + (w ?? 0), 0);
  const autoCount = explicitWidths.filter(w => w == null).length;
  const autoWidth = autoCount > 0 ? Math.max(0, totalWidth - explicitSum) / autoCount : 0;

  let cursorX = ctx.x;
  for (let i = 0; i < children.length; i++) {
    const childWidth = explicitWidths[i] ?? autoWidth;
    const box = layoutNode(children[i], {
      ...ctx,
      x: cursorX,
      width: childWidth,
    });
    boxes.push(box);
    cursorX += childWidth;
  }

  return boxes;
}

function layoutTable(children: XfaTemplateNode[], ctx: LayoutContext): XfaLayoutBox[] {
  // Each child is treated as a row; its children are cells
  const boxes: XfaLayoutBox[] = [];
  let cursorY = ctx.y;

  // Determine number of columns from the maximum child count across all rows
  const numCols = children.reduce((max, row) =>
    Math.max(max, row.children.filter(c =>
      c.domType === 'field' || c.domType === 'draw' || c.domType === 'subform' ||
      c.domType === 'exclGroup' || c.domType === 'subformSet'
    ).length), 1);

  const colWidth = ctx.availableWidth / numCols;

  for (const row of children) {
    const rowCtx = { ...ctx, y: cursorY };
    const rowBox = layoutNode(row, rowCtx);
    boxes.push(rowBox);

    // Layout cells horizontally within the row
    const cells = row.children.filter(c =>
      c.domType === 'field' || c.domType === 'draw' || c.domType === 'subform' ||
      c.domType === 'exclGroup' || c.domType === 'subformSet'
    );

    // Override the row's children with properly positioned cell boxes
    const cellBoxes: XfaLayoutBox[] = [];
    let maxCellHeight = rowBox.height;
    for (let ci = 0; ci < cells.length; ci++) {
      const cellBox = layoutNode(cells[ci], {
        ...rowCtx,
        x: ctx.x + ci * colWidth,
        width: colWidth,
      });
      cellBoxes.push(cellBox);
      maxCellHeight = Math.max(maxCellHeight, cellBox.height);
    }
    rowBox.children = cellBoxes;
    rowBox.height = maxCellHeight;
    cursorY += maxCellHeight;
  }

  return boxes;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mirrorChildrenX(boxes: XfaLayoutBox[], totalWidth: number): XfaLayoutBox[] {
  return boxes.map(box => ({
    ...box,
    x: totalWidth - box.x - box.width,
    children: mirrorChildrenX(box.children, totalWidth),
  }));
}

function makeHiddenBox(node: XfaTemplateNode): XfaLayoutBox {
  return {
    node,
    x: 0, y: 0, width: 0, height: 0,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    border: { top: 0, right: 0, bottom: 0, left: 0 },
    children: [],
    overflowed: false,
    pageBreak: false,
  };
}

function parseDim(value: string | undefined, options: LayoutOptions): number | null {
  if (!value) return null;
  try {
    const m = parseMeasurement(value);
    if (!m) return null;
    return measurementToPoints(m);
  } catch {
    return null;
  }
}

function resolveInsets(attrs: Record<string, string>, options: LayoutOptions): { top: number; right: number; bottom: number; left: number } {
  return {
    top: parseDim(attrs['topInset'], options) ?? 0,
    right: parseDim(attrs['rightInset'], options) ?? 0,
    bottom: parseDim(attrs['bottomInset'], options) ?? 0,
    left: parseDim(attrs['leftInset'], options) ?? 0,
  };
}

function resolveBorderWidth(borderNode: XfaTemplateNode, options: LayoutOptions): { top: number; right: number; bottom: number; left: number } {
  const edges = findChildren(borderNode, 'edge');
  if (edges.length === 0) return { top: 0, right: 0, bottom: 0, left: 0 };

  const defaultThickness = parseDim(edges[0].attributes['thickness'], options) ?? 0;
  const result = { top: defaultThickness, right: defaultThickness, bottom: defaultThickness, left: defaultThickness };

  for (const edge of edges) {
    const thickness = parseDim(edge.attributes['thickness'], options) ?? defaultThickness;
    const hand = edge.attributes['hand'];
    if (hand) {
      switch (hand) {
        case 'top': result.top = thickness; break;
        case 'right': result.right = thickness; break;
        case 'bottom': result.bottom = thickness; break;
        case 'left': result.left = thickness; break;
      }
    }
  }

  // Fall back to positional indexing for edges without hand attribute
  const positional: Array<keyof typeof result> = ['top', 'right', 'bottom', 'left'];
  for (let i = 0; i < edges.length && i < 4; i++) {
    const edge = edges[i];
    if (!edge.attributes['hand']) {
      result[positional[i]] = parseDim(edge.attributes['thickness'], options) ?? defaultThickness;
    }
  }

  return result;
}
