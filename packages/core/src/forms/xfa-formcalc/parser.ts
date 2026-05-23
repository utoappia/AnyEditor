/**
 * FormCalc Parser per §25.
 *
 * Recursive descent parser that produces an AST from a token stream.
 * Grammar is roughly:
 *
 *   program    → statement* EOF
 *   statement  → varDecl | assign | if | while | for | func | return | exprStmt
 *   varDecl    → 'Var' IDENT ('=' expr)?
 *   assign     → lvalue '=' expr
 *   if         → 'If' expr 'Then' block ('Else' block)? 'EndIf'
 *   while      → 'While' expr block 'EndWhile'
 *   for        → 'For' IDENT '=' expr ('Up'|'Down') 'To' expr ('Step' expr)? block 'EndFor'
 *   func       → 'Func' IDENT '(' params ')' block 'EndFunc'
 *   return     → 'Return' expr?
 *   block      → statement*
 *   expr       → ternary
 *   ternary    → or ('?' expr ':' expr)?
 *   or         → and ('Or' and)*
 *   and        → not ('And' not)*
 *   not        → 'Not' not | comparison
 *   comparison → addition (('<'|'>'|'<='|'>='|'=='|'<>') addition)*
 *   addition   → multiplication (('+'|'-') multiplication)*
 *   multiplication → unary (('*'|'/'|'%') unary)*
 *   unary      → ('-'|'+') unary | postfix
 *   postfix    → primary (('.' IDENT) | ('[' expr ']') | ('(' args ')'))*
 *   primary    → NUMBER | STRING | 'Null' | 'NaN' | 'Infinity' | IDENT | '(' expr ')' | if
 */

import { tokenize, type Token } from './lexer';
import type { AstNode } from './ast';

export class FormCalcParser {
  private tokens: Token[];
  private pos: number;

  constructor(source: string) {
    this.tokens = tokenize(source);
    this.pos = 0;
  }

  parse(): AstNode {
    const stmts: AstNode[] = [];
    while (!this.atEnd()) {
      const stmt = this.parseStatement();
      if (stmt) stmts.push(stmt);
    }
    if (stmts.length === 1) return stmts[0];
    return { kind: 'block', statements: stmts };
  }

  private peek(): Token { return this.tokens[this.pos]; }
  private advance(): Token { return this.tokens[this.pos++]; }
  private atEnd(): boolean { return this.peek().kind === 'EOF'; }

  private check(kind: string, value?: string): boolean {
    const t = this.peek();
    if (t.kind !== kind) return false;
    if (value !== undefined && t.value !== value) return false;
    return true;
  }

  private match(kind: string, value?: string): boolean {
    if (this.check(kind, value)) { this.advance(); return true; }
    return false;
  }

  private expect(kind: string, value?: string): Token {
    if (this.match(kind, value)) return this.tokens[this.pos - 1];
    const t = this.peek();
    throw new Error(`Expected ${kind}${value ? ` '${value}'` : ''}, got ${t.kind} '${t.value}' at line ${t.line}`);
  }

  // -----------------------------------------------------------------------
  // Statements
  // -----------------------------------------------------------------------

  private parseStatement(): AstNode | null {
    // Skip semicolons
    while (this.check('PUNCT', ';')) this.advance();

    if (this.atEnd()) return null;

    // Var declaration
    if (this.check('KEYWORD', 'Var') || this.check('KEYWORD', 'Decl')) {
      return this.parseVarDecl();
    }

    // If statement
    if (this.check('KEYWORD', 'If')) {
      return this.parseIf();
    }

    // While loop
    if (this.check('KEYWORD', 'While')) {
      return this.parseWhile();
    }

    // For loop
    if (this.check('KEYWORD', 'For')) {
      return this.parseFor();
    }

    // Function declaration
    if (this.check('KEYWORD', 'Func')) {
      return this.parseFunc();
    }

    // Return
    if (this.check('KEYWORD', 'Return')) {
      return this.parseReturn();
    }

    // Break / Continue
    if (this.check('KEYWORD', 'Break')) {
      this.advance();
      return { kind: 'break' };
    }
    if (this.check('KEYWORD', 'Continue')) {
      this.advance();
      return { kind: 'continue' };
    }

    // Assignment or expression statement
    return this.parseAssignOrExpr();
  }

  private parseVarDecl(): AstNode {
    this.advance(); // Var/Decl
    const name = this.expect('IDENT').value;
    let init: AstNode | undefined;
    if (this.match('OP', '=')) {
      init = this.parseExpr();
    }
    return { kind: 'var', name, init };
  }

