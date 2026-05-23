/**
 * XFA XML Transforms and SOM-based Data Mapping per §20.
 *
 * Provides:
 * - XSLT-like transform application on XFA data
 * - SOM-based data mapping rules (input/output mapping)
 * - Data extraction and injection between source and target DOMs
 * - Field-level data mapping for connection operations
 */

import type { XfaDataNode } from './xfa-types';
import { findByPath, findAllByPath, ensurePath, setValue } from './xfa-data-dom';

// ---------------------------------------------------------------------------
// Data mapping types
// ---------------------------------------------------------------------------

export interface SomDataMapping {
  /** SOM reference to the source field/data node. */
  sourceRef: string;
  /** SOM reference to the target field/data node. */
  targetRef: string;
  /** Optional transform to apply during mapping. */
  transform?: string;
  /** Optional default value if source is empty. */
  defaultValue?: string;
  /** Whether to always apply (even if source is null). */
  alwaysApply?: boolean;
}

export interface TransformRule {
  name: string;
  /** XSLT or inline transform definition. */
  definition?: string;
  /** Type of transform. */
  type: 'xslt' | 'inline' | 'script';
}

export interface MappingResult {
  success: boolean;
  errors: string[];
  mappingsApplied: number;
}

// ---------------------------------------------------------------------------
// SOM path utilities for mapping
// ---------------------------------------------------------------------------

/**
 * Convert a SOM expression to a data DOM path.
 *
 * Handles:
 * - `$.form.page1.field` → `page1.field`
 * - `xfa.datasets.data.group.field` → `group.field`
 * - `$data.group.field` → `group.field`
 * - `$parent.field` → relative resolution (needs context)
 */
export function somToDataPath(somExpr: string): string {
  let path = somExpr.trim();

  // Strip $data. prefix
  if (path.startsWith('$data.')) {
    path = path.slice('$data.'.length);
  }
  // Strip xfa.datasets. prefix
  else if (path.startsWith('xfa.datasets.')) {
    path = path.slice('xfa.datasets.'.length);
  }
  // Strip $. prefix and optional template/form root
  else if (path.startsWith('$.')) {
    path = path.slice(2);
    if (/^(template|form)\./.test(path)) {
      path = path.slice(path.indexOf('.') + 1);
    }
  } else if (path.startsWith('$')) {
    path = path.slice(1);
  }

  // Normalize: replace [*] wildcards with a dot separator for data DOM
  path = path.replace(/\[\*\]/g, '.');
  // Clean up any double dots or leading/trailing dots produced by the replacement
  path = path.replace(/\.\./g, '.').replace(/^\.|\.$/g, '');

  return path;
}

/**
 * Resolve a SOM data reference to an actual data node.
 */
export function resolveMappingRef(
  dataRoot: XfaDataNode,
  somRef: string,
): XfaDataNode | null {
  const dataPath = somToDataPath(somRef);
  if (!dataPath) return null;
  return findByPath(dataRoot, dataPath);
}

/**
 * Ensure a data node exists at the given SOM reference location.
 */
export function ensureMappingRef(
  dataRoot: XfaDataNode,
  somRef: string,
): XfaDataNode {
  const dataPath = somToDataPath(somRef);
  if (!dataPath) return dataRoot;
  return ensurePath(dataRoot, dataPath);
}

// ---------------------------------------------------------------------------
// Data mapping execution
// ---------------------------------------------------------------------------

/**
 * Execute a set of SOM data mappings between two data DOMs.
 *
 * Copies values from sourceData at sourceRef locations to
 * targetData at targetRef locations.
 */
export function executeMappings(
  mappings: SomDataMapping[],
  sourceData: XfaDataNode,
  targetData: XfaDataNode,
): MappingResult {
  const result: MappingResult = { success: true, errors: [], mappingsApplied: 0 };

  for (const mapping of mappings) {
    try {
      const sourceNode = resolveMappingRef(sourceData, mapping.sourceRef);
      const targetNode = ensureMappingRef(targetData, mapping.targetRef);

      let value = sourceNode?.textContent ?? '';

      // Skip null values unless alwaysApply
      if (!value && !mapping.alwaysApply) {
        continue;
      }

      // Apply default value
      if (!value && mapping.defaultValue) {
        value = mapping.defaultValue;
      }

      // Apply transform if specified
      if (mapping.transform && value) {
        value = applyInlineTransform(value, mapping.transform);
      }

      setValue(targetNode, value);
      targetNode.modified = true;
      result.mappingsApplied++;
    } catch (err: any) {
      result.success = false;
      result.errors.push(`Mapping ${mapping.sourceRef} → ${mapping.targetRef}: ${err?.message ?? String(err)}`);
    }
  }

  return result;
}

