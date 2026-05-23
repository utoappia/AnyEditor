/**
 * Pragmatic XFA flow-layout walker. Extracts positioned <field> and <draw>
 * elements from an XFA template by:
 *
 *   1. Walking the raw template XML with a small recursive descent state
 *      machine that handles split tags (newlines inside `<subform ...>`),
 *      self-closing tags (`<bind match="none"/>`), and nested subforms.
 *   2. Tracking each subform's `layout` attribute (`tb` | `lr-tb` | `position`)
 *      and accumulating x/y cursors as children are emitted.
 *   3. Resolving dimensions from `w`/`h`/`minW`/`minH` (mm/in/pt → pt).
 *
 * This sidesteps the existing xfa-template-parser/xfa-layout, which mis-parses
 * nested subforms with leading `<bind match="none"/>` siblings (frmRequestData
 * in Change Request.pdf shows `childCount: 0` even though the XML clearly has
 * descendants).
 *
 * Output: a flat list of XfaPositionedField records in PDF user-space points
 * (origin top-left of the page), suitable for FormLayer-style HTML overlay.
 */

import { parseMeasurement, measurementToPoints } from './xfa-measurements';
import type { FormField, FormFieldType } from '../types';

export interface XfaPositionedField {
  /** SOM-style binding path (e.g. "Number", "Work_Request/AffectedObjectList/AffObject[0]/Type"). */
  bindingPath: string;
  /** Field name attribute. */
  name: string;
  /** Field type from /<ui>/ child: textEdit, choiceList, dateTimeEdit, signature, button, checkButton, ... */
  ui: string;
  /** Caption text (e.g. "Number:"). */
  caption: string;
  /** Caption reserve (mm) — width allocated for caption left of field. */
  captionReservePt: number;
  /** Position relative to PAGE top-left, in PDF points. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Subform path for context (debugging). */
  subformPath: string;
  /** Optional CSS-ready text colour from <font><fill><color>. */
  fontColor?: string;
  /** Optional font size in points (from <font size="...">). */
  fontSizePt?: number;
  /** Per-edge visibility from <border><edge>. */
  edges?: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  /** Font typeface from <font typeface="...">. */
  typeface?: string;
  /** Font weight from <font weight="bold">. */
  fontWeight?: string;
  /** Paragraph horizontal align: left, center, right, justify. */
  hAlign?: string;
  /** Paragraph vertical align: top, middle, bottom. */
  vAlign?: string;
  /** Per-side margin insets in points. */
  marginPt?: { top: number; right: number; bottom: number; left: number };
  /** Caption-specific font size (typically smaller than the data font). */
  captionFontSizePt?: number;
  /** Caption-specific typeface. */
  captionTypeface?: string;
  /** Caption-specific font weight. */
  captionFontWeight?: string;
  /** Caption-specific text color. */
  captionColor?: string;
  /** Caption horizontal align (XFA captions default right of input). */
  captionHAlign?: string;
  /** Caption vertical align (XFA captions often vAlign="bottom"). */
  captionVAlign?: string;
  /** Caption marginRight in points (gap between caption and input). */
  captionMarginRightPt?: number;
  /** When this is a button that has an `<event activity="click"><submit>`,
   *  capture the submit's target URL + format so the renderer can wire
   *  a click action (e.g. mailto:... opens Send Email dialog). */
  submitAction?: { target: string; format: string };
}

/**
 * Top-level entry: walk the template XML and emit positioned fields. The
 * `availableWidth`/`Height` are the contentArea dimensions (in points).
 */
export function flowLayoutTemplate(
  templateXml: string,
  availableWidthPt: number,
  availableHeightPt: number,
  /** Page-coordinate x/y of the contentArea origin. Form flow starts here so
   *  fields land inside the contentArea inset (left/top page margin). */
  contentOriginXPt = 0,
  contentOriginYPt = 0,
): XfaPositionedField[] {
  const out: XfaPositionedField[] = [];

  // Find the root subform (under <template>). The first <subform> after
  // <template> is the form root.
  const rootSubformMatch = /<subform\b([^>]*)>/m.exec(templateXml);
  if (!rootSubformMatch) return out;
  const rootStart = rootSubformMatch.index;
  const rootBody = extractElementBody(templateXml, rootStart, 'subform');
  if (!rootBody) return out;

  walkSubform(
    rootBody.body,
    rootBody.attrs,
    [''],
    contentOriginXPt,
    contentOriginYPt,
    availableWidthPt,
    availableHeightPt,
    out,
    undefined,
    false,
  );
  return out;
}

