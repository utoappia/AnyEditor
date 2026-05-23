/**
 * FormCalc Evaluator per §25.
 *
 * Tree-walking interpreter with ~90 built-in functions.
 * Operates in the context of an XFA form with access to field values
 * via SOM references.
 */

import type { AstNode } from './ast';
import { FormCalcParser } from './parser';
import { formatPicture } from '../xfa-picture';
import { DEFAULT_LOCALE } from '../xfa-locale';
import { parseMeasurement, measurementToPoints } from '../xfa-measurements';
import { parseCanonicalInput } from '../xfa-canonical';
import { XfaUtilObject } from '../xfa-javascript-bridge';

// ---------------------------------------------------------------------------
// Evaluation context
// ---------------------------------------------------------------------------

export type FormCalcExternalFn = (name: string, args: any[]) => any;

export interface EvalContext {
  /** Resolve a SOM reference to a value. */
  resolveRef?: (path: string) => any;
  /** Set a value via SOM reference. */
  setRef?: (path: string, value: any) => void;
  /** Access external field values by SOM path. */
  getFieldValue?: (path: string) => string;
  /** Set external field value. */
  setFieldValue?: (path: string, value: string) => void;
  /** External function overrides. */
  externalFn?: FormCalcExternalFn;
}

// ---------------------------------------------------------------------------
// Signal types for control flow
// ---------------------------------------------------------------------------

class ReturnSignal { constructor(public value?: any) {} }
class BreakSignal {}
class ContinueSignal {}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

export class FormCalcEvaluator {
  private vars = new Map<string, any>();
  private funcs = new Map<string, { params: string[]; body: AstNode }>();
  private ctx: EvalContext;

  constructor(ctx: EvalContext = {}) {
    this.ctx = ctx;
  }

  /**
   * Execute a FormCalc script and return the result.
   */
  execute(source: string): any {
    const parser = new FormCalcParser(source);
    const ast = parser.parse();
    return this.eval(ast);
  }

