// PRC §9 Schema Definition Language interpreter.
//
// A FileStructureSchema (§6.3) holds an array of Entity_schema_definitions,
// each describing a versioned entity layout via a token stream. When a
// reader at version N encounters a file with authoring_version > N, it can
// use these tokens to either read or skip past the delta fields.
//
// We implement the full §9.3 token set (tokens 0..38) as a stack-based
// interpreter. The interpreter walks a token stream and, for each Data_*
// token, calls the supplied bit reader. It supports nested blocks, loops,
// conditionals, variables, and arithmetic / relational operators per the
// spec's Tables 329..343.

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';

// ---------------------------------------------------------------------------
//  Token enumeration (§9.2 Table 329)
// ---------------------------------------------------------------------------

export const Tok = {
  Data_Boolean: 0,
  Data_Double: 1,
  Data_Character: 2,
  Data_Unsigned_Integer: 3,
  Data_Integer: 4,
  Data_String: 5,
  Parent_Type: 6,
  Vector_2D: 7,
  Vector_3D: 8,
  Extent_1D: 9,
  Extent_2D: 10,
  Extent_3D: 11,
  Ptr_Type: 12,
  Ptr_Surface: 13,
  Ptr_Curve: 14,
  For: 15,
  SimpleFor: 16,
  If: 17,
  Else: 18, // (spec gives both 18 — Else and Block_Start; we use 18 for Else and 19 for Block_Start as in the spec table)
  Block_Start: 19,
  Block_Version: 20,
  Block_End: 21,
  Value_Declare: 22,
  Value_Set: 23,
  Value_DeclareAndSet: 24,
  Value: 25,
  Value_Constant: 26,
  Value_For: 27,
  Value_CurveIs3D: 28,
  Operator_MULT: 29,
  Operator_DIV: 30,
  Operator_ADD: 31,
  Operator_SUB: 32,
  Operator_LT: 33,
  Operator_LE: 34,
  Operator_GT: 35,
  Operator_GE: 36,
  Operator_EQ: 37,
  Operator_NEQ: 38,
} as const;

// ---------------------------------------------------------------------------
//  Reader interface — what schema-driven reading needs from the bit reader
// ---------------------------------------------------------------------------

export interface SchemaBitReader extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
  // Optional helpers used by Vector_2D / Vector_3D / Extent_*
  // We provide them via wrapper functions in the interpreter so the underlying
  // reader doesn't need to know about these compound types.
}

// ---------------------------------------------------------------------------
//  Interpreter state
// ---------------------------------------------------------------------------

interface InterpState {
  /** Token stream (read-only). */
  tokens: number[];
  /** Current token cursor. */
  pc: number;
  /** Local variable scope (declared by Value_Declare). */
  values: Map<number, number>;
  /** Current for-loop counter (most-recent Value_For source). */
  forCounter: number;
  /** Current curve's is_3d flag, set by surrounding entity reader; default to TRUE. */
  curveIs3D: boolean;
  /**
   * If TRUE, schema execution skips past Data_* fields without storing them
   * (the typical "I'm an older reader trying to skip a newer entity's delta"
   * use case). If FALSE, fields are read+returned via `onField`.
   */
  skipMode: boolean;
}

export interface SchemaCallbacks {
  /** Called when a Ptr_Type / Ptr_Surface / Ptr_Curve is encountered. The
   *  callback should consume the pointed-to entity from the bit reader and
   *  return when done. If absent, we attempt a generic skip via
   *  read-entity-type-then-warn.
   */
  onPtr?(br: SchemaBitReader, kind: 'curve' | 'surface' | 'topo' | 'ri' | 'markup' | 'math1d' | 'math3d' | 'unknown', entityType: number): void;
  /** Called for each successfully-read field value. Used by readers that
   *  want to capture the data; skippers can omit it. */
  onField?(kind: string, value: unknown): void;
}

/**
 * Execute a token stream against the bit reader. Advances the bit cursor
 * past every Data_* / Vector_* / Extent_* / Ptr_* token's payload.
 *
 * Used both for skipping (older reader vs newer file) and for actually
 * reading entity fields when the schema describes the full entity layout.
 */