/** Recursively walk a subform's body, emitting positioned fields. */
function walkSubform(
  body: string,
  parentAttrs: Record<string, string>,
  bindingStack: string[],
  cursorXPt: number,
  cursorYPt: number,
  availableWPt: number,
  availableHPt: number,
  out: XfaPositionedField[],
  /** Column widths inherited from a `layout="table"` parent (in points). */
  columnWidthsPt?: number[],
  /** True when an ancestor subform already drew a section border. Used to
   *  suppress nested section boxes (which produce overlapping borders and
   *  empty-cell artifacts in deeply nested LiveCycle layouts). */
  insideBorderedSection: boolean = false,
): { width: number; height: number } {
  const layout = parentAttrs.layout ?? 'tb';
  const subformName = parentAttrs.name ?? '';
  // Skip if presence is hidden
  if (parentAttrs.presence === 'hidden') return { width: 0, height: 0 };
  // Parse column widths if this subform declares them (table layout).
  let myColumnWidths: number[] | undefined;
  if (parentAttrs.columnWidths) {
    myColumnWidths = parentAttrs.columnWidths
      .split(/\s+/)
      .map(s => ptOrNull(s) ?? 0)
      .filter(n => n > 0);
  }

  // Iterate top-level children (subform, field, draw, exclGroup)
  let pos = 0;
  let xCursor = cursorXPt;
  let yCursor = cursorYPt;
  let lineHeight = 0;
  let maxWidth = 0;
  let maxBottom = 0;
  let childIndexInRow = 0;
  while (pos < body.length) {
    const tagOpen = findNextTag(body, pos);
    if (!tagOpen) break;
    const elName = tagOpen.name;

    // pageSet / pageArea: master-page wrappers. Their direct child draws
    // and fields use PAGE-ABSOLUTE coordinates (e.g. footer at
    // y=286.813mm in a 297mm page). Walk them with cursor reset to
    // (0,0) so their explicit x/y attributes land on the page itself,
    // not relative to whatever cursor the form-content flow has
    // accumulated. Don't advance the parent cursor afterwards.
    if (elName === 'pageSet' || elName === 'pageArea') {
      const elBody = extractElementBody(body, tagOpen.index, elName);
      if (!elBody) { pos = tagOpen.afterTag; continue; }
      walkSubform(
        elBody.body,
        { ...elBody.attrs, layout: elName === 'pageArea' ? 'position' : (elBody.attrs.layout ?? 'tb') },
        bindingStack,
        0,
        0,
        availableWPt,
        availableHPt,
        out,
        undefined,
        insideBorderedSection,
      );
      pos = elBody.afterClose;
      continue;
    }

    // <area> — an absolute-positioning container. The area's own x/y
    // place it relative to its parent's cursor, and its children
    // position themselves relative to the area origin (0,0) with
    // 'position' layout. Critical for forms like CRA TD1 that wrap
    // grouped fields (SIN comb, date-of-birth, etc.) in named areas
    // with explicit x/y instead of relying on flow.
    if (elName === 'area') {
      const elBody = extractElementBody(body, tagOpen.index, elName);
      if (!elBody) { pos = tagOpen.afterTag; continue; }
      const areaX = ptOrNull(elBody.attrs.x) ?? 0;
      const areaY = ptOrNull(elBody.attrs.y) ?? 0;
      walkSubform(
        elBody.body,
        { ...elBody.attrs, layout: 'position' },
        bindingStack,
        cursorXPt + areaX,
        cursorYPt + areaY,
        availableWPt,
        availableHPt,
        out,
        undefined,
        insideBorderedSection,
      );
      pos = elBody.afterClose;
      continue;
    }

    if (elName === 'subform' || elName === 'field' || elName === 'draw' || elName === 'exclGroup' || elName === 'subformSet') {
      // Read this element's attrs and body
      const elBody = extractElementBody(body, tagOpen.index, elName);
      if (!elBody) { pos = tagOpen.afterTag; continue; }

      const attrs = elBody.attrs;
      // Skip elements with presence="hidden" — the spec removes them
      // from layout. Don't skip `invisible` ones, though: row-level
      // attachment icons (bmpRowAttachment) ship with presence="invisible"
      // and rely on a `<event activity="initialize">` script to flip
      // them to visible when the bound dataset has a Filename. We don't
      // execute XFA scripts, so we render them regardless and let the
      // image content + alpha do the right thing.
      if (attrs.presence === 'hidden') {
        pos = elBody.afterClose;
        continue;
      }
      const w = ptOrNull(attrs.w ?? attrs.minW);
      // Distinguish explicit `h` from `minH`: an explicit `h` is fixed,
      // but `minH` is a floor — the container should grow to its actual
      // content height when content exceeds the minimum. Treating
      // `minH` as a hard height bakes in unwanted bottom whitespace
      // (e.g. a 42mm signature subform with only 26mm of content).
      const h = ptOrNull(attrs.h);
      const minH = ptOrNull(attrs.minH);

      if (elName === 'field' || elName === 'draw') {
        // In 'row' layout under a table parent, the row's own
        // <columnWidths> from the table is authoritative — it overrides
        // any per-cell `w` attribute on the field/draw. Without this,
        // header rows and data rows of the same table can resolve to
        // different cell widths because each declared its own field
        // widths separately.
        let columnW: number | null = null;
        if (layout === 'row' && columnWidthsPt && columnWidthsPt.length > 0) {
          const colIdx = childIndexInRow++;
          if (colIdx < columnWidthsPt.length) columnW = columnWidthsPt[colIdx];
        }
        const childW = columnW ?? w ?? 0;
        const childH = h ?? minH ?? 8 * 2.83465; // default 8mm
        const explicitX = ptOrNull(attrs.x);
        const explicitY = ptOrNull(attrs.y);
        // Per XFA spec, explicit x/y overrides flow ONLY in 'position'
        // layouts and in non-flow parents (default 'tb'). For 'row' /
        // 'lr-tb' / 'table' layouts, explicit x/y values are usually
        // nominal "0,0" template noise and the cursor flow rules apply.
        const hasAbsolute = explicitX != null && explicitY != null &&
          layout !== 'row' && layout !== 'lr-tb' && layout !== 'table';
        let fieldX, fieldY;
        if (hasAbsolute || layout === 'position') {
          fieldX = (explicitX ?? 0) + cursorXPt;
          fieldY = (explicitY ?? 0) + cursorYPt;
          // XFA anchorType: explicit x/y refer to the named anchor of
          // the bounding box, not the top-left. Adjust so we always
          // store the top-left in (fieldX, fieldY). Without this,
          // images and draws with `anchorType="middleCenter"` (used
          // for centered icons in fixed-size cells) overflow past
          // their column on the right and bottom.
          const anchor = attrs.anchorType;
          if (anchor) {
            if (/^middle/.test(anchor)) fieldY -= childH / 2;
            else if (/^bottom/.test(anchor)) fieldY -= childH;
            if (/Center$/.test(anchor)) fieldX -= childW / 2;
            else if (/Right$/.test(anchor)) fieldX -= childW;
          }
        } else if (layout === 'lr-tb' || layout === 'row') {
          if (layout === 'lr-tb' && xCursor + childW > cursorXPt + availableWPt + 0.1) {
            xCursor = cursorXPt;
            yCursor += lineHeight;
            lineHeight = 0;
          }
          fieldX = xCursor;
          fieldY = yCursor;
          xCursor += childW;
          lineHeight = Math.max(lineHeight, childH);
        } else {
          // tb (default) and 'table' (rows stack vertically)
          fieldX = cursorXPt;
          fieldY = yCursor;
          yCursor += childH;
        }
        if (elName === 'field') {
          const captionInfo = extractCaption(elBody.body);
          const fontInfo = extractDrawFont(elBody.body);
          const paraInfo = extractDrawPara(elBody.body);
          const marginInfo = extractFieldMargin(elBody.body);
          const fieldEdges = extractFieldEdges(elBody.body) ?? undefined;
          // Pull the submit action off the click event if present —
          // XFA: <event activity="click"><submit format="..." target="..."/></event>
          const submitMatch = /<event\b[^>]*activity="click"[^>]*>[\s\S]*?<submit\b([\s\S]*?)\/?>(?:\s*<\/submit\s*>)?[\s\S]*?<\/event\s*>/.exec(elBody.body);
          let submitAction: { target: string; format: string } | undefined;
          if (submitMatch) {
            const subAttrs = submitMatch[1];
            const target = /\btarget="([^"]*)"/.exec(subAttrs)?.[1];
            const format = /\bformat="([^"]*)"/.exec(subAttrs)?.[1] ?? 'xml';
            if (target) submitAction = { target, format };
          }
          const pathParts = bindingStack.filter(Boolean).concat(attrs.name ?? '').filter(Boolean);
          out.push({
            bindingPath: pathParts.join('/'),
            name: attrs.name ?? '',
            ui: extractUiKind(elBody.body),
            submitAction,
            caption: captionInfo.text,
            captionReservePt: captionInfo.reservePt,
            x: fieldX,
            y: fieldY,
            w: childW,
            h: childH,
            subformPath: bindingStack.filter(Boolean).join('/'),
            fontColor: fontInfo.color,
            fontSizePt: fontInfo.sizePt,
            edges: fieldEdges,
            typeface: fontInfo.typeface,
            fontWeight: fontInfo.weight,
            hAlign: paraInfo.hAlign,
            vAlign: paraInfo.vAlign,
            marginPt: marginInfo,
            captionFontSizePt: captionInfo.fontSizePt,
            captionTypeface: captionInfo.typeface,
            captionFontWeight: captionInfo.fontWeight,
            captionColor: captionInfo.color,
            captionHAlign: captionInfo.hAlign,
            captionVAlign: captionInfo.vAlign,
            captionMarginRightPt: captionInfo.marginRightPt,
          });
        } else if (elName === 'draw') {
          // <draw> can contain static text, images, or filled rectangles.
          const drawText = extractDrawText(elBody.body);
          const drawImg = extractDrawImage(elBody.body);
          const drawFill = extractDrawFill(elBody.body);
          if (drawImg) {
            out.push({
              bindingPath: '__image__/' + (attrs.name ?? ''),
              name: '__image__',
              ui: 'image',
              caption: drawImg, // data URI
              captionReservePt: 0,
              x: fieldX,
              y: fieldY,
              w: childW,
              h: childH,
              subformPath: bindingStack.filter(Boolean).join('/'),
            });
          } else if (drawText) {
            const fontInfo = extractDrawFont(elBody.body);
            const paraInfo = extractDrawPara(elBody.body);
            out.push({
              bindingPath: '__draw__/' + (attrs.name ?? ''),
              name: '__draw__',
              ui: 'staticText',
              caption: drawText,
              captionReservePt: childW, // entire field is the caption
              x: fieldX,
              y: fieldY,
              w: childW,
              h: childH,
              subformPath: bindingStack.filter(Boolean).join('/'),
              fontColor: fontInfo.color,
              fontSizePt: fontInfo.sizePt,
              typeface: fontInfo.typeface,
              fontWeight: fontInfo.weight,
              hAlign: paraInfo.hAlign,
              vAlign: paraInfo.vAlign,
            });
          } else if (drawFill) {
            out.push({
              bindingPath: '__rect__/' + (attrs.name ?? ''),
              name: '__rect__',
              ui: 'rect',
              caption: drawFill, // hex color
              captionReservePt: 0,
              x: fieldX,
              y: fieldY,
              w: childW,
              h: childH,
              subformPath: bindingStack.filter(Boolean).join('/'),
            });
          }
        }
        maxBottom = Math.max(maxBottom, fieldY + childH);
        maxWidth = Math.max(maxWidth, fieldX + childW);
      } else if (elName === 'subform' || elName === 'exclGroup' || elName === 'subformSet') {
        const explicitBorder = subformHasDirectBorder(elBody.body);
        // Render a section box only on the OUTERMOST subform with an
        // explicit <border>. LiveCycle forms (e.g. Change Request)
        // declare borders at every layout level, which produces
        // overlapping double/triple borders and visible empty-cell
        // strips between rows. Suppress all but the outermost.
        const subformHasBorder = explicitBorder && !insideBorderedSection;
        // Recurse. Compute child position via flow rules.
        // In 'row' layout the parent table's <columnWidths> overrides
        // any per-cell w (see field/draw branch above).
        let columnW: number | null = null;
        if (layout === 'row' && columnWidthsPt && columnWidthsPt.length > 0) {
          const colIdx = childIndexInRow++;
          if (colIdx < columnWidthsPt.length) columnW = columnWidthsPt[colIdx];
        }
        const childW = columnW ?? w ?? availableWPt;
        const explicitX = ptOrNull(attrs.x);
        const explicitY = ptOrNull(attrs.y);
        const subformHasAbsolute = explicitX != null && explicitY != null &&
          layout !== 'row' && layout !== 'lr-tb' && layout !== 'table';
        let childX, childY;
        if (layout === 'position' || subformHasAbsolute) {
          childX = (explicitX ?? 0) + cursorXPt;
          childY = (explicitY ?? 0) + cursorYPt;
          // Honor anchorType for subforms too (rare but spec-allowed).
          const anchor = attrs.anchorType;
          if (anchor) {
            const subH = h ?? minH ?? 0;
            if (/^middle/.test(anchor)) childY -= subH / 2;
            else if (/^bottom/.test(anchor)) childY -= subH;
            if (/Center$/.test(anchor)) childX -= childW / 2;
            else if (/Right$/.test(anchor)) childX -= childW;
          }
        } else if (layout === 'lr-tb' || layout === 'row') {
          if (layout === 'lr-tb' && xCursor + childW > cursorXPt + availableWPt + 0.1 && xCursor > cursorXPt) {
            xCursor = cursorXPt;
            yCursor += lineHeight;
            lineHeight = 0;
          }
          childX = xCursor;
          childY = yCursor;
        } else {
          // tb (default) or table (rows stacked)
          childX = cursorXPt;
          childY = yCursor;
        }
        const childName = attrs.name ?? '';
        const newStack = [...bindingStack, childName];
        // Pass our table columnWidths down to row children only.
        const childColumnWidths = layout === 'table' ? myColumnWidths : undefined;
        // Save the index where this subform's box should be inserted (so
        // it sits BEHIND its content in DOM order, which means it MUST
        // appear earlier in the array). We push a placeholder now and
        // update it after the recursion when bounds are known.
        const boxIndex = subformHasBorder ? out.length : -1;
        if (subformHasBorder) {
          out.push({
            bindingPath: '__box__/' + childName,
            name: '__box__',
            ui: 'sectionBox',
            caption: '',
            captionReservePt: 0,
            x: childX, y: childY, w: childW, h: 1,
            subformPath: bindingStack.filter(Boolean).join('/'),
          });
        }
        const result = walkSubform(
          elBody.body,
          attrs,
          newStack,
          childX,
          childY,
          childW,
          availableHPt,
          out,
          childColumnWidths,
          insideBorderedSection || subformHasBorder,
        );
        // When only minH is given, take whichever of (minH, content) is
        // larger so the box grows naturally to fit its content.
        const resolvedH = h ?? (minH != null ? Math.max(minH, result.height) : result.height);
        if (boxIndex >= 0) {
          out[boxIndex].h = resolvedH;
          out[boxIndex].w = w ?? result.width;
        }
        const usedH = resolvedH;
        // When this child sat in a `row` layout cell whose width came from
        // the parent table's <columnWidths>, advance the row cursor by that
        // assigned column width — NOT by the child's actual content size.
        // Otherwise content that overflows its column (e.g. an icon
        // positioned with explicit x past the column's end) shoves
        // subsequent cells out of alignment with the header row.
        const usedW = w ?? (columnW != null ? columnW : result.width);
        if (layout === 'position') {
          // No cursor change for absolute positioning
        } else if (layout === 'lr-tb' || layout === 'row') {
          xCursor += usedW;
          lineHeight = Math.max(lineHeight, usedH);
        } else {
          // tb / table — rows stack vertically
          yCursor += usedH;
        }
        maxBottom = Math.max(maxBottom, childY + usedH);
        maxWidth = Math.max(maxWidth, childX + usedW);
      }

      pos = elBody.afterClose;
    } else {
      pos = tagOpen.afterTag;
    }
  }
  // Return RELATIVE width/height: subtract the cursor origin so callers
  // can use the result as a delta to advance their own cursor. Returning
  // absolute coordinates here makes the parent's `xCursor += result.width`
  // jump by far more than the child actually consumed (manifested as
  // 44px gaps between table cells).
  return {
    width: Math.max(0, maxWidth - cursorXPt),
    height: Math.max(0, maxBottom - cursorYPt),
  };
}

