/**
 * A small, safe query language over audit entries.
 *
 * Grammar (keywords case-insensitive; `&&`, `||`, `!` are accepted aliases):
 *
 *   query   := or
 *   or      := and ( OR and )*
 *   and     := unary ( [AND] unary )*          adjacency means AND
 *   unary   := NOT unary | '(' or ')' | term
 *   term    := field ':' value
 *   field   := kind | actor | requestId | repo | siteId      (case-insensitive)
 *   value   := bare | '"' chars '"'                          bare may end in '*' (prefix)
 *
 * Examples:
 *   kind:webhook AND repo:antonioportfelli-boop/FRAME.9
 *   (actor:steel-kernel OR actor:ci-bot) NOT kind:mock
 *   requestId:req-42* || siteId:"1082c1a5-9e71-43ca-a70d-cf4c1c30c942"
 *
 * The parser is a hand-written recursive descent with hard limits on input length,
 * nesting depth and term count. It never uses eval / RegExp built from user input
 * and never throws: errors come back as reason codes with a character position.
 */
import { QUERY_REASONS as Q } from './reason-codes.mjs'
import { AUDIT_KINDS } from './taxonomy.mjs'

export const QUERY_FIELDS = Object.freeze(['kind', 'actor', 'requestId', 'repo', 'siteId'])
export const QUERY_LIMITS = Object.freeze({ maxLength: 2048, maxDepth: 32, maxTerms: 64, maxValueLength: 256 })

const FIELD_LOOKUP = Object.freeze(Object.fromEntries(QUERY_FIELDS.map((f) => [f.toLowerCase(), f])))
const VALUE_CHARS_RE = /^[A-Za-z0-9._:@/\-+]*$/

class QueryError {
  constructor(reason, position) {
    this.reason = reason
    this.position = position
  }
}

/** Tokenize. Returns `{ ok, tokens, reason, position }`. */
export function tokenize(src) {
  const tokens = []
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++
      continue
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: ch === '(' ? 'lparen' : 'rparen', pos: i })
      i++
      continue
    }
    if (src.startsWith('&&', i)) {
      tokens.push({ type: 'and', pos: i })
      i += 2
      continue
    }
    if (src.startsWith('||', i)) {
      tokens.push({ type: 'or', pos: i })
      i += 2
      continue
    }
    if (ch === '!') {
      tokens.push({ type: 'not', pos: i })
      i++
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++
      const word = src.slice(start, i)
      if (src[i] === ':') {
        i++
        const vpos = i
        let value = ''
        let quoted = false
        let prefix = false
        if (src[i] === '"') {
          quoted = true
          i++
          let closed = false
          while (i < n) {
            const c = src[i]
            if (c === '\\' && i + 1 < n) {
              value += src[i + 1]
              i += 2
              continue
            }
            if (c === '"') {
              closed = true
              i++
              break
            }
            value += c
            i++
          }
          if (!closed) return { ok: false, tokens: null, reason: Q.unterminatedString, position: vpos }
        } else {
          while (i < n && !/[\s()"]/.test(src[i])) {
            value += src[i]
            i++
          }
          if (value.endsWith('*')) {
            prefix = true
            value = value.slice(0, -1)
          }
        }
        tokens.push({ type: 'term', field: word, value, quoted, prefix, pos: start, vpos })
        continue
      }
      const upper = word.toUpperCase()
      if (upper === 'AND' || upper === 'OR' || upper === 'NOT') {
        tokens.push({ type: upper.toLowerCase(), pos: start })
        continue
      }
      return { ok: false, tokens: null, reason: Q.unexpectedToken, position: start }
    }
    return { ok: false, tokens: null, reason: Q.unexpectedToken, position: i }
  }
  return { ok: true, tokens, reason: 'ok', position: -1 }
}

function validateTerm(tok) {
  const key = tok.field.toLowerCase()
  // Own-property lookup only: `__proto__` / `constructor` must not resolve.
  const field = Object.hasOwn(FIELD_LOOKUP, key) ? FIELD_LOOKUP[key] : null
  if (!field) throw new QueryError(Q.unknownField, tok.pos)
  const v = tok.value
  if (v.length === 0 && !tok.prefix) throw new QueryError(Q.invalidValue, tok.vpos)
  if (v.length > QUERY_LIMITS.maxValueLength) throw new QueryError(Q.invalidValue, tok.vpos)
  if (!VALUE_CHARS_RE.test(v)) throw new QueryError(Q.invalidValue, tok.vpos)
  if (field === 'kind' && !tok.prefix && !AUDIT_KINDS.includes(v)) throw new QueryError(Q.invalidValue, tok.vpos)
  return Object.freeze({ type: 'term', field, value: v, prefix: Boolean(tok.prefix) })
}

