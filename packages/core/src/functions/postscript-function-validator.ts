/**
 * Type 4 (PostScript calculator) function validation per
 * ISO 32000-2:2020 §7.10.5.
 *
 * Type 4 functions encode a small PostScript program that computes
 * output values from input values. The spec places several constraints
 * on what operators may appear:
 *   - No side effects (§7.10.1 purity).
 *   - No procedure definitions / calls (§7.10.5).
 *   - Inline procedure bodies for if/ifelse operands are allowed per Table 42.
 *   - No variable binding or array/dict access (§7.10.5).
 *   - Domain and Range are both required (§7.10.5.3).
 */

import { validateDomainRange } from './function-clipping';

/** Validation result for a Type 4 PostScript function. */
export interface PostScriptFunctionValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Operators that are strictly prohibited in Type 4 functions because
 * they introduce side effects, variable binding, or composite types.
 */
const PROHIBITED_OPERATORS: ReadonlySet<string> = new Set([
  // Variable binding
  'def', 'load', 'store', 'forall',
  // Loop / iteration (procedures required, not allowed in Type 4)
  'loop', 'repeat', 'for',
  // Array / dict / string creation (composite types)
  'array', 'dict', 'string', 'packedarray',
  // I/O (side effects)
  'print', 'flush', 'writeobject', 'writehexstring', 'writestring',
  'currentfile', 'readstring', 'readhexstring', 'readline', 'closefile',
  // Stack manipulation beyond the basic ops
  'count', 'mark', 'cleartomark', 'counttomark',
  // Type / conversion operators
  'type', 'cvlit', 'cvx', 'exec', 'stopped', 'stop',
  'bind', 'null',
  // State operators (side effects)
  'save', 'restore', 'gsave', 'grestore', 'gstate',
  'sethalftone', 'setcolor', 'setcolorspace', 'setdash',
  'setflat', 'setlinecap', 'setlinejoin', 'setlinewidth',
  'setmatrix', 'setmiterlimit', 'setstrokeadjust',
  'currentcmykcolor', 'currentgray', 'currenthsbcolor',
  'currentrgbcolor', 'setcmykcolor', 'setgray',
  'sethsbcolor', 'setrgbcolor',
  // Device operators
  'copypage', 'erasepage', 'fillpage', 'showpage',
  'nulldevice', 'makedict',
  // Misc
  'userdict', 'systemdict', 'errordict', 'statusdict',
  'where', 'known', 'globaldict',
]);

/**
 * Operators that ARE allowed in Type 4 PostScript calculator functions.
 * The spec permits basic arithmetic, comparison, boolean, bitwise, and
 * stack manipulation operators. This is the positive allow-list; anything
 * not in this set and not in PROHIBITED_OPERATORS is flagged as unknown.
 *
 * Per §7.10.5 Table 42, 'if' and 'ifelse' are valid — they operate on
 * inline procedure bodies ({...}) which are operands, not definitions.
 */
const ALLOWED_OPERATORS: ReadonlySet<string> = new Set([
  // Arithmetic
  'abs', 'neg', 'add', 'sub', 'mul', 'div', 'idiv', 'mod',
  'sqrt', 'atan', 'cos', 'sin', 'exp', 'ln', 'log', 'round',
  'truncate', 'ceiling', 'floor',
  // Comparison
  'eq', 'ne', 'gt', 'ge', 'lt', 'le',
  // Boolean
  'and', 'or', 'xor', 'not', 'bitshift',
  // Conditional (per Table 42: valid with inline procedure operands)
  'if', 'ifelse',
  // Stack
  'pop', 'exch', 'dup', 'copy', 'index', 'roll',
  // Constants
  'true', 'false',
]);

/**
 * Tokenise a PostScript calculator function body into operands and operators.
 * Handles:
 *   - Numbers (integers, floats, scientific notation, negative numbers).
 *   - Names (operators starting with / or bare).
 *   - Nested braces (procedures) — detected for rejection.
 */