/**
 * Execute reverse mappings (target → source).
 */
export function executeReverseMappings(
  mappings: SomDataMapping[],
  sourceData: XfaDataNode,
  targetData: XfaDataNode,
): MappingResult {
  const reversed = mappings.map(m => ({
    ...m,
    sourceRef: m.targetRef,
    targetRef: m.sourceRef,
  }));
  return executeMappings(reversed, targetData, sourceData);
}

// ---------------------------------------------------------------------------
// Inline transforms
// ---------------------------------------------------------------------------

/**
 * Apply an inline transform to a value.
 *
 * Supported transform names:
 * - `upper` — convert to uppercase
 * - `lower` — convert to lowercase
 * - `trim` — trim whitespace
 * - `date:FORMAT` — format as date (e.g. `date:YYYY-MM-DD`)
 * - `number:FORMAT` — format as number (e.g. `number:#,##0.00`)
 * - `concat:PREFIX:SUFFIX` — add prefix/suffix
 * - `replace:OLD:NEW` — string replacement
 * - `substring:START:END` — substring extraction
 * - `padLeft:LEN:CHAR` — left-pad
 * - `padRight:LEN:CHAR` — right-pad
 */
export function applyInlineTransform(value: string, transform: string): string {
  const colonIdx = transform.indexOf(':');
  const name = colonIdx >= 0 ? transform.slice(0, colonIdx) : transform;
  const arg = colonIdx >= 0 ? transform.slice(colonIdx + 1) : '';

  switch (name.toLowerCase()) {
    case 'upper':
      return value.toUpperCase();
    case 'lower':
      return value.toLowerCase();
    case 'trim':
      return value.trim();
    case 'date':
      return applyDateFormat(value, arg);
    case 'number':
      return applyNumberFormat(value, arg);
    case 'concat': {
      const parts = arg.split(':');
      return `${parts[0] ?? ''}${value}${parts[1] ?? ''}`;
    }
    case 'replace': {
      const parts = arg.split(':');
      return value.replaceAll(parts[0] ?? '', parts[1] ?? '');
    }
    case 'substring': {
      const parts = arg.split(':').map(Number);
      return value.slice(parts[0] ?? 0, parts[1]);
    }
    case 'padleft': {
      const parts = arg.split(':');
      const len = parseInt(parts[0] ?? '0', 10);
      const ch = parts[1] ?? ' ';
      return value.padStart(len, ch);
    }
    case 'padright': {
      const parts = arg.split(':');
      const len = parseInt(parts[0] ?? '0', 10);
      const ch = parts[1] ?? ' ';
      return value.padEnd(len, ch);
    }
    default:
      return value;
  }
}

function applyDateFormat(value: string, format: string): string {
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;

  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const day = d.getDate();

  return format
    .replace('YYYY', String(year).padStart(4, '0'))
    .replace('YY', String(year).slice(-2))
    .replace('MM', String(month).padStart(2, '0'))
    .replace('DD', String(day).padStart(2, '0'));
}