  private parseIf(): AstNode {
    this.advance(); // If
    const condition = this.parseExpr();
    this.expect('KEYWORD', 'Then');

    const thenStmts: AstNode[] = [];
    while (!this.check('KEYWORD', 'Else') && !this.check('KEYWORD', 'EndIf') && !this.atEnd()) {
      const s = this.parseStatement();
      if (s) thenStmts.push(s);
    }

    let elseStmts: AstNode[] | undefined;
    if (this.match('KEYWORD', 'Else')) {
      elseStmts = [];
      while (!this.check('KEYWORD', 'EndIf') && !this.atEnd()) {
        const s = this.parseStatement();
        if (s) elseStmts.push(s);
      }
    }
    this.expect('KEYWORD', 'EndIf');

    const thenNode: AstNode = thenStmts.length === 1 ? thenStmts[0] : { kind: 'block' as const, statements: thenStmts };
    const elseNode: AstNode | undefined = elseStmts
      ? (elseStmts.length === 1 ? elseStmts[0] : { kind: 'block' as const, statements: elseStmts })
      : undefined;

    return { kind: 'if', condition: condition, then: thenNode, else: elseNode };
  }

  private parseWhile(): AstNode {
    this.advance(); // While
    const condition = this.parseExpr();
    const stmts: AstNode[] = [];
    while (!this.check('KEYWORD', 'EndWhile') && !this.atEnd()) {
      const s = this.parseStatement();
      if (s) stmts.push(s);
    }
    this.expect('KEYWORD', 'EndWhile');
    const body: AstNode = stmts.length === 1 ? stmts[0] : { kind: 'block' as const, statements: stmts };
    return { kind: 'while', condition, body };
  }

  private parseFor(): AstNode {
    this.advance(); // For
    const varName = this.expect('IDENT').value;
    this.expect('OP', '=');
    const init = this.parseExpr();
    const direction = this.check('KEYWORD', 'Down') ? (this.advance(), 'down') : (this.expect('KEYWORD', 'Up'), 'up');
    this.expect('KEYWORD', 'To');
    const end = this.parseExpr();
    let step: AstNode | undefined;
    if (this.match('KEYWORD', 'Step')) {
      step = this.parseExpr();
    }
    const stmts: AstNode[] = [];
    while (!this.check('KEYWORD', 'EndFor') && !this.atEnd()) {
      const s = this.parseStatement();
      if (s) stmts.push(s);
    }
    this.expect('KEYWORD', 'EndFor');
    const body: AstNode = stmts.length === 1 ? stmts[0] : { kind: 'block' as const, statements: stmts };
    const defaultStep = direction === 'down' ? -1 : 1;
    return { kind: 'for', init: { kind: 'assign', target: { kind: 'identifier', name: varName }, value: init }, condition: { kind: 'binary', op: direction === 'up' ? '<=' : '>=', left: { kind: 'identifier', name: varName }, right: end }, step: step ?? { kind: 'number', value: defaultStep }, body };
  }

  private parseFunc(): AstNode {
    this.advance(); // Func
    const name = this.expect('IDENT').value;
    this.expect('PUNCT', '(');
    const params: string[] = [];
    if (!this.check('PUNCT', ')')) {
      params.push(this.expect('IDENT').value);
      while (this.match('PUNCT', ',')) {
        params.push(this.expect('IDENT').value);
      }
    }
    this.expect('PUNCT', ')');
    const stmts: AstNode[] = [];
    while (!this.check('KEYWORD', 'EndFunc') && !this.atEnd()) {
      const s = this.parseStatement();
      if (s) stmts.push(s);
    }
    this.expect('KEYWORD', 'EndFunc');
    const body: AstNode = stmts.length === 1 ? stmts[0] : { kind: 'block' as const, statements: stmts };
    return { kind: 'func', name, params, body };
  }

  private parseReturn(): AstNode {
    this.advance(); // Return
    let value: AstNode | undefined;
    if (!this.check('KEYWORD', 'End') && !this.check('KEYWORD', 'EndIf') &&
        !this.check('KEYWORD', 'EndWhile') && !this.check('KEYWORD', 'EndFor') &&
        !this.check('KEYWORD', 'EndFunc') && !this.check('PUNCT', ';') &&
        !this.atEnd()) {
      value = this.parseExpr();
    }
    return { kind: 'return', value };
  }

  private parseAssignOrExpr(): AstNode {
    const expr = this.parseExpr();

    // Check for assignment
    if (this.match('OP', '=')) {
      const value = this.parseExpr();
      return { kind: 'assign', target: expr, value };
    }

    // Compound assignment
    if (['+=', '-=', '*=', '/='].includes(this.peek().value)) {
      const op = this.advance().value;
      const value = this.parseExpr();
      return { kind: 'assign', target: expr, value: { kind: 'binary', op: op[0], left: expr, right: value } };
    }

    return expr;
  }

  // -----------------------------------------------------------------------
  // Expressions
  // -----------------------------------------------------------------------

  private parseExpr(): AstNode {
    return this.parseTernary();
  }

  private parseTernary(): AstNode {
    const expr = this.parseOr();
    if (this.match('PUNCT', '?')) {
      const then = this.parseExpr();
      this.expect('PUNCT', ':');
      const else_ = this.parseExpr();
      return { kind: 'if', condition: expr, then, else: else_ };
    }
    return expr;
  }

