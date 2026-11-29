/**
 * Structural meta-checker for schema documents. It enforces the subset of
 * Draft 2020-12 that validator.mjs implements, so an unsupported keyword is an
 * explicit `schema_unknown_keyword` rather than a silently ignored constraint.
 *
 * `checkSchema(doc)` returns `{ ok, errors }` and never throws.
 */
import { makeError } from './error-codes.mjs'
import { FORMAT_NAMES } from './formats.mjs'
import { appendPointer } from './pointer.mjs'
import { DRAFT_2020_12 } from './validator.mjs'

const SCHEMA_MAP_KEYWORDS = ['properties', 'patternProperties', '$defs', 'dependentSchemas']
const SCHEMA_ARRAY_KEYWORDS = ['allOf', 'anyOf', 'oneOf', 'prefixItems']
const SCHEMA_SINGLE_KEYWORDS = ['additionalProperties', 'propertyNames', 'items', 'contains', 'not', 'if', 'then', 'else']
const NON_NEG_INT = ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties', 'minContains', 'maxContains']
const NUMBER = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']
const STRINGS = ['$id', '$anchor', '$ref', '$comment', 'title', 'description', 'pattern', 'format', '$schema']
const BOOLEANS = ['uniqueItems', 'deprecated', 'readOnly', 'writeOnly']
const DATA = ['const', 'enum', 'default', 'examples']
const OTHER = ['type', 'required', 'dependentRequired', 'multipleOf']

export const UNSUPPORTED_KEYWORDS = Object.freeze([
  '$dynamicRef',
  '$dynamicAnchor',
  '$vocabulary',
  '$recursiveRef',
  '$recursiveAnchor',
  'unevaluatedProperties',
  'unevaluatedItems',
  'contentEncoding',
  'contentMediaType',
  'contentSchema',
  'definitions',
  'dependencies',
  'additionalItems',
])

export const SUPPORTED_KEYWORDS = Object.freeze([
  ...SCHEMA_MAP_KEYWORDS,
  ...SCHEMA_ARRAY_KEYWORDS,
  ...SCHEMA_SINGLE_KEYWORDS,
  ...NON_NEG_INT,
  ...NUMBER,
  ...STRINGS,
  ...BOOLEANS,
  ...DATA,
  ...OTHER,
])

const SUPPORTED = new Set(SUPPORTED_KEYWORDS)
const JSON_TYPES = new Set(['null', 'boolean', 'object', 'array', 'number', 'integer', 'string'])
const ANCHOR_RE = /^[A-Za-z_][A-Za-z0-9._-]*$/