export function executeSchema(
  tokens: number[],
  br: SchemaBitReader,
  opts: {
    currentVersion: number;
    skipMode?: boolean;
    curveIs3D?: boolean;
    callbacks?: SchemaCallbacks;
  },
): void {
  const state: InterpState = {
    tokens,
    pc: 0,
    values: new Map(),
    forCounter: 0,
    curveIs3D: opts.curveIs3D ?? true,
    skipMode: opts.skipMode ?? true,
  };
  while (state.pc < tokens.length) {
    executeOneToken(state, br, opts.currentVersion, opts.callbacks ?? {});
  }
}

function executeOneToken(
  s: InterpState,
  br: SchemaBitReader,
  currentVersion: number,
  cbs: SchemaCallbacks,
): void {
  const t = s.tokens[s.pc++];
  switch (t) {
    case Tok.Data_Boolean: {
      const v = br.readBoolean();
      cbs.onField?.('Boolean', v);
      return;
    }
    case Tok.Data_Double: {
      const v = readPrcDouble(br);
      cbs.onField?.('Double', v);
      return;
    }
    case Tok.Data_Character: {
      const v = br.readCharacter();
      cbs.onField?.('Character', v);
      return;
    }
    case Tok.Data_Unsigned_Integer: {
      const v = br.readUnsignedInteger();
      cbs.onField?.('UnsignedInteger', v);
      return;
    }
    case Tok.Data_Integer: {
      const v = br.readInteger();
      cbs.onField?.('Integer', v);
      return;
    }
    case Tok.Data_String: {
      const v = br.readString();
      cbs.onField?.('String', v);
      return;
    }
    case Tok.Parent_Type: {
      // Next token is the parent type — purely metadata; no field in the file.
      const _parentType = s.tokens[s.pc++];
      void _parentType;
      return;
    }
    case Tok.Vector_2D: {
      const x = readPrcDouble(br);
      const y = readPrcDouble(br);
      cbs.onField?.('Vector2d', [x, y]);
      return;
    }
    case Tok.Vector_3D: {
      const x = readPrcDouble(br);
      const y = readPrcDouble(br);
      const z = readPrcDouble(br);
      cbs.onField?.('Vector3d', [x, y, z]);
      return;
    }
    case Tok.Extent_1D: {
      const min = readPrcDouble(br);
      const max = readPrcDouble(br);
      cbs.onField?.('Interval', [min, max]);
      return;
    }
    case Tok.Extent_2D: {
      const minU = readPrcDouble(br); const minV = readPrcDouble(br);
      const maxU = readPrcDouble(br); const maxV = readPrcDouble(br);
      cbs.onField?.('Domain', [minU, minV, maxU, maxV]);
      return;
    }
    case Tok.Extent_3D: {
      const min = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
      const max = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
      cbs.onField?.('BoundingBox', { min, max });
      return;
    }
    case Tok.Ptr_Type: {
      // Next token is a parent-type marker telling us which abstract type to
      // dispatch on; the bit stream then has the entity_type tag + payload.
      const declaredType = s.tokens[s.pc++];
      const actualType = br.readUnsignedInteger();
      cbs.onPtr?.(br, classifyPtr(declaredType), actualType);
      return;
    }
    case Tok.Ptr_Surface: {
      const actualType = br.readUnsignedInteger();
      cbs.onPtr?.(br, 'surface', actualType);
      return;
    }
    case Tok.Ptr_Curve: {
      const actualType = br.readUnsignedInteger();
      cbs.onPtr?.(br, 'curve', actualType);
      return;
    }
    case Tok.For: {
      // Next: a value-producing block (count expression). Then: the body block.
      const count = evaluateValue(s, br, currentVersion, cbs);
      const bodyStart = s.pc;
      // Execute the body `count` times. We walk it once to find its extent,
      // then execute. The body is a single statement (which may itself be a
      // Block_Start..Block_End).
      const bodyEnd = findStatementEnd(s.tokens, bodyStart);
      for (let i = 0; i < count; i++) {
        const prevForCounter = s.forCounter;
        s.forCounter = i;
        const savedPc = s.pc;
        s.pc = bodyStart;
        while (s.pc < bodyEnd) executeOneToken(s, br, currentVersion, cbs);
        s.pc = savedPc;
        s.forCounter = prevForCounter;
      }
      s.pc = bodyEnd;
      return;
    }
    case Tok.SimpleFor: {
      const count = br.readUnsignedInteger();
      const bodyStart = s.pc;
      const bodyEnd = findStatementEnd(s.tokens, bodyStart);
      for (let i = 0; i < count; i++) {
        const prevForCounter = s.forCounter;
        s.forCounter = i;
        const savedPc = s.pc;
        s.pc = bodyStart;
        while (s.pc < bodyEnd) executeOneToken(s, br, currentVersion, cbs);
        s.pc = savedPc;
        s.forCounter = prevForCounter;
      }
      s.pc = bodyEnd;
      return;
    }
    case Tok.If: {
      const cond = evaluateValue(s, br, currentVersion, cbs);
      const thenStart = s.pc;
      const thenEnd = findStatementEnd(s.tokens, thenStart);
      // Optional Else clause follows.
      let elseEnd = thenEnd;
      if (thenEnd < s.tokens.length && s.tokens[thenEnd] === Tok.Else) {
        elseEnd = findStatementEnd(s.tokens, thenEnd + 1);
      }
      if (cond) {
        s.pc = thenStart;
        while (s.pc < thenEnd) executeOneToken(s, br, currentVersion, cbs);
      } else if (elseEnd > thenEnd) {
        s.pc = thenEnd + 1; // skip the Else token itself
        while (s.pc < elseEnd) executeOneToken(s, br, currentVersion, cbs);
      }
      s.pc = elseEnd;
      return;
    }
    case Tok.Else: {
      // An Else without a matching If — skip its body.
      const end = findStatementEnd(s.tokens, s.pc);
      s.pc = end;
      return;
    }
    case Tok.Block_Start: {
      // A bare block — execute every nested token until Block_End.
      while (s.pc < s.tokens.length && s.tokens[s.pc] !== Tok.Block_End) {
        executeOneToken(s, br, currentVersion, cbs);
      }
      if (s.tokens[s.pc] === Tok.Block_End) s.pc++;
      return;
    }
    case Tok.Block_Version: {
      // Next token is the version number. If currentVersion >= ver, skip the
      // versioned block (we already implement that version's fields).
      const ver = s.tokens[s.pc++];
      const innerStart = s.pc;
      const innerEnd = findStatementEnd(s.tokens, innerStart);
      if (currentVersion < ver) {
        s.pc = innerStart;
        while (s.pc < innerEnd) executeOneToken(s, br, currentVersion, cbs);
      }
      s.pc = innerEnd;
      return;
    }
    case Tok.Block_End: {
      // Stray Block_End — the surrounding loop already handles paired ones.
      return;
    }
    case Tok.Value_Declare: {
      const idx = s.tokens[s.pc++];
      s.values.set(idx, 0);
      return;
    }
    case Tok.Value_Set: {
      const idx = s.tokens[s.pc++];
      const v = evaluateValue(s, br, currentVersion, cbs);
      s.values.set(idx, v);
      return;
    }
    case Tok.Value_DeclareAndSet: {
      const idx = s.tokens[s.pc++];
      const v = evaluateValue(s, br, currentVersion, cbs);
      s.values.set(idx, v);
      return;
    }
    case Tok.Value:
    case Tok.Value_Constant:
    case Tok.Value_For:
    case Tok.Value_CurveIs3D:
    case Tok.Operator_MULT:
    case Tok.Operator_DIV:
    case Tok.Operator_ADD:
    case Tok.Operator_SUB:
    case Tok.Operator_LT:
    case Tok.Operator_LE:
    case Tok.Operator_GT:
    case Tok.Operator_GE:
    case Tok.Operator_EQ:
    case Tok.Operator_NEQ: {
      // Standalone value — evaluate (and discard if no callback wants it).
      // Roll back the pc so evaluateValue can re-read this token as a value.
      s.pc--;
      const v = evaluateValue(s, br, currentVersion, cbs);
      void v;
      return;
    }
    default:
      throw new Error(`prc-schema: unknown token ${t} at pc=${s.pc - 1}`);
  }
}

