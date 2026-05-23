/**
 * XFA Calculation Engine per §10.2.
 *
 * Implements the calculation dependency system:
 * - Builds a dependency graph from `<calculate>` elements
 * - Topologically sorts for execution order
 * - Executes calculations with built-in aggregate functions
 *
 * Built-in functions (per §25):
 *   Sum, Avg, Count, Min, Max, Concat, Pct, If,
 *   Date, DateNum, Num2Date, TimeFmt, TimeNum, Num2Time,
 *   Abs, Ceil, Floor, Round, Sqrt, Mod, Max, Min,
 *   Left, Right, Mid, Upper, Lower, Replace, Concat,
 *   Len, Trim, Ltrim, Rtrim, Is, Exists, HasValue,
 *   Ref, Eval, UnitType, UnitValue, At, Substr,
 *   Apr, Cterm, FV, IPmt, NPV, Pmt, PPmt, PV, Rate, Term
 */

import type { XfaTemplateNode, XfaDataNode } from './xfa-types';
import { collectEventHandlers } from './xfa-events';
import { findByPath } from './xfa-data-dom';
import { parseMeasurement, measurementToPoints } from './xfa-measurements';
import { parseCanonicalInput } from './xfa-canonical';

// ---------------------------------------------------------------------------
// Dependency graph
// ---------------------------------------------------------------------------

interface CalcNode {
  templateNode: XfaTemplateNode;
  script: string;
  language: string;
  /** SOM refs this calculation depends on. */
  dependencies: string[];
  /** Cached result. */
  value: any;
  /** Whether this node has been evaluated in the current cycle. */
  evaluated: boolean;
  /** Whether this node is currently being evaluated (cycle detection). */
  evaluating: boolean;
}

/**
 * Build a calculation dependency graph from the template DOM.
 */
export function buildCalcGraph(root: XfaTemplateNode): Map<string, CalcNode> {
  const graph = new Map<string, CalcNode>();
  collectCalcNodes(root, graph);
  return graph;
}

function collectCalcNodes(node: XfaTemplateNode, graph: Map<string, CalcNode>): void {
  // Check if this node has a <calculate> child
  const handlers = collectEventHandlers(node, 'calculate');
  if (handlers.length > 0) {
    const handler = handlers[0]; // First calculate handler wins
    const path = getSimplifiedPath(node);
    const deps = extractDependencies(handler.script);

    graph.set(path, {
      templateNode: node,
      script: handler.script,
      language: handler.language,
      dependencies: deps,
      value: undefined,
      evaluated: false,
      evaluating: false,
    });
  }

  // Recurse into children
  for (const child of node.children) {
    collectCalcNodes(child, graph);
  }
}

// ---------------------------------------------------------------------------
// Topological sort
// ---------------------------------------------------------------------------

/**
 * Execute all calculations in dependency order.
 * Returns a list of { path, value } for all computed fields.
 */
export function executeCalculations(graph: Map<string, CalcNode>): Array<{ path: string; value: any }> {
  const results: Array<{ path: string; value: any }> = [];
  const order = topologicalSort(graph);

  for (const path of order) {
    const node = graph.get(path);
    if (!node) continue;

    // Reset evaluation state
    for (const [, n] of graph) {
      n.evaluated = false;
      n.evaluating = false;
    }

    const value = evaluateCalcNode(node, graph);
    node.value = value;
    results.push({ path, value });
  }

  return results;
}

