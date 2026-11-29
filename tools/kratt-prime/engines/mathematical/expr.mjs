import { inputError } from './errors.mjs'
import { Rational } from './rational.mjs'

/**
 * Expression language: numbers (`3`, `0.25`), identifiers, + - * / ^ and
 * parentheses. Precedence: ^ (right-assoc) > unary -/+ > * / > + -, so
 * `-2^2 = -4` and `2^-1 = 1/2`. No implicit multiplication, no functions, no
 * eval: the input is tokenized and parsed by hand into a frozen JSON AST.
 *
 * AST nodes: {type:'num', value:'1/3'} | {type:'var', name} |
 *            {type:'neg', arg} | {type:'bin', op, left, right}
 */
export const LIMITS = Object.freeze({ maxLength: 4096, maxTokens: 2048, maxDepth: 256, maxNodes: 2048 })
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/
const BIN_OPS = new Set(['+', '-', '*', '/', '^'])
const isDigit = (c) => c >= '0' && c <= '9'
const isIdentStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_'
const isIdentPart = (c) => isIdentStart(c) || isDigit(c)

export function isIdentifier(name) {
  return typeof name === 'string' && IDENT.test(name)
}

export function tokenize(src) {
  if (typeof src !== 'string') throw inputError('invalid_expression', 'not a string')
  if (src.length === 0 || src.length > LIMITS.maxLength) throw inputError('invalid_expression', 'length')
  const tokens = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++
      continue
    }
    if ('+-*/^()'.includes(c)) {
      tokens.push({ t: 'op', v: c, pos: i })
      i++
    } else if (isDigit(c)) {
      let j = i
      while (j < src.length && isDigit(src[j])) j++
      if (src[j] === '.' && isDigit(src[j + 1] ?? '')) {
        j++
        while (j < src.length && isDigit(src[j])) j++
      }
      tokens.push({ t: 'num', v: src.slice(i, j), pos: i })
      i = j
    } else if (isIdentStart(c)) {
      let j = i + 1
      while (j < src.length && isIdentPart(src[j])) j++
      const name = src.slice(i, j)
      if (!IDENT.test(name)) throw inputError('invalid_identifier', name.slice(0, 40))
      tokens.push({ t: 'id', v: name, pos: i })
      i = j
    } else {
      throw inputError('invalid_character', `at ${i}`)
    }
    if (tokens.length > LIMITS.maxTokens) throw inputError('expression_too_large')
  }
  return tokens
}

export function parse(src) {
  const tokens = tokenize(src)
  let p = 0
  let nodes = 0
  const node = (n) => {
    if (++nodes > LIMITS.maxNodes) throw inputError('expression_too_large')
    return Object.freeze(n)
  }
  const enter = (d) => {
    if (d > LIMITS.maxDepth) throw inputError('expression_too_deep')
  }
  const isOp = (...ops) => tokens[p]?.t === 'op' && ops.includes(tokens[p].v)

  function expr(d) {
    enter(d)
    let left = term(d + 1)
    while (isOp('+', '-')) {
      const op = tokens[p++].v
      left = node({ type: 'bin', op, left, right: term(d + 1) })
    }
    return left
  }
  function term(d) {
    enter(d)
    let left = unary(d + 1)
    while (isOp('*', '/')) {
      const op = tokens[p++].v
      left = node({ type: 'bin', op, left, right: unary(d + 1) })
    }
    return left
  }
  function unary(d) {
    enter(d)
    if (isOp('-', '+')) {
      const op = tokens[p++].v
      const arg = unary(d + 1)
      return op === '-' ? node({ type: 'neg', arg }) : arg
    }
    return power(d + 1)
  }
  function power(d) {
    enter(d)
    const base = primary(d + 1)
    if (isOp('^')) {
      p++
      return node({ type: 'bin', op: '^', left: base, right: unary(d + 1) })
    }
    return base
  }
  function primary(d) {
    enter(d)
    const t = tokens[p]
    if (!t) throw inputError('unexpected_end')
    if (t.t === 'num') {
      p++
      return node({ type: 'num', value: t.v })
    }
    if (t.t === 'id') {
      p++
      return node({ type: 'var', name: t.v })
    }
    if (t.v === '(') {
      p++
      const e = expr(d + 1)
      if (tokens[p]?.v !== ')') throw inputError('unbalanced_parentheses')
      p++
      return e
    }
    throw inputError('unexpected_token', `${t.v} at ${t.pos}`)
  }

  const ast = expr(0)
  if (p !== tokens.length) throw inputError('unexpected_token', `${tokens[p].v} at ${tokens[p].pos}`)
  return ast
}