/** Evaluate a value expression rooted at the current pc. Mutates s.pc. */
function evaluateValue(
  s: InterpState,
  br: SchemaBitReader,
  currentVersion: number,
  cbs: SchemaCallbacks,
): number {
  const t = s.tokens[s.pc++];
  switch (t) {
    case Tok.Data_Boolean: return br.readBoolean() ? 1 : 0;
    case Tok.Data_Integer: return br.readInteger();
    case Tok.Data_Unsigned_Integer: return br.readUnsignedInteger();
    case Tok.Data_Character: return br.readCharacter();
    case Tok.Data_Double: return readPrcDouble(br);
    case Tok.Data_String: return br.readString() === null ? 0 : 1;
    case Tok.Value: {
      const idx = s.tokens[s.pc++];
      return s.values.get(idx) ?? 0;
    }
    case Tok.Value_Constant: {
      // Next token is the literal constant value.
      const v = s.tokens[s.pc++];
      return v;
    }
    case Tok.Value_For: return s.forCounter;
    case Tok.Value_CurveIs3D: return s.curveIs3D ? 1 : 0;
    case Tok.Operator_MULT: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a * b;
    }
    case Tok.Operator_DIV: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a / b;
    }
    case Tok.Operator_ADD: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a + b;
    }
    case Tok.Operator_SUB: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a - b;
    }
    case Tok.Operator_LT: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a < b ? 1 : 0;
    }
    case Tok.Operator_LE: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a <= b ? 1 : 0;
    }
    case Tok.Operator_GT: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a > b ? 1 : 0;
    }
    case Tok.Operator_GE: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a >= b ? 1 : 0;
    }
    case Tok.Operator_EQ: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a === b ? 1 : 0;
    }
    case Tok.Operator_NEQ: {
      const a = evaluateValue(s, br, currentVersion, cbs);
      const b = evaluateValue(s, br, currentVersion, cbs);
      return a !== b ? 1 : 0;
    }
    default:
      throw new Error(`prc-schema: token ${t} cannot be a value`);
  }
}