/** Convert a measurement string ("12mm", "9pt") to PDF points, or null. */
function ptOrNull(value: string | undefined): number | null {
  if (!value) return null;
  try {
    const m = parseMeasurement(value);
    return measurementToPoints(m);
  } catch {
    return null;
  }
}

/** Find the next `<elementName ...>` opening tag in `xml` starting at `from`. */
function findNextTag(xml: string, from: number): { name: string; index: number; afterTag: number } | null {
  while (from < xml.length) {
    const lt = xml.indexOf('<', from);
    if (lt < 0) return null;
    // Skip comments / processing instructions / closing tags
    if (xml[lt + 1] === '!' || xml[lt + 1] === '?' || xml[lt + 1] === '/') {
      const close = xml.indexOf('>', lt);
      if (close < 0) return null;
      from = close + 1;
      continue;
    }
    // Read name up to whitespace, '>', or '/'
    let i = lt + 1;
    while (i < xml.length && /[A-Za-z0-9_:-]/.test(xml[i])) i++;
    const name = xml.slice(lt + 1, i);
    const tagEnd = findTagEnd(xml, lt);
    return { name, index: lt, afterTag: tagEnd + 1 };
  }
  return null;
}

/** Locate the matching `>` of a tag starting at `<` index, skipping over quoted attrs. */
function findTagEnd(xml: string, lt: number): number {
  let i = lt + 1;
  while (i < xml.length) {
    const c = xml[i];
    if (c === '"' || c === "'") {
      const end = xml.indexOf(c, i + 1);
      if (end < 0) return xml.length - 1;
      i = end + 1;
      continue;
    }
    if (c === '>') return i;
    i++;
  }
  return xml.length - 1;
}

