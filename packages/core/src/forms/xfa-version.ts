/**
 * XFA version detection and form classification per §1.
 *
 * The XFA version is encoded in the template root element's XML namespace
 * URI. The form kind (dynamic / static / interactive / print-only) is
 * determined by inspecting the template for growable subforms, layout
 * types, and interactive field presence.
 */

import type { XfaVersion, XfaFormKind, XfaTemplateNode } from './xfa-types';

/** Map from template schema version to XfaVersion. */
const NS_VERSION_MAP: Record<string, XfaVersion> = {
  'http://www.xfa.org/schema/xfa-template/2.5/': '2.5',
  'http://www.xfa.org/schema/xfa-template/2.8/': '2.8',
  'http://www.xfa.org/schema/xfa-template/3.0/': '3.0',
  'http://www.xfa.org/schema/xfa-template/3.1/': '3.1',
  'http://www.xfa.org/schema/xfa-template/3.2/': '3.2',
  'http://www.xfa.org/schema/xfa-template/3.3/': '3.3',
};

/**
 * Detect the XFA version from the template XML.
 *
 * Looks for the `xmlns` attribute on the root `<template>` element.
 * Falls back to the `version` attribute if present.
 * Returns null when no version can be determined.
 */
export function detectVersion(templateXml: string): XfaVersion | null {
  // Match xmlns on <template> or <xdp:xdp ... <template xmlns="...">
  const nsMatch = /xmlns\s*=\s*"([^"]*xfa-template[^"]*)"/.exec(templateXml);
  if (nsMatch) {
    const ns = nsMatch[1].replace(/\/+$/, '/');
    const ver = NS_VERSION_MAP[ns];
    if (ver) return ver;
  }
  // Check version attribute on <template>.
  const verAttr = /<template\b[^>]*?\sversion\s*=\s*"(2\.\d+|3\.\d+)"/.exec(templateXml);
  if (verAttr) return verAttr[1] as XfaVersion;
  return null;
}

/**
 * Classify a form as dynamic, static, interactive, or print-only.
 *
 * Heuristics (per §1.8 and §9):
 * - **dynamic**: at least one `<subform>` with `<occur max>` > 1 or -1,
 *   or any `<subform layout="tb|row|table">` (flowed layout).
 * - **interactive**: no growable subforms, but at least one `<field>`
 *   with interactive UI (textEdit, choiceList, checkButton, dateTimeEdit,
 *   numericEdit, signature, imageEdit).
 * - **print-only**: template has only `<draw>` elements and no `<field>`.
 * - **static**: fallback (fixed layout, fields present but not growable).
 */
export function classifyForm(templateXml: string): XfaFormKind {
  const hasGrowable = /<occur\b[^>]*?\bmax\s*=\s*"-1"/.test(templateXml)
    || /<occur\b[^>]*?\bmax\s*=\s*"[2-9]/.test(templateXml)
    || /<occur\b[^>]*?\bmax\s*=\s*"\d{2,}"/.test(templateXml);
  const hasFlowedLayout = /<subform\b[^>]*?\slayout\s*=\s*"(tb|row|table|rl-row)"/.test(templateXml);
  if (hasGrowable || hasFlowedLayout) return 'dynamic';

  // Check for interactive fields.
  const hasField = /<(field|exclGroup)\b/.test(templateXml);
  const hasInteractiveUi = /<(textEdit|choiceList|checkButton|dateTimeEdit|numericEdit|signature|imageEdit|passwordEdit)\b/.test(templateXml);
  const hasDrawOnly = /<draw\b/.test(templateXml) && !hasField;

  if (hasDrawOnly && !hasInteractiveUi) return 'print-only';
  if (hasInteractiveUi) return 'interactive';
  if (hasField) return 'static';
  return 'static';
}

/**
 * Classify a form from a parsed template DOM.
 */
export function classifyFormFromDom(root: XfaTemplateNode): XfaFormKind {
  let hasGrowable = false;
  let hasFlowedLayout = false;
  let hasField = false;
  let hasInteractiveUi = false;
  let hasDraw = false;

  function walk(node: XfaTemplateNode): void {
    if (node.domType === 'subform') {
      if (node.attributes.layout === 'tb' || node.attributes.layout === 'row'
        || node.attributes.layout === 'table' || node.attributes.layout === 'rl-row') {
        hasFlowedLayout = true;
      }
    }
    if (node.domType === 'occur') {
      const max = parseInt(node.attributes.max ?? '', 10);
      if (max === -1 || max > 1) hasGrowable = true;
    }
    if (node.domType === 'field' || node.domType === 'exclGroup') hasField = true;
    if (node.domType === 'draw') hasDraw = true;
    if (['textEdit', 'choiceList', 'checkButton', 'dateTimeEdit',
      'numericEdit', 'signature', 'imageEdit', 'passwordEdit'].includes(node.domType)) {
      hasInteractiveUi = true;
    }
    for (const child of node.children) walk(child);
  }
  walk(root);

  if (hasGrowable || hasFlowedLayout) return 'dynamic';
  if (hasDraw && !hasField && !hasInteractiveUi) return 'print-only';
  if (hasInteractiveUi) return 'interactive';
  if (hasField) return 'static';
  return 'static';
}
