/**
 * Strict RFC 8259 JSON parser used after signature verification.
 *
 * `JSON.parse` silently keeps the *last* value of a repeated key, while other
 * parsers keep the first or reject. A signed body such as
 * `{"ref":"refs/heads/feature","ref":"refs/heads/main"}` can therefore mean
 * different things to the verifier and to a downstream consumer. This parser
 * removes that ambiguity by rejecting:
 *
 *   - duplicate object keys at any depth            -> duplicate_key
 *   - `__proto__`, `constructor`, `prototype` keys  -> prototype_key
 *   - integers outside Number.MIN/MAX_SAFE_INTEGER  -> number_unsafe
 *   - lone UTF-16 surrogates in `\u` escapes        -> json_invalid
 *   - a leading byte-order mark, trailing data,
 *     comments, single quotes, NaN/Infinity, etc.   -> json_invalid
 *   - nesting deeper than `maxDepth` or more than
 *     `maxNodes` values                             -> json_too_deep
 *
 * It never throws; it returns `{ ok: true, value }` or
 * `{ ok: false, code, offset, detail }`.
 */

export const DEFAULT_MAX_DEPTH = 64
export const DEFAULT_MAX_NODES = 200_000
export const FORBIDDEN_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype'])

const WS = new Set([0x20, 0x09, 0x0a, 0x0d])

class ParseFailure {
  constructor(code, offset, detail) {
    this.code = code
    this.offset = offset
    this.detail = detail
  }
}

export function parseStrictJson(text, { maxDepth = DEFAULT_MAX_DEPTH, maxNodes = DEFAULT_MAX_NODES, allowUnsafeIntegers = false } = {}) {
  if (typeof text !== 'string') return { ok: false, code: 'json_invalid', offset: 0, detail: 'not a string' }
  if (text.charCodeAt(0) === 0xfeff) return { ok: false, code: 'json_invalid', offset: 0, detail: 'byte-order mark' }
  const state = { text, pos: 0, depth: 0, nodes: 0, maxDepth, maxNodes, allowUnsafeIntegers }
  try {
    skipWs(state)
    const value = parseValue(state)
    skipWs(state)
    if (state.pos !== text.length) throw new ParseFailure('json_invalid', state.pos, 'trailing data')
    return { ok: true, value }
  } catch (err) {
    if (err instanceof ParseFailure) return { ok: false, code: err.code, offset: err.offset, detail: err.detail }
    return { ok: false, code: 'json_invalid', offset: state.pos, detail: 'parser fault' }
  }
}

function skipWs(state) {
  const { text } = state
  while (state.pos < text.length && WS.has(text.charCodeAt(state.pos))) state.pos += 1
}

function countNode(state) {
  state.nodes += 1
  if (state.nodes > state.maxNodes) throw new ParseFailure('json_too_deep', state.pos, 'node limit')
}

function parseValue(state) {
  const { text } = state
  if (state.pos >= text.length) throw new ParseFailure('json_invalid', state.pos, 'unexpected end')
  countNode(state)
  const c = text[state.pos]
  if (c === '{') return parseObject(state)
  if (c === '[') return parseArray(state)
  if (c === '"') return parseString(state)
  if (c === '-' || (c >= '0' && c <= '9')) return parseNumber(state)
  if (text.startsWith('true', state.pos)) {
    state.pos += 4
    return true
  }
  if (text.startsWith('false', state.pos)) {
    state.pos += 5
    return false
  }
  if (text.startsWith('null', state.pos)) {
    state.pos += 4
    return null
  }
  throw new ParseFailure('json_invalid', state.pos, `unexpected character ${JSON.stringify(c)}`)
}

function enter(state) {
  state.depth += 1
  if (state.depth > state.maxDepth) throw new ParseFailure('json_too_deep', state.pos, 'depth limit')
}

function parseObject(state) {
  const { text } = state
  enter(state)
  state.pos += 1
  const out = {}
  const seen = new Set()
  skipWs(state)
  if (text[state.pos] === '}') {
    state.pos += 1
    state.depth -= 1
    return out
  }
  for (;;) {
    skipWs(state)
    if (text[state.pos] !== '"') throw new ParseFailure('json_invalid', state.pos, 'expected object key')
    const keyOffset = state.pos
    const key = parseString(state)
    if (FORBIDDEN_KEYS.includes(key)) throw new ParseFailure('prototype_key', keyOffset, key)
    if (seen.has(key)) throw new ParseFailure('duplicate_key', keyOffset, key)
    seen.add(key)
    skipWs(state)
    if (text[state.pos] !== ':') throw new ParseFailure('json_invalid', state.pos, 'expected colon')
    state.pos += 1
    skipWs(state)
    const value = parseValue(state)
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
    skipWs(state)
    const sep = text[state.pos]
    if (sep === ',') {
      state.pos += 1
      continue
    }
    if (sep === '}') {
      state.pos += 1
      state.depth -= 1
      return out
    }
    throw new ParseFailure('json_invalid', state.pos, 'expected comma or closing brace')
  }
}

