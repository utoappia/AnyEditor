/**
 * XFA Validation per §10.2.
 *
 * Three validation mechanisms:
 *   1. nullTest — checks for empty/null values (error/warning/disabled)
 *   2. scriptTest — runs a script that returns true/false
 *   3. pictureTest — validates input against a picture clause
 *
 * Per-field validation returns a result with valid/invalid status and
 * optional error message. All-fields validation collects all failures.
 */

import type { XfaTemplateNode, XfaValidationResult } from './xfa-types';
import { collectEventHandlers } from './xfa-events';
import type { LocaleData } from './xfa-locale';
import { DEFAULT_LOCALE } from './xfa-locale';
import { type PictureCategory } from './xfa-picture';
import { parseCanonicalInput } from './xfa-canonical';
import { findByPath } from './xfa-data-dom';

// ---------------------------------------------------------------------------
// Per-field validation
// ---------------------------------------------------------------------------

export interface FieldValidationOptions {
  /** Current field value (canonical form). */
  value: string;
  /** Locale for picture clause resolution. */
  locale?: LocaleData;
  /** Locale map for locale-prefixed pictures. */
  localeMap?: Map<string, LocaleData>;
  /** Picture category for format picture validation. */
  category?: PictureCategory;
}

/**
 * Validate a single field's value against its <validate> element.
 */
export function validateField(
  node: XfaTemplateNode,
  options: FieldValidationOptions,
): XfaValidationResult {
  const validateHandlers = collectEventHandlers(node, 'validate');
  const validateChild = node.children.find(c => c.domType === 'validate');

  // 0. Run validate event handlers (scripted validation)
  for (const handler of validateHandlers) {
    if (handler.script) {
      const result = evaluateTestScript(handler.script, options.value, node);
      if (result === false) {
        return { valid: false, message: handler.script, severity: 'error' };
      }
    }
  }

  // 1. nullTest
  const nullTest = validateChild?.attributes['nullTest'];
  if (nullTest && nullTest !== 'disabled') {
    const isEmpty = !options.value || options.value.trim() === '';
    if (isEmpty) {
      const message = validateChild?.attributes['message'] ?? 'This field is required.';
      const severity = nullTest === 'warning' ? 'warning' : 'error';
      return { valid: false, message, severity: severity as 'error' | 'warning' };
    }
  }

  // 2. scriptTest
  const scriptTest = validateChild?.attributes['scriptTest'];
  if (scriptTest) {
    const result = evaluateTestScript(scriptTest, options.value, node);
    if (result === false) {
      const message = validateChild?.attributes['message'] ?? 'Validation failed.';
      return { valid: false, message, severity: 'error' };
    }
  }

  // 3. pictureTest — validate that the value can be parsed from display form
  const pictureTest = validateChild?.attributes['pictureTest'];
  if (pictureTest && options.category) {
    const locale = options.locale ?? DEFAULT_LOCALE;
    const parsed = parseCanonicalInput(options.value, pictureTest, {
      category: options.category,
      locale,
    });
    // parseCanonicalInput returns null when the value doesn't match the picture
    if (parsed === null && options.value) {
      const message = validateChild?.attributes['message'] ?? 'Value does not match required format.';
      return { valid: false, message, severity: 'error' };
    }
  }

  // 4. formatTest
  const formatTest = validateChild?.attributes['formatTest'];
  if (formatTest) {
    const result = evaluateTestScript(formatTest, options.value, node);
    if (result === false) {
      const message = validateChild?.attributes['message'] ?? 'Format validation failed.';
      return { valid: false, message, severity: 'error' };
    }
  }

  return { valid: true };
}

// ---------------------------------------------------------------------------
// All-fields validation
// ---------------------------------------------------------------------------

/**
 * Validate all fields in the template tree.
 * Returns an array of validation failures.
 */
export function validateAllFields(
  root: XfaTemplateNode,
  values: Map<string, string>,
  options?: { locale?: LocaleData; localeMap?: Map<string, LocaleData> },
): Array<{ path: string; result: XfaValidationResult }> {
  const failures: Array<{ path: string; result: XfaValidationResult }> = [];

  walkFields(root, '', (path, node) => {
    const value = values.get(path) ?? '';
    const category = inferCategory(node);

    const result = validateField(node, {
      value,
      locale: options?.locale,
      localeMap: options?.localeMap,
      category,
    });

    if (!result.valid) {
      failures.push({ path, result });
    }
  });

  return failures;
}

// ---------------------------------------------------------------------------
// Script evaluation
// ---------------------------------------------------------------------------

/** Optional context for resolving field references in test scripts. */
let validationDataRoot: any = null;