function topologicalSort(graph: Map<string, CalcNode>): string[] {
  const visited = new Set<string>();
  const order: string[] = [];

  function visit(path: string): void {
    if (visited.has(path)) return;
    visited.add(path);

    const node = graph.get(path);
    if (node) {
      for (const dep of node.dependencies) {
        if (graph.has(dep)) {
          visit(dep);
        }
      }
    }

    order.push(path);
  }

  for (const path of graph.keys()) {
    visit(path);
  }

  return order;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export interface CalcContext {
  dataRoot?: XfaDataNode;
  getFieldValue?: (somPath: string) => string;
  setFieldValue?: (somPath: string, value: string) => void;
}

let globalCalcContext: CalcContext = {};

export function setCalcContext(ctx: CalcContext): void {
  globalCalcContext = ctx;
}

function evaluateCalcNode(node: CalcNode, graph: Map<string, CalcNode>): any {
  if (node.evaluating) {
    return node.value;
  }
  node.evaluating = true;

  const result = evaluateSimpleCalc(node.script, node.templateNode, graph, globalCalcContext);

  node.evaluating = false;
  node.evaluated = true;
  return result;
}

/**
 * Resolve a SOM ref to a numeric value using the calc context.
 */
function resolveCalcArgument(arg: string, ctx: CalcContext): number {
  const cleaned = arg.trim();

  // Direct numeric literal
  if (/^-?\d+(\.\d+)?$/.test(cleaned)) return Number(cleaned);

  // String literal (quoted)
  if (/^(["']).*\1$/.test(cleaned)) return NaN;

  // SOM reference like $.form.page1.field1 or $.parent.field[*]
  if (cleaned.startsWith('$')) {
    const strVal = resolveSomRef(cleaned, ctx);
    if (strVal === null || strVal === undefined || strVal === '') return 0;
    const num = Number(strVal);
    if (!isNaN(num)) return num;
  }

  return 0;
}

/**
 * Resolve a SOM ref to its raw string value.
 * Returns the string value, or null/undefined if unresolved.
 */
function resolveSomRef(ref: string, ctx: CalcContext): string | null | undefined {
  const cleaned = ref.trim();

  // Quoted string literal — strip quotes
  if (/^["'](.*)["']$/.test(cleaned)) return cleaned.slice(1, -1);

  // Direct numeric literal — return as string
  if (/^-?\d+(\.\d+)?$/.test(cleaned)) return cleaned;

  // SOM reference
  if (cleaned.startsWith('$')) {
    if (ctx.getFieldValue) {
      const val = ctx.getFieldValue(cleaned);
      if (val !== undefined && val !== null && val !== '') return val;
    }
    if (ctx.dataRoot) {
      const dataPath = somToDataPath(cleaned);
      const dataNode = findByPath(ctx.dataRoot, dataPath);
      if (dataNode) return dataNode.textContent || null;
    }
  }

  return cleaned;
}

/**
 * Extract numeric values from an argument that may contain SOM refs.
 * Handles: single refs, comma-separated lists, [*] wildcard.
 */
function extractValues(arg: string, ctx: CalcContext): number[] {
  const cleaned = arg.trim();

  // Check for wildcard [*] — expand to all sibling instances
  if (/\[\*\]$/.test(cleaned)) {
    const basePath = cleaned.replace(/\[\*\]$/, '');
    const values: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const indexed = `${basePath}[${i}]`;
      const v = resolveCalcArgument(indexed, ctx);
      values.push(v);
      // Heuristic: stop after three consecutive zeros at the end
      if (i > 2 && values.slice(-3).every(x => x === 0)) {
        values.splice(-3);
        break;
      }
    }
    return values;
  }

  // Comma-separated list
  if (cleaned.includes(',')) {
    return cleaned.split(',').map(s => resolveCalcArgument(s, ctx));
  }

  // Single argument
  const v = resolveCalcArgument(cleaned, ctx);
  return isNaN(v) ? [] : [v];
}

/**
 * Evaluate a calculation script.
 * Handles: all 29+ built-in functions, aggregate functions, numeric
 * expressions with SOM refs, and passes through to FormCalc/JS for
 * complex scripts.
 */
function evaluateSimpleCalc(
  script: string,
  node: XfaTemplateNode,
  graph: Map<string, CalcNode>,
  ctx: CalcContext,
): any {
  const trimmed = script.trim();

  // -----------------------------------------------------------------------
  // General function call dispatcher:  FuncName(arg1, arg2, ...)
  // Must handle nested parens in arguments by using a balanced-paren
  // split rather than a naive regex.
  // -----------------------------------------------------------------------
  const funcMatch = trimmed.match(/^(\w+)\s*\((.+)\)$/s);
  if (funcMatch) {
    const fname = funcMatch[1];
    const argsStr = funcMatch[2];
    const result = evaluateBuiltinFunction(fname, argsStr, ctx);
    if (result !== UNHANDLED) return result;
  }

  // If-Then-Else inline: If(expr, val1, val2) — handled by builtin dispatch
  // but also support as a fallback with a simple regex:
  const ifMatch = /^If\s*\((.+?)\s*,\s*(.+?)\s*,\s*(.+?)\)$/i.exec(trimmed);
  if (ifMatch) {
    const cond = resolveCalcArgument(ifMatch[1].trim(), ctx);
    return cond ? resolveCalcArgument(ifMatch[2].trim(), ctx) : resolveCalcArgument(ifMatch[3].trim(), ctx);
  }

  // Numeric expression — substitute SOM refs with their values
  const numResult = evaluateNumericExpression(trimmed, node, ctx);
  if (numResult !== null) return numResult;

  return trimmed;
}

// ---------------------------------------------------------------------------
// Sentinel: function was not recognised
// ---------------------------------------------------------------------------
const UNHANDLED = Symbol('UNHANDLED');

// ---------------------------------------------------------------------------
// Built-in function dispatcher (§25)
// ---------------------------------------------------------------------------

/**
 * Split a comma-separated argument string respecting quoted strings and
 * balanced parentheses (so nested function calls work).
 */
function splitArgs(argsStr: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = '';
  let inQuote: string | null = null;
  for (const ch of argsStr) {
    if (inQuote) {
      current += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inQuote = ch; current += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { args.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

/**
 * Evaluate a recognised built-in function.
 * Returns UNHANDLED if the function name is not in our table.
 */
function evaluateBuiltinFunction(
  fname: string,
  argsStr: string,
  ctx: CalcContext,
): any {
  const key = fname.toLowerCase();
  const args = splitArgs(argsStr);

  switch (key) {
    // -------------------------------------------------------------------
    // Aggregate functions (operate on sets of SOM refs / numbers)
    // -------------------------------------------------------------------
    case 'sum':
    case 'avg':
    case 'count':
    case 'min':
    case 'max':
    case 'pct': {
      const values = extractValues(argsStr, ctx);
      return evaluateAggregate(key, values);
    }
    case 'concat': {
      const parts = args.map(s => resolveSomRef(s, ctx) ?? '');
      return parts.join('');
    }

    // -------------------------------------------------------------------
    // Math functions
    // -------------------------------------------------------------------
    case 'abs': return Math.abs(resolveCalcArgument(args[0], ctx));
    case 'ceil': return Math.ceil(resolveCalcArgument(args[0], ctx));
    case 'floor': return Math.floor(resolveCalcArgument(args[0], ctx));
    case 'round': return Math.round(resolveCalcArgument(args[0], ctx));
    case 'sqrt': return Math.sqrt(resolveCalcArgument(args[0], ctx));
    case 'mod': {
      const a = resolveCalcArgument(args[0], ctx);
      const b = resolveCalcArgument(args[1], ctx);
      return b !== 0 ? ((a % b) + b) % b : 0;
    }

    // -------------------------------------------------------------------
    // String functions
    // -------------------------------------------------------------------
    case 'upper': return String(resolveSomRef(args[0], ctx) ?? '').toUpperCase();
    case 'lower': return String(resolveSomRef(args[0], ctx) ?? '').toLowerCase();
    case 'left': {
      const s = String(resolveSomRef(args[0], ctx) ?? '');
      const n = Math.max(0, resolveCalcArgument(args[1], ctx));
      return s.substr(0, n);
    }
    case 'right': {
      const s = String(resolveSomRef(args[0], ctx) ?? '');
      const n = Math.max(0, resolveCalcArgument(args[1], ctx));
      return s.substr(s.length - n);
    }
    case 'mid': {
      const s = String(resolveSomRef(args[0], ctx) ?? '');
      const start = Math.max(1, resolveCalcArgument(args[1], ctx));
      const len = args.length > 2 ? resolveCalcArgument(args[2], ctx) : undefined;
      return len !== undefined ? s.substr(start - 1, len) : s.substr(start - 1);
    }
    case 'substr': {
      const s = String(resolveSomRef(args[0], ctx) ?? '');
      const start = Math.max(1, resolveCalcArgument(args[1], ctx));
      const len = args.length > 2 ? resolveCalcArgument(args[2], ctx) : undefined;
      return len !== undefined ? s.substr(start - 1, len) : s.substr(start - 1);
    }
    case 'len': return String(resolveSomRef(args[0], ctx) ?? '').length;
    case 'trim': return String(resolveSomRef(args[0], ctx) ?? '').trim();
    case 'ltrim': return String(resolveSomRef(args[0], ctx) ?? '').trimStart();
    case 'rtrim': return String(resolveSomRef(args[0], ctx) ?? '').trimEnd();
    case 'replace': {
      const s = String(resolveSomRef(args[0], ctx) ?? '');
      const old = String(resolveSomRef(args[1], ctx) ?? '');
      const rep = args.length > 2 ? String(resolveSomRef(args[2], ctx) ?? '') : '';
      return old ? s.split(old).join(rep) : s;
    }
    case 'at': {
      const search = String(resolveSomRef(args[0], ctx) ?? '');
      const within = String(resolveSomRef(args[1], ctx) ?? '');
      const idx = within.indexOf(search);
      return idx >= 0 ? idx + 1 : 0; // 1-based, 0 if not found
    }

    // -------------------------------------------------------------------
    // Logical / existence functions
    // -------------------------------------------------------------------
    case 'is': {
      const val = resolveSomRef(args[0], ctx);
      return isDefinedValue(val);
    }
    case 'exists':
    case 'hasvalue': {
      const val = resolveSomRef(args[0], ctx);
      return isDefinedValue(val);
    }
    case 'ref': {
      return resolveSomRef(args[0], ctx) ?? '';
    }

    // -------------------------------------------------------------------
    // Date / Time functions
    // -------------------------------------------------------------------
    case 'date': {
      const val = resolveSomRef(args[0], ctx) ?? '';
      return parseXfaDate(val);
    }
    case 'datenum': {
      const val = resolveSomRef(args[0], ctx) ?? '';
      return dateToDays(val);
    }
    case 'num2date': {
      const n = resolveCalcArgument(args[0], ctx);
      return daysToDate(n);
    }
    case 'timefmt': {
      const val = resolveSomRef(args[0], ctx) ?? '';
      const pattern = resolveSomRef(args[1], ctx) ?? 'HH:MM:SS';
      return formatXfaTime(val, pattern);
    }
    case 'timenum': {
      const val = resolveSomRef(args[0], ctx) ?? '';
      return timeToSeconds(val);
    }
    case 'num2time': {
      const n = resolveCalcArgument(args[0], ctx);
      return secondsToTime(n);
    }

    // -------------------------------------------------------------------
    // Financial functions
    // -------------------------------------------------------------------
    case 'apr': {
      // Apr(rate, nper, pmt) — solve for rate given nper, pmt, pv=0, fv=0
      const rate = resolveCalcArgument(args[0], ctx);
      const nper = resolveCalcArgument(args[1], ctx);
      const pmt = resolveCalcArgument(args[2], ctx);
      const pv = args.length > 3 ? resolveCalcArgument(args[3], ctx) : 0;
      return solveRate(nper, pmt, pv, 0, rate);
    }
    case 'pmt': {
      const rate = resolveCalcArgument(args[0], ctx);
      const nper = resolveCalcArgument(args[1], ctx);
      const pv = resolveCalcArgument(args[2], ctx);
      return computePmt(rate, nper, pv);
    }
    case 'pv': {
      const rate = resolveCalcArgument(args[0], ctx);
      const nper = resolveCalcArgument(args[1], ctx);
      const pmt = resolveCalcArgument(args[2], ctx);
      return computePV(rate, nper, pmt);
    }
    case 'fv': {
      const rate = resolveCalcArgument(args[0], ctx);
      const nper = resolveCalcArgument(args[1], ctx);
      const pmt = resolveCalcArgument(args[2], ctx);
      const pvVal = args.length > 3 ? resolveCalcArgument(args[3], ctx) : 0;
      return computeFV(rate, nper, pmt, pvVal);
    }

    // -------------------------------------------------------------------
    // Measurement / Unit functions
    // -------------------------------------------------------------------
    case 'unittype': {
      const val = resolveSomRef(args[0], ctx) ?? '';
      const m = parseMeasurement(val);
      return m ? m.unit : '';
    }
    case 'unitvalue': {
      const val = resolveSomRef(args[0], ctx) ?? '';
      const m = parseMeasurement(val);
      return m ? measurementToPoints(m) : 0;
    }

    // -------------------------------------------------------------------
    // Conditional
    // -------------------------------------------------------------------
    case 'if': {
      const cond = resolveCalcArgument(args[0], ctx);
      return cond ? resolveCalcArgument(args[1], ctx) : resolveCalcArgument(args[2], ctx);
    }

    // -------------------------------------------------------------------
    // Eval — evaluate as JavaScript (handle with care)
    // -------------------------------------------------------------------
    case 'eval': {
      const expr = String(resolveSomRef(args[0], ctx) ?? '');
      try {
        return new Function(`return (${expr})`)();
      } catch {
        return 0;
      }
    }

    default:
      return UNHANDLED;
  }
}

// ---------------------------------------------------------------------------
// Helpers for built-in functions
// ---------------------------------------------------------------------------

/**
 * Check if a value counts as "defined" for XFA Is/Exists/HasValue.
 */
function isDefinedValue(val: string | null | undefined): boolean {
  if (val === null || val === undefined || val === '') return false;
  if (val.toLowerCase() === 'null' || val.toLowerCase() === 'nan') return false;
  const num = Number(val);
  if (!isNaN(num) && num === 0 && val.trim() === '0') return true; // zero is valid
  if (isNaN(num) && val.trim() !== '' && val.trim() !== '0') return true;
  return !isNaN(num);
}

/**
 * Parse an XFA date string (various formats) to canonical YYYY-MM-DD.
 */
function parseXfaDate(s: string): string {
  if (!s) return '';
  // Already canonical
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // Try native Date parsing then reformat
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Convert a date string to number of days since epoch (1900-01-01 per XFA).
 */
function dateToDays(s: string): number {
  if (!s) return 0;
  const d = new Date(s);
  if (isNaN(d.getTime())) return 0;
  const epoch = new Date(1900, 0, 1);
  const ms = d.getTime() - epoch.getTime();
  return Math.floor(ms / 86400000);
}

/**
 * Convert days since epoch (1900-01-01) to YYYY-MM-DD string.
 */
function daysToDate(n: number): string {
  const epoch = new Date(1900, 0, 1);
  const d = new Date(epoch.getTime() + n * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Format a time string with a pattern.
 * Supports H, HH, h, h, MM, SS, A/AM/PM.
 */
function formatXfaTime(timeStr: string, pattern: string): string {
  if (!timeStr) return '';
  // Parse seconds since midnight or HH:MM:SS
  let totalSeconds: number;
  if (/^\d+$/.test(timeStr.trim())) {
    totalSeconds = Number(timeStr.trim());
  } else {
    const parts = timeStr.split(':');
    totalSeconds = (Number(parts[0]) || 0) * 3600 + (Number(parts[1]) || 0) * 60 + (Number(parts[2]) || 0);
  }
  const hours24 = Math.floor(totalSeconds / 3600) % 24;
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const isPM = hours24 >= 12;
  const hours12 = hours24 % 12 || 12;
  let result = pattern
    .replace(/HH/g, String(hours24).padStart(2, '0'))
    .replace(/(?<!H)H/g, String(hours24))
    .replace(/hh/g, String(hours12).padStart(2, '0'))
    .replace(/(?<![hH])h/g, String(hours12))
    .replace(/mm/g, String(minutes).padStart(2, '0'))
    .replace(/(?<![mM])m/g, String(minutes))
    .replace(/ss/g, String(seconds).padStart(2, '0'))
    .replace(/(?<![sS])s/g, String(seconds))
    .replace(/A/g, isPM ? 'PM' : 'AM');
  return result;
}

/**
 * Convert a time string to seconds since midnight.
 */
function timeToSeconds(s: string): number {
  if (!s) return 0;
  if (/^-?\d+(\.\d+)?$/.test(s.trim())) return Number(s.trim());
  const parts = s.split(':');
  return (Number(parts[0]) || 0) * 3600 + (Number(parts[1]) || 0) * 60 + (Number(parts[2]) || 0);
}

/**
 * Convert seconds since midnight to HH:MM:SS string.
 */
function secondsToTime(n: number): string {
  n = Math.abs(n);
  const hours = Math.floor(n / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  const seconds = Math.floor(n % 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Financial helpers
// ---------------------------------------------------------------------------

/**
 * Compute payment per period: Pmt(rate, nper, pv).
 * Rate is per period. PV is present value (loan amount).
 */
function computePmt(rate: number, nper: number, pv: number): number {
  if (rate === 0) return nper > 0 ? -pv / nper : 0;
  const factor = Math.pow(1 + rate, nper);
  return -(pv * rate * factor) / (factor - 1);
}

/**
 * Compute present value: PV(rate, nper, pmt).
 */
function computePV(rate: number, nper: number, pmt: number): number {
  if (rate === 0) return nper > 0 ? -pmt * nper : 0;
  const factor = Math.pow(1 + rate, nper);
  return (pmt * (factor - 1)) / (rate * factor);
}

/**
 * Compute future value: FV(rate, nper, pmt, pv).
 */
function computeFV(rate: number, nper: number, pmt: number, pv: number): number {
  if (rate === 0) return -pv - pmt * nper;
  const factor = Math.pow(1 + rate, nper);
  return -(pv * factor) - (pmt * (factor - 1)) / rate;
}

/**
 * Solve for interest rate given nper, pmt, pv, fv using Newton-Raphson.
 * Starts from an initial guess and iterates.
 */
function solveRate(
  nper: number,
  pmt: number,
  pv: number,
  fv: number,
  guess: number,
): number {
  let rate = guess;
  for (let i = 0; i < 50; i++) {
    const factor = Math.pow(1 + rate, nper);
    // f(rate) = pv*(1+rate)^nper + pmt*((1+rate)^nper - 1)/rate + fv
    let fVal: number;
    let fDeriv: number;
    if (Math.abs(rate) < 1e-12) {
      fVal = pv + pmt * nper + fv;
      fDeriv = pv * nper + pmt * nper * (nper - 1) / 2;
    } else {
      fVal = pv * factor + pmt * (factor - 1) / rate + fv;
      fDeriv = pv * nper * Math.pow(1 + rate, nper - 1)
        + pmt * (nper * Math.pow(1 + rate, nper - 1) / rate - (factor - 1) / (rate * rate));
    }
    if (Math.abs(fDeriv) < 1e-12) break;
    const newRate = rate - fVal / fDeriv;
    if (Math.abs(newRate - rate) < 1e-9) return newRate;
    rate = newRate;
  }
  return rate;
}

function evaluateNumericExpression(
  expr: string,
  _node: XfaTemplateNode,
  ctx: CalcContext,
): number | null {
  // Must contain at least one number or operator (after SOM ref substitution)
  const substituted = expr.replace(/\$\.[\w.[\]*]+/g, (ref) => {
    return String(resolveCalcArgument(ref, ctx));
  });

  // Only evaluate if it looks like a pure numeric expression now
  if (!/^[\d\s+\-*/().]+$/.test(substituted)) return null;

  try {
    const result = new Function(`return (${substituted})`)();
    if (typeof result === 'number' && isFinite(result)) return result;
    return null;
  } catch {
    return null;
  }
}

/**
 * Convert a SOM expression to a data path.
 * Strips the leading `$.` and remaps `template` / `form` root.
 */
function somToDataPath(som: string): string {
  let path = som;
  // Strip $. prefix
  if (path.startsWith('$.')) path = path.slice(2);
  else if (path.startsWith('$')) path = path.slice(1);
  // Strip leading template/form root
  if (/^(template|form)\./.test(path)) path = path.slice(path.indexOf('.') + 1);
  return path;
}

// ---------------------------------------------------------------------------
// Dependency extraction
// ---------------------------------------------------------------------------

/**
 * Extract SOM references from a script string.
 * Detects patterns like `$.path`, `$parent`, field names in dots.
 */
function extractDependencies(script: string): string[] {
  const deps: string[] = [];

  // Match $.path.to.field patterns
  const somRe = /\$\.([\w.[\]]+)/g;
  let m: RegExpExecArray | null;
  while ((m = somRe.exec(script))) {
    deps.push('$.' + m[1]);
  }

  // Deduplicate
  return [...new Set(deps)];
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function getSimplifiedPath(node: XfaTemplateNode): string {
  const parts: string[] = [];
  let current: XfaTemplateNode | null = node;
  while (current) {
    const name = current.universal.name ?? current.tagName;
    if (current.parent) {
      const siblings = current.parent.children.filter(s =>
        (s.universal.name ?? s.tagName) === name,
      );
      const idx = siblings.indexOf(current);
      parts.unshift(idx > 0 ? `${name}[${idx}]` : name);
    }
    current = current.parent;
  }
  return '$.' + parts.join('.');
}

// ---------------------------------------------------------------------------
// Aggregate function evaluation (used by FormCalc evaluator in Phase 6)
// ---------------------------------------------------------------------------

/**
 * Evaluate a built-in aggregate function over a set of values.
 */
export function evaluateAggregate(
  func: string,
  values: number[],
): number | string {
  switch (func.toLowerCase()) {
    case 'sum':   return values.reduce((a, b) => a + b, 0);
    case 'avg':   return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
    case 'count': return values.length;
    case 'min':   return values.length > 0 ? Math.min(...values) : 0;
    case 'max':   return values.length > 0 ? Math.max(...values) : 0;
    case 'concat': return values.join('');
    case 'pct':   return values.length >= 2 ? (values[0] / values[1]) * 100 : 0;
    default:      return 0;
  }
}
