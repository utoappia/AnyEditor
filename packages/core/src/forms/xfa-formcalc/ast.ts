/**
 * FormCalc AST node types per §25.
 */

export type AstNode =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'null' }
  | { kind: 'identifier'; name: string }
  | { kind: 'member'; object: AstNode; property: string }
  | { kind: 'index'; object: AstNode; index: AstNode }
  | { kind: 'assign'; target: AstNode; value: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'unary'; op: string; operand: AstNode }
  | { kind: 'call'; func: string; args: AstNode[] }
  | { kind: 'if'; condition: AstNode; then: AstNode; else?: AstNode }
  | { kind: 'while'; condition: AstNode; body: AstNode }
  | { kind: 'for'; init: AstNode; condition: AstNode; step: AstNode; body: AstNode }
  | { kind: 'foreach'; varName: string; iterable: AstNode; body: AstNode }
  | { kind: 'block'; statements: AstNode[] }
  | { kind: 'var'; name: string; init?: AstNode }
  | { kind: 'func'; name: string; params: string[]; body: AstNode }
  | { kind: 'return'; value?: AstNode }
  | { kind: 'break' }
  | { kind: 'continue' }
  | { kind: 'deref'; path: string }
  | { kind: 'declare'; name: string; type?: string };