function parse(tokens, srcLength) {
  let pos = 0
  let terms = 0
  const peek = () => tokens[pos]
  const endPos = () => srcLength

  function parseOr(depth) {
    if (depth > QUERY_LIMITS.maxDepth) throw new QueryError(Q.tooDeep, peek()?.pos ?? endPos())
    const children = [parseAnd(depth)]
    while (peek()?.type === 'or') {
      pos++
      children.push(parseAnd(depth))
    }
    return children.length === 1 ? children[0] : Object.freeze({ type: 'or', children: Object.freeze(children) })
  }

  function startsUnary(tok) {
    return tok && (tok.type === 'not' || tok.type === 'lparen' || tok.type === 'term')
  }

  function parseAnd(depth) {
    const children = [parseUnary(depth)]
    for (;;) {
      const tok = peek()
      if (tok?.type === 'and') {
        pos++
        children.push(parseUnary(depth))
      } else if (startsUnary(tok)) {
        children.push(parseUnary(depth))
      } else {
        break
      }
    }
    return children.length === 1 ? children[0] : Object.freeze({ type: 'and', children: Object.freeze(children) })
  }

  function parseUnary(depth) {
    if (depth > QUERY_LIMITS.maxDepth) throw new QueryError(Q.tooDeep, peek()?.pos ?? endPos())
    const tok = peek()
    if (!tok) throw new QueryError(Q.unexpectedToken, endPos())
    if (tok.type === 'not') {
      pos++
      return Object.freeze({ type: 'not', child: parseUnary(depth + 1) })
    }
    if (tok.type === 'lparen') {
      pos++
      const inner = parseOr(depth + 1)
      if (peek()?.type !== 'rparen') throw new QueryError(Q.unbalancedParens, peek()?.pos ?? endPos())
      pos++
      return inner
    }
    if (tok.type === 'term') {
      pos++
      terms++
      if (terms > QUERY_LIMITS.maxTerms) throw new QueryError(Q.tooManyTerms, tok.pos)
      return validateTerm(tok)
    }
    if (tok.type === 'rparen') throw new QueryError(Q.unbalancedParens, tok.pos)
    throw new QueryError(Q.unexpectedToken, tok.pos)
  }

  const ast = parseOr(0)
  if (pos < tokens.length) {
    const tok = tokens[pos]
    throw new QueryError(tok.type === 'rparen' ? Q.unbalancedParens : Q.unexpectedToken, tok.pos)
  }
  return { ast, terms }
}

/**
 * Compile a query string. Returns a frozen
 * `{ ok, ast, canonical, terms, reasons, position }`. Never throws.
 */
export function compileQuery(src) {
  const fail = (reason, position = -1) =>
    Object.freeze({ ok: false, ast: null, canonical: null, terms: 0, reasons: Object.freeze([reason]), position })
  if (typeof src !== 'string') return fail(Q.notString)
  if (src.length > QUERY_LIMITS.maxLength) return fail(Q.tooLong, QUERY_LIMITS.maxLength)
  if (src.trim().length === 0) return fail(Q.empty, 0)
  const lex = tokenize(src)
  if (!lex.ok) return fail(lex.reason, lex.position)
  try {
    const { ast, terms } = parse(lex.tokens, src.length)
    return Object.freeze({ ok: true, ast, canonical: queryToString(ast), terms, reasons: Object.freeze([]), position: -1 })
  } catch (err) {
    if (err instanceof QueryError) return fail(err.reason, err.position)
    return fail(Q.unexpectedToken, 0)
  }
}

function termMatches(node, entry) {
  const actual = entry?.[node.field]
  if (typeof actual !== 'string') return false
  return node.prefix ? actual.startsWith(node.value) : actual === node.value
}

/** Evaluate a compiled AST against one entry. A null AST matches everything. */
export function evaluate(ast, entry) {
  if (!ast) return true
  switch (ast.type) {
    case 'term':
      return termMatches(ast, entry)
    case 'not':
      return !evaluate(ast.child, entry)
    case 'and':
      return ast.children.every((c) => evaluate(c, entry))
    case 'or':
      return ast.children.some((c) => evaluate(c, entry))
    default:
      return false
  }
}

function quoteValue(v, prefix) {
  if (!prefix && /^[A-Za-z0-9._:@/\-+]+$/.test(v)) return v
  if (prefix && /^[A-Za-z0-9._:@/\-+]*$/.test(v)) return `${v}*`
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Canonical, fully parenthesized string form (stable across equivalent spacing/casing). */
export function queryToString(ast) {
  if (!ast) return ''
  switch (ast.type) {
    case 'term':
      return `${ast.field}:${quoteValue(ast.value, ast.prefix)}`
    case 'not':
      return `NOT ${queryToString(ast.child)}`
    case 'and':
      return `(${ast.children.map(queryToString).join(' AND ')})`
    case 'or':
      return `(${ast.children.map(queryToString).join(' OR ')})`
    default:
      return ''
  }
}

/** Convenience: compile and filter a list in one go. Returns `{ ok, entries, reasons }`. */
export function runQuery(src, entries) {
  const q = compileQuery(src)
  if (!q.ok) return Object.freeze({ ok: false, entries: Object.freeze([]), reasons: q.reasons, position: q.position })
  const list = Array.isArray(entries) ? entries : []
  return Object.freeze({ ok: true, entries: Object.freeze(list.filter((e) => evaluate(q.ast, e))), reasons: Object.freeze([]), position: -1 })
}