export function setValidationDataRoot(dataRoot: any): void {
  validationDataRoot = dataRoot;
}

/**
 * Evaluate a test script (scriptTest / formatTest).
 *
 * Supports:
 *   - Boolean literals: `true`, `false`
 *   - Comparison operators: ==, !=, <, >, <=, >=
 *   - Logical operators: &&, ||, !
 *   - String/number literals: "text", 123
 *   - SOM field references: $.form.field (resolved against data DOM)
 *   - Pattern matching: value =~ /regex/
 *   - Length checks: len(value) > N
 */
function evaluateTestScript(script: string, value: string, _node: XfaTemplateNode): boolean {
  const trimmed = script.trim();

  // Boolean literals
  if (trimmed === 'true' || trimmed === '1') return true;
  if (trimmed === 'false' || trimmed === '0') return false;

  // null / empty literals — these mean "the value is null" which should fail validation
  if (trimmed === 'null' || trimmed === 'undefined') return false;

  // Logical NOT
  if (trimmed.startsWith('!')) {
    return !evaluateTestScript(trimmed.slice(1).trim(), value, _node);
  }

  // Logical OR (lowest precedence)
  const orIdx = findOperator(trimmed, '||');
  if (orIdx >= 0) {
    return evaluateTestScript(trimmed.slice(0, orIdx).trim(), value, _node) ||
           evaluateTestScript(trimmed.slice(orIdx + 2).trim(), value, _node);
  }

  // Logical AND
  const andIdx = findOperator(trimmed, '&&');
  if (andIdx >= 0) {
    return evaluateTestScript(trimmed.slice(0, andIdx).trim(), value, _node) &&
           evaluateTestScript(trimmed.slice(andIdx + 2).trim(), value, _node);
  }

  // Comparison operators
  for (const op of ['==', '!=', '<=', '>=', '<', '>']) {
    const idx = findOperator(trimmed, op);
    if (idx >= 0) {
      const left = resolveOperand(trimmed.slice(0, idx).trim(), value, _node);
      const right = resolveOperand(trimmed.slice(idx + op.length).trim(), value, _node);
      return compare(left, right, op);
    }
  }

  // Pattern match: value =~ /regex/ or value !~ /regex/
  const notMatch = trimmed.match(/^(\S+)\s*!~\s*\/(.+)\/$/);
  if (notMatch) {
    const left = resolveOperand(notMatch[1], value, _node);
    return !new RegExp(notMatch[2]).test(left);
  }
  const patternMatch = trimmed.match(/^(\S+)\s*=~\s*\/(.+)\/$/);
  if (patternMatch) {
    const left = resolveOperand(patternMatch[1], value, _node);
    return new RegExp(patternMatch[2]).test(left);
  }

  // len() check: len(value) > N, len($.field) > 0, len($.field) == N
  const lenMatch = trimmed.match(/^len\((.+?)\)\s*(==|!=|<|>|<=|>=)\s*(.+)$/i);
  if (lenMatch) {
    const operand = resolveOperand(lenMatch[1].trim(), value, _node);
    const op = lenMatch[2];
    const rightOperand = resolveOperand(lenMatch[3].trim(), value, _node);
    const num = Number(rightOperand);
    return compare(String(operand.length), isNaN(num) ? rightOperand : String(num), op);
  }

  // Empty/null checks: value == null, value == ""
  // (handled by comparison operators above, but also support bare null)

  // Single value — resolve and check truthiness
  const resolved = resolveOperand(trimmed, value, _node);
  return resolved.length > 0;
}

/**
 * Find the top-level (non-parenthesized) position of an operator.
 */
function findOperator(expr: string, op: string): number {
  let depth = 0;
  let inStr = false;
  let strChar = '';

  for (let i = 0; i <= expr.length - op.length; i++) {
    const ch = expr[i];

    if (inStr) {
      if (ch === strChar && (i === 0 || expr[i - 1] !== '\\')) {
        inStr = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inStr = true;
      strChar = ch;
      continue;
    }

    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth--; continue; }
    if (depth > 0) continue;

    if (expr.slice(i, i + op.length) === op) {
      // Ensure it's not part of a longer operator
      const before = i > 0 ? expr[i - 1] : '';
      const after = expr[i + op.length] ?? '';
      if (/[<>!=]/.test(before) || /[<>!=]/.test(after)) continue;
      return i;
    }
  }

  return -1;
}

/**
 * Resolve an operand: string literal, number literal, null, or SOM field reference.
 */