  /**
   * Evaluate an AST node.
   */
  eval(node: AstNode): any {
    switch (node.kind) {
      case 'number': return node.value;
      case 'string': return node.value;
      case 'bool':   return node.value;
      case 'null':   return null;

      case 'identifier': {
        // Check local vars first, then functions
        if (this.vars.has(node.name)) return this.vars.get(node.name);
        if (this.funcs.has(node.name)) return this.funcs.get(node.name);
        return undefined;
      }

      case 'deref': {
        if (this.ctx.resolveRef) return this.ctx.resolveRef(node.path);
        if (this.ctx.getFieldValue) {
          let path = node.path;
          if (path.startsWith('$.')) path = path.slice(2);
          return this.ctx.getFieldValue(path);
        }
        return null;
      }

      case 'member': {
        const obj = this.eval(node.object);
        if (obj == null) return null;
        if (typeof obj === 'object') return (obj as any)[node.property];
        // String length, etc.
        if (typeof obj === 'string' && node.property === 'length') return obj.length;
        return undefined;
      }

      case 'index': {
        const obj = this.eval(node.object);
        const idx = this.eval(node.index);
        if (Array.isArray(obj) && typeof idx === 'number') return obj[idx];
        if (typeof obj === 'string' && typeof idx === 'number') return obj[idx];
        return undefined;
      }

      case 'assign': {
        let value = this.eval(node.value);
        if (node.target.kind === 'identifier') {
          this.vars.set(node.target.name, value);
        } else if (node.target.kind === 'deref') {
          if (this.ctx.setRef) this.ctx.setRef(node.target.path, value);
          else if (this.ctx.setFieldValue) {
            let path = node.target.path;
            if (path.startsWith('$.')) path = path.slice(2);
            this.ctx.setFieldValue(path, String(value));
          }
        } else if (node.target.kind === 'member') {
          const obj = this.eval(node.target.object);
          if (obj && typeof obj === 'object') (obj as any)[node.target.property] = value;
        }
        return value;
      }

      case 'binary': {
        // Short-circuit for logical ops
        if (node.op === '&&') { return this.eval(node.left) && this.eval(node.right); }
        if (node.op === '||') { return this.eval(node.left) || this.eval(node.right); }

        const left = this.eval(node.left);
        const right = this.eval(node.right);
        return evalBinaryOp(node.op, left, right);
      }

      case 'unary': {
        const operand = this.eval(node.operand);
        if (node.op === '-') return -toNumber(operand);
        if (node.op === '!') return !operand;
        if (node.op === '+') return +toNumber(operand);
        return operand;
      }

      case 'call': {
        return this.callFunction(node.func, node.args.map(a => this.eval(a)));
      }

      case 'if': {
        const cond = this.eval(node.condition);
        if (cond) return this.eval(node.then);
        if (node.else) return this.eval(node.else);
        return null;
      }

      case 'while': {
        let iterations = 0;
        while (this.eval(node.condition) && iterations < 10000) {
          try { this.eval(node.body); } catch (e) {
            if (e instanceof BreakSignal) break;
            if (e instanceof ContinueSignal) continue;
            throw e;
          }
          iterations++;
        }
        return null;
      }

      case 'for': {
        this.eval(node.init);
        let iterations = 0;
        while (this.eval(node.condition) && iterations < 10000) {
          try { this.eval(node.body); } catch (e) {
            if (e instanceof BreakSignal) break;
            if (e instanceof ContinueSignal) { /* fall through to step */ }
            else throw e;
          }
          this.eval(node.step);
          iterations++;
        }
        return null;
      }

      case 'foreach': {
        const iterable = this.eval(node.iterable);
        if (!Array.isArray(iterable)) return null;
        for (const item of iterable) {
          this.vars.set(node.varName, item);
          try { this.eval(node.body); } catch (e) {
            if (e instanceof BreakSignal) break;
            if (e instanceof ContinueSignal) continue;
            throw e;
          }
        }
        return null;
      }

      case 'block': {
        let result: any = null;
        for (const stmt of node.statements) {
          result = this.eval(stmt);
        }
        return result;
      }

      case 'var': {
        const val = node.init ? this.eval(node.init) : null;
        this.vars.set(node.name, val);
        return val;
      }

      case 'func': {
        this.funcs.set(node.name, { params: node.params, body: node.body });
        return null;
      }

      case 'return': {
        throw new ReturnSignal(node.value ? this.eval(node.value) : null);
      }

      case 'break':    throw new BreakSignal();
      case 'continue': throw new ContinueSignal();

      case 'declare': return null;
    }
  }

  // -----------------------------------------------------------------------
  // Built-in function dispatch
  // -----------------------------------------------------------------------

  private callFunction(name: string, rawArgs: any[]): any {
    // Check user-defined functions first
    if (this.funcs.has(name)) {
      const fn = this.funcs.get(name)!;
      const scope = new Map<string, any>(this.vars);
      for (let i = 0; i < fn.params.length; i++) {
        scope.set(fn.params[i], rawArgs[i] ?? null);
      }
      const savedVars = this.vars;
      this.vars = scope;
      try {
        return this.eval(fn.body);
      } finally {
        this.vars = savedVars;
      }
    }

    // Check external overrides
    if (this.ctx.externalFn) {
      const result = this.ctx.externalFn(name, rawArgs);
      if (result !== undefined) return result;
    }

    return callBuiltin(name, rawArgs, this.ctx);
  }
}

// ---------------------------------------------------------------------------
// Binary operator evaluation
// ---------------------------------------------------------------------------

function evalBinaryOp(op: string, left: any, right: any): any {
  // String concatenation
  if (op === '+' && (typeof left === 'string' || typeof right === 'string')) {
    return String(left ?? '') + String(right ?? '');
  }

  switch (op) {
    case '+':  return toNumber(left) + toNumber(right);
    case '-':  return toNumber(left) - toNumber(right);
    case '*':  return toNumber(left) * toNumber(right);
    case '/':  { const r = toNumber(right); return r !== 0 ? toNumber(left) / r : Infinity; }
    case '%':  { const r = toNumber(right); return r !== 0 ? toNumber(left) % r : NaN; }
    case '<':  return compare(left, right) < 0;
    case '>':  return compare(left, right) > 0;
    case '<=': return compare(left, right) <= 0;
    case '>=': return compare(left, right) >= 0;
    case '==': return left == right; // loose equality per FormCalc spec
    case '!=': return left != right;
    default:   return NaN;
  }
}