/**
 * Given an opening tag at `from`, parse its attributes and body. Handles
 * self-closing tags (returning empty body). For non-self-closing, finds the
 * matching `</name>` close, allowing whitespace before `>` (XFA's "split-tag"
 * formatting).
 */
function extractElementBody(
  xml: string,
  from: number,
  name: string,
): { attrs: Record<string, string>; body: string; afterClose: number } | null {
  if (xml[from] !== '<') return null;
  const tagEnd = findTagEnd(xml, from);
  if (tagEnd < 0) return null;
  const tagInner = xml.slice(from + 1 + name.length, tagEnd);
  const selfClosing = /\/\s*$/.test(tagInner);
  const attrs = parseAttrs(tagInner);
  if (selfClosing) {
    return { attrs, body: '', afterClose: tagEnd + 1 };
  }
  // Find matching close: </name allowing trailing whitespace before >
  let depth = 1;
  let i = tagEnd + 1;
  const openRe = new RegExp(`<${name}\\b`, 'g');
  const closeRe = new RegExp(`</${name}\\s*>`, 'g');
  while (i < xml.length) {
    openRe.lastIndex = i;
    closeRe.lastIndex = i;
    const open = openRe.exec(xml);
    const close = closeRe.exec(xml);
    if (!close) return null;
    if (open && open.index < close.index) {
      // Nested same-name element — skip past its close.
      const innerEnd = findTagEnd(xml, open.index);
      const innerTagInner = xml.slice(open.index + 1 + name.length, innerEnd);
      if (/\/\s*$/.test(innerTagInner)) {
        i = innerEnd + 1; // self-closing nested
      } else {
        depth++;
        i = innerEnd + 1;
      }
    } else {
      depth--;
      if (depth === 0) {
        const body = xml.slice(tagEnd + 1, close.index);
        return { attrs, body, afterClose: closeRe.lastIndex };
      }
      i = closeRe.lastIndex;
    }
  }
  return null;
}