/** Validate a caller-supplied AST (exact keys only) and return a frozen copy. */
export function validateAst(input) {
  let nodes = 0
  const exactKeys = (o, keys) => {
    const ks = Object.keys(o)
    if (ks.length !== keys.length || !keys.every((k) => Object.hasOwn(o, k))) throw inputError('invalid_ast', `keys of ${o.type}`)
  }
  const walk = (n, depth) => {
    if (++nodes > LIMITS.maxNodes) throw inputError('expression_too_large')
    if (depth > LIMITS.maxDepth) throw inputError('expression_too_deep')
    if (n === null || typeof n !== 'object' || Array.isArray(n)) throw inputError('invalid_ast', 'node must be an object')
    switch (n.type) {
      case 'num':
        exactKeys(n, ['type', 'value'])
        if (typeof n.value !== 'string' && typeof n.value !== 'number') throw inputError('invalid_ast', 'num.value')
        Rational.parse(n.value)
        return Object.freeze({ type: 'num', value: String(n.value) })
      case 'var':
        exactKeys(n, ['type', 'name'])
        if (!isIdentifier(n.name)) throw inputError('invalid_ast', 'var.name')
        return Object.freeze({ type: 'var', name: n.name })
      case 'neg':
        exactKeys(n, ['type', 'arg'])
        return Object.freeze({ type: 'neg', arg: walk(n.arg, depth + 1) })
      case 'bin':
        exactKeys(n, ['type', 'op', 'left', 'right'])
        if (!BIN_OPS.has(n.op)) throw inputError('invalid_ast', 'bin.op')
        return Object.freeze({ type: 'bin', op: n.op, left: walk(n.left, depth + 1), right: walk(n.right, depth + 1) })
      default:
        throw inputError('invalid_ast', 'unknown node type')
    }
  }
  return walk(input, 0)
}

export function countNodes(ast) {
  if (ast.type === 'bin') return 1 + countNodes(ast.left) + countNodes(ast.right)
  if (ast.type === 'neg') return 1 + countNodes(ast.arg)
  return 1
}

/** Fully parenthesized, unambiguous rendering used in evidence statements. */
export function printAst(ast) {
  switch (ast.type) {
    case 'num':
      return ast.value
    case 'var':
      return ast.name
    case 'neg':
      return `(-${printAst(ast.arg)})`
    default:
      return `(${printAst(ast.left)} ${ast.op} ${printAst(ast.right)})`
  }
}

/** Evaluate over any domain from domain.mjs; `env` is a Map name -> domain value. */
export function evaluate(ast, domain, env) {
  const visit = (n) => {
    switch (n.type) {
      case 'num':
        return domain.lit(Rational.parse(n.value))
      case 'var':
        if (!env.has(n.name)) throw inputError('unknown_variable', n.name)
        return env.get(n.name)
      case 'neg':
        return domain.neg(visit(n.arg))
      default: {
        const a = visit(n.left)
        const b = visit(n.right)
        switch (n.op) {
          case '+':
            return domain.add(a, b)
          case '-':
            return domain.sub(a, b)
          case '*':
            return domain.mul(a, b)
          case '/':
            return domain.div(a, b)
          default:
            return domain.pow(a, b)
        }
      }
    }
  }
  return visit(ast)
}