function compare(a: any, b: any): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function toNumber(v: any): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const n = Number(v); return isNaN(n) ? 0 : n; }
  if (v == null) return 0;
  if (v === true) return 1;
  if (v === false) return 0;
  return 0;
}

// ---------------------------------------------------------------------------
// Built-in functions (~90 per §25)
// ---------------------------------------------------------------------------

function callBuiltin(name: string, args: any[], ctx: EvalContext): any {
  const n = name.toLowerCase();

  // ---- Aggregate functions ----
  if (n === 'sum')   return (args[0] as number[] ?? []).reduce((a: number, b: number) => a + b, 0);
  if (n === 'avg')   { const a = args[0] as number[] ?? []; return a.length > 0 ? a.reduce((s: number, v: number) => s + v, 0) / a.length : 0; }
  if (n === 'count') return Array.isArray(args[0]) ? args[0].length : 0;
  if (n === 'min')   { if (Array.isArray(args[0])) { const a = args[0].filter((v: any) => typeof v === 'number'); return a.length > 0 ? Math.min(...a) : 0; } return args[1] != null ? Math.min(toNumber(args[0]), toNumber(args[1])) : toNumber(args[0]); }
  if (n === 'max')   { if (Array.isArray(args[0])) { const a = args[0].filter((v: any) => typeof v === 'number'); return a.length > 0 ? Math.max(...a) : 0; } return args[1] != null ? Math.max(toNumber(args[0]), toNumber(args[1])) : toNumber(args[0]); }
  if (n === 'concat') return args.map(a => String(a ?? '')).join('');

  // ---- Date/Time functions ----
  if (n === 'date')     return formCalcDate(args[0]);
  if (n === 'datenum')  return formCalcDateNum(args[0]);
  if (n === 'num2date') return formCalcNum2Date(toNumber(args[0]));
  if (n === 'time')     return formCalcTime(args[0]);
  if (n === 'timenum')  return formCalcTimeNum(args[0]);
  if (n === 'num2time') return formCalcNum2Time(toNumber(args[0]));
  if (n === 'timefmt')  return formCalcTimeFmt(args[0], args[1]);
  if (n === 'date2num') return formCalcDateNum(args[0]);
  if (n === 'datefmt')  return formCalcDateFmt(args[0], args[1]);

  // ---- Math functions ----
  if (n === 'abs')   return Math.abs(toNumber(args[0]));
  if (n === 'ceil')  return Math.ceil(toNumber(args[0]));
  if (n === 'floor') return Math.floor(toNumber(args[0]));
  if (n === 'round') { const d = args[1] != null ? toNumber(args[1]) : 0; const f = Math.pow(10, d); return Math.round(toNumber(args[0]) * f) / f; }
  if (n === 'sqrt')  return Math.sqrt(Math.abs(toNumber(args[0])));
  if (n === 'mod')   return toNumber(args[0]) % toNumber(args[1]);
  if (n === 'pow')   return Math.pow(toNumber(args[0]), toNumber(args[1]));
  if (n === 'log')   return Math.log(toNumber(args[0]));
  if (n === 'exp')   return Math.exp(toNumber(args[0]));
  if (n === 'pi')    return Math.PI;
  if (n === 'atan2') return Math.atan2(toNumber(args[0]), toNumber(args[1]));
  if (n === 'sin')   return Math.sin(toNumber(args[0]));
  if (n === 'cos')   return Math.cos(toNumber(args[0]));
  if (n === 'tan')   return Math.tan(toNumber(args[0]));
  if (n === 'asin')  return Math.asin(toNumber(args[0]));
  if (n === 'acos')  return Math.acos(toNumber(args[0]));
  if (n === 'atan')  return Math.atan(toNumber(args[0]));

  // ---- String functions ----
  if (n === 'len')    return String(args[0] ?? '').length;
  if (n === 'left')   return String(args[0] ?? '').slice(0, toNumber(args[1]));
  if (n === 'right')  { const s = String(args[0] ?? ''); return s.slice(s.length - toNumber(args[1])); }
  if (n === 'mid')    return String(args[0] ?? '').slice(toNumber(args[1]) - 1, toNumber(args[1]) - 1 + toNumber(args[2]));
  if (n === 'substr') return String(args[0] ?? '').slice(toNumber(args[1]) - 1, toNumber(args[1]) - 1 + toNumber(args[2]));
  if (n === 'upper')  return String(args[0] ?? '').toUpperCase();
  if (n === 'lower')  return String(args[0] ?? '').toLowerCase();
  if (n === 'ltrim')  return String(args[0] ?? '').trimStart();
  if (n === 'rtrim')  return String(args[0] ?? '').trimEnd();
  if (n === 'trim')   return String(args[0] ?? '').trim();
  if (n === 'replace') { const s = String(args[0] ?? ''); return s.split(String(args[1])).join(String(args[2])); }
  if (n === 'at')     { const s = String(args[0] ?? ''); const sub = String(args[1] ?? ''); const idx = s.indexOf(sub); return idx < 0 ? 0 : idx + 1; }
  if (n === 'chr')    return String.fromCharCode(toNumber(args[0]));
  if (n === 'asc')    { const s = String(args[0] ?? ''); return s.length > 0 ? s.charCodeAt(0) : 0; }
  if (n === 'space')  return ' '.repeat(Math.max(0, toNumber(args[0])));
  if (n === 'str')    return String(args[0] ?? '');
  if (n === 'num')    return String(toNumber(args[0]));
  if (n === 'format') return formatPicture(String(args[0] ?? ''), args[1] ?? null, { category: 'num', locale: DEFAULT_LOCALE });
  if (n === 'parse') { const result = parseCanonicalInput(String(args[0] ?? ''), args[1] ?? '', { category: 'num', locale: DEFAULT_LOCALE }); return result !== null ? toNumber(result) : toNumber(args[0]); }
  // ---- Financial functions (per §25) ----
  if (n === 'apr')    return finApr(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]));
  if (n === 'cterm')  return finCterm(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]));
  if (n === 'fv')     return finFV(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]), toNumber(args[3]), args[4] as 'end' | 'begin' | undefined);
  if (n === 'ipmt')   return finIPmt(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]), toNumber(args[3]), toNumber(args[4]), args[5] as 'end' | 'begin' | undefined);
  if (n === 'npv')    return finNPV(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]));
  if (n === 'pmt')    return finPmt(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]), toNumber(args[3]), args[4] as 'end' | 'begin' | undefined);
  if (n === 'ppmt')   return finPPmt(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]), toNumber(args[3]), toNumber(args[4]), args[5] as 'end' | 'begin' | undefined);
  if (n === 'pv')     return finPV(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]), toNumber(args[3]), args[4] as 'end' | 'begin' | undefined);
  if (n === 'rate')   return finRate(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]), toNumber(args[3]));
  if (n === 'term')   return finTerm(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]));

  // ---- Logical functions ----
  if (n === 'if')     return args[0] ? args[1] : (args[2] ?? null);
  if (n === 'within') { const v = toNumber(args[0]); const lo = toNumber(args[1]); const hi = toNumber(args[2]); return v >= lo && v <= hi; }
  if (n === 'oneof')  { const v = args[0]; return Array.isArray(args[1]) ? args[1].includes(v) : false; }
  if (n === 'exists') { const path = String(args[0] ?? ''); if (ctx.getFieldValue) return ctx.getFieldValue(path) !== null; return false; }
  if (n === 'hasvalue') return args[0] != null && String(args[0]).trim() !== '';
  if (n === 'isnull')  return args[0] == null;
  if (n === 'isnum')   return !isNaN(toNumber(args[0]));
  if (n === 'empty')   return args[0] == null || String(args[0]).trim() === '';

  // ---- Type checking ----
  if (n === 'is') {
    const typeName = String(args[1] ?? '').toLowerCase();
    switch (typeName) {
      case 'number': return typeof args[0] === 'number';
      case 'string': return typeof args[0] === 'string';
      case 'boolean': return typeof args[0] === 'boolean';
      case 'null': return args[0] == null;
      case 'object': return typeof args[0] === 'object' && args[0] !== null;
      default: return false;
    }
  }

  // ---- SOM / Reference functions ----
  if (n === 'ref')     return args[0] ?? '';
  if (n === 'eval')    { try { const sub = new FormCalcEvaluator(ctx); return sub.execute(String(args[0] ?? '')); } catch { return String(args[0] ?? ''); } }
  if (n === 'get')     { const p = String(args[0] ?? ''); if (ctx.getFieldValue) return ctx.getFieldValue(p); return null; }
  if (n === 'put')     { const p = String(args[0] ?? ''); const v = String(args[1] ?? ''); if (ctx.setFieldValue) ctx.setFieldValue(p, v); return null; }

  // ---- Unit conversion ----
  if (n === 'unittype')  { const m = parseMeasurement(String(args[0] ?? '')); return m ? m.unit : 'pt'; }
  if (n === 'unitvalue') { const m = parseMeasurement(String(args[0] ?? '')); return m ? measurementToPoints(m) : toNumber(args[0]); }

  // ---- Miscellaneous ----
  if (n === 'guess')    return formCalcGuess(args[0]);
  if (n === 'printf')   return new XfaUtilObject().printf(String(args[0] ?? ''), ...args.slice(1));
  if (n === 'locale')   return args[0] != null ? String(args[0]) : 'en_US';
  if (n === 'price')    return finPrice(toNumber(args[0]), toNumber(args[1]), toNumber(args[2]), toNumber(args[3]));
  if (n === 'pct')      { const a = toNumber(args[0]); const b = toNumber(args[1]); return b !== 0 ? (a / b) * 100 : 0; }

  // ---- Additional date/time functions ----
  if (n === 'year')     { const d = parseFormCalcDate(args[0]); return d ? d.getFullYear() : 0; }
  if (n === 'month')    { const d = parseFormCalcDate(args[0]); return d ? d.getMonth() + 1 : 0; }
  if (n === 'day')      { const d = parseFormCalcDate(args[0]); return d ? d.getDate() : 0; }
  if (n === 'hour')     { const t = String(args[0] ?? ''); const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t); return m ? parseInt(m[1]) : 0; }
  if (n === 'minute')   { const t = String(args[0] ?? ''); const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t); return m ? parseInt(m[2]) : 0; }
  if (n === 'second')   { const t = String(args[0] ?? ''); const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t); return m ? parseInt(m[3] ?? '0') : 0; }
  if (n === 'datediff') { const d1 = parseFormCalcDate(args[0]); const d2 = parseFormCalcDate(args[1]); if (!d1 || !d2) return 0; return Math.round((d2.getTime() - d1.getTime()) / 86400000); }
  if (n === 'weekday')  { const d = parseFormCalcDate(args[0]); if (!d) return 0; const day = d.getDay(); return day === 0 ? 7 : day; }

  // ---- Additional math functions ----
  if (n === 'trunc')    { const decimals = args[1] != null ? toNumber(args[1]) : 0; const f = Math.pow(10, decimals); return Math.trunc(toNumber(args[0]) * f) / f; }
  if (n === 'sign')     { const v = toNumber(args[0]); return v > 0 ? 1 : v < 0 ? -1 : 0; }
  if (n === 'choose')   { const idx = Math.round(toNumber(args[0])) - 1; return idx >= 0 && idx < args.length - 1 ? args[idx + 1] : null; }
  if (n === 'positive') { return toNumber(args[0]) > 0 ? 1 : 0; }

  // Unknown function — return null
  return null;
}