/** Parse `name="value"` attributes from a tag's inner text. */
function parseAttrs(tagInner: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(\w[\w:-]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(tagInner))) {
    out[m[1]] = m[2];
  }
  return out;
}

/** Extract the UI kind from a field's body (e.g. "textEdit", "choiceList"). */
function extractUiKind(fieldBody: string): string {
  const uiBody = extractElementBody(fieldBody, fieldBody.indexOf('<ui'), 'ui');
  if (!uiBody) return 'textEdit';
  const tag = findNextTag(uiBody.body, 0);
  let name = tag?.name ?? 'textEdit';
  // Detect multiLine textEdit → return 'textArea' so the renderer uses <textarea>.
  if (name === 'textEdit' && /multiLine="1"/.test(uiBody.body)) {
    name = 'textArea';
  }
  return name;
}

/** Extract text content from a <draw> body. <draw> stores static text in
 *  `<value><text>...</text></value>` (or `<value><exData>...</exData></value>`
 *  for rich text). Returns the plain-text version, stripped of HTML.
 */
function extractDrawText(drawBody: string): string {
  const valueIdx = drawBody.indexOf('<value');
  if (valueIdx < 0) return '';
  const val = extractElementBody(drawBody, valueIdx, 'value');
  if (!val) return '';
  // Plain text variant
  const textMatch = /<text\b[^>]*>([\s\S]*?)<\/text\s*>/.exec(val.body);
  if (textMatch) return decodeBasicEntities(textMatch[1].trim());
  // Rich-text exData with embedded HTML body. Preserve paragraph breaks
  // (each <p> becomes a line) so multi-paragraph footers render correctly.
  const exData = /<exData\b[^>]*>([\s\S]*?)<\/exData\s*>/.exec(val.body);
  if (exData) {
    const html = exData[1];
    // Split on </p> to preserve paragraph boundaries, strip remaining tags,
    // collapse whitespace within each paragraph, and rejoin with newlines.
    const lines = html
      .split(/<\/p\s*>/i)
      .map((seg) => seg.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
      .filter((s) => s.length > 0);
    return decodeBasicEntities(lines.join('\n'));
  }
  return '';
}

function decodeBasicEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

/**
 * True iff the subform body contains a <border> element that is a direct
 * child (not nested inside a <field>, <ui>, <draw>, etc). Walks top-level
 * children of the body and checks each for elName === 'border'.
 */
function subformHasDirectBorder(body: string): boolean {
  let pos = 0;
  while (pos < body.length) {
    const tag = findNextTag(body, pos);
    if (!tag) break;
    if (tag.name === 'border') return true;
    // Skip past the entire element (handles nesting via extractElementBody).
    const elBody = extractElementBody(body, tag.index, tag.name);
    if (!elBody) { pos = tag.afterTag; continue; }
    pos = elBody.afterClose;
  }
  return false;
}

/** Extract a base64 image from a <draw> body. Returns a data URI or null. */
function extractDrawImage(drawBody: string): string | null {
  const valueIdx = drawBody.indexOf('<value');
  if (valueIdx < 0) return null;
  const val = extractElementBody(drawBody, valueIdx, 'value');
  if (!val) return null;
  const imgIdx = val.body.indexOf('<image');
  if (imgIdx < 0) return null;
  const img = extractElementBody(val.body, imgIdx, 'image');
  if (!img) return null;
  // contentType="image/JPG" → image/jpeg in data URI
  let mime = (img.attrs.contentType ?? 'image/jpeg').toLowerCase();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  // Strip whitespace/newlines from base64 body.
  const b64 = img.body.replace(/\s+/g, '');
  if (!b64) return null;
  return `data:${mime};base64,${b64}`;
}

/**
 * Extract per-edge visibility from a <border> element body. XFA edges
 * appear in document order; the canonical interpretation is:
 *   1 edge → all four sides
 *   2 edges → 1=top+bottom, 2=left+right
 *   3 edges → 1=top, 2=left+right, 3=bottom
 *   4 edges → top, right, bottom, left
 * Returns the per-side visibility map.
 */
function parseBorderEdges(borderBody: string): { top: boolean; right: boolean; bottom: boolean; left: boolean } {
  const edges: Array<{ visible: boolean }> = [];
  let pos = 0;
  while (pos < borderBody.length) {
    const tag = findNextTag(borderBody, pos);
    if (!tag) break;
    if (tag.name === 'edge') {
      const elBody = extractElementBody(borderBody, tag.index, 'edge');
      if (!elBody) { pos = tag.afterTag; continue; }
      const presence = elBody.attrs.presence ?? 'visible';
      edges.push({ visible: presence !== 'hidden' });
      pos = elBody.afterClose;
    } else {
      const elBody = extractElementBody(borderBody, tag.index, tag.name);
      pos = elBody?.afterClose ?? tag.afterTag;
    }
  }
  if (edges.length === 0) return { top: true, right: true, bottom: true, left: true };
  if (edges.length === 1) {
    const v = edges[0].visible;
    return { top: v, right: v, bottom: v, left: v };
  }
  if (edges.length === 2) {
    return { top: edges[0].visible, bottom: edges[0].visible, left: edges[1].visible, right: edges[1].visible };
  }
  if (edges.length === 3) {
    return { top: edges[0].visible, left: edges[1].visible, right: edges[1].visible, bottom: edges[2].visible };
  }
  // 4 edges: top, right, bottom, left.
  return { top: edges[0].visible, right: edges[1].visible, bottom: edges[2].visible, left: edges[3].visible };
}

/** Extract field-level edges from a field body's <border> (NOT inside <ui>). */
function extractFieldEdges(fieldBody: string): { top: boolean; right: boolean; bottom: boolean; left: boolean } | null {
  // Find <border> that's a direct child of the field (not inside <ui>).
  // <ui><textEdit><border>...</border></textEdit></ui> — that's the UI border.
  // <border>...</border> as a direct child of <field> — that's the field border.
  // Walk top-level children of fieldBody and look for <border>.
  let pos = 0;
  while (pos < fieldBody.length) {
    const tag = findNextTag(fieldBody, pos);
    if (!tag) break;
    if (tag.name === 'border') {
      const elBody = extractElementBody(fieldBody, tag.index, 'border');
      if (!elBody) { pos = tag.afterTag; continue; }
      // Check if presence="hidden" on the <border> itself
      if (elBody.attrs.presence === 'hidden') return { top: false, right: false, bottom: false, left: false };
      return parseBorderEdges(elBody.body);
    }
    const elBody = extractElementBody(fieldBody, tag.index, tag.name);
    pos = elBody?.afterClose ?? tag.afterTag;
  }
  // No top-level <border> on the field — check inside <ui>.
  const uiIdx = fieldBody.indexOf('<ui');
  if (uiIdx >= 0) {
    const ui = extractElementBody(fieldBody, uiIdx, 'ui');
    if (ui) {
      // Walk one level into ui's children
      let p = 0;
      while (p < ui.body.length) {
        const tag = findNextTag(ui.body, p);
        if (!tag) break;
        const sub = extractElementBody(ui.body, tag.index, tag.name);
        if (!sub) { p = tag.afterTag; continue; }
        // The first non-property child (e.g. <textEdit>) may have a <border>
        const borderInner = sub.body.indexOf('<border');
        if (borderInner >= 0) {
          const borderEl = extractElementBody(sub.body, borderInner, 'border');
          if (borderEl) {
            if (borderEl.attrs.presence === 'hidden') return { top: false, right: false, bottom: false, left: false };
            return parseBorderEdges(borderEl.body);
          }
        }
        p = sub.afterClose;
      }
    }
  }
  return null;
}

/**
 * Locate the index of a tag that is a DIRECT top-level child of `body`. This
 * is critical because XFA fields embed the same tag names (`<font>`, `<para>`,
 * `<margin>`) inside nested elements (`<caption>`, `<ui>`, etc.) — picking
 * those up gives wrong results (e.g. caption hAlign="right" applied to the
 * data text). Returns the start index of the matching tag, or -1.
 */
function findDirectChildTag(body: string, name: string): number {
  let pos = 0;
  while (pos < body.length) {
    const tag = findNextTag(body, pos);
    if (!tag) break;
    if (tag.name === name) return tag.index;
    const elBody = extractElementBody(body, tag.index, tag.name);
    pos = elBody?.afterClose ?? tag.afterTag;
  }
  return -1;
}

/** Extract <font> typeface + color + size from a <draw>/<field> body's
 *  DIRECT child <font> (not the one nested inside <caption>/<ui>). */
function extractDrawFont(body: string): { color?: string; sizePt?: number; typeface?: string; weight?: string } {
  const fontIdx = findDirectChildTag(body, 'font');
  if (fontIdx < 0) return {};
  const fontEnd = findTagEnd(body, fontIdx);
  const fontTag = body.slice(fontIdx, fontEnd + 1);
  const sizeMatch = /\bsize="([^"]+)"/.exec(fontTag);
  const sizePt = sizeMatch ? (ptOrNull(sizeMatch[1]) ?? undefined) : undefined;
  const typefaceMatch = /\btypeface="([^"]+)"/.exec(fontTag);
  const typeface = typefaceMatch ? typefaceMatch[1] : undefined;
  const weightMatch = /\bweight="([^"]+)"/.exec(fontTag);
  const weight = weightMatch ? weightMatch[1] : undefined;
  const fontBody = extractElementBody(body, fontIdx, 'font');
  let color: string | undefined;
  if (fontBody) {
    const m = /<color\s+value="(\d+,\d+,\d+)"/.exec(fontBody.body);
    if (m) {
      const [r, g, b] = m[1].split(',').map((s) => parseInt(s, 10));
      color = `rgb(${r},${g},${b})`;
    }
  }
  return { color, sizePt, typeface, weight };
}