function applyNumberFormat(value: string, format: string): string {
  const num = Number(value);
  if (isNaN(num)) return value;

  // Handle #,##0.00 style
  if (format.includes(',')) {
    const parts = format.split('.');
    const intFormat = parts[0] ?? '#';
    const decPlaces = parts[1] ? parts[1].length : 0;

    const fixed = Math.abs(num).toFixed(decPlaces);
    const [intPart, decPart] = fixed.split('.');
    const useGrouping = intFormat.includes(',');

    // Insert grouping separators
    let formatted = intPart ?? '0';
    if (useGrouping) {
      formatted = formatted.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    return (num < 0 ? '-' : '') + formatted + (decPart ? '.' + decPart : '');
  }

  // Handle 0.00 style
  const decimalMatch = format.match(/0+(?:\.0+)?/);
  if (decimalMatch) {
    const places = (decimalMatch[0].split('.')[1] ?? '').length;
    return num.toFixed(places);
  }

  return String(num);
}

// ---------------------------------------------------------------------------
// XSLT-like transform application
// ---------------------------------------------------------------------------

/**
 * Parse a simple XSLT transform definition and apply it to data.
 *
 * This supports a subset of XSLT 1.0 used in XFA connection transforms:
 * - <xsl:template match="..."> — match patterns on data nodes
 * - <xsl:value-of select="..."> — extract values
 * - <xsl:for-each select="..."> — iterate
 * - <xsl:if test="..."> — conditional
 * - <xsl:variable name="..." select="..."/> — variables
 * - Literal output elements — passed through
 */
// ---------------------------------------------------------------------------
// XSLT rule types
// ---------------------------------------------------------------------------

interface XsltRule {
  type: 'value-of' | 'template' | 'for-each' | 'if' | 'literal' | 'variable';
  select?: string;
  match?: string;
  name?: string;
  body?: XsltRule[];
  content?: string;
  /** Attributes on literal elements. */
  attrs?: Record<string, string>;
  /** Tag name for literal elements. */
  tag?: string;
  /** Test expression for xsl:if rules. */
  testExpr?: string;
}

export function applyXsltTransform(
  dataNode: XfaDataNode,
  xsltDefinition: string,
): XfaDataNode {
  // Parse the XSLT into a tree of rules
  const rules = parseXsltToRules(xsltDefinition);

  if (rules.length === 0) {
    // If no rules extracted, return a shallow copy of the data
    return cloneDataNode(dataNode);
  }

  // Find the best-matching template rule (prefer "/" match, then first template)
  let templateRule: XsltRule | null = null;
  for (const rule of rules) {
    if (rule.type === 'template' && rule.match === '/') {
      templateRule = rule;
      break;
    }
  }
  if (!templateRule) {
    templateRule = rules.find(r => r.type === 'template') ?? null;
  }

  if (!templateRule) {
    // No template found — apply all value-of rules directly
    const result: XfaDataNode = {
      tagName: 'transformed',
      attributes: {},
      textContent: '',
      children: [],
      parent: null,
      sourceStart: -1,
      sourceEnd: -1,
      modified: true,
    };

    for (const rule of rules) {
      if (rule.type === 'value-of' && rule.select) {
        const sourceNode = findByPath(dataNode, rule.select);
        if (sourceNode) {
          const outputNode: XfaDataNode = {
            tagName: 'value',
            attributes: {},
            textContent: sourceNode.textContent,
            children: [],
            parent: result,
            sourceStart: -1,
            sourceEnd: -1,
            modified: true,
          };
          result.children.push(outputNode);
        }
      }
    }

    return result;
  }

  // Walk the template body and produce output
  const variables = new Map<string, string>();
  const outputText = evaluateRuleBody(
    templateRule.body ?? [],
    dataNode,
    dataNode,
    variables,
  );

  const result: XfaDataNode = {
    tagName: 'transformed',
    attributes: {},
    textContent: outputText,
    children: [],
    parent: null,
    sourceStart: -1,
    sourceEnd: -1,
    modified: true,
  };

  return result;
}

/**
 * Evaluate a list of XSLT rules in sequence, returning concatenated output.
 */
function evaluateRuleBody(
  rules: XsltRule[],
  contextNode: XfaDataNode,
  dataRoot: XfaDataNode,
  variables: Map<string, string>,
): string {
  let output = '';

  for (const rule of rules) {
    switch (rule.type) {
      case 'value-of': {
        if (!rule.select) break;
        const resolved = resolveXpath(rule.select, contextNode, variables);
        if (resolved) output += resolved;
        break;
      }

      case 'for-each': {
        if (!rule.select || !rule.body) break;
        const nodes = resolveXpathNodeSet(rule.select, contextNode, variables);
        for (const node of nodes) {
          output += evaluateRuleBody(rule.body, node, dataRoot, variables);
        }
        break;
      }

      case 'if': {
        if (!rule.testExpr || !rule.body) break;
        if (evaluateXpathBoolean(rule.testExpr, contextNode, variables)) {
          output += evaluateRuleBody(rule.body, contextNode, dataRoot, variables);
        }
        break;
      }

      case 'variable': {
        if (!rule.name) break;
        const value = rule.select
          ? resolveXpath(rule.select, contextNode, variables) ?? ''
          : rule.content ?? '';
        variables.set(rule.name, value);
        break;
      }

      case 'literal': {
        if (rule.tag) {
          const attrsStr = rule.attrs
            ? ' ' + Object.entries(rule.attrs)
                .map(([k, v]) => `${k}="${v}"`)
                .join(' ')
            : '';
          const bodyText = rule.body
            ? evaluateRuleBody(rule.body, contextNode, dataRoot, variables)
            : rule.content ?? '';
          output += `<${rule.tag}${attrsStr}>${bodyText}</${rule.tag}>`;
        } else if (rule.content) {
          output += rule.content;
        }
        break;
      }
    }
  }

  return output;
}

/**
 * Resolve an XPath select expression to a string value.
 *
 * Handles:
 * - Simple path expressions (e.g. `data/name`, `root/group/item`)
 * - `$variable` references
 * - `.`, `..`, `/`
 * - `text()` returns textContent of context node
 */
function resolveXpath(
  expr: string,
  contextNode: XfaDataNode,
  variables: Map<string, string>,
): string | null {
  const trimmed = expr.trim();

  // Variable reference
  if (trimmed.startsWith('$')) {
    const varName = trimmed.slice(1);
    return variables.get(varName) ?? null;
  }

  // text() on context
  if (trimmed === 'text()' || trimmed === '.') {
    return contextNode.textContent || null;
  }

  // / means root — walk up to the root node (no parent)
  if (trimmed === '/') {
    let root = contextNode;
    while (root.parent) root = root.parent;
    return root.textContent || null;
  }

  // Absolute path — resolve from a walkable root
  if (trimmed.startsWith('/')) {
    const path = trimmed.slice(1);
    // Walk up to root
    let root = contextNode;
    while (root.parent) root = root.parent;
    const found = findByPath(root, path);
    return found?.textContent ?? null;
  }

  // Relative path from context node
  const found = findByPath(contextNode, trimmed);
  return found?.textContent ?? null;
}

/**
 * Resolve an XPath select expression to a node-set (array of nodes).
 *
 * Uses findAllByPath to get all matching nodes.
 */
function resolveXpathNodeSet(
  expr: string,
  contextNode: XfaDataNode,
  variables: Map<string, string>,
): XfaDataNode[] {
  const trimmed = expr.trim();

  // Variable reference — not a node-set, return empty
  if (trimmed.startsWith('$')) return [];

  // text() or . — wrap context in array
  if (trimmed === 'text()' || trimmed === '.') return [contextNode];

  // Absolute path
  if (trimmed.startsWith('/')) {
    const path = trimmed.slice(1);
    let root = contextNode;
    while (root.parent) root = root.parent;
    return findAllByPath(root, path);
  }

  // Relative path from context
  return findAllByPath(contextNode, trimmed);
}

/**
 * Evaluate a simple XPath boolean test expression.
 *
 * Handles:
 * - `path` — true if the node exists
 * - `path = 'value'` — string equality
 * - `path != 'value'` — string inequality
 * - `string(value)` — true if non-empty
 */
function evaluateXpathBoolean(
  expr: string,
  contextNode: XfaDataNode,
  variables: Map<string, string>,
): boolean {
  const trimmed = expr.trim();

  // Equality check: expr = 'value' or expr != 'value'
  const eqMatch = trimmed.match(/^(.+?)\s*(!=|=)\s*'([^']*)'\s*$/);
  if (eqMatch) {
    const path = eqMatch[1].trim();
    const op = eqMatch[2];
    const expected = eqMatch[3];
    const value = resolveXpath(path, contextNode, variables) ?? '';
    return op === '=' ? value === expected : value !== expected;
  }

  // Variable reference — true if non-empty
  if (trimmed.startsWith('$')) {
    const varName = trimmed.slice(1);
    const value = variables.get(varName) ?? '';
    return value.length > 0;
  }

  // Node existence check
  const found = findByPath(contextNode, trimmed);
  if (found) return true;

  // Absolute path check
  if (trimmed.startsWith('/')) {
    const path = trimmed.slice(1);
    let root = contextNode;
    while (root.parent) root = root.parent;
    return findByPath(root, path) !== null;
  }

  return false;
}

