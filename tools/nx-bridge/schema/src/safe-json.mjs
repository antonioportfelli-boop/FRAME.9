/**
 * Strict JSON reader for untrusted webhook bodies and fixtures.
 *
 * Differences from `JSON.parse`:
 * - duplicate keys are an error (`json_duplicate_key`) instead of last-wins;
 * - escaped lone surrogates (`"\ud800"`) are an error (`lone_surrogate`);
 * - objects are created with a null prototype then copied into plain objects
 *   via defineProperty, so `__proto__` becomes an ordinary own key that the
 *   hostile inspector reports, never a prototype change;
 * - nesting depth, total length and string size are bounded;
 * - it never throws: the result is `{ ok, value, errors }`.
 *
 * It is a hand-written recursive-descent parser over an explicit stack so
 * deeply nested input fails with `depth_exceeded` instead of a RangeError.
 */
import { makeError } from './error-codes.mjs'
import { DEFAULT_LIMITS, hasLoneSurrogate } from './hostile.mjs'
import { appendPointer } from './pointer.mjs'

export const DEFAULT_JSON_LIMITS = Object.freeze({
  maxLength: 4 * 1_048_576,
  maxDepth: DEFAULT_LIMITS.maxDepth,
  maxStringBytes: DEFAULT_LIMITS.maxStringBytes,
})

const WS = new Set([0x20, 0x09, 0x0a, 0x0d])

class JsonFault {
  constructor(code, offset, params = {}, path = '') {
    this.code = code
    this.offset = offset
    this.params = params
    this.path = path
  }
}

function defineOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function safeParseJson(text, limits = {}) {
  if (typeof text !== 'string') {
    return result(false, undefined, [makeError('json_not_string', { params: { found: typeof text } })])
  }
  const lim = { ...DEFAULT_JSON_LIMITS }
  for (const k of Object.keys(DEFAULT_JSON_LIMITS)) {
    if (Number.isInteger(limits?.[k]) && limits[k] > 0) lim[k] = limits[k]
  }
  if (text.length > lim.maxLength) {
    return result(false, undefined, [makeError('json_too_large', { params: { limit: lim.maxLength, length: text.length } })])
  }
  const parser = new Parser(text, lim)
  try {
    const value = parser.parseDocument()
    return result(true, value, [])
  } catch (err) {
    if (err instanceof JsonFault) {
      return result(false, undefined, [
        makeError(err.code, { instancePath: err.path, keyword: 'json', params: { offset: err.offset, ...err.params } }),
      ])
    }
    return result(false, undefined, [makeError('json_syntax', { keyword: 'json', params: { offset: parser.i } })])
  }
}

function result(ok, value, errors) {
  return Object.freeze({ ok, value, errors: Object.freeze(errors) })
}

class Parser {
  constructor(text, lim) {
    this.s = text
    this.i = 0
    this.lim = lim
  }

  fail(code, params = {}, path = '') {
    throw new JsonFault(code, this.i, params, path)
  }

  skipWs() {
    while (this.i < this.s.length && WS.has(this.s.charCodeAt(this.i))) this.i++
  }

  parseDocument() {
    this.skipWs()
    const value = this.parseValueIterative()
    this.skipWs()
    if (this.i !== this.s.length) this.fail('json_syntax', { reason: 'trailing characters' })
    return value
  }

