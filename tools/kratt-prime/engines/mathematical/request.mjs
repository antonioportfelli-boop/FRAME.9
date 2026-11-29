import { inputError } from './errors.mjs'

/**
 * Copy an untrusted request into plain JSON data before anything reads it.
 * Rejects cycles, non-plain objects (class instances, Maps, functions),
 * symbols, bigint, undefined, non-finite numbers, prototype-polluting keys,
 * and oversize/overdeep payloads. Getters run exactly once here; if they
 * throw, run() catches it and fails closed.
 */
export const SANITIZE_LIMITS = Object.freeze({ maxDepth: 128, maxNodes: 50000, maxStringLength: 8192, maxKeys: 256 })
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function toPlain(value) {
  let nodes = 0
  const stack = new Set()
  const walk = (v, depth) => {
    if (++nodes > SANITIZE_LIMITS.maxNodes) throw inputError('input_too_large')
    if (depth > SANITIZE_LIMITS.maxDepth) throw inputError('input_too_deep')
    if (v === null) return null
    switch (typeof v) {
      case 'string':
        if (v.length > SANITIZE_LIMITS.maxStringLength) throw inputError('string_too_long')
        return v
      case 'number':
        if (!Number.isFinite(v)) throw inputError('non_finite_number')
        return Object.is(v, -0) ? 0 : v
      case 'boolean':
        return v
      case 'object':
        break
      default:
        throw inputError('unsupported_type', typeof v)
    }
    if (stack.has(v)) throw inputError('cyclic_input')
    stack.add(v)
    let out
    if (Array.isArray(v)) {
      const len = v.length
      if (!Number.isSafeInteger(len) || len > SANITIZE_LIMITS.maxNodes) throw inputError('input_too_large')
      out = []
      for (let i = 0; i < len; i++) out.push(walk(v[i], depth + 1))
    } else {
      const proto = Object.getPrototypeOf(v)
      if (proto !== Object.prototype && proto !== null) throw inputError('non_plain_object')
      if (Object.getOwnPropertySymbols(v).length > 0) throw inputError('symbol_key')
      const keys = Object.keys(v)
      if (keys.length > SANITIZE_LIMITS.maxKeys) throw inputError('too_many_keys')
      out = {}
      for (const k of keys) {
        if (FORBIDDEN_KEYS.has(k)) throw inputError('forbidden_key', k)
        out[k] = walk(v[k], depth + 1)
      }
    }
    stack.delete(v)
    return out
  }
  return walk(value, 0)
}

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function checkKeys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw inputError('unknown_field', `${where}.${k}`)
  }
}

const boundedString = (s, max = 256) => typeof s === 'string' && s.length > 0 && s.length <= max

/** Validate the envelope. Returns the request; throws input errors otherwise. */
export function validateEnvelope(req, engineName) {
  if (!isPlainObject(req)) throw inputError('request_not_object')
  checkKeys(req, ['requestId', 'engine', 'input', 'budget', 'actorId', 'humanApproved'], 'request')
  if (!boundedString(req.requestId)) throw inputError('invalid_request_id')
  if (req.engine !== engineName) throw inputError('wrong_engine', String(req.engine).slice(0, 32))
  const b = req.budget
  if (!isPlainObject(b)) throw inputError('invalid_budget')
  checkKeys(b, ['computeUnits', 'deadlineMs', 'seed'], 'budget')
  if (typeof b.computeUnits !== 'number' || !(b.computeUnits > 0)) throw inputError('invalid_budget', 'computeUnits')
  if (typeof b.deadlineMs !== 'number' || !(b.deadlineMs > 0)) throw inputError('invalid_budget', 'deadlineMs')
  if (!boundedString(b.seed)) throw inputError('invalid_budget', 'seed')
  if (req.actorId !== undefined && !boundedString(req.actorId)) throw inputError('invalid_actor_id')
  if (req.humanApproved !== undefined && typeof req.humanApproved !== 'boolean') throw inputError('invalid_human_approved')
  if (!isPlainObject(req.input)) throw inputError('invalid_input')
  return req
}