function parseArray(state) {
  const { text } = state
  enter(state)
  state.pos += 1
  const out = []
  skipWs(state)
  if (text[state.pos] === ']') {
    state.pos += 1
    state.depth -= 1
    return out
  }
  for (;;) {
    skipWs(state)
    out.push(parseValue(state))
    skipWs(state)
    const sep = text[state.pos]
    if (sep === ',') {
      state.pos += 1
      continue
    }
    if (sep === ']') {
      state.pos += 1
      state.depth -= 1
      return out
    }
    throw new ParseFailure('json_invalid', state.pos, 'expected comma or closing bracket')
  }
}

const ESCAPES = Object.freeze({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })

function readHex4(state) {
  const { text } = state
  const hex = text.slice(state.pos, state.pos + 4)
  if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new ParseFailure('json_invalid', state.pos, 'bad unicode escape')
  state.pos += 4
  return Number.parseInt(hex, 16)
}

function parseString(state) {
  const { text } = state
  state.pos += 1
  let out = ''
  let chunkStart = state.pos
  for (;;) {
    if (state.pos >= text.length) throw new ParseFailure('json_invalid', state.pos, 'unterminated string')
    const code = text.charCodeAt(state.pos)
    if (code === 0x22) {
      out += text.slice(chunkStart, state.pos)
      state.pos += 1
      return out
    }
    if (code < 0x20) throw new ParseFailure('json_invalid', state.pos, 'control character in string')
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(state.pos + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new ParseFailure('json_invalid', state.pos, 'lone high surrogate')
      state.pos += 2
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) throw new ParseFailure('json_invalid', state.pos, 'lone low surrogate')
    if (code !== 0x5c) {
      state.pos += 1
      continue
    }
    out += text.slice(chunkStart, state.pos)
    state.pos += 1
    const esc = text[state.pos]
    if (esc === 'u') {
      state.pos += 1
      const unit = readHex4(state)
      if (unit >= 0xd800 && unit <= 0xdbff) {
        if (text[state.pos] !== '\\' || text[state.pos + 1] !== 'u') {
          throw new ParseFailure('json_invalid', state.pos, 'lone high surrogate escape')
        }
        state.pos += 2
        const low = readHex4(state)
        if (!(low >= 0xdc00 && low <= 0xdfff)) throw new ParseFailure('json_invalid', state.pos, 'invalid low surrogate escape')
        out += String.fromCharCode(unit, low)
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        throw new ParseFailure('json_invalid', state.pos, 'lone low surrogate escape')
      } else {
        out += String.fromCharCode(unit)
      }
    } else if (Object.prototype.hasOwnProperty.call(ESCAPES, esc)) {
      out += ESCAPES[esc]
      state.pos += 1
    } else {
      throw new ParseFailure('json_invalid', state.pos, 'invalid escape')
    }
    chunkStart = state.pos
  }
}

const NUMBER_RE = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y

function parseNumber(state) {
  NUMBER_RE.lastIndex = state.pos
  const m = NUMBER_RE.exec(state.text)
  if (!m || m[0] === '-' || m[0].length === 0) throw new ParseFailure('json_invalid', state.pos, 'bad number')
  const literal = m[0]
  const after = state.text[state.pos + literal.length]
  if (after !== undefined && /[0-9.eE+-]/.test(after)) throw new ParseFailure('json_invalid', state.pos, 'bad number')
  const value = Number(literal)
  if (!Number.isFinite(value)) throw new ParseFailure('number_unsafe', state.pos, 'non-finite number')
  const isIntegerLiteral = !/[.eE]/.test(literal)
  if (isIntegerLiteral && !state.allowUnsafeIntegers && !Number.isSafeInteger(value)) {
    throw new ParseFailure('number_unsafe', state.pos, literal)
  }
  state.pos += literal.length
  return value
}

/**
 * Parse an `application/x-www-form-urlencoded` body and return the value of
 * exactly one named field. Repeated fields are treated as duplicate keys.
 */
export function extractFormField(body, field) {
  if (typeof body !== 'string') return { ok: false, code: 'json_invalid', detail: 'form body not a string' }
  const seen = new Map()
  for (const part of body.split('&')) {
    if (part === '') continue
    const eq = part.indexOf('=')
    const rawKey = eq === -1 ? part : part.slice(0, eq)
    const rawVal = eq === -1 ? '' : part.slice(eq + 1)
    let key
    let val
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '))
      val = decodeURIComponent(rawVal.replace(/\+/g, ' '))
    } catch {
      return { ok: false, code: 'json_invalid', detail: 'bad percent-encoding' }
    }
    if (seen.has(key)) return { ok: false, code: 'duplicate_key', detail: key }
    seen.set(key, val)
  }
  if (!seen.has(field)) return { ok: false, code: 'json_invalid', detail: `missing form field ${field}` }
  if (seen.size !== 1) return { ok: false, code: 'json_invalid', detail: 'unexpected extra form fields' }
  return { ok: true, value: seen.get(field) }
}