// ---------------------------------------------------------------------------
// Date/Time helpers
// ---------------------------------------------------------------------------

function formCalcDate(v: any): string {
  if (typeof v === 'number') return formCalcNum2Date(v);
  return String(v ?? '');
}

function formCalcDateNum(v: any): number {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  if (!s) return 0;
  const d = new Date(s);
  return isNaN(d.getTime()) ? 0 : d.getTime() / 86400000;
}

function formCalcNum2Date(n: number): string {
  if (!isFinite(n) || n === 0) return '';
  const d = new Date(n * 86400000);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formCalcTime(v: any): string {
  if (typeof v === 'number') return formCalcNum2Time(v);
  const s = String(v ?? '').trim();
  if (!s) return '';
  const m = /^(\d{1,2}):?(\d{2}):?(\d{2})?$/.exec(s);
  if (!m) return s;
  const h = parseInt(m[1]) % 24;
  const min = Math.min(parseInt(m[2]), 59);
  const sec = Math.min(parseInt(m[3] ?? '0'), 59);
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function formCalcTimeNum(v: any): number {
  if (typeof v === 'number') return v;
  const s = String(v ?? '');
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!m) return 0;
  return (parseInt(m[1]) * 3600 + parseInt(m[2]) * 60 + parseInt(m[3] ?? '0')) * 1000;
}

function formCalcNum2Time(n: number): string {
  if (!isFinite(n) || n === 0) return '';
  const totalSec = Math.floor(n / 1000);
  const h = Math.floor(totalSec / 3600) % 24;
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formCalcTimeFmt(v: any, fmt: any): string {
  const normalized = formCalcTime(v);
  if (!normalized) return '';
  if (!fmt) return normalized;
  const parts = /^(\d{2}):(\d{2}):(\d{2})$/.exec(normalized);
  if (!parts) return normalized;
  const h = parseInt(parts[1]);
  const m = parseInt(parts[2]);
  const s = parseInt(parts[3]);
  let result = fmt;
  result = result.replace(/HH/g, String(h).padStart(2, '0'));
  result = result.replace(/MM/g, String(m).padStart(2, '0'));
  result = result.replace(/SS/g, String(s).padStart(2, '0'));
  result = result.replace(/mm/g, String(m).padStart(2, '0'));
  result = result.replace(/ss/g, String(s).padStart(2, '0'));
  result = result.replace(/A/g, h >= 12 ? 'PM' : 'AM');
  result = result.replace(/a/g, h >= 12 ? 'pm' : 'am');
  return result;
}

// ---------------------------------------------------------------------------
// Financial functions (per §25)
// ---------------------------------------------------------------------------

/** Annual Percentage Rate. rate = ((fv/pv)^(1/nper) - 1) * (pmt/|pmt|) adjustments for begin mode. */
function finApr(rate: number, nper: number, pmt: number, pv?: number, fv?: number, when?: 'end' | 'begin'): number {
  // Use Newton's method to solve for rate given other params
  if (nper === 0) return 0;
  let r = Math.abs(rate) < 1e-10 ? 0.1 : rate;
  for (let i = 0; i < 100; i++) {
    const f = finPV(r, nper, pmt, pv ?? 0, when) + finFV(r, nper, pmt, fv ?? 0, when);
    const df = finPVRateDerivative(r, nper, pmt, when);
    if (Math.abs(df) < 1e-20) break;
    r = r - f / df;
    if (Math.abs(r) < 1e-10) return r;
  }
  return r;
}

/** Number of compounding periods. */
function finCterm(rate: number, pmt: number, pv: number, fv?: number, when?: 'end' | 'begin'): number {
  if (Math.abs(rate) < 1e-10) {
    if (Math.abs(pmt) < 1e-10) return 0;
    return Math.round(-(pv + (fv ?? 0)) / pmt);
  }
  if (Math.abs(pmt) < 1e-10 && Math.abs(rate) > 1e-10) {
    if (pv === 0) return 0;
    return Math.log((fv ?? 0) / -pv) / Math.log(1 + rate);
  }
  // Newton's method
  let n = 10;
  for (let i = 0; i < 100; i++) {
    const f = finPV(rate, n, pmt, pv, when) + finFV(rate, n, pmt, fv ?? 0, when);
    if (Math.abs(f) < 1e-8) return Math.round(n);
    const df = -pmt + (pmt * (1 + rate * (when === 'begin' ? 1 : 0)) + (fv ?? 0) * rate) * Math.pow(1 + rate, -(n + 1));
    if (Math.abs(df) < 1e-20) break;
    n = n - f / df;
  }
  return Math.round(n);
}

/** Future Value. FV = -PV*(1+r)^n - PMT*((1+r)^n - 1)/r */
function finFV(rate: number, nper: number, pmt: number, pv?: number, when?: 'end' | 'begin'): number {
  const r = rate;
  if (Math.abs(r) < 1e-10) {
    return -(pv ?? 0) - pmt * nper;
  }
  const end = when === 'begin' ? 1 : 0;
  const factor = Math.pow(1 + r, nper);
  return -pmt * ((factor - 1 + end) / r) - (pv ?? 0) * factor;
}

/** Interest portion of a payment. */
function finIPmt(rate: number, per: number, nper: number, pv: number, fv?: number, when?: 'end' | 'begin'): number {
  const r = rate;
  const p = Math.round(per);
  const n = Math.round(nper);
  if (p < 1 || p > n) return 0;
  const end = when === 'begin' ? 1 : 0;
  // IPMT = -PV*(1+r)^(p-1)*r - PMT*((1+r)^(p-1) - 1) (for first p periods)
  // But easier: compute balance before payment, interest = balance * rate
  const pmtVal = finPmt(r, nper, pv, fv ?? 0, when);
  let balance = finPV(r, nper, pmtVal, pv, when);
  // Balance before payment p: we need balance after p-1 payments
  // Balance after k payments: -PV*(1+r)^k - PMT*((1+r)^k - 1)/r
  const k = p - 1;
  if (Math.abs(r) < 1e-10) {
    balance = -(pv ?? 0) - pmtVal * k;
  } else {
    balance = -pmtVal * ((Math.pow(1 + r, k) - 1 + end) / r) - (pv ?? 0) * Math.pow(1 + r, k);
  }
  return balance * r;
}

/** Net Present Value. NPV = sum of cashflow[i] / (1+rate)^i */
function finNPV(rate: number, value1: number, value2: number, ...values: number[]): number {
  const r = rate;
  const allValues = [value1, value2, ...values];
  let npv = 0;
  for (let i = 0; i < allValues.length; i++) {
    npv += allValues[i] / Math.pow(1 + r, i + 1);
  }
  return npv;
}

/** Payment (annuity). PMT = -(PV*r*(1+r)^n + FV*r) / ((1+r)^n - 1) */
function finPmt(rate: number, nper: number, pv: number, fv?: number, when?: 'end' | 'begin'): number {
  const r = rate;
  const n = Math.round(nper);
  if (n === 0) return 0;
  if (Math.abs(r) < 1e-10) {
    return -((pv + (fv ?? 0)) / n);
  }
  const end = when === 'begin' ? 1 : 0;
  const factor = Math.pow(1 + r, n);
  return -((pv * r * factor + (fv ?? 0) * r) / (factor - 1 + end));
}

/** Principal portion of a payment. PPMT = PMT - IPMT */
function finPPmt(rate: number, per: number, nper: number, pv: number, fv?: number, when?: 'end' | 'begin'): number {
  const pmt = finPmt(rate, nper, pv, fv, when);
  const ipmt = finIPmt(rate, per, nper, pv, fv, when);
  return pmt - ipmt;
}

/** Present Value. PV = -(FV + PMT*((1+r)^n - 1)/r) / (1+r)^n */
function finPV(rate: number, nper: number, pmt: number, fv?: number, when?: 'end' | 'begin'): number {
  const r = rate;
  if (Math.abs(r) < 1e-10) {
    return -(fv ?? 0) - pmt * nper;
  }
  const end = when === 'begin' ? 1 : 0;
  const factor = Math.pow(1 + r, nper);
  return -((fv ?? 0) + pmt * ((factor - 1 + end) / r)) / factor;
}

/** Derivative of PV with respect to rate (for Newton's method). */
function finPVRateDerivative(rate: number, nper: number, pmt: number, when?: 'end' | 'begin'): number {
  const r = rate;
  const n = Math.round(nper);
  const end = when === 'begin' ? 1 : 0;
  const factor = Math.pow(1 + r, nper);
  const factor2 = Math.pow(1 + r, nper - 1);
  return -pmt * (nper * factor2 - (nper - 1 + end) * ((factor - 1) / (r * r))) / factor;
}

/** Interest rate via Newton's method. */
function finRate(nper: number, pmt: number, pv: number, fv?: number, when?: 'end' | 'begin', guess?: number): number {
  let r = guess ?? 0.1;
  for (let i = 0; i < 200; i++) {
    const f = finPV(r, nper, pmt, fv, when) + finFV(r, nper, pmt, pv, when);
    const df = finPVRateDerivative(r, nper, pmt, when);
    if (Math.abs(df) < 1e-20) break;
    r = r - f / df;
    if (Math.abs(r) < 1e-10) return r;
  }
  return r;
}

/** Term (number of periods for reaching a target FV). */
function finTerm(rate: number, pmt: number, pv: number, fv?: number, when?: 'end' | 'begin'): number {
  return finCterm(rate, pmt, pv, fv, when);
}

// ---------------------------------------------------------------------------
// Additional helper functions
// ---------------------------------------------------------------------------

/** Parse a FormCalc date value (number = days since epoch, string = YYYY-MM-DD). */
function parseFormCalcDate(v: any): Date | null {
  if (v == null) return null;
  if (typeof v === 'number') {
    if (!isFinite(v) || v === 0) return null;
    return new Date(v * 86400000);
  }
  const s = String(v).trim();
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/** Format a date value with an optional picture pattern. */
function formCalcDateFmt(v: any, fmt: any): string {
  const d = parseFormCalcDate(v);
  if (!d) return String(v ?? '');
  const fmtStr = String(fmt ?? '');
  if (!fmtStr) {
    // Default: YYYY-MM-DD
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  // Replace Y/M/D/h/m/s placeholders
  return fmtStr
    .replace(/YYYY/g, String(d.getFullYear()))
    .replace(/YY/g, String(d.getFullYear()).slice(-2))
    .replace(/MM/g, String(d.getMonth() + 1).padStart(2, '0'))
    .replace(/M/g, String(d.getMonth() + 1))
    .replace(/DD/g, String(d.getDate()).padStart(2, '0'))
    .replace(/D/g, String(d.getDate()))
    .replace(/hh/g, String(d.getHours()).padStart(2, '0'))
    .replace(/h/g, String(d.getHours()))
    .replace(/mm/g, String(d.getMinutes()).padStart(2, '0'))
    .replace(/m/g, String(d.getMinutes()))
    .replace(/ss/g, String(d.getSeconds()).padStart(2, '0'))
    .replace(/s/g, String(d.getSeconds()));
}

/** Guess the type of a value: 'numeric', 'date', or 'text'. */
function formCalcGuess(v: any): string {
  if (typeof v === 'number') {
    // A number could be a date if it's a plausible day count
    if (isFinite(v) && v > 10000 && v < 100000) return 'date';
    return 'numeric';
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'date';
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return 'date';
    if (!isNaN(Number(s)) && s !== '') return 'numeric';
  }
  return 'text';
}

/** Bond price calculation. Price(rate, redemption, frequency, basis). */
function finPrice(rate: number, redemption: number, frequency: number, basis: number): number {
  // Simplified: basis 0 (US 30/360)
  const r = rate / frequency;
  const nper = frequency; // periods to maturity (simplified)
  if (Math.abs(r) < 1e-10) return redemption;
  const pvCoupons = (redemption * r) * (1 - 1 / Math.pow(1 + r, nper)) / r;
  const pvRedemption = redemption / Math.pow(1 + r, nper);
  return pvCoupons + pvRedemption;
}