  private parseOr(): AstNode {
    let left = this.parseAnd();
    while (this.check('KEYWORD', 'Or') || this.check('OP', '||')) {
      this.advance();
      const right = this.parseAnd();
      left = { kind: 'binary', op: '||', left, right };
    }
    return left;
  }

  private parseAnd(): AstNode {
    let left = this.parseNot();
    while (this.check('KEYWORD', 'And') || this.check('OP', '&&')) {
      this.advance();
      const right = this.parseNot();
      left = { kind: 'binary', op: '&&', left, right };
    }
    return left;
  }

  private parseNot(): AstNode {
    if (this.check('KEYWORD', 'Not') || this.check('OP', '!')) {
      this.advance();
      return { kind: 'unary', op: '!', operand: this.parseNot() };
    }
    return this.parseComparison();
  }

  private parseComparison(): AstNode {
    let left = this.parseAddition();
    const ops = ['<', '>', '<=', '>=', '==', '!=', '<>'];
    while (ops.includes(this.peek().value)) {
      const op = this.advance().value;
      const right = this.parseAddition();
      left = { kind: 'binary', op: op === '<>' ? '!=' : op, left, right };
    }
    return left;
  }

  private parseAddition(): AstNode {
    let left = this.parseMultiplication();
    while (this.check('OP', '+') || this.check('OP', '-')) {
      const op = this.advance().value;
      const right = this.parseMultiplication();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMultiplication(): AstNode {
    let left = this.parseUnary();
    while (this.check('OP', '*') || this.check('OP', '/') || this.check('OP', '%')) {
      const op = this.advance().value;
      const right = this.parseUnary();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(): AstNode {
    if (this.check('OP', '-')) {
      this.advance();
      return { kind: 'unary', op: '-', operand: this.parseUnary() };
    }
    if (this.check('OP', '+')) {
      this.advance();
      return this.parseUnary();
    }
    return this.parsePostfix();
  }

  private parsePostfix(): AstNode {
    let expr = this.parsePrimary();

    while (true) {
      // Member access: expr.ident
      if (this.check('PUNCT', '.')) {
        this.advance();
        const prop = this.expect('IDENT').value;
        expr = { kind: 'member', object: expr, property: prop };
        continue;
      }

      // Index: expr[index]
      if (this.check('PUNCT', '[')) {
        this.advance();
        const index = this.parseExpr();
        this.expect('PUNCT', ']');
        expr = { kind: 'index', object: expr, index };
        continue;
      }

      // Function call: expr(args) — only for identifiers
      if (this.check('PUNCT', '(') && expr.kind === 'identifier') {
        this.advance();
        const args: AstNode[] = [];
        if (!this.check('PUNCT', ')')) {
          args.push(this.parseExpr());
          while (this.match('PUNCT', ',')) {
            args.push(this.parseExpr());
          }
        }
        this.expect('PUNCT', ')');
        expr = { kind: 'call', func: expr.name, args };
        continue;
      }

      break;
    }

    return expr;
  }

  private parsePrimary(): AstNode {
    // Number literal
    if (this.check('NUMBER')) {
      return { kind: 'number', value: parseFloat(this.advance().value) };
    }

    // String literal
    if (this.check('STRING')) {
      return { kind: 'string', value: this.advance().value };
    }

    // Null / NaN / Infinity
    if (this.check('KEYWORD', 'Null')) {
      this.advance();
      return { kind: 'null' };
    }
    if (this.check('KEYWORD', 'NaN')) {
      this.advance();
      return { kind: 'number', value: NaN };
    }
    if (this.check('KEYWORD', 'Infinity')) {
      this.advance();
      return { kind: 'number', value: Infinity };
    }

    // Parenthesized expression
    if (this.check('PUNCT', '(')) {
      this.advance();
      const expr = this.parseExpr();
      this.expect('PUNCT', ')');
      return expr;
    }

    // Dollar path (SOM reference): $.path or $host etc.
    if (this.check('PUNCT', '$')) {
      this.advance();
      if (this.check('PUNCT', '.')) {
        this.advance();
        const parts: string[] = [];
        parts.push(this.expect('IDENT').value);
        while (this.check('PUNCT', '.')) {
          this.advance();
          if (this.check('IDENT')) {
            parts.push(this.advance().value);
          } else break;
        }
        return { kind: 'deref', path: '$.' + parts.join('.') };
      }
      // Standalone $host, $parent, etc.
      if (this.check('IDENT')) {
        const name = '$' + this.advance().value;
        return { kind: 'deref', path: name };
      }
      return { kind: 'null' };
    }

    // Identifier (variable, function name as value)
    if (this.check('IDENT')) {
      return { kind: 'identifier', name: this.advance().value };
    }

    // Error
    const t = this.peek();
    throw new Error(`Unexpected token ${t.kind} '${t.value}' at line ${t.line}`);
  }
}