function resolveOperand(operand: string, currentValue: string, contextNode?: XfaTemplateNode): string {
  // String literal
  if ((operand.startsWith('"') && operand.endsWith('"')) ||
      (operand.startsWith("'") && operand.endsWith("'"))) {
    return operand.slice(1, -1);
  }

  // Null / empty literal
  if (operand === 'null' || operand === 'undefined') return '';

  // Number literal — return as string for consistent comparison
  if (/^[+-]?\d+(\.\d+)?$/.test(operand)) {
    return operand;
  }

  // SOM field reference: $.form.path, $.field, $data.path, etc.
  if (operand.startsWith('$') || operand.includes('.')) {
    return resolveFieldRef(operand, contextNode);
  }

  // Implicit current value reference
  if (operand === 'value') {
    return currentValue;
  }

  return operand;
}

/**
 * Resolve a SOM field reference to its string value.
 * Uses validationDataRoot if available, falls back to empty string.
 * If a context node is provided, context-relative references (starting with $.)
 * are resolved by building a path from the context node's ancestors.
 */
function resolveFieldRef(somExpr: string, contextNode?: XfaTemplateNode): string {
  if (!validationDataRoot) return '';

  let path = somExpr;
  if (path.startsWith('$.')) path = path.slice(2);
  if (path.startsWith('$data.')) path = path.slice(6);
  if (path.startsWith('xfa.datasets.')) path = path.slice('xfa.datasets.'.length);
  if (/^(template|form)\./.test(path)) path = path.slice(path.indexOf('.') + 1);

  // Try direct path resolution
  let node = findByPath(validationDataRoot, path);
  if (node) return node.textContent ?? '';

  // If path didn't resolve and we have a context node, try building
  // a relative path from the context node's SOM path
  if (contextNode && !path.startsWith('xfa.')) {
    const somPath = getSomPath(contextNode);
    const relativePrefix = somPath.replace(/^\$\.?/, '');
    if (relativePrefix) {
      const candidatePath = relativePrefix + '.' + path;
      node = findByPath(validationDataRoot, candidatePath);
      if (node) return node.textContent ?? '';
    }
  }

  return '';
}

/**
 * Get the SOM path of a template node from root.
 * Falls back to tagName chain if no names are set.
 */
function getSomPath(node: XfaTemplateNode): string {
  const parts: string[] = [];
  let current: XfaTemplateNode | null = node;
  while (current) {
    const name = current.universal.name ?? current.tagName;
    if (current.parent) {
      const siblings = current.parent.children.filter(s =>
        (s.universal.name ?? s.tagName) === name,
      );
      const idx = siblings.indexOf(current);
      parts.unshift(siblings.length > 1 ? `${name}[${idx}]` : name);
    } else {
      parts.unshift('$.' + name);
    }
    current = current.parent;
  }
  return parts.join('.');
}

/**
 * Compare two values with a comparison operator.
 * Tries numeric comparison first if both values are numeric.
 */
function compare(left: string, right: string, op: string): boolean {
  const leftNum = Number(left);
  const rightNum = Number(right);
  const bothNumeric = !isNaN(leftNum) && !isNaN(rightNum);

  switch (op) {
    case '==': return bothNumeric ? leftNum === rightNum : left === right;
    case '!=': return bothNumeric ? leftNum !== rightNum : left !== right;
    case '<':  return bothNumeric ? leftNum < rightNum : left < right;
    case '>':  return bothNumeric ? leftNum > rightNum : left > right;
    case '<=': return bothNumeric ? leftNum <= rightNum : left <= right;
    case '>=': return bothNumeric ? leftNum >= rightNum : left >= right;
    default:   return false;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function inferCategory(node: XfaTemplateNode): PictureCategory {
  const uiChild = node.children.find(c => c.domType === 'ui');
  if (uiChild) {
    for (const child of uiChild.children) {
      if (child.tagName === 'datetimeedit') return 'date';
      if (child.tagName === 'numericedit') return 'num';
    }
  }
  return 'text';
}

interface FieldVisitor {
  (path: string, node: XfaTemplateNode): void;
}

function walkFields(node: XfaTemplateNode, parentPath: string, visit: FieldVisitor): void {
  const name = node.universal.name ?? node.tagName;

  if (node.domType === 'field' || node.domType === 'exclGroup') {
    const path = parentPath ? `${parentPath}.${name}` : name;
    visit(path, node);
  }

  for (const child of node.children) {
    if (node.domType === 'template' || node.domType === 'subform' ||
        node.domType === 'subformSet' || node.domType === 'exclGroup') {
      walkFields(child, parentPath ? `${parentPath}.${name}` : name, visit);
    }
  }
}
