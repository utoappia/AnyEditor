/**
 * FormCalc Lexer per §25.
 *
 * Tokenizes FormCalc source into a stream of tokens.
 * Token types: NUMBER, STRING, IDENT, KEYWORD, OP, PUNCT, EOF.
 */

export type TokenKind = 'NUMBER' | 'STRING' | 'IDENT' | 'KEYWORD' | 'OP' | 'PUNCT' | 'EOF';

export interface Token {
  kind: TokenKind;
  value: string;
  line: number;
  col: number;
}

const KEYWORDS = new Set([
  'If', 'Then', 'Else', 'EndIf', 'End',
  'For', 'While', 'EndFor', 'EndWhile',
  'Func', 'EndFunc', 'Var',
  'Do', 'Loop', 'Step', 'Up', 'Down', 'To',
  'Return', 'Break', 'Continue',
  'And', 'Or', 'Not', 'Null', 'NaN', 'Infinity',
  'Decl', 'Exit',
]);

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;

  while (i < source.length) {
    // Skip whitespace
    if (/\s/.test(source[i])) {
      if (source[i] === '\n') { line++; col = 1; }
      else col++;
      i++;
      continue;
    }

    // Skip line comments //
    if (source[i] === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') { i++; col++; }
      continue;
    }

    // Numbers
    if (/\d/.test(source[i]) || (source[i] === '.' && i + 1 < source.length && /\d/.test(source[i + 1]))) {
      const start = i;
      while (i < source.length && /[\d.]/.test(source[i])) { i++; col++; }
      // Handle E notation
      if (i < source.length && (source[i] === 'e' || source[i] === 'E')) {
        i++; col++;
        if (i < source.length && (source[i] === '+' || source[i] === '-')) { i++; col++; }
        while (i < source.length && /\d/.test(source[i])) { i++; col++; }
      }
      tokens.push({ kind: 'NUMBER', value: source.slice(start, i), line, col });
      continue;
    }

    // Strings (double-quoted)
    if (source[i] === '"') {
      i++; col++;
      const start = i;
      let s = '';
      while (i < source.length && source[i] !== '"') {
        if (source[i] === '\\') {
          i++;
          if (i < source.length) {
            switch (source[i]) {
              case 'n': s += '\n'; break;
              case 't': s += '\t'; break;
              case 'r': s += '\r'; break;
              case '"': s += '"'; break;
              case '\\': s += '\\'; break;
              default: s += source[i];
            }
          }
        } else {
          s += source[i];
        }
        i++; col++;
      }
      if (i < source.length) i++; col++; // skip closing "
      tokens.push({ kind: 'STRING', value: s, line, col });
      continue;
    }

    // Identifiers / keywords
    if (/[A-Za-z_]/.test(source[i])) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_.]/.test(source[i])) { i++; col++; }
      const word = source.slice(start, i);
      tokens.push({
        kind: KEYWORDS.has(word) ? 'KEYWORD' : 'IDENT',
        value: word,
        line,
        col,
      });
      continue;
    }

    // Two-character operators
    const two = source.slice(i, i + 2);
    if (['<=', '>=', '<>', '==', '!=', '&&', '||', '+=', '-=', '*=', '/='].includes(two)) {
      tokens.push({ kind: 'OP', value: two, line, col });
      i += 2; col += 2;
      continue;
    }

    // Single-character operators
    if ('+-*/%<>=!&|^~'.includes(source[i])) {
      tokens.push({ kind: 'OP', value: source[i], line, col });
      i++; col++;
      continue;
    }

    // Punctuation
    if ('()[]{},:;.@$?'.includes(source[i])) {
      tokens.push({ kind: 'PUNCT', value: source[i], line, col });
      i++; col++;
      continue;
    }

    // Unknown — skip
    i++; col++;
  }

  tokens.push({ kind: 'EOF', value: '', line, col });
  return tokens;
}