/** Extract <para> alignment from field body's DIRECT child <para>. */
function extractDrawPara(body: string): { hAlign?: string; vAlign?: string } {
  const paraIdx = findDirectChildTag(body, 'para');
  if (paraIdx < 0) return {};
  const paraEnd = findTagEnd(body, paraIdx);
  const tag = body.slice(paraIdx, paraEnd + 1);
  const h = /\bhAlign="([^"]+)"/.exec(tag);
  const v = /\bvAlign="([^"]+)"/.exec(tag);
  return {
    hAlign: h ? h[1] : undefined,
    vAlign: v ? v[1] : undefined,
  };
}

/** Extract <margin> insets from field body's DIRECT child <margin>. */
function extractFieldMargin(body: string): { top: number; right: number; bottom: number; left: number } {
  const marginIdx = findDirectChildTag(body, 'margin');
  if (marginIdx < 0) return { top: 0, right: 0, bottom: 0, left: 0 };
  const elBody = extractElementBody(body, marginIdx, 'margin');
  if (!elBody) return { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    top: ptOrNull(elBody.attrs.topInset) ?? 0,
    right: ptOrNull(elBody.attrs.rightInset) ?? 0,
    bottom: ptOrNull(elBody.attrs.bottomInset) ?? 0,
    left: ptOrNull(elBody.attrs.leftInset) ?? 0,
  };
}

