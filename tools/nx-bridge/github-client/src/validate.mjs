/**
 * Input validation for the GitHub read client.
 *
 * Every validator is a pure function `(value, name) => { ok, value, error }`.
 * Validators never throw; a failing validator returns a structured error that
 * the endpoint layer turns into a `reject` / `malformed_input` envelope.
 */

import { LIMITS } from './constants.mjs'

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/
const SHA_RE = /^[0-9a-f]{7,40}$/i
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const REF_FORBIDDEN_RE = /[\s~^:?*[\\]/

function pass(value) {
  return { ok: true, value, error: null }
}

function fail(name, message) {
  return { ok: false, value: undefined, error: { field: name, message } }
}

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function vOwner(value, name = 'owner') {
  if (typeof value !== 'string') return fail(name, 'must be a string')
  if (!OWNER_RE.test(value)) return fail(name, 'must be a GitHub login (1-39 chars, alphanumeric or hyphen)')
  return pass(value)
}

export function vRepo(value, name = 'repo') {
  if (typeof value !== 'string') return fail(name, 'must be a string')
  if (!REPO_RE.test(value)) return fail(name, 'must be a repository name (1-100 chars of A-Z a-z 0-9 . _ -)')
  if (value === '.' || value === '..') return fail(name, 'must not be a relative path segment')
  if (value.toLowerCase().endsWith('.git')) return fail(name, 'must not end with .git')
  return pass(value)
}

/**
 * Validates a git ref name (branch, tag, or fully-qualified ref) using the
 * rules of `git check-ref-format`, minus the ones that only matter on disk.
 */
export function vRef(value, name = 'ref') {
  if (typeof value !== 'string') return fail(name, 'must be a string')
  if (value.length === 0 || value.length > 255) return fail(name, 'must be 1-255 characters')
  if (CONTROL_RE.test(value)) return fail(name, 'must not contain control characters')
  if (REF_FORBIDDEN_RE.test(value)) return fail(name, 'must not contain whitespace or any of ~ ^ : ? * [ \\')
  if (value.includes('..')) return fail(name, 'must not contain ".."')
  if (value.includes('@{')) return fail(name, 'must not contain "@{"')
  if (value === '@') return fail(name, 'must not be "@"')
  if (value.startsWith('/') || value.endsWith('/')) return fail(name, 'must not start or end with "/"')
  if (value.includes('//')) return fail(name, 'must not contain "//"')
  if (value.endsWith('.')) return fail(name, 'must not end with "."')
  for (const segment of value.split('/')) {
    if (segment.startsWith('.')) return fail(name, 'path segments must not start with "."')
    if (segment.endsWith('.lock')) return fail(name, 'path segments must not end with ".lock"')
  }
  return pass(value)
}

export function vSha(value, name = 'sha') {
  if (typeof value !== 'string') return fail(name, 'must be a string')
  if (!SHA_RE.test(value)) return fail(name, 'must be 7-40 hexadecimal characters')
  return pass(value.toLowerCase())
}

/** A commit-ish: either a SHA or a valid ref name. */
export function vCommitish(value, name = 'ref') {
  if (typeof value === 'string' && SHA_RE.test(value)) return pass(value)
  return vRef(value, name)
}

/** Repository content path. Empty string means the repository root. */
export function vContentPath(value, name = 'path') {
  if (value === undefined || value === null || value === '') return pass('')
  if (typeof value !== 'string') return fail(name, 'must be a string')
  if (value.length > 4096) return fail(name, 'must be at most 4096 characters')
  if (CONTROL_RE.test(value)) return fail(name, 'must not contain control characters')
  if (value.startsWith('/')) return fail(name, 'must be relative to the repository root')
  const segments = value.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return fail(name, 'must not contain empty, "." or ".." segments')
  }
  return pass(value)
}

export function vPositiveInt(value, name = 'number', { max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) return fail(name, 'must be a positive integer')
  if (n > max) return fail(name, `must be at most ${max}`)
  return pass(n)
}

export function vPerPage(value, name = 'per_page') {
  return vPositiveInt(value, name, { max: LIMITS.perPage })
}

export function vPage(value, name = 'page') {
  return vPositiveInt(value, name, { max: 100_000 })
}