  /**
   * Iterative value parser. Containers are pushed on `stack` as frames
   * `{ kind, value, path, key, seen }`; scalars are attached to the top frame.
   */
  parseValueIterative() {
    const stack = []
    let root
    let haveRoot = false

    const attach = (v) => {
      if (stack.length === 0) {
        root = v
        haveRoot = true
        return
      }
      const top = stack[stack.length - 1]
      if (top.kind === 'array') top.value.push(v)
      else defineOwn(top.value, top.key, v)
    }

    const childPath = () => {
      if (stack.length === 0) return ''
      const top = stack[stack.length - 1]
      return top.kind === 'array' ? appendPointer(top.path, top.value.length) : appendPointer(top.path, top.key)
    }

    const open = (kind) => {
      if (stack.length + 1 > this.lim.maxDepth) this.fail('depth_exceeded', { limit: this.lim.maxDepth }, childPath())
      const frame = { kind, value: kind === 'array' ? [] : {}, path: childPath(), key: null, seen: new Set() }
      stack.push(frame)
      return frame
    }

    // `expect` drives the state machine: 'value' | 'afterValue' | 'key'.
    let expect = 'value'
    for (;;) {
      this.skipWs()
      if (expect === 'value') {
        const c = this.s[this.i]
        if (c === '{') {
          this.i++
          open('object')
          this.skipWs()
          if (this.s[this.i] === '}') {
            this.i++
            const done = stack.pop()
            attach(done.value)
            expect = 'afterValue'
          } else expect = 'key'
          continue
        }
        if (c === '[') {
          this.i++
          open('array')
          this.skipWs()
          if (this.s[this.i] === ']') {
            this.i++
            const done = stack.pop()
            attach(done.value)
            expect = 'afterValue'
          }
          continue
        }
        attach(this.parseScalar(childPath()))
        expect = 'afterValue'
        continue
      }
      if (expect === 'key') {
        const top = stack[stack.length - 1]
        if (this.s[this.i] !== '"') this.fail('json_syntax', { reason: 'expected string key' }, top.path)
        const key = this.parseString(top.path)
        if (top.seen.has(key)) this.fail('json_duplicate_key', { key }, appendPointer(top.path, key))
        top.seen.add(key)
        top.key = key
        this.skipWs()
        if (this.s[this.i] !== ':') this.fail('json_syntax', { reason: 'expected colon' }, top.path)
        this.i++
        expect = 'value'
        continue
      }
      // afterValue
      if (stack.length === 0) {
        if (!haveRoot) this.fail('json_syntax', { reason: 'empty document' })
        return root
      }
      const top = stack[stack.length - 1]
      const c = this.s[this.i]
      if (c === ',') {
        this.i++
        expect = top.kind === 'object' ? 'key' : 'value'
        if (top.kind === 'object') {
          this.skipWs()
          if (this.s[this.i] === '}') this.fail('json_syntax', { reason: 'trailing comma' }, top.path)
        } else {
          this.skipWs()
          if (this.s[this.i] === ']') this.fail('json_syntax', { reason: 'trailing comma' }, top.path)
        }
        continue
      }
      if ((top.kind === 'object' && c === '}') || (top.kind === 'array' && c === ']')) {
        this.i++
        stack.pop()
        attach(top.value)
        expect = 'afterValue'
        continue
      }
      this.fail('json_syntax', { reason: `unexpected ${c === undefined ? 'end of input' : JSON.stringify(c)}` }, top.path)
    }
  }

  parseScalar(path) {
    const c = this.s[this.i]
    if (c === '"') return this.parseString(path)
    if (c === 't') return this.literal('true', true)
    if (c === 'f') return this.literal('false', false)
    if (c === 'n') return this.literal('null', null)
    if (c === '-' || (c >= '0' && c <= '9')) return this.parseNumber()
    return this.fail('json_syntax', { reason: c === undefined ? 'unexpected end of input' : `unexpected ${JSON.stringify(c)}` }, path)
  }

  literal(word, value) {
    if (this.s.startsWith(word, this.i)) {
      this.i += word.length
      return value
    }
    return this.fail('json_syntax', { reason: `bad literal` })
  }

  parseNumber() {
    const re = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
    re.lastIndex = this.i
    const m = re.exec(this.s)
    if (!m) return this.fail('json_syntax', { reason: 'bad number' })
    this.i += m[0].length
    const n = Number(m[0])
    if (!Number.isFinite(n)) return this.fail('json_syntax', { reason: 'number out of range' })
    return n
  }

  parseString(path) {
    // Opening quote
    this.i++
    let out = ''
    let start = this.i
    for (;;) {
      if (this.i >= this.s.length) this.fail('json_syntax', { reason: 'unterminated string' }, path)
      const code = this.s.charCodeAt(this.i)
      if (code === 0x22) {
        out += this.s.slice(start, this.i)
        this.i++
        break
      }
      if (code < 0x20) this.fail('json_syntax', { reason: 'control character in string' }, path)
      if (code === 0x5c) {
        out += this.s.slice(start, this.i)
        this.i++
        const e = this.s[this.i]
        const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
        if (e in simple) {
          out += simple[e]
          this.i++
        } else if (e === 'u') {
          const hex = this.s.slice(this.i + 1, this.i + 5)
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) this.fail('json_syntax', { reason: 'bad unicode escape' }, path)
          out += String.fromCharCode(parseInt(hex, 16))
          this.i += 5
        } else {
          this.fail('json_syntax', { reason: 'bad escape' }, path)
        }
        start = this.i
        continue
      }
      this.i++
    }
    if (hasLoneSurrogate(out)) this.fail('lone_surrogate', {}, path)
    if (out.length > this.lim.maxStringBytes) this.fail('string_limit_exceeded', { limit: this.lim.maxStringBytes }, path)
    return out
  }
}