export function checkSchema(doc, { requireDialect = true, formats = FORMAT_NAMES, maxErrors = 100 } = {}) {
  const errors = []
  const knownFormats = new Set(formats)
  const push = (code, schemaPath, params = {}) => {
    if (errors.length < maxErrors) errors.push(makeError(code, { schemaPath: `#${schemaPath}`, keyword: 'meta', params }))
  }
  try {
    if (doc === true || doc === false) return freeze(errors)
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      push('schema_invalid', '', { detail: 'root must be an object or boolean' })
      return freeze(errors)
    }
    if (requireDialect && doc.$schema !== DRAFT_2020_12) push('schema_bad_dialect', '/$schema', { found: doc.$schema ?? null })
    const stack = [{ node: doc, path: '' }]
    const seen = new Set()
    while (stack.length) {
      const { node, path } = stack.pop()
      if (node === true || node === false) continue
      if (!node || typeof node !== 'object' || Array.isArray(node)) {
        push('schema_invalid', path, { detail: 'subschema must be an object or boolean' })
        continue
      }
      if (seen.has(node)) continue
      seen.add(node)
      if (path !== '' && node.$schema !== undefined) push('schema_invalid', appendPointer(path, '$schema'), { detail: '$schema only allowed at a resource root' })
      for (const key of Object.keys(node)) {
        const kp = appendPointer(path, key)
        const v = node[key]
        if (UNSUPPORTED_KEYWORDS.includes(key) || !SUPPORTED.has(key)) {
          push('schema_unknown_keyword', kp, { keyword: key })
          continue
        }
        if (SCHEMA_MAP_KEYWORDS.includes(key)) {
          if (!isObj(v)) push('schema_invalid', kp, { detail: `${key} must be an object` })
          else for (const k of Object.keys(v)) stack.push({ node: v[k], path: appendPointer(kp, k) })
          if (key === 'patternProperties' && isObj(v)) {
            for (const p of Object.keys(v)) if (!compiles(p)) push('schema_invalid', appendPointer(kp, p), { detail: 'invalid regex' })
          }
        } else if (SCHEMA_ARRAY_KEYWORDS.includes(key)) {
          if (!Array.isArray(v) || v.length === 0) push('schema_invalid', kp, { detail: `${key} must be a non-empty array` })
          else v.forEach((s, i) => stack.push({ node: s, path: appendPointer(kp, i) }))
        } else if (SCHEMA_SINGLE_KEYWORDS.includes(key)) {
          stack.push({ node: v, path: kp })
        } else if (NON_NEG_INT.includes(key)) {
          if (!Number.isInteger(v) || v < 0) push('schema_invalid', kp, { detail: `${key} must be a non-negative integer` })
        } else if (NUMBER.includes(key)) {
          if (typeof v !== 'number' || !Number.isFinite(v)) push('schema_invalid', kp, { detail: `${key} must be a finite number` })
        } else if (STRINGS.includes(key)) {
          if (typeof v !== 'string') push('schema_invalid', kp, { detail: `${key} must be a string` })
          else if (key === 'pattern' && !compiles(v)) push('schema_invalid', kp, { detail: 'invalid regex' })
          else if (key === '$anchor' && !ANCHOR_RE.test(v)) push('schema_invalid', kp, { detail: 'invalid anchor name' })
          else if (key === 'format' && !knownFormats.has(v)) push('schema_invalid', kp, { detail: `unknown format ${v}` })
        } else if (BOOLEANS.includes(key)) {
          if (typeof v !== 'boolean') push('schema_invalid', kp, { detail: `${key} must be boolean` })
        } else if (key === 'enum' || key === 'examples') {
          if (!Array.isArray(v) || (key === 'enum' && v.length === 0)) push('schema_invalid', kp, { detail: `${key} must be a ${key === 'enum' ? 'non-empty ' : ''}array` })
        } else if (key === 'type') {
          const list = Array.isArray(v) ? v : [v]
          if (list.length === 0 || !list.every((t) => typeof t === 'string' && JSON_TYPES.has(t))) push('schema_invalid', kp, { detail: 'type must name JSON types' })
          else if (new Set(list).size !== list.length) push('schema_invalid', kp, { detail: 'type list must be unique' })
        } else if (key === 'required') {
          if (!Array.isArray(v) || !v.every((s) => typeof s === 'string') || new Set(v).size !== v.length) {
            push('schema_invalid', kp, { detail: 'required must be unique strings' })
          }
        } else if (key === 'dependentRequired') {
          if (!isObj(v) || !Object.values(v).every((a) => Array.isArray(a) && a.every((s) => typeof s === 'string'))) {
            push('schema_invalid', kp, { detail: 'dependentRequired must map to string arrays' })
          }
        } else if (key === 'multipleOf') {
          if (typeof v !== 'number' || !(v > 0)) push('schema_invalid', kp, { detail: 'multipleOf must be > 0' })
        }
      }
      if (Number.isInteger(node.minLength) && Number.isInteger(node.maxLength) && node.minLength > node.maxLength) {
        push('schema_invalid', path, { detail: 'minLength > maxLength' })
      }
      if (Number.isInteger(node.minItems) && Number.isInteger(node.maxItems) && node.minItems > node.maxItems) {
        push('schema_invalid', path, { detail: 'minItems > maxItems' })
      }
      if (typeof node.minimum === 'number' && typeof node.maximum === 'number' && node.minimum > node.maximum) {
        push('schema_invalid', path, { detail: 'minimum > maximum' })
      }
      if ((node.then !== undefined || node.else !== undefined) && node.if === undefined) {
        push('schema_invalid', path, { detail: 'then/else without if' })
      }
      if ((node.minContains !== undefined || node.maxContains !== undefined) && node.contains === undefined) {
        push('schema_invalid', path, { detail: 'minContains/maxContains without contains' })
      }
    }
  } catch {
    push('schema_invalid', '', { detail: 'meta-check fault' })
  }
  return freeze(errors)
}

function freeze(errors) {
  return Object.freeze({ ok: errors.length === 0, errors: Object.freeze(errors) })
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function compiles(src) {
  try {
    new RegExp(src, 'u')
    return true
  } catch {
    return false
  }
}