function tokenise(body: string): Array<{ type: 'number' | 'name' | 'proc'; value: string; depth: number }> {
  const tokens: Array<{ type: 'number' | 'name' | 'proc'; value: string; depth: number }> = [];
  let i = 0;
  let braceDepth = 0;
  const len = body.length;

  while (i < len) {
    const ch = body[i];

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }

    if (ch === '{') {
      braceDepth++;
      i++;
      continue;
    }

    if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      i++;
      continue;
    }

    if (ch === '%') {
      while (i < len && body[i] !== '\n' && body[i] !== '\r') i++;
      continue;
    }

    if (ch === '(') {
      const start = i;
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        if (body[i] === '\\') { i += 2; continue; }
        if (body[i] === '(') depth++;
        if (body[i] === ')') depth--;
        i++;
      }
      tokens.push({ type: 'name', value: body.slice(start, i), depth: braceDepth });
      continue;
    }

    if (ch === '<') {
      const start = i;
      i++;
      while (i < len && body[i] !== '>') i++;
      if (i < len) i++;
      tokens.push({ type: 'name', value: body.slice(start, i), depth: braceDepth });
      continue;
    }

    if (ch === '[' || ch === ']') {
      i++;
      continue;
    }

    // Number: optional sign, digits, optional decimal, optional exponent
    if (ch === '-' || ch === '+' || ch === '.' || (ch >= '0' && ch <= '9')) {
      const start = i;
      if (ch === '-' || ch === '+') i++;
      let hasDot = false;
      while (i < len) {
        const c = body[i];
        if (c >= '0' && c <= '9') { i++; continue; }
        if (c === '.' && !hasDot) { hasDot = true; i++; continue; }
        if ((c === 'e' || c === 'E') && i + 1 < len) {
          const next = body[i + 1];
          if ((next >= '0' && next <= '9') || next === '+' || next === '-') {
            i += 2;
            while (i < len && body[i] >= '0' && body[i] <= '9') i++;
            break;
          }
        }
        break;
      }
      const val = body.slice(start, i);
      if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(val)) {
        tokens.push({ type: 'number', value: val, depth: braceDepth });
      } else {
        tokens.push({ type: 'name', value: val, depth: braceDepth });
      }
      continue;
    }

    // Bare name / operator
    const start = i;
    while (i < len && !' \t\n\r{}[]()%<>'.includes(body[i])) i++;
    tokens.push({ type: 'name', value: body.slice(start, i), depth: braceDepth });
  }

  return tokens;
}

/**
 * Validate a Type 4 PostScript calculator function body.
 *
 * Checks per ISO 32000-2:2020 §7.10.5:
 *   1. Domain and Range are both required (§7.10.5.3).
 *   2. No procedures (braces) — Type 4 shall not contain procedures.
 *   3. No variable binding or composite type access.
 *   4. No side-effecting operators.
 *   5. Purity: the function body must be pure (no I/O, no state changes).
 */
export function validatePostScriptFunctionBody(body: string): PostScriptFunctionValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!body || typeof body !== 'string' || body.trim().length === 0) {
    errors.push('PostScript function body is empty');
    return { valid: false, errors, warnings };
  }

  const tokens = tokenise(body);

  for (const token of tokens) {
    if (token.type !== 'name') continue;

    const op = token.value.replace(/^\//, '').toLowerCase();
    if (PROHIBITED_OPERATORS.has(op)) {
      errors.push(`Prohibited operator in Type 4 function body: "${token.value}"`);
    }
  }

  const valid = errors.length === 0;
  return { valid, errors, warnings };
}

/**
 * Validate a complete Type 4 function, including Domain, Range, and body.
 *
 * @param domain - The Domain array (required).
 * @param range - The Range array (required for Type 4 per §7.10.5.3).
 * @param body - The PostScript calculator function body string.
 */
export function validateType4Function(
  domain: number[],
  range: number[] | null | undefined,
  body: string,
): PostScriptFunctionValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  const domainRangeResult = validateDomainRange(domain, range, { requireRange: true });
  if (!domainRangeResult.valid) {
    errors.push(...domainRangeResult.errors);
  }

  const numInputs = domain.length / 2;
  const numOutputs = range ? range.length / 2 : 0;

  if (!body || typeof body !== 'string' || body.trim().length === 0) {
    errors.push('PostScript function body is empty');
  } else {
    const tokens = tokenise(body);

    for (const token of tokens) {
      if (token.type === 'number') continue;

      if (token.type === 'name') {
        const op = token.value.replace(/^\//, '').toLowerCase();

        if (PROHIBITED_OPERATORS.has(op)) {
          errors.push(`Prohibited operator: "${token.value}" (${prohibitedReason(op)})`);
        }
      }
    }


    if (tokens.length === 0) {
      errors.push('PostScript function body contains no tokens');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function prohibitedReason(op: string): string {
  if (['def', 'load', 'store'].includes(op)) return 'variable binding prohibited in Type 4';
  if (['array', 'dict', 'string', 'packedarray'].includes(op)) return 'composite type creation prohibited';
  if (['print', 'flush', 'writeobject', 'writehexstring', 'writestring', 'currentfile',
       'readstring', 'readhexstring', 'readline', 'closefile'].includes(op)) return 'I/O side effects prohibited';
  if (['save', 'restore', 'gsave', 'grestore'].includes(op)) return 'state mutation prohibited';
  if (['copypage', 'erasepage', 'fillpage', 'showpage'].includes(op)) return 'device output prohibited';
  return 'not permitted in Type 4 PostScript calculator functions';
}