/**
 * Parse a simple XSLT transform definition into a tree of XsltRule nodes.
 *
 * Supports a subset of XSLT 1.0 used in XFA connection transforms:
 * - <xsl:template match="..."> — match patterns on data nodes
 * - <xsl:value-of select="..."/> — extract values
 * - <xsl:for-each select="..."> — iterate
 * - <xsl:if test="..."> — conditional
 * - <xsl:variable name="..." select="..."/> — variables
 * - Literal output elements — passed through
 */
function parseXsltToRules(xslt: string): XsltRule[] {
  const rules: XsltRule[] = [];
  // We use a different approach: manual recursive parsing to handle nesting correctly
  const cleaned = xslt.replace(/<\?.*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  parseXsltNodes(cleaned, 0, cleaned.length, rules);
  return rules;
}

/**
 * Recursively parse XSLT XML content into XsltRule nodes.
 */
function parseXsltNodes(
  xml: string,
  start: number,
  end: number,
  out: XsltRule[],
): void {
  let pos = start;

  while (pos < end) {
    // Skip whitespace / text before next element
    const textStart = pos;
    const nextOpen = xml.indexOf('<', pos);
    if (nextOpen < 0 || nextOpen >= end) {
      // Remaining text
      const text = xml.slice(pos, end).trim();
      if (text) out.push({ type: 'literal', content: text });
      break;
    }

    // Capture any literal text before the tag
    if (nextOpen > pos) {
      const text = xml.slice(pos, nextOpen).trim();
      if (text) out.push({ type: 'literal', content: text });
    }

    pos = nextOpen;

    // Check for closing tag (shouldn't happen at this level, but skip)
    if (xml[pos + 1] === '/') {
      const closeEnd = xml.indexOf('>', pos);
      pos = closeEnd >= 0 ? closeEnd + 1 : end;
      continue;
    }

    // Check for comment or processing instruction
    if (xml.slice(pos, pos + 4) === '<!--') {
      const commentEnd = xml.indexOf('-->', pos);
      pos = commentEnd >= 0 ? commentEnd + 3 : end;
      continue;
    }

    // Parse element tag
    const tagResult = parseTag(xml, pos);
    if (!tagResult) {
      pos++;
      continue;
    }

    const { tagName, attrs, isSelfClosing, tagEnd } = tagResult;
    const isXsl = tagName.startsWith('xsl:');

    if (isSelfClosing) {
      // Self-closing element
      pos = tagEnd;
      if (isXsl) {
        processXslInstruction(tagName, attrs, [], out);
      } else {
        out.push(makeLiteralRule(tagName, attrs, ''));
      }
    } else if (isXsl) {
      // XSL element with body — find matching close tag
      const localName = tagName.replace('xsl:', '');
      const closeTag = `</xsl:${localName}>`;
      const closeIdx = findMatchingCloseTag(xml, pos, localName, 'xsl:');
      if (closeIdx < 0) {
        pos = tagEnd;
        continue;
      }

      const bodyStart = tagEnd;
      const bodyEnd = closeIdx;
      const body: XsltRule[] = [];
      parseXsltNodes(xml, bodyStart, bodyEnd, body);
      processXslInstruction(tagName, attrs, body, out);
      pos = closeIdx + closeTag.length;
    } else {
      // Literal element with body
      const closeTag = `</${tagName}>`;
      const closeIdx = findMatchingCloseTag(xml, pos, tagName, '');
      if (closeIdx < 0) {
        pos = tagEnd;
        out.push(makeLiteralRule(tagName, attrs, ''));
        continue;
      }

      const bodyStart = tagEnd;
      const bodyEnd = closeIdx;
      const body: XsltRule[] = [];
      parseXsltNodes(xml, bodyStart, bodyEnd, body);

      if (body.length === 0) {
        // Check for text-only body
        const textContent = xml.slice(bodyStart, bodyEnd).trim();
        out.push(makeLiteralRule(tagName, attrs, textContent));
      } else {
        out.push(makeLiteralRule(tagName, attrs, undefined, body));
      }
      pos = closeIdx + closeTag.length;
    }
  }
}

interface TagParseResult {
  tagName: string;
  attrs: Record<string, string>;
  isSelfClosing: boolean;
  tagEnd: number;
}

function parseTag(xml: string, pos: number): TagParseResult | null {
  const gtIdx = xml.indexOf('>', pos);
  if (gtIdx < 0) return null;

  const tagStr = xml.slice(pos + 1, gtIdx);
  const isSelfClosing = tagStr.endsWith('/');

  // Extract tag name
  const nameMatch = tagStr.match(/^([a-zA-Z_][\w.:.-]*)/);
  if (!nameMatch) return null;

  const tagName = nameMatch[1];
  const attrStr = tagStr.slice(nameMatch[0].length);

  // Parse attributes
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let am: RegExpExecArray | null;
  while ((am = attrRe.exec(attrStr)) !== null) {
    attrs[am[1]] = am[2];
  }

  return {
    tagName,
    attrs,
    isSelfClosing,
    tagEnd: gtIdx + 1,
  };
}

/**
 * Find the matching close tag for a given element, handling nesting.
 */
function findMatchingCloseTag(
  xml: string,
  openPos: number,
  localName: string,
  prefix: string,
): number {
  const openTag = prefix ? `${prefix}${localName}` : localName;
  const closeTag = prefix ? `</${prefix}${localName}>` : `</${localName}>`;
  const openRe = new RegExp(`<${escapeRegex(openTag)}\\b`, 'g');

  let depth = 1;
  // Skip past the opening tag
  const firstGt = xml.indexOf('>', openPos);
  let searchFrom = firstGt >= 0 ? firstGt + 1 : openPos;
  openRe.lastIndex = searchFrom;

  while (depth > 0) {
    const nextOpen = openRe.exec(xml);
    const nextClose = xml.indexOf(closeTag, searchFrom);

    if (nextClose < 0) return -1; // No matching close tag

    if (nextOpen && nextOpen.index < nextClose) {
      // Check whether this opening tag is self-closing (e.g. <xsl:if .../>)
      const tagGt = xml.indexOf('>', nextOpen.index);
      if (tagGt >= 0 && tagGt <= nextClose && /\/\s*$/.test(xml.slice(nextOpen.index, tagGt))) {
        // Self-closing — skip it without incrementing depth
        searchFrom = tagGt + 1;
        openRe.lastIndex = searchFrom;
      } else {
        depth++;
        searchFrom = nextOpen.index + nextOpen[0].length;
        openRe.lastIndex = searchFrom;
      }
    } else {
      depth--;
      if (depth === 0) return nextClose;
      searchFrom = nextClose + closeTag.length;
      openRe.lastIndex = searchFrom;
    }
  }

  return -1;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Process an XSL instruction into an XsltRule and push to the output array.
 */
function processXslInstruction(
  tagName: string,
  attrs: Record<string, string>,
  body: XsltRule[],
  out: XsltRule[],
): void {
  const localName = tagName.replace('xsl:', '');

  switch (localName) {
    case 'value-of':
      out.push({ type: 'value-of', select: attrs['select'] });
      break;

    case 'template':
      out.push({ type: 'template', match: attrs['match'], body });
      break;

    case 'for-each':
      out.push({ type: 'for-each', select: attrs['select'], body });
      break;

    case 'if':
      out.push({
        type: 'if',
        testExpr: attrs['test'] ?? '',
        body,
      });
      break;

    case 'variable':
      out.push({
        type: 'variable',
        name: attrs['name'],
        select: attrs['select'],
        content: body.map(r => r.content ?? '').join('') || undefined,
      });
      break;

    default:
      // Unknown XSL element — treat as literal
      out.push(makeLiteralRule(tagName, attrs, undefined, body));
      break;
  }
}

function makeLiteralRule(
  tag: string,
  attrs: Record<string, string>,
  content?: string,
  body?: XsltRule[],
): XsltRule {
  return {
    type: 'literal',
    tag,
    attrs: Object.keys(attrs).length > 0 ? attrs : undefined,
    content,
    body,
  };
}

// ---------------------------------------------------------------------------
// Template → Data mapping helpers
// ---------------------------------------------------------------------------

/**
 * Build input mappings from a connection definition.
 *
 * Maps template field values to connection operation parameters.
 */
export function buildInputMappings(
  inputMappings: Array<{ somRef: string; paramName: string }>,
  dataRoot: XfaDataNode,
): Record<string, string> {
  const params: Record<string, string> = {};

  for (const mapping of inputMappings) {
    const node = resolveMappingRef(dataRoot, mapping.somRef);
    params[mapping.paramName] = node?.textContent ?? '';
  }

  return params;
}

/**
 * Apply output mappings from a connection response.
 *
 * Takes response parameters and writes them to data DOM nodes.
 */
export function applyOutputMappings(
  outputMappings: Array<{ paramName: string; somRef: string }>,
  responseData: Record<string, string>,
  dataRoot: XfaDataNode,
): MappingResult {
  const result: MappingResult = { success: true, errors: [], mappingsApplied: 0 };

  for (const mapping of outputMappings) {
    try {
      const value = responseData[mapping.paramName];
      if (value === undefined) continue;

      const targetNode = ensureMappingRef(dataRoot, mapping.somRef);
      setValue(targetNode, value);
      targetNode.modified = true;
      result.mappingsApplied++;
    } catch (err: any) {
      result.success = false;
      result.errors.push(`Output mapping ${mapping.paramName} → ${mapping.somRef}: ${err?.message ?? String(err)}`);
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Data cloning and merging
// ---------------------------------------------------------------------------

/**
 * Deep clone a data DOM subtree.
 */
export function cloneDataNode(node: XfaDataNode): XfaDataNode {
  return {
    tagName: node.tagName,
    attributes: { ...node.attributes },
    textContent: node.textContent,
    children: node.children.map(cloneDataNode),
    parent: null,
    sourceStart: -1,
    sourceEnd: -1,
    modified: true,
  };
}

/**
 * Merge source data into target data.
 *
 * For each child in source, finds or creates the corresponding
 * child in target and copies the text content.
 */
export function mergeDataInto(
  target: XfaDataNode,
  source: XfaDataNode,
  overwrite: boolean = true,
): void {
  for (const sourceChild of source.children) {
    // Find matching child by tag name
    let targetChild = target.children.find(c => c.tagName === sourceChild.tagName);

    if (!targetChild) {
      // Create new child
      targetChild = {
        tagName: sourceChild.tagName,
        attributes: { ...sourceChild.attributes },
        textContent: '',
        children: [],
        parent: target,
        sourceStart: -1,
        sourceEnd: -1,
        modified: true,
      };
      target.children.push(targetChild);
    }

    if (overwrite && sourceChild.textContent) {
      targetChild.textContent = sourceChild.textContent;
      targetChild.modified = true;
    }

    // Merge attributes
    for (const [key, val] of Object.entries(sourceChild.attributes)) {
      if (overwrite || !(key in targetChild.attributes)) {
        targetChild.attributes[key] = val;
      }
    }

    // Recurse
    if (sourceChild.children.length > 0) {
      mergeDataInto(targetChild, sourceChild, overwrite);
    }
  }
}

/**
 * Diff two data DOMs and return the paths of changed nodes.
 */
export function diffDataNodes(
  original: XfaDataNode,
  modified: XfaDataNode,
  basePath: string = '',
): string[] {
  const changes: string[] = [];
  const currentPath = basePath ? `${basePath}.${original.tagName}` : original.tagName;

  if (original.textContent !== modified.textContent) {
    changes.push(currentPath);
  }

  for (const key of Object.keys(modified.attributes)) {
    if (original.attributes[key] !== modified.attributes[key]) {
      changes.push(`${currentPath}@${key}`);
    }
  }

  // Detect attributes that existed in original but were removed in modified
  for (const key of Object.keys(original.attributes)) {
    if (!(key in modified.attributes)) {
      changes.push(`${currentPath}@${key} (removed)`);
    }
  }

  // Compare children by tag name, tracking which originals were matched
  const matchedOrigIndices = new Set<number>();
  for (const child of modified.children) {
    const origIdx = original.children.findIndex(
      (c, i) => c.tagName === child.tagName && !matchedOrigIndices.has(i),
    );
    if (origIdx >= 0) {
      matchedOrigIndices.add(origIdx);
      changes.push(...diffDataNodes(original.children[origIdx], child, currentPath));
    } else {
      changes.push(`${currentPath}.${child.tagName} (added)`);
    }
  }

  // Detect deletions: original children that were not matched
  for (let i = 0; i < original.children.length; i++) {
    if (!matchedOrigIndices.has(i)) {
      changes.push(`${currentPath}.${original.children[i].tagName} (removed)`);
    }
  }

  return changes;
}
