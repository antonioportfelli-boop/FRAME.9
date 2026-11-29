/**
 * Zero-dependency JSON Schema subset used for tool parameter definitions.
 *
 * Supported keywords: type (string or array), properties, required,
 * additionalProperties (boolean or schema), items, enum, const, minimum,
 * maximum, exclusiveMinimum, exclusiveMaximum, minLength, maxLength, pattern,
 * minItems, maxItems, uniqueItems, anyOf, oneOf, description, title, default,
 * format (recorded, not enforced). `$ref` and remote schemas are rejected so
 * that tool schemas cannot reference external documents.
 */

export const SCHEMA_TYPES = Object.freeze(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

const ALLOWED_KEYWORDS = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'minimum', 'maximum',
  'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems',
  'uniqueItems', 'anyOf', 'oneOf', 'description', 'title', 'default', 'format', 'examples', 'strict',
])

const MAX_DEPTH = 12
const MAX_PATTERN_LENGTH = 256

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function typeOf(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

function matchesType(value, type) {
  const actual = typeOf(value)
  if (type === 'number') return actual === 'number' || actual === 'integer'
  return actual === type
}

/**
 * Check that a schema is itself well formed. Returns a list of problems,
 * each `{ path, message }`. Empty list means valid.
 */
export function checkSchema(schema, path = '#', depth = 0, problems = []) {
  if (depth > MAX_DEPTH) {
    problems.push({ path, message: 'schema nesting too deep' })
    return problems
  }
  if (!isPlainObject(schema)) {
    problems.push({ path, message: 'schema must be an object' })
    return problems
  }
  for (const key of Object.keys(schema)) {
    if (key === '$ref' || key === '$id' || key === '$schema' || key === '$defs' || key === 'definitions') {
      problems.push({ path: `${path}/${key}`, message: 'references and definitions are not allowed in tool schemas' })
    } else if (!ALLOWED_KEYWORDS.has(key)) {
      problems.push({ path: `${path}/${key}`, message: `unsupported keyword ${key}` })
    }
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (types.length === 0 || types.some((t) => !SCHEMA_TYPES.includes(t))) problems.push({ path: `${path}/type`, message: 'invalid type' })
  }
  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) problems.push({ path: `${path}/properties`, message: 'properties must be an object' })
    else for (const [k, sub] of Object.entries(schema.properties)) checkSchema(sub, `${path}/properties/${k}`, depth + 1, problems)
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((r) => typeof r !== 'string')) {
      problems.push({ path: `${path}/required`, message: 'required must be an array of strings' })
    } else if (isPlainObject(schema.properties)) {
      for (const r of schema.required) {
        if (!(r in schema.properties)) problems.push({ path: `${path}/required`, message: `required property ${r} is not declared` })
      }
    }
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    checkSchema(schema.additionalProperties, `${path}/additionalProperties`, depth + 1, problems)
  }
  if (schema.items !== undefined) checkSchema(schema.items, `${path}/items`, depth + 1, problems)
  for (const key of ['anyOf', 'oneOf']) {
    if (schema[key] !== undefined) {
      if (!Array.isArray(schema[key]) || schema[key].length === 0) problems.push({ path: `${path}/${key}`, message: `${key} must be a non-empty array` })
      else schema[key].forEach((sub, i) => checkSchema(sub, `${path}/${key}/${i}`, depth + 1, problems))
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    problems.push({ path: `${path}/enum`, message: 'enum must be a non-empty array' })
  }
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) {
    if (schema[key] !== undefined && typeof schema[key] !== 'number') problems.push({ path: `${path}/${key}`, message: `${key} must be a number` })
  }
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems']) {
    if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || schema[key] < 0)) {
      problems.push({ path: `${path}/${key}`, message: `${key} must be a non-negative integer` })
    }
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== 'string' || schema.pattern.length > MAX_PATTERN_LENGTH) {
      problems.push({ path: `${path}/pattern`, message: 'pattern must be a short string' })
    } else {
      try {
        new RegExp(schema.pattern, 'u')
      } catch {
        problems.push({ path: `${path}/pattern`, message: 'pattern is not a valid regular expression' })
      }
    }
  }
  return problems
}

/**
 * Validate a value against a schema. Returns list of `{ path, message }` errors.
 * Assumes the schema passed checkSchema; still never throws on odd input.
 */