/** Extract caption's <para> alignment so we can render the caption text the
 *  way XFA dictates (typically right-aligned with marginRight). */
function extractCaptionPara(fieldBody: string): { hAlign?: string; vAlign?: string; marginRightPt?: number } {
  const capIdx = fieldBody.indexOf('<caption');
  if (capIdx < 0) return {};
  const cap = extractElementBody(fieldBody, capIdx, 'caption');
  if (!cap) return {};
  const paraIdx = findDirectChildTag(cap.body, 'para');
  if (paraIdx < 0) return {};
  const paraEnd = findTagEnd(cap.body, paraIdx);
  const tag = cap.body.slice(paraIdx, paraEnd + 1);
  const h = /\bhAlign="([^"]+)"/.exec(tag);
  const v = /\bvAlign="([^"]+)"/.exec(tag);
  const mr = /\bmarginRight="([^"]+)"/.exec(tag);
  return {
    hAlign: h ? h[1] : undefined,
    vAlign: v ? v[1] : undefined,
    marginRightPt: mr ? (ptOrNull(mr[1]) ?? undefined) : undefined,
  };
}

/** Extract a fill colour from a <draw> body. */
function extractDrawFill(drawBody: string): string | null {
  // <fill><solid><color value="r,g,b"/></solid></fill> or
  // <fill><color value="r,g,b"/></fill>
  const m = /<color\s+value="(\d+,\d+,\d+)"/.exec(drawBody);
  if (m) {
    const [r, g, b] = m[1].split(',').map((s) => parseInt(s, 10));
    return `rgb(${r},${g},${b})`;
  }
  return null;
}