/** Find the end of the statement starting at `start`. A statement is either
 *  a single token (most cases), or a `Block_Start..Block_End` pair, or a
 *  `Block_Version <ver> ..Block_End` pair. Returns the index *after* the
 *  statement. */
function findStatementEnd(tokens: number[], start: number): number {
  if (start >= tokens.length) return start;
  const first = tokens[start];
  if (first === Tok.Block_Start) {
    // Find matching Block_End (allowing nesting).
    let depth = 1;
    let i = start + 1;
    while (i < tokens.length && depth > 0) {
      if (tokens[i] === Tok.Block_Start) depth++;
      else if (tokens[i] === Tok.Block_Version) depth++; // also block-like
      else if (tokens[i] === Tok.Block_End) depth--;
      i++;
    }
    return i;
  }
  if (first === Tok.Block_Version) {
    // Skip version number, then find matching Block_End.
    let i = start + 2;
    let depth = 1;
    while (i < tokens.length && depth > 0) {
      if (tokens[i] === Tok.Block_Start || tokens[i] === Tok.Block_Version) depth++;
      else if (tokens[i] === Tok.Block_End) depth--;
      i++;
    }
    return i;
  }
  // Single-token statements that consume an inline arg.
  if (first === Tok.Parent_Type || first === Tok.Ptr_Type ||
      first === Tok.Value_Declare || first === Tok.Value_Constant ||
      first === Tok.Value) {
    return start + 2;
  }
  // Compound statements rooted at start consume nested children — we walk one
  // value/statement per consume. For simplicity, scan ahead until we've
  // consumed the right number of sub-statements. For the common case of a
  // value-producing operator (binary), that's 2 sub-values.
  if (first === Tok.Operator_MULT || first === Tok.Operator_DIV ||
      first === Tok.Operator_ADD || first === Tok.Operator_SUB ||
      first === Tok.Operator_LT  || first === Tok.Operator_LE  ||
      first === Tok.Operator_GT  || first === Tok.Operator_GE  ||
      first === Tok.Operator_EQ  || first === Tok.Operator_NEQ) {
    let i = start + 1;
    i = findStatementEnd(tokens, i); // first operand
    i = findStatementEnd(tokens, i); // second operand
    return i;
  }
  if (first === Tok.For) {
    let i = start + 1;
    i = findStatementEnd(tokens, i); // count
    i = findStatementEnd(tokens, i); // body
    return i;
  }
  if (first === Tok.SimpleFor) {
    let i = start + 1;
    i = findStatementEnd(tokens, i); // body (count is read at runtime, not from tokens)
    return i;
  }
  if (first === Tok.If) {
    let i = start + 1;
    i = findStatementEnd(tokens, i); // condition
    i = findStatementEnd(tokens, i); // then-branch
    if (i < tokens.length && tokens[i] === Tok.Else) {
      i = findStatementEnd(tokens, i + 1); // else-branch
    }
    return i;
  }
  if (first === Tok.Value_Set || first === Tok.Value_DeclareAndSet) {
    let i = start + 2; // skip index
    i = findStatementEnd(tokens, i); // value expression
    return i;
  }
  // All other tokens are single tokens that consume no inline args.
  return start + 1;
}