export function validate(schema, value, path = '$', depth = 0, errors = []) {
  if (depth > MAX_DEPTH * 2) {
    errors.push({ path, message: 'value nesting too deep' })
    return errors
  }
  if (!isPlainObject(schema)) return errors
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    errors.push({ path, message: 'must equal const' })
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    errors.push({ path, message: 'must be one of enum' })
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some((t) => matchesType(value, t))) {
      errors.push({ path, message: `must be ${types.join('|')}` })
      return errors
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const ok = schema.anyOf.some((sub) => validate(sub, value, path, depth + 1, []).length === 0)
    if (!ok) errors.push({ path, message: 'must match anyOf' })
  }
  if (Array.isArray(schema.oneOf)) {
    const n = schema.oneOf.filter((sub) => validate(sub, value, path, depth + 1, []).length === 0).length
    if (n !== 1) errors.push({ path, message: 'must match exactly one of oneOf' })
  }
  const t = typeOf(value)
  if (t === 'string') {
    if (Number.isInteger(schema.minLength) && [...value].length < schema.minLength) errors.push({ path, message: 'too short' })
    if (Number.isInteger(schema.maxLength) && [...value].length > schema.maxLength) errors.push({ path, message: 'too long' })
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern, 'u').test(value)) errors.push({ path, message: 'does not match pattern' })
      } catch {
        errors.push({ path, message: 'invalid pattern' })
      }
    }
  }
  if (t === 'number' || t === 'integer') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push({ path, message: 'below minimum' })
    if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push({ path, message: 'above maximum' })
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) errors.push({ path, message: 'not above exclusiveMinimum' })
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) errors.push({ path, message: 'not below exclusiveMaximum' })
  }
  if (t === 'array') {
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) errors.push({ path, message: 'too few items' })
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) errors.push({ path, message: 'too many items' })
    if (schema.uniqueItems === true) {
      const seen = new Set(value.map((v) => JSON.stringify(v)))
      if (seen.size !== value.length) errors.push({ path, message: 'items not unique' })
    }
    if (isPlainObject(schema.items)) value.forEach((v, i) => validate(schema.items, v, `${path}[${i}]`, depth + 1, errors))
  }
  if (t === 'object') {
    const props = isPlainObject(schema.properties) ? schema.properties : {}
    if (Array.isArray(schema.required)) {
      for (const r of schema.required) if (!(r in value)) errors.push({ path: `${path}.${r}`, message: 'is required' })
    }
    for (const [k, v] of Object.entries(value)) {
      if (k in props) validate(props[k], v, `${path}.${k}`, depth + 1, errors)
      else if (schema.additionalProperties === false) errors.push({ path: `${path}.${k}`, message: 'additional property not allowed' })
      else if (isPlainObject(schema.additionalProperties)) validate(schema.additionalProperties, v, `${path}.${k}`, depth + 1, errors)
    }
  }
  return errors
}

/**
 * Produce a deterministic example value that satisfies a schema, using the
 * provided prng. Used by the tool-call mock to fabricate arguments.
 */
export function exampleFor(schema, prng, depth = 0) {
  if (!isPlainObject(schema) || depth > MAX_DEPTH) return null
  if (schema.const !== undefined) return schema.const
  if (Array.isArray(schema.enum) && schema.enum.length) return prng.pick(schema.enum)
  if (schema.default !== undefined) return schema.default
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0]
  if (Array.isArray(schema.anyOf) && schema.anyOf.length) return exampleFor(schema.anyOf[0], prng, depth + 1)
  if (Array.isArray(schema.oneOf) && schema.oneOf.length) return exampleFor(schema.oneOf[0], prng, depth + 1)
  const type = Array.isArray(schema.type) ? schema.type.find((x) => x !== 'null') ?? schema.type[0] : schema.type ?? 'object'
  switch (type) {
    case 'object': {
      const out = {}
      const props = isPlainObject(schema.properties) ? schema.properties : {}
      const required = new Set(Array.isArray(schema.required) ? schema.required : [])
      for (const [k, sub] of Object.entries(props)) {
        if (required.has(k) || prng.next() < 0.5) out[k] = exampleFor(sub, prng, depth + 1)
      }
      return out
    }
    case 'array': {
      const min = Number.isInteger(schema.minItems) ? schema.minItems : 1
      const max = Number.isInteger(schema.maxItems) ? schema.maxItems : Math.max(min, 3)
      const n = prng.int(min, Math.max(min, Math.min(max, min + 2)))
      const itemSchema = schema.items ?? { type: 'string' }
      if (schema.uniqueItems === true && Array.isArray(itemSchema.enum)) {
        return prng.shuffle(itemSchema.enum).slice(0, Math.max(Math.min(min, itemSchema.enum.length), Math.min(n, itemSchema.enum.length)))
      }
      const items = []
      const seen = new Set()
      for (let tries = 0; items.length < n && tries < n * 8; tries += 1) {
        const v = exampleFor(itemSchema, prng, depth + 1)
        const key = JSON.stringify(v)
        if (schema.uniqueItems === true && seen.has(key)) continue
        seen.add(key)
        items.push(v)
      }
      return items
    }
    case 'string': {
      const min = Number.isInteger(schema.minLength) ? schema.minLength : 1
      const max = Number.isInteger(schema.maxLength) ? schema.maxLength : 24
      if (schema.format === 'date') return '2026-11-29'
      if (schema.format === 'date-time') return '2026-11-29T06:00:00+02:00'
      if (schema.format === 'email') return 'user@example.invalid'
      if (schema.format === 'uri') return 'https://example.invalid/'
      let s = `mock_${prng.hex(6)}`
      while (s.length < min) s += prng.hex(4)
      return s.slice(0, Math.max(min, Math.min(max, s.length)))
    }
    case 'integer': {
      let lo = typeof schema.minimum === 'number' ? Math.ceil(schema.minimum) : 0
      let hi = typeof schema.maximum === 'number' ? Math.floor(schema.maximum) : lo + 100
      if (typeof schema.exclusiveMinimum === 'number') lo = Math.max(lo, Math.floor(schema.exclusiveMinimum) + 1)
      if (typeof schema.exclusiveMaximum === 'number') hi = Math.min(hi, Math.ceil(schema.exclusiveMaximum) - 1)
      return prng.int(lo, Math.max(lo, hi))
    }
    case 'number': {
      const lo = typeof schema.minimum === 'number' ? schema.minimum : 0
      const hi = typeof schema.maximum === 'number' ? schema.maximum : lo + 100
      return Math.round((lo + prng.next() * (hi - lo)) * 100) / 100
    }
    case 'boolean':
      return prng.next() < 0.5
    case 'null':
      return null
    default:
      return null
  }
}