/** Extract caption text + reserve from a field's body, plus the caption's
 *  own <font>/<para> styling. The XFA caption is a self-contained styled
 *  block: its font may be entirely different from the field's data font
 *  (e.g. Date is 11pt data with 8pt caption), and its para alignment
 *  applies only to the caption text (not the data text). */
function extractCaption(fieldBody: string): {
  text: string;
  reservePt: number;
  fontSizePt?: number;
  typeface?: string;
  fontWeight?: string;
  color?: string;
  hAlign?: string;
  vAlign?: string;
  marginRightPt?: number;
} {
  const capIdx = fieldBody.indexOf('<caption');
  if (capIdx < 0) return { text: '', reservePt: 0 };
  const cap = extractElementBody(fieldBody, capIdx, 'caption');
  if (!cap) return { text: '', reservePt: 0 };
  const reservePt = ptOrNull(cap.attrs.reserve) ?? 0;

  // Caption's own font (if present)
  const capFont = extractDrawFont(cap.body);
  // Caption's own para alignment (if present)
  const capPara = extractCaptionPara(fieldBody);

  let text = '';
  const textMatch = /<text\b[^>]*>([\s\S]*?)<\/text\s*>/.exec(cap.body);
  if (textMatch) {
    text = decodeBasicEntities(textMatch[1].trim());
  } else {
    const exData = /<exData\b[^>]*>([\s\S]*?)<\/exData\s*>/.exec(cap.body);
    if (exData) {
      const txt = exData[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      text = decodeBasicEntities(txt);
    }
  }
  return {
    text,
    reservePt,
    fontSizePt: capFont.sizePt,
    typeface: capFont.typeface,
    fontWeight: capFont.weight,
    color: capFont.color,
    hAlign: capPara.hAlign,
    vAlign: capPara.vAlign,
    marginRightPt: capPara.marginRightPt,
  };
}

/**
 * Convert XfaPositionedField + XfaManager value lookup into a FormField list
 * suitable for FormLayer rendering. Page coordinates use PDF user-space with
 * y-axis flip from the XFA top-down origin: caller supplies pageHeight to
 * place fields correctly when overlaid on a pdfjs-rendered page.
 */
export function xfaToFormFields(
  positioned: XfaPositionedField[],
  xfaValuesByName: Map<string, { value: unknown; options?: string[] }>,
  pageHeightPt: number,
): FormField[] {
  const out: FormField[] = [];
  for (const f of positioned) {
    const ui = f.ui;
    let type: FormFieldType = 'text';
    if (ui === 'choiceList' || ui === 'comboBox') type = 'dropdown';
    else if (ui === 'checkButton') type = 'checkbox';
    else if (ui === 'button') type = 'button';
    else if (ui === 'signature') type = 'signature';
    else if (ui === 'staticText') type = 'staticText' as FormFieldType;
    else if (ui === 'image') type = 'image' as FormFieldType;
    else if (ui === 'rect') type = 'rect' as FormFieldType;
    else if (ui === 'textArea') type = 'textArea' as FormFieldType;
    else if (ui === 'sectionBox') type = 'sectionBox' as FormFieldType;
    // textEdit, dateTimeEdit, numericEdit, passwordEdit → 'text'

    const lookup = xfaValuesByName.get(f.name);
    const value: string | boolean | string[] = lookup
      ? Array.isArray(lookup.value) ? lookup.value as string[]
      : (typeof lookup.value === 'string' ? lookup.value : (typeof lookup.value === 'boolean' ? lookup.value : ''))
      : '';

    // y in XFA template is top-down from contentArea origin; PDF user-space
    // is bottom-up from page origin. Flip: pdfY = pageHeight - xfaY - h.
    // For multi-page forms the XFA flow keeps accumulating y past
    // pageHeight onto the next page; bucket fields by page-height and
    // flip y within their own page so each lands on the right canvas.
    const pageIndex = Math.max(0, Math.floor(f.y / pageHeightPt));
    const localY = f.y - pageIndex * pageHeightPt;
    const pdfY = pageHeightPt - localY - f.h;

    // The full field rect (caption + input) — caption rendered as a
    // separate label inside FormLayer using captionReserve as the offset.
    // Detect table cells: subformPath contains "/Table*/Row*" and the
    // field/staticText is inside a row. These get visible cell borders.
    const isTableCell = /\/Table\d*\/(Header)?Row\d*(\/|$)/.test(f.subformPath);
    out.push({
      id: f.bindingPath || f.name,
      name: f.name,
      type,
      value,
      pageIndex,
      rect: { x: f.x, y: pdfY, width: f.w, height: f.h },
      required: false,
      readOnly: false,
      options: lookup?.options,
      caption: f.caption,
      captionReserve: f.captionReservePt,
      fontColor: f.fontColor,
      fontSizePt: f.fontSizePt,
      cellBorder: isTableCell,
      edges: f.edges,
      typeface: f.typeface,
      fontWeight: f.fontWeight,
      hAlign: f.hAlign,
      vAlign: f.vAlign,
      marginPt: f.marginPt,
      captionFontSizePt: f.captionFontSizePt,
      captionTypeface: f.captionTypeface,
      captionFontWeight: f.captionFontWeight,
      captionColor: f.captionColor,
      captionHAlign: f.captionHAlign,
      captionVAlign: f.captionVAlign,
      captionMarginRightPt: f.captionMarginRightPt,
      submitAction: f.submitAction,
    });
  }
  return out;
}