export function vBoolean(value, name = 'flag') {
  if (typeof value === 'boolean') return pass(value)
  if (value === 'true' || value === 'false') return pass(value === 'true')
  return fail(name, 'must be a boolean')
}

export function vIsoDate(value, name = 'since') {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return fail(name, 'must be an ISO-8601 date or timestamp')
  if (!Number.isFinite(Date.parse(value))) return fail(name, 'must be a real calendar date')
  return pass(value)
}

export function vString(value, name = 'value', { min = 1, max = 256, pattern = null } = {}) {
  if (typeof value !== 'string') return fail(name, 'must be a string')
  if (value.length < min || value.length > max) return fail(name, `must be ${min}-${max} characters`)
  if (CONTROL_RE.test(value)) return fail(name, 'must not contain control characters')
  if (pattern && !pattern.test(value)) return fail(name, 'has an invalid format')
  return pass(value)
}

export function vEnum(allowed) {
  const list = Object.freeze([...allowed])
  const validator = (value, name = 'value') => {
    if (typeof value !== 'string' || !list.includes(value)) return fail(name, `must be one of: ${list.join(', ')}`)
    return pass(value)
  }
  validator.allowed = list
  return validator
}

/** Comma separated list (labels, topics); accepts an array or a string. */
export function vList(itemValidator = (v, n) => vString(v, n, { max: 100 })) {
  return (value, name = 'list') => {
    const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null
    if (!items) return fail(name, 'must be an array or comma separated string')
    if (items.length === 0 || items.length > 100) return fail(name, 'must contain 1-100 items')
    const out = []
    for (const [index, raw] of items.entries()) {
      const item = typeof raw === 'string' ? raw.trim() : raw
      const res = itemValidator(item, `${name}[${index}]`)
      if (!res.ok) return res
      if (typeof res.value === 'string' && res.value.includes(',')) return fail(`${name}[${index}]`, 'must not contain a comma')
      out.push(res.value)
    }
    return pass(out.join(','))
  }
}

/** `owner:branch` or plain branch, as used by the pulls `head` filter. */
export function vHeadFilter(value, name = 'head') {
  if (typeof value !== 'string') return fail(name, 'must be a string')
  const idx = value.indexOf(':')
  if (idx === -1) return vRef(value, name)
  const owner = vOwner(value.slice(0, idx), name)
  if (!owner.ok) return owner
  const ref = vRef(value.slice(idx + 1), name)
  if (!ref.ok) return ref
  return pass(value)
}

export function vRequestId(value, name = 'requestId') {
  if (typeof value !== 'string' || !REQUEST_ID_RE.test(value)) return fail(name, 'must be 1-128 chars of A-Z a-z 0-9 . _ : -')
  return pass(value)
}

export function vSeed(value, name = 'seed') {
  if (value === undefined || value === null) return pass('')
  if (typeof value === 'number' && Number.isFinite(value)) return pass(String(value))
  if (typeof value !== 'string') return fail(name, 'must be a string or finite number')
  if (value.length > LIMITS.seedLength) return fail(name, `must be at most ${LIMITS.seedLength} characters`)
  if (CONTROL_RE.test(value)) return fail(name, 'must not contain control characters')
  return pass(value)
}

/**
 * Validates `input` against a schema `{ field: { validator, required, default } }`.
 * Unknown fields are rejected so that typos never silently widen a query.
 */
export function validateParams(input, schema, { allowExtra = [] } = {}) {
  if (input === undefined || input === null) input = {}
  if (!isPlainObject(input)) return { ok: false, value: null, errors: [{ field: '(params)', message: 'must be a plain object' }] }
  const errors = []
  const value = {}
  const known = new Set([...Object.keys(schema), ...allowExtra])
  for (const key of Object.keys(input)) {
    if (!known.has(key)) errors.push({ field: key, message: 'is not a recognised parameter' })
  }
  for (const [field, rule] of Object.entries(schema)) {
    const raw = input[field]
    if (raw === undefined || raw === null) {
      if (rule.required) errors.push({ field, message: 'is required' })
      else if (rule.default !== undefined) value[field] = rule.default
      continue
    }
    const res = rule.validator(raw, field)
    if (!res.ok) errors.push(res.error)
    else value[field] = res.value
  }
  return errors.length ? { ok: false, value: null, errors } : { ok: true, value, errors: [] }
}