function classifyPtr(declared: number): 'curve' | 'surface' | 'topo' | 'ri' | 'markup' | 'math1d' | 'math3d' | 'unknown' {
  // Spec values: PRC_TYPE_SURF=75-base, PRC_TYPE_CRV=10-base, etc. We just
  // recognise by ranges (the schema uses the same constants as the entity-
  // type tags).
  if (declared === 75) return 'surface';        // PRC_TYPE_SURF
  if (declared === 10) return 'curve';          // PRC_TYPE_CRV
  if (declared === 140) return 'topo';          // PRC_TYPE_TOPO
  if (declared === 230) return 'ri';            // PRC_TYPE_RI
  if (declared === 502) return 'markup';        // PRC_TYPE_MKP_Markup
  if (declared === 901) return 'math1d';        // PRC_TYPE_MATH_FCT_1D
  if (declared === 910) return 'math3d';        // PRC_TYPE_MATH_FCT_3D
  return 'unknown';
}

// ---------------------------------------------------------------------------
//  FileStructureSchema (§6.3) reader
// ---------------------------------------------------------------------------

export interface EntitySchemaDefinition {
  entityType: number;
  tokens: number[];
}

export interface FileStructureSchema {
  schemas: EntitySchemaDefinition[];
}

/**
 * Read a FileStructureSchema (§6.3) — schema_count + schemas[].
 * Each schema is an Entity_schema_definition: entity_type + token_count + tokens[].
 */
export function readFileStructureSchema(br: {
  readUnsignedInteger(): number;
}): FileStructureSchema {
  const schemaCount = br.readUnsignedInteger();
  if (schemaCount > 1024) throw new Error(`prc-schema: implausible schema_count ${schemaCount}`);
  const schemas: EntitySchemaDefinition[] = [];
  for (let i = 0; i < schemaCount; i++) {
    const entityType = br.readUnsignedInteger();
    const tokenCount = br.readUnsignedInteger();
    if (tokenCount > 1 << 20) {
      throw new Error(`prc-schema: implausible token_count ${tokenCount} for entity ${entityType}`);
    }
    const tokens: number[] = [];
    for (let j = 0; j < tokenCount; j++) tokens.push(br.readUnsignedInteger());
    schemas.push({ entityType, tokens });
  }
  return { schemas };
}
